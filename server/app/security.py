"""Encrypts the API keys saved on the AI Settings page, with a key derived from the server secret
(server/.secret, the same one that signs login tokens: auth.py)."""
from __future__ import annotations

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken

from .auth import SECRET

_fernet = Fernet(base64.urlsafe_b64encode(hashlib.sha256(SECRET + b"|nexus-api-keys").digest()))


def encrypt(text: str) -> str:
    return _fernet.encrypt(text.encode()).decode()


def decrypt(token: str) -> str | None:
    """None when the key cannot be read (server/.secret was replaced since it was saved)."""
    try:
        return _fernet.decrypt(token.encode()).decode()
    except (InvalidToken, ValueError):
        return None
