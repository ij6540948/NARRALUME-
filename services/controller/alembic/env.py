"""Alembic 用主控自己的连接和表定义；测试时可通过 sqlalchemy.url 指向独立临时库而不触碰主库。"""
from __future__ import annotations

from alembic import context
from sqlalchemy import create_engine

from narralume_controller import db, models  # noqa: F401

override_url = context.config.get_main_option("sqlalchemy.url")
target_engine = create_engine(override_url) if override_url else db.engine

try:
    with target_engine.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=db.Base.metadata,
            compare_type=True,
            render_as_batch=target_engine.dialect.name == "sqlite",
        )
        with context.begin_transaction():
            context.run_migrations()
finally:
    if override_url:
        target_engine.dispose()
