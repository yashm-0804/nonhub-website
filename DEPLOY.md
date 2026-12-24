# Deploying and rolling back

Two things go live separately: the **site** (Netlify, from this repo) and the **backend** (`apps-script/Code.gs`, pasted into Google Apps Script). Neither is deployed by the other.

## 0. Staging first, and the order of a release

**Staging environment (do this once, then use it before every backend release):**
1. Make a second Google Sheet ("NON HUB staging") with its own Apps Script project: paste `Code.gs`, run `setupSheet`, deploy as a Web app (Execute as: Me, Anyone). Its `/exec` URL is the staging endpoint.
2. Razorpay **Test** keys only, in that project's Script properties (`RZP_KEY_ID`, `RZP_KEY_SECRET`). Check Dashboard → Account & Settings → Payment capture is **Automatic** in Test mode.
3. Add the five triggers to the staging project (README, section 2), then run `dailyBackup` and `dailyDigest` once from the editor and accept the authorisation prompt. Check the digest mail arrives and a hidden `Backup yyyy-MM-dd` tab exists.
4. Point a local copy of `assets/js/config.js` (`counterEndpoint`) at the staging URL, **do not commit it**, and run `node tools/dev-server.js` or a Netlify deploy preview. Walk the flow: register; register again with the same email (the second must succeed, Notes `Same email as NH-…`); pay with a Razorpay test card (row Paid, email arrives); send a UTR; `GET <staging>?action=count` shows the expected `version`.

**Release order (the site and the backend that it needs go together):**
1. Staging passes (above).
2. **Backend first, then site, back to back, in one sitting.** The new page tolerates the old backend and the new backend tolerates the old page, but a long gap is where surprises hide. Do not leave unreleased edits in the Apps Script editor (the triggers run the editor's code).
3. Paste `Code.gs` into the live script → **run `setupSheet`** (it is safe to repeat and changes nothing when the columns are right; run it before deploying so the Sheet matches the code, and run it again if you forgot) → **Deploy → Manage deployments → Edit → New version** (section 1) → check `?action=count` shows the new `version`.
4. Merge the site change to `main` (Netlify publishes after the tests pass).
5. Add or check the five triggers on the live project (section 1, step 5), then do the launch checklist (section 4).


## 1. How a change reaches production

### Site (Netlify)

1. Work on a branch and open a pull request into `main`. GitHub Actions (`.github/workflows/ci.yml`) runs `node --test` and a gitleaks scan. Do not merge on red.
2. Merge to `main`. Netlify builds on every push to `main`.
3. The build command in `netlify.toml` is `node --test && node tools/build-site.js` (Node 24, pinned). If any test fails, the build fails and **the previous deploy stays live**. If it passes, `tools/build-site.js` copies only the allow-listed files (the four pages, `assets/`, the icons, `robots.txt`) into `dist/`, and Netlify publishes `dist/`. Repo-only files (`tests/`, `tools/`, `apps-script/`, `Form/`, `.github/`, the `.md` docs, `netlify.toml`) are never in `dist/`, so they cannot be served in any letter case; the 404 redirects in `netlify.toml` stay as a second layer. A new page or top-level file must be added to `FILES` in `tools/build-site.js` (the tests check every page's local links resolve inside `dist/`).
4. Check the deploy log in Netlify (Deploys tab) shows the tests passing, then open the live site and `register.html`.

### Backend (`apps-script/Code.gs`)

Code.gs is **not** deployed by git, and it is **generated**: the source is `apps-script/src/*.gs`, and `node tools/build-gs.js` concatenates it into the one file `apps-script/Code.gs` (the tests fail if the committed `Code.gs` is not a fresh build). Deploying is still just pasting that one file. After the site change that depends on it is merged (or before, if the site tolerates both):

1. Open the Apps Script project. Replace the editor's `Code.gs` with the repo's file from the commit you are releasing. Save.
2. **Deploy -> Manage deployments -> pencil (Edit) on the existing web-app deployment -> Version: New version.** Edit the existing deployment; do not create a new deployment, because that changes the `/exec` URL that `assets/js/config.js` points at.
3. In the **version description** write the git commit: `git <short-sha> <date> <one-line summary>` (get it with `git rev-parse --short HEAD`). This is the only record of which commit is live.
4. Click Deploy. Check `GET <exec-url>?action=count` returns `{"ok":true,"count":N}`.
5. Triggers (`onSheetEdit`, `reconcilePayments` every 15 min, `sendPendingEmails` hourly, `dailyBackup` 2am to 3am, `dailyDigest` 8am to 9am; all need *Failure notification: Notify me immediately*): the trigger dialog's "which deployment should run" can default to **Head**, the editor's saved code, not the pinned version. After step 1 the triggers already run the new code, before step 2 the web app does not. Do steps 1 and 2 back to back, and never leave unreleased edits in the editor.

## 2. How to roll back

### Site (Netlify)

Fastest, no git needed (under a minute):

1. Netlify -> the site -> **Deploys**.
2. Open the last good deploy -> **Publish deploy**. This pins production to that deploy and **stops auto-publishing** new builds.
3. Fix forward in git (revert or correct the commit on `main`), confirm the new deploy is good, then use **Deploys -> Start auto publishing** to resume.

Alternative: `git revert <sha>` on a branch, merge through CI.

### Backend (Apps Script)

1. Apps Script -> **Deploy -> Manage deployments -> Edit** on the web-app deployment.
2. In **Version**, pick the previous version (find it by the commit in its description) -> Deploy. The `/exec` URL does not change.
3. Paste the matching old `Code.gs` back into the editor too (`git show <old-sha>:apps-script/Code.gs`), so the triggers (which may run Head) match the pinned version. Record the rollback in a new version description if you create one.
4. Check `?action=count` (the `version` should be the old one). Data in the Sheet is not rolled back by this; fix rows by hand if the bad version wrote them. The Registrations layout has not changed since r2, so an older `Code.gs` reads the same Sheet.
5. Leftovers a rollback does not remove: hidden `Backup yyyy-MM-dd` tabs (harmless; delete by hand), the Script Property `OPS_STATE` (counters only), and the triggers for functions the old version does not have (`dailyBackup`, `dailyDigest`: delete those two triggers or the trigger-failure e-mails will start).
6. To restore data after a bad edit, unhide the newest `Backup …` tab and copy its rows back into **Registrations**.

Apps Script keeps at most 200 versions per project; delete old ones if you hit the cap.

## 3. GitHub settings for the owner to switch on

These are repository settings; nothing in this repo changes them. (Settings -> ...)

1. **Branch protection / ruleset on `main`** (Settings -> Branches, or Rules -> Rulesets): require a pull request before merging; require status checks to pass, selecting `test` and `gitleaks` (they appear after the workflow has run once); block force pushes and deletion. Add yourself as a bypass only if you accept the risk of pushing straight to production.
2. **Secret scanning and push protection** (Settings -> Code security): enable both. Free on public repos.
3. **Disable GitHub Pages** (Settings -> Pages -> Source: None). Netlify is the host; the Pages copy has no security headers (SEC-5).
4. Optional: enable Dependabot alerts, and require a signed-in 2FA account for all collaborators.

Also in Netlify (Site configuration -> Build & deploy): leave "Build settings" blank so `netlify.toml` is the single source of truth, and keep deploy notifications on so a failed gate is visible.

## 4. Launch checklist (payments)

- [ ] Razorpay Dashboard → Account & Settings → **Payment capture = Automatic**, checked in **Live** mode as well as Test (they are separate). With Manual capture payments stay *authorized* and nobody gets a seat.
- [ ] Live keys are in the **live** Apps Script project's Script properties only (never in the repo, `config.js` or the staging project).
- [ ] The five triggers exist on the live project and failure notifications are on.
- [ ] One real ₹ payment end to end: row **Paid**, the confirmation email arrives, then the next morning's digest shows it. Refund that payment and delete the test rows.
- [ ] `?action=count` on the live URL shows the expected `version`.
- [ ] `config.js` `upiId` is the right account (it decides where money goes).

## 5. Known limits

- Nothing stops a bypassed or admin push to `main` until branch protection (3.1) is on; the Netlify test gate only checks the tests, not who pushed.
- Changing `upiId` or `upiQr` in `assets/js/config.js` changes where money goes. Review any diff touching it with extra care.

## Cost safety (bandwidth bills, runaway usage)

What can cost money, and what stops it:

| Service | Can it bill us automatically? | Guard |
|---|---|---|
| **Netlify** (hosting) | **Depends on the plan.** Credit-based Free plan (accounts created on/after 4 Sep 2025): never billed; when the 300 monthly credits run out (≈15 GB of bandwidth at 20 credits/GB) the site is **paused** until next month. **Legacy** Free/Starter/Pro (older accounts): reaching a usage limit **automatically upgrades the plan or buys an extra usage package**, and there is no spend limit. | Check the plan: Netlify → Team → Billing. On a legacy plan, switch to the credit-based Free plan (or Personal with auto-recharge OFF) so a traffic spike pauses the site instead of billing. Turn on usage notification emails. `netlify.toml` rate-limits every visitor to 600 requests/min (429 above that). Pages are tiny (≤7 KB compressed); the share image is 26 KB and cached for a week. |
| Google Apps Script + Sheets | No. Consumer quotas are hard caps (e.g. 100 emails/day, 20,000 URL fetches/day); nothing is billed. | Do **not** link the script's Google Cloud project to a billing account. |
| Razorpay | Only per successful payment (their fee). | — |
| GitHub | No (public repo, free Actions minutes). | — |

If a spike happens: Netlify dashboard → Analytics/Usage to see the source; the rate limit already answers floods with 429; if the plan is credit-based the worst case is a paused site (no bill). Re-check this table if you change plans or add any paid service (SMS, WhatsApp API, a database, Cloud Functions): set a hard cap, not just a budget alert — alerts only alert.

## Messages and consent

Students agree on the register form to **event messages only** (confirmation, joining link, schedule) by email and WhatsApp — "No promotions". Don't send marketing or add people to broadcast lists without a separate opt-in. WhatsApp groups show every member's number to the others: prefer a broadcast/community announcement channel for the joining link.

## Warm up after every backend deploy

The first request to a newly deployed Apps Script version can take ~20 s (cold start; seen on staging 2026-12-18). Right after "Deploy → new version", open the web app URL once (or `curl -sL "<web app URL>"`) and check it returns the new `version`, so the first student doesn't wait. The site waits up to 35 s per request; if a request still times out, the registration may have gone through — the page tells people to check their status before trying again, and a second attempt with the same email is flagged in the Sheet ("Same email as NH-…").

## Partner column (added 2026-12-20)

The backend that records community partners adds a **Partner** column. After pasting the new `Code.gs`, run `setupSheet` once (it moves existing data into the new layout and keeps a backup tab), then deploy the new version. `partnerReport` creates the **Partners** tab on first run.

