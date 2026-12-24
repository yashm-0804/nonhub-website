/* =====================================================================
   Services (1/2): the counter, the registration lookup, creating / editing a registration.
   Each service gets already-validated input and returns the response body (logging its outcome through out_ / fail_).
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

// `key` = normEmail_ of the address, whose lookup budget the handler has already spent (a right answer hands it back).
function lookupRegistration_(key, last4) {
  var data = rows_();
  var e = col_(data.headers, CONFIG.EMAIL_HEADER);
  var ph = col_(data.headers, CONFIG.PHONE_HEADER, e);
  if (e < 0 || ph < 0) { emailRefund_('v', key); return fail_('verify', 'misconfigured', 'Lookup unavailable'); }
  var n = CONFIG.NAME_HEADER ? col_(data.headers, CONFIG.NAME_HEADER, e) : -1;
  var s = CONFIG.STATUS_HEADER ? col_(data.headers, CONFIG.STATUS_HEADER) : -1;

  // One mailbox can hold several rows (register makes a separate row when an unpaid one is already on file). Among the rows whose
  // last 4 digits match, the best status wins: Paid / Verified > Payment submitted > Pending payment > anything else; newest breaks ties.
  var phoneFormatIssue = false, best = null, bestRank = -1;
  for (var i = data.rows.length - 1; i >= 0; i--) {
    var r = data.rows[i];
    if (normEmail_(r[e]) !== key) continue;
    var rawPhone = String(r[ph]);
    // A phone the Sheet stores/shows as a number appears in scientific notation ("9.12346E+09");
    // its digits are rounded, so matching on them would both lock out the owner and let an
    // attacker match the mangled value. Fail closed and flag it. Fix: format the column as Plain text.
    if (/[eE]/.test(rawPhone)) { phoneFormatIssue = true; continue; }
    var digits = rawPhone.replace(/\D/g, '');
    if (digits.length < 4 || digits.slice(-4) !== last4) continue;
    var rank = statusRank_(s >= 0 ? r[s] : '');
    if (rank > bestRank) { best = r; bestRank = rank; }
  }
  if (best) {
    var first = n >= 0 ? String(best[n]).trim().split(/\s+/)[0] : '';
    emailRefund_('v', key);   // a right answer is not a guess
    return out_('verify', 'found', {
      ok: true,
      registered: true,
      firstName: unsafeStrip_(first).slice(0, 40),
      status: s >= 0 ? String(best[s]).trim().slice(0, 40) : ''
    });
  }
  // Unknown email and wrong digits get the same answer. phoneFormatIssue is logged (not told to the caller).
  return out_('verify', phoneFormatIssue ? 'phone_misformatted' : 'not_found', { ok: true, registered: false });
}

// `f` = the validated fields, `key` = normEmail_(f.email), `tokenIn` = the owner's optional token ('' when absent).
function createRegistration_(f, key, tokenIn) {
  var wrote = false;

  var res = withLock_(function () {
    var t = table_();
    var held = 0, open = [];
    for (var i = 0; i < t.rows.length; i++) {
      var st = t.get(i, 'Status');
      if (inList_(st, CONFIG.HOLD_STATUSES)) held++;
      if (normEmail_(t.get(i, 'Email')) !== key) continue;
      var cs = canonStatus_(st);
      if (cs === 'Paid' || cs === 'Verified') return fail_('register', 'duplicate', 'already_registered');
      // An unfinished earlier attempt (Pending payment) or an unverified UTR (Payment submitted). Rows with no Registration ID
      // (migrated from an older layout) cannot be edited, referred to or matched by a token: they are ignored here.
      if ((cs === 'Pending payment' || cs === 'Payment submitted') && t.get(i, 'Registration ID')) open.push(i);
    }
    if (CONFIG.SEAT_LIMIT > 0 && held >= CONFIG.SEAT_LIMIT) return fail_('register', 'full');

    // Nobody proves they own an email address, so a row that does not belong to the caller is NEVER changed or blocked on.
    // The caller's own token (the one register returned) edits its 'Pending payment' row in place; the same token on a
    // 'Payment submitted' row is the same person asking again: already_registered. Anyone else gets a NEW row, flagged for the owner.
    var ownRow = -1;
    if (tokenIn) {
      var hash = sha256_(tokenIn);
      for (var p = 0; p < open.length; p++) {
        if (!safeEqual_(t.get(open[p], 'Token hash'), hash)) continue;
        if (canonStatus_(t.get(open[p], 'Status')) === 'Payment submitted') return fail_('register', 'duplicate_submitted', 'already_registered');
        ownRow = open[p];
        break;
      }
    }

    // The per-mailbox hourly budget is only spent, and so only checked, when a row is really written for someone without
    // the token. The owner editing their own row is free. (Over the budget: rate_limited, whatever else is on file.)
    if (ownRow < 0 && emailOver_('r', key, CONFIG.REGISTER_MAX_PER_EMAIL_PER_HOUR)) {
      return fail_('register', 'rate_limited_email', 'rate_limited');
    }
    var token = newToken_();
    var values = {
      'Full name': f.name, 'Email': f.email, 'WhatsApp phone': f.phone,
      'College': f.college, 'Degree': f.degree, 'Year of study': f.year, 'Track': f.track,
      'Expects guidance on': f.expect || '',
      'Agreed to terms': 'Yes',
      'Amount (INR)': String(CONFIG.FEE_INR), 'Token hash': sha256_(token)
    };
    // Partner attribution: recorded on a new row; an edit only fills it in if the row has none yet (never overwritten).
    if (f.partner && (ownRow < 0 || !t.get(ownRow, 'Partner'))) values['Partner'] = f.partner;
    var regId;
    if (ownRow >= 0) {
      // Never touches 'Razorpay order ID': one registration keeps one Razorpay order for its whole life.
      regId = t.get(ownRow, 'Registration ID');
      values['Created at'] = stamp_();   // doubles as "last activity" (reconcile's age limit)
      t.update(ownRow, values);
    } else {
      regId = newRegId_(t);
      values['Status'] = 'Pending payment';
      values['Registration ID'] = regId;
      values['Created at'] = stamp_();
      if (open.length) {
        var ids = open.slice(0, 3).map(function (k) { return t.get(k, 'Registration ID'); });
        values['Notes'] = 'Same email as ' + ids.join(', ') + ' — check before verifying';
        log_('register', 'same_email_row');
      }
      t.append(values);
    }
    CacheService.getScriptCache().put(credKey_(regId), sha256_(token), CRED_CACHE_SECONDS);   // keeps authed_ in step with the rotated token
    addKnownId_(regId);
    wrote = ownRow < 0;   // a brand-new row; the owner editing their own row is free
    var body = {
      ok: true,
      registrationId: regId,
      token: token,
      amount: CONFIG.FEE_INR,
      razorpay: hasRazorpay_(),
      upi: !!CONFIG.ENABLE_UPI
    };
    // No "same email" signal in the reply: it would tell anyone whether an email has an unpaid registration
    // (r5 review CR-1). The pay step shows a generic "registered before? check your status" hint to everyone.
    return out_('register', ownRow < 0 ? 'created' : 'updated', body);
  });
  if (wrote) emailHit_('r', key);
  return res;
}
