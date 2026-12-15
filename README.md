# NON HUB — workshop website

Static site (HTML/CSS/JS, no build step) for **NON HUB**, a one-day **online** Nexus of Nerds mentorship programme where college students learn from **Masters**: founders who have built startups and professionals with real experience in their field.

**Flow:** `index.html` → **Register** → `register.html` (on-site form: details → payment) → `registered.html` (registration ID + status).
**Backend:** a Google Apps Script web app attached to a Google Sheet. **The Sheet is the database**: every registration is one row.

```
index.html            Landing page (hero, counter, Masters, tracks, agenda, FAQ)
register.html         Registration: one short form, then payment (Razorpay or UPI QR)
registered.html       Confirmation page (registration ID, status, lookup by email + last 4 phone digits)
assets/js/config.js   ← every editable detail lives here (date, fee, UPI ID, terms, backend URL…)
assets/js/register.js The form, validation, Razorpay Checkout, UPI QR + transaction ID
assets/js/qr.js       Small QR code generator for the UPI payment QR (no outside library)
assets/js/main.js     Counter, countdown, nav, effects
assets/js/registered.js  Confirmation page: status, calendar link, lookup
apps-script/Code.gs   The backend: registration, payments, counter, lookup, confirmation email
tools/dev-server.js   Local server running the real backend on an in-memory sheet (development only)
tests/                node --test tests/  (backend, form/backend contract, security headers, pages)
```

## How registration works
1. **Form (`register.html`).** One short form: name, email, WhatsApp number, college, degree, year of study and track (Entrepreneur or Engineer), plus the terms checkbox. Every field is checked in the browser *and again on the server*. A hidden "honeypot" field catches bots.
2. **Register.** The backend writes a row with status **Pending payment**, a registration ID like `NH-7KQ2MX`, and a one-time token (only its hash is stored) that lets that browser pay for that registration and nothing else.
3. **Pay.** Two options (either can be switched off):
   - **Razorpay** (UPI, cards, net banking, wallets): the server creates the order for the fixed fee (the browser never sets the price), and verifies Razorpay's signature with your secret key. Status → **Paid**, instantly.
   - **UPI + transaction ID:** the person pays your UPI ID, then types the 12-digit UTR. Status → **Payment submitted**. You check the UTR in your bank app and set the row to **Verified**.
4. **Confirmed.** The person sees their registration ID on `registered.html` and gets an email. The public counter counts **Paid + Verified** rows only.

Status values: `Pending payment` → `Paid` (Razorpay) or `Payment submitted` → `Verified` (UPI). You can also set `Rejected` or `Cancelled`.

## 1. Fill in the details
Open `assets/js/config.js` and replace every line marked `PLACEHOLDER`: date/time, fee label, UPI ID, terms text.
NON HUB is online, so `seatLimit` is `0` (no seat limit). To cap registrations, set a number there **and** `SEAT_LIMIT` in `Code.gs`.

**Announcing Masters:** add each one to `masters` in `config.js` (name, role, focus, optional photo and LinkedIn link).

## 2. Set up the Sheet and the backend (once)
1. Create a new Google Sheet (e.g. "NON HUB Registrations"). **Extensions → Apps Script**, paste `apps-script/Code.gs`, save.
2. In the editor, choose **`setupSheet`** and press **Run** (authorise when asked). It creates the **Registrations** tab with all columns, plain-text formatting (phone numbers and transaction IDs stay exact) and a Status dropdown.
3. **Deploy → New deployment → Web app** — *Execute as: Me*, *Who has access: Anyone* → Deploy. Copy the URL (ends in `/exec`) into `counterEndpoint` in `config.js`.
4. **Triggers** (clock icon → Add trigger):
   - `reconcilePayments` — Time-driven, every 15 minutes. Catches people who paid by Razorpay but closed the page before it confirmed.
   - `onSheetEdit` — From spreadsheet, On edit. When you set a UPI row to **Verified**, the person gets their confirmation email and the counter updates.
5. Test: open `YOUR_EXEC_URL?action=count` → `{"ok":true,"count":0}`.

After **any** change to `Code.gs`: **Deploy → Manage deployments → Edit → New version**. The live URL keeps serving the old version until you do.

## 3. Payments
**UPI (works without any payment account):** put your UPI ID in `config.js → payment.upiId`. The payment step then shows a QR made for each registration (`assets/js/qr.js`, no outside library): scanning it fills in your UPI ID, the exact fee and the note `NON HUB NH-XXXXXX`, so payments are easy to match. A merchant/business UPI ID is best; some apps warn about or limit QR payments to personal IDs. (To show a fixed QR image instead, set `payment.upiQr`.) Daily: open the Sheet, filter Status = *Payment submitted*, match each **UPI transaction ID (UTR)** with your bank/UPI app, and set the row to **Verified** (or **Rejected**).

**Razorpay (instant confirmation):** needs a Razorpay account (KYC done).
1. Razorpay Dashboard → Settings → API Keys → generate **Test** keys first.
2. Apps Script editor → **Project Settings → Script properties** → add `RZP_KEY_ID` and `RZP_KEY_SECRET`. **Never put keys in `config.js`, `Code.gs` or the repo.**
3. Redeploy (new version). The "Pay ₹499" button appears automatically once the keys are there.
4. Test with Razorpay's test cards/UPI, check the row turns **Paid**, then swap in **Live** keys.
Turn the UPI option off by setting `ENABLE_UPI: false` in `Code.gs`; turn online payment off by deleting the keys.

**Confirmation emails** are sent from the Google account that owns the script (Apps Script allows about 100 emails a day on a free account). Set `SEND_CONFIRMATION_EMAIL: false` in `Code.gs` to stop them.

## 4. Run locally
```bash
node tools/dev-server.js
# open http://localhost:8790/register.html  — the whole flow works with the real backend code
# open http://localhost:8790/__sheet        — what would be in the Google Sheet
```
The dev server keeps data in memory only and shows a demo UPI ID. Online payment needs real (test) Razorpay keys, so try it on the deployed site with test keys.

## 5. Deploy
Host on **Netlify** (the repo is connected; pushes to `main` deploy automatically). `netlify.toml` adds the security headers (Content-Security-Policy, no framing, HSTS…) and returns 404 for repo-only files (`tests/`, `tools/`, `apps-script/`, `Form/`, `SECURITY_AUDIT.md`, `README.md`, `.git/`).

**Check after every deploy:**
```bash
curl -sI https://YOUR-SITE/ | grep -i content-security-policy      # header present
curl -s -o /dev/null -w "%{http_code}\n" https://YOUR-SITE/SECURITY_AUDIT.md   # 404
```

**Adding a third-party script, font, image host or API?** Add its origin to the Content-Security-Policy in `netlify.toml` **and** the `<meta http-equiv="Content-Security-Policy">` tag in `index.html`, `register.html`, `registered.html` and `404.html` (`node --test tests/` checks they match). The only third parties today are Google Fonts, Apps Script and Razorpay Checkout. Never add `'unsafe-inline'`.

## Privacy and abuse notes
- The Sheet holds personal data (names, emails, phone numbers). Share it only with the people who verify payments; don't download it to shared computers.
- Values are written to the Sheet as plain text; anything starting with `= + - @` is stored with a leading apostrophe so it can never run as a formula (also when exported to Excel).
- Logs (**Apps Script → Executions**) record only outcomes like `created`, `paid`, `rate_limited_email`, never names, emails, phones, tokens or transaction IDs.
- Limits: 5 registrations per email per hour and 30 per minute overall; 5 lookups per email per hour and 60 per minute; 20 payment attempts per registration per hour. Apps Script can't see IP addresses, so the overall limits are global: a flood can briefly block everyone. Switches: `ENABLE_REGISTRATION`, `ENABLE_VERIFY`, `ENABLE_UPI` in `Code.gs`.
- `registered.html?ref=…` only displays what's in its link. Check attendance against the Sheet, not that page.

## Tests
```bash
node --test tests/
```
No packages needed (Node 18+). The backend tests run `Code.gs` against in-memory fakes of Google's services and Razorpay, so nothing real is touched. See `SECURITY_AUDIT.md`.
