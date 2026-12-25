"""asset_dependencies

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-25 04:55:00.000000

"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | Sequence[str] | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create asset_dependencies lineage table."""
    op.create_table(
        "asset_dependencies",
        sa.Column("id", sa.String(), nullable=False),
        sa.Column("upstream_asset_id", sa.String(), nullable=False),
        sa.Column("downstream_asset_id", sa.String(), nullable=False),
        sa.Column("relation", sa.String(), nullable=False, server_default="derived_from"),
        sa.Column("project_id", sa.String(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["downstream_asset_id"], ["assets.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["upstream_asset_id"], ["assets.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_asset_dependencies_upstream_asset_id"), "asset_dependencies", ["upstream_asset_id"], unique=False)
    op.create_index(op.f("ix_asset_dependencies_downstream_asset_id"), "asset_dependencies", ["downstream_asset_id"], unique=False)
    op.create_index(op.f("ix_asset_dependencies_project_id"), "asset_dependencies", ["project_id"], unique=False)


def downgrade() -> None:
    """Drop asset_dependencies lineage table."""
    op.drop_index(op.f("ix_asset_dependencies_project_id"), table_name="asset_dependencies")
    op.drop_index(op.f("ix_asset_dependencies_downstream_asset_id"), table_name="asset_dependencies")
    op.drop_index(op.f("ix_asset_dependencies_upstream_asset_id"), table_name="asset_dependencies")
    op.drop_table("asset_dependencies")
