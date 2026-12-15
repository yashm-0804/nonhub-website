# Deploying and rolling back

Two things go live separately: the **site** (Netlify, from this repo) and the **backend** (`apps-script/Code.gs`, pasted into Google Apps Script). Neither is deployed by the other.

## 1. How a change reaches production

### Site (Netlify)

1. Work on a branch and open a pull request into `main`. GitHub Actions (`.github/workflows/ci.yml`) runs `node --test tests/` and a gitleaks scan. Do not merge on red.
2. Merge to `main`. Netlify builds on every push to `main`.
3. The build command in `netlify.toml` is `node --test tests/` (Node 24, pinned). If any test fails, the build fails and **the previous deploy stays live**. If it passes, Netlify publishes the repo root (`publish = "."`). The build adds no files, so what is served is the repo as committed. Repo-only paths (`/tests/*`, `/tools/*`, `/apps-script/*`, `/.git/*`, `/Form/*`, markdown files, `netlify.toml`) return 404 through the redirects in `netlify.toml`.
4. Check the deploy log in Netlify (Deploys tab) shows the tests passing, then open the live site and `register.html`.

### Backend (`apps-script/Code.gs`)

Code.gs is **not** deployed by git. After the site change that depends on it is merged (or before, if the site tolerates both):

1. Open the Apps Script project. Replace the editor's `Code.gs` with the repo's file from the commit you are releasing. Save.
2. **Deploy -> Manage deployments -> pencil (Edit) on the existing web-app deployment -> Version: New version.** Edit the existing deployment; do not create a new deployment, because that changes the `/exec` URL that `assets/js/config.js` points at.
3. In the **version description** write the git commit: `git <short-sha> <date> <one-line summary>` (get it with `git rev-parse --short HEAD`). This is the only record of which commit is live.
4. Click Deploy. Check `GET <exec-url>?action=count` returns `{"ok":true,"count":N}`.
5. Triggers (`reconcilePayments`, `onSheetEdit`): the trigger dialog's "which deployment should run" can default to **Head**, the editor's saved code, not the pinned version. After step 1 the triggers already run the new code, before step 2 the web app does not. Do steps 1 and 2 back to back, and never leave unreleased edits in the editor.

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
4. Check `?action=count`. Data in the Sheet is not rolled back by this; fix rows by hand if the bad version wrote them.

Apps Script keeps at most 200 versions per project; delete old ones if you hit the cap.

## 3. GitHub settings for the owner to switch on

These are repository settings; nothing in this repo changes them. (Settings -> ...)

1. **Branch protection / ruleset on `main`** (Settings -> Branches, or Rules -> Rulesets): require a pull request before merging; require status checks to pass, selecting `test` and `gitleaks` (they appear after the workflow has run once); block force pushes and deletion. Add yourself as a bypass only if you accept the risk of pushing straight to production.
2. **Secret scanning and push protection** (Settings -> Code security): enable both. Free on public repos.
3. **Disable GitHub Pages** (Settings -> Pages -> Source: None). Netlify is the host; the Pages copy has no security headers (SEC-5).
4. Optional: enable Dependabot alerts, and require a signed-in 2FA account for all collaborators.

Also in Netlify (Site configuration -> Build & deploy): leave "Build settings" blank so `netlify.toml` is the single source of truth, and keep deploy notifications on so a failed gate is visible.

## 4. Known limits

- Nothing stops a bypassed or admin push to `main` until branch protection (3.1) is on; the Netlify test gate only checks the tests, not who pushed.
- Changing `upiId` or `upiQr` in `assets/js/config.js` changes where money goes. Review any diff touching it with extra care.
- This file and `.github/` sit in the publish root. If they should not be public, add 404 redirects for `/DEPLOY.md` and `/.github/*` to `netlify.toml` and `tests/headers.test.js`.
