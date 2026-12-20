// Runs assets/js/registered.js in a VM with a minimal fake DOM and a fake fetch,
// so the confirmation page's lookup logic can be tested with plain Node.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const JS = path.join(__dirname, "..", "..", "assets", "js");
const SCRIPT = path.join(JS, "registered.js");
// The shared modules every page script needs, in the order the pages load them.
const MODULES = ["store.js", "api.js", "rules.js"];
function runModules(ctx, names) {
  names.forEach((f) => vm.runInContext(fs.readFileSync(path.join(JS, f), "utf8"), ctx, { filename: f }));
}

function fakeEl(id, opts) {
  opts = opts || {};
  const cls = new Set(opts.classes || []);
  const listeners = {};
  const el = {
    id,
    hidden: !!opts.hidden,
    href: "",
    textContent: "",
    value: "",
    disabled: false,
    style: {},
    children: {},
    classList: {
      add: (...c) => c.forEach((x) => cls.add(x)),
      remove: (...c) => c.forEach((x) => cls.delete(x)),
      contains: (c) => cls.has(c),
      toggle: (c, on) => { (on === undefined ? !cls.has(c) : on) ? cls.add(c) : cls.delete(c); }
    },
    get className() { return Array.from(cls).join(" "); },
    set className(v) { cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => cls.add(x)); },
    set innerHTML(v) { throw new Error("innerHTML must not be used on #" + id); },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    setAttribute(k, v) { el.attrs = el.attrs || {}; el.attrs[k] = String(v); },
    removeAttribute(k) { if (el.attrs) delete el.attrs[k]; },
    focus() { el.focused = true; },
    appendChild(c) { el.kids = el.kids || []; el.kids.push(c); return c; },
    querySelector(sel) { return el.children[sel] || null; },
    fire(type, ev) { (listeners[type] || []).forEach((fn) => fn(ev)); }
  };
  return el;
}

function loadRegistered(opts) {
  opts = opts || {};
  const els = {};
  ["lookupEmail", "lookupLast4", "lookupResult", "confirmPill", "confirmLead", "nextOne", "rid", "ridBox"].forEach((id) => { els[id] = fakeEl(id); });
  els.calBtn = fakeEl("calBtn", { hidden: true });
  els.shareBtn = fakeEl("shareBtn", { hidden: true });
  els.lookup = fakeEl("lookup", { hidden: true, classes: ["lookup"] });
  els.lookupForm = fakeEl("lookupForm");
  els.button = fakeEl("button");
  els.lookupForm.children.button = els.button;
  els.confirmTitle = fakeEl("confirmTitle");
  els.confirmTitle.firstChild = { nodeValue: "" };
  els.confirmTitle.children.span = fakeEl("span");
  els[".check"] = fakeEl("check");
  els[".confirm .counter"] = fakeEl("counter");
  els[".confirm .counter"].parentNode = { removeChild: () => { els.counterRemoved = true; } };
  els.grid = fakeEl("grid", { classes: ["confirm__grid", "confirm__grid--single"] });

  const fetchCalls = [];
  const fetchOpts = [];
  const ctx = {
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
    location: { origin: "https://hub.example", pathname: "/registered.html", search: opts.search || "" },
    document: {
      getElementById: (id) => els[id] || null,
      querySelector: (sel) => (sel === ".confirm__grid" ? els.grid : (els[sel] || null))
    },
    fetch(url, init) {
      fetchCalls.push(url);
      fetchOpts.push(init || {});
      const r = opts.response || { status: 200, body: { ok: true, registered: false } };
      return Promise.resolve({
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: () => Promise.resolve(r.body)
      });
    }
  };
  ctx.window = ctx;
  ctx.NON_HUB = Object.assign({
    counterEndpoint: "https://script.google.com/macros/s/TEST/exec",
    enableEmailCheck: true,
    event: { name: "NON HUB", startISO: "2027-01-17T10:00:00+05:30", endISO: "2027-01-17T17:30:00+05:30", venue: "V", city: "C" }
  }, opts.config || {});
  vm.createContext(ctx);
  ctx.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  runModules(ctx, MODULES);
  vm.runInContext(fs.readFileSync(SCRIPT, "utf8"), ctx, { filename: "registered.js" });

  async function submit(email, last4) {
    els.lookupEmail.value = email;
    els.lookupLast4.value = last4;
    els.lookupForm.fire("submit", { preventDefault() {} });
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    return els.lookupResult;
  }
  return { els, fetchCalls, fetchOpts, submit };
}

/* ---------- register.js ---------- */
const REG_SCRIPT = path.join(__dirname, "..", "..", "assets", "js", "register.js");
const REG_IDS = ["regAlert", "regSubmit", "regClosed", "payStep", "payRef", "payName", "payTrack", "payAmount", "payBtnAmount",
  "upiAmount", "payOnline", "payUpi", "payNone", "upiHeading", "upiId", "upiApp", "upiQrBox", "upiQrCode", "upiQr", "upiCopy",
  "utrForm", "utrBtn", "f-utr", "e-utr", "payBtn", "editDetails"];
const VALID = { name: "Asha Rao", email: "asha@college.edu", phone: "9876543210", college: "IIT Test", degree: "B.Tech / B.E.", year: "1st year", track: "Entrepreneur", website: "" };

// Loads register.js with a fake DOM and fetch. opts: config, session (stored JSON), responses (array of
// { status, body } or { stall: true }), regexUnsupported (RegExp throws on the "u" flag, like an old browser).
function loadRegister(opts) {
  opts = opts || {};
  const els = {};
  REG_IDS.forEach((id) => { els[id] = fakeEl(id, { hidden: id !== "regSubmit" && id !== "utrBtn" && id !== "payBtn" && id !== "editDetails" && id !== "upiCopy" && id !== "utrForm" && id !== "f-utr" }); });
  els.payStep.hidden = true;
  els.payStep.insertBefore = () => {};
  els.payStep.querySelector = () => null;
  els.e = {};
  els["f-utr"].setAttribute = () => {};
  const form = fakeEl("regForm", { hidden: true });
  const controls = {};
  Object.keys(VALID).forEach((k) => {
    controls[k] = fakeEl("f-" + k);
    controls[k].type = k === "track" ? "text" : "text";
    controls[k].setAttribute = () => {};
    controls[k].value = VALID[k];
  });
  controls.terms = fakeEl("f-terms"); controls.terms.type = "checkbox"; controls.terms.checked = true; controls.terms.setAttribute = () => {};
  form.elements = controls;
  els.regForm = form;
  Object.keys(VALID).concat("terms").forEach((k) => { els["e-" + k] = fakeEl("e-" + k); els["e-" + k].closest = () => null; });

  const posts = [];
  const created = [];   // every element register.js creates (the pay alert <p> is the first)
  const timers = [];
  const store = {};
  if (opts.session) store.nonhub_reg_session = JSON.stringify(opts.session);
  const local = Object.assign({}, opts.local || {});
  const responses = (opts.responses || []).slice();
  const doc = fakeEl("document");
  const ctx = {
    AbortController, console: { log() {}, warn() {}, error() {} }, Promise, JSON, Number, String, Object, Array, Math, Error, encodeURIComponent,
    RegExp: opts.regexUnsupported ? function (src, flags) { if (flags && flags.indexOf("u") > -1) throw new SyntaxError("Invalid regular expression"); return new RegExp(src, flags); } : RegExp,
    // 20 s abort timers are recorded (fire them with timers[i]()); the short busy-retry pause runs at once.
    setTimeout(fn, ms) { if (ms >= 20000) { timers.push(fn); return timers.length; } setImmediate(fn); return 0; },
    clearTimeout() {},
    location: { href: "" },
    sessionStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    localStorage: { getItem: (k) => (k in local ? local[k] : null), setItem: (k, v) => { local[k] = String(v); }, removeItem: (k) => { delete local[k]; } },
    document: Object.assign(doc, {
      getElementById: (id) => els[id] || null,
      querySelector: () => null,
      createElement: (tag) => { const e = fakeEl(tag); created.push(e); return e; },
      createTextNode: (t) => ({ text: t }),
      head: { appendChild() {} }
    }),
    fetch(url, init) {
      const body = JSON.parse(init.body);
      posts.push(body);
      const r = responses.shift() || { status: 200, body: { ok: false, error: "invalid" } };
      return Promise.resolve({
        ok: (r.status || 200) >= 200 && (r.status || 200) < 300,
        status: r.status || 200,
        json: () => (r.stall
          ? new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("AbortError"))))
          : Promise.resolve(r.body))
      });
    },
    window: null
  };
  // form.querySelector isn't used; the form is found by id.
  ctx.window = ctx;
  ctx.NON_HUB = Object.assign({ counterEndpoint: "https://script.google.com/macros/s/TEST/exec", payment: { upiId: "pay@bank", payeeName: "NON HUB" } }, opts.config || {});
  vm.createContext(ctx);
  runModules(ctx, MODULES);
  vm.runInContext(fs.readFileSync(REG_SCRIPT, "utf8"), ctx, { filename: "register.js" });

  const tick = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  return {
    els, form, controls, posts, timers, store, ctx, tick, payAlert: created.filter((e) => e.id === "p")[0],
    // announce the live count the way main.js does
    count(detail) { doc.fire("nonhub:count", { detail }); },
    async submit() { form.fire("submit", { preventDefault() {} }); await tick(); }
  };
}

module.exports = { loadRegistered, loadRegister, fakeEl, runModules, JS };
