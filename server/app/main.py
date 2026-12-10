"""Nexus API - FastAPI. Run: uvicorn app.main:app --host 0.0.0.0 --port 8000"""
from __future__ import annotations

import asyncio
import io
import json
import os
import re
import threading
import tempfile
import time
from contextlib import asynccontextmanager
from typing import Literal
from datetime import datetime, timezone

from fastapi import (Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile,
                     WebSocket, WebSocketDisconnect)
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from . import ai, aiconfig, auth, intake, mailer, runtime, services as sv
from .hub import hub
from .models import (AuditLog, Comment, Idea, ImpactMetric, Job, Milestone, Relationship, Revision,
                     SessionLocal, Ticket, User, init_db)
from .seed import ensure_credentials, seed_if_empty

SECRET = auth.SECRET


@asynccontextmanager
async def lifespan(_app):
    from .models import database_label
    print(f"Nexus data: {database_label()}", flush=True)
    init_db()
    aiconfig.load()              # the AI providers chosen on AI Settings (default: the built-in models)
    runtime.start_background()   # built-in llama.cpp, for the services that use it: downloads models once, then starts them
    fresh = seed_if_empty()
    ensure_credentials()   # seeded people without a password get the demo password (Adtech@2026 by default)
    hub.loop = asyncio.get_running_loop()
    sv.start_worker()
    threading.Thread(target=_warm_whisper, daemon=True, name="nexus-whisper").start()
    if fresh or os.environ.get("NEXUS_ANALYZE_ON_START") == "1":
        with SessionLocal() as s:
            for i in s.scalars(select(Idea)):
                if not sv.latest_eval(s, i.id):
                    _auto_analyze(s, i)
    yield
    runtime.stop()


app = FastAPI(title="Nexus - IdeaLoop AI", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(ai.AIUnavailable)
async def ai_unavailable(_req, exc: ai.AIUnavailable):
    from fastapi.responses import JSONResponse
    return JSONResponse(status_code=503, content={"detail": str(exc)})


# ----------------------------------------------------------------- auth (JWT, see auth.py)
# Sign-in is email + password. A session token is a JWT that lasts NEXUS_SESSION_HOURS (default 1);
# after that every request gets 401 "Session expired". Changing or resetting a password, a role change
# or deactivation bumps user.token_version, which ends every older session of that user at once.
# While a user still has a temporary password, only /api/me and /api/auth/change-password work.
def _session_hours() -> float:
    return auth.session_hours()


SESSION_SECONDS = auth.SESSION_SECONDS
PASSWORD_CHANGE_HEADER = {"X-Nexus-Password-Change": "required"}


def db():
    with SessionLocal() as s:
        yield s


def user_from_token(s: Session, tok: str | None) -> tuple[User | None, str]:
    """(user, "") for a valid session, else (None, reason): missing | invalid | expired | revoked | disabled."""
    claims, why = auth.read_token(tok)
    if not claims:
        return None, why
    u = s.get(User, int(claims["sub"]))
    if not u:
        return None, "invalid"
    if not u.active:
        return None, "disabled"
    if claims.get("ver") != (u.token_version or 0):
        return None, "revoked"
    return u, ""


def _auth_error(why: str) -> HTTPException:
    msg = {"expired": "Session expired. Please sign in again.",
           "revoked": "Your session ended because your account changed. Please sign in again.",
           "disabled": "This account is disabled. Contact your Nexus administrator."}.get(why, "Sign in required")
    return HTTPException(401, msg)


def session_user(authorization: str | None = Header(None), s: Session = Depends(db)) -> User:
    """Any signed-in user, including one who must still change a temporary password."""
    u, why = user_from_token(s, authorization)
    if not u:
        raise _auth_error(why)
    return u


def current_user(u: User = Depends(session_user)) -> User:
    """A signed-in user with their own password (the normal guard for every app endpoint)."""
    if u.must_change_password:
        raise HTTPException(403, "Please choose a new password before continuing.", headers=PASSWORD_CHANGE_HEADER)
    return u


def admin_user(u: User = Depends(current_user)) -> User:
    if u.role != "admin":
        raise HTTPException(403, "Admin role required")
    return u


def audit(s: Session, action: str, actor: User | None = None, target: str = "", detail: str = "",
          ip: str = "") -> None:
    s.add(AuditLog(action=action, actor_id=actor.id if actor else None,
                   actor=f"{actor.name} <{actor.email}>" if actor else "system", target=target, detail=detail, ip=ip))


def _ip(req: Request | None) -> str:
    return (req.client.host if req and req.client else "")[:64]


def staff(u: User = Depends(current_user)) -> User:
    if u.role not in ("reviewer", "admin"):
        raise HTTPException(403, "Reviewer or admin role required")
    return u


def get_idea(s: Session, iid: str) -> Idea:
    i = s.get(Idea, iid.upper())
    if not i:
        raise HTTPException(404, f"{iid} not found")
    return i


# ----------------------------------------------------------------- who may change what (3 roles)
# employee: their own ideas, and execution of ideas they author or are assigned to
# reviewer: everything an employee can, plus review decisions, links and execution of any idea
# admin:    everything, plus final approve/reject and closing tickets (see services.transition)
EDITABLE = ("Draft", "Submitted", "Under Review", "Needs Revision")


def is_staff(u: User) -> bool:
    return u.role in ("reviewer", "admin")


def assignee_id(s: Session, i: Idea) -> int | None:
    t = s.scalars(select(Ticket).where(Ticket.idea_id == i.id)).first()
    return t.assignee_id if t else None


def permissions(s: Session, i: Idea, u: User) -> dict:
    author = i.author_id == u.id
    return {
        "edit": (author or u.role == "admin") and i.status in EDITABLE,      # change the text (new revision)
        "analyze": author or is_staff(u),                                      # re-run the AI analysis
        "link": author or is_staff(u),                                         # confirm / dismiss overlap links
        "execute": author or is_staff(u) or assignee_id(s, i) == u.id,         # milestones, impact, agent notes
        "twin": u.role == "admin",                                             # save ROI assumptions
    }


def require(s: Session, i: Idea, u: User, action: str) -> None:
    if permissions(s, i, u)[action]:
        return
    why = {
        "edit": "Only the author or an admin can edit this idea, and only before it is approved or rejected.",
        "analyze": "Only the author, a reviewer or an admin can re-run the analysis.",
        "link": "Only an author of these ideas, a reviewer or an admin can confirm or dismiss this link.",
        "execute": "Only the author, the ticket assignee, a reviewer or an admin can update execution.",
        "twin": "Only an admin can save the ROI (digital twin).",
    }[action]
    raise HTTPException(403, why)


# ----------------------------------------------------------------- schemas
class LoginIn(BaseModel):
    email: str = Field(min_length=3, max_length=120)
    password: str = Field(min_length=1, max_length=200)


class PasswordChangeIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=200)
    new_password: str = Field(min_length=1, max_length=200)


ROLES = ("employee", "reviewer", "admin")
EMAIL_RE = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"


class UserCreateIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    email: str = Field(min_length=5, max_length=120, pattern=EMAIL_RE)
    role: str = Field(pattern="^(employee|reviewer|admin)$")
    department: str = Field(default="", max_length=40)
    title: str = Field(default="", max_length=80)


class UserPatchIn(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    email: str | None = Field(default=None, min_length=5, max_length=120, pattern=EMAIL_RE)
    role: str | None = Field(default=None, pattern="^(employee|reviewer|admin)$")
    department: str | None = Field(default=None, max_length=40)
    title: str | None = Field(default=None, max_length=80)
    active: bool | None = None


class IdeaIn(BaseModel):   # limits shared with the Excel template (intake.FIELDS)
    title: str = Field(min_length=intake.FIELDS["title"][2], max_length=intake.FIELDS["title"][3])
    department: str = Field(min_length=1, max_length=intake.FIELDS["department"][3])
    description: str = Field(min_length=intake.FIELDS["description"][2], max_length=intake.FIELDS["description"][3])
    expected_impact: str = Field(default="", max_length=intake.FIELDS["expected_impact"][3])
    submit: bool = True
    source: str = "web"


class IdeaPatch(BaseModel):   # same limits as a new idea; a field left out keeps its current value
    title: str | None = Field(default=None, min_length=intake.FIELDS["title"][2], max_length=intake.FIELDS["title"][3])
    department: str | None = Field(default=None, min_length=1, max_length=intake.FIELDS["department"][3])
    description: str | None = Field(default=None, min_length=intake.FIELDS["description"][2], max_length=intake.FIELDS["description"][3])
    expected_impact: str | None = Field(default=None, max_length=intake.FIELDS["expected_impact"][3])
    note: str = Field(default="", max_length=500)


class PreviewIn(BaseModel):
    title: str = ""
    description: str = ""
    expected_impact: str = ""
    exclude: str = Field(default="", max_length=20)   # the idea being edited: never its own duplicate


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=4000)


class DecisionIn(BaseModel):
    status: str
    reason: str = Field(default="", max_length=2000)


class RelIn(BaseModel):
    state: str  # linked | dismissed


class FusionIn(BaseModel):
    idea_ids: list[str] = Field(min_length=2, max_length=5)


class FusionCommitIn(BaseModel):
    sources: list[str] = Field(min_length=2, max_length=5)   # same as FusionIn
    title: str = Field(min_length=intake.FIELDS["title"][2], max_length=intake.FIELDS["title"][3])
    department: str = Field(default="Cross-functional", min_length=1, max_length=intake.FIELDS["department"][3])
    description: str = Field(min_length=intake.FIELDS["description"][2], max_length=intake.FIELDS["description"][3])
    expected_impact: str = Field(default="", max_length=intake.FIELDS["expected_impact"][3])


class MilestoneIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    owner_id: int | None = None
    due_date: str = ""
    status: str = "todo"


class MilestonePatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    owner_id: int | None = None
    due_date: str | None = None
    status: str | None = None


class MetricIn(BaseModel):
    id: int | None = None
    name: str = Field(min_length=1, max_length=120)
    unit: str = Field(min_length=1, max_length=40)
    period: str = Field(min_length=1, max_length=40)
    baseline: float = 0
    planned: float
    realized: float | None = None
    realized_simulated: bool = True
    value_per_unit: float = 0


class TicketPatch(BaseModel):
    state: str | None = None
    assignee_id: int | None = None
    priority: int | None = None
    repo_path: str | None = None
    agent_state: str | None = None


class AgentChatIn(BaseModel):
    messages: list[dict]
    json_mode: bool = True
    json_schema: dict | None = None


class AgentLogIn(BaseModel):
    text: str
    level: str = "info"


class AskIn(BaseModel):
    question: str = Field(min_length=3, max_length=1000)


class ImportCommitIn(BaseModel):
    rows: list[IdeaIn] = Field(max_length=intake.MAX_ROWS)


class AIServiceIn(BaseModel):
    provider: str = Field(max_length=20)
    base_url: str = Field(default="", max_length=300)
    model: str = Field(default="", max_length=120)
    api_key: str | None = Field(default=None, max_length=500)   # None: keep the saved key


class AISettingsIn(BaseModel):
    chat: AIServiceIn | None = None
    embed: AIServiceIn | None = None
    speech: AIServiceIn | None = None


class AITestIn(AIServiceIn):
    service: str = Field(pattern="^(chat|embed|speech)$")


# ----------------------------------------------------------------- system
@app.get("/api/health")
def health():
    return {"ok": True, "service": "nexus", "version": app.version, "clients_online": hub.online}


@app.get("/api/ai/status")
def ai_status():
    return ai.ai_status()


# ----------------------------------------------------------------- when ideas are analysed (admin toggle)
class AnalysisSettingsIn(BaseModel):
    mode: Literal["auto", "manual"]


@app.get("/api/settings/analysis")
def get_analysis_settings(u: User = Depends(current_user), s: Session = Depends(db)):
    """auto: submitted ideas are analysed straight away. manual: only when someone clicks Analyze."""
    return {"mode": sv.analysis_mode(s)}


@app.put("/api/admin/analysis-settings")
def put_analysis_settings(body: AnalysisSettingsIn, req: Request, u: User = Depends(admin_user), s: Session = Depends(db)):
    before = sv.analysis_mode(s)
    sv.set_analysis_mode(s, body.mode, u.id)
    if body.mode != before:
        text = "automatic (on submit)" if body.mode == "auto" else "manual (Analyze button only)"
        audit(s, "analysis_mode_changed", u, "analysis", f"{before} -> {body.mode}", _ip(req))
        sv.log(s, "settings", f"Idea analysis set to {text}", None, u.name)
    s.commit()
    return {"mode": body.mode}


# ----------------------------------------------------------------- AI Settings (admin)
@app.get("/api/admin/ai-settings")
def get_ai_settings(u: User = Depends(admin_user)):
    return aiconfig.public()


@app.put("/api/admin/ai-settings")
def put_ai_settings(body: AISettingsIn, req: Request, u: User = Depends(admin_user), s: Session = Depends(db)):
    changes = {svc: getattr(body, svc).model_dump() for svc in aiconfig.SERVICES if getattr(body, svc)}
    if not changes:
        raise HTTPException(422, "Nothing to save")
    try:
        aiconfig.save(changes, u.id)
    except ValueError as e:
        raise HTTPException(422, str(e))
    names = {"chat": "text model", "embed": "embeddings", "speech": "speech-to-text"}
    summary = "; ".join(f"{names[svc]} → {aiconfig.label(c['provider'])}" + (f" {c['model']}" if c["model"] else "")
                        + (" (new API key)" if changes[svc].get("api_key") else "")
                        for svc, c in ((svc, aiconfig.get(svc)) for svc in changes))
    audit(s, "ai_settings_changed", u, "ai-settings", summary, _ip(req))   # never the key itself
    sv.log(s, "settings", "AI settings: " + summary, None, u.name)
    s.commit()
    return aiconfig.public()


@app.post("/api/admin/ai-settings/test")
def test_ai_settings(body: AITestIn, u: User = Depends(admin_user)):
    """Try settings before saving them. A key left out uses the saved one (same provider and address only)."""
    try:
        cfg = aiconfig.check(body.service, body.model_dump(exclude={"service"}), require_model=False)
    except ValueError as e:
        raise HTTPException(422, str(e))
    return ai.check_provider(body.service, cfg)


def _session_payload(u: User) -> dict:
    tok, exp = auth.issue_token(u)
    return {"token": tok, "token_type": "Bearer", "user": sv.user_dict(u), "expires_at": exp,
            "session_hours": SESSION_SECONDS / 3600, "must_change_password": bool(u.must_change_password)}


@app.post("/api/auth/login")
def login(body: LoginIn, req: Request, s: Session = Depends(db)):
    email = body.email.strip().lower()
    u = s.scalars(select(User).where(User.email == email)).first()
    wrong = HTTPException(401, "Email or password is incorrect.")
    if not u:
        auth.burn_time(body.password)   # same delay as a real check: no hint that the email is unknown
        audit(s, "login_failed", None, email, "unknown email", _ip(req)); s.commit()
        raise wrong
    nowt = datetime.now(timezone.utc).replace(tzinfo=None)
    if u.locked_until and u.locked_until > nowt:
        mins = max(1, round((u.locked_until - nowt).total_seconds() / 60))
        audit(s, "login_blocked", u, u.email, "account locked", _ip(req)); s.commit()
        raise HTTPException(423, f"Too many wrong passwords. Try again in {mins} minute{'s' if mins != 1 else ''}, "
                                 "or ask an administrator to reset your password.")
    if not auth.verify_password(body.password, u.password_hash):
        u.failed_logins = (u.failed_logins or 0) + 1
        left = auth.MAX_FAILED_LOGINS - u.failed_logins
        if left <= 0:
            from datetime import timedelta
            u.locked_until, u.failed_logins = nowt + timedelta(minutes=auth.LOCK_MINUTES), 0
            audit(s, "account_locked", u, u.email, f"{auth.MAX_FAILED_LOGINS} wrong passwords", _ip(req)); s.commit()
            raise HTTPException(423, f"Too many wrong passwords. Your account is locked for {auth.LOCK_MINUTES} minutes.")
        audit(s, "login_failed", u, u.email, "wrong password", _ip(req)); s.commit()
        if left <= 2:
            raise HTTPException(401, f"Email or password is incorrect. {left} attempt{'s' if left != 1 else ''} left before the account is locked.")
        raise wrong
    if not u.active:
        audit(s, "login_blocked", u, u.email, "account disabled", _ip(req)); s.commit()
        raise HTTPException(403, "This account is disabled. Contact your Nexus administrator.")
    u.failed_logins, u.locked_until, u.last_login_at = 0, None, nowt
    audit(s, "login", u, u.email, "temporary password" if u.must_change_password else "", _ip(req))
    s.commit()
    return _session_payload(u)


@app.post("/api/auth/change-password")
def change_password(body: PasswordChangeIn, req: Request, u: User = Depends(session_user), s: Session = Depends(db)):
    """Replace a temporary password (first sign-in) or change your own password. Ends every other session."""
    u = s.get(User, u.id)
    if not auth.verify_password(body.current_password, u.password_hash):
        audit(s, "password_change_failed", u, u.email, "wrong current password", _ip(req)); s.commit()
        raise HTTPException(400, "Your current password is incorrect.")
    problems = auth.password_problems(body.new_password, u.email, u.name)
    if auth.verify_password(body.new_password, u.password_hash):
        problems.append("Choose a password different from the current one")
    if problems:
        raise HTTPException(422, [{"loc": ["body", "new_password"], "msg": p, "type": "value_error"} for p in problems])
    u.password_hash = auth.hash_password(body.new_password)
    u.must_change_password = False
    u.password_changed_at = datetime.now(timezone.utc).replace(tzinfo=None)
    u.token_version = (u.token_version or 0) + 1
    audit(s, "password_changed", u, u.email, "", _ip(req))
    s.commit()
    return _session_payload(u)


@app.get("/api/auth/policy")
def password_policy():
    """Password rules, so the apps can show and check them while the user types."""
    return {"min": auth.PASSWORD_MIN, "max": auth.PASSWORD_MAX, "rules": auth.PASSWORD_RULES,
            "lockout": {"attempts": auth.MAX_FAILED_LOGINS, "minutes": auth.LOCK_MINUTES},
            "session_hours": SESSION_SECONDS / 3600}


@app.get("/api/rules")
def rules():
    """Field rules the server enforces, so the apps can show the same limits and messages inline."""
    return {"fields": {f: {"label": lab, "required": req, "min": lo, "max": hi, "hint": hint}
                       for f, (lab, req, lo, hi, hint) in intake.FIELDS.items()},
            "import": {"max_rows": intake.MAX_ROWS, "max_bytes": intake.MAX_BYTES}}


@app.get("/api/users")
def users(_u: User = Depends(current_user), s: Session = Depends(db)):
    """Active people, for pickers (assignees, owners). Signed-in users only."""
    return [sv.user_dict(u) for u in s.scalars(select(User).where(User.active.is_(True)).order_by(User.name))]


@app.get("/api/me")
def me(u: User = Depends(session_user), authorization: str | None = Header(None)):
    claims, _ = auth.read_token(authorization)
    return sv.user_dict(u) | {"expires_at": auth.iso(claims["exp"]), "must_change_password": bool(u.must_change_password)}


# ----------------------------------------------------------------- user administration (admin only)
def _admin_user_dict(u: User) -> dict:
    nowt = datetime.now(timezone.utc).replace(tzinfo=None)
    t = lambda d: d.replace(tzinfo=timezone.utc).isoformat() if d else None  # noqa: E731
    return sv.user_dict(u) | {
        "active": bool(u.active), "must_change_password": bool(u.must_change_password),
        "locked": bool(u.locked_until and u.locked_until > nowt), "locked_until": t(u.locked_until),
        "last_login_at": t(u.last_login_at), "password_changed_at": t(u.password_changed_at), "created_at": t(u.created_at)}


def _active_admins(s: Session, but: int | None = None) -> int:
    q = select(User).where(User.role == "admin", User.active.is_(True))
    return sum(1 for x in s.scalars(q) if x.id != but)


def _send_password(u: User, pw: str, reset: bool) -> dict:
    subject, body = mailer.account_email(u.name, u.email, u.role, pw, reset)
    res = mailer.send(u.email, subject, body)
    out = {"delivery": res["delivery"]}
    if res["delivery"] != "sent":   # no email went out: the admin sees the password once to pass it on
        out["temporary_password"] = pw
        out["note"] = ("No email server is set up, so the email was saved in server/outbox instead. "
                       "Give this temporary password to the person directly; it is shown only once."
                       if res["delivery"] == "outbox" else
                       f"The email could not be sent ({res.get('error', 'unknown error')}). "
                       "Give this temporary password to the person directly; it is shown only once.")
    return out


@app.get("/api/admin/users")
def admin_list_users(_a: User = Depends(admin_user), s: Session = Depends(db)):
    return [_admin_user_dict(u) for u in s.scalars(select(User).order_by(User.name))]


@app.post("/api/admin/users", status_code=201)
def admin_create_user(body: UserCreateIn, req: Request, a: User = Depends(admin_user), s: Session = Depends(db)):
    email = body.email.strip().lower()
    if s.scalars(select(User).where(User.email == email)).first():
        raise HTTPException(409, [{"loc": ["body", "email"], "msg": "A user with this email already exists", "type": "value_error"}])
    pw = auth.temporary_password()
    u = User(name=body.name.strip(), email=email, role=body.role, department=body.department.strip(),
             title=body.title.strip(), password_hash=auth.hash_password(pw), must_change_password=True,
             active=True, token_version=0, failed_logins=0)
    s.add(u); s.flush()
    sent = _send_password(u, pw, reset=False)
    audit(s, "user_created", a, email, f"role {u.role}; email {sent['delivery']}", _ip(req))
    s.commit()
    return {"user": _admin_user_dict(u), **sent}


@app.patch("/api/admin/users/{uid}")
def admin_update_user(uid: int, body: UserPatchIn, req: Request, a: User = Depends(admin_user), s: Session = Depends(db)):
    u = s.get(User, uid)
    if not u:
        raise HTTPException(404, "User not found")
    ch = body.model_dump(exclude_none=True)
    if "email" in ch:
        ch["email"] = ch["email"].strip().lower()
        other = s.scalars(select(User).where(User.email == ch["email"], User.id != uid)).first()
        if other:
            raise HTTPException(409, [{"loc": ["body", "email"], "msg": "A user with this email already exists", "type": "value_error"}])
    losing_admin = u.role == "admin" and u.active and (ch.get("role", "admin") != "admin" or ch.get("active") is False)
    if losing_admin and u.id == a.id:
        raise HTTPException(400, "You can't remove your own admin access or disable your own account.")
    if losing_admin and _active_admins(s, but=u.id) == 0:
        raise HTTPException(400, "Nexus needs at least one active admin. Make someone else admin first.")
    changes = []
    for k, v in ch.items():
        v = v.strip() if isinstance(v, str) else v
        if getattr(u, k) != v:
            changes.append(f"{k}: {getattr(u, k)} -> {v}")
            setattr(u, k, v)
    if any(c.startswith(("role:", "active:", "email:")) for c in changes):
        u.token_version = (u.token_version or 0) + 1   # sign them out everywhere; new rights apply at next sign-in
    if changes:
        audit(s, "user_updated", a, u.email, "; ".join(changes), _ip(req))
    s.commit()
    return _admin_user_dict(u)


@app.post("/api/admin/users/{uid}/reset-password")
def admin_reset_password(uid: int, req: Request, a: User = Depends(admin_user), s: Session = Depends(db)):
    """New temporary password (emailed), forced change at next sign-in, every session ended, lock cleared."""
    u = s.get(User, uid)
    if not u:
        raise HTTPException(404, "User not found")
    pw = auth.temporary_password()
    u.password_hash, u.must_change_password = auth.hash_password(pw), True
    u.token_version = (u.token_version or 0) + 1
    u.failed_logins, u.locked_until = 0, None
    sent = _send_password(u, pw, reset=True)
    audit(s, "password_reset", a, u.email, f"email {sent['delivery']}", _ip(req))
    s.commit()
    return {"user": _admin_user_dict(u), **sent}


@app.post("/api/admin/users/{uid}/unlock")
def admin_unlock(uid: int, req: Request, a: User = Depends(admin_user), s: Session = Depends(db)):
    u = s.get(User, uid)
    if not u:
        raise HTTPException(404, "User not found")
    u.failed_logins, u.locked_until = 0, None
    audit(s, "user_unlocked", a, u.email, "", _ip(req))
    s.commit()
    return _admin_user_dict(u)


@app.get("/api/admin/audit")
def admin_audit(limit: int = Query(200, ge=1, le=1000), _a: User = Depends(admin_user), s: Session = Depends(db)):
    rows = s.scalars(select(AuditLog).order_by(AuditLog.id.desc()).limit(limit))
    return [{"id": r.id, "at": r.at.replace(tzinfo=timezone.utc).isoformat(), "actor": r.actor, "action": r.action,
             "target": r.target, "detail": r.detail, "ip": r.ip} for r in rows]


@app.get("/api/admin/email-status")
def admin_email_status(_a: User = Depends(admin_user)):
    return mailer.status()


class TestEmailIn(BaseModel):
    to: str = Field(default="", max_length=120)


@app.post("/api/admin/email-test")
def admin_email_test(body: TestEmailIn, req: Request, a: User = Depends(admin_user), s: Session = Depends(db)):
    """Send a test email (to the admin unless another address is given) to check the email settings."""
    import re
    to = (body.to or a.email).strip()
    if not re.match(EMAIL_RE, to):
        raise HTTPException(422, [{"loc": ["body", "to"], "msg": "Enter a valid email address", "type": "value_error"}])
    res = mailer.send(to, *mailer.test_message(to))
    audit(s, "email_test", a, to, res["delivery"] + (f": {res['error']}" if res.get("error") else ""), _ip(req))
    s.commit()
    return {"to": to, **res, **({"file": None} if "file" in res else {})}


# ----------------------------------------------------------------- ideas
@app.get("/api/ideas")
def list_ideas(status: str | None = None, mine: bool = False, q: str | None = None,
               u: User = Depends(current_user), s: Session = Depends(db)):
    stmt = select(Idea).order_by(Idea.created_at.desc(), Idea.id.desc())
    if status:
        stmt = stmt.where(Idea.status.in_(status.split(",")))
    if mine:
        stmt = stmt.where(Idea.author_id == u.id)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(or_(Idea.title.ilike(like), Idea.description.ilike(like), Idea.id.ilike(like)))
    return [sv.idea_summary(s, i) for i in s.scalars(stmt)]


def _create_idea(s: Session, u: User, body: IdeaIn, fusion_sources: list | None = None) -> Idea:
    iid = sv.next_idea_id(s)
    i = Idea(id=iid, title=body.title.strip(), department=body.department.strip(),
             description=body.description.strip(), expected_impact=body.expected_impact.strip(),
             author_id=u.id, source=body.source, status="Draft", fusion_sources=fusion_sources or [])
    s.add(i)
    s.flush()
    s.add(Revision(idea_id=iid, number=1, title=i.title, description=i.description,
                   expected_impact=i.expected_impact, note="Original submission", author_id=u.id))
    s.flush()
    sv.log(s, "submission", f"{iid} '{i.title}' created via {body.source}", iid, u.name)
    if body.submit:
        sv.transition(s, i, "Submitted", u, "")
    return i


def _auto_analyze(s: Session, i: Idea):
    """Submitted ideas are analysed automatically, unless an admin set analysis to manual (AI Settings).
    A draft only when someone asks for it (Analyze button, POST /api/ideas/{id}/analyze), so unfinished
    ideas use no AI time or tokens. Every automatic path (create, edit, import, fusion, demo seed) comes here."""
    if i.status == "Draft" or not sv.auto_analysis(s):
        return None
    return sv.enqueue(s, "analyze", i.id)


@app.post("/api/ideas", status_code=202)
def create_idea(body: IdeaIn, u: User = Depends(current_user), s: Session = Depends(db)):
    i = _create_idea(s, u, body)
    s.commit()
    job = _auto_analyze(s, i)
    return {"idea": sv.idea_summary(s, i), "job": sv.job_dict(job) if job else None}


@app.get("/api/ideas/{iid}")
def idea_detail(iid: str, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    return sv.idea_detail(s, i) | {"can": permissions(s, i, u)}


@app.patch("/api/ideas/{iid}")
def patch_idea(iid: str, body: IdeaPatch, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    require(s, i, u, "edit")
    sv.save_revision(s, i, u, body.title or i.title, body.description or i.description,
                     body.expected_impact if body.expected_impact is not None else i.expected_impact,
                     body.note, body.department)
    s.commit()
    job = _auto_analyze(s, i)
    return {"idea": sv.idea_detail(s, i), "job": sv.job_dict(job) if job else None}


@app.post("/api/ideas/{iid}/analyze", status_code=202)
def analyze(iid: str, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    require(s, i, u, "analyze")
    return sv.job_dict(sv.enqueue(s, "analyze", i.id))


@app.get("/api/jobs/{jid}")
def job(jid: str, u: User = Depends(current_user), s: Session = Depends(db)):
    j = s.get(Job, jid)
    if not j:
        raise HTTPException(404, "job not found")
    return sv.job_dict(j)


@app.get("/api/ideas/{iid}/similar")
def similar(iid: str, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    sv.ensure_embedding(s, i)
    res = sv.find_similar(s, sv.idea_text(i), exclude=i.id, vec=i.embedding, model=i.embedding_model)
    s.commit()
    known = {r["id"]: r for r in sv.related_for(s, i.id)}
    return [{k: v for k, v in r.items() if k != "text"} | {"relationship": known.get(r["id"])} for r in res]


@app.post("/api/similar/preview")
def similar_preview(body: PreviewIn, u: User = Depends(current_user), s: Session = Depends(db)):
    """Fast duplicate check while the employee is still typing (AI embeddings, no text generation)."""
    text = f"{body.title}. {body.description} {body.expected_impact}".strip()
    if len(text) < 12:
        return {"matches": []}
    res = sv.find_similar(s, text, exclude=body.exclude.strip().upper() or None, k=4, min_sim=ai.PREVIEW_MIN_SIM)
    s.commit()
    return {"matches": [{k: v for k, v in r.items() if k != "text"} for r in res]}


@app.post("/api/score/preview")
async def score_preview(body: PreviewIn, u: User = Depends(current_user)):
    """AI first-pass score of a draft (called after the employee pauses typing)."""
    if len(body.description.split()) < 3:
        return {"quick_score": None, "vague": None, "tip": None, "model": None}
    return await asyncio.to_thread(ai.quick_score, body.title, u.department or "", body.description,
                                   body.expected_impact)


@app.post("/api/ideas/{iid}/submit")
def submit(iid: str, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    sv.transition(s, i, "Submitted", u, "Resubmitted after revision" if i.status == "Needs Revision" else "")
    s.commit()
    job = sv.enqueue(s, "analyze", i.id) if i.ai_status in ("stale", "idle", "failed") and sv.auto_analysis(s) else None
    return sv.idea_detail(s, i) | {"job": sv.job_dict(job) if job else None}


@app.post("/api/ideas/{iid}/apply-suggestions")
def apply_suggestions(iid: str, body: IdeaPatch, u: User = Depends(current_user), s: Session = Depends(db)):
    return patch_idea(iid, IdeaPatch(**(body.model_dump() | {"note": body.note or "Accepted AI suggestions (edited)"})), u, s)


@app.post("/api/ideas/{iid}/comments")
def add_comment(iid: str, body: CommentIn, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    s.add(Comment(idea_id=i.id, author_id=u.id, body=body.body.strip()))
    sv.log(s, "comment", f"{u.name} commented on {i.id}: {body.body[:90]}", i.id, u.name)
    s.commit()
    from .hub import hub as h
    h.emit("comment", idea_id=i.id, by=u.name, body=body.body[:200], to_user=i.author_id)
    return sv.idea_detail(s, i)["comments"]


@app.post("/api/ideas/{iid}/decision")
def decision(iid: str, body: DecisionIn, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    sv.transition(s, i, body.status, u, body.reason)
    s.commit()
    return sv.idea_detail(s, i)


# ----------------------------------------------------------------- overlap graph + fusion
@app.get("/api/graph")
def graph(u: User = Depends(current_user), s: Session = Depends(db)):
    nodes = []
    for i in s.scalars(select(Idea)):
        ev = sv.latest_eval(s, i.id)
        nodes.append({"id": i.id, "title": i.title, "department": i.department, "status": i.status,
                      "score": ev.weighted_total if ev else None, "fusion": bool(i.fusion_sources)})
    edges = [{"id": r.id, "source": r.a_id, "target": r.b_id, "kind": r.kind, "similarity": round(r.similarity, 3),
              "state": r.state, "explanation": r.explanation}
             for r in s.scalars(select(Relationship).where(Relationship.state != "dismissed"))]
    return {"nodes": nodes, "edges": edges}


@app.post("/api/relationships/{rid}")
def set_rel(rid: int, body: RelIn, u: User = Depends(current_user), s: Session = Depends(db)):
    r = s.get(Relationship, rid)
    if not r or body.state not in ("linked", "dismissed", "suggested"):
        raise HTTPException(404 if not r else 422, "bad relationship")
    a, b = s.get(Idea, r.a_id), s.get(Idea, r.b_id)
    if not (is_staff(u) or u.id in (a.author_id if a else None, b.author_id if b else None)):
        raise HTTPException(403, "Only an author of these ideas, a reviewer or an admin can confirm or dismiss this link.")
    r.state = body.state
    sv.log(s, "overlap", f"{u.name} {body.state} {r.a_id} <-> {r.b_id} ({r.kind})", r.a_id, u.name)
    s.commit()
    return {"ok": True}


@app.post("/api/fusions", status_code=202)
def fusion(body: FusionIn, u: User = Depends(current_user), s: Session = Depends(db)):
    for x in body.idea_ids:
        get_idea(s, x)
    return sv.job_dict(sv.enqueue(s, "fusion", None, {"idea_ids": [x.upper() for x in body.idea_ids]}))


@app.post("/api/fusions/commit")
def fusion_commit(body: FusionCommitIn, u: User = Depends(current_user), s: Session = Depends(db)):
    """Human-confirmed fusion: creates a NEW draft linked to sources; originals untouched."""
    srcs = [get_idea(s, x) for x in body.sources]
    i = _create_idea(s, u, IdeaIn(title=body.title, department=body.department, description=body.description,
                                  expected_impact=body.expected_impact, submit=False, source="fusion"),
                     fusion_sources=[x.id for x in srcs])
    for x in srcs:
        s.add(Relationship(a_id=i.id, b_id=x.id, kind="fusion", similarity=1.0, state="linked",
                           explanation=f"Fusion draft includes {x.id} '{x.title}' (credited to its author)"))
    s.commit()
    _auto_analyze(s, i)   # a fusion is a draft: analysed when submitted or on request
    return sv.idea_summary(s, i)


# ----------------------------------------------------------------- execution + impact
@app.post("/api/ideas/{iid}/milestones")
def add_milestone(iid: str, body: MilestoneIn, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    require(s, i, u, "execute")
    if i.status not in ("Approved", "In Progress", "Implemented"):
        raise HTTPException(409, "Milestones can only be created for approved ideas.")
    n = s.query(Milestone).filter(Milestone.idea_id == i.id).count()
    m = Milestone(idea_id=i.id, title=body.title, owner_id=body.owner_id or i.author_id,
                  due_date=body.due_date, status=body.status, order=n)
    s.add(m)
    s.flush()
    sv.log(s, "milestone", f"Milestone '{m.title}' added to {i.id}", i.id, u.name)
    s.commit()
    hub.emit("milestone", idea_id=i.id, milestone=sv.milestone_dict(s, m))
    return sv.milestone_dict(s, m)


@app.patch("/api/milestones/{mid}")
def patch_milestone(mid: int, body: MilestonePatch, u: User = Depends(current_user), s: Session = Depends(db)):
    m = s.get(Milestone, mid)
    if not m:
        raise HTTPException(404, "milestone not found")
    require(s, s.get(Idea, m.idea_id), u, "execute")
    if body.status and body.status not in ("todo", "doing", "done"):
        raise HTTPException(422, "status must be todo|doing|done")
    for k, v in body.model_dump(exclude_none=True).items():
        setattr(m, k, v)
    i = s.get(Idea, m.idea_id)
    if body.status in ("doing", "done") and i.status == "Approved":
        sv.transition(s, i, "In Progress", u, "Execution started")
    sv.log(s, "milestone", f"'{m.title}' on {m.idea_id} -> {m.status}", m.idea_id, u.name)
    s.commit()
    hub.emit("milestone", idea_id=m.idea_id, milestone=sv.milestone_dict(s, m))
    return sv.milestone_dict(s, m)


@app.delete("/api/milestones/{mid}")
def del_milestone(mid: int, u: User = Depends(current_user), s: Session = Depends(db)):
    m = s.get(Milestone, mid)
    if m:
        require(s, s.get(Idea, m.idea_id), u, "execute")
        s.delete(m)
        s.commit()
    return {"ok": True}


@app.put("/api/ideas/{iid}/impact")
def put_impact(iid: str, body: list[MetricIn], u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    require(s, i, u, "execute")
    if i.status not in ("Approved", "In Progress", "Implemented"):
        raise HTTPException(409, "Impact metrics are tracked only for approved ideas.")
    keep = set()
    for m in body:
        if not m.unit.strip() or not m.period.strip():
            raise HTTPException(422, "Each metric needs a unit and a period so planned and realized compare like-for-like.")
        row = s.get(ImpactMetric, m.id) if m.id else None
        if not row:
            row = ImpactMetric(idea_id=i.id)
            s.add(row)
        for k, v in m.model_dump(exclude={"id"}).items():
            setattr(row, k, v)
        s.flush()
        keep.add(row.id)
    for row in s.scalars(select(ImpactMetric).where(ImpactMetric.idea_id == i.id)):
        if row.id not in keep:
            s.delete(row)
    sv.log(s, "impact", f"Impact metrics updated for {i.id}", i.id, u.name)
    s.commit()
    hub.emit("impact", idea_id=i.id)
    return [sv.metric_dict(m) for m in s.scalars(select(ImpactMetric).where(ImpactMetric.idea_id == i.id))]


@app.post("/api/twin/compute")
def twin_compute(assumptions: dict):
    try:
        return ai.digital_twin(assumptions)
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.put("/api/ideas/{iid}/twin")
def twin_save(iid: str, assumptions: dict, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    require(s, i, u, "twin")
    try:
        i.twin = ai.digital_twin(assumptions)
    except ValueError as e:
        raise HTTPException(422, str(e))
    s.commit()
    return i.twin


@app.post("/api/ideas/{iid}/twin/suggest")
async def twin_suggest(iid: str, u: User = Depends(current_user), s: Session = Depends(db)):
    """Ask the AI to propose ROI assumptions from the idea's own claims (not saved until an admin saves)."""
    i = get_idea(s, iid)
    a = await asyncio.to_thread(ai.suggest_twin_assumptions, i.title, i.description, i.expected_impact)
    return ai.digital_twin(a)


# ----------------------------------------------------------------- board (Azure Boards style)
@app.get("/api/tickets")
def tickets(u: User = Depends(current_user), s: Session = Depends(db)):
    """The board. Each ticket is an approved idea (the user story) with its tasks.
    Employees see only their own ideas' tickets and the ones assigned to them."""
    out = []
    for t in s.scalars(select(Ticket).order_by(Ticket.priority, Ticket.id)):
        i = s.get(Idea, t.idea_id)
        if u.role == "employee" and u.id not in (i.author_id, t.assignee_id):
            continue
        sv.seed_tasks(s, i, t)   # tickets approved before tasks existed get their AI steps once
        ms = [sv.milestone_dict(s, m) for m in s.scalars(select(Milestone).where(Milestone.idea_id == i.id))]
        ev = sv.latest_eval(s, i.id)
        out.append(sv.ticket_dict(t, s) | {"idea": {"id": i.id, "title": i.title, "department": i.department,
                                                    "status": i.status, "score": ev.weighted_total if ev else None,
                                                    "author_id": i.author_id},
                                           "progress": sv.progress(ms), "milestones": len(ms),
                                           "tasks_done": sum(1 for m in ms if m["status"] == "done")})
    s.commit()
    return out


@app.patch("/api/tickets/{tid}")
def patch_ticket(tid: int, body: TicketPatch, u: User = Depends(current_user), s: Session = Depends(db)):
    t = s.get(Ticket, tid)
    if not t:
        raise HTTPException(404, "ticket not found")
    i = s.get(Idea, t.idea_id)
    if u.role == "employee" and u.id not in (t.assignee_id, i.author_id):
        raise HTTPException(403, "Only the assignee can update this ticket.")
    if body.state and body.state != t.state:
        if body.state not in ("New", "Active", "Resolved", "Closed"):
            raise HTTPException(422, "state must be New|Active|Resolved|Closed")
        if body.state == "Closed" and u.role != "admin":
            raise HTTPException(403, "Only an admin can close a ticket.")
        target = sv.STATUS_FOR_TICKET[body.state]
        order = ["Approved", "In Progress", "Implemented"]
        while order.index(i.status) < order.index(target):  # walk forward through valid transitions
            nxt = order[order.index(i.status) + 1]
            sv.transition(s, i, nxt, u, f"Board moved to {body.state}")
        t.state = body.state
        sv.log(s, "ticket", f"NX-{100 + t.id} -> {body.state}", i.id, u.name)
    for k in ("assignee_id", "priority", "repo_path", "agent_state"):
        v = getattr(body, k)
        if v is not None:
            setattr(t, k, v)
    s.commit()
    hub.emit("ticket", ticket=sv.ticket_dict(t, s), to_user=t.assignee_id)
    return sv.ticket_dict(t, s)


# ----------------------------------------------------------------- dashboard + ask
@app.get("/api/dashboard")
def dashboard(u: User = Depends(current_user), s: Session = Depends(db)):
    d = sv.dashboard(s)
    s.commit()
    return d


@app.post("/api/ask")
def ask(body: AskIn, u: User = Depends(staff), s: Session = Depends(db)):
    d = sv.dashboard(s)
    ideas = [{"id": i["id"], "title": i["title"], "status": i["status"], "dept": i["department"], "score": i["score"]}
             for i in [sv.idea_summary(s, x) for x in s.scalars(select(Idea))]]
    ctx = json.dumps({"kpis": d["kpis"], "ideas": ideas, "impact": d["impact"][:10], "funnel": d["funnel"]}, default=str)
    r = ai.chat([{"role": "system", "content": "You are Nexus, the innovation command-center assistant. Answer "
                  "in <=5 short sentences using ONLY the JSON data given. Cite idea IDs. Label modeled values "
                  "as modeled, never as realized. Data: " + ctx},
                 {"role": "user", "content": body.question}], want_json=False, max_tokens=500)
    return {"answer": r["content"], "model": r["model"]}


# ----------------------------------------------------------------- multimodal intake: Excel / CSV / voice
IMPORT_AI_SECONDS = 20   # AI duplicate judgement per import; later rows use the embedding match


def _template_response(s: Session):
    """The Excel template, built from the same rules the upload is checked against (one builder for web and desktop)."""
    from fastapi.responses import Response
    deps = sorted({d for (d,) in s.execute(select(User.department)) if d} | {d for (d,) in s.execute(select(Idea.department)) if d})
    return Response(intake.build_template(deps or ["General"]),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="nexus-idea-template.xlsx"',
                             "Cache-Control": "no-store"})


@app.get("/api/import/template")
def import_template(u: User = Depends(current_user), s: Session = Depends(db)):
    """Desktop app: token in the Authorization header."""
    return _template_response(s)


@app.post("/api/import/template")
def import_template_form(token: str = Form(""), s: Session = Depends(db)):
    """Web portal: a plain form post (token in the body, never in the URL), so the browser saves the file itself."""
    u, why = user_from_token(s, token)
    if not u:
        raise _auth_error(why)
    if u.must_change_password:
        raise HTTPException(403, "Please choose a new password before continuing.", headers=PASSWORD_CHANGE_HEADER)
    return _template_response(s)


@app.post("/api/import/excel")
def import_excel(file: UploadFile = File(...), u: User = Depends(current_user), s: Session = Depends(db)):
    # a plain def runs in a worker thread, so the AI calls below never freeze the rest of the API
    raw = file.file.read(intake.MAX_BYTES + 1)
    try:
        items, columns = intake.parse(raw, file.filename or "", u.department)
    except intake.ImportError_ as e:
        raise HTTPException(422, str(e))
    deadline = time.monotonic() + IMPORT_AI_SECONDS
    for item in items:   # duplicate check against existing ideas, only for rows that could be imported
        item["possible_duplicate"] = None
        if not item["valid"]:
            continue
        text = f"{item['title']}. {item['description']} {item['expected_impact']}"
        cands = sv.find_similar(s, text, k=3)   # embeddings: fast, always done
        if not cands:
            continue
        if time.monotonic() < deadline:   # AI judgement while the time budget lasts
            try:
                rels, _ = ai.classify_relations({"id": "NEW", "title": item["title"], "description": item["description"],
                                                 "expected_impact": item["expected_impact"], "department": item["department"]}, cands)
            except Exception:   # AI busy or down: fall back to the embedding match below
                rels = None
            if rels is not None:
                dup = next((r for r in rels if r["kind"] == "duplicate"), None) or (rels[0] if rels else None)
                if dup:
                    item["possible_duplicate"] = {"id": dup["id"], "title": next(c["title"] for c in cands if c["id"] == dup["id"]),
                                                  "similarity": dup["similarity"], "band": dup["kind"].replace("_", " "),
                                                  "explanation": dup["explanation"]}
                continue   # the AI judged this row (overlap or not)
        top = cands[0]   # past the budget (or AI failed): report the closest match by meaning
        if top["band"] == "high":
            item["possible_duplicate"] = {"id": top["id"], "title": top["title"], "similarity": top["similarity"],
                                          "band": "similar", "explanation": f"{round(top['similarity'] * 100)}% similar by meaning. "
                                          "The full AI analysis after import checks the overlap in detail."}
    s.commit()
    return {"rows": items, "columns": columns, "count": len(items),
            "valid": sum(i["valid"] for i in items), "max_rows": intake.MAX_ROWS}


@app.post("/api/import/commit", status_code=202)
def import_commit(body: ImportCommitIn, u: User = Depends(current_user), s: Session = Depends(db)):
    created = []
    for row in body.rows:
        row.source = "excel"
        i = _create_idea(s, u, row)
        s.commit()
        _auto_analyze(s, i)
        created.append(i.id)
    return {"created": created}


_whisper = {"model": None}
_whisper_lock = threading.Lock()


def _get_whisper():
    """Whisper small.en from server/runtime/models (downloaded and checksum-verified by app.runtime)."""
    with _whisper_lock:
        if _whisper["model"] is None:
            from faster_whisper import WhisperModel
            _whisper["model"] = WhisperModel(str(runtime.speech_dir()), device="cpu", compute_type="int8")
        return _whisper["model"]


def _warm_whisper():
    """Load the speech model once the AI runtime is ready, so the first recording is fast too."""
    import time
    while runtime.ENABLED and aiconfig.is_local("speech") and runtime.state["phase"] != "ready":
        if runtime.state["phase"] == "error":
            return
        time.sleep(3)
    if runtime.ENABLED and aiconfig.is_local("speech"):
        try:
            _get_whisper()
        except Exception:
            pass


def _decode_audio(path: str):
    """Decode any recording (webm/opus from the desktop, wav, mp3...) to 16 kHz mono float32 with PyAV.
    Done here rather than inside faster-whisper, whose decoder breaks on newer PyAV releases."""
    import av
    import numpy as np
    chunks = []
    with av.open(path) as c:
        rs = av.AudioResampler(format="s16", layout="mono", rate=16000)
        for frame in c.decode(audio=0):
            for f in rs.resample(frame):
                chunks.append(f.to_ndarray().reshape(-1))
        for f in rs.resample(None):
            chunks.append(f.to_ndarray().reshape(-1))
    if not chunks:
        raise HTTPException(422, "The recording contains no audio")
    return np.concatenate(chunks).astype(np.float32) / 32768.0


@app.post("/api/speech/transcribe")
async def transcribe(audio: UploadFile = File(...), department: str = Form(""), structure: bool = Form(True),
                     u: User = Depends(current_user)):
    """Speech to text. structure=true (the big "Speak your idea" button): the text model also turns it into
    title, department, description and impact. structure=false (a field's mic): just the words, fast."""
    raw = await audio.read()
    suffix = os.path.splitext(audio.filename or "a.webm")[1] or ".webm"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as f:
        f.write(raw)
        path = f.name

    def run():
        samples = _decode_audio(path)
        if not aiconfig.is_local("speech"):   # the provider chosen on AI Settings
            return ai.transcribe(samples)
        segs, _info = _get_whisper().transcribe(samples, language="en", beam_size=5, vad_filter=True)
        return " ".join(sg.text.strip() for sg in segs).strip()

    try:
        text = await asyncio.to_thread(run)
    finally:
        os.unlink(path)
    if not text:
        raise HTTPException(422, "No speech detected")
    if not structure:
        return {"text": text, "idea": None, "ai_error": None}
    try:
        structured = (await asyncio.to_thread(ai.structure_transcript, text, department or u.department)).model_dump()
        err = None
    except ai.AIUnavailable as e:   # keep the transcript; the desktop can structure it with its own model
        structured, err = None, str(e)
    return {"text": text, "idea": structured, "ai_error": err}


# ----------------------------------------------------------------- desktop agent bridge
@app.post("/api/agent/chat")
async def agent_chat(body: AgentChatIn, u: User = Depends(current_user)):
    try:
        return await asyncio.to_thread(ai.chat, body.messages, body.json_mode, body.json_schema)
    except RuntimeError as e:
        raise HTTPException(503, str(e))


@app.post("/api/ideas/{iid}/agent-log")
def agent_log(iid: str, body: AgentLogIn, u: User = Depends(current_user), s: Session = Depends(db)):
    i = get_idea(s, iid)
    require(s, i, u, "execute")
    s.add(Comment(idea_id=i.id, author_id=u.id, kind="agent", body=body.text[:4000]))
    sv.log(s, "agent", f"Agent on {i.id}: {body.text[:120]}", i.id, f"{u.name}'s agent")
    s.commit()
    return {"ok": True}


# ----------------------------------------------------------------- websocket
@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket, token: str = Query("")):
    with SessionLocal() as s:
        u, why = user_from_token(s, token)
    if why in ("expired", "revoked", "disabled"):   # tell the app, which then shows the sign-in screen
        await ws.accept()
        await ws.close(code=4401, reason="Session ended")
        return
    if u and u.must_change_password:
        u = None   # no live events until a real password is set
    await hub.connect(ws, u.id if u else None, u.role if u else "anonymous")
    hub.emit("presence", online=hub.online)
    try:
        while True:
            msg = await ws.receive_text()
            if msg == "ping":
                await ws.send_text('{"event":"pong"}')
    except WebSocketDisconnect:
        pass
    finally:
        hub.disconnect(ws)
        hub.emit("presence", online=hub.online)
