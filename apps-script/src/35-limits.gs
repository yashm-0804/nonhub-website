/* =====================================================================
   Concurrency + rate limits: script lock, rolling-window counters in the script cache
   ===================================================================== */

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

// Runs fn under the script lock, waiting at most 3 s; returns `busyValue` (fn is not run) when the lock is unavailable.
// For the short counter updates below. The long, sheet-writing sections use withLock_ (10 s, flushes the Sheet) instead.
function shortLock_(busyValue, fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return busyValue;
  try { return fn(); } finally { lock.releaseLock(); }
}

// '' = go ahead · 'limited' = over PAY_MAX_PER_REG_PER_HOUR · 'busy' = the lock could not be taken (nothing was counted)
function payThrottled_(regId) {
  return shortLock_('busy', function () {
    return slideOk_(CacheService.getScriptCache(), 'p:' + sha256_(regId), HOUR_MS, CONFIG.PAY_MAX_PER_REG_PER_HOUR, Date.now()) ? '' : 'limited';
  });
}

// Rolling-window counters in the script cache, updated under a lock.
// gate_ records one hit on the global per-minute counter and only LOOKS at the per-mailbox hourly counter (the caller
// spends that with emailHit_ when the thing it protects really happens).
// Returns '' when allowed, 'global' or 'email' when over a limit, 'busy' when the lock is unavailable (fail closed).
// Apps Script cannot see the caller's IP, so limits are per mailbox and overall.
function gate_(scope, key, maxPerMinute, maxPerEmailHour, spend) {   // key null = global counter only; spend = take the mailbox hit now
  return shortLock_('busy', function () {
    var cache = CacheService.getScriptCache();
    var t = Date.now();
    if (!slideOk_(cache, scope + ':g', 60000, maxPerMinute, t)) return 'global';
    if (key && spend) { if (!slideOk_(cache, scope + ':e:' + sha256_(key), HOUR_MS, maxPerEmailHour, t)) return 'email'; }
    else if (key && emailOver_(scope, key, maxPerEmailHour)) return 'email';
    return '';
  });
}
function emailOver_(scope, key, maxPerEmailHour) {
  return slideUsage_(CacheService.getScriptCache(), scope + ':e:' + sha256_(key), HOUR_MS, Date.now()) + 1 > maxPerEmailHour;
}
// Spends one of this mailbox's hourly hits. Best effort: if the lock is busy the hit is skipped (the global cap still holds).
function emailHit_(scope, key) {
  shortLock_(null, function () { slideAdd_(CacheService.getScriptCache(), scope + ':e:' + sha256_(key), HOUR_MS, Date.now()); });
}

// Hands back one mailbox hit spent by gate_(..., spend) (the guess was right). Best effort, never below zero.
function emailRefund_(scope, key) {
  shortLock_(null, function () {
    var cache = CacheService.getScriptCache();
    var curKey = scope + ':e:' + sha256_(key) + ':' + Math.floor(Date.now() / HOUR_MS);
    var n = Number(cache.get(curKey)) || 0;
    if (n > 0) cache.put(curKey, String(n - 1), 7200);
  });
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
