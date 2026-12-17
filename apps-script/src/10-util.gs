/* =====================================================================
   Utilities: time, strings, cell safety, logging, response shaping
   ===================================================================== */

function stamp_() { return Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm:ss'); }

// The inverse of stamp_(): milliseconds since the epoch, or NaN if the cell is not in that format.
function stampMs_(s) {
  var m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(String(s).trim());
  return m ? Date.parse(m[1] + 'T' + m[2] + '+05:30') : NaN;
}

// Removes control characters (and invisible bidi overrides) from text.
function unsafeStrip_(s) { return String(s).replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/g, ''); }

// Every value written to the Sheet goes through here. A leading = + - @ would make Sheets
// (or Excel, on export) run it as a formula, so such values are stored with a leading apostrophe.
function cell_(v) {
  v = unsafeStrip_(v == null ? '' : v);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function choice_(v, list) { return typeof v === 'string' && list.indexOf(v) > -1 ? v : ''; }
// A request field as a string; anything that is not a string (number, array, object, null) becomes ''.
function str_(v) { return typeof v === 'string' ? v : ''; }
function inList_(v, list) { v = String(v).trim().toLowerCase(); return list.some(function (x) { return x.toLowerCase() === v; }); }

// Mailbox identity for limits and duplicate checks: lower case, "+tag" dropped from the part before the @,
// and for gmail.com / googlemail.com the dots too (Gmail ignores them). Everything else is left alone.
function normEmail_(email) {
  var e = String(email == null ? '' : email).trim().toLowerCase();
  var at = e.lastIndexOf('@');
  if (at < 1) return e;
  var local = e.slice(0, at), domain = e.slice(at + 1);
  var plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (domain === 'gmail.com' || domain === 'googlemail.com') { local = local.replace(/\./g, ''); domain = 'gmail.com'; }
  return local + '@' + domain;
}

// Logs the outcome only (never emails, phones, names or tokens) to Executions / Cloud Logging.
// `counts` (optional) is a plain object of numbers, e.g. reconcile totals.
function log_(evt, outcome, counts) {
  var o = { evt: evt, result: outcome };
  if (counts) o.counts = counts;
  console.log(JSON.stringify(o));
  // Events the owner should hear about in the daily digest are also counted (dailyDigest). Logging itself never fails because of it.
  if (TRACKED_EVENTS.indexOf(outcome) > -1) { try { bumpEvent_(outcome); } catch (e) { /* counters are best effort */ } }
}

// Response shaping. Every handler/service answer goes out through out_ (log the outcome, return the body) or fail_.
function out_(evt, outcome, body) { log_(evt, outcome); return body; }
// A refusal: { ok:false, error } where `error` is the code the browser sees (it defaults to the outcome that is logged).
function fail_(evt, outcome, error) { return out_(evt, outcome, { ok: false, error: error || outcome }); }

/* One error-handling pattern.
   - Web requests: the router catches anything unexpected and answers serverError_(evt): the outcome is logged (the event name only,
     never the request, the person or the error text) and the browser gets { ok:false, error:'server_error' }.
   - Triggers / editor-run functions: runTrigger_ logs the same outcome for an unexpected error and RE-THROWS it, so Apps Script
     still shows the failed execution and e-mails the owner. A deliberate failure is raised with alert_, which logs its own,
     more specific outcome and marks the error so runTrigger_ does not log it a second time. */
function serverError_(evt) { return fail_(evt, 'server_error'); }
function alert_(evt, outcome, err) {
  log_(evt, outcome);
  if (!(err instanceof Error)) err = new Error(String(err));
  err.logged = true;
  return err;
}
function runTrigger_(evt, fn) {
  try { return fn(); } catch (err) {
    if (!(err && err.logged)) log_(evt, 'server_error');
    throw err;
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
