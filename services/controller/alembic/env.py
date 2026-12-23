"""Alembic 用主控自己的连接和表定义。"""
from __future__ import annotations

from alembic import context

from narralume_controller import db, models  # noqa: F401

with db.engine.connect() as connection:
    context.configure(connection=connection, target_metadata=db.Base.metadata, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()
