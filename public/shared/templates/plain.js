// The plain file: no branding and no offer, just the subject and the message (personalized for each business), with the
// sender's website at the bottom when the profile has one. Shared by the app (live preview) and the runner (PDF/PNG).
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const ASSETS = {};   // system fonts only: nothing to load
/** The website to print: a real address only (the profile's own, or its email domain), never a placeholder like N/A. */
export const siteOf = w => { const s = String(w || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, ''); return /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s) ? s : ''; };
export function render(d) {
  const paras = String(d.message || '').replace(/\r/g, '').trim().split(/\n\s*\n/).filter(Boolean).map(p => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');
  const site = siteOf(d.website);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page{size:Letter;margin:0}
html,body{margin:0;background:#fff;color:#1a1a1a}
.p1{box-sizing:border-box;width:816px;min-height:1056px;padding:86px 90px 80px;display:flex;flex-direction:column;font:15px/1.6 "Helvetica Neue",Helvetica,Arial,"Liberation Sans","DejaVu Sans",sans-serif}
h1{font-size:21px;line-height:1.35;font-weight:700;margin:0 0 26px}
p{margin:0 0 14px;overflow-wrap:anywhere}
.site{margin-top:auto;padding-top:28px;color:#666;font-size:13px}
.site span{display:block;border-top:1px solid #e2e2e2;padding-top:12px}
</style></head><body><div class="p1">${d.subject ? `<h1>${esc(d.subject)}</h1>` : ''}${paras}${site ? `<div class="site"><span>${esc(site)}</span></div>` : ''}</div><script>window.__fitted = true</script></body></html>`;
}
