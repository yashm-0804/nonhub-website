// assets/js/api.js: the one way to talk to the backend.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
// Objects made inside the VM have another Object prototype; compare them as plain JSON.
const j = (x) => JSON.parse(JSON.stringify(x));
const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "js", "api.js"), "utf8");

// responses: array of { status, body } | { stall: true } | { reject: true }. 20 s timers are recorded, short pauses run at once.
function load(responses, config) {
  const calls = [], timers = [], cleared = [];
  const queue = (responses || []).slice();
  const ctx = {
    AbortController, Promise, JSON, Math, Object, Error, encodeURIComponent,
    setTimeout(fn, ms) { if (ms >= 20000) { timers.push(fn); return timers.length; } setImmediate(fn); return 0; },
    clearTimeout(id) { cleared.push(id); },
    fetch(url, init) {
      calls.push({ url, init });
      const r = queue.shift() || { status: 200, body: { ok: true } };
      if (r.reject) return Promise.reject(new Error("offline"));
      const status = r.status || 200;
      return Promise.resolve({
        ok: status < 300, status,
        json: () => (r.stall ? new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("abort")))) : Promise.resolve(r.body))
      });
    }
  };
  ctx.window = ctx;
  ctx.NON_HUB = config === undefined ? { counterEndpoint: "https://x.test/exec" } : config;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: "api.js" });
  return { api: ctx.NonHubApi, calls, timers, cleared };
}

test("post sends text/plain JSON and returns the server's answer", async () => {
  const t = load([{ body: { ok: true, registrationId: "NH-ABC123" } }]);
  const res = await t.api.post({ action: "register", name: "A" });
  assert.deepEqual(res, { ok: true, registrationId: "NH-ABC123" });
  assert.equal(t.calls[0].url, "https://x.test/exec");
  assert.equal(t.calls[0].init.method, "POST");
  assert.equal(t.calls[0].init.headers["Content-Type"], "text/plain;charset=utf-8");
  assert.deepEqual(JSON.parse(t.calls[0].init.body), { action: "register", name: "A" });
  assert.ok(t.cleared.length >= 1, "the timeout is cleared once the body is read");
});

test("post retries once after 'busy', and only once", async () => {
  const t = load([{ body: { ok: false, error: "busy" } }, { body: { ok: true } }]);
  assert.deepEqual(j(await t.api.post({})), { ok: true });
  assert.equal(t.calls.length, 2);
  const t2 = load([{ body: { ok: false, error: "busy" } }, { body: { ok: false, error: "busy" } }, { body: { ok: true } }]);
  assert.equal((await t2.api.post({})).error, "busy");
  assert.equal(t2.calls.length, 2);
});

test("a timeout (stalled body) and a network failure both give {ok:false,error:'network'}, without retry", async () => {
  const t = load([{ stall: true }]);
  const p = t.api.post({});
  await new Promise((r) => setImmediate(r));
  assert.equal(t.timers.length, 1, "a 20 s timer is armed");
  t.timers[0]();
  assert.deepEqual(j(await p), { ok: false, error: "network" });
  const t2 = load([{ reject: true }]);
  assert.deepEqual(j(await t2.api.post({})), { ok: false, error: "network" });
  assert.equal(t2.calls.length, 1);
});

test("a bad HTTP status is a network error too", async () => {
  assert.deepEqual(j(await load([{ status: 500, body: {} }]).api.post({})), { ok: false, error: "network" });
});

test("without a counterEndpoint nothing is sent: not_connected", async () => {
  const t = load([], {});
  assert.deepEqual(j(await t.api.post({})), { ok: false, error: "not_connected" });
  assert.deepEqual(j(await t.api.get({ action: "count" })), { ok: false, error: "not_connected" });
  assert.equal(t.calls.length, 0);
});

test("get builds the query string in order and respects an endpoint that already has a '?'", async () => {
  const t = load([{ body: { count: 3 } }, { body: { count: 4 } }]);
  assert.deepEqual(j(await t.api.get({ action: "count", t: 5 })), { count: 3 });
  assert.equal(t.calls[0].url, "https://x.test/exec?action=count&t=5");
  assert.equal(t.calls[0].init.method, undefined);
  const t2 = load([{ body: {} }], { counterEndpoint: "https://x.test/exec?k=1" });
  await t2.api.get({ action: "count" });
  assert.equal(t2.calls[0].url, "https://x.test/exec?k=1&action=count");
});

test("get failures come back as network, never a rejection", async () => {
  assert.deepEqual(j(await load([{ reject: true }]).api.get({ action: "count" })), { ok: false, error: "network" });
});

test("messageFor: every code has its copy, 'busy' differs on the pay step, unknown codes give ''", () => {
  const { api } = load();
  assert.match(api.messageFor("busy"), /press Register again/);
  assert.match(api.messageFor("busy", "pay"), /Nothing was charged twice/);
  assert.equal(api.messageFor("already_registered"), "This email is already registered.");
  assert.equal(api.messageFor("network"), "We couldn't reach the server. Check your connection and try again.");
  assert.equal(api.messageFor("rate_limited"), "Too many attempts. Please try again later.");
  assert.equal(api.messageFor("rate_limited", "pay"), "Too many attempts. Please try again later.");
  assert.equal(api.messageFor("rate_limited", "lookup"), "Too many checks right now. Please try again later.");
  assert.match(api.messageFor("lookup_failed", "lookup"), /^Couldn't check right now/);
  assert.equal(api.messageFor("no_such_code"), "");
  ["full", "closed", "online_payment_unavailable", "payment_error", "not_verified", "not_found", "not_payable", "invalid_utr", "upi_unavailable", "not_connected", "invalid"]
    .forEach((c) => assert.ok(api.messageFor(c), c));
});

test("the request timeout outlasts Apps Script's 30 s limit (a shorter one reports failure while the server still finishes)", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "..", "assets/js/api.js"), "utf8");
  const ms = Number((src.match(/TIMEOUT_MS = (\d+)/) || [])[1]);
  assert.ok(ms > 30000, "TIMEOUT_MS is " + ms);
});
