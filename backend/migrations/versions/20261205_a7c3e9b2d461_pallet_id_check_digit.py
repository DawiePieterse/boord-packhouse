"""a Capered pallet ID keeps its check digit

Revision ID: a7c3e9b2d461
Revises: f2b6d8e3a157
Created: 2026-12-05 14:00:00

v0.78 kept a Capered pallet label (11 digits: copy number, printed number,
check digit, 46 46444362 4) as the 8-digit printed number, but the pallet ID
the exporter and PPECB write is 9 digits, the check digit included
(464443624). From v0.80 the phone and the server keep the 9 digits. The check
digit can't be worked out, but a delivery note saved before v0.78 kept its
own copy of each pallet with the code as scanned: where one has it, the
pallet gets its full ID back, and so does any note's copy of that pallet that
carries the 8 digits. A pallet with no such copy keeps its 8 digits until its
label is scanned again (the phone and the server count both as the same
pallet). The rule is copied here so this migration never changes.
"""
import json
import re

from alembic import op
import sqlalchemy as sa


revision = 'a7c3e9b2d461'
down_revision = 'f2b6d8e3a157'
branch_labels = None
depends_on = None


def _full(raw: str):
    """The 9-digit pallet ID out of a raw Capered scan, else None."""
    m = re.fullmatch(r"\d{2}(\d{9})", re.sub(r"^\][A-Za-z]\d", "", (raw or "").strip()).replace("\x1d", ""))
    return m.group(1) if m else None


def upgrade() -> None:
    conn = op.get_bind()
    notes = conn.execute(sa.text("SELECT uuid, pallets FROM deliverynote")).fetchall()
    seen = {}  # pallet uuid -> its full ID, from a note's raw copy
    for _, pallets in notes:
        for p in json.loads(pallets or "[]"):
            full = _full(p.get("barcode"))
            if full and p.get("uuid"):
                seen[p["uuid"]] = full
    fixed = {}
    for uuid, barcode in conn.execute(sa.text("SELECT uuid, barcode FROM pallet")).fetchall():
        full = seen.get(uuid)
        if full and re.fullmatch(r"\d{8}", barcode or "") and full[:8] == barcode:
            conn.execute(sa.text("UPDATE pallet SET barcode = :b WHERE uuid = :u"), {"b": full, "u": uuid})
            fixed[uuid] = full
    for note_uuid, pallets in notes:
        copies = json.loads(pallets or "[]")
        changed = False
        for p in copies:
            full = fixed.get(p.get("uuid"))
            if full and p.get("barcode") == full[:8]:
                p["barcode"] = full
                changed = True
        if changed:
            conn.execute(sa.text("UPDATE deliverynote SET pallets = :p WHERE uuid = :u"),
                         {"p": json.dumps(copies), "u": note_uuid})


def downgrade() -> None:
    pass  # the full ID is right either way
