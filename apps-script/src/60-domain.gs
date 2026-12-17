/* =====================================================================
   Domain rules: the Status state machine and applying a payment to a row
   ===================================================================== */

// Status changes go through here. Returns the row's index, or -1 (nothing written) if TRANSITIONS forbids the move.
function setStatus_(t, i, to, extra) {
  var from = t.get(i, 'Status');
  if (!canMove_(from, to)) { log_('transition', 'denied'); return -1; }
  var vals = { 'Status': to };
  Object.keys(extra || {}).forEach(function (k) { vals[k] = extra[k]; });
  return t.update(i, vals);
}

// May the code move a row from one Status to another? Staying put is always allowed. Matching ignores case/spaces.
function canMove_(from, to) {
  from = canonStatus_(from); to = canonStatus_(to);
  if (!from || !to) return false;
  return from === to || TRANSITIONS[from].indexOf(to) > -1;
}
function canonStatus_(v) {
  v = String(v).trim().toLowerCase();
  for (var k = 0; k < STATUSES.length; k++) if (STATUSES[k].toLowerCase() === v) return STATUSES[k];
  return '';
}

function heldSeats_(t) {
  var n = 0;
  for (var i = 0; i < t.rows.length; i++) if (inList_(t.get(i, 'Status'), CONFIG.HOLD_STATUSES)) n++;
  return n;
}

// How good a Status is for the lookup: a paid seat beats a UTR under review, which beats an unpaid attempt.
function statusRank_(v) {
  var c = canonStatus_(v);
  return c === 'Paid' || c === 'Verified' ? 4 : c === 'Payment submitted' ? 3 : c === 'Pending payment' ? 2 : 1;
}

// The Registration ID of another Paid / Verified row with the same mailbox as row i, or ''.
function paidTwin_(t, i) {
  var key = normEmail_(t.get(i, 'Email')), me = t.get(i, 'Registration ID');
  if (!key) return '';
  for (var k = 0; k < t.rows.length; k++) {
    if (k === i || !inList_(t.get(k, 'Status'), ['Paid', 'Verified'])) continue;
    if (normEmail_(t.get(k, 'Email')) === key && t.get(k, 'Registration ID') !== me) return t.get(k, 'Registration ID') || 'a legacy row';
  }
  return '';
}

// Adds a line to Notes (once per `key`: it is skipped if Notes already holds the key). Returns true when it wrote.
function noteOnce_(t, i, key, text) {
  var prev = t.get(i, 'Notes');
  if (prev.indexOf(key) > -1) return false;
  t.update(i, { 'Notes': (prev ? prev + '; ' : '') + text });
  return true;
}

// A payment Razorpay captured on this row's order for an amount other than the current fee (the fee was changed after the
// order was made, or the order was tampered with). The row is NOT marked Paid; the owner gets a Notes line (once) to decide.
function flagOffAmount_(t, i, p) {
  var prev = t.get(i, 'Notes');
  if (prev.indexOf(String(p.id)) < 0) {
    t.update(i, { 'Notes': (prev ? prev + '; ' : '') + 'Captured payment ' + p.id + ' amount ' + Number(p.amount) + ' paise differs from the current fee ' + CONFIG.FEE_INR * 100 + ': check it' });
    log_('payment', 'amount_mismatch');   // once per payment: the owner's digest counts events, not every 15-minute re-check
  }
}
// The same, for callers that hold no lock yet (confirm_, reconcilePayments): re-finds the row by ID under the lock, and only if it still
// carries this order.
function flagOffAmountFor_(regId, orderId, off) {
  return withLock_(function () {
    var t = table_(), i = t.find('Registration ID', regId);
    if (i >= 0 && t.get(i, 'Razorpay order ID') === orderId) flagOffAmount_(t, i, off);
  });
}

// Moves a row to Paid (if the status machine allows it). Returns the row's index (it can move if a human
// re-sorted the Sheet), or -1 when the move is not allowed and nothing was written.
// Nothing is e-mailed here (the caller holds the script lock): the confirmation is claimed on the row ('sending <time>')
// and queued; the caller's withLockMail_ sends it once the lock is released (flushMail_).
// Owner flags go into the same write as the status change: a UTR that was also submitted for this row (the payer may have
// paid twice), or another Paid / Verified row with the same mailbox (two rows, one person).
function markPaid_(t, i, paymentId) {
  var flags = [], utr = t.get(i, 'UPI transaction ID (UTR)');
  if (utr && canonStatus_(t.get(i, 'Status')) === 'Payment submitted') flags.push('UPI UTR ' + utr + ' also submitted: if that payment arrived, refund one');
  var twin = paidTwin_(t, i);
  if (twin) flags.push('Same email as ' + twin + ' (already paid): possible duplicate, refund one');
  var extra = { 'Razorpay payment ID': paymentId, 'Paid at': stamp_() };
  if (flags.length) { var prev = t.get(i, 'Notes'); extra['Notes'] = (prev ? prev + '; ' : '') + flags.join('; '); }
  var j = setStatus_(t, i, 'Paid', extra);
  if (j < 0) return -1;
  if (flags.length) log_('payment', 'needs_review');
  CacheService.getScriptCache().remove('count');
  if (MailApp.getRemainingDailyQuota() - mailQueue_.length < 1) { if (CONFIG.SEND_CONFIRMATION_EMAIL) log_('email', 'quota_exhausted'); }
  else {
    // The row is already Paid: a failure to mark the e-mail must never turn that into an error for the payer (the hourly catch-up mails it).
    try { var job = claimMail_(t, j); if (job) mailQueue_.push(job); } catch (err) { log_('email', 'claim_failed'); }
  }
  return j;
}

// A payment Razorpay has captured (or whose signature we verified) for this row's order.
// 'paid' = row is now Paid · 'already_paid' = nothing to do (this very payment is on record) · 'needs_review' = money that
// the row cannot take: the status is NOT changed, a note is written for the owner (once) and 'needs_review' is logged, so money
// is never ignored silently. That covers a Rejected/Cancelled row, and a row that is ALREADY Paid / Verified (by UTR or by
// another payment): the capture is a second payment, flagged "Second payment pay_x — refund".
function applyPayment_(t, i, paymentId) {
  var st = t.get(i, 'Status'), cs = canonStatus_(st);
  if (cs === 'Paid' || cs === 'Verified') {
    if (t.get(i, 'Razorpay payment ID') === paymentId) return 'already_paid';
    if (noteOnce_(t, i, paymentId, 'Second payment ' + paymentId + ' — refund')) log_('payment', 'needs_review');
    return 'needs_review';
  }
  if (canMove_(st, 'Paid') && markPaid_(t, i, paymentId) >= 0) return 'paid';
  if (noteOnce_(t, i, paymentId, 'Captured payment ' + paymentId + ' needs refund/review')) log_('payment', 'needs_review');
  return 'needs_review';
}
