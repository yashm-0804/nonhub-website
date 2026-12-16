// Round-4 hardening of the registration/payment backend. Written test-first against the round-3 Code.gs; see docs/runs/fix/r4-backend.md.
//   BE-R3-1  confirmation e-mail is never sent while the script lock is held (confirm / order / reconcile / catch-up)
//   BE-R3-2  a second captured payment on a paid row keeps the status and flags "Second payment pay_x — refund"
//   BE-R3-6  only a 'captured' payment counts as paid (confirm asks Razorpay; 'authorized' is not money)
//   BE-R3-7  a double payment on a Verified UPI row is flagged even after 48 h
//   SEC-R3-1 no proof of e-mail ownership: a tokenless caller never touches or is blocked by someone else's unpaid row
//   BE-R3-4 / -9 legacy rows without an ID, formula-like e-mails, a busy lock reported as 'busy'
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
const raw = (g, i) => Object.fromEntries(COLS(g).map((c, k) => [c, g.state.values[i + 1][k]]));
const row = (g, i) => Object.fromEntries(Object.entries(raw(g, i)).map(([k, v]) => [k, String(v).replace(/^'/, "")]));
const setCell = (g, i, col, v) => { g.state.values[i + 1][COLS(g).indexOf(col)] = v; };
const IST = (ms) => new Date(ms + 5.5 * HOUR).toISOString().slice(0, 19).replace("T", " ");
const logs = (g) => g.state.logs.join("\n");
const countLogs = (g, re) => g.state.logs.filter((l) => re.test(l)).length;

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

// Records, for every e-mail the script sends, whether the script lock was held at that moment.
function watchMail(g) {
  const seen = [];
  const orig = g.ctx.MailApp.sendEmail;
  g.ctx.MailApp.sendEmail = (m) => { seen.push(g.state.lockHeld); return orig(m); };
  return seen;
}
// A registered person with a Razorpay order whose payment is captured.
function payer(g, rz, email, payId) {
  const r = reg(g, email ? { email } : {}).body;
  const o = order(g, r).body;
  rz.capture(o.orderId, payId || "pay_R4PAYMENT01");
  return { r, orderId: o.orderId, payId: payId || "pay_R4PAYMENT01" };
}
// Puts a row with a Razorpay order straight into the sheet (and the fake Razorpay).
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

/* ===================== BE-R3-1: no e-mail while the script lock is held ===================== */

test("BE-R3-1 confirm: the confirmation goes out with the lock released, and is recorded", () => {
  const { g, rz } = setup();
  const seen = watchMail(g);
  const p = payer(g, rz);
  const c = confirm(g, p.r, p.orderId, p.payId).body;
  assert.deepEqual(c, { ok: true, status: "Paid", registrationId: p.r.registrationId });
  assert.deepEqual(seen, [false], "sent once, lock not held");
  assert.equal(g.state.mails.length, 1);
  assert.equal(g.state.mails[0].to, "asha@college.edu");
  assert.match(row(g, 0)["Email sent at"], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(g.state.lockHeld, false);
});

test("BE-R3-1 order: finding the stored order already paid marks Paid and mails with the lock released", () => {
  const { g, rz } = setup();
  const seen = watchMail(g);
  const r = reg(g).body;
  const a = order(g, r).body;
  rz.capture(a.orderId, "pay_FOUNDINORDER");
  const again = order(g, r).body;
  assert.deepEqual(again, { ok: true, status: "Paid", paid: true });
  assert.deepEqual(seen, [false]);
  assert.match(row(g, 0)["Email sent at"], /^\d{4}-/);
});

test("BE-R3-1 reconcile: every confirmation is sent with the lock released", () => {
  const { g, rz } = setup();
  const seen = watchMail(g);
  for (let n = 1; n <= 3; n++) { const x = addRow(g, rz, n); rz.capture(x.orderId, "pay_RECON00000" + n); }
  g.ctx.reconcilePayments();
  assert.equal(g.state.mails.length, 3);
  assert.deepEqual(seen, [false, false, false]);
  for (let i = 0; i < 3; i++) assert.equal(row(g, i)["Status"], "Paid");
});

test("BE-R3-1 sendPendingEmails (hourly catch-up): mails go out with the lock released, bounded by EMAIL_MAX_PER_RUN", () => {
  const { g, rz } = setup();
  g.ctx.CONFIG.EMAIL_MAX_PER_RUN = 2;
  for (let n = 1; n <= 3; n++) addRow(g, rz, n, { status: "Verified" });
  const seen = watchMail(g);
  g.ctx.sendPendingEmails();
  assert.deepEqual(seen, [false, false]);
  assert.equal(row(g, 2)["Email sent at"], "", "the third waits for the next run");
  assert.match(logs(g), /"evt":"email_catchup","result":"done","counts":\{[^}]*"deferred":1/);
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 3);
});

test("BE-R3-1: a run started while a mail is in flight (lock free) cannot send the same confirmation twice", () => {
  const { g, rz } = setup();
  const p = payer(g, rz);
  const orig = g.ctx.MailApp.sendEmail;
  let nested = 0;
  g.ctx.MailApp.sendEmail = (m) => { if (!nested++) { g.ctx.sendPendingEmails(); g.ctx.onSheetEdit({ range: { getSheet: () => ({ getName: () => "Registrations" }), getColumn: () => 1, getNumColumns: () => 30, getRow: () => 2, getNumRows: () => 1 } }); } return orig(m); };
  confirm(g, p.r, p.orderId, p.payId);
  assert.equal(g.state.mails.length, 1);
});

test("BE-R3-1: a failed send leaves the row Paid with 'Email sent at' empty, and the hourly catch-up retries it", () => {
  const { g, rz } = setup();
  const p = payer(g, rz);
  g.state.mailFail = true;
  const c = confirm(g, p.r, p.orderId, p.payId).body;
  assert.equal(c.ok, true, "the payer is told Paid: the mail is not part of the payment");
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Email sent at"], "");
  g.state.mailFail = false;
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 1);
  assert.match(row(g, 0)["Email sent at"], /^\d{4}-/);
});

test("BE-R3-1: no mail quota left means Paid, no mark, 'quota_exhausted' logged; the catch-up sends once quota is back", () => {
  const { g, rz } = setup({ mailQuota: 0 });
  const p = payer(g, rz);
  assert.equal(confirm(g, p.r, p.orderId, p.payId).body.ok, true);
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Email sent at"], "");
  assert.match(logs(g), /"result":"quota_exhausted"/);
  g.state.mailQuota = 5;
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 1);
});

test("BE-R3-1: the queue is flushed even when the locked work throws afterwards (no claimed row is left behind unsent)", () => {
  const { g, rz } = setup();
  const p = payer(g, rz);
  const orig = g.ctx.applyPayment_;
  g.ctx.applyPayment_ = function (t, i, id) { const out = orig(t, i, id); throw new Error("boom after markPaid_"); };
  const c = confirm(g, p.r, p.orderId, p.payId).body;
  assert.equal(c.ok, false);
  assert.equal(g.state.mails.length, 1, "the claimed confirmation was still sent");
  assert.equal(g.state.lockHeld, false);
});

/* ===================== BE-R3-2 / BE-R3-7: second payments are flagged, not ignored ===================== */

test("BE-R3-2 confirm: a UPI-verified row that then receives a captured Razorpay payment keeps its status and gets a refund flag, once", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const o = order(g, r).body;
  assert.equal(utr(g, r).body.status, "Payment submitted");
  setCell(g, 0, "Status", "Verified");                      // the owner checked the bank app
  rz.capture(o.orderId, "pay_SECONDPAY001");
  const c = confirm(g, r, o.orderId, "pay_SECONDPAY001").body;
  assert.deepEqual(c, { ok: true, status: "Verified" });
  assert.equal(row(g, 0)["Status"], "Verified");
  assert.equal(row(g, 0)["Razorpay payment ID"], "", "not recorded as the payment of record");
  assert.equal(row(g, 0)["Notes"], "Second payment pay_SECONDPAY001 — refund");
  assert.equal(countLogs(g, /"result":"needs_review"/), 1);
  confirm(g, r, o.orderId, "pay_SECONDPAY001");
  assert.equal(row(g, 0)["Notes"], "Second payment pay_SECONDPAY001 — refund", "noted once");
  assert.equal(countLogs(g, /"result":"needs_review"/), 1, "logged once");
  assert.equal(g.state.mails.length, 0, "no confirmation mail for a refund case");
});

test("BE-R3-7 confirm: the same on a Verified row more than 48 h old (reconcile's window) is still flagged", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const o = order(g, r).body;
  utr(g, r);
  setCell(g, 0, "Status", "Verified");
  g.state.now += 50 * HOUR;
  g.state.cache.clear();
  rz.capture(o.orderId, "pay_LATEDOUBLE01");
  confirm(g, r, o.orderId, "pay_LATEDOUBLE01");
  assert.equal(row(g, 0)["Notes"], "Second payment pay_LATEDOUBLE01 — refund");
});

test("BE-R3-7 reconcile: a Verified (UPI) row holding an order is watched for 30 days, not 48 h; the capture is flagged once and no longer polled", () => {
  const { g, rz } = setup();
  const x = addRow(g, rz, 1, { status: "Verified", ageMin: 10 * 24 * 60 });
  rz.capture(x.orderId, "pay_TENDAYSLATE01");
  g.ctx.reconcilePayments();
  assert.equal(row(g, x.idx)["Status"], "Verified");
  assert.equal(row(g, x.idx)["Notes"], "Second payment pay_TENDAYSLATE01 — refund");
  const gets = rz.gets.length;
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.length, gets, "flagged: not polled again");
  const y = addRow(g, rz, 2, { status: "Verified", ageMin: 31 * 24 * 60 });
  rz.capture(y.orderId, "pay_TOOOLD0000001");
  g.ctx.reconcilePayments();
  assert.equal(row(g, y.idx)["Notes"], "", "older than RECONCILE_VERIFIED_MAX_AGE_DAYS: not polled");
  assert.equal(row(g, 0)["Status"], "Verified");
});

test("BE-R3-2 reconcile: a 'Payment submitted' row that also has an order is still polled; a capture marks it Paid and flags the UTR for the owner", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const o = order(g, r).body;
  utr(g, r, "412345678901");
  rz.capture(o.orderId, "pay_BOTHWAYS0001");
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_BOTHWAYS0001");
  assert.equal(row(g, 0)["Notes"], "UPI UTR 412345678901 also submitted: if that payment arrived, refund one");
  assert.equal(countLogs(g, /"result":"needs_review"/), 1);
  assert.equal(g.state.mails.length, 1, "the Razorpay payment is real money: the person is confirmed");
});

test("BE-R3-2 confirm: UTR sent, then the Razorpay checkout paid: Paid, with the same UTR flag (probe1 block A)", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const o = order(g, r).body;
  utr(g, r, "412345678901");
  rz.capture(o.orderId, "pay_AAAAAA111");
  assert.equal(confirm(g, r, o.orderId, "pay_AAAAAA111").body.status, "Paid");
  assert.match(row(g, 0)["Notes"], /UPI UTR 412345678901 also submitted.*refund one/);
});

test("BE-R3-2 applyPayment_: a different payment on a row already Paid is a second payment; the same payment again is not", () => {
  const { g, rz } = setup();
  const p = payer(g, rz);
  confirm(g, p.r, p.orderId, p.payId);
  const t = g.ctx.table_();
  assert.equal(g.ctx.applyPayment_(t, 0, p.payId), "already_paid");
  assert.equal(row(g, 0)["Notes"], "");
  assert.equal(g.ctx.applyPayment_(g.ctx.table_(), 0, "pay_ANOTHER00001"), "needs_review");
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], p.payId);
  assert.equal(row(g, 0)["Notes"], "Second payment pay_ANOTHER00001 — refund");
  assert.equal(g.ctx.applyPayment_(g.ctx.table_(), 0, "pay_ANOTHER00001"), "needs_review");
  assert.equal(row(g, 0)["Notes"], "Second payment pay_ANOTHER00001 — refund", "once");
});

test("BE-R3-2: two rows for one person: the second to be paid says so in Notes (money taken, never ignored)", () => {
  const { g, rz } = setup();
  const a = reg(g).body;                                    // the person's own attempt
  const b = reg(g).body;                                    // the same person again, lost token: a separate flagged row
  const oa = order(g, a).body, ob = order(g, b).body;
  rz.capture(oa.orderId, "pay_FIRSTROW0001");
  rz.capture(ob.orderId, "pay_SECONDROW001");
  confirm(g, a, oa.orderId, "pay_FIRSTROW0001");
  assert.equal(row(g, 0)["Notes"], "");
  confirm(g, b, ob.orderId, "pay_SECONDROW001");
  assert.equal(row(g, 1)["Status"], "Paid");
  assert.equal(row(g, 1)["Notes"], "Same email as " + a.registrationId + " — check before verifying; Same email as " + a.registrationId + " (already paid): possible duplicate, refund one");
});

/* ===================== BE-R3-6: only 'captured' is paid ===================== */

test("BE-R3-6 confirm: a signed but only 'authorized' payment is NOT paid (auto-capture off): no Paid, no mail; R5 answers pending_capture, not an error", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const o = order(g, r).body;
  rz.orders.get(o.orderId).status = "attempted";
  rz.payments.push({ id: "pay_AUTHONLY0001", order_id: o.orderId, amount: 49900, status: "authorized" });
  assert.deepEqual(confirm(g, r, o.orderId, "pay_AUTHONLY0001").body, { ok: true, status: "Payment processing", code: "pending_capture", registrationId: r.registrationId });
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.equal(g.state.mails.length, 0);
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Pending payment", "reconcile ignores authorized payments too");
  rz.payments[0].status = "captured";                       // the owner captures it, or auto-capture catches up
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
});

test("BE-R3-6 confirm: Razorpay unreachable: not_verified, nothing written; reconcile applies it once Razorpay answers", () => {
  const { g, rz } = setup();
  const p = payer(g, rz);
  rz.failGet.add(p.orderId);
  assert.deepEqual(confirm(g, p.r, p.orderId, p.payId).body, { ok: false, error: "not_verified" });
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.match(logs(g), /"evt":"confirm","result":"razorpay_unreachable"/);
  rz.failGet.clear();
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  rz.failGet.add(p.orderId); rz.failGet.clear(); rz.throwOn.add(p.orderId);
  const q = payer(g, rz, "b@x.edu", "pay_R4PAYMENT02");
  rz.throwOn.add(q.orderId);
  assert.equal(confirm(g, q.r, q.orderId, q.payId).body.error, "not_verified", "a thrown fetch is handled too");
});

test("BE-R3-6 confirm: the Razorpay call is made with the lock released", () => {
  const { g, rz } = setup();
  const p = payer(g, rz);
  const held = [];
  rz.onGet = () => held.push(g.state.lockHeld);
  confirm(g, p.r, p.orderId, p.payId);
  assert.ok(held.length >= 1);
  assert.ok(held.every((h) => h === false), "UrlFetch with no lock held");
});

test("BE-R3-6 confirm: a payment captured for another amount is flagged for the owner, never Paid", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const o = order(g, r).body;
  rz.capture(o.orderId, "pay_SHORTPAY0001", 100);
  assert.equal(confirm(g, r, o.orderId, "pay_SHORTPAY0001").body.error, "not_verified");
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.match(row(g, 0)["Notes"], /Captured payment pay_SHORTPAY0001 amount 100 paise differs from the current fee 49900/);
});

test("confirm: a forged signature on a row that is already Paid writes nothing and reveals nothing new", () => {
  const { g, rz } = setup();
  const p = payer(g, rz);
  confirm(g, p.r, p.orderId, p.payId);
  const before = JSON.stringify(g.state.values);
  const bad = g.post({ action: "confirm", registrationId: p.r.registrationId, token: p.r.token, orderId: p.orderId, paymentId: "pay_FORGED000001", signature: "a".repeat(64) }).body;
  assert.deepEqual(bad, { ok: true, status: "Paid" });
  assert.equal(JSON.stringify(g.state.values), before);
});

/* ===================== SEC-R3-1: nobody can squat or take over someone's e-mail ===================== */

test("SEC-R3-1 register: a tokenless request for an email with a Pending row makes a NEW flagged row; the existing row is byte-identical", () => {
  const { g } = setup();
  const a = reg(g, { name: "Attacker One", phone: "9000000001" }).body;
  const before = JSON.stringify(g.state.values.slice(0, 2));
  g.state.now += 3 * HOUR;                                   // idle for any length of time: still never touched
  const v = reg(g, { name: "Victim Real" }).body;
  assert.equal(v.ok, true);
  assert.notEqual(v.registrationId, a.registrationId);
  assert.equal(JSON.stringify(g.state.values.slice(0, 2)), before);
  assert.equal(row(g, 1)["Full name"], "Victim Real");
  assert.equal(row(g, 1)["Status"], "Pending payment");
  assert.equal(row(g, 1)["Notes"], "Same email as " + a.registrationId + " — check before verifying");
  assert.equal(g.post({ action: "utr", registrationId: a.registrationId, token: a.token, utr: "412345678901" }).body.ok, true, "the first owner's token still works");
  assert.equal(g.post({ action: "utr", registrationId: v.registrationId, token: v.token, utr: "412345678902" }).body.ok, true, "and so does the second's");
});

test("SEC-R3-1 register: a fake UTR on 'Payment submitted' no longer blocks the real owner of the email (probe: already_registered before)", () => {
  const { g } = setup();
  const a = reg(g, { name: "Attacker One" }).body;
  assert.equal(utr(g, a, "ABCDEFGHIJ12").body.status, "Payment submitted");
  const v = reg(g, { name: "Victim Real" }).body;
  assert.equal(v.ok, true);
  assert.equal(row(g, 0)["Status"], "Payment submitted");
  assert.equal(row(g, 0)["Notes"], "", "never touched");
  assert.match(row(g, 1)["Notes"], /^Same email as NH-[A-Z0-9]{6} — check before verifying$/);
  assert.equal(g.call({ action: "count" }).body.count, 0, "neither is counted until paid or verified");
});

test("SEC-R3-1 register: only a Paid / Verified row answers already_registered (any case, +tag, dots)", () => {
  const { g } = setup();
  reg(g);
  for (const st of ["Paid", "Verified", "verified"]) {
    setCell(g, 0, "Status", st);
    assert.deepEqual(reg(g, { email: "ASHA+x@College.edu" }).body, { ok: false, error: "already_registered" }, st);
    assert.deepEqual(reg(g, { token: "f".repeat(64) }).body, { ok: false, error: "already_registered" }, st);
  }
  assert.equal(g.state.values.length, 2);
});

test("SEC-R3-1 register: a Pending row's owner (token) edits in place, free of the mailbox budget, and the token rotates", () => {
  const { g } = setup();
  g.ctx.CONFIG.REGISTER_MAX_PER_EMAIL_PER_HOUR = 1;
  let r = reg(g).body;
  const first = r.registrationId;
  for (let i = 0; i < 4; i++) { r = reg(g, { token: r.token, college: "College " + i }).body; assert.equal(r.ok, true); assert.equal(r.registrationId, first); }
  assert.equal(g.state.values.length, 2);
  assert.equal(row(g, 0)["College"], "College 3");
  assert.equal(row(g, 0)["Notes"], "");
});

test("SEC-R3-1 register: the owner of a 'Payment submitted' row who registers again with the token is told already_registered (no duplicate row)", () => {
  const { g } = setup();
  const r = reg(g).body;
  utr(g, r);
  assert.deepEqual(reg(g, { token: r.token }).body, { ok: false, error: "already_registered" });
  assert.equal(g.state.values.length, 2);
});

test("SEC-R3-1 register: the per-mailbox budget is spent only by rows really written; over it the answer is rate_limited, never pending_exists", () => {
  const { g } = setup();
  g.ctx.CONFIG.REGISTER_MAX_PER_EMAIL_PER_HOUR = 2;
  assert.equal(reg(g).body.ok, true);
  assert.equal(reg(g, { phone: "123" }).body.error, "invalid", "invalid input: free");
  assert.equal(reg(g).body.ok, true);
  assert.deepEqual(reg(g).body, { ok: false, error: "rate_limited" });
  assert.deepEqual(reg(g, { email: "ASHA+2@college.edu" }).body, { ok: false, error: "rate_limited" }, "same mailbox");
  assert.equal(g.state.values.length, 3);
  assert.ok(!/error: 'pending_exists'/.test(g.source), "Code.gs no longer emits pending_exists");
});

test("SEC-R3-1 register: seat limit still counts held rows (Payment submitted included) and refuses once full", () => {
  const { g } = setup();
  g.ctx.CONFIG.SEAT_LIMIT = 1;
  const a = reg(g, { email: "a@x.edu" }).body;
  assert.equal(reg(g, { email: "b@x.edu" }).body.ok, true, "a Pending row holds no seat");
  utr(g, a);
  assert.deepEqual(reg(g, { email: "c@x.edu" }).body, { ok: false, error: "full" });
  assert.deepEqual(reg(g, { email: "a@x.edu" }).body, { ok: false, error: "full" });
});

test("SEC-R3-1 lookup: the best status for the email wins (Paid/Verified > Payment submitted > Pending), among rows whose last 4 digits match", () => {
  const { g } = setup();
  const mk = (n, st, phone, name) => { const x = addRow(g, makeRazorpay(), n, { status: st, email: "asha@college.edu" }); setCell(g, x.idx, "WhatsApp phone", phone); setCell(g, x.idx, "Full name", name); return x; };
  mk(1, "Pending payment", "+91 9876543210", "Older Pending");
  mk(2, "Paid", "+91 9876543210", "Paid One");
  mk(3, "Pending payment", "+91 9876543210", "Newest Pending");
  const ask = () => g.post({ action: "verify", email: "Asha@college.edu", last4: "3210" }).body;
  assert.deepEqual(ask(), { ok: true, registered: true, firstName: "Paid", status: "Paid" });
  setCell(g, 1, "Status", "Payment submitted");
  assert.equal(ask().status, "Payment submitted");
  setCell(g, 1, "Status", "Rejected");
  assert.equal(ask().status, "Pending payment", "Rejected ranks below an open attempt");
  setCell(g, 0, "Status", "Verified"); setCell(g, 0, "WhatsApp phone", "+91 9000000000");   // a Verified row with other digits is not this person
  assert.equal(ask().status, "Pending payment");
  assert.equal(g.post({ action: "verify", email: "asha@college.edu", last4: "0000" }).body.status, "Verified");
  assert.deepEqual(g.post({ action: "verify", email: "asha@college.edu", last4: "1111" }).body, { ok: true, registered: false });
});

test("SEC-R3-1 lookup: equal ranks fall back to the newest row", () => {
  const { g } = setup();
  const x = addRow(g, makeRazorpay(), 1, { status: "Pending payment", email: "asha@college.edu" }); setCell(g, x.idx, "WhatsApp phone", "+91 9876543210"); setCell(g, x.idx, "Full name", "Old Name");
  const y = addRow(g, makeRazorpay(), 2, { status: "Pending payment", email: "asha@college.edu" }); setCell(g, y.idx, "WhatsApp phone", "+91 9876543210"); setCell(g, y.idx, "Full name", "New Name");
  assert.equal(g.post({ action: "verify", email: "asha@college.edu", last4: "3210" }).body.firstName, "New");
});

/* ===================== Smaller fixes ===================== */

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

test("BE-R3-9 validate: an e-mail starting with = + - or @ is invalid (register and lookup); ordinary addresses still pass", () => {
  const { g } = setup();
  for (const e of ["=cmd@b.co", "+91@b.co", "-x@b.co", "@b@b.co", "=HYPERLINK(1)@b.co"]) {
    const r = reg(g, { email: e }).body;
    assert.equal(r.ok, false, e);
    assert.equal(r.error, "invalid", e);
    assert.ok(r.fields.email, e);
    assert.deepEqual(g.post({ action: "verify", email: e, last4: "3210" }).body, { ok: false, error: "Invalid input" }, e);
  }
  assert.equal(g.state.values.length, 1);
  for (const e of ["a=b@b.co", "a+tag@b.co", "a-b@b.co", "o'brien@b.co"]) assert.equal(reg(g, { email: e, name: "Person Name" }).body.ok, true, e);
});

test("BE-R3-9 sendPendingEmails: an address that starts with a formula character is never mailed", () => {
  const { g, rz } = setup();
  const x = addRow(g, rz, 1, { status: "Verified", email: "=cmd@b.co" });
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 0);
  assert.equal(row(g, x.idx)["Email sent at"], "");
});

test("BE-R3-9 order / utr: a busy lock is 'busy', not 'rate_limited' (and the payer's budget is not spent)", () => {
  const { g } = setup();
  const r = reg(g).body;                                    // register caches the credentials, so authed_ needs no lock
  g.state.lockOk = false;
  assert.deepEqual(order(g, r).body, { ok: false, error: "busy" });
  assert.deepEqual(utr(g, r).body, { ok: false, error: "busy" });
  assert.match(logs(g), /"evt":"order","result":"busy"/);
  assert.match(logs(g), /"evt":"utr","result":"busy"/);
  g.state.lockOk = true;
  assert.equal(order(g, r).body.ok, true);
  assert.equal(utr(g, r).body.ok, true);
});

test("BE-R3-9 order / utr: the real per-registration limit is still rate_limited", () => {
  const { g } = setup();
  g.ctx.CONFIG.PAY_MAX_PER_REG_PER_HOUR = 2;
  const r = reg(g).body;
  assert.equal(utr(g, r).body.ok, true);
  assert.equal(utr(g, r).body.ok, true);
  assert.deepEqual(utr(g, r).body, { ok: false, error: "rate_limited" });
});

test("version is bumped to the r4 build", () => {
  const { g } = setup();
  assert.equal(g.call({ action: "count" }).body.version, "2026-12-16.r5");
});

test("BE-R3-1: if claiming the e-mail fails after the row became Paid, the payer still gets Paid and the catch-up mails it later", () => {
  const { g, rz } = setup();
  const p = payer(g, rz);
  const orig = g.ctx.claimMail_;
  g.ctx.claimMail_ = () => { throw new Error("stale_row"); };
  assert.deepEqual(confirm(g, p.r, p.orderId, p.payId).body, { ok: true, status: "Paid", registrationId: p.r.registrationId });
  assert.match(logs(g), /"evt":"email","result":"claim_failed"/);
  g.ctx.claimMail_ = orig;
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 1);
});
