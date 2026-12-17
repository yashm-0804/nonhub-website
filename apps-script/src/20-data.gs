/* =====================================================================
   Data layer: the Registrations tab, read through table_ (strict) or rows_ (lenient), plus the ops counters
   ===================================================================== */

// The Registrations tab (CONFIG.SHEET_NAME, or the first tab when that is blank), or null when it is not there.
function sheet_(ss) {
  return CONFIG.SHEET_NAME ? ss.getSheetByName(CONFIG.SHEET_NAME) : ss.getSheets()[0];
}

// The Registrations tab as a small table API: read once, find, update and append by column name.
// Fails closed: if any column in COLUMNS is missing from the header row (renamed, deleted, wrong tab) it throws
// 'schema_mismatch' instead of silently dropping fields or skipping the duplicate check.
// update() re-checks that the row still belongs to the same Registration ID right before writing, because a human
// may have sorted, inserted or deleted rows since the read; if it moved, the row is re-found by ID, and if it is gone
// nothing is written. update() returns the row's (possibly new) index: callers must use it for later reads of that row.
function table_() {
  var sh = sheet_(SpreadsheetApp.getActiveSpreadsheet());
  if (!sh) throw new Error('missing sheet');
  var self = { headers: [], rows: [] };
  function load() {
    var values = sh.getDataRange().getDisplayValues();
    var headers = (values[0] || []).map(function (h) { return String(h).trim(); });
    for (var m = 0; m < COLUMNS.length; m++) {
      if (headers.indexOf(COLUMNS[m]) < 0) { log_('table', 'schema_mismatch'); throw new Error('schema_mismatch'); }
    }
    self.headers = headers;
    self.rows = values.slice(1);
  }
  function c(name) {
    var k = self.headers.indexOf(name);
    if (k < 0) throw new Error('missing column');
    return k;
  }
  function shown(v) { return String(v).replace(/^'/, ''); }   // what the Sheet displays for a value written with a leading apostrophe
  load();
  self.get = function (i, name) { var k = self.headers.indexOf(name); return k < 0 ? '' : String(self.rows[i][k] == null ? '' : self.rows[i][k]).trim(); };
  self.find = function (name, value) {
    var k = c(name);
    for (var i = 0; i < self.rows.length; i++) if (String(self.rows[i][k]).trim() === value) return i;
    return -1;
  };
  self.update = function (i, obj) {
    var idCol = c('Registration ID');
    var expected = String(self.rows[i][idCol]).trim();
    if (!expected) { log_('table', 'row_without_id'); throw new Error('stale_row'); }
    var live = String(sh.getRange(i + 2, idCol + 1).getDisplayValue()).trim();
    if (live !== expected) {                       // the Sheet changed under us: find the person again
      load();
      i = self.find('Registration ID', expected);
      if (i < 0) { log_('table', 'stale_row'); throw new Error('stale_row'); }
      log_('table', 'row_relocated');
    }
    var names = Object.keys(obj);
    names.forEach(function (name) { c(name); });   // every field must have a column before anything is written
    names.forEach(function (name) {
      var k = c(name), v = cell_(obj[name]);
      var rg = sh.getRange(i + 2, k + 1);
      rg.setNumberFormat('@');   // plain text first, or Sheets turns "499" / a UTR into a number
      rg.setValue(v);
      self.rows[i][k] = shown(v);
    });
    return i;
  };
  self.append = function (obj) {
    Object.keys(obj).forEach(function (name) {
      if (self.headers.indexOf(name) < 0) { log_('table', 'unknown_field'); throw new Error('unknown_field'); }
    });
    var row = self.headers.map(function (h) { return obj.hasOwnProperty(h) ? cell_(obj[h]) : ''; });
    var at = sh.getLastRow() + 1;   // under the script lock, so this is the row appendRow would have used
    // Unlike appendRow, getRange cannot write past the grid (a new tab has 1,000 rows): grow it first, 200 rows at a time.
    if (at > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), Math.max(200, at - sh.getMaxRows()));
    var rg = sh.getRange(at, 1, 1, row.length);
    rg.setNumberFormat('@');          // new rows may lie beyond the formatted area: text before the values go in
    rg.setValues([row]);
    self.rows.push(row.map(shown));
  };
  return self;
}

// The lenient reader, for the public counter and the lookup only: no strict schema check, columns found by header text
// (col_), a missing tab reads as an empty table. Everything that WRITES, or decides on money, uses table_.
function rows_() {
  var sh = sheet_(SpreadsheetApp.getActiveSpreadsheet());
  var values = sh ? sh.getDataRange().getDisplayValues() : [[]];
  return { headers: values[0] || [], rows: values.slice(1) };
}

// Finds the first header containing `needle` (case-insensitive), skipping column `skip`.
function col_(headers, needle, skip) {
  needle = String(needle).toLowerCase();
  if (!needle) return -1;
  for (var i = 0; i < headers.length; i++) {
    if (i !== skip && String(headers[i]).toLowerCase().indexOf(needle) > -1) return i;
  }
  return -1;
}

// Ops counters (daily digest): see OPS_KEY and TRACKED_EVENTS in 00-config.gs.
function readOps_() {
  var o = {};
  try { o = JSON.parse(PropertiesService.getScriptProperties().getProperty(OPS_KEY) || '{}') || {}; } catch (e) { o = {}; }
  o.events = o.events || {};
  o.reconcile = o.reconcile || { runs: 0, paid: 0, needs_review: 0, errors: 0, aborted: 0, last: '' };
  return o;
}
function writeOps_(o) { PropertiesService.getScriptProperties().setProperty(OPS_KEY, JSON.stringify(o)); }
function bumpEvent_(name) {
  var o = readOps_();
  o.events[name] = (Number(o.events[name]) || 0) + 1;
  writeOps_(o);
}
function noteReconcile_(c) {
  try {
    var o = readOps_(), r = o.reconcile;
    r.authorized = c.authorized || 0; r.authorized_stuck = c.authorized_stuck || 0;   // a snapshot of the latest run, not a running total
    r.runs++; r.paid += c.paid || 0; r.needs_review += c.needs_review || 0; r.errors += c.errors || 0; r.aborted += c.aborted || 0; r.last = stamp_();
    writeOps_(o);
  } catch (e) { /* the digest is a convenience: never break a payment run for it */ }
}
