#!/usr/bin/env node
// Stand-in for the gosom Google Maps scraper in tests: writes made-up places for the map search it is given.
// A map search at a negative latitude finds nothing. FAKE_GOSOM_MS sets how long each search takes, FAKE_GOSOM_N how many
// places each finds (20 = a full search, which the runner splits).
import { readFileSync, writeFileSync } from 'node:fs';
const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null; };
const [lat, lon] = String(arg('-geo')).split(',').map(Number);
const term = readFileSync(arg('-input'), 'utf8').trim();
await new Promise(r => setTimeout(r, +process.env.FAKE_GOSOM_MS || 50));
// FAKE_GOSOM_BLOCK_FILE: while that file exists, the first search to find it deletes it and answers like Google refusing.
if (process.env.FAKE_GOSOM_BLOCK_FILE) { const { existsSync, rmSync } = await import('node:fs'); if (existsSync(process.env.FAKE_GOSOM_BLOCK_FILE)) { rmSync(process.env.FAKE_GOSOM_BLOCK_FILE, { force: true }); process.stderr.write('HTTP/1.1 429 Too Many Requests\n'); process.exit(1); } }
// FAKE_GOSOM_FAIL_FILE: while it exists, one search deletes it and fails the way gosom does (an error, then a long wait).
if (process.env.FAKE_GOSOM_FAIL_FILE) { const { existsSync, rmSync } = await import('node:fs'); if (existsSync(process.env.FAKE_GOSOM_FAIL_FILE)) { rmSync(process.env.FAKE_GOSOM_FAIL_FILE, { force: true }); process.stderr.write('{"level":"error","message":"error while processing job","error":"empty response body"}\n'); await new Promise(r => setTimeout(r, 60000)); } }
const n = lat < 0 ? 0 : +process.env.FAKE_GOSOM_N || 3;
const places = Array.from({ length: n }, (_, i) => ({ place_id: `p_${lat}_${lon}_${term}_${i}`, title: `Biz ${lat} ${lon} ${i}`, category: 'Roofing contractor', address: '1 Main St, Austin, TX 78701', review_count: 10, review_rating: 4.5 }));
// Like the real one: a single line holding the whole list (null for an empty area), then it lingers before it exits.
writeFileSync(arg('-results'), (places.length ? JSON.stringify(places) : 'null') + '\n');
if (process.env.FAKE_GOSOM_LINGER_MS) await new Promise(r => setTimeout(r, +process.env.FAKE_GOSOM_LINGER_MS));
