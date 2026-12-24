// Tests for findings B2 and B3 of the 2026-12-12 security audit (SECURITY_AUDIT.md, now in git history): Netlify security headers,
// a strict Content-Security-Policy, and pages that work under it.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const PAGES = ["index.html", "registered.html", "register.html", "404.html"];
const SCRIPTS = ["assets/js/config.js", "assets/js/store.js", "assets/js/api.js", "assets/js/rules.js", "assets/js/main.js", "assets/js/ui-sound.js", "assets/js/registered.js", "assets/js/register.js", "assets/js/enter.js", "assets/js/qr.js"];

// Minimal parser for the netlify.toml subset used here: [[headers]] and [[redirects]] tables.
function parseNetlify(src) {
  const out = { headers: [], redirects: [] };
  let cur = null;
  for (const raw of src.split("\n")) {
    const line = raw.replace(/^\s+|\s+$/g, "");
    if (!line || line.startsWith("#")) continue;
    if (line === "[[headers]]") { cur = { values: {} }; out.headers.push(cur); continue; }
    if (line === "[[redirects]]") { cur = {}; out.redirects.push(cur); continue; }
    if (line === "[headers.values]") continue;
    const m = line.match(/^([A-Za-z0-9-]+)\s*=\s*(.+)$/);
    if (!m || !cur) continue;
    let v = m[2].trim();
    v = v.startsWith('"') ? JSON.parse(v) : v === "true" ? true : v === "false" ? false : Number(v);
    if (cur.values && !["for"].includes(m[1])) cur.values[m[1]] = v; else cur[m[1]] = v;
  }
  return out;
}

function csp(policy) {
  const d = {};
  policy.split(";").map((s) => s.trim()).filter(Boolean).forEach((p) => {
    const [name, ...vals] = p.split(/\s+/);
    d[name] = vals;
  });
  return d;
}

const NETLIFY = parseNetlify(read("netlify.toml"));
const ALL = NETLIFY.headers.find((h) => h.for === "/*");
const POLICY = ALL && ALL.values["Content-Security-Policy"];

/* ---------- B2: global security headers ---------- */

test("netlify.toml sets security headers on every path", () => {
  assert.ok(ALL, "no [[headers]] for = \"/*\"");
  const v = ALL.values;
  assert.equal(v["X-Content-Type-Options"], "nosniff");
  assert.equal(v["X-Frame-Options"], "DENY");
  assert.equal(v["Referrer-Policy"], "strict-origin-when-cross-origin");
  // same-origin-allow-popups: Razorpay opens pop-ups for some banks; pages that open us still lose their handle on us
  assert.equal(v["Cross-Origin-Opener-Policy"], "same-origin-allow-popups");
  assert.match(v["Permissions-Policy"], /payment=\(self "https:\/\/api\.razorpay\.com"\)/);
  assert.match(v["Permissions-Policy"], /camera=\(\)/);
  for (const f of ["camera=()", "microphone=()", "geolocation=()", "usb=()"]) {
    assert.ok(v["Permissions-Policy"].includes(f), "Permissions-Policy missing " + f);
  }
  const hsts = v["Strict-Transport-Security"].match(/max-age=(\d+)/);
  assert.ok(hsts && Number(hsts[1]) >= 86400, "HSTS max-age must be at least 1 day");
  assert.equal(v["X-XSS-Protection"], undefined, "X-XSS-Protection is obsolete; omit it");
});

test("the CSP is strict: no inline or eval script, no framing, no plugins", () => {
  const d = csp(POLICY);
  assert.deepEqual(d["default-src"], ["'self'"]);
  // the only outside scripts: Razorpay Checkout (loaded on register.html when someone pays)
  assert.deepEqual(d["script-src"], ["'self'", "https://checkout.razorpay.com", "https://cdn.razorpay.com"]);
  assert.deepEqual(d["frame-src"], ["https://api.razorpay.com", "https://checkout.razorpay.com"]);
  assert.deepEqual(d["frame-ancestors"], ["'none'"]);
  assert.deepEqual(d["object-src"], ["'none'"]);
  assert.deepEqual(d["base-uri"], ["'self'"]);
  assert.deepEqual(d["form-action"], ["'self'"]);
  for (const [name, vals] of Object.entries(d)) {
    for (const bad of ["'unsafe-inline'", "'unsafe-eval'", "*", "http:", "'unsafe-hashes'"]) {
      assert.ok(!vals.includes(bad), name + " allows " + bad);
    }
  }
});

test("the CSP allows exactly the third parties the site uses", () => {
  const d = csp(POLICY);
  assert.ok(d["style-src"].includes("https://fonts.googleapis.com"));
  assert.ok(d["font-src"].includes("https://fonts.gstatic.com"));
  // Apps Script web apps answer from script.google.com, then redirect to script.googleusercontent.com
  assert.ok(d["connect-src"].includes("https://script.google.com"));
  assert.ok(d["connect-src"].includes("https://script.googleusercontent.com"));
  assert.deepEqual(d["connect-src"], ["'self'", "https://script.google.com", "https://script.googleusercontent.com", "https://api.razorpay.com", "https://lumberjack.razorpay.com"]);
  assert.ok(d["img-src"].includes("data:"), "style.css uses data: SVG backgrounds");
});

test("registered.html is also marked noindex by header", () => {
  const h = NETLIFY.headers.find((x) => x.for === "/registered.html");
  assert.ok(h && /noindex/.test(h.values["X-Robots-Tag"]));
});

/* ---------- B3: pages must work under that CSP ---------- */

test("pages have no inline scripts, inline styles or inline event handlers", () => {
  for (const f of PAGES) {
    const html = read(f);
    for (const tag of html.match(/<script\b[^>]*>/g) || []) assert.match(tag, /\ssrc="/, f + ": inline <script>");
    assert.doesNotMatch(html, /<style\b/, f + ": <style> block");
    assert.doesNotMatch(html, /\sstyle="/, f + ": style= attribute");
    assert.doesNotMatch(html, /\son[a-z]+=/i, f + ": inline event handler");
    assert.doesNotMatch(html, /href="javascript:/i, f + ": javascript: URL");
  }
});

test("scripts don't set style attributes or evaluate strings", () => {
  for (const f of SCRIPTS) {
    const js = read(f);
    assert.doesNotMatch(js, /setAttribute\(\s*["']style|cssText|\beval\(|new Function|setTimeout\(\s*["']/, f);
  }
});

test("each page carries the same CSP as a <meta> fallback (minus header-only directives)", () => {
  const expected = POLICY.split(";").map((s) => s.trim()).filter((s) => s && !s.startsWith("frame-ancestors")).join("; ");
  for (const f of PAGES) {
    const m = read(f).match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
    assert.ok(m, f + ": no CSP meta tag");
    assert.equal(m[1], expected, f + ": meta CSP differs from netlify.toml");
    // must come before any resource it is meant to govern
    assert.ok(read(f).indexOf(m[0]) < read(f).search(/<link\b|<script\b/), f + ": CSP meta must precede links and scripts");
  }
});

/* ---------- Netlify must not publish repo-only files ---------- */

test("repo-only files return 404 on Netlify", () => {
  const blocked = NETLIFY.redirects.filter((r) => r.status === 404 && r.force === true && r.to === "/404.html").map((r) => r.from);
  for (const p of ["/.git/*", "/tests/*", "/tools/*", "/Form/*", "/apps-script/*", "/SECURITY_AUDIT.md", "/README.md", "/DEPLOY.md", "/.github/*", "/netlify.toml", "/.gitignore", "/.taste-skill/*", "/.claude/*", "/.DS_Store"]) {
    assert.ok(blocked.includes(p), "not blocked: " + p);
  }
  assert.ok(fs.existsSync(path.join(ROOT, "404.html")));
});

test("the whole-site rate-limit rule is a 200 rewrite (a 301 to itself would loop on missing pages) and comes last", () => {
  const src = read("netlify.toml");
  const last = src.slice(src.lastIndexOf("[[redirects]]"));
  assert.match(last, /from = "\/\*"/);
  assert.match(last, /to = "\/:splat"/);
  assert.match(last, /status = 200/);
  assert.match(last, /\[redirects\.rate_limit\]/);
});

