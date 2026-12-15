# NON HUB website: security audit ledger

Branch: `security-hardening` (base `main` @ `3bdbb15`). This file holds no secret values.
Last updated: 2026-12-12. Phase status: **Phase 4 complete (Batches 1–4).** Approved 2026-12-12: lookup option (a) email + last 4 phone digits; host = Netlify. B8 (no contact given) and B9 (not chosen) deferred.

## Scope and stack (verified by reading every tracked file)

| Layer | What it is | Evidence |
|---|---|---|
| Frontend | Static HTML/CSS/vanilla JS, no build step, no package manager, no dependencies | `index.html`, `registered.html`, `assets/js/*.js`, no `package.json` or lockfile |
| Backend | Google Apps Script web app bound to the Form-responses Sheet; deployed "Execute as: Me, Who has access: Anyone" | `apps-script/Code.gs`, `README.md:41` |
| Data | Google Form → Sheet: name, email, phone, college, track, UPI transaction ID / payment screenshot | `README.md:30` |
| Auth | None (public site, anonymous endpoint) | `Code.gs:25-33` |
| Payments | Manual: UPI payment inside the Google Form, checked by hand against the Sheet | `README.md:30,49` |
| Third parties | Google Fonts (CSS + fonts), Google Forms, Google Calendar and WhatsApp share links | `index.html:13-15`, `registered.html:95,101` |
| Hosting | Not decided yet (README suggests Netlify / Vercel / GitHub Pages); no headers config in repo | `README.md:58` |
| CI/CD | None | no `.github/` |
| Secret scan | gitleaks 8.30.1 on git history and working tree: no leaks | `gitleaks git --redact .`, `gitleaks dir --redact .` |

### Entry points
| # | Entry point | Caller | Notes |
|---|---|---|---|
| E1 | `GET <exec>?action=count` (and any unknown action) | anonymous | `Code.gs:29`, cached 30 s in CacheService |
| E2 | `GET <exec>?action=verify&email=` | anonymous | `Code.gs:28,54-78`, uncached full-sheet read per call |
| E3 | `clearCountCache()` | on-form-submit trigger only (not web-reachable) | `Code.gs:102` |
| E4 | Lookup form on `registered.html` | browser | `registered.html:60-64,116-142` |

## Findings register

| ID | Sec | Severity | Conf | Title | Location | Status |
|---|---|---|---|---|---|---|
| A1 | A | MEDIUM | 9 | Anonymous registration and PII lookup by email, with no second factor, no rate limit and no server-side off switch | `Code.gs:28,54-78`; `registered.html:116-142`; `config.js:29`; `README.md:61-62` | FIXED (Batch 1) |
| B1 | B | MEDIUM | 8 | No rate limiting or abuse logging on the Apps Script endpoint; each verify call reads the whole sheet | `Code.gs:25-33,54-85` | FIXED (Batch 1) |
| B2 | B | MEDIUM | 9 | No security headers at all: no CSP, no frame-ancestors / X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy or HSTS; no host headers file | repo root (no `_headers` / `vercel.json` / meta CSP) | FIXED (Batch 3) |
| B3 | B | LOW | 9 | Inline script and inline `style=` attributes block a strict CSP | `registered.html:80-144`; 7 `style=` attrs (`index.html:136,253,352`; `registered.html:28,34,59,61`) | FIXED (Batch 3) |
| B4 | B | LOW | 9 | Apps Script lacks `@OnlyCurrentDoc`, so the owner-run web app gets the full Spreadsheets scope (all of the owner's sheets), not just this one | `Code.gs:1-13` | FIXED (Batch 1) |
| B5 | B | LOW | 9 | The payment-status colour check uses a substring regex: "Unverified", "Not paid" and "Unpaid" show the green "ok" style | `registered.html:128` | FIXED (Batch 2) |
| B6 | B | LOW | 7 | The lookup form has no `action` or `method` and is visible without JS, so a no-JS submit puts the email in the page URL (host logs, history) | `registered.html:60-64` | FIXED (Batch 2) |
| B7 | B | LOW | 9 | `.gitignore` is missing `.env*`, `.clasp.json`, `.clasprc.json`, `.claude/`, `.cursor/`, `.mcp.json` | `.gitignore:1-4` | FIXED (Batch 4) |
| B8 | B | LOW | 9 | No `/.well-known/security.txt` (RFC 9116) | repo root | DEFERRED: needs a contact email from the owner |
| B9 | B | INFO | 8 | Google Fonts sends every visitor's IP to Google; SRI isn't possible on the dynamic CSS. Self-hosting removes both issues | `index.html:13-15`, `registered.html:10-12` | DEFERRED: owner did not opt in |

### Red-team findings (adversarial stress test, 2026-12-12)
Run locally against the hardened code via the test harness; no live service touched. See `git log` Batch 5.

| ID | Severity | Title | Evidence | Status |
|---|---|---|---|---|
| R1 | MEDIUM | Numeric/scientific phone display (`9.12346E+09`) gave a wrong last-4, locking out the owner and letting a guessed value match | probe A7; `Code.gs` verify loop | FIXED (Batch 5): fail closed on `[eE]`, log `phone_misformatted`, README "format as Plain text" |
| R2 | MEDIUM | Form spam inflates the count and can force "Seats full", deterring real signups | probe B5/B6; `main.js:131` | FIXED (Batch 5, guidance): recommend `COUNT_ONLY_STATUS:'Verified'` + Form "limit to 1 response"/CAPTCHA |
| R3 | LOW | Rate-limit burst across the clock-hour boundary (10 attempts in ~35 s) | probe A4 | FIXED (Batch 5): rolling 2-bucket window (`slideOk_`) |
| R4 | LOW/ACCEPTED | Global 60/min lookup cap is a DoS lever (no per-IP in Apps Script) | probe A5 | ACCEPTED: documented; `ENABLE_VERIFY:false` kill-switch |
| R5 | LOW/ACCEPTED | `?action=count` flood can burn the Apps Script daily invocation quota | probe A6 | ACCEPTED: in-script limit can't help (invocation already counted); client degrades to `fallbackCount`; documented |
| R6 | LOW/OPS | Formula/CSV injection lives in the Sheet (name field); risk only on Excel export | probe B2 | ACCEPTED: README already says open exports in Sheets |

**Held (verified by probe):** email-only enumeration blocked; 10,000-PIN brute-force blocked (~84 days/email); case/alias rate-limit bypass blocked; email-regex ReDoS safe (0.3 ms/100k chars); stored XSS via firstName/status blocked (textContent + CSP); open redirect in share/calendar links safe; no user-fed dangerous client sinks (the one `.src` is the config-sourced Masters photo); fail-closed when the lock is unavailable. CSRF/prototype-pollution/POST: not applicable.

Excluded after falsification (confidence ≤ 6, or neutralised): DOM XSS via `firstName` / `status` / `error` (all rendered with `textContent`, `registered.html:124-140`); `btn.innerHTML` (`ui-sound.js:129`, a static literal); `m.link`, `m.photo`, `data-config` (developer-controlled config, not attacker input); `location.pathname` in share/calendar text (same-origin and `encodeURIComponent` / `URLSearchParams` encoded); `forms.gle` placeholder takeover (Google-issued, can't be claimed); `localStorage` (only the count and the sound preference).

## Remediation batches (Phase 4: done)
- **Batch 1:** A1, B1, B4 (Apps Script access control, throttling, least privilege) and README corrections.
- **Batch 2:** B5, B6 (lookup UI integrity, no PII in URL); fetch `r.ok` check.
- **Batch 3:** B2, B3 (externalise the inline script, replace `style=` with classes, add the host headers file and a meta-CSP fallback).
- **Batch 4:** B7, B8, (B9 optional), README / privacy notes.

## Owner actions still open (outside the repo)
1. **Redeploy the Apps Script** (Deploy → Manage deployments → Edit → New version). Until then the live endpoint runs the old, unprotected lookup. The form's phone question header must contain "phone".
2. After the first Netlify deploy, run the two `curl` checks below.
3. Section C checks:
   - Form "Collect email addresses" set to **Verified**.
   - Sheet, script and Drive (payment screenshots) not shared as "Anyone with the link".
   - 2-step verification on the owner's Google account.
   - SPF / DKIM / DMARC (`p=quarantine` or stricter) on nexusofnerds.in.
   - HTTPS enforced and no dangling CNAME if the subdomain is retired.
   - Check-in done against the Sheet, never against registered.html.
   - Privacy notice and a deletion date for form data (India DPDP Act); open CSV exports in Sheets, not Excel.
4. Optional: give a contact email for `security.txt` (B8); decide on self-hosting fonts (B9); raise HSTS to 1 year after a week.

## Verification commands
```bash
node --test tests/                      # added in Phase 4 (node:test + node:vm, no new packages)
gitleaks git --redact --no-banner .     # secret scan, history
gitleaks dir --redact --no-banner .     # secret scan, working tree
python3 -m http.server 8080             # local check; then load the pages and confirm no CSP console errors
curl -sI https://YOUR-SITE/ | grep -i content-security-policy                     # after deploy
curl -s -o /dev/null -w "%{http_code}\n" https://YOUR-SITE/SECURITY_AUDIT.md     # after deploy: 404
```

## Change log
- 2026-12-12: Phases 1–3 done; ledger created. No application files changed.
- 2026-12-12: Batch 1. `Code.gs`: email + last-4-digit check (wrong digits = same answer as an unknown email), server `ENABLE_VERIFY` switch, rate limits of 5 per email per hour and 60 per minute (CacheService + LockService, fail closed, hashed keys), outcome-only logging, generic errors, `@OnlyCurrentDoc`. `registered.html`: digits field and rate-limit message. README and `config.js` comments corrected. Tests: `tests/apps-script.test.js` (19; 13 failed before the fix, all pass after). **Needs redeploy in Apps Script (new version) to take effect.**
- 2026-12-12: Batch 2. Moved the inline script to `assets/js/registered.js` unchanged (the regression tests pass on it; this is also the first half of B3). Payment status uses an exact allowlist, so "Unverified" and "Not paid" no longer show green (B5). The lookup box ships `hidden` and JS shows it, so a no-JS submit can't put the email in the URL (B6). HTTP errors are treated as errors. The inline grid styles became the `.confirm__grid--single` class. Tests: `tests/registered.test.js` (12; 5 failed before the fix). Suite: 31/31.
- 2026-12-12: Batch 3 (Netlify). `netlify.toml`: CSP (`script-src 'self'`, no unsafe-inline/eval, `frame-ancestors 'none'`, `object-src 'none'`, connect-src limited to self + the Apps Script hosts), nosniff, X-Frame-Options DENY, Referrer-Policy, Permissions-Policy, COOP, HSTS staged at 1 day, X-Robots-Tag noindex on registered.html. Forced 404 for `.git/`, `tests/`, `apps-script/`, `SECURITY_AUDIT.md`, `README.md`, `netlify.toml`, `.gitignore` (these would otherwise be published). New `404.html`. Meta-CSP fallback on all pages (without frame-ancestors). All 7 inline `style=` attributes (plus 1 added in Batch 1) replaced by classes (B3). Tests: `tests/headers.test.js` (8; failed before). Suite: 39/39. Browser check (Chrome, local server): all 3 pages render, fonts load, zero CSP violations on load; computed styles match the old inline values; an injected inline script and a fetch to an off-list host were blocked; Apps Script host not blocked. **[EXTERNAL VERIFICATION REQUIRED]** after the first Netlify deploy: `curl -sI` shows the CSP header and `/SECURITY_AUDIT.md` returns 404.
- 2026-12-12: Batch 4. `.gitignore` now covers `.env*` (except `.env.example`), keys, `.clasp*.json`, `.netlify/`, `.claude/`, `.cursor/`, `.codex/`, `.gemini/`, `.mcp.json` (B7). Tests: `tests/repo-hygiene.test.js` (2; 1 failed before). Suite: 41/41. gitleaks on full history and working tree: no leaks. B8 and B9 deferred (see register).
- 2026-12-12: Batch 5 (red-team fixes). R1: verify fails closed on a scientific-notation phone value (no false match) and logs `phone_misformatted`; README says format the phone column as Plain text. R3: rolling 2-bucket sliding window (`slideOk_`) replaces the fixed window, killing the boundary burst (probe A4: 10→5). R2/R4/R5: README "Abuse and availability notes" + `COUNT_ONLY_STATUS` recommendation in `Code.gs`; #3 deliberately not given an in-script throttle (ineffective against invocation-quota, would be security theater). Tests: +6 in `tests/apps-script.test.js`; 2 reset tests updated for rolling semantics (stronger, not weaker). Suite: 46/46. Probes A4 and A7 re-run: now OK / fail-closed. gitleaks: clean.
- 2026-12-15: **On-site registration + payments (new attack surface).** The Google Form is replaced by `register.html` + `assets/js/register.js`, backed by new `doPost` actions in `Code.gs` (`register`, `order`, `confirm`, `utr`). The Sheet is the database. Controls:
  - Server-side validation of every field (allowlists for choices, Indian-mobile check, length caps), honeypot, body-size cap (8 KB), generic errors; control/bidi characters stripped; every Sheet write goes through `cell_()` so values starting with `= + - @` are stored inert (closes R6 for new data).
  - Writes and seat/duplicate checks run under `LockService` (fail closed). Rate limits: 5 registrations/email/hour, 30/min overall, 20 payment attempts/registration/hour (same rolling window as lookups).
  - Each registration returns a random token once; only its SHA-256 is stored, compared in constant time. `order`/`confirm`/`utr` require ID + token, so nobody can attach a payment or UTR to someone else's registration. Re-registering a pending email rotates the token.
  - Razorpay: keys only in Script properties (never in code or repo); the order amount is fixed server-side (`FEE_INR`); `confirm` checks the stored order ID and the HMAC-SHA256 signature (constant time); `reconcilePayments` (time trigger) marks captured full-fee payments Paid if the browser never confirmed. Apps Script can't read webhook headers, so webhooks are deliberately not used.
  - UPI: a UTR can be used once across all rows; UPI rows stay `Payment submitted` (not counted) until a human sets `Verified`.
  - Counter counts only `Paid` + `Verified` (closes R2). Logs are outcome-only (tested: no names, emails, phones, tokens, secrets). `registered.html?ref=&s=` shows only an ID pattern and a status word.
  - CSP opened only for Razorpay Checkout: script-src `checkout.razorpay.com`, `cdn.razorpay.com`; frame-src `api.razorpay.com`, `checkout.razorpay.com`; connect-src `api.razorpay.com`, `lumberjack.razorpay.com`. COOP relaxed to `same-origin-allow-popups` (Razorpay pop-ups); Permissions-Policy `payment=(self "https://api.razorpay.com")`. `/tools/*` and `/Form/*` return 404.
  - Tests: `tests/registration.test.js` (32), `tests/form-contract.test.js` (8), header tests updated for the new pages/policy. Suite: 87/87.
  - **[EXTERNAL VERIFICATION REQUIRED]** Razorpay Checkout under this CSP needs a real test-mode run (test keys) on the deployed site; watch the console for CSP violations and add only the exact host reported. NON HUB is online, so `SEAT_LIMIT` is 0 (no cap); the Sheet now holds more personal data (college, goals, links): keep it unshared and set a deletion date (DPDP Act).
- 2026-12-15: **Shorter form + UPI QR.** The form is now one page and collects less personal data: name, email, WhatsApp number, college, degree, year, track, terms. City, branch, stage, LinkedIn, GitHub, "heard about us" and the updates opt-in were removed from the page, the server (`validate_`) and the Sheet columns; extra keys sent by a client are ignored (tested). New `assets/js/qr.js` draws a per-registration `upi://pay` QR in-house (no third-party script, so the CSP is unchanged); it builds the SVG with `createElementNS` only (tested: no innerHTML, inline styles or eval). The QR carries only the public UPI ID, payee name, fixed fee and registration ID, with no personal data. `tests/qr.test.js` (6) reads every symbol back with an independent decoder; the macOS QR reader decoded 38/38 generated codes and the code rendered on the live page. Suite: 91/91.
