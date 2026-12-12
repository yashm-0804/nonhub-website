/**
 * NON HUB — registration counter + lookup endpoint.
 *
 * Paste this into the Apps Script editor of the Google Sheet that holds the
 * Google Form responses (Sheet → Extensions → Apps Script), then
 * Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
 * Put the web app URL in assets/js/config.js → counterEndpoint.
 *
 *   GET ?action=count                 → { ok: true, count: 123 }
 *   GET ?action=verify&email=a@b.com  → { ok: true, registered: true, firstName: "Asha", status: "Verified" }
 *
 * The lookup only ever returns a first name and a status, never other form data.
 */

var CONFIG = {
  SHEET_NAME: '',              // Responses tab name; blank = first tab ("Form Responses 1")
  EMAIL_HEADER: 'email',       // Header containing this text is used as the email column
  NAME_HEADER: 'name',         // Header containing this text is used for the first name ('' to never return a name)
  STATUS_HEADER: '',           // Optional: a column you add, e.g. "Payment Status"
  COUNT_ONLY_STATUS: '',       // Optional: only count rows whose status equals this, e.g. "Verified"
  COUNT_OFFSET: 0,             // Optional: add offline / manual registrations
  CACHE_SECONDS: 30            // How long the count is cached (keeps the Sheet fast under traffic)
};

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.action === 'verify') return json_(verify_(p.email));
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

function verify_(email) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return { ok: false, error: 'Invalid email' };
  }
  var data = rows_();
  var e = col_(data.headers, CONFIG.EMAIL_HEADER);
  if (e < 0) return { ok: false, error: 'No email column' };
  var n = CONFIG.NAME_HEADER ? col_(data.headers, CONFIG.NAME_HEADER, e) : -1;
  var s = CONFIG.STATUS_HEADER ? col_(data.headers, CONFIG.STATUS_HEADER) : -1;

  for (var i = data.rows.length - 1; i >= 0; i--) {   // newest entry wins
    var r = data.rows[i];
    if (String(r[e]).trim().toLowerCase() === email) {
      var first = n >= 0 ? String(r[n]).trim().split(/\s+/)[0] : '';
      return {
        ok: true,
        registered: true,
        firstName: first.slice(0, 40),
        status: s >= 0 ? String(r[s]).trim().slice(0, 40) : ''
      };
    }
  }
  return { ok: true, registered: false };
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
