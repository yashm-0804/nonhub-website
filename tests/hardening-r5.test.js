// Round-5 (final) fixes, written test-first against the round-4 code. See docs/runs/fix/r5-fixes.md.
//   CR-1     confirm: capture that lags (or never comes, manual capture) is not an error for a real payer; reconcile counts and flags it
//   twin     order / utr refuse when ANOTHER row with the same mailbox is already Paid / Verified
//   rush     reconcile: newest 30 + 10 round-robin per run, 40 fetches at most
//   cleanup  PENDING_REUSE_MINUTES renamed, the unused `gone` flag dropped, version
// Run: node --test tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { loadGas } = require("./helpers/gas");
const { makeRazorpay } = require("./helpers/razorpay");

const KEYS = { RZP_KEY_ID: "rzp_test_ABCDEF123456", RZP_KEY_SECRET: "test_secret_value_123" };
const MIN = 60 * 1000, HOUR = 60 * MIN;

function setup(opts) {
  const g = loadGas(Object.assign({ values: [[]], props: KEYS }, opts));
  g.state.values = [g.ctx.COLUMNS.slice()];
  const rz = makeRazorpay();
  g.state.fetchHandler = rz.handler;
  return { g, rz };
}
const COLS = (g) => Array.from(g.ctx.COLUMNS);
const row = (g, i) => Object.fromEntries(COLS(g).map((c, k) => [c, String(g.state.values[i + 1][k]).replace(/^'/, "")]));
const IST = (ms) => new Date(ms + 5.5 * HOUR).toISOString().slice(0, 19).replace("T", " ");
const logs = (g) => g.state.logs.join("\n");
const PERSON = {
  action: "register", name: "Asha Rao", email: "asha@college.edu", phone: "+91 98765 43210",
  college: "COEP Technological University", degree: "B.Tech / B.E.", year: "3rd year",
  track: "Entrepreneur", terms: true, website: ""
};
const reg = (g, extra) => g.post(Object.assign({}, PERSON, extra));
const order = (g, r) => g.post({ action: "order", registrationId: r.registrationId, token: r.token });
const utr = (g, r, u) => g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: u || "412345678901" });
const sign = (orderId, payId) => crypto.createHmac("sha256", KEYS.RZP_KEY_SECRET).update(orderId + "|" + payId).digest("hex");
const confirm = (g, r, orderId, payId) => g.post({ action: "confirm", registrationId: r.registrationId, token: r.token,
  orderId, paymentId: payId, signature: sign(orderId, payId) });
const payFetches = (rz) => rz.gets.filter((p) => p.endsWith("/payments"));

function addRow(g, rz, n, o) {
  o = o || {};
  const regId = "NH-R" + String(n).padStart(5, "2");
  const orderId = "order_SEED" + String(n).padStart(5, "0");
  rz.orders.set(orderId, { id: orderId, amount: 49900, currency: "INR", receipt: regId, notes: { registration_id: regId }, status: "created" });
  const vals = { "Registration ID": regId, "Created at": IST(g.state.now - (o.ageMin == null ? 30 : o.ageMin) * MIN), Status: o.status || "Pending payment",
    "Full name": "Person " + n, Email: o.email || "p" + n + "@x.edu", "WhatsApp phone": "+91 9" + String(100000000 + n), Track: "Engineer",
    "Razorpay order ID": orderId, "Amount (INR)": "499", "Token hash": "h" + n, "UPI transaction ID (UTR)": o.utr || "", "Razorpay payment ID": o.payId || "" };
  g.state.values.push(COLS(g).map((c) => (vals[c] == null ? "" : vals[c])));
  return { regId, orderId, idx: g.state.values.length - 2 };
}

// A registered person with an order and a payment that Razorpay shows as `status` (authorized / captured).
function payerWith(g, rz, status, payId, createdAtMs) {
  const r = reg(g).body;
  const o = order(g, r).body;
  rz.orders.get(o.orderId).status = "attempted";
  rz.payments.push({ id: payId, order_id: o.orderId, amount: 49900, status, created_at: Math.floor((createdAtMs == null ? g.state.now : createdAtMs) / 1000) });
  return { r, orderId: o.orderId, payId };
}

/* ===================== CR-1: authorized payments ===================== */

test("CR-1 confirm: payment still 'authorized' on the first look, captured on the retry: Paid, one sleep, outside the lock, one mail", () => {
  const { g, rz } = setup();
  const p = payerWith(g, rz, "authorized", "pay_LAGGING00001");
  let seen = 0;
  rz.onGet = (path) => { if (path.endsWith("/payments") && ++seen === 2) rz.payments[0].status = "captured"; };
  const c = confirm(g, p.r, p.orderId, p.payId).body;
  assert.deepEqual(c, { ok: true, status: "Paid", registrationId: p.r.registrationId });
  assert.deepEqual(g.state.sleeps, [{ ms: 2000, lockHeld: false }]);
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_LAGGING00001");
  assert.equal(g.state.mails.length, 1);
});

test("CR-1 confirm: still 'authorized' after 2 retries: no error, code pending_capture, payment ID stored, nothing e-mailed, row not Paid", () => {
  const { g, rz } = setup();
  const p = payerWith(g, rz, "authorized", "pay_AUTHONLY0001");
  rz.gets.length = 0;
  const c = confirm(g, p.r, p.orderId, p.payId).body;
  assert.deepEqual(c, { ok: true, status: "Payment processing", code: "pending_capture", registrationId: p.r.registrationId });
  assert.equal(payFetches(rz).length, 3, "first look + 2 retries");
  assert.deepEqual(g.state.sleeps, [{ ms: 2000, lockHeld: false }, { ms: 2000, lockHeld: false }]);
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_AUTHONLY0001");
  assert.equal(g.state.mails.length, 0);
  assert.match(logs(g), /"evt":"confirm","result":"pending_capture"/);
  assert.equal(g.state.lockHeld, false);
  // the same answer again is stable (and the row is not flagged for a second payment)
  assert.equal(confirm(g, p.r, p.orderId, p.payId).body.code, "pending_capture");
  assert.equal(row(g, 0)["Notes"], "");
});

test("CR-1 confirm: reconcile finishes a pending_capture row once Razorpay captures it (one mail, payment ID unchanged)", () => {
  const { g, rz } = setup();
  const p = payerWith(g, rz, "authorized", "pay_AUTHONLY0002");
  confirm(g, p.r, p.orderId, p.payId);
  rz.payments[0].status = "captured";
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_AUTHONLY0002");
  assert.equal(g.state.mails.length, 1);
});

test("CR-1 confirm: a forged signature on an authorized payment is still not_verified and writes nothing (no sleeps, no Razorpay call)", () => {
  const { g, rz } = setup();
  const p = payerWith(g, rz, "authorized", "pay_AUTHONLY0003");
  rz.gets.length = 0;
  const c = g.post({ action: "confirm", registrationId: p.r.registrationId, token: p.r.token, orderId: p.orderId, paymentId: p.payId, signature: "a".repeat(64) }).body;
  assert.deepEqual(c, { ok: false, error: "not_verified" });
  assert.equal(g.state.sleeps.length, 0);
  assert.equal(rz.gets.length, 0);
  assert.equal(row(g, 0)["Razorpay payment ID"], "");
});

test("CR-1 confirm: no payment found at all (not even authorized): not_verified as before, no sleeps", () => {
  const { g, rz } = setup();
  const r = reg(g).body, o = order(g, r).body;
  const c = confirm(g, r, o.orderId, "pay_NOTHINGHERE01").body;
  assert.deepEqual(c, { ok: false, error: "not_verified" });
  assert.equal(g.state.sleeps.length, 0);
});

test("CR-1 confirm: an authorized payment for another amount is not 'processing': not_verified", () => {
  const { g, rz } = setup();
  const p = payerWith(g, rz, "authorized", "pay_ODDAMOUNT0002");
  rz.payments[0].amount = 100;
  assert.deepEqual(confirm(g, p.r, p.orderId, p.payId).body, { ok: false, error: "not_verified" });
  assert.equal(row(g, 0)["Razorpay payment ID"], "");
});

test("CR-1 reconcile: 'authorized' rows are counted separately from 'none', and stay Pending payment", () => {
  const { g, rz } = setup();
  const a = addRow(g, rz, 1), b = addRow(g, rz, 2);
  rz.payments.push({ id: "pay_AUTHRECON001", order_id: a.orderId, amount: 49900, status: "authorized", created_at: Math.floor(g.state.now / 1000) });
  g.ctx.reconcilePayments();
  assert.match(logs(g), /"evt":"reconcile","result":"done","counts":\{[^}]*"none":1[^}]*"authorized":1/);
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.equal(row(g, 0)["Notes"], "", "fresh: not flagged yet");
  void b;
});

test("CR-1 reconcile: authorized for more than 30 minutes gets ONE Notes flag; the digest counts it; capture later makes it Paid", () => {
  const { g, rz } = setup({ owner: "owner@example.com" });
  g.ctx.dailyBackup();
  const a = addRow(g, rz, 1);
  rz.payments.push({ id: "pay_AUTHSTUCK001", order_id: a.orderId, amount: 49900, status: "authorized", created_at: Math.floor((g.state.now - 31 * MIN) / 1000) });
  g.ctx.reconcilePayments();
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Notes"], "Authorized, not captured — check Razorpay capture settings", "written once");
  assert.equal(row(g, 0)["Status"], "Pending payment");
  g.ctx.dailyDigest();
  const m = g.state.mails[g.state.mails.length - 1];
  assert.match(m.subject, /action needed/);
  assert.match(m.body, /Authorized but not captured: 1 now, 1 over 30 minutes/);
  assert.match(m.body, /Needs your review \(1\): NH-R22221/);
  rz.payments[0].status = "captured";
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_AUTHSTUCK001");
});

test("CR-1 reconcile: an authorized payment under 30 minutes old, or with no created_at, is not flagged", () => {
  const { g, rz } = setup();
  const a = addRow(g, rz, 1), b = addRow(g, rz, 2);
  rz.payments.push({ id: "pay_AUTHYOUNG001", order_id: a.orderId, amount: 49900, status: "authorized", created_at: Math.floor((g.state.now - 29 * MIN) / 1000) });
  rz.payments.push({ id: "pay_AUTHNODATE01", order_id: b.orderId, amount: 49900, status: "authorized" });
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Notes"], "");
  assert.equal(row(g, 1)["Notes"], "");
});

/* ===================== paidTwin guard on order / utr ===================== */

test("twin: order refuses (already_registered) when ANOTHER row with the same mailbox is Paid, and creates no Razorpay order", () => {
  const { g, rz } = setup();
  const a = reg(g).body;
  const b = reg(g).body;                                       // same person, lost token: a second row
  const oa = order(g, a).body;
  rz.capture(oa.orderId, "pay_TWINFIRST001");
  assert.equal(confirm(g, a, oa.orderId, "pay_TWINFIRST001").body.ok, true);
  const created = rz.creates;
  const ob = order(g, b);
  assert.deepEqual(ob.body, { ok: false, error: "already_registered" });
  assert.equal(rz.creates, created, "no second order");
  assert.equal(row(g, 1)["Razorpay order ID"], "");
  assert.equal(row(g, 1)["Status"], "Pending payment");
});

test("twin: the guard works through +tag and Gmail dot variants, and for Verified twins", () => {
  const { g, rz } = setup();
  const a = reg(g, { email: "first.last@gmail.com" }).body;
  const b = reg(g, { email: "firstlast+x@gmail.com" }).body;
  g.state.values[1][COLS(g).indexOf("Status")] = "Verified";
  assert.deepEqual(order(g, b).body, { ok: false, error: "already_registered" });
  assert.deepEqual(utr(g, b).body, { ok: false, error: "already_registered" });
  void a; void rz;
});

test("twin: utr refuses too, and writes nothing", () => {
  const { g, rz } = setup();
  const a = reg(g).body, b = reg(g).body;
  const oa = order(g, a).body;
  rz.capture(oa.orderId, "pay_TWINUTR00001");
  confirm(g, a, oa.orderId, "pay_TWINUTR00001");
  assert.deepEqual(utr(g, b).body, { ok: false, error: "already_registered" });
  assert.equal(row(g, 1)["Status"], "Pending payment");
  assert.equal(row(g, 1)["UPI transaction ID (UTR)"], "");
});

test("twin: a different mailbox is not affected, and a lone row pays as before", () => {
  const { g, rz } = setup();
  const a = reg(g).body, c = reg(g, { email: "other@college.edu", phone: "9000000002" }).body;
  const oa = order(g, a).body;
  rz.capture(oa.orderId, "pay_TWINOTHER001");
  confirm(g, a, oa.orderId, "pay_TWINOTHER001");
  assert.equal(order(g, c).body.ok, true);
  assert.equal(utr(g, c).body.status, "Payment submitted");
});

test("twin: money already taken on the second row's order is still applied (and flagged), not refused", () => {
  const { g, rz } = setup();
  const a = reg(g).body, b = reg(g).body;
  const oa = order(g, a).body, ob = order(g, b).body;          // both orders exist before either pays
  rz.capture(oa.orderId, "pay_TWINPAID0001");
  confirm(g, a, oa.orderId, "pay_TWINPAID0001");
  rz.capture(ob.orderId, "pay_TWINPAID0002");
  assert.deepEqual(order(g, b).body, { ok: true, status: "Paid", paid: true });
  assert.match(row(g, 1)["Notes"], /Same email as .* \(already paid\): possible duplicate, refund one/);
});

/* ===================== reconcile under a rush ===================== */

function withRush(n, extra) {
  const { g, rz } = setup();
  const rows = [];
  for (let k = 0; k < n; k++) rows.push(addRow(g, rz, k, { ageMin: 600 - k }));       // k = 0 oldest ... newest last
  return { g, rz, rows, extra };
}

test("rush: the newest 30 are polled every run, plus 10 round-robin; never more than 40 fetches", () => {
  const { g, rz, rows } = withRush(120);
  rz.gets.length = 0;
  g.ctx.reconcilePayments();
  const got = new Set(payFetches(rz).map((p) => /order_[A-Za-z0-9]+/.exec(p)[0]));
  assert.equal(payFetches(rz).length, 40);
  assert.equal(got.size, 40);
  for (const r of rows.slice(-30)) assert.ok(got.has(r.orderId), "newest row " + r.regId + " polled");
  const rr = rows.slice(0, 90).filter((r) => got.has(r.orderId));
  assert.equal(rr.length, 10, "10 from the rest");
});

test("rush: a payer among the newest 30 behind 100 older rows is found in run 1; a payer at the very back within 10 runs; each run <= 40", () => {
  const { g, rz, rows } = withRush(130);
  const late = rows[129], old = rows[0];
  rz.capture(late.orderId, "pay_LATEPAYER001");
  rz.capture(old.orderId, "pay_OLDPAYER0001");
  rz.gets.length = 0;
  g.ctx.reconcilePayments();
  assert.equal(row(g, late.idx)["Status"], "Paid");
  let runs = 1;
  while (row(g, old.idx)["Status"] !== "Paid" && runs < 14) {
    rz.gets.length = 0;
    g.ctx.reconcilePayments(); runs++;
    assert.ok(payFetches(rz).length <= 40);
  }
  assert.ok(runs <= 11, "oldest reached after " + runs + " runs");
  assert.equal(row(g, old.idx)["Status"], "Paid");
});

test("rush: with 40 rows or fewer everything is polled each run", () => {
  const { g, rz } = withRush(40);
  rz.gets.length = 0;
  g.ctx.reconcilePayments();
  assert.equal(payFetches(rz).length, 40);
});

/* ===================== cleanup ===================== */

test("cleanup: PENDING_REUSE_MINUTES is renamed (nothing is reused any more); fetchCaptured_ has no 'gone' flag; version r5", () => {
  const { g, rz } = setup();
  assert.equal(g.ctx.CONFIG.PENDING_REUSE_MINUTES, undefined);
  assert.equal(g.ctx.CONFIG.ACTIVITY_REFRESH_MINUTES, 15);
  assert.ok(!/gone: true/.test(g.source));
  assert.equal(JSON.stringify(g.ctx.fetchCaptured_("order_UNKNOWN00000")), '{"payment":null}', "a 4xx is an answer (no payment), not an outage");
  assert.equal(g.ctx.VERSION, "2026-12-16.r5");
  assert.equal(g.call({ action: "count" }).body.version, "2026-12-16.r5");
  void rz;
});

/* ===================== round-4 rating: BE-R4-4 late reconcile, BE-R4-5 UTR, non-ASCII e-mail ===================== */

test("BE-R4-4 reconcile: an unpaid row with an order that is 49 h old (inside 7 days) is still checked: a late capture is not missed", () => {
  const { g, rz } = setup();
  const a = addRow(g, rz, 1, { ageMin: 49 * 60 });
  rz.capture(a.orderId, "pay_LATECAPTURE01");
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_LATECAPTURE01");
});

test("BE-R4-4 reconcile: late rows are low priority: at most 3 per run, rotating, inside the 40-fetch budget; past 7 days never", () => {
  const { g, rz } = setup();
  const late = [];
  for (let n = 0; n < 8; n++) late.push(addRow(g, rz, n, { ageMin: 60 * 60 }));        // 60 h old
  const gone = addRow(g, rz, 50, { ageMin: 8 * 24 * 60 });
  for (let n = 100; n < 160; n++) addRow(g, rz, n, { ageMin: 10 });                     // 60 fresh rows fill the budget
  const seenLate = new Set();
  for (let run = 0; run < 3; run++) {
    rz.gets.length = 0;
    g.ctx.reconcilePayments();
    assert.ok(payFetches(rz).length <= 40, "budget kept");
    const ids = payFetches(rz).map((p) => /order_[A-Za-z0-9]+/.exec(p)[0]);
    const lateNow = ids.filter((id) => late.some((l) => l.orderId === id));
    assert.ok(lateNow.length <= 3 && lateNow.length >= 1, "late rows this run: " + lateNow.length);
    lateNow.forEach((id) => seenLate.add(id));
    assert.ok(!ids.includes(gone.orderId), "8-day-old row is not polled");
  }
  assert.ok(seenLate.size >= 8, "all 8 late rows were reached within 3 runs (3 per run, rotating): " + seenLate.size);
});

test("BE-R4-5 utr: a UTR already on ANOTHER row is accepted (Payment submitted) and both rows say 'UTR also claimed by'", () => {
  const { g } = setup();
  const a = reg(g, { email: "a@x.edu" }).body, b = reg(g, { email: "b@x.edu", phone: "9000000003" }).body;
  assert.equal(utr(g, a, "ABCD123456789").body.ok, true);
  const second = utr(g, b, "abcd 123456789").body;           // same UTR typed with a space and lower case
  assert.deepEqual(second, { ok: true, status: "Payment submitted", registrationId: b.registrationId });
  assert.equal(row(g, 0)["Notes"], "UTR also claimed by " + b.registrationId + " — check bank record");
  assert.equal(row(g, 1)["Notes"], "UTR also claimed by " + a.registrationId + " — check bank record");
  assert.equal(row(g, 1)["Status"], "Payment submitted");
  assert.equal(utr(g, a, "ABCD123456789").body.ok, true, "same row, same UTR: idempotent");
  assert.equal(row(g, 0)["Notes"], "UTR also claimed by " + b.registrationId + " — check bank record", "no duplicate line");
  g.ctx.dailyDigest();
  const m = g.state.mails[g.state.mails.length - 1];
  assert.match(m.body, new RegExp("Needs your review \\(2\\)"));
});

test("non-ASCII e-mail: refused at register with a clear message (the server's EMAIL_RE too); ASCII addresses still pass", () => {
  const { g } = setup();
  const wide = reg(g, { email: "\uFF418@college.edu" }).body;          // fullwidth 'a'
  assert.equal(wide.ok, false);
  assert.equal(wide.error, "invalid");
  assert.equal(wide.fields.email, "Use an email address with plain English letters, digits and symbols only (no accented or other characters).");
  for (const email of ["ash\u00E1@college.edu", "asha@coll\u00E8ge.edu"]) {
    const r = reg(g, { email }).body;
    assert.equal(r.ok, false, email);
    assert.ok(r.fields.email, email);
  }
  assert.equal(g.ctx.EMAIL_RE.test("\uFF418@college.edu"), false);
  assert.equal(g.state.values.length, 1, "nothing written");
  assert.equal(reg(g, { email: "o'brien@college.edu", phone: "9000000004" }).body.ok, true);
  assert.equal(reg(g, { email: "a.b-c@college.ac.in", phone: "9000000005" }).body.ok, true);
  assert.equal(reg(g, { email: "asha+tag@college.edu", phone: "9000000006" }).body.ok, true);
});

test("register: a separate flagged row says so (sameEmail: true) so the browser can show 'check your status first'; first rows and owner edits do not", () => {
  const { g } = setup();
  const first = reg(g).body;
  assert.equal("sameEmail" in first, false);
  const second = reg(g).body;
  assert.equal(second.ok, true);
  assert.equal(second.sameEmail, true);
  const edited = reg(g, { token: second.token, college: "IIT Bombay" }).body;
  assert.equal("sameEmail" in edited, false, "the owner editing their own row");
});
