// How fast the runner asks Google Maps for areas, and how many real-browser checks run at once.
import { availableParallelism, loadavg } from 'node:os';

/** Starts at least `gap` ms apart, however many workers ask. slowDown() widens the gap for the rest of the run. */
export class Pacer {
  constructor(gap, max = gap * 8) { this.gap = gap; this.max = max; this.next = 0; }
  async turn() {
    const now = Date.now(), at = Math.max(now, this.next);
    this.next = at + this.gap;
    if (at > now) await new Promise(r => setTimeout(r, at - now));
  }
  slowDown() { this.gap = Math.min(this.max, Math.max(500, this.gap * 3)); }
}

/** Browser checks at once: more than one per core (they mostly wait on websites), fewer while the machine is overloaded. */
export function browserSlotsFor(cores = availableParallelism(), load = loadavg()[0], fixed = 0) {
  if (fixed > 0) return fixed;
  const base = Math.max(4, Math.min(16, cores * 3));
  return load > cores * 2.5 ? Math.max(4, Math.floor(base / 2)) : base;
}

/** What gosom (fast mode) has said so far: 'done' once its one line of results is complete, 'failed' once it gave up. */
export function gosomState(text, stderr) {
  const end = String(text || '').indexOf('\n');
  if (end > 0) { try { JSON.parse(text.slice(0, end)); return 'done'; } catch { /* still being written */ } }
  return /error while processing job/i.test(stderr || '') ? 'failed' : 'running';
}
