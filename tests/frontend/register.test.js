// Behaviour of assets/js/register.js, run in a VM with the fake DOM from tests/helpers/dom.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadRegister } = require("../helpers/dom");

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

/* ---------- R5: the dead pending_exists / lost-answer branch is gone (the server never sends pending_exists) ---------- */

test("rate_limited is shown, and a code from an old backend that the page no longer knows gets the generic message", async () => {
  const r = loadRegister({ responses: [{ status: 200, body: { ok: false, error: "rate_limited" } }, { status: 200, body: { ok: false, error: "pending_exists" } }] });
  await r.submit();
  assert.match(r.els.regAlert.textContent, /Too many attempts/);
  await r.submit();
  assert.match(r.els.regAlert.textContent, /Some details need another look/);
  assert.equal(r.els.regSubmit.disabled, false);
});

test("a timed-out register request shows the network message and frees the button (no 'lost answer' state any more)", async () => {
  const r = loadRegister({ responses: [{ stall: true }] });
  r.form.fire("submit", { preventDefault() {} });
  await r.tick();
  assert.equal(r.els.regSubmit.disabled, true, "still waiting on the stalled body");
  r.timers[0](); // the 20 s abort fires while the body is being read
  await r.tick();
  assert.match(r.els.regAlert.textContent, /couldn't reach the server/);
  assert.equal(r.els.regSubmit.disabled, false, "a stalled body must not leave the button disabled");
});

test("already_registered still gets the status link", async () => {
  const r = loadRegister({ responses: [{ status: 200, body: { ok: false, error: "already_registered" } }] });
  await r.submit();
  assert.match(r.els.regAlert.textContent, /already registered/);
  assert.ok(r.els.regAlert.kids.some((k) => k.href === "registered.html#lookup"), "status link");
});

/* ---------- R5 CR-2: 'busy' on the pay / UPI step must not tell the person to press Register ---------- */

const PAY_SESSION = Object.assign({}, SAVED, { razorpay: true });
const BUSY = { status: 200, body: { ok: false, error: "busy" } };

test("CR-2 pay step: busy says the server is busy, nothing was charged twice, wait and try again (no 'Register')", async () => {
  const r = loadRegister({ session: PAY_SESSION, responses: [BUSY, BUSY] });
  r.ctx.Razorpay = function () {};
  r.els.payBtn.fire("click");
  await r.tick();
  assert.equal(r.posts.length, 2, "one automatic retry");
  assert.equal(r.payAlert.textContent, "The server is busy. Nothing was charged twice \u2014 wait a minute and try again.");
  assert.doesNotMatch(r.payAlert.textContent, /Register/);
  assert.equal(r.els.payBtn.disabled, false);
});

test("CR-2 UPI step: the same busy message", async () => {
  const r = loadRegister({ session: SAVED, responses: [BUSY, BUSY] });
  r.els["f-utr"].value = "412345678901";
  r.els.utrForm.fire("submit", { preventDefault() {} });
  await r.tick();
  assert.equal(r.payAlert.textContent, "The server is busy. Nothing was charged twice \u2014 wait a minute and try again.");
  assert.equal(r.els.utrBtn.disabled, false);
});

test("CR-2 register step keeps its own wording (Register again)", async () => {
  const r = loadRegister({ responses: [BUSY, BUSY] });
  await r.submit();
  assert.match(r.els.regAlert.textContent, /press Register again/);
});

/* ---------- R5 CR-1: pending_capture ---------- */

function payThrough(confirmBody) {
  const r = loadRegister({ session: PAY_SESSION, responses: [
    { status: 200, body: { ok: true, orderId: "order_ABC123", amount: 49900, currency: "INR", keyId: "rzp_test_x" } },
    { status: 200, body: confirmBody }] });
  let opts = null;
  r.ctx.Razorpay = function (o) { opts = o; this.on = function () {}; this.open = function () {}; };
  r.els.payBtn.fire("click");
  return r.tick().then(() => {
    opts.handler({ razorpay_order_id: "order_ABC123", razorpay_payment_id: "pay_ABC123", razorpay_signature: "a".repeat(64) });
    return r.tick();
  }).then(() => r);
}

test("CR-1 confirm answers pending_capture: go to registered.html with s=processing, no error shown", async () => {
  const r = await payThrough({ ok: true, status: "Payment processing", code: "pending_capture", registrationId: "NH-ABC123" });
  assert.equal(r.ctx.location.href, "registered.html?ref=NH-ABC123&s=processing");
  assert.doesNotMatch(r.payAlert.textContent, /couldn't confirm/);
  assert.equal(r.store.nonhub_reg_session, undefined, "the saved payment step is cleared");
});

test("CR-1 confirm Paid still goes to s=paid; not_verified still shows the 'we check every payment' message", async () => {
  const paid = await payThrough({ ok: true, status: "Paid", registrationId: "NH-ABC123" });
  assert.equal(paid.ctx.location.href, "registered.html?ref=NH-ABC123&s=paid");
  const bad = await payThrough({ ok: false, error: "not_verified" });
  assert.match(bad.payAlert.textContent, /couldn't confirm the payment yet/);
  assert.equal(bad.ctx.location.href, "");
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
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "..", "assets/js/register.js"), "utf8");
  assert.doesNotMatch(src, /location\.(search|hash)|URLSearchParams|document\.URL/);
});

/* ---------- R5 (round-4 rating): a visible 'Sending…' state, non-ASCII e-mail, the duplicate-email hint ---------- */
const fs = require("node:fs");
const path = require("node:path");
const REG_HTML = fs.readFileSync(path.join(__dirname, "..", "..", "register.html"), "utf8");
const CSS = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "css", "style.css"), "utf8");

test("Sending…: the Register, Pay and I've-paid buttons each carry a 'Sending…' label that the busy state reveals", () => {
  for (const id of ["regSubmit", "payBtn", "utrBtn"]) {
    const m = new RegExp('<button[^>]*id="' + id + '"[^>]*>([\\s\\S]*?)</button>').exec(REG_HTML);
    assert.ok(m, id);
    assert.match(m[1], /<span class="btn__sending">Sending…<\/span>/, id + " has the Sending… label");
    assert.match(m[1], /<span class="btn__label">/, id + " wraps its normal label");
  }
  assert.match(CSS, /\.btn__sending\s*\{\s*display:\s*none/);
  assert.match(CSS, /\.btn\.is-busy \.btn__sending\s*\{\s*display:\s*inline/);
  assert.match(CSS, /\.btn\.is-busy \.btn__label\s*\{\s*display:\s*none/);
});

test("Sending…: Register is aria-busy and is-busy while the request is in flight, and both are cleared afterwards", async () => {
  const r = loadRegister({ responses: [{ stall: true }] });
  r.form.fire("submit", { preventDefault() {} });
  await r.tick();
  assert.equal(r.els.regSubmit.disabled, true);
  assert.equal(r.els.regSubmit.attrs["aria-busy"], "true");
  assert.ok(r.els.regSubmit.classList.contains("is-busy"));
  r.timers[0]();
  await r.tick();
  assert.equal(r.els.regSubmit.attrs["aria-busy"], "false");
  assert.ok(!r.els.regSubmit.classList.contains("is-busy"));
});

test("Sending…: Pay and I've paid are aria-busy while their request is in flight", async () => {
  const p = loadRegister({ session: PAY_SESSION, responses: [{ stall: true }] });
  p.ctx.Razorpay = function () {};
  p.els.payBtn.fire("click");
  await p.tick();
  assert.equal(p.els.payBtn.attrs["aria-busy"], "true");
  const u = loadRegister({ session: SAVED, responses: [{ stall: true }] });
  u.els["f-utr"].value = "412345678901";
  u.els.utrForm.fire("submit", { preventDefault() {} });
  await u.tick();
  assert.equal(u.els.utrBtn.attrs["aria-busy"], "true");
  u.timers[0]();
  await u.tick();
  assert.equal(u.els.utrBtn.attrs["aria-busy"], "false");
});

test("non-ASCII e-mail is refused in the browser with a clear message, and nothing is sent", async () => {
  const r = loadRegister({ responses: [ok] });
  r.controls.email.value = "ａsha@college.edu";
  await r.submit();
  assert.equal(r.posts.length, 0);
  assert.equal(r.els["e-email"].textContent, "Use an email address with plain English letters, digits and symbols only (no accented or other characters).");
  r.controls.email.value = "asha@college.edu";
  await r.submit();
  assert.equal(r.posts.length, 1);
});

test("the pay step always offers a generic 'check your status first' link (no per-email signal from the server)", async () => {
  const fs = require("node:fs");
  const html = fs.readFileSync(require("node:path").join(__dirname, "..", "..", "register.html"), "utf8");
  assert.match(html, /id="payStep"[\s\S]*?Registered with this email before\? <a href="registered\.html#lookup">Check your status<\/a>/);
  const r = loadRegister({ responses: [{ status: 200, body: Object.assign({}, ok.body, { sameEmail: true }) }] });
  await r.submit();
  assert.equal(r.payAlert.hidden, true, "a stray sameEmail field is ignored");
});

test("if a shared module (api/rules/store) fails to load, the form stays hidden and an alert explains (no unhandled form)", () => {
  const fs = require("node:fs"), path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "assets/js/register.js"), "utf8");
  const guard = src.indexOf("if (!Api || !Rules || !Store)"), reveal = src.indexOf("form.hidden = false");
  assert.ok(guard > -1 && reveal > -1 && guard < reveal, "the module check must come before the form is revealed");
  const html = fs.readFileSync(path.join(__dirname, "..", "..", "register.html"), "utf8");
  assert.match(html, /<form id="regForm"[^>]*method="post"/, "a native submit must never put personal data in the URL");
});

/* ---------- a payment step saved before a price change ---------- */

test("a payment step saved at an old price shows today's fee (event.fee), not the saved amount", () => {
  const r = loadRegister({ session: Object.assign({}, PAY_SESSION, { amount: 499 }), config: { event: { fee: "₹49" } } });
  assert.equal(r.els.payAmount.textContent, "₹49");
  assert.equal(r.els.payBtnAmount.textContent, "₹49");
  assert.equal(r.els.upiAmount.textContent, "₹49");
  assert.equal(JSON.parse(r.store.nonhub_reg_session).amount, 49, "the saved step is corrected too");
});

test("Pay corrects the shown amount to the order's exact amount from the server", async () => {
  const r = loadRegister({ session: Object.assign({}, PAY_SESSION, { amount: 49 }), config: { event: { fee: "₹49" } },
    responses: [{ status: 200, body: { ok: true, orderId: "order_ABC123", amount: 9900, currency: "INR", keyId: "rzp_test_x" } }] });
  r.ctx.Razorpay = function () { this.on = function () {}; this.open = function () {}; };
  r.els.payBtn.fire("click");
  await r.tick();
  assert.equal(r.els.payBtnAmount.textContent, "₹99");
  assert.equal(JSON.parse(r.store.nonhub_reg_session).amount, 99);
});

test("the register request carries the mentor answer (empty when left blank) and the form still submits without it", async () => {
  const r = loadRegister({ responses: [ok] });
  await r.submit();
  assert.equal(r.posts[0].expect, "");
  assert.equal(r.els.payStep.hidden, false, "blank is fine: on to the payment step");
});
