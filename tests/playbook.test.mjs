// Playbook: folders, copies, order and business delete, on the real SQL (Node's SQLite with every migration applied).
import test from 'node:test';
import assert from 'node:assert/strict';
import { d1 } from './helpers/d1.mjs';
import { saveNote, duplicateNote, orderNotes, deleteNote, listNotes, deleteBusiness, saveBusiness } from '../src/outreach.js';

const body = async r => JSON.parse(await r.text());
const notes = async env => (await body(await listNotes(env))).notes;
const note = async (env, b, id) => (await body(await saveNote(env, b, id))).note;

test('a copy lands right after its original, with the same message', async () => {
  const { env } = d1();
  const all = await notes(env), orig = all[1];
  const copy = (await body(await duplicateNote(env, orig.id))).note;
  assert.equal(copy.title, `${orig.title} (copy)`);
  assert.equal(copy.body, orig.body);
  assert.equal(copy.business_id, orig.business_id);
  const ids = (await notes(env)).map(n => n.id);
  assert.equal(ids.indexOf(copy.id), ids.indexOf(orig.id) + 1);
});

test('copying a folder is refused', async () => {
  const { env } = d1();
  const f = await note(env, { kind: 'folder', title: 'Follow-ups' });
  await assert.rejects(duplicateNote(env, f.id), /not found/i);
});

test('a note moved into a folder takes its business and goes last; out again, it lands by the folder', async () => {
  const { env } = d1();
  const [a, b] = await notes(env);
  const f = await note(env, { kind: 'folder', title: 'Openers', business_id: b.business_id });
  assert.equal(f.kind, 'folder');
  const a2 = await note(env, { folder_id: f.id }, a.id);
  assert.equal(a2.folder_id, f.id);
  assert.equal(a2.business_id, f.business_id);
  const b2 = await note(env, { folder_id: f.id }, b.id);
  assert.ok(b2.position > a2.position, 'the second note goes after the first');
  const out = await note(env, { folder_id: null }, a.id);
  assert.equal(out.folder_id, null);
  assert.equal(out.position, f.position);
});

test("a folder's notes follow it to another business", async () => {
  const { env } = d1();
  const [a] = await notes(env);
  const f = await note(env, { kind: 'folder', title: 'Mixed', business_id: a.business_id });
  await note(env, { folder_id: f.id }, a.id);
  const biz = (await body(await saveBusiness(env, { name: 'Third brand' }))).business;
  await note(env, { business_id: biz.id }, f.id);
  assert.equal((await notes(env)).find(n => n.id === a.id).business_id, biz.id);
});

test('a folder never goes inside another folder', async () => {
  const { env } = d1();
  const f = await note(env, { kind: 'folder', title: 'A' }), g = await note(env, { kind: 'folder', title: 'B' });
  assert.equal((await note(env, { folder_id: f.id }, g.id)).folder_id, null);
});

test('deleting a folder keeps its notes unless asked', async () => {
  const { env } = d1();
  const [a, b] = await notes(env);
  const f = await note(env, { kind: 'folder', title: 'Keep' });
  await note(env, { folder_id: f.id }, a.id);
  await deleteNote(env, f.id);
  const after = await notes(env);
  assert.equal(after.find(n => n.id === a.id).folder_id, null);
  const g = await note(env, { kind: 'folder', title: 'Drop' });
  await note(env, { folder_id: g.id }, b.id);
  await deleteNote(env, g.id, { notes: 'delete' });
  assert.equal((await notes(env)).some(n => n.id === b.id || n.id === g.id), false);
});

test('reordering writes only the cards that moved', async () => {
  const { env } = d1();
  const ids = (await notes(env)).map(n => n.id);
  await orderNotes(env, { ids });   // settle positions to 0..n-1
  const swapped = [ids[1], ids[0], ...ids.slice(2)];
  const r = await body(await orderNotes(env, { ids: swapped }));
  assert.equal(r.updated, 2);
  assert.deepEqual((await notes(env)).map(n => n.id), swapped);
  assert.equal((await body(await orderNotes(env, { ids: swapped }))).updated, 0);
});

test('deleting a business: notes move to General, or go with it; profiles only when asked', async () => {
  const { env } = d1();
  const all = await notes(env), bid = all[0].business_id, mine = all.filter(n => n.business_id === bid).map(n => n.id);
  await assert.rejects(deleteBusiness(env, bid), /sender profile/);
  await deleteBusiness(env, bid, { profiles: 'remove' });
  const after = await notes(env);
  for (const id of mine) assert.equal(after.find(n => n.id === id).business_id, null);
  const other = after.find(n => n.business_id)?.business_id;
  const theirs = after.filter(n => n.business_id === other).map(n => n.id);
  await deleteBusiness(env, other, { profiles: 'remove', notes: 'delete' });
  assert.equal((await notes(env)).some(n => theirs.includes(n.id)), false);
});

test('a business whose profile an active campaign uses is not deleted', async () => {
  const { env, db } = d1();
  const s = db.prepare('SELECT id, business_id FROM senders WHERE archived = 0 AND business_id IS NOT NULL LIMIT 1').get();
  db.prepare("INSERT INTO campaigns (name, sender_id, status, created_at, updated_at) VALUES ('Live one', ?, 'active', 0, 0)").run(s.id);
  await assert.rejects(deleteBusiness(env, s.business_id, { profiles: 'remove' }), /Live one/);
  assert.ok(db.prepare('SELECT 1 FROM businesses WHERE id = ?').get(s.business_id));
});

test('a new note made inside a folder starts in it, with the folder\'s business', async () => {
  const { env } = d1();
  const biz = (await body(await saveBusiness(env, { name: 'Roof Pros' }))).business;
  const f = await note(env, { kind: 'folder', title: 'Openers', business_id: biz.id });
  const first = await note(env, { title: 'One', folder_id: f.id });
  const second = await note(env, { title: 'Two', folder_id: f.id });
  assert.equal(first.folder_id, f.id);
  assert.equal(second.business_id, biz.id);
  const inside = (await notes(env)).filter(n => n.folder_id === f.id).map(n => n.title);
  assert.deepEqual(inside, ['One', 'Two']);
});
