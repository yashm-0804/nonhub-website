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
    mailQuota: opts.mailQuota == null ? 100 : opts.mailQuota,   // MailApp.getRemainingDailyQuota()
    mailFail: false,         // true = sendEmail throws (service error)
    backups: [],             // names of sheets made by copyTo (setupSheet's pre-migration backup)
    tabs: [],                // extra tabs in the spreadsheet (copyTo results): { name, values, hidden }
    owner: opts.owner == null ? "owner@example.com" : opts.owner,   // Session.getEffectiveUser().getEmail()
    setupCalls: { formats: 0, validations: 0, frozen: 0 },
    validationRules: [],
    formats: [],             // plain-text ('@') rectangles set through setNumberFormat: [r1, c1, r2, c2]
    uuid: 0,
    flushes: 0,
    lockHeld: false,
    sleeps: [],              // every Utilities.sleep(ms): { ms, lockHeld }
    events: []       // ordered "flush" / "release" / "acquire" markers, for lock-ordering tests
  };

  // Like Sheets: a numeric-looking string written to a cell that is NOT plain text is stored as a number.
  const isText = (r, c) => state.formats.some((f) => r >= f[0] && r <= f[2] && c >= f[1] && c <= f[3]);
  const parse = (v, r, c) => (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && !isText(r, c) ? Number(v) : v);
  const disp = (c) => (c == null ? "" : String(c).replace(/^'/, ""));
  const sheet = {
    getName() { return "Registrations"; },
    getMaxColumns() { return Math.max(26, ...state.values.map((r) => r.length)); },
    // Like Sheets: a grid of maxRows rows (1,000 for a new tab); getRange writes past it throw, appendRow grows it.
    getMaxRows() { return Math.max(state.maxRows || 1000, state.values.length); },
    insertRowsAfter(after, n) { state.maxRows = Math.max(state.maxRows || 1000, state.values.length) + n; },
    getLastRow() { return state.values.length; },
    setFrozenRows() { state.setupCalls.frozen++; },
    copyTo() {
      // A copy is a real extra tab: it shows up in getSheets(), can be hidden and deleted (dailyBackup relies on that).
      const copy = state.values.map((r) => r.slice());
      const tab = { name: "Copy of Registrations", values: copy, hidden: false };
      const made = {
        copy,
        setName(n) { tab.name = n; state.backups.push({ name: n, values: copy }); return made; },
        getName() { return tab.name; },
        hideSheet() { tab.hidden = true; return made; },
        isSheetHidden() { return tab.hidden; },
        getLastRow() { return copy.length; },
        _tab: tab
      };
      state.tabs.push(tab);
      return made;
    },
    getDataRange() {
      // Like Google Sheets: a leading apostrophe forces plain text and is not part of the displayed value.
      return { getDisplayValues() {
        state.sheetReads++;
        const w = Math.max(0, ...state.values.map((r) => r.length));   // rectangular, like Sheets
        return state.values.map((r) => { const o = r.map(disp); while (o.length < w) o.push(""); return o; });
      } };
    },
    getRange(row, col, nr, nc) {
      if (row + (nr || 1) - 1 > sheet.getMaxRows()) throw new Error("Those rows are out of bounds.");
      return {
        getDisplayValue() {
          const r = state.values[row - 1];
          return disp(r && r[col - 1]);
        },
        setValue(v) {
          while (state.values.length < row) state.values.push([]);
          const r = state.values[row - 1];
          while (r.length < col) r.push("");
          r[col - 1] = parse(v, row, col);
        },
        setValues(vs) {
          vs.forEach((vr, a) => vr.forEach((v, b) => {
            while (state.values.length < row + a) state.values.push([]);
            const r = state.values[row - 1 + a];
            while (r.length < col + b) r.push("");
            r[col - 1 + b] = parse(v, row + a, col + b);
          }));
          return this;
        },
        clearContent() {
          for (let a = 0; a < (nr || 1); a++) {
            const r = state.values[row - 1 + a];
            if (!r) continue;
            for (let b = 0; b < (nc || 1); b++) if (col - 1 + b < r.length) r[col - 1 + b] = "";
          }
          // like Sheets' getDataRange: trailing empty cells and rows vanish
          state.values.forEach((r) => { while (r.length && (r[r.length - 1] === "" || r[r.length - 1] == null)) r.pop(); });
          while (state.values.length && state.values[state.values.length - 1].length === 0) state.values.pop();
          return this;
        },
        setFontWeight() { return this; },
        setNumberFormat(f) { state.setupCalls.formats++; if (f === "@") state.formats.push([row, col, row + (nr || 1) - 1, col + (nc || 1) - 1]); return this; },
        setDataValidation(rule) { state.setupCalls.validations++; state.validationRules.push(rule); return this; }
      };
    },
    appendRow(arr) { const n = state.values.length + 1; state.values.push(arr.map((v, k) => parse(v, n, k + 1))); }
  };

  const ctx = {
    SpreadsheetApp: {
      newDataValidation() {
        const b = { list: null, requireValueInList(l) { b.list = l; return b; }, setAllowInvalid() { return b; }, build() { return { list: b.list }; } };
        return b;
      },
      flush() { state.flushes++; state.events.push("flush"); },
      getActiveSpreadsheet() {
        const wrap = (tab) => {
          const w = {
            getName() { return tab.name; }, isSheetHidden() { return tab.hidden; }, getLastRow() { return tab.values.length; }, _tab: tab,
            // Report tabs (e.g. Partners) are written like real sheets: clear, then a block of values.
            clearContents() { tab.values = []; return w; },
            setFrozenRows() { return w; },
            getRange(r, c, nr, nc) {
              const rg = {
                setValues(vs) { vs.forEach((vr, a) => { while (tab.values.length < r + a) tab.values.push([]); vr.forEach((v, b) => { tab.values[r - 1 + a][c - 1 + b] = v; }); }); return rg; },
                setFontWeight() { return rg; }
              };
              return rg;
            }
          };
          return w;
        };
        // Like Sheets: an unknown name is null, except the main tab, which answers to its own name. Tests that never
        // name the main tab still get it for any name that isn't a created tab (backwards compatible).
        const reportTabs = new Set(["Partners"]);
        return {
          getSheets() { return [sheet].concat(state.tabs.map(wrap)); },
          getSheetByName(n) { const t = state.tabs.find((x) => x.name === n); return t ? wrap(t) : (reportTabs.has(n) ? null : sheet); },
          insertSheet(n) {
            if (!n || !reportTabs.has(n)) return sheet;
            const tab = { name: n, values: [], hidden: false };
            state.tabs.push(tab);
            return wrap(tab);
          },
          deleteSheet(s) {
            const k = state.tabs.indexOf(s && s._tab);
            if (k < 0) throw new Error("Cannot delete this sheet");   // the main tab (or a stranger) is never deletable here
            state.tabs.splice(k, 1);
          }
        };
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
        return {
          getProperty(k) { return Object.prototype.hasOwnProperty.call(state.props, k) ? state.props[k] : null; },
          setProperty(k, v) { state.props[k] = String(v); return this; },
          deleteProperty(k) { delete state.props[k]; return this; }
        };
      }
    },
    UrlFetchApp: {
      fetch(url, o) {
        state.fetches.push({ url, opts: o });
        const r = state.fetchHandler(url, o) || { code: 500, body: {} };
        return { getResponseCode() { return r.code; }, getContentText() { return JSON.stringify(r.body); } };
      }
    },
    MailApp: {
      getRemainingDailyQuota() { return state.mailQuota; },
      sendEmail(m) {
        if (state.mailFail) throw new Error("mail service error");
        if (state.mailQuota < 1) throw new Error("Service invoked too many times for one day: email.");
        state.mailQuota--;
        state.mails.push(m);
      }
    },
    Session: { getEffectiveUser() { return { getEmail() { return state.owner; } }; } },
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
      sleep(ms) { state.sleeps.push({ ms, lockHeld: state.lockHeld }); state.now += ms; },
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
