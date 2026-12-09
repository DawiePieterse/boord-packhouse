// Self-check for suggest.js:  node frontend/suggest_check.js
// Also run by backend/tests/test_suggest.py.
const assert = require("assert");
const { suggestMinutes, describeSuggestion, estimateResidue, batchNo, dateCode, labelProblem } = require("./suggest.js");

const settings = {
  ref_grams: 425, ref_crates: 24, ref_crate_kg: 20, ref_temp: 25, ref_humidity: 60,
  temp_pct_per_deg: 2, humidity_pct_per_pct: 0.5, min_minutes: 30, max_minutes: 120, round_to: 5,
  variety_factors: '{"Mauritius": 1.0, "McLean\'s Red": 0.9}',
  residue_ref_ppm: 5, residue_limit_ppm: 10, residue_warn_ppm: 8,
};
const load = { baseMinutes: 60, grams: 425, crates: 24, variety: "Mauritius", temp: 25, humidity: 60 };

// The reference load gets the tent's default, with nothing to explain.
let r = suggestMinutes(load, settings);
assert.strictEqual(r.minutes, 60);
assert.deepStrictEqual(r.steps, []);
assert.strictEqual(r.fruitKg, 480);

// Half a pallet with the same sulfur: half the fruit per gram -> 30 min.
assert.strictEqual(suggestMinutes({ ...load, crates: 12 }, settings).minutes, 30);

// Hot and dry is shorter, cool and humid longer: 31 °C, 40 % -> 1 - 0.12 - 0.10 = 0.78 -> 46.8 -> 45.
r = suggestMinutes({ ...load, temp: 31, humidity: 40 }, settings);
assert.strictEqual(r.minutes, 45);
assert.ok(r.steps[0].label.startsWith("hot & dry") && r.steps[0].delta === -13);
assert.ok(suggestMinutes({ ...load, temp: 18, humidity: 85 }, settings).minutes > 60);

// McLean's Red at 0.9, matched whatever the case: 54 -> 55.
r = suggestMinutes({ ...load, variety: "mclean's red" }, settings);
assert.strictEqual(r.minutes, 55);
assert.strictEqual(describeSuggestion(60, r), "60 base · −6 McLean's Red");

// A full pallet of an unknown variety with no weather: the reference values, no steps.
r = suggestMinutes({ ...load, variety: "Bought-in", temp: null, humidity: null }, settings);
assert.strictEqual(r.minutes, 60);
assert.deepStrictEqual(r.steps, []);

// Kept within the limits, and says so.
r = suggestMinutes({ ...load, crates: 2 }, settings);
assert.strictEqual(r.minutes, 30);
assert.ok(describeSuggestion(60, r).endsWith("kept within the limits"));

// Zero percentages and factors of 1.0 make it the plain tent default.
const flat = { ...settings, temp_pct_per_deg: 0, humidity_pct_per_pct: 0, variety_factors: "{}" };
assert.strictEqual(suggestMinutes({ ...load, temp: 38, humidity: 10, variety: "McLean's Red" }, flat).minutes, 60);

// Aril SO2: the suggested time holds the anchor; residue scales with time.
r = suggestMinutes(load, settings);
assert.deepStrictEqual(estimateResidue(60, r, settings), { ppm: 5, level: "ok" });
assert.deepStrictEqual(estimateResidue(96, r, settings), { ppm: 8, level: "warn" });
assert.deepStrictEqual(estimateResidue(120, r, settings), { ppm: 10, level: "over" });

// Hot and dry: the suggestion shortens (46.8 min raw) so its own time stays at
// 5 ppm, while keeping the reference 60 min there would be ~6.4 ppm.
r = suggestMinutes({ ...load, temp: 31, humidity: 40 }, settings);
assert.strictEqual(estimateResidue(r.raw, r, settings).ppm, 5);
assert.strictEqual(estimateResidue(60, r, settings).ppm, 6.4);

// More sulfur on the same fruit: the same 60 min gives double the dose.
r = suggestMinutes({ ...load, grams: 850 }, settings);
assert.strictEqual(estimateResidue(60, r, settings).ppm, 10);

console.log("suggest.js: all checks passed");

// Date code: week's last digit, weekday, 0, week's first digit.
assert.strictEqual(dateCode(new Date(2026, 9, 26)), "4104");   // Monday, week 44
assert.strictEqual(dateCode(new Date(2026, 10, 2)), "5104");   // Monday, week 45
assert.strictEqual(dateCode(new Date(2026, 10, 8)), "5704");   // Sunday, week 45
assert.strictEqual(dateCode(new Date(2026, 11, 28)), "3105");  // Monday, week 53 (2026 has one)
assert.strictEqual(dateCode(new Date(2027, 0, 4)), "1100");    // Monday, week 1
// Batch numbers: tent, date code, local time, blocks, two characters of the uuid.
const at = new Date(2026, 9, 26, 10, 7);
assert.strictEqual(batchNo(2, at, [{ block_id: "15" }], "k7ab-1"), "T2-4104-1007-B15-K7");
assert.strictEqual(batchNo(2, at, [{ block_id: "12" }, { block_id: "14" }], "0a"), "T2-4104-1007-B12/14-0A");
assert.strictEqual(batchNo(1, at, [{ block_id: "8a" }, { supplier_id: 2 }], "zz"), "T1-4104-1007-B8a/S2-ZZ");

// Pallet labels: every Capered ID off the 8 Dec sheet passes, each with its
// printed check digit; the short reads that went onto pallets 043, 046 and 048
// and a slipped digit don't. SSCCs and ITF-14 by the GS1 digit.
for (const id of ["464443624", "464443880", "464443971", "464444064", "464443915", "464444036", "464444008", "464443997",
                  "464443877", "464444077", "464443956", "464444049", "464450110", "464450122"]) {
  assert.strictEqual(labelProblem(id), "", id);
  assert.ok(labelProblem(id.slice(0, 8) + ((+id[8] + 1) % 10)), id);
}
for (const bad of ["4846444008", "4746444077", "4846444049", "474644092", "464443971".replace("97", "79")]) assert.ok(labelProblem(bad), bad);
assert.strictEqual(labelProblem("006001234500000012"), "");
assert.ok(labelProblem("006001234500000017"));
assert.strictEqual(labelProblem("10060012345008"), "");
assert.strictEqual(labelProblem("BOOK-1321-1"), "");
assert.strictEqual(labelProblem("102026001"), "");   // not a Capered ID: no check we know
assert.strictEqual(labelProblem("46444362"), "");   // v0.78's 8 digits: nothing to check
console.log("labelProblem: all checks passed");
