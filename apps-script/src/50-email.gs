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
  var id = t.get(i, 'Registration ID');
  return { regId: id, mail: confirmationMail_({
    to: t.get(i, 'Email'), name: t.get(i, 'Full name'), id: id, status: canonStatus_(t.get(i, 'Status')),
    method: t.get(i, 'Payment method'), paymentId: t.get(i, 'Razorpay payment ID'), utr: t.get(i, 'UPI transaction ID (UTR)'),
    expect: t.get(i, 'Expects guidance on')
  }) };
}

// A value as the person typed it: the leading apostrophe that keeps = + - @ from running as a formula is dropped.
function plainCell_(v) { return String(v == null ? '' : v).replace(/^'(?=[=+\-@])/, '').trim(); }
// HTML-escapes text, and writes every non-ASCII character as a numeric entity (the rupee sign, accents, Indic names), so the
// HTML part reads the same in a mail app that ignores the declared charset.
function escHtml_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
    .replace(/[^\x00-\x7F]/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; });
}
function rupees_(n) { return '\u20B9' + n; }

// Google Calendar link: all day while the time is not fixed, else the exact time is left to the follow-up e-mail.
function calendarLink_() {
  var d = CONFIG.EVENT_DATE_ISO.replace(/-/g, ''), next = new Date(Date.parse(CONFIG.EVENT_DATE_ISO + 'T00:00:00Z') + 86400000);
  var d2 = next.toISOString().slice(0, 10).replace(/-/g, '');
  var text = CONFIG.EVENT_NAME + ' ' + CONFIG.EVENT_TITLE + ' with ' + CONFIG.MENTOR_NAME + ' · ' + CONFIG.ORGANISER_NAME;
  var details = CONFIG.EVENT_FORMAT + ' with ' + CONFIG.MENTOR_NAME + ' (' + CONFIG.MENTOR_ROLE + ', ' + CONFIG.MENTOR_ORG + '). ' +
    'The joining link comes by email before the event. ' + SITE_URL;
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(text) +
    '&dates=' + d + '/' + d2 + '&details=' + encodeURIComponent(details) + '&location=Online';
}

// The confirmation e-mail sent once a registration is Paid (Razorpay) or Verified (UPI): a plain-text body and an HTML body
// with the same content. Everything taken from the row is escaped in the HTML.
function confirmationMail_(r) {
  var first = plainCell_(r.name).split(/\s+/)[0] || 'there', full = plainCell_(r.name) || first;
  var session = CONFIG.EVENT_NAME + ' ' + CONFIG.EVENT_TITLE;
  var time = CONFIG.EVENT_TIME_LABEL || 'To be announced. We will email you the exact time.';
  var upi = /upi/i.test(r.method) || (!r.paymentId && r.utr);
  var payWay = upi ? 'UPI' : 'Razorpay';
  var payRef = upi ? plainCell_(r.utr) : plainCell_(r.paymentId);
  var payRefLabel = upi ? 'UPI transaction ID' : 'Razorpay payment ID';
  var expect = plainCell_(r.expect);
  var statusUrl = SITE_URL + '/registered.html';
  var cal = calendarLink_();

  var details = [
    ['Session', CONFIG.EVENT_TITLE],
    ['Mentor', CONFIG.MENTOR_NAME + ', ' + CONFIG.MENTOR_ROLE + ', ' + CONFIG.MENTOR_ORG],
    ['Date', CONFIG.EVENT_DATE_LABEL],
    ['Time', time],
    ['Format', CONFIG.EVENT_FORMAT + '. Join from anywhere.'],
    ['Joining link', 'Sent to this email address before the session']
  ];
  var reg = [
    ['Registration ID', r.id],
    ['Name', full],
    ['Fee paid', rupees_(CONFIG.FEE_INR) + ' via ' + payWay + (r.status === 'Verified' ? ' (verified)' : '')]
  ];
  if (payRef) reg.push([payRefLabel, payRef]);
  var next = [
    'Before the session we will email you the exact time, the joining link and the link to the WhatsApp group.',
    'Add the date to your calendar now, so you keep it free.',
    'Think of the one question you most want to ask ' + CONFIG.MENTOR_NAME.split(' ')[0] + '. The session is live, so you can ask it yourself.',
    'On the day, join 10 minutes early from a laptop or phone with a stable internet connection, and check your audio and video.'
  ];

  // ---- plain text ----
  var line = function (rows) { return rows.map(function (x) { return '  ' + x[0] + ': ' + x[1]; }).join('\n'); };
  var body =
    'Hi ' + first + ',\n\n' +
    'Thank you for registering for the ' + session + '. We have received your payment of ' + rupees_(CONFIG.FEE_INR) +
    ', and your place is confirmed.\n\n' +
    'YOUR REGISTRATION\n' + line(reg) + '\n\n' +
    'WORKSHOP DETAILS\n' + line(details) + '\n\n' +
    (expect ? 'WHAT YOU WANT GUIDANCE ON\n  "' + expect + '"\n  Thank you for sharing this. It helps ' + CONFIG.MENTOR_NAME.split(' ')[0] + ' plan the session.\n\n' : '') +
    'WHAT HAPPENS NEXT\n' + next.map(function (x, k) { return '  ' + (k + 1) + '. ' + x; }).join('\n') + '\n\n' +
    'Add to Google Calendar: ' + cal + '\n\n' +
    'NEED HELP?\n' +
    '  Check your registration any time at ' + statusUrl + ' with your email and the last 4 digits of your phone number.\n' +
    '  For anything else, reply to this email and quote your registration ID (' + r.id + ').\n\n' +
    'Please keep this email: it is your proof of registration.\n\n' +
    'See you at the workshop,\n' +
    'Team ' + CONFIG.ORGANISER_NAME + '\n' + SITE_URL + '\n\n' +
    '--\nYou are receiving this one-time confirmation because you registered for ' + session + '. ' +
    'We only send event messages (confirmation, joining link, schedule), never promotions.';

  // ---- HTML ----
  var G = '#0B2A17', LIME = '#E7FC47', INK = '#1A1F1B', MUTED = '#5B6660', LINE = '#E3E8E4';
  var rowsHtml = function (rows) {
    return rows.map(function (x) {
      return '<tr><td style="padding:9px 0;border-bottom:1px solid ' + LINE + ';color:' + MUTED + ';font-size:14px;width:38%;vertical-align:top;">' + escHtml_(x[0]) +
        '</td><td style="padding:9px 0;border-bottom:1px solid ' + LINE + ';color:' + INK + ';font-size:14px;font-weight:600;vertical-align:top;">' +
        escHtml_(x[1]) + '</td></tr>';
    }).join('');
  };
  var h2 = function (t) { return '<h2 style="margin:28px 0 8px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:' + G + ';">' + escHtml_(t) + '</h2>'; };
  var html =
    '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:0;background:#F2F5F1;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F2F5F1;padding:24px 12px;"><tr><td align="center">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#FFFFFF;border-radius:14px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;">' +
    '<tr><td style="background:' + G + ';padding:22px 28px;">' +
      '<div style="font-size:22px;font-weight:800;letter-spacing:.02em;color:#FFFFFF;">NON HUB<span style="color:' + LIME + ';">.</span></div>' +
      '<div style="margin-top:4px;font-size:13px;color:#C9D6CC;">by ' + escHtml_(CONFIG.ORGANISER_NAME) + '</div></td></tr>' +
    '<tr><td style="background:' + LIME + ';padding:12px 28px;font-size:14px;font-weight:700;color:' + G + ';">&#10003; Registration confirmed &middot; Payment received</td></tr>' +
    '<tr><td style="padding:28px;color:' + INK + ';font-size:15px;line-height:1.6;">' +
      '<p style="margin:0 0 14px;">Hi ' + escHtml_(first) + ',</p>' +
      '<p style="margin:0;">Thank you for registering for the <strong>' + escHtml_(session) + '</strong>. We have received your payment of <strong>&#8377;' +
        CONFIG.FEE_INR + '</strong>, and your place is confirmed.</p>' +
      h2('Your registration') + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0">' + rowsHtml(reg) + '</table>' +
      h2('Workshop details') + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0">' + rowsHtml(details) + '</table>' +
      '<p style="margin:22px 0 0;"><a href="' + escHtml_(cal) + '" style="display:inline-block;background:' + G + ';color:#FFFFFF;text-decoration:none;font-weight:700;font-size:14px;padding:12px 20px;border-radius:999px;">Add to Google Calendar</a></p>' +
      (expect ? h2('What you want guidance on') +
        '<blockquote style="margin:0;padding:12px 16px;background:#F6F8F5;border-left:4px solid ' + LIME + ';color:' + INK + ';font-style:italic;">' + escHtml_(expect) + '</blockquote>' +
        '<p style="margin:8px 0 0;font-size:14px;color:' + MUTED + ';">Thank you for sharing this. It helps ' + escHtml_(CONFIG.MENTOR_NAME.split(' ')[0]) + ' plan the session.</p>' : '') +
      h2('What happens next') + '<ol style="margin:0;padding-left:20px;">' + next.map(function (x) { return '<li style="margin:0 0 8px;">' + escHtml_(x) + '</li>'; }).join('') + '</ol>' +
      h2('Need help?') +
      '<p style="margin:0 0 8px;">Check your registration any time on the <a href="' + escHtml_(statusUrl) + '" style="color:' + G + ';font-weight:700;">status page</a> with your email and the last 4 digits of your phone number.</p>' +
      '<p style="margin:0;">For anything else, reply to this email and quote your registration ID <strong>' + escHtml_(r.id) + '</strong>.</p>' +
      '<p style="margin:22px 0 0;padding:12px 16px;background:#F6F8F5;border-radius:10px;font-size:14px;">Please keep this email: it is your proof of registration.</p>' +
      '<p style="margin:24px 0 0;">See you at the workshop,<br><strong>Team ' + escHtml_(CONFIG.ORGANISER_NAME) + '</strong></p>' +
    '</td></tr>' +
    '<tr><td style="padding:18px 28px;background:#F6F8F5;color:' + MUTED + ';font-size:12px;line-height:1.5;">' +
      'You are receiving this one-time confirmation because you registered for the ' + escHtml_(session) + ' at ' +
      '<a href="' + escHtml_(SITE_URL) + '" style="color:' + MUTED + ';">' + escHtml_(SITE_URL.replace(/^https?:\/\//, '')) + '</a>. ' +
      'We only send event messages (confirmation, joining link, schedule), never promotions.</td></tr>' +
    '</table></td></tr></table></body></html>';

  return {
    to: r.to,
    name: CONFIG.ORGANISER_NAME,
    subject: 'Registration confirmed: ' + session + ' with ' + CONFIG.MENTOR_NAME + ' (' + r.id + ')',
    body: body,
    htmlBody: html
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
