# Set up LeadsHunter on Cloudflare (from this backup)

LeadsHunter runs on free plans: **Cloudflare** hosts the app and its data, and **GitHub Actions** runs the scraper, the website checks and the form-sending robot.
Setup takes about 20 minutes. You need a Cloudflare account and a GitHub account.

---

## 1. Put the code on GitHub

1. On GitHub, create a new repository (for example `leadshunter-app`). Make it **Public**: public repositories get unlimited free GitHub Actions minutes; private ones are limited to 2,000 minutes a month, which a few large searches use up.
2. Unzip the backup and upload its contents to the repository. With Git installed:
   ```bash
   cd leadshunter
   git init -b main
   git add .
   git commit -m "LeadsHunter"
   git remote add origin https://github.com/YOUR-USER/leadshunter-app.git
   git push -u origin main
   ```
   (Or use GitHub's **Add file → Upload files** and drag the folder contents in, keeping the `.github` folder.)

Nothing secret is in the code: passwords and keys live only in GitHub's secret settings (step 3).

## 2. Prepare Cloudflare

1. Sign in at dash.cloudflare.com (a free account is fine).
2. Open **Workers & Pages** once, so your `workers.dev` address is created. Note the subdomain it shows (for example `yourname.workers.dev`).
3. Copy your **Account ID**: Workers & Pages → right sidebar, "Account ID".
4. Create an API token: **My Profile → API Tokens → Create Token → Create Custom Token**, with these permissions:
   | Type | Permission | Access |
   |---|---|---|
   | Account | Workers Scripts | Edit |
   | Account | D1 | Edit |
   | Account | Workers KV Storage | Edit |
   | Account | Workers AI | Read |
   | Account | Account Settings | Read |
   | User | User Details | Read |

   Account Resources: your account. Create it and copy the token (it is shown once).

## 3. Add the secrets on GitHub

In the repository: **Settings → Secrets and variables → Actions → New repository secret**. Add:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | The token from step 2.4. |
| `CLOUDFLARE_ACCOUNT_ID` | The Account ID from step 2.3. |
| `APP_PASSWORD` | The password you will sign in to the app with. Use something long. |
| `RUNNER_SECRET` | Any long random string (from a password manager). The app and the GitHub runners share it. |
| `GH_TOKEN` | GitHub → your avatar → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**. Repository access: *Only select repositories* → this repository. Permissions → Repository → **Actions: Read and write**. This lets the app start searches and sending runs. |

Optional:

| Secret / variable | What it adds |
|---|---|
| `CF_ANALYTICS_TOKEN` (secret) | A Cloudflare token with *Account · Account Analytics · Read*. Used by the **Usage** workflow to report daily free-plan usage. Without it, that workflow uses `CLOUDFLARE_API_TOKEN` if it can. |
| `LH_API` (variable, under the **Variables** tab) | Your app address, for example `https://leadshunter.yourname.workers.dev`. The test and report workflows use it. Set it after the first deploy. |
| `TEST_FORM_URL`, `SEED_INBOXES` (secrets) | Only for the delivery and form tests. Not needed to use the app. |

## 4. Deploy

In the repository: **Actions → Deploy → Run workflow** (it also runs on every push to `main`).

The first deploy:
- runs the tests,
- creates the **D1 database** (`leadshunter`) and the **KV namespace** (`leadshunter`) in your Cloudflare account,
- applies the database migrations,
- downloads place data from GeoNames,
- packages the browser extension,
- deploys the Worker and sets its secrets.

When it finishes, the app is at `https://leadshunter.YOUR-SUBDOMAIN.workers.dev`. Sign in with your `APP_PASSWORD`. Then set the `LH_API` variable from step 3 to that address.

The **Workers AI** binding (business name cleaning) needs nothing else: it uses your account's free daily AI allowance. If the deploy says the AI binding isn't allowed, check the token has *Workers AI · Read*.

## 5. Install the browser extension

The extension fills contact forms from the Manual queue. It works in Chrome, Edge, Brave and Opera.

1. Unzip `leadshunter-extension.zip` (also downloadable from the app's Manual queue, which always has the latest version).
2. Open `chrome://extensions` (or `opera://extensions`, `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped `leadshunter-extension` folder.
5. Open the app's Manual queue: it shows that the extension is installed.

To update it later: unzip the new version over the same folder, then press the reload icon on the extension's card.

---

## Your data (leads, campaigns, sender profiles)

The code backup does **not** include your data: it lives in the D1 database in your Cloudflare account. To back it up, install Node.js, then:

```bash
npm install -g wrangler
wrangler login
wrangler d1 export leadshunter --remote --output leadshunter-data.sql
```

Keep `leadshunter-data.sql` somewhere private: it contains your leads and sender profiles.

To restore it into a new account: do steps 1–3, then **before** the first deploy create an empty database and import the file:

```bash
wrangler d1 create leadshunter
wrangler d1 execute leadshunter --remote --file leadshunter-data.sql
```

Then run the Deploy workflow. It finds the existing database (by name) and only applies migrations newer than your data.
Each browser downloads the leads again on its next visit.

## Running it locally (optional)

```bash
npm install
npm test
cp wrangler.template.toml wrangler.toml
printf 'APP_PASSWORD=dev\nRUNNER_SECRET=dev-secret\nDEV_NO_DISPATCH=1\n' > .dev.vars
npx wrangler d1 migrations apply leadshunter --local
npx wrangler dev
```

## Free-plan limits to know

- Cloudflare free limits reset daily at 4:00 PM PT. The tightest is **100,000 database rows written a day**; 1,500 new leads found, checked and sent in one day uses about 70,000.
- Each sender profile sends 40 forms a day by default (change it on the profile). The whole tool sends at most 2,000 a day.
- Run **Actions → Usage** to see each day's usage against the free limits.
