// Draft legal and contact pages: structure, CSP hygiene, and that every data-config key exists in config.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const PAGES = ["privacy.html", "terms.html", "refund.html", "contact.html"];

const win = {};
vm.runInNewContext(read("assets/js/config.js"), { window: win });
const CONFIG = win.NON_HUB;
const get = (o, k) => k.split(".").reduce((a, p) => (a == null ? undefined : a[p]), o);

for (const f of PAGES) {
  test(f + ": exists, has CSP meta, no inline code, links home, marked draft", () => {
    assert.ok(fs.existsSync(path.join(ROOT, f)));
    const html = read(f);
    assert.match(html, /<meta http-equiv="Content-Security-Policy"/);
    for (const tag of html.match(/<script\b[^>]*>/g) || []) assert.match(tag, /\ssrc="/);
    assert.doesNotMatch(html, /<style\b|\sstyle="|\son[a-z]+=|href="javascript:/i);
    assert.match(html, /href="index\.html"/);
    assert.match(html, /Draft — pending review\./);
    assert.deepEqual((html.match(/<script\b[^>]*src="([^"]+)"/g) || []).map((s) => s.match(/src="([^"]+)"/)[1]),
      ["assets/js/config.js", "assets/js/ui-sound.js", "assets/js/main.js"]);
  });

  test(f + ": every data-config key resolves in config.js", () => {
    const keys = [...read(f).matchAll(/data-config="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(keys.length > 0);
    for (const k of keys) assert.notEqual(get(CONFIG, k), undefined, f + ": missing config key " + k);
  });
}

test("config.js terms summary points to terms.html and refund.html", () => {
  assert.match(CONFIG.terms, /terms\.html/);
  assert.match(CONFIG.terms, /refund\.html/);
});

test("legal block carries the facts the organisers must supply", () => {
  const L = CONFIG.legal;
  for (const k of ["entityName", "address", "refundWindow", "refundAmount", "refundTimeline", "retentionPeriod", "lastUpdated", "governingCity"]) assert.ok(L[k], k);
  for (const k of ["name", "designation", "email", "phone"]) assert.ok(L.grievanceOfficer[k], k);
});
