// Confirmation e-mails: sent once, never under the script lock, quota, retries, onSheetEdit and the hourly catch-up.
// Moved here, unchanged, from the older per-round test files (see docs/runs/fix/structure-backend.md). Run: node --test
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { row, setup, MIN, fresh, reg, setCell, order, confirm, logs, withRz, utr, editEvent, paidViaRazorpay, confirmPaid, paidRows, watchMail, payer, addRow } = require("./fixtures");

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

test("TS-6 email: a comma-address already on the sheet is never mailed", () => {
  const g = fresh();
  reg(g); setCell(g, 0, "Email", "a,b@evil.com"); setCell(g, 0, "Status", "Paid");
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 0);
});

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

test("BE-R3-9 sendPendingEmails: an address that starts with a formula character is never mailed", () => {
  const { g, rz } = setup();
  const x = addRow(g, rz, 1, { status: "Verified", email: "=cmd@b.co" });
  g.ctx.sendPendingEmails();
  assert.equal(g.state.mails.length, 0);
  assert.equal(row(g, x.idx)["Email sent at"], "");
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

/* ---------- the confirmation e-mail's content ---------- */

test("confirmation e-mail after a Razorpay payment: subject, registration, payment ID, every workshop detail, plain text and HTML", () => {
  const { g, rz } = setup();
  const r = reg(g, { name: "Asha Rao", expect: "System design basics" }).body;
  const o = order(g, r).body;
  rz.capture(o.orderId, "pay_MAILTEST0001");
  assert.equal(confirm(g, r, o.orderId, "pay_MAILTEST0001").body.status, "Paid");
  const m = g.state.mails[g.state.mails.length - 1];
  const C = g.ctx.CONFIG;
  assert.equal(m.subject, "Registration confirmed: NON HUB Tech Workshop with Saurabh Tiwari (" + r.registrationId + ")");
  assert.equal(m.name, "Nexus of Nerds");
  for (const part of [m.body, m.htmlBody]) {
    for (const s of ["Hi Asha", r.registrationId, "pay_MAILTEST0001", C.EVENT_DATE_LABEL, "Saurabh Tiwari", "Senior Software Engineer",
      "Walmart Global Tech India", "To be announced", "Live online session", "joining link", "WhatsApp group", "System design basics",
      "registered.html", "proof of registration", "calendar.google.com"]) {
      assert.ok(part.includes(s), (part === m.body ? "text" : "html") + " is missing: " + s);
    }
  }
  assert.match(m.body, new RegExp("payment of ₹" + C.FEE_INR));
  assert.match(m.htmlBody, new RegExp("&#8377;" + C.FEE_INR));
  assert.match(m.htmlBody, /20270102\/20270103/, "all-day calendar entry while the time is not fixed");
});

test("confirmation e-mail: anything the person typed is escaped in the HTML, and a formula-guard apostrophe is not shown", () => {
  const g = fresh();
  const m = g.ctx.confirmationMail_({ to: "a@x.edu", name: "<script>alert(1)</script> Rao", id: "NH-ABC234", status: "Paid",
    method: "Razorpay", paymentId: "pay_X1", utr: "", expect: "'=HYPERLINK(\"http://evil\") <b>bold</b>" });
  assert.doesNotMatch(m.htmlBody, /<script>|<b>bold/);
  assert.match(m.htmlBody, /&lt;script&gt;/);
  assert.match(m.body, /"=HYPERLINK/);
  assert.doesNotMatch(m.body, /"'=HYPERLINK/);
});

test("confirmation e-mail: a UPI registration verified by hand shows the UPI transaction ID; no guidance section when it was left blank", () => {
  const g = fresh();
  const m = g.ctx.confirmationMail_({ to: "a@x.edu", name: "Ravi Kumar", id: "NH-UPI234", status: "Verified",
    method: "UPI", paymentId: "", utr: "412345678901", expect: "" });
  assert.match(m.body, /Fee paid: ₹\d+ via UPI \(verified\)/);
  assert.match(m.body, /UPI transaction ID: 412345678901/);
  assert.doesNotMatch(m.body + m.htmlBody, /Razorpay payment ID|WHAT YOU WANT GUIDANCE ON|What you want guidance on/);
});

test("the e-mail's workshop facts match the website's config (date, time, mentor)", () => {
  const vm = require("node:vm"), fs = require("node:fs"), path = require("node:path");
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "..", "assets", "js", "config.js"), "utf8"), ctx);
  const site = ctx.window.NON_HUB, C = fresh().ctx.CONFIG;
  assert.equal(C.EVENT_DATE_ISO, site.event.startISO.slice(0, 10));
  assert.equal(C.EVENT_TITLE, site.event.title);
  assert.equal(C.MENTOR_NAME, site.masters[0].name);
  assert.equal(C.MENTOR_ROLE, site.masters[0].role);
  assert.equal(C.MENTOR_ORG, site.masters[0].org);
  if (site.event.timeTBA) assert.equal(C.EVENT_TIME_LABEL, "", "the site says the time is not fixed, so the e-mail must too");
  else assert.equal(C.EVENT_TIME_LABEL, site.event.timeLabel);
  const d = new Date(C.EVENT_DATE_ISO + "T00:00:00Z");
  assert.equal(C.EVENT_DATE_LABEL, d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).replace(/^(\w+) /, "$1, "));
});
