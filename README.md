# NON HUB — workshop website

> **Studio-layout version.** A copy of the NON HUB site restructured after an agency-style reference, in the NON HUB palette: a top bar with menu, centred logo and live IST time; a centred condensed headline (Anton) with floating artwork drawn in SVG; a label column beside two-tone statements; a stats row and "Built for" chips; a horizontal Masters gallery; one lime panel with an accordion for the tracks and takeaways; an agenda schedule; a one-question-at-a-time FAQ (a plain list without JavaScript); and a large wordmark footer. Same content, config and scripts; the first screen still fits one viewport.

Static site (HTML/CSS/JS, no build step) for **NON HUB**, a Nexus of Nerds mentorship programme where college students learn from **Masters**: founders who have built startups and professionals with real experience in their field.

**Flow:** `index.html` → **Register** → Google Form (details + payment) → form's confirmation link → `registered.html`.

```
index.html            Landing page (hero, counter, Masters, tracks, agenda, takeaways, FAQ)
registered.html       Confirmation page shown after the form is submitted
assets/js/config.js   ← every editable detail lives here (form link, date, fee, seats…)
assets/js/main.js     Counter, countdown, nav, scroll effects
assets/js/ui-sound.js Soft hover / click / scroll sound effects
assets/js/enter.js    First-screen entrance (runs once on load)
assets/css/style.css  Styles (Nexus of Nerds palette: #E7FC47 lime, #219841 green, #131212 ink)
apps-script/Code.gs   Google Apps Script that serves the live count and the email lookup
assets/img/non-mark.svg      Logo mark (vector redraw of the Nexus of Nerds mark, no wordmark); nonhub-mark.svg is the favicon tile and nonhub-og.png the 512px link-preview image
```

**Design notes**
- The first screen (hero, Register button, counter, scrolling tape) is sized in viewport-height units (`--u` = `1svh`, falling back to `1vh`), so it fills exactly one screen on any laptop or phone. Change spacing there with `calc(var(--u) * n)`, not pixels.
- Logo: the Nexus of Nerds mark (two interlocking N shapes in a diamond) in its own green, without the "Nexus of Nerds" text. It is a vector redraw from a screenshot: replace assets/img/non-mark.svg and the inline <svg class="brand__mark"> with the official file if you have one.
- Sound effects (`assets/js/ui-sound.js`, synthesised in the browser, no audio files): a faint blip when hovering buttons and links, a soft "tock" on click, an airy shimmer when hovering the entry pass, very quiet ticks while scrolling, and a gentle chime when a new section comes into view. Browsers only allow sound after the visitor's first click, tap or key press. The speaker button in the nav mutes them, and the choice is remembered. Set `soundEffects: false` in `config.js` to remove them entirely. Change the overall volume with `master.gain.value` in `ui-sound.js`.
- Interactive touches: cursor spotlight on cards (`data-spot`), a glow on the entry pass, buttons that lift on hover and press on click, menu link highlighting for the section in view, and a one-time entrance for the first screen (`assets/js/enter.js`). A Pause motion button in the nav stops the tape and every other loop (the choice is remembered). Hover effects are off on touch screens, and all motion is off for people who turn on "reduce motion".
- Layout rules (from the taste-skill polish): one container and one 12-column grid line shared by every split; each section after the first screen is one screen tall on desktop with its heading at the top; one heading size per level; one button height; no tilt and no fade-in-on-scroll. The close and the footer share one lime screen.

## 1. Fill in the details
Open `assets/js/config.js` and replace every line marked `PLACEHOLDER`: form link, date/time, venue, fee, seat limit.

**Announcing Masters:** add each one to `masters` in `config.js` (name, role, focus, optional photo and LinkedIn link). Until the list has entries, the page shows "Revealing soon" cards. Put photos in `assets/img/masters/` (landscape 16:10 images work best).

## 2. Google Form setup
1. Build the form (name, email, **phone** (the lookup checks its last 4 digits, so the header must contain "phone"), college, track: Engineer / Entrepreneur, payment UPI/QR + transaction ID or screenshot).
   - **Format the phone column as Plain text** in the Sheet (Format → Number → Plain text). If it is left as a number, Google shows it as `9.12346E+09` and the lookup can no longer read the last 4 digits — it then safely refuses to match (logged as `phone_misformatted`) rather than guess.
2. **Settings → Responses → Collect email addresses → Verified** (requires Google sign-in, so nobody can register under someone else's email; the lookup uses this column).
3. **Responses → Link to Sheets** to create the responses spreadsheet.
4. **Settings → Presentation → Confirmation message**, paste:
   ```
   ✅ Form submitted! Tap here to see your NON HUB confirmation: https://YOUR-SITE/registered.html
   ```
   Google Forms cannot redirect automatically to an outside website; the link in the confirmation message is the supported way to send people back. Links in that message are clickable.

## 3. Live registration counter
1. Open the responses Sheet → **Extensions → Apps Script**, paste `apps-script/Code.gs`, save.
2. **Deploy → New deployment → Web app** — *Execute as: Me*, *Who has access: Anyone* → Deploy → authorise.
3. Copy the web app URL (ends in `/exec`) into `counterEndpoint` in `config.js`.
4. Optional: **Triggers → Add trigger → `clearCountCache`, From spreadsheet, On form submit** so the count updates instantly (otherwise within 30 s).

Test it: open `YOUR_EXEC_URL?action=count` in a browser — you should see `{"ok":true,"count":N}`.

After **any** change to `Code.gs`, redeploy (**Deploy → Manage deployments → Edit → New version**); the live URL keeps serving the old version until you do.

Without an endpoint the site shows `fallbackCount` from `config.js`, so you can also update the number by hand. Set `fallbackCount` to a realistic number: if the live endpoint is ever flooded or hits its Google daily quota, the counter falls back to it automatically (the lookup is unaffected in code but may be throttled — see below).

**Counting only paid registrations (recommended):** the Google Form is public, so anyone can submit it repeatedly. By default every non-empty row is counted, so spam inflates the number and can even flip the site to "Seats full — join the waitlist", discouraging real students. To prevent this:
- Add a column such as `Payment Status`, mark rows `Verified` after checking payment, then set `STATUS_HEADER: 'Payment Status'` and `COUNT_ONLY_STATUS: 'Verified'` in `Code.gs` and redeploy (**Deploy → Manage deployments → Edit → New version**). Only verified rows then count, so unpaid spam never moves the number. The confirmation-page lookup also shows each person their payment status.
- In the Form: **Settings → Responses → Limit to 1 response** (requires sign-in) and, if abuse appears, turn on the Form's CAPTCHA.

### Abuse and availability notes
- **Lookup throttling (by design):** lookups are capped at 5 per email per hour and 60 per minute overall, in a rolling window. Because Apps Script can't see caller IPs, the 60/min cap is global — a determined attacker sending 60+/min can make the lookup briefly unavailable for everyone. The data is low-sensitivity and registration (via the Form) is unaffected, so this is accepted. If it is ever abused, set `ENABLE_VERIFY: false` in `Code.gs` and redeploy to switch the lookup off.
- **Counter endpoint:** `?action=count` is cached (30 s) so floods don't hammer the Sheet. A flood can still consume the Google Apps Script daily invocation quota; no in-script limit can prevent that (the invocation is already counted). If the endpoint is exhausted, the site simply shows `fallbackCount`, so keep that value sensible.
- **Watch the logs:** a burst of `rate_limited_*`, `not_found`, or `phone_misformatted` entries under **Apps Script → Executions** means someone is probing or the phone column is mis-formatted.

## 4. Run locally
```bash
python3 -m http.server 8080
# open http://localhost:8080
```

## 5. Deploy
Host on **Netlify** (connect the Git repo, or drag the folder in). `netlify.toml` adds the security headers (Content-Security-Policy, no framing, HSTS…) and returns 404 for repo-only files (`tests/`, `apps-script/`, `SECURITY_AUDIT.md`, `README.md`, `.git/`). After deploying, update the confirmation message link in the Google Form.

**Check after every deploy** (both must hold; if not, connect the Git repo instead of drag-and-drop):
```bash
curl -sI https://YOUR-SITE/ | grep -i content-security-policy      # header present
curl -s -o /dev/null -w "%{http_code}\n" https://YOUR-SITE/SECURITY_AUDIT.md   # 404
```

**Adding a third-party script, font, image host or API?** Add its origin to the Content-Security-Policy in `netlify.toml` **and** the `<meta http-equiv="Content-Security-Policy">` tag in `index.html`, `registered.html` and `404.html` (`node --test tests/` checks they match). Never add `'unsafe-inline'`; put new scripts and styles in files, not in the HTML.

HSTS starts at one day (`max-age=86400`). After a week with no HTTPS problems, raise it to `max-age=31536000` in `netlify.toml`.

## Notes
- `registered.html` can be opened by anyone who has the link — that's unavoidable with Google Forms, so it proves nothing. At check-in, check people against the Sheet.
- The lookup on that page needs the email **and** the last 4 digits of the phone number from the form. A wrong number gets the same "not found" answer as an unknown email, so the lookup can't be used to find out who registered. It returns only "registered or not", the first name, and the status column — nothing else from the form.
- Lookups are limited to 5 per email per hour and 60 per minute overall (`VERIFY_MAX_*` in `Code.gs`). Each lookup's outcome (never the email) is logged under **Apps Script → Executions**; a burst of `rate_limited_*` or `not_found` entries means someone is probing.
- To switch the lookup off, set `ENABLE_VERIFY: false` in `Code.gs` and redeploy. `enableEmailCheck: false` in `config.js` only hides the box.

## Security tests
```bash
node --test tests/
```
No packages needed (Node 18+). See `SECURITY_AUDIT.md` for the audit and what each test covers.
- The logo in the nav is an SVG redraw of the Nexus of Nerds mark; swap in the official SVG if the design team has one.
