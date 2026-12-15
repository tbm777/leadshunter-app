// Playbook drag and drop decisions: where a drop lands, and the name a folder made by dragging gets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dropZone, folderName } from '../public/shared/playbook.js';

const card = { left: 100, top: 100, right: 340, bottom: 340, width: 240, height: 240 };

test('resting in the middle of a card merges; its sides reorder', () => {
  assert.equal(dropZone(card, 220, 220), 'merge');
  assert.equal(dropZone(card, 110, 220), 'before');
  assert.equal(dropZone(card, 330, 220), 'after');
  assert.equal(dropZone(card, 200, 105), 'before', 'top edge: reorder by the half the pointer is in');
  assert.equal(dropZone(card, 260, 335), 'after');
});

test('no merging where folders are not allowed (inside a folder, or onto a folder)', () => {
  assert.equal(dropZone(card, 200, 220, false), 'before');
  assert.equal(dropZone(card, 240, 220, false), 'after');
});

test('a folder made by dragging is named after the words both titles start with', () => {
  assert.equal(folderName('Roofing Website Design', 'Roofing follow-up'), 'Roofing');
  assert.equal(folderName('HVAC missed calls - day 1', 'HVAC missed calls - day 4'), 'HVAC missed calls');
  assert.equal(folderName('Website pitch', 'Website pitch (copy)'), 'Website pitch');
  assert.equal(folderName('More booked jobs', 'Friendly follow-up'), 'New folder');
  assert.equal(folderName('The best offer', 'The worst offer'), 'New folder', 'a lone small word is no name');
  assert.equal(folderName('', ''), 'New folder');
});
