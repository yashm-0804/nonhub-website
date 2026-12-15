/*
 * NON HUB — on-site registration (register.html).
 * Steps: 1 You → 2 College → 3 Track → 4 Payment (Razorpay or UPI + transaction ID).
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

  // Must match CHOICES.stage in apps-script/Code.gs (a test checks this).
  var STAGES = {
    Entrepreneur: ["Exploring ideas", "Have an idea", "Building a prototype", "Have users or revenue"],
    Engineer: ["Exploring roles", "Preparing for internships", "Preparing for placements", "Already working or interning"]
  };
  // Which step each field lives on (to jump to the first problem the server reports).
  var STEP_OF = { name: 1, email: 1, phone: 1, city: 1, college: 2, degree: 2, branch: 2, year: 2,
    track: 3, stage: 3, linkedin: 3, github: 3, heard: 3, terms: 3 };
  var MESSAGES = {
    already_registered: "This email is already registered. Check your status on the confirmation page.",
    full: "Sorry, registrations are full. Follow Nexus of Nerds for the next edition.",
    closed: "Registrations are closed right now.",
    rate_limited: "Too many attempts. Please wait a few minutes and try again.",
    busy: "We're busy right now. Please try again in a moment.",
    online_payment_unavailable: "Online payment isn't available right now. Please use UPI below.",
    payment_error: "We couldn't start the payment. Please try again.",
    not_verified: "We couldn't verify that payment. If money was deducted, don't pay again: contact us with your registration ID.",
    not_found: "Your session expired. Please submit your details again.",
    not_payable: "This registration can't be paid right now. Please contact us with your registration ID.",
    invalid_utr: "Enter the transaction ID (UTR) from your UPI receipt. It's usually 12 digits.",
    utr_used: "That transaction ID has already been used. Check the receipt and try again.",
    upi_unavailable: "UPI payment isn't available right now.",
    network: "We couldn't reach the server. Check your connection and try again.",
    not_connected: "Registration isn't connected yet. Please try again later.",
    invalid: "Some details need another look."
  };

  var form = document.getElementById("regForm");
  if (!form) return;
  var steps = Array.prototype.slice.call(document.querySelectorAll(".reg__step"));
  var dots = Array.prototype.slice.call(document.querySelectorAll("[data-step-dot]"));
  var alertBox = document.getElementById("regAlert");
  var submitBtn = document.getElementById("regSubmit");
  var current = 1;
  var session = null; // { registrationId, token, amount, razorpay, upi, name, email, phone, track }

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
  var RULES = {
    name: function (v) { return v.length >= 2 && /^[\p{L}][\p{L} .'-]*$/u.test(v) ? "" : "Enter your full name."; },
    email: function (v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? "" : "Enter a valid email, like name@college.edu."; },
    phone: function (v) { return /^[6-9]\d{9}$/.test(digits10(v)) ? "" : "Enter a 10-digit Indian mobile number."; },
    city: function (v) { return v.length !== 1 ? "" : "Enter your city, or leave it blank."; },
    college: function (v) { return v.length >= 2 ? "" : "Enter your college."; },
    degree: function (v) { return v ? "" : "Choose your degree."; },
    branch: function (v) { return v.length >= 2 ? "" : "Enter your branch or major."; },
    year: function (v) { return v ? "" : "Choose your year."; },
    track: function (v) { return v ? "" : "Choose a track."; },
    stage: function (v) { return v ? "" : "Choose where you are right now."; },
    linkedin: function (v) { return !v || /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/\S+$/i.test(v) ? "" : "Use your full LinkedIn link, starting with https://"; },
    github: function (v) { return !v || /^https:\/\/[^\s/$.?#][^\s]*$/i.test(v) ? "" : "Use a full link starting with https://"; },
    heard: function (v) { return v ? "" : "Tell us how you heard about NON HUB."; },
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
  function checkStep(n, focus) {
    var names = Object.keys(STEP_OF).filter(function (k) { return STEP_OF[k] === n; });
    var first = null;
    names.forEach(function (k) {
      var msg = RULES[k](val(k));
      showError(k, msg);
      if (msg && !first) first = k;
    });
    if (first && focus) focusField(first);
    return !first;
  }
  function focusField(name) {
    var el = field(name);
    if (el && el.length && el[0] && el[0].type === "radio") el = el[0];
    if (el && el.focus) el.focus();
  }

  /* ---------- steps ---------- */
  function go(n, quiet) {
    current = n;
    steps.forEach(function (s) { s.hidden = Number(s.getAttribute("data-step")) !== n; });
    form.hidden = n === 4;
    dots.forEach(function (d) {
      var k = Number(d.getAttribute("data-step-dot"));
      d.classList.toggle("is-done", k < n);
      d.classList.toggle("is-current", k === n);
      if (k === n) d.setAttribute("aria-current", "step"); else d.removeAttribute("aria-current");
    });
    hideAlert();
    if (quiet) return;
    var target = document.querySelector('.reg__step[data-step="' + n + '"]');
    var head = target && target.querySelector("legend, h2");
    if (head) { head.setAttribute("tabindex", "-1"); head.focus({ preventScroll: true }); }
    var card = document.querySelector(".reg__card");
    if (card && card.scrollIntoView && window.scrollY > card.offsetTop) card.scrollIntoView({ block: "start" });
  }
  Array.prototype.forEach.call(form.querySelectorAll("[data-next]"), function (b) {
    b.addEventListener("click", function () { if (checkStep(current, true)) go(current + 1); });
  });
  Array.prototype.forEach.call(form.querySelectorAll("[data-back]"), function (b) {
    b.addEventListener("click", function () { go(current - 1); });
  });

  /* ---------- live touches ---------- */
  function fillStages(keep) {
    var sel = field("stage");
    var track = val("track");
    while (sel.options.length) sel.remove(0);
    var opts = STAGES[track] || [];
    sel.add(new Option(opts.length ? "Choose…" : "Choose a track first", ""));
    opts.forEach(function (o) { sel.add(new Option(o, o)); });
    sel.disabled = !opts.length;
    if (keep && opts.indexOf(keep) > -1) sel.value = keep;
  }
  Array.prototype.forEach.call(form.elements.track, function (r) {
    r.addEventListener("change", function () { fillStages(""); showError("track", ""); });
  });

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
  var DRAFT_FIELDS = ["name", "email", "phone", "city", "college", "degree", "branch", "year", "track", "stage", "linkedin", "github", "heard"];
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
      if (typeof d[k] !== "string" || k === "stage") return;
      var el = field(k);
      if (!el) return;
      if (k === "track") { Array.prototype.forEach.call(el, function (r) { r.checked = r.value === d[k]; }); }
      else el.value = d[k];
    });
    fillStages(d.stage);
  }

  /* ---------- talking to the backend ---------- */
  function post(body) {
    if (!API) return Promise.reject(new Error("not_connected"));
    // text/plain keeps this a "simple" request: Apps Script can't answer a CORS preflight.
    return fetch(API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body) })
      .then(function (r) {
        if (!r.ok) throw new Error("network");
        return r.json();
      }, function () { throw new Error("network"); });
  }
  function showAlert(box, msg) { box.textContent = msg; box.hidden = false; }
  function hideAlert() { alertBox.hidden = true; alertBox.textContent = ""; }
  function busy(btn, on) { btn.disabled = on; btn.classList.toggle("is-busy", on); }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (submitBtn.disabled) return;
    for (var n = 1; n <= 3; n++) {
      if (!checkStep(n, false)) { go(n); checkStep(n, true); return; }
    }
    var body = { action: "register", website: field("website").value };
    Object.keys(RULES).forEach(function (k) { body[k] = val(k); });
    body.updates = val("updates");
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
        return;
      }
      var err = (res && res.error) || "invalid";
      if (err === "invalid" && res.fields) {
        var firstStep = 4;
        Object.keys(res.fields).forEach(function (k) {
          showError(k, res.fields[k]);
          if (STEP_OF[k] && STEP_OF[k] < firstStep) firstStep = STEP_OF[k];
        });
        if (firstStep < 4) { go(firstStep); checkStep(firstStep, true); }
      }
      showAlert(alertBox, MESSAGES[err] || MESSAGES.invalid);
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
    go(4, quiet);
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
        showAlert(payAlert, MESSAGES[x.message] || MESSAGES.payment_error);
      });
  });

  /* ---------- UPI ---------- */
  function setupUpi() {
    $("upiId").textContent = PAY.upiId;
    if (PAY.upiQr) { var q = $("upiQr"); q.src = PAY.upiQr; q.hidden = false; }
    var note = "NON HUB " + session.registrationId;
    var link = "upi://pay?pa=" + encodeURIComponent(PAY.upiId) + "&pn=" + encodeURIComponent(PAY.payeeName || "NON HUB") +
      "&am=" + encodeURIComponent(String(session.amount)) + "&cu=INR&tn=" + encodeURIComponent(note);
    var app = $("upiApp");
    app.href = link;
    // UPI app links only work on phones.
    app.hidden = !(window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches);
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
        var msg = MESSAGES[x.message] || MESSAGES.network;
        if (x.message === "invalid_utr" || x.message === "utr_used") { $("e-utr").textContent = msg; $("f-utr").focus(); }
        else showAlert(payAlert, msg);
      });
  });

  $("editDetails").addEventListener("click", function () { go(3); });

  /* ---------- start ---------- */
  if (!API) console.warn("[NON HUB] Set counterEndpoint in assets/js/config.js to connect the registration form.");
  loadDraft();
  try { session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null"); } catch (e) { session = null; }
  if (session && session.registrationId && session.token) showPayment(true);
  else { session = null; go(1, true); }
})();
