"""revision_owner

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-23 16:03:30.564697

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '0004'
down_revision: Union[str, Sequence[str], None] = '0003'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema (compatible with both PostgreSQL and SQLite batch mode)."""
    with op.batch_alter_table('revisions') as batch_op:
        batch_op.add_column(sa.Column('owner_id', sa.String(), nullable=True))
        batch_op.alter_column('project_id', existing_type=sa.VARCHAR(), nullable=True)
        batch_op.create_index(op.f('ix_revisions_owner_id'), ['owner_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema (compatible with both PostgreSQL and SQLite batch mode)."""
    op.execute("delete from revisions where project_id is null")  # 旧表放不下没有项目的历史
    with op.batch_alter_table('revisions') as batch_op:
        batch_op.drop_index(op.f('ix_revisions_owner_id'))
        batch_op.alter_column('project_id', existing_type=sa.VARCHAR(), nullable=False)
        batch_op.drop_column('owner_id')
