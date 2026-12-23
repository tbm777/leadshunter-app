// Holds the fill data per tab (so forms inside iframes can get it too) and talks to LeadsHunter (no CORS limits here).
import { KEY, SENT, RETRY_MINUTES, post, add, flush, after, addSent } from './outbox.js';
const S = chrome.storage.session, L = chrome.storage.local;
const key = (t, k) => `${k}:${t}`;
const box = async () => (await L.get(KEY))[KEY] || [];
// What went through, so the LeadsHunter page can take it off its queue without asking LeadsHunter.
const noteSent = async ms => { if (ms.length) await L.set({ [SENT]: addSent((await L.get(SENT))[SENT], ms) }); };
// Marks LeadsHunter couldn't take yet: try again now and then, one flush at a time.
let flushing = null;
function flushOutbox() {
  return flushing ||= (async () => {
    try { const b = await box(); if (b.length) { const r = await flush(fetch, b); await noteSent(r.sent); await L.set({ [KEY]: after(await box(), r) }); } }
    finally { flushing = null; }
  })();
}
chrome.alarms.get('lh-outbox', a => { if (!a) chrome.alarms.create('lh-outbox', { periodInMinutes: RETRY_MINUTES }); });   // created once: re-creating it on every wake would push it back
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'lh-outbox') flushOutbox(); });
chrome.runtime.onStartup.addListener(() => flushOutbox());
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tab = sender.tab && sender.tab.id;
  (async () => {
    if (msg.type === 'setPayload') { await S.set({ [key(tab, 'p')]: msg.payload }); return reply({ ok: true }); }
    if (msg.type === 'getPayload') { const r = await S.get(key(tab, 'p')); return reply(r[key(tab, 'p')] || null); }
    if (msg.type === 'setPending') { await S.set({ [key(tab, 'pending')]: { ...msg.pending, until: Date.now() + 5 * 60e3 } }); return reply({ ok: true }); }
    if (msg.type === 'getPending') { const r = await S.get(key(tab, 'pending')); const p = r[key(tab, 'pending')]; return reply(p && p.until > Date.now() ? p : null); }
    // Fill again in the page → every frame of the tab (pop-up forms are often embedded in a frame); a frame's result → the page's panel.
    if (msg.type === 'refillFrames') { if (tab != null) chrome.tabs.sendMessage(tab, { type: 'refill' }).catch?.(() => {}); return reply({ ok: true }); }
    if (msg.type === 'frameFilled') { if (tab != null) chrome.tabs.sendMessage(tab, msg, { frameId: 0 }).catch?.(() => {}); return reply({ ok: true }); }
    if (msg.type === 'closeTab') { if (tab != null) chrome.tabs.remove(tab); return reply({ ok: true }); }
    if (msg.type === 'clearPending') { await S.remove([key(tab, 'pending'), key(tab, 'p')]); return reply({ ok: true }); }
    if (msg.type === 'markSent') {
      const m = { api: msg.api, oid: msg.oid, token: msg.token, evidence: msg.evidence || '', at: Date.now() };
      const r = await post(fetch, m);
      // LeadsHunter is over its daily limit or can't be reached: keep the mark here and send it when it's back.
      if (r.keep) { await L.set({ [KEY]: add(await box(), m) }); return reply({ ok: true, queued: true }); }
      if (r.ok) await noteSent([m]);
      if (r.ok) flushOutbox();   // it answers again: send anything still waiting
      return reply({ ok: r.ok, error: r.error });
    }
    // The LeadsHunter page asks which of its forms are marked sent here but not yet in LeadsHunter (it hides them).
    if (msg.type === 'getOutbox') { return reply((await box()).filter(x => x.api === msg.api).map(x => x.oid)); }
    if (msg.type === 'getSent') { return reply(((await L.get(SENT))[SENT] || []).filter(x => x.api === msg.api).map(x => `${x.oid}:${x.at}`)); }
    // After a send: does the queue page (open in another tab) have a next form to go to? It answers with that form's link.
    if (msg.type === 'nextForm') {
      let url = null;
      for (const t of await chrome.tabs.query({ url: `${msg.api}/*` })) url ||= await chrome.tabs.sendMessage(t.id, { type: 'nextForm', oid: msg.oid }, { frameId: 0 }).catch(() => null);
      return reply(typeof url === 'string' && /^https?:/.test(url) ? url : null);
    }
    if (msg.type === 'flushOutbox') { flushOutbox(); return reply({ ok: true }); }
    reply(null);
  })();
  return true;
});
chrome.tabs.onRemoved.addListener(t => S.remove([key(t, 'p'), key(t, 'pending')]));
