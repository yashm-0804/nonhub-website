/* =====================================================================
   Handlers: one per action. Each one parses and validates the request, checks access and rate limits, then calls a service
   (65-registration.gs, 66-payments.gs). They hold no business rules and never touch the Sheet.
   ===================================================================== */

// GET ?action=count (and the default for any other GET)
function getCount_() {
  return { ok: true, count: count_(), payments: { razorpay: hasRazorpay_(), upi: !!CONFIG.ENABLE_UPI }, version: VERSION };
}

// POST {action:"verify", email, last4}
function verify_(d) {
  if (!CONFIG.ENABLE_VERIFY) return fail_('verify', 'disabled', 'Lookup disabled');

  var email = d.email, last4 = d.last4;
  if (typeof email !== 'string' || typeof last4 !== 'string') return fail_('verify', 'invalid', 'Invalid input');
  email = email.trim().toLowerCase();
  last4 = last4.trim();
  if (!EMAIL_RE.test(email) || email.length > 254 || !/^\d{4}$/.test(last4)) {
    return fail_('verify', 'invalid', 'Invalid input');
  }

  // One budget per mailbox (case, +tag and gmail dots folded). A guess is spent BEFORE it is checked (inside the lock, so
  // concurrent requests cannot all slip under the limit) and handed back when it turns out right, so the owner's own
  // successful lookups never lock them out while guessing the 4 digits stays capped at 5 an hour.
  var key = normEmail_(email);
  var limited = gate_('v', key, CONFIG.VERIFY_MAX_PER_MINUTE, CONFIG.VERIFY_MAX_PER_EMAIL_PER_HOUR, true);
  if (limited === 'busy') return fail_('verify', 'busy', 'Busy');
  if (limited) return fail_('verify', 'rate_limited_' + limited, 'rate_limited');
  return lookupRegistration_(key, last4);
}

// POST {action:"register", …form fields, token?}
function register_(d) {
  if (!CONFIG.ENABLE_REGISTRATION) return fail_('register', 'closed');
  // Honeypot: a hidden field people never see. Bots fill it.
  if (d.website) return fail_('register', 'honeypot', 'invalid');

  var v = validate_(d);
  if (v.errors) return out_('register', 'invalid', { ok: false, error: 'invalid', fields: v.errors });
  var f = v.fields;

  // The global cap (60/min) counts every valid-looking request. The per-mailbox cap (5/h; the key folds case, +tag and
  // gmail dots) is checked and spent in createRegistration_, only when a row is really written for someone without its token.
  // Probing a person's address (duplicate, invalid) therefore cannot use up that person's budget.
  var key = normEmail_(f.email);
  var limited = gate_('r', null, CONFIG.REGISTER_MAX_PER_MINUTE);
  if (limited === 'busy') return fail_('register', 'busy');
  if (limited) return fail_('register', 'rate_limited_' + limited, 'rate_limited');

  var tokenIn = typeof d.token === 'string' && /^[a-f0-9]{64}$/.test(d.token) ? d.token : '';   // optional; anything else = absent
  return createRegistration_(f, key, tokenIn);
}

// POST {action:"order", registrationId, token}
function order_(d) {
  if (!hasRazorpay_()) return fail_('order', 'unavailable', 'online_payment_unavailable');
  var a = authed_(d);
  if (a.error) return fail_('order', a.error);
  var throttled = payThrottled_(a.regId);
  if (throttled === 'busy') return fail_('order', 'busy');
  if (throttled) return fail_('order', 'rate_limited');
  return createOrder_(a.regId);
}

// POST {action:"confirm", registrationId, token, orderId, paymentId, signature}
function confirm_(d) {
  if (!hasRazorpay_()) return fail_('confirm', 'unavailable', 'online_payment_unavailable');
  var a = authed_(d);
  if (a.error) return fail_('confirm', a.error);
  var orderId = str_(d.orderId), paymentId = str_(d.paymentId), sig = str_(d.signature);
  if (!/^order_[A-Za-z0-9]{6,40}$/.test(orderId) || !/^pay_[A-Za-z0-9]{6,40}$/.test(paymentId) || !/^[a-f0-9]{64}$/.test(sig)) {
    return fail_('confirm', 'invalid');
  }
  return confirmPayment_(a.regId, orderId, paymentId, sig);
}

// POST {action:"utr", registrationId, token, utr}
function utr_(d) {
  if (!CONFIG.ENABLE_UPI) return fail_('utr', 'disabled', 'upi_unavailable');
  var a = authed_(d);
  if (a.error) return fail_('utr', a.error);
  var utr = str_(d.utr).replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{10,25}$/.test(utr)) return fail_('utr', 'invalid', 'invalid_utr');
  var throttled = payThrottled_(a.regId);
  if (throttled === 'busy') return fail_('utr', 'busy');
  if (throttled) return fail_('utr', 'rate_limited');
  return submitUtr_(a.regId, utr);
}


// Server-side validation. Every field is checked here, whatever the browser did.
function validate_(d) {
  var errors = {}, f = {};
  // Every text field must really be a string: numbers, arrays, objects and null are 'invalid', never coerced.
  function str(k, max) {
    var v = d[k];
    return typeof v === 'string' ? unsafeStrip_(v.replace(/\s+/g, ' ')).trim().slice(0, max) : null;   // line breaks become spaces first, then other control characters go
  }

  f.name = str('name', 80);
  if (f.name === null || f.name.length < 2 || !/^[\p{L}][\p{L}\p{M} .'\u2019-]*$/u.test(f.name)) errors.name = 'Enter your full name.';

  f.email = str('email', 254);
  if (f.email !== null) f.email = f.email.toLowerCase();
  if (f.email !== null && /[^\x00-\x7F]/.test(f.email)) errors.email = 'Use an email address with plain English letters, digits and symbols only (no accented or other characters).';
  else if (f.email === null || !EMAIL_RE.test(f.email)) errors.email = 'Enter a valid email address.';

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

  // Optional free text ("What do you expect to be guided on by the mentor?"). Never required; anything that is not a
  // string is simply not recorded. Line breaks become spaces (a Sheet cell keeps one line) and it is cut to 500 characters.
  f.expect = str('expect', 500) || '';

  if (d.terms !== true) errors.terms = 'Please accept the terms to continue.';

  // Optional community-partner code from a tracking link. Never an error: an unknown shape is simply not recorded.
  var p = typeof d.partner === 'string' ? d.partner.trim().toLowerCase() : '';
  f.partner = PARTNER_RE.test(p) ? p : '';

  return Object.keys(errors).length ? { errors: errors } : { fields: f };
}
