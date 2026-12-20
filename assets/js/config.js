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
  terms: "Your place is confirmed once your payment is verified. The fee covers all live sessions and a certificate.", // PLACEHOLDER: short summary; full terms/refund pages are drafted on branch tech/r2-legal (not published yet)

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
    title: "Tech Workshop",                       // the session name shown on the site, the payment step and the calendar
    timeTBA: true,                                // true until the start time is fixed: countdown shows days, calendar is all-day
    // ISO times with the IST offset. Used for the countdown and "Add to calendar".
    // Date confirmed: Saturday 2 January 2027 (Tech Workshop with Saurabh Tiwari). The time is not fixed yet:
    // when it is, set startISO/endISO to the real times, timeLabel to e.g. "6:00 – 8:00 PM IST", and timeTBA: false.
    startISO: "2027-01-02T00:00:00+05:30",
    endISO: "2027-01-02T23:59:00+05:30",
    dateLabel: "Sat, 2 Jan 2027",
    timeLabel: "Time announced soon",
    venue: "Online · joining link sent after registration",
    city: "Online",
    fee: "₹499", // PLACEHOLDER
    feeNote: "One-time fee for the live online Tech Workshop"
  },

  // The Masters (mentors). One Master shows as a large featured card; two or more show as a row of cards.
  // Fields: name, role, org (company), session (eyebrow, e.g. "Tech Workshop"), photo (path or URL), optional focus and link.
  masters: [
    {
      name: "Saurabh Tiwari",
      role: "Senior Software Engineer",
      org: "Walmart Global Tech India",
      session: "Tech Workshop",
      photo: "assets/img/masters/saurabh-tiwari.jpg"
    }
  ],

  contact: {
    email: "", // e.g. "hello@nexusofnerds.in" — hidden when empty. Also shown on contact.html, privacy.html, refund.html.
    phone: "", // hidden when empty. Also shown on contact.html.
    website: "https://nexusofnerds.in"
  },

  // Facts shown on privacy.html, terms.html, refund.html and contact.html. DRAFT: every value in square
  // brackets is a PLACEHOLDER the organisers must replace with the real fact (and a lawyer must review the pages).
  // Support email and phone come from `contact` above. Pages keep a visible "[...]" marker until filled.
  legal: {
    entityName: "[Organiser legal name]",
    address: "[Registered or principal address, with PIN code]",
    grievanceOfficer: {
      name: "[Grievance Officer name]",
      designation: "[Designation]",
      email: "[Grievance Officer email]",
      phone: "[Grievance Officer phone]"
    },
    refundWindow: "[Student cancellation window, e.g. up to N days before the event]",
    refundAmount: "[Amount refunded for a cancellation inside that window, e.g. 100% / N%]",
    refundTimeline: "[Refund timeline, e.g. 5 to 7 working days to the original payment method]",
    retentionPeriod: "[Retention period, e.g. unpaid sign-ups deleted N days after the event; attendee records kept until DATE]",
    lastUpdated: "[Date, e.g. 16 December 2026]",
    governingCity: "[City whose courts have jurisdiction]"
  }
};
