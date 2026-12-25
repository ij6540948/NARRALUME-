"""主控的数据库连接（PostgreSQL），表结构由 Alembic 管：升级前自动备份，失败自动回滚。"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import time
from collections.abc import Generator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from adapters.local_database import USER
from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings
from .paths import find_alembic_dir

log = logging.getLogger("narralume.db")


class Base(DeclarativeBase):
    pass


def build_engine():
    return create_engine(settings.resolved_db_url(), pool_pre_ping=True, pool_size=20, max_overflow=60)


engine = build_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def migrations() -> Config:
    config = Config()
    config.set_main_option("script_location", str(find_alembic_dir()))
    return config


def _db_ready() -> tuple[bool, OperationalError | None]:
    try:
        with engine.connect() as conn:
            conn.execute(text("select 1"))
        return True, None
    except OperationalError as exc:
        return False, exc


def wait_for_db(patience: float = 60) -> None:
    deadline = time.monotonic() + patience
    while True:
        ok, err = _db_ready()
        if ok:
            return
        if time.monotonic() > deadline:
            if err is not None:
                raise err
            raise OperationalError("select 1", {}, RuntimeError("database unavailable"))
        time.sleep(1)


def current_revision() -> str | None:
    with engine.connect() as conn:
        return MigrationContext.configure(conn).get_current_revision()


def head_revision() -> str | None:
    return ScriptDirectory.from_config(migrations()).get_current_head()


def _pre_upgrade_snapshot(from_rev: str, to_rev: str) -> tuple[Path | None, Path | None]:
    """Create pg_dump backup and preference directory snapshot prior to schema upgrade (F17)."""
    base = settings.database()
    pg_dump = base.bin / ("pg_dump.exe" if os.name == "nt" else "pg_dump")
    ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    dump_path: Path | None = None
    if pg_dump.is_file() and base.key_file.is_file():
        snap_dir = base.root / "pre-upgrade"
        snap_dir.mkdir(parents=True, exist_ok=True)
        dump_path = snap_dir / f"narralume-{from_rev}-to-{to_rev}-{ts}.dump"
        env = {
            **os.environ,
            "PGPASSWORD": base.key_file.read_text(encoding="ascii"),
            "PGHOST": "127.0.0.1",
            "PGPORT": str(base.port),
            "PGUSER": USER,
        }
        done = subprocess.run(
            [str(pg_dump), "-Fc", "-f", str(dump_path), "narralume"],
            env=env,
            capture_output=True,
            text=True,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if done.returncode != 0:
            dump_path.unlink(missing_ok=True)
            raise RuntimeError(f"升级前数据库快照失败，终止升级：{(done.stderr or done.stdout).strip()[-400:]}")
    prefs_dir = settings.resolved_data_dir() / "preferences"
    prefs_backup: Path | None = None
    if prefs_dir.is_dir():
        prefs_backup = settings.resolved_data_dir().parent / "postgres" / "pre-upgrade" / f"preferences-{ts}"
        prefs_backup.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(prefs_dir, prefs_backup, dirs_exist_ok=True)
    return dump_path, prefs_backup


def _rollback_upgrade(dump_path: Path | None, prefs_backup: Path | None) -> bool:
    restored = False
    if dump_path is not None and dump_path.is_file():
        from . import backup

        engine.dispose()
        backup._swap("narralume", dump_path)
        restored = True
    if prefs_backup is not None and prefs_backup.is_dir():
        prefs_dir = settings.resolved_data_dir() / "preferences"
        shutil.rmtree(prefs_dir, ignore_errors=True)
        shutil.copytree(prefs_backup, prefs_dir)
    return restored


def safe_upgrade(patience: float = 60) -> dict[str, Any]:
    """Wait for DB, snapshot before migrating, and automatically roll back on failure (F17 / A26-01)."""
    wait_for_db(patience=patience)
    cur = current_revision()
    target = head_revision()
    dump_path: Path | None = None
    prefs_backup: Path | None = None
    if cur is not None and target is not None and cur != target:
        dump_path, prefs_backup = _pre_upgrade_snapshot(cur, target)
    try:
        command.upgrade(migrations(), "head")
    except Exception as exc:
        rolled_back = _rollback_upgrade(dump_path, prefs_backup)
        log.error("Database upgrade %s -> %s failed (rolled_back=%s): %s", cur, target, rolled_back, exc)
        raise RuntimeError(f"数据库升级失败（已回滚={rolled_back}）：{exc}") from exc
    return {
        "from_revision": cur,
        "to_revision": current_revision(),
        "snapshot": str(dump_path) if dump_path else None,
        "preferences_backup": str(prefs_backup) if prefs_backup else None,
    }


def init_db(patience: float = 60) -> None:
    """刚开机时数据库可能还没起来，等一等；升级前自动快照保护，再把表结构升到最新。"""
    safe_upgrade(patience=patience)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
