// Runs assets/js/registered.js in a VM with a minimal fake DOM and a fake fetch,
// so the confirmation page's lookup logic can be tested with plain Node.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SCRIPT = path.join(__dirname, "..", "..", "assets", "js", "registered.js");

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
    querySelector(sel) { return el.children[sel] || null; },
    fire(type, ev) { (listeners[type] || []).forEach((fn) => fn(ev)); }
  };
  return el;
}

function loadRegistered(opts) {
  opts = opts || {};
  const els = {};
  ["calBtn", "shareBtn", "lookupEmail", "lookupLast4", "lookupResult", "confirmPill", "confirmLead", "nextOne", "rid", "ridBox"].forEach((id) => { els[id] = fakeEl(id); });
  els.lookup = fakeEl("lookup", { hidden: true, classes: ["card", "glass", "lookup"] });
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

module.exports = { loadRegistered };
