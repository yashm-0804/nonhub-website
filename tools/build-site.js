#!/usr/bin/env node
/*
 * Builds the folder Netlify publishes (dist/) from an ALLOW-LIST: only the site's pages and assets. Nothing else in the
 * repo (backend source, tools, tests, docs, dotfiles, drafts) can be served, whatever the URL or its letter case.
 *   node tools/build-site.js            → ./dist
 *   node tools/build-site.js <outdir>   → <outdir>   (used by the tests)
 * Netlify runs it after the tests (netlify.toml [build] command) and publishes dist/.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const FILES = ["index.html", "register.html", "registered.html", "404.html", "robots.txt", "favicon.ico", "apple-touch-icon.png"];
const DIRS = ["assets"];

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;                       // .DS_Store and friends never ship
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

function build(out) {
  out = path.resolve(out || path.join(ROOT, "dist"));
  if (path.relative(ROOT, out) === "" ) throw new Error("refusing to build into the repo root");
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const f of FILES) fs.copyFileSync(path.join(ROOT, f), path.join(out, f));
  for (const d of DIRS) copyDir(path.join(ROOT, d), path.join(out, d));
  return out;
}

if (require.main === module) { const out = build(process.argv[2]); console.log("Built " + path.relative(ROOT, out) + "/ (allow-list: " + FILES.length + " files + " + DIRS.join(", ") + ")"); }
module.exports = { build, FILES, DIRS };
