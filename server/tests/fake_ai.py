"""TEST-ONLY stand-in for the AI models, so the workflow tests (roles, tickets, revisions,
history, Excel import...) run on a machine with no model. The product never uses this:
the real server uses its built-in llama.cpp models. AI *quality* is checked by test_live_ai.py instead."""
from __future__ import annotations

import hashlib
import re

import numpy as np

from app import ai

_SYN = {"environment": "env", "environments": "env", "staging": "env", "servers": "env", "server": "env",
        "reserve": "book", "booking": "book", "lock": "book", "schedule": "book", "scheduler": "book",
        "release": "deploy", "deployment": "deploy", "tests": "test", "testing": "test", "qa": "test",
        "regression": "test", "clash": "collision", "clashes": "collision", "collisions": "collision"}
_STOP = set("a an the and or of to in on for with by from at as is are be this that it its we our so if into "
            "via when can should will would all their they not no do use using per about up out".split())


def fake_embed(text: str) -> tuple[list[float], str]:
    toks = [_SYN.get(w, w) for w in re.findall(r"[a-z0-9]+", text.lower()) if w not in _STOP and len(w) > 1]
    v = np.zeros(384, dtype=np.float32)
    for t in toks:
        h = int(hashlib.md5(t.encode()).hexdigest(), 16)
        v[h % 384] += 1 if (h >> 20) & 1 else -1
    n = np.linalg.norm(v)
    return (v / n if n else v).tolist(), "fake-embed"


def fake_llm_json(system: str, user: str, schema, max_tokens: int = 1100):
    crit = {"score": 6, "rationale": "Stub rationale citing the idea's own facts."}
    data = {
        "EvaluationOut": lambda: {**{k: crit for k in ai.CRITERIA_KEYS}, "summary": "Stub summary.",
                                  "recommendation": "revise", "needs_more_detail": False, "confidence": 0.7,
                                  "boardroom": {p: {"stance": "conditional", "points": ["Stub point."]}
                                                for p in ("architect", "business", "risk")}},
        "QuickScoreOut": lambda: {**{k: 6 for k in ai.CRITERIA_KEYS}, "needs_more_detail": False, "tip": "Add a baseline."},
        "SuggestionOut": lambda: {"suggested_title": "Legacy Unit-Test Generation Pilot", "refined_description": "Stub refined description.",
                                  "refined_expected_impact": "Raise coverage by 25 points in 6 weeks.", "mvp_scope": ["One module"],
                                  "risks": [{"risk": "Wrong asserts", "mitigation": "Human review"}], "edge_cases": ["Global state"],
                                  "success_metrics": [{"metric": "Coverage", "baseline": "20", "target": "45", "unit": "%", "period": "6 weeks"}]},
        "RelationsOut": lambda: {"relations": [{"idea_id": m, "kind": "shared_problem", "explanation": "Stub: same pain point.",
                                                "shared": ["stub"]} for m in re.findall(r"^- (\S+) \(", user, re.M)]},
        "FusionOut": lambda: {"title": "Stub Fusion", "description": "Combined stub.", "expected_impact": "Stub impact.",
                              "mvp_scope": ["a"], "phases": [{"name": "Pilot", "scope": "one team"}], "risks": ["scope"],
                              "success_metrics": ["m"], "contributions": [{"idea_id": "x", "contribution": "y"}]},
        "TwinAssumptionsOut": lambda: {"employees_affected": 20, "hours_saved_per_employee_week": 1, "adoption_rate": 0.7,
                                       "hourly_cost": 40, "implementation_cost": 10000, "annual_run_cost": 1000,
                                       "rationale": "Stub estimate."},
        "StructuredIdea": lambda: {"title": "Stub", "department": "QA", "description": user, "expected_impact": ""},
    }[schema.__name__]()
    return schema.model_validate(data), "fake-llm"


REAL = {"embed": ai.embed, "llm_json": ai.llm_json}


def install():
    ai.embed = fake_embed
    ai.llm_json = fake_llm_json
    ai.CANDIDATE_MIN_SIM = ai.PREVIEW_MIN_SIM = 0.20   # calibrated for the stub embedding only
