// Community-partner tracking links (?p=<code>): attribution on registration, the Partners tab and the digest line.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadGas } = require("../helpers/gas");
const { fresh, reg, row, setCell, COLS, fromObjects, lastMail } = require("./fixtures");

test("a registration from a partner link records the partner code", () => {
  const g = fresh();
  const r = reg(g, { partner: "gdg-delhi" }).body;
  assert.equal(r.ok, true);
  assert.equal(row(g, 0)["Partner"], "gdg-delhi");
});

test("partner codes are normalised to lower case; anything not a 2-40 character slug is dropped, never an error", () => {
  const cases = [["GDG-Delhi", "gdg-delhi"], ["  iit-coders ", "iit-coders"], ["GDG Delhi", ""], ["=HYPERLINK(1)", ""], ["-lead", ""],
    ["a", ""], ["x".repeat(41), ""], [42, ""], [null, ""], ["telegram-js2", "telegram-js2"]];
  cases.forEach(([input, stored], k) => {
    const g = fresh();
    const r = reg(g, { partner: input, email: "p" + k + "@x.edu" }).body;
    assert.equal(r.ok, true, JSON.stringify(input));
    assert.equal(row(g, 0)["Partner"], stored, JSON.stringify(input));
  });
});

test("editing your own registration never changes its partner, but fills it in if it had none", () => {
  const g = fresh();
  const a = reg(g, { partner: "gdg-delhi" }).body;
  reg(g, { token: a.token, partner: "someone-else", college: "IIT Bombay" });
  assert.equal(row(g, 0)["Partner"], "gdg-delhi");
  const g2 = fresh();
  const b = reg(g2).body;
  reg(g2, { token: b.token, partner: "late-link" });
  assert.equal(row(g2, 0)["Partner"], "late-link");
});

test("partnerReport writes the Partners tab: per-partner registrations, paid, submitted, pending and the tracking link", () => {
  const g = fresh();
  reg(g, { partner: "gdg-delhi", email: "a@x.edu" });
  reg(g, { partner: "gdg-delhi", email: "b@x.edu" });
  reg(g, { partner: "tg-coders", email: "c@x.edu" });
  reg(g, { email: "d@x.edu" });
  setCell(g, 0, "Status", "Paid");
  setCell(g, 1, "Status", "Payment submitted");
  const rows = g.ctx.partnerReport();
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    ["gdg-delhi", 2, 1, 1, 0, "https://nonhub.netlify.app/?p=gdg-delhi"],
    ["(direct)", 1, 0, 0, 1, ""],
    ["tg-coders", 1, 0, 0, 1, "https://nonhub.netlify.app/?p=tg-coders"]
  ]);
  const tab = g.state.tabs.find((t) => t.name === "Partners");
  assert.ok(tab, "Partners tab created");
  assert.deepEqual(tab.values[0], ["Partner", "Registrations", "Paid or verified", "Payment submitted", "Pending payment", "Tracking link"]);
  assert.equal(tab.values[1][0], "gdg-delhi");
  assert.match(tab.values[tab.values.length - 1][0], /^Updated .* IST by partnerReport$/);
  // the Registrations tab itself is untouched
  assert.equal(g.state.values.length, 5);
  // a second run rebuilds the tab instead of appending to it
  g.ctx.partnerReport();
  assert.equal(g.state.tabs.filter((t) => t.name === "Partners").length, 1);
  assert.equal(tab.values.length, 5);
});

test("the daily digest lists partners (paid / all) and refreshes the Partners tab", () => {
  const g = fresh({ owner: "owner@example.com" });
  g.state.owner = "owner@example.com";
  reg(g, { partner: "gdg-delhi", email: "a@x.edu" });
  reg(g, { partner: "gdg-delhi", email: "b@x.edu" });
  setCell(g, 0, "Status", "Verified");
  g.ctx.dailyDigest();
  const m = lastMail(g);
  assert.match(m.body, /Partners \(paid \/ all\), see the Partners tab: gdg-delhi 1\/2/);
  assert.ok(g.state.tabs.find((t) => t.name === "Partners"));
});

test("setupSheet adds the Partner column to a sheet that doesn't have it, keeping every row's data", () => {
  const before = COLS(loadGas({})).filter((c) => c !== "Partner");
  const g = loadGas({ values: fromObjects(before, [
    { "Registration ID": "NH-AAAAAA", Status: "Paid", Email: "a@x.edu", "Full name": "A B", College: "IIT", "Token hash": "h", "Email sent at": "2026-12-20 10:00:00" }
  ]) });
  g.ctx.setupSheet();
  assert.deepEqual(g.state.values[0], COLS(g));
  const x = row(g, 0);
  assert.equal(x["Registration ID"], "NH-AAAAAA");
  assert.equal(x["College"], "IIT");
  assert.equal(x["Partner"], "");
  assert.equal(x["Email sent at"], "2026-12-20 10:00:00");
});

test("a partner code named like an object property ('constructor') is counted like any other", () => {
  const g = fresh();
  reg(g, { partner: "constructor", email: "a@x.edu" });
  reg(g, { partner: "constructor", email: "b@x.edu" });
  const rows = JSON.parse(JSON.stringify(g.ctx.partnerReport()));
  assert.deepEqual(rows.find((r) => r[0] === "constructor"), ["constructor", 2, 0, 0, 2, "https://nonhub.netlify.app/?p=constructor"]);
});

test("unusual access shows up in the daily e-mail: a wrong registration token is counted and marks the digest 'action needed'", () => {
  const g = fresh();
  g.state.owner = "owner@example.com";
  const a = reg(g).body;
  const bad = g.post({ action: "utr", registrationId: a.registrationId, token: "b".repeat(64), utr: "412345678901" }).body;
  assert.equal(bad.ok, false);
  g.ctx.dailyDigest();
  const m = lastMail(g);
  assert.match(m.subject, /action needed/);
  assert.match(m.body, /token_failed 1/);
});

test("a flood of 'Same email' flags can't push a payment flag out of the daily e-mail: money flags are listed first", () => {
  const g = fresh();
  g.state.owner = "owner@example.com";
  for (let k = 0; k < 20; k++) reg(g, { email: "dup@x.edu", phone: "90000000" + String(k).padStart(2, "0") });
  const last = g.state.values.length - 2;
  setCell(g, last, "Notes", "Second payment pay_X — refund");
  const id = row(g, last)["Registration ID"];
  g.ctx.dailyDigest();
  const body = lastMail(g).body;
  assert.match(body, new RegExp("PAYMENT FLAGS \\(1\\): " + id));
  assert.match(body, new RegExp("Needs your review \\(\\d+\\): " + id + ","));
});
