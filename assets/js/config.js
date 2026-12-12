/*
 * NON HUB — site settings.
 * Edit this file only; every page reads from it.
 * Anything marked PLACEHOLDER must be replaced before going live.
 */
window.NON_HUB = {
  // Google Form that collects details + payment. Use the full "viewform" link or the forms.gle short link.
  formUrl: "https://forms.gle/REPLACE_WITH_YOUR_FORM", // PLACEHOLDER

  // Soft sound effects when hovering, clicking and scrolling.
  // Visitors can mute them with the speaker button (remembered). Set to false to remove them entirely.
  soundEffects: true,

  // URL of the deployed Apps Script web app (see apps-script/Code.gs + README).
  // Leave empty to show `fallbackCount` instead of a live number.
  counterEndpoint: "",

  // Shown when counterEndpoint is empty or unreachable.
  fallbackCount: 0,

  // Total seats. Set to 0 to hide the "seats left" bar.
  seatLimit: 200, // PLACEHOLDER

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
    venue: "Venue announced soon", // PLACEHOLDER
    city: "Offline · India", // PLACEHOLDER
    fee: "₹499", // PLACEHOLDER
    feeNote: "One-time fee · includes kit, lunch & certificate" // PLACEHOLDER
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
