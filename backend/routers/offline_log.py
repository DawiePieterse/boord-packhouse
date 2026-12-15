"""The phones' offline log: which phones lose the server, when, for how long,
and whether it was the phone's own network or Tailscale.

The phone records each spell itself (frontend/offlinelog.js), since it can't
tell the server while it lasts, and sends them by POST /api/offline-log once
it can: an open floor endpoint like the sync ones, an idempotent upsert by
the phone-made uuid. The same call, with no spells, is the phone saying it is
there, so the report also lists the phones that never drop. The report and
naming a phone are behind the settings PIN.
"""
import json
import os
import shutil
import subprocess
import time
from datetime import datetime, timedelta
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlmodel import Session, select

from admin_auth import require_admin
from db import get_packhouse_session
from models import OfflineEpisode, Phone
from routers.sulfur import _iso, _now, _utc_naive

router = APIRouter(prefix="/api/offline-log", tags=["offline-log"])

KINDS = ("network", "server")
HOWS = ("back", "closed")
MAX_SPELL = timedelta(days=3)   # a phone left off all weekend says nothing about Wi-Fi


class Spell(BaseModel):
    uuid: str
    started_at: datetime
    ended_at: datetime
    kind: str = "server"
    how: str = "back"


class Report(BaseModel):
    device: str
    operator_name: str = ""
    user_agent: str = ""
    episodes: List[Spell] = []


def _client_ip(request: Request) -> str:
    """The phone's tailnet address: `tailscale serve` proxies from 127.0.0.1
    and puts the caller in X-Forwarded-For."""
    fwd = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    ip = fwd or (request.client.host if request.client else "")
    return "" if ip in ("127.0.0.1", "::1", "testclient") else ip


@router.post("")
def receive(body: Report, request: Request, session: Session = Depends(get_packhouse_session)):
    device = body.device.strip()[:64]
    if not device:
        raise HTTPException(422, "device is required")
    now = _now()
    phone = session.get(Phone, device) or Phone(device=device)
    phone.last_seen = now
    phone.tailnet_ip = _client_ip(request) or phone.tailnet_ip
    phone.user_agent = body.user_agent[:300] or phone.user_agent
    phone.operator_name = body.operator_name[:120] or phone.operator_name
    session.add(phone)
    taken = []
    for s in body.episodes[:500]:
        if s.kind not in KINDS or s.how not in HOWS or not s.uuid:
            continue
        start, end = _utc_naive(s.started_at), _utc_naive(s.ended_at)
        end = min(max(end, start), start + MAX_SPELL)
        if session.get(OfflineEpisode, s.uuid) is None:   # the first copy stands
            session.add(OfflineEpisode(uuid=s.uuid, device=device, started_at=start, ended_at=end, kind=s.kind,
                                       how=s.how, operator_name=body.operator_name[:120], received_at=now))
        taken.append(s.uuid)
    session.commit()
    return {"taken": taken, "server_now": _iso(now)}


# ---------------------------------------------------------------------------
# The phones' names in Tailscale, matched by the address a report came from.

_TS_CACHE = {"at": 0.0, "names": {}}


def _tailscale_exe() -> str:
    found = shutil.which("tailscale")
    if found:
        return found
    for candidate in (r"C:\Program Files\Tailscale\tailscale.exe", r"C:\Program Files (x86)\Tailscale\tailscale.exe",
                      "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"):
        if os.path.isfile(candidate):
            return candidate
    return ""


def tailscale_names() -> dict:
    """{tailnet ip: machine name} from `tailscale status --json`, kept a
    minute. Nothing (no Tailscale here, or it fails) is just {}."""
    if time.time() - _TS_CACHE["at"] < 60:
        return _TS_CACHE["names"]
    names = {}
    exe = _tailscale_exe()
    if exe:
        try:
            out = subprocess.run([exe, "status", "--json"], capture_output=True, text=True, timeout=8,
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
            status = json.loads(out or "{}")
            for peer in list((status.get("Peer") or {}).values()) + [status.get("Self") or {}]:
                name = peer.get("HostName") or (peer.get("DNSName") or "").split(".")[0]
                for ip in peer.get("TailscaleIPs") or []:
                    names[ip] = name
        except (OSError, ValueError, subprocess.SubprocessError):
            names = {}
    _TS_CACHE.update(at=time.time(), names=names)
    return names


# ---------------------------------------------------------------------------
# Settings -> Setup

class PhoneName(BaseModel):
    name: str = ""


@router.put("/phones/{device}", dependencies=[Depends(require_admin)])
def name_phone(device: str, body: PhoneName, session: Session = Depends(get_packhouse_session)):
    phone = session.get(Phone, device)
    if phone is None:
        raise HTTPException(404, "No such phone")
    phone.name = body.name.strip()[:60]
    session.add(phone)
    session.commit()
    return {"device": device, "name": phone.name}


@router.get("/report", dependencies=[Depends(require_admin)])
def report(days: int = 7, session: Session = Depends(get_packhouse_session)):
    """Per phone over the last `days`: spells, total and longest time off,
    split by kind; then the latest spells themselves."""
    days = max(1, min(days, 90))
    since = _now() - timedelta(days=days)
    spells = session.exec(select(OfflineEpisode).where(OfflineEpisode.ended_at >= since)
                          .order_by(OfflineEpisode.started_at.desc())).all()
    ts = tailscale_names()
    phones = {}
    for p in session.exec(select(Phone)).all():
        phones[p.device] = {
            "device": p.device, "name": p.name, "tailscale_name": ts.get(p.tailnet_ip, ""),
            "tailnet_ip": p.tailnet_ip, "operator_name": p.operator_name, "last_seen": _iso(p.last_seen),
            "count": 0, "seconds": 0, "longest": 0,
            "network": {"count": 0, "seconds": 0}, "server": {"count": 0, "seconds": 0},
            "last_spell": None,
        }
    for s in spells:
        ph = phones.setdefault(s.device, {
            "device": s.device, "name": "", "tailscale_name": "", "tailnet_ip": "", "operator_name": "",
            "last_seen": None, "count": 0, "seconds": 0, "longest": 0,
            "network": {"count": 0, "seconds": 0}, "server": {"count": 0, "seconds": 0}, "last_spell": None})
        secs = int((s.ended_at - max(s.started_at, since)).total_seconds())
        ph["count"] += 1
        ph["seconds"] += secs
        ph["longest"] = max(ph["longest"], secs)
        ph[s.kind]["count"] += 1
        ph[s.kind]["seconds"] += secs
        ph["last_spell"] = ph["last_spell"] or _iso(s.started_at)
    label = {d: (p["name"] or p["tailscale_name"] or d) for d, p in phones.items()}
    rows = sorted(phones.values(), key=lambda p: (-p["seconds"], label[p["device"]].lower()))
    return {
        "days": days,
        "phones": rows,
        "spells": [{"uuid": s.uuid, "device": s.device, "phone": label.get(s.device, s.device),
                    "started_at": _iso(s.started_at), "ended_at": _iso(s.ended_at),
                    "seconds": int((s.ended_at - s.started_at).total_seconds()),
                    "kind": s.kind, "how": s.how, "operator_name": s.operator_name} for s in spells[:200]],
    }
