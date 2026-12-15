"""The phones' offline log (routers/offline_log.py)."""
import routers.offline_log as ol


def _spell(uuid, start, end, kind="server", how="back"):
    return {"uuid": uuid, "started_at": start, "ended_at": end, "kind": kind, "how": how}


def test_post_is_open_and_idempotent(client):
    body = {"device": "tablet-abc123", "operator_name": "Promise", "user_agent": "Android",
            "episodes": [_spell("s1", "2026-12-15T08:00:00Z", "2026-12-15T08:05:00Z")]}
    r = client.post("/api/offline-log", json=body, headers={"X-Forwarded-For": "100.127.126.45"})
    assert r.status_code == 200 and r.json()["taken"] == ["s1"]
    # sent again (the answer was lost): taken again, kept once, the first copy standing
    body["episodes"][0]["ended_at"] = "2026-12-15T09:00:00Z"
    assert client.post("/api/offline-log", json=body).json()["taken"] == ["s1"]


def test_report_needs_the_pin(client):
    assert client.get("/api/offline-log/report").status_code == 401
    assert client.put("/api/offline-log/phones/x", json={"name": "y"}).status_code == 401


def test_report_per_phone(admin_client, monkeypatch):
    monkeypatch.setattr(ol, "tailscale_names", lambda: {"100.127.126.45": "RugKing 3 Pro"})
    from routers.sulfur import _iso, _now
    from datetime import timedelta
    now = _now()
    t = lambda mins: _iso(now - timedelta(minutes=mins))  # noqa: E731
    admin_client.post("/api/offline-log", headers={"X-Forwarded-For": "100.127.126.45"}, json={
        "device": "tablet-aaa", "operator_name": "Promise", "episodes": [
            _spell("a1", t(60), t(50)),                       # 10 min, Tailscale
            _spell("a2", t(30), t(29), kind="network"),       # 1 min, no network
            _spell("a3", t(20), t(25)),                       # ends before it starts: clamped to 0
            _spell("bad", t(10), t(5), kind="wifi"),          # not a kind: dropped
        ]})
    admin_client.post("/api/offline-log", json={"device": "tablet-bbb", "episodes": []})  # never drops
    rep = admin_client.get("/api/offline-log/report").json()
    a, b = rep["phones"]
    assert a["device"] == "tablet-aaa" and a["tailscale_name"] == "RugKing 3 Pro" and a["tailnet_ip"] == "100.127.126.45"
    assert a["count"] == 3 and a["seconds"] == 660 and a["longest"] == 600
    assert a["server"] == {"count": 2, "seconds": 600} and a["network"] == {"count": 1, "seconds": 60}
    assert b["device"] == "tablet-bbb" and b["count"] == 0
    assert [s["uuid"] for s in rep["spells"]] == ["a3", "a2", "a1"]
    assert rep["spells"][0]["phone"] == "RugKing 3 Pro"

    assert admin_client.put("/api/offline-log/phones/tablet-aaa", json={"name": " Pallet phone 1 "}).json()["name"] == "Pallet phone 1"
    assert admin_client.get("/api/offline-log/report").json()["spells"][0]["phone"] == "Pallet phone 1"
    assert admin_client.put("/api/offline-log/phones/nope", json={"name": "x"}).status_code == 404


def test_tailscale_names_without_tailscale(monkeypatch):
    monkeypatch.setattr(ol, "_tailscale_exe", lambda: "")
    ol._TS_CACHE.update(at=0.0, names={})
    assert ol.tailscale_names() == {}
