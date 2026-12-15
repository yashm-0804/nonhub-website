// Local development server: the site + the real apps-script/Code.gs backend on an in-memory sheet.
// Lets you try the whole registration flow without a Google account or Razorpay keys.
//
//   node tools/dev-server.js            → http://localhost:8790/register.html
//   http://localhost:8790/__sheet       → what would be in the Google Sheet (JSON)
//
// Development only: nothing here is deployed (netlify.toml blocks /tools/*). The UPI ID shown is a demo value.
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { loadGas } = require("../tests/helpers/gas");

const ROOT = path.join(__dirname, "..");
const PORT = process.env.PORT === "0" ? 0 : Number(process.env.PORT) || 8790; // PORT=0: any free port (tests)
const gas = loadGas({ values: [[]], now: Date.now() });
gas.state.values = [gas.ctx.COLUMNS.slice()];
gas.state.now = Date.now();
setInterval(() => { gas.state.now = Date.now(); }, 1000).unref();

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".jpg": "image/jpeg" };
// Points the site at this server's /api and fills a demo UPI ID, without touching config.js on disk.
const CONFIG_OVERRIDE = '\n;window.NON_HUB.counterEndpoint = "/api"; window.NON_HUB.payment = Object.assign({}, window.NON_HUB.payment, { upiId: "demo-nonhub@upi" });\n';

function send(res, code, type, body) { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); }

http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch (e) { return send(res, 400, "text/plain", "Bad request"); }
  if (url.pathname === "/api") {
    if (req.method === "GET") {
      const out = gas.ctx.doGet({ parameter: Object.fromEntries(url.searchParams) });
      return send(res, 200, "application/json", out.content);
    }
    if (req.method === "POST") {
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 20000) req.destroy(); });
      req.on("end", () => {
        const out = gas.ctx.doPost({ postData: { contents: body, length: body.length, type: "text/plain" } });
        send(res, 200, "application/json", out.content);
      });
      return;
    }
    return send(res, 405, "text/plain", "Method not allowed");
  }
  if (url.pathname === "/__sheet") {
    const [head, ...rows] = gas.state.values;
    return send(res, 200, "application/json", JSON.stringify(rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]]))), null, 2));
  }
  // Static files. Decode defensively: a bad %-escape (e.g. /%E0%A4%A) or a NUL byte is a 400, never a crash.
  let rel;
  try { rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname); } catch (e) { return send(res, 400, "text/plain", "Bad request"); }
  if (rel.includes("\0")) return send(res, 400, "text/plain", "Bad request");
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep) || /(^|[\\/])\.|node_modules/.test(path.relative(ROOT, file))) return send(res, 404, "text/plain", "Not found");
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, "text/plain", "Not found");
    let body = data;
    if (url.pathname === "/assets/js/config.js") body = Buffer.concat([data, Buffer.from(CONFIG_OVERRIDE)]);
    send(res, 200, TYPES[path.extname(file)] || "application/octet-stream", body);
  });
}).listen(PORT, "127.0.0.1", function () { console.log("NON HUB dev server: http://localhost:" + this.address().port + "/register.html  (sheet: /__sheet)"); });
