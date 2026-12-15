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
  } else { cal.hidden = true; }

  // WhatsApp share
  var msg = "I just registered for NON HUB by Nexus of Nerds, a mentorship programme where college students learn from founders and industry Masters. Join me: " + home;
  document.getElementById("shareBtn").href = "https://wa.me/?text=" + encodeURIComponent(msg);

  // Arriving from the registration form: show the registration ID and what happens next.
  // Only the ID and a status word come through the URL, never personal details.
  var q = new URLSearchParams(location.search || "");
  var ref = String(q.get("ref") || "").toUpperCase(), st = q.get("s");
  function setText(id, text) { var el = document.getElementById(id); if (el) el.textContent = text; }
  if (/^NH-[A-Z0-9]{6}$/.test(ref)) {
    setText("rid", ref);
    var ridBox = document.getElementById("ridBox");
    if (ridBox) ridBox.hidden = false;
  }
  if (st === "paid") {
    setText("confirmPill", "Payment verified");
    setText("confirmLead", "Your place is confirmed. We've emailed your registration ID; the joining link and the WhatsApp group follow before the event.");
    setText("nextOne", "Your payment is verified and your place is confirmed.");
  } else if (st === "submitted") {
    setText("confirmPill", "Payment submitted");
    setText("confirmLead", "We've got your UPI transaction ID. We match it with our bank record, usually within 24 hours, and email you as soon as your place is confirmed.");
    setText("nextOne", "We match your transaction ID with our bank record, usually within 24 hours.");
    var title = document.getElementById("confirmTitle");
    if (title && title.firstChild && title.querySelector) {
      title.firstChild.nodeValue = "Almost there. ";
      var span = title.querySelector("span");
      if (span) span.textContent = "We're checking your payment.";
    }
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

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var email = input.value.trim();
    var last4 = last4In.value.trim();
    out.className = "lookup__result";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { out.classList.add("err"); out.textContent = "Please enter a valid email address."; return; }
    if (!/^[0-9]{4}$/.test(last4)) { out.classList.add("err"); out.textContent = "Please enter the last 4 digits of your phone number."; return; }
    btn.disabled = true; btn.textContent = "Checking…"; out.textContent = "";
    var url = C.counterEndpoint + (C.counterEndpoint.indexOf("?") > -1 ? "&" : "?") + "action=verify&email=" + encodeURIComponent(email) + "&last4=" + encodeURIComponent(last4);
    fetch(url).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (d) {
      if (d && d.error === "rate_limited") {
        out.classList.add("warn");
        out.textContent = "Too many checks right now. Please wait a while and try again.";
        return;
      }
      if (!d || !d.ok) throw new Error((d && d.error) || "Lookup failed");
      if (d.registered) {
        var who = d.firstName ? d.firstName + ", y" : "Y";
        if (d.status) {
          out.classList.add(statusTone(d.status));
          out.textContent = who + "ou're registered. Payment status: " + d.status + ".";
        } else {
          out.classList.add("ok");
          out.textContent = who + "ou're registered for NON HUB. ✓";
        }
      } else {
        out.classList.add("warn");
        out.textContent = "We couldn't find a registration with that email and phone number. New entries can take a minute to appear — try again shortly, or check you used the same details as in the form.";
      }
    }).catch(function () {
      out.classList.add("err");
      out.textContent = "Couldn't check right now. Your form is still submitted — please try again later.";
    }).then(function () { btn.disabled = false; btn.textContent = "Check"; });
  });
})();
