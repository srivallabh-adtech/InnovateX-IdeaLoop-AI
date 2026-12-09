"""Outgoing email (new accounts, password resets).

With an SMTP server configured, mail is sent through it:
  NEXUS_SMTP_HOST      e.g. smtp.office365.com          (required to send)
  NEXUS_SMTP_PORT      587 (STARTTLS, default) or 465 (SSL)
  NEXUS_SMTP_USER / NEXUS_SMTP_PASSWORD                 (if the server needs a login)
  NEXUS_SMTP_FROM      sender address (default: NEXUS_SMTP_USER)
  NEXUS_SMTP_SECURITY  starttls (default) | ssl | none
  NEXUS_APP_URL        web portal address put in the emails (default http://localhost:3000)
Each setting is read from the environment first, then from server/mail.env (KEY=VALUE lines; the
file is git-ignored, so the email password never goes into the repository; see mail.env.example).
The file is read on every email, so a change works without restarting.
Without NEXUS_SMTP_HOST (offline / demo), each email is saved as a .eml file in server/outbox/
and the API tells the admin, who then sees the temporary password once to pass on.
"""
from __future__ import annotations

import os
import re
import smtplib
import ssl
from datetime import datetime
from email.message import EmailMessage
from email.utils import make_msgid
from pathlib import Path

OUTBOX = Path(__file__).resolve().parents[1] / "outbox"
MAIL_ENV = Path(__file__).resolve().parents[1] / "mail.env"


def _file_settings() -> dict:
    out = {}
    try:
        for line in MAIL_ENV.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                v = v.strip()
                if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
                    v = v[1:-1]
                out[k.strip()] = v
    except OSError:
        pass
    return out


def setting(name: str, default: str = "") -> str:
    """An email setting: environment variable first, then server/mail.env, then the default."""
    v = os.environ.get(name)
    if v is None or v == "":
        v = _file_settings().get(name, "")
    return v or default


def app_url() -> str:
    return setting("NEXUS_APP_URL", "http://localhost:3000").rstrip("/")


def smtp_configured() -> bool:
    """A host, plus a password whenever a user name is given (else every send would fail)."""
    return bool(setting("NEXUS_SMTP_HOST")) and (not setting("NEXUS_SMTP_USER") or bool(setting("NEXUS_SMTP_PASSWORD")))


def status() -> dict:
    """What an admin may see about the email setup (never the password)."""
    host = setting("NEXUS_SMTP_HOST")
    return {"smtp_configured": smtp_configured(), "host": host, "sender": _sender() if host else "",
            "waiting_for_password": bool(host and setting("NEXUS_SMTP_USER") and not setting("NEXUS_SMTP_PASSWORD")),
            "password_set": bool(setting("NEXUS_SMTP_PASSWORD")), "app_url": app_url(),
            "settings_file": str(MAIL_ENV), "settings_file_exists": MAIL_ENV.exists(), "outbox": str(OUTBOX)}


def _sender() -> str:
    return setting("NEXUS_SMTP_FROM") or setting("NEXUS_SMTP_USER") or "nexus@localhost"


def _explain(e: Exception, host: str) -> str:
    """The SMTP error in words an admin can act on."""
    raw = f"{type(e).__name__}: {e}"[:300]
    if isinstance(e, smtplib.SMTPAuthenticationError):
        if "gmail" in host:
            return ("Gmail refused the sign-in. Use a 16-letter App Password (Google Account > Security > "
                    "2-Step Verification > App passwords), not your normal Gmail password. " + raw)
        return "The email server refused the user name or password. " + raw
    if isinstance(e, (TimeoutError, OSError)) and not isinstance(e, smtplib.SMTPException):
        return f"Could not connect to {host}. Check the address, port and that this PC can reach the internet. " + raw
    return raw


def send(to: str, subject: str, text: str) -> dict:
    """Send one plain-text email. Returns {"delivery": "sent" | "outbox" | "failed", ...}; never raises."""
    sender = _sender()
    msg = EmailMessage()
    msg["From"] = sender if "<" in sender else f"Nexus IdeaLoop <{sender}>"
    msg["To"], msg["Subject"] = to, subject
    msg["Message-ID"] = make_msgid(domain="nexus.local")
    msg.set_content(text)
    if not smtp_configured():
        OUTBOX.mkdir(exist_ok=True)
        safe = re.sub(r"[^A-Za-z0-9._-]", "_", to)
        f = OUTBOX / f"{datetime.now():%Y%m%d-%H%M%S}-{safe}.eml"
        f.write_bytes(bytes(msg))
        return {"delivery": "outbox", "file": str(f)}
    host = setting("NEXUS_SMTP_HOST")
    sec = setting("NEXUS_SMTP_SECURITY", "starttls").lower()
    user, pwd = setting("NEXUS_SMTP_USER"), setting("NEXUS_SMTP_PASSWORD")
    if "gmail" in host.lower():
        pwd = pwd.replace(" ", "")   # Google shows App Passwords in groups of four
    try:
        port = int(setting("NEXUS_SMTP_PORT", "465" if sec == "ssl" else "587"))
        ctx = ssl.create_default_context()
        with (smtplib.SMTP_SSL(host, port, context=ctx, timeout=20) if sec == "ssl"
              else smtplib.SMTP(host, port, timeout=20)) as smtp:
            if sec == "starttls":
                smtp.starttls(context=ctx)
            if user:
                smtp.login(user, pwd or "")
            smtp.send_message(msg)
        return {"delivery": "sent"}
    except Exception as e:   # account is still created; the admin is told and sees the password
        return {"delivery": "failed", "error": _explain(e, host.lower())}


def test_message(to: str) -> tuple[str, str]:
    return ("Nexus: test email", f"""This is a test email from Nexus IdeaLoop AI.

If you can read this, Nexus can email new users their temporary password.

Sent through: {setting("NEXUS_SMTP_HOST")}
Web portal: {app_url()}/login
""")


def account_email(name: str, email: str, role: str, temp_password: str, reset: bool) -> tuple[str, str]:
    """(subject, body) for a new account or a password reset."""
    url = app_url()
    if reset:
        subject = "Nexus: your password was reset"
        intro = "An administrator reset your Nexus password. Use this temporary password to sign in:"
    else:
        subject = "Welcome to Nexus: your sign-in details"
        intro = f"An administrator created a Nexus account for you (role: {role.title()}). Sign in with:"
    body = f"""Hello {name},

{intro}

  Email:              {email}
  Temporary password: {temp_password}

Web portal: {url}/login
Desktop app: open Nexus Desktop and sign in with the same email and password.

When you first sign in you will be asked to choose your own password. The temporary
password stops working after that. Do not share it with anyone.

If you did not expect this email, tell your Nexus administrator.

Nexus IdeaLoop AI
"""
    return subject, body
