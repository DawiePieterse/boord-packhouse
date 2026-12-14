// The Pallet Stack role (the paper consignment sheet) on a phone: one screen
// of pallets. Each pallet is the code scanned off its label, its supplier and
// market, and what is on it: one or more lines of pack, cartons and block.
// Settings -> Pallet Stack sets the packs (with their real carton weight) and
// the markets.
//
// Made on the phone with a uuid and queued in Store's outbox (kind
// consignment / pallet), the sulfur technique (sulfur.js), but pallets stay
// editable: saving again re-queues the whole record (rev). A stack only
// groups pallets and has no screen of its own yet: a new pallet goes on the
// newest one, made the first time. Opens with the badge scan, like the sulfur
// screen: a pallet keeps who scanned it in and who last changed it. Uses
// Operator and renderOperatorBar from sulfur.js, $, esc from app.js and
// Html5Qrcode from shared/vendor.
//
// One supplier at a time: the pack house packs for other growers too, and
// each one's pallets, juice bins and delivery notes are kept apart, numbered
// on their own, and go out on that supplier's own papers. The supplier is
// picked at the top of this screen, Delivery Note and Juice (supplierBar), one
// choice for all three, kept on this phone, the farm's own to start with.

let cn = { view: "list", draft: null };
let palletScanner = null;
let palletConfirm = null;

// A barcode is taken only once the camera reads the same code twice in a row:
// a single read can be noise (ITF and EAN in particular "find" a number in any
// stripes), and it closed the camera at once with a wrong code.
function twiceInARow() {
  let last = null;
  return (text) => { const same = text === last; last = text; return same; };
}

// ---- The supplier being worked on -------------------------------------------

const SUPPLIER_KEY = "ph_supplier";
const ownSupplier = () => Store.suppliers().find((s) => s.is_own_farm) || null;
function currentSupplier() {
  let id = null;
  try { id = Number(localStorage.getItem(SUPPLIER_KEY)) || null; } catch (_) { /* private mode */ }
  const all = Store.suppliers();
  // The one picked, if Boord still has it; else the farm's own. A phone that
  // has never reached the server has no list yet, and nothing to show either.
  return all.find((s) => s.id === id) || ownSupplier() || all[0] || { id: null, name: "" };
}
function pickSupplier(id) {
  try { localStorage.setItem(SUPPLIER_KEY, String(id)); } catch (_) { /* private mode */ }
}
// Whose a pallet, bin or note is. One that does not say (made before they
// were kept per supplier, v0.73) is the farm's own.
const supplierIdOf = (r) => (r.supplier_id == null ? (ownSupplier() || { id: null }).id : r.supplier_id);
const mine = (r) => supplierIdOf(r) === currentSupplier().id;

// The picker at the top of the three lists. With only the farm's own supplier
// in Boord there is nothing to pick, and it stays away.
function supplierBar() {
  const all = Store.suppliers();
  if (all.length < 2) return "";
  const cur = currentSupplier();
  return `
    <label class="bg-white rounded-2xl shadow px-4 py-3 flex items-center gap-3">
      <span class="text-sm font-semibold text-slate-600 shrink-0"><i class="fa-solid fa-truck"></i> Supplier</span>
      <select data-supplierpick class="flex-1 min-w-0 border border-slate-300 rounded-lg px-2 py-2.5 text-lg font-bold">
        ${all.map((s) => `<option value="${esc(s.id)}"${s.id === cur.id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}
      </select>
    </label>`;
}
// A screen's input handler passes its events here first: true when it was the picker.
function supplierPicked(ev) {
  if (!("supplierpick" in ev.target.dataset)) return false;
  pickSupplier(Number(ev.target.value));
  return true;
}

// The pallet number is typed once and then runs on: 001, 002... (or from 100).
// Unique for the season (the calendar year it was scanned in) across every
// stack, among the supplier's own pallets: each supplier's are numbered apart.
// The offer follows the last pallet added, not the highest number, so one
// typed out of the run (803) doesn't drag the series along; a number already
// taken is stepped over.
const seasonOf = (iso) => new Date(iso).getFullYear();
const seasonPallets = (season) => Store.pallets().filter((p) => mine(p) && seasonOf(p.scanned_at) === season);
function nextRef() {
  const ps = seasonPallets(seasonOf(nowIso())).filter((p) => Number(p.pallet_ref) >= 1);
  const used = new Set(ps.map((p) => Number(p.pallet_ref)));
  const last = ps.reduce((a, p) => (!a || p.scanned_at > a.scanned_at ? p : a), null);
  let n = last ? Number(last.pallet_ref) + 1 : 1;
  while (used.has(n) && n < 999) n++;
  return String(Math.min(999, n)).padStart(3, "0");
}
const nowIso = () => new Date(Store.now()).toISOString();
const sum = (rows, f) => rows.reduce((n, r) => n + f(r), 0);
const palletCartons = (p) => sum(p.lines, (l) => l.cartons);
const palletKg = (p) => sum(p.lines, (l) => l.cartons * l.carton_kg);
const kgText = (kg) => `${kg.toLocaleString("en-ZA", { maximumFractionDigits: 1 })} kg`;
// The supplier's pallets, newest first.
const newestFirst = () => Store.pallets().filter(mine).sort((a, b) => (a.scanned_at < b.scanned_at ? 1 : -1));

function renderConsignment() {
  if (cn.view !== "pallet") stopPalletScan();
  renderOperatorBar($("consignmentOperatorBar"));
  $("consignmentOperatorBar").classList.toggle("hidden", cn.view === "pallet"); // the form needs the room
  $("consignmentBody").innerHTML = cn.view === "pallet" ? palletForm() : palletsView();
}

// Today's pallets (this phone's day), and any refused one whatever its day, so it is never lost.
const sameDay = (iso) => new Date(iso).toDateString() === new Date(Store.now()).toDateString();

// Under a heading per market group (USA, EU, Local), newest first within each.
function palletsView() {
  const pallets = newestFirst().filter((p) => sameDay(p.scanned_at) || p.error);
  const rows = MARKET_GROUPS.map(([key]) => {
    const group = pallets.filter((p) => marketGroup(p.market_name) === key);
    if (!group.length) return "";
    return groupHead(key, `${group.length} pallet${group.length === 1 ? "" : "s"} · ${sum(group, palletCartons)} cartons · ${kgText(sum(group, palletKg))}`)
      + group.map((p) => `
    <button type="button" data-pallet="${esc(p.uuid)}" class="${groupRow(key)}">
      ${palletSummary(p)}
      ${p.error ? `<div class="text-sm text-red-600 mt-1">Not saved: ${esc(p.error)}. Tap to fix it.</div>` : ""}
    </button>`).join("");
  }).join("");
  return `
    ${supplierBar()}
    <div class="bg-white rounded-2xl shadow p-4">
      <button type="button" data-add class="w-full boord-btn-primary rounded-xl py-5 text-xl font-bold"><i class="fa-solid fa-barcode"></i> Add a new pallet</button>
    </div>
    <div class="bg-white rounded-2xl shadow px-4 pb-1">
      <div class="${LIST_HEAD}">
        <div class="text-lg font-bold">Pallets added today</div>
        <div class="text-base"><b>${pallets.length}</b> pallet${pallets.length === 1 ? "" : "s"} · <b>${sum(pallets, palletCartons)}</b> cartons · <b>${kgText(sum(pallets, palletKg))}</b></div>
        <div class="text-xs text-white/80">Tap a pallet to edit or delete it.</div>
      </div>
      ${rows || `<div class="text-center text-slate-400 text-sm py-6 border-t">No pallets yet today</div>`}
    </div>
    ${seasonView()}`;
}

// The deleted note a pallet was on, while it is on no live note: free to go
// on another delivery. Highlighted here and on the delivery note's picker.
function freedBy(uuid) {
  const notes = Store.allNotes();
  if (notes.some((n) => !n.removed && n.pallets.some((p) => p.uuid === uuid))) return null;
  return notes.find((n) => n.removed && n.pallets.some((p) => p.uuid === uuid)) || null;
}
const freedTag = (note) => `<div class="text-sm font-semibold text-amber-800 mt-1"><i class="fa-solid fa-rotate-left"></i> Delivery note ${esc(noteLabel(note))} was deleted: free for another delivery</div>`;

// Every pallet packed this season before today (that this phone holds: 90
// days); today's are only in Pallets added today, so none shows twice. Each
// opens to edit like today's; one a deleted delivery note freed stands out.
function seasonView() {
  const season = seasonOf(nowIso());
  const pallets = newestFirst().filter((p) => seasonOf(p.scanned_at) === season && !(sameDay(p.scanned_at) || p.error));
  if (!pallets.length) return "";
  const rows = MARKET_GROUPS.map(([key]) => {
    const group = pallets.filter((p) => marketGroup(p.market_name) === key);
    if (!group.length) return "";
    // Folded until opened, so the season's list doesn't push today's work off
    // the screen; a group holding a freed pallet says so on its heading.
    const freedCount = group.filter((p) => freedBy(p.uuid)).length;
    const head = foldHead("season", key, `${group.length} pallet${group.length === 1 ? "" : "s"} · ${sum(group, palletCartons)} cartons · ${kgText(sum(group, palletKg))}`
      + (freedCount ? `<div class="text-amber-800"><i class="fa-solid fa-rotate-left"></i> ${freedCount} free for another delivery</div>` : ""));
    if (!isOpen("season", key)) return head;
    return head
      + group.map((p) => {
        const freed = freedBy(p.uuid);
        // A freed one opens to change it, or split it: take cartons off here, add a new pallet for them.
        return freed
          ? `<button type="button" data-pallet="${esc(p.uuid)}" class="${groupRow(key, false, "block", "ring-4 ring-inset ring-amber-400 bg-amber-50")}">${palletSummary(p)}${freedTag(freed)}<div class="text-xs text-amber-800">Tap to change or split it.</div></button>`
          : `<button type="button" data-pallet="${esc(p.uuid)}" class="${groupRow(key)}">${palletSummary(p)}</button>`;
      }).join("");
  }).join("");
  return `
    <div class="bg-white rounded-2xl shadow px-4 pb-1">
      ${seasonHead(`Pallets this season (${season})`,
        `<b>${pallets.length}</b> pallet${pallets.length === 1 ? "" : "s"} · <b>${sum(pallets, palletCartons)}</b> cartons · <b>${kgText(sum(pallets, palletKg))}</b>`,
        "Tap a market to show or hide its pallets, a pallet to edit or delete it. Highlighted: its delivery note was deleted, so it can go on another.")}
      ${rows}
    </div>`;
}

// A pallet's market group: usa or eu by the word in its market name, else
// local. Pallet Stack lists pallets by group, and a delivery note holds one
// group (deliverynote.js; export_forms.market_group checks it on the server).
const EXPORT_MARKETS = [["usa", "USA", /\busa\b/i], ["eu", "EU", /\beu\b/i]];
// Juice is a group of its own: juice bins (juice.js), never pallets.
const MARKET_GROUPS = [["usa", "USA"], ["eu", "EU"], ["local", "Local"], ["juice", "Juice"]];
function marketGroup(name) {
  const hit = EXPORT_MARKETS.find(([, , re]) => re.test(name || ""));
  return hit ? hit[0] : "local";
}
const groupTitle = (key) => MARKET_GROUPS.find(([k]) => k === key)[1];

// The heading between market groups in a list: a band across the card in
// the group's colour, its name, a note on the right (its count; why it can't
// be picked), greyed when dim.
const GROUP_BAND = { usa: "bg-blue-100 border-blue-600 text-blue-900", eu: "bg-violet-100 border-violet-600 text-violet-900",
                     local: "bg-emerald-100 border-emerald-600 text-emerald-900", juice: "bg-orange-100 border-orange-500 text-orange-900" };
// A row under it, across the card in a lighter shade of the same colour, so
// each pallet or note shows its market at a glance; on (ticked) a shade darker.
const GROUP_ROW = { usa: ["bg-blue-50", "bg-blue-200"], eu: ["bg-violet-50", "bg-violet-200"],
                    local: ["bg-emerald-50", "bg-emerald-200"], juice: ["bg-orange-50", "bg-orange-200"],
                    // a juice note's row by what it holds: bins (juice, above), crates, or both
                    crates: ["bg-yellow-100", "bg-yellow-200"], mixed: ["bg-rose-100", "bg-rose-200"] };
const groupRow = (key, on, display = "block", extra = "") =>
  `${display} -mx-4 px-4 w-[calc(100%+2rem)] text-left border-t border-white py-2 ${GROUP_ROW[key][on ? 1 : 0]} active:brightness-95 ${extra}`;
const groupHead = (key, right, dim) => `
    <div class="-mx-4 px-4 py-2.5 mt-2 border-l-8 ${GROUP_BAND[key]} flex justify-between items-baseline gap-3 ${dim ? "opacity-40" : ""}">
      <div class="text-xl font-bold">${groupTitle(key)}</div>
      <div class="text-sm font-semibold text-right">${right}</div>
    </div>`;

// A heading that folds its group away (Pallets this season, Deliveries this
// season): the same band, the whole of it a button, with a chevron on the
// right. Folded is the default, because these lists only grow through the
// season and the phone is mostly used for today's. Which are open is kept
// in memory only, so the app opens with them folded again.
const openGroups = new Set();
const isOpen = (list, key) => openGroups.has(`${list}:${key}`);
const foldHead = (list, key, right) => `
    <button type="button" data-fold="${list}:${key}" aria-expanded="${isOpen(list, key)}" class="-mx-4 px-4 w-[calc(100%+2rem)] py-2.5 mt-2 border-l-8 ${GROUP_BAND[key]} flex items-center gap-3 text-left active:brightness-95">
      <div class="text-xl font-bold">${groupTitle(key)}</div>
      <div class="flex-1 text-sm font-semibold text-right">${right}</div>
      <i class="fa-solid fa-chevron-${isOpen(list, key) ? "up" : "down"} text-lg w-6 text-center"></i>
    </button>`;
// Opening or closing one redraws the list where it is, not back at the top.
function toggleFold(id, render) {
  if (openGroups.has(id)) openGroups.delete(id); else openGroups.add(id);
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
}

// The head of a list card (Pallets added today; a delivery note's pallets): a
// dark blue band across the card's top, so the totals stand out from the rows.
const LIST_HEAD = "-mx-4 px-4 py-3 mb-1 rounded-t-2xl bg-[var(--boord-blue)] text-white";

// The head of a season card (Pallets this season, Deliveries this season):
// LIST_HEAD's shape in grey, quieter than today's blue, since today's list
// is the one being worked on. Title, totals, then what tapping does.
const seasonHead = (title, totals, hint) => `
      <div class="-mx-4 px-4 py-3 mb-1 rounded-t-2xl bg-slate-200 text-slate-800">
        <div class="text-lg font-bold">${title}</div>
        <div class="text-base">${totals}</div>
        <div class="text-xs text-slate-600">${hint}</div>
      </div>`;

// One pallet as the list shows it: number, cartons and kg, date code, supplier,
// market, barcode and its lines. The delivery note shows pallets the same way.
const palletSummary = (p) => `
      <div class="flex justify-between gap-3 items-baseline">
        <div class="font-bold text-lg">Pallet ${esc(p.pallet_ref || "---")}</div>
        <div class="text-sm shrink-0"><b>${palletCartons(p)}</b> cartons · ${kgText(palletKg(p))}</div>
      </div>
      <div class="text-sm">${esc(palletDateCode(p))} · ${esc(p.supplier_name || "-")} · ${esc(p.market_name || "-")}</div>
      <div class="text-xs text-slate-500 truncate empty:hidden">${[p.barcode && `Barcode ${esc(palletCode(p.barcode))}`, p.scanned_by_name && esc(p.scanned_by_name)].filter(Boolean).join(" · ")}</div>
      ${labelProblem(palletCode(p.barcode)) ? `<div class="text-xs font-semibold text-amber-700"><i class="fa-solid fa-triangle-exclamation"></i> Check this barcode against the label: ${esc(labelProblem(palletCode(p.barcode)))}.</div>` : ""}
      <ol class="list-decimal pl-6 mt-1 text-sm">
        ${p.lines.map((l) => `<li><b>${l.cartons}</b> x ${esc(l.packaging_name)}${l.block_id ? `, ${esc(l.block_name)}${l.variety ? `, ${esc(l.variety)}` : ""}` : ""}, Litchis</li>`).join("")}
      </ol>`;

// ---- A pallet: scan its label, then what is on it ---------------------------

// What this phone last saved (market, carton type, block, Qty): a new
// pallet starts from it, since a run of pallets mostly carries the same count. Only a convenience, so a missing copy is no harm.
const LAST_USED = "ph_pallet_last";
function lastUsed() {
  try { return JSON.parse(localStorage.getItem(LAST_USED)) || {}; } catch (_) { return {}; }
}
function rememberUsed(d, lines) {
  const l = lines[lines.length - 1];
  try {
    localStorage.setItem(LAST_USED, JSON.stringify({ market_id: d.market_id, packaging_id: l.packaging_id, block_id: l.block_id || "", cartons: l.cartons }));
  } catch (_) { /* private mode */ }
}
// A remembered id only if it is still on offer: a retired carton or market is not picked for you.
const stillOffered = (list, id) => (list.some((r) => r.id === id) ? id : null);

function openPallet(pallet) {
  cn.view = "pallet";
  if (pallet) {
    cn.draft = { uuid: pallet.uuid, pallet, barcode: pallet.barcode, ref: pallet.pallet_ref || "",
                 supplier_id: pallet.supplier_id, market_id: pallet.market_id,
                 lines: pallet.lines.map((l) => ({ packaging_id: l.packaging_id, cartons: l.cartons, block_id: l.block_id || "" })) };
  } else {
    // The values this phone last used, else those of the newest pallet. It is
    // the supplier's whose list this is: picked at the top, not on the pallet.
    const newest = newestFirst()[0] || {};
    const line = (newest.lines || []).slice(-1)[0] || {};
    const last = { market_id: newest.market_id, packaging_id: line.packaging_id, block_id: line.block_id, cartons: line.cartons, ...lastUsed() };
    cn.draft = { uuid: Boord.uuid(), pallet: null, barcode: "", ref: nextRef(),
                 supplier_id: currentSupplier().id, market_id: stillOffered(Store.markets(), last.market_id),
                 lines: [{ packaging_id: stillOffered(Store.packaging(), last.packaging_id), cartons: last.cartons == null ? "" : String(last.cartons), block_id: last.block_id || "" }] };
  }
  renderConsignment();
}

// The active list plus the pallet's own copy if it has since been retired
// (or, for a supplier, dropped from Boord), so editing an old pallet loses nothing.
function withOwn(list, own) {
  return own && own.id != null && !list.some((r) => r.id === own.id) ? [own, ...list] : list;
}
const supplierChoices = (d) => withOwn(Store.suppliers(), d.pallet && { id: d.pallet.supplier_id, name: d.pallet.supplier_name });
const marketChoices = (d) => withOwn(Store.markets(), d.pallet && { id: d.pallet.market_id, name: d.pallet.market_name });

function packChoices(d) {
  const packs = Store.packaging().slice();
  for (const l of d.pallet ? d.pallet.lines : []) {
    if (!packs.some((p) => p.id === l.packaging_id)) packs.push({ id: l.packaging_id, name: l.packaging_name, carton_kg: l.carton_kg });
  }
  return packs;
}

// The blocks in the fruit received today and the last earlier receiving day
// (the sulfur screen's list, Store.sources()), plus the pallet's own blocks
// that have since dropped off it. Only the blocks of the pallet's supplier: a
// received block is its lot's supplier's (owner_id; none is the farm's own).
// Another supplier's fruit mostly comes in at receiving without picking
// slips, so there is nothing received to read its blocks from: all of that
// supplier's blocks in Boord (Master Data -> Blocks) are offered after them.
function blockGroups(d) {
  const own = (ownSupplier() || { id: null }).id;
  const theirs = (s) => s.block_id != null && (s.owner_id == null ? own : s.owner_id) === d.supplier_id;
  const groups = Store.sources().map((g) => ({ label: g.label, blocks: g.sources.filter(theirs) }))
    .filter((g) => g.blocks.length);
  const listed = (id) => groups.some((g) => g.blocks.some((b) => b.block_id === id));
  const supplier = Store.suppliers().find((s) => s.id === d.supplier_id);
  if (supplier && !supplier.is_own_farm) {
    const rest = (supplier.blocks || []).filter((b) => !listed(b.block_id));
    if (rest.length) groups.push({ label: `${supplier.name}'s blocks`, blocks: rest });
  }
  const earlier = (d.pallet ? d.pallet.lines : []).filter((l) => l.block_id && !listed(l.block_id))
    .map((l) => ({ block_id: l.block_id, block_name: l.block_name, variety: l.variety }));
  if (earlier.length) groups.push({ label: "Earlier", blocks: earlier });
  return groups;
}
const blockText = (b) => `${b.block_name}${b.variety ? ` · ${b.variety}` : ""}`;
const palletDateCode = (p) => (p && p.date_code) || dateCode(new Date(p ? p.scanned_at : nowIso()));

function draftLines(d) {
  const packs = packChoices(d);
  const blocks = blockGroups(d).flatMap((g) => g.blocks);
  const old = d.pallet ? d.pallet.lines : [];
  return d.lines.filter((l) => l.packaging_id != null && Number(l.cartons) >= 1).map((l) => {
    const pack = packs.find((p) => p.id === l.packaging_id);
    const block = blocks.find((b) => b.block_id === l.block_id);
    // An unchanged pack keeps the weight it was saved with.
    const prev = old.find((o) => o.packaging_id === l.packaging_id);
    return { packaging_id: pack.id, packaging_name: pack.name, carton_kg: prev ? prev.carton_kg : pack.carton_kg,
             cartons: Math.round(Number(l.cartons)), block_id: block ? block.block_id : null,
             block_name: block ? block.block_name : "", variety: block ? block.variety || "" : "" };
  });
}

const options = (rows, picked, blank) => `<option value="">${blank}</option>`
  + rows.map((r) => `<option value="${esc(r.id)}"${r.id === picked ? " selected" : ""}>${esc(r.name)}</option>`).join("");

function palletForm() {
  const d = cn.draft;
  const packs = packChoices(d);
  const groups = blockGroups(d);
  const field = "border border-slate-300 rounded-lg px-2 py-2.5";
  // One row a line: Qty, Carton type, Block, delete.
  const cell = "min-w-0 border border-slate-300 rounded-lg px-2 py-3";
  const lines = d.lines.map((l, i) => `
    <div class="flex gap-1.5 items-center" data-line="${i}">
      <input data-field="cartons" inputmode="numeric" maxlength="4" placeholder="Qty" value="${esc(l.cartons)}" class="w-20 shrink-0 text-lg ${cell}">
      <select data-field="pack" class="flex-1 ${cell}">${options(packs, l.packaging_id, "Carton...")}</select>
      <select data-field="lineblock" class="flex-1 ${cell}">
        <option value="">Block...</option>
        ${groups.map((g) => `<optgroup label="${esc(g.label)}">${g.blocks.map((b) => `<option value="${esc(b.block_id)}"${b.block_id === l.block_id ? " selected" : ""}>${esc(blockText(b))}</option>`).join("")}</optgroup>`).join("")}
      </select>
      <button type="button" data-drop="${i}" title="Delete this line" class="w-8 shrink-0 py-3 text-slate-400"><i class="fa-solid fa-trash-can"></i></button>
    </div>`).join("");
  return `
    <div class="flex items-center gap-3">
      <button type="button" data-cancel class="px-3 py-2 rounded-lg border border-slate-300 bg-white"><i class="fa-solid fa-arrow-left"></i></button>
      <div class="flex-1 min-w-0"><div class="font-semibold truncate">${d.pallet ? `Pallet ${esc(d.pallet.pallet_ref || "")}` : "New pallet"}${Store.suppliers().length > 1 ? ` · ${esc((supplierChoices(d).find((s) => s.id === d.supplier_id) || {}).name || "")}` : ""}</div>
        <div id="palletTotal" class="text-sm">${totalText(draftLines(d))}</div></div>
      <div class="font-semibold" title="Date code">${esc(palletDateCode(d.pallet))}</div>
    </div>
    <div class="bg-white rounded-2xl shadow p-4 space-y-3">
      <div id="palletReader" class="hidden w-full rounded-lg overflow-hidden bg-black min-h-[200px]"></div>
      <div><span class="text-xs font-semibold text-slate-600">Barcode</span>
        <div class="flex gap-2"><input data-field="barcode" value="${esc(d.barcode)}" inputmode="numeric" placeholder="Scan the pallet label" aria-label="Barcode" class="flex-1 min-w-0 ${field}">
        <button type="button" data-scan title="Scan the pallet label" class="px-3 rounded-lg border border-slate-300"><i class="fa-solid fa-barcode text-xl"></i></button></div></div>
      <div class="flex gap-2">
        <label class="w-16 shrink-0"><span class="text-xs font-semibold text-slate-600">Pallet no</span>
          <input data-field="ref" value="${esc(d.ref)}" inputmode="numeric" maxlength="3" pattern="[0-9]{3}" placeholder="001" class="w-full ${field}"></label>
        <label class="flex-1 min-w-0"><span class="text-xs font-semibold text-slate-600">Market</span>
          <select data-field="market" class="w-full ${field}">${options(marketChoices(d), d.market_id, "Market...")}</select></label>
      </div>
      <div id="palletScanMsg" class="text-sm text-red-600 empty:hidden">${d.pallet && d.pallet.error ? `Not saved: ${esc(d.pallet.error)}.` : ""}</div>
      <div class="text-sm font-semibold text-slate-600">What is on the pallet</div>
      <div class="flex gap-1.5 text-xs text-slate-500 -mb-2"><span class="w-20 shrink-0">Qty</span><span class="flex-1">Carton type</span><span class="flex-1">Block</span><span class="w-8 shrink-0"></span></div>
      ${lines}
      <button type="button" data-addline class="text-blue-700 font-semibold"><i class="fa-solid fa-plus"></i> Another line</button>
      <button type="button" data-save class="w-full boord-btn-primary rounded-xl py-4 text-lg font-bold">Save pallet</button>
      ${d.pallet ? `<button type="button" data-remove class="w-full border border-red-300 text-red-700 rounded-xl py-3 font-semibold">Delete pallet</button>` : ""}
    </div>`;
}

const totalText = (lines) => `<b>${sum(lines, (l) => l.cartons)}</b> cartons · <b>${kgText(sum(lines, (l) => l.cartons * l.carton_kg))}</b>`;
function updatePalletTotal() {
  const el = $("palletTotal");
  if (el) el.innerHTML = totalText(draftLines(cn.draft));
}

// A browser only hands out the camera on https (or localhost): on the farm
// that is the Tailscale address, as for the badge scan (sulfur.js).
async function startPalletScan() {
  const msg = $("palletScanMsg");
  if (!window.isSecureContext) { msg.textContent = "Scanning needs the secure https://...ts.net:8060/ address - check Tailscale is connected, or type the code."; return; }
  if (palletScanner) return;
  msg.textContent = "";
  palletConfirm = twiceInARow();
  $("palletReader").classList.remove("hidden");
  const F = Html5QrcodeSupportedFormats;
  palletScanner = new Html5Qrcode("palletReader", { formatsToSupport: [F.CODE_128, F.CODE_39, F.ITF, F.EAN_13, F.QR_CODE], verbose: false });
  try {
    await palletScanner.start({ facingMode: "environment" }, { fps: 10, qrbox: { width: 280, height: 110 } }, onPalletCode, () => {});
  } catch (e) {
    palletScanner = null;
    $("palletReader").classList.add("hidden");
    msg.textContent = "Camera unavailable - allow camera access, then tap the barcode button, or type the code.";
  }
}

function stopPalletScan() {
  const s = palletScanner;
  palletScanner = null;
  const reader = document.getElementById("palletReader");
  if (reader) reader.classList.add("hidden");
  if (s) try { Promise.resolve(s.stop()).then(() => s.clear()).catch(() => {}); } catch (_) { /* never started */ }
}

// A pallet label's code as it is kept (export_forms.pallet_code on the server):
// a GS1 SSCC is just its 18 digits, without the ]C1 some scanners put in front,
// the (00) or the bare 00; a Capered pallet ID label (Code 39, 11 digits: a
// copy number that differs on each label of the same pallet, the printed
// 8-digit pallet number, a check digit) is that printed number. Any other
// code is kept as typed.
function palletCode(text) {
  const c = String(text || "").trim().replace(/^\][A-Za-z]\d/, "").replace(/\x1d/g, "");
  const m = c.match(/^(?:\(?00\)?(\d{18})|\d{2}(\d{9}))$/);
  return m ? m[1] || m[2] : c;
}

// Another live pallet with this code, if any (the server checks it too).
// A 9-digit Capered pallet ID also matches the 8 digits v0.78 kept without
// its check digit (export_forms.same_pallet_codes), so a pallet saved then
// still counts when its label is scanned again.
const sameCode = (kept, code) => kept === code || (/^\d{9}$/.test(code) && kept === code.slice(0, 8));
const palletWithCode = (code, uuid) => Store.pallets().find((p) => sameCode(palletCode(p.barcode), code) && p.uuid !== uuid);

// A read that fails its label's check digit (suggest.js labelProblem) is never
// taken, and an ITF one only as ITF-14. Eight Capered labels went in a digit
// short (8 Dec: 4846444008 for 46444400 8), the same read twice in a row, so
// reading twice is no check; an even count of digits points at ITF.
function onPalletCode(text, result) {
  if (!palletScanner) return; // the camera reports a code many times a second
  const code = palletCode(text);
  const format = ((result && result.result && result.result.format) || {}).formatName;
  if ((format === "ITF" && code.length !== 14) || labelProblem(code)) {
    $("palletScanMsg").textContent = "Reading the label... hold the phone steady, or type the number printed on it.";
    return;
  }
  if (!palletConfirm(code)) return;
  const other = palletWithCode(code, cn.draft.uuid);
  if (other) {
    Boord._tone(220, 0.35);
    $("palletScanMsg").textContent = `That label is already on pallet ${other.pallet_ref}.`;
    return;
  }
  stopPalletScan();
  Boord.beepScanned();
  cn.draft.barcode = code;
  document.querySelector('#consignmentBody [data-field="barcode"]').value = code;
  $("palletScanMsg").textContent = "";
}

// The stack a new pallet goes on: the newest, or a new one the first time.
async function currentStack() {
  const newest = Store.consignments()[0];
  if (newest) return newest.uuid;
  const uuid = Boord.uuid();
  await Store.saveRun({ kind: "consignment", uuid, created_at: nowIso(), rev: Date.now() });
  return uuid;
}

async function savePallet() {
  const d = cn.draft;
  const lines = draftLines(d);
  const barcode = palletCode(d.barcode);
  const supplier = supplierChoices(d).find((s) => s.id === d.supplier_id);
  const market = marketChoices(d).find((m) => m.id === d.market_id);
  const fail = (m) => { $("palletScanMsg").textContent = m; };
  if (!/^\d{3}$/.test(d.ref)) return fail("The pallet number is 3 digits, like 001.");
  if (!supplier) return fail("No supplier yet: this needs the server once, to fetch Boord's suppliers.");
  if (!market) return fail("Pick the market.");
  if (!barcode) return fail("Scan the pallet label first.");
  if (labelProblem(barcode)) return fail(`Barcode ${barcode}: ${labelProblem(barcode)}.`);
  const twin = seasonPallets(d.pallet ? seasonOf(d.pallet.scanned_at) : seasonOf(nowIso())).find((p) => p.pallet_ref === d.ref && p.uuid !== d.uuid);
  if (twin) return fail(`Pallet ${d.ref} is already used this season.`);
  if (!lines.length) return fail("Pick a carton type and the number of cartons.");
  // A line with only one of the two is a slip, not a blank line to skip.
  if (d.lines.some((l) => (l.packaging_id != null) !== (Number(l.cartons) >= 1))) return fail("Every line needs a carton type and a number of cartons.");
  const other = barcode && palletWithCode(barcode, d.uuid);
  if (other) return fail(`That label is already on pallet ${other.pallet_ref}.`);
  stopPalletScan();
  const op = Operator.current() || {};
  const base = d.pallet || { kind: "pallet", consignment_uuid: await currentStack(), scanned_at: nowIso(),
                             scanned_by: op.id || "", scanned_by_name: op.name || "" };
  await Store.saveRun({ ...base, kind: "pallet", uuid: d.uuid, barcode, lines, pallet_ref: d.ref,
                        changed_by: op.id || "", changed_by_name: op.name || "",
                        supplier_id: supplier.id, supplier_name: supplier.name, market_id: market.id, market_name: market.name,
                        date_code: palletDateCode(d.pallet), removed: false, rev: Date.now() });
  rememberUsed(d, lines);
  cn.view = "list";
  renderConsignment();
}

async function removePallet() {
  const d = cn.draft;
  if (!confirm("Delete this pallet?")) return;
  const op = Operator.current() || {};
  await Store.saveRun({ ...d.pallet, kind: "pallet", removed: true, changed_by: op.id || "", changed_by_name: op.name || "", rev: Date.now() });
  cn.view = "list";
  renderConsignment();
}

function onConsignmentClick(ev) {
  const t = ev.target.closest("button");
  if (!t) return;
  const d = cn.draft;
  const sync = () => { cn.draft.lines = cn.draft.lines.slice(); renderConsignment(); };
  if (t.dataset.pallet) openPallet(Store.pallets().find((p) => p.uuid === t.dataset.pallet));
  else if (t.dataset.fold) toggleFold(t.dataset.fold, renderConsignment);
  else if ("add" in t.dataset) openPallet(null);
  else if ("cancel" in t.dataset) { cn.view = "list"; renderConsignment(); }
  else if ("scan" in t.dataset) (palletScanner ? stopPalletScan() : startPalletScan());
  else if ("addline" in t.dataset) {
    // A new line starts with the Qty, carton type and block of the one above.
    const above = d.lines[d.lines.length - 1] || {};
    d.lines.push({ packaging_id: above.packaging_id == null ? null : above.packaging_id, cartons: above.cartons == null ? "" : String(above.cartons), block_id: above.block_id || "", copied: true });
    sync();
  }
  else if (t.dataset.drop) {
    const i = Number(t.dataset.drop);
    const l = d.lines[i];
    // Ask first, unless nothing was typed (a new line's Qty, carton type and block are only copied from the line above).
    if (l.cartons !== "" && !l.copied && !confirm(`Delete line ${i + 1}?`)) return;
    d.lines.splice(i, 1);
    if (!d.lines.length) d.lines.push({ packaging_id: null, cartons: "", block_id: "" }); // a pallet is deleted with its own button
    sync();
  }
  else if ("save" in t.dataset) savePallet();
  else if ("remove" in t.dataset) removePallet();
}

function onConsignmentInput(ev) {
  if (supplierPicked(ev)) { renderConsignment(); return; }
  const f = ev.target.dataset.field;
  const v = ev.target.value;
  if (!f) return;
  if (f === "barcode") { cn.draft.barcode = v; return; }
  if (f === "ref") { cn.draft.ref = v.replace(/\D/g, "").slice(0, 3); ev.target.value = cn.draft.ref; return; }
  if (f === "market") { cn.draft.market_id = v ? Number(v) : null; return; }
  const line = cn.draft.lines[Number(ev.target.closest("[data-line]").dataset.line)];
  delete line.copied; // changed by hand: deleting it now asks first
  if (f === "pack") line.packaging_id = v ? Number(v) : null;
  else if (f === "lineblock") line.block_id = v;
  // A text box, not type=number: its spinner hid the digits in a box this narrow.
  else { line.cartons = v.replace(/\D/g, ""); ev.target.value = line.cartons; }
  updatePalletTotal();
}

// ---- Settings -> Consignment ------------------------------------------------

// One compact row a carton or market: name, (kg), In use, delete, save. The
// column names are said once, above the rows.
function settingsRow(kind, row) {
  const isNew = row.id == null;
  const box = "border border-slate-300 rounded-lg px-2 py-2";
  return `
    <form class="flex items-center gap-1.5 py-2" data-cn-form="${kind}" data-id="${isNew ? "new" : row.id}">
      <input name="name" value="${esc(row.name)}" placeholder="${isNew ? (kind === "packaging" ? "New carton" : "New market") : ""}" class="flex-1 min-w-0 font-semibold ${box}">
      ${kind === "packaging" ? `<input name="carton_kg" type="number" step="any" inputmode="decimal" value="${esc(row.carton_kg)}" placeholder="kg" class="w-14 shrink-0 ${box}">` : ""}
      ${isNew ? `<span class="w-10 shrink-0"></span><span class="w-10 shrink-0"></span>`
        : `<label class="w-10 shrink-0 flex justify-center" title="In use"><input name="active" type="checkbox"${row.active ? " checked" : ""} class="w-5 h-5"></label>
           <button type="button" data-cn-delete title="Delete" class="w-10 h-10 shrink-0 rounded-lg border border-red-300 text-red-700"><i class="fa-solid fa-trash-can"></i></button>`}
      <button class="w-14 shrink-0 h-10 ${isNew ? "boord-btn-primary" : "border border-slate-300"} rounded-lg font-semibold">${isNew ? "Add" : "Save"}</button>
    </form>`;
}

function settingsCard(kind, rows) {
  const head = `<div class="flex gap-1.5 pt-3 text-xs text-slate-500"><span class="flex-1">${kind === "packaging" ? "Carton" : "Market"}</span>`
    + `${kind === "packaging" ? `<span class="w-14 shrink-0">kg</span>` : ""}<span class="w-10 shrink-0 text-center">In use</span><span class="w-10 shrink-0"></span><span class="w-14 shrink-0"></span></div>`;
  return `<div class="bg-white rounded-2xl shadow px-3 pb-1 divide-y divide-slate-100">${head}`
    + rows.map((r) => settingsRow(kind, r)).join("") + settingsRow(kind, { id: null, name: "", carton_kg: "" }) + `</div>`;
}

async function loadConsignmentSettings() {
  try {
    const [packs, markets] = await Promise.all([Boord.api("/api/settings/packaging"), Boord.api("/api/settings/markets")]);
    $("packagingSettings").innerHTML = settingsCard("packaging", packs);
    $("marketSettings").innerHTML = settingsCard("markets", markets);
  } catch (e) {
    if (e.status === 401) { unlocked = false; show(); }
    else $("packagingSettings").innerHTML = $("marketSettings").innerHTML = `<div class="text-sm text-slate-500">These can only be changed while the server can be reached.</div>`;
  }
}

async function saveConsignmentSetting(ev) {
  const form = ev.target.closest("[data-cn-form]");
  if (!form) return;
  ev.preventDefault();
  const f = new FormData(form);
  const kind = form.dataset.cnForm;
  const isNew = form.dataset.id === "new";
  const body = { name: f.get("name"), active: isNew ? true : f.get("active") === "on" };
  if (kind === "packaging") body.carton_kg = Number(f.get("carton_kg"));
  await submitting(form, async () => { // app.js: no second Add while this one is out
    try {
      await Boord.api(`/api/settings/${kind}${isNew ? "" : `/${form.dataset.id}`}`, { method: isNew ? "POST" : "PUT", body });
      Boord.toast(isNew ? "Added" : "Saved");
      await loadConsignmentSettings();
      Store.syncNow(); // the phones pick the change up
    } catch (e) {
      if (e.status === 401) { unlocked = false; show(); return; }
      Boord.toast(Boord.errorDetail(e, "No connection to the server"));
    }
  });
}

async function deleteConsignmentSetting(ev) {
  const btn = ev.target.closest("[data-cn-delete]");
  if (!btn) return;
  const form = btn.closest("[data-cn-form]");
  const name = new FormData(form).get("name");
  if (!confirm(`Delete ${name}?`)) return;
  try {
    await Boord.api(`/api/settings/${form.dataset.cnForm}/${form.dataset.id}`, { method: "DELETE" });
    Boord.toast("Deleted");
    await loadConsignmentSettings();
    Store.syncNow();
  } catch (e) {
    if (e.status === 401) { unlocked = false; show(); return; }
    Boord.toast(Boord.errorDetail(e, "No connection to the server"));
  }
}

function initConsignment() {
  const body = $("consignmentBody");
  body.addEventListener("click", onConsignmentClick);
  body.addEventListener("input", onConsignmentInput);
  body.addEventListener("change", onConsignmentInput);
  $("consignmentSettings").addEventListener("submit", saveConsignmentSetting);
  $("consignmentSettings").addEventListener("click", deleteConsignmentSetting);
  // A sync landing while a pallet is being filled in must not wipe the form.
  Store.onChange(() => { if (!$("palletstack").classList.contains("hidden") && cn.view !== "pallet") renderConsignment(); });
  // The operator went idle while this screen was open: back to the badge.
  setInterval(() => { if (!$("palletstack").classList.contains("hidden") && !Operator.current()) show(); }, 30000);
}
