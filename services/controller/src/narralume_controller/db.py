"""主控的数据库连接（PostgreSQL），表结构由 Alembic 管：每次启动先升到最新。"""
from __future__ import annotations

import time
from collections.abc import Generator

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings
from .paths import find_alembic_dir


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


def init_db(patience: float = 60) -> None:
    """刚开机时数据库可能还没起来，等一等；然后把表结构升到这个版本要的样子。"""
    deadline = time.monotonic() + patience
    while True:
        try:
            with engine.connect() as db:
                db.execute(text("select 1"))
            break
        except OperationalError:
            if time.monotonic() > deadline:
                raise
            time.sleep(1)
    command.upgrade(migrations(), "head")


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
