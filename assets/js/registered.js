/* NON HUB — confirmation page: calendar link, WhatsApp share, registration lookup. */
(function () {
  var C = window.NON_HUB || {}, EV = C.event || {};
  var home = location.origin + location.pathname.replace(/registered\.html$/, "");

  // Add to Google Calendar
  function gcal(iso) { return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); }
  var cal = document.getElementById("calBtn");
  if (EV.startISO) {
    var p = new URLSearchParams({
      action: "TEMPLATE",
      text: (EV.name || "NON HUB") + " — Nexus of Nerds mentorship",
      dates: gcal(EV.startISO) + "/" + gcal(EV.endISO || EV.startISO),
      details: "Online mentorship programme by Nexus of Nerds. The joining link comes by email. Bring your questions for the Masters. " + home,
      location: EV.city || "Online"
    });
    cal.href = "https://calendar.google.com/calendar/render?" + p.toString();
  }

  // WhatsApp share
  var msg = "I just registered for NON HUB by Nexus of Nerds, a mentorship programme where college students learn from founders and industry Masters. Join me: " + home;
  document.getElementById("shareBtn").href = "https://wa.me/?text=" + encodeURIComponent(msg);

  // Calendar and share buttons ship hidden. They appear for the "paid" arrival (the URL can be typed by anyone, so this is
  // NOT proof of a place: the buttons are harmless, they hold no personal data) and after a lookup that reports a paid
  // status (that one is checked by the server). They never appear for "submitted" or "processing".
  function showActions() {
    if (cal && EV.startISO) cal.hidden = false;
    var sb = document.getElementById("shareBtn");
    if (sb) sb.hidden = false;
  }

  // Arriving from the registration form: show the registration ID and what happens next.
  // Only the ID and a status word come through the URL, never personal details. Anyone can type
  // those into a URL, so the page only says "you're in" for a well-formed ID AND a known status,
  // and it words "submitted" as "received": the real status is whatever the lookup says.
  var q = new URLSearchParams(location.search || "");
  var ref = String(q.get("ref") || "").toUpperCase(), st = q.get("s");
  var validRef = /^NH-[A-Z0-9]{6}$/.test(ref);
  var known = validRef && (st === "paid" || st === "submitted" || st === "processing");
  function setText(id, text) { var el = document.getElementById(id); if (el) el.textContent = text; }
  function setTitle(first, second) {
    var title = document.getElementById("confirmTitle");
    if (!title || !title.firstChild || !title.querySelector) return;
    title.firstChild.nodeValue = first + " ";
    var span = title.querySelector("span");
    if (span) span.textContent = second;
  }
  if (validRef) {
    setText("rid", ref);
    var ridBox = document.getElementById("ridBox");
    if (ridBox) ridBox.hidden = false;
  }
  if (known && st === "paid") {
    // This page can be opened with any ?s= value, so it never claims a verified place on its own:
    // the confirmation email (or the status check below) is the proof.
    setTitle("Payment received.", "Thanks for registering.");
    setText("confirmPill", "Payment received");
    setText("confirmLead", "Your confirmation email, with your registration ID, is your proof of a place. The joining link and the WhatsApp group follow before the event. No email? Check your status below.");
    setText("nextOne", "Keep your confirmation email: it is your proof of a place.");
    showActions();
  } else if (known && st === "processing") {
    // Razorpay has the payment but has not captured it yet (the backend answered pending_capture). Neutral wording:
    // no "verified", no "confirmed", no tick of a place. The confirmation email is the proof.
    setTitle("Payment received.", "We're confirming it.");
    setText("confirmPill", "Payment received");
    setText("confirmLead", "Payment received. We're confirming with Razorpay; you'll get an email shortly. If nothing arrives within an hour, check your status below.");
    setText("nextOne", "Watch your inbox for the confirmation email. You can check your status below any time.");
  } else if (known) {
    setTitle("Registration received.", "We're checking your payment.");
    setText("confirmPill", "Payment submitted");
    setText("confirmLead", "We've got your UPI transaction ID. We match it with our bank record, usually within 24 hours, and email you as soon as your place is confirmed.");
    setText("nextOne", "We match your transaction ID with our bank record, usually within 24 hours.");
  } else {
    // Neutral: opened directly, or with a missing or altered link. No claims, no counter, no tick.
    var tick = document.querySelector ? document.querySelector(".check") : null;
    if (tick) tick.hidden = true;
    var counter = document.querySelector ? document.querySelector(".confirm .counter") : null;
    if (counter && counter.parentNode) counter.parentNode.removeChild(counter);
  }

  // Email lookup (needs the Apps Script endpoint). The box ships hidden in the HTML,
  // so without JavaScript it can't be submitted (which would put the email in the URL).
  var box = document.getElementById("lookup");
  if (!(C.enableEmailCheck && C.counterEndpoint)) return;
  box.hidden = false;
  document.querySelector(".confirm__grid").classList.remove("confirm__grid--single");

  // Only these exact statuses (any case) count as paid; anything else is shown neutrally,
  // so "Unverified" or "Not paid" never look confirmed.
  var PAID = ["verified", "paid", "confirmed", "approved", "payment verified", "payment confirmed", "payment received"];
  function statusTone(status) {
    return PAID.indexOf(String(status).trim().toLowerCase()) > -1 ? "ok" : "warn";
  }
  var form = document.getElementById("lookupForm");
  var input = document.getElementById("lookupEmail");
  var last4In = document.getElementById("lookupLast4");
  var out = document.getElementById("lookupResult");
  var btn = form.querySelector("button");

  // POST as text/plain JSON (Apps Script can't answer a CORS preflight). Nothing personal goes in a URL.
  // 20 s timeout; one automatic retry after a short pause when the server says "busy" (nothing was done).
  function postJson(body, attempt) {
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = ctl && typeof setTimeout === "function" ? setTimeout(function () { ctl.abort(); }, 20000) : null;
    var opts = { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body) };
    if (ctl) opts.signal = ctl.signal;
    // The timer keeps running until the body is read, so a stalled body can't leave the button disabled.
    return fetch(C.counterEndpoint, opts).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (d) { if (timer) clearTimeout(timer); return d; },
      function (e) { if (timer) clearTimeout(timer); throw e; }).then(function (d) {
      if (d && d.error === "busy" && !attempt && typeof setTimeout === "function") {
        return new Promise(function (res) { setTimeout(res, 1200 + Math.random() * 800); }).then(function () { return postJson(body, 1); });
      }
      return d;
    });
  }

  function setInvalid(field, on) {
    if (on) { field.setAttribute("aria-invalid", "true"); field.setAttribute("aria-describedby", "lookupResult"); }
    else if (field.removeAttribute) { field.removeAttribute("aria-invalid"); field.removeAttribute("aria-describedby"); }
  }
  function invalid(field, msg) {
    out.classList.add("err"); out.textContent = msg;
    setInvalid(field, true);
    field.focus();
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var email = input.value.trim();
    var last4 = last4In.value.trim();
    out.className = "lookup__result";
    setInvalid(input, false); setInvalid(last4In, false);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { invalid(input, "Please enter a valid email address."); return; }
    if (!/^[0-9]{4}$/.test(last4)) { invalid(last4In, "Please enter the last 4 digits of your phone number."); return; }
    btn.disabled = true; btn.textContent = "Checking…"; out.textContent = "";
    postJson({ action: "verify", email: email, last4: last4 }).then(function (d) {
      if (d && d.error === "rate_limited") {
        out.classList.add("warn");
        out.textContent = "Too many checks right now. Please try again later.";
        return;
      }
      if (!d || !d.ok) throw new Error((d && d.error) || "Lookup failed");
      if (d.registered) {
        var who = d.firstName ? d.firstName + ", y" : "Y";
        if (d.status) {
          out.classList.add(statusTone(d.status));
          out.textContent = who + "ou're registered. Payment status: " + d.status + ".";
          if (statusTone(d.status) === "ok") showActions();
        } else {
          out.classList.add("ok");
          out.textContent = who + "ou're registered for NON HUB. ✓";
        }
      } else {
        out.classList.add("warn");
        out.textContent = "We couldn't find a registration for those details. Check they match the ones you used on the form, then try again.";
      }
    }).catch(function () {
      out.classList.add("err");
      out.textContent = "Couldn't check right now. Your form is still submitted — please try again later.";
    }).then(function () { btn.disabled = false; btn.textContent = "Check"; });
  });
})();
