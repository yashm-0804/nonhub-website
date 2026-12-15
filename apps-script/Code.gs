/** @OnlyCurrentDoc */
// ↑ Limits this script to the spreadsheet it is attached to. Keep it.

/**
 * NON HUB — registration backend. The Google Sheet it is attached to is the database.
 *
 * Setup (once): Sheet → Extensions → Apps Script → paste this file → run setupSheet()
 * → Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
 * Put the web app URL in assets/js/config.js → counterEndpoint. Full steps: README.md.
 *
 * Razorpay keys are NEVER written in this file. Add them under
 * Project Settings → Script properties: RZP_KEY_ID and RZP_KEY_SECRET (use test keys first).
 *
 *   GET  ?action=count                            → { ok, count }            confirmed seats
 *   GET  ?action=verify&email=…&last4=1234        → { ok, registered, firstName, status }
 *   POST {action:"register", …form fields, token?} → { ok, registrationId, token, amount, razorpay, upi }
 *        token (optional, 64 hex): the one returned by an earlier register; lets the owner of a "Pending payment"
 *        row edit it. Without it, an existing pending row is only reusable once abandoned; otherwise
 *        → { ok:false, error:'pending_exists' }.
 *   POST {action:"order",   registrationId, token}→ { ok, orderId, amount, currency, keyId }
 *   POST {action:"confirm", registrationId, token, orderId, paymentId, signature} → { ok, status }
 *   POST {action:"utr",     registrationId, token, utr} → { ok, status }
 *
 * POST bodies are JSON sent as text/plain (a "simple" request, so browsers need no CORS preflight).
 */

var CONFIG = {
  SHEET_NAME: 'Registrations',    // The tab setupSheet() creates. Blank = first tab.
  EMAIL_HEADER: 'email',          // Lookup columns are found by header text (case-insensitive).
  NAME_HEADER: 'name',
  PHONE_HEADER: 'phone',
  STATUS_HEADER: 'status',
  COUNT_STATUSES: ['Paid', 'Verified'],                       // shown on the public counter
  HOLD_STATUSES: ['Paid', 'Verified', 'Payment submitted'],   // count against SEAT_LIMIT (when one is set)
  COUNT_OFFSET: 0,                // add offline / manual registrations
  CACHE_SECONDS: 30,

  // Registration lookup (registered.html → "Check your registration")
  ENABLE_VERIFY: true,
  VERIFY_MAX_PER_EMAIL_PER_HOUR: 5,
  VERIFY_MAX_PER_MINUTE: 60,

  // Registration + payment
  ENABLE_REGISTRATION: true,      // false = the form is closed on the server
  SEAT_LIMIT: 0,                  // 0 = no limit (NON HUB is online). Set a number to cap registrations.
  FEE_INR: 499,                   // the ONLY price that counts: the browser never sets it
  EVENT_NAME: 'NON HUB',
  ENABLE_UPI: true,               // manual UPI: person pays, enters the UTR, you mark the row Verified
  REGISTER_MAX_PER_EMAIL_PER_HOUR: 5,
  REGISTER_MAX_PER_MINUTE: 30,
  PAY_MAX_PER_REG_PER_HOUR: 20,
  PENDING_REUSE_MINUTES: 15,      // a 'Pending payment' row idle this long may be re-registered by someone without its token
  RECONCILE_MAX_AGE_HOURS: 48,    // reconcilePayments only polls orders younger than this
  RECONCILE_MAX_PER_RUN: 40,      // ...and makes at most this many Razorpay calls per run
  SEND_CONFIRMATION_EMAIL: true,  // emails the person when their seat is confirmed
  MAX_BODY_BYTES: 8000
};

// Column order of the Registrations tab (setupSheet writes these headers; writes find columns by exact name).
var COLUMNS = [
  'Registration ID', 'Created at', 'Status', 'Full name', 'Email', 'WhatsApp phone',
  'College', 'Degree', 'Year of study', 'Track', 'Agreed to terms',
  'Payment method', 'Amount (INR)', 'Razorpay order ID', 'Razorpay payment ID', 'UPI transaction ID (UTR)',
  'Paid at', 'Token hash', 'Notes'
];
var HOUR_MS = 3600000;
var STATUSES = ['Pending payment', 'Payment submitted', 'Paid', 'Verified', 'Rejected', 'Cancelled'];

// The ONLY moves the code may make on Status. Paid / Verified / Rejected / Cancelled are final for the code:
// only the owner, editing the Sheet by hand, changes them (onSheetEdit reacts to that, it does not write Status).
var TRANSITIONS = {
  'Pending payment': ['Payment submitted', 'Paid', 'Cancelled', 'Rejected'],
  'Payment submitted': ['Verified', 'Rejected', 'Paid'],
  'Paid': [], 'Verified': [], 'Rejected': [], 'Cancelled': []
};

// Allowed values for the choice fields. Keep in sync with register.html.
var CHOICES = {
  degree: ['B.Tech / B.E.', 'BCA', 'B.Sc', 'BBA', 'B.Com', 'BA', 'M.Tech / M.E.', 'MCA', 'MBA', 'M.Sc', 'Diploma', 'Other'],
  year: ['1st year', '2nd year', '3rd year', '4th year', '5th year', 'Graduated'],
  track: ['Entrepreneur', 'Engineer']
};

/* =====================================================================
   HTTP entry points
   ===================================================================== */

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.action === 'verify') return json_(verify_(p.email, p.last4));
    return json_({ ok: true, count: count_() });
  } catch (err) {
    log_('get', 'server_error');
    return json_({ ok: false, error: 'Server error' });
  }
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents;
    if (!raw || raw.length > CONFIG.MAX_BODY_BYTES) return json_({ ok: false, error: 'invalid' });
    var d;
    try { d = JSON.parse(raw); } catch (x) { return json_({ ok: false, error: 'invalid' }); }
    if (!d || typeof d !== 'object') return json_({ ok: false, error: 'invalid' });
    switch (d.action) {
      case 'register': return json_(register_(d));
      case 'order': return json_(order_(d));
      case 'confirm': return json_(confirm_(d));
      case 'utr': return json_(utr_(d));
      default: return json_({ ok: false, error: 'invalid' });
    }
  } catch (err) {
    log_('post', 'server_error');
    return json_({ ok: false, error: 'server_error' });
  }
}

/* =====================================================================
   Counter + lookup
   ===================================================================== */

function count_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('count');
  if (hit !== null) return Number(hit);

  var data = rows_();
  var s = col_(data.headers, CONFIG.STATUS_HEADER);
  var n;
  if (CONFIG.STATUS_HEADER && s >= 0 && CONFIG.COUNT_STATUSES && CONFIG.COUNT_STATUSES.length) {
    n = data.rows.filter(function (r) { return inList_(r[s], CONFIG.COUNT_STATUSES); }).length;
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

  var limited = throttle_('v', email, CONFIG.VERIFY_MAX_PER_MINUTE, CONFIG.VERIFY_MAX_PER_EMAIL_PER_HOUR);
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
      firstName: unsafeStrip_(first).slice(0, 40),
      status: s >= 0 ? String(r[s]).trim().slice(0, 40) : ''
    });
  }
  // Unknown email and wrong digits get the same answer. phoneFormatIssue is logged (not told to the caller).
  return result_(phoneFormatIssue ? 'phone_misformatted' : 'not_found', { ok: true, registered: false });
}

/* =====================================================================
   Registration
   ===================================================================== */

function register_(d) {
  if (!CONFIG.ENABLE_REGISTRATION) return out_('register', 'closed', { ok: false, error: 'closed' });
  // Honeypot: a hidden field people never see. Bots fill it.
  if (d.website) return out_('register', 'honeypot', { ok: false, error: 'invalid' });

  var v = validate_(d);
  if (v.errors) return out_('register', 'invalid', { ok: false, error: 'invalid', fields: v.errors });
  var f = v.fields;

  var limited = throttle_('r', f.email, CONFIG.REGISTER_MAX_PER_MINUTE, CONFIG.REGISTER_MAX_PER_EMAIL_PER_HOUR);
  if (limited === 'busy') return out_('register', 'busy', { ok: false, error: 'busy' });
  if (limited) return out_('register', 'rate_limited_' + limited, { ok: false, error: 'rate_limited' });

  var tokenIn = /^[a-f0-9]{64}$/.test(String(d.token || '')) ? String(d.token) : '';   // optional; anything else = absent

  return withLock_(function () {
    var t = table_();
    var held = 0, pending = [];
    for (var i = 0; i < t.rows.length; i++) {
      var st = t.get(i, 'Status');
      if (inList_(st, CONFIG.HOLD_STATUSES)) {
        held++;
        if (String(t.get(i, 'Email')).trim().toLowerCase() === f.email) {
          return out_('register', 'duplicate', { ok: false, error: 'already_registered' });
        }
      } else if (st === 'Pending payment' && String(t.get(i, 'Email')).trim().toLowerCase() === f.email) {
        pending.push(i);   // an unfinished earlier attempt
      }
    }
    if (CONFIG.SEAT_LIMIT > 0 && held >= CONFIG.SEAT_LIMIT) return out_('register', 'full', { ok: false, error: 'full' });

    // An existing pending row is only touched by its owner (matching token) or once it is abandoned.
    var pendingRow = -1, abandoned = false;
    if (pending.length) {
      if (tokenIn) {
        for (var p = 0; p < pending.length; p++) {
          if (safeEqual_(t.get(pending[p], 'Token hash'), sha256_(tokenIn))) { pendingRow = pending[p]; break; }
        }
      }
      if (pendingRow < 0) {
        pendingRow = pending[pending.length - 1];
        var gate = reusable_(t, pendingRow);
        if (gate === 'paid') return out_('register', 'duplicate_paid', { ok: false, error: 'already_registered' });
        if (gate !== 'ok') return out_('register', 'pending_exists', { ok: false, error: 'pending_exists' });
        abandoned = true;
      }
    }

    var token = newToken_();
    var values = {
      'Full name': f.name, 'Email': f.email, 'WhatsApp phone': f.phone,
      'College': f.college, 'Degree': f.degree, 'Year of study': f.year, 'Track': f.track,
      'Agreed to terms': 'Yes',
      'Amount (INR)': String(CONFIG.FEE_INR), 'Token hash': sha256_(token)
    };
    var regId;
    if (pendingRow >= 0) {
      // Never touches 'Razorpay order ID': one registration keeps one Razorpay order for its whole life.
      regId = t.get(pendingRow, 'Registration ID');
      values['Created at'] = stamp_();   // doubles as "last activity" for the abandoned check and reconcile's age limit
      t.update(pendingRow, values);
    } else {
      regId = newRegId_(t);
      values['Status'] = 'Pending payment';
      values['Registration ID'] = regId;
      values['Created at'] = stamp_();
      t.append(values);
    }
    return out_('register', pendingRow < 0 ? 'created' : (abandoned ? 'reused' : 'updated'), {
      ok: true,
      registrationId: regId,
      token: token,
      amount: CONFIG.FEE_INR,
      razorpay: hasRazorpay_(),
      upi: !!CONFIG.ENABLE_UPI
    });
  });
}

// Can a 'Pending payment' row be taken over by someone who does not hold its token?
// 'ok' = abandoned and not paid · 'paid' = Razorpay says it was paid (row is now marked Paid) · 'exists' = leave it alone.
// Fails closed: anything unclear is 'exists'.
function reusable_(t, i) {
  var idle = Date.now() - stampMs_(t.get(i, 'Created at'));
  if (!(idle > CONFIG.PENDING_REUSE_MINUTES * 60000)) return 'exists';   // recent, or an unreadable stamp
  var orderId = t.get(i, 'Razorpay order ID');
  if (!orderId) return 'ok';
  if (!hasRazorpay_() || !/^order_[A-Za-z0-9]+$/.test(orderId)) { log_('register', 'pending_unverifiable'); return 'exists'; }
  var got = fetchCaptured_(orderId);   // the one Razorpay call this path makes
  if (!got) { log_('register', 'pending_check_failed'); return 'exists'; }
  if (!got.payment) return 'ok';
  return markPaid_(t, i, String(got.payment.id)) >= 0 ? 'paid' : 'exists';
}

// Server-side validation. Every field is checked here, whatever the browser did.
function validate_(d) {
  var errors = {}, f = {};
  function str(k, max) { return unsafeStrip_(String(d[k] == null ? '' : d[k])).replace(/\s+/g, ' ').trim().slice(0, max); }

  f.name = str('name', 80);
  if (f.name.length < 2 || !/^[\p{L}][\p{L} .'-]*$/u.test(f.name)) errors.name = 'Enter your full name.';

  f.email = str('email', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email)) errors.email = 'Enter a valid email address.';

  var digits = String(d.phone || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.indexOf('91') === 0) digits = digits.slice(2);
  if (digits.length === 11 && digits.charAt(0) === '0') digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) errors.phone = 'Enter a 10-digit Indian mobile number.';
  f.phone = '+91 ' + digits;

  f.college = str('college', 120);
  if (f.college.length < 2) errors.college = 'Enter your college.';
  f.degree = choice_(d.degree, CHOICES.degree);
  if (!f.degree) errors.degree = 'Choose your degree.';
  f.year = choice_(d.year, CHOICES.year);
  if (!f.year) errors.year = 'Choose your year.';

  f.track = choice_(d.track, CHOICES.track);
  if (!f.track) errors.track = 'Choose a track.';

  if (d.terms !== true) errors.terms = 'Please accept the terms to continue.';

  return Object.keys(errors).length ? { errors: errors } : { fields: f };
}

/* =====================================================================
   Payments
   ===================================================================== */

// Gives the registration its ONE Razorpay order for the fixed fee. The first call creates it and stores its ID;
// every later call returns that same order (or, if it was already paid, marks the row Paid). A second order is never
// created, so a payment can never be orphaned and nobody pays twice.
// The lock is held across the Razorpay call on purpose: two simultaneous clicks must not both create an order.
function order_(d) {
  if (!hasRazorpay_()) return out_('order', 'unavailable', { ok: false, error: 'online_payment_unavailable' });
  var a = authed_(d);
  if (a.error) return out_('order', a.error, { ok: false, error: a.error });
  if (payThrottled_(a.regId)) return out_('order', 'rate_limited', { ok: false, error: 'rate_limited' });

  return withLock_(function () {
    var t = table_();
    var i = t.find('Registration ID', a.regId);
    if (i < 0) return out_('order', 'not_found', { ok: false, error: 'not_found' });
    var st = t.get(i, 'Status');
    if (inList_(st, ['Paid', 'Verified'])) return out_('order', 'already_paid', { ok: true, status: st, paid: true });
    if (st !== 'Pending payment') return out_('order', 'bad_status', { ok: false, error: 'not_payable' });
    if (CONFIG.SEAT_LIMIT > 0 && heldSeats_(t) >= CONFIG.SEAT_LIMIT) return out_('order', 'full', { ok: false, error: 'full' });

    var keys = rzpKeys_();
    var existing = t.get(i, 'Razorpay order ID');
    if (existing) {
      var o = rzp_('get', '/v1/orders/' + encodeURIComponent(existing));
      if (!o || o.id !== existing) return out_('order', 'rzp_error', { ok: false, error: 'payment_error' });
      if (!orderMatches_(o, a.regId)) return out_('order', 'order_mismatch', { ok: false, error: 'payment_error' });
      if (o.status === 'paid') {
        var got = fetchCaptured_(existing);
        if (!got || !got.payment) return out_('order', 'paid_unmatched', { ok: false, error: 'payment_error' });
        var res = applyPayment_(t, i, String(got.payment.id));
        return out_('order', 'paid_found', res === 'paid' ? { ok: true, status: 'Paid', paid: true } : { ok: false, error: 'not_payable' });
      }
      if (o.status !== 'created' && o.status !== 'attempted') return out_('order', 'order_state', { ok: false, error: 'payment_error' });
      t.update(i, { 'Created at': stamp_() });   // activity marker: keeps this row "recent" while the person pays
      return out_('order', 'reused', { ok: true, orderId: existing, amount: o.amount, currency: 'INR', keyId: keys.id });
    }

    var res2 = rzp_('post', '/v1/orders', {
      amount: CONFIG.FEE_INR * 100,
      currency: 'INR',
      receipt: a.regId,
      notes: { registration_id: a.regId }
    });
    if (!res2 || !res2.id) return out_('order', 'rzp_error', { ok: false, error: 'payment_error' });
    t.update(i, { 'Razorpay order ID': res2.id, 'Payment method': 'Razorpay', 'Created at': stamp_() });
    return out_('order', 'created', {
      ok: true, orderId: res2.id, amount: res2.amount, currency: 'INR', keyId: keys.id
    });
  });
}

// The order Razorpay returned really is this registration's order for the full fee.
function orderMatches_(o, regId) {
  var mine = o.receipt === regId || (o.notes && o.notes.registration_id === regId);
  return !!mine && Number(o.amount) === CONFIG.FEE_INR * 100;
}

// Verifies the signature Razorpay Checkout returns (HMAC-SHA256 of "order_id|payment_id" with the secret).
// The payment is accepted only for the order stored on the row, which order_ created for exactly this registration.
function confirm_(d) {
  if (!hasRazorpay_()) return out_('confirm', 'unavailable', { ok: false, error: 'online_payment_unavailable' });
  var a = authed_(d);
  if (a.error) return out_('confirm', a.error, { ok: false, error: a.error });
  var orderId = String(d.orderId || ''), paymentId = String(d.paymentId || ''), sig = String(d.signature || '');
  if (!/^order_[A-Za-z0-9]{6,40}$/.test(orderId) || !/^pay_[A-Za-z0-9]{6,40}$/.test(paymentId) || !/^[a-f0-9]{64}$/.test(sig)) {
    return out_('confirm', 'invalid', { ok: false, error: 'invalid' });
  }
  return withLock_(function () {
    var t = table_();
    var i = t.find('Registration ID', a.regId);
    if (i < 0) return out_('confirm', 'not_found', { ok: false, error: 'not_found' });
    var st = t.get(i, 'Status');
    if (inList_(st, ['Paid', 'Verified'])) return out_('confirm', 'already_paid', { ok: true, status: st });
    var stored = t.get(i, 'Razorpay order ID');
    if (!stored || !safeEqual_(stored, orderId)) return out_('confirm', 'order_mismatch', { ok: false, error: 'not_verified' });
    var expected = hmacHex_(orderId + '|' + paymentId, rzpKeys_().secret);
    if (!safeEqual_(expected, sig)) return out_('confirm', 'bad_signature', { ok: false, error: 'not_verified' });
    if (applyPayment_(t, i, paymentId) !== 'paid') return out_('confirm', 'not_payable', { ok: false, error: 'not_payable' });
    return out_('confirm', 'paid', { ok: true, status: 'Paid', registrationId: a.regId });
  });
}

// Manual UPI: the person pays the UPI ID / QR, then sends the transaction ID (UTR).
// The seat is held as "Payment submitted"; you check the UTR in your bank app and set Status to "Verified".
function utr_(d) {
  if (!CONFIG.ENABLE_UPI) return out_('utr', 'disabled', { ok: false, error: 'upi_unavailable' });
  var a = authed_(d);
  if (a.error) return out_('utr', a.error, { ok: false, error: a.error });
  var utr = String(d.utr || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{10,25}$/.test(utr)) return out_('utr', 'invalid', { ok: false, error: 'invalid_utr' });
  if (payThrottled_(a.regId)) return out_('utr', 'rate_limited', { ok: false, error: 'rate_limited' });

  return withLock_(function () {
    var t = table_();
    var i = t.find('Registration ID', a.regId);
    if (i < 0) return out_('utr', 'not_found', { ok: false, error: 'not_found' });
    var st = t.get(i, 'Status');
    if (inList_(st, ['Paid', 'Verified'])) return out_('utr', 'already_paid', { ok: true, status: st });
    if (st !== 'Pending payment' && st !== 'Payment submitted') return out_('utr', 'bad_status', { ok: false, error: 'not_payable' });
    var used = t.find('UPI transaction ID (UTR)', utr);
    if (used >= 0 && used !== i) return out_('utr', 'utr_reused', { ok: false, error: 'utr_used' });
    if (st === 'Pending payment' && CONFIG.SEAT_LIMIT > 0 && heldSeats_(t) >= CONFIG.SEAT_LIMIT) return out_('utr', 'full', { ok: false, error: 'full' });
    if (setStatus_(t, i, 'Payment submitted', { 'Payment method': 'UPI', 'UPI transaction ID (UTR)': utr }) < 0) {
      return out_('utr', 'bad_status', { ok: false, error: 'not_payable' });
    }
    return out_('utr', 'submitted', { ok: true, status: 'Payment submitted', registrationId: a.regId });
  });
}

// Moves a row to Paid (if the status machine allows it). Returns the row's index (it can move if a human
// re-sorted the Sheet), or -1 when the move is not allowed and nothing was written.
function markPaid_(t, i, paymentId) {
  var j = setStatus_(t, i, 'Paid', { 'Razorpay payment ID': paymentId, 'Paid at': stamp_() });
  if (j < 0) return -1;
  CacheService.getScriptCache().remove('count');
  sendConfirmation_(t, j);
  return j;
}

// A payment Razorpay has captured (or whose signature we verified) for this row's order.
// 'paid' = row is now Paid · 'already_paid' = nothing to do · 'needs_review' = the row is Rejected/Cancelled (or odd):
// the status is NOT changed, a note is written for the owner and 'needs_review' is logged, so money is never ignored silently.
function applyPayment_(t, i, paymentId) {
  var st = t.get(i, 'Status');
  if (inList_(st, ['Paid', 'Verified'])) return 'already_paid';
  if (canMove_(st, 'Paid') && markPaid_(t, i, paymentId) >= 0) return 'paid';
  var note = 'Captured payment ' + paymentId + ' needs refund/review';
  var prev = t.get(i, 'Notes');
  if (prev.indexOf(paymentId) < 0) t.update(i, { 'Notes': (prev ? prev + '; ' : '') + note });
  log_('payment', 'needs_review');
  return 'needs_review';
}

/**
 * Time-driven safety net (Triggers → Add → reconcilePayments, Time-driven, every 15 minutes).
 * Someone can pay and close the tab before the page confirms. This asks Razorpay about the stored order of every
 * recent row and applies a captured, full-fee payment. Pending rows are marked Paid; Rejected/Cancelled rows
 * only get a review note.
 * Bounded: orders younger than RECONCILE_MAX_AGE_HOURS, at most RECONCILE_MAX_PER_RUN Razorpay calls per run.
 * The script lock is held only to read the Sheet and to write, never during a Razorpay call, and every row is
 * re-found by its Registration ID before it is written. One failing row never stops the others.
 */
function reconcilePayments() {
  if (!hasRazorpay_()) return;
  var counts = { candidates: 0, too_old: 0, deferred: 0, paid: 0, already_paid: 0, needs_review: 0, none: 0, changed: 0, gone: 0, errors: 0, busy: 0 };

  var list;
  try {
    list = withLock_(function () {
      var t = table_(), now = Date.now(), maxAge = CONFIG.RECONCILE_MAX_AGE_HOURS * HOUR_MS;
      var pend = [], dead = [];
      for (var i = 0; i < t.rows.length; i++) {
        var orderId = t.get(i, 'Razorpay order ID');
        if (!/^order_[A-Za-z0-9]+$/.test(orderId)) continue;
        var st = t.get(i, 'Status');
        var isPend = st === 'Pending payment', isDead = st === 'Rejected' || st === 'Cancelled';
        if (!isPend && !isDead) continue;
        if (isDead && t.get(i, 'Notes').indexOf('needs refund/review') > -1) continue;   // already flagged
        if (now - stampMs_(t.get(i, 'Created at')) > maxAge) { counts.too_old++; continue; }   // an unreadable stamp is NOT skipped
        (isPend ? pend : dead).push({ regId: t.get(i, 'Registration ID'), orderId: orderId });
      }
      var all = pend.concat(dead);
      counts.candidates = all.length;
      if (all.length > CONFIG.RECONCILE_MAX_PER_RUN) { counts.deferred = all.length - CONFIG.RECONCILE_MAX_PER_RUN; all = all.slice(0, CONFIG.RECONCILE_MAX_PER_RUN); }
      return all;
    });
  } catch (err) {
    log_('reconcile', 'snapshot_failed');
    throw err;   // let the trigger's failure e-mail reach the owner
  }
  if (!Array.isArray(list)) { log_('reconcile', 'busy'); return; }

  var streak = 0;
  for (var k = 0; k < list.length; k++) {
    var c = list[k];
    try {
      var got = fetchCaptured_(c.orderId);   // no lock held
      if (!got) {
        counts.errors++;
        if (++streak >= 5) { counts.aborted = 1; break; }   // Razorpay is down: stop burning quota
        continue;
      }
      streak = 0;
      if (!got.payment) { counts.none++; continue; }
      var outcome = withLock_(function () {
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
}

/**
 * Optional installable trigger (Triggers → Add → onSheetEdit, From spreadsheet, On edit).
 * When you set a UPI row's Status to "Verified", the counter refreshes and the person gets their email.
 */
function onSheetEdit(e) {
  if (!e || !e.range) return;
  var sh = e.range.getSheet();
  if (CONFIG.SHEET_NAME && sh.getName() !== CONFIG.SHEET_NAME) return;
  var t = table_();
  var statusCol = t.headers.indexOf('Status') + 1;
  if (e.range.getColumn() !== statusCol || e.range.getRow() < 2) return;
  CacheService.getScriptCache().remove('count');
  if (String(e.value) === 'Verified') sendConfirmation_(t, e.range.getRow() - 2);
}

function sendConfirmation_(t, i) {
  if (!CONFIG.SEND_CONFIRMATION_EMAIL) return;
  try {
    var to = String(t.get(i, 'Email')).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) return;
    var first = String(t.get(i, 'Full name')).trim().split(/\s+/)[0] || 'there';
    var id = t.get(i, 'Registration ID');
    MailApp.sendEmail({
      to: to,
      subject: 'You\'re in: ' + CONFIG.EVENT_NAME + ' registration ' + id,
      body: 'Hi ' + first + ',\n\n' +
        'Your place at ' + CONFIG.EVENT_NAME + ' (online) is confirmed.\n' +
        'Registration ID: ' + id + '\n' +
        'Track: ' + t.get(i, 'Track') + '\n\n' +
        'The joining link and the WhatsApp group link will follow before the event.\n' +
        'Keep this registration ID handy.\n\n' +
        'Nexus of Nerds'
    });
    log_('email', 'sent');
  } catch (err) {
    log_('email', 'failed');
  }
}

/* =====================================================================
   Setup (run once from the Apps Script editor)
   ===================================================================== */

function setupSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(CONFIG.SHEET_NAME) || ss.insertSheet(CONFIG.SHEET_NAME);
  sh.getRange(1, 1, 1, sh.getMaxColumns()).clearContent();   // drop headers from an older layout
  sh.getRange(1, 1, 1, COLUMNS.length).setValues([COLUMNS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  // Plain text, so phone numbers, UTRs and IDs are never turned into numbers or dates.
  sh.getRange(2, 1, sh.getMaxRows() - 1, COLUMNS.length).setNumberFormat('@');
  var statusRule = SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).setAllowInvalid(false).build();
  sh.getRange(2, COLUMNS.indexOf('Status') + 1, sh.getMaxRows() - 1, 1).setDataValidation(statusRule);
}

/* =====================================================================
   Helpers
   ===================================================================== */

// The Registrations tab as a small table API: read once, find, update and append by column name.
// Fails closed: if any column in COLUMNS is missing from the header row (renamed, deleted, wrong tab) it throws
// 'schema_mismatch' instead of silently dropping fields or skipping the duplicate check.
// update() re-checks that the row still belongs to the same Registration ID right before writing, because a human
// may have sorted, inserted or deleted rows since the read; if it moved, the row is re-found by ID, and if it is gone
// nothing is written. update() returns the row's (possibly new) index: callers must use it for later reads of that row.
function table_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = CONFIG.SHEET_NAME ? ss.getSheetByName(CONFIG.SHEET_NAME) : ss.getSheets()[0];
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
      sh.getRange(i + 2, k + 1).setValue(v);
      self.rows[i][k] = shown(v);
    });
    return i;
  };
  self.append = function (obj) {
    Object.keys(obj).forEach(function (name) {
      if (self.headers.indexOf(name) < 0) { log_('table', 'unknown_field'); throw new Error('unknown_field'); }
    });
    var row = self.headers.map(function (h) { return obj.hasOwnProperty(h) ? cell_(obj[h]) : ''; });
    sh.appendRow(row);
    self.rows.push(row.map(shown));
  };
  return self;
}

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

// Checks registrationId + token. The token is returned once, at registration; only its hash is stored.
function authed_(d) {
  var regId = String(d.registrationId || '').trim().toUpperCase();
  var token = String(d.token || '');
  if (!/^NH-[A-Z0-9]{6}$/.test(regId) || !/^[a-f0-9]{64}$/.test(token)) return { error: 'invalid' };
  var t = table_();
  var i = t.find('Registration ID', regId);
  if (i < 0 || !safeEqual_(t.get(i, 'Token hash'), sha256_(token))) return { error: 'not_found' };
  return { regId: regId };
}

function payThrottled_(regId) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return true;
  try {
    return !slideOk_(CacheService.getScriptCache(), 'p:' + sha256_(regId), 3600000, CONFIG.PAY_MAX_PER_REG_PER_HOUR, Date.now());
  } finally { lock.releaseLock(); }
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, error: 'busy' };
  try {
    return fn();
  } finally {
    try { SpreadsheetApp.flush(); } catch (e) { log_('lock', 'flush_failed'); }   // make writes visible to the next lock holder
    lock.releaseLock();
  }
}

// Rolling-window counters in the script cache, updated under a lock.
// Returns '' when allowed, 'global' or 'email' when over a limit, 'busy' when the lock is unavailable (fail closed).
// Apps Script cannot see the caller's IP, so limits are per email and overall.
function throttle_(scope, email, maxPerMinute, maxPerEmailHour) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return 'busy';
  try {
    var cache = CacheService.getScriptCache();
    var t = Date.now();
    if (!slideOk_(cache, scope + ':g', 60000, maxPerMinute, t)) return 'global';
    if (!slideOk_(cache, scope + ':e:' + sha256_(email), 3600000, maxPerEmailHour, t)) return 'email';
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

function rzpKeys_() {
  var p = PropertiesService.getScriptProperties();
  return { id: p.getProperty('RZP_KEY_ID') || '', secret: p.getProperty('RZP_KEY_SECRET') || '' };
}
function hasRazorpay_() { var k = rzpKeys_(); return /^rzp_(test|live)_/.test(k.id) && k.secret.length >= 10; }

function rzp_(method, path, payload) {
  var k = rzpKeys_();
  var opts = {
    method: method,
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(k.id + ':' + k.secret) },
    muteHttpExceptions: true
  };
  if (payload) { opts.contentType = 'application/json'; opts.payload = JSON.stringify(payload); }
  var res = UrlFetchApp.fetch('https://api.razorpay.com' + path, opts);
  if (res.getResponseCode() !== 200) { log_('razorpay', 'http_' + res.getResponseCode()); return null; }
  try { return JSON.parse(res.getContentText()); } catch (e) { return null; }
}

// Asks Razorpay for the payments on an order. null = the call failed (never assume "unpaid" from that).
// Otherwise { payment } is the captured payment for the full fee (or null when there is none).
function fetchCaptured_(orderId) {
  var res = rzp_('get', '/v1/orders/' + encodeURIComponent(orderId) + '/payments');
  if (!res || !res.items) return null;
  for (var k = 0; k < res.items.length; k++) {
    var p = res.items[k];
    if (p && p.status === 'captured' && p.order_id === orderId && Number(p.amount) === CONFIG.FEE_INR * 100 && /^pay_[A-Za-z0-9]+$/.test(String(p.id))) return { payment: p };
  }
  return { payment: null };
}

// Hex SHA-256, so cache keys and stored tokens never hold the raw value.
function sha256_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return hex_(bytes);
}
function hmacHex_(value, key) { return hex_(Utilities.computeHmacSha256Signature(value, key)); }
function hex_(bytes) { return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join(''); }

// Constant-time string comparison (does not stop early on the first different character).
function safeEqual_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function newToken_() { return sha256_(Utilities.getUuid() + ':' + Utilities.getUuid() + ':' + Date.now()); }

function newRegId_(t) {
  var abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I/L: easy to read out loud
  for (var tries = 0; tries < 20; tries++) {
    var h = sha256_(Utilities.getUuid()), id = 'NH-';
    for (var i = 0; i < 6; i++) id += abc.charAt(parseInt(h.substr(i * 2, 2), 16) % abc.length);
    if (t.find('Registration ID', id) < 0) return id;
  }
  throw new Error('id space');
}

function choice_(v, list) { v = String(v == null ? '' : v); return list.indexOf(v) > -1 ? v : ''; }
function inList_(v, list) { v = String(v).trim().toLowerCase(); return list.some(function (x) { return x.toLowerCase() === v; }); }
// The inverse of stamp_(): milliseconds since the epoch, or NaN if the cell is not in that format.
function stampMs_(s) {
  var m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(String(s).trim());
  return m ? Date.parse(m[1] + 'T' + m[2] + '+05:30') : NaN;
}
function stamp_() { return Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd HH:mm:ss'); }

// Removes control characters (and invisible bidi overrides) from text.
function unsafeStrip_(s) { return String(s).replace(/[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/g, ''); }

// Every value written to the Sheet goes through here. A leading = + - @ would make Sheets
// (or Excel, on export) run it as a formula, so such values are stored with a leading apostrophe.
function cell_(v) {
  v = unsafeStrip_(v == null ? '' : v);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function rows_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = CONFIG.SHEET_NAME ? ss.getSheetByName(CONFIG.SHEET_NAME) : ss.getSheets()[0];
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

// Logs the outcome only (never emails, phones, names or tokens) to Executions / Cloud Logging.
// `counts` (optional) is a plain object of numbers, e.g. reconcile totals.
function log_(evt, outcome, counts) {
  var o = { evt: evt, result: outcome };
  if (counts) o.counts = counts;
  console.log(JSON.stringify(o));
}
function result_(outcome, body) { log_('verify', outcome); return body; }
function out_(evt, outcome, body) { log_(evt, outcome); return body; }

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Optional: clears the cached count instantly. */
function clearCountCache() {
  CacheService.getScriptCache().remove('count');
}
