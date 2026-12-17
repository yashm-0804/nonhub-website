/*
 * NON HUB — the one way to talk to the backend (window.NonHubApi).
 * The backend is the Apps Script web app in apps-script/Code.gs (config.js -> counterEndpoint).
 *   post(body)  -> Promise of the server's JSON; never rejects.
 *   get(params) -> Promise of the server's JSON for a GET (the live count); never rejects.
 *   messageFor(errorCode, context) -> the friendly sentence for an error code.
 * Failures come back as { ok: false, error: "<code>" }: "network" (timeout, offline, bad status, unreadable body)
 * or "not_connected" (no counterEndpoint configured). Server errors keep the server's own code.
 */
(function () {
  "use strict";
  // 35 s: Apps Script requests may run for up to 30 s, and the first request after a new deployment (a cold start)
  // can take ~20 s. Giving up earlier tells people "couldn't reach the server" while the server still finishes.
  var TIMEOUT_MS = 35000;

  function endpoint() { return (window.NON_HUB || {}).counterEndpoint || ""; }
  var NETWORK = { ok: false, error: "network" };

  // One request with a 35 s limit that also covers reading the body, so a stalled body can't leave a button disabled.
  function request(url, opts) {
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, TIMEOUT_MS) : null;
    if (ctl) opts.signal = ctl.signal;
    var done = function () { if (timer) clearTimeout(timer); };
    return fetch(url, opts)
      .then(function (r) {
        if (!r.ok) throw new Error("network");
        return r.json();
      })
      .then(function (d) { done(); return d; }, function () { done(); return NETWORK; });
  }

  function wait() { return new Promise(function (res) { setTimeout(res, 1200 + Math.random() * 800); }); }

  // text/plain keeps this a "simple" request: Apps Script can't answer a CORS preflight. Nothing personal goes in a URL.
  // One automatic retry after a short pause when the server says "busy" (it did nothing, so repeating is safe).
  // Network errors are not retried: the person decides.
  function post(body, attempt) {
    if (!endpoint()) return Promise.resolve({ ok: false, error: "not_connected" });
    var opts = { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body) };
    return request(endpoint(), opts).then(function (d) {
      if (d && d.error === "busy" && !attempt) return wait().then(function () { return post(body, 1); });
      return d;
    });
  }

  // params become the query string, in the order given (the caller adds a cache-buster such as t: Date.now()).
  function get(params) {
    var base = endpoint();
    if (!base) return Promise.resolve({ ok: false, error: "not_connected" });
    var q = Object.keys(params || {}).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); }).join("&");
    return request(base + (q ? (base.indexOf("?") > -1 ? "&" : "?") + q : ""), {});
  }

  var MESSAGES = {
    already_registered: "This email is already registered.",
    full: "Sorry, registrations are full. Follow Nexus of Nerds for the next edition.",
    closed: "Registrations are closed right now.",
    rate_limited: "Too many attempts. Please try again later.",
    busy: "We're busy right now and couldn't take your request. Nothing was saved. Please wait a minute and press Register again.",
    online_payment_unavailable: "Online payment isn't available right now. Please use UPI below.",
    payment_error: "We couldn't start the payment. Please try again.",
    not_verified: "We couldn't verify that payment. If money was deducted, don't pay again: contact us with your registration ID.",
    not_found: "Your session expired. Please submit your details again.",
    not_payable: "This registration can't be paid right now. Please contact us with your registration ID.",
    invalid_utr: "Enter the transaction ID (UTR) from your UPI receipt. It's usually 12 digits.",
    upi_unavailable: "UPI payment isn't available right now.",
    network: "We couldn't reach the server. Check your connection and try again.",
    not_connected: "Registration isn't connected yet. Please try again later.",
    invalid: "Some details need another look."
  };
  // Context-specific wording. "pay" = the pay and UPI steps: they have no Register button to press, and
  // nothing may be charged twice, so "busy" says something else. "lookup" = the status check on the confirmation page.
  var CONTEXT = {
    pay: { busy: "The server is busy. Nothing was charged twice — wait a minute and try again." },
    lookup: {
      rate_limited: "Too many checks right now. Please try again later.",
      "*": "Couldn't check right now. Your form is still submitted — please try again later."
    }
  };

  // Returns "" for a code it doesn't know, so the caller picks its own fallback.
  function messageFor(code, context) {
    var c = context && CONTEXT[context];
    if (c) {
      if (c[code]) return c[code];
      if (c["*"]) return c["*"];
    }
    return MESSAGES[code] || "";
  }

  window.NonHubApi = { post: post, get: get, messageFor: messageFor };
})();
