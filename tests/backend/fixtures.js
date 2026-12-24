// Shared fixtures for the backend tests (tests/backend/*.test.js). Nothing here touches Google or Razorpay.
"use strict";
const crypto = require("node:crypto");
const { loadGas } = require("../helpers/gas");
const { makeRazorpay } = require("../helpers/razorpay");
// The fee the server charges, read from the backend config, so tests follow any price change.
const FEE = Number(require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "..", "apps-script", "src", "00-config.gs"), "utf8").match(/FEE_INR:\s*([0-9]+)/)[1]);
const FEE_PAISE = FEE * 100;

const row = (g, i) => Object.fromEntries(COLS(g).map((c, k) => [c, String(g.state.values[i + 1][k] == null ? "" : g.state.values[i + 1][k]).replace(/^'/, "")]));

const raw = (g, i) => Object.fromEntries(COLS(g).map((c, k) => [c, g.state.values[i + 1][k]]));

const PERSON = {
  action: "register", name: "Asha Rao", email: "asha@college.edu", phone: "+91 98765 43210",
  college: "COEP Technological University", degree: "B.Tech / B.E.", year: "3rd year",
  track: "Entrepreneur", terms: true, website: ""
};

function setup(opts) {
  const g = loadGas(Object.assign({ values: [[]], props: KEYS }, opts));
  g.state.values = [g.ctx.COLUMNS.slice()];
  const rz = makeRazorpay();
  g.state.fetchHandler = rz.handler;
  return { g, rz };
}

const sign = (orderId, payId, secret) => crypto.createHmac("sha256", secret || KEYS.RZP_KEY_SECRET).update(orderId + "|" + payId).digest("hex");

const MIN = 60 * 1000, HOUR = 60 * MIN;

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

const KEYS = { RZP_KEY_ID: "rzp_test_ABCDEF123456", RZP_KEY_SECRET: "test_secret_value_123" };

function fresh(opts) {
  const g = loadGas(Object.assign({ values: [[]] }, opts));
  g.state.values = [g.ctx.COLUMNS.slice()];
  return g;
}

const reg = (g, extra) => g.post(Object.assign({}, PERSON, extra));

function withRazorpay() {
  const g = fresh({ props: KEYS });
  g.state.fetchHandler = (url, o) => {
    if (/\/v1\/orders$/.test(url) && o.method === "post") {
      const p = JSON.parse(o.payload);
      return { code: 200, body: { id: "order_TEST1234567", amount: p.amount, currency: p.currency, receipt: p.receipt } };
    }
    // R4: confirm asks Razorpay whether the signed payment is really captured; here it always is (tests that need otherwise override this).
    if (/\/v1\/orders\/order_TEST1234567\/payments$/.test(url)) {
      return { code: 200, body: { items: [{ id: "pay_ABC123456789", status: "captured", order_id: "order_TEST1234567", amount: FEE_PAISE }] } };
    }
    return { code: 404, body: {} };
  };
  return g;
}

const DAY = 24 * 3600 * 1000;

function setupNoKeys(opts) {
  const g = loadGas(Object.assign({ values: [[]] }, opts));
  g.state.values = [g.ctx.COLUMNS.slice()];
  const rz = makeRazorpay();
  g.state.fetchHandler = rz.handler;
  return { g, rz };
}

const COLS = (g) => Array.from(g.ctx.COLUMNS);

const setCell = (g, i, col, v) => { g.state.values[i + 1][COLS(g).indexOf(col)] = v; };

const names = (g) => g.state.tabs.map((t) => t.name);

function lastMail(g) { return g.state.mails[g.state.mails.length - 1]; }

const IST = (ms) => new Date(ms + 5.5 * HOUR).toISOString().slice(0, 19).replace("T", " ");

const order = (g, r) => g.post({ action: "order", registrationId: r.registrationId, token: r.token });

const confirm = (g, r, orderId, payId) => g.post({ action: "confirm", registrationId: r.registrationId, token: r.token,
  orderId, paymentId: payId, signature: sign(orderId, payId) });

const logs = (g) => g.state.logs.join("\n");

// Seeds N Pending rows that each already have an order created at "now".
function pendingWithOrders(g, rz, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = reg(g, { email: "p" + i + "@x.edu" }).body;
    const o = order(g, r).body;
    out.push({ r, orderId: o.orderId });
  }
  return out;
}

function withRz() {
  const g = fresh({ props: KEYS });
  const rz = makeRazorpay();
  g.state.fetchHandler = rz.handler;
  return { g, rz };
}

const verify = (g, email, last4) => g.post({ action: "verify", email, last4 });

const utr = (g, r, u) => g.post({ action: "utr", registrationId: r.registrationId, token: r.token, utr: u || "412345678901" });

const editEvent = (g, firstRow, numRows) => ({
  range: {
    getSheet: () => ({ getName: () => "Registrations" }),
    getColumn: () => COLS(g).indexOf("Status") + 1, getRow: () => firstRow,
    getNumRows: () => numRows, getNumColumns: () => 1
  }
});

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
    "Payment method": "Razorpay", "Amount (INR)": String(FEE), "Razorpay order ID": "order_X1", "Razorpay payment ID": "pay_X1", "Paid at": "2026-12-14 10:05:00", "Token hash": "h1", Notes: "n1" },
  { "Registration ID": "NH-BBBBBB", "Created at": "2026-12-15 09:00:00", Status: "Pending payment", "Full name": "Sana Ali", Email: "sana@x.edu", "WhatsApp phone": "+91 9000000001",
    City: "Delhi", College: "DU", Degree: "B.Sc", Year: "", "Year of study": "1st year", Track: "Entrepreneur", "Agreed to terms": "Yes", "Amount (INR)": String(FEE), "Token hash": "h2" },
  { "Registration ID": "NH-CCCCCC", "Created at": "2026-12-15 11:00:00", Status: "Verified", "Full name": "Om Jha", Email: "om@x.edu", "WhatsApp phone": "+91 9000000002",
    College: "IIT", Degree: "MBA", "Year of study": "Graduated", Track: "Engineer", "Agreed to terms": "Yes", "Payment method": "UPI", "Amount (INR)": String(FEE),
    "UPI transaction ID (UTR)": "412345678901", "Token hash": "h3" }
];

const toObj = (g, i) => row(g, i);

function paidViaRazorpay(g, rz, email) {
  const r = reg(g, email ? { email } : {}).body;
  const o = g.post({ action: "order", registrationId: r.registrationId, token: r.token }).body;
  rz.capture(o.orderId, "pay_TESTPAY" + r.registrationId.slice(3));
  return { r, o, pay: "pay_TESTPAY" + r.registrationId.slice(3) };
}

const confirmPaid = (g, x) => g.post({ action: "confirm", registrationId: x.r.registrationId, token: x.r.token, orderId: x.o.orderId, paymentId: x.pay, signature: sign(x.o.orderId, x.pay) });

// Puts a row with a Razorpay order straight into the sheet (and the fake Razorpay), `ageMin` minutes old.
function addRowSeed(g, rz, n, o) {
  o = o || {};
  const regId = "NH-R" + String(n).padStart(5, "2");
  const orderId = "order_SEED" + String(n).padStart(5, "0");
  rz.orders.set(orderId, { id: orderId, amount: FEE_PAISE, currency: "INR", receipt: regId, notes: { registration_id: regId }, status: "created" });
  const vals = { "Registration ID": regId, "Created at": IST(g.state.now - (o.ageMin == null ? 30 : o.ageMin) * MIN), Status: o.status || "Pending payment",
    "Full name": "Person " + n, Email: "p" + n + "@x.edu", "WhatsApp phone": "+91 9" + String(100000000 + n), Track: "Engineer",
    "Razorpay order ID": orderId, "Amount (INR)": String(FEE), "Token hash": "h" + n };
  g.state.values.push(COLS(g).map((c) => (vals[c] == null ? "" : vals[c])));
  return { regId, orderId, idx: g.state.values.length - 2 };
}

const junk = (g, n) => g.post({ action: "utr", registrationId: "NH-J" + String(n).padStart(5, "3").slice(-5), token: "a".repeat(64), utr: "412345678901" });

function paidRows(g, n) {
  for (let i = 0; i < n; i++) {
    const vals = { "Registration ID": "NH-E" + String(i).padStart(5, "2"), "Created at": "2026-12-14 10:00:00", Status: "Verified",
      "Full name": "P " + i, Email: "p" + i + "@x.edu", Track: "Engineer" };
    g.state.values.push(COLS(g).map((c) => (vals[c] == null ? "" : vals[c])));
  }
}

const countLogs = (g, re) => g.state.logs.filter((l) => re.test(l)).length;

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

function addRow(g, rz, n, o) {
  o = o || {};
  const regId = "NH-R" + String(n).padStart(5, "2");
  const orderId = "order_SEED" + String(n).padStart(5, "0");
  rz.orders.set(orderId, { id: orderId, amount: FEE_PAISE, currency: "INR", receipt: regId, notes: { registration_id: regId }, status: "created" });
  const vals = { "Registration ID": regId, "Created at": IST(g.state.now - (o.ageMin == null ? 30 : o.ageMin) * MIN), Status: o.status || "Pending payment",
    "Full name": "Person " + n, Email: o.email || "p" + n + "@x.edu", "WhatsApp phone": "+91 9" + String(100000000 + n), Track: "Engineer",
    "Razorpay order ID": orderId, "Amount (INR)": String(FEE), "Token hash": "h" + n, "UPI transaction ID (UTR)": o.utr || "", "Razorpay payment ID": o.payId || "" };
  g.state.values.push(COLS(g).map((c) => (vals[c] == null ? "" : vals[c])));
  return { regId, orderId, idx: g.state.values.length - 2 };
}

const payFetches = (rz) => rz.gets.filter((p) => p.endsWith("/payments"));

// A registered person with an order and a payment that Razorpay shows as `status` (authorized / captured).
function payerWith(g, rz, status, payId, createdAtMs) {
  const r = reg(g).body;
  const o = order(g, r).body;
  rz.orders.get(o.orderId).status = "attempted";
  rz.payments.push({ id: payId, order_id: o.orderId, amount: FEE_PAISE, status, created_at: Math.floor((createdAtMs == null ? g.state.now : createdAtMs) / 1000) });
  return { r, orderId: o.orderId, payId };
}

function withRush(n, extra) {
  const { g, rz } = setup();
  const rows = [];
  for (let k = 0; k < n; k++) rows.push(addRow(g, rz, k, { ageMin: 600 - k }));       // k = 0 oldest ... newest last
  return { g, rz, rows, extra };
}

module.exports = { FEE, FEE_PAISE, row, raw, PERSON, setup, sign, MIN, SHEET, gas, NOT_FOUND, KEYS, fresh, reg, withRazorpay, DAY, setupNoKeys, COLS, setCell, names, lastMail, IST, order, confirm, logs, pendingWithOrders, withRz, verify, utr, editEvent, LAYOUT_1215, fromObjects, OLD_ROWS, toObj, paidViaRazorpay, confirmPaid, addRowSeed, junk, paidRows, countLogs, watchMail, payer, addRow, payFetches, payerWith, withRush, HOUR };
