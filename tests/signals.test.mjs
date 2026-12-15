import test from 'node:test';
import assert from 'node:assert/strict';
import { foundedYear, detectSignals, hoursSummary } from '../runner/lib/signals.mjs';
import { personalize, signalTags, unknownTags, adName, adNames, topAd, hasTag, SIGNAL_TAGS, tagHint } from '../public/shared/personalize.js';

const NOW = new Date('2026-06-01');
test('years in business: explicit statements only', () => {
  assert.equal(foundedYear('Family owned and operated since 1985. We fix roofs.', NOW), 1985);
  assert.equal(foundedYear('Established in 2009 in Austin', NOW), 2009);
  assert.equal(foundedYear('Est. 1998', NOW), 1998);
  assert.equal(foundedYear('Serving the Phoenix area since 2001!', NOW), 2001);
  assert.equal(foundedYear('With over 25 years of experience in HVAC', NOW), 2001);
  assert.equal(foundedYear('BBB accredited since 2015. Call us today.', NOW), null);
  assert.equal(foundedYear('Angi member since 2019', NOW), null);
  assert.equal(foundedYear('© 2008-2026 Summit Roofing. All rights reserved.', NOW), null);
  assert.equal(foundedYear('Prices have not changed since 2015 for our tune-up special', NOW), null);
  assert.equal(foundedYear('Our team has 60 years of combined experience', NOW), null);
  assert.equal(foundedYear('Founded in 2026', NOW), null);   // this year: not a year in business yet
});
test('chat widgets and ad tags from page code', () => {
  const page = { html: `<html><body><h2>About us</h2><p>Proudly serving Mesa since 1999, we</p>
    <script src="https://connect.podium.com/widget.js" id="podium-widget"></script>
    <script>gtag('config', 'AW-123456789');</script><script>fbq('init', '1234');</script></body></html>` };
  assert.deepEqual(detectSignals([page], NOW), { founded: 1999, chat: 'Podium', ads: 'Google Ads, Meta', tagmgr: 0 });
  const plain = { html: '<html><script async src="https://www.googletagmanager.com/gtm.js?id=GTM-ABC123"></script><p>Welcome</p></html>' };
  assert.deepEqual(detectSignals([plain], NOW), { founded: null, chat: '', ads: '', tagmgr: 1 });
  const ga = { html: "<script>gtag('config', 'G-ABCDEF123');</script>" };   // analytics only is not ads
  assert.equal(detectSignals([ga], NOW).ads, '');
  assert.equal(detectSignals([], NOW), null);
});
test('opening hours summary', () => {
  const wk = { Monday: ['8 AM–5 PM'], Tuesday: ['8 AM–5 PM'], Wednesday: ['8 AM–5 PM'], Thursday: ['8 AM–5 PM'], Friday: ['8 AM–5 PM'], Saturday: ['9 AM–1 PM'], Sunday: ['Closed'] };
  assert.equal(hoursSummary(wk), 'Mon–Fri 8 AM–5 PM, Sat 9 AM–1 PM, Sun closed');
  assert.equal(hoursSummary(Object.fromEntries(Object.keys(wk).map(d => [d, ['Open 24 hours']]))), 'Open 24 hours');
  assert.equal(hoursSummary({ Saturday: ['10 AM–2 PM'], Sunday: ['10 AM–2 PM'] }), 'Sat, Sun 10 AM–2 PM');
  assert.equal(hoursSummary({}), null);
  assert.equal(hoursSummary(null), null);
});
test('signal tags with fallbacks', () => {
  const L = { name: 'Summit Roofing LLC', rating: 4.83, reviews: 1270, founded: 2009, chat: 'Podium', ads: 'Google Ads, Meta' };
  assert.equal(personalize('Your [Rating]-star rating and [Reviews|many] reviews', L), 'Your 4.8-star rating and 1,270 reviews');
  assert.equal(personalize('Your [Rating|great] rating and [Reviews|many] reviews', { name: 'X' }), 'Your great rating and many reviews');
  assert.equal(personalize('You run [Ad platforms] ads', L), 'You run Google Ads');   // one platform, Google Ads first
  assert.equal(personalize('You run [All ad platforms] ads', L), 'You run Google Ads and Meta Ads');
  assert.equal(personalize('I saw [Chat tool] on your site, nice.', { name: 'X' }), 'I saw on your site, nice.');
  assert.equal(personalize('Hi {{company|there}}', L), 'Hi Summit Roofing');
  assert.equal(personalize('Zero [Reviews|no] reviews', { reviews: 0 }), 'Zero no reviews');
  assert.ok(personalize('for [Years in business] years', L).startsWith('for 1'));
  assert.deepEqual(unknownTags('[Reviews|many] [Foo|bar] {Hours}'), ['[Foo|bar]']);
  assert.deepEqual(signalTags('[Reviews|many] {rating} [Company Name]').map(t => [t.label, t.fallback]), [['Reviews', 'many'], ['Rating', '']]);
});
test('ads configured inside a tag manager container', async () => {
  const { containerUrls, fromContainers, mergeContainers } = await import('../runner/lib/signals.mjs');
  const html = '<script>(function(w,d,s,l,i){})(window,document,"script","dataLayer","GTM-AB12CD3");</script><script async src="https://www.googletagmanager.com/gtag/js?id=G-XYZ12345"></script>';
  assert.deepEqual(containerUrls(html), ['https://www.googletagmanager.com/gtm.js?id=GTM-AB12CD3', 'https://www.googletagmanager.com/gtag/js?id=G-XYZ12345']);
  const gtm = 'var data = {"resource":{"tags":[{"function":"__awct","vtp_conversionId":"123456789"},{"function":"__html","vtp_html":"<script>!function(f,b,e,v){}(window,document,\\"script\\",\\"https://connect.facebook.net/en_US/fbevents.js\\");fbq(\\"init\\",\\"1\\")<\\/script>"}]}}';
  const f = fromContainers([gtm]);
  assert.deepEqual(f.ads, ['Google Ads', 'Meta']);
  const g = mergeContainers({ founded: null, chat: '', ads: '', tagmgr: 1 }, f, true);
  assert.deepEqual({ ...g }, { founded: null, chat: '', ads: 'Google Ads, Meta', tagmgr: 0 });
  assert.equal(fromContainers(['var data = {"tags":[{"function":"__googtag","vtp_tagId":"G-XYZ12345"}]}']).ads.length, 0);   // analytics only
});
test('only the signals a search asks for', () => {
  const page = { html: '<p>Serving Mesa since 1999, we</p><script src="https://code.tidio.co/x.js"></script><script>fbq("init","1")</script>' };
  const g = JSON.parse(JSON.stringify(detectSignals([page], NOW, ['chat'])));
  assert.deepEqual(g, { chat: 'Tidio', ads: null, tagmgr: 0 });   // years left out, ads not checked
  assert.deepEqual({ ...detectSignals([page], NOW) }, { founded: 1999, chat: 'Tidio', ads: 'Meta', tagmgr: 0 });
});

test('ad platform names end in Ads where people see them', () => {
  assert.equal(adName('Meta'), 'Meta Ads');
  assert.equal(adName('LinkedIn'), 'LinkedIn Ads');
  assert.equal(adName('Google Ads'), 'Google Ads');   // already ends in Ads: no "Google Ads Ads"
  assert.equal(adName('Microsoft Ads'), 'Microsoft Ads');
  assert.equal(adName(''), '');
  assert.equal(adNames('Google Ads, Meta, TikTok, Pinterest, Snapchat, Nextdoor, Reddit'), 'Google Ads, Meta Ads, TikTok Ads, Pinterest Ads, Snapchat Ads, Nextdoor Ads, Reddit Ads');
  assert.equal(adNames(''), '');
  assert.equal(adNames(null), '');
  const L = { name: 'X', ads: 'Meta, LinkedIn' };
  assert.equal(personalize('[All ad platforms]', L), 'Meta Ads and LinkedIn Ads');
  assert.equal(personalize('[All ad platforms]', { ads: 'Reddit, Meta, Google Ads' }), 'Google Ads, Meta Ads and Reddit Ads');   // Google Ads first
  // Copy that already says "ads" after the tag doesn't double it.
  assert.equal(personalize('Saw your [All ad platforms] ads running.', L), 'Saw your Meta Ads and LinkedIn Ads running.');
  assert.equal(personalize('Your [Ad platforms] Ads look good', L), 'Your Meta Ads look good');
  assert.equal(personalize('[All ad platforms] adsense', L), 'Meta Ads and LinkedIn Ads adsense');
  // The fallback keeps the word that follows: no platforms found reads "online ads".
  assert.equal(personalize('Your [Ad platforms|online] ads', { name: 'X', ads: '' }), 'Your online ads');
  assert.equal(personalize('Your [All ad platforms|online] ads', { name: 'X', ads: '' }), 'Your online ads');
});

test('[Ad platform] names one platform: Google Ads, then Meta Ads, then the rest', () => {
  const run = ads => personalize("Noticed you've been running [Ad platforms].", { name: 'X', ads });
  assert.equal(run('Meta, Google Ads, TikTok, LinkedIn, Pinterest, Reddit'), "Noticed you've been running Google Ads.");
  assert.equal(run('TikTok, Meta, LinkedIn'), "Noticed you've been running Meta Ads.");
  assert.equal(run('Reddit, TikTok, Microsoft Ads'), "Noticed you've been running Microsoft Ads.");
  assert.equal(run('Reddit, Snapchat'), "Noticed you've been running Snapchat Ads.");
  assert.equal(run('Acme, Reddit'), "Noticed you've been running Reddit Ads.");   // a name we don't know goes last
  assert.equal(run('Acme'), "Noticed you've been running Acme Ads.");
  assert.equal(run(''), "Noticed you've been running.");   // nothing found: the tag is left out, like any other
  for (const t of ['[Ad platform]', '[ad_platform]', '{ads}', '{{Top ad platform}}']) assert.equal(personalize(t, { ads: 'Meta, Google Ads' }), 'Google Ads');
  assert.equal(personalize('Your [Ad platform] ads', { ads: 'TikTok, Meta' }), 'Your Meta Ads');
  assert.equal(personalize('Your [Ad platform|online] ads', { ads: null }), 'Your online ads');
  assert.equal(topAd('Meta, Google Ads'), 'Google Ads');
  assert.equal(topAd(''), '');
  assert.equal(hasTag('ad platform', { ads: 'Meta' }), true);
  assert.equal(hasTag('all ad platforms', { ads: '' }), false);
  assert.deepEqual(unknownTags('[Ad platform] [Ad platforms] [All ad platforms] [Top ad platform] {ads}'), []);
  assert.deepEqual(signalTags('[Ad platforms] then [All ad platforms|online]').map(t => [t.label, t.fallback]), [['Ad platform', ''], ['All ad platforms', 'online']]);
  assert.ok(SIGNAL_TAGS.some(([l, ins]) => l === 'Ad platform' && ins === '[Ad platform]'));
  assert.ok(SIGNAL_TAGS.some(([l, ins]) => l === 'All ad platforms' && ins === '[All ad platforms]'));
  assert.match(tagHint('Ad platforms'), /Google Ads/);
  assert.equal(tagHint('City'), '');
});
