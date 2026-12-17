/* =====================================================================
   Setup / migration (run once from the Apps Script editor)
   ===================================================================== */

/**
 * Run once from the editor after pasting a new Code.gs (and again whenever COLUMNS changes), BEFORE deploying a new version.
 * Safe on a Sheet that already holds registrations: if the header row differs from COLUMNS, every row is carried over
 * BY HEADER NAME into the new order (older names such as Timestamp / Name / Phone are understood), columns that no longer
 * exist are dropped, and a new 'Email sent at' column is marked "before tracking" on rows already Paid / Verified so the
 * catch-up never re-mails them. A copy of the old tab ("Backup before migration ...") is made first. If the header
 * already matches, only the formats and the Status drop-down are re-applied. Runs under the script lock; logs counts only.
 */
function setupSheet() { return runTrigger_('setup', setupSheet_); }
function setupSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(CONFIG.SHEET_NAME) || ss.insertSheet(CONFIG.SHEET_NAME);
  var done = withLock_(function () { var m = migrateSheet_(ss, sh); textify_(sh); return m; });
  if (done && done.error === 'busy') throw new Error('setupSheet: the script is busy (lock not available). Wait a minute and run it again. Nothing was changed.');
  sh.getRange(1, 1, 1, COLUMNS.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  // Plain text, so phone numbers, UTRs and IDs are never turned into numbers or dates.
  sh.getRange(2, 1, sh.getMaxRows() - 1, COLUMNS.length).setNumberFormat('@');
  var statusRule = SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).setAllowInvalid(false).build();
  sh.getRange(2, COLUMNS.indexOf('Status') + 1, sh.getMaxRows() - 1, 1).setDataValidation(statusRule);
}

// Re-writes every data cell as plain text from what the Sheet displays. A cell stored as a number (e.g. an Amount typed in
// before the column was text, shown right-aligned) becomes the same text; nothing visible changes.
function textify_(sh) {
  var vals = sh.getDataRange().getDisplayValues();
  if (vals.length < 2) return;
  var w = Math.max(COLUMNS.length, vals[0].length);
  var body = vals.slice(1).map(function (r) { var o = r.map(String); while (o.length < w) o.push(''); return o; });
  var rg = sh.getRange(2, 1, body.length, w);
  rg.setNumberFormat('@');
  rg.setValues(body);
}

function migrateSheet_(ss, sh) {
  var values = sh.getDataRange().getDisplayValues();
  var headers = (values[0] || []).map(function (h) { return String(h).trim(); });
  var oldCols = 0;
  values.forEach(function (r) { oldCols = Math.max(oldCols, r.length); });
  var dataRows = values.slice(1).filter(function (r) { return r.some(function (c) { return String(c).trim() !== ''; }); });

  if (headers.slice(0, COLUMNS.length).join('\u0001') === COLUMNS.join('\u0001')) { log_('setup', 'header_ok'); return { ok: true }; }

  if (!dataRows.length) {   // nothing to carry over: just (re)write the header
    sh.getRange(1, 1, 1, Math.max(oldCols, COLUMNS.length)).clearContent();
    sh.getRange(1, 1, 1, COLUMNS.length).setNumberFormat('@');
    sh.getRange(1, 1, 1, COLUMNS.length).setValues([COLUMNS]);
    log_('setup', 'header_written');
    return { ok: true };
  }

  var lower = headers.map(function (h) { return h.toLowerCase(); });
  var map = COLUMNS.map(function (name) {
    var k = lower.indexOf(name.toLowerCase());
    if (k >= 0) return k;
    for (var alias in LEGACY_HEADERS) {
      if (LEGACY_HEADERS[alias] === name && lower.indexOf(alias) >= 0) return lower.indexOf(alias);
    }
    return -1;
  });
  if (map[COLUMNS.indexOf('Email')] < 0 || map[COLUMNS.indexOf('Status')] < 0) {
    throw alert_('setup', 'unrecognised', new Error('setupSheet: cannot recognise the existing columns (no Email / Status header), so no rows were moved. Nothing was changed.'));
  }

  var sentCol = COLUMNS.indexOf('Email sent at'), statusIdx = COLUMNS.indexOf('Status');
  var out = dataRows.map(function (r) {
    var o = COLUMNS.map(function (name, k) { return map[k] >= 0 && r[map[k]] != null ? String(r[map[k]]) : ''; });
    if (map[sentCol] < 0) {
      var st = canonStatus_(o[statusIdx]);
      if (st === 'Paid' || st === 'Verified') o[sentCol] = 'before tracking';
    }
    return o;
  });
  var used = {};
  map.forEach(function (k) { if (k >= 0) used[k] = true; });
  var added = map.filter(function (k) { return k < 0; }).length;
  var dropped = headers.filter(function (h, k) { return h !== '' && !used[k]; }).length;

  sh.copyTo(ss).setName('Backup before migration ' + stamp_());   // if this throws, nothing has been touched
  var all = [COLUMNS.slice()].concat(out);
  sh.getRange(1, 1, all.length, COLUMNS.length).setNumberFormat('@');   // text, so nothing becomes a number, date or formula
  sh.getRange(1, 1, all.length, COLUMNS.length).setValues(all);
  if (oldCols > COLUMNS.length) sh.getRange(1, COLUMNS.length + 1, values.length, oldCols - COLUMNS.length).clearContent();
  if (values.length > all.length) sh.getRange(all.length + 1, 1, values.length - all.length, COLUMNS.length).clearContent();
  log_('setup', 'migrated', { rows: out.length, dropped: dropped, added: added, backup: 1 });
  return { ok: true };
}
