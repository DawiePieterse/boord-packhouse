"""the phones' offline log

Revision ID: 9d4f2a6b8c13
Revises: a7c3e9b2d461
Created: 2026-12-15 12:00:00

Each phone records when it could not reach the server, and why (no network
on the phone, or a network but no server: Tailscale), and sends it once it
can. Settings -> Setup shows which phones drop, how often and for how long.
"""
from alembic import op
import sqlalchemy as sa
import sqlmodel  # noqa: F401


revision = '9d4f2a6b8c13'
down_revision = 'a7c3e9b2d461'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'phone',
        sa.Column('device', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('name', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default=''),
        sa.Column('tailnet_ip', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default=''),
        sa.Column('user_agent', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default=''),
        sa.Column('operator_name', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default=''),
        sa.Column('last_seen', sa.DateTime(), nullable=True),
        sa.PrimaryKeyConstraint('device'),
    )
    op.create_table(
        'offlineepisode',
        sa.Column('uuid', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('device', sqlmodel.sql.sqltypes.AutoString(), nullable=False),
        sa.Column('started_at', sa.DateTime(), nullable=False),
        sa.Column('ended_at', sa.DateTime(), nullable=False),
        sa.Column('kind', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default='server'),
        sa.Column('how', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default='back'),
        sa.Column('operator_name', sqlmodel.sql.sqltypes.AutoString(), nullable=False, server_default=''),
        sa.Column('received_at', sa.DateTime(), nullable=True),
        sa.PrimaryKeyConstraint('uuid'),
    )
    with op.batch_alter_table('offlineepisode') as batch_op:
        batch_op.create_index('ix_offlineepisode_device', ['device'])
        batch_op.create_index('ix_offlineepisode_started_at', ['started_at'])


def downgrade() -> None:
    op.drop_table('offlineepisode')
    op.drop_table('phone')
