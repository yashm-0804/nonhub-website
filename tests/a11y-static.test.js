// Accessibility guards that a lawsuit-style audit checks first (images need alt text; decorative SVGs must be
// hidden from screen readers; every page has a skip link to #main). Static checks over the served HTML.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PAGES = ["index.html", "register.html", "registered.html", "404.html"];
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

for (const page of PAGES) {
  const html = read(page);

  test(page + ": every <img> has an alt attribute", () => {
    for (const m of html.matchAll(/<img\b[^>]*>/g)) assert.match(m[0], /\salt="[^"]*"/, m[0]);
  });

  test(page + ": every <svg> is hidden from screen readers or has an accessible name", () => {
    // An <svg> counts as hidden when it, or an ancestor element opened before it on the same line, has aria-hidden.
    const lines = html.split("\n");
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/<svg\b[^>]*>/g)) {
        const before = line.slice(0, m.index);
        const ok = /aria-hidden="true"|role="img"|aria-label=/.test(m[0]) ||
          /aria-hidden="true"[^<]*>[^]*$/.test(before) || /aria-hidden="true"/.test(lines[i - 1] || "");
        assert.ok(ok, page + ":" + (i + 1) + " " + m[0].slice(0, 80));
      }
    });
  });

  test(page + ": has a skip link to #main and a #main landmark", () => {
    assert.match(html, /<a[^>]+href="#main"[^>]*>[^<]*Skip/i);
    assert.match(html, /id="main"/);
  });
}

test("the social share image is small (bandwidth: a bot hammering it costs little)", () => {
  const size = fs.statSync(path.join(ROOT, "assets/img/nonhub-og.jpg")).size;
  assert.ok(size < 60 * 1024, "nonhub-og.jpg is " + size + " bytes");
});

test("message consent is explicit on the register form (no promotions)", () => {
  assert.match(read("register.html"), /agree to get event messages \(confirmation, joining link, schedule\) by email and WhatsApp\. No promotions\./);
});
