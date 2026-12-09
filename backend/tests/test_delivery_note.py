"""Delivery notes: the pallets' editable sync, a number unique among live
notes, the Pallet Stack pallets on it (a copy of each, each on one note), the
settings it picks from, and the paper note as a PDF."""
from datetime import datetime, timezone

import pytest

from tests.test_consignment import LINE, cons, pallet
from tests.test_consignment import sync as sync_pallets

NOW = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def note(uuid="n1", note_no=1335, pallets=("p1",), **kw):
    return {"uuid": uuid, "note_no": note_no, "created_at": NOW, "receiver_id": 2,
            "receiver": "Boeretrust\nTshwane Mark\nPretoria", "transporter_id": 2, "transporter": "Go Fresh",
            "loaded_on": "2026-10-26", "offloaded_on": "2026-10-27", "pallets": [{"uuid": u} for u in pallets], **kw}


def sync(client, *notes):
    r = client.post("/api/deliverynote/sync", json={"device": "phone-1", "notes": list(notes)})
    assert r.status_code == 200
    return r.json()


def notes(client):
    return client.get("/api/deliverynote/state").json()["notes"]


@pytest.fixture
def pallets(client):
    sync_pallets(client, [cons()], [pallet("p1"), pallet("p2", barcode="B2")])


def test_sync_is_idempotent_and_editable_and_keeps_who_made_it(client, pallets):
    assert sync(client, note(made_by="W1", made_by_name="Thandi"))["synced"] == ["n1"]
    sync(client, note(seal_no="S9", made_by="W2", made_by_name="Sipho", changed_by_name="Sipho"))
    [n] = notes(client)
    assert (n["seal_no"], n["made_by_name"], n["changed_by_name"], n["receiver_id"]) == ("S9", "Thandi", "Sipho", 2)


def test_the_note_keeps_its_own_copy_of_each_pallet(client, pallets):
    sync(client, note(pallets=("p1", "p2")))
    sync_pallets(client, pallets=[pallet("p1", supplier_name="Changed later")])
    [p1, p2] = notes(client)[0]["pallets"]
    assert (p1["pallet_ref"], p1["supplier_name"], p1["lines"][0]["cartons"]) == ("001", "Own fruit", 60)
    assert (p2["uuid"], p2["barcode"], p2["market_name"]) == ("p2", "B2", "USA Sea Freight")


def test_a_pallet_is_on_one_live_note(client, pallets):
    sync(client, note())
    assert "already on note 1335" in sync(client, note("n2", 1336))["rejected"][0]["error"]
    sync(client, note(removed=True))
    assert sync(client, note("n2", 1336))["synced"] == ["n2"]


def test_number_is_unique_until_the_note_is_removed(client, pallets):
    sync(client, note())
    assert "already used" in sync(client, note("n2", pallets=("p2",)))["rejected"][0]["error"]
    sync(client, note(removed=True))
    assert sync(client, note("n2", pallets=("p2",)))["synced"] == ["n2"]


@pytest.mark.parametrize("bad", [
    {"note_no": 0}, {"receiver": " "}, {"loaded_on": ""}, {"offloaded_on": "27/10"}, {"pallets": ()},
    {"pallets": ("nope",)}, {"pallets": ("p1", "p1")},
])
def test_bad_notes_are_rejected_not_stored(client, pallets, bad):
    assert sync(client, note(**bad))["rejected"][0]["uuid"] == "n1"
    assert notes(client) == []


def test_pdf_is_the_paper_note_for_local_notes_only(client, pallets):
    sync_pallets(client, pallets=[pallet("p3", barcode="B3", market_id=5, market_name="Local")])
    sync(client, note(pallets=("p3",), cooled_to="8"), note("n2", 1336, pallets=("p1", "p2")))
    r = client.get("/api/deliverynote/n1/pdf")
    assert r.status_code == 200 and r.content.startswith(b"%PDF")
    assert "afleweringsnota_B-1335.pdf" in r.headers["content-disposition"]
    assert client.get("/api/deliverynote/n2/pdf").status_code == 409  # USA pallets: their papers instead
    assert client.get("/api/deliverynote/nope/pdf").status_code == 404


def test_options_come_from_settings_which_need_the_pin(client, admin_client):
    o = client.get("/api/deliverynote/options").json()
    assert ([t["name"] for t in o["transporters"]], o["cooled_to"], o["last_no"]) == (["Go Fresh", "Self"], 8.0, None)  # A to Z
    assert [r["name"] for r in o["receivers"]] == ["Boeretrust", "Laughing Waters Lietsjies"]
    assert (o["receivers"][0]["market"], o["receivers"][0]["city"]) == ("Tshwane Mark", "Pretoria")
    r = admin_client.post("/api/settings/receivers", json={"name": " Dapper ", "market": "Joburg Mark", "city": "Johannesburg"})
    assert r.json()["name"] == "Dapper"
    admin_client.post("/api/settings/receivers", json={"name": "agri Co"})  # capitals or not, A to Z
    assert [r["name"] for r in client.get("/api/deliverynote/options").json()["receivers"]] == [
        "agri Co", "Boeretrust", "Dapper", "Laughing Waters Lietsjies"]
    admin_client.put("/api/settings/transporters/1", json={"name": "Self", "active": False})
    assert admin_client.put("/api/settings/deliverynote", json={"cooled_to": 5}).json()["cooled_to"] == 5
    t = admin_client.post("/api/settings/targetreceivers", json={"name": " Seasons Farm Fresh ", "address": " Philadelphia ", "market": "usa"}).json()
    assert (t["name"], t["address"], t["market"]) == ("Seasons Farm Fresh", "Philadelphia", "USA")
    assert admin_client.post("/api/settings/targetreceivers", json={"name": "X", "market": "UK"}).status_code == 422
    admin_client.post("/api/settings/targetreceivers", json={"name": "Old one", "market": "EU", "active": False})
    assert [r["name"] for r in client.get("/api/deliverynote/options").json()["target_receivers"]] == ["Seasons Farm Fresh"]
    assert admin_client.put("/api/settings/deliverynote", json={"cooled_to": 99}).status_code == 422
    o = client.get("/api/deliverynote/options").json()
    assert ([t["name"] for t in o["transporters"]], len(o["receivers"]), o["cooled_to"]) == (["Go Fresh"], 4, 5)
    admin_client.post("/api/admin/logout")
    assert client.get("/api/settings/receivers").status_code == 401
    assert client.put("/api/settings/deliverynote", json={"cooled_to": 5}).status_code == 401


def test_delete_only_what_no_live_note_uses(client, admin_client, pallets):
    sync(client, note())  # receiver 2, transporter 2
    assert admin_client.delete("/api/settings/receivers/2").status_code == 409
    assert admin_client.delete("/api/settings/transporters/2").status_code == 409
    assert admin_client.delete("/api/settings/transporters/1").status_code == 200
    sync(client, note(removed=True))
    assert admin_client.delete("/api/settings/receivers/2").status_code == 200


def test_last_number_follows_notes_and_settings_can_change_it(client, admin_client, pallets):
    last = lambda: client.get("/api/deliverynote/options").json()["last_no"]  # noqa: E731
    sync(client, note())
    assert last() == 1335
    # Mistyped 13350 then corrected: Settings sets it back, a lower note never pulls it down.
    assert admin_client.put("/api/settings/deliverynote", json={"cooled_to": 8, "last_no": 1340}).status_code == 200
    assert last() == 1340
    sync(client, note("n2", 1336, pallets=("p2",)))
    assert last() == 1340
    sync(client, note("n2", 1341, pallets=("p2",)))
    assert last() == 1341
    assert admin_client.put("/api/settings/deliverynote", json={"cooled_to": 8, "last_no": 0}).status_code == 422
    admin_client.put("/api/settings/deliverynote", json={"cooled_to": 8, "last_no": None})
    assert last() == 1341  # cleared: the highest note ever used


def test_usa_forms_are_the_departments_workbook_filled_in(client, pallets):
    import zipfile
    from io import BytesIO

    from openpyxl import load_workbook
    sync(client, note(pallets=("p1", "p2")))
    r = client.get("/api/deliverynote/n1/usa_forms.xlsx")
    assert r.status_code == 200 and 'usa_forms_LW-1335.xlsx' in r.headers["content-disposition"]
    wb = load_workbook(BytesIO(r.content))
    # 2 lines: all on the first inspection sheet, so no blank second one
    assert wb.sheetnames == ["Phyto (1)", "Phyto (2)", "Consignment 1", "Inspection Sheet"]
    p, p2, c, ins = wb["Phyto (1)"], wb["Phyto (2)"], wb["Consignment 1"], wb["Inspection Sheet"]
    assert (p["C5"].value, p["B27"].value, p["N28"].value, p["K19"].value, p["L23"].value, p["B29"].value, p["A29"].value) == (
        "LW 1335", "060099005963004759", "002", 120, 2, None, None)
    assert (p2["C5"].value, p2["A27"].value, p2["H19"].value) == ("LW 1335", None, None)  # nothing on page 2
    assert (c["K2"].value, c["C12"].value, c["F2"].value, c["K32"].value, c["K8"].value) == ("LW 1335", "B2", "Boeretrust", 120, "USA")
    assert (ins["A16"].value, ins["D17"].value, ins["A18"].value, ins["S4"].value) == ("B2", "USA", None, "Rev     2")
    assert (ins["E12"].value, ins["O12"].value) == ("VESSEL:", "DEPARTURE DATE:")  # USA by sea: for a pen
    with zipfile.ZipFile(BytesIO(r.content)) as z:  # their logo and stamps, and values only: nothing left to work out
        assert "xl/media/image2.jpeg" in z.namelist() and "xl/calcChain.xml" not in z.namelist()
        assert not any(b"<f>" in z.read(n) for n in z.namelist() if n.startswith("xl/worksheets/"))
    assert client.get("/api/deliverynote/nope/usa_forms.xlsx").status_code == 404
    assert client.get("/api/deliverynote/n1/usa.xlsx").status_code == 404  # no simple sheets


def test_export_pdfs_are_excels_own_on_the_farm_pc(client, pallets, monkeypatch):
    import subprocess

    import export_forms
    sync(client, note(pallets=("p1", "p2")))
    r = client.get("/api/deliverynote/n1/usa_forms.pdf")  # not on Windows: no Excel to make it
    assert r.status_code == 503 and "Excel" in r.json()["detail"]
    assert client.get("/api/deliverynote/n1/uk_forms.pdf").status_code == 404
    assert client.get("/api/deliverynote/nope/usa_forms.pdf").status_code == 404

    seen = {}

    def excel(cmd, env, **kw):  # stands in for PowerShell driving Excel
        seen["xlsx"] = open(env["FORMS_IN"], "rb").read()
        with open(env["FORMS_OUT"], "wb") as f:
            f.write(b"%PDF from Excel")
        return subprocess.CompletedProcess(cmd, 0, "", "")
    monkeypatch.setattr(export_forms.sys, "platform", "win32")
    monkeypatch.setattr(export_forms.subprocess, "run", excel)
    r = client.get("/api/deliverynote/n1/usa_forms.pdf")
    assert r.status_code == 200 and r.content == b"%PDF from Excel" and 'usa_forms_LW-1335.pdf' in r.headers["content-disposition"]
    assert seen["xlsx"] == client.get("/api/deliverynote/n1/usa_forms.xlsx").content  # the very workbook the Excel button gives

    def broken(cmd, env, **kw):
        return subprocess.CompletedProcess(cmd, 1, "", "Retrieving the COM class factory failed\nmore")
    monkeypatch.setattr(export_forms.subprocess, "run", broken)
    r = client.get("/api/deliverynote/n1/eu_forms.pdf")
    assert r.status_code == 503 and "COM class factory failed" in r.json()["detail"]


def test_the_forms_hold_21_pallet_lines_numbered_on_over_the_phyto_pages():
    import json as _json
    from io import BytesIO

    import pytest
    from openpyxl import load_workbook

    import export_forms
    from models import DeliveryNote
    line = {"cartons": 192, "packaging_name": "Rhino 4.5 kg XL", "carton_kg": 4.5, "block_name": "Block 34"}

    def note_of(k):
        return DeliveryNote(uuid="x", note_no=7, created_at=datetime.now(), loaded_on="2026-11-18", receiver="AgriLink",
                            pallets=_json.dumps([{"pallet_ref": f"{i:03d}", "barcode": f"B{i}", "date_code": "7304",
                                                  "market_name": "USA", "lines": [line]} for i in range(k)]))
    wb = load_workbook(BytesIO(export_forms.forms(note_of(21))))
    p, p2, c = wb["Phyto (1)"], wb["Phyto (2)"], wb["Consignment 1"]
    assert (p["A39"].value, p["B39"].value, p["J39"].value, p["L39"].value, p["M39"].value) == (13, "B12", 34, 7304, "XL")
    assert (p2["A27"].value, p2["B34"].value, p2["K19"].value, p2["L19"].value, p2["A35"].value) == (14, "B20", 8 * 192, 8, None)
    assert (c["C31"].value, c["J31"].value, c["I31"].value, c["C6"].value.day) == ("B20", "Rhino 4.5 kg", 34, 18)
    ins2 = wb["Inspection Sheet (2)"]
    assert (ins2["A14"].value, ins2["A32"].value, ins2["A34"].value, ins2["D33"].value) == ("B11", "B20", None, "USA")
    assert (ins2["C32"].value, ins2["C34"].value) == (1, None)  # no stray Class 1 on an empty row
    sheets = lambda k: load_workbook(BytesIO(export_forms.forms(note_of(k)))).sheetnames
    assert "Inspection Sheet (2)" not in sheets(11) and "Inspection Sheet (2)" in sheets(12)
    with pytest.raises(export_forms.TooManyLines):
        export_forms.forms(note_of(22))


def test_eu_papers_are_the_same_without_the_phyto_pages(client, admin_client, pallets):
    from io import BytesIO

    from openpyxl import load_workbook
    t = admin_client.post("/api/settings/targetreceivers", json={"name": "Rotterdam Fresh", "market": "EU"}).json()
    sync(client, note(pallets=("p1", "p2"), target_receiver_id=t["id"], target_receiver="Rotterdam Fresh\nRotterdam"))
    wb = load_workbook(BytesIO(client.get("/api/deliverynote/n1/eu_forms.xlsx").content))
    assert wb.sheetnames == ["Consignment 1", "Inspection Sheet"]
    c, ins = wb["Consignment 1"], wb["Inspection Sheet"]
    assert (c["K8"].value, ins["D15"].value) == ("EU", "EU")
    assert client.get("/api/deliverynote/n1/uk_forms.xlsx").status_code == 404
    # In use on a note: retire it, don't delete it.
    assert admin_client.delete(f"/api/settings/targetreceivers/{t['id']}").status_code == 409


def test_a_sea_freight_note_has_a_vessel_on_its_inspection_sheets(client, pallets):
    from io import BytesIO

    from openpyxl import load_workbook
    sync_pallets(client, pallets=[pallet("p3", barcode="B3", market_id=3, market_name="EU Sea Freight")])
    sync(client, note("n3", 1340, pallets=("p3",)))
    ins = load_workbook(BytesIO(client.get("/api/deliverynote/n3/eu_forms.xlsx").content))["Inspection Sheet"]
    assert (ins["E12"].value, ins["O12"].value) == ("VESSEL:", "DEPARTURE DATE:")  # no ship yet: for a pen
    sync(client, note("n3", 1340, pallets=("p3",), vessel=" MSC Aurora ", departs_on="2026-12-12"))
    wb = load_workbook(BytesIO(client.get("/api/deliverynote/n3/eu_forms.xlsx").content))
    for ins in (wb["Inspection Sheet"],):
        assert (ins["E12"].value, ins["O12"].value) == ("VESSEL:  MSC Aurora", "DEPARTURE DATE:  2026/12/12")
    assert client.post("/api/deliverynote/sync", json={"notes": [note("n3", 1340, pallets=("p3",), departs_on="12 Dec")]}).json()["rejected"]
    # USA by sea has them too (v0.87), on its own forms.
    sync(client, note(pallets=("p1",), vessel="MSC Aurora", departs_on="2026-12-12"))
    n1 = next(n for n in notes(client) if n["uuid"] == "n1")
    assert (n1["vessel"], n1["departs_on"]) == ("MSC Aurora", "2026-12-12")
    ins = load_workbook(BytesIO(client.get("/api/deliverynote/n1/usa_forms.xlsx").content))["Inspection Sheet"]
    assert (ins["E12"].value, ins["O12"].value) == ("VESSEL:  MSC Aurora", "DEPARTURE DATE:  2026/12/12")
    # Air freight (or local) has none: the same rule on the phone (bySea) and the server.
    from export_forms import by_sea
    assert [by_sea(m) for m in ("USA", "EU", "USA Sea Freight", "EU Air Freight", "Local", None)] == [
        True, True, True, False, False, False]


def test_the_second_inspection_sheet_takes_the_vessel_from_the_first():
    # Typed once in Excel, on the first sheet: the second's cells follow it.
    import json as _json
    from io import BytesIO

    from openpyxl import load_workbook

    import export_forms
    from models import DeliveryNote
    line = {"cartons": 252, "packaging_name": "2kg", "carton_kg": 2, "block_name": "ML2"}
    n = DeliveryNote(uuid="x", note_no=7, created_at=datetime.now(), loaded_on="2026-12-09", receiver="TFFGSA",
                     vessel="MSC Aurora", departs_on="2026-12-12",
                     pallets=_json.dumps([{"pallet_ref": f"{i:03d}", "barcode": f"B{i}", "date_code": "0205",
                                           "market_name": "EU Sea Freight", "lines": [line]} for i in range(12)]))
    data = export_forms.forms(n, "EU")
    shown, typed = load_workbook(BytesIO(data), data_only=True), load_workbook(BytesIO(data))
    for ref, text in (("E12", "VESSEL:  MSC Aurora"), ("O12", "DEPARTURE DATE:  2026/12/12")):
        assert shown["Inspection Sheet"][ref].value == shown["Inspection Sheet (2)"][ref].value == text
        assert typed["Inspection Sheet (2)"][ref].value == f"='Inspection Sheet'!{ref}"


def test_a_local_note_has_no_target_receiver(client, pallets):
    sync_pallets(client, pallets=[pallet("p3", barcode="B3", market_id=5, market_name="Local")])
    sync(client, note(pallets=("p3",), target_receiver_id=1, target_receiver="Someone", vessel="X", departs_on="2026-12-12"))
    [n] = notes(client)
    assert (n["target_receiver_id"], n["target_receiver"], n["vessel"], n["departs_on"]) == (None, "", "", "")


def test_the_number_is_b_for_local_and_lw_for_export():
    import json as _json

    from export_forms import note_label
    from models import DeliveryNote

    def label(*markets):
        return note_label(DeliveryNote(uuid="x", note_no=1335, created_at=datetime.now(),
                                       pallets=_json.dumps([{"market_name": m} for m in markets])))
    assert (label("Local"), label("USA Sea Freight"), label("EU Air Freight"), label("Local", "EU Sea Freight"),
            label("Europe")) == ("B-1335", "LW-1335", "LW-1335", "LW-1335", "B-1335")


def test_a_note_does_not_mix_markets(client, pallets):
    from export_forms import market_group
    sync_pallets(client, pallets=[pallet("p3", barcode="B3", market_id=5, market_name="Local")])
    assert sync(client, note(pallets=("p1", "p3")))["rejected"][0]["error"] == "a note is all USA, all EU or all local pallets"
    assert sync(client, note(pallets=("p1", "p2")))["synced"] == ["n1"]
    assert [market_group(m) for m in ("USA Air Freight", "EU Sea Freight", "Local", "")] == ["usa", "eu", "local", "local"]


def test_a_receiver_copied_with_only_its_name_prints_its_market_and_city(client, admin_client, pallets):
    from io import BytesIO

    from openpyxl import load_workbook
    r = admin_client.post("/api/settings/receivers", json={"name": "ToroFruit", "market": "Joburg Mark", "city": "Johannesburg"}).json()
    sync(client, note(receiver_id=r["id"], receiver="ToroFruit"))  # its market and city set in Settings later
    c = load_workbook(BytesIO(client.get("/api/deliverynote/n1/eu_forms.xlsx").content))["Consignment 1"]
    assert (c["F2"].value, c["F3"].value, c["F4"].value) == ("ToroFruit", "Joburg Mark", "Johannesburg")
    assert notes(client)[0]["receiver"] == "ToroFruit"  # the note's own copy is untouched


def test_a_receivers_address_prints_between_its_market_and_city(client, admin_client, pallets):
    r = admin_client.post("/api/settings/receivers", json={"name": "ToroFruit", "market": "Joburg Mark",
                                                           "address_1": " Stand 5 ", "address_2": "", "city": "Johannesburg"}).json()
    assert (r["address_1"], r["address_2"]) == ("Stand 5", "")  # either line may stay empty
    assert admin_client.post("/api/settings/receivers", json={"name": "Bare"}).status_code == 200
    sync(client, note(receiver_id=r["id"], receiver="ToroFruit"))
    assert client.get("/api/deliverynote/n1/eu_forms.xlsx").status_code == 200  # an export note with no target receiver
    from routers.delivery_note import _live
    from db import get_packhouse_session
    s = next(client.app.dependency_overrides.get(get_packhouse_session, get_packhouse_session)())
    assert _live("n1", s).receiver == "ToroFruit\nJoburg Mark\nStand 5\nJohannesburg"


def test_special_characters_print_rather_than_500(client, pallets):
    """fpdf2's built-in fonts are latin-1: an Afrikaans name is fine, and a
    character outside latin-1 (a euro sign, an emoji) must be replaced, never
    a 500 on the phone's Print or share."""
    sync_pallets(client, pallets=[pallet("p3", barcode="B3", market_id=5, market_name="Local", supplier_name="Boërdery €",
                                         lines=[{**LINE, "packaging_name": "Pre-pac ☃", "block_id": "15", "block_name": "Blok ë", "variety": "Maüritius"}])])
    sync(client, note(pallets=("p3",), receiver="Boëretrust €\nTshwāne", transporter="Go Frësh ☃", seal_no="S€"),
         note("n2", 1336, pallets=("p1", "p2"), receiver="Früit ☃", target_receiver="Tärget ☃\nAddr €"))
    assert client.get("/api/deliverynote/n1/pdf").status_code == 200
    assert client.get("/api/deliverynote/n2/usa_forms.xlsx").status_code == 200


def test_the_forms_run_by_pallet_number_and_a_rhino_is_xl():
    import json as _json
    from io import BytesIO

    from openpyxl import load_workbook

    import export_forms
    from models import DeliveryNote

    def pallet_of(ref, pack):
        return {"pallet_ref": ref, "barcode": f"B{ref}", "date_code": "7304", "market_name": "USA",
                "lines": [{"cartons": 192, "packaging_name": pack, "carton_kg": 4.5}]}
    # Ticked newest first, as LW 2300 was: the forms still run 017, 029, 801.
    n = DeliveryNote(uuid="x", note_no=2300, created_at=datetime.now(), loaded_on="2026-11-18", receiver="AgriLink",
                     pallets=_json.dumps([pallet_of("801", "4.5kg Rhino"), pallet_of("029", "1kg XXL"), pallet_of("017", "Pre-pac")]))
    wb = load_workbook(BytesIO(export_forms.forms(n)))
    p, c = wb["Phyto (1)"], wb["Consignment 1"]
    assert [p[f"N{r}"].value for r in (27, 28, 29)] == ["017", "029", 801]
    assert [p[f"M{r}"].value for r in (27, 28, 29)] == [None, "XXL", "XL"]  # a Rhino is always XL; a pre-pac has no count
    assert [c[f"H{r}"].value for r in (11, 12, 13)] == [None, "XXL", "XL"]
