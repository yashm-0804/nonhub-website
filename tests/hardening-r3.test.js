// Round 3 backend (REVIEW.md R3-1, R3-2, R3-3, R3-6, R3-7). Written test-first: each failed on the round-2 code.
// Run: node --test tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGas } = require("./helpers/gas");
const { makeRazorpay } = require("./helpers/razorpay");

const KEYS = { RZP_KEY_ID: "rzp_test_ABCDEF123456", RZP_KEY_SECRET: "test_secret_value_123" };
const MIN = 60 * 1000;

function fresh(opts) {
  const g = loadGas(Object.assign({ values: [[]] }, opts));
  g.state.values = [g.ctx.COLUMNS.slice()];
  return g;
}
function withRz() {
  const g = fresh({ props: KEYS });
  const rz = makeRazorpay();
  g.state.fetchHandler = rz.handler;
  return { g, rz };
}
const COLS = (g) => Array.from(g.ctx.COLUMNS);
const row = (g, i) => Object.fromEntries(COLS(g).map((c, k) => [c, String(g.state.values[i + 1][k] == null ? "" : g.state.values[i + 1][k]).replace(/^'/, "")]));
const setCell = (g, i, col, v) => { g.state.values[i + 1][COLS(g).indexOf(col)] = v; };
const PERSON = {
  action: "register", name: "Asha Rao", email: "asha@college.edu", phone: "+91 98765 43210",
  college: "COEP Technological University", degree: "B.Tech / B.E.", year: "3rd year",
  track: "Entrepreneur", terms: true, website: ""
};
const reg = (g, extra) => g.post(Object.assign({}, PERSON, extra));
const utr = (g, r, u) => g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: u || "412345678901" });
const junk = (g, n) => g.post({ action: "utr", registrationId: "NH-J" + String(n).padStart(5, "3").slice(-5), token: "a".repeat(64), utr: "412345678901" });
const editEvent = (g, firstRow, numRows) => ({
  range: {
    getSheet: () => ({ getName: () => "Registrations" }),
    getColumn: () => COLS(g).indexOf("Status") + 1, getRow: () => firstRow,
    getNumRows: () => numRows, getNumColumns: () => 1
  }
});

/* ===================== R3-1: junk floods must not lock out real payers ===================== */

test("R3-1 authed: 500 junk credential requests in a minute never lock out a payer whose credentials are NOT cached", () => {
  const g = fresh();
  const r = reg(g).body;
  g.state.cache.clear();                                  // cold cache: the 6 h credential entry is gone
  for (let i = 0; i < 500; i++) assert.equal(junk(g, i).body.error, "not_found");
  const u = utr(g, r).body;
  assert.equal(u.ok, true, JSON.stringify(u));
});

test("R3-1 authed: junk ids cost no sheet read once the known-id set is cached (reads stay bounded)", () => {
  const g = fresh();
  reg(g);
  g.state.cache.clear();
  junk(g, 0);                                             // builds the id set: one read
  const reads = g.state.sheetReads;
  for (let i = 1; i < 300; i++) junk(g, i);
  assert.equal(g.state.sheetReads, reads);
});

test("R3-1 authed: a real id with wrong tokens is limited per registration (not globally), then refused with no read", () => {
  const g = fresh();
  const r = reg(g).body;
  g.state.cache.clear();
  const max = g.ctx.CONFIG.AUTH_FAIL_MAX_PER_REG_PER_HOUR;
  const wrong = () => g.post({ action: "utr", registrationId: r.registrationId, token: "d".repeat(64), utr: "412345678901" }).body.error;
  for (let i = 0; i < max; i++) assert.equal(wrong(), "not_found");
  const reads = g.state.sheetReads;
  assert.equal(wrong(), "rate_limited");
  assert.equal(g.state.sheetReads, reads);
  // another payer is unaffected
  const r2 = reg(g, { email: "other@college.edu" }).body;
  g.state.cache.clear();
  assert.equal(utr(g, r2).body.ok, true);
});

test("R3-1 authed: a registration made after the id set was cached is known at once (no lock-out for new payers)", () => {
  const g = fresh();
  reg(g);
  junk(g, 1);                                             // id set cached
  const r2 = reg(g, { email: "late@college.edu" }).body;
  g.state.cache.delete("a:" + require("node:crypto").createHash("sha256").update(r2.registrationId).digest("hex"));   // credential entry evicted
  assert.equal(utr(g, r2).body.ok, true);
});

test("R3-1 authed: when the id set is too large to cache, the old global guard (60 failures a minute) still bounds sheet reads", () => {
  const g = fresh();
  g.ctx.CONFIG.AUTH_FAIL_MAX_PER_MINUTE = 5;
  g.state.cache.set("ids", "*");                          // sentinel: too large for the cache
  for (let i = 0; i < 5; i++) assert.equal(junk(g, i).body.error, "not_found");
  assert.equal(junk(g, 9).body.error, "rate_limited");
});

/* ===================== R3-2: no e-mail sent while the script lock is held ===================== */

function paidRows(g, n) {
  for (let i = 0; i < n; i++) {
    const vals = { "Registration ID": "NH-E" + String(i).padStart(5, "2"), "Created at": "2026-12-14 10:00:00", Status: "Verified",
      "Full name": "P " + i, Email: "p" + i + "@x.edu", Track: "Engineer" };
    g.state.values.push(COLS(g).map((c) => (vals[c] == null ? "" : vals[c])));
  }
}

test("R3-2 onSheetEdit: every e-mail is sent with the script lock released", () => {
  const g = fresh();
  paidRows(g, 3);
  const seen = [];
  const send = g.ctx.MailApp.sendEmail;
  g.ctx.MailApp.sendEmail = (m) => { seen.push(g.state.lockHeld); send(m); };
  g.ctx.onSheetEdit(editEvent(g, 2, 3));
  assert.equal(g.state.mails.length, 3);
  assert.deepEqual(seen, [false, false, false]);
  for (let i = 0; i < 3; i++) assert.match(row(g, i)["Email sent at"], /^\d{4}-\d{2}-\d{2} /);
});

test("R3-2 onSheetEdit: rows are marked before sending, so a concurrent run cannot send them twice", () => {
  const g = fresh();
  paidRows(g, 2);
  const send = g.ctx.MailApp.sendEmail;
  let inner = 0;
  g.ctx.MailApp.sendEmail = (m) => {
    if (!inner++) { g.ctx.sendPendingEmails(); g.ctx.onSheetEdit(editEvent(g, 2, 2)); }   // another trigger fires mid-send
    send(m);
  };
  g.ctx.onSheetEdit(editEvent(g, 2, 2));
  assert.equal(g.state.mails.length, 2, "each person once");
  assert.deepEqual(g.state.mails.map((m) => m.to).sort(), ["p0@x.edu", "p1@x.edu"]);
});

test("R3-2 onSheetEdit: a failed send clears the mark so the hourly catch-up retries it, and the others still go out", () => {
  const g = fresh();
  paidRows(g, 2);
  const send = g.ctx.MailApp.sendEmail;
  let n = 0;
  g.ctx.MailApp.sendEmail = (m) => { if (!n++) throw new Error("mail service error"); send(m); };
  g.ctx.onSheetEdit(editEvent(g, 2, 2));
  assert.equal(g.state.mails.length, 1);
  assert.equal(row(g, 0)["Email sent at"], "");
  assert.match(row(g, 1)["Email sent at"], /^\d{4}/);
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 2);
});

test("R3-2 onSheetEdit: bounded by EMAIL_MAX_PER_RUN and by the daily quota; the rest are left unmarked for the catch-up", () => {
  const g = fresh({ mailQuota: 2 });
  paidRows(g, 6);
  g.ctx.onSheetEdit(editEvent(g, 2, 6));
  assert.equal(g.state.mails.length, 2);
  for (let i = 2; i < 6; i++) assert.equal(row(g, i)["Email sent at"], "", "row " + i);
});

test("R3-2 onSheetEdit: when the lock is busy nothing is sent and nothing is marked", () => {
  const g = fresh();
  paidRows(g, 1);
  g.state.lockOk = false;
  assert.doesNotThrow(() => g.ctx.onSheetEdit(editEvent(g, 2, 1)));
  assert.equal(g.state.mails.length, 0);
  assert.equal(row(g, 0)["Email sent at"], "");
});

/* ===================== R3-3: the per-mailbox lookup budget is spent before it is checked ===================== */

test("R3-3 verify: concurrent wrong guesses cannot exceed the per-mailbox budget", () => {
  const g = fresh();
  reg(g);
  const max = g.ctx.CONFIG.VERIFY_MAX_PER_EMAIL_PER_HOUR;
  // Simulate N requests whose rows_() reads overlap: every request passes its limit check before any of them finishes.
  let reads = 0;
  const realRows = g.ctx.rows_;
  const out = [];
  g.ctx.rows_ = function () {
    if (reads++ === 0) {                                    // the first request is "in flight"; the others run to completion inside it
      for (let i = 0; i < max + 3; i++) out.push(g.post({ action: "verify", email: "asha@college.edu", last4: "000" + (i % 10) }).body);
    }
    return realRows.apply(this, arguments);
  };
  g.post({ action: "verify", email: "asha@college.edu", last4: "0999" });
  const answered = out.filter((b) => b.error !== "rate_limited").length;
  assert.ok(answered + 1 <= max, "guesses that reached the data: " + (answered + 1));
});

test("R3-3 verify: a successful lookup is refunded, wrong ones stay spent (owner never locked out by their own successes)", () => {
  const g = fresh();
  reg(g);
  for (let i = 0; i < 12; i++) assert.equal(g.post({ action: "verify", email: "asha@college.edu", last4: "3210" }).body.registered, true);
  for (let i = 0; i < 5; i++) g.post({ action: "verify", email: "asha@college.edu", last4: "000" + i });
  assert.deepEqual(g.post({ action: "verify", email: "asha@college.edu", last4: "3210" }).body, { ok: false, error: "rate_limited" });
});

/* ===================== R3-6: everything written is plain text ===================== */

test("R3-6 append/update: Amount, UTR and every other written cell are stored as text, not numbers", () => {
  const g = fresh();
  const r = reg(g).body;
  utr(g, r, "412345678901");
  const rowVals = g.state.values[1];
  rowVals.forEach((v, k) => assert.equal(typeof v, "string", COLS(g)[k] + " is " + typeof v));
  assert.equal(row(g, 0)["Amount (INR)"], "499");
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

test("R3-6 setupSheet: numbers already in the sheet (a paid row showing 499 right-aligned) are rewritten as text", () => {
  const g = fresh();
  g.state.values.push(COLS(g).map((c) => ({ "Registration ID": "NH-AAAAAA", Status: "Paid", "Amount (INR)": 499, "Created at": "2026-12-14 10:00:00" }[c] ?? "")));
  assert.equal(typeof g.state.values[1][COLS(g).indexOf("Amount (INR)")], "number");
  g.ctx.setupSheet();
  assert.equal(g.state.values[1][COLS(g).indexOf("Amount (INR)")], "499");
  assert.equal(row(g, 0)["Registration ID"], "NH-AAAAAA");
});

/* ===================== R3-7: fee-change flag and squatter keep-alive ===================== */

test("R3-7 reconcile: a capture for an amount other than the fee is flagged in Notes once, and never makes the row Paid", () => {
  const { g, rz } = withRz();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  rz.capture(o.orderId, "pay_FEECHANGE0001", 29900);
  g.ctx.reconcilePayments();
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.match(row(g, 0)["Notes"], /pay_FEECHANGE0001 amount 29900 paise differs from the current fee 49900/);
  assert.equal(row(g, 0)["Notes"].split("pay_FEECHANGE0001").length, 2, "noted once");
  assert.match(g.state.logs.join("\n"), /amount_mismatch/);
});

test("R3-7 order: a paid order whose capture has the wrong amount is flagged and refused; a matching amount adds no note", () => {
  const { g, rz } = withRz();
  const a = reg(g).body;
  const oa = g.post({ action: "order", registrationId: a.registrationId, token: a.token }).body;
  rz.capture(oa.orderId, "pay_OKAMOUNT00001");
  assert.equal(g.post({ action: "order", registrationId: a.registrationId, token: a.token }).body.paid, true);
  assert.equal(row(g, 0)["Notes"], "");
  const b = reg(g, { email: "b@college.edu" }).body;
  const ob = g.post({ action: "order", registrationId: b.registrationId, token: b.token }).body;
  rz.capture(ob.orderId, "pay_ODDAMOUNT0001", 100);
  assert.equal(g.post({ action: "order", registrationId: b.registrationId, token: b.token }).body.error, "payment_error");
  assert.equal(row(g, 1)["Status"], "Pending payment");
  assert.match(row(g, 1)["Notes"], /pay_ODDAMOUNT0001 amount 100 paise differs/);
});

test("R3-7 order: re-calling order refreshes 'Created at' at most once per half reuse window, so a squatter cannot keep a row alive by polling", () => {
  const { g } = withRz();
  const r = reg(g).body;
  const go = () => g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  go();
  const t0 = row(g, 0)["Created at"];
  const win = g.ctx.CONFIG.ACTIVITY_REFRESH_MINUTES * MIN;
  for (let i = 0; i < 5; i++) { g.state.now += Math.floor(win / 20); assert.equal(go().ok, true); }   // 5 calls inside a quarter window
  assert.equal(row(g, 0)["Created at"], t0, "no write inside the half window");
  g.state.now += win / 2;
  assert.equal(go().ok, true);
  assert.notEqual(row(g, 0)["Created at"], t0, "refreshed once the half window has passed");
});

/* ===================== Round 3 review fixes (r3-review.md CR-1, CR-2) ===================== */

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

test("CR-2 email: a 'sending' mark older than 30 minutes is retried by the catch-up; a fresh one is not", () => {
  const { g } = withRz();
  const a = reg(g).body;
  const b = reg(g, { email: "ravi@college.edu", phone: "9876543211" }).body;
  setCell(g, 0, "Status", "Paid"); setCell(g, 1, "Status", "Paid");
  const ist = (ms) => new Date(ms + 5.5 * 3600 * 1000).toISOString().slice(0, 19).replace("T", " ");
  setCell(g, 0, "Email sent at", "sending " + ist(g.state.now - 45 * MIN));   // stale: the run died
  setCell(g, 1, "Email sent at", "sending " + ist(g.state.now - 5 * MIN));    // another run is mid-send
  const before = g.state.mails.length;
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length - before, 1, "only the stale row is mailed");
  assert.match(row(g, 0)["Email sent at"], /^\d{4}-\d\d-\d\d /);
  assert.match(row(g, 1)["Email sent at"], /^sending /);
  void a; void b;
});
