// The registration form (register.html + register.js) and the backend (apps-script/Code.gs) must agree
// on every choice field, or a person could pick an option the server then rejects.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadGas } = require("./helpers/gas");

const ROOT = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "register.html"), "utf8");
const js = fs.readFileSync(path.join(ROOT, "assets/js/register.js"), "utf8");
// Copied out of the VM so arrays compare by value (VM arrays have a different prototype).
const CHOICES = JSON.parse(JSON.stringify(loadGas().ctx.CHOICES));

function options(name) {
  const m = html.match(new RegExp('<select[^>]*name="' + name + '"[^>]*>([\\s\\S]*?)</select>'));
  assert.ok(m, "no <select name=" + name + ">");
  return [...m[1].matchAll(/<option(?:\s+value="([^"]*)")?>([^<]*)<\/option>/g)]
    .map((o) => (o[1] !== undefined ? o[1] : o[2]))
    .filter((v) => v !== "");
}

for (const name of ["degree", "year"]) {
  test("form options for '" + name + "' match the server exactly", () => {
    assert.deepEqual(options(name), CHOICES[name].slice());
  });
}

test("track radio values match the server", () => {
  const vals = [...html.matchAll(/name="track" value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(vals, CHOICES.track.slice());
});

test("every field the server validates exists in the form", () => {
  for (const name of ["name", "email", "phone", "college", "degree", "year", "track", "terms", "website"]) {
    assert.match(html, new RegExp('name="' + name + '"'), "form has no field named " + name);
  }
});

test("it is one form: no step navigation, and the fields the server dropped are gone", () => {
  assert.doesNotMatch(html, /data-step|data-next|data-back|reg__steps/);
  for (const gone of ["city", "branch", "stage", "linkedin", "github", "heard", "updates"]) {
    assert.doesNotMatch(html, new RegExp('name="' + gone + '"'), gone + " is still in the form");
  }
  const rules = js.match(/var RULES = \{([\s\S]*?)\n  \};/)[1];
  const keys = [...rules.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(keys, ["name", "email", "phone", "college", "degree", "year", "track", "terms"]);
});

test("the form never posts anywhere by itself (no action, so no personal data in a URL)", () => {
  const form = html.match(/<form id="regForm"[^>]*>/)[0];
  assert.doesNotMatch(form, /\saction=|\smethod=/);
});

test("the honeypot is hidden from people and screen readers and skipped by Tab", () => {
  assert.match(html, /<div class="hp" aria-hidden="true">.*name="website"[^>]*tabindex="-1"/);
});
