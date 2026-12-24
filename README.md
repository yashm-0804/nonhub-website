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
apps-script/src/      The backend SOURCE, in layers (00 config · 10 util · 20 data · 30 security · 35 limits · 40 razorpay · 50 email · 60 domain · 65-66 services · 70 handlers · 80 router · 90 triggers)
apps-script/Code.gs   GENERATED from src by `node tools/build-gs.js`; this one file is what you paste into Apps Script (never edit it by hand)
tools/build-gs.js     Builds Code.gs from apps-script/src (`--check` verifies it is up to date)
tools/dev-server.js   Local server running the real backend on an in-memory sheet (development only)
tests/backend/        Backend tests by feature (registration, lookup, payments, emails, sheet-integrity, rate-limits, ops, router, build)
tests/                node --test  (backend, form/backend contract, security headers, pages)
```

## How registration works
1. **Form (`register.html`).** One short form: name, email, WhatsApp number, college, degree, year of study and track (Entrepreneur or Engineer), plus the terms checkbox. Every field is checked in the browser *and again on the server*. The email must use plain ASCII characters (no accented or other characters: Gmail-style addresses are fine, `+tag` too). A hidden "honeypot" field catches bots.
2. **Register.** The backend writes a row with status **Pending payment**, a registration ID like `NH-7KQ2MX`, and a one-time token (only its hash is stored) that lets that browser pay for that registration and nothing else. Nobody proves they own an email address, so a second registration for an email that already has an *unpaid* row never touches or blocks the first: it gets its own row, flagged in Notes (`Same email as NH-…`), and the page tells the person to check their status first. Only a **Paid / Verified** row blocks the same email (`already_registered`). The same person cannot pay twice either: once any row with that email is Paid or Verified, the other rows cannot create an order or send a UTR.
3. **Pay.** Two options (either can be switched off). While a request is in flight the button says **Sending…**.
   - **Razorpay** (UPI, cards, net banking, wallets): the server creates one order for the fixed fee (the browser never sets the price) and checks Razorpay's signature **and asks Razorpay whether the payment is captured for the full fee**. Status becomes **Paid** at once.
     - If Razorpay shows the payment as only *authorized* (capture lags, or capture is set to Manual) the server looks again twice, about 2 s apart, then tells the payer "Payment received, confirming with Razorpay; you'll get an email shortly" (page `registered.html?s=processing`). It stores the payment ID on the row and `reconcilePayments` marks it Paid as soon as Razorpay captures it. **Razorpay capture must be Automatic** (see Payments).
   - **UPI + transaction ID:** the person pays your UPI ID, then types the 12-digit UTR. Status becomes **Payment submitted**. You check the UTR in your bank app and set the row to **Verified**. A UTR that another row already sent is *accepted* (the real payer is never blocked) and both rows get a `UTR also claimed by …` note so you can check the bank record.
4. **Confirmed.** The person gets an email (sent after the Sheet is updated, never while the script is busy writing) and sees their registration ID on `registered.html`. The public counter counts **Paid + Verified** rows only.
5. **Safety nets (triggers).** `reconcilePayments` asks Razorpay about every unpaid row that holds an order (newest first, 40 Razorpay calls per run at most; rows older than 48 hours, up to 7 days, are checked a few at a time) so nobody who paid is left unconfirmed. `sendPendingEmails` re-sends any confirmation that failed.

Status values: `Pending payment` → `Paid` (Razorpay) or `Payment submitted` → `Verified` (UPI). You can also set `Rejected` or `Cancelled`.

## 1. Fill in the details
Open `assets/js/config.js` and replace every line marked `PLACEHOLDER`: date/time, fee label, UPI ID, terms text.
NON HUB is online, so `seatLimit` is `0` (no seat limit). To cap registrations, set a number there **and** `SEAT_LIMIT` in `Code.gs`.

**Announcing Masters:** add each one to `masters` in `config.js` (name, role, focus, optional photo and LinkedIn link).

## 2. Set up the Sheet and the backend (once)
1. Create a new Google Sheet (e.g. "NON HUB Registrations"). **Extensions → Apps Script**, paste `apps-script/Code.gs`, save.
2. In the editor, choose **`setupSheet`** and press **Run** (authorise when asked). It creates the **Registrations** tab with all columns, plain-text formatting (phone numbers and transaction IDs stay exact) and a Status dropdown.
3. **Deploy → New deployment → Web app** — *Execute as: Me*, *Who has access: Anyone* → Deploy. Copy the URL (ends in `/exec`) into `counterEndpoint` in `config.js`.
4. **Triggers** (clock icon → Add trigger). Set *Failure notification settings* to **Notify me immediately** for all of them. Five in total:

   | Function | Event source | When | What it does |
   |---|---|---|---|
   | `onSheetEdit` | From spreadsheet | On edit | When you set a UPI row to **Verified**, the person gets their confirmation email and the counter updates. |
   | `reconcilePayments` | Time-driven | Every 15 minutes | Catches people who paid by Razorpay but closed the page, or whose payment was captured late; also sends any waiting emails. |
   | `sendPendingEmails` | Time-driven | Every hour | Re-sends confirmations that failed or were cut off (e-mail quota, a crash). |
   | `dailyBackup` | Time-driven | Day timer, 2am to 3am | Copies the Registrations tab to a hidden tab `Backup yyyy-MM-dd` and keeps the newest 7. Restore: unhide the tab and copy the rows back. It covers a bad sort or paste, not loss of the whole spreadsheet. |
   | `dailyDigest` | Time-driven | Day timer, 8am to 9am | One email a day to you: counts by status, the Registration IDs of rows that need a decision, what `reconcilePayments` did, mail quota, backups. **It is sent every day even when all is fine: no digest means a trigger, the script or the account is broken.** |

   The first run of `dailyBackup` and `dailyDigest` asks you to authorise: accept.
5. Test: open `YOUR_EXEC_URL?action=count` → `{"ok":true,"count":0,...,"version":"2026-12-16.r5+s1"}` (the version tells you which `Code.gs` is live).

After **any** change to the backend: edit the files in `apps-script/src/`, run `node tools/build-gs.js` (it rewrites `apps-script/Code.gs`; the tests fail if you forget), then paste `Code.gs`, run `setupSheet` once (safe to repeat; it migrates the columns and changes nothing when they are right), then **Deploy → Manage deployments → Edit → New version**. The live URL keeps serving the old version until you do. Full steps, staging and rollback: `DEPLOY.md`.

## 3. Payments
**UPI (works without any payment account):** put your UPI ID in `config.js → payment.upiId`. The payment step then shows a QR made for each registration (`assets/js/qr.js`, no outside library): scanning it fills in your UPI ID, the exact fee and the note `NON HUB NH-XXXXXX`, so payments are easy to match. A merchant/business UPI ID is best; some apps warn about or limit QR payments to personal IDs. (To show a fixed QR image instead, set `payment.upiQr`.) Daily: open the Sheet, filter Status = *Payment submitted*, match each **UPI transaction ID (UTR)** with your bank/UPI app, and set the row to **Verified** (or **Rejected**).

**Razorpay (instant confirmation):** needs a Razorpay account (KYC done). **Staging first:** do every step below on a *staging* copy (a second Sheet and Apps Script project, Razorpay **Test** keys) and only repeat it on the live script after a full test payment worked there (`DEPLOY.md` has the steps).
1. Razorpay Dashboard → Settings → API Keys → generate **Test** keys first.
2. Apps Script editor → **Project Settings → Script properties** → add `RZP_KEY_ID` and `RZP_KEY_SECRET`. **Never put keys in `config.js`, `Code.gs` or the repo.**
3. **Payment capture must be Automatic** (Dashboard → Account & Settings → Payment capture; check it in Test mode and again in Live mode, they are separate). With Manual capture a payment stays *authorized*, nobody gets a seat, and Razorpay refunds the money after its own window. The script notices and writes `Authorized, not captured — check Razorpay capture settings` after 30 minutes, but the fix is the setting.
4. Redeploy (new version). The "Pay ₹49" button appears automatically once the keys are there.
5. Test with Razorpay's test cards/UPI, check the row turns **Paid** and the email arrives, then swap in **Live** keys (and repeat the capture check).
Turn the UPI option off by setting `ENABLE_UPI: false` in `Code.gs`; turn online payment off by deleting the keys.

**Launch checklist (money):** Razorpay capture = Automatic in Live mode · the five triggers exist and notify you on failure · one real ₹ payment end to end (row Paid, email arrives, the digest next morning) · refund that test payment · delete test rows from the Sheet.

### The Notes column: what each flag means and what to do
The script writes a line in **Notes** only when it needs a human. The daily digest lists the Registration IDs of rows whose Notes contain one of these. **After you have dealt with a row, clear its Notes cell**, or it is listed again tomorrow.

| Notes line | Meaning | What you do |
|---|---|---|
| `Same email as NH-… — check before verifying` | Someone registered again with an email that already had an unpaid row (the person lost their browser tab, or someone else typed the address). | Before setting **Verified** on a UTR row, check the bank amount and the name. Cancel the row that is not the real person. |
| `Same email as NH-… (already paid): possible duplicate, refund one` | A second row for one mailbox was paid after the first. | Refund one payment in Razorpay; set the refunded row to **Cancelled**. |
| `UPI UTR … also submitted: if that payment arrived, refund one` | The person sent a UTR **and** paid on Razorpay. | Look for the UTR in your bank app; if the money arrived, refund one of the two. |
| `UTR also claimed by NH-… — check bank record` | Two rows sent the same UTR (a typo, a shared screenshot, or someone guessing). | Find the UTR in your bank app. Verify the row whose name and amount match; **Reject** the other. |
| `Second payment pay_… — refund` | A second captured Razorpay payment arrived for a row that was already Paid or Verified. | Refund `pay_…` in Razorpay. |
| `Captured payment pay_… needs refund/review` | Money was captured for a Rejected/Cancelled row (or one that cannot move to Paid). | Refund it, or set the row's status right and mark it Paid by hand. |
| `Captured payment pay_… amount N paise differs from the current fee …: check it` | A payment for a different amount than the ₹ fee (the fee was changed after the order was made). | Decide: refund, or accept and set **Verified** by hand. The script never marks it Paid. |
| `Authorized, not captured — check Razorpay capture settings` | Razorpay holds a full-fee payment but has not captured it for 30+ minutes. | Set Payment capture to **Automatic**; capture the payment in the dashboard. The row turns Paid at the next reconcile run. |
| `Replaced order order_… (not found under the current Razorpay keys)` | You switched Razorpay keys (test to live); the row got a fresh order. | Nothing; for your records. |

In **Email sent at**, `sending <time>` means a confirmation is being sent right now (it is retried after 30 minutes if the run died); an empty cell on a Paid/Verified row means it is waiting for the hourly catch-up.

**Confirmation emails** are sent from the Google account that owns the script (Apps Script allows about 100 emails a day on a free account). Set `SEND_CONFIRMATION_EMAIL: false` in `Code.gs` to stop them.

## 4. Run locally
```bash
node tools/dev-server.js
# open http://localhost:8790/register.html  — the whole flow works with the real backend code
# open http://localhost:8790/__sheet        — what would be in the Google Sheet
```
The dev server keeps data in memory only and shows a demo UPI ID. Online payment needs real (test) Razorpay keys, so try it on the deployed site with test keys.

## 5. Deploy
Host on **Netlify** (the repo is connected; pushes to `main` deploy automatically after the tests pass). Netlify publishes only `dist/`, an allow-list that `tools/build-site.js` builds from the pages, `assets/`, the icons and `robots.txt`, so repo files (`tests/`, `tools/`, `apps-script/`, `Form/`, the `.md` docs) are never served, whatever the letter case. `netlify.toml` also adds the security headers (Content-Security-Policy, no framing, HSTS…) and keeps 404 redirects for those paths as a second layer.

**Check after every deploy:**
```bash
curl -sI https://YOUR-SITE/ | grep -i content-security-policy      # header present
curl -s -o /dev/null -w "%{http_code}\n" https://YOUR-SITE/readme.md            # 404 (any letter case)
curl -s -o /dev/null -w "%{http_code}\n" https://YOUR-SITE/APPS-SCRIPT/Code.gs  # 404
```

**Adding a third-party script, font, image host or API?** Add its origin to the Content-Security-Policy in `netlify.toml` **and** the `<meta http-equiv="Content-Security-Policy">` tag in `index.html`, `register.html`, `registered.html` and `404.html` (`node --test tests/` checks they match). The only third parties today are Google Fonts, Apps Script and Razorpay Checkout. Never add `'unsafe-inline'`.

## Privacy and abuse notes
- The Sheet holds personal data (names, emails, phone numbers). Share it only with the people who verify payments; don't download it to shared computers.
- Values are written to the Sheet as plain text; anything starting with `= + - @` is stored with a leading apostrophe so it can never run as a formula (also when exported to Excel).
- Logs (**Apps Script → Executions**) record only outcomes like `created`, `paid`, `rate_limited_email`, never names, emails, phones, tokens or transaction IDs.
- Limits: 5 registrations per email per hour and 60 per minute overall; 5 lookups per email per hour and 60 per minute; 20 payment attempts per registration per hour. Apps Script can't see IP addresses, so the overall limits are global: a flood can briefly block everyone. Switches: `ENABLE_REGISTRATION`, `ENABLE_VERIFY`, `ENABLE_UPI` in `Code.gs`.
- `registered.html?ref=…` only displays what's in its link. Check attendance against the Sheet, not that page.

## Tests
```bash
node --test tests/
```
No packages needed (Node 24, the version CI and Netlify use). The backend tests (`tests/backend/`) run the built `Code.gs` against in-memory fakes of Google's services and Razorpay, so nothing real is touched.

## Community partner tracking links

Each community partner gets its own link, so the Sunday review can count sign-ups per partner.

1. Make the links: `node tools/partner-link.js "GDG Delhi" "Telegram JS Coders"` (add `--csv` for the shared tracker). Each link looks like `https://nonhub.netlify.app/?p=gdg-delhi`.
2. Send each community its own link with the partner kit.
3. A visitor who arrives through a link is remembered for 30 days (the last link they used wins), so a sign-up a few days later is still credited. The code is removed from the address bar, so it isn't passed on when they share the page.
4. Results: the Sheet's **Partner** column on each registration; the **Partners** tab (registrations, paid or verified, payment submitted, pending, and the link), rebuilt every morning by `dailyDigest` or any time by running `partnerReport` in the Apps Script editor; and a "Partners (paid / all)" line in the daily e-mail.

Codes are 2–40 lowercase letters, digits or hyphens. Anything else in a link is ignored (the sign-up still goes through, just without a partner). Don't type into the Partners tab: it is rebuilt each time.

