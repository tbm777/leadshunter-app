// Why did the robot say "no form" at sites that have one? Opens those pages with the robot's own browser and form finder
// (it only looks: nothing is filled in or sent) and prints totals. Never prints a website, name or message: logs are public.
import { getBrowser, closeBrowser } from '../runner/browser.mjs';
import { shouldBlock } from '../runner/lib/block.mjs';
import { findFormOnPage } from '../runner/forms/filler.mjs';
import { UA } from '../runner/outreach.mjs';
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID, SINCE = Date.now() - 24 * 36e5;
const cf = async (method, path, body) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (!j.success) throw new Error('query failed'); return j.result; };
const db = (await cf('GET', '/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
const pages = (await cf('POST', `/d1/database/${db.uuid}/query`, { sql: `SELECT COALESCE(l.form_url, l.website) u FROM outreach o JOIN searches s ON s.id = o.job_id JOIN leads l ON l.id = o.lead_id WHERE o.reason = 'no-form' AND o.attempt_at >= ${SINCE} AND s.checked >= 90 LIMIT 40` }))[0].results.map(r => r.u);
const END = Date.now() + 100e3, browser = await getBrowser(), seen = {}, lanes = +process.env.LANES || 4, n = pages.length;
const all = Promise.all(Array.from({ length: lanes }, async () => { for (let u; Date.now() < END && (u = pages.pop());) {
  let k; const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  try {
    await ctx.route('**/*', r => (shouldBlock(r.request().url(), r.request().resourceType()) ? r.abort() : r.continue()));
    const page = await ctx.newPage(), t = Date.now(); let navs = 0; page.on('framenavigated', f => { if (f === page.mainFrame()) navs++; });
    const res = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const { scan } = await findFormOnPage(page), took = Math.round((Date.now() - t) / 1000);
    const see = () => page.evaluate(() => { const all = [...document.querySelectorAll('textarea')].filter(e => !/recaptcha/.test(e.id + e.name)), e = all[0]; let why = 'none on the page';
      if (e) { why = 'in view'; for (let p = e; p && p !== document.documentElement; p = p.parentElement) { const s = getComputedStyle(p), r = p.getBoundingClientRect(); if (s.display === 'none') why = 'display none'; else if (s.visibility === 'hidden') why = 'visibility hidden'; else if (+s.opacity < 0.05) why = 'opacity 0'; else if (p === e && r.width < 2) why = 'no size'; else if (p.getAttribute('aria-hidden') === 'true') why = 'aria-hidden'; else continue; why += ' on ' + (p === e ? 'the field' : p.tagName === 'BODY' ? 'the whole page' : 'a wrapper'); break; } }
      return { why, big: document.documentElement.outerHTML.length > 5000, title: /just a moment|attention required|denied|forbidden|checking|robot|captcha|verif/i.test(document.title) }; });
    const d = await see(); let later = '';
    if (!scan) { await page.waitForTimeout(4000); later = (await findFormOnPage(page)).scan ? 'found after 4 s more' : '';
      if (!later) { await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 600) { scrollTo(0, y); await new Promise(r => setTimeout(r, 80)); } }); await page.waitForTimeout(800); later = (await findFormOnPage(page)).scan ? 'found after scrolling' : `never found (${(await see()).why})`; } }
    k = `HTTP ${res?.status()} | ${scan ? 'FOUND' : 'not found at first, ' + later} | message box: ${d.why} | ${d.big ? 'full page' : 'tiny page'}${d.title ? ', refusal title' : ''}, loads ${navs} | ${took < 3 ? '<3s' : took < 6 ? '3-6s' : '6s+'}`;
  } catch (e) { k = `error: ${String(e.message).split('\n')[0].replace(/https?:\S+/g, '').replace(/\d/g, '#').slice(0, 60)}`; }
  seen[k] = (seen[k] || 0) + 1; await Promise.race([ctx.close(), new Promise(r => setTimeout(r, 5000))]).catch(() => {});
} }));
await Promise.race([all, new Promise(r => setTimeout(r, 125e3))]);
console.log(`== No-form pages in the robot's browser: ${n}`);
for (const [k, c] of Object.entries(seen).sort((a, b) => b[1] - a[1])) console.log(`  ${c} × ${k}`);
await Promise.race([closeBrowser(), new Promise(r => setTimeout(r, 5000))]); process.exit(0);
