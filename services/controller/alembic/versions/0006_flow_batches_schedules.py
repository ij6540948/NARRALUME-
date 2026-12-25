"""flow_batches_schedules

Revision ID: 0006
Revises: 0005
Create Date: 2026-12-25 11:15:00.000000

"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | Sequence[str] | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create flow_batches and flow_schedules tables for A20-11 & A20-26."""
    op.create_table(
        "flow_batches",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("project_id", sa.String(), nullable=False),
        sa.Column("workflow_id", sa.String(), nullable=False),
        sa.Column("max_concurrency", sa.Integer(), nullable=False, server_default="4"),
        sa.Column("state", sa.String(), nullable=False, server_default="running"),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_flow_batches_project_id"), "flow_batches", ["project_id"], unique=False)
    op.create_index(op.f("ix_flow_batches_state"), "flow_batches", ["state"], unique=False)

    op.create_table(
        "flow_schedules",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("project_id", sa.String(), nullable=False),
        sa.Column("workflow_id", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False, server_default=""),
        sa.Column("cron", sa.String(), nullable=False),
        sa.Column("timezone", sa.String(), nullable=False, server_default="UTC"),
        sa.Column("overlap_policy", sa.String(), nullable=False, server_default="skip"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("inputs", sa.JSON(), nullable=False),
        sa.Column("next_run_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_run_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_flow_schedules_project_id"), "flow_schedules", ["project_id"], unique=False)


def downgrade() -> None:
    """Drop flow_schedules and flow_batches tables."""
    op.drop_index(op.f("ix_flow_schedules_project_id"), table_name="flow_schedules")
    op.drop_table("flow_schedules")
    op.drop_index(op.f("ix_flow_batches_state"), table_name="flow_batches")
    op.drop_index(op.f("ix_flow_batches_project_id"), table_name="flow_batches")
    op.drop_table("flow_batches")
