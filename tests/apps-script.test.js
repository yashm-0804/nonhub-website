// Security tests for apps-script/Code.gs (finding A1, B1, B4 in SECURITY_AUDIT.md).
// Run: node --test tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGas } = require("./helpers/gas");

const SHEET = [
  ["Timestamp", "Email Address", "Full Name", "Phone Number", "College name", "Payment Status"],
  ["1/1/2027", "asha@college.edu", "Asha Rao", "+91 98765 43210", "IIT", "Verified"],
  ["1/2/2027", "ravi@college.edu", "Ravi Kumar", "9123456789", "NIT", "Pending"],
  ["1/3/2027", "Ravi@College.edu", "Ravi Kumar", "9000001111", "NIT", "Pending"] // re-submitted with a new number
];

function gas(extra) {
  const g = loadGas(Object.assign({ values: SHEET }, extra));
  g.ctx.CONFIG.STATUS_HEADER = "status";
  return g;
}

const NOT_FOUND = { ok: true, registered: false };

/* ---------- regression: existing behaviour that must keep working ---------- */

test("count: still returns the number of responses, as JSON", () => {
  const g = gas();
  const r = g.call({ action: "count" });
  assert.deepEqual(r.body, { ok: true, count: 3 });
  assert.equal(r.mime, "JSON");
});

test("count: unknown actions still fall back to count", () => {
  assert.deepEqual(gas().call({ action: "nope" }).body, { ok: true, count: 3 });
});

/* ---------- A1: second factor ---------- */

test("verify: email + correct last 4 phone digits returns name and status", () => {
  const r = gas().call({ action: "verify", email: " ASHA@college.edu ", last4: "3210" });
  assert.deepEqual(r.body, { ok: true, registered: true, firstName: "Asha", status: "Verified" });
});

test("verify: email alone is rejected and reads nothing from the sheet", () => {
  const g = gas();
  const r = g.call({ action: "verify", email: "asha@college.edu" });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.registered, undefined);
  assert.equal(r.body.firstName, undefined);
  assert.equal(g.state.sheetReads, 0);
});

test("verify: last4 must be exactly four digits", () => {
  for (const bad of ["321", "32100", "abcd", "32 1", ""]) {
    const r = gas().call({ action: "verify", email: "asha@college.edu", last4: bad });
    assert.equal(r.body.ok, false, "accepted last4=" + JSON.stringify(bad));
  }
});

test("verify: wrong digits for a registered email look exactly like an unknown email", () => {
  const wrong = gas().call({ action: "verify", email: "asha@college.edu", last4: "0000" }).body;
  const unknown = gas().call({ action: "verify", email: "nobody@college.edu", last4: "0000" }).body;
  assert.deepEqual(wrong, NOT_FOUND);
  assert.deepEqual(unknown, NOT_FOUND);
});

test("verify: any of a person's submissions can match (re-submission with a new phone)", () => {
  assert.equal(gas().call({ action: "verify", email: "ravi@college.edu", last4: "6789" }).body.registered, true);
  assert.equal(gas().call({ action: "verify", email: "ravi@college.edu", last4: "1111" }).body.registered, true);
});

test("verify: fails closed when the sheet has no phone column", () => {
  const g = loadGas({ values: [["Timestamp", "Email Address", "Full Name"], ["x", "asha@college.edu", "Asha"]] });
  const r = g.call({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.registered, undefined);
});

test("verify: error messages do not reveal sheet layout", () => {
  const g = loadGas({ values: [["Timestamp"], ["x"]] });
  const r = g.call({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.equal(r.body.ok, false);
  assert.doesNotMatch(r.body.error, /column|header|sheet/i);
});

/* ---------- A1: server-side off switch ---------- */

test("verify: ENABLE_VERIFY=false disables lookups on the server", () => {
  const g = gas();
  g.ctx.CONFIG.ENABLE_VERIFY = false;
  const r = g.call({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.registered, undefined);
  assert.equal(g.state.sheetReads, 0);
});

/* ---------- B1: throttling ---------- */

test("verify: at most 5 attempts per email per hour, then rate limited even with the right digits", () => {
  const g = gas();
  for (let i = 0; i < 5; i++) g.call({ action: "verify", email: "asha@college.edu", last4: String(1000 + i) });
  const r = g.call({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.deepEqual(r.body, { ok: false, error: "rate_limited" });
  // another person is unaffected
  assert.equal(g.call({ action: "verify", email: "ravi@college.edu", last4: "6789" }).body.registered, true);
});

test("verify: the per-email limit resets in the next hour", () => {
  const g = gas();
  for (let i = 0; i < 6; i++) g.call({ action: "verify", email: "asha@college.edu", last4: "0000" });
  g.state.now += 60 * 60 * 1000;
  assert.equal(g.call({ action: "verify", email: "asha@college.edu", last4: "3210" }).body.registered, true);
});

test("verify: email case and spaces do not bypass the per-email limit", () => {
  const g = gas();
  const variants = ["asha@college.edu", "ASHA@college.edu", " Asha@College.edu", "asha@COLLEGE.EDU ", "aSha@college.edu"];
  variants.forEach((e) => g.call({ action: "verify", email: e, last4: "0000" }));
  assert.deepEqual(g.call({ action: "verify", email: "asha@college.edu", last4: "3210" }).body, { ok: false, error: "rate_limited" });
});

test("verify: global cap of 60 lookups per minute", () => {
  const g = gas();
  for (let i = 0; i < 60; i++) g.call({ action: "verify", email: "user" + i + "@x.edu", last4: "0000" });
  assert.deepEqual(g.call({ action: "verify", email: "asha@college.edu", last4: "3210" }).body, { ok: false, error: "rate_limited" });
  g.state.now += 60 * 1000;
  assert.equal(g.call({ action: "verify", email: "asha@college.edu", last4: "3210" }).body.registered, true);
});

test("verify: rate-limited requests do not read the sheet", () => {
  const g = gas();
  for (let i = 0; i < 5; i++) g.call({ action: "verify", email: "asha@college.edu", last4: "0000" });
  const reads = g.state.sheetReads;
  g.call({ action: "verify", email: "asha@college.edu", last4: "0000" });
  assert.equal(g.state.sheetReads, reads);
});

test("verify: fails closed when the lock cannot be taken", () => {
  const g = gas({ lockOk: false });
  const r = g.call({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.registered, undefined);
});

test("verify: rate-limit cache keys never contain the raw email", () => {
  const g = gas();
  g.call({ action: "verify", email: "asha@college.edu", last4: "3210" });
  for (const k of g.state.cache.keys()) assert.doesNotMatch(k, /asha|college/i);
});

/* ---------- B1: abuse logging without PII ---------- */

test("verify: each lookup is logged with its outcome, and never with the email or digits", () => {
  const g = gas();
  g.call({ action: "verify", email: "asha@college.edu", last4: "3210" });
  g.call({ action: "verify", email: "asha@college.edu", last4: "0000" });
  const joined = g.state.logs.join("\n");
  assert.match(joined, /"evt":"verify"/);
  assert.match(joined, /"result":"found"/);
  assert.match(joined, /"result":"not_found"/);
  assert.doesNotMatch(joined, /asha|college|3210|Asha/i);
});

/* ---------- B4: least privilege ---------- */

test("Code.gs declares @OnlyCurrentDoc so it can only open its own spreadsheet", () => {
  assert.match(gas().source, /@OnlyCurrentDoc/);
});
