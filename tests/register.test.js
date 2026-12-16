// Behaviour of assets/js/register.js, run in a VM with the fake DOM from tests/helpers/dom.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadRegister } = require("./helpers/dom");

const ok = { status: 200, body: { ok: true, registrationId: "NH-ABC123", token: "tok-1", amount: 499, razorpay: false, upi: true } };
const SAVED = { registrationId: "NH-ABC123", token: "tok-1", amount: 499, razorpay: false, upi: true, name: "Asha Rao", email: "asha@college.edu", phone: "9876543210", track: "Entrepreneur" };

/* ---------- "opens soon" gating (payments from the live count) ---------- */

test("the form is visible from the start and stays when the count has no payments field", () => {
  const r = loadRegister();
  assert.equal(r.form.hidden, false);
  r.count({ count: 3 }); // an older backend: no "payments"
  assert.equal(r.form.hidden, false);
  assert.equal(r.els.regClosed.hidden, true);
});

test("payments with Razorpay on keeps the form", () => {
  const r = loadRegister();
  r.count({ count: 3, payments: { razorpay: true, upi: false } });
  assert.equal(r.form.hidden, false);
  assert.equal(r.els.regClosed.hidden, true);
});

test("Razorpay off and UPI on with a UPI ID keeps the form", () => {
  const r = loadRegister();
  r.count({ payments: { razorpay: false, upi: true } });
  assert.equal(r.form.hidden, false);
  assert.equal(r.els.regClosed.hidden, true);
});

test("Razorpay off and no UPI ID configured shows the 'opens soon' notice instead of the form", () => {
  const r = loadRegister({ config: { payment: {} } });
  r.count({ payments: { razorpay: false, upi: true } });
  assert.equal(r.form.hidden, true);
  assert.equal(r.els.regClosed.hidden, false);
});

test("Razorpay off and UPI off shows the notice; a later 'open' count brings the form back", () => {
  const r = loadRegister();
  r.count({ payments: { razorpay: false, upi: false } });
  assert.equal(r.form.hidden, true);
  assert.equal(r.els.regClosed.hidden, false);
  r.count({ payments: { razorpay: true, upi: false } });
  assert.equal(r.form.hidden, false);
  assert.equal(r.els.regClosed.hidden, true);
});

/* ---------- the token after "Edit my details" ---------- */

test("the first submit sends no token; after Edit details the saved token is sent", async () => {
  const r = loadRegister({ responses: [ok, ok] });
  await r.submit();
  assert.equal(r.posts[0].action, "register");
  assert.equal("token" in r.posts[0], false);
  assert.equal(r.els.payStep.hidden, false);
  assert.equal(r.form.hidden, true);
  assert.equal(r.els.payRef.textContent, "NH-ABC123");

  r.els.editDetails.fire("click");
  assert.equal(r.form.hidden, false);
  await r.submit();
  assert.equal(r.posts[1].token, "tok-1");
});

test("a saved payment step is restored on load and its token is used", async () => {
  const r = loadRegister({ session: SAVED, responses: [ok] });
  assert.equal(r.els.payStep.hidden, false);
  assert.equal(r.form.hidden, true);
  r.els.editDetails.fire("click");
  await r.submit();
  assert.equal(r.posts[0].token, "tok-1");
});

test("invalid details never reach the network", async () => {
  const r = loadRegister({ responses: [ok] });
  r.controls.email.value = "nope";
  await r.submit();
  assert.equal(r.posts.length, 0);
  assert.match(r.els["e-email"].textContent, /valid email/);
});

/* ---------- retry on busy ---------- */

test("busy is retried once, and the second answer is used", async () => {
  const r = loadRegister({ responses: [{ status: 200, body: { ok: false, error: "busy" } }, ok] });
  await r.submit();
  assert.equal(r.posts.length, 2);
  assert.equal(r.els.payStep.hidden, false);
  assert.equal(r.els.regSubmit.disabled, false);
});

test("busy twice stops after one retry, shows the busy message and frees the button", async () => {
  const busy = { status: 200, body: { ok: false, error: "busy" } };
  const r = loadRegister({ responses: [busy, busy, busy] });
  await r.submit();
  assert.equal(r.posts.length, 2);
  assert.match(r.els.regAlert.textContent, /busy right now/);
  assert.equal(r.els.regSubmit.disabled, false);
});

/* ---------- pending_exists, and the lost-answer case ---------- */

test("pending_exists on a first attempt gives the normal message and a status link", async () => {
  const r = loadRegister({ responses: [{ status: 200, body: { ok: false, error: "pending_exists" } }] });
  await r.submit();
  assert.match(r.els.regAlert.textContent, /waiting for payment/);
  assert.doesNotMatch(r.els.regAlert.textContent, /first attempt/);
  assert.ok(r.els.regAlert.kids.some((k) => k.href === "registered.html#lookup"), "status link");
});

test("after a timed-out attempt, pending_exists says the first attempt may have gone through, with the lookup link", async () => {
  const r = loadRegister({ responses: [{ stall: true }, { status: 200, body: { ok: false, error: "pending_exists" } }] });
  r.form.fire("submit", { preventDefault() {} });
  await r.tick();
  assert.equal(r.els.regSubmit.disabled, true, "still waiting on the stalled body");
  r.timers[0](); // the 20 s abort fires while the body is being read
  await r.tick();
  assert.match(r.els.regAlert.textContent, /couldn't reach the server/);
  assert.equal(r.els.regSubmit.disabled, false, "a stalled body must not leave the button disabled");

  await r.submit();
  assert.match(r.els.regAlert.textContent, /Your first attempt may have gone through\. Wait 15 minutes, or check your status on the confirmation page\./);
  assert.doesNotMatch(r.els.regAlert.textContent, /tab where you started/);
  assert.ok(r.els.regAlert.kids.some((k) => k.href === "registered.html#lookup"), "link to registered.html#lookup");
});

test("an HTTP error is shown as a network problem and frees the button", async () => {
  const r = loadRegister({ responses: [{ status: 500, body: {} }] });
  await r.submit();
  assert.match(r.els.regAlert.textContent, /couldn't reach the server/);
  assert.equal(r.els.regSubmit.disabled, false);
});

/* ---------- old browsers ---------- */

test("without Unicode property escapes the form still shows and the name check still works", async () => {
  const r = loadRegister({ regexUnsupported: true, responses: [ok] });
  assert.equal(r.form.hidden, false);
  r.controls.name.value = "Asha 99";
  await r.submit();
  assert.equal(r.posts.length, 0);
  assert.match(r.els["e-name"].textContent, /full name/);
  r.controls.name.value = "Asha O'Neil-Rao";
  await r.submit();
  assert.equal(r.posts.length, 1);
});

/* ---------- ZAP 10024/10031 (R3-5): the form page never reads or reflects its query string ---------- */

test("register.js never reads the URL's query or hash, so nothing in it can reach an attribute", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "assets/js/register.js"), "utf8");
  assert.doesNotMatch(src, /location\.(search|hash)|URLSearchParams|document\.URL/);
});
