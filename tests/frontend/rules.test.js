// assets/js/rules.js: the client validation rules and normalisers.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "assets", "js", "rules.js"), "utf8");

function load(regexUnsupported) {
  const ctx = { Object, String, RegExp: regexUnsupported ? function (s, f) { if (f && f.indexOf("u") > -1) throw new SyntaxError("x"); return new RegExp(s, f); } : RegExp };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: "rules.js" });
  return ctx.NonHubRules;
}

test("fields are in form order", () => {
  assert.deepEqual(load().FIELDS, ["name", "email", "phone", "college", "degree", "year", "track", "expect", "terms"]);
});

test("name: letters incl. accents and Indic scripts; digits and symbols rejected", () => {
  const R = load().RULES;
  ["Asha Rao", "D'Souza", "Asha O’Neil-Rao", "राहुल शर्मा"].forEach((n) => assert.equal(R.name(n), "", n));
  ["A", "", "Asha 2", "<b>x</b>", "Asha@"].forEach((n) => assert.equal(R.name(n), "Enter your full name.", n));
});

test("name: falls back to a looser letters check when \\p{L} can't be parsed", () => {
  const R = load(true).RULES;
  assert.equal(R.name("Asha Rao"), "");
  assert.equal(R.name("Asha 2"), "Enter your full name.");
});

test("email: ASCII only, no commas, semicolons or spaces", () => {
  const R = load().RULES;
  assert.equal(R.email("asha@college.edu"), "");
  ["a@b.co,c@d.co", "a b@c.co", "a@b.co;x", "nope", "a@b"].forEach((e) => assert.match(R.email(e), /^Enter a valid email/, e));
  assert.match(R.email("résumé@college.edu"), /plain English letters/);
});

test("phone: 10-digit Indian mobile, +91 and 0 prefixes tolerated", () => {
  const { RULES, digits10 } = load();
  assert.equal(digits10("+91 98765 43210"), "9876543210");
  assert.equal(digits10("09876543210"), "9876543210");
  assert.equal(RULES.phone("98765-43210"), "");
  ["1234567890", "98765", ""].forEach((p) => assert.equal(RULES.phone(p), "Enter a 10-digit Indian mobile number.", p));
});

test("college, choices and terms", () => {
  const R = load().RULES;
  assert.equal(R.college("IIT"), ""); assert.equal(R.college("I"), "Enter your college.");
  assert.equal(R.degree("B.Tech"), ""); assert.equal(R.degree(""), "Choose your degree.");
  assert.equal(R.year(""), "Choose your year."); assert.equal(R.track(""), "Choose a track.");
  assert.equal(R.terms(true), ""); assert.equal(R.terms(false), "Please accept the terms to continue.");
});

test("UTR: whitespace removed, upper-cased, 10-25 letters or digits", () => {
  const { normaliseUtr, isUtr } = load();
  assert.equal(normaliseUtr(" 4012 abc 78901 "), "4012ABC78901");
  assert.ok(isUtr("401234567890")); assert.ok(isUtr("A".repeat(25)));
  assert.ok(!isUtr("12345")); assert.ok(!isUtr("A".repeat(26))); assert.ok(!isUtr("1234-567890"));
});

test("lookup: loose email shape and exactly 4 digits", () => {
  const R = load();
  assert.equal(R.lookupEmail("a@b.co"), ""); assert.equal(R.lookupEmail("a@b"), "Please enter a valid email address.");
  assert.equal(R.lookupLast4("1234"), ""); assert.equal(R.lookupLast4("123"), "Please enter the last 4 digits of your phone number.");
  assert.notEqual(R.lookupLast4("12a4"), "");
});

test("expect: optional (empty is fine), any text up to 500 characters", () => {
  const R = load().RULES;
  assert.equal(R.expect(""), "");
  assert.equal(R.expect("How to crack product-company interviews"), "");
  assert.equal(R.expect("x".repeat(500)), "");
  assert.match(R.expect("x".repeat(501)), /under 500 characters/);
});
