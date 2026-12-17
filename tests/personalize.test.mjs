import test from 'node:test';
import assert from 'node:assert/strict';
import { personalize, cleanCompanyName } from '../public/shared/personalize.js';

test('cleans keyword-stuffed Google Maps names', () => {
  assert.equal(cleanCompanyName('Summit Roofing Co. - #1 Roofer in Austin TX | Free Estimates'), 'Summit Roofing Co.');
  assert.equal(cleanCompanyName('ABC Plumbing LLC'), 'ABC Plumbing');
  assert.equal(cleanCompanyName('Smith & Sons, Inc.'), 'Smith & Sons');
  assert.equal(cleanCompanyName('ACME HEATING AND AIR'), 'Acme Heating And Air');
  assert.equal(cleanCompanyName('Joe’s Auto (Downtown)'), 'Joe’s Auto');
  assert.equal(cleanCompanyName('A-1 Pest Control'), 'A-1 Pest Control');
});

test('fills merge tags in every style', () => {
  const lead = { name: 'Summit Roofing LLC', city: 'Austin' };
  assert.equal(personalize('Hi [Company Name] team', lead), 'Hi Summit Roofing team');
  assert.equal(personalize('{{company}} in {city}', lead), 'Summit Roofing in Austin');
  assert.equal(personalize('Missed calls at [company]?', {}), 'Missed calls at your company?');
  assert.equal(personalize('Keep [unknown tag] as is', lead), 'Keep [unknown tag] as is');
});

test('cleanCompanyName drops legal suffixes with dots and commas', () => {
  const c = cleanCompanyName;
  assert.equal(c('C&R Plumbing Services, LLC.'), 'C&R Plumbing Services');
  assert.equal(c('Crownco Systems LLC'), 'Crownco Systems');
  assert.equal(c('Acme, L.L.C.'), 'Acme');
  assert.equal(c('Ace Plumbing, Inc'), 'Ace Plumbing');
  assert.equal(c('ABC Inc.'), 'ABC');
  assert.equal(c('Smith & Co.'), 'Smith & Co.');
  assert.equal(c('LLC Plumbing'), 'LLC Plumbing');
});

test('cleanCompanyName uses the lead city and website', () => {
  const c = cleanCompanyName, tx = (city, website) => ({ city, state: 'TX', website });
  assert.equal(c('The Waterboy Plumbing Services San Antonio', tx('San Antonio', 'https://thewaterboyplumbingsvcs.com')), 'The Waterboy Plumbing Services');
  assert.equal(c('Anytime Plumbing 365, Drain Cleaning & Repair', tx('Irving', 'anytimeplumbing365.com')), 'Anytime Plumbing 365');
  assert.equal(c('Mister Rooter Plumbing of Austin, TX', tx('Austin', 'misterrooter.com')), 'Mister Rooter Plumbing');
  assert.equal(c('Reliable Roofing in Dallas Texas', tx('Dallas')), 'Reliable Roofing');
  assert.equal(c('Houston Plumbing Pros', tx('Houston', 'houstonplumbingpros.com')), 'Houston Plumbing Pros');
  assert.equal(c('Pro Plumbing San Antonio', tx('San Antonio', 'proplumbingsanantonio.com')), 'Pro Plumbing San Antonio');
  assert.equal(c('Plumbing Austin', tx('Austin')), 'Plumbing Austin');
  assert.equal(c('Smith, Jones & Associates', tx('Dallas', 'smithjones.com')), 'Smith, Jones & Associates');
  assert.equal(personalize('Hi [Company]', { name: 'Anytime Plumbing 365, Drain Cleaning & Repair', city: 'Irving', website: 'anytimeplumbing365.com' }), 'Hi Anytime Plumbing 365');
});

test('[Sender Name] is the first name of the sender profile a message goes out as', async () => {
  const { personalize, unknownTags, usesSender, MERGE_TAGS } = await import('../public/shared/personalize.js');
  const lead = { name: 'Summit Roofing' };
  assert.equal(personalize('Best,\n[Sender Name]', lead, { first_name: 'Alfred', last_name: 'Pennyworth' }), 'Best,\nAlfred');
  assert.equal(personalize('Hi, {{sender first name}} here', lead, { firstName: 'Maria' }), 'Hi, Maria here', 'the form engine profile shape works too');
  assert.equal(personalize('Best,\n[Your name]', lead, { first_name: 'Alfred' }), 'Best,\nAlfred', 'the [Your Name] placeholder means the same');
  assert.equal(personalize('Best, [Sender Name|the team]', lead, null), 'Best, the team', 'no sender: the fallback');
  assert.equal(personalize('Best, [Sender Name]', lead, { first_name: '  ' }), 'Best,', 'never a raw tag or a stray space');
  assert.equal(personalize('[Sender Name]', lead, { first_name: 'Mary Ann' }), 'Mary');
  assert.deepEqual(unknownTags('[Sender Name] [Your Name] [Sender]'), []);
  assert.ok(usesSender('Best, [my name]') && !usesSender('Hi [Company]'));
  assert.ok(MERGE_TAGS.includes('Sender Name'));
  assert.equal(personalize('Hi [Company Name] team', lead), 'Hi Summit Roofing team', 'old calls without a sender still work');
});

test('variables: category, website, website platform, site speed and sender first name', async () => {
  const { personalize, VARIABLES, unknownTags, signalTags } = await import('../public/shared/personalize.js');
  const lead = { name: 'Acme Plumbing', category: 'Plumber', website: 'https://www.acme.com/contact', platform: 'WordPress', site_ms: 3240, site_status: 1 };
  assert.equal(personalize('[Category] · [Website] · [Website Platform] · [Site Speed] · [Sender First Name]', lead, { first_name: 'Dustin Lee' }), 'Plumber · acme.com · WordPress · 3.2 seconds · Dustin');
  // "Custom" is no known builder, and a site that didn't load has no speed: the fallback is used.
  assert.equal(personalize('[Website platform|a template] and [Site speed|a while]', { platform: 'Custom', site_ms: 900, site_status: 2 }), 'a template and a while');
  assert.equal(personalize('[Load time]', { site_ms: 1000, site_status: 0 }), '1 second');
  assert.deepEqual(unknownTags(VARIABLES.map(v => v[1]).join(' ')), []);
  assert.ok(VARIABLES.some(v => v[0] === 'Sender first name'));
  assert.deepEqual(signalTags('[Site Speed] [Website Platform]').map(t => t.label), ['Site speed', 'Website platform']);
});
