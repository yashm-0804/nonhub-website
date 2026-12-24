/* =====================================================================
   Razorpay client
   ===================================================================== */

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
// Otherwise { payment } is the captured payment for the full fee (or null when there is none), `off` a captured payment for
// another amount, and `authorized` a payment for the full fee that Razorpay holds but has not captured. A 4xx (the order does not
// exist for the current keys) is an answer, not an outage: { payment: null }.
function fetchCaptured_(orderId) {
  var res = rzp_('get', '/v1/orders/' + encodeURIComponent(orderId) + '/payments');
  if (!res && rzpGone_()) return { payment: null };   // 4xx: not an order of these keys, which is an answer, not an outage
  if (!res || !res.items) return null;
  var off = null, authorized = null;
  for (var k = 0; k < res.items.length; k++) {
    var p = res.items[k];
    if (p && p.status === 'authorized' && p.order_id === orderId && /^pay_[A-Za-z0-9]+$/.test(String(p.id)) && Number(p.amount) === CONFIG.FEE_INR * 100) { authorized = authorized || p; continue; }
    if (!(p && p.status === 'captured' && p.order_id === orderId && /^pay_[A-Za-z0-9]+$/.test(String(p.id)))) continue;
    if (Number(p.amount) === CONFIG.FEE_INR * 100) return { payment: p };
    off = off || p;   // captured, but not for the fee: never makes a row Paid, only gets flagged (flagOffAmount_)
  }
  return { payment: null, off: off, authorized: authorized };
}

// The order Razorpay returned was made for this registration (whatever its amount).
function orderIsMine_(o, regId) {
  return !!o && (o.receipt === regId || (!!o.notes && o.notes.registration_id === regId));
}

// The order Razorpay returned really is this registration's order for the full fee.
function orderMatches_(o, regId) {
  return orderIsMine_(o, regId) && Number(o.amount) === CONFIG.FEE_INR * 100;
}

// Has any money moved on this order: a payment Razorpay holds ('authorized') or has taken ('captured')?
// true / false, or null when Razorpay could not be asked (then nothing may be assumed).
function orderHoldsMoney_(orderId) {
  var res = rzp_('get', '/v1/orders/' + encodeURIComponent(orderId) + '/payments');
  if (!res || !res.items) return null;
  for (var k = 0; k < res.items.length; k++) {
    var p = res.items[k];
    if (p && (p.status === 'authorized' || p.status === 'captured')) return true;
  }
  return false;
}
