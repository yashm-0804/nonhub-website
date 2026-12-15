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

test("lookup POSTs email and last 4 as a text/plain JSON body, never in the URL", async () => {
  const r = loadRegistered();
  await r.submit("a+b@college.edu", "3210");
  assert.equal(r.fetchCalls.length, 1);
  assert.equal(r.fetchCalls[0], "https://script.google.com/macros/s/TEST/exec");
  assert.doesNotMatch(r.fetchCalls[0], /email|last4|college|3210/);
  assert.equal(r.fetchOpts[0].method, "POST");
  assert.match(r.fetchOpts[0].headers["Content-Type"], /^text\/plain/);
  assert.deepEqual(JSON.parse(r.fetchOpts[0].body), { action: "verify", email: "a+b@college.edu", last4: "3210" });
  assert.ok(r.fetchOpts[0].signal, "request has a timeout signal");
});

test("a busy answer is retried once, then shown", async () => {
  const r = loadRegistered({ response: { status: 200, body: { ok: false, error: "busy" } } });
  r.els.lookupEmail.value = "a@b.co"; r.els.lookupLast4.value = "1234";
  r.els.lookupForm.fire("submit", { preventDefault() {} });
  for (let i = 0; i < 10; i++) await new Promise((x) => setImmediate(x));
  assert.equal(r.fetchCalls.length, 1, "retry waits before the second call");
  await new Promise((x) => setTimeout(x, 2300));
  assert.equal(r.fetchCalls.length, 2);
  assert.ok(r.els.lookupResult.classList.contains("err"));
});

/* ---------- F18: forged or missing params never say "You're in" ---------- */

test("no params, a bad ref or an unknown status stay neutral", () => {
  for (const search of ["", "?ref=NH-ABC123", "?s=paid", "?ref=NH-ABC12&s=paid", "?ref=nh-abc123&s=yes", "?ref=NH-ABC123&s=%3Cb%3E"]) {
    const { els } = loadRegistered({ search });
    assert.equal(els.confirmTitle.firstChild.nodeValue, "", "title touched for " + search);
    assert.equal(els.confirmPill.textContent, "", search);
    assert.equal(els[".check"].hidden, true);
    assert.equal(els.counterRemoved, true);
  }
});

test("a well-formed ref with s=paid says payment received, never 'verified' (the URL can be forged); s=submitted says received", () => {
  const paid = loadRegistered({ search: "?ref=NH-ABC123&s=paid" }).els;
  assert.match(paid.confirmTitle.firstChild.nodeValue, /Payment received/);
  assert.doesNotMatch(paid.confirmPill.textContent + paid.confirmLead.textContent, /verified|confirmed/i);
  assert.equal(paid.rid.textContent, "NH-ABC123");
  const sub = loadRegistered({ search: "?ref=NH-ABC123&s=submitted" }).els;
  assert.match(sub.confirmTitle.firstChild.nodeValue, /received/i);
  assert.doesNotMatch(sub.confirmTitle.firstChild.nodeValue, /in\./);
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
