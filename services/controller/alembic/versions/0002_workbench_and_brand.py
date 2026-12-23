"""Add ReferencePack, BrandKit, and BenchmarkRecord tables (A03, A09, A13, A18, A26-01).

Revision ID: 0002_workbench_and_brand
Revises: 0001_initial_narralume
Create Date: 2026-12-23
"""
from __future__ import annotations

from alembic import op

from narralume_controller.db import Base
from narralume_controller import models  # noqa: F401

revision = "0002_workbench_and_brand"
down_revision = "0001_initial_narralume"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind)


def downgrade() -> None:
    for tbl in ("benchmark_records", "brand_kits", "reference_packs"):
        op.drop_table(tbl)
