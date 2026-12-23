# LeadsHunter

Find local businesses on Google Maps (United States, Canada, Australia and the UAE), check their websites and contact forms, and keep them in a fast, filterable lead list.
Runs entirely on free plans: **Cloudflare Workers + D1 + KV** for the app and data, **GitHub Actions** (public repo) for scraping and website checks.

## How it works

```
Browser ──► Cloudflare Worker (API + app) ──► D1 (leads, searches) / KV (snapshot)
                    │  starts a job (workflow_dispatch)
                    ▼
            GitHub Actions runner ── gosom (fast mode, no browser) ──► Google Maps
                    │                └─ website + contact form checks (Playwright only when needed)
                    └─ posts results back to the Worker
```

- **Leads live in your browser** (IndexedDB) and sync by sequence number, so filtering 30k+ leads is instant and uses no Cloudflare quota.
- **Searches** split each area into a grid of map searches (dense cells split again) and stop at your “Leads wanted” limit.
- **Duplicates** are matched on Google place ID, website domain and phone number. Off-category results go to “Excluded”.
- **Jobs resume**: every map search is tracked, so a crashed or cancelled job continues where it stopped when you press Retry.
- All times are shown in Los Angeles time (PT). Cloudflare’s free daily limits reset at 4:00 PM PT.

## Set up

Follow [SETUP.md](SETUP.md): accounts, keys, first deploy, extension, and what to do when a step fails.

## Development

```bash
npm install
npm test                       # unit tests
cp wrangler.template.toml wrangler.toml   # fill in any IDs for local use
printf 'APP_PASSWORD=dev\nRUNNER_SECRET=dev-secret\n' > .dev.vars
npx wrangler d1 migrations apply leadshunter --local
npx wrangler dev
```

Run a job locally against the dev server: `LH_API=http://localhost:8787 RUNNER_SECRET=dev-secret JOB_ID=1 GMAPS_BIN=./gmaps node runner/run.mjs`.

Place data © [GeoNames](https://www.geonames.org), CC BY 4.0.
