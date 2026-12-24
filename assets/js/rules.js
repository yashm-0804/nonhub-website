/*
 * NON HUB — client-side validation rules and normalisers (window.NonHubRules).
 * They mirror the server (apps-script/Code.gs, which has the final word); they only help people
 * fix mistakes before sending. Pure functions: no DOM, no network, no storage.
 * A rule takes the field's value and returns "" (fine) or the message to show.
 */
(function () {
  "use strict";

  // Last 10 digits of an Indian mobile number: drops spaces, "+91" and a leading 0.
  function digits10(v) {
    var d = String(v).replace(/\D/g, "");
    if (d.length === 12 && d.indexOf("91") === 0) d = d.slice(2);
    if (d.length === 11 && d.charAt(0) === "0") d = d.slice(1);
    return d;
  }

  // Unicode property escapes need a modern browser; older ones would fail to parse the whole file.
  // Built in try/catch so they fall back to a looser letters check (the server has the final word).
  var NAME_RE;
  try { NAME_RE = new RegExp("^[\\p{L}][\\p{L}\\p{M} .'\\u2019-]*$", "u"); }
  catch (e) { NAME_RE = /^[^\d!-&(-,\/:-@\[-`{-~]+$/; }

  // In form order: the first problem gets focus.
  var RULES = {
    name: function (v) { return v.length >= 2 && NAME_RE.test(v) ? "" : "Enter your full name."; },
    // One line on purpose (tests/frontend/form-contract compares it with the server). ASCII only: MailApp can refuse other characters.
    email: function (v) { return /^(?=[\x00-\x7F]*$)[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(v) ? "" : (/[^\x00-\x7F]/.test(v) ? "Use an email address with plain English letters, digits and symbols only (no accented or other characters)." : "Enter a valid email, like name@college.edu."); },
    phone: function (v) { return /^[6-9]\d{9}$/.test(digits10(v)) ? "" : "Enter a 10-digit Indian mobile number."; },
    college: function (v) { return v.length >= 2 ? "" : "Enter your college."; },
    degree: function (v) { return v ? "" : "Choose your degree."; },
    year: function (v) { return v ? "" : "Choose your year."; },
    track: function (v) { return v ? "" : "Choose a track."; },
    // Optional, free text: only its length is checked (the server trims it to 500 characters too).
    expect: function (v) { return String(v).length <= 500 ? "" : "Please keep this under 500 characters."; },
    terms: function (v) { return v === true ? "" : "Please accept the terms to continue."; }
  };

  // UPI transaction ID: whitespace removed, upper-case; 10-25 letters or digits (usually 12 digits).
  function normaliseUtr(raw) { return String(raw).replace(/\s+/g, "").toUpperCase(); }
  function isUtr(v) { return /^[A-Z0-9]{10,25}$/.test(v); }

  // Status lookup on the confirmation page (looser than registration on purpose: it only has to look like an email).
  function lookupEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? "" : "Please enter a valid email address."; }
  function lookupLast4(v) { return /^[0-9]{4}$/.test(v) ? "" : "Please enter the last 4 digits of your phone number."; }

  window.NonHubRules = {
    RULES: RULES,
    FIELDS: Object.keys(RULES),
    digits10: digits10,
    normaliseUtr: normaliseUtr,
    isUtr: isUtr,
    lookupEmail: lookupEmail,
    lookupLast4: lookupLast4
  };
})();
