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
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
sys.path.insert(0, os.path.dirname(__file__))
import fake_ai  # noqa: E402

fake_ai.install()

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


@pytest.fixture(scope="module")
def c():
    with TestClient(app) as client:
        h = login(client, "nisha@nexus.demo")
        for _ in range(120):
            if all(i["ai_status"] == "ready" for i in client.get("/api/ideas", headers=h).json()):
                break
            time.sleep(0.5)
        yield client


def login(c, email):
    return {"Authorization": "Bearer " + c.post("/api/auth/login", json={"email": email}).json()["token"]}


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


def test_m5_execute_and_measure(c):
    emp, adm = login(c, "meera@nexus.demo"), login(c, "nisha@nexus.demo")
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
    # only the built-in open-source models: no cloud provider or API key path exists
    assert not any(hasattr(ai, n) for n in ("GROQ_KEY", "groq_json", "providers", "LLM_ORDER"))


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
    # re-running analysis and saving the twin: author or staff
    assert c.post("/api/ideas/IDEA-005/analyze", headers=aarav).status_code == 403
    assert c.put("/api/ideas/IDEA-005/twin", headers=aarav, json={}).status_code == 403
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
    r = c.post("/api/auth/login", json={"email": "nisha@nexus.demo"}).json()
    assert r["expires_at"] and r["session_hours"] > 0
    h = {"Authorization": f"Bearer {r['token']}"}
    assert c.get("/api/me", headers=h).json()["expires_at"] == r["expires_at"]
    uid, iat, _ = r["token"].split(".")
    later = int(iat) + main.SESSION_SECONDS + 1
    monkeypatch.setattr(main.time, "time", lambda: later)
    res = c.get("/api/me", headers=h)
    assert res.status_code == 401 and "expired" in res.json()["detail"].lower()
    # a forged login time does not help: the signature covers it
    forged = f"{uid}.{later}.{r['token'].split('.')[2]}"
    assert c.get("/api/me", headers={"Authorization": f"Bearer {forged}"}).status_code == 401
    # the live socket closes an expired session with code 4401
    from starlette.websockets import WebSocketDisconnect
    with c.websocket_connect(f"/ws?token={r['token']}") as ws:
        try:
            ws.receive_text()
            assert False, "expired socket should be closed"
        except WebSocketDisconnect as e:
            assert e.code == 4401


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
    h = c.post("/api/auth/login", json={"email": "aarav@nexus.demo"}).json()["token"]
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
    tok = c.post("/api/auth/login", json={"email": "aarav@nexus.demo"}).json()["token"]
    desktop = c.get("/api/import/template", headers={"Authorization": f"Bearer {tok}"})
    web = c.post("/api/import/template", data={"token": tok})
    assert desktop.status_code == web.status_code == 200
    assert "attachment" in web.headers["content-disposition"] and web.content[:2] == b"PK"
    assert c.post("/api/import/template", data={"token": "1.1.bad"}).status_code == 401
    assert c.post("/api/import/template").status_code == 401
