"""pallet barcode of a Capered pallet ID label as its printed number

Revision ID: c8d1f4a27e93
Revises: e5a3c9d17b48
Created: 2026-12-03 12:00:00

The Code 39 pallet ID labels on LW's pallets hold 11 digits: a copy number
that differs on every label of the same pallet (46, 47, 48 ...), then the
printed pallet number and a check digit (46445011 0). Saved whole, the
pallet's labels read as different pallets and the export forms showed a number
the label doesn't. Keep the printed number, as export_forms.pallet_code does
from now on (the rule is copied here so this migration never changes). The
SSCC rule of v0.69 is kept as it was. Delivery notes keep their own copies as
they went out; their papers clean the code when drawn.
"""
import re

from alembic import op
import sqlalchemy as sa


revision = 'c8d1f4a27e93'
down_revision = 'e5a3c9d17b48'
branch_labels = None
depends_on = None


def _code(code: str) -> str:
    c = re.sub(r"^\][A-Za-z]\d", "", code.strip()).replace("\x1d", "")
    m = re.fullmatch(r"\(?00\)?(\d{18})|\d{2}(\d{8})\d", c)
    return (m.group(1) or m.group(2)) if m else c


def upgrade() -> None:
    conn = op.get_bind()
    for uuid, barcode in conn.execute(sa.text("SELECT uuid, barcode FROM pallet")).fetchall():
        if _code(barcode) != barcode:
            conn.execute(sa.text("UPDATE pallet SET barcode = :b WHERE uuid = :u"), {"b": _code(barcode), "u": uuid})


def downgrade() -> None:
    pass  # the copy number each label carried is not kept; the printed number is right either way
