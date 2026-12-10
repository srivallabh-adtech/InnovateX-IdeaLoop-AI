"""SQLAlchemy dialect for Turso through turso_serverless, Turso's pure-Python driver (SQL over HTTP, no
native code). Used by models.py only when TURSO_DATABASE_URL is set, i.e. on the deployed server."""
from __future__ import annotations

import types

from sqlalchemy.dialects import registry
from sqlalchemy.dialects.sqlite.pysqlite import SQLiteDialect_pysqlite


def _dbapi():
    """turso_serverless as the DB-API module, plus the two attributes SQLAlchemy's SQLite dialect reads
    from Python's sqlite3 module."""
    import turso_serverless
    mod = types.ModuleType("nexus_turso")
    mod.__dict__.update({k: v for k, v in vars(turso_serverless).items() if not k.startswith("__")})
    mod.sqlite_version_info, mod.sqlite_version = (3, 45, 0), "3.45.0"   # Turso runs a recent SQLite
    mod.Binary = getattr(turso_serverless, "Binary", bytes)
    return mod


class TursoDialect(SQLiteDialect_pysqlite):
    driver = "turso"
    supports_statement_cache = True

    @classmethod
    def import_dbapi(cls):
        return _dbapi()

    def on_connect(self):   # pysqlite registers REGEXP with create_function(), which an HTTP driver can't do
        return None

    def get_isolation_level(self, dbapi_connection):
        return "SERIALIZABLE"   # SQLite's own level


registry.register("sqlite.nexus_turso", __name__, "TursoDialect")
