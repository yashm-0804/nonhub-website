/** @OnlyCurrentDoc */
// ↑ Limits this script to the spreadsheet it is attached to. Keep it.

/**
 * NON HUB — registration backend. The Google Sheet it is attached to is the database.
 *
 * Setup (once): Sheet → Extensions → Apps Script → paste this file → run setupSheet()
 * → Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
 * Put the web app URL in assets/js/config.js → counterEndpoint. Full steps: README.md.
 *
 * Razorpay keys are NEVER written in this file. Add them under
 * Project Settings → Script properties: RZP_KEY_ID and RZP_KEY_SECRET (use test keys first).
 *
 *   GET  ?action=count                            → { ok, count, payments:{razorpay,upi}, version }
 *   POST {action:"verify", email, last4}          → { ok, registered, firstName, status }   (never a GET: personal data stays out of URLs)
 *   POST {action:"register", …form fields, token?} → { ok, registrationId, token, amount, razorpay, upi }
 *        token (optional, 64 hex): the one returned by an earlier register; lets the owner of a "Pending payment"
 *        row edit it in place. Without it, an email that already has an UNPAID row (Pending payment / Payment submitted)
 *        gets a NEW, separate row flagged in Notes ("Same email as NH-xxxxxx — check before verifying"); the existing row
 *        is never touched. Only a Paid / Verified row answers { ok:false, error:'already_registered' }.
 *        ('pending_exists' is never sent any more; a caller over the mailbox budget gets 'rate_limited'.)
 *   POST {action:"order",   registrationId, token}→ { ok, orderId, amount, currency, keyId }
 *   POST {action:"confirm", registrationId, token, orderId, paymentId, signature} → { ok, status }
 *        or { ok:true, status:'Payment processing', code:'pending_capture' } when Razorpay has the payment but has not captured it yet
 *        (the browser shows "confirming"; reconcilePayments finishes it).
 *   POST {action:"utr",     registrationId, token, utr} → { ok, status }
 *
 * Triggers (Triggers → Add): reconcilePayments (time-driven, every 15 min), sendPendingEmails (time-driven, hourly),
 * onSheetEdit (From spreadsheet, On edit), dailyBackup (time-driven, day timer, 02:00-03:00), dailyDigest (time-driven,
 * day timer, 08:00-09:00). After pasting a new Code.gs, run setupSheet() BEFORE deploying a new version.
 *
 * POST bodies are JSON sent as text/plain (a "simple" request, so browsers need no CORS preflight).
 */

var CONFIG = {
  SHEET_NAME: 'Registrations',    // The tab setupSheet() creates. Blank = first tab.
  EMAIL_HEADER: 'email',          // Lookup columns are found by header text (case-insensitive).
  NAME_HEADER: 'name',
  PHONE_HEADER: 'phone',
  STATUS_HEADER: 'status',
  COUNT_STATUSES: ['Paid', 'Verified'],                       // shown on the public counter
  HOLD_STATUSES: ['Paid', 'Verified', 'Payment submitted'],   // count against SEAT_LIMIT (when one is set)
  COUNT_OFFSET: 0,                // add offline / manual registrations
  CACHE_SECONDS: 30,

  // Registration lookup (registered.html → "Check your registration")
  ENABLE_VERIFY: true,
  VERIFY_MAX_PER_EMAIL_PER_HOUR: 5,
  VERIFY_MAX_PER_MINUTE: 60,

  // Registration + payment
  ENABLE_REGISTRATION: true,      // false = the form is closed on the server
  SEAT_LIMIT: 0,                  // 0 = no limit (NON HUB is online). Set a number to cap registrations.
  FEE_INR: 49,                    // the ONLY price that counts: the browser never sets it
  EVENT_NAME: 'NON HUB',
  SESSION_NAME: 'Tech Workshop with Saurabh Tiwari (Sat, 2 Jan 2027, online)',   // one-line name (kept for older text)
  // The workshop as the confirmation e-mail describes it. Keep in step with assets/js/config.js (a test checks the date,
  // the time and the mentor match). EVENT_TIME_LABEL '' = time not fixed yet: the e-mail says it will follow.
  EVENT_TITLE: 'Tech Workshop',
  EVENT_DATE_ISO: '2027-01-02',
  EVENT_DATE_LABEL: 'Saturday, 2 January 2027',
  EVENT_TIME_LABEL: '',
  EVENT_FORMAT: 'Live online session',
  MENTOR_NAME: 'Saurabh Tiwari',
  MENTOR_ROLE: 'Senior Software Engineer',
  MENTOR_ORG: 'Walmart Global Tech India',
  ORGANISER_NAME: 'Nexus of Nerds',  // the e-mail's sender name
  ENABLE_UPI: true,               // manual UPI: person pays, enters the UTR, you mark the row Verified
  REGISTER_MAX_PER_EMAIL_PER_HOUR: 5,
  REGISTER_MAX_PER_MINUTE: 60,    // global; load.md: a 500-person rush is about 50/min. Above ~60 the single script lock collapses anyway
  AUTH_FAIL_MAX_PER_REG_PER_HOUR: 10, // wrong-token checks an hour for one real registration ID; past it that ID is refused without a sheet read
  AUTH_FAIL_MAX_PER_MINUTE: 60,   // fallback only, when the known-ID set is too big for the cache: failed credential checks a minute, all callers
  ORDER_CREATE_MAX_PER_HOUR: 300, // Razorpay orders created an hour, all callers (300 x 24 = 7,200 of the 20,000 daily UrlFetch calls)
  PAY_MAX_PER_REG_PER_HOUR: 20,
  ACTIVITY_REFRESH_MINUTES: 15,   // 'Created at' doubles as "last activity" (nothing is reused any more): order_ refreshes it at most once per half of this, so a live checkout stays inside reconcile's age window
  RECONCILE_MAX_AGE_HOURS: 48,    // reconcilePayments only polls orders younger than this
  RECONCILE_LATE_MAX_AGE_DAYS: 7, // unpaid rows holding an order are still checked, at low priority, until this age (a payer can come back to an old checkout)
  RECONCILE_LATE_PER_RUN: 3,      // ...at most this many of those per run (they come out of the RECONCILE_MAX_PER_RUN budget)
  RECONCILE_VERIFIED_MAX_AGE_DAYS: 30, // ...except Verified (paid by UPI) rows that hold an order: a late Razorpay payment on one is a double payment, so they are watched longer
  RECONCILE_MAX_PER_RUN: 40,      // ...and makes at most this many Razorpay calls per run: the newest (MAX - ROBIN) rows, plus ROBIN rows rotating through the rest
  RECONCILE_ROBIN_PER_RUN: 10,    // slots per run that go round-robin to older rows, so a rush of new rows never starves them
  AUTHORIZED_FLAG_MINUTES: 30,    // a payment still 'authorized' (not captured) this long after it was made gets a Notes flag: Razorpay capture is not Automatic
  SEND_CONFIRMATION_EMAIL: true,  // emails the person when their seat is confirmed
  EMAIL_MAX_PER_RUN: 25,          // confirmation e-mails sent per onSheetEdit / sendPendingEmails run (the rest wait for the next run)
  BACKUP_KEEP: 7,                 // dailyBackup keeps this many "Backup yyyy-MM-dd" tabs
  MAX_BODY_BYTES: 8000
};

var VERSION = '2026-12-24.r12';   // shown by GET ?action=count so the owner can see which Code.gs is live

// Column order of the Registrations tab (setupSheet writes these headers; writes find columns by exact name).
var COLUMNS = [
  'Registration ID', 'Created at', 'Status', 'Full name', 'Email', 'WhatsApp phone',
  'College', 'Degree', 'Year of study', 'Track', 'Partner', 'Expects guidance on', 'Agreed to terms',
  'Payment method', 'Amount (INR)', 'Razorpay order ID', 'Razorpay payment ID', 'UPI transaction ID (UTR)',
  'Paid at', 'Email sent at', 'Token hash', 'Notes'
];
// Header names older versions of the sheet used. setupSheet maps them onto today's COLUMNS when it migrates.
// Community-partner tracking: a partner link is SITE_URL + '/?p=<code>'. A code is 2-40 lowercase letters, digits or
// hyphens, starting with a letter or digit. Anything else is dropped (attribution is optional and never blocks a sign-up).
var SITE_URL = 'https://nonhub.netlify.app';
var PARTNER_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
var PARTNERS_TAB = 'Partners';   // rebuilt by partnerReport() and every dailyDigest: sign-ups per partner
var LEGACY_HEADERS = { 'timestamp': 'Created at', 'name': 'Full name', 'phone': 'WhatsApp phone' };
// No whitespace, comma, semicolon, quote or angle bracket anywhere: the address goes straight into MailApp's `to`.
// The first character cannot be = + - (a formula-like start: never a real mailbox, and the cell would need escaping).
var EMAIL_RE = /^(?=[\x21-\x7E]+$)[^\s@,;<>"=+\-][^\s@,;<>"]*@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/;   // printable ASCII only: MailApp can reject other characters, and the row would be retried every hour for ever
var HOUR_MS = 3600000;
var CRED_CACHE_SECONDS = 21600;   // 6 h, the longest CacheService keeps anything
var IDS_KEY = 'ids';              // cache: every Registration ID, " NH-AAAAAA NH-BBBBBB " ('*' = too many to cache)
var IDS_CACHE_SECONDS = 600;
var IDS_MAX_CHARS = 90000;        // CacheService keeps at most 100 KB a value
var STATUSES = ['Pending payment', 'Payment submitted', 'Paid', 'Verified', 'Rejected', 'Cancelled'];

// The ONLY moves the code may make on Status. Paid / Verified / Rejected / Cancelled are final for the code:
// only the owner, editing the Sheet by hand, changes them (onSheetEdit reacts to that, it does not write Status).
var TRANSITIONS = {
  'Pending payment': ['Payment submitted', 'Paid', 'Cancelled', 'Rejected'],
  'Payment submitted': ['Verified', 'Rejected', 'Paid'],
  'Paid': [], 'Verified': [], 'Rejected': [], 'Cancelled': []
};

// Allowed values for the choice fields. Keep in sync with register.html.
var CHOICES = {
  degree: ['B.Tech / B.E.', 'BCA', 'B.Sc', 'BBA', 'B.Com', 'BA', 'M.Tech / M.E.', 'MCA', 'MBA', 'M.Sc', 'Diploma', 'Other'],
  year: ['1st year', '2nd year', '3rd year', '4th year', '5th year', 'Graduated'],
  track: ['Entrepreneur', 'Engineer']
};

// confirm_: how often to look again at a payment that is only 'authorized', and how long to wait between looks (no lock held)
var CONFIRM_CAPTURE_RETRIES = 2;
var CONFIRM_CAPTURE_WAIT_MS = 2000;

// A "sending <time>" mark in 'Email sent at' older than this is treated as a run that died, and the e-mail is retried (emailDone_)
var EMAIL_SENDING_STALE_MINUTES = 30;

var BACKUP_RE = /^Backup \d{4}-\d{2}-\d{2}$/;   // the ONLY tabs dailyBackup ever deletes ("Backup before migration ..." and every other tab are safe)

// Counters kept in one Script Property (JSON): events that need the owner's eyes, and what reconcilePayments did since the last digest.
var OPS_KEY = 'OPS_STATE';
// Counted between digests and listed in the daily e-mail; any of them makes the subject "action needed".
// The last four are unusual access: a wrong registration token (token_failed), an ID locked after repeated wrong tokens
// (token_locked), someone guessing a person's lookup digits until that address is locked (rate_limited_email, also an
// address registering too often) and the shared per-minute limit being hit by a flood (rate_limited_global).
var TRACKED_EVENTS = ['needs_review', 'schema_mismatch', 'amount_mismatch', 'quota_exhausted',
  'token_failed', 'token_locked', 'rate_limited_email', 'rate_limited_global'];

var FLAG_RE = /refund|review|check|differs|Same email/i;
var MONEY_FLAG_RE = /refund|Second payment|differs|Authorized|amount/i;   // the flags that involve money: listed first in the digest   // the Notes lines this script writes for the owner to act on
