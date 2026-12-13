// Tests for the confirmation page (registered.html + assets/js/registered.js).
// Covers the Batch 1 client changes (A1) and findings B5 and B6 in SECURITY_AUDIT.md.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadRegistered } = require("./helpers/dom");

const HTML = fs.readFileSync(path.join(__dirname, "..", "registered.html"), "utf8");
const found = (status, firstName) => ({ status: 200, body: { ok: true, registered: true, firstName: firstName || "Asha", status: status || "" } });

/* ---------- regression ---------- */

test("calendar and WhatsApp links are still built", () => {
  const { els } = loadRegistered();
  assert.match(els.calBtn.href, /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
  assert.match(els.shareBtn.href, /^https:\/\/wa\.me\/\?text=.*hub\.example/);
});

test("a registered person without a status column sees a plain confirmation", async () => {
  const out = await loadRegistered({ response: found("") }).submit("asha@college.edu", "3210");
  assert.equal(out.textContent, "Asha, you're registered for NON HUB. ✓");
  assert.ok(out.classList.contains("ok"));
});

test("names from the server are shown as text, never as HTML", async () => {
  const out = await loadRegistered({ response: found("", "<img src=x onerror=alert(1)>") }).submit("a@b.co", "1234");
  assert.match(out.textContent, /^<img src=x onerror=alert\(1\)>, you're registered/);
});

/* ---------- A1 (client side of Batch 1) ---------- */

test("lookup sends the email and the last 4 digits, URL-encoded", async () => {
  const r = loadRegistered();
  await r.submit("a+b@college.edu", "3210");
  assert.equal(r.fetchCalls.length, 1);
  assert.match(r.fetchCalls[0], /[?&]action=verify&email=a%2Bb%40college\.edu&last4=3210$/);
});

test("lookup refuses to send without exactly 4 digits", async () => {
  for (const bad of ["", "321", "abcd", "32100"]) {
    const r = loadRegistered();
    const out = await r.submit("asha@college.edu", bad);
    assert.equal(r.fetchCalls.length, 0, "sent with last4=" + JSON.stringify(bad));
    assert.ok(out.classList.contains("err"));
  }
});

test("a rate-limited answer tells the person to wait", async () => {
  const out = await loadRegistered({ response: { status: 200, body: { ok: false, error: "rate_limited" } } }).submit("a@b.co", "1234");
  assert.match(out.textContent, /Too many checks/);
  assert.ok(out.classList.contains("warn"));
});

/* ---------- B5: payment status colour must not show unpaid as paid ---------- */

test("only clearly positive payment statuses are shown in the 'ok' style", async () => {
  const cases = {
    "Verified": "ok", "verified": "ok", " Paid ": "ok", "Confirmed": "ok", "Approved": "ok",
    "Payment verified": "ok", "Payment confirmed": "ok",
    "Unverified": "warn", "Not verified": "warn", "Not paid": "warn", "Unpaid": "warn",
    "Unconfirmed": "warn", "Not approved": "warn", "Pending": "warn", "Payment not confirmed": "warn", "Rejected": "warn"
  };
  for (const [status, tone] of Object.entries(cases)) {
    const out = await loadRegistered({ response: found(status) }).submit("asha@college.edu", "3210");
    assert.ok(out.classList.contains(tone), JSON.stringify(status) + " should be " + tone + ", got class " + out.className);
    assert.match(out.textContent, /Payment status: /);
  }
});

/* ---------- robustness: HTTP errors are errors ---------- */

test("an HTTP error response is never shown as registered", async () => {
  const out = await loadRegistered({ response: { status: 500, body: { ok: true, registered: true, firstName: "Asha" } } }).submit("asha@college.edu", "3210");
  assert.ok(out.classList.contains("err"));
  assert.doesNotMatch(out.textContent, /registered/);
});

/* ---------- B6: no email in the URL when JavaScript is off ---------- */

test("the lookup box ships hidden in the HTML, so it can't be submitted without JavaScript", () => {
  assert.match(HTML, /<div class="[^"]*\blookup\b[^"]*" id="lookup"[^>]*\shidden[\s>]/);
});

test("the page layout defaults to a single column for when the lookup stays hidden", () => {
  assert.match(HTML, /class="confirm__grid confirm__grid--single"/);
});

test("the lookup box is shown when the endpoint is configured", () => {
  const { els } = loadRegistered();
  assert.equal(els.lookup.hidden, false);
  assert.equal(els.grid.classList.contains("confirm__grid--single"), false);
});

test("the lookup box stays hidden without an endpoint, or when switched off", () => {
  for (const config of [{ counterEndpoint: "" }, { enableEmailCheck: false }]) {
    const { els } = loadRegistered({ config });
    assert.equal(els.lookup.hidden, true);
    assert.equal(els.grid.classList.contains("confirm__grid--single"), true);
  }
});
