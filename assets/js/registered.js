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
      details: "Mentorship programme by Nexus of Nerds. Bring your college ID and your questions for the Masters. " + home,
      location: [EV.venue, EV.city].filter(Boolean).join(", ")
    });
    cal.href = "https://calendar.google.com/calendar/render?" + p.toString();
  } else { cal.hidden = true; }

  // WhatsApp share
  var msg = "I just registered for NON HUB by Nexus of Nerds — a mentorship programme where college students learn from founders and industry Masters. Join me: " + home;
  document.getElementById("shareBtn").href = "https://wa.me/?text=" + encodeURIComponent(msg);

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
