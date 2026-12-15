// The registration form (register.html + register.js) and the backend (apps-script/Code.gs) must agree
// on every choice field, or a person could pick an option the server then rejects.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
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

for (const name of ["degree", "year", "heard"]) {
  test("form options for '" + name + "' match the server exactly", () => {
    assert.deepEqual(options(name), CHOICES[name].slice());
  });
}

test("track radio values match the server", () => {
  const vals = [...html.matchAll(/name="track" value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(vals, CHOICES.track.slice());
});

test("stage lists in register.js match the server for each track", () => {
  const m = js.match(/var STAGES = (\{[\s\S]*?\n {2}\});/);
  assert.ok(m, "STAGES map not found in register.js");
  const stages = vm.runInNewContext("(" + m[1] + ")");
  assert.deepEqual(JSON.parse(JSON.stringify(stages)), JSON.parse(JSON.stringify(CHOICES.stage)));
});

test("every field the server validates exists in the form", () => {
  for (const name of ["name", "email", "phone", "city", "college", "degree", "branch", "year", "track", "stage", "linkedin", "github", "heard", "terms", "updates", "website"]) {
    assert.match(html, new RegExp('name="' + name + '"'), "form has no field named " + name);
  }
});

test("the form never posts anywhere by itself (no action, so no personal data in a URL)", () => {
  const form = html.match(/<form id="regForm"[^>]*>/)[0];
  assert.doesNotMatch(form, /\saction=|\smethod=/);
});

test("the honeypot is hidden from people and screen readers and skipped by Tab", () => {
  assert.match(html, /<div class="hp" aria-hidden="true">.*name="website"[^>]*tabindex="-1"/);
});
