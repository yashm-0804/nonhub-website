"use strict";
// tools/dev-server.js: malformed or hostile paths must give 400/404, never crash the process or leak files outside the repo.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");

let child, port;
before(async () => {
  child = spawn(process.execPath, [path.join(__dirname, "..", "tools", "dev-server.js")], { env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
  port = await new Promise((resolve, reject) => {
    child.once("exit", (c) => reject(new Error("dev server exited early: " + c)));
    child.stdout.on("data", (d) => { const m = /localhost:(\d+)/.exec(String(d)); if (m) resolve(Number(m[1])); });
  });
});
after(() => child && child.kill());

// Raw socket so the request line is sent exactly as written (fetch/http clients normalise "..").
function raw(target) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, "127.0.0.1", () => s.write("GET " + target + " HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"));
    let buf = "";
    s.on("data", (d) => (buf += d));
    s.on("close", () => resolve({ status: Number((/^HTTP\/1\.1 (\d+)/.exec(buf) || [])[1]), body: buf }));
    s.on("error", reject);
  });
}

test("a malformed %-escape returns 400 and the server keeps running", async () => {
  for (const t of ["/%", "/%E0%A4%A", "/%zz", "/assets/%C0%AF"]) assert.equal((await raw(t)).status, 400, t);
  assert.equal(child.exitCode, null);
  assert.equal((await raw("/index.html")).status, 200);
});

test("a NUL byte in the path returns 400", async () => {
  assert.equal((await raw("/index.html%00.png")).status, 400);
  assert.equal(child.exitCode, null);
});

test("path traversal never reaches files outside the repo", async () => {
  for (const t of ["/../package.json", "/%2e%2e/%2e%2e/etc/passwd", "/..%2f..%2f..%2fetc/passwd", "/assets/..%2f..%2f..%2f..%2fetc/passwd", "/..%5c..%5cetc/passwd", "//etc/passwd", "/%2e%2e%2f%2e%2e%2fetc%2fpasswd"]) {
    const r = await raw(t);
    assert.ok([400, 404].includes(r.status), t + " -> " + r.status);
    assert.ok(!r.body.includes("root:"), t + " leaked a file");
  }
  assert.equal(child.exitCode, null);
});

test("dotfiles such as .git are not served", async () => {
  assert.equal((await raw("/.git/HEAD")).status, 404);
});
