"""The provider adapter (ai.py with an AI Settings provider), against a fake HTTP server: what is sent,
the fallbacks when a provider refuses something, retries. No network and no API key needed."""
import json
import os
import sys
import tempfile

os.environ.setdefault("NEXUS_DB", os.path.join(tempfile.mkdtemp(), "test.db"))
os.environ.setdefault("NEXUS_RUNTIME", "off")
sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
sys.path.insert(0, os.path.dirname(__file__))
import fake_ai  # noqa: E402  (its REAL functions are the unpatched ones)

import httpx  # noqa: E402
import numpy as np  # noqa: E402
import pytest  # noqa: E402

from app import ai, aiconfig  # noqa: E402

KEY = "sk-provider-test-1234"


def cfg(provider="openai", model="test-model", base_url=None, api_key=KEY):
    return {"provider": provider, "model": model, "api_key": api_key, "key_unreadable": False,
            "base_url": base_url or aiconfig.PRESETS[provider]["base_url"]}


class FakeHTTP:
    """Replies in order; records every request."""

    def __init__(self, monkeypatch, *replies):
        self.replies, self.calls = list(replies), []
        monkeypatch.setattr(ai.httpx, "post", self.post)
        monkeypatch.setattr(ai.time, "sleep", lambda s: None)

    def post(self, url, headers=None, timeout=None, json=None, data=None, files=None):
        self.calls.append({"url": url, "headers": headers or {}, "json": json, "data": data, "files": files})
        status, body = self.replies.pop(0)
        return httpx.Response(status, json=body if isinstance(body, dict) else None,
                              text=body if isinstance(body, str) else None, request=httpx.Request("POST", url))


def reply(content):
    return 200, {"choices": [{"message": {"content": content}}]}


QUICK = {"needs_more_detail": False, "business_impact": 7, "technical_feasibility": 6, "cost_efficiency": 5,
         "strategic_alignment": 6, "risk_manageability": 8, "tip": "Add a baseline."}


@pytest.fixture(autouse=True)
def provider(monkeypatch):
    for svc in aiconfig.SERVICES:
        monkeypatch.setitem(aiconfig._current, svc, cfg())
    ai._PLAIN_JSON.clear()


def test_structured_call_goes_to_the_provider(monkeypatch):
    http = FakeHTTP(monkeypatch, reply(json.dumps(QUICK)))
    out, model = fake_ai.REAL["llm_json"]("sys", "user", ai.QuickScoreOut)
    assert out.business_impact == 7 and model == "test-model"
    c = http.calls[0]
    assert c["url"] == "https://api.openai.com/v1/chat/completions" and c["headers"]["Authorization"] == f"Bearer {KEY}"
    assert c["json"]["model"] == "test-model" and c["json"]["response_format"]["type"] == "json_schema"
    assert not {"seed", "top_k", "top_p", "max_tokens"} & c["json"].keys()   # llama.cpp-only options stay local


def test_refused_schema_falls_back_to_json_mode_and_remembers(monkeypatch):
    http = FakeHTTP(monkeypatch, (400, "Invalid schema: unsupported keyword"), reply(json.dumps(QUICK)), reply(json.dumps(QUICK)))
    fake_ai.REAL["llm_json"]("sys", "user", ai.QuickScoreOut)
    second = http.calls[1]["json"]
    assert second["response_format"] == {"type": "json_object"} and "JSON schema" in second["messages"][0]["content"]
    fake_ai.REAL["llm_json"]("sys", "user", ai.QuickScoreOut)   # next time straight to JSON mode
    assert len(http.calls) == 3 and http.calls[2]["json"]["response_format"] == {"type": "json_object"}


def test_bad_key_is_reported_not_hidden(monkeypatch):
    FakeHTTP(monkeypatch, (401, "Incorrect API key provided"))
    with pytest.raises(ai.AIUnavailable, match="Incorrect API key"):
        fake_ai.REAL["llm_json"]("sys", "user", ai.QuickScoreOut)


def test_rate_limit_is_retried(monkeypatch):
    http = FakeHTTP(monkeypatch, (429, "slow down"), (503, "busy"), reply(json.dumps(QUICK)))
    fake_ai.REAL["llm_json"]("sys", "user", ai.QuickScoreOut)
    assert len(http.calls) == 3


def test_model_that_refuses_temperature(monkeypatch):
    http = FakeHTTP(monkeypatch, (400, "Unsupported value: 'temperature' does not support 0"), reply("Fine."))
    assert ai.chat([{"role": "user", "content": "hi"}], want_json=False)["content"] == "Fine."
    assert "temperature" not in http.calls[1]["json"]


def test_embeddings_from_a_provider(monkeypatch):
    monkeypatch.setitem(aiconfig._current, "embed", cfg("gemini", "gemini-embedding-001", api_key="AIza-key"))
    http = FakeHTTP(monkeypatch, (200, {"data": [{"embedding": [3.0, 4.0]}]}))
    vec, name = fake_ai.REAL["embed"]("an idea")
    assert np.allclose(vec, [0.6, 0.8]) and name == "gemini:gemini-embedding-001"   # new name: old vectors are redone
    assert http.calls[0]["url"].endswith("/v1beta/openai/embeddings") and http.calls[0]["json"]["model"] == "gemini-embedding-001"


def test_speech_transcriptions_endpoint(monkeypatch):
    monkeypatch.setitem(aiconfig._current, "speech", cfg("groq", "whisper-large-v3-turbo"))
    http = FakeHTTP(monkeypatch, (200, {"text": " Book the staging server. "}))
    assert ai.transcribe(np.zeros(1600, dtype=np.float32)) == "Book the staging server."
    c = http.calls[0]
    assert c["url"] == "https://api.groq.com/openai/v1/audio/transcriptions" and c["data"]["model"] == "whisper-large-v3-turbo"
    assert c["files"]["file"][1][:4] == b"RIFF"   # sent as WAV


def test_speech_through_a_chat_model(monkeypatch):
    monkeypatch.setitem(aiconfig._current, "speech", cfg("gemini", "gemini-flash-latest"))
    http = FakeHTTP(monkeypatch, reply("Book the staging server."))
    assert ai.transcribe(np.zeros(1600, dtype=np.float32)) == "Book the staging server."
    parts = http.calls[0]["json"]["messages"][0]["content"]
    assert http.calls[0]["json"]["model"] == "gemini-flash-latest" and parts[1]["input_audio"]["format"] == "wav"


def test_status_says_what_is_missing(monkeypatch):
    monkeypatch.setitem(aiconfig._current, "chat", cfg(api_key=""))
    st = ai.ai_status()
    assert not st["ready"] and "OpenAI API key" in st["mode"] and "AI Settings" in st["mode"]
    monkeypatch.setitem(aiconfig._current, "chat", cfg("ollama", api_key=""))   # Ollama needs no key
    assert ai.ready("chat")


def test_connection_test_lists_models(monkeypatch):
    monkeypatch.setattr(ai.httpx, "get", lambda url, headers=None, timeout=None: httpx.Response(
        200, json={"data": [{"id": "models/gemini-a"}, {"id": "gemini-b"}]}, request=httpx.Request("GET", url)))
    r = ai.check_provider("chat", cfg("gemini", model=""))
    assert r["ok"] and r["models"] == ["gemini-a", "gemini-b"]
    FakeHTTP(monkeypatch, reply("OK"))
    r = ai.check_provider("chat", cfg("gemini", model="gemini-a"))
    assert r["ok"] and "answered" in r["detail"]
    FakeHTTP(monkeypatch, (403, "API key not valid"))
    r = ai.check_provider("embed", cfg("gemini", model="gemini-embedding-001"))
    assert not r["ok"] and "API key not valid" in r["detail"]
