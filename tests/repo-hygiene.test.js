// Finding B7 of the 2026-12-12 security audit (SECURITY_AUDIT.md, now only in git history): files that hold secrets or agent settings must never be committed.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const ignored = (p) => {
  try { execFileSync("git", ["check-ignore", "-q", "--no-index", p], { cwd: ROOT }); return true; } catch (e) { return false; }
};

test("secret and agent-config files are git-ignored", () => {
  for (const p of [".env", ".env.local", ".env.production", "apps-script/.clasp.json", ".clasp.json", ".clasprc.json",
                   ".claude/settings.local.json", ".cursor/mcp.json", ".mcp.json", ".netlify/state.json", "key.pem"]) {
    assert.ok(ignored(p), p + " is not ignored");
  }
});

test("site files are not ignored by accident", () => {
  for (const p of ["index.html", "registered.html", "404.html", "netlify.toml", "assets/js/config.js", "apps-script/Code.gs", ".env.example"]) {
    assert.ok(!ignored(p), p + " should be committed");
  }
});
