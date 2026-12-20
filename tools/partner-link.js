#!/usr/bin/env node
/*
 * Community partner tracking links for NON HUB.
 *   node tools/partner-link.js "GDG Delhi" "Telegram JS Coders" "IIT Bombay E-Cell"
 *   node tools/partner-link.js --csv "GDG Delhi" "Telegram JS Coders"     (for the shared community tracker)
 * Prints one link per community: https://nonhub.netlify.app/?p=<code>. A sign-up that arrives through the link (within
 * 30 days) is credited to that code in the Sheet's Partner column, the Partners tab and the daily digest.
 * The code rules match the website and backend: 2-40 lowercase letters, digits or hyphens.
 */
"use strict";
const SITE = "https://nonhub.netlify.app";
const RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

function code(name) {
  return String(name).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}

function main(argv) {
  const csv = argv[0] === "--csv";
  const names = (csv ? argv.slice(1) : argv).filter((s) => s.trim());
  if (!names.length) {
    console.error('Usage: node tools/partner-link.js [--csv] "Community name" ["Another community" ...]');
    return 1;
  }
  const seen = new Map();
  let bad = 0;
  const rows = names.map((n) => {
    const c = code(n);
    if (!RE.test(c)) { bad++; return { n, c, link: "", note: "needs a name with at least 2 letters or digits" }; }
    if (seen.has(c)) return { n, c, link: SITE + "/?p=" + c, note: "same code as \"" + seen.get(c) + "\": rename one so they are counted apart" };
    seen.set(c, n);
    return { n, c, link: SITE + "/?p=" + c, note: "" };
  });
  if (csv) {
    const q = (s) => '"' + String(s).replace(/"/g, '""') + '"';
    console.log("Community,Code,Tracking link,Note");
    rows.forEach((r) => console.log([r.n, r.c, r.link, r.note].map(q).join(",")));
  } else {
    rows.forEach((r) => console.log((r.link || "(no link)") + "   " + r.n + (r.note ? "   ⚠ " + r.note : "")));
  }
  return bad ? 2 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { code, main };
