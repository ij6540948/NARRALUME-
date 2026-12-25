"""Add series_continuity_entries and studio_production_queue tables safely.

Revision ID: 0003_series_continuity_and_production_queue
Revises: 0002_workbench_and_brand
Create Date: 2026-12-25
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003_series_continuity_and_production_queue"
down_revision = "0002_workbench_and_brand"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if not inspector.has_table("series_continuity_entries"):
        op.create_table(
            "series_continuity_entries",
            sa.Column("id", sa.String(length=64), primary_key=True, nullable=False),
            sa.Column(
                "series_id",
                sa.String(length=64),
                sa.ForeignKey("series.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("entity_type", sa.String(length=32), nullable=False),
            sa.Column("entity_id", sa.String(length=128), nullable=False),
            sa.Column("state_kind", sa.String(length=64), nullable=False, server_default="attribute"),
            sa.Column("effective_from_ep", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("effective_to_ep", sa.Integer(), nullable=True),
            sa.Column("effective_from_scene_id", sa.String(length=64), nullable=True),
            sa.Column("effective_from_shot_id", sa.String(length=64), nullable=True),
            sa.Column("effective_order_index", sa.Integer(), nullable=True),
            sa.Column("draft_state", sa.String(length=24), nullable=False, server_default="approved"),
            sa.Column("status", sa.String(length=32), nullable=False, server_default="active"),
            sa.Column("locked", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("previous_version_id", sa.String(length=64), nullable=True),
            sa.Column("source_origin", sa.String(length=128), nullable=False, server_default="manual"),
            sa.Column("asset_version_ref", sa.String(length=128), nullable=True),
            sa.Column("payload", sa.JSON(), nullable=False),
            sa.Column("updated_by_run_id", sa.String(length=64), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        for col in (
            "series_id",
            "entity_type",
            "entity_id",
            "state_kind",
            "effective_from_ep",
            "effective_to_ep",
            "effective_from_scene_id",
            "effective_from_shot_id",
            "draft_state",
            "status",
            "locked",
        ):
            op.create_index(f"ix_series_continuity_entries_{col}", "series_continuity_entries", [col], unique=False)

    if not inspector.has_table("studio_production_queue"):
        op.create_table(
            "studio_production_queue",
            sa.Column("id", sa.String(length=64), primary_key=True, nullable=False),
            sa.Column("target_type", sa.String(length=32), nullable=False, server_default="series"),
            sa.Column("target_id", sa.String(length=64), nullable=False),
            sa.Column("title", sa.String(length=255), nullable=False, server_default=""),
            sa.Column("priority", sa.Integer(), nullable=False, server_default="100"),
            sa.Column("authorization_receipt", sa.String(length=255), nullable=False, server_default=""),
            sa.Column("strategy", sa.JSON(), nullable=False),
            sa.Column("budget_cap", sa.JSON(), nullable=False),
            sa.Column("temporal_workflow_id", sa.String(length=192), nullable=True),
            sa.Column("state", sa.String(length=32), nullable=False, server_default="QUEUED"),
            sa.Column("last_error", sa.Text(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        )
        for col in ("target_type", "target_id", "priority", "temporal_workflow_id", "state"):
            op.create_index(f"ix_studio_production_queue_{col}", "studio_production_queue", [col], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for tbl in ("studio_production_queue", "series_continuity_entries"):
        if inspector.has_table(tbl):
            op.drop_table(tbl)
