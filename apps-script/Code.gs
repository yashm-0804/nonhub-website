/** @OnlyCurrentDoc */
// ↑ Limits this script to the spreadsheet it is attached to. Keep it.

/**
 * NON HUB — registration counter + lookup endpoint.
 *
 * Paste this into the Apps Script editor of the Google Sheet that holds the
 * Google Form responses (Sheet → Extensions → Apps Script), then
 * Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
 * Put the web app URL in assets/js/config.js → counterEndpoint.
 *
 *   GET ?action=count                            → { ok: true, count: 123 }
 *   GET ?action=verify&email=a@b.com&last4=3210  → { ok: true, registered: true, firstName: "Asha", status: "Verified" }
 *
 * The lookup needs the email AND the last 4 digits of the phone number used in
 * the form. A wrong number gets the same answer as an unknown email. It only
 * ever returns a first name and a status, never other form data, and it is
 * rate-limited per email and overall. Set ENABLE_VERIFY: false to switch it off.
 */

var CONFIG = {
  SHEET_NAME: '',              // Responses tab name; blank = first tab ("Form Responses 1")
  EMAIL_HEADER: 'email',       // Header containing this text is used as the email column
  NAME_HEADER: 'name',         // Header containing this text is used for the first name ('' to never return a name)
  STATUS_HEADER: '',           // Optional: a column you add, e.g. "Payment Status"
  COUNT_ONLY_STATUS: '',       // Recommended: set to 'Verified' (with STATUS_HEADER) so Form spam / unpaid rows don't inflate the count
  COUNT_OFFSET: 0,             // Optional: add offline / manual registrations
  CACHE_SECONDS: 30,           // How long the count is cached (keeps the Sheet fast under traffic)

  // Registration lookup (registered.html → "Check your registration")
  ENABLE_VERIFY: true,         // false = the server refuses every lookup
  PHONE_HEADER: 'phone',       // Header containing this text is the phone column (last 4 digits are the second check)
  VERIFY_MAX_PER_EMAIL_PER_HOUR: 5,  // Attempts per email address per hour
  VERIFY_MAX_PER_MINUTE: 60    // Lookups per minute across everyone (caps bulk enumeration)
};

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.action === 'verify') return json_(verify_(p.email, p.last4));
    return json_({ ok: true, count: count_() });
  } catch (err) {
    return json_({ ok: false, error: 'Server error' });
  }
}

function count_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('count');
  if (hit !== null) return Number(hit);

  var data = rows_();
  var n;
  if (CONFIG.COUNT_ONLY_STATUS && CONFIG.STATUS_HEADER) {
    var s = col_(data.headers, CONFIG.STATUS_HEADER);
    var want = CONFIG.COUNT_ONLY_STATUS.toLowerCase();
    n = s < 0 ? 0 : data.rows.filter(function (r) { return String(r[s]).trim().toLowerCase() === want; }).length;
  } else {
    n = data.rows.filter(function (r) { return r.join('').trim() !== ''; }).length;
  }
  n += Number(CONFIG.COUNT_OFFSET) || 0;
  cache.put('count', String(n), CONFIG.CACHE_SECONDS);
  return n;
}

function verify_(email, last4) {
  if (!CONFIG.ENABLE_VERIFY) return result_('disabled', { ok: false, error: 'Lookup disabled' });

  email = String(email || '').trim().toLowerCase();
  last4 = String(last4 || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !/^\d{4}$/.test(last4)) {
    return result_('invalid', { ok: false, error: 'Invalid input' });
  }

  var limited = throttle_(email);
  if (limited === 'busy') return result_('busy', { ok: false, error: 'Busy' });
  if (limited) return result_('rate_limited_' + limited, { ok: false, error: 'rate_limited' });

  var data = rows_();
  var e = col_(data.headers, CONFIG.EMAIL_HEADER);
  var ph = col_(data.headers, CONFIG.PHONE_HEADER, e);
  if (e < 0 || ph < 0) return result_('misconfigured', { ok: false, error: 'Lookup unavailable' });
  var n = CONFIG.NAME_HEADER ? col_(data.headers, CONFIG.NAME_HEADER, e) : -1;
  var s = CONFIG.STATUS_HEADER ? col_(data.headers, CONFIG.STATUS_HEADER) : -1;

  var phoneFormatIssue = false;
  for (var i = data.rows.length - 1; i >= 0; i--) {   // newest matching entry wins
    var r = data.rows[i];
    if (String(r[e]).trim().toLowerCase() !== email) continue;
    var rawPhone = String(r[ph]);
    // A phone the Sheet stores/shows as a number appears in scientific notation ("9.12346E+09");
    // its digits are rounded, so matching on them would both lock out the owner and let an
    // attacker match the mangled value. Fail closed and flag it. Fix: format the column as Plain text.
    if (/[eE]/.test(rawPhone)) { phoneFormatIssue = true; continue; }
    var digits = rawPhone.replace(/\D/g, '');
    if (digits.length < 4 || digits.slice(-4) !== last4) continue;
    var first = n >= 0 ? String(r[n]).trim().split(/\s+/)[0] : '';
    return result_('found', {
      ok: true,
      registered: true,
      firstName: first.slice(0, 40),
      status: s >= 0 ? String(r[s]).trim().slice(0, 40) : ''
    });
  }
  // Unknown email and wrong digits get the same answer. phoneFormatIssue is logged (not told to the caller).
  return result_(phoneFormatIssue ? 'phone_misformatted' : 'not_found', { ok: true, registered: false });
}

// Rolling-window counters in the script cache, updated under a lock.
// Returns '' when allowed, 'global' or 'email' when over a limit, 'busy' when the lock is unavailable (fail closed).
// Apps Script cannot see the caller's IP, so limits are per email and overall.
function throttle_(email) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return 'busy';
  try {
    var cache = CacheService.getScriptCache();
    var t = Date.now();
    if (!slideOk_(cache, 'v:g', 60000, CONFIG.VERIFY_MAX_PER_MINUTE, t)) return 'global';
    if (!slideOk_(cache, 'v:e:' + sha256_(email), 3600000, CONFIG.VERIFY_MAX_PER_EMAIL_PER_HOUR, t)) return 'email';
    return '';
  } finally {
    lock.releaseLock();
  }
}

// Approximate sliding window: the current fixed window plus the weighted tail of the previous one.
// This stops the burst a plain fixed window allows right on a window boundary (e.g. 5 at :59 + 5 at :00).
// Records the hit and returns true when the request is within the limit.
function slideOk_(cache, base, windowMs, maxN, t) {
  var idx = Math.floor(t / windowMs);
  var curKey = base + ':' + idx;
  var cur = Number(cache.get(curKey)) || 0;
  var prev = Number(cache.get(base + ':' + (idx - 1))) || 0;
  var usage = prev * (1 - (t % windowMs) / windowMs) + cur;
  if (usage + 1 > maxN) return false;
  cache.put(curKey, String(cur + 1), Math.ceil(windowMs / 1000) * 2);
  return true;
}

// Hex SHA-256, so cache keys never hold a raw email address.
function sha256_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

// Logs the outcome only (no email, digits or names) to Executions / Cloud Logging, then returns the response.
function result_(outcome, body) {
  console.log(JSON.stringify({ evt: 'verify', result: outcome }));
  return body;
}

function rows_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = CONFIG.SHEET_NAME ? ss.getSheetByName(CONFIG.SHEET_NAME) : ss.getSheets()[0];
  var values = sh.getDataRange().getDisplayValues();
  return { headers: values[0] || [], rows: values.slice(1) };
}

// Finds the first header containing `needle` (case-insensitive), skipping column `skip`.
function col_(headers, needle, skip) {
  needle = String(needle).toLowerCase();
  for (var i = 0; i < headers.length; i++) {
    if (i !== skip && String(headers[i]).toLowerCase().indexOf(needle) > -1) return i;
  }
  return -1;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Optional: clears the cached count instantly on each new submission.
 *  Add a trigger: Triggers → Add → clearCountCache, From spreadsheet, On form submit. */
function clearCountCache() {
  CacheService.getScriptCache().remove('count');
}
