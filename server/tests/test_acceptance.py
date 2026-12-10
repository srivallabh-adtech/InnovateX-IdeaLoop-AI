"""Functional acceptance tests (requirements doc section 12) - run: pytest -q
These check the workflow with a test-only stand-in for the AI (tests/fake_ai.py), so they run
offline. The real models' quality is checked by test_live_ai.py (NEXUS_LIVE_AI=1)."""
import io
import os
import sys
import tempfile
import time

os.environ["NEXUS_DB"] = os.path.join(tempfile.mkdtemp(), "test.db")
os.environ["NEXUS_RUNTIME"] = "off"   # no model downloads in the workflow tests
os.environ.pop("NEXUS_DEMO_PASSWORD", None)
PW = "Adtech@2026"   # the default password of the seeded people (no forced change)
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
sys.path.insert(0, os.path.dirname(__file__))
import fake_ai  # noqa: E402

fake_ai.install()

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app import mailer  # noqa: E402

mailer.OUTBOX = __import__("pathlib").Path(tempfile.mkdtemp())   # test emails never land in server/outbox
mailer.MAIL_ENV = mailer.OUTBOX / "mail.env"   # never the real server/mail.env: tests send no real email
for _k in [k for k in os.environ if k.startswith("NEXUS_SMTP_")]:
    del os.environ[_k]


@pytest.fixture(scope="module")
def c():
    with TestClient(app) as client:
        h = login(client, "nisha@nexus.demo")
        for _ in range(120):
            if all(i["ai_status"] == "ready" for i in client.get("/api/ideas", headers=h).json()):
                break
            time.sleep(0.5)
        yield client


def sign_in(c, email, password=None):
    return c.post("/api/auth/login", json={"email": email, "password": password or PW})


def login(c, email):
    return {"Authorization": "Bearer " + sign_in(c, email).json()["token"]}


def test_m1_evaluate_idea_004(c):
    h = login(c, "nisha@nexus.demo")
    ev = c.get("/api/ideas/IDEA-004", headers=h).json()["evaluation"]
    assert len(ev["scores"]) == 5 and all(s["rationale"] for s in ev["scores"])
    expected = round(sum(s["score"] * s["weight"] for s in ev["scores"]) * 10, 1)
    assert ev["weighted_total"] == expected  # Python, not the model, does the arithmetic
    again = c.get("/api/ideas/IDEA-004", headers=h).json()["evaluation"]
    assert again["id"] == ev["id"]  # persisted, reopenable


def test_m2_overlap_cluster_and_no_false_match(c):
    h = login(c, "aarav@nexus.demo")
    rel = {r["id"] for r in c.get("/api/ideas/IDEA-001", headers=h).json()["related"]}
    assert {"IDEA-002", "IDEA-003"} <= rel
    assert c.get("/api/ideas/IDEA-006", headers=h).json()["related"] == []
    r = c.get("/api/ideas/IDEA-001", headers=h).json()["related"][0]
    assert r["explanation"] and c.post(f"/api/relationships/{r['rel_id']}", headers=h, json={"state": "linked"}).status_code == 200
    job = c.post("/api/fusions", headers=h, json={"idea_ids": ["IDEA-001", "IDEA-002", "IDEA-003"]}).json()
    for _ in range(60):
        j = c.get(f"/api/jobs/{job['id']}", headers=h).json()
        if j["status"] == "done":
            break
        time.sleep(0.25)
    d = j["result"]["draft"]
    new = c.post("/api/fusions/commit", headers=h, json={"sources": ["IDEA-001", "IDEA-002", "IDEA-003"], "title": d["title"],
                                                         "description": d["description"], "expected_impact": d["expected_impact"]}).json()
    assert new["fusion_sources"] == ["IDEA-001", "IDEA-002", "IDEA-003"]
    assert c.get("/api/ideas/IDEA-001", headers=h).json()["title"] == "Automated QA Environment Booking Bot"  # originals untouched


def test_m3_improve_vague_idea_008(c):
    h = login(c, "priya@nexus.demo")
    d = c.get("/api/ideas/IDEA-008", headers=h).json()
    s = d["suggestions"]["data"]
    assert s["mvp_scope"] and s["risks"] and s["edge_cases"] and s["success_metrics"]
    assert all(m["target"] and m["unit"] and m["period"] for m in s["success_metrics"])
    r = c.patch("/api/ideas/IDEA-008", headers=h, json={"title": s["suggested_title"], "description": s["refined_description"],
                                                         "expected_impact": s["refined_expected_impact"], "note": "accepted"})
    assert r.status_code == 200
    d = c.get("/api/ideas/IDEA-008", headers=h).json()
    assert d["revision"] == 2 and d["revisions"][0]["title"] == "App Idea"  # original retained


def test_m4_review_workflow_idea_007(c):
    rev, adm, emp = login(c, "ananya@nexus.demo"), login(c, "nisha@nexus.demo"), login(c, "meera@nexus.demo")
    assert c.post("/api/ideas/IDEA-007/comments", headers=rev, json={"body": "What about rollback?"}).status_code == 200
    assert c.post("/api/ideas/IDEA-007/decision", headers=rev, json={"status": "Needs Revision", "reason": ""}).status_code == 422
    assert c.post("/api/ideas/IDEA-007/decision", headers=rev, json={"status": "Needs Revision", "reason": "Add rollback plan"}).status_code == 200
    assert c.post("/api/ideas/IDEA-007/decision", headers=adm, json={"status": "Approved"}).status_code == 409
    c.patch("/api/ideas/IDEA-007", headers=emp, json={"description": "Masking pipeline with rollback plan and audit trail for every production snapshot cloned to QA.", "note": "rollback"})
    assert c.post("/api/ideas/IDEA-007/submit", headers=emp).json()["status"] == "Submitted"
    assert c.post("/api/ideas/IDEA-007/decision", headers=rev, json={"status": "Approved", "reason": "ok"}).status_code == 403
    d = c.post("/api/ideas/IDEA-007/decision", headers=adm, json={"status": "Approved", "reason": "Compliance win"}).json()
    assert d["status"] == "Approved" and d["ticket"]["state"] == "New"
    hist = [(x["from"], x["to"]) for x in d["history"]]
    assert ("Under Review", "Needs Revision") in hist and ("Needs Revision", "Submitted") in hist and ("Under Review", "Approved") in hist
    assert any(cm["kind"] == "decision" and "Add rollback plan" in cm["body"] for cm in d["comments"])
    # the approved idea is a user story; its first tasks are the AI's steps (MVP scope, then next steps)
    sug = d["suggestions"]["data"]
    assert [m["title"] for m in d["milestones"]] == (sug["mvp_scope"] + sug.get("next_steps", []))[:10]
    assert all(m["status"] == "todo" and m["owner_id"] == d["author"]["id"] for m in d["milestones"])


def test_m5_execute_and_measure(c):
    emp, adm = login(c, "meera@nexus.demo"), login(c, "nisha@nexus.demo")
    # people own the task list: the AI's first tasks can be edited or deleted, and they do not come back
    first = c.get("/api/ideas/IDEA-007", headers=emp).json()["milestones"]
    assert first and c.patch(f"/api/milestones/{first[0]['id']}", headers=emp, json={"title": "Renamed task"}).json()["title"] == "Renamed task"
    for m in first:
        assert c.delete(f"/api/milestones/{m['id']}", headers=emp).status_code == 200
    c.get("/api/tickets", headers=emp)
    assert c.get("/api/ideas/IDEA-007", headers=emp).json()["milestones"] == []
    m1 = c.post("/api/ideas/IDEA-007/milestones", headers=emp, json={"title": "Masking rules", "owner_id": 4, "due_date": "2026-12-20"}).json()
    c.post("/api/ideas/IDEA-007/milestones", headers=emp, json={"title": "Pilot on QA refresh"})
    assert c.patch(f"/api/milestones/{m1['id']}", headers=emp, json={"status": "done"}).status_code == 200
    d = c.get("/api/ideas/IDEA-007", headers=emp).json()
    assert d["progress"] == 50 and d["status"] == "In Progress"
    bad = c.put("/api/ideas/IDEA-007/impact", headers=emp, json=[{"name": "x", "unit": "", "period": "", "planned": 1}])
    assert bad.status_code == 422
    r = c.put("/api/ideas/IDEA-007/impact", headers=emp, json=[{"name": "QA refresh time", "unit": "hours", "period": "per refresh",
                                                                 "baseline": 8, "planned": 2, "realized": 3, "realized_simulated": True}]).json()
    assert r[0]["attainment_pct"] == 83.3
    t = next(x for x in c.get("/api/tickets", headers=adm).json() if x["idea_id"] == "IDEA-007")
    assert c.patch(f"/api/tickets/{t['id']}", headers=emp, json={"state": "Closed"}).status_code == 403
    assert c.patch(f"/api/tickets/{t['id']}", headers=emp, json={"state": "Resolved"}).json()["state"] == "Resolved"
    assert c.get("/api/ideas/IDEA-007", headers=emp).json()["status"] == "Implemented"
    k = c.get("/api/dashboard", headers=adm).json()["kpis"]
    assert k["implemented"] >= 1 and k["approved"] >= 1
    # the board: employees see only their own stories (or ones assigned to them); admins see all
    everyone = c.get("/api/tickets", headers=adm).json()
    for email in ("meera@nexus.demo", "aarav@nexus.demo"):
        me = sign_in(c, email).json()["user"]["id"]
        mine = c.get("/api/tickets", headers=login(c, email)).json()
        assert all(me in (t["idea"]["author_id"], t["assignee_id"]) for t in mine)
        assert len(mine) == sum(1 for t in everyone if me in (t["idea"]["author_id"], t["assignee_id"]))
    assert any(t["idea_id"] == "IDEA-007" for t in c.get("/api/tickets", headers=emp).json())


def test_excel_import_flags_duplicates(c):
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.append(["Idea Title", "Dept", "Details", "Benefit"])
    ws.append(["Staging env booking in Slack", "QA", "Reserve staging servers for regression test runs and auto-release when idle", "Fewer clashes"])
    ws.append(["Expense receipt OCR", "Finance", "Scan receipts from email and prefill expense claims automatically", "Saves 6 hours/month"])
    buf = io.BytesIO()
    wb.save(buf)
    h = login(c, "aarav@nexus.demo")
    r = c.post("/api/import/excel", headers=h, files={"file": ("ideas.xlsx", buf.getvalue())}).json()
    assert r["count"] == 2
    assert r["rows"][0]["possible_duplicate"]["id"] in {"IDEA-001", "IDEA-002", "IDEA-003"}
    assert r["rows"][1]["possible_duplicate"] is None
    assert r["rows"][0]["possible_duplicate"]["explanation"]  # the AI explains the overlap


def test_auth_and_roles(c):
    assert c.get("/api/ideas").status_code == 401
    emp = login(c, "aarav@nexus.demo")
    assert c.post("/api/ask", headers=emp, json={"question": "x"}).status_code == 403


def test_digital_twin_is_deterministic():
    from app.ai import digital_twin
    a = {"employees_affected": 24, "hours_saved_per_employee_week": 1.25, "adoption_rate": 0.8, "hourly_cost": 40,
         "implementation_cost": 12000, "annual_run_cost": 1500}
    assert digital_twin(a) == digital_twin(a)
    e = digital_twin(a)["scenarios"]["expected"]
    assert e["annual_hours"] == round(24 * 1.25 * 46 * 0.8)


def test_no_rule_fallback_when_ai_is_missing(monkeypatch):
    """With no model, the real AI layer refuses instead of inventing a local answer."""
    from app import ai
    monkeypatch.setattr(ai.runtime, "state", {**ai.runtime.state, "embed": False, "chat": False})
    with pytest.raises(ai.AIUnavailable):
        fake_ai.REAL["llm_json"]("s", "u", ai.EvaluationOut)
    with pytest.raises(ai.AIUnavailable):
        fake_ai.REAL["embed"]("some idea text")
    assert not any(hasattr(ai, n) for n in ("rule_scores", "hash_embed", "recommendation_for", "_rule_suggestions"))
    # the built-in open-source models are the default; a provider is used only when an admin picks one
    assert all(ai.aiconfig.is_local(svc) for svc in ai.aiconfig.SERVICES)


def test_unavailable_ai_returns_503(c, monkeypatch):
    from app import ai
    def down(*a, **k):
        raise ai.AIUnavailable("No AI model available.")
    monkeypatch.setattr(ai, "llm_json", down)
    h = login(c, "aarav@nexus.demo")
    r = c.post("/api/score/preview", headers=h, json={"title": "x", "description": "a long enough draft description here"})
    assert r.status_code == 503 and "No AI model" in r.json()["detail"]


def test_voice_recording_decodes(tmp_path):
    """Desktop recordings (webm/opus) decode to 16 kHz mono audio for Whisper, whatever the PyAV version."""
    av = pytest.importorskip("av")
    import numpy as np
    from app.main import _decode_audio
    path = str(tmp_path / "rec.webm")
    c = av.open(path, "w", format="webm")
    s = c.add_stream("libopus", rate=48000)
    s.layout = "mono"
    tone = (0.2 * np.sin(2 * np.pi * 440 * np.arange(48000 * 2) / 48000)).astype(np.float32)
    for i in range(0, len(tone), 960):
        f = av.AudioFrame.from_ndarray(tone[i:i + 960].reshape(1, -1), format="flt", layout="mono")
        f.sample_rate = 48000
        for p in s.encode(f):
            c.mux(p)
    for p in s.encode():
        c.mux(p)
    c.close()
    audio = _decode_audio(path)
    assert audio.dtype == np.float32 and abs(len(audio) / 16000 - 2.0) < 0.1 and 0.05 < np.abs(audio).max() <= 1.0


def test_one_waiting_analysis_per_idea(c, monkeypatch):
    """Create, submit and re-analyse in a row must not queue three identical AI runs."""
    from app import services as sv
    from app.models import Job, SessionLocal
    monkeypatch.setattr(sv._jobs, "put", lambda _id: None)   # keep the worker from starting the job mid-test
    with SessionLocal() as s:
        a = sv.enqueue(s, "analyze", "IDEA-001")
        b = sv.enqueue(s, "analyze", "IDEA-001")
        waiting = s.query(Job).filter(Job.kind == "analyze", Job.idea_id == "IDEA-001", Job.status == "queued").count()
    assert a.id == b.id and waiting <= 1


def test_permissions_by_role(c):
    """Employees change only their own ideas (or ones assigned to them); reviewers and admins have wider rights."""
    aarav, priya = login(c, "aarav@nexus.demo"), login(c, "priya@nexus.demo")      # employees
    vikram, nisha = login(c, "vikram@nexus.demo"), login(c, "nisha@nexus.demo")    # reviewer, admin
    # editing text: author or admin only, and only before a decision
    assert c.patch("/api/ideas/IDEA-005", headers=aarav, json={"description": "hijack attempt from another employee"}).status_code == 403
    assert c.patch("/api/ideas/IDEA-005", headers=vikram, json={"description": "reviewer rewriting the idea text"}).status_code == 403
    assert c.post("/api/ideas/IDEA-005/apply-suggestions", headers=aarav, json={"title": "x" * 5}).status_code == 403
    d = c.get("/api/ideas/IDEA-005", headers=aarav).json()
    assert d["can"] == {"edit": False, "analyze": False, "link": False, "execute": False, "twin": False}
    assert c.get("/api/ideas/IDEA-005", headers=nisha).json()["can"]["edit"] is True
    assert c.get("/api/ideas/IDEA-005", headers=vikram).json()["can"]["link"] is True
    # re-running analysis: author or staff
    assert c.post("/api/ideas/IDEA-005/analyze", headers=aarav).status_code == 403
    # the ROI (digital twin): admins only, not even the author or a reviewer; analysis never sets it
    roi = {"employees_affected": 20, "hours_saved_per_employee_week": 1, "adoption_rate": 0.5,
           "hourly_cost": 40, "implementation_cost": 10000, "annual_run_cost": 1000}
    assert c.put("/api/ideas/IDEA-005/twin", headers=aarav, json=roi).status_code == 403
    assert c.put("/api/ideas/IDEA-005/twin", headers=vikram, json=roi).status_code == 403
    assert c.get("/api/ideas/IDEA-005", headers=vikram).json()["can"]["twin"] is False
    assert c.get("/api/ideas/IDEA-005", headers=nisha).json()["can"]["twin"] is True
    assert c.put("/api/ideas/IDEA-005/twin", headers=nisha, json=roi).json()["assumptions"]["employees_affected"] == 20
    # overlap links: someone else's ideas cannot be confirmed by an unrelated employee
    rel = c.get("/api/ideas/IDEA-001", headers=aarav).json()["related"][0]["rel_id"]
    rohan = login(c, "rohan@nexus.demo")
    assert c.post(f"/api/relationships/{rel}", headers=rohan, json={"state": "dismissed"}).status_code == 403
    assert c.post(f"/api/relationships/{rel}", headers=vikram, json={"state": "linked"}).status_code == 200
    # execution of an approved idea: not by an unrelated employee
    approved = next(i for i in c.get("/api/ideas", headers=nisha).json() if i["status"] in ("Approved", "In Progress", "Implemented"))
    stranger = next(h for h, e in ((aarav, 1), (priya, 2), (rohan, 5)) if c.get(f"/api/ideas/{approved['id']}", headers=h).json()["can"]["execute"] is False)
    assert c.post(f"/api/ideas/{approved['id']}/milestones", headers=stranger, json={"title": "not mine"}).status_code == 403
    assert c.put(f"/api/ideas/{approved['id']}/impact", headers=stranger, json=[]).status_code == 403
    assert c.post(f"/api/ideas/{approved['id']}/agent-log", headers=stranger, json={"text": "fake progress"}).status_code == 403
    ms = c.get(f"/api/ideas/{approved['id']}", headers=nisha).json()["milestones"]
    if ms:
        assert c.patch(f"/api/milestones/{ms[0]['id']}", headers=stranger, json={"status": "done"}).status_code == 403
        assert c.delete(f"/api/milestones/{ms[0]['id']}", headers=stranger).status_code == 403
    assert c.post(f"/api/ideas/{approved['id']}/milestones", headers=vikram, json={"title": "reviewer adds a milestone"}).status_code == 200
    # job status needs a login
    assert c.get("/api/jobs/anything").status_code == 401


def test_session_expires(c, monkeypatch):
    """A token carries its login time; after the session length every request and the socket refuse it."""
    from app import main
    r = sign_in(c, "nisha@nexus.demo").json()
    assert r["expires_at"] and r["session_hours"] > 0
    h = {"Authorization": f"Bearer {r['token']}"}
    assert c.get("/api/me", headers=h).json()["expires_at"] == r["expires_at"]
    import jwt as pyjwt
    from app import auth
    claims = pyjwt.decode(r["token"], options={"verify_signature": False})
    assert claims["exp"] - claims["iat"] == main.SESSION_SECONDS and claims["aud"] == "nexus-app"
    later = claims["exp"] + 1
    monkeypatch.setattr(auth.time, "time", lambda: later)
    res = c.get("/api/me", headers=h)
    assert res.status_code == 401 and "expired" in res.json()["detail"].lower()
    # a forged expiry does not help: the signature covers every claim
    forged = pyjwt.encode({**claims, "exp": later + 3600}, "not-the-server-key-but-long-enough-for-hs256", algorithm="HS256")
    assert c.get("/api/me", headers={"Authorization": f"Bearer {forged}"}).status_code == 401
    head, body, sig = r["token"].split(".")
    import base64, json as _json
    tampered = dict(claims, exp=later + 3600)
    body2 = base64.urlsafe_b64encode(_json.dumps(tampered).encode()).decode().rstrip("=")
    assert c.get("/api/me", headers={"Authorization": f"Bearer {head}.{body2}.{sig}"}).status_code == 401
    # the live socket closes an expired session with code 4401
    from starlette.websockets import WebSocketDisconnect
    with c.websocket_connect(f"/ws?token={r['token']}") as ws:
        try:
            ws.receive_text()
            assert False, "expired socket should be closed"
        except WebSocketDisconnect as e:
            assert e.code == 4401


@pytest.fixture
def restore_ai_settings():
    from app import aiconfig
    yield
    aiconfig._apply({})   # back to the built-in models for the other tests


def test_ai_settings_admin_only_and_keys_never_leave_the_server(c, restore_ai_settings):
    from sqlalchemy import select as _select
    from app.models import SessionLocal, Setting
    admin, reviewer = login(c, "nisha@nexus.demo"), login(c, "vikram@nexus.demo")
    assert c.get("/api/admin/ai-settings", headers=reviewer).status_code == 403
    assert c.put("/api/admin/ai-settings", headers=reviewer, json={"chat": {"provider": "openai"}}).status_code == 403
    r = c.get("/api/admin/ai-settings", headers=admin).json()
    assert r["services"]["chat"]["provider"] == "local" and {p["id"] for p in r["presets"]} >= {"openai", "gemini", "custom"}

    key = "sk-test-0123456789abcd"
    r = c.put("/api/admin/ai-settings", headers=admin, json={
        "chat": {"provider": "openai", "model": "gpt-test", "api_key": key},
        "embed": {"provider": "gemini", "model": "gemini-embedding-001", "api_key": "AIza-other-key-12345"}})
    assert r.status_code == 200, r.text
    chat = r.json()["services"]["chat"]
    assert chat["base_url"] == "https://api.openai.com/v1" and chat["has_key"] and chat["key_hint"] == "…abcd"
    assert key not in r.text and key not in c.get("/api/admin/ai-settings", headers=admin).text
    with SessionLocal() as s:   # encrypted at rest
        assert key not in str(s.scalars(_select(Setting)).first().value)
    st = c.get("/api/ai/status").json()
    assert st["providers"]["chat"] == "openai" and st["generation_model"] == "gpt-test"

    # a key left out is kept for the same provider...
    r = c.put("/api/admin/ai-settings", headers=admin, json={"chat": {"provider": "openai", "model": "gpt-test-2"}})
    assert r.json()["services"]["chat"]["key_hint"] == "…abcd"
    # ...but never handed to another provider
    r = c.put("/api/admin/ai-settings", headers=admin, json={"chat": {"provider": "groq", "model": "llama"}})
    assert r.status_code == 422 and "API key" in r.json()["detail"]
    # a provider that cannot do the job, a bad address, a missing model
    assert c.put("/api/admin/ai-settings", headers=admin, json={"embed": {"provider": "openrouter", "model": "x", "api_key": "k"}}).status_code == 422
    assert c.put("/api/admin/ai-settings", headers=admin, json={"chat": {"provider": "custom", "base_url": "ftp://x", "model": "m"}}).status_code == 422
    assert c.put("/api/admin/ai-settings", headers=admin, json={"chat": {"provider": "openai", "api_key": "k"}}).status_code == 422
    # the built-in models cannot be chosen while this server has them switched off (as in these tests)
    r = c.put("/api/admin/ai-settings", headers=admin, json={"speech": {"provider": "local"}})
    assert r.status_code == 422 and "switched off" in r.json()["detail"]


def test_ai_settings_test_button(c, monkeypatch, restore_ai_settings):
    from app import ai
    admin = login(c, "nisha@nexus.demo")
    seen = {}
    monkeypatch.setattr(ai, "check_provider", lambda svc, cfg: seen.update(svc=svc, cfg=cfg) or {"ok": True, "models": [], "detail": "fine"})
    r = c.post("/api/admin/ai-settings/test", headers=admin, json={"service": "chat", "provider": "ollama", "model": ""})
    assert r.status_code == 200 and seen["cfg"]["base_url"] == "http://localhost:11434/v1"   # a model is optional when testing
    assert c.post("/api/admin/ai-settings/test", headers=admin, json={"service": "chat", "provider": "openai"}).status_code == 422   # no key
    assert c.post("/api/admin/ai-settings/test", headers=login(c, "aarav@nexus.demo"), json={"service": "chat", "provider": "ollama"}).status_code == 403


def test_drafts_are_analysed_only_on_request(c):
    """Saving or editing a draft uses no AI; the Analyze button does; submitting is analysed automatically."""
    h = login(c, "aarav@nexus.demo")
    idea = {"title": "Printer queue on a dashboard", "department": "IT",
            "description": "Show the office printer queue on a dashboard so nobody walks over for nothing."}
    r = c.post("/api/ideas", headers=h, json=idea | {"submit": False}).json()
    iid = r["idea"]["id"]
    assert r["job"] is None and c.get(f"/api/ideas/{iid}", headers=h).json()["ai_status"] == "idle"
    r = c.patch(f"/api/ideas/{iid}", headers=h, json={"description": idea["description"] + " Also show toner levels."}).json()
    assert r["job"] is None   # editing a draft: still no analysis
    job = c.post(f"/api/ideas/{iid}/analyze", headers=h).json()   # the Analyze button
    for _ in range(60):
        if c.get(f"/api/jobs/{job['id']}", headers=h).json()["status"] in ("done", "failed"):
            break
        time.sleep(0.5)
    d = c.get(f"/api/ideas/{iid}", headers=h).json()
    assert d["ai_status"] == "ready" and d["evaluation"] and d["status"] == "Draft"
    assert d["twin"] is None and d["can"]["twin"] is False   # no AI-guessed ROI; only an admin sets it, not the author
    r = c.post("/api/ideas", headers=h, json=idea | {"title": "Printer queue dashboard, submitted", "submit": True}).json()
    assert r["job"] is not None   # submitted: analysed automatically

    # editing a draft in the capture form: the duplicate check leaves the idea itself out
    text = {"title": idea["title"], "description": idea["description"] + " Also show toner levels."}
    own = lambda ex: [m["id"] for m in c.post("/api/similar/preview", headers=h, json=text | {"exclude": ex}).json()["matches"]]
    assert iid in own("") and iid not in own(iid.lower())
    c.patch(f"/api/ideas/{iid}", headers=h, json={"title": "Printer queue on a shared dashboard"})   # changed since its analysis
    assert c.post(f"/api/ideas/{iid}/submit", headers=h).json()["job"] is not None   # submit says which job to follow


def test_voice_fills_the_form_or_just_one_field(c, monkeypatch):
    """The big mic: transcript + AI-structured fields. A field's mic (structure=false): only the words."""
    import types
    import numpy as np
    from app import ai, main
    monkeypatch.setattr(main, "_decode_audio", lambda path: np.zeros(16000, dtype=np.float32))
    seg = types.SimpleNamespace(text=" Book staging servers from a calendar. ")
    monkeypatch.setattr(main, "_get_whisper", lambda: types.SimpleNamespace(transcribe=lambda *a, **k: ([seg], None)))
    calls = []
    monkeypatch.setattr(ai, "structure_transcript", lambda text, dept="": calls.append(text) or ai.StructuredIdea(
        title="Staging booking calendar", department="Engineering", description=text, expected_impact="Fewer clashes"))
    h = login(c, "aarav@nexus.demo")
    send = lambda **extra: c.post("/api/speech/transcribe", headers=h, files={"audio": ("a.webm", b"x", "audio/webm")}, data=extra)
    r = send().json()
    assert r["text"] == "Book staging servers from a calendar." and r["idea"]["title"] == "Staging booking calendar" and len(calls) == 1
    r = send(structure="false").json()
    assert r == {"text": "Book staging servers from a calendar.", "idea": None, "ai_error": None} and len(calls) == 1   # no AI call


def test_session_length_is_configurable(monkeypatch):
    from app import main
    monkeypatch.setenv("NEXUS_SESSION_HOURS", "8")
    assert main._session_hours() == 8
    monkeypatch.setenv("NEXUS_SESSION_HOURS", "0.5")
    assert main._session_hours() == 0.5
    for bad in ("0", "-3", "abc"):
        monkeypatch.setenv("NEXUS_SESSION_HOURS", bad)
        assert main._session_hours() == 1.0


def test_rules_match_what_the_api_enforces(c):
    r = c.get("/api/rules").json()["fields"]
    assert r["title"]["min"] == 3 and r["title"]["max"] == 200 and r["description"]["min"] == 10
    h = login(c, "aarav@nexus.demo")
    bad = c.post("/api/ideas", headers=h, json={"title": "ab", "department": "QA", "description": "x" * (r["description"]["max"] + 1)})
    assert bad.status_code == 422
    assert {d["loc"][-1] for d in bad.json()["detail"]} == {"title", "description"}   # per-field errors for inline display


def test_edits_have_the_same_limits(c):
    nisha = login(c, "nisha@nexus.demo")
    r = c.patch("/api/ideas/IDEA-005", headers=nisha, json={"title": "x" * 201})
    assert r.status_code == 422 and r.json()["detail"][0]["loc"][-1] == "title"
    assert c.patch("/api/ideas/IDEA-005", headers=nisha, json={"description": "short"}).status_code == 422
    assert c.post("/api/fusions/commit", headers=nisha, json={"sources": ["IDEA-001"], "title": "Fused", "description": "d" * 20}).status_code == 422
    assert c.post("/api/ask", headers=nisha, json={"question": "q" * 1001}).status_code == 422


def test_import_falls_back_when_ai_budget_is_spent(c, monkeypatch):
    from app import main
    monkeypatch.setattr(main, "IMPORT_AI_SECONDS", -1)   # no AI time left: embedding match only
    called = []
    monkeypatch.setattr(main.ai, "classify_relations", lambda *a, **k: called.append(1) or ([], None))
    h = sign_in(c, "aarav@nexus.demo").json()["token"]
    import io
    from openpyxl import load_workbook
    from app import intake
    raw = intake.build_template(["QA"])
    wb = load_workbook(io.BytesIO(raw)); ws = wb["Ideas"]
    ws["A2"] = "QA environment booking bot"; ws["C2"] = "A bot that books the QA environment and releases it automatically."
    out = io.BytesIO(); wb.save(out)
    r = c.post("/api/import/excel", headers={"Authorization": f"Bearer {h}"},
               files={"file": ("ideas.xlsx", out.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert r.status_code == 200 and r.json()["valid"] == 1 and not called


def test_template_download_for_web_and_desktop(c):
    tok = sign_in(c, "aarav@nexus.demo").json()["token"]
    desktop = c.get("/api/import/template", headers={"Authorization": f"Bearer {tok}"})
    web = c.post("/api/import/template", data={"token": tok})
    assert desktop.status_code == web.status_code == 200
    assert "attachment" in web.headers["content-disposition"] and web.content[:2] == b"PK"
    assert c.post("/api/import/template", data={"token": "1.1.bad"}).status_code == 401
    assert c.post("/api/import/template").status_code == 401


# ----------------------------------------------------------------- accounts: JWT, passwords, user admin
def _new_user(c, admin, email, role="employee"):
    r = c.post("/api/admin/users", headers=admin, json={"name": "Test Person", "email": email, "role": role,
                                                         "department": "QA", "title": "Tester"})
    assert r.status_code == 201, r.text
    return r.json()


def test_sign_in_needs_the_right_password(c):
    assert sign_in(c, "aarav@nexus.demo", "wrong-password").status_code == 401
    assert sign_in(c, "nobody@nexus.demo", "whatever").json()["detail"] == "Email or password is incorrect."
    assert sign_in(c, "aarav@nexus.demo", "wrong-password").json()["detail"].startswith("Email or password is incorrect")
    r = sign_in(c, "AARAV@nexus.demo")   # email is not case-sensitive
    assert r.status_code == 200 and r.json()["token_type"] == "Bearer" and r.json()["must_change_password"] is False
    assert c.get("/api/users").status_code == 401   # the people list is no longer public


def test_admin_adds_user_who_must_change_temporary_password(c):
    nisha = login(c, "nisha@nexus.demo")
    out = _new_user(c, nisha, "new.hire@nexus.demo", "reviewer")
    assert out["user"]["role"] == "reviewer" and out["user"]["must_change_password"] is True
    assert out["delivery"] == "outbox" and len(out["temporary_password"]) >= 10   # no SMTP in tests: shown to the admin once
    temp = out["temporary_password"]
    r = sign_in(c, "new.hire@nexus.demo", temp)
    assert r.status_code == 200 and r.json()["must_change_password"] is True
    h = {"Authorization": f"Bearer {r.json()['token']}"}
    # until a new password is set, only /me and change-password work
    blocked = c.get("/api/ideas", headers=h)
    assert blocked.status_code == 403 and blocked.headers.get("x-nexus-password-change") == "required"
    assert c.get("/api/me", headers=h).json()["must_change_password"] is True
    # the policy is enforced with readable reasons
    weak = c.post("/api/auth/change-password", headers=h, json={"current_password": temp, "new_password": "short"})
    assert weak.status_code == 422 and any("characters" in d["msg"] for d in weak.json()["detail"])
    assert c.post("/api/auth/change-password", headers=h, json={"current_password": "nope", "new_password": "Str0ng-Passw0rd!"}).status_code == 400
    ok = c.post("/api/auth/change-password", headers=h, json={"current_password": temp, "new_password": "Str0ng-Passw0rd!"})
    assert ok.status_code == 200 and ok.json()["must_change_password"] is False
    assert c.get("/api/ideas", headers=h).status_code == 401          # the old token was ended
    h2 = {"Authorization": f"Bearer {ok.json()['token']}"}
    assert c.get("/api/ideas", headers=h2).status_code == 200
    assert sign_in(c, "new.hire@nexus.demo", temp).status_code == 401   # temporary password no longer works
    assert sign_in(c, "new.hire@nexus.demo", "Str0ng-Passw0rd!").status_code == 200
    # duplicate email, bad role, non-admin caller
    assert c.post("/api/admin/users", headers=nisha, json={"name": "Dup", "email": "NEW.HIRE@nexus.demo", "role": "employee"}).status_code == 409
    assert c.post("/api/admin/users", headers=nisha, json={"name": "Bad", "email": "bad@nexus.demo", "role": "superuser"}).status_code == 422
    assert c.post("/api/admin/users", headers=login(c, "vikram@nexus.demo"), json={"name": "X", "email": "x@nexus.demo", "role": "employee"}).status_code == 403
    assert any(a["action"] == "password_changed" and a["target"] == "new.hire@nexus.demo" for a in c.get("/api/admin/audit", headers=nisha).json())


def test_lockout_reset_role_change_and_deactivation(c):
    nisha = login(c, "nisha@nexus.demo")
    uid = _new_user(c, nisha, "lock.me@nexus.demo")["user"]["id"]
    for _ in range(4):
        assert sign_in(c, "lock.me@nexus.demo", "wrong").status_code == 401
    assert sign_in(c, "lock.me@nexus.demo", "wrong").status_code == 423      # 5th wrong password locks
    reset = c.post(f"/api/admin/users/{uid}/reset-password", headers=nisha).json()
    assert reset["user"]["locked"] is False and reset["user"]["must_change_password"] is True
    tmp = reset["temporary_password"]
    tok = sign_in(c, "lock.me@nexus.demo", tmp).json()["token"]
    done = c.post("/api/auth/change-password", headers={"Authorization": f"Bearer {tok}"},
                  json={"current_password": tmp, "new_password": "An0ther-Good-One"}).json()
    h = {"Authorization": f"Bearer {done['token']}"}
    assert c.get("/api/me", headers=h).json()["role"] == "employee"
    # a role change ends their sessions; the new role applies at the next sign-in
    assert c.patch(f"/api/admin/users/{uid}", headers=nisha, json={"role": "reviewer"}).json()["role"] == "reviewer"
    assert c.get("/api/me", headers=h).status_code == 401
    assert sign_in(c, "lock.me@nexus.demo", "An0ther-Good-One").json()["user"]["role"] == "reviewer"
    # deactivated accounts cannot sign in
    c.patch(f"/api/admin/users/{uid}", headers=nisha, json={"active": False})
    assert sign_in(c, "lock.me@nexus.demo", "An0ther-Good-One").status_code == 403
    assert all(u["email"] != "lock.me@nexus.demo" for u in c.get("/api/users", headers=nisha).json())
    c.patch(f"/api/admin/users/{uid}", headers=nisha, json={"active": True})
    assert sign_in(c, "lock.me@nexus.demo", "An0ther-Good-One").status_code == 200


def test_admin_cannot_lock_everyone_out(c):
    nisha = login(c, "nisha@nexus.demo")
    me = c.get("/api/me", headers=nisha).json()
    assert c.patch(f"/api/admin/users/{me['id']}", headers=nisha, json={"role": "employee"}).status_code == 400
    assert c.patch(f"/api/admin/users/{me['id']}", headers=nisha, json={"active": False}).status_code == 400


def test_password_rules_and_temporary_passwords():
    from app import auth
    assert auth.password_problems("Str0ng-Passw0rd!") == []
    assert "Add a symbol such as ! @ # $ % - _" in auth.password_problems("Str0ngPassw0rd")
    assert any("email name" in p for p in auth.password_problems("Aarav-2026-xyz!", "aarav@nexus.demo"))
    for _ in range(50):
        assert auth.password_problems(auth.temporary_password()) == []
    h = auth.hash_password("Str0ng-Passw0rd!" * 10)      # long passwords are not cut at 72 bytes
    assert auth.verify_password("Str0ng-Passw0rd!" * 10, h) and not auth.verify_password("Str0ng-Passw0rd!" * 9, h)


def test_demo_users_file(tmp_path):
    from app import seed
    users, pw = seed.load_demo_users()
    assert pw == PW and len(users) == 9 and sum(u[3] == "admin" for u in users) == 1
    bad = tmp_path / "users.json"
    for content, words in [("{not json", "not valid JSON"),
                           ('{"users": [{"id": 1, "name": "A", "email": "a@x.io", "role": "boss"}]}', "role 'boss'"),
                           ('{"users": [{"id": 1, "name": "A", "email": "a@x.io", "role": "employee"}]}', "at least one user with role admin"),
                           ('{"users": [{"id": 1, "name": "A", "email": "a@x.io", "role": "admin"}, {"id": 2, "name": "B", "email": "A@x.io", "role": "employee"}]}', "repeats")]:
        bad.write_text(content, encoding="utf-8")
        with pytest.raises(SystemExit, match=words):
            seed.load_demo_users(bad)


def test_email_settings_file_and_test_email(c, monkeypatch):
    nisha = login(c, "nisha@nexus.demo")
    st = c.get("/api/admin/email-status", headers=nisha).json()
    assert st["smtp_configured"] is False and "password" not in {k for k in st if k != "password_set" and k != "waiting_for_password"}
    r = c.post("/api/admin/email-test", headers=nisha, json={}).json()
    assert r["delivery"] == "outbox" and r["to"] == "nisha@nexus.demo"
    assert c.post("/api/admin/email-test", headers=nisha, json={"to": "not-an-email"}).status_code == 422
    assert c.post("/api/admin/email-test", headers=login(c, "aarav@nexus.demo"), json={}).status_code == 403
    # a settings file with a host but no password yet: still "not set up", so adding users keeps working
    mailer.MAIL_ENV.write_text('# comment\nNEXUS_SMTP_HOST=smtp.gmail.com\nNEXUS_SMTP_USER=me@gmail.com\nNEXUS_SMTP_FROM="Nexus <me@gmail.com>"\n', encoding="utf-8")
    try:
        st = c.get("/api/admin/email-status", headers=nisha).json()
        assert st["smtp_configured"] is False and st["waiting_for_password"] is True and st["host"] == "smtp.gmail.com"
        assert mailer.setting("NEXUS_SMTP_FROM") == "Nexus <me@gmail.com>"
        # with a password, sending goes to SMTP; a refused login is explained and the account is still created
        mailer.MAIL_ENV.write_text(mailer.MAIL_ENV.read_text() + "NEXUS_SMTP_PASSWORD=abcd efgh ijkl mnop\n", encoding="utf-8")
        seen = {}

        class FakeSMTP:
            def __init__(self, host, port, timeout=0): seen["at"] = (host, port)
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def starttls(self, context=None): seen["tls"] = True
            def login(self, u, p):
                seen["login"] = (u, p)
                raise mailer.smtplib.SMTPAuthenticationError(535, b"Username and Password not accepted")
            def send_message(self, m): seen["sent"] = True
        monkeypatch.setattr(mailer.smtplib, "SMTP", FakeSMTP)
        out = c.post("/api/admin/users", headers=nisha, json={"name": "Mail Test", "email": "mail.test@nexus.demo", "role": "employee"}).json()
        assert seen["at"] == ("smtp.gmail.com", 587) and seen["tls"] and seen["login"] == ("me@gmail.com", "abcdefghijklmnop")
        assert out["delivery"] == "failed" and "App Password" in out["note"] and out["temporary_password"]
    finally:
        mailer.MAIL_ENV.unlink()


def test_analysis_can_be_switched_to_manual(c):
    """Admin toggle: in manual mode submitting (or importing) uses no AI until someone clicks Analyze."""
    adm, emp = login(c, "nisha@nexus.demo"), login(c, "aarav@nexus.demo")
    assert c.get("/api/settings/analysis", headers=emp).json()["mode"] == "auto"
    assert c.put("/api/admin/analysis-settings", headers=emp, json={"mode": "manual"}).status_code == 403
    assert c.put("/api/admin/analysis-settings", headers=adm, json={"mode": "sometimes"}).status_code == 422
    try:
        assert c.put("/api/admin/analysis-settings", headers=adm, json={"mode": "manual"}).json()["mode"] == "manual"
        assert c.get("/api/settings/analysis", headers=emp).json()["mode"] == "manual"
        idea = {"title": "Meeting room finder bot", "department": "IT",
                "description": "A chat bot that finds a free meeting room for the next hour and books it."}
        r = c.post("/api/ideas", headers=emp, json=idea | {"submit": True}).json()
        iid = r["idea"]["id"]
        assert r["job"] is None and r["idea"]["status"] == "Submitted"
        assert c.get(f"/api/ideas/{iid}", headers=emp).json()["ai_status"] == "idle"
        d = c.post("/api/ideas", headers=emp, json=idea | {"title": "Meeting room finder, draft", "submit": False}).json()
        assert c.post(f"/api/ideas/{d['idea']['id']}/submit", headers=emp).json()["job"] is None
        rows = [idea | {"title": f"Imported room finder {n}", "submit": True} for n in range(2)]
        made = c.post("/api/import/commit", headers=emp, json={"rows": rows}).json()["created"]
        assert all(c.get(f"/api/ideas/{x}", headers=emp).json()["ai_status"] == "idle" for x in made)
        job = c.post(f"/api/ideas/{iid}/analyze", headers=emp).json()   # the Analyze button still works
        assert job["kind"] == "analyze"
    finally:
        c.put("/api/admin/analysis-settings", headers=adm, json={"mode": "auto"})
    r = c.post("/api/ideas", headers=emp, json={"title": "Desk booking reminder", "department": "IT", "submit": True,
                                                 "description": "Remind people the day before about the desk they booked."}).json()
    assert r["job"] is not None   # automatic again


# ----------------------------------------------------------------- hosting on Linux / cloud (e.g. Render)
def test_builtin_ai_only_on_windows():
    from app import runtime
    assert runtime.runtime_switch("win32", "") == (True, "")
    on_linux, why = runtime.runtime_switch("linux", "")
    assert on_linux is False and "Windows" in why and "Linux" in why
    assert runtime.runtime_switch("linux", "on")[0] is False          # cannot be forced: no Linux build
    assert runtime.runtime_switch("win32", "off")[0] is False


def test_unavailable_builtin_ai_says_what_to_do(c, monkeypatch):
    from app import runtime
    monkeypatch.setattr(runtime, "DISABLED_REASON", "only available on a Windows server (this server runs Linux)")
    nisha = login(c, "nisha@nexus.demo")
    st = c.get("/api/ai/status").json()
    assert st["ready"] is False and "AI Settings" in st["mode"] and "Windows" in st["mode"]
    r = c.post("/api/ask", headers=nisha, json={"question": "Which ideas save time?"})
    assert r.status_code == 503 and "AI Settings" in r.json()["detail"]
    s = c.get("/api/admin/ai-settings", headers=nisha).json()
    assert s["local_available"] is False and "Windows" in s["local_reason"]


def test_secret_from_environment(monkeypatch):
    from app import auth
    key = "x" * 40
    assert auth._load_secret(key) == key.encode()
    with pytest.raises(SystemExit, match="at least 32"):
        auth._load_secret("too-short")
    assert len(auth._load_secret("")) >= 32               # no variable: the server/.secret file, as before


def test_email_over_https_api(c, monkeypatch):
    nisha = login(c, "nisha@nexus.demo")
    calls = []

    class Resp:
        def __init__(self, code, body): self.status_code, self._b, self.text = code, body, str(body)
        def json(self): return self._b
    answer = {"r": Resp(201, {"messageId": "1"})}
    monkeypatch.setattr(mailer.httpx, "post", lambda url, **kw: calls.append((url, kw)) or answer["r"])
    mailer.MAIL_ENV.write_text("NEXUS_MAIL_API=brevo\nNEXUS_MAIL_FROM=Nexus <me@gmail.com>\n"
                               "NEXUS_SMTP_HOST=smtp.gmail.com\nNEXUS_SMTP_USER=me@gmail.com\nNEXUS_SMTP_PASSWORD=x\n", encoding="utf-8")
    try:
        st = c.get("/api/admin/email-status", headers=nisha).json()   # API chosen, key missing: not on yet
        assert st["smtp_configured"] is False and st["waiting_for_password"] and st["method"] == "brevo"
        mailer.MAIL_ENV.write_text(mailer.MAIL_ENV.read_text() + "NEXUS_MAIL_API_KEY=xkeysib-test\n", encoding="utf-8")
        st = c.get("/api/admin/email-status", headers=nisha).json()
        assert st["smtp_configured"] is True and st["host"] == "Brevo (HTTPS API)" and "key" not in str(st).lower().replace("api_key", "")
        out = c.post("/api/admin/users", headers=nisha, json={"name": "Api Mail", "email": "api.mail@nexus.demo", "role": "employee"}).json()
        assert out["delivery"] == "sent" and "temporary_password" not in out       # emailed, not shown
        url, kw = calls[-1]
        assert url == "https://api.brevo.com/v3/smtp/email" and kw["headers"]["api-key"] == "xkeysib-test"
        assert kw["json"]["sender"] == {"name": "Nexus", "email": "me@gmail.com"} and kw["json"]["to"] == [{"email": "api.mail@nexus.demo"}]
        assert "Temporary password" in kw["json"]["textContent"]
        # a sender the service has not verified: explained, and the admin sees the password instead
        answer["r"] = Resp(400, {"code": "invalid_parameter", "message": "sender is not valid"})
        r = c.post("/api/admin/email-test", headers=nisha, json={"to": "x@nexus.demo"}).json()
        assert r["delivery"] == "failed" and "Verify that address" in r["error"]
        # Resend uses a Bearer key and a "from" string
        mailer.MAIL_ENV.write_text("NEXUS_MAIL_API=resend\nNEXUS_MAIL_API_KEY=re_test\nNEXUS_MAIL_FROM=Nexus <me@x.io>\n", encoding="utf-8")
        answer["r"] = Resp(200, {"id": "1"})
        assert c.post("/api/admin/email-test", headers=nisha, json={"to": "y@nexus.demo"}).json()["delivery"] == "sent"
        url, kw = calls[-1]
        assert url == "https://api.resend.com/emails" and kw["headers"]["Authorization"] == "Bearer re_test" and kw["json"]["from"] == "Nexus <me@x.io>"
        mailer.MAIL_ENV.write_text("NEXUS_MAIL_API=sendgrid\n", encoding="utf-8")
        assert c.get("/api/admin/email-status", headers=nisha).json()["unknown_api"] == "sendgrid"
    finally:
        mailer.MAIL_ENV.unlink()


def test_render_backup_choice():
    """render/backup.py: which Litestream backup folder a fresh Render start restores, and which are tidied."""
    import importlib.util
    from pathlib import Path
    from datetime import datetime, timedelta, timezone
    spec = importlib.util.spec_from_file_location("render_backup", Path(__file__).resolve().parents[1] / "render" / "backup.py")
    b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)
    now = datetime(2026, 12, 10, tzinfo=timezone.utc)
    gens = {"old": now - timedelta(days=30), "b": now - timedelta(minutes=1), "c": now - timedelta(minutes=5)}
    assert b.latest({}) == ""                                  # empty bucket: start with a new database
    assert b.latest(gens) == "b"                               # no CURRENT yet: the newest files
    assert b.latest(gens, pointer="c") == "c"                  # CURRENT wins over a late write by an old instance
    assert b.latest(gens, pointer="gone") == "b"               # CURRENT folder missing: fall back
    gens.update({"x": now - timedelta(days=20), "y": now - timedelta(days=10)})
    gone = set(b.to_delete(gens, keep={"new", "c"}, keep_days=7, now=now))
    assert gone == {"old", "x"}                                # the 3 newest (b, c, y) and kept folders stay
    assert set(b.to_delete(gens, keep={"old"}, keep_days=7, now=now)) == {"x"}
