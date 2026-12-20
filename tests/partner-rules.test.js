// The partner-code rule lives in three places (website, backend, link generator). They must stay identical, or a link
// the generator prints could be dropped by the site or the backend.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { code } = require("../tools/partner-link");

const R = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const pick = (src, re) => (src.match(re) || [])[1];

test("website, backend and link generator use the same partner-code pattern", () => {
  const web = pick(R("assets/js/store.js"), /var PARTNER_RE = (\/[^\n]+?\/);/);
  const gas = pick(R("apps-script/src/00-config.gs"), /var PARTNER_RE = (\/[^\n]+?\/);/);
  const tool = pick(R("tools/partner-link.js"), /const RE = (\/[^\n]+?\/);/);
  assert.ok(web && gas && tool);
  assert.equal(web, gas);
  assert.equal(tool, gas);
});

test("the generator makes valid, stable codes from community names", () => {
  assert.equal(code("GDG Delhi"), "gdg-delhi");
  assert.equal(code("  Coders & Hackers (Discord) "), "coders-and-hackers-discord");
  assert.equal(code("Café Tech Club"), "cafe-tech-club");
  const long = code("A very long community name that keeps going well past forty characters");
  assert.ok(long.length <= 40 && !long.endsWith("-"));
  assert.match(long, /^[a-z0-9][a-z0-9-]{1,39}$/);
});
