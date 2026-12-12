// Loads apps-script/Code.gs into an isolated VM context with in-memory fakes of
// the Apps Script services it uses, so the web app can be tested with plain Node.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const CODE_PATH = path.join(__dirname, "..", "..", "apps-script", "Code.gs");

function loadGas(opts) {
  opts = opts || {};
  const state = {
    values: opts.values || [["Timestamp"]],
    cache: new Map(),
    lockOk: opts.lockOk !== false,
    now: opts.now || Date.UTC(2027, 0, 10, 10, 0, 0),
    sheetReads: 0,
    logs: []
  };

  const sheet = {
    getDataRange() {
      return { getDisplayValues() { state.sheetReads++; return state.values.map((r) => r.slice()); } };
    }
  };

  const ctx = {
    SpreadsheetApp: {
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
        return { tryLock() { return state.lockOk; }, releaseLock() {} };
      }
    },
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
        // Apps Script returns signed bytes (-128..127)
        return Array.from(crypto.createHash(alg).update(String(value), "utf8").digest()).map((b) => (b > 127 ? b - 256 : b));
      }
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
  return { ctx, state, call, source: fs.readFileSync(CODE_PATH, "utf8") };
}

module.exports = { loadGas };
