/*
 * NON HUB — on-site registration (register.html).
 * One form (you, college, track), then the payment panel (Razorpay, or UPI QR + transaction ID).
 * The backend is the Apps Script web app in apps-script/Code.gs (config.js → counterEndpoint);
 * it re-checks every field, sets the price and verifies payments. This file only helps people
 * fill the form well and talks to that backend.
 */
(function () {
  "use strict";
  var C = window.NON_HUB || {};
  var PAY = C.payment || {};
  var API = C.counterEndpoint || "";
  var DRAFT_KEY = "nonhub_reg_draft";
  var SESSION_KEY = "nonhub_reg_session";

  var MESSAGES = {
    already_registered: "This email is already registered.",
    full: "Sorry, registrations are full. Follow Nexus of Nerds for the next edition.",
    closed: "Registrations are closed right now.",
    rate_limited: "Too many attempts. Please try again later.",
    busy: "We're busy right now and couldn't take your request. Nothing was saved. Please wait a minute and press Register again.",
    // The pay and UPI steps have no Register button to press, and nothing may be charged twice, so they say something else.
    busy_pay: "The server is busy. Nothing was charged twice \u2014 wait a minute and try again.",
    duplicate_email: "We already have a registration for this email. If that was you, check your status first.",
    email_ascii: "Use an email address with plain English letters, digits and symbols only (no accented or other characters).",
    online_payment_unavailable: "Online payment isn't available right now. Please use UPI below.",
    payment_error: "We couldn't start the payment. Please try again.",
    not_verified: "We couldn't verify that payment. If money was deducted, don't pay again: contact us with your registration ID.",
    not_found: "Your session expired. Please submit your details again.",
    not_payable: "This registration can't be paid right now. Please contact us with your registration ID.",
    invalid_utr: "Enter the transaction ID (UTR) from your UPI receipt. It's usually 12 digits.",
    upi_unavailable: "UPI payment isn't available right now.",
    network: "We couldn't reach the server. Check your connection and try again.",
    not_connected: "Registration isn't connected yet. Please try again later.",
    invalid: "Some details need another look."
  };

  var form = document.getElementById("regForm");
  if (!form) return;
  var alertBox = document.getElementById("regAlert");
  var submitBtn = document.getElementById("regSubmit");
  var session = null; // { registrationId, token, amount, razorpay, upi, name, email, phone, track }
  // Reveal the form first: if anything below fails, the person still sees a form (never an empty card).
  // The "opens soon" check and a saved payment step hide it again once they're known.
  form.hidden = false;

  function $(id) { return document.getElementById(id); }
  function field(name) { return form.elements[name]; }
  function val(name) {
    var el = field(name);
    if (!el) return "";
    if (el.type === "checkbox") return el.checked;
    if (el.length && el[0] && el[0].type === "radio") {
      for (var i = 0; i < el.length; i++) if (el[i].checked) return el[i].value;
      return "";
    }
    return String(el.value || "").trim();
  }
  function rupees(n) { return "₹" + Number(n).toLocaleString("en-IN"); }

  /* ---------- validation (mirrors the server; the server has the final word) ---------- */
  function digits10(v) {
    var d = String(v).replace(/\D/g, "");
    if (d.length === 12 && d.indexOf("91") === 0) d = d.slice(2);
    if (d.length === 11 && d.charAt(0) === "0") d = d.slice(1);
    return d;
  }
  // In form order: the first problem gets focus.
  // Unicode property escapes need a modern browser; older ones would fail to parse the whole file.
  // Built in try/catch so they fall back to a looser letters check (the server has the final word).
  var NAME_RE;
  try { NAME_RE = new RegExp("^[\\p{L}][\\p{L}\\p{M} .'\\u2019-]*$", "u"); }
  catch (e) { NAME_RE = /^[^\d!-&(-,\/:-@\[-`{-~]+$/; }
  var RULES = {
    name: function (v) { return v.length >= 2 && NAME_RE.test(v) ? "" : "Enter your full name."; },
    // One line on purpose (tests/form-contract compares it with the server). ASCII only: MailApp can refuse other characters.
    email: function (v) { return /^(?=[\x00-\x7F]*$)[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(v) ? "" : (/[^\x00-\x7F]/.test(v) ? MESSAGES.email_ascii : "Enter a valid email, like name@college.edu."); },
    phone: function (v) { return /^[6-9]\d{9}$/.test(digits10(v)) ? "" : "Enter a 10-digit Indian mobile number."; },
    college: function (v) { return v.length >= 2 ? "" : "Enter your college."; },
    degree: function (v) { return v ? "" : "Choose your degree."; },
    year: function (v) { return v ? "" : "Choose your year."; },
    track: function (v) { return v ? "" : "Choose a track."; },
    terms: function (v) { return v === true ? "" : "Please accept the terms to continue."; }
  };
  function showError(name, msg) {
    var err = $("e-" + name);
    var el = field(name);
    var inputs = el && el.length && el[0] && el[0].type === "radio" ? Array.prototype.slice.call(el) : [el];
    inputs.forEach(function (i) { if (i && i.setAttribute) i.setAttribute("aria-invalid", msg ? "true" : "false"); });
    if (err) err.textContent = msg || "";
    var box = err && err.closest ? err.closest(".field") : null;
    if (box) box.classList.toggle("is-invalid", !!msg);
  }
  function checkAll() {
    var first = null;
    Object.keys(RULES).forEach(function (k) {
      var msg = RULES[k](val(k));
      showError(k, msg);
      if (msg && !first) first = k;
    });
    if (first) focusField(first);
    return !first;
  }
  function focusField(name) {
    var el = field(name);
    if (el && el.length && el[0] && el[0].type === "radio") el = el[0];
    if (el && el.focus) el.focus();
  }

  /* ---------- form ↔ payment panel ---------- */
  function showPanel(pay, quiet) {
    form.hidden = pay;
    $("payStep").hidden = !pay;
    hideAlert();
    if (quiet) return;
    var head = pay ? $("payStep").querySelector("h2") : null;
    if (head) { head.setAttribute("tabindex", "-1"); head.focus({ preventScroll: true }); }
    var card = document.querySelector(".reg__card");
    if (card && card.scrollIntoView && window.scrollY > card.offsetTop) card.scrollIntoView({ block: "start" });
  }

  // Clear a field's error as soon as it becomes valid; show it when leaving a filled field.
  Object.keys(RULES).forEach(function (k) {
    var el = field(k);
    var list = el && el.length && el[0] && el[0].type === "radio" ? Array.prototype.slice.call(el) : [el];
    list.forEach(function (i) {
      if (!i || !i.addEventListener) return;
      i.addEventListener("input", function () { if (!RULES[k](val(k))) showError(k, ""); saveDraft(); });
      i.addEventListener("change", function () { if (!RULES[k](val(k))) showError(k, ""); saveDraft(); });
      i.addEventListener("blur", function () { var v = val(k); if (v !== "" && v !== false) showError(k, RULES[k](v)); });
    });
  });

  /* ---------- draft: a refresh doesn't lose what was typed (this tab only) ---------- */
  var DRAFT_FIELDS = ["name", "email", "phone", "college", "degree", "year", "track"];
  function saveDraft() {
    try {
      var d = {};
      DRAFT_FIELDS.forEach(function (k) { d[k] = val(k); });
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    } catch (e) {}
  }
  function loadDraft() {
    var d;
    try { d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null"); } catch (e) { d = null; }
    if (!d) return;
    DRAFT_FIELDS.forEach(function (k) {
      if (typeof d[k] !== "string") return;
      var el = field(k);
      if (!el) return;
      if (k === "track") { Array.prototype.forEach.call(el, function (r) { r.checked = r.value === d[k]; }); }
      else el.value = d[k];
    });
  }

  /* ---------- talking to the backend ---------- */
  // 20 s timeout, and one automatic retry after a short pause when the server says "busy"
  // (it did nothing, so repeating is safe). Network errors are not retried: the person decides.
  function post(body, attempt) {
    if (!API) return Promise.reject(new Error("not_connected"));
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    // The timer runs until the body has been read too, so a stalled body can't leave a button disabled.
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 20000) : null;
    // text/plain keeps this a "simple" request: Apps Script can't answer a CORS preflight.
    var opts = { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body) };
    if (ctl) opts.signal = ctl.signal;
    return fetch(API, opts)
      .then(function (r) {
        if (!r.ok) throw new Error("network");
        return r.json();
      })
      .then(function (d) { clearTimeout(timer); return d; },
        function () { clearTimeout(timer); throw new Error("network"); })
      .then(function (d) {
        if (d && d.error === "busy" && !attempt) {
          return new Promise(function (res) { setTimeout(res, 1200 + Math.random() * 800); }).then(function () { return post(body, 1); });
        }
        return d;
      });
  }
  function showAlert(box, msg) { box.textContent = msg; box.hidden = false; }
  // Dead-end fix: the alert gets keyboard focus (screen readers read it) and a way forward.
  function addLookupLink(box) {
    var a = document.createElement("a");
    a.href = "registered.html#lookup";
    a.textContent = "Check your registration status";
    box.appendChild(document.createTextNode(" "));
    box.appendChild(a);
  }
  function hideAlert() { alertBox.hidden = true; alertBox.textContent = ""; }
  // While a request is in flight the button is disabled, announced as busy, and shows its "Sending…" label (see .btn__sending in the CSS).
  function busy(btn, on) {
    btn.disabled = on;
    btn.classList.toggle("is-busy", on);
    btn.setAttribute("aria-busy", on ? "true" : "false");
  }
  // Pay and UPI steps: "busy" must not tell the person to press Register again.
  function payMsg(code) { return MESSAGES[code === "busy" ? "busy_pay" : code]; }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (submitBtn.disabled) return;
    if (!checkAll()) return;
    var body = { action: "register", website: field("website").value };
    if (session && session.token) body.token = session.token; // after "Edit my details": proves this tab owns the pending row
    Object.keys(RULES).forEach(function (k) { body[k] = val(k); });
    busy(submitBtn, true);
    post(body).then(function (res) {
      if (res && res.ok) {
        session = {
          registrationId: res.registrationId, token: res.token, amount: res.amount,
          razorpay: !!res.razorpay, upi: !!res.upi,
          name: body.name, email: body.email, phone: digits10(body.phone), track: body.track
        };
        try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (x) {}
        showPayment();
        // A separate row for an email we already know: it may be this person's own earlier attempt, so say so.
        if (res.sameEmail) { showAlert(payAlert, MESSAGES.duplicate_email); addLookupLink(payAlert); }
        return;
      }
      var err = (res && res.error) || "invalid";
      showAlert(alertBox, MESSAGES[err] || MESSAGES.invalid);
      if (err === "already_registered") addLookupLink(alertBox);
      alertBox.focus();
      if (err === "invalid" && res.fields) {
        var first = Object.keys(RULES).filter(function (k) { return res.fields[k]; })[0];
        Object.keys(res.fields).forEach(function (k) { showError(k, res.fields[k]); });
        if (first) focusField(first);
      }
    }).catch(function (x) {
      showAlert(alertBox, MESSAGES[x.message] || MESSAGES.network);
    }).then(function () { busy(submitBtn, false); });
  });

  /* ---------- payment ---------- */
  var payBtn = $("payBtn");
  var payAlert = document.createElement("p");
  payAlert.className = "reg__alert";
  payAlert.setAttribute("role", "alert");
  payAlert.hidden = true;
  $("payStep").insertBefore(payAlert, $("payOnline"));

  function showPayment(quiet) {
    var s = session;
    $("payRef").textContent = s.registrationId;
    $("payName").textContent = s.name;
    $("payTrack").textContent = s.track;
    $("payAmount").textContent = rupees(s.amount);
    $("payBtnAmount").textContent = rupees(s.amount);
    $("upiAmount").textContent = rupees(s.amount);
    $("payOnline").hidden = !s.razorpay;
    var upiReady = s.upi && !!PAY.upiId;
    $("payUpi").hidden = !upiReady;
    $("payNone").hidden = s.razorpay || upiReady;
    if (s.razorpay && upiReady) $("upiHeading").textContent = "Or pay by UPI and send us the transaction ID";
    if (upiReady) setupUpi();
    payAlert.hidden = true;
    showPanel(true, quiet);
  }

  function finish(status) {
    try { sessionStorage.removeItem(DRAFT_KEY); sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
    location.href = "registered.html?ref=" + encodeURIComponent(session.registrationId) + "&s=" + status;
  }

  function loadRazorpay() {
    return new Promise(function (resolve, reject) {
      if (window.Razorpay) return resolve();
      var sc = document.createElement("script");
      sc.src = "https://checkout.razorpay.com/v1/checkout.js";
      sc.onload = resolve;
      sc.onerror = function () { reject(new Error("payment_error")); };
      document.head.appendChild(sc);
    });
  }

  payBtn.addEventListener("click", function () {
    if (payBtn.disabled || !session) return;
    payAlert.hidden = true;
    busy(payBtn, true);
    Promise.all([post({ action: "order", registrationId: session.registrationId, token: session.token }), loadRazorpay()])
      .then(function (a) {
        var o = a[0];
        if (o && o.ok && o.paid) return finish("paid");
        if (!o || !o.ok) throw new Error((o && o.error) || "payment_error");
        var rz = new window.Razorpay({
          key: o.keyId,
          amount: o.amount,
          currency: o.currency,
          order_id: o.orderId,
          name: "NON HUB",
          description: "NON HUB mentorship day · " + session.registrationId,
          prefill: { name: session.name, email: session.email, contact: "+91" + session.phone },
          notes: { registration_id: session.registrationId },
          theme: { color: "#E7FC47" },
          modal: {
            ondismiss: function () { busy(payBtn, false); showAlert(payAlert, "Payment cancelled. You haven't been charged. Press Pay to try again."); }
          },
          handler: function (r) {
            showAlert(payAlert, "Verifying your payment. Please keep this page open.");
            post({ action: "confirm", registrationId: session.registrationId, token: session.token,
              orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature })
              .then(function (v) {
                // Razorpay has the payment but has not captured it yet: not an error. reconcilePayments finishes it and the e-mail follows.
                if (v && v.ok && v.code === "pending_capture") return finish("processing");
                if (v && v.ok) return finish("paid");
                throw new Error((v && v.error) || "not_verified");
              })
              .catch(function () {
                busy(payBtn, false);
                showAlert(payAlert, "We couldn't confirm the payment yet. If money was deducted, don't pay again: we check every payment automatically, or contact us with payment ID " + r.razorpay_payment_id + ".");
              });
          }
        });
        rz.on("payment.failed", function (r) {
          busy(payBtn, false);
          showAlert(payAlert, "Payment failed: " + ((r && r.error && r.error.description) || "please try again."));
        });
        rz.open();
      })
      .catch(function (x) {
        busy(payBtn, false);
        showAlert(payAlert, payMsg(x.message) || MESSAGES.payment_error);
      });
  });

  /* ---------- UPI ---------- */
  function setupUpi() {
    $("upiId").textContent = PAY.upiId;
    var note = "NON HUB " + session.registrationId;
    var link = "upi://pay?pa=" + encodeURIComponent(PAY.upiId) + "&pn=" + encodeURIComponent(PAY.payeeName || "NON HUB") +
      "&am=" + Number(session.amount).toFixed(2) + "&cu=INR&tn=" + encodeURIComponent(note);
    showQr(link);
    var app = $("upiApp");
    app.href = link;
    // UPI app links only work on phones.
    app.hidden = !(window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches);
  }
  // A QR made for this registration: the amount and the note with the registration ID are filled in,
  // so the payment is easy to match. A fixed image in config (payment.upiQr) is used instead if set.
  function showQr(link) {
    var box = $("upiQrBox"), code = $("upiQrCode"), img = $("upiQr");
    while (code.firstChild) code.removeChild(code.firstChild);
    img.hidden = true;
    if (PAY.upiQr) {
      img.src = PAY.upiQr;
      img.hidden = false;
    } else if (window.NonHubQR) {
      try {
        code.appendChild(window.NonHubQR.svg(link, { border: 2, label: "UPI QR code: pay " + rupees(session.amount) + " to " + (PAY.payeeName || PAY.upiId) }));
      } catch (e) { box.hidden = true; return; }
    } else { box.hidden = true; return; }
    box.hidden = false;
  }
  $("upiCopy").addEventListener("click", function () {
    var b = this;
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(PAY.upiId || "").then(function () {
      b.textContent = "Copied";
      setTimeout(function () { b.textContent = "Copy"; }, 1500);
    }, function () {});
  });
  $("utrForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var btn = $("utrBtn");
    if (btn.disabled || !session) return;
    var utr = $("f-utr").value.replace(/\s+/g, "").toUpperCase();
    var err = /^[A-Z0-9]{10,25}$/.test(utr) ? "" : MESSAGES.invalid_utr;
    $("e-utr").textContent = err;
    $("f-utr").setAttribute("aria-invalid", err ? "true" : "false");
    if (err) { $("f-utr").focus(); return; }
    busy(btn, true);
    payAlert.hidden = true;
    post({ action: "utr", registrationId: session.registrationId, token: session.token, utr: utr })
      .then(function (res) {
        if (res && res.ok) return finish(res.status === "Paid" || res.status === "Verified" ? "paid" : "submitted");
        throw new Error((res && res.error) || "invalid");
      })
      .catch(function (x) {
        busy(btn, false);
        var msg = payMsg(x.message) || MESSAGES.network;
        if (x.message === "invalid_utr") { $("e-utr").textContent = msg; $("f-utr").focus(); }
        else showAlert(payAlert, msg);
      });
  });

  $("editDetails").addEventListener("click", function () { showPanel(false); focusField("name"); });

  /* ---------- sales switched off? ---------- */
  // main.js fetches the live count and announces it. If the backend says no payment method is on
  // (Razorpay off, and UPI off or no UPI ID configured), show a notice instead of the form.
  // No "payments" field, or a failed request: leave the form exactly as it is.
  document.addEventListener("nonhub:count", function (ev) {
    var p = ev && ev.detail && ev.detail.payments;
    if (!p || typeof p !== "object") return;
    var closed = !p.razorpay && !(p.upi && PAY.upiId);
    $("regClosed").hidden = !closed;
    if (closed) { form.hidden = true; $("payStep").hidden = true; }
    else if (!session) form.hidden = false;
  });

  /* ---------- start ---------- */
  if (!API) console.warn("[NON HUB] Set counterEndpoint in assets/js/config.js to connect the registration form.");
  loadDraft();
  try { session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null"); } catch (e) { session = null; }
  if (session && session.registrationId && session.token) showPayment(true);
  else { session = null; showPanel(false, true); }
})();
