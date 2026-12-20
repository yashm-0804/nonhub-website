/* =====================================================================
   Community partners: sign-ups per tracking link
   ===================================================================== */

/**
 * Rebuilds the "Partners" tab: one line per partner code (plus "(direct)" for sign-ups without one) with the number of
 * registrations, paid or verified, payment submitted and pending, and the partner's tracking link. Read-only on the
 * Registrations tab; the Partners tab is overwritten each time (don't type into it). Run it from the editor any time,
 * and dailyDigest runs it every morning. Returns the rows (used by the digest e-mail).
 */
function partnerReport() { return runTrigger_('partners', partnerReport_); }
function partnerReport_(t) {
  t = t || table_();
  var by = Object.create(null);   // a code like 'constructor' must be counted like any other
  for (var i = 0; i < t.rows.length; i++) {
    var code = String(t.get(i, 'Partner') || '').toLowerCase();
    if (!PARTNER_RE.test(code)) code = '(direct)';
    var r = by[code] || (by[code] = { all: 0, paid: 0, submitted: 0, pending: 0 });
    var st = canonStatus_(t.get(i, 'Status'));
    r.all++;
    if (st === 'Paid' || st === 'Verified') r.paid++;
    else if (st === 'Payment submitted') r.submitted++;
    else if (st === 'Pending payment') r.pending++;
  }
  var codes = Object.keys(by).sort(function (a, b) { return by[b].paid - by[a].paid || by[b].all - by[a].all || (a < b ? -1 : 1); });
  var rows = codes.map(function (c) {
    return [c, by[c].all, by[c].paid, by[c].submitted, by[c].pending, c === '(direct)' ? '' : SITE_URL + '/?p=' + c];
  });
  var head = ['Partner', 'Registrations', 'Paid or verified', 'Payment submitted', 'Pending payment', 'Tracking link'];
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(PARTNERS_TAB) || ss.insertSheet(PARTNERS_TAB);
  var out = [head].concat(rows.map(function (r) { return r.map(function (v) { return typeof v === 'number' ? v : cell_(v); }); }));
  out.push(['Updated ' + stamp_() + ' IST by partnerReport', '', '', '', '', '']);
  sh.clearContents();
  sh.getRange(1, 1, out.length, head.length).setValues(out);
  sh.getRange(1, 1, 1, head.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  log_('partners', 'report', { partners: codes.length });
  return rows;
}
