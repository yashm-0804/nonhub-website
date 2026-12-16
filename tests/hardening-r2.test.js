// Round-2 hardening of the payment/registration backend (REVIEW.md F1, F2, F4, F5, F6, F22).
// Each test was written to fail against the round-1 code. Razorpay is the in-memory fake in helpers/razorpay.js.
// Run: node --test tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { loadGas } = require("./helpers/gas");
const { makeRazorpay } = require("./helpers/razorpay");

const KEYS = { RZP_KEY_ID: "rzp_test_ABCDEF123456", RZP_KEY_SECRET: "test_secret_value_123" };
const MIN = 60 * 1000, HOUR = 60 * MIN;

function setup() {
  const g = loadGas({ values: [[]], props: KEYS });
  g.state.values = [g.ctx.COLUMNS.slice()];
  const rz = makeRazorpay();
  g.state.fetchHandler = rz.handler;
  return { g, rz };
}
const COLS = (g) => Array.from(g.ctx.COLUMNS);
const raw = (g, i) => Object.fromEntries(COLS(g).map((c, k) => [c, g.state.values[i + 1][k]]));
const row = (g, i) => Object.fromEntries(Object.entries(raw(g, i)).map(([k, v]) => [k, String(v).replace(/^'/, "")]));
const setCell = (g, i, col, v) => { g.state.values[i + 1][COLS(g).indexOf(col)] = v; };
const IST = (ms) => new Date(ms + 5.5 * HOUR).toISOString().slice(0, 19).replace("T", " ");

const PERSON = {
  action: "register", name: "Asha Rao", email: "asha@college.edu", phone: "+91 98765 43210",
  college: "COEP Technological University", degree: "B.Tech / B.E.", year: "3rd year",
  track: "Entrepreneur", terms: true, website: ""
};
const reg = (g, extra) => g.post(Object.assign({}, PERSON, extra));
const order = (g, r) => g.post({ action: "order", registrationId: r.registrationId, token: r.token });
const sign = (orderId, payId) => crypto.createHmac("sha256", KEYS.RZP_KEY_SECRET).update(orderId + "|" + payId).digest("hex");
const confirm = (g, r, orderId, payId) => g.post({ action: "confirm", registrationId: r.registrationId, token: r.token,
  orderId, paymentId: payId, signature: sign(orderId, payId) });
const logs = (g) => g.state.logs.join("\n");

/* ===================== F1: one Razorpay order per registration ===================== */

test("F1 order: a second Pay click returns the SAME order, not a new one", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body, b = order(g, r).body;
  assert.equal(a.ok, true);
  assert.equal(b.orderId, a.orderId);
  assert.equal(b.amount, 49900);
  assert.equal(b.keyId, KEYS.RZP_KEY_ID);
  assert.equal(rz.creates, 1, "only one order was ever created");
  assert.equal(row(g, 0)["Razorpay order ID"], a.orderId);
});

test("F1 order: an attempted (failed once) order is reused too", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  rz.attempt(a.orderId);
  assert.equal(order(g, r).body.orderId, a.orderId);
  assert.equal(rz.creates, 1);
});

test("F1 order: if the stored order was already paid, the row is marked Paid and no new order is made (no double charge)", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  rz.capture(a.orderId, "pay_PAIDBEFORE1");           // paid, but the confirm call never reached us
  const b = order(g, r).body;
  assert.equal(b.ok, true);
  assert.equal(b.paid, true);
  assert.equal(b.status, "Paid");
  assert.equal(rz.creates, 1);
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_PAIDBEFORE1");
  assert.equal(g.state.mails.length, 1);
});

test("F1 order: if Razorpay cannot be asked about the stored order, no new order is created and the ID is kept", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  rz.failGet.add(a.orderId);
  assert.deepEqual(order(g, r).body, { ok: false, error: "payment_error" });
  assert.equal(rz.creates, 1);
  assert.equal(row(g, 0)["Razorpay order ID"], a.orderId);
});

test("F1 order: a stored order that does not belong to this registration is never served", () => {
  const { g, rz } = setup();
  const a = reg(g, { email: "a@x.edu" }).body, b = reg(g, { email: "b@x.edu" }).body;
  const oa = order(g, a).body;
  setCell(g, 1, "Razorpay order ID", oa.orderId);    // corrupted: B points at A's order
  assert.deepEqual(order(g, b).body, { ok: false, error: "payment_error" });
  assert.match(logs(g), /"result":"order_mismatch"/);
  assert.equal(rz.creates, 1);
});

test("F1 re-register: registering again NEVER clears the Razorpay order ID (BE-1 scenario)", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  g.state.now += 20 * MIN;                            // abandoned, order unpaid
  const r2 = reg(g, { college: "IIT Bombay" }).body;
  assert.equal(r2.ok, true);
  assert.equal(row(g, 0)["Razorpay order ID"], a.orderId, "order ID kept");
  assert.equal(order(g, r2).body.orderId, a.orderId);
  assert.equal(rz.creates, 1);
});

test("F1 confirm: payment on the first (only) order is recorded even after a re-register, using the stored order", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  g.state.now += 20 * MIN;
  const r2 = reg(g).body;                             // new token, same order
  rz.capture(a.orderId, "pay_ABC123456789");
  const c = confirm(g, r2, a.orderId, "pay_ABC123456789").body;
  assert.deepEqual(c, { ok: true, status: "Paid", registrationId: r.registrationId });
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_ABC123456789");
});

test("F1 confirm: a valid HMAC for an order that is not the stored one is rejected (and none stored = rejected)", () => {
  const { g } = setup();
  const r = reg(g).body;
  assert.equal(confirm(g, r, "order_NOTSTORED123", "pay_ABC123456789").body.error, "not_verified", "no order stored yet");
  const a = order(g, r).body;
  assert.equal(confirm(g, r, "order_OTHER1234567", "pay_ABC123456789").body.error, "not_verified");
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.equal(confirm(g, r, a.orderId, "pay_ABC123456789").body.ok, true);
});

test("F1 reconcile: needs only the stored order ID (one fetch per pending row)", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  order(g, r); order(g, r);
  rz.capture(a.orderId, "pay_LATE12345678");
  rz.gets.length = 0;
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.deepEqual(rz.gets, ["/v1/orders/" + a.orderId + "/payments"]);
});

/* ===================== F2: pending registrations cannot be overwritten by anyone ===================== */

test("F2 register: with the matching token, details update in place, the order ID is kept and the token rotates", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  g.state.now += 5 * MIN;
  const r2 = reg(g, { token: r.token, college: "IIT Bombay", phone: "9123456780" }).body;
  assert.equal(r2.ok, true);
  assert.equal(r2.registrationId, r.registrationId);
  assert.match(r2.token, /^[a-f0-9]{64}$/);
  assert.notEqual(r2.token, r.token, "token rotated");
  assert.equal(g.state.values.length, 2, "still one row");
  assert.equal(row(g, 0)["College"], "IIT Bombay");
  assert.equal(row(g, 0)["WhatsApp phone"], "+91 9123456780");
  assert.equal(row(g, 0)["Razorpay order ID"], a.orderId);
  assert.equal(row(g, 0)["Created at"], IST(g.state.now), "last-activity stamp refreshed");
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678901" }).body.error, "not_found", "old token dead");
  assert.equal(order(g, r2).body.orderId, a.orderId, "new token works");
  assert.equal(rz.creates, 1);
});

test("F2 register: someone who only knows the email cannot overwrite a recent pending row", () => {
  const { g } = setup();
  const r = reg(g).body;
  g.state.now += 2 * MIN;
  const before = JSON.stringify(g.state.values);
  const x = reg(g, { name: "Mallory Evil", college: "Attacker U", phone: "9000000000" }).body;
  assert.deepEqual(x, { ok: false, error: "pending_exists" });
  assert.equal(JSON.stringify(g.state.values), before, "nothing changed");
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678901" }).body.ok, true, "owner's token still works");
});

test("F2 register: a wrong (well-formed) token is the same as no token", () => {
  const { g } = setup();
  reg(g);
  assert.equal(reg(g, { token: "f".repeat(64), college: "Evil U" }).body.error, "pending_exists");
  assert.equal(row(g, 0)["College"], "COEP Technological University");
});

test("F2 register: a malformed token field is ignored, not an error", () => {
  const { g } = setup();
  reg(g);
  assert.equal(reg(g, { token: "not-a-token" }).body.error, "pending_exists");
});

test("F2 register: an abandoned row (older than PENDING_REUSE_MINUTES) with no order is reused, as before", () => {
  const { g } = setup();
  const r = reg(g).body;
  assert.equal(g.ctx.CONFIG.PENDING_REUSE_MINUTES, 15);
  g.state.now += 16 * MIN;
  const r2 = reg(g, { college: "IIT Bombay" }).body;
  assert.equal(r2.ok, true);
  assert.equal(r2.registrationId, r.registrationId);
  assert.equal(g.state.values.length, 2);
  assert.equal(row(g, 0)["College"], "IIT Bombay");
  assert.equal(row(g, 0)["Created at"], IST(g.state.now));
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678901" }).body.error, "not_found");
});

test("F2 register: an abandoned row is NOT reusable at 14 minutes", () => {
  const { g } = setup();
  reg(g);
  g.state.now += 14 * MIN;
  assert.equal(reg(g).body.error, "pending_exists");
});

test("F2 register: an abandoned row whose order is unpaid is reused and keeps its order", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  rz.attempt(a.orderId);
  g.state.now += 30 * MIN;
  const r2 = reg(g, { college: "IIT Bombay" }).body;
  assert.equal(r2.ok, true);
  assert.equal(row(g, 0)["Razorpay order ID"], a.orderId);
  assert.equal(rz.gets.filter((p) => /payments$/.test(p)).length, 1, "exactly one Razorpay check");
});

test("F2 register: an abandoned row whose order was PAID is marked Paid and the caller is told already_registered", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  rz.capture(a.orderId, "pay_PAIDLATE1234");
  g.state.now += 30 * MIN;
  const x = reg(g, { name: "Mallory Evil" }).body;
  assert.deepEqual(x, { ok: false, error: "already_registered" });
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Full name"], "Asha Rao", "details untouched");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_PAIDLATE1234");
  assert.equal(g.state.mails.length, 1);
});

test("F2 register: if Razorpay cannot confirm the order is unpaid, the row is not reused (fail closed)", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  rz.failGet.add(a.orderId);
  g.state.now += 30 * MIN;
  assert.equal(reg(g, { college: "Evil U" }).body.error, "pending_exists");
  assert.equal(row(g, 0)["College"], "COEP Technological University");
});

test("F2 register: order activity keeps the row 'recent', so a payer's details cannot be taken mid-payment", () => {
  const { g } = setup();
  const r = reg(g).body;
  g.state.now += 14 * MIN;
  order(g, r);                                        // payer opens checkout 14 min in
  g.state.now += 14 * MIN;                            // 28 min after registering, 14 after the order call
  assert.equal(reg(g, { college: "Evil U" }).body.error, "pending_exists");
});

test("F2 register: a confirmed email is still refused as already_registered (unchanged)", () => {
  const { g } = setup();
  reg(g);
  setCell(g, 0, "Status", "Verified");
  assert.deepEqual(reg(g, { token: "f".repeat(64) }).body, { ok: false, error: "already_registered" });
});

/* ===================== F4: reconcilePayments ===================== */

// Seeds N Pending rows that each already have an order created at "now".
function pendingWithOrders(g, rz, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = reg(g, { email: "p" + i + "@x.edu" }).body;
    const o = order(g, r).body;
    out.push({ r, orderId: o.orderId });
  }
  return out;
}

test("F4 reconcile: one row's Razorpay error (exception or HTTP 500) never stops the others", () => {
  const { g, rz } = setup();
  const [a, b, c] = pendingWithOrders(g, rz, 3);
  rz.throwOn.add(a.orderId);
  rz.failGet.add(b.orderId);
  rz.capture(c.orderId, "pay_THIRD1234567");
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.equal(row(g, 1)["Status"], "Pending payment");
  assert.equal(row(g, 2)["Status"], "Paid");
});

test("F4 reconcile: the script lock is NOT held while talking to Razorpay", () => {
  const { g, rz } = setup();
  const [a] = pendingWithOrders(g, rz, 2);
  rz.capture(a.orderId, "pay_ONE123456789");
  const heldDuring = [];
  rz.onGet = () => heldDuring.push(g.state.lockHeld);
  g.ctx.reconcilePayments();
  assert.ok(heldDuring.length >= 2);
  assert.ok(heldDuring.every((h) => h === false), "lock held during a fetch");
  assert.equal(row(g, 0)["Status"], "Paid");
});

test("F4 reconcile: only orders younger than RECONCILE_MAX_AGE_HOURS are polled", () => {
  const { g, rz } = setup();
  const [a, b] = pendingWithOrders(g, rz, 2);
  assert.equal(g.ctx.CONFIG.RECONCILE_MAX_AGE_HOURS, 48);
  setCell(g, 0, "Created at", IST(g.state.now - 49 * HOUR));
  setCell(g, 1, "Created at", IST(g.state.now - 47 * HOUR));
  rz.capture(a.orderId, "pay_OLD123456789"); rz.capture(b.orderId, "pay_NEW123456789");
  rz.gets.length = 0;
  g.ctx.reconcilePayments();
  assert.deepEqual(rz.gets, ["/v1/orders/" + b.orderId + "/payments"]);
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.equal(row(g, 1)["Status"], "Paid");
});

test("F4 reconcile: at most RECONCILE_MAX_PER_RUN Razorpay fetches per run; the rest wait for the next run", () => {
  const { g, rz } = setup();
  assert.equal(g.ctx.CONFIG.RECONCILE_MAX_PER_RUN, 40);
  g.ctx.CONFIG.REGISTER_MAX_PER_MINUTE = 1000;
  const rows = pendingWithOrders(g, rz, 45);
  rz.gets.length = 0;
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.length, 40);
  assert.equal(new Set(rz.gets).size, 40);
  assert.match(logs(g), /"evt":"reconcile","result":"done".*"deferred":5/);
  assert.equal(rows.length, 45);
});

test("F4 reconcile: a human sorting or deleting rows during the fetches never marks the wrong person Paid", () => {
  const { g, rz } = setup();
  const [a, b] = pendingWithOrders(g, rz, 2);
  rz.capture(b.orderId, "pay_SECOND123456");           // only B (row 2) paid
  rz.onGet = () => { const [h, ...rest] = g.state.values; g.state.values = [h, ...rest.reverse()]; };   // sheet re-sorted mid-run
  g.ctx.reconcilePayments();
  const byEmail = {};
  for (let i = 0; i < 2; i++) byEmail[row(g, i)["Email"]] = row(g, i);
  assert.equal(byEmail["p1@x.edu"]["Status"], "Paid");
  assert.equal(byEmail["p1@x.edu"]["Razorpay payment ID"], "pay_SECOND123456");
  assert.equal(byEmail["p0@x.edu"]["Status"], "Pending payment");
  assert.equal(a.orderId.length > 0, true);
});

test("F4 reconcile: a row deleted during the run is skipped without error", () => {
  const { g, rz } = setup();
  const [a] = pendingWithOrders(g, rz, 1);
  rz.capture(a.orderId, "pay_GONE12345678");
  rz.onGet = () => { g.state.values.length = 1; };
  g.ctx.reconcilePayments();
  assert.equal(g.state.values.length, 1);
  assert.equal(g.state.mails.length, 0);
});

test("F4 reconcile: logs outcome counts only (no IDs, emails, payment IDs)", () => {
  const { g, rz } = setup();
  const [a] = pendingWithOrders(g, rz, 2);
  rz.capture(a.orderId, "pay_COUNTS123456");
  g.state.logs.length = 0;
  g.ctx.reconcilePayments();
  const l = logs(g);
  assert.match(l, /"evt":"reconcile","result":"done"/);
  assert.match(l, /"paid":1/);
  assert.match(l, /"none":1/);
  for (const secret of ["NH-", "p0@", "pay_COUNTS", "order_FAKE", "Asha"]) assert.ok(!l.includes(secret), "log leaked " + secret);
});

test("F4 reconcile: does nothing (and fetches nothing) without Razorpay keys, and tolerates a busy lock", () => {
  const g = loadGas({ values: [[]] });
  g.state.values = [g.ctx.COLUMNS.slice()];
  g.ctx.reconcilePayments();
  assert.equal(g.state.fetches.length, 0);
  const { g: g2, rz } = setup();
  pendingWithOrders(g2, rz, 1);
  g2.state.lockOk = false;
  rz.gets.length = 0;
  g2.ctx.reconcilePayments();
  assert.equal(rz.gets.length, 0);
});

/* ===================== F5: writes hit the right row; flush before unlock ===================== */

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

/* ===================== F6: fail closed on a changed header row ===================== */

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

/* ===================== F22: status state machine ===================== */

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

test("F22 confirm: a valid payment on a Rejected row does not revive it; a review note is written and 'needs_review' logged", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  setCell(g, 0, "Status", "Rejected");
  rz.capture(a.orderId, "pay_REJECTED1234");
  const c = confirm(g, r, a.orderId, "pay_REJECTED1234").body;
  assert.deepEqual(c, { ok: false, error: "not_payable" });
  assert.equal(row(g, 0)["Status"], "Rejected");
  assert.equal(row(g, 0)["Razorpay payment ID"], "");
  assert.match(row(g, 0)["Notes"], /pay_REJECTED1234 needs refund\/review/);
  assert.match(logs(g), /"result":"needs_review"/);
  assert.equal(g.state.mails.length, 0);
  confirm(g, r, a.orderId, "pay_REJECTED1234");        // repeating does not duplicate the note
  assert.equal(row(g, 0)["Notes"].split("pay_REJECTED1234").length, 2);
});

test("F22 confirm: a forged signature on a Rejected row writes nothing (no note spam)", () => {
  const { g } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  setCell(g, 0, "Status", "Cancelled");
  const bad = g.post({ action: "confirm", registrationId: r.registrationId, token: r.token, orderId: a.orderId,
    paymentId: "pay_FORGED123456", signature: "0".repeat(64) }).body;
  assert.equal(bad.error, "not_verified");
  assert.equal(row(g, 0)["Notes"], "");
});

test("F22 reconcile: a captured payment on a Rejected/Cancelled row is noted once, never marked Paid, and not re-polled", () => {
  const { g, rz } = setup();
  const [a, b] = pendingWithOrders(g, rz, 2);
  setCell(g, 0, "Status", "Rejected"); setCell(g, 1, "Status", "Cancelled");
  rz.capture(a.orderId, "pay_RECREJ123456"); rz.capture(b.orderId, "pay_RECCAN123456");
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Rejected"); assert.equal(row(g, 1)["Status"], "Cancelled");
  assert.match(row(g, 0)["Notes"], /pay_RECREJ123456 needs refund\/review/);
  assert.match(row(g, 1)["Notes"], /pay_RECCAN123456 needs refund\/review/);
  assert.match(logs(g), /"needs_review":2/);
  assert.equal(g.state.mails.length, 0);
  rz.gets.length = 0;
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.length, 0, "already flagged rows are not polled again");
});

test("F22 markPaid_: refuses to move a Rejected/Cancelled row to Paid", () => {
  const { g } = setup();
  reg(g);
  setCell(g, 0, "Status", "Rejected");
  const t = g.ctx.table_();
  assert.equal(g.ctx.markPaid_(t, 0, "pay_XXXXXXXXXXX"), -1);
  assert.equal(row(g, 0)["Status"], "Rejected");
  assert.equal(g.state.mails.length, 0);
});

test("F22 utr: Rejected/Cancelled rows still cannot take a UTR; Payment submitted can correct its UTR", () => {
  const { g } = setup();
  const r = reg(g).body;
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678901" }).body.ok, true);
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678999" }).body.ok, true);
  assert.equal(row(g, 0)["UPI transaction ID (UTR)"], "412345678999");
  setCell(g, 0, "Status", "Rejected");
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678555" }).body.error, "not_payable");
});
