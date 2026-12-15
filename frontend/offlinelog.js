// The phone's offline log: each spell this phone could not reach the server,
// and why, sent to POST /api/offline-log once it can (routers/offline_log.py;
// Settings -> Setup shows which phones drop). The phone keeps it because it
// can't tell the server while it lasts.
//
// - A spell starts when the app goes offline (Boord.setOffline: a request
//   that failed, or the browser's offline event; app.js calls change()) and
//   ends when it is back. kind "network" is no Wi-Fi or mobile data on the
//   phone (navigator.onLine), "server" a network but no server: nearly
//   always Tailscale asleep. A change of kind ends one spell and starts the next.
// - A phone that sleeps or puts the app away stops counting. The open spell
//   is stamped every SEEN_EVERY_MS; back after more than GAP_MS without a
//   stamp, it ends at the last one, how "closed" (so it may have been longer),
//   and a new spell starts if it is still offline.
// - Spells shorter than MIN_MS are dropped: a phone waking from sleep misses
//   a sync or two before its Wi-Fi is back, which says nothing about the Wi-Fi.
// - Times are Store.now(), the server-corrected clock.
const OfflineLog = (() => {
  const OPEN = "ph_offline_open";   // {uuid, started_at, kind, seen}
  const DONE = "ph_offline_log";    // ended spells not yet taken by the server
  const SEEN_EVERY_MS = 15 * 1000;
  const GAP_MS = 60 * 1000;
  const MIN_MS = 30 * 1000;
  const KEEP = 500;
  let sending = false;

  const read = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) || fallback; } catch (_) { return fallback; } };
  const write = (k, v) => { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); };
  const iso = (ms) => new Date(ms).toISOString();
  const kindNow = () => (navigator.onLine ? "server" : "network");

  function finish(open, endMs, how) {
    write(OPEN, null);
    if (endMs - open.started_at < MIN_MS) return;
    const done = read(DONE, []);
    done.push({ uuid: open.uuid, started_at: iso(open.started_at), ended_at: iso(endMs), kind: open.kind, how });
    write(DONE, done.slice(-KEEP));
  }

  // A spell left open by a phone that slept, or an app that was closed.
  function stale() {
    const open = read(OPEN, null);
    if (open && Store.now() - open.seen > GAP_MS) finish(open, open.seen, "closed");
  }

  function change(offline) {
    stale();
    const open = read(OPEN, null);
    const now = Store.now();
    if (!offline) {
      if (open) finish(open, now, "back");
      send();
      return;
    }
    const kind = kindNow();
    if (open && open.kind === kind) { open.seen = now; write(OPEN, open); return; }
    if (open) finish(open, now, "back");
    write(OPEN, { uuid: Boord.uuid(), started_at: now, kind, seen: now });
  }

  function lastOperator() {
    try { return (JSON.parse(localStorage.getItem("ph_operator")).worker || {}).name || ""; } catch (_) { return ""; }
  }

  // Also sent with no spells: the phone saying it is there, so the report
  // lists the phones that never drop too.
  async function send() {
    if (sending || Boord.isOffline()) return;
    sending = true;
    const spells = read(DONE, []);
    try {
      const out = await Boord.api("/api/offline-log", { method: "POST", body: {
        device: Store.device(), operator_name: lastOperator(), user_agent: navigator.userAgent, episodes: spells } });
      const taken = new Set(out.taken || []);
      write(DONE, read(DONE, []).filter((s) => !taken.has(s.uuid)));
    } catch (_) {
      // kept for the next time
    } finally {
      sending = false;
    }
  }

  function start() {
    stale();
    setInterval(() => {
      const open = read(OPEN, null);
      if (!open) return;
      if (Store.now() - open.seen > GAP_MS) change(Boord.isOffline()); // back from sleep
      else { open.seen = Store.now(); write(OPEN, open); }
    }, SEEN_EVERY_MS);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) change(Boord.isOffline()); });
    if (Boord.isOffline()) change(true);
    setTimeout(send, 5000); // once the first sync has said whether the server is there
    setInterval(() => { if (read(DONE, []).length) send(); }, 5 * 60 * 1000);
  }

  return { start, change, send, pending: () => read(DONE, []).length };
})();
