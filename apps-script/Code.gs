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
 *   GET  ?action=count                            → { ok, count, payments:{razorpay,upi}, version }
 *   POST {action:"verify", email, last4}          → { ok, registered, firstName, status }   (never a GET: personal data stays out of URLs)
 *   POST {action:"register", …form fields, token?} → { ok, registrationId, token, amount, razorpay, upi }
 *        token (optional, 64 hex): the one returned by an earlier register; lets the owner of a "Pending payment"
 *        row edit it. Without it, an existing pending row is only reusable once abandoned; otherwise
 *        → { ok:false, error:'pending_exists' }.
 *   POST {action:"order",   registrationId, token}→ { ok, orderId, amount, currency, keyId }
 *   POST {action:"confirm", registrationId, token, orderId, paymentId, signature} → { ok, status }
 *   POST {action:"utr",     registrationId, token, utr} → { ok, status }
 *
 * Triggers (Triggers → Add): reconcilePayments (time-driven, every 15 min), sendPendingEmails (time-driven, hourly),
 * onSheetEdit (From spreadsheet, On edit). After pasting a new Code.gs, run setupSheet() BEFORE deploying a new version.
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
  REGISTER_MAX_PER_MINUTE: 60,    // global; load.md: a 500-person rush is about 50/min. Above ~60 the single script lock collapses anyway
  AUTH_FAIL_MAX_PER_REG_PER_HOUR: 10, // wrong-token checks an hour for one real registration ID; past it that ID is refused without a sheet read
  AUTH_FAIL_MAX_PER_MINUTE: 60,   // fallback only, when the known-ID set is too big for the cache: failed credential checks a minute, all callers
  ORDER_CREATE_MAX_PER_HOUR: 300, // Razorpay orders created an hour, all callers (300 x 24 = 7,200 of the 20,000 daily UrlFetch calls)
  PAY_MAX_PER_REG_PER_HOUR: 20,
  PENDING_REUSE_MINUTES: 15,      // a 'Pending payment' row idle this long may be re-registered by someone without its token
  RECONCILE_MAX_AGE_HOURS: 48,    // reconcilePayments only polls orders younger than this
  RECONCILE_MAX_PER_RUN: 40,      // ...and makes at most this many Razorpay calls per run
  SEND_CONFIRMATION_EMAIL: true,  // emails the person when their seat is confirmed
  EMAIL_MAX_PER_RUN: 25,          // confirmation e-mails sent per onSheetEdit / sendPendingEmails run (the rest wait for the next run)
  MAX_BODY_BYTES: 8000
};

// Column order of the Registrations tab (setupSheet writes these headers; writes find columns by exact name).
var VERSION = '2026-12-16.r3';   // shown by GET ?action=count so the owner can see which Code.gs is live

var COLUMNS = [
  'Registration ID', 'Created at', 'Status', 'Full name', 'Email', 'WhatsApp phone',
  'College', 'Degree', 'Year of study', 'Track', 'Agreed to terms',
  'Payment method', 'Amount (INR)', 'Razorpay order ID', 'Razorpay payment ID', 'UPI transaction ID (UTR)',
  'Paid at', 'Email sent at', 'Token hash', 'Notes'
];
// Header names older versions of the sheet used. setupSheet maps them onto today's COLUMNS when it migrates.
var LEGACY_HEADERS = { 'timestamp': 'Created at', 'name': 'Full name', 'phone': 'WhatsApp phone' };
// No whitespace, comma, semicolon, quote or angle bracket anywhere: the address goes straight into MailApp's `to`.
var EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/;
var HOUR_MS = 3600000;
var CRED_CACHE_SECONDS = 21600;   // 6 h, the longest CacheService keeps anything
var IDS_KEY = 'ids';              // cache: every Registration ID, " NH-AAAAAA NH-BBBBBB " ('*' = too many to cache)
var IDS_CACHE_SECONDS = 600;
var IDS_MAX_CHARS = 90000;        // CacheService keeps at most 100 KB a value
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
    if (p.action === 'verify') { log_('get', 'verify_refused'); return json_({ ok: false, error: 'invalid' }); }   // lookups are POST only
    return json_({ ok: true, count: count_(), payments: { razorpay: hasRazorpay_(), upi: !!CONFIG.ENABLE_UPI }, version: VERSION });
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
      case 'verify': return json_(verify_(d.email, d.last4));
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

  if (typeof email !== 'string' || typeof last4 !== 'string') return result_('invalid', { ok: false, error: 'Invalid input' });
  email = email.trim().toLowerCase();
  last4 = last4.trim();
  if (!EMAIL_RE.test(email) || email.length > 254 || !/^\d{4}$/.test(last4)) {
    return result_('invalid', { ok: false, error: 'Invalid input' });
  }

  // One budget per mailbox (case, +tag and gmail dots folded). A guess is spent BEFORE it is checked (inside the lock, so
  // concurrent requests cannot all slip under the limit) and handed back when it turns out right, so the owner's own
  // successful lookups never lock them out while guessing the 4 digits stays capped at 5 an hour.
  var key = normEmail_(email);
  var limited = gate_('v', key, CONFIG.VERIFY_MAX_PER_MINUTE, CONFIG.VERIFY_MAX_PER_EMAIL_PER_HOUR, true);
  if (limited === 'busy') return result_('busy', { ok: false, error: 'Busy' });
  if (limited) return result_('rate_limited_' + limited, { ok: false, error: 'rate_limited' });

  var data = rows_();
  var e = col_(data.headers, CONFIG.EMAIL_HEADER);
  var ph = col_(data.headers, CONFIG.PHONE_HEADER, e);
  if (e < 0 || ph < 0) { emailRefund_('v', key); return result_('misconfigured', { ok: false, error: 'Lookup unavailable' }); }
  var n = CONFIG.NAME_HEADER ? col_(data.headers, CONFIG.NAME_HEADER, e) : -1;
  var s = CONFIG.STATUS_HEADER ? col_(data.headers, CONFIG.STATUS_HEADER) : -1;

  var phoneFormatIssue = false;
  for (var i = data.rows.length - 1; i >= 0; i--) {   // newest matching entry wins
    var r = data.rows[i];
    if (normEmail_(r[e]) !== key) continue;
    var rawPhone = String(r[ph]);
    // A phone the Sheet stores/shows as a number appears in scientific notation ("9.12346E+09");
    // its digits are rounded, so matching on them would both lock out the owner and let an
    // attacker match the mangled value. Fail closed and flag it. Fix: format the column as Plain text.
    if (/[eE]/.test(rawPhone)) { phoneFormatIssue = true; continue; }
    var digits = rawPhone.replace(/\D/g, '');
    if (digits.length < 4 || digits.slice(-4) !== last4) continue;
    var first = n >= 0 ? String(r[n]).trim().split(/\s+/)[0] : '';
    emailRefund_('v', key);   // a right answer is not a guess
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

  // The global cap (60/min) counts every valid-looking request. The per-mailbox cap (5/h; the key folds case, +tag and
  // gmail dots) is checked and spent further down, only when a row is really written for someone without its token.
  // Probing a person's address (pending_exists, duplicate, invalid) therefore cannot use up that person's budget.
  var key = normEmail_(f.email);
  var limited = gate_('r', null, CONFIG.REGISTER_MAX_PER_MINUTE);
  if (limited === 'busy') return out_('register', 'busy', { ok: false, error: 'busy' });
  if (limited) return out_('register', 'rate_limited_' + limited, { ok: false, error: 'rate_limited' });

  var tokenIn = typeof d.token === 'string' && /^[a-f0-9]{64}$/.test(d.token) ? d.token : '';   // optional; anything else = absent
  var wrote = false;

  var res = withLock_(function () {
    var t = table_();
    var held = 0, pending = [];
    for (var i = 0; i < t.rows.length; i++) {
      var st = t.get(i, 'Status');
      if (inList_(st, CONFIG.HOLD_STATUSES)) {
        held++;
        if (normEmail_(t.get(i, 'Email')) === key) {
          return out_('register', 'duplicate', { ok: false, error: 'already_registered' });
        }
      } else if (st === 'Pending payment' && normEmail_(t.get(i, 'Email')) === key) {
        pending.push(i);   // an unfinished earlier attempt
      }
    }
    if (CONFIG.SEAT_LIMIT > 0 && held >= CONFIG.SEAT_LIMIT) return out_('register', 'full', { ok: false, error: 'full' });

    // An existing pending row is only touched by its owner (matching token) or once it is abandoned.
    var pendingRow = -1, abandoned = false, unchecked = false;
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
        if (gate !== 'ok' && gate !== 'ok_unchecked') return out_('register', 'pending_exists', { ok: false, error: 'pending_exists' });
        abandoned = true;
        unchecked = gate === 'ok_unchecked';
      }
    }

    // The per-mailbox hourly budget is only spent, and so only checked, when a row is really written for someone
    // without the token (a new row, or an abandoned one taken over). The owner editing their own row is free.
    if ((pendingRow < 0 || abandoned) && emailOver_('r', key, CONFIG.REGISTER_MAX_PER_EMAIL_PER_HOUR)) {
      return out_('register', 'rate_limited_email', { ok: false, error: 'rate_limited' });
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
      if (unchecked && t.get(pendingRow, 'Notes').indexOf('could not be checked') < 0) {
        var prevNote = t.get(pendingRow, 'Notes');
        values['Notes'] = (prevNote ? prevNote + '; ' : '') + 'Row reused although its Razorpay order ' + t.get(pendingRow, 'Razorpay order ID') + ' could not be checked: look it up in the Razorpay dashboard';
      }
      t.update(pendingRow, values);
    } else {
      regId = newRegId_(t);
      values['Status'] = 'Pending payment';
      values['Registration ID'] = regId;
      values['Created at'] = stamp_();
      t.append(values);
    }
    CacheService.getScriptCache().put(credKey_(regId), sha256_(token), CRED_CACHE_SECONDS);   // keeps authed_ in step with the rotated token
    addKnownId_(regId);
    wrote = pendingRow < 0 || abandoned;   // a brand-new row or a taken-over abandoned one; the owner editing their own row is free
    return out_('register', pendingRow < 0 ? 'created' : (abandoned ? 'reused' : 'updated'), {
      ok: true,
      registrationId: regId,
      token: token,
      amount: CONFIG.FEE_INR,
      razorpay: hasRazorpay_(),
      upi: !!CONFIG.ENABLE_UPI
    });
  });
  if (wrote) emailHit_('r', key);
  return res;
}

// Can a 'Pending payment' row be taken over by someone who does not hold its token?
// 'ok' = abandoned and not paid · 'ok_unchecked' = abandoned, and its order cannot be checked at all (no keys, or Razorpay
// says 4xx: another account / test->live switch); reuse is allowed so nobody is locked out for ever, and the order ID is
// kept so a later capture is still found · 'paid' = Razorpay says it was paid (row is now marked Paid) · 'exists' = leave it alone.
// A temporary failure (HTTP 5xx, timeout, 429) or anything unclear is 'exists'.
function reusable_(t, i) {
  var idle = Date.now() - stampMs_(t.get(i, 'Created at'));
  if (!(idle > CONFIG.PENDING_REUSE_MINUTES * 60000)) return 'exists';   // recent, or an unreadable stamp
  var orderId = t.get(i, 'Razorpay order ID');
  if (!orderId) return 'ok';
  if (!/^order_[A-Za-z0-9]+$/.test(orderId)) { log_('register', 'pending_unverifiable'); return 'exists'; }
  if (!hasRazorpay_()) { log_('register', 'pending_unchecked'); return 'ok_unchecked'; }
  var got = null;
  try { got = fetchCaptured_(orderId); } catch (err) { got = null; }   // the one Razorpay call this path makes
  if (!got) { log_('register', 'pending_check_failed'); return 'exists'; }
  if (got.gone) { log_('register', 'pending_unchecked'); return 'ok_unchecked'; }
  if (!got.payment) return 'ok';
  return markPaid_(t, i, String(got.payment.id)) >= 0 ? 'paid' : 'exists';
}

// Server-side validation. Every field is checked here, whatever the browser did.
function validate_(d) {
  var errors = {}, f = {};
  // Every text field must really be a string: numbers, arrays, objects and null are 'invalid', never coerced.
  function str(k, max) {
    var v = d[k];
    return typeof v === 'string' ? unsafeStrip_(v).replace(/\s+/g, ' ').trim().slice(0, max) : null;
  }

  f.name = str('name', 80);
  if (f.name === null || f.name.length < 2 || !/^[\p{L}][\p{L}\p{M} .'\u2019-]*$/u.test(f.name)) errors.name = 'Enter your full name.';

  f.email = str('email', 254);
  if (f.email !== null) f.email = f.email.toLowerCase();
  if (f.email === null || !EMAIL_RE.test(f.email)) errors.email = 'Enter a valid email address.';

  var digits = typeof d.phone === 'string' ? d.phone.replace(/\D/g, '') : '';
  if (digits.length === 12 && digits.indexOf('91') === 0) digits = digits.slice(2);
  if (digits.length === 11 && digits.charAt(0) === '0') digits = digits.slice(1);
  if (!/^[6-9]\d{9}$/.test(digits)) errors.phone = 'Enter a 10-digit Indian mobile number.';
  f.phone = '+91 ' + digits;

  f.college = str('college', 120);
  if (f.college === null || f.college.length < 2) errors.college = 'Enter your college.';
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
    var replaced = '', o = null;
    if (existing) {
      o = rzp_('get', '/v1/orders/' + encodeURIComponent(existing));
      // Razorpay says 4xx: the order does not exist under the current keys (test -> live switch, other account), so it
      // can neither be paid nor confirmed any more. Only then is a fresh order made; a 5xx / timeout never replaces anything.
      if (!o && rzpGone_()) { replaced = existing; existing = ''; log_('order', 'replacing_unknown_order'); }
    }
    if (existing) {
      if (!o || o.id !== existing) return out_('order', 'rzp_error', { ok: false, error: 'payment_error' });
      if (!orderMatches_(o, a.regId)) return out_('order', 'order_mismatch', { ok: false, error: 'payment_error' });
      if (o.status === 'paid') {
        var got = fetchCaptured_(existing);
        if (got && !got.payment && got.off) flagOffAmount_(t, i, got.off);
        if (!got || !got.payment) return out_('order', 'paid_unmatched', { ok: false, error: 'payment_error' });
        var res = applyPayment_(t, i, String(got.payment.id));
        return out_('order', 'paid_found', res === 'paid' ? { ok: true, status: 'Paid', paid: true } : { ok: false, error: 'not_payable' });
      }
      if (o.status !== 'created' && o.status !== 'attempted') return out_('order', 'order_state', { ok: false, error: 'payment_error' });
      // Activity marker: keeps this row "recent" while the person pays. Written at most once per half reuse window, so
      // polling this route cannot extend a hold (it costs a sheet write too); a real payer still always stays inside the window.
      var idleMs = Date.now() - stampMs_(t.get(i, 'Created at'));
      if (isNaN(idleMs) || idleMs >= CONFIG.PENDING_REUSE_MINUTES * 30000) t.update(i, { 'Created at': stamp_() });
      return out_('order', 'reused', { ok: true, orderId: existing, amount: o.amount, currency: 'INR', keyId: keys.id });
    }

    // All callers together may create at most ORDER_CREATE_MAX_PER_HOUR orders an hour (UrlFetch quota). Reusing an
    // order, the normal case, costs nothing here. The lock is held, so the counter needs none of its own.
    if (!slideOk_(CacheService.getScriptCache(), 'oc', HOUR_MS, CONFIG.ORDER_CREATE_MAX_PER_HOUR, Date.now())) {
      return out_('order', 'create_cap', { ok: false, error: 'rate_limited' });
    }
    var res2 = rzp_('post', '/v1/orders', {
      amount: CONFIG.FEE_INR * 100,
      currency: 'INR',
      receipt: a.regId,
      notes: { registration_id: a.regId }
    });
    if (!res2 || !res2.id) return out_('order', 'rzp_error', { ok: false, error: 'payment_error' });
    var made = { 'Razorpay order ID': res2.id, 'Payment method': 'Razorpay', 'Created at': stamp_() };
    if (replaced) {
      var prevNotes = t.get(i, 'Notes');
      made['Notes'] = (prevNotes ? prevNotes + '; ' : '') + 'Replaced order ' + replaced + ' (not found under the current Razorpay keys)';
    }
    t.update(i, made);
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

// A payment Razorpay captured on this row's order for an amount other than the current fee (the fee was changed after the
// order was made, or the order was tampered with). The row is NOT marked Paid; the owner gets a Notes line (once) to decide.
function flagOffAmount_(t, i, p) {
  var prev = t.get(i, 'Notes');
  if (prev.indexOf(String(p.id)) < 0) {
    t.update(i, { 'Notes': (prev ? prev + '; ' : '') + 'Captured payment ' + p.id + ' amount ' + Number(p.amount) + ' paise differs from the current fee ' + CONFIG.FEE_INR * 100 + ': check it' });
  }
  log_('payment', 'amount_mismatch');
}

// Verifies the signature Razorpay Checkout returns (HMAC-SHA256 of "order_id|payment_id" with the secret).
// The payment is accepted only for the order stored on the row, which order_ created for exactly this registration.
function confirm_(d) {
  if (!hasRazorpay_()) return out_('confirm', 'unavailable', { ok: false, error: 'online_payment_unavailable' });
  var a = authed_(d);
  if (a.error) return out_('confirm', a.error, { ok: false, error: a.error });
  var orderId = str_(d.orderId), paymentId = str_(d.paymentId), sig = str_(d.signature);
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
  var utr = str_(d.utr).replace(/\s+/g, '').toUpperCase();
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
  var st = t.get(i, 'Status'), cs = canonStatus_(st);
  // A Verified row is the owner's UPI verification: a Razorpay capture on it with no payment recorded is a second payment.
  if (cs === 'Paid' || (cs === 'Verified' && t.get(i, 'Razorpay payment ID'))) return 'already_paid';
  if (canMove_(st, 'Paid') && markPaid_(t, i, paymentId) >= 0) return 'paid';
  var note = 'Captured payment ' + paymentId + ' needs refund/review';
  var prev = t.get(i, 'Notes');
  if (prev.indexOf(paymentId) < 0) t.update(i, { 'Notes': (prev ? prev + '; ' : '') + note });
  log_('payment', 'needs_review');
  return 'needs_review';
}

// Which rows reconcilePayments polls this run, at most RECONCILE_MAX_PER_RUN. Half the slots go to the newest activity
// (a person who has just paid is found in the next run), the rest rotate round-robin through everything else from a cursor
// kept in Script Properties, so every candidate is reached within a few runs however many rows are kept warm.
function pickBatch_(all) {
  var cap = CONFIG.RECONCILE_MAX_PER_RUN;
  if (all.length <= cap) return all;
  var freshN = Math.ceil(cap / 2);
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
        var st = canonStatus_(t.get(i, 'Status'));
        // 'Payment submitted' too: the person may have sent a UTR and also paid on Razorpay. A Verified row with no
        // recorded Razorpay payment is polled so a second (Razorpay) payment gets flagged for refund review.
        var isPend = st === 'Pending payment' || st === 'Payment submitted';
        var isDead = st === 'Rejected' || st === 'Cancelled' || (st === 'Verified' && !t.get(i, 'Razorpay payment ID'));
        if (!isPend && !isDead) continue;
        if (isDead && t.get(i, 'Notes').indexOf('needs refund/review') > -1) continue;   // already flagged
        var ts = stampMs_(t.get(i, 'Created at'));
        if (now - ts > maxAge) { counts.too_old++; continue; }   // an unreadable stamp is NOT skipped
        (isPend ? pend : dead).push({ regId: t.get(i, 'Registration ID'), orderId: orderId, ts: isNaN(ts) ? Infinity : ts });
      }
      var all = pend.concat(dead);
      counts.candidates = all.length;
      var batch = pickBatch_(all);
      counts.deferred = all.length - batch.length;
      return batch;
    });
  } catch (err) {
    log_('reconcile', 'snapshot_failed');
    throw err;   // let the trigger's failure e-mail reach the owner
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
        withLock_(function () {
          var t = table_(), i = t.find('Registration ID', c.regId);
          if (i >= 0 && t.get(i, 'Razorpay order ID') === c.orderId) flagOffAmount_(t, i, got.off);
        });
      } catch (err) { counts.errors++; }
      continue;
    }
    if (!got.payment) { counts.none++; continue; }
    try {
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
  try { sendPendingEmails(); } catch (err) { log_('email_catchup', 'failed'); }   // one trigger is enough when Razorpay is on
}

/**
 * Optional installable trigger (Triggers → Add → onSheetEdit, From spreadsheet, On edit).
 * When you set Status to "Verified" the counter refreshes and the person gets their email. Works for a single cell
 * and for a fill-down / paste over many rows: every edited Status cell is looked at. A row that already has an
 * 'Email sent at' is never mailed again. At most EMAIL_MAX_PER_RUN are sent per edit; sendPendingEmails sends the rest.
 */
function onSheetEdit(e) {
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
  //    the real time on success, the mark cleared on failure so the hourly catch-up retries it.
  var jobs = withLock_(function () {
    var t = table_();   // fresh, under the lock
    var quota = Math.max(0, MailApp.getRemainingDailyQuota());
    var cap = Math.min(CONFIG.EMAIL_MAX_PER_RUN, quota), picked = [];
    for (var i = r1 - 2; i <= r2 - 2 && i < t.rows.length && picked.length < cap; i++) {
      if (canonStatus_(t.get(i, 'Status')) !== 'Verified' || emailDone_(t.get(i, 'Email sent at')) || !EMAIL_RE.test(t.get(i, 'Email'))) continue;
      t.update(i, { 'Email sent at': 'sending ' + stamp_() });
      picked.push(emailJob_(t, i));
    }
    return picked;
  });
  if (!Array.isArray(jobs)) { log_('email', 'busy'); return; }
  var counts = { picked: jobs.length, sent: 0, failed: 0, busy: 0 };
  jobs.forEach(function (job) {
    var ok = false;
    try { MailApp.sendEmail(job.mail); ok = true; } catch (err) { log_('email', 'failed'); }
    var done = withLock_(function () {
      var t = table_(), i = t.find('Registration ID', job.regId);   // re-find: rows may have moved
      if (i < 0 || t.get(i, 'Email sent at').indexOf('sending ') !== 0) return 'gone';
      t.update(i, { 'Email sent at': ok ? stamp_() : '' });
      return 'ok';
    });
    if (done !== 'ok') { counts.busy++; log_('email', ok ? 'mark_failed' : 'unmark_failed'); }   // sent but unrecorded (rare): the cell still reads 'sending ...', so it is never mailed twice
    if (ok) counts.sent++; else counts.failed++;
  });
  log_('email', 'edit_done', counts);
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
      'Track: ' + track + '\n\n' +
      'The joining link and the WhatsApp group link will follow before the event.\n' +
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
function sendPendingEmails() {
  if (!CONFIG.SEND_CONFIRMATION_EMAIL) return;
  var counts = { candidates: 0, sent: 0, quota: 0, failed: 0, skipped: 0, busy: 0, deferred: 0 };
  var list = withLock_(function () {
    var t = table_(), ids = [];
    for (var i = 0; i < t.rows.length; i++) {
      var st = canonStatus_(t.get(i, 'Status'));
      if ((st !== 'Paid' && st !== 'Verified') || emailDone_(t.get(i, 'Email sent at'))) continue;
      if (!EMAIL_RE.test(t.get(i, 'Email'))) { counts.skipped++; continue; }
      ids.push(t.get(i, 'Registration ID'));
    }
    return ids;
  });
  if (!Array.isArray(list)) { log_('email_catchup', 'busy'); return; }
  counts.candidates = list.length;
  if (list.length > CONFIG.EMAIL_MAX_PER_RUN) { counts.deferred = list.length - CONFIG.EMAIL_MAX_PER_RUN; list = list.slice(0, CONFIG.EMAIL_MAX_PER_RUN); }
  for (var k = 0; k < list.length; k++) {
    if (MailApp.getRemainingDailyQuota() < 1) { counts.quota = list.length - k; break; }
    var regId = list[k];
    var out = withLock_(function () {
      var t = table_();
      var i = t.find('Registration ID', regId);   // re-find: rows may have moved
      return i < 0 ? 'gone' : sendConfirmation_(t, i);
    });
    if (typeof out !== 'string') counts.busy++;
    else if (out === 'sent') counts.sent++;
    else if (out === 'failed') counts.failed++;
    else if (out === 'quota') { counts.quota = list.length - k; break; }
    else counts.skipped++;
  }
  log_('email_catchup', 'done', counts);
}

// Sends the confirmation e-mail for row i and records 'Email sent at', only after the send worked.
// Never sends twice (a filled 'Email sent at' means done), checks the daily quota first, and only mails Paid / Verified
// rows. Call it with the script lock held. Returns 'sent' | 'already' | 'off' | 'status' | 'bad_address' | 'quota' | 'failed'.
function sendConfirmation_(t, i) {
  if (!CONFIG.SEND_CONFIRMATION_EMAIL) return 'off';
  var st = canonStatus_(t.get(i, 'Status'));
  if (st !== 'Paid' && st !== 'Verified') return 'status';
  if (emailDone_(t.get(i, 'Email sent at'))) return 'already';
  var to = t.get(i, 'Email');
  if (!EMAIL_RE.test(to)) { log_('email', 'bad_address'); return 'bad_address'; }
  try {
    if (MailApp.getRemainingDailyQuota() < 1) { log_('email', 'quota_exhausted'); return 'quota'; }
    MailApp.sendEmail(emailJob_(t, i).mail);
  } catch (err) {
    log_('email', 'failed');
    return 'failed';
  }
  try {
    t.update(i, { 'Email sent at': stamp_() });
  } catch (err) {
    log_('email', 'mark_failed');   // sent, but not recorded: the owner sees an empty cell. Rare.
  }
  log_('email', 'sent');
  return 'sent';
}

/* =====================================================================
   Setup (run once from the Apps Script editor)
   ===================================================================== */

/**
 * Run once from the editor after pasting a new Code.gs (and again whenever COLUMNS changes), BEFORE deploying a new version.
 * Safe on a Sheet that already holds registrations: if the header row differs from COLUMNS, every row is carried over
 * BY HEADER NAME into the new order (older names such as Timestamp / Name / Phone are understood), columns that no longer
 * exist are dropped, and a new 'Email sent at' column is marked "before tracking" on rows already Paid / Verified so the
 * catch-up never re-mails them. A copy of the old tab ("Backup before migration ...") is made first. If the header
 * already matches, only the formats and the Status drop-down are re-applied. Runs under the script lock; logs counts only.
 */
function setupSheet() {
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
    log_('setup', 'unrecognised');
    throw new Error('setupSheet: cannot recognise the existing columns (no Email / Status header), so no rows were moved. Nothing was changed.');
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
// Cheap rejects first, so junk cannot make the script read the whole sheet and real payers are never shed because of it:
//   1. wrong types / formats are refused with no service call at all;
//   2. credentials that register_ cached (hash only, 6 h) are accepted with no sheet read;
//   3. an ID that is not in the cached set of known Registration IDs (one sheet read, kept 10 min, topped up by register_)
//      is 'not_found' with no sheet read: random junk IDs cost nothing, whatever the volume;
//   4. a known ID is checked against the sheet, but only while fewer than AUTH_FAIL_MAX_PER_REG_PER_HOUR wrong tokens were
//      tried for that one ID. The budget belongs to the ID, so a flood aimed at other IDs never touches a real payer.
//   If the ID set is too big for the cache ('*'), the old global guard applies instead: AUTH_FAIL_MAX_PER_MINUTE failures a minute.
function authed_(d) {
  var regId = str_(d.registrationId).trim().toUpperCase();
  var token = str_(d.token);
  if (!/^NH-[A-Z0-9]{6}$/.test(regId) || !/^[a-f0-9]{64}$/.test(token)) return { error: 'invalid' };
  var cache = CacheService.getScriptCache();
  var hash = sha256_(token);
  var cached = cache.get(credKey_(regId));
  if (cached !== null && safeEqual_(cached, hash)) return { regId: regId };

  var t = null, ids = cache.get(IDS_KEY);
  if (ids === null) {
    t = table_();
    ids = ' ';
    for (var k = 0; k < t.rows.length; k++) { var id = t.get(k, 'Registration ID'); if (id) ids += id + ' '; }
    if (ids.length > IDS_MAX_CHARS) ids = '*';
    cache.put(IDS_KEY, ids, IDS_CACHE_SECONDS);
  }
  var failKey = null, fails = 0;
  if (ids === '*') {
    failKey = 'af:' + Math.floor(Date.now() / 60000);
    fails = Number(cache.get(failKey)) || 0;
    if (fails >= CONFIG.AUTH_FAIL_MAX_PER_MINUTE) return { error: 'rate_limited' };
  } else {
    if (ids.indexOf(' ' + regId + ' ') < 0) return { error: 'not_found' };
    failKey = 'af:' + sha256_(regId);
    fails = Number(cache.get(failKey)) || 0;
    if (fails >= CONFIG.AUTH_FAIL_MAX_PER_REG_PER_HOUR) return { error: 'rate_limited' };
  }
  if (!t) t = table_();
  var i = t.find('Registration ID', regId);
  if (i < 0 || !safeEqual_(t.get(i, 'Token hash'), hash)) {
    cache.put(failKey, String(fails + 1), ids === '*' ? 120 : 3600);
    return { error: 'not_found' };
  }
  cache.put(credKey_(regId), hash, CRED_CACHE_SECONDS);
  return { regId: regId };
}
// register_ calls this (lock held) so a new Registration ID is known at once.
function addKnownId_(regId) {
  var cache = CacheService.getScriptCache();
  var ids = cache.get(IDS_KEY);
  if (ids === null || ids === '*' || ids.indexOf(' ' + regId + ' ') > -1) return;
  ids += regId + ' ';
  cache.put(IDS_KEY, ids.length > IDS_MAX_CHARS ? '*' : ids, IDS_CACHE_SECONDS);
}
function credKey_(regId) { return 'a:' + sha256_(regId); }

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
// gate_ records one hit on the global per-minute counter and only LOOKS at the per-mailbox hourly counter (the caller
// spends that with emailHit_ when the thing it protects really happens).
// Returns '' when allowed, 'global' or 'email' when over a limit, 'busy' when the lock is unavailable (fail closed).
// Apps Script cannot see the caller's IP, so limits are per mailbox and overall.
function gate_(scope, key, maxPerMinute, maxPerEmailHour, spend) {   // key null = global counter only; spend = take the mailbox hit now
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return 'busy';
  try {
    var cache = CacheService.getScriptCache();
    var t = Date.now();
    if (!slideOk_(cache, scope + ':g', 60000, maxPerMinute, t)) return 'global';
    if (key && spend) { if (!slideOk_(cache, scope + ':e:' + sha256_(key), 3600000, maxPerEmailHour, t)) return 'email'; }
    else if (key && emailOver_(scope, key, maxPerEmailHour)) return 'email';
    return '';
  } finally {
    lock.releaseLock();
  }
}
function emailOver_(scope, key, maxPerEmailHour) {
  return slideUsage_(CacheService.getScriptCache(), scope + ':e:' + sha256_(key), 3600000, Date.now()) + 1 > maxPerEmailHour;
}
// Spends one of this mailbox's hourly hits. Best effort: if the lock is busy the hit is skipped (the global cap still holds).
function emailHit_(scope, key) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return;
  try { slideAdd_(CacheService.getScriptCache(), scope + ':e:' + sha256_(key), 3600000, Date.now()); }
  finally { lock.releaseLock(); }
}

// Hands back one mailbox hit spent by gate_(..., spend) (the guess was right). Best effort, never below zero.
function emailRefund_(scope, key) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return;
  try {
    var cache = CacheService.getScriptCache();
    var curKey = scope + ':e:' + sha256_(key) + ':' + Math.floor(Date.now() / 3600000);
    var n = Number(cache.get(curKey)) || 0;
    if (n > 0) cache.put(curKey, String(n - 1), 7200);
  } finally { lock.releaseLock(); }
}

// Mailbox identity for limits and duplicate checks: lower case, "+tag" dropped from the part before the @,
// and for gmail.com / googlemail.com the dots too (Gmail ignores them). Everything else is left alone.
function normEmail_(email) {
  var e = String(email == null ? '' : email).trim().toLowerCase();
  var at = e.lastIndexOf('@');
  if (at < 1) return e;
  var local = e.slice(0, at), domain = e.slice(at + 1);
  var plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (domain === 'gmail.com' || domain === 'googlemail.com') { local = local.replace(/\./g, ''); domain = 'gmail.com'; }
  return local + '@' + domain;
}

// Approximate sliding window: the current fixed window plus the weighted tail of the previous one.
// This stops the burst a plain fixed window allows right on a window boundary (e.g. 5 at :59 + 5 at :00).
function slideUsage_(cache, base, windowMs, t) {
  var idx = Math.floor(t / windowMs);
  var cur = Number(cache.get(base + ':' + idx)) || 0;
  var prev = Number(cache.get(base + ':' + (idx - 1))) || 0;
  return prev * (1 - (t % windowMs) / windowMs) + cur;
}
// Records the hit and returns true when the request is within the limit.
function slideOk_(cache, base, windowMs, maxN, t) {
  if (slideUsage_(cache, base, windowMs, t) + 1 > maxN) return false;
  slideAdd_(cache, base, windowMs, t);
  return true;
}
function slideAdd_(cache, base, windowMs, t) {
  var curKey = base + ':' + Math.floor(t / windowMs);
  cache.put(curKey, String((Number(cache.get(curKey)) || 0) + 1), Math.ceil(windowMs / 1000) * 2);
}

function rzpKeys_() {
  var p = PropertiesService.getScriptProperties();
  return { id: p.getProperty('RZP_KEY_ID') || '', secret: p.getProperty('RZP_KEY_SECRET') || '' };
}
function hasRazorpay_() { var k = rzpKeys_(); return /^rzp_(test|live)_/.test(k.id) && k.secret.length >= 10; }

var rzpLastCode_ = 0;   // HTTP status of the latest rzp_ call (0 = none, or it threw)
// Razorpay answered 4xx (not 429): the order/resource is not there for these keys (deleted, or from another account / mode).
function rzpGone_() { return rzpLastCode_ >= 400 && rzpLastCode_ < 500 && rzpLastCode_ !== 429; }

function rzp_(method, path, payload) {
  rzpLastCode_ = 0;
  var k = rzpKeys_();
  var opts = {
    method: method,
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(k.id + ':' + k.secret) },
    muteHttpExceptions: true
  };
  if (payload) { opts.contentType = 'application/json'; opts.payload = JSON.stringify(payload); }
  var res = UrlFetchApp.fetch('https://api.razorpay.com' + path, opts);
  rzpLastCode_ = res.getResponseCode();
  if (res.getResponseCode() !== 200) { log_('razorpay', 'http_' + res.getResponseCode()); return null; }
  try { return JSON.parse(res.getContentText()); } catch (e) { return null; }
}

// Asks Razorpay for the payments on an order. null = the call failed (never assume "unpaid" from that).
// Otherwise { payment } is the captured payment for the full fee (or null when there is none); `gone: true` when
// Razorpay says (4xx) that the order does not exist for the current keys.
function fetchCaptured_(orderId) {
  var res = rzp_('get', '/v1/orders/' + encodeURIComponent(orderId) + '/payments');
  if (!res && rzpGone_()) return { payment: null, gone: true };   // 4xx: not an order of these keys, which is an answer, not an outage
  if (!res || !res.items) return null;
  var off = null;
  for (var k = 0; k < res.items.length; k++) {
    var p = res.items[k];
    if (!(p && p.status === 'captured' && p.order_id === orderId && /^pay_[A-Za-z0-9]+$/.test(String(p.id)))) continue;
    if (Number(p.amount) === CONFIG.FEE_INR * 100) return { payment: p };
    off = off || p;   // captured, but not for the fee: never makes a row Paid, only gets flagged (flagOffAmount_)
  }
  return { payment: null, off: off };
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

function choice_(v, list) { return typeof v === 'string' && list.indexOf(v) > -1 ? v : ''; }
// A request field as a string; anything that is not a string (number, array, object, null) becomes ''.
function str_(v) { return typeof v === 'string' ? v : ''; }
function inList_(v, list) { v = String(v).trim().toLowerCase(); return list.some(function (x) { return x.toLowerCase() === v; }); }
// The inverse of stamp_(): milliseconds since the epoch, or NaN if the cell is not in that format.
function stampMs_(s) {
  var m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(String(s).trim());
  return m ? Date.parse(m[1] + 'T' + m[2] + '+05:30') : NaN;
}
// 'Email sent at' counts as done unless it is a "sending <time>" mark older than EMAIL_SENDING_STALE_MINUTES:
// a run that died mid-send (or could not clear its mark) leaves one, and the hourly catch-up must then retry it.
var EMAIL_SENDING_STALE_MINUTES = 30;
function emailDone_(v) {
  v = String(v || '');
  if (!v) return false;
  if (v.indexOf('sending ') !== 0) return true;
  var t = Date.parse(v.slice(8).replace(' ', 'T') + '+05:30');   // stamp_() is Asia/Kolkata wall time
  return !(isFinite(t) && Date.now() - t > EMAIL_SENDING_STALE_MINUTES * 60 * 1000);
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
