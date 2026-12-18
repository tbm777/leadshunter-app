// Every file the browser or the robot loads parses as an ES module. A browser module with a mistake (like a name declared
// twice) stops the whole page, and no other test imports these files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const files = [];
const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(js|mjs)$/.test(f)) files.push(p); } };
['public', 'runner', 'src', 'extension'].forEach(walk);

test('browser, robot and worker files all parse as modules', () => {
  assert.ok(files.length > 10);
  const bad = files.filter(f => spawnSync(process.execPath, ['--input-type=module', '--check'], { input: readFileSync(f) }).status !== 0);
  assert.deepEqual(bad, []);
});
