"""Built-in AI runtime: downloads llama.cpp + GGUF models once (SHA-256 verified) and runs them as
local llama-server processes. No other preinstalled software is needed.

  chat  : Qwen3-4B-Instruct-2507 on :8091
  embed : all-MiniLM-L6-v2 on :8092
  speech: Whisper small.en files for faster-whisper (loaded in the API process)

Usage:  python -m app.runtime fetch      # pre-download everything (setup.ps1 calls this)
Env:    NEXUS_RUNTIME=off disables it (automated tests). It is also off on non-Windows servers (e.g.
        Render, Linux): the bundled llama.cpp is a Windows build. Use a provider on AI Settings there.
"""
from __future__ import annotations

import atexit
import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from pathlib import Path

import httpx

RUNTIME = Path(__file__).resolve().parents[1] / "runtime"      # server/runtime: everything the server's AI needs
MANIFEST = json.loads((RUNTIME / "manifest.json").read_text(encoding="utf-8"))
BIN_DIR = RUNTIME / "llama"
MODELS_DIR = RUNTIME / "models"
LOGS_DIR = RUNTIME / "logs"


def runtime_switch(platform: str | None = None, env: str | None = None) -> tuple[bool, str]:
    """(enabled, why not). The built-in models need the Windows llama.cpp build in the manifest, so on any
    other OS they stay off instead of downloading files that cannot run (and Whisper would not fit the
    small memory of a typical cloud instance anyway)."""
    platform = sys.platform if platform is None else platform
    v = (os.environ.get("NEXUS_RUNTIME", "") if env is None else env).strip().lower()
    if v in ("off", "0", "false", "no"):
        return False, "switched off on this server (NEXUS_RUNTIME=off)"
    if platform != "win32":
        return False, HOSTED_REASON
    return True, ""


# What users read on a hosted server (e.g. Render): no OS names, just what to do.
HOSTED_REASON = "not available on this hosted server (it comes with a local install of Nexus)"
ENABLED, DISABLED_REASON = runtime_switch()
HOSTED = DISABLED_REASON == HOSTED_REASON   # hosted: an admin must choose a provider with an API key

SERVERS = {
    "embed": {"model": "server-embed", "port": 8092,
              "args": ["--embedding", "--pooling", "mean", "-c", "512", "-b", "512", "-ub", "512", "-np", "1"]},
    "chat": {"model": "server-chat", "port": 8091,
             "args": ["-c", "8192", "-np", "1", "--jinja"]},
}

state: dict = {"phase": "idle" if ENABLED else "disabled", "detail": "" if ENABLED else f"Built-in AI {DISABLED_REASON}" if not HOSTED else "Built-in AI comes with a local install; this hosted server uses an AI provider chosen on AI Settings", "progress": None,
               "chat": False, "embed": False, "error": None}
_procs: dict[str, subprocess.Popen] = {}
_lock = threading.Lock()
# The AI services ("chat", "embed", "speech") set to the built-in models on AI Settings (aiconfig.py).
# Only those are downloaded and started; all three until the saved settings are read.
WANTED: set[str] = {"chat", "embed", "speech"}
_started = False


def set_wanted(services: set[str]) -> None:
    """Called when the AI settings change: stop the models no service uses any more, start new ones."""
    global WANTED
    WANTED = set(services)
    for kind in ("chat", "embed"):
        if kind not in WANTED:
            p = _procs.pop(kind, None)
            if p and p.poll() is None:
                p.terminate()
            state[kind] = False
    if _started and WANTED:
        threading.Thread(target=boot, daemon=True, name="nexus-ai-runtime-boot").start()


def url(kind: str) -> str:
    return f"http://127.0.0.1:{SERVERS[kind]['port']}"


def ready(kind: str) -> bool:
    return bool(state.get(kind))


# ----------------------------------------------------------------- downloads
def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(item: dict, dest: Path, label: str) -> Path:
    """Resumable download with progress in `state`, verified against the manifest's SHA-256."""
    if dest.exists() and dest.stat().st_size == item["size"]:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    have = part.stat().st_size if part.exists() else 0
    if have > item["size"]:
        part.unlink()
        have = 0
    headers = {"Range": f"bytes={have}-"} if have else {}
    state.update(phase="downloading", detail=label, progress=round(have / item["size"] * 100, 1))
    with httpx.stream("GET", item["url"], headers=headers, follow_redirects=True,
                      timeout=httpx.Timeout(60.0, connect=20.0)) as r:
        if r.status_code == 200 and have:      # server ignored Range: start over
            have = 0
            part.unlink(missing_ok=True)
        r.raise_for_status()
        with open(part, "ab") as f:
            last = 0.0
            for chunk in r.iter_bytes(1 << 20):
                f.write(chunk)
                have += len(chunk)
                if time.time() - last > 0.5:
                    state["progress"] = round(have / item["size"] * 100, 1)
                    last = time.time()
    state.update(detail=f"Verifying {label}", progress=100.0)
    digest = _sha256(part)
    if digest != item["sha256"]:
        part.unlink(missing_ok=True)
        raise RuntimeError(f"Checksum mismatch for {label}; the partial file was deleted. Retry the download.")
    part.replace(dest)
    return dest


def ensure_llama() -> Path:
    exe = next(iter(BIN_DIR.rglob("llama-server.exe")), None) if BIN_DIR.exists() else None
    if exe:
        return exe
    item = MANIFEST["llama_cpp"]
    zpath = download(item, RUNTIME / "downloads" / item["file"], f"llama.cpp {item['build']}")
    state.update(detail="Unpacking llama.cpp")
    tmp = BIN_DIR.with_name("llama.tmp")
    shutil.rmtree(tmp, ignore_errors=True)
    with zipfile.ZipFile(zpath) as z:
        z.extractall(tmp)
    shutil.rmtree(BIN_DIR, ignore_errors=True)
    tmp.replace(BIN_DIR)
    zpath.unlink(missing_ok=True)       # the zip is only needed once
    exe = next(iter(BIN_DIR.rglob("llama-server.exe")), None)
    if not exe:
        raise RuntimeError("llama-server.exe not found in the llama.cpp download")
    return exe


def model_path(key: str) -> Path:
    item = MANIFEST["models"][key]
    return download(item, MODELS_DIR / item["file"], item["label"])


def speech_dir() -> Path:
    """Whisper model folder for faster-whisper (downloaded and verified like the other models)."""
    sp = MANIFEST["speech"]
    d = MODELS_DIR / sp["dir"]
    for f in sp["files"]:
        download(f, d / f["file"], f"{sp['label']}: {f['file']}")
    return d


# ----------------------------------------------------------------- processes
def _healthy(kind: str) -> bool:
    try:
        return httpx.get(url(kind) + "/health", timeout=2).status_code == 200
    except Exception:
        return False


def _start(kind: str, exe: Path, model: Path):
    if _healthy(kind):              # already running (e.g. after an API restart)
        state[kind] = True
        return
    cfg = SERVERS[kind]
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    args = [str(exe), "-m", str(model), "--host", "127.0.0.1", "--port", str(cfg["port"]), *cfg["args"]]
    log = open(LOGS_DIR / f"{kind}.log", "ab")
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    _procs[kind] = subprocess.Popen(args, stdout=log, stderr=subprocess.STDOUT, cwd=str(exe.parent), creationflags=flags)
    state.update(phase="loading", detail=f"Loading {kind} model", progress=None)
    for _ in range(600):            # up to 5 min to load on a slow disk
        if _procs[kind].poll() is not None:
            raise RuntimeError(f"llama-server ({kind}) exited with code {_procs[kind].returncode}; see {LOGS_DIR / (kind + '.log')}")
        if _healthy(kind):
            state[kind] = True
            return
        time.sleep(0.5)
    raise RuntimeError(f"llama-server ({kind}) did not become ready")


def boot():
    """Download what is missing, then start the wanted servers. Safe to call more than once."""
    if not ENABLED or not _lock.acquire(blocking=False):
        return
    try:
        state["error"] = None
        if not WANTED:
            state.update(phase="unused", detail="No AI service uses the built-in models", progress=None)
            return
        exe = ensure_llama() if WANTED & {"chat", "embed"} else None
        if "embed" in WANTED:
            _start("embed", exe, model_path("server-embed"))   # small: duplicate search works within seconds
        if "chat" in WANTED:
            _start("chat", exe, model_path("server-chat"))
        if "speech" in WANTED:
            speech_dir()                                       # Whisper files (no-op once present)
        state.update(phase="ready", detail="Built-in AI ready", progress=None)
    except Exception as e:
        state.update(phase="error", error=f"{type(e).__name__}: {e}", progress=None)
    finally:
        _lock.release()


def start_background():
    global _started
    if ENABLED:
        _started = True
        threading.Thread(target=_supervise, daemon=True, name="nexus-ai-runtime").start()


def _supervise():
    """Boot, then restart a crashed server or retry a failed download every 30s."""
    while True:
        boot()
        time.sleep(30)
        for kind, p in list(_procs.items()):
            if p.poll() is not None:
                state[kind] = False
                state["phase"] = "restarting"


def stop():
    for p in _procs.values():
        if p.poll() is None:
            p.terminate()
    _procs.clear()


atexit.register(stop)


def status() -> dict:
    return {"enabled": ENABLED, **state,
            "models": {k: MANIFEST["models"][SERVERS[k]["model"]]["label"] for k in SERVERS}}


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "fetch":
        stop_spinner = threading.Event()

        def show():
            while not stop_spinner.is_set():
                print(f"\r  {state['detail'][:60]:60} {state['progress'] or 0:5.1f}%", end="", flush=True)
                time.sleep(0.5)
        threading.Thread(target=show, daemon=True).start()
        ensure_llama()
        model_path("server-embed")
        model_path("server-chat")
        speech_dir()
        stop_spinner.set()
        print("\nBuilt-in AI runtime and models are ready in", RUNTIME)
    else:
        print(__doc__)
