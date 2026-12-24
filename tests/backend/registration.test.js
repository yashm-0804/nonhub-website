// Registration (register): validation, normalisation, duplicates and flagged same-email rows, token ownership, seat limit, legacy rows.
// Moved here, unchanged, from the older per-round test files (see docs/runs/fix/structure-backend.md). Run: node --test
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { FEE, FEE_PAISE, row, raw, setup, MIN, fresh, reg, setCell, IST, order, withRz, utr, HOUR } = require("./fixtures");

test("register: a valid person gets an ID, a one-time token, and a 'Pending payment' row", () => {
  const g = fresh();
  const r = reg(g).body;
  assert.equal(r.ok, true);
  assert.match(r.registrationId, /^NH-[A-Z0-9]{6}$/);
  assert.match(r.token, /^[a-f0-9]{64}$/);
  assert.equal(r.amount, FEE);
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
  assert.equal(x["Amount (INR)"], String(FEE));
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
  assert.deepEqual(JSON.parse(JSON.stringify(g.ctx.COLUMNS.slice(0, 13))), ["Registration ID", "Created at", "Status", "Full name", "Email",
    "WhatsApp phone", "College", "Degree", "Year of study", "Track", "Partner", "Expects guidance on", "Agreed to terms"]);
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

// R4 (SEC-R3-1): nobody proves they own an e-mail address, so a caller without the row's token never changes, takes over or is
// blocked by someone else's row. They get a NEW row, flagged "Same email as NH-xxxxxx" for the owner. pending_exists is no longer sent.
test("F2 register: someone who only knows the email cannot overwrite a recent pending row: they get a separate flagged row", () => {
  const { g } = setup();
  const r = reg(g).body;
  g.state.now += 2 * MIN;
  const before = JSON.stringify(g.state.values.slice(0, 2));
  const x = reg(g, { name: "Mallory Evil", college: "Attacker U", phone: "9000000000" }).body;
  assert.equal(x.ok, true);
  assert.notEqual(x.registrationId, r.registrationId);
  assert.equal(JSON.stringify(g.state.values.slice(0, 2)), before, "the first row is byte-identical");
  assert.equal(g.state.values.length, 3);
  assert.equal(row(g, 1)["Notes"], "Same email as " + r.registrationId + " — check before verifying");
  assert.equal(row(g, 1)["Status"], "Pending payment");
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678901" }).body.ok, true, "owner's token still works");
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: x.token, utr: "412345678902" }).body.error, "not_found", "the other token opens nothing here");
});

test("F2 register: a wrong (well-formed) token is the same as no token", () => {
  const { g } = setup();
  const r = reg(g).body;
  const x = reg(g, { token: "f".repeat(64), college: "Evil U" }).body;
  assert.equal(x.ok, true);
  assert.notEqual(x.registrationId, r.registrationId);
  assert.equal(row(g, 0)["College"], "COEP Technological University");
  assert.match(row(g, 1)["Notes"], /^Same email as NH-/);
});

test("F2 register: a malformed token field is ignored, not an error", () => {
  const { g } = setup();
  reg(g);
  const x = reg(g, { token: "not-a-token" }).body;
  assert.equal(x.ok, true);
  assert.equal(g.state.values.length, 3);
});

test("F2 register: an old row is never reused or rewritten, however long it has been idle (R3 abandoned-row takeover is gone)", () => {
  const { g } = setup();
  const r = reg(g).body;
  g.state.now += 16 * MIN;
  const before = JSON.stringify(g.state.values.slice(0, 2));
  const r2 = reg(g, { college: "IIT Bombay" }).body;
  assert.equal(r2.ok, true);
  assert.notEqual(r2.registrationId, r.registrationId);
  assert.equal(JSON.stringify(g.state.values.slice(0, 2)), before);
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678901" }).body.ok, true, "the first token still works");
  assert.equal(g.ctx.reusable_, undefined, "the takeover helper is gone");
});

test("F2 register: an old row whose order was PAID stays untouched and unpolled by register (no Razorpay call on this path)", () => {
  const { g, rz } = setup();
  const r = reg(g).body;
  const a = order(g, r).body;
  rz.capture(a.orderId, "pay_PAIDLATE1234");
  g.state.now += 30 * MIN;
  const getsBefore = rz.gets.length;
  const x = reg(g, { name: "Mallory Evil" }).body;
  assert.equal(x.ok, true, "a new flagged row; reconcile (or the payer's confirm) marks the paid one");
  assert.equal(rz.gets.length, getsBefore, "register makes no Razorpay call");
  assert.equal(row(g, 0)["Status"], "Pending payment");
  assert.equal(row(g, 0)["Full name"], "Asha Rao", "details untouched");
  g.ctx.reconcilePayments();
  assert.equal(row(g, 0)["Status"], "Paid");
  assert.equal(row(g, 0)["Razorpay payment ID"], "pay_PAIDLATE1234");
  assert.equal(g.state.mails.length, 1);
  assert.equal(reg(g, { name: "Third Try", email: "ASHA@college.edu" }).body.error, "already_registered", "once paid, the email is taken");
});

test("F2 register: a confirmed email is still refused as already_registered (unchanged)", () => {
  const { g } = setup();
  reg(g);
  setCell(g, 0, "Status", "Verified");
  assert.deepEqual(reg(g, { token: "f".repeat(64) }).body, { ok: false, error: "already_registered" });
});

test("F3 register: the duplicate check sees through case, +tag and gmail dots", () => {
  const g = fresh();
  const a = reg(g, { email: "asha.rao@gmail.com" }).body;
  setCell(g, 0, "Status", "Paid");
  for (const e of ["asharao@gmail.com", "ASHA.RAO+extra@gmail.com", "a.s.h.a.r.a.o@googlemail.com"]) {
    assert.deepEqual(reg(g, { email: e }).body, { ok: false, error: "already_registered" }, e);
  }
  assert.equal(g.state.values.length, 2);
  assert.ok(a.ok);
  // a +tag is not stripped away to nothing, and non-gmail dots still matter
  assert.equal(reg(g, { email: "asha.rao@college.edu" }).body.ok, true);
});

test("F19 name: curly apostrophe and Indic / combining marks are accepted; digits and symbols are not", () => {
  const g = fresh();
  for (const [i, name] of ["D’Souza", "राहुल शर्मा", "தமிழ் செல்வி", "José Muñoz", "Zoë Ko", "O'Neil-Smith Jr."].entries()) {
    const r = reg(g, { name, email: "n" + i + "@x.edu" }).body;
    assert.equal(r.ok, true, name + " " + JSON.stringify(r));
    assert.equal(row(g, i)["Full name"], name);
  }
  for (const [i, name] of ["R2D2 Bot", "<b>x</b>", "A", "́abc", "Asha_Rao"].entries()) {
    assert.equal(reg(g, { name, email: "bad" + i + "@x.edu" }).body.fields.name, "Enter your full name.", name);
  }
});

test("TS-6 email: commas, semicolons, spaces, quotes and angle brackets are refused", () => {
  const g = fresh();
  for (const e of ["a,b@evil.com", "a@evil.com,b@evil.com", "a;b@evil.com", "a b@evil.com", "\"a\"@evil.com", "<a>@evil.com", "a@evil.com>", "a@evil,com", "Name <a@evil.com>"]) {
    const r = reg(g, { email: e }).body;
    assert.equal(r.error, "invalid", e);
    assert.ok(r.fields.email, e);
  }
  assert.equal(g.state.values.length, 1);
  for (const e of ["a.b+c@college.edu", "o'neil@college.ac.in", "x_y-z@sub.domain.co"]) assert.equal(reg(g, { email: e }).body.ok, true, e);
});

// R4: the abandoned-row takeover (and its Razorpay check) is gone, so none of these states matters to register any more:
// the tokenless caller always gets a new flagged row, the old row is never touched, and register makes no Razorpay call.
for (const [label, prep] of [
  ["keys removed (UPI only), idle 10 days", (g) => { g.state.props = {}; g.state.now += 10 * 24 * HOUR; g.state.cache.clear(); }],
  ["keys removed, row recent", (g) => { g.state.props = {}; g.state.now += 5 * MIN; }],
  ["stored order unknown to Razorpay (test -> live key swap), idle 30 min", (g, rz) => { rz.orders.clear(); g.state.now += 30 * MIN; }],
  ["Razorpay answering HTTP 500 for the stored order, idle 30 min", (g, rz, o) => { rz.failGet.add(o.orderId); g.state.now += 30 * MIN; }],
  ["Razorpay timing out for the stored order, idle 30 min", (g, rz, o) => { rz.throwOn.add(o.orderId); g.state.now += 30 * MIN; }]
]) {
  test("CR-3 register: " + label + ": a tokenless caller gets a new flagged row; the old row and its order ID are untouched", () => {
    const { g, rz } = withRz();
    const r = reg(g).body;
    const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
    prep(g, rz, o);
    const before = JSON.stringify(g.state.values.slice(0, 2));
    const getsBefore = rz.gets.length;
    const x = reg(g, { college: "New College" }).body;
    assert.equal(x.ok, true);
    assert.notEqual(x.registrationId, r.registrationId);
    assert.equal(JSON.stringify(g.state.values.slice(0, 2)), before);
    assert.equal(rz.gets.length, getsBefore, "no Razorpay call from register");
    assert.equal(row(g, 1)["College"], "New College");
    assert.equal(row(g, 1)["Razorpay order ID"], "");
    assert.equal(row(g, 1)["Notes"], "Same email as " + r.registrationId + " — check before verifying");
  });
}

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

test("register: the reply never says whether the email already has a registration (no sameEmail oracle, r5 review CR-1)", () => {
  const { g } = setup();
  const first = reg(g).body;
  const second = reg(g).body;
  assert.equal(second.ok, true);
  assert.deepEqual(Object.keys(first).sort(), Object.keys(second).sort(), "same reply shape for a first and a repeat email");
  assert.equal("sameEmail" in second, false);
});

/* ---------- optional "What do you expect to be guided on by the mentor?" ---------- */

test("expect: the optional answer is stored in 'Expects guidance on'; leaving it out is fine", () => {
  const g = fresh();
  assert.equal(reg(g, { expect: "  How to prepare for SDE interviews\nand build projects  " }).body.ok, true);
  assert.equal(row(g, 0)["Expects guidance on"], "How to prepare for SDE interviews and build projects");
  assert.equal(reg(g, { email: "b@x.edu", phone: "9876543211" }).body.ok, true);
  assert.equal(row(g, 1)["Expects guidance on"], "");
});

test("expect: never an error; non-text is not recorded, long text is cut to 500, a formula is stored as text", () => {
  const g = fresh();
  assert.equal(reg(g, { expect: 42 }).body.ok, true);
  assert.equal(row(g, 0)["Expects guidance on"], "");
  assert.equal(reg(g, { email: "b@x.edu", phone: "9876543211", expect: "x".repeat(900) }).body.ok, true);
  assert.equal(row(g, 1)["Expects guidance on"].length, 500);
  assert.equal(reg(g, { email: "c@x.edu", phone: "9876543212", expect: "=HYPERLINK(\"http://evil\")" }).body.ok, true);
  const raw = g.state.values[3][g.ctx.COLUMNS.indexOf("Expects guidance on")];
  assert.equal(raw.charAt(0), "'", "stored with a leading apostrophe so Sheets never runs it");
});

test("expect: the owner's edit (Edit my details) updates the answer on the same row", () => {
  const g = fresh();
  const r = reg(g, { expect: "first" }).body;
  assert.equal(reg(g, { expect: "second", token: r.token }).body.registrationId, r.registrationId);
  assert.equal(g.state.values.length, 2);
  assert.equal(row(g, 0)["Expects guidance on"], "second");
});
