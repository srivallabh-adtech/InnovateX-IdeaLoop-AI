"""Nexus API - FastAPI. Run: uvicorn app.main:app --host 0.0.0.0 --port 8000"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import io
import json
import os
import re
import threading
import tempfile
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import (Depends, FastAPI, File, Form, Header, HTTPException, Query, UploadFile,
                     WebSocket, WebSocketDisconnect)
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from . import ai, intake, runtime, services as sv
from .hub import hub
from .models import (Comment, Idea, ImpactMetric, Job, Milestone, Relationship, Revision,
                     SessionLocal, Ticket, User, init_db)
from .seed import seed_if_empty

def _load_secret() -> bytes:
    """Random signing key for login tokens, created on first start and kept in server/.secret."""
    import secrets
    f = Path(__file__).resolve().parents[1] / ".secret"
    if not f.exists():
        f.write_text(secrets.token_hex(32), encoding="utf-8")
    return f.read_text(encoding="utf-8").strip().encode()


SECRET = _load_secret()


@asynccontextmanager
async def lifespan(_app):
    init_db()
    runtime.start_background()   # built-in llama.cpp: downloads models on first run, then starts them
    fresh = seed_if_empty()
    hub.loop = asyncio.get_running_loop()
    sv.start_worker()
    threading.Thread(target=_warm_whisper, daemon=True, name="nexus-whisper").start()
    if fresh or os.environ.get("NEXUS_ANALYZE_ON_START") == "1":
        with SessionLocal() as s:
            for i in s.scalars(select(Idea)):
                if not sv.latest_eval(s, i.id):
                    sv.enqueue(s, "analyze", i.id)
    yield
    runtime.stop()


app = FastAPI(title="Nexus - IdeaLoop AI", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(ai.AIUnavailable)
async def ai_unavailable(_req, exc: ai.AIUnavailable):
    from fastapi.responses import JSONResponse
    return JSONResponse(status_code=503, content={"detail": str(exc)})


# ----------------------------------------------------------------- auth (demo personas, signed token)
# Token = "<user id>.<login time, unix seconds>.<signature>", signature = HMAC-SHA256(.secret, "<id>.<time>").
# A session lasts NEXUS_SESSION_HOURS (default 1) from login; then every request gets 401 "Session expired".
def _session_hours() -> float:
    try:
        h = float(os.environ.get("NEXUS_SESSION_HOURS", "1"))
        return h if h > 0 else 1.0
    except ValueError:
        return 1.0


SESSION_SECONDS = int(_session_hours() * 3600)


def _sign(uid: int, iat: int) -> str:
    return hmac.new(SECRET, f"{uid}.{iat}".encode(), hashlib.sha256).hexdigest()[:32]


def make_token(uid: int, iat: int | None = None) -> str:
    iat = int(time.time()) if iat is None else iat
    return f"{uid}.{iat}.{_sign(uid, iat)}"


def token_info(tok: str | None) -> tuple[int | None, str]:
    """(user id, "") when valid, else (None, reason): "missing", "invalid" or "expired"."""
    if not tok:
        return None, "missing"
    parts = tok.removeprefix("Bearer ").strip().split(".")
    if len(parts) != 3 or not parts[0].isdigit() or not parts[1].isdigit():
        return None, "invalid"
    uid, iat = int(parts[0]), int(parts[1])
    if not hmac.compare_digest(_sign(uid, iat), parts[2]):
        return None, "invalid"
    if time.time() > iat + SESSION_SECONDS:
        return None, "expired"
    return uid, ""


def parse_token(tok: str | None) -> int | None:
    return token_info(tok)[0]


def expires_at(tok: str) -> str:
    iat = int(tok.removeprefix("Bearer ").strip().split(".")[1])
    return datetime.fromtimestamp(iat + SESSION_SECONDS, timezone.utc).isoformat()


def db():
    with SessionLocal() as s:
        yield s


def current_user(authorization: str | None = Header(None), s: Session = Depends(db)) -> User:
    uid, why = token_info(authorization)
    u = s.get(User, uid) if uid else None
    if not u:
        raise HTTPException(401, "Session expired. Please sign in again." if why == "expired" else "Sign in required")
    return u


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
        "twin": author or is_staff(u),                                         # save ROI assumptions
    }


def require(s: Session, i: Idea, u: User, action: str) -> None:
    if permissions(s, i, u)[action]:
        return
    why = {
        "edit": "Only the author or an admin can edit this idea, and only before it is approved or rejected.",
        "analyze": "Only the author, a reviewer or an admin can re-run the analysis.",
        "link": "Only an author of these ideas, a reviewer or an admin can confirm or dismiss this link.",
        "execute": "Only the author, the ticket assignee, a reviewer or an admin can update execution.",
        "twin": "Only the author, a reviewer or an admin can save the digital twin.",
    }[action]
    raise HTTPException(403, why)


# ----------------------------------------------------------------- schemas
class LoginIn(BaseModel):
    email: str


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


# ----------------------------------------------------------------- system
@app.get("/api/health")
def health():
    return {"ok": True, "service": "nexus", "version": app.version, "clients_online": hub.online}


@app.get("/api/ai/status")
def ai_status():
    return ai.ai_status()


@app.post("/api/auth/login")
def login(body: LoginIn, s: Session = Depends(db)):
    u = s.scalars(select(User).where(User.email == body.email.strip().lower())).first()
    if not u:
        raise HTTPException(404, "Unknown demo user")
    tok = make_token(u.id)
    return {"token": tok, "user": sv.user_dict(u), "expires_at": expires_at(tok), "session_hours": SESSION_SECONDS / 3600}


@app.get("/api/rules")
def rules():
    """Field rules the server enforces, so the apps can show the same limits and messages inline."""
    return {"fields": {f: {"label": lab, "required": req, "min": lo, "max": hi, "hint": hint}
                       for f, (lab, req, lo, hi, hint) in intake.FIELDS.items()},
            "import": {"max_rows": intake.MAX_ROWS, "max_bytes": intake.MAX_BYTES}}


@app.get("/api/users")
def users(s: Session = Depends(db)):
    return [sv.user_dict(u) for u in s.scalars(select(User).order_by(User.id))]


@app.get("/api/me")
def me(u: User = Depends(current_user), authorization: str | None = Header(None)):
    return sv.user_dict(u) | {"expires_at": expires_at(authorization)}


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


@app.post("/api/ideas", status_code=202)
def create_idea(body: IdeaIn, u: User = Depends(current_user), s: Session = Depends(db)):
    i = _create_idea(s, u, body)
    s.commit()
    job = sv.enqueue(s, "analyze", i.id)
    return {"idea": sv.idea_summary(s, i), "job": sv.job_dict(job)}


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
    job = sv.enqueue(s, "analyze", i.id)
    return {"idea": sv.idea_detail(s, i), "job": sv.job_dict(job)}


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
    res = sv.find_similar(s, text, k=4, min_sim=ai.PREVIEW_MIN_SIM)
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
    if i.ai_status in ("stale", "idle", "failed"):
        sv.enqueue(s, "analyze", i.id)
    return sv.idea_detail(s, i)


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
    sv.enqueue(s, "analyze", i.id)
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
    """Ask the AI to propose ROI assumptions from the idea's own claims (not saved until the user saves)."""
    i = get_idea(s, iid)
    a = await asyncio.to_thread(ai.suggest_twin_assumptions, i.title, i.description, i.expected_impact)
    return ai.digital_twin(a)


# ----------------------------------------------------------------- board (Azure Boards style)
@app.get("/api/tickets")
def tickets(u: User = Depends(current_user), s: Session = Depends(db)):
    out = []
    for t in s.scalars(select(Ticket).order_by(Ticket.priority, Ticket.id)):
        i = s.get(Idea, t.idea_id)
        ms = [sv.milestone_dict(s, m) for m in s.scalars(select(Milestone).where(Milestone.idea_id == i.id))]
        ev = sv.latest_eval(s, i.id)
        out.append(sv.ticket_dict(t, s) | {"idea": {"id": i.id, "title": i.title, "department": i.department,
                                                    "status": i.status, "score": ev.weighted_total if ev else None,
                                                    "author_id": i.author_id},
                                           "progress": sv.progress(ms), "milestones": len(ms)})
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
    uid, why = token_info(token)
    if uid is None or not s.get(User, uid):
        raise HTTPException(401, "Session expired. Please sign in again." if why == "expired" else "Sign in required")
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
        sv.enqueue(s, "analyze", i.id)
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
    while runtime.ENABLED and runtime.state["phase"] != "ready":
        if runtime.state["phase"] == "error":
            return
        time.sleep(3)
    if runtime.ENABLED:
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
async def transcribe(audio: UploadFile = File(...), department: str = Form(""),
                     u: User = Depends(current_user)):
    raw = await audio.read()
    suffix = os.path.splitext(audio.filename or "a.webm")[1] or ".webm"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as f:
        f.write(raw)
        path = f.name

    def run():
        segs, _info = _get_whisper().transcribe(_decode_audio(path), language="en", beam_size=5, vad_filter=True)
        return " ".join(sg.text.strip() for sg in segs).strip()

    try:
        text = await asyncio.to_thread(run)
    finally:
        os.unlink(path)
    if not text:
        raise HTTPException(422, "No speech detected")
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
    uid, why = token_info(token)
    if why == "expired":   # tell the app, which then shows the sign-in screen
        await ws.accept()
        await ws.close(code=4401, reason="Session expired")
        return
    with SessionLocal() as s:
        u = s.get(User, uid) if uid else None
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
