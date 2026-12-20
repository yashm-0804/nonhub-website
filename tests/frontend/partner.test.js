// Community-partner tracking links: ?p=<code> is remembered for 30 days (store.js) and sent with the registration.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { loadRegister } = require("../helpers/dom");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "js", "store.js"), "utf8");
function load(now) {
  const local = {};
  const ctx = { JSON, String, Number, localStorage: { getItem: (k) => (k in local ? local[k] : null), setItem: (k, v) => { local[k] = String(v); }, removeItem: (k) => { delete local[k]; } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, Date: { now: () => now.t } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { store: ctx.NonHubStore, local };
}

test("?p=<code> is captured (lower-cased), and utm_source works as a fallback", () => {
  const now = { t: 1e12 };
  const { store, local } = load(now);
  assert.equal(store.capturePartner("?p=GDG-Delhi"), "gdg-delhi");
  assert.equal(store.getPartner(), "gdg-delhi");
  assert.equal(JSON.parse(local.nonhub_partner).code, "gdg-delhi");
  assert.equal(load(now).store.capturePartner("?utm_source=tg-coders&utm_medium=post"), "tg-coders");
});

test("invalid codes are ignored and never overwrite a good one", () => {
  const now = { t: 1e12 };
  const { store } = load(now);
  store.capturePartner("?p=gdg-delhi");
  for (const bad of ["?p=", "?p=a", "?p=%3Dcmd", "?p=two%20words", "?p=" + "x".repeat(41), "?p=%E0%A4", "?other=1", ""]) {
    assert.equal(store.capturePartner(bad), "", bad);
  }
  assert.equal(store.getPartner(), "gdg-delhi");
});

test("the last partner link wins, and the code is forgotten after 30 days", () => {
  const now = { t: 1e12 };
  const { store } = load(now);
  store.capturePartner("?p=first-club");
  now.t += 86400000;
  store.capturePartner("?p=second-club");
  assert.equal(store.getPartner(), "second-club");
  now.t += 29 * 86400000;
  assert.equal(store.getPartner(), "second-club", "29 days later: still credited");
  now.t += 2 * 86400000;
  assert.equal(store.getPartner(), "", "31 days later: forgotten");
});

test("register sends the remembered partner with the registration (and nothing when there is none)", async () => {
  const ok = { status: 200, body: { ok: true, registrationId: "NH-ABC234", token: "a".repeat(64), amount: 499, razorpay: false, upi: true } };
  const withP = loadRegister({ responses: [ok], local: { nonhub_partner: JSON.stringify({ code: "gdg-delhi", at: Date.now() }) } });
  await withP.submit();
  assert.equal(withP.posts[0].action, "register");
  assert.equal(withP.posts[0].partner, "gdg-delhi");
  const without = loadRegister({ responses: [ok] });
  await without.submit();
  assert.equal("partner" in without.posts[0], false);
});

test("main.js captures the code on every page and removes p= from the address bar", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "js", "main.js"), "utf8");
  assert.match(src, /Store\.capturePartner\(location\.search\)/);
  assert.match(src, /history\.replaceState/);
  for (const p of ["index.html", "register.html", "registered.html"]) {
    const html = fs.readFileSync(path.join(__dirname, "..", "..", p), "utf8");
    assert.ok(html.indexOf("assets/js/store.js") > -1 && html.indexOf("assets/js/store.js") < html.indexOf("assets/js/main.js"), p + ": store.js loads before main.js");
  }
});
