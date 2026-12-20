/*
 * NON HUB — browser state, in one place (window.NonHubStore).
 * Every read or write of sessionStorage / localStorage goes through here, so the keys and the
 * "storage may be blocked" handling live in one file. Nothing here touches the DOM or the network.
 *   sessionStorage (this tab only): the registration draft and the payment session.
 *   localStorage (this browser): the last live count, the motion / sound preferences, and the community partner
 *   (from a tracking link ?p=<code>, kept 30 days so a sign-up a few days later is still credited).
 * Storage can throw (private mode, blocked cookies): reads then return the empty value, writes do nothing.
 */
(function () {
  "use strict";
  var KEYS = {
    draft: "nonhub_reg_draft",
    session: "nonhub_reg_session",
    count: "nonhub_count",
    motion: "nonhub_motion",
    sound: "nonhub_sound",
    partner: "nonhub_partner"
  };
  var PARTNER_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;          // must match PARTNER_RE in apps-script/src/00-config.gs
  var PARTNER_DAYS = 30;
  function partnerCode(v) { v = String(v == null ? "" : v).trim().toLowerCase(); return PARTNER_RE.test(v) ? v : ""; }

  function readJson(area, key) {
    try { return JSON.parse(window[area].getItem(key) || "null"); } catch (e) { return null; }
  }
  function writeJson(area, key, value) {
    try { window[area].setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  function readText(area, key) {
    try { return window[area].getItem(key); } catch (e) { return null; }
  }
  function writeText(area, key, value) {
    try { window[area].setItem(key, String(value)); } catch (e) {}
  }
  function remove(area, key) {
    try { window[area].removeItem(key); } catch (e) {}
  }

  window.NonHubStore = {
    KEYS: KEYS,
    // Registration form draft: { name, email, phone, college, degree, year, track } (all strings).
    getDraft: function () { return readJson("sessionStorage", KEYS.draft); },
    setDraft: function (d) { writeJson("sessionStorage", KEYS.draft, d); },
    clearDraft: function () { remove("sessionStorage", KEYS.draft); },
    // Payment session after a successful "register": { registrationId, token, amount, razorpay, upi, name, email, phone, track }.
    getSession: function () { return readJson("sessionStorage", KEYS.session); },
    setSession: function (s) { writeJson("sessionStorage", KEYS.session, s); },
    clearSession: function () { remove("sessionStorage", KEYS.session); },
    // Both of the above, once the registration is finished.
    clearRegistration: function () { remove("sessionStorage", KEYS.draft); remove("sessionStorage", KEYS.session); },
    // Last live registration count (so the counter paints at once on the next page). null = none cached.
    getCount: function () { return readText("localStorage", KEYS.count); },
    setCount: function (n) { writeText("localStorage", KEYS.count, n); },
    // "still" (motion paused) or "live".
    getMotion: function () { return readText("localStorage", KEYS.motion); },
    setMotion: function (v) { writeText("localStorage", KEYS.motion, v); },
    // "on" or "off".
    getSound: function () { return readText("localStorage", KEYS.sound); },
    setSound: function (v) { writeText("localStorage", KEYS.sound, v); },
    // Community partner from a tracking link. Last link wins; forgotten after 30 days. "" = none.
    getPartner: function () {
      var p = readJson("localStorage", KEYS.partner);
      if (!p || !partnerCode(p.code) || !(Date.now() - Number(p.at) < PARTNER_DAYS * 86400000)) return "";
      return p.code;
    },
    setPartner: function (code) { code = partnerCode(code); if (code) writeJson("localStorage", KEYS.partner, { code: code, at: Date.now() }); return code; },
    // Reads ?p=<code> (or utm_source=<code>) from a query string, remembers it, and returns the code ("" if none / invalid).
    capturePartner: function (search) {
      var m = String(search || "").match(/[?&]p=([^&#]*)/) || String(search || "").match(/[?&]utm_source=([^&#]*)/);
      if (!m) return "";
      var v; try { v = decodeURIComponent(m[1].replace(/\+/g, " ")); } catch (e) { return ""; }
      return this.setPartner(v);
    }
  };
})();
