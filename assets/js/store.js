/*
 * NON HUB — browser state, in one place (window.NonHubStore).
 * Every read or write of sessionStorage / localStorage goes through here, so the keys and the
 * "storage may be blocked" handling live in one file. Nothing here touches the DOM or the network.
 *   sessionStorage (this tab only): the registration draft and the payment session.
 *   localStorage (this browser): the last live count, and the motion / sound preferences.
 * Storage can throw (private mode, blocked cookies): reads then return the empty value, writes do nothing.
 */
(function () {
  "use strict";
  var KEYS = {
    draft: "nonhub_reg_draft",
    session: "nonhub_reg_session",
    count: "nonhub_count",
    motion: "nonhub_motion",
    sound: "nonhub_sound"
  };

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
    setSound: function (v) { writeText("localStorage", KEYS.sound, v); }
  };
})();
