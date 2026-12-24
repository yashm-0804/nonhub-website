// The registration form (register.html + register.js) and the backend (apps-script/Code.gs) must agree
// on every choice field, or a person could pick an option the server then rejects.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadGas } = require("../helpers/gas");

const ROOT = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(ROOT, "register.html"), "utf8");
const js = fs.readFileSync(path.join(ROOT, "assets/js/register.js"), "utf8");
const rulesJs = fs.readFileSync(path.join(ROOT, "assets/js/rules.js"), "utf8"); // the validation rules live here (register.js only calls them)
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

test("the single-session form sends one fixed track the server accepts (no track choice shown)", () => {
  const vals = [...html.matchAll(/name="track" value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(vals, ["Engineer"]);
  assert.match(html, /<input type="hidden" name="track" value="Engineer" \/>/);
  assert.ok(CHOICES.track.includes("Engineer"), "the server must still accept Engineer");
  assert.doesNotMatch(html, /type="radio" name="track"/);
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
  const rules = rulesJs.match(/var RULES = \{([\s\S]*?)\n  \};/)[1];
  const keys = [...rules.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(keys, ["name", "email", "phone", "college", "degree", "year", "track", "expect", "terms"]);
});

test("the form never sends data anywhere by itself: no action, and method=post so a stray native submit can't put personal data in a URL", () => {
  const form = html.match(/<form id="regForm"[^>]*>/)[0];
  assert.doesNotMatch(form, /\saction=/);
  assert.match(form, /\smethod="post"/);
});

test("without JavaScript the form is not usable: it ships hidden and only register.js reveals it", () => {
  const form = html.match(/<form id="regForm"[^>]*>/)[0];
  assert.match(form, /\shidden[\s>]/, "form must carry the hidden attribute");
  assert.match(html, /<noscript>/, "a no-JS notice must stay");
  assert.match(js, /form\.hidden = false;/, "register.js must be what un-hides the form, and do it before anything that can fail");
  assert.match(js, /form\.hidden = pay/, "the payment step still swaps the form");
});

test("client name and email rules match the server on the tricky cases", () => {
  const rules = rulesJs.match(/var RULES = \{([\s\S]*?)\n  \};/)[1];
  const grab = (k) => new RegExp("^\\s{4}" + k + ": function \\(v\\) \\{ return .*?(/.*?/[a-z]*)\\.test", "m").exec(rules)[1];
  // The name pattern is built with new RegExp inside try/catch (old browsers can't parse \p{L} literals).
  const src = rulesJs.match(/new RegExp\(("(?:[^"\\]|\\.)*"), "u"\)/)[1];
  const name = new RegExp(JSON.parse(src), "u"), email = eval(grab("email"));
  for (const ok of ["Asha O\u2019Neil", "D'Souza", "\u0930\u093E\u0939\u0941\u0932 \u0936\u0930\u094D\u092E\u093E"]) assert.ok(name.test(ok), ok);
  for (const bad of ["a@b.co,c@d.co", "a b@c.co", "a@b.co;x"]) assert.ok(!email.test(bad), bad);
  assert.ok(email.test("asha@college.edu"));
});

// The legal pages are held back until the organisers' details are final (2026-12-16), so nothing may
// link to them yet. When they ship, restore the links and the test from branch tech/r2-legal.
test("no page links to the held-back legal pages", () => {
  const fs = require("node:fs");
  for (const p of ["index.html", "register.html", "registered.html", "404.html"]) {
    assert.doesNotMatch(fs.readFileSync(require("node:path").join(__dirname, "..", "..", p), "utf8"), /(privacy|terms|refund|contact)\.html/, p);
  }
});

test("the honeypot is hidden from people and screen readers and skipped by Tab", () => {
  assert.match(html, /<div class="hp" aria-hidden="true">.*name="website"[^>]*tabindex="-1"/);
});

test("the mentor question is an optional free-text box (a textarea, not a choice), up to 500 characters", () => {
  const ta = html.match(/<textarea[^>]*name="expect"[^>]*>/);
  assert.ok(ta, "a <textarea name=expect> exists");
  assert.doesNotMatch(ta[0], /\srequired/, "it is optional");
  assert.match(ta[0], /maxlength="500"/);
  assert.match(html, /<label for="f-expect">What do you expect to be guided on by the mentor\? <span class="field__optional">Optional<\/span><\/label>/);
  assert.doesNotMatch(html, /<select[^>]*name="expect"|type="radio" name="expect"/);
});
