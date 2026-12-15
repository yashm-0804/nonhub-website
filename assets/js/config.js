/*
 * NON HUB — site settings.
 * Edit this file only; every page reads from it.
 * Anything marked PLACEHOLDER must be replaced before going live.
 */
window.NON_HUB = {
  // Where every "Register" button goes: the on-site form (register.html). It saves to the Google Sheet
  // through the Apps Script backend below (counterEndpoint), so the form only works once that is deployed.
  registerUrl: "register.html",

  // Payment shown on step 4 of the form. Online payment (Razorpay) switches itself on when you add the
  // Razorpay keys to the Apps Script's Script properties; the keys never go in this file.
  // UPI: people pay this UPI ID, then type the transaction ID; you mark the row "Verified" in the Sheet.
  payment: {
    upiId: "",            // PLACEHOLDER, e.g. "nexusofnerds@okaxis". Empty = UPI option hidden.
    payeeName: "Nexus of Nerds",
    upiQr: ""             // optional: a QR image for that UPI ID, e.g. "assets/img/upi-qr.png"
  },

  // Shown under "Terms and refund policy" on the form. Write your real policy here.
  terms: "Your place is confirmed once your payment is verified. The fee covers all live sessions and a certificate.", // PLACEHOLDER

  // Soft sound effects when hovering, clicking and scrolling.
  // Visitors can mute them with the speaker button (remembered). Set to false to remove them entirely.
  soundEffects: true,

  // URL of the deployed Apps Script web app (see apps-script/Code.gs + README). It is the backend for
  // the registration form, the live counter and the registration lookup.
  // Leave empty to show `fallbackCount` instead of a live number (the form then can't submit).
  counterEndpoint: "https://script.google.com/macros/s/AKfycbzr_K2vOlbPldLwIgMgxIvZJbcFmtNAemSloKn3ABuQ2I6r8ZczBEFcUALbr6aJaQSJoQ/exec",

  // Shown when counterEndpoint is empty or unreachable.
  fallbackCount: 0,

  // NON HUB is online, so there is no seat limit: 0 hides the "seats left" text and bar.
  // Set a number (and SEAT_LIMIT in apps-script/Code.gs) only if you ever cap registrations.
  seatLimit: 0,

  // How often the counter refreshes while the page is open (seconds).
  refreshSeconds: 60,

  // Lets people look up their registration (email + last 4 phone digits) on the confirmation page.
  // Needs counterEndpoint. false only HIDES the box: to switch lookups off on the server,
  // set ENABLE_VERIFY: false in apps-script/Code.gs and redeploy.
  enableEmailCheck: true,

  event: {
    name: "NON HUB",
    // ISO times with the IST offset. Used for the countdown and "Add to calendar".
    startISO: "2027-01-17T10:00:00+05:30", // PLACEHOLDER
    endISO: "2027-01-17T17:30:00+05:30", // PLACEHOLDER
    dateLabel: "Sun, 17 Jan 2027", // PLACEHOLDER
    timeLabel: "10:00 AM – 5:30 PM IST", // PLACEHOLDER
    venue: "Online · joining link sent after registration",
    city: "Online",
    fee: "₹499", // PLACEHOLDER
    feeNote: "One-time fee · includes all live sessions and a certificate" // PLACEHOLDER
  },

  // The Masters (mentors). Leave empty to show "revealing soon" cards.
  // photo is optional: a path like "assets/img/masters/asha.jpg" or a full URL.
  // Example:
  // { name: "Full Name", role: "Founder & CEO, Company", focus: "Fundraising · Product", photo: "", link: "https://linkedin.com/in/..." }
  masters: [],

  contact: {
    email: "", // e.g. "hello@nexusofnerds.in" — hidden when empty
    phone: "", // hidden when empty
    website: "https://nexusofnerds.in"
  }
};
