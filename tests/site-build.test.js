// Netlify publishes dist/, built from an allow-list (tools/build-site.js). Only the site's own files may be in it, and
// every local file a page references must be in it.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { build } = require("../tools/build-site");

const out = build(fs.mkdtempSync(path.join(os.tmpdir(), "nonhub-dist-")));
const walk = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name), base) : [path.relative(base, path.join(d, e.name))]);
const files = walk(out);

test("dist/ holds only pages, assets, icons and robots.txt: no backend source, tools, tests, docs or dotfiles", () => {
  const allowed = /^(index|register|registered|404)\.html$|^robots\.txt$|^favicon\.ico$|^apple-touch-icon\.png$|^assets\//;
  for (const f of files) assert.match(f, allowed, f + " must not be published");
  for (const bad of [/^apps-script/i, /^tools/i, /^tests/i, /\.md$/i, /netlify\.toml/i, /(^|\/)\./, /^form/i, /\.gs$/]) {
    assert.ok(!files.some((f) => bad.test(f)), "published file matches " + bad);
  }
});

test("every local script, stylesheet, image and icon the pages reference is in dist/", () => {
  for (const page of ["index.html", "register.html", "registered.html", "404.html"]) {
    const html = fs.readFileSync(path.join(out, page), "utf8");
    for (const m of html.matchAll(/(?:src|href)="([^"#?]+)(?:[?#][^"]*)?"/g)) {
      const ref = m[1];
      if (/^(https?:|mailto:|tel:|data:)/.test(ref) || ref.endsWith(".html") || ref === "/" || !/\.[a-z0-9]+$/i.test(ref)) continue;
      assert.ok(fs.existsSync(path.join(out, ref.replace(/^\//, ""))), page + " references missing " + ref);
    }
  }
});

test("netlify.toml publishes dist/ and builds it only after the tests pass", () => {
  const toml = fs.readFileSync(path.join(__dirname, "..", "netlify.toml"), "utf8");
  assert.match(toml, /publish = "dist"/);
  assert.match(toml, /command = "node --test && node tools\/build-site\.js"/);
});
