// The event date shown everywhere (dateLabel and the static HTML copies) must match the date the countdown and
// "Add to calendar" use (startISO), and the featured Master must have a photo that exists.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..", "..");
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "assets/js/config.js"), "utf8"), ctx);
const C = ctx.window.NON_HUB;

test("dateLabel names the same day as startISO (weekday, day, month, year)", () => {
  const d = new Date(C.event.startISO);
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][ist.getUTCDay()];
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][ist.getUTCMonth()];
  assert.equal(C.event.dateLabel, wd + ", " + ist.getUTCDate() + " " + mon + " " + ist.getUTCFullYear());
});

test("the static HTML copies (shown before JavaScript runs) match dateLabel, timeLabel and fee", () => {
  for (const p of ["index.html", "register.html"]) {
    const html = fs.readFileSync(path.join(ROOT, p), "utf8");
    for (const k of ["dateLabel", "timeLabel", "fee"]) {
      for (const m of html.matchAll(new RegExp('data-config="event\\.' + k + '">([^<]*)<', "g"))) assert.equal(m[1], C.event[k], p + " " + k);
    }
  }
});

test("every Master has a name, and a photo path that exists in the repo", () => {
  assert.ok(Array.isArray(C.masters) && C.masters.length >= 1);
  for (const m of C.masters) {
    assert.ok(m.name, "name");
    if (m.photo && !/^https?:/.test(m.photo)) assert.ok(fs.existsSync(path.join(ROOT, m.photo)), m.photo);
  }
});

test("the fee the site shows (event.fee) is the fee the server charges (FEE_INR)", () => {
  const gs = fs.readFileSync(path.join(ROOT, "apps-script/src/00-config.gs"), "utf8");
  const server = Number(gs.match(/FEE_INR:\s*([0-9]+)/)[1]);
  assert.equal(C.event.fee, "₹" + server.toLocaleString("en-IN"));
});
