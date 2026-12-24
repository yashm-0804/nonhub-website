/* =====================================================================
   Services (2/2): payments. Razorpay order, confirming a payment, manual UPI.
   Each service gets already-validated, already-authorised input (regId = the caller proved the token) and returns the response body.
   ===================================================================== */

// Gives the registration its ONE Razorpay order for the fixed fee. The first call creates it and stores its ID;
// every later call returns that same order (or, if it was already paid, marks the row Paid). A second order is never
// created, so a payment can never be orphaned and nobody pays twice.
// The lock is held across the Razorpay call on purpose: two simultaneous clicks must not both create an order.
function createOrder_(regId) {
  return withLockMail_(function () {
    var t = table_();
    var i = t.find('Registration ID', regId);
    if (i < 0) return fail_('order', 'not_found');
    var st = t.get(i, 'Status');
    if (inList_(st, ['Paid', 'Verified'])) return out_('order', 'already_paid', { ok: true, status: st, paid: true });
    if (st !== 'Pending payment') return fail_('order', 'bad_status', 'not_payable');
    if (CONFIG.SEAT_LIMIT > 0 && heldSeats_(t) >= CONFIG.SEAT_LIMIT) return fail_('order', 'full');
    // Another row with this mailbox is already Paid / Verified: one person, one seat. Refused before any order is made or reused
    // (but an order that Razorpay already shows as paid is still applied below: that money has been taken).
    var twinOf = paidTwin_(t, i);

    var keys = rzpKeys_();
    var existing = t.get(i, 'Razorpay order ID');
    var replaced = '', replacedWhy = '', o = null;
    if (existing) {
      o = rzp_('get', '/v1/orders/' + encodeURIComponent(existing));
      // Razorpay says 4xx: the order does not exist under the current keys (test -> live switch, other account), so it
      // can neither be paid nor confirmed any more. Only then is a fresh order made; a 5xx / timeout never replaces anything.
      if (!o && rzpGone_()) { replaced = existing; replacedWhy = 'not found under the current Razorpay keys'; existing = ''; log_('order', 'replacing_unknown_order'); }
    }
    // The fee changed after this order was made: it is this registration's order, but for another amount. If no money has moved
    // on it (never opened, or only failed attempts), a fresh order at today's fee replaces it. An order with an authorized or
    // captured payment is never replaced (reconcile flags it for the owner), and if Razorpay cannot be asked nothing is replaced.
    if (existing && o && o.id === existing && orderIsMine_(o, regId) && Number(o.amount) !== CONFIG.FEE_INR * 100 &&
        (o.status === 'created' || o.status === 'attempted')) {
      var held = o.status === 'created' ? false : orderHoldsMoney_(existing);
      if (held === false) {
        replaced = existing; replacedWhy = 'made at an earlier fee of ' + (Number(o.amount) / 100) + ' INR';
        existing = ''; log_('order', 'replacing_old_fee_order');
      }
    }
    if (existing) {
      if (!o || o.id !== existing) return fail_('order', 'rzp_error', 'payment_error');
      if (!orderMatches_(o, regId)) return fail_('order', 'order_mismatch', 'payment_error');
      if (o.status === 'paid') {
        var got = fetchCaptured_(existing);
        if (got && !got.payment && got.off) flagOffAmount_(t, i, got.off);
        if (!got || !got.payment) return fail_('order', 'paid_unmatched', 'payment_error');
        var res = applyPayment_(t, i, String(got.payment.id));
        return out_('order', 'paid_found', res === 'paid' ? { ok: true, status: 'Paid', paid: true } : { ok: false, error: 'not_payable' });
      }
      if (twinOf) return fail_('order', 'twin_paid', 'already_registered');
      if (o.status !== 'created' && o.status !== 'attempted') return fail_('order', 'order_state', 'payment_error');
      // Activity marker: keeps this row "recent" while the person pays. Written at most once per half reuse window, so
      // polling this route cannot extend a hold (it costs a sheet write too); a real payer still always stays inside the window.
      var idleMs = Date.now() - stampMs_(t.get(i, 'Created at'));
      if (isNaN(idleMs) || idleMs >= CONFIG.ACTIVITY_REFRESH_MINUTES * 30000) t.update(i, { 'Created at': stamp_() });
      return out_('order', 'reused', { ok: true, orderId: existing, amount: o.amount, currency: 'INR', keyId: keys.id });
    }

    if (twinOf) return fail_('order', 'twin_paid', 'already_registered');

    // All callers together may create at most ORDER_CREATE_MAX_PER_HOUR orders an hour (UrlFetch quota). Reusing an
    // order, the normal case, costs nothing here. The lock is held, so the counter needs none of its own.
    if (!slideOk_(CacheService.getScriptCache(), 'oc', HOUR_MS, CONFIG.ORDER_CREATE_MAX_PER_HOUR, Date.now())) {
      return fail_('order', 'create_cap', 'rate_limited');
    }
    var res2 = rzp_('post', '/v1/orders', {
      amount: CONFIG.FEE_INR * 100,
      currency: 'INR',
      receipt: regId,
      notes: { registration_id: regId }
    });
    if (!res2 || !res2.id) return fail_('order', 'rzp_error', 'payment_error');
    var made = { 'Razorpay order ID': res2.id, 'Payment method': 'Razorpay', 'Created at': stamp_() };
    if (replaced) {
      var prevNotes = t.get(i, 'Notes');
      made['Notes'] = (prevNotes ? prevNotes + '; ' : '') + 'Replaced order ' + replaced + ' (' + replacedWhy + ')';
    }
    t.update(i, made);
    return out_('order', 'created', {
      ok: true, orderId: res2.id, amount: res2.amount, currency: 'INR', keyId: keys.id
    });
  });
}

// Confirms a payment the browser reports. Three steps, and the script lock is held only in the last (never during a Razorpay call):
//  1. read-only: the order must be the one stored on the row, and the signature (HMAC-SHA256 of "order_id|payment_id" with the
//     secret) must match. A signature only proves Razorpay's checkout issued it: with auto-capture off the payment can be merely
//     'authorized' (money not taken), so
//  2. Razorpay is asked for the order's payments and the signed payment must be 'captured' for the full fee (same rule as reconcile).
//     A payment that is still 'authorized' (capture lags, or capture is manual) is looked at again up to CONFIRM_CAPTURE_RETRIES
//     times, CONFIRM_CAPTURE_WAIT_MS apart, with no lock held. If it stays authorized the payer is NOT shown an error: the payment ID
//     is stored on the row and the answer is { ok:true, status:'Payment processing', code:'pending_capture' }; reconcilePayments
//     marks the row Paid when Razorpay captures it (and flags it for the owner if that takes more than AUTHORIZED_FLAG_MINUTES).
//     If Razorpay cannot be reached, or there is no such payment, nothing is written: reconcilePayments applies it later.
//  3. under the lock the row is found again by ID and the payment applied (applyPayment_). The e-mail goes out after the lock.
// A signed payment for a row that is already Paid / Verified is never an error for the payer, but if it is a different payment
// than the one on record the row gets a refund flag (applyPayment_).
function confirmPayment_(regId, orderId, paymentId, sig) {
  var t0 = table_();
  var i0 = t0.find('Registration ID', regId);
  if (i0 < 0) return fail_('confirm', 'not_found');
  var st0 = t0.get(i0, 'Status'), settled = inList_(st0, ['Paid', 'Verified']);
  var stored = t0.get(i0, 'Razorpay order ID');
  if (!stored || !safeEqual_(stored, orderId)) {
    return settled ? out_('confirm', 'already_paid', { ok: true, status: st0 }) : fail_('confirm', 'order_mismatch', 'not_verified');
  }
  if (!safeEqual_(hmacHex_(orderId + '|' + paymentId, rzpKeys_().secret), sig)) {
    return settled ? out_('confirm', 'already_paid', { ok: true, status: st0 }) : fail_('confirm', 'bad_signature', 'not_verified');
  }
  if (settled && t0.get(i0, 'Razorpay payment ID') === paymentId) return out_('confirm', 'already_paid', { ok: true, status: st0 });

  var got = null;
  try { got = fetchCaptured_(orderId); } catch (err) { got = null; }   // no lock held
  var waits = 0;
  while (!settled && waits < CONFIRM_CAPTURE_RETRIES && got && !(got.payment && String(got.payment.id) === paymentId) &&
         got.authorized && String(got.authorized.id) === paymentId) {
    Utilities.sleep(CONFIRM_CAPTURE_WAIT_MS);   // outside the script lock: only this request waits
    waits++;
    try { got = fetchCaptured_(orderId); } catch (err2) { got = null; }
  }
  if (!got) {
    log_('confirm', 'razorpay_unreachable');
    return settled ? { ok: true, status: st0 } : { ok: false, error: 'not_verified' };
  }
  if (!got.payment || String(got.payment.id) !== paymentId) {
    if (settled) return out_('confirm', 'already_paid', { ok: true, status: st0 });
    if (got.authorized && String(got.authorized.id) === paymentId) return pendingCapture_(regId, orderId, paymentId);
    if (got.off) flagOffAmountFor_(regId, orderId, got.off);   // captured, but not for the fee: flag it for the owner, never mark Paid
    return fail_('confirm', 'not_captured', 'not_verified');
  }
  return withLockMail_(function () {
    var t = table_();
    var i = t.find('Registration ID', regId);
    if (i < 0) return fail_('confirm', 'not_found');
    if (t.get(i, 'Razorpay order ID') !== orderId) return fail_('confirm', 'order_mismatch', 'not_verified');
    var outcome = applyPayment_(t, i, paymentId);
    if (outcome === 'paid') return out_('confirm', 'paid', { ok: true, status: 'Paid', registrationId: regId });
    var now = canonStatus_(t.get(i, 'Status'));
    if (now === 'Paid' || now === 'Verified') return out_('confirm', 'already_paid', { ok: true, status: now });
    return fail_('confirm', 'not_payable');
  });
}

// The signed payment exists at Razorpay but is only 'authorized'. Keep its ID on the row (no status change, no e-mail) and tell the
// payer it is being confirmed. Never an error: the money is held at Razorpay, and reconcilePayments finishes the job.
function pendingCapture_(regId, orderId, paymentId) {
  var r = withLock_(function () {
    var t = table_(), i = t.find('Registration ID', regId);
    if (i < 0 || t.get(i, 'Razorpay order ID') !== orderId) return false;
    if (!inList_(t.get(i, 'Status'), ['Pending payment', 'Payment submitted'])) return false;
    if (!t.get(i, 'Razorpay payment ID')) t.update(i, { 'Razorpay payment ID': paymentId });
    return true;
  });
  if (r === true) return out_('confirm', 'pending_capture', { ok: true, status: 'Payment processing', code: 'pending_capture', registrationId: regId });
  if (r === false) {   // the row changed under us (paid meanwhile, rejected, moved): answer from what it is now
    var t2 = table_(), i2 = t2.find('Registration ID', regId), now = i2 < 0 ? '' : canonStatus_(t2.get(i2, 'Status'));
    if (now === 'Paid' || now === 'Verified') return out_('confirm', 'already_paid', { ok: true, status: now });
    return fail_('confirm', 'not_payable');
  }
  return fail_('confirm', 'busy');   // lock not available: nothing written, the browser may retry
}

// Manual UPI: the person pays the UPI ID / QR, then sends the transaction ID (UTR).
// The seat is held as "Payment submitted"; you check the UTR in your bank app and set Status to "Verified".
function submitUtr_(regId, utr) {
  return withLock_(function () {
    var t = table_();
    var i = t.find('Registration ID', regId);
    if (i < 0) return fail_('utr', 'not_found');
    var st = t.get(i, 'Status');
    if (inList_(st, ['Paid', 'Verified'])) return out_('utr', 'already_paid', { ok: true, status: st });
    if (st !== 'Pending payment' && st !== 'Payment submitted') return fail_('utr', 'bad_status', 'not_payable');
    if (paidTwin_(t, i)) return fail_('utr', 'twin_paid', 'already_registered');   // one person, one seat
    if (st === 'Pending payment' && CONFIG.SEAT_LIMIT > 0 && heldSeats_(t) >= CONFIG.SEAT_LIMIT) return fail_('utr', 'full');
    // Someone else's row already carries this UTR (a shared screenshot, a typo, or a squatter). The real payer must not be blocked:
    // this row is accepted as 'Payment submitted' too, and BOTH rows get a Notes flag so the owner checks the bank record.
    // The same row sending the same UTR again is not a collision (idempotent).
    var others = [];
    for (var k = 0; k < t.rows.length; k++) {
      if (k !== i && t.get(k, 'UPI transaction ID (UTR)').replace(/\s+/g, '').toUpperCase() === utr) others.push(k);
    }
    var mine = t.get(i, 'Registration ID');
    var extra = { 'Payment method': 'UPI', 'UPI transaction ID (UTR)': utr };
    if (others.length) {
      var ids = others.map(function (k) { return t.get(k, 'Registration ID') || 'a legacy row'; });
      var prev = t.get(i, 'Notes'), line = 'UTR also claimed by ' + ids.slice(0, 3).join(', ') + ' — check bank record';
      if (prev.indexOf(line) < 0) extra['Notes'] = (prev ? prev + '; ' : '') + line;
    }
    var j = setStatus_(t, i, 'Payment submitted', extra);
    if (j < 0) return fail_('utr', 'bad_status', 'not_payable');
    if (others.length) {
      others.forEach(function (k) {
        var oid = t.get(k, 'Registration ID');
        if (!oid) return;   // a migrated legacy row has no ID to write against
        var row = t.find('Registration ID', oid);   // re-find: setStatus_ may have moved rows
        if (row >= 0 && row !== j) noteOnce_(t, row, 'UTR also claimed by ' + mine, 'UTR also claimed by ' + mine + ' — check bank record');
      });
      log_('utr', 'utr_claimed_twice');
    }
    return out_('utr', 'submitted', { ok: true, status: 'Payment submitted', registrationId: regId });
  });
}
