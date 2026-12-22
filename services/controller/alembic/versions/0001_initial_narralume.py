"""Initial NARRALUME single-source schema migration.

Revision ID: 0001_initial_narralume
Revises:
Create Date: 2026-12-22
"""
from __future__ import annotations

from alembic import op

from narralume_controller.db import Base
from narralume_controller import models  # noqa: F401

revision = "0001_initial_narralume"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind)


def downgrade() -> None:
    bind = op.get_bind()
    Base.metadata.drop_all(bind=bind)
