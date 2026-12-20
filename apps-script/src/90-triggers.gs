/* =====================================================================
   Triggers (time-driven / on-edit) and editor-run entry points
   ===================================================================== */

// Which rows reconcilePayments polls this run, at most RECONCILE_MAX_PER_RUN. Most slots (MAX - ROBIN, 30 of 40) go to the newest
// activity (a person who has just paid is found in the next run, even in a rush), the other RECONCILE_ROBIN_PER_RUN (10) rotate
// round-robin through everything else from a cursor kept in Script Properties, so older rows are never starved.
function pickBatch_(all, capOverride) {
  var cap = capOverride || CONFIG.RECONCILE_MAX_PER_RUN;
  if (all.length <= cap) return all;
  var freshN = Math.max(1, cap - Math.max(0, CONFIG.RECONCILE_ROBIN_PER_RUN));
  var fresh = all.slice().sort(function (a, b) { return a.ts < b.ts ? 1 : (a.ts > b.ts ? -1 : 0); }).slice(0, freshN);
  var taken = {};
  fresh.forEach(function (r) { taken[r.regId] = true; });
  var props = PropertiesService.getScriptProperties();
  var cursor = props.getProperty('RECONCILE_CURSOR') || '';
  var cur = -1;
  all.forEach(function (r, k) { if (r.regId === cursor) cur = k; });
  var after = [], before = [];
  all.forEach(function (r, k) { if (!taken[r.regId]) (k > cur ? after : before).push(r); });
  var rest = after.concat(before).slice(0, cap - fresh.length);
  if (rest.length) props.setProperty('RECONCILE_CURSOR', rest[rest.length - 1].regId);
  return fresh.concat(rest);
}

// Up to RECONCILE_LATE_PER_RUN of the rows older than RECONCILE_MAX_AGE_HOURS, rotating from a cursor of their own.
function pickLate_(late) {
  var n = Math.min(late.length, Math.max(0, CONFIG.RECONCILE_LATE_PER_RUN));
  if (!n) return [];
  var props = PropertiesService.getScriptProperties();
  var cursor = props.getProperty('RECONCILE_LATE_CURSOR') || '', cur = -1;
  late.forEach(function (r, k) { if (r.regId === cursor) cur = k; });
  var order = late.slice(cur + 1).concat(late.slice(0, cur + 1)).slice(0, n);
  props.setProperty('RECONCILE_LATE_CURSOR', order[order.length - 1].regId);
  return order;
}

/**
 * Time-driven safety net (Triggers → Add → reconcilePayments, Time-driven, every 15 minutes).
 * Someone can pay and close the tab before the page confirms. This asks Razorpay about the stored order of every
 * recent row and applies a captured, full-fee payment. Pending rows are marked Paid; Rejected/Cancelled rows
 * only get a review note.
 * Bounded: orders younger than RECONCILE_MAX_AGE_HOURS (plus a few per run, rotating, up to RECONCILE_LATE_MAX_AGE_DAYS), at most RECONCILE_MAX_PER_RUN Razorpay calls per run.
 * The script lock is held only to read the Sheet and to write, never during a Razorpay call, and every row is
 * re-found by its Registration ID before it is written. One failing row never stops the others.
 */
function reconcilePayments() { return runTrigger_('reconcile', reconcilePayments_); }
function reconcilePayments_() {
  if (!hasRazorpay_()) return;
  var counts = { candidates: 0, too_old: 0, deferred: 0, paid: 0, already_paid: 0, needs_review: 0, none: 0, authorized: 0, authorized_stuck: 0, changed: 0, gone: 0, errors: 0, busy: 0 };

  var list;
  try {
    list = withLock_(function () {
      var t = table_(), now = Date.now(), maxAge = CONFIG.RECONCILE_MAX_AGE_HOURS * HOUR_MS;
      var verifiedMaxAge = Math.max(maxAge, CONFIG.RECONCILE_VERIFIED_MAX_AGE_DAYS * 24 * HOUR_MS);
      var pend = [], dead = [], late = [];
      var lateMaxAge = Math.max(maxAge, CONFIG.RECONCILE_LATE_MAX_AGE_DAYS * 24 * HOUR_MS);
      for (var i = 0; i < t.rows.length; i++) {
        var orderId = t.get(i, 'Razorpay order ID');
        if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !t.get(i, 'Registration ID')) continue;
        var st = canonStatus_(t.get(i, 'Status'));
        // 'Payment submitted' too: the person may have sent a UTR and also paid on Razorpay (it is then marked Paid and the UTR is
        // flagged). A Verified row with no recorded Razorpay payment is polled (for RECONCILE_VERIFIED_MAX_AGE_DAYS) so a second
        // (Razorpay) payment gets flagged for refund review.
        var isPend = st === 'Pending payment' || st === 'Payment submitted';
        var isDead = st === 'Rejected' || st === 'Cancelled' || (st === 'Verified' && !t.get(i, 'Razorpay payment ID'));
        if (!isPend && !isDead) continue;
        var notes = t.get(i, 'Notes');
        if (isDead && (notes.indexOf('needs refund/review') > -1 || notes.indexOf('Second payment') > -1)) continue;   // already flagged
        var ts = stampMs_(t.get(i, 'Created at'));
        if (now - ts > (st === 'Verified' ? verifiedMaxAge : maxAge)) {   // an unreadable stamp is NOT skipped
          // An unpaid row that holds an order is still worth a glance for a week: Razorpay orders do not expire.
          if (isPend && now - ts <= lateMaxAge) late.push({ regId: t.get(i, 'Registration ID'), orderId: orderId, ts: ts });
          else counts.too_old++;
          continue;
        }
        (isPend ? pend : dead).push({ regId: t.get(i, 'Registration ID'), orderId: orderId, ts: isNaN(ts) ? Infinity : ts });
      }
      var all = pend.concat(dead);
      counts.candidates = all.length + late.length;
      var lateBatch = pickLate_(late);
      var batch = pickBatch_(all, CONFIG.RECONCILE_MAX_PER_RUN - lateBatch.length).concat(lateBatch);
      counts.late = lateBatch.length;
      counts.deferred = all.length + late.length - batch.length;
      return batch;
    });
  } catch (err) {
    throw alert_('reconcile', 'snapshot_failed', err);   // re-thrown: the trigger's failure e-mail reaches the owner
  }
  if (!Array.isArray(list)) { log_('reconcile', 'busy'); return; }

  var streak = 0;
  for (var k = 0; k < list.length; k++) {
    var c = list[k];
    var got;
    try { got = fetchCaptured_(c.orderId); } catch (err) { got = null; }   // no lock held; a network error / timeout counts as a failure
    if (!got) {
      counts.errors++;
      if (++streak >= 5) { counts.aborted = 1; break; }   // Razorpay is down: stop burning quota
      continue;
    }
    streak = 0;
    if (!got.payment && got.off) {   // captured for another amount: flag it for the owner, never mark Paid
      try {
        counts.off = (counts.off || 0) + 1;
        flagOffAmountFor_(c.regId, c.orderId, got.off);
      } catch (err) { counts.errors++; }
      continue;
    }
    if (!got.payment && got.authorized) {   // Razorpay holds the money but has not captured it: counted apart from "no payment"
      counts.authorized++;
      var madeMs = Number(got.authorized.created_at) * 1000;
      if (madeMs && Date.now() - madeMs > CONFIG.AUTHORIZED_FLAG_MINUTES * 60000) {
        counts.authorized_stuck++;
        try {
          withLock_(function () {
            var t = table_(), i = t.find('Registration ID', c.regId);
            if (i >= 0 && t.get(i, 'Razorpay order ID') === c.orderId && noteOnce_(t, i, 'Authorized, not captured', 'Authorized, not captured — check Razorpay capture settings')) log_('payment', 'authorized_stuck');
          });
        } catch (err) { counts.errors++; }
      }
      continue;
    }
    if (!got.payment) { counts.none++; continue; }
    try {
      var outcome = withLockMail_(function () {
        var t = table_();
        var i = t.find('Registration ID', c.regId);                 // re-find: rows may have moved during the fetch
        if (i < 0) return 'gone';
        if (t.get(i, 'Razorpay order ID') !== c.orderId) return 'changed';
        return applyPayment_(t, i, String(got.payment.id));
      });
      if (typeof outcome !== 'string') { counts.busy++; continue; }
      counts[outcome] = (counts[outcome] || 0) + 1;
    } catch (err) {
      counts.errors++;
    }
  }
  log_('reconcile', 'done', counts);
  noteReconcile_(counts);
  try { sendPendingEmails_(); } catch (err) { log_('email_catchup', 'failed'); }   // one trigger is enough when Razorpay is on
}

/**
 * Optional installable trigger (Triggers → Add → onSheetEdit, From spreadsheet, On edit).
 * When you set Status to "Verified" the counter refreshes and the person gets their email. Works for a single cell
 * and for a fill-down / paste over many rows: every edited Status cell is looked at. A row that already has an
 * 'Email sent at' is never mailed again. At most EMAIL_MAX_PER_RUN are sent per edit; sendPendingEmails sends the rest.
 */
function onSheetEdit(e) { return runTrigger_('email', function () { return onSheetEdit_(e); }); }
function onSheetEdit_(e) {
  if (!e || !e.range) return;
  var rng = e.range;
  var sh = rng.getSheet();
  if (CONFIG.SHEET_NAME && sh.getName() !== CONFIG.SHEET_NAME) return;
  var statusCol = table_().headers.indexOf('Status') + 1;
  var c1 = rng.getColumn(), c2 = c1 + rng.getNumColumns() - 1;
  var r1 = Math.max(2, rng.getRow()), r2 = rng.getRow() + rng.getNumRows() - 1;
  if (statusCol < c1 || statusCol > c2 || r2 < 2) return;
  CacheService.getScriptCache().remove('count');
  // 1) Under the lock, only look and mark: each row to mail gets 'Email sent at' = 'sending <time>' (so no other run, trigger
  //    or edit can pick it up) and its details are copied out. 2) Mails go out with the lock RELEASED (a MailApp call can take
  //    seconds, and the lock is what register / order / confirm wait on). 3) Each result is recorded under its own short lock:
  //    the real time on success, the mark cleared on failure so the hourly catch-up retries it. (deliverJobs_)
  var jobs = withLock_(function () {
    var t = table_();   // fresh, under the lock
    var quota = Math.max(0, MailApp.getRemainingDailyQuota());
    var cap = Math.min(CONFIG.EMAIL_MAX_PER_RUN, quota), picked = [];
    for (var i = r1 - 2; i <= r2 - 2 && i < t.rows.length && picked.length < cap; i++) {
      var job = claimMail_(t, i);
      if (job) picked.push(job);
    }
    return picked;
  });
  if (!Array.isArray(jobs)) { log_('email', 'busy'); return; }
  var counts = deliverJobs_(jobs);
  counts.picked = jobs.length;
  log_('email', 'edit_done', counts);
}

/**
 * Time-driven (Triggers → Add → dailyBackup, Time-driven, Day timer, 2am to 3am).
 * Copies the Registrations tab into the SAME spreadsheet as a hidden tab "Backup yyyy-MM-dd" (India date; a second run the same
 * day replaces that day's copy) and deletes the older "Backup yyyy-MM-dd" tabs it made beyond the newest CONFIG.BACKUP_KEEP (7).
 * It stays inside this spreadsheet (see @OnlyCurrentDoc), so it protects against a wrong sort, paste or delete, not against
 * losing the spreadsheet itself: for that, File → Download → .xlsx now and then. Restore = unhide the tab, copy its rows back.
 * The copy is taken under the script lock so no registration is half-written in it. Logs counts only.
 */
function dailyBackup() { return runTrigger_('backup', dailyBackup_); }
function dailyBackup_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = sheet_(ss);
  if (!sh) throw alert_('backup', 'no_sheet', new Error('dailyBackup: the registrations tab was not found. Nothing was copied.'));
  var name = 'Backup ' + stamp_().slice(0, 10);
  var res = withLock_(function () {
    ss.getSheets().forEach(function (x) { if (x.getName() === name) ss.deleteSheet(x); });   // today's earlier copy, replaced
    var copy = sh.copyTo(ss);
    copy.setName(name);
    copy.hideSheet();
    var mine = ss.getSheets().filter(function (x) { return BACKUP_RE.test(x.getName()) && x.getName() !== sh.getName(); })
      .sort(function (a, b) { return a.getName() < b.getName() ? 1 : (a.getName() > b.getName() ? -1 : 0); });   // newest first
    var old = mine.slice(Math.max(1, CONFIG.BACKUP_KEEP));
    old.forEach(function (x) { ss.deleteSheet(x); });
    return { kept: mine.length - old.length, deleted: old.length };
  });
  if (res && res.error === 'busy') throw alert_('backup', 'busy', new Error('dailyBackup: the script was busy (lock not available), so no backup was made today.'));
  log_('backup', 'done', res);
}

/**
 * Time-driven (Triggers → Add → dailyDigest, Time-driven, Day timer, 8am to 9am). One e-mail a day to the script owner
 * (Session.getEffectiveUser().getEmail()), about ten lines: registrations by Status, rows whose Notes ask for a decision
 * (Registration IDs only, never names, e-mails or phones), what reconcilePayments did, confirmations still waiting, mail
 * quota left, and how often needs_review / schema_mismatch / amount_mismatch / quota_exhausted happened since the last digest.
 * It is sent every day on purpose: a day without it means the trigger, the script or the account is broken (heartbeat).
 * Clear a row's Notes cell once you have dealt with its flag, or it is listed again tomorrow.
 */
function dailyDigest() { return runTrigger_('digest', dailyDigest_); }
function dailyDigest_() {
  var to = '';
  try { to = String(Session.getEffectiveUser().getEmail() || ''); } catch (e) { to = ''; }
  if (!EMAIL_RE.test(to)) throw alert_('digest', 'no_recipient', new Error('dailyDigest: cannot read the script owner\'s e-mail address, so nothing was sent.'));

  var ops = readOps_(), lines = [], attention = false;
  lines.push('NON HUB daily check, ' + stamp_() + ' IST, backend ' + VERSION);
  try {
    var t = table_(), by = {}, flagged = [], waiting = 0;
    for (var i = 0; i < t.rows.length; i++) {
      var cs = canonStatus_(t.get(i, 'Status')) || 'Other';
      by[cs] = (by[cs] || 0) + 1;
      var note = t.get(i, 'Notes');
      if (FLAG_RE.test(note)) flagged.push({ id: t.get(i, 'Registration ID') || 'row ' + (i + 2), money: MONEY_FLAG_RE.test(note) });
      if (CONFIG.SEND_CONFIRMATION_EMAIL && (cs === 'Paid' || cs === 'Verified') && !emailDone_(t.get(i, 'Email sent at')) && EMAIL_RE.test(t.get(i, 'Email'))) waiting++;
    }
    lines.push('Registrations (' + t.rows.length + '): ' + STATUSES.concat(['Other']).map(function (k) { return k + ' ' + (by[k] || 0); }).join(', '));
    if (flagged.length) {
      attention = true;
      // Money flags (refunds, second payments, wrong amounts, uncaptured payments) are listed first and counted on their own,
      // so a flood of "Same email" flags can never push them out of the e-mail.
      var money = flagged.filter(function (f) { return f.money; }), ids = money.concat(flagged.filter(function (f) { return !f.money; })).map(function (f) { return f.id; });
      if (money.length) lines.push('PAYMENT FLAGS (' + money.length + '): ' + money.slice(0, 15).map(function (f) { return f.id; }).join(', ') + (money.length > 15 ? ' and ' + (money.length - 15) + ' more' : '') + '. Check these first.');
      lines.push('Needs your review (' + flagged.length + '): ' + ids.slice(0, 15).join(', ') + (ids.length > 15 ? ' and ' + (ids.length - 15) + ' more' : '') + '. Read the Notes cell, then clear it.');
    } else lines.push('Needs your review: nothing.');
    lines.push('Confirmations waiting to be e-mailed: ' + waiting);
    try {
      var pr = partnerReport_(t).filter(function (r) { return r[0] !== '(direct)'; });
      lines.push(pr.length
        ? 'Partners (paid / all), see the Partners tab: ' + pr.slice(0, 10).map(function (r) { return r[0] + ' ' + r[2] + '/' + r[1]; }).join(', ') + (pr.length > 10 ? ' and ' + (pr.length - 10) + ' more' : '')
        : 'Partners: no sign-ups from partner links yet.');
    } catch (err) { lines.push('Partners: the Partners tab could not be updated.'); }
  } catch (err) {
    attention = true;
    lines.push('Registrations: the sheet could not be read (' + (err && err.message === 'schema_mismatch' ? 'a column was renamed or removed: schema_mismatch' : 'error') + '). Check the Registrations tab headers.');
  }
  var r = ops.reconcile;
  if (!hasRazorpay_()) lines.push('Razorpay: no keys set (UPI only).');
  else if (!r.runs) { attention = true; lines.push('Razorpay: reconcilePayments has NOT run since the last digest. Check its trigger.'); }
  else {
    if (r.errors || r.aborted) attention = true;
    if (r.authorized) { if (r.authorized_stuck) attention = true; lines.push('Authorized but not captured: ' + r.authorized + ' now, ' + (r.authorized_stuck || 0) + ' over ' + CONFIG.AUTHORIZED_FLAG_MINUTES + ' minutes. Razorpay capture must be Automatic (Settings, Payment capture).'); }
    lines.push('Razorpay checks since the last digest: ' + r.runs + ' runs, ' + r.paid + ' paid, ' + r.needs_review + ' needs review, ' + r.errors + ' errors, ' + r.aborted + ' stopped early (last run ' + r.last + ').');
  }
  var quota = Math.max(0, MailApp.getRemainingDailyQuota());
  lines.push('Mail quota left today: ' + quota);
  var ev = TRACKED_EVENTS.map(function (k) { if (ops.events[k]) attention = true; return k + ' ' + (Number(ops.events[k]) || 0); });
  lines.push('Events since the last digest: ' + ev.join(', '));
  try {
    var tabs = SpreadsheetApp.getActiveSpreadsheet().getSheets().map(function (x) { return x.getName(); }).filter(function (n) { return BACKUP_RE.test(n); }).sort();
    if (tabs.length) lines.push('Backups: ' + tabs.length + ' tabs, newest "' + tabs[tabs.length - 1] + '".');
    else { attention = true; lines.push('Backups: none yet. Check the dailyBackup trigger.'); }
  } catch (err) { lines.push('Backups: could not be listed.'); }

  if (quota < 1) { log_('digest', 'quota_exhausted'); return; }   // cannot send; the counters stay for tomorrow
  MailApp.sendEmail({ to: to, subject: 'NON HUB daily check: ' + (attention ? 'action needed' : 'all fine'), body: lines.join('\n') });
  // Start the next day's counts (what this digest reported is subtracted, so a run that happened meanwhile is not lost).
  try {
    var now = readOps_();
    TRACKED_EVENTS.forEach(function (k) { now.events[k] = Math.max(0, (Number(now.events[k]) || 0) - (Number(ops.events[k]) || 0)); });
    ['runs', 'paid', 'needs_review', 'errors', 'aborted'].forEach(function (k) { now.reconcile[k] = Math.max(0, (Number(now.reconcile[k]) || 0) - (Number(r[k]) || 0)); });
    writeOps_(now);
  } catch (err) { log_('digest', 'reset_failed'); }
  log_('digest', 'sent');
}

/** Optional: clears the cached count instantly. */
function clearCountCache() {
  CacheService.getScriptCache().remove('count');
}
