"""AI layer: every judgement comes from a model. There is no rule engine and no hardcoded fallback.

Which model answers is chosen per service on the web portal's AI Settings page (aiconfig.py):
  local (default)  the built-in llama.cpp runtime (app/runtime.py): Qwen3-4B-Instruct-2507 for every
                   judgement and all writing, all-MiniLM-L6-v2 for embeddings, Whisper for speech.
                   No cloud service, no API key, and no idea text leaves the server.
  a provider       any API in the OpenAI format (OpenAI, Gemini, Groq, OpenRouter, Mistral, DeepSeek,
                   Ollama...), with an API key. Idea text, or the recording, is sent to that provider.

If no model can answer, the call raises AIUnavailable. The job is marked failed with that
message and can be re-run once a model is available. Nothing is made up locally.

Accuracy design:
  1. Anchored rubric in the prompt (the score levels the model must use).
  2. JSON-schema constrained output at temperature 0 (local: llama.cpp grammar and a fixed seed;
     a provider that refuses the schema gets plain JSON mode with the schema in the prompt).
  3. Pydantic validation and one repair retry on a malformed answer.
  4. Python only does arithmetic on the model's scores (weighted total, ROI maths).
"""
from __future__ import annotations

import base64
import io
import json
import re
import threading
import time
import wave
from typing import Literal

import httpx
import numpy as np
from pydantic import BaseModel, Field, ValidationError, confloat, conint, create_model

from . import aiconfig, runtime

LLM_TIMEOUT = 300
# Embedding search only picks candidates; the model then decides whether they really overlap.
# all-MiniLM-L6-v2 on the organiser set: staging trio 0.48-0.53, every other pair <= 0.42.
CANDIDATE_MIN_SIM = 0.40   # sent to the AI to judge
PREVIEW_MIN_SIM = 0.45     # shown while typing
HIGH_SIM = 0.60

_gen_lock = threading.Lock()   # CPU box: one local generation at a time
RETRY_STATUS = (429, 500, 502, 503, 504)   # provider rate limit or passing error: wait and try again


class AIUnavailable(RuntimeError):
    """No model could produce a valid answer."""


# Weights come from the problem statement; Python applies them to the model's scores.
CRITERIA = [
    ("business_impact", "Business impact", 0.30),
    ("technical_feasibility", "Technical feasibility", 0.25),
    ("cost_efficiency", "Cost efficiency", 0.20),
    ("strategic_alignment", "Strategic alignment", 0.15),
    ("risk_manageability", "Risk manageability", 0.10),
]
CRITERIA_KEYS = [c[0] for c in CRITERIA]

RUBRIC = """First list the concrete facts the submitter actually gave (who uses it, what changes, numbers) and what is
missing. Score ONLY from those facts: never give credit for benefits the submitter did not state. A submission
without a concrete user, workflow and measurable outcome is vague: set needs_more_detail=true, and then no
criterion may score above 4 except risk_manageability.
Score each criterion 1-10 using these anchors (be strict; 5 = average idea):
business_impact: 9-10 measurable, large recurring savings/revenue or compliance across many teams; 6-8 clear quantified benefit for a team or process; 3-5 plausible but unquantified or small; 1-2 negligible or comfort-only.
technical_feasibility: 9-10 proven tech, small scope, few integrations; 6-8 doable with known tools, some integrations; 3-5 several hard integrations or unclear requirements; 1-2 unclear what to build.
cost_efficiency: 9-10 tiny build/run cost vs benefit; 6-8 moderate cost, clear payback; 3-5 cost roughly equals benefit or unknown; 1-2 expensive with little return.
strategic_alignment: 9-10 directly serves delivery quality, compliance, client billing or engineering velocity; 6-8 supports an internal team goal; 3-5 indirect; 1-2 unrelated to business goals.
risk_manageability: 9-10 read-only/advisory, easily reversible; 6-8 some operational risk with obvious mitigations; 3-5 touches sensitive data, production or money; 1-2 high chance of serious harm.
Rationale: one short sentence (max 30 words) citing the idea's own facts. Never invent numbers.
recommendation: approve (strong, ready for review), revise (promising but needs detail or fixes), park (valid but not now), reject (little value).
needs_more_detail: true when the submission is too vague to evaluate fairly.
confidence: 0-1, how well the submission's own facts support your scores (low when it is vague or unquantified)."""


# ----------------------------------------------------------------- schemas
class CriterionOut(BaseModel):
    score: conint(ge=1, le=10)
    rationale: str = Field(min_length=8, max_length=240)


class Perspective(BaseModel):
    stance: Literal["support", "conditional", "oppose"]
    points: list[str] = Field(min_length=1, max_length=2)


class BoardroomOut(BaseModel):
    architect: Perspective
    business: Perspective
    risk: Perspective
    agreements: list[str] = Field(default_factory=list, max_length=2)
    disagreements: list[str] = Field(default_factory=list, max_length=2)
    approval_conditions: list[str] = Field(default_factory=list, max_length=3)
    evidence_gaps: list[str] = Field(default_factory=list, max_length=3)


class EvaluationOut(BaseModel):
    # evidence first: the model commits to what was actually stated before it scores
    facts_stated: list[str] = Field(default_factory=list, max_length=5)
    missing_information: list[str] = Field(default_factory=list, max_length=4)
    needs_more_detail: bool
    business_impact: CriterionOut
    technical_feasibility: CriterionOut
    cost_efficiency: CriterionOut
    strategic_alignment: CriterionOut
    risk_manageability: CriterionOut
    summary: str = Field(max_length=300)
    recommendation: Literal["approve", "revise", "park", "reject"]
    confidence: confloat(ge=0, le=1)
    boardroom: BoardroomOut


class QuickScoreOut(BaseModel):
    needs_more_detail: bool
    business_impact: conint(ge=1, le=10)
    technical_feasibility: conint(ge=1, le=10)
    cost_efficiency: conint(ge=1, le=10)
    strategic_alignment: conint(ge=1, le=10)
    risk_manageability: conint(ge=1, le=10)
    tip: str = Field(max_length=200, description="one short, concrete tip to improve the idea")


class RiskOut(BaseModel):
    risk: str
    mitigation: str


class MetricOut(BaseModel):
    metric: str
    baseline: str
    target: str
    unit: str
    period: str


class SuggestionOut(BaseModel):
    suggested_title: str
    refined_description: str
    refined_expected_impact: str
    mvp_scope: list[str] = Field(min_length=1, max_length=6)
    out_of_scope: list[str] = Field(default_factory=list, max_length=5)
    risks: list[RiskOut] = Field(default_factory=list, max_length=5)
    edge_cases: list[str] = Field(default_factory=list, max_length=5)
    success_metrics: list[MetricOut] = Field(min_length=1, max_length=4)
    next_steps: list[str] = Field(default_factory=list, max_length=5)
    clarifying_questions: list[str] = Field(default_factory=list, max_length=4)


class PhaseOut(BaseModel):
    name: str
    scope: str


class ContributionOut(BaseModel):
    idea_id: str
    contribution: str


class FusionOut(BaseModel):
    title: str
    description: str
    expected_impact: str
    mvp_scope: list[str]
    phases: list[PhaseOut]
    risks: list[str]
    success_metrics: list[str]
    contributions: list[ContributionOut]


class StructuredIdea(BaseModel):
    title: str
    department: str
    description: str
    expected_impact: str


class TwinAssumptionsOut(BaseModel):
    employees_affected: conint(ge=1, le=100000)
    hours_saved_per_employee_week: confloat(ge=0, le=40)
    adoption_rate: confloat(ge=0, le=1)
    hourly_cost: confloat(ge=1, le=1000)
    implementation_cost: confloat(ge=0)
    annual_run_cost: confloat(ge=0)
    rationale: str = Field(max_length=400)


# ----------------------------------------------------------------- model access
def _cfg(service: str, cfg: dict | None = None) -> dict:
    return cfg or aiconfig.get(service)


def ready(service: str, cfg: dict | None = None) -> bool:
    """Can this service ("chat", "embed" or "speech") answer now?"""
    c = _cfg(service, cfg)
    if c["provider"] == "local":
        return runtime.ENABLED if service == "speech" else runtime.ready(service)   # Whisper loads on first use
    return bool(c["model"]) and (bool(c["api_key"]) or aiconfig.PRESETS[c["provider"]]["key"] is not True)


def model_name() -> str:
    c = aiconfig.get("chat")
    return runtime.MANIFEST["models"]["server-chat"]["file"] if c["provider"] == "local" else c["model"]


def embed_model_name() -> str:
    """Saved with each idea's vector: when it changes, ideas are embedded again on their next check."""
    c = aiconfig.get("embed")
    return runtime.MANIFEST["models"]["server-embed"]["file"] if c["provider"] == "local" else f"{c['provider']}:{c['model']}"


def _unready_hint(service: str) -> str:
    c = aiconfig.get(service)
    if c["provider"] != "local":
        name = aiconfig.label(c["provider"])
        if c["key_unreadable"]:
            return f"the saved {name} API key can no longer be read; enter it again on AI Settings"
        if not c["model"]:
            return f"no {name} model is chosen on AI Settings"
        return f"no {name} API key is set on AI Settings"
    st = runtime.state
    if not runtime.ENABLED:
        if runtime.HOSTED:
            return "no AI provider is set up yet; an admin must choose one (e.g. Google Gemini) and enter its API key on AI Settings"
        return f"the built-in AI is {runtime.DISABLED_REASON}; an admin must choose a provider (e.g. Gemini) on AI Settings"
    if st["phase"] == "downloading":
        return f"the built-in AI is still downloading ({st['detail']}, {st['progress'] or 0}%)"
    if st["phase"] in ("loading", "idle", "restarting"):
        return "the built-in AI is starting"
    if st["error"]:
        return f"the built-in AI failed to start: {st['error']}"
    return "the built-in AI is not ready"


HOSTED_SETUP = ("AI is not set up yet. On a local install Nexus uses its own built-in AI; this hosted server needs an "
                "AI provider instead. An admin chooses one (e.g. Google Gemini) and enters its API key on AI Settings.")


def ai_status() -> dict:
    missing = []
    if not ready("chat"):
        missing.append("the text model (" + _unready_hint("chat") + ")")
    if not ready("embed"):
        missing.append("the embedding model (" + _unready_hint("embed") + ")")
    # hosted and still on the built-in AI: one plain message instead of the same reason per service
    hosted_setup = bool(missing) and runtime.HOSTED and any(aiconfig.is_local(s) and not ready(s) for s in ("chat", "embed"))
    return {
        "providers": {svc: aiconfig.get(svc)["provider"] for svc in aiconfig.SERVICES},
        "runtime": runtime.status(),
        "generation_model": model_name() if ready("chat") else None,
        "embedding_model": embed_model_name() if ready("embed") else None,
        "speech_ready": ready("speech"),
        "ready": not missing,
        "missing": missing,
        "mode": "AI ready" if not missing else HOSTED_SETUP if hosted_setup else "AI unavailable: needs " + "; ".join(missing),
    }


class ProviderError(RuntimeError):
    """The model server answered with an HTTP error."""

    def __init__(self, status: int, text: str):
        super().__init__(f"HTTP {status}: {text}")
        self.status, self.text = status, text


def _post(service: str, path: str, cfg: dict | None = None, timeout: float = LLM_TIMEOUT, **kw) -> dict:
    """POST to the service's model server (`kw`: json=, or data= and files=). Retries rate limits and
    passing errors, up to 4 tries."""
    c = _cfg(service, cfg)
    if c["provider"] == "local":
        kind = "embed" if service == "embed" else "chat"
        url, headers = f"{runtime.url(kind)}/v1{path}", {}
        lock = _gen_lock if kind == "chat" else None   # embeddings never wait behind a long generation
    else:
        url, lock = f"{c['base_url']}{path}", None
        headers = {"Authorization": f"Bearer {c['api_key']}"} if c["api_key"] else {}
    for attempt in range(4):
        if lock:
            with lock:
                r = httpx.post(url, headers=headers, timeout=timeout, **kw)
        else:
            r = httpx.post(url, headers=headers, timeout=timeout, **kw)
        if r.status_code not in RETRY_STATUS or attempt == 3:
            break
        wait = r.headers.get("retry-after", "")
        time.sleep(min(30.0, float(wait)) if wait.isdigit() else 2.0 * 2 ** attempt)   # 2, 4, 8 s
    if r.status_code >= 400:
        raise ProviderError(r.status_code, r.text[:400])
    return r.json()


def _complete(body: dict, cfg: dict | None = None, service: str = "chat") -> str:
    """One chat completion; returns the reply text."""
    c = _cfg(service, cfg)
    if c["provider"] != "local":
        # llama.cpp-only sampling options out; no max_tokens, because "thinking" models spend part of it
        # on reasoning and some models allow fewer tokens than others: the provider's own limit applies
        body = {k: v for k, v in body.items() if k not in ("seed", "top_k", "top_p", "max_tokens")}
        body["model"] = c["model"]
    try:
        out = _post(service, "/chat/completions", c, json=body)
    except ProviderError as e:
        if not (c["provider"] != "local" and e.status == 400 and "temperature" in e.text and "temperature" in body):
            raise
        # some reasoning models accept only their default temperature
        out = _post(service, "/chat/completions", c, json={k: v for k, v in body.items() if k != "temperature"})
    content = out["choices"][0]["message"].get("content") or ""
    return re.sub(r"<think>.*?</think>", "", content, flags=re.S).strip()


_PLAIN_JSON: set[str] = set()   # provider + model + schema combinations that refused the schema


def _with_schema_in_prompt(messages: list[dict], schema: dict) -> list[dict]:
    rule = "Reply with one JSON object that matches this JSON schema, and nothing else:\n" + json.dumps(schema)
    if messages and messages[0]["role"] == "system":
        return [{**messages[0], "content": messages[0]["content"] + "\n\n" + rule}, *messages[1:]]
    return [{"role": "system", "content": rule}, *messages]


def _complete_json(messages: list[dict], schema: dict, name: str, body: dict, cfg: dict | None = None) -> str:
    """A completion forced to `schema`. Local: llama.cpp grammar. Provider: its structured output; if it
    refuses the schema (many accept only part of JSON Schema), plain JSON mode with the schema in the
    prompt, which Pydantic then checks."""
    c = _cfg("chat", cfg)
    plain = {**body, "messages": _with_schema_in_prompt(messages, schema), "response_format": {"type": "json_object"}}
    tag = f"{c['provider']}|{c['base_url']}|{c['model']}|{name}"
    if c["provider"] != "local" and tag in _PLAIN_JSON:
        return _complete(plain, c)
    try:
        return _complete({**body, "messages": messages,
                          "response_format": {"type": "json_schema", "json_schema": {"name": name, "schema": schema}}}, c)
    except ProviderError as e:
        if c["provider"] == "local" or e.status not in (400, 422):
            raise
        content = _complete(plain, c)   # raises again if the error was not about the schema (e.g. a bad key)
        _PLAIN_JSON.add(tag)
        return content


def _inline(schema: dict) -> dict:
    """Resolve $ref/$defs into a flat JSON schema for llama.cpp."""
    defs = schema.get("$defs", {})

    def walk(n):
        if isinstance(n, dict):
            if "$ref" in n:
                return walk(defs[n["$ref"].split("/")[-1]])
            return {k: walk(v) for k, v in n.items() if k != "$defs"}
        if isinstance(n, list):
            return [walk(x) for x in n]
        return n
    return walk(schema)


def _clean(content: str) -> str:
    content = re.sub(r"<think>.*?</think>", "", content, flags=re.S).strip()
    m = re.search(r"\{.*\}", content, flags=re.S)
    return m.group(0) if m else content


def json_call(system: str, user: str, schema: type[BaseModel], max_tokens: int = 1100) -> BaseModel:
    """Schema-constrained generation on the chat service's model, with one repair retry."""
    sch = _inline(schema.model_json_schema())
    msgs = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    last_err = ""
    for _ in range(2):
        if last_err:
            msgs = msgs + [{"role": "user", "content":
                            f"Your previous answer was invalid: {last_err[:300]}. Return only valid JSON for the schema."}]
        content = _complete_json(msgs, sch, schema.__name__,
                                 {"temperature": 0, "seed": 42, "max_tokens": max_tokens, "top_k": 20, "top_p": 0.8})
        try:
            return schema.model_validate_json(_clean(content))
        except ValidationError as e:
            last_err = str(e)
    raise ValueError(f"model output failed validation twice: {last_err[:200]}")


def llm_json(system: str, user: str, schema: type[BaseModel], max_tokens: int = 1100) -> tuple[BaseModel, str]:
    """Ask the chat service's model. Raises AIUnavailable when it is not ready or fails."""
    if not ready("chat"):
        raise AIUnavailable(f"No AI model available yet: {_unready_hint('chat')}.")
    try:
        return json_call(system, user, schema, max_tokens), model_name()
    except Exception as e:
        raise AIUnavailable(f"The AI model failed: {type(e).__name__}: {str(e)[:200]}") from e


# ----------------------------------------------------------------- embeddings
def _embed_raw(text: str, cfg: dict | None = None) -> list[float]:
    c = _cfg("embed", cfg)
    # all-MiniLM-L6-v2 reads up to 512 tokens; ~1500 chars keeps title, description and impact
    body = {"input": text[:1500]} if c["provider"] == "local" else {"model": c["model"], "input": text[:8000]}
    return _post("embed", "/embeddings", c, timeout=60, json=body)["data"][0]["embedding"]


def embed(text: str) -> tuple[list[float], str]:
    if not ready("embed"):
        raise AIUnavailable(f"Embedding model not available: {_unready_hint('embed')}.")
    try:
        v = np.array(_embed_raw(text), dtype=np.float32)
    except Exception as e:
        raise AIUnavailable(f"Embedding failed: {e}") from e
    return (v / (np.linalg.norm(v) or 1)).tolist(), embed_model_name()


def cosine_top(query: list[float], items: list[tuple[str, list[float]]], k: int = 6) -> list[tuple[str, float]]:
    if not items:
        return []
    q = np.array(query, dtype=np.float32)
    m = np.array([v for _, v in items], dtype=np.float32)
    sims = m @ q / (np.linalg.norm(m, axis=1) * (np.linalg.norm(q) or 1) + 1e-9)
    order = np.argsort(-sims)[:k]
    return [(items[i][0], float(sims[i])) for i in order]


# ----------------------------------------------------------------- prompts
EVAL_SYSTEM = ("You are Nexus, a strict, evidence-based innovation review board for an IT services company. "
               "Return JSON only.\n" + RUBRIC)
SUGGEST_SYSTEM = ("You are Nexus Idea Studio. Turn employee ideas into crisp, bounded, testable proposals. "
                  "Prefer a small MVP pilot. Metrics must have baseline, target, unit and period. "
                  "Do not invent facts about the company; put unknowns in clarifying_questions. JSON only.")


def eval_messages(title: str, department: str, description: str, impact: str,
                  related: list[dict] | None = None) -> tuple[str, str]:
    """Single source of truth for the evaluation prompt (server AND fine-tuning dataset)."""
    ctx = ""
    if related:
        ctx = "\nRelated existing ideas (for context, do not score them): " + "; ".join(
            f"{r['id']}: {r['title']}" for r in related[:3])
    user = (f"Idea title: {title}\nDepartment: {department}\nDescription: {description}\n"
            f"Expected impact (as claimed by submitter): {impact}{ctx}\n\n"
            "Evaluate it. Then run an AI Boardroom: an enterprise architect, a business owner and a "
            "risk/security officer each give a stance and up to 3 points; list agreements, "
            "disagreements, approval conditions and evidence gaps. Recommendation is advisory only.")
    return EVAL_SYSTEM, user


def suggest_messages(title: str, department: str, description: str, impact: str, weak: str = "") -> tuple[str, str]:
    return SUGGEST_SYSTEM, f"Title: {title}\nDepartment: {department}\nDescription: {description}\nExpected impact: {impact}\n{weak}"


def weighted_total(scores: dict[str, int]) -> float:
    return round(sum(scores[k] * w for k, _, w in CRITERIA) * 10, 1)  # 0-100


# ----------------------------------------------------------------- evaluation
def evaluate(title: str, department: str, description: str, impact: str,
             related: list[dict] | None = None) -> dict:
    started = time.time()
    out, model = llm_json(*eval_messages(title, department, description, impact, related), EvaluationOut)
    scores = {k: getattr(out, k).score for k in CRITERIA_KEYS}
    flags = ["Submission is vague: run AI improvement suggestions before review"] if out.needs_more_detail else []
    return {
        "scores": [{"key": k, "label": label, "weight": w, "score": scores[k],
                    "rationale": getattr(out, k).rationale} for k, label, w in CRITERIA],
        "weighted_total": weighted_total(scores), "summary": out.summary,
        "recommendation": out.recommendation,
        "boardroom": {**out.boardroom.model_dump(), "facts_stated": out.facts_stated,
                      "evidence_gaps": list(dict.fromkeys(out.boardroom.evidence_gaps + out.missing_information))[:5]},
        "confidence": round(float(out.confidence), 2), "flags": flags, "model": model,
        "latency_ms": int((time.time() - started) * 1000),
    }


def quick_score(title: str, department: str, description: str, impact: str) -> dict:
    """Short AI pre-score shown while the employee is still typing."""
    out, model = llm_json(
        "You are Nexus. Give a fast first-pass score of an idea draft. Return JSON only.\n" + RUBRIC,
        f"Idea title: {title}\nDepartment: {department}\nDescription: {description}\nExpected impact: {impact}",
        QuickScoreOut, max_tokens=300)
    scores = {k: getattr(out, k) for k in CRITERIA_KEYS}
    return {"quick_score": weighted_total(scores), "vague": out.needs_more_detail, "tip": out.tip, "model": model}


# ----------------------------------------------------------------- suggestions
def suggest(title: str, department: str, description: str, impact: str, evaluation: dict | None = None) -> tuple[dict, str]:
    weak = ""
    if evaluation:
        low = sorted(evaluation["scores"], key=lambda s: s["score"])[:2]
        weak = "Weakest criteria to fix: " + "; ".join(f"{s['label']} ({s['score']}/10): {s['rationale']}" for s in low)
    out, model = llm_json(*suggest_messages(title, department, description, impact, weak), SuggestionOut, max_tokens=1200)
    return out.model_dump(), model


# ----------------------------------------------------------------- overlap
RELATION_KIND = Literal["duplicate", "complementary", "shared_problem", "dependency", "conflict", "unrelated"]


def _relations_schema(ids: list[str]) -> type[BaseModel]:
    """One entry per candidate, and idea_id can only be a candidate's id (the grammar enforces both).
    Shared elements and the explanation come before the label, so the model reasons first."""
    rel = create_model("Relation",
                       idea_id=(Literal[tuple(ids)], ...),
                       shared=(list[str], Field(default_factory=list, max_length=5)),
                       explanation=(str, Field(max_length=400)),
                       kind=(RELATION_KIND, ...))
    return create_model("RelationsOut", relations=(list[rel], Field(min_length=len(ids), max_length=len(ids))))


def classify_relations(idea: dict, candidates: list[dict]) -> tuple[list[dict], str]:
    """candidates come from embedding search; the model decides what (if anything) the overlap is."""
    if not candidates:
        return [], "none"
    ids = [c["id"] for c in candidates]
    listing = "\n".join(f"- {c['id']} ({c['department']}): {c['title']} - {c['description']} Impact: {c['expected_impact']}"
                        for c in candidates)
    out, model = llm_json(
        "You compare a new employee idea with existing ideas. For EACH existing idea, in the order given, "
        "list up to 5 concrete shared elements, explain the overlap in one or two sentences, then choose the kind:\n"
        "- duplicate: the same problem solved in essentially the same way, even if the wording, chat tool, "
        "platform, team or small details differ. A reviewer would merge them.\n"
        "- shared_problem: the same pain, but a clearly different approach.\n"
        "- complementary: different problems or parts whose solutions combine well.\n"
        "- dependency: one needs the other. conflict: they contradict.\n"
        "- unrelated: they only share generic words.\n"
        "Set idea_id to the EXISTING idea's id. JSON only.",
        f"NEW IDEA: {idea['title']} - {idea['description']} Impact: {idea['expected_impact']}\n\n"
        f"EXISTING IDEAS to compare with ({', '.join(ids)}):\n{listing}", _relations_schema(ids), max_tokens=1000)
    by = {r.idea_id: r for r in out.relations}
    res = []
    for c in candidates:
        r = by.get(c["id"])
        if r and r.kind != "unrelated":
            res.append({"id": c["id"], "kind": r.kind, "explanation": r.explanation,
                        "shared": r.shared, "similarity": c["similarity"]})
    return res, model


# ----------------------------------------------------------------- fusion
def fuse(ideas: list[dict]) -> tuple[dict, str]:
    listing = "\n".join(f"- {i['id']} ({i['department']}): {i['title']} - {i['description']} Impact: {i['expected_impact']}" for i in ideas)
    out, model = llm_json(
        "You are the Nexus Idea Fusion Engine. Combine complementary employee ideas into ONE coherent "
        "proposal with a short product name, an MVP, 2-3 phases, risks and measurable success metrics. "
        "Credit every source idea in contributions. Never drop a source idea's key capability. JSON only.",
        listing, FusionOut, max_tokens=1300)
    return out.model_dump(), model


# ----------------------------------------------------------------- speech -> idea
def structure_transcript(text: str, department_hint: str = "") -> StructuredIdea:
    out, _ = llm_json(
        "Convert an employee's spoken idea into a structured submission. Keep their meaning; do not "
        "invent numbers. Title max 8 words. JSON only.",
        f"Department hint: {department_hint}\nTranscript: {text}", StructuredIdea, max_tokens=500)
    return out


# ----------------------------------------------------------------- generic chat (agent + ask)
def chat(messages: list[dict], want_json: bool = True, json_schema: dict | None = None, max_tokens: int = 2500) -> dict:
    """Free-form chat on the chat service's model (server-side coding agent, Ask AI)."""
    if not ready("chat"):
        raise AIUnavailable(f"No chat model available: {_unready_hint('chat')}.")
    body = {"temperature": 0.1, "max_tokens": max_tokens}
    try:
        if json_schema:
            content = _complete_json(messages, json_schema, "AgentReply", body)
        else:
            content = _complete({**body, "messages": messages,
                                 **({"response_format": {"type": "json_object"}} if want_json else {})})
    except Exception as e:
        raise AIUnavailable(f"The AI model failed: {e}") from e
    return {"content": content, "provider": aiconfig.get("chat")["provider"], "model": model_name()}


# ----------------------------------------------------------------- speech-to-text on a provider
def _wav(samples: np.ndarray) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    return buf.getvalue()


def _transcribe_raw(samples: np.ndarray, cfg: dict | None = None) -> str:
    c = _cfg("speech", cfg)
    wav = _wav(samples)
    if aiconfig.speech_mode(c["provider"]) == "chat_audio":   # e.g. Gemini: the recording goes to the chat model
        return _complete({"temperature": 0, "messages": [{"role": "user", "content": [
            {"type": "text", "text": "Transcribe this English speech word for word. Reply with the transcript "
                                     "only, no labels or comments. If nobody speaks, reply with nothing."},
            {"type": "input_audio", "input_audio": {"data": base64.b64encode(wav).decode(), "format": "wav"}},
        ]}]}, c, service="speech")
    out = _post("speech", "/audio/transcriptions", c, data={"model": c["model"], "language": "en"},
                files={"file": ("speech.wav", wav, "audio/wav")})
    return (out.get("text") or "").strip()


def transcribe(samples: np.ndarray) -> str:
    """Speech-to-text on the speech service's provider, from 16 kHz mono samples. (The built-in
    provider uses Whisper inside the server instead: main.py.)"""
    if not ready("speech"):
        raise AIUnavailable(f"Speech-to-text not available: {_unready_hint('speech')}.")
    try:
        return _transcribe_raw(samples)
    except Exception as e:
        raise AIUnavailable(f"Speech-to-text failed: {type(e).__name__}: {str(e)[:200]}") from e


# ----------------------------------------------------------------- AI Settings: test a provider
def check_provider(service: str, cfg: dict) -> dict:
    """Before saving: list the provider's models and make one small request with these settings."""
    if cfg["provider"] == "local":
        st = runtime.status()
        return {"ok": True, "models": [], "detail": f"Built-in models: {st['phase']}" + (f" ({st['error']})" if st["error"] else "")}
    models: list[str] = []
    try:
        headers = {"Authorization": f"Bearer {cfg['api_key']}"} if cfg["api_key"] else {}
        r = httpx.get(f"{cfg['base_url']}/models", headers=headers, timeout=20)
        if r.status_code < 400:
            models = sorted({str(m.get("id", "")).removeprefix("models/") for m in r.json().get("data", []) if m.get("id")})[:500]
    except Exception:
        pass   # not every provider lists its models; the request below is the real test
    if not cfg["model"]:
        return {"ok": bool(models), "models": models,
                "detail": f"Connected: {len(models)} models available. Choose one, then test again." if models
                else "Could not list models. Check the address and the API key, or type the model name."}
    try:
        t = time.time()
        if service == "chat":
            reply = _complete({"temperature": 0, "messages": [{"role": "user", "content": "Reply with the word OK."}]}, cfg)
            detail = f"{cfg['model']} answered \"{reply[:40]}\""
        elif service == "embed":
            detail = f"{cfg['model']} returned a vector of {len(_embed_raw('Nexus connection test', cfg))} numbers"
        else:
            _transcribe_raw(np.zeros(8000, dtype=np.float32), cfg)   # half a second of silence
            detail = f"{cfg['model']} accepted a test recording"
        return {"ok": True, "models": models, "detail": f"{detail} in {time.time() - t:.1f} s."}
    except ProviderError as e:
        return {"ok": False, "models": models, "detail": f"The provider refused the request ({e})"}
    except Exception as e:
        return {"ok": False, "models": models, "detail": f"Could not reach the provider: {type(e).__name__}: {str(e)[:200]}"}


# ----------------------------------------------------------------- digital twin
TWIN_KEYS = ["employees_affected", "hours_saved_per_employee_week", "adoption_rate", "hourly_cost",
             "implementation_cost", "annual_run_cost"]


def digital_twin(a: dict) -> dict:
    """Pure arithmetic over the assumptions (AI-proposed or user-edited). Never presented as realized impact."""
    missing = [k for k in TWIN_KEYS if a.get(k) in (None, "")]
    if missing:
        raise ValueError("Missing twin assumptions: " + ", ".join(missing))
    emp = float(a["employees_affected"])
    hrs = float(a["hours_saved_per_employee_week"])
    adopt = float(a["adoption_rate"])
    rate = float(a["hourly_cost"])
    build = float(a["implementation_cost"])
    run = float(a["annual_run_cost"])
    weeks = float(a.get("working_weeks") or 46)  # calendar working weeks per year, editable
    out = {}
    for name, mult in (("conservative", 0.6), ("expected", 1.0), ("optimistic", 1.3)):
        ad = min(1.0, adopt * mult)
        hours = emp * hrs * weeks * ad
        value = hours * rate
        net = value - run
        roi = (net - build) / build if build else 0
        payback = (build / (net / 12)) if net > 0 else None
        out[name] = {"adoption": round(ad, 2), "annual_hours": round(hours), "annual_value": round(value),
                     "annual_net": round(net), "roi_pct": round(roi * 100, 1),
                     "payback_months": round(payback, 1) if payback else None}
    monthly = []
    cum = -build
    exp = out["expected"]["annual_net"] / 12
    for m in range(1, 25):
        ramp = min(1.0, m / 3)
        cum += exp * ramp
        monthly.append({"month": m, "cumulative": round(cum)})
    return {"assumptions": {"employees_affected": emp, "hours_saved_per_employee_week": hrs,
                            "adoption_rate": adopt, "hourly_cost": rate, "implementation_cost": build,
                            "annual_run_cost": run, "working_weeks": weeks,
                            **({"rationale": a["rationale"]} if a.get("rationale") else {})},
            "scenarios": out, "cashflow": monthly,
            "disclaimer": "Modeled estimate from editable assumptions - not measured or realized impact."}


def suggest_twin_assumptions(title: str, description: str, impact: str) -> dict:
    """The model proposes ROI assumptions from the idea's own claims; the user can edit them."""
    out, model = llm_json(
        "You estimate inputs for an ROI model of an internal IT-services innovation. Use the idea's own "
        "numbers when it gives them; otherwise make conservative, typical estimates and say so in the "
        "rationale. hourly_cost is the fully loaded cost of one employee hour in USD. JSON only.",
        f"Idea: {title}\nDescription: {description}\nExpected impact: {impact}", TwinAssumptionsOut, max_tokens=400)
    d = out.model_dump()
    d["rationale"] = f"{d['rationale']} (proposed by {model})"
    return d
