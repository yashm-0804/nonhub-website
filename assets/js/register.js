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

  var form = document.getElementById("regForm");
  if (!form) return;
  var alertBox = document.getElementById("regAlert");
  var submitBtn = document.getElementById("regSubmit");
  var session = null; // { registrationId, token, amount, razorpay, upi, name, email, phone, track }
  // Business logic lives in api.js (backend), rules.js (validation) and store.js (browser state); this file is the UI.
  var Api = window.NonHubApi, Rules = window.NonHubRules, Store = window.NonHubStore;
  // If a shared module failed to load, never show a form that nothing handles (a native submit would be useless,
  // and the person would lose what they typed): say so instead.
  if (!Api || !Rules || !Store) {
    if (alertBox) { alertBox.textContent = "Part of this page didn't load. Please refresh, or try again in a minute."; alertBox.hidden = false; }
    return;
  }
  // Reveal the form first: if anything below fails, the person still sees a form (never an empty card).
  // The "opens soon" check and a saved payment step hide it again once they're known.
  form.hidden = false;
  var RULES = Rules.RULES;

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
  // The fee this deploy shows (event.fee, e.g. "₹49"), as a number; null if it can't be read.
  function currentFee() {
    var m = String((((window.NON_HUB || {}).event || {}).fee) || "").replace(/,/g, "").match(/[0-9]+(?:\.[0-9]+)?/);
    var n = m ? Number(m[0]) : 0;
    return n > 0 ? n : null;
  }
  function setAmount(n) {
    session.amount = n;
    $("payAmount").textContent = rupees(n);
    $("payBtnAmount").textContent = rupees(n);
    $("upiAmount").textContent = rupees(n);
  }

  /* ---------- validation (rules live in rules.js; the server has the final word) ---------- */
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

  /* ---------- draft: a refresh doesn't lose what was typed (this tab only; storage is store.js) ---------- */
  var DRAFT_FIELDS = ["name", "email", "phone", "college", "degree", "year", "track", "expect"];
  function saveDraft() {
    var d = {};
    DRAFT_FIELDS.forEach(function (k) { d[k] = val(k); });
    Store.setDraft(d);
  }
  function loadDraft() {
    var d = Store.getDraft();
    if (!d) return;
    DRAFT_FIELDS.forEach(function (k) {
      if (typeof d[k] !== "string") return;
      var el = field(k);
      if (!el) return;
      if (k === "track") { Array.prototype.forEach.call(el, function (r) { r.checked = r.value === d[k]; }); }
      else el.value = d[k];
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
  function payMsg(code) { return Api.messageFor(code, "pay"); }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (submitBtn.disabled) return;
    if (!checkAll()) return;
    var body = { action: "register", website: field("website").value };
    var partner = Store.getPartner ? Store.getPartner() : "";
    if (partner) body.partner = partner;   // community tracking link, if the visitor came through one
    if (session && session.token) body.token = session.token; // after "Edit my details": proves this tab owns the pending row
    Object.keys(RULES).forEach(function (k) { body[k] = val(k); });
    busy(submitBtn, true);
    Api.post(body).then(function (res) {
      if (res && res.ok) {
        session = {
          registrationId: res.registrationId, token: res.token, amount: res.amount,
          razorpay: !!res.razorpay, upi: !!res.upi,
          name: body.name, email: body.email, phone: Rules.digits10(body.phone), track: body.track
        };
        Store.setSession(session);
        showPayment();
        return;
      }
      var err = (res && res.error) || "invalid";
      showAlert(alertBox, Api.messageFor(err) || Api.messageFor("invalid"));
      if (err === "already_registered") addLookupLink(alertBox);
      // Not reaching the server isn't a problem with the form: no focus jump for it.
      if (err !== "network" && err !== "not_connected") alertBox.focus();
      if (err === "invalid" && res.fields) {
        var first = Object.keys(RULES).filter(function (k) { return res.fields[k]; })[0];
        Object.keys(res.fields).forEach(function (k) { showError(k, res.fields[k]); });
        if (first) focusField(first);
      }
    }).catch(function () {
      showAlert(alertBox, Api.messageFor("network"));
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
    $("payTrack").textContent = ((window.NON_HUB || {}).event || {}).title || s.track;
    // A payment step saved in this tab before a price change still holds the old amount: show today's fee instead.
    // The server sets the real charge either way, and Pay corrects the figure to the order's exact amount.
    var fee = currentFee();
    if (fee && fee !== Number(s.amount)) { s.amount = fee; Store.setSession(s); }
    setAmount(s.amount);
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
    Store.clearRegistration();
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
    Promise.all([Api.post({ action: "order", registrationId: session.registrationId, token: session.token }), loadRazorpay()])
      .then(function (a) {
        var o = a[0];
        if (o && o.ok && o.paid) return finish("paid");
        if (!o || !o.ok) throw new Error((o && o.error) || "payment_error");
        if (Number(o.amount) > 0 && Number(o.amount) / 100 !== Number(session.amount)) { setAmount(Number(o.amount) / 100); Store.setSession(session); }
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
            Api.post({ action: "confirm", registrationId: session.registrationId, token: session.token,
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
        showAlert(payAlert, payMsg(x.message) || Api.messageFor("payment_error"));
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
    var utr = Rules.normaliseUtr($("f-utr").value);
    var err = Rules.isUtr(utr) ? "" : Api.messageFor("invalid_utr");
    $("e-utr").textContent = err;
    $("f-utr").setAttribute("aria-invalid", err ? "true" : "false");
    if (err) { $("f-utr").focus(); return; }
    busy(btn, true);
    payAlert.hidden = true;
    Api.post({ action: "utr", registrationId: session.registrationId, token: session.token, utr: utr })
      .then(function (res) {
        if (res && res.ok) return finish(res.status === "Paid" || res.status === "Verified" ? "paid" : "submitted");
        throw new Error((res && res.error) || "invalid");
      })
      .catch(function (x) {
        busy(btn, false);
        var msg = payMsg(x.message) || Api.messageFor("network");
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
  session = Store.getSession();
  if (session && session.registrationId && session.token) showPayment(true);
  else { session = null; showPanel(false, true); }
})();
