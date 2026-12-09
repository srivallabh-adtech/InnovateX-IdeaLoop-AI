"""Fictional demo personas + the 8 organiser sample ideas (InnovateX 2026, p.3-5)."""
import json
import os
from pathlib import Path

from . import auth
from .models import Idea, Revision, SessionLocal, StatusChange, User


DEMO_USERS_FILE = Path(__file__).resolve().parents[1] / "demo-users.json"


def load_demo_users(path: Path = DEMO_USERS_FILE) -> tuple[list[tuple], str]:
    """The test users and their shared password, from server/demo-users.json. A mistake in the
    file stops the server with a message that says what to fix."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise SystemExit(f"Missing {path}: it lists the test users Nexus creates on first start.")
    except json.JSONDecodeError as e:
        raise SystemExit(f"{path} is not valid JSON (line {e.lineno}, column {e.colno}): {e.msg}")
    users, ids, emails = [], set(), set()
    for n, u in enumerate(data.get("users") or [], 1):
        try:
            row = (int(u["id"]), u["name"].strip(), u["email"].strip().lower(), u["role"],
                   u.get("department", "").strip(), u.get("title", "").strip())
        except (KeyError, TypeError, ValueError, AttributeError):
            raise SystemExit(f"{path}: user {n} needs id, name, email and role.")
        if row[3] not in ("employee", "reviewer", "admin"):
            raise SystemExit(f"{path}: user {n} ({row[2]}) has role '{row[3]}'; use employee, reviewer or admin.")
        if row[0] in ids or row[2] in emails:
            raise SystemExit(f"{path}: user {n} ({row[2]}) repeats an id or email.")
        ids.add(row[0]); emails.add(row[2]); users.append(row)
    if not any(r[3] == "admin" for r in users):
        raise SystemExit(f"{path}: list at least one user with role admin.")
    return users, str(data.get("password") or "")


USERS, _FILE_PASSWORD = load_demo_users()   # id, name, email, role, department, title

IDEAS = [
    ("IDEA-001", "Automated QA Environment Booking Bot", "QA",
     "A Slack bot that lets QA engineers reserve staging servers in 2-hour blocks and auto-releases them if idle, preventing accidental overwrites during regression runs.",
     "Saves ~5 hours/week of blocked testing across 4 squads.", 1),
    ("IDEA-002", "Shared Staging Server Scheduler in Teams", "Dev",
     "Build a calendar booking tool inside Microsoft Teams so developers and testers can lock test environments before deploying branches and avoid clashing.",
     "Eliminates deployment collisions before release sign-off.", 2),
    ("IDEA-003", "Smart Staging Lock & Auto-Teardown", "DevOps",
     "Integrate CI/CD pipelines with a lightweight lock manager that blocks deployments to staging if active automated tests are running, and spins down idle containers at night.",
     "Cuts cloud staging costs by 25% and stops mid-test deployment failures.", 3),
    ("IDEA-004", "AI-Assisted Database Migration Reviewer", "DBA",
     "Scan SQL migration scripts in pull requests to flag missing indexes, table-locking ALTER statements, and rollback risks before DBA approval.",
     "Reduces production hotfixes and speeds up PR review turnaround by 40%.", 4),
    ("IDEA-005", "One-Click Client Holiday & Leave Sync", "PMO",
     "Parse outgoing OOO emails and calendar invites to flag mismatches between internal HRMS leave records and client billing sheets before month-end invoicing.",
     "Prevents invoice disputes and saves 12 hours/month for Finance.", 5),
    ("IDEA-006", "Free Coffee Machine on 3rd Floor", "Admin",
     "Install an espresso machine near the east wing pantry so people don't have to walk downstairs.",
     "Better employee mood.", 6),
    ("IDEA-007", "Automated PII Masking for Lower Environments", "DBA",
     "An automated data-sanitization pipeline that masks customer emails, phone numbers, and PAN/Aadhaar fields whenever production snapshots are cloned to QA.",
     "100% compliance with data privacy audits and faster QA data refresh.", 4),
    ("IDEA-008", "App Idea", "Dev",
     "We should use AI to write unit tests automatically for old code.",
     "Faster coding.", 2),
]


def seed_if_empty() -> bool:
    with SessionLocal() as s:
        if s.query(User).count():
            return False
        for uid, name, email, role, dept, title in USERS:
            s.add(User(id=uid, name=name, email=email, role=role, department=dept, title=title))
        s.flush()
        for iid, title, dept, desc, impact, author in IDEAS:
            s.add(Idea(id=iid, title=title, department=dept, description=desc, expected_impact=impact,
                       status="Submitted", author_id=author, source="seed"))
            s.flush()
            s.add(Revision(idea_id=iid, number=1, title=title, description=desc, expected_impact=impact,
                           note="Original submission (organiser sample data)", author_id=author))
            s.add(StatusChange(idea_id=iid, from_status="Draft", to_status="Submitted", actor_id=author,
                               reason="Seeded sample submission"))
        s.commit()
        return True


def demo_password() -> str:
    """Password for the test users: "password" in server/demo-users.json, or NEXUS_DEMO_PASSWORD if set."""
    pw = os.environ.get("NEXUS_DEMO_PASSWORD") or _FILE_PASSWORD
    problems = auth.password_problems(pw)
    if problems:
        raise SystemExit(f"The test-user password in {DEMO_USERS_FILE.name} (or NEXUS_DEMO_PASSWORD) is too weak: "
                         + "; ".join(problems))
    return pw


def ensure_credentials() -> list[str]:
    """Give every account that has no password the shared demo password, with no forced change
    (first start, or a database from before passwords existed). People an admin adds later get a
    random temporary password by email instead and must choose their own at first sign-in."""
    pw = demo_password()
    done = []
    with SessionLocal() as s:
        for u in s.query(User).filter(User.password_hash.is_(None)).order_by(User.id):
            u.password_hash = auth.hash_password(pw)
            u.must_change_password = False
            u.active = True if u.active is None else u.active
            done.append(u.email)
        s.commit()
    return done
