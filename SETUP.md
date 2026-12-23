# Set up LeadsHunter from this backup

About 30 minutes. You need a **GitHub** account and a **Cloudflare** account. Both free plans are enough.

## Read this first

**What's in this backup:** the whole app, the scraper, the sending robot, the browser extension and the settings to run them.

**What isn't:** your leads, campaigns, playbook notes, sending history, passwords and keys. A brand-new install starts with no leads, and with only the sender profiles that are built into the code (HomePros10, The Bat Marketing and Webflow). Businesses and profiles you added in the app live in your Cloudflare database.

**Choose the right Cloudflare account:**

| You want to | Use |
|---|---|
| Repair your app, or move the code to a new GitHub repository | **The same Cloudflare account.** Setup finds your existing database by its name and keeps all your data. |
| Make a second, separate copy | **A different Cloudflare account.** In the same account, the copy replaces your live app and uses its data. |

Keep a private note open. You will collect five values:

| Name | From |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Step 2 |
| `CLOUDFLARE_API_TOKEN` | Step 2 |
| `GH_TOKEN` | Step 3 |
| `APP_PASSWORD` | You make it up: the password to sign in to the app. Make it long. |
| `RUNNER_SECRET` | You make it up: 40 or more random letters and numbers. You never type it again. |

---

## Step 1. Put the code on GitHub

Use GitHub Desktop. (Dragging the files onto the GitHub website doesn't work: it takes 100 files at a time and the app has more than 200.)

1. Unzip the backup. Rename the folder to `leadshunter-app` if it has another name.
2. Install **GitHub Desktop** from desktop.github.com and sign in.
3. **File → Add local repository**, and choose the folder. It says this isn't a repository yet: click **create a repository**, then **Create repository**.
4. Click **Publish repository**. **Untick "Keep this code private"**, then publish.

**Why public:** GitHub runs the scraper and the robot for free on public repositories. Private ones get a limited number of free minutes a month. Your leads and keys are never in the code, but the built-in sender names and emails are.

GitHub now tries a first deploy, which fails with "Missing repository secrets". That's expected. You add them in step 4.

## Step 2. Get the Cloudflare values

1. Sign in at **dash.cloudflare.com**.
2. Open **Workers & Pages** once (under Compute, in some menus). If it asks you to choose a `workers.dev` name, choose one. Your app's address will end with it.
3. **Account ID:** it's the long code in your browser's address bar, right after `dash.cloudflare.com/`. Save it as `CLOUDFLARE_ACCOUNT_ID`.
4. **Token:** open **dash.cloudflare.com/profile/api-tokens** → **Create Token** → **Create Custom Token**. Add these permissions:

   | | | |
   |---|---|---|
   | Account | Workers Scripts | Edit |
   | Account | D1 | Edit |
   | Account | Workers KV Storage | Edit |
   | Account | Workers AI | Read |
   | Account | Account Settings | Read |
   | User | User Details | Read |

   Under Account Resources, choose your account. Leave the end date empty. Create it, and save it as `CLOUDFLARE_API_TOKEN`. It's shown only once.

## Step 3. Get the GitHub token

This lets the app start searches and sending.

1. Open **github.com/settings/personal-access-tokens/new**.
2. **Expiration:** the longest it offers. **When this token expires, searches and sending stop**, so put the date in your calendar.
3. **Repository access:** Only select repositories → `leadshunter-app`.
4. **Permissions:** add **Actions**, and set it to **Read and write**.
5. Generate it, and save it as `GH_TOKEN`.

## Step 4. Add the five values to GitHub

In your repository: **Settings → Secrets and variables → Actions → New repository secret**. Add all five, one at a time, with the names spelled exactly as in the table at the top.

## Step 5. Deploy

1. In your repository: **Actions → Deploy → Run workflow → Run workflow**.
2. Wait for the green check, usually 2 to 5 minutes. It creates the database, or finds the one you have, and puts the app online.
3. Open the run and look at the end of the **Deploy Worker** step. Your app's address is there: `https://leadshunter.YOUR-NAME.workers.dev`.
4. Open it and sign in with your `APP_PASSWORD`. A brand-new address can take a few minutes to work.

## Step 6. Two small extras

**Daily reports.** In **Settings → Secrets and variables → Actions**, open the **Variables** tab and add `LH_API` with your app's address, for example `https://leadshunter.YOUR-NAME.workers.dev`. Without it, the reports are skipped.

**The Usage page.** Create a second Cloudflare token as in step 2, with one permission: Account · Account Analytics · Read. Add it as a secret named `CF_ANALYTICS_TOKEN`, then run **Deploy** again. Without it, the app works but the Usage page can't show Cloudflare's numbers.

## Step 7. Install the browser extension

1. In the app, open **Manual queue** and click **Get the form filler**. Download it and unzip it.
2. Open `opera://extensions` (Chrome: `chrome://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the `leadshunter-extension` folder.
5. Reload the app.

Keep that folder: the browser loads the extension from it. The same extension is in this backup, in the `extension` folder.

## Step 8. Check that everything works

1. **Find leads:** run a small search, 20 leads in one city. It should start within a minute or two.
2. **Sender profiles:** check the names, emails and phone numbers before you send anything.
3. **Campaigns:** set the daily limit low, start one small campaign, and look at the results before you raise it.

---

## If something goes wrong

| What you see | What to do |
|---|---|
| "Missing repository secrets: …" | Add the ones it names (step 4), then run Deploy again. |
| "Cloudflare API … failed" or an authentication error | A permission is missing on the Cloudflare token, or the Account ID is wrong. Fix it (step 2), update the secret, run Deploy again. |
| Deploy says you need a `workers.dev` subdomain | Open Workers & Pages in Cloudflare and choose a name, then run Deploy again. |
| "The app password is not set yet" | Add `APP_PASSWORD` and run Deploy again. |
| "GitHub refused to start the job" or "GitHub could not find the runner workflow" | `GH_TOKEN` expired, or doesn't have Actions: Read and write on this repository. Make a new one (step 3), update the secret, run Deploy again. |
| Runs fail with "Runner not authorised" | You changed `RUNNER_SECRET` but didn't deploy. Run Deploy again. |

After you change any secret, always run **Deploy** again. The app gets the new value only then.

To change the app later: every change on the `main` branch is tested and goes live by itself.
