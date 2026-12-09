"""Fictional demo personas + the 8 organiser sample ideas (InnovateX 2026, p.3-5)."""
from .models import Idea, Revision, SessionLocal, StatusChange, User

USERS = [
    # id, name, email, role, department, title
    (1, "Aarav Mehta", "aarav@nexus.demo", "employee", "QA", "QA Engineer"),
    (2, "Priya Nair", "priya@nexus.demo", "employee", "Dev", "Software Engineer"),
    (3, "Kabir Rao", "kabir@nexus.demo", "employee", "DevOps", "DevOps Engineer"),
    (4, "Meera Iyer", "meera@nexus.demo", "employee", "DBA", "Database Administrator"),
    (5, "Rohan Das", "rohan@nexus.demo", "employee", "PMO", "Project Manager"),
    (6, "Sana Khan", "sana@nexus.demo", "employee", "Admin", "Facilities Lead"),
    (7, "Dr. Ananya Bose", "ananya@nexus.demo", "reviewer", "Innovation Office", "Innovation Reviewer"),
    (8, "Vikram Sethi", "vikram@nexus.demo", "reviewer", "Engineering", "Principal Architect"),
    (9, "Nisha Kapoor", "nisha@nexus.demo", "admin", "Leadership", "Head of Innovation (Admin)"),
]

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
