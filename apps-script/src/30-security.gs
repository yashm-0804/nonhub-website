/* =====================================================================
   Security: hashes, tokens, constant-time compare, credential check (authed_)
   ===================================================================== */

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
    if (fails >= CONFIG.AUTH_FAIL_MAX_PER_MINUTE) { log_('auth', 'token_locked'); return { error: 'rate_limited' }; }
  } else {
    if (ids.indexOf(' ' + regId + ' ') < 0) return { error: 'not_found' };
    failKey = 'af:' + sha256_(regId);
    fails = Number(cache.get(failKey)) || 0;
    if (fails >= CONFIG.AUTH_FAIL_MAX_PER_REG_PER_HOUR) { log_('auth', 'token_locked'); return { error: 'rate_limited' }; }
  }
  if (!t) t = table_();
  var i = t.find('Registration ID', regId);
  if (i < 0 || !safeEqual_(t.get(i, 'Token hash'), hash)) {
    cache.put(failKey, String(fails + 1), ids === '*' ? 120 : 3600);
    log_('auth', 'token_failed');   // a real ID with the wrong token: never a normal visitor (their browser holds the token)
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
