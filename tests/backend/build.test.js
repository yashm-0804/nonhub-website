// apps-script/Code.gs is GENERATED from apps-script/src/*.gs by tools/build-gs.js. The deploy artifact is that one pasted file,
// so these tests make sure it can never drift from the source, and that the single-file / Apps Script V8 rules hold.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { build, SRC_DIR, OUT } = require("../../tools/build-gs");
const { loadGas } = require("../helpers/gas");

const srcFiles = () => fs.readdirSync(SRC_DIR).filter((f) => f.endsWith(".gs")).sort();

test("Code.gs is exactly a fresh build of apps-script/src (run `node tools/build-gs.js` after editing src)", () => {
  assert.equal(fs.readFileSync(OUT, "utf8"), build());
});

test("Code.gs carries the generated banner, and @OnlyCurrentDoc stays the very first line", () => {
  const text = fs.readFileSync(OUT, "utf8");
  assert.match(text, /^\/\*\* @OnlyCurrentDoc \*\//);
  assert.match(text, /GENERATED from apps-script\/src by tools\/build-gs\.js — edit the src files, then run `node tools\/build-gs\.js`/);
});

test("src files are numbered, in order, and each one stays small enough to read", () => {
  const files = srcFiles();
  assert.ok(files.length >= 10, files.join());
  for (const f of files) {
    assert.match(f, /^\d\d-[a-z-]+\.gs$/, f);
    const n = fs.readFileSync(path.join(SRC_DIR, f), "utf8").split("\n").length;
    assert.ok(n <= 300, f + " has " + n + " lines");
  }
});

test("src is plain Apps Script V8 global scope: no modules, no require, no Node-only globals", () => {
  for (const f of srcFiles()) {
    const text = fs.readFileSync(path.join(SRC_DIR, f), "utf8");
    assert.ok(!/^\s*(import|export)\s/m.test(text), f + " uses a module keyword");
    assert.ok(!/\brequire\(|module\.exports|\bprocess\.|\bBuffer\b/.test(text), f + " uses a Node-only API");
  }
});

test("the public entry points Apps Script triggers and the web app call are all still defined", () => {
  const g = loadGas({ values: [[]] });
  for (const fn of ["doGet", "doPost", "reconcilePayments", "sendPendingEmails", "onSheetEdit", "setupSheet", "dailyBackup", "dailyDigest", "clearCountCache"]) {
    assert.equal(typeof g.ctx[fn], "function", fn);
  }
});

test("every top-level function name is declared once across src (no two files define the same function)", () => {
  const seen = new Map();
  for (const f of srcFiles()) {
    for (const m of fs.readFileSync(path.join(SRC_DIR, f), "utf8").matchAll(/^function\s+(\w+)/gm)) {
      assert.ok(!seen.has(m[1]), m[1] + " is defined in both " + seen.get(m[1]) + " and " + f);
      seen.set(m[1], f);
    }
  }
});

test("the deployed VERSION names this structure build", () => {
  assert.match(loadGas({ values: [[]] }).ctx.VERSION, /^20[0-9]{2}-[0-9]{2}-[0-9]{2}\.r[0-9]+/);
});
