// The form filler extension in a real browser, with Chrome's messaging faked: traps stay empty, sums are pointed at and never filled.
// Run: node tests/forms/extension.mjs   (FORMS_PORT, CHROMIUM_PATH as for run.mjs)
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { startServer } from './server.mjs';
import { byId } from './fixtures.mjs';
const port = +process.env.FORMS_PORT || 8899, srv = await startServer(port);
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const code = readFileSync(new URL('../../extension/fill.js', import.meta.url), 'utf8');
const P = { v: 1, api: 'http://localhost:1', oid: 1, token: 't', firstName: 'Ana', lastName: 'Reyes', fullName: 'Ana Reyes', email: 'ana@example.com', phone: '5125550110', company: 'Test Co', website: 'https://example.com', city: 'Austin', subject: 'Hello', message: 'Hi team, a short test message.' };
const cases = { 'traps-clipped': {}, 'law-honeypot': {}, 'wpforms-real': {}, 'not-math': {}, 'math-captcha': { ask: 'quiz' }, 'math-words': { ask: 'q7' } };
let bad = 0;
for (const [id, want] of Object.entries(cases)) {
  const page = await browser.newPage(); const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.addInitScript((p) => { window.chrome = { runtime: { id: 'x', getManifest: () => ({ version: 'test' }), onMessage: { addListener() {} }, sendMessage: (m, cb) => { const r = m.type === 'getPayload' ? p : null; if (cb) { cb(r); return; } return Promise.resolve(r); } }, storage: { local: { get: async () => ({}), set: async () => {} } } }; }, P);
  await page.goto(`http://localhost:${port}/f/${id}`); await page.addScriptTag({ content: code });
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some(t => t.value), null, { timeout: 5000 }).catch(() => errs.push('nothing was filled'));
  await page.waitForTimeout(800);
  const r = await page.evaluate(() => ({ v: Object.fromEntries([...document.querySelectorAll('input[name],textarea[name],select[name]')].map(e => [e.name, e.value])), focus: document.activeElement?.name || '', panel: [...document.querySelectorAll('*')].map(e => e.shadowRoot?.textContent || '').join(' ') }));
  for (const t of byId[id].traps || []) if (r.v[t]) errs.push(`trap filled: ${t}`);
  if (want.ask) { if (r.v[want.ask]) errs.push('the question was filled'); if (r.focus !== want.ask) errs.push('the cursor is not in the question'); if (!/Answer the question/.test(r.panel)) errs.push('the panel does not mention the question'); }
  else if (/Answer the question/.test(r.panel)) errs.push('asked about a question that is not there');
  if (errs.length) bad++;
  console.log(`${errs.length ? '✘' : '✔'} ${id}${errs.length ? ': ' + errs.join('; ') : ''}`);
  await page.close();
}
await browser.close(); srv.close(); process.exit(bad ? 1 : 0);
