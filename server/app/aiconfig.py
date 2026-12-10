"""Which provider each AI service uses, as an admin chooses it on the web portal's AI Settings page.

Three services, each set on its own:
  chat    every judgement and all writing: evaluation, duplicate judgement, suggestions, fusion,
          voice structuring, ROI assumptions, Ask AI and the server-side coding agent
  embed   vectors for duplicate search
  speech  speech-to-text for voice ideas

Each one uses the built-in local models (llama.cpp and Whisper, app/runtime.py) or any API that speaks
the OpenAI format, with an API key. The settings are saved in the database (settings table, key "ai");
API keys are encrypted there with the server secret and are never sent back to the browser.
With nothing saved, every service is local, as before.
"""
from __future__ import annotations

from . import runtime, security
from .models import SessionLocal, Setting

SERVICES = ("chat", "embed", "speech")

# key: True = required, False = not used, "optional". examples: shown as placeholders only; the
# "Test connection" button lists the models the provider really offers.
PRESETS: dict[str, dict] = {
    "local": {"label": "Built-in local models", "base_url": "", "key": False, "services": SERVICES,
              "examples": {}},
    "openai": {"label": "OpenAI", "base_url": "https://api.openai.com/v1", "key": True, "services": SERVICES,
               "examples": {"chat": "gpt-4o-mini", "embed": "text-embedding-3-small", "speech": "whisper-1"}},
    "gemini": {"label": "Google Gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
               "key": True, "services": SERVICES, "speech_mode": "chat_audio",
               "examples": {"chat": "gemini-flash-latest", "embed": "gemini-embedding-001", "speech": "gemini-flash-latest"}},
    "groq": {"label": "Groq", "base_url": "https://api.groq.com/openai/v1", "key": True, "services": ("chat", "speech"),
             "examples": {"chat": "llama-3.3-70b-versatile", "speech": "whisper-large-v3-turbo"}},
    "openrouter": {"label": "OpenRouter (incl. Claude)", "base_url": "https://openrouter.ai/api/v1", "key": True,
                   "services": ("chat",), "examples": {"chat": "anthropic/claude-sonnet-4.5"}},
    "mistral": {"label": "Mistral", "base_url": "https://api.mistral.ai/v1", "key": True, "services": ("chat", "embed"),
                "examples": {"chat": "mistral-small-latest", "embed": "mistral-embed"}},
    "deepseek": {"label": "DeepSeek", "base_url": "https://api.deepseek.com/v1", "key": True, "services": ("chat",),
                 "examples": {"chat": "deepseek-chat"}},
    "ollama": {"label": "Ollama", "base_url": "http://localhost:11434/v1", "key": False, "services": ("chat", "embed"),
               "examples": {"chat": "qwen3:4b", "embed": "nomic-embed-text"}},
    "custom": {"label": "Other OpenAI-compatible API", "base_url": "", "key": "optional", "services": SERVICES,
               "examples": {}},
}

_LOCAL = {"provider": "local", "base_url": "", "model": "", "api_key": "", "key_unreadable": False}
_current: dict[str, dict] = {s: dict(_LOCAL) for s in SERVICES}


def get(service: str) -> dict:
    """The provider settings a service uses now (with its API key in plain text: server side only)."""
    return _current[service]


def is_local(service: str) -> bool:
    return _current[service]["provider"] == "local"


def label(provider: str) -> str:
    return PRESETS.get(provider, {}).get("label", provider)


def speech_mode(provider: str) -> str:
    """How a provider turns speech into text: "transcriptions" (/audio/transcriptions, OpenAI and Groq)
    or "chat_audio" (the recording goes to the chat endpoint, Gemini)."""
    return PRESETS.get(provider, {}).get("speech_mode", "transcriptions")


# ----------------------------------------------------------------- load / save
def load() -> None:
    """Read the saved settings (at startup)."""
    with SessionLocal() as s:
        row = s.get(Setting, "ai")
        _apply(row.value if row else {})


def _apply(value: dict) -> None:
    global _current
    new = {}
    for svc in SERVICES:
        v = value.get(svc) or {}
        enc = v.get("api_key_enc") or ""
        key = security.decrypt(enc) if enc else ""
        new[svc] = {"provider": v.get("provider") or "local", "base_url": v.get("base_url") or "",
                    "model": v.get("model") or "", "api_key": key or "", "key_unreadable": bool(enc) and key is None}
    _current = new
    runtime.set_wanted({svc for svc in SERVICES if new[svc]["provider"] == "local"})


def check(service: str, ch: dict, require_model: bool = True) -> dict:
    """Validate one service's settings from the admin. Returns them cleaned, with the API key to use:
    a key left out (None) keeps the saved one, but only for the same provider and address, so a key is
    never sent to a provider it was not given for. Raises ValueError with a message for the admin."""
    if service not in SERVICES:
        raise ValueError(f"Unknown AI service '{service}'")
    provider = (ch.get("provider") or "").strip()
    p = PRESETS.get(provider)
    if not p:
        raise ValueError(f"Unknown provider '{provider}'")
    if service not in p["services"]:
        raise ValueError(f"{p['label']} cannot be used for {service}; pick another provider")
    if provider == "local":
        if not runtime.ENABLED:
            if runtime.HOSTED:
                raise ValueError("The built-in AI comes with a local install of Nexus and is not available on this hosted "
                                 "server. Choose an AI provider (e.g. Google Gemini) and enter its API key instead.")
            raise ValueError(f"The built-in local models are {runtime.DISABLED_REASON}. Choose a provider instead.")
        return dict(_LOCAL)
    base_url = (ch.get("base_url") or p["base_url"]).strip().rstrip("/")
    if not base_url.startswith(("http://", "https://")):
        raise ValueError("The API address must start with http:// or https://")
    model = (ch.get("model") or "").strip()
    if require_model and not model:
        raise ValueError("Enter a model name (Test connection lists the models this provider offers)")
    key = ch.get("api_key")
    if key is None:
        old = _current[service]
        key = old["api_key"] if old["provider"] == provider and old["base_url"] == base_url else ""
    key = key.strip()
    if p["key"] is True and not key:
        raise ValueError(f"{p['label']} needs an API key")
    return {"provider": provider, "base_url": base_url, "model": model, "api_key": key, "key_unreadable": False}


def save(changes: dict[str, dict], user_id: int | None) -> None:
    """Save the settings of one or more services (all are checked before anything is saved)."""
    cleaned = {svc: check(svc, ch) for svc, ch in changes.items()}
    with SessionLocal() as s:
        row = s.get(Setting, "ai")
        if not row:
            row = Setting(key="ai", value={})
            s.add(row)
        value = dict(row.value or {})
        for svc, c in cleaned.items():
            value[svc] = {"provider": c["provider"], "base_url": c["base_url"], "model": c["model"],
                          "api_key_enc": security.encrypt(c["api_key"]) if c["api_key"] else ""}
        row.value = value   # a new dict, so the JSON column is saved
        row.updated_by = user_id
        s.commit()
    _apply(value)


def public() -> dict:
    """What the AI Settings page shows: never an API key, only its last 4 characters."""
    services = {}
    for svc in SERVICES:
        c = _current[svc]
        k = c["api_key"]
        services[svc] = {"provider": c["provider"], "base_url": c["base_url"], "model": c["model"],
                         "has_key": bool(k), "key_hint": f"…{k[-4:]}" if len(k) >= 12 else ("saved" if k else ""),
                         "key_unreadable": c["key_unreadable"]}
    return {"services": services, "local_available": runtime.ENABLED, "local_reason": runtime.DISABLED_REASON, "hosted": runtime.HOSTED,
            "presets": [{"id": pid, "label": p["label"], "base_url": p["base_url"], "key": p["key"],
                         "services": list(p["services"]), "examples": p["examples"]} for pid, p in PRESETS.items()]}
