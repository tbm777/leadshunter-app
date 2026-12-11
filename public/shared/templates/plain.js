// A plain one-page file for businesses without their own design: the campaign's subject and message, and the sender's
// company and website at the foot. No other business's branding. Same page size and fitting as the branded file.
import { esc, messageHTML, fit } from './bat-marketing.js';
export const ASSETS = { r: 'dmsans-400.woff2', m: 'dmsans-500.woff2', b: 'dmsans-700.woff2' };

export function render(data, a) {
  const d = data || {}, site = String(d.website || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  const brand = String(d.brand || '').trim(), showSite = site && site !== 'N/A';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @font-face{font-family:DM;font-weight:400;src:url(${a.r}) format('woff2')}
  @font-face{font-family:DM;font-weight:500;src:url(${a.m}) format('woff2')}
  @font-face{font-family:DM;font-weight:700;src:url(${a.b}) format('woff2')}
  @page{size:Letter;margin:0}
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  body{font-family:DM,Helvetica,Arial,sans-serif;color:#111214}
  .page{width:816px;height:1056px;padding:86px 86px 0;position:relative;overflow:hidden;background:#fff}
  .top{font-size:13.5px;font-weight:700;letter-spacing:.01em;min-height:18px}
  .kicker{font-size:11px;color:#55585f;letter-spacing:.02em;margin-top:84px;text-transform:uppercase}
  h1{font-weight:700;font-size:38px;line-height:1.2;letter-spacing:-.02em;margin-top:6px;max-width:560px}
  .rule{width:53px;height:3px;background:#d4d6db;margin:22px 0 30px}
  .msg{font-size:15.4px;line-height:1.67;color:#16171a}.msg p{margin-bottom:15px}
  .sign b{font-weight:700}.sign span{color:#72757c}
  .foot{position:absolute;left:86px;right:86px;bottom:76px;border-top:1px solid #e6e7ea;padding-top:9px;display:flex;justify-content:space-between;font-size:11.5px;color:#6b6e75;min-height:22px}
  </style></head><body>
  <section class="page p1"><div class="top">${esc(brand)}</div>
    <div class="kicker">Subject</div><h1 id="subj">${esc(d.subject)}</h1><div class="rule"></div>
    <div class="msg" id="msg">${messageHTML(d.message)}</div>
    <div class="foot"><span>${esc(brand)}</span><span>${showSite ? esc(site) : ''}</span></div></section>
  <script>(${fit.toString()})()</script>
  </body></html>`;
}
