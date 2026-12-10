"""Business rules: workflow transitions, AI pipeline orchestration, tickets, dashboard."""
from __future__ import annotations

import queue
import threading
import time
import traceback
import uuid
from collections import Counter, defaultdict
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from . import ai
from .hub import hub
from .models import (Activity, Comment, Evaluation, Idea, ImpactMetric, Job, Milestone,
                     Relationship, Revision, SessionLocal, Setting, StatusChange, Suggestion, Ticket,
                     User, now)

STATUSES = ["Draft", "Submitted", "Under Review", "Needs Revision", "Parked", "Rejected",
            "Approved", "In Progress", "Implemented"]
ALLOWED = {
    "Draft": {"Submitted"},
    "Submitted": {"Under Review", "Needs Revision", "Parked", "Rejected", "Approved"},
    "Under Review": {"Approved", "Needs Revision", "Parked", "Rejected"},
    "Needs Revision": {"Submitted"},
    "Parked": {"Under Review"},
    "Approved": {"In Progress"},
    "In Progress": {"Implemented"},
    "Implemented": set(),
    "Rejected": set(),
}
ADMIN_ONLY = {"Approved", "Rejected"}
STAFF = {"Under Review", "Needs Revision", "Parked"}
TICKET_FOR_STATUS = {"Approved": "New", "In Progress": "Active", "Implemented": "Resolved"}
STATUS_FOR_TICKET = {"New": "Approved", "Active": "In Progress", "Resolved": "Implemented", "Closed": "Implemented"}


# ----------------------------------------------------------------- serialization
def user_dict(u: User | None) -> dict | None:
    if not u:
        return None
    return {"id": u.id, "name": u.name, "email": u.email, "role": u.role,
            "department": u.department, "title": u.title}


def latest_eval(s: Session, idea_id: str) -> Evaluation | None:
    return s.scalars(select(Evaluation).where(Evaluation.idea_id == idea_id)
                     .order_by(Evaluation.id.desc()).limit(1)).first()


def eval_dict(e: Evaluation | None, idea: Idea | None = None) -> dict | None:
    if not e:
        return None
    return {"id": e.id, "revision": e.revision, "scores": e.scores, "weighted_total": e.weighted_total,
            "summary": e.summary, "recommendation": e.recommendation, "boardroom": e.boardroom,
            "confidence": e.confidence, "flags": e.flags, "model": e.model, "latency_ms": e.latency_ms,
            "created_at": e.created_at, "stale": bool(idea and idea.revision != e.revision)}


def ticket_dict(t: Ticket | None, s: Session | None = None) -> dict | None:
    if not t:
        return None
    d = {"id": t.id, "key": f"NX-{100 + t.id}", "idea_id": t.idea_id, "state": t.state,
         "priority": t.priority, "assignee_id": t.assignee_id, "area": t.area, "tags": t.tags,
         "repo_path": t.repo_path, "agent_state": t.agent_state, "created_at": t.created_at,
         "updated_at": t.updated_at}
    if s:
        d["assignee"] = user_dict(s.get(User, t.assignee_id)) if t.assignee_id else None
    return d


def idea_summary(s: Session, i: Idea, ev: Evaluation | None = None) -> dict:
    ev = ev if ev is not None else latest_eval(s, i.id)
    author = s.get(User, i.author_id) if i.author_id else None
    t = s.scalars(select(Ticket).where(Ticket.idea_id == i.id)).first()
    return {"id": i.id, "title": i.title, "department": i.department, "description": i.description,
            "expected_impact": i.expected_impact, "status": i.status, "ai_status": i.ai_status,
            "source": i.source, "fusion_sources": i.fusion_sources, "revision": i.revision,
            "author": user_dict(author), "created_at": i.created_at, "updated_at": i.updated_at,
            "score": ev.weighted_total if ev else None,
            "recommendation": ev.recommendation if ev else None,
            "ticket": ticket_dict(t)}


def idea_detail(s: Session, i: Idea) -> dict:
    d = idea_summary(s, i)
    d["evaluation"] = eval_dict(latest_eval(s, i.id), i)
    sug = s.scalars(select(Suggestion).where(Suggestion.idea_id == i.id).order_by(Suggestion.id.desc())).first()
    d["suggestions"] = {"data": sug.data, "model": sug.model, "revision": sug.revision,
                        "stale": sug.revision != i.revision} if sug else None
    d["revisions"] = [{"number": r.number, "title": r.title, "description": r.description,
                       "expected_impact": r.expected_impact, "note": r.note, "created_at": r.created_at,
                       "author": user_dict(s.get(User, r.author_id)) if r.author_id else None}
                      for r in s.scalars(select(Revision).where(Revision.idea_id == i.id).order_by(Revision.number))]
    d["related"] = related_for(s, i.id)
    d["comments"] = [{"id": c.id, "body": c.body, "kind": c.kind, "created_at": c.created_at,
                      "author": user_dict(s.get(User, c.author_id)) if c.author_id else None}
                     for c in s.scalars(select(Comment).where(Comment.idea_id == i.id).order_by(Comment.id))]
    d["history"] = [{"from": h.from_status, "to": h.to_status, "reason": h.reason, "at": h.created_at,
                     "actor": user_dict(s.get(User, h.actor_id)) if h.actor_id else None}
                    for h in s.scalars(select(StatusChange).where(StatusChange.idea_id == i.id).order_by(StatusChange.id))]
    d["milestones"] = [milestone_dict(s, m) for m in s.scalars(
        select(Milestone).where(Milestone.idea_id == i.id).order_by(Milestone.order, Milestone.id))]
    d["progress"] = progress(d["milestones"])
    d["impact"] = [metric_dict(m) for m in s.scalars(select(ImpactMetric).where(ImpactMetric.idea_id == i.id))]
    d["twin"] = i.twin
    d["allowed_transitions"] = sorted(ALLOWED.get(i.status, []))
    return d


def milestone_dict(s: Session, m: Milestone) -> dict:
    return {"id": m.id, "idea_id": m.idea_id, "title": m.title, "owner_id": m.owner_id,
            "owner": user_dict(s.get(User, m.owner_id)) if m.owner_id else None,
            "due_date": m.due_date, "status": m.status, "order": m.order, "updated_at": m.updated_at}


def metric_dict(m: ImpactMetric) -> dict:
    delta_p = m.planned - m.baseline
    delta_r = (m.realized - m.baseline) if m.realized is not None else None
    return {"id": m.id, "name": m.name, "unit": m.unit, "period": m.period, "baseline": m.baseline,
            "planned": m.planned, "realized": m.realized, "realized_simulated": m.realized_simulated,
            "value_per_unit": m.value_per_unit,
            "attainment_pct": round(delta_r / delta_p * 100, 1) if delta_r is not None and delta_p else None}


MAX_SEEDED_TASKS = 10


def seed_tasks(s: Session, idea: Idea, t: Ticket) -> int:
    """An approved idea is a user story; its first tasks are the steps the AI analysis already wrote
    (MVP scope, then next steps). Done once per ticket: tasks people delete later do not come back."""
    if t.tasks_seeded:
        return 0
    if s.query(Milestone).filter(Milestone.idea_id == idea.id).count():
        t.tasks_seeded = True   # it already has tasks (added by people or the desktop agent)
        return 0
    sug = s.scalars(select(Suggestion).where(Suggestion.idea_id == idea.id).order_by(Suggestion.id.desc())).first()
    if not sug:
        return 0                # no AI steps yet: try again later
    steps, seen = [], set()
    for x in list(sug.data.get("mvp_scope") or []) + list(sug.data.get("next_steps") or []):
        title = " ".join(str(x).split())[:200]
        if title and title.lower() not in seen:
            seen.add(title.lower())
            steps.append(title)
    for n, title in enumerate(steps[:MAX_SEEDED_TASKS]):
        s.add(Milestone(idea_id=idea.id, title=title, owner_id=idea.author_id, status="todo", order=n))
    t.tasks_seeded = True
    if steps:
        log(s, "milestone", f"{min(len(steps), MAX_SEEDED_TASKS)} tasks for {idea.id} taken from the AI's steps", idea.id, "Nexus AI")
    return len(steps[:MAX_SEEDED_TASKS])


def progress(milestones: list[dict]) -> int:
    if not milestones:
        return 0
    return round(sum(1 for m in milestones if m["status"] == "done") / len(milestones) * 100)


def related_for(s: Session, idea_id: str) -> list[dict]:
    rels = s.scalars(select(Relationship).where(
        or_(Relationship.a_id == idea_id, Relationship.b_id == idea_id),
        Relationship.state != "dismissed").order_by(Relationship.similarity.desc())).all()
    out = []
    for r in rels:
        other = r.b_id if r.a_id == idea_id else r.a_id
        o = s.get(Idea, other)
        if o:
            out.append({"rel_id": r.id, "id": o.id, "title": o.title, "department": o.department,
                        "status": o.status, "kind": r.kind, "similarity": round(r.similarity, 3),
                        "explanation": r.explanation, "shared": r.shared, "state": r.state})
    return out


def log(s: Session, kind: str, text: str, idea_id: str | None = None, actor: str = "system"):
    a = Activity(kind=kind, idea_id=idea_id, actor=actor, text=text)
    s.add(a)
    s.flush()
    hub.emit("activity", item={"id": a.id, "kind": kind, "idea_id": idea_id, "actor": actor,
                               "text": text, "created_at": a.created_at})


# ----------------------------------------------------------------- ids
def next_idea_id(s: Session) -> str:
    ids = [int(x.split("-")[1]) for x in s.scalars(select(Idea.id)) if x.startswith("IDEA-")]
    return f"IDEA-{(max(ids) + 1 if ids else 1):03d}"


def idea_text(i) -> str:
    return f"{i.title}. {i.description} {i.expected_impact}"


# ----------------------------------------------------------------- workflow
def transition(s: Session, idea: Idea, to: str, actor: User, reason: str = "") -> None:
    frm = idea.status
    if to not in ALLOWED.get(frm, set()):
        raise HTTPException(409, f"Transition {frm} -> {to} is not allowed. Allowed: {sorted(ALLOWED.get(frm, []))}")
    if to in ADMIN_ONLY and actor.role != "admin":
        raise HTTPException(403, f"Only an admin can set '{to}'. AI and reviewers are advisory.")
    if to in STAFF and actor.role not in ("reviewer", "admin"):
        raise HTTPException(403, f"Only reviewers or admins can set '{to}'.")
    if to == "Submitted" and actor.role == "employee" and idea.author_id != actor.id:
        raise HTTPException(403, "Only the author can submit or resubmit this idea.")
    if to in ("In Progress", "Implemented") and actor.role == "employee":
        t = s.scalars(select(Ticket).where(Ticket.idea_id == idea.id)).first()
        if idea.author_id != actor.id and (not t or t.assignee_id != actor.id):
            raise HTTPException(403, "Only the owner/assignee can move execution forward.")
    if to in ("Needs Revision", "Parked", "Rejected") and not reason.strip():
        raise HTTPException(422, "A decision reason is required.")
    if frm == "Submitted" and to in ("Approved", "Needs Revision", "Parked", "Rejected"):
        s.add(StatusChange(idea_id=idea.id, from_status="Submitted", to_status="Under Review",
                           actor_id=actor.id, reason="Picked up for review"))
        frm = "Under Review"
    idea.status = to
    s.add(StatusChange(idea_id=idea.id, from_status=frm, to_status=to, actor_id=actor.id, reason=reason))
    if reason and to != "Submitted":
        s.add(Comment(idea_id=idea.id, author_id=actor.id, kind="decision", body=f"[{to}] {reason}"))
    t = s.scalars(select(Ticket).where(Ticket.idea_id == idea.id)).first()
    if to == "Approved" and not t:
        ev = latest_eval(s, idea.id)
        score = ev.weighted_total if ev else 50
        t = Ticket(idea_id=idea.id, state="New", assignee_id=idea.author_id, area=idea.department,
                   priority=1 if score >= 75 else 2 if score >= 60 else 3 if score >= 45 else 4,
                   tags=[idea.department, "innovation"] + (["fusion"] if idea.fusion_sources else []))
        s.add(t)
        s.flush()
        log(s, "ticket", f"Ticket NX-{100 + t.id} created for {idea.id} '{idea.title}'", idea.id, actor.name)
        seed_tasks(s, idea, t)
    elif t and to in TICKET_FOR_STATUS:
        t.state = TICKET_FOR_STATUS[to]
    s.flush()
    log(s, "status", f"{idea.id} moved {frm} -> {to}" + (f": {reason}" if reason else ""), idea.id, actor.name)
    hub.emit("idea_status", idea_id=idea.id, title=idea.title, status=to, by=actor.name, reason=reason,
             to_user=idea.author_id, ticket=ticket_dict(t) if t else None)


def save_revision(s: Session, idea: Idea, actor: User, title: str, description: str, impact: str,
                  note: str = "", department: str | None = None):
    if idea.status not in ("Draft", "Needs Revision", "Submitted", "Under Review"):
        raise HTTPException(409, f"Ideas in '{idea.status}' are locked; create a new idea instead.")
    if actor.role == "employee" and idea.author_id != actor.id:
        raise HTTPException(403, "Only the author can revise this idea.")
    idea.revision += 1
    idea.title, idea.description, idea.expected_impact = title, description, impact
    if department:
        idea.department = department
    idea.embedding = None
    idea.ai_status = "stale"
    s.add(Revision(idea_id=idea.id, number=idea.revision, title=title, description=description,
                   expected_impact=impact, note=note or "Revision", author_id=actor.id))
    log(s, "revision", f"{idea.id} revised to r{idea.revision}" + (f" ({note})" if note else ""), idea.id, actor.name)


# ----------------------------------------------------------------- analysis mode (admin toggle)
ANALYSIS_MODES = ("auto", "manual")


def analysis_mode(s: Session) -> str:
    """auto: a submitted idea is analysed straight away. manual: only when someone clicks Analyze,
    so nobody can spend the AI budget just by submitting (or importing) many ideas."""
    row = s.get(Setting, "analysis")
    mode = (row.value or {}).get("mode") if row else None
    return mode if mode in ANALYSIS_MODES else "auto"


def auto_analysis(s: Session) -> bool:
    return analysis_mode(s) == "auto"


def set_analysis_mode(s: Session, mode: str, user_id: int | None) -> None:
    row = s.get(Setting, "analysis")
    if not row:
        row = Setting(key="analysis", value={})
        s.add(row)
    row.value = {**(row.value or {}), "mode": mode}   # a new dict, so the JSON column is saved
    row.updated_by = user_id


# ----------------------------------------------------------------- AI jobs
_jobs: "queue.Queue[str]" = queue.Queue()


def enqueue(s: Session, kind: str, idea_id: str | None, payload: dict | None = None) -> Job:
    if kind == "analyze" and idea_id:
        # one waiting analysis per idea is enough: it reads the idea's latest text when it starts
        waiting = s.scalars(select(Job).where(Job.kind == "analyze", Job.idea_id == idea_id,
                                              Job.status == "queued")).first()
        if waiting:
            return waiting
    j = Job(id=str(uuid.uuid4()), kind=kind, idea_id=idea_id, payload=payload or {})
    s.add(j)
    if idea_id and kind == "analyze":
        i = s.get(Idea, idea_id)
        if i:
            i.ai_status = "queued"
    s.commit()
    _jobs.put(j.id)
    hub.emit("job", job=job_dict(j))
    return j


def job_dict(j: Job) -> dict:
    return {"id": j.id, "kind": j.kind, "idea_id": j.idea_id, "status": j.status, "step": j.step,
            "progress": j.progress, "result": j.result, "error": j.error,
            "created_at": j.created_at, "finished_at": j.finished_at}


def _step(s: Session, j: Job, step: str, pct: int):
    j.step, j.progress = step, pct
    s.commit()
    hub.emit("job", job=job_dict(j))


def ensure_embedding(s: Session, i: Idea):
    if not i.embedding:
        v, m = ai.embed(idea_text(i))
        i.embedding, i.embedding_model = v, m


def find_similar(s: Session, text: str, exclude: str | None = None, k: int = 5,
                 vec: list[float] | None = None, model: str | None = None, min_sim: float | None = None) -> list[dict]:
    if vec is None:
        vec, model = ai.embed(text)
    pool = []
    for o in s.scalars(select(Idea).where(Idea.id != (exclude or ""))):
        if o.embedding_model != model or not o.embedding:
            v, m = ai.embed(idea_text(o))
            o.embedding, o.embedding_model = v, m
        pool.append((o.id, o.embedding))
    s.flush()
    res = []
    for oid, sim in ai.cosine_top(vec, pool, k):
        if sim < (ai.CANDIDATE_MIN_SIM if min_sim is None else min_sim):
            continue
        o = s.get(Idea, oid)
        res.append({"id": o.id, "title": o.title, "department": o.department, "status": o.status,
                    "description": o.description, "expected_impact": o.expected_impact,
                    "similarity": round(sim, 3), "band": "high" if sim >= ai.HIGH_SIM else "related",
                    "text": idea_text(o)})
    return res


def run_analyze(s: Session, j: Job):
    i = s.get(Idea, j.idea_id)
    i.ai_status = "running"
    _step(s, j, "Embedding idea (AI embedding model)", 10)
    ensure_embedding(s, i)
    _step(s, j, "Searching past ideas for overlap", 25)
    cands = find_similar(s, idea_text(i), exclude=i.id, vec=i.embedding, model=i.embedding_model)
    _step(s, j, f"Explaining {len(cands)} overlap candidate(s)", 35)
    rels, _ = ai.classify_relations({"id": i.id, "title": i.title, "description": i.description,
                                     "expected_impact": i.expected_impact, "department": i.department,
                                     "text": idea_text(i)}, cands[:4])
    for r in s.scalars(select(Relationship).where(
            or_(Relationship.a_id == i.id, Relationship.b_id == i.id), Relationship.state == "suggested")):
        s.delete(r)
    s.flush()
    for r in rels:
        exists = s.scalars(select(Relationship).where(or_(
            (Relationship.a_id == i.id) & (Relationship.b_id == r["id"]),
            (Relationship.a_id == r["id"]) & (Relationship.b_id == i.id)))).first()
        if exists:
            exists.kind, exists.explanation, exists.shared, exists.similarity = r["kind"], r["explanation"], r["shared"], r["similarity"]
        else:
            s.add(Relationship(a_id=i.id, b_id=r["id"], kind=r["kind"], similarity=r["similarity"],
                               explanation=r["explanation"], shared=r["shared"]))
    if any(r["kind"] == "duplicate" for r in rels):
        log(s, "overlap", f"{i.id} looks like a duplicate of " + ", ".join(r["id"] for r in rels if r["kind"] == "duplicate"), i.id)
    _step(s, j, "Scoring 5 criteria + AI Boardroom", 50)
    ev = ai.evaluate(i.title, i.department, i.description, i.expected_impact,
                     [{"id": c["id"], "title": c["title"]} for c in cands])
    e = Evaluation(idea_id=i.id, revision=i.revision, **ev)
    s.add(e)
    # no ROI here: an admin sets the digital twin's numbers (Ask AI there is optional, on request)
    _step(s, j, "Generating improvement suggestions", 75)
    sug, model = ai.suggest(i.title, i.department, i.description, i.expected_impact, ev)
    s.add(Suggestion(idea_id=i.id, revision=i.revision, data=sug, model=model))
    i.ai_status = "ready"
    j.result = {"weighted_total": ev["weighted_total"], "recommendation": ev["recommendation"],
                "related": len(rels), "model": ev["model"]}
    log(s, "ai", f"{i.id} scored {ev['weighted_total']}/100 ({ev['recommendation']}) by {ev['model']}", i.id, "Nexus AI")
    hub.emit("idea_analyzed", idea_id=i.id, score=ev["weighted_total"], recommendation=ev["recommendation"],
             to_user=i.author_id)


def run_fusion(s: Session, j: Job):
    ids = j.payload["idea_ids"]
    ideas = [s.get(Idea, x) for x in ids]
    _step(s, j, f"Fusing {len(ideas)} ideas", 30)
    draft, model = ai.fuse([{"id": i.id, "title": i.title, "department": i.department,
                             "description": i.description, "expected_impact": i.expected_impact} for i in ideas])
    j.result = {"draft": draft, "model": model, "sources": ids}
    log(s, "fusion", f"Fusion draft '{draft['title']}' generated from {', '.join(ids)}", None, "Nexus AI")


RUNNERS = {"analyze": run_analyze, "fusion": run_fusion}


def _wait_for_ai():
    """While the built-in runtime is still downloading or loading, hold jobs instead of failing them
    (only when the text model is the built-in one; a provider answers or fails straight away)."""
    rt = ai.runtime
    while (ai.aiconfig.is_local("chat") and not rt.ready("chat") and rt.ENABLED and not rt.state.get("error")
           and rt.state["phase"] in ("idle", "downloading", "loading", "restarting")):
        time.sleep(2)


def worker_loop():
    while True:
        jid = _jobs.get()
        _wait_for_ai()
        with SessionLocal() as s:
            j = s.get(Job, jid)
            if not j or j.status != "queued":
                continue
            j.status = "running"
            s.commit()
            try:
                RUNNERS[j.kind](s, j)
                j.status, j.progress, j.step = "done", 100, "Complete"
            except Exception as e:  # recoverable failure: keep previous valid results
                s.rollback()
                j = s.get(Job, jid)
                j.status, j.error = "failed", f"{type(e).__name__}: {e}"[:500]
                traceback.print_exc()
                if j.idea_id and (i := s.get(Idea, j.idea_id)):
                    i.ai_status = "failed"
                log(s, "ai", f"AI {j.kind} failed" + (f" for {j.idea_id}" if j.idea_id else "") + f": {str(e)[:160]}",
                    j.idea_id, "Nexus AI")
            j.finished_at = now()
            s.commit()
            hub.emit("job", job=job_dict(j))


def start_worker():
    with SessionLocal() as s:  # recover jobs interrupted by a restart
        for j in s.scalars(select(Job).where(Job.status.in_(["queued", "running"]))):
            j.status = "queued"
            _jobs.put(j.id)
        s.commit()
    threading.Thread(target=worker_loop, daemon=True, name="nexus-ai-worker").start()
    threading.Thread(target=retry_loop, daemon=True, name="nexus-ai-retry").start()


def retry_loop(every: float = 60.0):
    """Every minute, once the AI is ready, re-queue ideas whose analysis failed."""
    while True:
        time.sleep(every)
        try:
            if not ai.ai_status()["ready"]:
                continue
            with SessionLocal() as s:
                if not auto_analysis(s):   # manual mode: a failed analysis waits for someone to click Analyze
                    continue
                # drafts are analysed only on request, so a failed one is not retried automatically
                for i in s.scalars(select(Idea).where(Idea.ai_status == "failed", Idea.status != "Draft")):
                    enqueue(s, "analyze", i.id)
        except Exception:
            traceback.print_exc()


# ----------------------------------------------------------------- dashboard
def dashboard(s: Session) -> dict:
    ideas = s.scalars(select(Idea)).all()
    evs = {i.id: latest_eval(s, i.id) for i in ideas}
    by_status = Counter(i.status for i in ideas)
    scored = [e.weighted_total for e in evs.values() if e]
    reached = defaultdict(set)
    for h in s.scalars(select(StatusChange)):
        reached[h.to_status].add(h.idea_id)
    funnel_stages = ["Submitted", "Under Review", "Approved", "In Progress", "Implemented"]
    funnel = [{"stage": st, "count": len(reached[st] | {i.id for i in ideas if i.status == st})} for st in funnel_stages]
    dept = defaultdict(lambda: {"ideas": 0, "scores": [], "approved": 0})
    for i in ideas:
        d = dept[i.department]
        d["ideas"] += 1
        if evs[i.id]:
            d["scores"].append(evs[i.id].weighted_total)
        if i.status in ("Approved", "In Progress", "Implemented"):
            d["approved"] += 1
    departments = [{"department": k, "ideas": v["ideas"], "approved": v["approved"],
                    "avg_score": round(sum(v["scores"]) / len(v["scores"]), 1) if v["scores"] else None}
                   for k, v in sorted(dept.items())]
    buckets = [{"range": f"{b}-{b + 19}", "count": sum(1 for x in scored if b <= x < b + 20 or (b == 80 and x == 100))}
               for b in (0, 20, 40, 60, 80)]
    exec_ideas = [i for i in ideas if i.status in ("Approved", "In Progress", "Implemented")]
    modeled = sum((i.twin or {}).get("scenarios", {}).get("expected", {}).get("annual_net", 0) for i in exec_ideas)
    pipeline_modeled = sum((i.twin or {}).get("scenarios", {}).get("expected", {}).get("annual_net", 0)
                           for i in ideas if i.status in ("Submitted", "Under Review"))
    metrics = s.scalars(select(ImpactMetric)).all()
    planned_val = sum((m.planned - m.baseline) * m.value_per_unit for m in metrics)
    realized_val = sum(((m.realized - m.baseline) * m.value_per_unit) for m in metrics if m.realized is not None)
    impact_rows = []
    for m in metrics:
        i = s.get(Idea, m.idea_id)
        impact_rows.append({**metric_dict(m), "idea_id": m.idea_id, "idea_title": i.title if i else ""})
    ms = s.scalars(select(Milestone)).all()
    today = now().date()
    days = [(today - timedelta(days=d)) for d in range(13, -1, -1)]
    created = Counter(i.created_at.date() for i in ideas)
    decided = Counter(h.created_at.date() for h in s.scalars(select(StatusChange))
                      if h.to_status in ("Approved", "Rejected", "Parked", "Needs Revision"))
    timeline = [{"date": d.isoformat(), "submitted": created.get(d, 0), "decisions": decided.get(d, 0)} for d in days]
    leaders = sorted([idea_summary(s, i, evs[i.id]) for i in ideas if evs[i.id]], key=lambda x: -x["score"])[:6]
    tickets = s.scalars(select(Ticket)).all()
    approval_rate = (len(reached["Approved"]) / max(1, len(reached["Approved"]) + len(reached["Rejected"]) + len(reached["Parked"])))
    exec_progress = (sum(1 for m in ms if m.status == "done") / len(ms)) if ms else 0
    health = round(min(100, (sum(scored) / len(scored) if scored else 0) * 0.45 + approval_rate * 100 * 0.25
                       + exec_progress * 100 * 0.2 + min(10, len(ideas)) * 1.0))
    jobs = s.scalars(select(Job).order_by(Job.created_at.desc()).limit(50)).all()
    lat = [e.latency_ms for e in evs.values() if e and e.latency_ms]
    return {
        "kpis": {"total_ideas": len(ideas), "evaluated": len(scored),
                 "avg_score": round(sum(scored) / len(scored), 1) if scored else None,
                 "awaiting_review": by_status.get("Submitted", 0) + by_status.get("Under Review", 0),
                 "approved": len(reached["Approved"]), "in_progress": by_status.get("In Progress", 0),
                 "implemented": by_status.get("Implemented", 0),
                 "overlaps_found": s.query(Relationship).filter(Relationship.state != "dismissed").count(),
                 "approval_rate": round(approval_rate * 100), "innovation_health": health,
                 "modeled_annual_value": round(modeled), "pipeline_modeled_value": round(pipeline_modeled),
                 "planned_value": round(planned_val), "realized_value": round(realized_val),
                 "open_tickets": sum(1 for t in tickets if t.state in ("New", "Active")),
                 "avg_ai_latency_ms": round(sum(lat) / len(lat)) if lat else None,
                 "clients_online": hub.online},
        "by_status": [{"status": st, "count": by_status.get(st, 0)} for st in STATUSES],
        "funnel": funnel, "departments": departments, "score_buckets": buckets, "timeline": timeline,
        "leaderboard": leaders, "impact": impact_rows,
        "milestones": {"total": len(ms), "done": sum(1 for m in ms if m.status == "done"),
                       "doing": sum(1 for m in ms if m.status == "doing")},
        "tickets": Counter(t.state for t in tickets),
        "jobs": {"queued": sum(1 for j in jobs if j.status in ("queued", "running")),
                 "failed": sum(1 for j in jobs if j.status == "failed")},
        "activity": [{"id": a.id, "kind": a.kind, "idea_id": a.idea_id, "actor": a.actor, "text": a.text,
                      "created_at": a.created_at}
                     for a in s.scalars(select(Activity).order_by(Activity.id.desc()).limit(30))],
        "ai": ai.ai_status(),
    }
