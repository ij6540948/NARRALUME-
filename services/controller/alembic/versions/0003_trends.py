"""trends

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-23

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '0003'
down_revision: Union[str, Sequence[str], None] = '0002'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

PLACES = ('subtitle_language', 'creator_region', 'audience_region')


def upgrade() -> None:
    """Upgrade schema."""
    for name in PLACES:
        op.add_column('trend_candidates', sa.Column(name, sa.String(), nullable=False, server_default=''))
    with op.batch_alter_table('trend_candidates') as batch_op:
        for name in PLACES:
            batch_op.alter_column(name, existing_type=sa.String(), server_default=None)
        batch_op.alter_column('published_at', existing_type=sa.DateTime(timezone=True), nullable=True)
    op.execute('UPDATE trend_candidates SET published_at = NULL')  # 以前存的是入库时间，不是真的发布时间
    op.create_table('trend_advice',
    sa.Column('id', sa.String(), nullable=False),
    sa.Column('want', sa.Text(), nullable=False),
    sa.Column('answer', sa.JSON(), nullable=False),
    sa.Column('cited', sa.JSON(), nullable=False),
    sa.Column('covers', sa.JSON(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_trend_advice_created_at'), 'trend_advice', ['created_at'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(op.f('ix_trend_advice_created_at'), table_name='trend_advice')
    op.drop_table('trend_advice')
    op.execute('UPDATE trend_candidates SET published_at = observed_at WHERE published_at IS NULL')
    with op.batch_alter_table('trend_candidates') as batch_op:
        batch_op.alter_column('published_at', existing_type=sa.DateTime(timezone=True), nullable=False)
        for name in PLACES:
            batch_op.drop_column(name)
