/* =====================================================================
   Confirmation e-mails
   ===================================================================== */

// Call with the script lock held. Claims row i's confirmation e-mail: only a Paid / Verified row with a Registration ID, a valid
// address and no 'Email sent at' yet; marks it 'sending <time>' and returns the job (what to send), else null. The caller sends
// it after releasing the lock (deliverJobs_) and checks the daily quota first.
function claimMail_(t, i) {
  if (!CONFIG.SEND_CONFIRMATION_EMAIL) return null;
  var st = canonStatus_(t.get(i, 'Status'));
  if (st !== 'Paid' && st !== 'Verified') return null;
  if (emailDone_(t.get(i, 'Email sent at'))) return null;
  if (!t.get(i, 'Registration ID')) { log_('email', 'no_id'); return null; }
  if (!EMAIL_RE.test(t.get(i, 'Email'))) { log_('email', 'bad_address'); return null; }
  var j = t.update(i, { 'Email sent at': 'sending ' + stamp_() });
  return emailJob_(t, j);
}

// Sends claimed jobs with NO lock held, then records each result under its own short lock (the time on success; on failure
// the mark is cleared so the catch-up retries). Returns { sent, failed, busy }. If a result cannot be recorded (lock busy) the cell
// keeps its 'sending <time>' mark, which is never mailed twice within EMAIL_SENDING_STALE_MINUTES.
function deliverJobs_(jobs) {
  var counts = { sent: 0, failed: 0, busy: 0 };
  jobs.forEach(function (job) {
    var ok = false;
    try { MailApp.sendEmail(job.mail); ok = true; } catch (err) { log_('email', 'failed'); }
    var done = withLock_(function () {
      var t = table_(), i = t.find('Registration ID', job.regId);   // re-find: rows may have moved
      if (i < 0 || t.get(i, 'Email sent at').indexOf('sending ') !== 0) return 'gone';
      t.update(i, { 'Email sent at': ok ? stamp_() : '' });
      return 'ok';
    });
    if (done !== 'ok') { counts.busy++; log_('email', ok ? 'mark_failed' : 'unmark_failed'); }
    if (ok) counts.sent++; else counts.failed++;
  });
  return counts;
}

// Confirmation e-mails claimed by markPaid_ during this execution, waiting for the lock to be released.
var mailQueue_ = [];
function flushMail_() {
  var jobs = mailQueue_;
  mailQueue_ = [];
  if (!jobs.length) return;
  log_('email', 'confirm_done', deliverJobs_(jobs));
}
// withLock_, then (lock released, even if fn threw) the queued confirmation e-mails. Use for anything that can call markPaid_.
function withLockMail_(fn) {
  try { return withLock_(fn); } finally { flushMail_(); }
}

// What one confirmation e-mail needs, copied out of the row so it can be sent without the lock.
function emailJob_(t, i) {
  var id = t.get(i, 'Registration ID'), first = t.get(i, 'Full name').split(/\s+/)[0] || 'there';
  return { regId: id, mail: confirmationMail_(t.get(i, 'Email'), first, id, t.get(i, 'Track')) };
}
function confirmationMail_(to, first, id, track) {
  return {
    to: to,
    subject: 'You\'re in: ' + CONFIG.EVENT_NAME + ' registration ' + id,
    body: 'Hi ' + first + ',\n\n' +
      'Your place at ' + CONFIG.EVENT_NAME + ' (online) is confirmed.\n' +
      'Registration ID: ' + id + '\n' +
      'Session: ' + CONFIG.SESSION_NAME + '\n\n' +
      'The exact time, the joining link and the WhatsApp group link will follow before the event.\n' +
      'Keep this registration ID handy.\n\n' +
      'Nexus of Nerds'
  };
}

/**
 * Time-driven catch-up (Triggers → Add → sendPendingEmails, Time-driven, every hour). Sends the confirmation e-mail to
 * every Paid / Verified row whose 'Email sent at' is empty: e-mails that hit the daily quota, a MailApp error, or a
 * bulk edit. At most EMAIL_MAX_PER_RUN per run, stops when the daily quota is used up, and never sends twice
 * (the timestamp is written only after a successful send). reconcilePayments calls it too. Logs counts only.
 */
function sendPendingEmails() { return runTrigger_('email_catchup', sendPendingEmails_); }
function sendPendingEmails_() {
  if (!CONFIG.SEND_CONFIRMATION_EMAIL) return;
  var counts = { candidates: 0, sent: 0, quota: 0, failed: 0, skipped: 0, busy: 0, deferred: 0 };
  // One short lock to pick and mark the rows (bounded by EMAIL_MAX_PER_RUN and by the quota); the mails go out after it.
  var jobs = withLock_(function () {
    var t = table_(), idx = [];
    for (var i = 0; i < t.rows.length; i++) {
      var st = canonStatus_(t.get(i, 'Status'));
      if ((st !== 'Paid' && st !== 'Verified') || emailDone_(t.get(i, 'Email sent at'))) continue;
      if (!EMAIL_RE.test(t.get(i, 'Email')) || !t.get(i, 'Registration ID')) { counts.skipped++; continue; }
      idx.push(i);
    }
    counts.candidates = idx.length;
    if (idx.length > CONFIG.EMAIL_MAX_PER_RUN) { counts.deferred = idx.length - CONFIG.EMAIL_MAX_PER_RUN; idx = idx.slice(0, CONFIG.EMAIL_MAX_PER_RUN); }
    var allowed = Math.max(0, MailApp.getRemainingDailyQuota());
    if (idx.length > allowed) { counts.quota = idx.length - allowed; idx = idx.slice(0, allowed); }
    if (counts.quota) log_('email', 'quota_exhausted');
    var picked = [];
    idx.forEach(function (i) { var job = claimMail_(t, i); if (job) picked.push(job); else counts.skipped++; });
    return picked;
  });
  if (!Array.isArray(jobs)) { log_('email_catchup', 'busy'); return; }
  var done = deliverJobs_(jobs);
  counts.sent = done.sent; counts.failed = done.failed; counts.busy = done.busy;
  log_('email_catchup', 'done', counts);
}

// 'Email sent at' counts as done unless it is a "sending <time>" mark older than EMAIL_SENDING_STALE_MINUTES:
// a run that died mid-send (or could not clear its mark) leaves one, and the hourly catch-up must then retry it.
function emailDone_(v) {
  v = String(v || '');
  if (!v) return false;
  if (v.indexOf('sending ') !== 0) return true;
  var t = Date.parse(v.slice(8).replace(' ', 'T') + '+05:30');   // stamp_() is Asia/Kolkata wall time
  return !(isFinite(t) && Date.now() - t > EMAIL_SENDING_STALE_MINUTES * 60 * 1000);
}
