// Loads apps-script/Code.gs into an isolated VM context with in-memory fakes of
// the Apps Script services it uses, so the web app can be tested with plain Node.
// Nothing here talks to Google or Razorpay: UrlFetchApp is a fake you program per test.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const CODE_PATH = path.join(__dirname, "..", "..", "apps-script", "Code.gs");
const signed = (buf) => Array.from(buf).map((b) => (b > 127 ? b - 256 : b)); // Apps Script returns signed bytes

function loadGas(opts) {
  opts = opts || {};
  const state = {
    values: opts.values || [["Timestamp"]],
    cache: new Map(),
    lockOk: opts.lockOk !== false,
    now: opts.now || Date.UTC(2027, 0, 10, 10, 0, 0),
    sheetReads: 0,
    logs: [],
    props: Object.assign({}, opts.props || {}),
    fetches: [],
    fetchHandler: opts.fetchHandler || (() => ({ code: 500, body: {} })),
    mails: [],
    uuid: 0,
    flushes: 0,
    lockHeld: false,
    events: []       // ordered "flush" / "release" / "acquire" markers, for lock-ordering tests
  };

  const sheet = {
    getName() { return "Registrations"; },
    getDataRange() {
      // Like Google Sheets: a leading apostrophe forces plain text and is not part of the displayed value.
      return { getDisplayValues() { state.sheetReads++; return state.values.map((r) => r.map((c) => (c == null ? "" : String(c).replace(/^'/, "")))); } };
    },
    getRange(row, col) {
      return {
        getDisplayValue() {
          const r = state.values[row - 1];
          const c = r && r[col - 1];
          return c == null ? "" : String(c).replace(/^'/, "");
        },
        setValue(v) {
          while (state.values.length < row) state.values.push([]);
          const r = state.values[row - 1];
          while (r.length < col) r.push("");
          r[col - 1] = v;
        }
      };
    },
    appendRow(arr) { state.values.push(arr.slice()); }
  };

  const ctx = {
    SpreadsheetApp: {
      flush() { state.flushes++; state.events.push("flush"); },
      getActiveSpreadsheet() {
        return { getSheets() { return [sheet]; }, getSheetByName() { return sheet; } };
      }
    },
    CacheService: {
      getScriptCache() {
        return {
          get(k) { return state.cache.has(k) ? state.cache.get(k) : null; },
          put(k, v) { state.cache.set(k, String(v)); },
          remove(k) { state.cache.delete(k); }
        };
      }
    },
    LockService: {
      getScriptLock() {
        return {
          tryLock() { if (state.lockOk) { state.lockHeld = true; state.events.push("acquire"); } return state.lockOk; },
          releaseLock() { state.lockHeld = false; state.events.push("release"); }
        };
      }
    },
    PropertiesService: {
      getScriptProperties() {
        return { getProperty(k) { return Object.prototype.hasOwnProperty.call(state.props, k) ? state.props[k] : null; } };
      }
    },
    UrlFetchApp: {
      fetch(url, o) {
        state.fetches.push({ url, opts: o });
        const r = state.fetchHandler(url, o) || { code: 500, body: {} };
        return { getResponseCode() { return r.code; }, getContentText() { return JSON.stringify(r.body); } };
      }
    },
    MailApp: { sendEmail(m) { state.mails.push(m); } },
    ContentService: {
      MimeType: { JSON: "JSON" },
      createTextOutput(s) {
        return { content: s, mime: null, setMimeType(m) { this.mime = m; return this; } };
      }
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" },
      Charset: { UTF_8: "utf8" },
      computeDigest(alg, value) {
        return signed(crypto.createHash(alg).update(String(value), "utf8").digest());
      },
      computeHmacSha256Signature(value, key) {
        return signed(crypto.createHmac("sha256", String(key)).update(String(value), "utf8").digest());
      },
      base64Encode(s) { return Buffer.from(String(s), "utf8").toString("base64"); },
      getUuid() { state.uuid++; return "uuid-" + state.uuid + "-" + crypto.randomBytes(4).toString("hex"); },
      // Asia/Kolkata wall-clock time of the fake clock (state.now), as "yyyy-MM-dd HH:mm:ss".
      formatDate() { return new Date(state.now + 5.5 * 3600 * 1000).toISOString().slice(0, 19).replace("T", " "); }
    },
    console: {
      log() { state.logs.push(Array.prototype.join.call(arguments, " ")); },
      warn() { state.logs.push(Array.prototype.join.call(arguments, " ")); },
      error() { state.logs.push(Array.prototype.join.call(arguments, " ")); }
    },
    Date: class extends Date {
      constructor(...a) { super(...(a.length ? a : [state.now])); }
      static now() { return state.now; }
    }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(CODE_PATH, "utf8"), ctx, { filename: "Code.gs" });

  function call(params) {
    const out = ctx.doGet({ parameter: params || {} });
    return { body: JSON.parse(out.content), mime: out.mime };
  }
  function post(body) {
    const contents = typeof body === "string" ? body : JSON.stringify(body);
    const out = ctx.doPost({ postData: { contents, length: contents.length, type: "text/plain" } });
    return { body: JSON.parse(out.content), mime: out.mime };
  }
  return { ctx, state, call, post, source: fs.readFileSync(CODE_PATH, "utf8") };
}

module.exports = { loadGas };
