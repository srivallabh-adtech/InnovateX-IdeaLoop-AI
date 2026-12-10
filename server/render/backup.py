"""Helpers for render/start.sh: the database backups (Litestream) in an S3-compatible bucket.

Each server start writes to its own folder <prefix>/<generation>/ (Render runs the old and the new
instance side by side during a deploy, and Litestream must never have two writers on one folder).
<prefix>/CURRENT names the folder of the instance that last became healthy; the next start restores
from it. (The old instance may still write for a minute after a deploy switches traffic away from it,
so "newest files" alone would pick the wrong folder.)

  python render/backup.py latest        print the folder to restore from ("" if the bucket is empty)
  python render/backup.py mark GEN      once this server answers /api/health and its backup is in the
                                        bucket, make GEN the CURRENT folder (runs in the background)
  python render/backup.py check DB      stop if the restored database fails SQLite's integrity check
  python render/backup.py secret        print the server's signing key, kept in the bucket as <prefix>/SECRET
                                        (created once), so sign-ins and saved AI keys survive restarts
                                        without setting NEXUS_SECRET by hand
  python render/backup.py tidy CURRENT  delete folders not written to for NEXUS_BACKUP_KEEP_DAYS (7),
                                        always keeping the 3 most recent
"""
from __future__ import annotations

import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone


def _client():
    import boto3
    from botocore.config import Config
    return boto3.client(
        "s3", endpoint_url=os.environ.get("NEXUS_BACKUP_ENDPOINT") or None,
        region_name=os.environ.get("NEXUS_BACKUP_REGION") or "auto",
        aws_access_key_id=os.environ.get("NEXUS_BACKUP_KEY_ID"),
        aws_secret_access_key=os.environ.get("NEXUS_BACKUP_SECRET"),
        config=Config(retries={"max_attempts": 5, "mode": "standard"}, connect_timeout=15, read_timeout=30))


def generations(s3=None) -> dict[str, datetime]:
    """{folder: time of its newest file} for every backup folder under the prefix."""
    s3 = s3 or _client()
    bucket = os.environ["NEXUS_BACKUP_BUCKET"]
    prefix = os.environ.get("NEXUS_BACKUP_PREFIX", "nexus").strip("/") + "/"
    out: dict[str, datetime] = {}
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix):
        for o in page.get("Contents", []):
            gen = o["Key"][len(prefix):].split("/", 1)[0]
            if gen and "/" in o["Key"][len(prefix):]:
                out[gen] = max(out.get(gen, o["LastModified"]), o["LastModified"])
    return out


def _pointer_key() -> str:
    return os.environ.get("NEXUS_BACKUP_PREFIX", "nexus").strip("/") + "/CURRENT"


def read_pointer(s3=None) -> str:
    s3 = s3 or _client()
    try:
        body = s3.get_object(Bucket=os.environ["NEXUS_BACKUP_BUCKET"], Key=_pointer_key())["Body"].read()
    except s3.exceptions.NoSuchKey:
        return ""
    return body.decode().strip()


def latest(gens: dict[str, datetime], pointer: str = "") -> str:
    """The CURRENT folder if it holds a backup, else the folder written to most recently."""
    if pointer and pointer in gens:
        return pointer
    return max(gens, key=lambda g: (gens[g], g)) if gens else ""


def mark(gen: str, port: str, s3=None, wait: float = 600) -> bool:
    import time
    import urllib.request
    s3 = s3 or _client()
    end = time.time() + wait
    while time.time() < end:
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=3)
            if gen in generations(s3):
                s3.put_object(Bucket=os.environ["NEXUS_BACKUP_BUCKET"], Key=_pointer_key(), Body=gen.encode())
                print(f"Backup folder {gen} is now the current one.", file=sys.stderr)
                return True
        except Exception:
            pass
        time.sleep(3)
    print(f"WARNING: backup folder {gen} was not marked current (server or backup not ready).", file=sys.stderr)
    return False


def to_delete(gens: dict[str, datetime], keep: set[str], keep_days: float, now: datetime | None = None) -> list[str]:
    now = now or datetime.now(timezone.utc)
    recent = set(sorted(gens, key=lambda g: (gens[g], g), reverse=True)[:3])
    return [g for g, t in gens.items() if g not in keep and g not in recent and now - t > timedelta(days=keep_days)]


def tidy(current: str, s3=None) -> list[str]:
    s3 = s3 or _client()
    bucket = os.environ["NEXUS_BACKUP_BUCKET"]
    prefix = os.environ.get("NEXUS_BACKUP_PREFIX", "nexus").strip("/") + "/"
    keep = {current, read_pointer(s3)}
    gone = to_delete(generations(s3), keep, float(os.environ.get("NEXUS_BACKUP_KEEP_DAYS", "7")))
    for g in gone:
        for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=f"{prefix}{g}/"):
            keys = [{"Key": o["Key"]} for o in page.get("Contents", [])]
            if keys:
                s3.delete_objects(Bucket=bucket, Delete={"Objects": keys, "Quiet": True})
    return gone


def secret(s3=None) -> str:
    import secrets as _secrets
    s3 = s3 or _client()
    bucket = os.environ["NEXUS_BACKUP_BUCKET"]
    key = os.environ.get("NEXUS_BACKUP_PREFIX", "nexus").strip("/") + "/SECRET"
    try:
        return s3.get_object(Bucket=bucket, Key=key)["Body"].read().decode().strip()
    except s3.exceptions.NoSuchKey:
        value = _secrets.token_hex(32)
        s3.put_object(Bucket=bucket, Key=key, Body=value.encode())
        return s3.get_object(Bucket=bucket, Key=key)["Body"].read().decode().strip()


def check(db: str) -> None:
    if not os.path.exists(db):
        sys.exit("The restore did not produce a database file; not starting with an empty database.")
    with sqlite3.connect(db) as c:
        r = c.execute("PRAGMA integrity_check").fetchone()[0]
        n = c.execute("SELECT count(*) FROM users").fetchone()[0]
    if r != "ok":
        sys.exit(f"The restored database failed its integrity check: {r}")
    print(f"Restored database is intact ({n} users).")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        if cmd == "latest":
            s3 = _client()
            print(latest(generations(s3), read_pointer(s3)))
        elif cmd == "secret":
            print(secret())
        elif cmd == "mark":
            mark(sys.argv[2], sys.argv[3])
        elif cmd == "check":
            check(sys.argv[2])
        elif cmd == "tidy":
            for g in tidy(sys.argv[2]):
                print(f"Removed old backup folder {g}", file=sys.stderr)
        else:
            sys.exit(__doc__)
    except Exception as e:   # bad key, wrong endpoint, bucket missing: say so and stop the start
        sys.exit(f"Database backup bucket error ({cmd}): {type(e).__name__}: {e}")
