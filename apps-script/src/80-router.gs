/* =====================================================================
   HTTP entry points + routing. The only place that knows the URL / action names, and the only place that catches an
   unexpected error for a web request: it logs the outcome and answers the friendly { ok:false, error:'server_error' }.
   ===================================================================== */

// action -> handler. Every POST body is a JSON object; a GET carries its action in the query string.
var ROUTES_ = {
  GET: { count: getCount_ },
  POST: { register: register_, order: order_, confirm: confirm_, utr: utr_, verify: verify_ }
};

function route_(method, action) {
  var table = ROUTES_[method];
  return typeof action === 'string' && Object.prototype.hasOwnProperty.call(table, action) ? table[action] : null;
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.action === 'verify') { log_('get', 'verify_refused'); return json_({ ok: false, error: 'invalid' }); }   // lookups are POST only
    return json_(route_('GET', 'count')());   // the counter is the answer to every other GET, whatever its action
  } catch (err) {
    return json_(serverError_('get'));
  }
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents;
    if (!raw || raw.length > CONFIG.MAX_BODY_BYTES) return json_({ ok: false, error: 'invalid' });
    var d;
    try { d = JSON.parse(raw); } catch (x) { return json_({ ok: false, error: 'invalid' }); }
    if (!d || typeof d !== 'object') return json_({ ok: false, error: 'invalid' });
    var handler = route_('POST', d.action);
    if (!handler) return json_({ ok: false, error: 'invalid' });
    return json_(handler(d));
  } catch (err) {
    return json_(serverError_('post'));
  }
}
