// Behavioural tests for assets/js/main.js: the registration counter, its polling, and the register links.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { fakeEl, runModules } = require("../helpers/dom");

const SCRIPT = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "js", "main.js"), "utf8");

// Loads main.js with a fake DOM, fake timers (fire them by hand) and a scripted fetch.
// opts.counts: array of numbers (a number is a good answer, "fail" a rejected request).
function loadMain(opts) {
  opts = opts || {};
  const sel = { "[data-counter]": [fakeEl("c1"), fakeEl("c2")], "[data-hide-zero]": [fakeEl("hz", { hidden: true })], "[data-register]": [fakeEl("r1"), fakeEl("r2")] };
  sel["[data-register]"].forEach((el) => { el.dataset = {}; });
  const answers = (opts.counts || [5]).slice();
  const timers = [];
  const store = {};
  if (opts.cached != null) store.nonhub_count = String(opts.cached);
  const fetched = [];
  const events = [];
  const docListeners = {};
  const warn = [];
  const ctx = {
    console: { log() {}, warn: (...a) => warn.push(a.join(" ")), error() {} },
    Promise, JSON, Number, Math, Date, Array, Object, String, Error, CustomEvent: class { constructor(t, i) { this.type = t; this.detail = i && i.detail; } },
    setTimeout(fn, ms) { timers.push({ fn, ms, live: true }); return timers.length; },
    clearTimeout(id) { if (timers[id - 1]) timers[id - 1].live = false; },
    setInterval() { return 0; }, clearInterval() {},
    requestAnimationFrame(fn) { fn(1e9); },
    matchMedia: () => ({ matches: true }), // reduced motion: the counter paints at once
    innerHeight: 800,
    addEventListener() {},
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    fetch(url) {
      fetched.push(url);
      const a = answers.length > 1 ? answers.shift() : answers[0];
      if (a === "fail") return Promise.reject(new Error("net"));
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ count: a, payments: { upi: true } }) });
    },
    document: {
      hidden: false,
      body: fakeEl("body"),
      documentElement: fakeEl("html"),
      querySelectorAll: (s) => sel[s] || [],
      getElementById: () => null,
      addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
      dispatchEvent(ev) { events.push(ev); return true; }
    }
  };
  ctx.window = ctx;
  ctx.NON_HUB = Object.assign({ counterEndpoint: "https://script.google.com/macros/s/TEST/exec", refreshSeconds: 60 }, opts.config || {});
  vm.createContext(ctx);
  runModules(ctx, ["store.js", "api.js"]);
  vm.runInContext(SCRIPT, ctx, { filename: "main.js" });
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  const pending = () => timers.filter((t) => t.live);
  // fire the newest pending poll timer, then let the refresh settle
  const fire = async () => { const t = pending().pop(); t.live = false; t.fn(); await flush(); };
  return { sel, ctx, timers, pending, fire, flush, fetched, events, store, warn, doc: ctx.document, docListeners };
}

test("counter renders the count and shows the hide-zero lines", async () => {
  const m = loadMain({ counts: [42] });
  await m.flush();
  assert.equal(m.sel["[data-counter]"][0].textContent, "42");
  assert.equal(m.sel["[data-counter]"][1].textContent, "42");
  assert.equal(m.sel["[data-hide-zero]"][0].hidden, false);
  assert.equal(m.store.nonhub_count, "42");
});

test("a count of 0 keeps the counter lines hidden", async () => {
  const m = loadMain({ counts: [0] });
  await m.flush();
  assert.equal(m.sel["[data-hide-zero]"][0].hidden, true);
});

test("the line appears once the count reaches 1", async () => {
  const m = loadMain({ counts: [0, 1] });
  await m.flush();
  assert.equal(m.sel["[data-hide-zero]"][0].hidden, true);
  await m.fire();
  assert.equal(m.sel["[data-hide-zero]"][0].hidden, false);
});

test("a cached count paints before the network answers, and 0 stays hidden", async () => {
  const m = loadMain({ cached: 7, counts: [7] });
  assert.equal(m.sel["[data-counter]"][0].textContent, "7");
  assert.equal(m.sel["[data-hide-zero]"][0].hidden, false);
  const z = loadMain({ cached: 0, counts: [0] });
  assert.equal(z.sel["[data-hide-zero]"][0].hidden, true);
});

test("polls no faster than once a minute, even if config asks for less", async () => {
  const m = loadMain({ counts: [3], config: { refreshSeconds: 5 } });
  await m.flush();
  assert.equal(m.pending().length, 1);
  assert.ok(m.pending()[0].ms >= 60000, "interval " + m.pending()[0].ms);
});

test("polling stops while the tab is hidden and resumes when it is visible", async () => {
  const m = loadMain({ counts: [3] });
  await m.flush();
  assert.equal(m.pending().length, 1);
  m.doc.hidden = true;
  m.docListeners.visibilitychange.forEach((fn) => fn());
  assert.equal(m.pending().length, 0, "timer cleared");
  const before = m.fetched.length;
  m.doc.hidden = false;
  m.docListeners.visibilitychange.forEach((fn) => fn());
  await m.flush();
  assert.equal(m.pending().length, 1, "polling rescheduled");
  assert.equal(m.fetched.length, before, "a recent good answer is not refetched on return");
});

test("a poll that comes due while the tab is hidden does not reschedule", async () => {
  const m = loadMain({ counts: [3] });
  await m.flush();
  m.doc.hidden = true;
  const t = m.timers[m.timers.length - 1];
  t.live = true; t.fn(); await m.flush();
  assert.equal(m.pending().length, 0);
});

test("errors back off: each failure doubles the wait, capped at 10 minutes", async () => {
  const m = loadMain({ counts: ["fail"] });
  await m.flush();
  const waits = [m.pending()[0].ms];
  for (let i = 0; i < 6; i++) { await m.fire(); waits.push(m.pending()[0].ms); }
  assert.deepEqual(waits.slice(0, 4), [120000, 240000, 480000, 600000]);
  assert.ok(waits.every((w) => w <= 600000));
  assert.ok(m.warn.length >= 2);
});

test("a good answer after failures returns polling to the base interval", async () => {
  const m = loadMain({ counts: ["fail", "fail", 9] });
  await m.flush();
  await m.fire();
  await m.fire();
  assert.equal(m.pending()[0].ms, 60000);
});

test("without a working endpoint the counter falls back to the configured number", async () => {
  const m = loadMain({ counts: ["fail"], config: { fallbackCount: 12 } });
  await m.flush();
  assert.equal(m.sel["[data-counter]"][0].textContent, "12");
});

test("each good answer is announced on document as nonhub:count with the payload", async () => {
  const m = loadMain({ counts: [8] });
  await m.flush();
  assert.equal(m.events.length, 1);
  assert.equal(m.events[0].type, "nonhub:count");
  assert.equal(m.events[0].detail.count, 8);
  assert.deepEqual(m.events[0].detail.payments, { upi: true });
});

test("a malformed answer counts as a failure", async () => {
  const m = loadMain({ counts: [8] });
  m.ctx.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ count: "many" }) });
  await m.ctx.NON_HUB_API.refresh();
  assert.equal(m.events.length, 1, "only the first (good) answer was announced");
  assert.ok(m.pending()[0].ms >= 60000);
});

test("register links point to registerUrl, defaulting to register.html", () => {
  const a = loadMain({ counts: [1] });
  assert.ok(a.sel["[data-register]"].every((el) => el.href === "register.html"));
  const b = loadMain({ counts: [1], config: { registerUrl: "https://x.example/r" } });
  assert.ok(b.sel["[data-register]"].every((el) => el.href === "https://x.example/r"));
});

test("when seats run out the register buttons say so", async () => {
  const m = loadMain({ counts: [100], config: { seatLimit: 100 } });
  await m.flush();
  assert.ok(m.sel["[data-register]"].every((el) => /waitlist/.test(el.textContent)));
});
