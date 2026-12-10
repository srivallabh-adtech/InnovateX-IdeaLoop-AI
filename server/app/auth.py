"""Sign-in: password hashing, password policy, temporary passwords and JWT session tokens.

Tokens are standard JWTs (RFC 7519), HS256-signed with the key in server/.secret:
  sub  user id            iat / exp  issued / expires (NEXUS_SESSION_HOURS, default 1)
  ver  user.token_version (bumped on password change, reset, role change or deactivation,
       so every older token of that user stops working at once)
  pwc  true while the user must still replace a temporary password
  iss / aud  "nexus" / "nexus-app"   jti  random id
Passwords are stored as bcrypt hashes of SHA-256(password) (so long passwords are not cut at 72 bytes).
"""
from __future__ import annotations

import base64
import hashlib
import os
import secrets
import string
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import bcrypt
import jwt

ISSUER, AUDIENCE, ALGORITHM = "nexus", "nexus-app", "HS256"

# lockout: this many wrong passwords in a row locks the account for LOCK_MINUTES
MAX_FAILED_LOGINS = 5
LOCK_MINUTES = 15

PASSWORD_MIN, PASSWORD_MAX = 10, 128
PASSWORD_RULES = [
    f"{PASSWORD_MIN}-{PASSWORD_MAX} characters",
    "an uppercase letter (A-Z)",
    "a lowercase letter (a-z)",
    "a number (0-9)",
    "a symbol such as ! @ # $ % - _",
    "not your email name or your name",
]


SECRET_MIN = 32


def _load_secret(env: str | None = None) -> bytes:
    """The key that signs login tokens and encrypts saved AI API keys.

    NEXUS_SECRET (at least 32 characters) wins: use it on hosts whose disk is wiped on every deploy or
    restart (Render, containers), or every redeploy would sign everyone out and make saved API keys
    unreadable. Otherwise a random key is created on first start and kept in server/.secret (never in git)."""
    v = (os.environ.get("NEXUS_SECRET", "") if env is None else env).strip()
    if v:
        if len(v) < SECRET_MIN:
            raise SystemExit(f"NEXUS_SECRET must be at least {SECRET_MIN} characters (for example the output of "
                             "python -c \"import secrets; print(secrets.token_hex(32))\").")
        return v.encode()
    f = Path(__file__).resolve().parents[1] / ".secret"
    if not f.exists():
        f.write_text(secrets.token_hex(32), encoding="utf-8")
    return f.read_text(encoding="utf-8").strip().encode()


SECRET = _load_secret()


def session_hours() -> float:
    try:
        h = float(os.environ.get("NEXUS_SESSION_HOURS", "1"))
        return h if h > 0 else 1.0
    except ValueError:
        return 1.0


SESSION_SECONDS = int(session_hours() * 3600)


# ----------------------------------------------------------------- passwords
def _prehash(password: str) -> bytes:
    return base64.b64encode(hashlib.sha256(password.encode("utf-8")).digest())


def hash_password(password: str) -> str:
    return bcrypt.hashpw(_prehash(password), bcrypt.gensalt(rounds=12)).decode()


def verify_password(password: str, hashed: str | None) -> bool:
    if not hashed or not password:
        return False
    try:
        return bcrypt.checkpw(_prehash(password), hashed.encode())
    except ValueError:
        return False


_DUMMY_HASH = hash_password(secrets.token_urlsafe(16))


def burn_time(password: str) -> None:
    """Same work as a real check, so a wrong email takes as long as a wrong password."""
    verify_password(password, _DUMMY_HASH)


def password_problems(password: str, email: str = "", name: str = "") -> list[str]:
    """What is wrong with a new password, in words (empty list = acceptable)."""
    p = password or ""
    out = []
    if len(p) < PASSWORD_MIN:
        out.append(f"Use at least {PASSWORD_MIN} characters ({PASSWORD_MIN - len(p)} more)")
    if len(p) > PASSWORD_MAX:
        out.append(f"Use at most {PASSWORD_MAX} characters")
    if not any(c.isupper() for c in p):
        out.append("Add an uppercase letter")
    if not any(c.islower() for c in p):
        out.append("Add a lowercase letter")
    if not any(c.isdigit() for c in p):
        out.append("Add a number")
    if not any(not c.isalnum() and not c.isspace() for c in p):
        out.append("Add a symbol such as ! @ # $ % - _")
    low = p.lower()
    local = (email or "").split("@")[0].lower()
    parts = [w for w in [local, *(name or "").lower().replace(".", " ").split()] if len(w) >= 3]
    if any(w in low for w in parts):
        out.append("Don't use your email name or your name")
    return out


def temporary_password(length: int = 14) -> str:
    """Random one-time password that always meets the policy; no look-alike characters (0/O, 1/l/I)."""
    upper, lower, digits, symbols = "ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#$%-_"
    pools = [upper, lower, digits, symbols]
    chars = [secrets.choice(p) for p in pools]
    allc = "".join(pools)
    chars += [secrets.choice(allc) for _ in range(length - len(chars))]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


# ----------------------------------------------------------------- tokens
def issue_token(user) -> tuple[str, str]:
    """(JWT, expiry as ISO time) for a user who has just signed in or changed password."""
    iat = int(time.time())
    exp = iat + SESSION_SECONDS
    claims = {"sub": str(user.id), "iat": iat, "nbf": iat - 5, "exp": exp, "iss": ISSUER, "aud": AUDIENCE,
              "jti": uuid.uuid4().hex, "ver": user.token_version or 0, "pwc": bool(user.must_change_password),
              "role": user.role}
    return jwt.encode(claims, SECRET, algorithm=ALGORITHM), iso(exp)


def read_token(tok: str | None) -> tuple[dict | None, str]:
    """(claims, "") for a well-signed, unexpired token, else (None, "missing" | "invalid" | "expired").
    Expiry is checked here against time.time() (not inside PyJWT) so one clock rules everything."""
    if not tok:
        return None, "missing"
    tok = tok.removeprefix("Bearer ").strip()
    try:
        claims = jwt.decode(tok, SECRET, algorithms=[ALGORITHM], audience=AUDIENCE, issuer=ISSUER,
                            options={"verify_exp": False, "verify_nbf": False, "verify_iat": False,
                                     "require": ["sub", "iat", "exp", "ver"]})
    except jwt.PyJWTError:
        return None, "invalid"
    if not str(claims.get("sub", "")).isdigit():
        return None, "invalid"
    if time.time() >= claims["exp"]:
        return None, "expired"
    return claims, ""


def iso(ts: int | float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat()
