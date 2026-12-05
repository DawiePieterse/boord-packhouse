"""an export note's vessel and departure date

Revision ID: f2b6d8e3a157
Revises: c8d1f4a27e93
Created: 2026-12-05 12:00:00

PPECB's inspection findings sheet has no place for the ship, and the inspector
wants it. An export note now keeps the vessel's name and the day it sails,
both optional, and the sheet prints them in its empty row 12.
"""
from alembic import op
import sqlalchemy as sa
import sqlmodel  # noqa: F401


revision = 'f2b6d8e3a157'
down_revision = 'c8d1f4a27e93'
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table('deliverynote') as batch_op:
        batch_op.add_column(sa.Column('vessel', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default=''))
        batch_op.add_column(sa.Column('departs_on', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default=''))


def downgrade() -> None:
    with op.batch_alter_table('deliverynote') as batch_op:
        batch_op.drop_column('departs_on')
        batch_op.drop_column('vessel')
