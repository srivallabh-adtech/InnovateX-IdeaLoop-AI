"""SQLite persistence (SQLAlchemy 2.x). One local database; originals are never overwritten."""
from __future__ import annotations

import os
from datetime import datetime, timezone

from sqlalchemy import (JSON, Boolean, Float, ForeignKey, Integer, String, Text,
                        create_engine, event)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker
from sqlalchemy.pool import QueuePool

DB_PATH = os.environ.get("NEXUS_DB", os.path.join(os.path.dirname(__file__), "..", "nexus.db"))

# Turso (https://turso.tech), for the deployed server: set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (e.g. in
# Render's environment) and all data is kept there instead of the local file, so nothing is lost when the
# host restarts or redeploys and wipes its disk. Not set (e.g. on a developer's PC): the local file is used.
TURSO_URL = (os.environ.get("TURSO_DATABASE_URL") or os.environ.get("NEXUS_TURSO_URL") or "").strip()
TURSO_TOKEN = (os.environ.get("TURSO_AUTH_TOKEN") or os.environ.get("NEXUS_TURSO_TOKEN") or "").strip()

if TURSO_URL:
    import turso_serverless

    from . import turso_dialect   # registers "sqlite+nexus_turso"
    engine = create_engine("sqlite+nexus_turso://",
                           creator=lambda: turso_serverless.connect(TURSO_URL, auth_token=TURSO_TOKEN),
                           poolclass=QueuePool, pool_size=5, max_overflow=10,
                           pool_pre_ping=True, pool_recycle=240)   # Turso drops idle sessions
else:
    engine = create_engine(f"sqlite:///{os.path.abspath(DB_PATH)}",
                           connect_args={"check_same_thread": False})


@event.listens_for(engine, "connect")
def _pragmas(conn, _):
    cur = conn.cursor()
    try:
        if not TURSO_URL:   # Turso manages its own journal
            cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA foreign_keys=ON")
    except Exception:
        if not TURSO_URL:
            raise
    finally:
        cur.close()


def database_label() -> str:
    """Where the data is kept, for the startup log (never the token)."""
    return f"Turso ({TURSO_URL.split('?')[0]})" if TURSO_URL else os.path.abspath(DB_PATH)


SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


def now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    email: Mapped[str] = mapped_column(String(120), unique=True)
    role: Mapped[str] = mapped_column(String(20))  # employee | reviewer | admin
    department: Mapped[str] = mapped_column(String(40), default="")
    title: Mapped[str] = mapped_column(String(80), default="")
    # sign-in (see auth.py); added to older databases by _upgrade() below
    password_hash: Mapped[str | None] = mapped_column(String(200), default=None)
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    token_version: Mapped[int] = mapped_column(Integer, default=0)
    failed_logins: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(default=None)
    last_login_at: Mapped[datetime | None] = mapped_column(default=None)
    password_changed_at: Mapped[datetime | None] = mapped_column(default=None)
    created_at: Mapped[datetime | None] = mapped_column(default=now)


class AuditLog(Base):
    """Security events (sign-ins, user changes, password resets). Admin-only; never broadcast."""
    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    at: Mapped[datetime] = mapped_column(default=now)
    actor_id: Mapped[int | None] = mapped_column(Integer, default=None)
    actor: Mapped[str] = mapped_column(String(120), default="system")
    action: Mapped[str] = mapped_column(String(40))
    target: Mapped[str] = mapped_column(String(160), default="")
    detail: Mapped[str] = mapped_column(Text, default="")
    ip: Mapped[str] = mapped_column(String(64), default="")


class Idea(Base):
    __tablename__ = "ideas"
    id: Mapped[str] = mapped_column(String(20), primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    department: Mapped[str] = mapped_column(String(40))
    description: Mapped[str] = mapped_column(Text)
    expected_impact: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(20), default="Draft")
    ai_status: Mapped[str] = mapped_column(String(20), default="idle")  # idle|queued|running|ready|stale|failed
    author_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    source: Mapped[str] = mapped_column(String(20), default="web")  # web|desktop|voice|excel|fusion|seed
    fusion_sources: Mapped[list] = mapped_column(JSON, default=list)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    embedding: Mapped[list | None] = mapped_column(JSON, nullable=True)
    embedding_model: Mapped[str] = mapped_column(String(60), default="")
    twin: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(default=now)
    updated_at: Mapped[datetime] = mapped_column(default=now, onupdate=now)


class Revision(Base):
    __tablename__ = "revisions"
    id: Mapped[int] = mapped_column(primary_key=True)
    idea_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"))
    number: Mapped[int] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text)
    expected_impact: Mapped[str] = mapped_column(Text)
    note: Mapped[str] = mapped_column(String(300), default="")
    author_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(default=now)


class Evaluation(Base):
    __tablename__ = "evaluations"
    id: Mapped[int] = mapped_column(primary_key=True)
    idea_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"))
    revision: Mapped[int] = mapped_column(Integer)
    scores: Mapped[list] = mapped_column(JSON)          # [{key,label,weight,score,rationale,llm_score,rule_score}]
    weighted_total: Mapped[float] = mapped_column(Float)
    summary: Mapped[str] = mapped_column(Text, default="")
    recommendation: Mapped[str] = mapped_column(String(30), default="")
    boardroom: Mapped[dict] = mapped_column(JSON, default=dict)
    confidence: Mapped[float] = mapped_column(Float, default=0.0)
    flags: Mapped[list] = mapped_column(JSON, default=list)
    model: Mapped[str] = mapped_column(String(80))
    latency_ms: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(default=now)


class Suggestion(Base):
    __tablename__ = "suggestions"
    id: Mapped[int] = mapped_column(primary_key=True)
    idea_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"))
    revision: Mapped[int] = mapped_column(Integer)
    data: Mapped[dict] = mapped_column(JSON)
    model: Mapped[str] = mapped_column(String(80))
    created_at: Mapped[datetime] = mapped_column(default=now)


class Relationship(Base):
    __tablename__ = "relationships"
    id: Mapped[int] = mapped_column(primary_key=True)
    a_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"))
    b_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"))
    kind: Mapped[str] = mapped_column(String(30))  # duplicate|complementary|shared_problem|dependency|conflict|fusion
    similarity: Mapped[float] = mapped_column(Float)
    explanation: Mapped[str] = mapped_column(Text, default="")
    shared: Mapped[list] = mapped_column(JSON, default=list)
    state: Mapped[str] = mapped_column(String(20), default="suggested")  # suggested|linked|dismissed
    created_at: Mapped[datetime] = mapped_column(default=now)


class Comment(Base):
    __tablename__ = "comments"
    id: Mapped[int] = mapped_column(primary_key=True)
    idea_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"))
    author_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    body: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(20), default="comment")  # comment|decision|system|agent
    created_at: Mapped[datetime] = mapped_column(default=now)


class StatusChange(Base):
    __tablename__ = "status_history"
    id: Mapped[int] = mapped_column(primary_key=True)
    idea_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"))
    from_status: Mapped[str] = mapped_column(String(20))
    to_status: Mapped[str] = mapped_column(String(20))
    actor_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    reason: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(default=now)


class Job(Base):
    __tablename__ = "jobs"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    kind: Mapped[str] = mapped_column(String(20))  # analyze|fusion
    idea_id: Mapped[str | None] = mapped_column(String(20))
    payload: Mapped[dict] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(String(20), default="queued")
    step: Mapped[str] = mapped_column(String(60), default="")
    progress: Mapped[int] = mapped_column(Integer, default=0)
    result: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    error: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(default=now)
    finished_at: Mapped[datetime | None] = mapped_column(nullable=True)


class Ticket(Base):
    """Azure-Boards style work item, created when an admin approves an idea."""
    __tablename__ = "tickets"
    id: Mapped[int] = mapped_column(primary_key=True)  # shown as NX-<id>
    idea_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"), unique=True)
    state: Mapped[str] = mapped_column(String(20), default="New")  # New|Active|Resolved|Closed
    priority: Mapped[int] = mapped_column(Integer, default=2)  # 1 (high) .. 4
    assignee_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    area: Mapped[str] = mapped_column(String(40), default="")
    tags: Mapped[list] = mapped_column(JSON, default=list)
    repo_path: Mapped[str] = mapped_column(String(300), default="")
    agent_state: Mapped[str] = mapped_column(String(20), default="idle")  # idle|running|done|failed
    tasks_seeded: Mapped[bool] = mapped_column(Boolean, default=False)  # first tasks taken from the AI steps (once)
    created_at: Mapped[datetime] = mapped_column(default=now)
    updated_at: Mapped[datetime] = mapped_column(default=now, onupdate=now)


class Milestone(Base):
    __tablename__ = "milestones"
    id: Mapped[int] = mapped_column(primary_key=True)
    idea_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"))
    title: Mapped[str] = mapped_column(String(200))
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    due_date: Mapped[str] = mapped_column(String(10), default="")
    status: Mapped[str] = mapped_column(String(20), default="todo")  # todo|doing|done
    order: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(default=now, onupdate=now)


class ImpactMetric(Base):
    __tablename__ = "impact_metrics"
    id: Mapped[int] = mapped_column(primary_key=True)
    idea_id: Mapped[str] = mapped_column(ForeignKey("ideas.id"))
    name: Mapped[str] = mapped_column(String(120))
    unit: Mapped[str] = mapped_column(String(30))
    period: Mapped[str] = mapped_column(String(30))
    baseline: Mapped[float] = mapped_column(Float, default=0)
    planned: Mapped[float] = mapped_column(Float, default=0)
    realized: Mapped[float | None] = mapped_column(Float, nullable=True)
    realized_simulated: Mapped[bool] = mapped_column(Boolean, default=True)
    value_per_unit: Mapped[float] = mapped_column(Float, default=0)  # $ per unit, for business value rollup
    updated_at: Mapped[datetime] = mapped_column(default=now, onupdate=now)


class Activity(Base):
    __tablename__ = "activity"
    id: Mapped[int] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(String(30))
    idea_id: Mapped[str | None] = mapped_column(String(20))
    actor: Mapped[str] = mapped_column(String(80), default="system")
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=now)


class Setting(Base):
    """Settings an admin changes on the web portal (key "ai": the AI providers, see aiconfig.py).
    API keys inside are encrypted with the server secret."""
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(default=now, onupdate=now)


def init_db():
    Base.metadata.create_all(engine)
    _upgrade()


# columns added after the first release: (table, column, SQL type and default)
_NEW_COLUMNS = [
    ("users", "password_hash", "VARCHAR(200)"),
    ("users", "must_change_password", "BOOLEAN NOT NULL DEFAULT 1"),
    ("users", "active", "BOOLEAN NOT NULL DEFAULT 1"),
    ("users", "token_version", "INTEGER NOT NULL DEFAULT 0"),
    ("users", "failed_logins", "INTEGER NOT NULL DEFAULT 0"),
    ("users", "locked_until", "DATETIME"),
    ("users", "last_login_at", "DATETIME"),
    ("users", "password_changed_at", "DATETIME"),
    ("users", "created_at", "DATETIME"),
    ("tickets", "tasks_seeded", "BOOLEAN NOT NULL DEFAULT 0"),
]


def _upgrade():
    """Add missing columns to an existing database in place (SQLite ADD COLUMN; data is kept)."""
    with engine.begin() as conn:
        for table, col, ddl in _NEW_COLUMNS:
            have = {r[1] for r in conn.exec_driver_sql(f"PRAGMA table_info({table})")}
            if col not in have:
                conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")
