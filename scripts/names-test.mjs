// Tries the live name model on INVENTED business names (never real leads: GitHub logs on a public repo are public),
// then prints how many saved leads have a cleaned name (counts only).
const API = (process.env.LH_API || 'https://leadshunter.thebatsystems.workers.dev').replace(/\/$/, ''), KEY = process.env.RUNNER_SECRET;
const names = [
  ['Bluebird Plumbing Services San Antonio', 'San Antonio', 'TX', 'bluebirdplumbingsvcs.com'],
  ['Anyday Plumbing 247, Drain Cleaning & Repair', 'Irving', 'TX', 'anydayplumbing247.com'],
  ['K&M Plumbing Services, LLC.', 'Houston', 'TX', 'kmplumber.com'],
  ['Mister Pipe Plumbing of Austin, TX', 'Austin', 'TX', 'misterpipe.com'],
  ['Houston Pipe Pros', 'Houston', 'TX', 'houstonpipepros.com'],
  ['SUMMIT PEAK ROOFING', 'Denver', 'CO', 'summitpeakroofing.com'],
  ["Joe's Heating & Air - 24/7 Emergency HVAC Repair | Best AC Service Near Me", 'Phoenix', 'AZ', 'joesheatingair.com'],
  ['Pinecrest Roofing Co. - #1 Roofer in Dallas | Free Estimates', 'Dallas', 'TX', 'pinecrestroofing.com'],
  ['Redline Electric Inc', 'Tampa', 'FL', 'redlineelectric.com'],
  ['Lakeside Plumbing, Heating & Air Conditioning', 'Madison', 'WI', 'lakesidepha.com'],
  ['Elite Roofing Solutions Atlanta GA', 'Atlanta', 'GA', 'eliteroofingsolutions.com'],
  ['Brightwater Plumbing San Diego', 'San Diego', 'CA', 'brightwaterplumbingsandiego.com'],
].map(([name, city, state, website]) => ({ name, city, state, website }));
const r = await fetch(`${API}/api/runner/names`, { method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ names, clean: true }) });
const j = await r.json();
if (!r.ok) { console.log('Error', r.status, j.error); process.exit(1); }
console.log(`Model ${j.model} · binding ${j.binding ? 'on' : 'MISSING'}${j.error ? ` · error: ${j.error}` : ''}\n`);
for (const x of j.results) console.log(`${x.in}\n     AI: ${x.model ?? '(no answer)'}\n  final: ${x.final}  (${x.src === 'ai' ? 'AI' : x.src === 'rules' ? 'AI rejected, rules' : 'rules'})`);
const c = j.leads || {};
console.log(`\nCleaned just now: ${j.cleaned}`);
console.log(`Saved leads: ${c.n} · cleaned ${c.done || 0} (AI ${c.ai || 0}, rules fallback ${c.rules || 0}) · name changed for ${c.changed || 0}`);
