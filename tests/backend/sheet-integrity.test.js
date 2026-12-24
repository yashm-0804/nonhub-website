// Sheet integrity: table_ (stale rows, missing columns, text cells), setupSheet migration, legacy rows, the script lock.
// Moved here, unchanged, from the older per-round test files (see docs/runs/fix/structure-backend.md). Run: node --test
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGas } = require("../helpers/gas");
const { FEE, FEE_PAISE, row, setup, fresh, reg, COLS, order, confirm, logs, withRz, verify, utr, LAYOUT_1215, fromObjects, OLD_ROWS, toObj } = require("./fixtures");

test("F5 table.update: rows sorted/inserted between read and write -> the write still lands on the right person", () => {
  const { g } = setup();
  reg(g, { email: "a@x.edu" }); reg(g, { email: "b@x.edu" });
  const t = g.ctx.table_();
  const iB = t.find("Registration ID", row(g, 1)["Registration ID"]);
  assert.equal(iB, 1);
  const [h, r1, r2] = g.state.values;
  g.state.values = [h, new Array(h.length).fill(""), r1, r2];   // a blank row inserted above both
  const j = t.update(iB, { "Notes": "marked" });
  assert.equal(j, 2, "returns the row's new index");
  const who = g.state.values.find((r) => r[COLS(g).indexOf("Email")] === "b@x.edu");
  assert.equal(who[COLS(g).indexOf("Notes")], "marked");
  const other = g.state.values.find((r) => r[COLS(g).indexOf("Email")] === "a@x.edu");
  assert.equal(other[COLS(g).indexOf("Notes")], "");
  assert.match(logs(g), /"result":"row_relocated"/);
});

test("F5 table.update: if the row is gone, it fails and writes nothing", () => {
  const { g } = setup();
  reg(g, { email: "a@x.edu" });
  const t = g.ctx.table_();
  g.state.values.length = 1;
  const before = JSON.stringify(g.state.values);
  assert.throws(() => t.update(0, { "Notes": "x" }), /stale_row/);
  assert.equal(JSON.stringify(g.state.values), before);
});

test("F5 table.update: the normal case writes in place with no relocation", () => {
  const { g } = setup();
  reg(g);
  const t = g.ctx.table_();
  assert.equal(t.update(0, { "Notes": "hi" }), 0);
  assert.equal(row(g, 0)["Notes"], "hi");
  assert.doesNotMatch(logs(g), /row_relocated/);
});

test("F5 utr: a sort between the read and the write cannot attach a UTR to someone else", () => {
  const { g } = setup();
  const a = reg(g, { email: "a@x.edu" }).body, b = reg(g, { email: "b@x.edu" }).body;
  let calls = 0;
  // Simulate a human sorting the sheet after table_() has read it but before the write.
  const realTable = g.ctx.table_;
  g.ctx.table_ = function () {
    const t = realTable();
    if (++calls === 2) { const [h, r1, r2] = g.state.values; g.state.values = [h, r2, r1]; }   // 1st = authed_, 2nd = the locked write
    return t;
  };
  const u = g.post({ action: "utr", registrationId: b.registrationId, token: b.token, utr: "412345678901" }).body;
  assert.equal(u.ok, true);
  const rowB = g.state.values.find((r) => r[0] === b.registrationId), rowA = g.state.values.find((r) => r[0] === a.registrationId);
  assert.equal(rowB[COLS(g).indexOf("UPI transaction ID (UTR)")], "412345678901");
  assert.equal(rowA[COLS(g).indexOf("UPI transaction ID (UTR)")], "");
  assert.equal(rowB[COLS(g).indexOf("Status")], "Payment submitted");
  assert.equal(rowA[COLS(g).indexOf("Status")], "Pending payment");
});

test("F5 withLock_: flushes pending writes BEFORE releasing the lock", () => {
  const { g } = setup();
  reg(g);
  const e = g.state.events, f = e.lastIndexOf("flush");     // (the per-mailbox counter takes its own short lock afterwards)
  assert.deepEqual(e.slice(f - 1, f + 2), ["acquire", "flush", "release"]);
  assert.ok(g.state.flushes >= 1);
});

test("F5 withLock_: the lock is released even if flush fails", () => {
  const { g } = setup();
  g.ctx.SpreadsheetApp.flush = () => { throw new Error("boom"); };
  g.state.events.length = 0;
  reg(g);
  assert.equal(g.state.lockHeld, false);
  assert.ok(g.state.events.includes("release"));
});

test("F6 register: a renamed column -> server_error, nothing written, 'schema_mismatch' logged", () => {
  const { g } = setup();
  g.state.values[0][COLS(g).indexOf("Email")] = "E-mail";
  const before = JSON.stringify(g.state.values);
  const r = reg(g).body;
  assert.deepEqual(r, { ok: false, error: "server_error" });
  assert.equal(JSON.stringify(g.state.values), before);
  assert.match(logs(g), /"result":"schema_mismatch"/);
});

test("F6: every write path fails closed on a missing column (order, confirm, utr, reconcile)", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  g.state.values[0][COLS(g).indexOf("Token hash")] = "Token";
  assert.equal(order(g, r).body.error, "server_error");
  assert.equal(confirm(g, r, a.orderId, "pay_ABC123456789").body.error, "server_error");
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678901" }).body.error, "server_error");
  rz.capture(a.orderId, "pay_ABC123456789");
  assert.throws(() => g.ctx.reconcilePayments(), /schema_mismatch/);
  assert.equal(row(g, 0)["Status"] || g.state.values[1][COLS(g).indexOf("Status")], "Pending payment");
});

test("F6: an extra, human-added column is fine", () => {
  const { g } = setup();
  g.state.values[0].push("My own notes");
  assert.equal(reg(g).body.ok, true);
});

test("F6 table.append: a field that has no column is an error, never silently dropped", () => {
  const { g } = setup();
  const t = g.ctx.table_();
  assert.throws(() => t.append({ "Registration ID": "NH-AAAAAA", "No such column": "x" }), /unknown_field/);
  assert.equal(g.state.values.length, 1);
});

test("F6: the public counter still works from the lenient reader (no write path involved)", () => {
  const { g } = setup();
  g.state.values[0][COLS(g).indexOf("Email")] = "E-mail";
  assert.equal(g.call({ action: "count" }).body.ok, true);
});

test("F22 canMove_: the allowed transitions, central and complete", () => {
  const { g } = setup();
  const ok = (a, b) => g.ctx.canMove_(a, b);
  for (const to of ["Payment submitted", "Paid", "Cancelled", "Rejected"]) assert.ok(ok("Pending payment", to), "Pending -> " + to);
  for (const to of ["Verified", "Rejected", "Paid"]) assert.ok(ok("Payment submitted", to), "Submitted -> " + to);
  for (const from of ["Paid", "Verified", "Rejected", "Cancelled"]) {
    for (const to of ["Pending payment", "Payment submitted", "Paid", "Verified", "Rejected", "Cancelled"]) {
      if (from !== to) assert.equal(ok(from, to), false, from + " -> " + to + " must be denied");
    }
  }
  assert.equal(ok("Pending payment", "Verified"), false);
  assert.equal(ok("nonsense", "Paid"), false);
});

test("F7 setupSheet: the 2026-12-15 layout is migrated by header name; every row keeps its own values", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  g.ctx.setupSheet();
  assert.deepEqual(g.state.values[0], COLS(g));
  assert.equal(g.state.values.length, 4);
  const ravi = toObj(g, 0), sana = toObj(g, 1), om = toObj(g, 2);
  assert.equal(ravi["Registration ID"], "NH-AAAAAA");
  assert.equal(ravi["Status"], "Paid");
  assert.equal(ravi["Full name"], "Ravi Kumar");
  assert.equal(ravi["Email"], "ravi@x.edu");
  assert.equal(ravi["WhatsApp phone"], "+91 9123456789");
  assert.equal(ravi["College"], "COEP");
  assert.equal(ravi["Degree"], "BCA");
  assert.equal(ravi["Year of study"], "2nd year");
  assert.equal(ravi["Track"], "Engineer");
  assert.equal(ravi["Razorpay payment ID"], "pay_X1");
  assert.equal(ravi["Paid at"], "2026-12-14 10:05:00");
  assert.equal(ravi["Token hash"], "h1");
  assert.equal(ravi["Notes"], "n1");
  assert.equal(sana["Status"], "Pending payment");
  assert.equal(sana["Token hash"], "h2");
  assert.equal(om["UPI transaction ID (UTR)"], "412345678901");
  assert.equal(om["Status"], "Verified");
  // removed columns are gone from the sheet, and nothing is left behind to the right
  const flat = JSON.stringify(g.state.values);
  for (const gone of ["Pune", "in/ravi", "gh/ravi", "Friend", "Delhi"]) assert.ok(!flat.includes(gone), gone);
  for (const r of g.state.values) assert.ok(r.length <= COLS(g).length);
});

test("F7 setupSheet: a migrated sheet works with the app (lookup, duplicate check, counter, token)", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  g.ctx.setupSheet();
  assert.equal(g.call({ action: "count" }).body.count, 2);
  assert.equal(verify(g, "ravi@x.edu", "6789").body.registered, true);
  assert.deepEqual(reg(g, { email: "ravi@x.edu" }).body, { ok: false, error: "already_registered" });
});

test("F7 setupSheet: a backup copy of the old sheet is kept before anything is rewritten", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  const before = JSON.stringify(g.state.values);
  g.ctx.setupSheet();
  assert.equal(g.state.backups.length, 1);
  assert.match(g.state.backups[0].name, /^Backup before migration/);
  assert.equal(JSON.stringify(g.state.backups[0].values), before);
});

test("F7 setupSheet: the oldest layout (Timestamp / Name / Email / Phone / Status) lines up too", () => {
  const g = loadGas({ values: [["Timestamp", "Name", "Email", "Phone", "Status"], ["t1", "Old Person", "old@x.edu", "9876500000", "Paid"]] });
  g.ctx.setupSheet();
  const x = toObj(g, 0);
  assert.equal(x["Created at"], "t1");
  assert.equal(x["Full name"], "Old Person");
  assert.equal(x["Email"], "old@x.edu");
  assert.equal(x["WhatsApp phone"], "9876500000");
  assert.equal(x["Status"], "Paid");
  assert.equal(g.call({ action: "count" }).body.count, 1);
});

test("F7 setupSheet: the part-A layout gains 'Email sent at'; already-confirmed rows are marked so nobody is e-mailed twice", () => {
  const partA = COLS(loadGas({})).filter((c) => c !== "Email sent at" && c !== "Partner" && c !== "Expects guidance on");   // the part-A layout had none of these
  assert.equal(partA.length, 19);
  const g = loadGas({ values: fromObjects(partA, [
    { "Registration ID": "NH-AAAAAA", Status: "Paid", Email: "a@x.edu", "Full name": "A B", "Token hash": "h" },
    { "Registration ID": "NH-BBBBBB", Status: "Verified", Email: "b@x.edu", "Full name": "B C", "Token hash": "h" },
    { "Registration ID": "NH-CCCCCC", Status: "Pending payment", Email: "c@x.edu", "Full name": "C D", "Token hash": "h" }
  ]) });
  g.ctx.setupSheet();
  assert.deepEqual(g.state.values[0], COLS(g));
  assert.equal(toObj(g, 0)["Email sent at"], "before tracking");
  assert.equal(toObj(g, 1)["Email sent at"], "before tracking");
  assert.equal(toObj(g, 2)["Email sent at"], "");
  assert.equal(toObj(g, 2)["Registration ID"], "NH-CCCCCC");
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 0, "the catch-up does not mass-mail old rows");
});

test("F7 setupSheet: running it again on a matching sheet changes no data, makes no backup, still re-applies formats", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  g.ctx.setupSheet();
  const after = JSON.stringify(g.state.values);
  const f = g.state.setupCalls.formats;
  g.ctx.setupSheet();
  assert.equal(JSON.stringify(g.state.values), after);
  assert.equal(g.state.backups.length, 1);
  assert.ok(g.state.setupCalls.formats > f);
  assert.deepEqual(Array.from(g.state.validationRules[g.state.validationRules.length - 1].list), Array.from(g.ctx.STATUSES));
});

test("F7 setupSheet: a brand-new empty sheet just gets the headers; header-only sheets too", () => {
  const g = loadGas({ values: [[]] });
  g.ctx.setupSheet();
  assert.deepEqual(g.state.values[0], COLS(g));
  assert.equal(g.state.backups.length, 0);
  const h = loadGas({ values: [["Timestamp", "Email"]] });
  h.ctx.setupSheet();
  assert.deepEqual(h.state.values[0], COLS(h));
  assert.equal(h.state.backups.length, 0);
});

test("F7 setupSheet: refuses (and changes nothing) when the lock cannot be taken", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS), lockOk: false });
  const before = JSON.stringify(g.state.values);
  assert.throws(() => g.ctx.setupSheet(), /busy|lock/i);
  assert.equal(JSON.stringify(g.state.values), before);
});

test("F7 setupSheet: refuses when the old header has no Registration ID / Email / Status to carry data by", () => {
  const g = loadGas({ values: [["Foo", "Bar"], ["x", "y"]] });
  const before = JSON.stringify(g.state.values);
  assert.throws(() => g.ctx.setupSheet(), /cannot|recognis|match/i);
  assert.equal(JSON.stringify(g.state.values), before, "unrecognisable data is never rewritten");
});

test("F7 setupSheet: the log says how many rows and columns, never what was in them", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  g.ctx.setupSheet();
  const l = logs(g);
  assert.match(l, /"evt":"setup","result":"migrated","counts":\{"rows":3,"dropped":\d+,"added":3/);
  for (const s of ["ravi@x.edu", "Ravi", "9123456789", "h1", "pay_X1"]) assert.ok(!l.includes(s), s);
});

test("F8 columns: 'Email sent at' sits immediately after 'Paid at'", () => {
  const g = fresh();
  const c = COLS(g);
  assert.equal(c.indexOf("Email sent at"), c.indexOf("Paid at") + 1);
});

test("R3-6 append/update: Amount, UTR and every other written cell are stored as text, not numbers", () => {
  const g = fresh();
  const r = reg(g).body;
  utr(g, r, "412345678901");
  const rowVals = g.state.values[1];
  rowVals.forEach((v, k) => assert.equal(typeof v, "string", COLS(g)[k] + " is " + typeof v));
  assert.equal(row(g, 0)["Amount (INR)"], String(FEE));
  assert.equal(row(g, 0)["UPI transaction ID (UTR)"], "412345678901");
});

test("R3-6 update: a Razorpay payment marks Amount/Paid-at cells as text too", () => {
  const { g, rz } = withRz();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  rz.capture(o.orderId, "pay_TEXTONLY0001");
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  g.state.values[1].forEach((v, k) => assert.equal(typeof v, "string", COLS(g)[k]));
});

test("R3-6 setupSheet: numbers already in the sheet (a paid row showing the fee right-aligned) are rewritten as text", () => {
  const g = fresh();
  g.state.values.push(COLS(g).map((c) => ({ "Registration ID": "NH-AAAAAA", Status: "Paid", "Amount (INR)": FEE, "Created at": "2026-12-14 10:00:00" }[c] ?? "")));
  assert.equal(typeof g.state.values[1][COLS(g).indexOf("Amount (INR)")], "number");
  g.ctx.setupSheet();
  assert.equal(g.state.values[1][COLS(g).indexOf("Amount (INR)")], String(FEE));
  assert.equal(row(g, 0)["Registration ID"], "NH-AAAAAA");
});

test("CR-1 append: registration 1,000+ still works (the grid grows instead of throwing out of bounds)", () => {
  const g = fresh();
  const blank = COLS(g).map(() => "");
  for (let k = 0; k < 999; k++) { const r = blank.slice(); r[0] = "NH-F" + String(k).padStart(5, "0"); g.state.values.push(r); }
  assert.equal(g.state.values.length, 1000, "grid is full: header + 999 rows");
  const r = reg(g).body;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(g.state.values.length, 1001);
  assert.ok(g.state.maxRows > 1000, "rows were inserted");
});

test("BE-R3-4 register: a migrated legacy Pending row with no Registration ID no longer makes register fail; it is ignored", () => {
  const { g } = setup();
  const vals = { Status: "Pending payment", Email: "asha@college.edu", "Full name": "Old Timer", "WhatsApp phone": "+91 9876543210" };
  g.state.values.push(COLS(g).map((c) => vals[c] || ""));
  const legacy = JSON.stringify(g.state.values[1]);
  const r = reg(g).body;
  assert.equal(r.ok, true);
  assert.match(r.registrationId, /^NH-/);
  assert.equal(JSON.stringify(g.state.values[1]), legacy, "legacy row untouched");
  assert.equal(row(g, 1)["Notes"], "", "no ID to refer to, so no flag");
  assert.ok(!/server_error/.test(logs(g)));
  // with the token the new row is edited in place and the legacy row is still ignored
  assert.equal(reg(g, { token: r.token, college: "Edited College" }).body.registrationId, r.registrationId);
  assert.equal(row(g, 1)["College"], "Edited College");
});

test("BE-R3-4: a legacy Paid row with no ID still blocks the same email (already_registered); legacy rows never break reconcile or the e-mail catch-up", () => {
  const { g, rz } = setup();
  const vals = { Status: "Paid", Email: "asha@college.edu", "Full name": "Old Timer", "WhatsApp phone": "+91 9876543210", "Razorpay order ID": "order_LEGACY00001" };
  g.state.values.push(COLS(g).map((c) => vals[c] || ""));
  assert.deepEqual(reg(g).body, { ok: false, error: "already_registered" });
  const w = { Status: "Pending payment", Email: "z@x.edu", "Razorpay order ID": "order_LEGACY00002" };
  g.state.values.push(COLS(g).map((c) => w[c] || ""));
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.length, 0, "rows without an ID are not polled");
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 0, "and not mailed: the e-mail cannot be recorded without an ID");
  assert.ok(!/server_error|stale_row/.test(logs(g)));
});
