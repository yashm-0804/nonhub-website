// Tests for the on-site registration backend in apps-script/Code.gs:
// register → (Razorpay order → signature check) or (UPI transaction ID) → confirmed.
// Run: node --test tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { loadGas } = require("./helpers/gas");

const KEYS = { RZP_KEY_ID: "rzp_test_ABCDEF123456", RZP_KEY_SECRET: "test_secret_value_123" };

function fresh(opts) {
  const g = loadGas(Object.assign({ values: [[]] }, opts));
  g.state.values = [g.ctx.COLUMNS.slice()];
  return g;
}
// raw = what was written (a leading apostrophe marks forced text); row = what the Sheet displays.
const raw = (g, i) => Object.fromEntries(g.ctx.COLUMNS.map((c, k) => [c, g.state.values[i + 1][k]]));
const row = (g, i) => Object.fromEntries(Object.entries(raw(g, i)).map(([k, v]) => [k, String(v).replace(/^'/, "")]));

const PERSON = {
  action: "register",
  name: "Asha Rao", email: "Asha@College.edu", phone: "+91 98765 43210",
  college: "COEP Technological University", degree: "B.Tech / B.E.", year: "3rd year",
  track: "Entrepreneur", terms: true, website: ""
};
const reg = (g, extra) => g.post(Object.assign({}, PERSON, extra));
const sign = (orderId, payId, secret) => crypto.createHmac("sha256", secret).update(orderId + "|" + payId).digest("hex");

/* ---------- registration ---------- */

test("register: a valid person gets an ID, a one-time token, and a 'Pending payment' row", () => {
  const g = fresh();
  const r = reg(g).body;
  assert.equal(r.ok, true);
  assert.match(r.registrationId, /^NH-[A-Z0-9]{6}$/);
  assert.match(r.token, /^[a-f0-9]{64}$/);
  assert.equal(r.amount, 499);
  assert.equal(r.razorpay, false, "no keys configured yet");
  assert.equal(r.upi, true);
  const x = row(g, 0);
  assert.equal(x["Registration ID"], r.registrationId);
  assert.equal(x["Status"], "Pending payment");
  assert.equal(x["Email"], "asha@college.edu", "email stored lower-case");
  assert.equal(x["WhatsApp phone"], "+91 9876543210");
  assert.equal(x["Track"], "Entrepreneur");
  assert.equal(x["Agreed to terms"], "Yes");
  assert.equal(x["College"], "COEP Technological University");
  assert.equal(x["Degree"], "B.Tech / B.E.");
  assert.equal(x["Year of study"], "3rd year");
  assert.equal(x["Amount (INR)"], "499");
});

test("register: only a hash of the token is stored, never the token", () => {
  const g = fresh();
  const r = reg(g).body;
  const stored = row(g, 0)["Token hash"];
  assert.notEqual(stored, r.token);
  assert.equal(stored, crypto.createHash("sha256").update(r.token).digest("hex"));
  assert.ok(!JSON.stringify(g.state.values).includes(r.token));
});

test("register: every field is validated on the server, with a message per field", () => {
  const g = fresh();
  const r = reg(g, { name: "", email: "nope", phone: "12345", college: "", degree: "PhD in Vibes",
    year: "9th year", track: "Astronaut", terms: false }).body;
  assert.equal(r.ok, false);
  assert.equal(r.error, "invalid");
  for (const k of ["name", "email", "phone", "college", "degree", "year", "track", "terms"]) {
    assert.ok(r.fields[k], "no error for " + k);
  }
  assert.equal(g.state.values.length, 1, "nothing written");
});

test("register: only the short form's fields are stored; extra keys sent by a client are ignored", () => {
  const g = fresh();
  assert.equal(reg(g, { track: "Engineer", city: "Pune", linkedin: "https://x", Notes: "hi", Status: "Paid" }).body.ok, true);
  const x = row(g, 0);
  assert.equal(x["Track"], "Engineer");
  assert.equal(x["Status"], "Pending payment");
  assert.equal(x["Notes"], "");
  assert.deepEqual(JSON.parse(JSON.stringify(g.ctx.COLUMNS.slice(0, 11))), ["Registration ID", "Created at", "Status", "Full name", "Email",
    "WhatsApp phone", "College", "Degree", "Year of study", "Track", "Agreed to terms"]);
});

test("register: Indian mobile numbers are normalised (+91, 0 prefix, spaces) and others rejected", () => {
  for (const [input, stored] of [["9876543210", "+91 9876543210"], ["+91-98765-43210", "+91 9876543210"], ["09876543210", "+91 9876543210"]]) {
    const g = fresh();
    assert.equal(reg(g, { phone: input }).body.ok, true, input);
    assert.equal(row(g, 0)["WhatsApp phone"], stored);
  }
  for (const bad of ["5876543210", "98765", "+1 415 555 0100"]) {
    assert.ok(reg(fresh(), { phone: bad }).body.fields.phone, "accepted " + bad);
  }
});

test("register: terms must be literally true (a string 'true' is not consent)", () => {
  assert.ok(reg(fresh(), { terms: "true" }).body.fields.terms);
});

test("register: a filled honeypot field is refused and writes nothing", () => {
  const g = fresh();
  assert.equal(reg(g, { website: "http://spam.example" }).body.ok, false);
  assert.equal(g.state.values.length, 1);
});

test("register: values that Sheets would run as formulas are stored inert", () => {
  const g = fresh();
  assert.equal(reg(g, { college: "=HYPERLINK(\"http://evil\",\"x\")", name: "Asha Rao" }).body.ok, true);
  assert.match(raw(g, 0)["College"], /^'=/);
  const g2 = fresh();
  assert.equal(reg(g2, { college: "+cmd|' /C calc'!A0" }).body.ok, true);
  assert.match(raw(g2, 0)["College"], /^'\+/);
  const g3 = fresh();
  assert.equal(reg(g3, { college: "@SUM(1)" }).body.ok, true);
  assert.match(raw(g3, 0)["College"], /^'@/);
});

test("register: control and bidi characters are stripped", () => {
  const g = fresh();
  reg(g, { college: "CO‮EP\u0007" });
  assert.equal(row(g, 0)["College"], "COEP");
});

test("register: a confirmed email cannot register twice", () => {
  const g = fresh();
  reg(g);
  g.state.values[1][g.ctx.COLUMNS.indexOf("Status")] = "Paid";
  const r = reg(g, { email: "ASHA@college.edu" }).body;
  assert.deepEqual(r, { ok: false, error: "already_registered" });
  assert.equal(g.state.values.length, 2);
});

// R4 (SEC-R3-1): replaces the F2 "abandoned row is reused" test. A caller without the token never reuses or rewrites a row, however
// idle it is: they get their own new row (flagged for the owner). The owner's token edits in place and rotates. More: tests/hardening-r4.test.js.
test("register: a second registration for the same email without the token makes a separate flagged row; with the token it edits in place", () => {
  const g = fresh();
  const first = reg(g).body;
  g.state.now += (g.ctx.CONFIG.ACTIVITY_REFRESH_MINUTES + 1) * 60 * 1000;
  const second = reg(g, { college: "IIT Bombay" }).body;
  assert.notEqual(second.registrationId, first.registrationId);
  assert.equal(g.state.values.length, 3, "two rows");
  assert.equal(row(g, 0)["College"], "COEP Technological University", "the first row is untouched");
  assert.equal(row(g, 1)["Notes"], "Same email as " + first.registrationId + " — check before verifying");
  assert.equal(g.post({ action: "utr", registrationId: first.registrationId, token: first.token, utr: "412345678901" }).body.ok, true, "the first token still works");
  const edited = reg(g, { token: second.token, college: "NIT Trichy" }).body;
  assert.equal(edited.registrationId, second.registrationId);
  assert.equal(g.state.values.length, 3, "edited in place");
  assert.equal(row(g, 1)["College"], "NIT Trichy");
  assert.equal(g.post({ action: "utr", registrationId: second.registrationId, token: second.token, utr: "412345678902" }).body.error, "not_found", "old token stops working");
});

test("register: no seat limit by default (online), so registrations are never refused as full", () => {
  const g = fresh();
  assert.equal(g.ctx.CONFIG.SEAT_LIMIT, 0);
  for (let i = 0; i < 12; i++) {
    reg(g, { email: "s" + i + "@x.edu" });
    g.state.values[i + 1][g.ctx.COLUMNS.indexOf("Status")] = "Paid";
  }
  assert.equal(reg(g, { email: "late@x.edu" }).body.ok, true);
  assert.ok(!g.ctx.COLUMNS.includes("Food preference"), "no lunch question for an online event");
});

test("register: when a cap is set, it is refused once every place is held", () => {
  const g = fresh();
  g.ctx.CONFIG.SEAT_LIMIT = 1;
  reg(g, { email: "a@x.edu" });
  g.state.values[1][g.ctx.COLUMNS.indexOf("Status")] = "Verified";
  assert.deepEqual(reg(g, { email: "b@x.edu" }).body, { ok: false, error: "full" });
});

test("register: switched off on the server with ENABLE_REGISTRATION=false", () => {
  const g = fresh();
  g.ctx.CONFIG.ENABLE_REGISTRATION = false;
  assert.deepEqual(reg(g).body, { ok: false, error: "closed" });
});

test("register: rate limited per email per hour (counted per real row write)", () => {
  const g = fresh();
  g.ctx.CONFIG.REGISTER_MAX_PER_EMAIL_PER_HOUR = 1;
  assert.equal(reg(g).body.ok, true);
  g.state.now += 16 * 60 * 1000;   // a second write is possible (a new flagged row), but not within the budget
  assert.deepEqual(reg(g).body, { ok: false, error: "rate_limited" });
});

test("register: fails closed when the lock is unavailable", () => {
  const g = fresh({ lockOk: false });
  assert.equal(reg(g).body.ok, false);
  assert.equal(g.state.values.length, 1);
});

test("POST: oversized, non-JSON and unknown requests are refused", () => {
  const g = fresh();
  assert.deepEqual(g.post("x".repeat(9000)).body, { ok: false, error: "invalid" });
  assert.deepEqual(g.post("not json").body, { ok: false, error: "invalid" });
  assert.deepEqual(g.post({ action: "delete_everything" }).body, { ok: false, error: "invalid" });
});

/* ---------- Razorpay ---------- */

function withRazorpay() {
  const g = fresh({ props: KEYS });
  g.state.fetchHandler = (url, o) => {
    if (/\/v1\/orders$/.test(url) && o.method === "post") {
      const p = JSON.parse(o.payload);
      return { code: 200, body: { id: "order_TEST1234567", amount: p.amount, currency: p.currency, receipt: p.receipt } };
    }
    // R4: confirm asks Razorpay whether the signed payment is really captured; here it always is (tests that need otherwise override this).
    if (/\/v1\/orders\/order_TEST1234567\/payments$/.test(url)) {
      return { code: 200, body: { items: [{ id: "pay_ABC123456789", status: "captured", order_id: "order_TEST1234567", amount: 49900 }] } };
    }
    return { code: 404, body: {} };
  };
  return g;
}

test("order: unavailable until Razorpay keys are set in Script properties", () => {
  const g = fresh();
  const r = reg(g).body;
  assert.deepEqual(g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body, { ok: false, error: "online_payment_unavailable" });
});

test("order: the amount is set by the server (₹499), whatever the browser sends", () => {
  const g = withRazorpay();
  const r = reg(g).body;
  assert.equal(r.razorpay, true);
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token, amount: 1 }).body;
  assert.equal(o.ok, true);
  assert.equal(o.orderId, "order_TEST1234567");
  assert.equal(o.amount, 49900);
  assert.equal(o.keyId, KEYS.RZP_KEY_ID, "the public key id is returned");
  assert.ok(!JSON.stringify(o).includes(KEYS.RZP_KEY_SECRET), "the secret is never returned");
  const sent = JSON.parse(g.state.fetches[0].opts.payload);
  assert.equal(sent.amount, 49900);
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
    if (/\/v1\/orders$/.test(url)) return { code: 200, body: { id: "order_SHORT1234567", amount: 49900 } };
    if (/order_TEST1234567\/payments/.test(url)) return { code: 200, body: { items: [{ id: "pay_LATE12345678", status: "captured", order_id: "order_TEST1234567", amount: 49900 }] } };
    if (/order_SHORT1234567\/payments/.test(url)) return { code: 200, body: { items: [{ id: "pay_SHORT1234567", status: "captured", order_id: "order_SHORT1234567", amount: 100 }] } };
    return { code: 404, body: {} };
  };
  g.post({ action: "order", registrationId: b.registrationId, token: b.token });
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_LATE12345678");
  assert.equal(row(g, 1)["Status"], "Pending payment");
});

/* ---------- manual UPI ---------- */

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

test("onSheetEdit: marking a UPI row Verified emails the person and counts the seat", () => {
  const g = fresh();
  const r = reg(g).body;
  g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678901" });
  assert.equal(g.call({ action: "count" }).body.count, 0);
  const statusCol = g.ctx.COLUMNS.indexOf("Status") + 1;
  g.state.values[1][statusCol - 1] = "Verified";
  g.ctx.onSheetEdit({ value: "Verified", range: { getSheet: () => ({ getName: () => "Registrations" }), getColumn: () => statusCol, getRow: () => 2, getNumRows: () => 1, getNumColumns: () => 1 } });
  assert.equal(g.state.mails.length, 1);
  assert.equal(g.call({ action: "count" }).body.count, 1);
});

/* ---------- lookup + privacy ---------- */

test("lookup: a registered person can check their status with email + last 4 digits", () => {
  const g = fresh();
  reg(g);
  assert.deepEqual(g.post({ action: "verify", email: "asha@college.edu", last4: "3210" }).body,
    { ok: true, registered: true, firstName: "Asha", status: "Pending payment" });
});

test("logs never contain names, emails, phones, tokens or transaction IDs", () => {
  const g = withRazorpay();
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  g.post({ action: "confirm", registrationId: r.registrationId, token: r.token, orderId: o.orderId,
    paymentId: "pay_ABC123456789", signature: sign(o.orderId, "pay_ABC123456789", KEYS.RZP_KEY_SECRET) });
  reg(g, { email: "b@x.edu", name: "Ravi Kumar" });
  const logs = g.state.logs.join("\n");
  for (const secret of ["Asha", "asha@", "9876543210", r.token, "Ravi", KEYS.RZP_KEY_SECRET]) {
    assert.ok(!logs.includes(secret), "log leaked " + secret);
  }
  assert.match(logs, /"evt":"register","result":"created"/);
  assert.match(logs, /"evt":"confirm","result":"paid"/);
});
