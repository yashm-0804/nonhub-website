// Payments: the one Razorpay order per registration, confirm (signature, capture, pending_capture), manual UPI, reconcilePayments, twins, the Status state machine.
// Moved here, unchanged, from the older per-round test files (see docs/runs/fix/structure-backend.md). Run: node --test
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGas } = require("../helpers/gas");
const { FEE, FEE_PAISE, row, setup, sign, MIN, KEYS, fresh, reg, withRazorpay, COLS, setCell, IST, order, confirm, logs, pendingWithOrders, withRz, utr, confirmPaid, addRowSeed, countLogs, payer, addRow, payFetches, payerWith, withRush, HOUR } = require("./fixtures");

test("order: unavailable until Razorpay keys are set in Script properties", () => {
  const g = fresh();
  const r = reg(g).body;
  assert.deepEqual(g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body, { ok: false, error: "online_payment_unavailable" });
});

test("order: the amount is set by the server (the fee), whatever the browser sends", () => {
  const g = withRazorpay();
  const r = reg(g).body;
  assert.equal(r.razorpay, true);
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token, amount: 1 }).body;
  assert.equal(o.ok, true);
  assert.equal(o.orderId, "order_TEST1234567");
  assert.equal(o.amount, FEE_PAISE);
  assert.equal(o.keyId, KEYS.RZP_KEY_ID, "the public key id is returned");
  assert.ok(!JSON.stringify(o).includes(KEYS.RZP_KEY_SECRET), "the secret is never returned");
  const sent = JSON.parse(g.state.fetches[0].opts.payload);
  assert.equal(sent.amount, FEE_PAISE);
  assert.equal(sent.receipt, r.registrationId);
  assert.equal(row(g, 0)["Razorpay order ID"], "order_TEST1234567");
});

test("order: a wrong or missing token cannot create an order for someone else", () => {
  const g = withRazorpay();
  const r = reg(g).body;
  assert.equal(g.post({ action: "order", registrationId: r.registrationId, token: "0".repeat(64) }).body.error, "not_found");
  assert.equal(g.post({ action: "order", registrationId: r.registrationId }).body.error, "invalid");
  assert.equal(g.state.fetches.length, 0);
});

test("order: a Razorpay API failure is reported without details", () => {
  const g = withRazorpay();
  g.state.fetchHandler = () => ({ code: 401, body: { error: { description: "Authentication failed" } } });
  const r = reg(g).body;
  assert.deepEqual(g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body, { ok: false, error: "payment_error" });
});

test("confirm: a valid Razorpay signature marks the seat Paid, emails the person and updates the counter", () => {
  const g = withRazorpay();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  assert.equal(g.call({ action: "count" }).body.count, 0);
  const c = g.post({ action: "confirm", registrationId: r.registrationId, token: r.token, orderId: o.orderId,
    paymentId: "pay_ABC123456789", signature: sign(o.orderId, "pay_ABC123456789", KEYS.RZP_KEY_SECRET) }).body;
  assert.deepEqual(c, { ok: true, status: "Paid", registrationId: r.registrationId });
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_ABC123456789");
  assert.equal(g.state.mails.length, 1);
  assert.equal(g.state.mails[0].to, "asha@college.edu");
  assert.match(g.state.mails[0].body, new RegExp(r.registrationId));
  assert.equal(g.call({ action: "count" }).body.count, 1);
});

test("confirm: a forged signature, or one for a different order, is rejected", () => {
  const g = withRazorpay();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  const base = { action: "confirm", registrationId: r.registrationId, token: r.token, orderId: o.orderId, paymentId: "pay_ABC123456789" };
  assert.equal(g.post(Object.assign({}, base, { signature: sign(o.orderId, "pay_ABC123456789", "wrong_secret") })).body.error, "not_verified");
  assert.equal(g.post(Object.assign({}, base, { orderId: "order_OTHER123456", signature: sign("order_OTHER123456", "pay_ABC123456789", KEYS.RZP_KEY_SECRET) })).body.error, "not_verified");
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.equal(g.state.mails.length, 0);
});

test("confirm: repeating a successful confirmation is harmless (one email)", () => {
  const g = withRazorpay();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  const body = { action: "confirm", registrationId: r.registrationId, token: r.token, orderId: o.orderId,
    paymentId: "pay_ABC123456789", signature: sign(o.orderId, "pay_ABC123456789", KEYS.RZP_KEY_SECRET) };
  g.post(body);
  assert.equal(g.post(body).body.status, "Paid");
  assert.equal(g.state.mails.length, 1);
});

test("reconcilePayments: a paid order whose page was closed is marked Paid; a short payment is not", () => {
  const g = withRazorpay();
  const a = reg(g, { email: "a@x.edu" }).body;
  const b = reg(g, { email: "b@x.edu" }).body;
  g.post({ action: "order", registrationId: a.registrationId, token: a.token });
  g.state.fetchHandler = (url, o) => {
    if (/\/v1\/orders$/.test(url)) return { code: 200, body: { id: "order_SHORT1234567", amount: FEE_PAISE } };
    if (/order_TEST1234567\/payments/.test(url)) return { code: 200, body: { items: [{ id: "pay_LATE12345678", status: "captured", order_id: "order_TEST1234567", amount: FEE_PAISE }] } };
    if (/order_SHORT1234567\/payments/.test(url)) return { code: 200, body: { items: [{ id: "pay_SHORT1234567", status: "captured", order_id: "order_SHORT1234567", amount: 50 }] } };
    return { code: 404, body: {} };
  };
  g.post({ action: "order", registrationId: b.registrationId, token: b.token });
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_LATE12345678");
  assert.equal(row(g, 1)["Status"], "Pending payment");
});

test("utr: a valid transaction ID holds the seat as 'Payment submitted' (not counted until you verify it)", () => {
  const g = fresh();
  const r = reg(g).body;
  const u = g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: " 4123 4567 8901 " }).body;
  assert.deepEqual(u, { ok: true, status: "Payment submitted", registrationId: r.registrationId });
  assert.equal(row(g, 0)["UPI transaction ID (UTR)"], "412345678901");
  assert.equal(row(g, 0)["Payment method"], "UPI");
  assert.equal(g.call({ action: "count" }).body.count, 0);
});

test("utr: the same transaction ID on a second registration is accepted and BOTH rows are flagged (R5: a squatter cannot block the real payer)", () => {
  const g = fresh();
  const a = reg(g, { email: "a@x.edu" }).body;
  const b = reg(g, { email: "b@x.edu" }).body;
  g.post({ action: "utr", registrationId: a.registrationId, token: a.token, utr: "412345678901" });
  const second = g.post({ action: "utr", registrationId: b.registrationId, token: b.token, utr: "412345678901" }).body;
  assert.deepEqual(second, { ok: true, status: "Payment submitted", registrationId: b.registrationId });
  assert.equal(row(g, 0)["Notes"], "UTR also claimed by " + b.registrationId + " — check bank record");
  assert.equal(row(g, 1)["Notes"], "UTR also claimed by " + a.registrationId + " — check bank record");
  // the same row sending the same UTR again is idempotent: no new flag
  g.post({ action: "utr", registrationId: b.registrationId, token: b.token, utr: "412345678901" });
  assert.equal(row(g, 1)["Notes"], "UTR also claimed by " + a.registrationId + " — check bank record");
  assert.equal(row(g, 0)["Notes"], "UTR also claimed by " + b.registrationId + " — check bank record");
});

test("utr: malformed IDs and wrong tokens are refused", () => {
  const g = fresh();
  const r = reg(g).body;
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "12-34" }).body.error, "invalid_utr");
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: "f".repeat(64), utr: "412345678901" }).body.error, "not_found");
});

test("F1 order: a second Pay click returns the SAME order, not a new one", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body, b = order(g, r).body;
  assert.equal(a.ok, true);
  assert.equal(b.orderId, a.orderId);
  assert.equal(b.amount, FEE_PAISE);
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

// R4: the owner edits with the token. Someone without it no longer reuses the row (SEC-R3-1): they get a new row of their own.
test("F1 re-register: registering again NEVER clears the Razorpay order ID (BE-1 scenario)", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  g.state.now += 20 * MIN;                            // order unpaid
  const r2 = reg(g, { token: r.token, college: "IIT Bombay" }).body;
  assert.equal(r2.ok, true);
  assert.equal(row(g, 0)["Razorpay order ID"], a.orderId, "order ID kept");
  assert.equal(order(g, r2).body.orderId, a.orderId);
  assert.equal(rz.creates, 1);
  const r3 = reg(g, { college: "Other U" }).body;     // no token: a separate row, the first is untouched
  assert.notEqual(r3.registrationId, r.registrationId);
  assert.equal(row(g, 0)["Razorpay order ID"], a.orderId);
  assert.equal(row(g, 0)["College"], "IIT Bombay");
  assert.equal(row(g, 1)["Razorpay order ID"], "");
});

test("F1 confirm: payment on the first (only) order is recorded even after a re-register, using the stored order", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  g.state.now += 20 * MIN;
  const r2 = reg(g, { token: r.token }).body;         // new token, same order
  rz.capture(a.orderId, "pay_ABC123456789");
  const c = confirm(g, r2, a.orderId, "pay_ABC123456789").body;
  assert.deepEqual(c, { ok: true, status: "Paid", registrationId: r.registrationId });
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_ABC123456789");
});

test("F1 confirm: a valid HMAC for an order that is not the stored one is rejected (and none stored = rejected)", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  assert.equal(confirm(g, r, "order_NOTSTORED123", "pay_ABC123456789").body.error, "not_verified", "no order stored yet");
  const a = order(g, r).body;
  assert.equal(confirm(g, r, "order_OTHER1234567", "pay_ABC123456789").body.error, "not_verified");
  assert.equal(row(g, 0)["Status"], "Pending payment");
  rz.capture(a.orderId, "pay_ABC123456789");           // R4: confirm also asks Razorpay and needs the payment to be captured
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

test("F2 register: order activity still keeps 'Created at' fresh for reconcile's age window", () => {
  const { g } = setup();
  const r = reg(g).body;
  g.state.now += 14 * MIN;
  order(g, r);                                        // payer opens checkout 14 min in
  assert.equal(row(g, 0)["Created at"], IST(g.state.now));
});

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

test("F4 reconcile: only orders younger than RECONCILE_LATE_MAX_AGE_DAYS (7) are polled; between 48 h and 7 days only as 'late' (R5)", () => {
  const { g, rz } = setup();
  const [a, b] = pendingWithOrders(g, rz, 2);
  assert.equal(g.ctx.CONFIG.RECONCILE_MAX_AGE_HOURS, 48);
  setCell(g, 0, "Created at", IST(g.state.now - 8 * 24 * HOUR));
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

test("CR-1 reconcile: the newest activity is polled first, so a late payer behind 60 old checkouts is found in run 1", () => {
  const { g, rz } = withRz();
  for (let n = 0; n < 60; n++) addRowSeed(g, rz, n, { ageMin: 600 - n });
  const payer = addRowSeed(g, rz, 60, { ageMin: 1 });
  rz.capture(payer.orderId, "pay_LATEPAYER0001");
  g.ctx.reconcilePayments();
  assert.equal(row(g, payer.idx)["Status"], "Paid");
  assert.equal(row(g, payer.idx)["Razorpay payment ID"], "pay_LATEPAYER0001");
  assert.equal(g.state.mails.length, 1);
});

test("CR-1 reconcile: a round-robin cursor reaches EVERY row: an old payer behind 100 fresher rows is found within 8 runs (R5: 30 newest + 10 round-robin per run)", () => {
  const { g, rz } = withRz();
  const rows = [];
  for (let n = 0; n < 100; n++) rows.push(addRowSeed(g, rz, n, { ageMin: 5 + (n % 7) }));   // 100 fresh rows, kept warm
  const payer = addRowSeed(g, rz, 100, { ageMin: 40 * 60 });                                 // oldest of all, last in sheet order
  rz.capture(payer.orderId, "pay_OLDPAYER00001");
  let runs = 0;
  while (row(g, payer.idx)["Status"] !== "Paid" && runs < 12) {
    rz.gets.length = 0;
    g.ctx.reconcilePayments(); runs++;
    assert.ok(rz.gets.length <= g.ctx.CONFIG.RECONCILE_MAX_PER_RUN, "bounded per run");
  }
  assert.ok(runs <= 8, "found after " + runs + " runs");
  assert.equal(row(g, payer.idx)["Status"], "Paid");
});

test("CR-1 reconcile: with fewer rows than the cap everything is polled every run, in one pass", () => {
  const { g, rz } = withRz();
  for (let n = 0; n < 12; n++) addRowSeed(g, rz, n);
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.filter((p) => p.endsWith("/payments")).length, 12);
});

test("CR-2 reconcile: a captured Razorpay payment on a 'Payment submitted' row (UTR also sent) marks it Paid", () => {
  const { g, rz } = withRz();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  assert.equal(utr(g, r).body.status, "Payment submitted");
  rz.capture(o.orderId, "pay_BOTHWAYS0001");
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_BOTHWAYS0001");
  assert.equal(g.state.mails.length, 1);
});

test("CR-2 reconcile: a Razorpay capture on a row the owner already Verified by UPI is flagged for refund review, once (R4 wording: Second payment pay_x — refund)", () => {
  const { g, rz } = withRz();
  const x = addRowSeed(g, rz, 1, { status: "Verified" });
  rz.capture(x.orderId, "pay_DOUBLEPAY001");
  g.ctx.reconcilePayments();
  assert.equal(row(g, x.idx)["Status"], "Verified");
  assert.equal(row(g, x.idx)["Notes"], "Second payment pay_DOUBLEPAY001 — refund");
  const gets = rz.gets.length;
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.length, gets, "flagged, so no longer polled");
  assert.equal(row(g, x.idx)["Notes"].split("pay_DOUBLEPAY001").length, 2, "noted once");
});

test("CR-2 reconcile: Verified rows without an order, and Paid rows, are not polled", () => {
  const { g, rz } = withRz();
  const a = addRowSeed(g, rz, 1, { status: "Paid" });
  setCell(g, a.idx, "Razorpay payment ID", "pay_X"); 
  const b = addRowSeed(g, rz, 2, { status: "Verified" }); setCell(g, b.idx, "Razorpay order ID", "");
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.length, 0);
});

test("CR-3 order: with the token, an order Razorpay does not know under the current keys is replaced by a fresh one (old ID noted)", () => {
  const { g, rz } = withRz();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  rz.orders.clear();
  const o2 = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  assert.equal(o2.ok, true);
  assert.notEqual(o2.orderId, o.orderId);
  assert.equal(row(g, 0)["Razorpay order ID"], o2.orderId);
  assert.ok(row(g, 0)["Notes"].includes(o.orderId));
  // and the new order can be paid and confirmed
  rz.capture(o2.orderId, "pay_FRESHORDER001");
  assert.equal(confirmPaid(g, { r, o: o2, pay: "pay_FRESHORDER001" }).body.status, "Paid");
});

test("CR-3 order: an HTTP 500 on the stored order never creates a new one", () => {
  const { g, rz } = withRz();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  rz.failGet.add(o.orderId);
  assert.equal(g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body.error, "payment_error");
  assert.equal(rz.creates, 1);
});

test("CR-4 reconcile: thrown fetches (network errors, timeouts) count toward the 5-in-a-row stop", () => {
  const { g, rz } = withRz();
  for (let n = 0; n < 12; n++) { const x = addRowSeed(g, rz, n); rz.throwOn.add(x.orderId); }
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.length, 5);
  assert.match(logs(g), /"aborted":1/);
});

test("R3-7 reconcile: a capture for an amount other than the fee is flagged in Notes once, and never makes the row Paid", () => {
  const { g, rz } = withRz();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  rz.capture(o.orderId, "pay_FEECHANGE0001", 29900);
  g.ctx.reconcilePayments();
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.match(row(g, 0)["Notes"], new RegExp("pay_FEECHANGE0001 amount 29900 paise differs from the current fee " + FEE_PAISE));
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
  rz.capture(ob.orderId, "pay_ODDAMOUNT0001", 50);
  assert.equal(g.post({ action: "order", registrationId: b.registrationId, token: b.token }).body.error, "payment_error");
  assert.equal(row(g, 1)["Status"], "Pending payment");
  assert.match(row(g, 1)["Notes"], /pay_ODDAMOUNT0001 amount 50 paise differs/);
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

test("BE-R3-6 confirm: a signed but only 'authorized' payment is NOT paid (auto-capture off): no Paid, no mail; R5 answers pending_capture, not an error", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const o = order(g, r).body;
  rz.orders.get(o.orderId).status = "attempted";
  rz.payments.push({ id: "pay_AUTHONLY0001", order_id: o.orderId, amount: FEE_PAISE, status: "authorized" });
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
  rz.capture(o.orderId, "pay_SHORTPAY0001", 50);
  assert.equal(confirm(g, r, o.orderId, "pay_SHORTPAY0001").body.error, "not_verified");
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.match(row(g, 0)["Notes"], new RegExp("Captured payment pay_SHORTPAY0001 amount 50 paise differs from the current fee " + FEE_PAISE));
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
  rz.payments[0].amount = 50;
  assert.deepEqual(confirm(g, p.r, p.orderId, p.payId).body, { ok: false, error: "not_verified" });
  assert.equal(row(g, 0)["Razorpay payment ID"], "");
});

test("CR-1 reconcile: 'authorized' rows are counted separately from 'none', and stay Pending payment", () => {
  const { g, rz } = setup();
  const a = addRow(g, rz, 1), b = addRow(g, rz, 2);
  rz.payments.push({ id: "pay_AUTHRECON001", order_id: a.orderId, amount: FEE_PAISE, status: "authorized", created_at: Math.floor(g.state.now / 1000) });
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
  rz.payments.push({ id: "pay_AUTHSTUCK001", order_id: a.orderId, amount: FEE_PAISE, status: "authorized", created_at: Math.floor((g.state.now - 31 * MIN) / 1000) });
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
  rz.payments.push({ id: "pay_AUTHYOUNG001", order_id: a.orderId, amount: FEE_PAISE, status: "authorized", created_at: Math.floor((g.state.now - 29 * MIN) / 1000) });
  rz.payments.push({ id: "pay_AUTHNODATE01", order_id: b.orderId, amount: FEE_PAISE, status: "authorized" });
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Notes"], "");
  assert.equal(row(g, 1)["Notes"], "");
});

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

/* ---------- the fee changed after an order was made ---------- */

function oldFeeOrder() {
  const { g, rz } = withRz();
  const r = reg(g).body;
  const o = order(g, r).body;
  rz.orders.get(o.orderId).amount = 49900;   // made when the fee was 499
  return { g, rz, r, o };
}

test("fee change: an unopened order at the old fee is replaced by a fresh order at today's fee, which can be paid", () => {
  const { g, rz, r, o } = oldFeeOrder();
  const o2 = order(g, r).body;
  assert.equal(o2.ok, true);
  assert.notEqual(o2.orderId, o.orderId);
  assert.equal(o2.amount, g.ctx.CONFIG.FEE_INR * 100);
  assert.equal(row(g, 0)["Razorpay order ID"], o2.orderId);
  assert.match(row(g, 0)["Notes"], new RegExp("Replaced order " + o.orderId + " \\(made at an earlier fee of 499 INR\\)"));
  rz.capture(o2.orderId, "pay_NEWFEE000001");
  assert.equal(confirmPaid(g, { r, o: o2, pay: "pay_NEWFEE000001" }).body.status, "Paid");
});

test("fee change: an attempted order at the old fee with only failed payments is replaced", () => {
  const { g, rz, r, o } = oldFeeOrder();
  rz.attempt(o.orderId);
  rz.payments.push({ id: "pay_FAILED000001", order_id: o.orderId, amount: 49900, status: "failed" });
  const o2 = order(g, r).body;
  assert.equal(o2.ok, true);
  assert.notEqual(o2.orderId, o.orderId);
});

test("fee change: an order at the old fee holding an authorized payment is never replaced (no second payment possible)", () => {
  const { g, rz, r, o } = oldFeeOrder();
  rz.attempt(o.orderId);
  rz.payments.push({ id: "pay_HELD00000001", order_id: o.orderId, amount: 49900, status: "authorized" });
  assert.equal(order(g, r).body.error, "payment_error");
  assert.equal(rz.creates, 1);
  assert.equal(row(g, 0)["Razorpay order ID"], o.orderId);
});

test("fee change: if Razorpay can't be asked about an attempted old-fee order, nothing is replaced", () => {
  const { g, rz, r, o } = oldFeeOrder();
  rz.attempt(o.orderId);
  rz.onGet = (p) => { if (/\/payments$/.test(p)) rz.failGet.add(o.orderId); };
  assert.equal(order(g, r).body.error, "payment_error");
  assert.equal(rz.creates, 1);
});

test("fee change: an old-fee order that was paid is not replaced", () => {
  const { g, rz, r, o } = oldFeeOrder();
  rz.capture(o.orderId, "pay_OLDFEEPAID01");
  assert.equal(order(g, r).body.ok, false);
  assert.equal(rz.creates, 1);
  assert.equal(row(g, 0)["Razorpay order ID"], o.orderId);
});
