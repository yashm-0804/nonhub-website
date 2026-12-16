// Round-2 part B (REVIEW.md F3, F7, F8, F12, F17, F19, F23/TS-6/TS-7). Written test-first: each failed on the part-A code.
// Run: node --test tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { loadGas } = require("./helpers/gas");
const { makeRazorpay } = require("./helpers/razorpay");

const KEYS = { RZP_KEY_ID: "rzp_test_ABCDEF123456", RZP_KEY_SECRET: "test_secret_value_123" };
const MIN = 60 * 1000, HOUR = 60 * MIN;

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
const verify = (g, email, last4) => g.post({ action: "verify", email, last4 });
const sign = (orderId, payId) => crypto.createHmac("sha256", KEYS.RZP_KEY_SECRET).update(orderId + "|" + payId).digest("hex");
const utr = (g, r, u) => g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: u || "412345678901" });
const editEvent = (g, firstRow, numRows) => ({
  range: {
    getSheet: () => ({ getName: () => "Registrations" }),
    getColumn: () => COLS(g).indexOf("Status") + 1, getRow: () => firstRow,
    getNumRows: () => numRows, getNumColumns: () => 1
  }
});
const logs = (g) => g.state.logs.join("\n");

/* ===================== F12 + VERSION: count flags ===================== */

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

/* ===================== F17: lookup moves to POST ===================== */

test("F17 verify over GET reveals nothing and reads nothing", () => {
  const g = fresh();
  const r = reg(g).body;
  assert.ok(r.ok);
  const reads = g.state.sheetReads;
  const got = g.call({ action: "verify", email: "asha@college.edu", last4: "3210" }).body;
  assert.deepEqual(got, { ok: false, error: "invalid" });
  assert.equal(g.state.sheetReads, reads);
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

/* ===================== F3: rate limits ===================== */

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

/* ===================== F7: setupSheet migrates by header name ===================== */

const LAYOUT_1215 = ["Registration ID", "Created at", "Status", "Full name", "Email", "WhatsApp phone", "City",
  "College", "Degree", "Branch", "Year of study", "Track", "Stage", "LinkedIn", "GitHub / portfolio",
  "Heard about us", "Agreed to terms", "Updates opt-in",
  "Payment method", "Amount (INR)", "Razorpay order ID", "Razorpay payment ID", "UPI transaction ID (UTR)",
  "Paid at", "Token hash", "Notes"];
function fromObjects(headers, objs) { return [headers.slice()].concat(objs.map((o) => headers.map((h) => (o[h] == null ? "" : o[h])))); }
const OLD_ROWS = [
  { "Registration ID": "NH-AAAAAA", "Created at": "2026-12-14 10:00:00", Status: "Paid", "Full name": "Ravi Kumar", Email: "ravi@x.edu", "WhatsApp phone": "+91 9123456789",
    City: "Pune", College: "COEP", Degree: "BCA", Branch: "CS", "Year of study": "2nd year", Track: "Engineer", Stage: "Idea", LinkedIn: "in/ravi",
    "GitHub / portfolio": "gh/ravi", "Heard about us": "Friend", "Agreed to terms": "Yes", "Updates opt-in": "Yes",
    "Payment method": "Razorpay", "Amount (INR)": "499", "Razorpay order ID": "order_X1", "Razorpay payment ID": "pay_X1", "Paid at": "2026-12-14 10:05:00", "Token hash": "h1", Notes: "n1" },
  { "Registration ID": "NH-BBBBBB", "Created at": "2026-12-15 09:00:00", Status: "Pending payment", "Full name": "Sana Ali", Email: "sana@x.edu", "WhatsApp phone": "+91 9000000001",
    City: "Delhi", College: "DU", Degree: "B.Sc", Year: "", "Year of study": "1st year", Track: "Entrepreneur", "Agreed to terms": "Yes", "Amount (INR)": "499", "Token hash": "h2" },
  { "Registration ID": "NH-CCCCCC", "Created at": "2026-12-15 11:00:00", Status: "Verified", "Full name": "Om Jha", Email: "om@x.edu", "WhatsApp phone": "+91 9000000002",
    College: "IIT", Degree: "MBA", "Year of study": "Graduated", Track: "Engineer", "Agreed to terms": "Yes", "Payment method": "UPI", "Amount (INR)": "499",
    "UPI transaction ID (UTR)": "412345678901", "Token hash": "h3" }
];
const toObj = (g, i) => row(g, i);

test("F7 setupSheet: the 2026-12-15 layout is migrated by header name; every row keeps its own values", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  g.ctx.setupSheet();
  assert.deepEqual(g.state.values[0], COLS(g));
  assert.equal(g.state.values.length, 4);
  const ravi = toObj(g, 0), sana = toObj(g, 1), om = toObj(g, 2);
  assert.equal(ravi["Registration ID"], "NH-AAAAAA");
  assert.equal(ravi["Status"], "Paid");
  assert.equal(ravi["Full name"], "Ravi Kumar");
  assert.equal(ravi["Email"], "ravi@x.edu");
  assert.equal(ravi["WhatsApp phone"], "+91 9123456789");
  assert.equal(ravi["College"], "COEP");
  assert.equal(ravi["Degree"], "BCA");
  assert.equal(ravi["Year of study"], "2nd year");
  assert.equal(ravi["Track"], "Engineer");
  assert.equal(ravi["Razorpay payment ID"], "pay_X1");
  assert.equal(ravi["Paid at"], "2026-12-14 10:05:00");
  assert.equal(ravi["Token hash"], "h1");
  assert.equal(ravi["Notes"], "n1");
  assert.equal(sana["Status"], "Pending payment");
  assert.equal(sana["Token hash"], "h2");
  assert.equal(om["UPI transaction ID (UTR)"], "412345678901");
  assert.equal(om["Status"], "Verified");
  // removed columns are gone from the sheet, and nothing is left behind to the right
  const flat = JSON.stringify(g.state.values);
  for (const gone of ["Pune", "in/ravi", "gh/ravi", "Friend", "Delhi"]) assert.ok(!flat.includes(gone), gone);
  for (const r of g.state.values) assert.ok(r.length <= COLS(g).length);
});

test("F7 setupSheet: a migrated sheet works with the app (lookup, duplicate check, counter, token)", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  g.ctx.setupSheet();
  assert.equal(g.call({ action: "count" }).body.count, 2);
  assert.equal(verify(g, "ravi@x.edu", "6789").body.registered, true);
  assert.deepEqual(reg(g, { email: "ravi@x.edu" }).body, { ok: false, error: "already_registered" });
});

test("F7 setupSheet: a backup copy of the old sheet is kept before anything is rewritten", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  const before = JSON.stringify(g.state.values);
  g.ctx.setupSheet();
  assert.equal(g.state.backups.length, 1);
  assert.match(g.state.backups[0].name, /^Backup before migration/);
  assert.equal(JSON.stringify(g.state.backups[0].values), before);
});

test("F7 setupSheet: the oldest layout (Timestamp / Name / Email / Phone / Status) lines up too", () => {
  const g = loadGas({ values: [["Timestamp", "Name", "Email", "Phone", "Status"], ["t1", "Old Person", "old@x.edu", "9876500000", "Paid"]] });
  g.ctx.setupSheet();
  const x = toObj(g, 0);
  assert.equal(x["Created at"], "t1");
  assert.equal(x["Full name"], "Old Person");
  assert.equal(x["Email"], "old@x.edu");
  assert.equal(x["WhatsApp phone"], "9876500000");
  assert.equal(x["Status"], "Paid");
  assert.equal(g.call({ action: "count" }).body.count, 1);
});

test("F7 setupSheet: the part-A layout gains 'Email sent at'; already-confirmed rows are marked so nobody is e-mailed twice", () => {
  const partA = COLS(loadGas({})).filter((c) => c !== "Email sent at");
  assert.equal(partA.length, 19);
  const g = loadGas({ values: fromObjects(partA, [
    { "Registration ID": "NH-AAAAAA", Status: "Paid", Email: "a@x.edu", "Full name": "A B", "Token hash": "h" },
    { "Registration ID": "NH-BBBBBB", Status: "Verified", Email: "b@x.edu", "Full name": "B C", "Token hash": "h" },
    { "Registration ID": "NH-CCCCCC", Status: "Pending payment", Email: "c@x.edu", "Full name": "C D", "Token hash": "h" }
  ]) });
  g.ctx.setupSheet();
  assert.deepEqual(g.state.values[0], COLS(g));
  assert.equal(toObj(g, 0)["Email sent at"], "before tracking");
  assert.equal(toObj(g, 1)["Email sent at"], "before tracking");
  assert.equal(toObj(g, 2)["Email sent at"], "");
  assert.equal(toObj(g, 2)["Registration ID"], "NH-CCCCCC");
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 0, "the catch-up does not mass-mail old rows");
});

test("F7 setupSheet: running it again on a matching sheet changes no data, makes no backup, still re-applies formats", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  g.ctx.setupSheet();
  const after = JSON.stringify(g.state.values);
  const f = g.state.setupCalls.formats;
  g.ctx.setupSheet();
  assert.equal(JSON.stringify(g.state.values), after);
  assert.equal(g.state.backups.length, 1);
  assert.ok(g.state.setupCalls.formats > f);
  assert.deepEqual(Array.from(g.state.validationRules[g.state.validationRules.length - 1].list), Array.from(g.ctx.STATUSES));
});

test("F7 setupSheet: a brand-new empty sheet just gets the headers; header-only sheets too", () => {
  const g = loadGas({ values: [[]] });
  g.ctx.setupSheet();
  assert.deepEqual(g.state.values[0], COLS(g));
  assert.equal(g.state.backups.length, 0);
  const h = loadGas({ values: [["Timestamp", "Email"]] });
  h.ctx.setupSheet();
  assert.deepEqual(h.state.values[0], COLS(h));
  assert.equal(h.state.backups.length, 0);
});

test("F7 setupSheet: refuses (and changes nothing) when the lock cannot be taken", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS), lockOk: false });
  const before = JSON.stringify(g.state.values);
  assert.throws(() => g.ctx.setupSheet(), /busy|lock/i);
  assert.equal(JSON.stringify(g.state.values), before);
});

test("F7 setupSheet: refuses when the old header has no Registration ID / Email / Status to carry data by", () => {
  const g = loadGas({ values: [["Foo", "Bar"], ["x", "y"]] });
  const before = JSON.stringify(g.state.values);
  assert.throws(() => g.ctx.setupSheet(), /cannot|recognis|match/i);
  assert.equal(JSON.stringify(g.state.values), before, "unrecognisable data is never rewritten");
});

test("F7 setupSheet: the log says how many rows and columns, never what was in them", () => {
  const g = loadGas({ values: fromObjects(LAYOUT_1215, OLD_ROWS) });
  g.ctx.setupSheet();
  const l = logs(g);
  assert.match(l, /"evt":"setup","result":"migrated","counts":\{"rows":3,"dropped":\d+,"added":1/);
  for (const s of ["ravi@x.edu", "Ravi", "9123456789", "h1", "pay_X1"]) assert.ok(!l.includes(s), s);
});

/* ===================== F8: confirmation e-mail reliability ===================== */

test("F8 columns: 'Email sent at' sits immediately after 'Paid at'", () => {
  const g = fresh();
  const c = COLS(g);
  assert.equal(c.indexOf("Email sent at"), c.indexOf("Paid at") + 1);
});

function paidViaRazorpay(g, rz, email) {
  const r = reg(g, email ? { email } : {}).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  rz.capture(o.orderId, "pay_TESTPAY" + r.registrationId.slice(3));
  return { r, o, pay: "pay_TESTPAY" + r.registrationId.slice(3) };
}
const confirmPaid = (g, x) => g.post({ action: "confirm", registrationId: x.r.registrationId, token: x.r.token, orderId: x.o.orderId, paymentId: x.pay, signature: sign(x.o.orderId, x.pay) });

test("F8 email: sent once, then 'Email sent at' holds the time; a second confirm sends nothing", () => {
  const { g, rz } = withRz();
  const x = paidViaRazorpay(g, rz);
  assert.equal(confirmPaid(g, x).body.ok, true);
  assert.equal(g.state.mails.length, 1);
  assert.match(row(g, 0)["Email sent at"], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  confirmPaid(g, x);
  assert.equal(g.state.mails.length, 1);
});

test("F8 email: no quota left means no send and no marker; the catch-up sends it once quota is back", () => {
  const { g, rz } = withRz();
  g.state.mailQuota = 0;
  const x = paidViaRazorpay(g, rz);
  assert.equal(confirmPaid(g, x).body.ok, true, "the payment itself is unaffected");
  assert.equal(g.state.mails.length, 0);
  assert.equal(row(g, 0)["Email sent at"], "");
  assert.match(logs(g), /"evt":"email","result":"quota_exhausted"/);
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 0);
  g.state.mailQuota = 100;
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 1);
  assert.notEqual(row(g, 0)["Email sent at"], "");
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 1, "never twice");
});

test("F8 email: the quota is checked first (getRemainingDailyQuota), not discovered by a thrown error", () => {
  const { g, rz } = withRz();
  g.state.mailQuota = 0;
  let sends = 0;
  const real = g.ctx.MailApp.sendEmail;
  g.ctx.MailApp.sendEmail = (m) => { sends++; return real(m); };
  confirmPaid(g, paidViaRazorpay(g, rz));
  assert.equal(sends, 0);
});

test("F8 email: if MailApp throws, nothing is recorded and the catch-up retries later", () => {
  const { g, rz } = withRz();
  g.state.mailFail = true;
  const x = paidViaRazorpay(g, rz);
  assert.equal(confirmPaid(g, x).body.ok, true);
  assert.equal(row(g, 0)["Email sent at"], "");
  assert.match(logs(g), /"evt":"email","result":"failed"/);
  g.state.mailFail = false;
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 1);
  assert.notEqual(row(g, 0)["Email sent at"], "");
});

test("F8 onSheetEdit: a single Verified edit mails once; re-editing, and Paid-then-Verified, never mail twice", () => {
  const g = fresh();
  const r = reg(g).body;
  utr(g, r);
  setCell(g, 0, "Status", "Verified");
  g.ctx.onSheetEdit(editEvent(g, 2, 1));
  g.ctx.onSheetEdit(editEvent(g, 2, 1));
  assert.equal(g.state.mails.length, 1);
  assert.notEqual(row(g, 0)["Email sent at"], "");
  // a Razorpay row already emailed by the code, then set to Verified by hand
  const { g: h, rz } = withRz();
  confirmPaid(h, paidViaRazorpay(h, rz));
  setCell(h, 0, "Status", "Verified");
  h.ctx.onSheetEdit(editEvent(h, 2, 1));
  assert.equal(h.state.mails.length, 1);
});

test("F8 onSheetEdit: a fill-down of Verified over several rows mails each Verified row (and only those)", () => {
  const g = fresh();
  const rs = [0, 1, 2, 3].map((i) => reg(g, { email: "f" + i + "@x.edu" }).body);
  rs.forEach((r) => utr(g, r, "41234567890" + rs.indexOf(r)));
  [0, 1, 2].forEach((i) => setCell(g, i, "Status", "Verified"));    // rows 2-4 filled down; row 5 not touched
  g.ctx.onSheetEdit(editEvent(g, 2, 3));
  assert.equal(g.state.mails.length, 3);
  assert.deepEqual(g.state.mails.map((m) => m.to).sort(), ["f0@x.edu", "f1@x.edu", "f2@x.edu"]);
  assert.equal(row(g, 3)["Email sent at"], "");
  assert.equal(g.call({ action: "count" }).body.count, 3, "the counter cache was cleared");
});

test("F8 onSheetEdit: an edit that does not touch the Status column does nothing", () => {
  const g = fresh();
  reg(g);
  setCell(g, 0, "Status", "Verified");
  const ev = editEvent(g, 2, 1);
  ev.range.getColumn = () => 1;
  g.ctx.onSheetEdit(ev);
  assert.equal(g.state.mails.length, 0);
});

test("F8 onSheetEdit: a whole-column / huge selection is bounded by the rows that exist and EMAIL_MAX_PER_RUN", () => {
  const g = fresh();
  g.ctx.CONFIG.EMAIL_MAX_PER_RUN = 2;
  for (let i = 0; i < 4; i++) { reg(g, { email: "h" + i + "@x.edu" }); setCell(g, i, "Status", "Verified"); }
  g.ctx.onSheetEdit(editEvent(g, 1, 1000000));
  assert.equal(g.state.mails.length, 2);
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 4, "the rest follows from the catch-up");
});

test("F8 sendPendingEmails: mails Paid/Verified rows without a marker, skips others, bounded per run, counts-only log", () => {
  const g = fresh();
  g.ctx.CONFIG.EMAIL_MAX_PER_RUN = 3;
  for (let i = 0; i < 5; i++) { reg(g, { email: "q" + i + "@x.edu" }); setCell(g, i, "Status", i < 4 ? (i % 2 ? "Verified" : "Paid") : "Pending payment"); }
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 3);
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 4);
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 4);
  assert.equal(row(g, 4)["Email sent at"], "");
  const l = logs(g);
  assert.match(l, /"evt":"email_catchup","result":"done","counts":\{[^}]*"sent":3/);
  for (const s of ["q0@x.edu", "Asha", "NH-"]) assert.ok(!l.includes(s), s);
});

test("F8 sendPendingEmails: stops when the quota runs out and sends nothing it cannot record", () => {
  const g = fresh();
  g.state.mailQuota = 2;
  for (let i = 0; i < 4; i++) { reg(g, { email: "z" + i + "@x.edu" }); setCell(g, i, "Status", "Paid"); }
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 2);
  assert.match(logs(g), /"quota":/);
});

test("F8 sendPendingEmails: skips invalid addresses and busy locks without throwing", () => {
  const g = fresh();
  reg(g); setCell(g, 0, "Status", "Paid"); setCell(g, 0, "Email", "not-an-email");
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 0);
  const h = fresh({ lockOk: false });
  assert.doesNotThrow(() => h.ctx.sendPendingEmails());
});

test("F8 reconcilePayments also runs the e-mail catch-up (one trigger is enough when Razorpay is on)", () => {
  const { g, rz } = withRz();
  g.state.mailFail = true;
  const x = paidViaRazorpay(g, rz);
  confirmPaid(g, x);
  g.state.mailFail = false;
  g.ctx.reconcilePayments();
  assert.equal(g.state.mails.length, 1);
});

test("F8 email: nothing is sent when SEND_CONFIRMATION_EMAIL is off", () => {
  const g = fresh();
  g.ctx.CONFIG.SEND_CONFIRMATION_EMAIL = false;
  reg(g); setCell(g, 0, "Status", "Paid");
  g.ctx.sendPendingEmails();
  g.ctx.onSheetEdit(editEvent(g, 2, 1));
  assert.equal(g.state.mails.length, 0);
});

/* ===================== F19, TS-6, TS-7: validation ===================== */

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

test("TS-6 email: a comma-address already on the sheet is never mailed", () => {
  const g = fresh();
  reg(g); setCell(g, 0, "Email", "a,b@evil.com"); setCell(g, 0, "Status", "Paid");
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 0);
});

test("TS-7 non-string fields get 'invalid' with per-field messages, never server_error", () => {
  const g = fresh();
  const weird = [12345, ["x"], { toString: 1 }, { a: 1 }, null, true];
  for (const field of ["name", "email", "phone", "college", "degree", "year", "track"]) {
    for (const v of weird) {
      const r = reg(g, { [field]: v }).body;
      assert.equal(r.ok, false, field + " " + JSON.stringify(v));
      assert.equal(r.error, "invalid", field + " " + JSON.stringify(v));
      assert.ok(r.fields && r.fields[field], field + " " + JSON.stringify(v));
    }
  }
  assert.equal(g.state.values.length, 1);
  assert.ok(!/server_error/.test(logs(g)));
});

test("TS-7 non-string credentials and ids are refused cleanly on the authed routes", () => {
  const { g } = withRz();
  const r = reg(g).body;
  for (const bad of [{ toString: 1 }, ["NH-AAAAAA"], 5, null]) {
    for (const body of [
      { action: "utr", registrationId: bad, token: r.token, utr: "412345678901" },
      { action: "utr", registrationId: r.registrationId, token: bad, utr: "412345678901" },
      { action: "utr", registrationId: r.registrationId, token: r.token, utr: bad },
      { action: "order", registrationId: bad, token: r.token },
      { action: "confirm", registrationId: r.registrationId, token: r.token, orderId: bad, paymentId: bad, signature: bad }
    ]) {
      const out = g.post(body).body;
      assert.equal(out.ok, false);
      assert.notEqual(out.error, "server_error", JSON.stringify(body));
    }
  }
  assert.equal(reg(g, { token: { toString: 1 } }).body.ok, true, "a junk token is the same as none (R4: a separate row, no pending_exists)");
});

/* ===================== Review findings on part A: CR-1 .. CR-4 ===================== */

const IST = (ms) => new Date(ms + 5.5 * HOUR).toISOString().slice(0, 19).replace("T", " ");
// Puts a row with a Razorpay order straight into the sheet (and the fake Razorpay), `ageMin` minutes old.
function addRow(g, rz, n, o) {
  o = o || {};
  const regId = "NH-R" + String(n).padStart(5, "2");
  const orderId = "order_SEED" + String(n).padStart(5, "0");
  rz.orders.set(orderId, { id: orderId, amount: 49900, currency: "INR", receipt: regId, notes: { registration_id: regId }, status: "created" });
  const vals = { "Registration ID": regId, "Created at": IST(g.state.now - (o.ageMin == null ? 30 : o.ageMin) * MIN), Status: o.status || "Pending payment",
    "Full name": "Person " + n, Email: "p" + n + "@x.edu", "WhatsApp phone": "+91 9" + String(100000000 + n), Track: "Engineer",
    "Razorpay order ID": orderId, "Amount (INR)": "499", "Token hash": "h" + n };
  g.state.values.push(COLS(g).map((c) => (vals[c] == null ? "" : vals[c])));
  return { regId, orderId, idx: g.state.values.length - 2 };
}

test("CR-1 reconcile: the newest activity is polled first, so a late payer behind 60 old checkouts is found in run 1", () => {
  const { g, rz } = withRz();
  for (let n = 0; n < 60; n++) addRow(g, rz, n, { ageMin: 600 - n });
  const payer = addRow(g, rz, 60, { ageMin: 1 });
  rz.capture(payer.orderId, "pay_LATEPAYER0001");
  g.ctx.reconcilePayments();
  assert.equal(row(g, payer.idx)["Status"], "Paid");
  assert.equal(row(g, payer.idx)["Razorpay payment ID"], "pay_LATEPAYER0001");
  assert.equal(g.state.mails.length, 1);
});

test("CR-1 reconcile: a round-robin cursor reaches EVERY row: an old payer behind 100 fresher rows is found within 8 runs (R5: 30 newest + 10 round-robin per run)", () => {
  const { g, rz } = withRz();
  const rows = [];
  for (let n = 0; n < 100; n++) rows.push(addRow(g, rz, n, { ageMin: 5 + (n % 7) }));   // 100 fresh rows, kept warm
  const payer = addRow(g, rz, 100, { ageMin: 40 * 60 });                                 // oldest of all, last in sheet order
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
  for (let n = 0; n < 12; n++) addRow(g, rz, n);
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
  const x = addRow(g, rz, 1, { status: "Verified" });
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
  const a = addRow(g, rz, 1, { status: "Paid" });
  setCell(g, a.idx, "Razorpay payment ID", "pay_X"); 
  const b = addRow(g, rz, 2, { status: "Verified" }); setCell(g, b.idx, "Razorpay order ID", "");
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.length, 0);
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
  for (let n = 0; n < 12; n++) { const x = addRow(g, rz, n); rz.throwOn.add(x.orderId); }
  g.ctx.reconcilePayments();
  assert.equal(rz.gets.length, 5);
  assert.match(logs(g), /"aborted":1/);
});
