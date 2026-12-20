// Operations: dailyBackup, dailyDigest, the @OnlyCurrentDoc scope, log hygiene, version.
// Moved here, unchanged, from the older per-round test files (see docs/runs/fix/structure-backend.md). Run: node --test
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { row, setup, sign, gas, KEYS, reg, withRazorpay, DAY, setupNoKeys, COLS, setCell, names, lastMail, logs } = require("./fixtures");

test("Code.gs declares @OnlyCurrentDoc so it can only open its own spreadsheet", () => {
  assert.match(gas().source, /@OnlyCurrentDoc/);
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

test("dailyBackup: copies the Registrations tab to a hidden 'Backup yyyy-MM-dd' tab (India date) inside the same spreadsheet", () => {
  const { g } = setupNoKeys();
  reg(g);
  const before = JSON.stringify(g.state.values);
  g.ctx.dailyBackup();
  assert.deepEqual(names(g), ["Backup 2027-01-10"]);
  assert.equal(g.state.tabs[0].hidden, true);
  assert.equal(JSON.stringify(g.state.tabs[0].values), before, "a full copy");
  assert.equal(JSON.stringify(g.state.values), before, "the live tab is untouched");
  assert.equal(g.state.lockHeld, false);
  assert.match(g.state.logs.join("\n"), /"evt":"backup","result":"done","counts":\{"kept":1,"deleted":0\}/);
});

test("dailyBackup: the copy is a snapshot, later edits to the live tab do not change it", () => {
  const { g } = setupNoKeys();
  reg(g);
  g.ctx.dailyBackup();
  setCell(g, 0, "Status", "Rejected");
  assert.notEqual(g.state.tabs[0].values[1][COLS(g).indexOf("Status")], "Rejected");
});

test("dailyBackup: running twice on one day replaces that day's copy instead of adding another", () => {
  const { g } = setupNoKeys();
  reg(g);
  g.ctx.dailyBackup();
  reg(g, { email: "b@x.edu" });
  g.ctx.dailyBackup();
  assert.deepEqual(names(g), ["Backup 2027-01-10"]);
  assert.equal(g.state.tabs[0].values.length, 3, "the newer copy");
});

test("dailyBackup: keeps the newest 7 'Backup yyyy-MM-dd' tabs and deletes older ones it made", () => {
  const { g } = setupNoKeys();
  reg(g);
  for (let d = 0; d < 10; d++) { g.ctx.dailyBackup(); g.state.now += DAY; }
  assert.deepEqual(names(g).sort(), [
    "Backup 2027-01-13", "Backup 2027-01-14", "Backup 2027-01-15", "Backup 2027-01-16", "Backup 2027-01-17", "Backup 2027-01-18", "Backup 2027-01-19"
  ]);
  assert.ok(g.state.tabs.every((t) => t.hidden));
});

test("dailyBackup: BACKUP_KEEP is honoured", () => {
  const { g } = setupNoKeys();
  g.ctx.CONFIG.BACKUP_KEEP = 2;
  for (let d = 0; d < 4; d++) { g.ctx.dailyBackup(); g.state.now += DAY; }
  assert.deepEqual(names(g).sort(), ["Backup 2027-01-12", "Backup 2027-01-13"]);
});

test("dailyBackup: never deletes a tab it did not make (migration backups, owner tabs, look-alike names), nor the live tab", () => {
  const { g } = setupNoKeys();
  reg(g);
  const stray = ["Backup before migration 2027-01-01 10:00:00", "Notes", "Backup 2027-1-1", "backup 2026-01-01", "Backup 2026-01-01 old", "Backup", "Registrations copy", "Backup 2026-01-01\n"];
  stray.forEach((n) => g.state.tabs.push({ name: n, values: [["keep me"]], hidden: false }));
  // 9 genuine, older backups that must be pruned down to 7
  for (let d = 1; d <= 9; d++) g.state.tabs.push({ name: "Backup 2026-12-" + String(d).padStart(2, "0"), values: [["old"]], hidden: true });
  const liveBefore = JSON.stringify(g.state.values);
  g.ctx.dailyBackup();
  const left = names(g);
  stray.forEach((n) => assert.ok(left.includes(n), "deleted " + JSON.stringify(n)));
  const mine = left.filter((n) => /^Backup \d{4}-\d{2}-\d{2}$/.test(n)).sort();
  assert.equal(mine.length, 7);
  assert.equal(mine[mine.length - 1], "Backup 2027-01-10");
  assert.ok(!mine.includes("Backup 2026-12-01") && !mine.includes("Backup 2026-12-02") && !mine.includes("Backup 2026-12-03"));
  assert.equal(JSON.stringify(g.state.values), liveBefore);
});

test("dailyBackup: if the script lock cannot be taken it fails loudly (the trigger's failure e-mail) and writes nothing", () => {
  const { g } = setupNoKeys({ lockOk: false });
  assert.throws(() => g.ctx.dailyBackup(), /busy/);
  assert.deepEqual(names(g), []);
  assert.match(g.state.logs.join("\n"), /"evt":"backup","result":"busy"/);
});

test("dailyBackup: the copy is taken under the script lock, so no registration is half-written in it", () => {
  const { g } = setupNoKeys();
  let heldAtCopy = null;
  const sheet = g.ctx.SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Registrations");
  const orig = sheet.copyTo;
  sheet.copyTo = function () { heldAtCopy = g.state.lockHeld; return orig.apply(this, arguments); };
  g.ctx.dailyBackup();
  assert.equal(heldAtCopy, true);
});

test("dailyBackup stays inside this spreadsheet: @OnlyCurrentDoc is kept and no other file or spreadsheet is opened", () => {
  const { g } = setupNoKeys();
  assert.match(g.source, /^\/\*\* @OnlyCurrentDoc \*\//);
  assert.ok(!/openById|openByUrl|DriveApp|SpreadsheetApp\.create|\.makeCopy/.test(g.source));
});

test("dailyDigest: one e-mail to the script owner, about ten lines: counts by Status, flagged rows (IDs only), reconcile, quota, events, backups", () => {
  const { g, rz } = setupNoKeys({ props: KEYS, owner: "owner@example.com" });
  const a = reg(g).body;
  reg(g, { email: "dup@x.edu", name: "Second Person" });
  reg(g, { email: "dup@x.edu", name: "Third Person", phone: "9000000001" });   // flagged: same email
  setCell(g, 0, "Status", "Verified");
  g.ctx.dailyBackup();
  g.ctx.reconcilePayments();   // its e-mail catch-up also confirms the Verified row
  const sentBefore = g.state.mails.length;
  g.ctx.dailyDigest();
  assert.equal(g.state.mails.length, sentBefore + 1, "exactly one digest");
  const m = lastMail(g);
  assert.equal(m.to, "owner@example.com");
  assert.match(m.subject, /^NON HUB daily check: action needed$/);
  const lines = m.body.split("\n");
  assert.ok(lines.length >= 7 && lines.length <= 12, "about ten lines, got " + lines.length);
  assert.match(m.body, /Registrations \(3\): Pending payment 2, Payment submitted 0, Paid 0, Verified 1, Rejected 0, Cancelled 0, Other 0/);
  const flagged = g.state.values[3][COLS(g).indexOf("Registration ID")];
  assert.match(m.body, new RegExp("Needs your review \\(1\\): " + flagged));
  assert.match(m.body, /Razorpay checks since the last digest: 1 runs, 0 paid, 0 needs review, 0 errors, 0 stopped early/);
  assert.match(m.body, /Mail quota left today: 99/);
  assert.match(m.body, /Events since the last digest: needs_review 0, schema_mismatch 0, amount_mismatch 0, quota_exhausted 0/);
  assert.match(m.body, /Backups: 1 tabs, newest "Backup 2027-01-10"/);
  assert.match(m.body, /Confirmations waiting to be e-mailed: 0/);
  void a; void rz;
});

test("dailyDigest: no personal data, no secrets, no payment or transaction IDs in the e-mail or in the log", () => {
  const { g } = setupNoKeys({ props: KEYS });
  const r = reg(g, { name: "Zainab Quraishi", email: "zainab.q@college.edu", phone: "9123456780" }).body;
  g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: "412345678901" });
  setCell(g, 0, "Notes", "Second payment pay_SECRETPAY01 — refund");
  g.ctx.dailyDigest();
  const body = lastMail(g).body + "\n" + lastMail(g).subject;
  for (const secret of ["Zainab", "Quraishi", "zainab", "college.edu", "9123456780", "412345678901", "pay_SECRETPAY01", r.token, KEYS.RZP_KEY_SECRET, KEYS.RZP_KEY_ID, "COEP"]) {
    assert.ok(!body.includes(secret), "digest leaked " + secret);
  }
  assert.ok(body.includes(r.registrationId), "IDs only");
  assert.ok(!g.state.logs.join("\n").includes("zainab"));
});

test("dailyDigest: sent even when nothing happened (it is the heartbeat): 'all fine', 'Needs your review: nothing.'", () => {
  const { g } = setupNoKeys();
  g.ctx.dailyBackup();
  g.ctx.dailyDigest();
  assert.equal(g.state.mails.length, 1);
  assert.match(lastMail(g).subject, /all fine$/);
  assert.match(lastMail(g).body, /Needs your review: nothing\./);
  assert.match(lastMail(g).body, /Razorpay: no keys set \(UPI only\)\./);
});

test("dailyDigest: reconcilePayments is summarised, a day with NO reconcile run is called out, and the counters start over after each digest", () => {
  const { g, rz } = setupNoKeys({ props: KEYS });
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  rz.capture(o.orderId, "pay_DIGESTPAY001");
  g.ctx.reconcilePayments(); g.ctx.reconcilePayments(); g.ctx.reconcilePayments();
  g.ctx.dailyDigest();
  assert.match(lastMail(g).body, /3 runs, 1 paid, 0 needs review, 0 errors, 0 stopped early \(last run 2027-01-10 /);
  g.ctx.dailyDigest();
  assert.match(lastMail(g).body, /reconcilePayments has NOT run since the last digest/);
  assert.match(lastMail(g).subject, /action needed/);
});

test("dailyDigest: needs_review, schema_mismatch, amount_mismatch and quota_exhausted events are counted, shown once, then reset", () => {
  const { g, rz } = setupNoKeys({ props: KEYS, mailQuota: 0 });
  // needs_review: a captured payment on a Rejected row
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  setCell(g, 0, "Status", "Rejected");
  rz.capture(o.orderId, "pay_REJECTEDPAY01");
  g.ctx.reconcilePayments();
  // amount_mismatch: a captured payment for the wrong amount
  const r2 = reg(g, { email: "b@x.edu" }).body;
  const o2 = g.post({ action: "order", registrationId: r2.registrationId, token: r2.token }).body;
  rz.capture(o2.orderId, "pay_SHORTAMOUNT01", 100);
  g.ctx.reconcilePayments();
  // quota_exhausted: a paid row with no mail quota left
  const r3 = reg(g, { email: "c@x.edu" }).body;
  const o3 = g.post({ action: "order", registrationId: r3.registrationId, token: r3.token }).body;
  rz.capture(o3.orderId, "pay_QUOTAGONE0001");
  g.ctx.reconcilePayments();
  // schema_mismatch: a renamed column makes every table read fail closed
  const head = g.state.values[0].slice();
  g.state.values[0][COLS(g).indexOf("Status")] = "State";
  assert.equal(reg(g, { email: "d@x.edu" }).body.error, "server_error");
  g.state.values[0] = head;
  g.state.mailQuota = 5;
  g.ctx.dailyDigest();
  const body = lastMail(g).body;
  assert.match(body, /Events since the last digest: needs_review 1, schema_mismatch 1, amount_mismatch 1, quota_exhausted [1-9]/);
  assert.match(lastMail(g).subject, /action needed/);
  g.ctx.dailyDigest();
  assert.match(lastMail(g).body, /Events since the last digest: needs_review 0, schema_mismatch 0, amount_mismatch 0, quota_exhausted 0/);
});

test("dailyDigest: the counters live in Script Properties as numbers only (no personal data)", () => {
  const { g, rz } = setupNoKeys({ props: KEYS });
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  setCell(g, 0, "Status", "Cancelled");
  rz.capture(o.orderId, "pay_CANCELLEDPAY1");
  g.ctx.reconcilePayments();
  const stored = JSON.parse(g.state.props.OPS_STATE);
  assert.equal(stored.events.needs_review, 1);
  assert.ok(!/@|pay_|NH-/.test(g.state.props.OPS_STATE));
});

test("dailyDigest: if the mail cannot be sent it fails loudly and keeps the counters for tomorrow", () => {
  const { g, rz } = setupNoKeys({ props: KEYS });
  const r = reg(g).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  setCell(g, 0, "Status", "Rejected");
  rz.capture(o.orderId, "pay_REJECTEDPAY02");
  g.ctx.reconcilePayments();
  g.state.mailFail = true;
  assert.throws(() => g.ctx.dailyDigest(), /mail service error/);
  g.state.mailFail = false;
  g.ctx.dailyDigest();
  assert.match(lastMail(g).body, /needs_review 1,/);
});

test("dailyDigest: with no mail quota left nothing is sent and the counters are kept", () => {
  const { g } = setupNoKeys({ props: KEYS, mailQuota: 0 });
  g.ctx.reconcilePayments();
  g.ctx.dailyDigest();
  assert.equal(g.state.mails.length, 0);
  g.state.mailQuota = 3;
  g.ctx.dailyDigest();
  assert.match(lastMail(g).body, /1 runs/);
});

test("dailyDigest: a Registrations tab that cannot be read (renamed column) still produces the e-mail, saying so", () => {
  const { g } = setupNoKeys();
  g.state.values[0][COLS(g).indexOf("Email")] = "E-mail address";
  g.ctx.dailyDigest();
  assert.equal(g.state.mails.length, 1);
  assert.match(lastMail(g).body, /the sheet could not be read \(a column was renamed or removed: schema_mismatch\)/);
  assert.match(lastMail(g).subject, /action needed/);
});

test("dailyDigest: no readable owner address means no mail and a loud failure (the trigger's failure e-mail)", () => {
  const { g } = setupNoKeys({ owner: "" });
  assert.throws(() => g.ctx.dailyDigest(), /owner's e-mail/);
  assert.equal(g.state.mails.length, 0);
  assert.match(g.state.logs.join("\n"), /"evt":"digest","result":"no_recipient"/);
});

test("dailyDigest: legacy rows without an ID are listed as 'row N'; a long list is cut at 15", () => {
  const { g } = setupNoKeys();
  const nIdx = COLS(g).indexOf("Notes"), sIdx = COLS(g).indexOf("Status"), iIdx = COLS(g).indexOf("Registration ID");
  for (let n = 0; n < 17; n++) { const r = COLS(g).map(() => ""); r[sIdx] = "Pending payment"; r[nIdx] = "check this"; r[iIdx] = n === 0 ? "" : "NH-AAAA" + String(n).padStart(2, "0"); g.state.values.push(r); }
  g.ctx.dailyDigest();
  assert.match(lastMail(g).body, /Needs your review \(17\): row 2, NH-AAAA01/);
  assert.match(lastMail(g).body, /and 2 more\./);
});

test("version is r4 and the two new triggers are documented at the top of Code.gs", () => {
  const { g } = setupNoKeys();
  assert.match(g.ctx.VERSION, /^20[0-9]{2}-[0-9]{2}-[0-9]{2}\.r[0-9]+/);
  assert.match(g.source, /dailyBackup \(time-driven/);
  assert.match(g.source, /dailyDigest \(time-driven/);
});

test("version is bumped to the r4 build", () => {
  const { g } = setup();
  assert.equal(g.call({ action: "count" }).body.version, g.ctx.VERSION);
});

test("cleanup: PENDING_REUSE_MINUTES is renamed (nothing is reused any more); fetchCaptured_ has no 'gone' flag; version r5", () => {
  const { g, rz } = setup();
  assert.equal(g.ctx.CONFIG.PENDING_REUSE_MINUTES, undefined);
  assert.equal(g.ctx.CONFIG.ACTIVITY_REFRESH_MINUTES, 15);
  assert.ok(!/gone: true/.test(g.source));
  assert.equal(JSON.stringify(g.ctx.fetchCaptured_("order_UNKNOWN00000")), '{"payment":null}', "a 4xx is an answer (no payment), not an outage");
  assert.match(g.ctx.VERSION, /^20[0-9]{2}-[0-9]{2}-[0-9]{2}\.r[0-9]+/);
  assert.equal(g.call({ action: "count" }).body.version, g.ctx.VERSION);
  void rz;
});
