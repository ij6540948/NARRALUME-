"""SQLAlchemy 2.0 single-source-of-truth database engine (SQLite WAL / PostgreSQL)."""
from __future__ import annotations

from collections.abc import Generator
import os
from pathlib import Path
import tempfile

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings


class Base(DeclarativeBase):
    pass


def _safe_effective_db_url(db_url: str | None = None) -> str:
    url = db_url or settings.resolved_db_url()
    # Hard safety lock: pytest / NARRALUME_TEST_MODE must NEVER bind to the user's real ~/.narralume/data/narralume.db
    if (os.getenv("PYTEST_CURRENT_TEST") or os.getenv("NARRALUME_TEST_MODE") == "1") and not db_url and not os.getenv("NARRALUME_DB_URL"):
        if url.startswith("sqlite:///"):
            try:
                target = Path(url[len("sqlite:///"):]).resolve()
                real_home = (Path.home() / ".narralume").resolve()
                if target == real_home or real_home in target.parents:
                    iso_dir = Path(tempfile.gettempdir()) / f"narralume_pytest_iso_{os.getpid()}"
                    iso_dir.mkdir(parents=True, exist_ok=True)
                    return f"sqlite:///{(iso_dir / 'narralume_test.db').as_posix()}"
            except Exception:
                pass
    return url


def build_engine(db_url: str | None = None):
    url = _safe_effective_db_url(db_url)
    connect_args = {"check_same_thread": False, "timeout": 30} if url.startswith("sqlite") else {}
    engine = create_engine(url, future=True, pool_pre_ping=True, connect_args=connect_args)

    if url.startswith("sqlite"):
        @event.listens_for(engine, "connect")
        def _set_sqlite_pragmas(dbapi_conn, _conn_record):
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL;")
            cur.execute("PRAGMA synchronous=NORMAL;")
            cur.execute("PRAGMA foreign_keys=ON;")
            cur.execute("PRAGMA busy_timeout=30000;")
            cur.close()

    return engine


engine = build_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def init_db(target_engine=None) -> None:
    from . import models  # noqa: F401

    Base.metadata.create_all(bind=target_engine or engine)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
