// Why forms fail, by website platform: the robot visits a sample of real leads with open forms the same way a send does
// (following contact pages), fills them in test mode and NEVER presses send. Logs are public, so it prints counts and
// the robot's own step notes only, masked (no values, digits or quoted text) and only when seen on 2+ sites.
// Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, PER (leads per platform, default 15), PLATFORMS (comma list, optional).
import { appendFileSync } from 'node:fs';
import { attempt, UA } from '../runner/outreach.mjs';
import { getBrowser, closeBrowser } from '../runner/browser.mjs';
import { shouldBlock } from '../runner/lib/block.mjs';

const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID, PER = Math.min(40, +process.env.PER || 15);
const cf = async (path, body) => { const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json(); if (!j.success) throw new Error(JSON.stringify(j.errors).slice(0, 200)); return j.result; };
const db = (await cf('/d1/database?name=leadshunter')).find(d => d.name === 'leadshunter');
const q = async (sql) => (await cf(`/d1/database/${db.uuid}/query`, { sql }))[0].results;
const PLATFORMS = (process.env.PLATFORMS || 'WordPress,Custom,Wix,GoDaddy,Squarespace,Duda,Webflow,Weebly').split(',').map(s => s.trim().replace(/[^A-Za-z]/g, '')).filter(Boolean);
const leads = [];
for (const p of PLATFORMS) leads.push(...(await q(`SELECT name, city, region AS state, postal AS zip, country, website, form_url, platform FROM leads WHERE deleted = 0 AND website IS NOT NULL AND form_status = 0 AND platform = '${p}' ORDER BY RANDOM() LIMIT ${PER}`)));
const profile = { firstName: 'Test', lastName: 'Visitor', email: 'test@example.com', phone: '(512) 555-0100', company: 'Example Co', website: 'example.com', city: 'Austin', state: 'TX', stateName: 'Texas', zip: '78701', country: 'United States', address: '100 Congress Ave', subject: 'Quick question', message: 'Hello, this is a test message that is never sent. It is long enough for forms that need a few words.' };
const mask = n => String(n).replace(/→.*$/, '→ …').replace(/“[^”]*”|"[^"]*"/g, '"…"').replace(/\S+@\S+|https?:\/\/\S+/g, '…').replace(/\d+(\.\d+)?/g, '#').slice(0, 110);

const browser = await getBrowser();
const by = {}, notes = {}, tools = {};
let i = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (i < leads.length) {
    const L = leads[i++];
    const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 }, locale: 'en-US' });
    await ctx.route('**/*', r => (shouldBlock(r.request().url(), r.request().resourceType()) ? r.abort() : r.continue()));
    const stat = {}; let r;
    try { r = await Promise.race([attempt(ctx, { lead: L }, profile, true, stat, Date.now() + 80000), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 110000))]); }
    catch { r = { status: 'failed', reason: 'site-too-slow' }; }
    await ctx.close().catch(() => {});
    const key = r.status === 'ready' ? 'ready' : `${r.status}: ${r.reason}`;
    ((by[L.platform] ||= {})[key] = (by[L.platform][key] || 0) + 1);
    const tool = stat.marks?.tool || 'unknown'; ((tools[tool] ||= {})[r.status === 'ready' ? 'ok' : 'no'] = (tools[tool][r.status === 'ready' ? 'ok' : 'no'] || 0) + 1);
    if (r.status !== 'ready' && Array.isArray(r.log)) for (const n of new Set(r.log.slice(-6).map(mask))) { const k = `${r.reason} · ${n}`; notes[k] = (notes[k] || 0) + 1; }
  }
}));
await closeBrowser();

const out = []; const say = (s = '') => { console.log(s); out.push(s); };
say(`## Why forms fail: ${leads.length} real leads with open forms, test mode (nothing submitted)`);
say(''); say('| Platform | Ready to send | Not ready (reason × count) |'); say('| --- | --- | --- |');
for (const [p, row] of Object.entries(by)) { const tot = Object.values(row).reduce((a, b) => a + b, 0); say(`| ${p} | ${row.ready || 0} of ${tot} | ${Object.entries(row).filter(([k]) => k !== 'ready').sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ×${n}`).join(', ')} |`); }
say(''); say('Form tool (ready / not): ' + Object.entries(tools).map(([t, v]) => `${t} ${v.ok || 0}/${v.no || 0}`).join(' · '));
say(''); say('Robot notes on forms that were not ready (seen on 2+ sites):');
for (const [k, n] of Object.entries(notes).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 50)) say(`- ${k} ×${n}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, out.join('\n') + '\n');
