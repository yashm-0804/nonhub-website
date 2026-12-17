// Rate limits and flood protection: per-mailbox and global caps, junk-credential floods, busy locks.
// Moved here, unchanged, from the older per-round test files (see docs/runs/fix/structure-backend.md). Run: node --test
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGas } = require("../helpers/gas");
const { row, setup, MIN, SHEET, gas, fresh, reg, setCell, order, logs, withRz, verify, utr, junk, HOUR } = require("./fixtures");

test("verify: at most 5 attempts per email per hour, then rate limited even with the right digits", () => {
  const g = gas();
  for (let i = 0; i < 5; i++) g.post({ action: "verify", email: "asha@college.edu", last4: String(1000 + i) });
  const r = g.post({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.deepEqual(r.body, { ok: false, error: "rate_limited" });
  // another person is unaffected
  assert.equal(g.post({ action: "verify", email: "ravi@college.edu", last4: "6789" }).body.registered, true);
});

test("verify: the per-email limit clears after a full idle hour (rolling window)", () => {
  const g = gas();
  for (let i = 0; i < 6; i++) g.post({ action: "verify", email: "asha@college.edu", last4: "0000" });
  g.state.now += 2 * 60 * 60 * 1000; // the attempt window rolls fully past
  assert.equal(g.post({ action: "verify", email: "asha@college.edu", last4: "3210" }).body.registered, true);
});

test("verify: a burst across the clock-hour boundary cannot beat the per-email limit (B5/A4)", () => {
  const g = loadGas({ values: SHEET, now: Date.UTC(2027, 0, 10, 10, 59, 30) });
  g.ctx.CONFIG.STATUS_HEADER = "status";
  let allowed = 0;
  const tap = () => { if (!g.post({ action: "verify", email: "asha@college.edu", last4: "0000" }).body.error) allowed++; };
  for (let i = 0; i < 5; i++) tap();      // end of one clock hour
  g.state.now += 40 * 1000;               // cross into the next clock hour
  for (let i = 0; i < 5; i++) tap();
  assert.ok(allowed <= 6, "a plain fixed window would allow 10; got " + allowed);
});

test("verify: email case and spaces do not bypass the per-email limit", () => {
  const g = gas();
  const variants = ["asha@college.edu", "ASHA@college.edu", " Asha@College.edu", "asha@COLLEGE.EDU ", "aSha@college.edu"];
  variants.forEach((e) => g.post({ action: "verify", email: e, last4: "0000" }));
  assert.deepEqual(g.post({ action: "verify", email: "asha@college.edu", last4: "3210" }).body, { ok: false, error: "rate_limited" });
});

test("verify: global cap of 60 lookups per minute", () => {
  const g = gas();
  for (let i = 0; i < 60; i++) g.post({ action: "verify", email: "user" + i + "@x.edu", last4: "0000" });
  assert.deepEqual(g.post({ action: "verify", email: "asha@college.edu", last4: "3210" }).body, { ok: false, error: "rate_limited" });
  g.state.now += 2 * 60 * 1000; // the per-minute window rolls fully past
  assert.equal(g.post({ action: "verify", email: "asha@college.edu", last4: "3210" }).body.registered, true);
});

test("verify: rate-limited requests do not read the sheet", () => {
  const g = gas();
  for (let i = 0; i < 5; i++) g.post({ action: "verify", email: "asha@college.edu", last4: "0000" });
  const reads = g.state.sheetReads;
  g.post({ action: "verify", email: "asha@college.edu", last4: "0000" });
  assert.equal(g.state.sheetReads, reads);
});

test("verify: fails closed when the lock cannot be taken", () => {
  const g = gas({ lockOk: false });
  const r = g.post({ action: "verify", email: "asha@college.edu", last4: "3210" });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.registered, undefined);
});

test("verify: rate-limit cache keys never contain the raw email", () => {
  const g = gas();
  g.post({ action: "verify", email: "asha@college.edu", last4: "3210" });
  for (const k of g.state.cache.keys()) assert.doesNotMatch(k, /asha|college/i);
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

test("F17 verify: only wrong guesses use the per-email budget, so the owner's successes never lock them out", () => {
  const g = fresh();
  reg(g);
  for (let i = 0; i < 8; i++) assert.equal(verify(g, "asha@college.edu", "3210").body.registered, true);
  for (let i = 0; i < 5; i++) verify(g, "asha@college.edu", "000" + i);
  assert.deepEqual(verify(g, "asha@college.edu", "3210").body, { ok: false, error: "rate_limited" });
});

test("F17 verify: the budget is per mailbox, so +tag / dot variants share it", () => {
  const g = fresh();
  reg(g, { email: "asha.rao@gmail.com" });
  ["a.sharao@gmail.com", "asharao+1@gmail.com", "ASHARAO+2@gmail.com", "asha.rao+3@gmail.com", "asharao+4@gmail.com"].forEach((e, i) => verify(g, e, "000" + i));
  assert.deepEqual(verify(g, "asha.rao@gmail.com", "3210").body, { ok: false, error: "rate_limited" });
});

test("F3 register: the per-email budget is per mailbox: +tag variants cannot multiply it", () => {
  const g = fresh();
  g.ctx.CONFIG.REGISTER_MAX_PER_EMAIL_PER_HOUR = 2;
  assert.equal(reg(g, { email: "m@x.edu" }).body.ok, true);
  g.state.now += 16 * MIN;                                     // a second tokenless write (R4: a separate flagged row)
  assert.equal(reg(g, { email: "m+1@x.edu" }).body.ok, true);
  g.state.now += 16 * MIN;
  assert.deepEqual(reg(g, { email: "M+2@x.edu" }).body, { ok: false, error: "rate_limited" });
});

// R4: probes (invalid input, duplicates of a PAID email) still cost the victim nothing. A tokenless request that really writes a
// row spends the mailbox budget (5 an hour), so a person hammering one address can use it up: the cost is visible (separate flagged
// rows, the digest) and bounded to one hour at a time; pending_exists, which used to lock the real owner out for good, is gone.
test("F3 register: probing a victim's email cannot use up the victim's budget (only real writes count); the real person still registers", () => {
  const g = fresh();
  assert.equal(reg(g, { email: "victim@college.edu", name: "Mallory Dee" }).body.ok, true);   // attacker's one write
  for (let i = 0; i < 10; i++) assert.equal(reg(g, { email: "victim@college.edu", phone: "123" }).body.error, "invalid");
  const real = reg(g, { email: "victim@college.edu" }).body;
  assert.equal(real.ok, true, "the real person is not locked out");
  assert.equal(row(g, 0)["Full name"], "Mallory Dee", "the first row is untouched");
  assert.equal(row(g, 1)["Full name"], "Asha Rao");
  assert.match(row(g, 1)["Notes"], /^Same email as NH-/);
});

test("F3 register: sustained tokenless writes to one mailbox are capped at 5 an hour (rate_limited, never pending_exists), then clear", () => {
  const g = fresh();
  const out = [];
  for (let i = 0; i < 7; i++) out.push(reg(g, { email: "victim@college.edu", name: "Person " + String.fromCharCode(65 + i) + "x" }).body);
  assert.deepEqual(out.map((o) => o.ok), [true, true, true, true, true, false, false]);
  assert.deepEqual(out[5], { ok: false, error: "rate_limited" });
  assert.equal(g.state.values.length, 6, "five rows, not seven");
  g.state.now += 2 * HOUR;
  assert.equal(reg(g, { email: "victim@college.edu" }).body.ok, true);
});

test("F3 register: the owner editing their own pending row (with its token) is never throttled per email", () => {
  const g = fresh();
  g.ctx.CONFIG.REGISTER_MAX_PER_EMAIL_PER_HOUR = 1;
  let r = reg(g).body;
  for (let i = 0; i < 4; i++) {
    r = reg(g, { token: r.token, college: "College " + i }).body;
    assert.equal(r.ok, true);
  }
  assert.equal(row(g, 0)["College"], "College 3");
});

test("F3 register: the global cap is 60 a minute (what the sheet handles, see load.md), then 'rate_limited'", () => {
  const g = fresh();
  assert.equal(g.ctx.CONFIG.REGISTER_MAX_PER_MINUTE, 60);
  assert.equal(g.ctx.CONFIG.REGISTER_MAX_PER_EMAIL_PER_HOUR, 5);
  let ok = 0;
  for (let i = 0; i < 60; i++) if (reg(g, { email: "u" + i + "@x.edu" }).body.ok) ok++;
  assert.equal(ok, 60);
  assert.deepEqual(reg(g, { email: "u60@x.edu" }).body, { ok: false, error: "rate_limited" });
  g.state.now += 2 * MIN;
  assert.equal(reg(g, { email: "u61@x.edu" }).body.ok, true);
});

// (the global 60-a-minute failure guard now applies only when the known-ID set is too big to cache: see hardening-r3.test.js, R3-1)
test("F3 authed: a person with real credentials still gets through during a junk flood", () => {
  const g = fresh();
  const r = reg(g).body;
  for (let i = 0; i < 70; i++) g.post({ action: "utr", registrationId: "NH-ZZZZZ" + (i % 9 + 2), token: "b".repeat(64), utr: "412345678901" });
  const reads = g.state.sheetReads;
  const u = utr(g, r).body;
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.ok(g.state.sheetReads - reads <= 2, "the credentials were checked without an extra sheet read");
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: "c".repeat(64), utr: "412345678902" }).body.error, "not_found");
});

test("F3 authed: a rotated token kills the old one immediately (cached credentials stay in step)", () => {
  const g = fresh();
  const r1 = reg(g).body;
  assert.equal(utr(g, r1, "412345678900").body.error === undefined, true);   // caches r1's credentials (row becomes Payment submitted)
  setCell(g, 0, "Status", "Pending payment");                                 // owner resets it; the person re-registers with the token
  const r2 = reg(g, { token: r1.token }).body;
  assert.equal(r2.ok, true);
  assert.notEqual(r2.token, r1.token);
  assert.equal(utr(g, r1).body.error, "not_found");
  assert.equal(utr(g, r2).body.ok, true);
});

test("F3 authed: a wrong token for a real registration is refused even when its credentials are cached", () => {
  const g = fresh();
  const r = reg(g).body;
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId, token: "d".repeat(64), utr: "412345678901" }).body.error, "not_found");
  assert.equal(g.post({ action: "utr", registrationId: r.registrationId.toLowerCase(), token: r.token, utr: "412345678901" }).body.ok, true);
});

test("F3 authed: with a cold cache (evicted) credentials are still checked against the sheet", () => {
  const g = fresh();
  const r = reg(g).body;
  g.state.cache.clear();
  assert.equal(utr(g, r).body.ok, true);
});

test("F3 order: at most ORDER_CREATE_MAX_PER_HOUR Razorpay orders are created an hour; reused orders do not count", () => {
  const { g, rz } = withRz();
  assert.equal(g.ctx.CONFIG.ORDER_CREATE_MAX_PER_HOUR, 300);
  g.ctx.CONFIG.ORDER_CREATE_MAX_PER_HOUR = 3;
  const people = [0, 1, 2, 3].map((i) => reg(g, { email: "p" + i + "@x.edu" }).body);
  const go = (r) => g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  for (let i = 0; i < 3; i++) assert.equal(go(people[i]).ok, true);
  assert.equal(go(people[0]).ok, true, "reuse is free");
  assert.equal(go(people[0]).ok, true);
  assert.deepEqual(go(people[3]), { ok: false, error: "rate_limited" });
  assert.equal(rz.creates, 3);
  assert.equal(row(g, 3)["Razorpay order ID"], "");
  g.state.now += 2 * HOUR;
  assert.equal(go(people[3]).ok, true);
  assert.equal(rz.creates, 4);
});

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
