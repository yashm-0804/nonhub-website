// The public read side: the seat counter (GET ?action=count) and the registration lookup (POST verify).
// Moved here, unchanged, from the older per-round test files (see docs/runs/fix/structure-backend.md). Run: node --test
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGas } = require("../helpers/gas");
const { makeRazorpay } = require("../helpers/razorpay");
const { setup, gas, NOT_FOUND, KEYS, fresh, reg, setCell, verify, addRow } = require("./fixtures");

test("count: returns only confirmed seats (Paid or Verified), as JSON (R2: spam and unpaid rows don't inflate it)", () => {
  const g = gas();
  const r = g.call({ action: "count" });
  assert.deepEqual([r.body.ok, r.body.count], [true, 1]);   // r2: the body also carries payments{} and version (see hardening-r2b)
  assert.equal(r.mime, "JSON");
});

test("count: a sheet without a status column counts every filled row", () => {
  const g = loadGas({ values: [["Timestamp", "Email"], ["x", "a@b.ed"], ["y", "c@d.ed"], ["", ""]] });
  const b = g.call({ action: "count" }).body;
  assert.deepEqual([b.ok, b.count], [true, 2]);
});

test("verify: email + correct last 4 phone digits returns name and status", () => {
  const r = gas().post({ action: "verify", email: " ASHA@college.edu ", last4: "3210" });
  assert.deepEqual(r.body, { ok: true, registered: true, firstName: "Asha", status: "Verified" });
});

test("verify: email alone is rejected and reads nothing from the sheet", () => {
  const g = gas();
  const r = g.post({ action: "verify", email: "asha@college.edu" });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.registered, undefined);
  assert.equal(r.body.firstName, undefined);
  assert.equal(g.state.sheetReads, 0);
});

test("verify: last4 must be exactly four digits", () => {
  for (const bad of ["321", "32100", "abcd", "32 1", ""]) {
    const r = gas().post({ action: "verify", email: "asha@college.edu", last4: bad });
    assert.equal(r.body.ok, false, "accepted last4=" + JSON.stringify(bad));
  }
});

test("verify: wrong digits for a registered email look exactly like an unknown email", () => {
  const wrong = gas().post({ action: "verify", email: "asha@college.edu", last4: "0000" }).body;
  const unknown = gas().post({ action: "verify", email: "nobody@college.edu", last4: "0000" }).body;
  assert.deepEqual(wrong, NOT_FOUND);
  assert.deepEqual(unknown, NOT_FOUND);
});

test("verify: any of a person's submissions can match (re-submission with a new phone)", () => {
  assert.equal(gas().post({ action: "verify", email: "ravi@college.edu", last4: "6789" }).body.registered, true);
  assert.equal(gas().post({ action: "verify", email: "ravi@college.edu", last4: "1111" }).body.registered, true);
});

test("verify: fails closed when the sheet has no phone column", () => {
  const g = loadGas({ values: [["Timestamp", "Email Address", "Full Name"], ["x", "asha@college.edu", "Asha"]] });
  const r = g.post({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.registered, undefined);
});

test("verify: error messages do not reveal sheet layout", () => {
  const g = loadGas({ values: [["Timestamp"], ["x"]] });
  const r = g.post({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.equal(r.body.ok, false);
  assert.doesNotMatch(r.body.error, /column|header|sheet/i);
});

test("verify: ENABLE_VERIFY=false disables lookups on the server", () => {
  const g = gas();
  g.ctx.CONFIG.ENABLE_VERIFY = false;
  const r = g.post({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.registered, undefined);
  assert.equal(g.state.sheetReads, 0);
});

test("verify: each lookup is logged with its outcome, and never with the email or digits", () => {
  const g = gas();
  g.post({ action: "verify", email: "asha@college.edu", last4: "3210" });
  g.post({ action: "verify", email: "asha@college.edu", last4: "0000" });
  const joined = g.state.logs.join("\n");
  assert.match(joined, /"evt":"verify"/);
  assert.match(joined, /"result":"found"/);
  assert.match(joined, /"result":"not_found"/);
  assert.doesNotMatch(joined, /asha|college|3210|Asha/i);
});

test("verify: a phone shown in scientific notation never produces a false match", () => {
  const g = loadGas({ values: [
    ["Timestamp", "Email Address", "Full Name", "Phone Number"],
    ["1/1", "neha@college.edu", "Neha", "9.12346E+09"] // Sheets numeric display of 9123456789
  ] });
  // the digits of the mangled string are 91234609 → "4609"; an attacker guessing that must NOT match
  assert.equal(g.post({ action: "verify", email: "neha@college.edu", last4: "4609" }).body.registered, false);
  // the real owner's true last 4 also cannot match corrupted data — but it fails closed, not open
  assert.equal(g.post({ action: "verify", email: "neha@college.edu", last4: "6789" }).body.registered, false);
});

test("verify: a mis-formatted phone is logged so the owner notices", () => {
  const g = loadGas({ values: [
    ["Timestamp", "Email Address", "Full Name", "Phone Number"],
    ["1/1", "neha@college.edu", "Neha", "9.12346E+09"]
  ] });
  g.post({ action: "verify", email: "neha@college.edu", last4: "4609" });
  assert.match(g.state.logs.join("\n"), /"result":"phone_misformatted"/);
});

test("verify: ordinary phone formats still match (spaces, +, country code, dashes)", () => {
  const g = loadGas({ values: [
    ["Timestamp", "Email Address", "Full Name", "Phone Number"],
    ["1/1", "a@b.ed", "A", "+91 98765 43210"],
    ["1/2", "c@d.ed", "C", "(555) 123-4567"]
  ] });
  assert.equal(g.post({ action: "verify", email: "a@b.ed", last4: "3210" }).body.registered, true);
  assert.equal(g.post({ action: "verify", email: "c@d.ed", last4: "4567" }).body.registered, true);
});

test("verify: a phone with fewer than 4 digits does not throw or match", () => {
  const g = loadGas({ values: [
    ["Timestamp", "Email Address", "Full Name", "Phone Number"],
    ["1/1", "a@b.ed", "A", "12"]
  ] });
  assert.equal(g.post({ action: "verify", email: "a@b.ed", last4: "0012" }).body.registered, false);
});

test("lookup: a registered person can check their status with email + last 4 digits", () => {
  const g = fresh();
  reg(g);
  assert.deepEqual(g.post({ action: "verify", email: "asha@college.edu", last4: "3210" }).body,
    { ok: true, registered: true, firstName: "Asha", status: "Pending payment" });
});

test("F12 count: reports which payment methods the server really has, and the version", () => {
  const off = fresh();
  const a = off.call({ action: "count" }).body;
  assert.equal(a.ok, true);
  assert.deepEqual(a.payments, { razorpay: false, upi: true });
  assert.match(a.version, /^\d{4}-\d{2}-\d{2}\.r\d/);
  assert.equal(a.version, off.ctx.VERSION);
  const on = fresh({ props: KEYS });
  assert.deepEqual(on.call({ action: "count" }).body.payments, { razorpay: true, upi: true });
  on.ctx.CONFIG.ENABLE_UPI = false;
  assert.deepEqual(on.call({ action: "count" }).body.payments, { razorpay: true, upi: false });
});

test("F12 count: the flags are not served from the 30 s count cache (a key added later shows at once)", () => {
  const g = fresh();
  g.call({ action: "count" });
  g.state.props.RZP_KEY_ID = KEYS.RZP_KEY_ID; g.state.props.RZP_KEY_SECRET = KEYS.RZP_KEY_SECRET;
  assert.equal(g.call({ action: "count" }).body.payments.razorpay, true);
});

test("F17 verify over POST returns the same body the GET used to", () => {
  const g = fresh();
  reg(g);
  assert.deepEqual(verify(g, "asha@college.edu", "3210").body, { ok: true, registered: true, firstName: "Asha", status: "Pending payment" });
  assert.deepEqual(verify(g, "nobody@college.edu", "3210").body, { ok: true, registered: false });
  assert.equal(verify(g, "asha@college.edu", "12").body.error, "Invalid input");
});

test("F17 verify: non-string email / last4 are 'Invalid input', not an error", () => {
  const g = fresh();
  for (const bad of [{ email: { toString: 1 }, last4: "3210" }, { email: "asha@college.edu", last4: 3210 }, { email: ["asha@college.edu"], last4: "3210" }, { email: null, last4: null }]) {
    const r = g.post(Object.assign({ action: "verify" }, bad)).body;
    assert.deepEqual(r, { ok: false, error: "Invalid input" });
  }
});

test("F17 verify: matches the person through the normalised email (case, +tag, gmail dots)", () => {
  const g = fresh();
  reg(g, { email: "asha.rao@gmail.com" });
  for (const e of ["ASHA.RAO@gmail.com", "asharao@gmail.com", "a.s.h.a.r.a.o+x@googlemail.com", " asha.rao+event@gmail.com "]) {
    assert.equal(verify(g, e, "3210").body.registered, true, e);
  }
  assert.equal(verify(g, "someone.else@gmail.com", "3210").body.registered, false);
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
