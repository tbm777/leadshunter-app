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

test('moving a card to another business: at a place or first, a folder brings its notes, and it can go back', async () => {
  const { env } = d1();
  const biz = async name => (await body(await saveBusiness(env, { name }))).business.id, A = await biz('Move A'), B = await biz('Move B');
  const mk = (title, business_id) => note(env, { title, business_id }), at = async bid => (await notes(env)).filter(n => n.business_id === bid && !n.folder_id).map(n => n.title);
  const a1 = await mk('a1', A), b2 = await mk('b2', B), b1 = await mk('b1', B);
  const r = await body(await orderNotes(env, { ids: [b1.id, a1.id, b2.id], move: { id: a1.id, business_id: B } }));
  assert.equal(r.note.business_id, B); assert.deepEqual(await at(B), ['b1', 'a1', 'b2']); assert.deepEqual(await at(A), []);
  await orderNotes(env, { ids: [a1.id], move: { id: a1.id, business_id: A } });
  await orderNotes(env, { move: { id: a1.id, business_id: B } });   // no place given: first
  assert.deepEqual(await at(B), ['a1', 'b1', 'b2']);
  const f = await note(env, { kind: 'folder', title: 'F', business_id: B }); await note(env, { folder_id: f.id }, b1.id);
  await orderNotes(env, { move: { id: f.id, business_id: null } });
  assert.equal((await notes(env)).find(n => n.id === b1.id).business_id, null);
  await orderNotes(env, { move: { id: b1.id, business_id: A } });   // out of its folder, to another business
  let n = (await notes(env)).find(x => x.id === b1.id); assert.deepEqual([n.business_id, n.folder_id], [A, null]);
  await orderNotes(env, { ids: [b1.id], move: { id: b1.id, business_id: null, folder_id: f.id } });   // undo
  n = (await notes(env)).find(x => x.id === b1.id); assert.deepEqual([n.business_id, n.folder_id], [null, f.id]);
  await assert.rejects(orderNotes(env, { move: { id: b1.id, business_id: 9999 } }), /no longer exists/);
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

test('two notes dropped on each other make a folder in the place of the one dropped on', async () => {
  const { env } = d1();
  const before = (await notes(env)).filter(n => !n.folder_id);
  const [a, b] = before.filter(n => n.business_id === before[0].business_id);
  await note(env, { pinned: true }, a.id);
  const r = await body(await saveNote(env, { kind: 'folder', title: 'Openers', note_ids: [a.id, b.id, 99999] }));
  assert.equal(r.note.kind, 'folder');
  assert.equal(r.note.title, 'Openers');
  assert.equal(r.note.business_id, a.business_id);
  assert.equal(r.note.pinned, true, 'the folder keeps the pin of the card it replaced');
  assert.deepEqual(r.moved.map(n => n.id).sort(), [a.id, b.id].sort());
  const all = await notes(env), inside = all.filter(n => n.folder_id === r.note.id).sort((x, z) => x.position - z.position);
  assert.deepEqual(inside.map(n => n.id), [a.id, b.id], 'the card dropped on comes first, then the one dragged');
  assert.ok(inside.every(n => n.business_id === a.business_id));
});

test('a folder needs at least two notes that still exist', async () => {
  const { env } = d1();
  const [a] = await notes(env);
  const f = await note(env, { kind: 'folder', title: 'F' });
  await assert.rejects(saveNote(env, { kind: 'folder', note_ids: [a.id, 99999] }), /no longer exist/);
  await assert.rejects(saveNote(env, { kind: 'folder', note_ids: [a.id, f.id] }), /no longer exist/, 'a folder never goes inside another folder');
});

test('saving a note returns the saved note; saving only the title keeps the rest', async () => {
  const { env } = d1();
  const [a] = await notes(env);
  const saved = await note(env, { title: 'Shorter title' }, a.id);
  assert.equal(saved.title, 'Shorter title');
  assert.equal(saved.body, a.body);
  assert.equal(saved.subject, a.subject);
  assert.ok(saved.updated_at >= a.updated_at);
});

test('a note keeps its variations, cleaned and capped, and a copy keeps them too', async () => {
  const { env } = d1();
  const [a] = await notes(env);
  assert.deepEqual(a.variations, []);   // existing notes start with none
  const many = Array.from({ length: 12 }, (_, i) => ({ subject: `  Subject ${i}  `, body: `Body ${i}`, extra: 'x' }));
  const n = await note(env, { variations: many }, a.id);
  assert.equal(n.variations.length, 9);
  assert.deepEqual(n.variations[0], { subject: 'Subject 0', body: 'Body 0' });
  const kept = await note(env, { title: 'Renamed' }, a.id);   // other edits leave them alone
  assert.equal(kept.variations.length, 9);
  const copy = (await body(await duplicateNote(env, a.id))).note;
  assert.deepEqual(copy.variations, n.variations);
  assert.deepEqual((await note(env, { variations: [] }, a.id)).variations, []);
});
