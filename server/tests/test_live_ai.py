r"""Live AI quality checks against the REAL models (the built-in llama.cpp server models).
Run:  $env:NEXUS_LIVE_AI="1"; server\.venv\Scripts\python -m pytest -q server\tests\test_live_ai.py
Skipped automatically when NEXUS_LIVE_AI is not set or no model is reachable."""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
pytestmark = pytest.mark.skipif(os.environ.get("NEXUS_LIVE_AI") != "1", reason="set NEXUS_LIVE_AI=1 to call real models")

from app import ai  # noqa: E402
from app.seed import IDEAS  # noqa: E402


@pytest.fixture(scope="module")
def ideas():
    ai.runtime.boot()   # downloads (first time) and starts the built-in models; blocks until ready
    st = ai.ai_status()
    if not st["ready"]:
        pytest.skip("AI not ready: " + "; ".join(st["missing"]))
    return {r[0]: {"title": r[1], "department": r[2], "description": r[3], "expected_impact": r[4]} for r in IDEAS}


def test_ranking_sanity(ideas):
    tot = {k: ai.evaluate(i["title"], i["department"], i["description"], i["expected_impact"])["weighted_total"]
           for k, i in ideas.items() if k in ("IDEA-004", "IDEA-006", "IDEA-007", "IDEA-008")}
    print(tot)
    assert tot["IDEA-006"] < tot["IDEA-004"] and tot["IDEA-008"] < tot["IDEA-007"]
    assert tot["IDEA-006"] < 55 and tot["IDEA-008"] < 55


def test_vague_idea_flagged(ideas):
    i = ideas["IDEA-008"]
    ev = ai.evaluate(i["title"], i["department"], i["description"], i["expected_impact"])
    assert ev["recommendation"] in ("revise", "park", "reject") and ev["flags"]


def test_staging_cluster_and_no_false_match(ideas):
    vec = {k: ai.embed(f"{i['title']}. {i['description']} {i['expected_impact']}")[0] for k, i in ideas.items()}
    top = dict(ai.cosine_top(vec["IDEA-001"], [(k, v) for k, v in vec.items() if k != "IDEA-001"], k=7))
    assert top["IDEA-002"] >= ai.CANDIDATE_MIN_SIM and top["IDEA-003"] >= ai.CANDIDATE_MIN_SIM
    cands = [dict(id=k, similarity=s, **{f: ideas[k][f] for f in ("title", "department", "description", "expected_impact")})
             for k, s in ai.cosine_top(vec["IDEA-006"], [(k, v) for k, v in vec.items() if k != "IDEA-006"], k=3)]
    rels, _ = ai.classify_relations(dict(id="IDEA-006", **{f: ideas["IDEA-006"][f] for f in ("title", "department", "description", "expected_impact")}), cands)
    assert rels == []  # the coffee machine overlaps with nothing
