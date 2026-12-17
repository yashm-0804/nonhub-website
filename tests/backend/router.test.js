// The HTTP router: action table, malformed / oversized / unknown requests, non-string input.
// Moved here, unchanged, from the older per-round test files (see docs/runs/fix/structure-backend.md). Run: node --test
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { gas, fresh, reg, logs, withRz } = require("./fixtures");

test("count: unknown actions still fall back to count", () => {
  const b = gas().call({ action: "nope" }).body;
  assert.deepEqual([b.ok, b.count], [true, 1]);
});

test("POST: oversized, non-JSON and unknown requests are refused", () => {
  const g = fresh();
  assert.deepEqual(g.post("x".repeat(9000)).body, { ok: false, error: "invalid" });
  assert.deepEqual(g.post("not json").body, { ok: false, error: "invalid" });
  assert.deepEqual(g.post({ action: "delete_everything" }).body, { ok: false, error: "invalid" });
});

test("F17 verify over GET reveals nothing and reads nothing", () => {
  const g = fresh();
  const r = reg(g).body;
  assert.ok(r.ok);
  const reads = g.state.sheetReads;
  const got = g.call({ action: "verify", email: "asha@college.edu", last4: "3210" }).body;
  assert.deepEqual(got, { ok: false, error: "invalid" });
  assert.equal(g.state.sheetReads, reads);
});

test("TS-7 non-string fields get 'invalid' with per-field messages, never server_error", () => {
  const g = fresh();
  const weird = [12345, ["x"], { toString: 1 }, { a: 1 }, null, true];
  for (const field of ["name", "email", "phone", "college", "degree", "year", "track"]) {
    for (const v of weird) {
      const r = reg(g, { [field]: v }).body;
      assert.equal(r.ok, false, field + " " + JSON.stringify(v));
      assert.equal(r.error, "invalid", field + " " + JSON.stringify(v));
      assert.ok(r.fields && r.fields[field], field + " " + JSON.stringify(v));
    }
  }
  assert.equal(g.state.values.length, 1);
  assert.ok(!/server_error/.test(logs(g)));
});

test("TS-7 non-string credentials and ids are refused cleanly on the authed routes", () => {
  const { g } = withRz();
  const r = reg(g).body;
  for (const bad of [{ toString: 1 }, ["NH-AAAAAA"], 5, null]) {
    for (const body of [
      { action: "utr", registrationId: bad, token: r.token, utr: "412345678901" },
      { action: "utr", registrationId: r.registrationId, token: bad, utr: "412345678901" },
      { action: "utr", registrationId: r.registrationId, token: r.token, utr: bad },
      { action: "order", registrationId: bad, token: r.token },
      { action: "confirm", registrationId: r.registrationId, token: r.token, orderId: bad, paymentId: bad, signature: bad }
    ]) {
      const out = g.post(body).body;
      assert.equal(out.ok, false);
      assert.notEqual(out.error, "server_error", JSON.stringify(body));
    }
  }
  assert.equal(reg(g, { token: { toString: 1 } }).body.ok, true, "a junk token is the same as none (R4: a separate row, no pending_exists)");
});

test("router: the action table covers exactly register, order, confirm, utr, verify (POST) and count (GET)", () => {
  const g = fresh();
  assert.deepEqual(Object.keys(g.ctx.ROUTES_.POST).sort(), ["confirm", "order", "register", "utr", "verify"]);
  assert.deepEqual(Object.keys(g.ctx.ROUTES_.GET), ["count"]);
  for (const table of [g.ctx.ROUTES_.POST, g.ctx.ROUTES_.GET]) for (const h of Object.values(table)) assert.equal(typeof h, "function");
});

test("router: inherited property names and non-string actions are 'invalid', never dispatched", () => {
  const g = fresh();
  for (const action of ["constructor", "__proto__", "toString", "hasOwnProperty", ["register"], { toString: () => "register" }, 7, null, ""]) {
    assert.deepEqual(g.post({ action }).body, { ok: false, error: "invalid" }, JSON.stringify(action));
  }
  assert.deepEqual(g.post(JSON.stringify([{ action: "register" }])).body, { ok: false, error: "invalid" });
});

test("router: every GET except verify answers with the counter; verify over GET is refused", () => {
  const g = fresh();
  for (const params of [{}, { action: "count" }, { action: "nope" }, { action: "constructor" }]) {
    const b = g.call(params).body;
    assert.equal(b.ok, true);
    assert.equal(typeof b.count, "number");
  }
  assert.deepEqual(g.call({ action: "verify", email: "a@b.co", last4: "1234" }).body, { ok: false, error: "invalid" });
});

test("errors: an unexpected failure on a web request is logged by name only and answered { ok:false, error:'server_error' } (GET and POST)", () => {
  const g = fresh();
  g.ctx.SpreadsheetApp.getActiveSpreadsheet = () => { throw new Error("boom: asha@college.edu 9876543210"); };
  assert.deepEqual(g.call({ action: "count" }).body, { ok: false, error: "server_error" });
  assert.deepEqual(reg(g).body, { ok: false, error: "server_error" });
  const l = g.state.logs.join("\n");
  assert.match(l, /"evt":"get","result":"server_error"/);
  assert.match(l, /"evt":"post","result":"server_error"/);
  assert.ok(!/boom|asha|9876543210/.test(l), "the error text and the request never reach the log");
});

test("errors: an unexpected failure in a trigger is logged once (function name, no PII) and re-thrown so Apps Script e-mails the owner", () => {
  const g = fresh();
  g.ctx.SpreadsheetApp.getActiveSpreadsheet = () => { throw new Error("boom asha@college.edu"); };
  g.ctx.MailApp.getRemainingDailyQuota = () => { throw new Error("boom asha@college.edu"); };   // dailyDigest reads the sheet inside its own try
  for (const [fn, evt] of [["sendPendingEmails", "email_catchup"], ["dailyBackup", "backup"], ["dailyDigest", "digest"], ["setupSheet", "setup"]]) {
    g.state.logs.length = 0;
    assert.throws(() => g.ctx[fn](), /boom/, fn);
    const l = g.state.logs.filter((x) => x.includes('"server_error"'));
    assert.equal(l.length, 1, fn + ": " + g.state.logs.join("|"));
    assert.match(l[0], new RegExp('"evt":"' + evt + '"'));
    assert.ok(!/asha|boom/.test(g.state.logs.join("\n")), fn);
  }
});

test("errors: a deliberate trigger failure (no registrations tab, busy lock) logs its own outcome and is not logged a second time as server_error", () => {
  const g = fresh({ lockOk: false });
  assert.throws(() => g.ctx.dailyBackup(), /busy/);
  const l = g.state.logs.join("\n");
  assert.match(l, /"evt":"backup","result":"busy"/);
  assert.ok(!/server_error/.test(l), l);
});
