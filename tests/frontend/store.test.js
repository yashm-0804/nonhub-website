// assets/js/store.js: the single owner of browser state.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "js", "store.js"), "utf8");

function area(data, broken) {
  const guard = () => { if (broken) throw new Error("blocked"); };
  return { getItem: (k) => { guard(); return k in data ? data[k] : null; }, setItem: (k, v) => { guard(); data[k] = String(v); }, removeItem: (k) => { guard(); delete data[k]; } };
}
function load(broken) {
  const session = {}, local = {};
  const ctx = { JSON, String, sessionStorage: area(session, broken), localStorage: area(local, broken) };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: "store.js" });
  return { store: ctx.NonHubStore, session, local };
}

test("draft and session use the existing sessionStorage keys", () => {
  const { store, session } = load();
  assert.equal(store.getDraft(), null);
  store.setDraft({ name: "Asha" });
  store.setSession({ registrationId: "NH-ABC123", token: "t" });
  assert.deepEqual(JSON.parse(session.nonhub_reg_draft), { name: "Asha" });
  assert.deepEqual(store.getSession(), { registrationId: "NH-ABC123", token: "t" });
  store.clearDraft();
  assert.equal(store.getDraft(), null);
  assert.ok(store.getSession());
  store.setDraft({ a: "b" });
  store.clearRegistration();
  assert.equal(store.getDraft(), null);
  assert.equal(store.getSession(), null);
});

test("count, motion and sound use localStorage with the existing keys", () => {
  const { store, local } = load();
  assert.equal(store.getCount(), null);
  store.setCount(42);
  assert.equal(local.nonhub_count, "42");
  assert.equal(store.getCount(), "42");
  store.setMotion("still"); store.setSound("off");
  assert.equal(local.nonhub_motion, "still"); assert.equal(local.nonhub_sound, "off");
  assert.equal(store.getMotion(), "still"); assert.equal(store.getSound(), "off");
});

test("corrupt JSON reads as empty, and blocked storage never throws", () => {
  const { store, session } = load();
  session.nonhub_reg_session = "{not json";
  assert.equal(store.getSession(), null);
  const b = load(true).store;
  assert.equal(b.getDraft(), null); assert.equal(b.getCount(), null);
  assert.doesNotThrow(() => { b.setDraft({}); b.setSession({}); b.setCount(1); b.clearRegistration(); b.setMotion("x"); b.setSound("on"); });
});
