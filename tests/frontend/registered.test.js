// Tests for the confirmation page (registered.html + assets/js/registered.js).
// Covers the Batch 1 client changes (A1) and findings B5 and B6 of the 2026-12-12 security audit (in git history).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadRegistered } = require("../helpers/dom");

const HTML = fs.readFileSync(path.join(__dirname, "..", "..", "registered.html"), "utf8");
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

test("R5: s=processing is a known status with neutral wording: received and confirming, never verified/confirmed, no calendar or share", () => {
  const e = loadRegistered({ search: "?ref=NH-ABC123&s=processing" }).els;
  assert.equal(e.rid.textContent, "NH-ABC123");
  const text = e.confirmTitle.firstChild.nodeValue + e.confirmPill.textContent + e.confirmLead.textContent + e.nextOne.textContent;
  assert.match(text, /Payment received/);
  assert.match(e.confirmLead.textContent, /confirming with Razorpay/);
  assert.match(e.confirmLead.textContent, /email shortly/);
  assert.doesNotMatch(text, /verified|confirmed|you're in|you are in/i);
  assert.notEqual(e.calBtn.hidden, false);
  assert.notEqual(e.shareBtn.hidden, false);
  for (const search of ["?s=processing", "?ref=NH-ABC12&s=processing"]) {
    assert.equal(loadRegistered({ search }).els.confirmTitle.firstChild.nodeValue, "", "neutral without a valid ref: " + search);
  }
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

/* ---------- R4: skip link, lookup focus, calendar/share only when paid ---------- */

test("calendar and share buttons ship hidden and show only for s=paid", () => {
  assert.match(HTML, /id="calBtn"[^>]*hidden/);
  assert.match(HTML, /id="shareBtn"[^>]*hidden/);
  assert.equal(loadRegistered({ search: "?ref=NH-ABC123&s=paid" }).els.calBtn.hidden, false);
  assert.equal(loadRegistered({ search: "?ref=NH-ABC123&s=paid" }).els.shareBtn.hidden, false);
  // The fake DOM ships both buttons hidden, like the HTML.
  for (const search of ["?ref=NH-ABC123&s=submitted", "", "?s=paid"]) {
    const r = loadRegistered({ search });
    assert.notEqual(r.els.calBtn.hidden, false, "calendar visible for " + JSON.stringify(search));
    assert.notEqual(r.els.shareBtn.hidden, false, "share visible for " + JSON.stringify(search));
  }
});

test("lookup that reports a verified payment reveals the calendar and share buttons", async () => {
  const r = loadRegistered({ search: "?ref=NH-ABC123&s=submitted", response: found("Verified") });
  r.els.calBtn.hidden = true; r.els.shareBtn.hidden = true;
  await r.submit("asha@college.edu", "3210");
  assert.equal(r.els.calBtn.hidden, false);
  const w = loadRegistered({ search: "?ref=NH-ABC123&s=submitted", response: found("Pending") });
  w.els.calBtn.hidden = true;
  await w.submit("asha@college.edu", "3210");
  assert.equal(w.els.calBtn.hidden, true);
});

test("an invalid lookup field gets focus, aria-invalid and aria-describedby", async () => {
  const r = loadRegistered();
  await r.submit("not-an-email", "3210");
  assert.equal(r.els.lookupEmail.focused, true);
  assert.equal(r.els.lookupEmail.attrs["aria-invalid"], "true");
  assert.equal(r.els.lookupEmail.attrs["aria-describedby"], "lookupResult");
  r.els.lookupEmail.focused = false;
  await r.submit("asha@college.edu", "12");
  assert.equal(r.els.lookupLast4.focused, true);
  assert.equal(r.els.lookupLast4.attrs["aria-invalid"], "true");
  assert.equal(r.els.lookupEmail.attrs["aria-invalid"], undefined, "cleared on the next attempt");
  assert.equal(r.fetchCalls.length, 0);
});

test("the mismatch message is one sentence plus what to do", async () => {
  const out = await loadRegistered().submit("asha@college.edu", "3210");
  assert.equal(out.textContent, "We couldn't find a registration for those details. Check they match the ones you used on the form, then try again.");
});

test("every page has a skip link to #main and a matching target", () => {
  for (const f of ["index.html", "register.html", "registered.html", "404.html"]) {
    const h = fs.readFileSync(path.join(__dirname, "..", "..", f), "utf8");
    assert.match(h, /<body[^>]*>\s*<a class="skip-link" href="#main">Skip to content<\/a>/, f);
    assert.match(h, /<main[^>]*id="main"/, f);
  }
});

test("the zero counter lines are hidden until main.js shows them", () => {
  for (const f of ["index.html", "register.html"]) {
    const h = fs.readFileSync(path.join(__dirname, "..", "..", f), "utf8");
    const lines = h.split("\n").filter((l) => /registered so far/.test(l));
    assert.ok(lines.length >= 1);
    for (const l of lines) assert.match(l, /data-hide-zero hidden/, f);
  }
});

/* ---------- WhatsApp invite message ---------- */

const inviteOf = (config) => decodeURIComponent(loadRegistered({ config }).els.shareBtn.href.replace("https://wa.me/?text=", ""));
const EVENT = { name: "NON HUB", title: "Tech Workshop", startISO: "2027-01-02T00:00:00+05:30", dateLabel: "Sat, 2 Jan 2027",
  timeTBA: true, timeLabel: "Time announced soon", city: "Online", venue: "Online", fee: "₹49" };
const MASTER = { name: "Saurabh Tiwari", role: "Senior Software Engineer", org: "Walmart Global Tech India" };

test("the invite names the session, the mentor, the date, that it's online, the fee and the link, one fact per line", () => {
  const m = inviteOf({ event: EVENT, masters: [MASTER] });
  assert.match(m, /^Hey! I just registered for the \*NON HUB Tech Workshop\* by Nexus of Nerds/);
  assert.match(m, /\n🎓 Live session with \*Saurabh Tiwari\*, Senior Software Engineer at Walmart Global Tech India\n/);
  assert.match(m, /\n📅 Sat, 2 Jan 2027 · time announced soon\n/);
  assert.match(m, /\n💻 Online, join from anywhere\n/);
  assert.match(m, /\n🎟️ ₹49 one-time fee\n/);
  assert.match(m, /\nhttps:\/\/hub\.example\/$/);
});

test("the invite follows config: a fixed time and a new fee show up without code changes", () => {
  const m = inviteOf({ event: Object.assign({}, EVENT, { timeTBA: false, timeLabel: "6:00 – 8:00 PM IST", fee: "₹99" }), masters: [MASTER] });
  assert.match(m, /📅 Sat, 2 Jan 2027 · 6:00 – 8:00 PM IST/);
  assert.match(m, /🎟️ ₹99 one-time fee/);
  assert.doesNotMatch(m, /announced soon/);
});

test("the invite still reads well with no Master and no fee in config", () => {
  const m = inviteOf({ event: { name: "NON HUB", city: "Online" }, masters: [] });
  assert.doesNotMatch(m, /undefined|Live session with|one-time fee/);
  assert.match(m, /\*NON HUB\*/);
});
