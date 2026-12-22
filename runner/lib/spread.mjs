/**
 * Work through a list with a few lanes at once. Spread pace (gap > 0): starts are spaced out at uneven gaps, one slot per
 * item. A lane takes its item before it waits for a slot, so slots and items always match: a lane with nothing left to do
 * ends at once instead of waiting for a slot nobody needs (which kept small finished runs open for many minutes).
 * An item still waiting for its slot when the run is stopped is never started.
 */
export async function runLanes(list, { lanes, gap = 0, halted = () => false, work, rand = Math.random, tick = 1000 }) {
  let nextAt = Date.now() + (gap ? gap * rand() : 0);   // the first one too starts at a random moment, not on the minute
  const slot = async () => {
    const at = nextAt; nextAt = Math.max(nextAt, Date.now()) + gap * (0.4 + rand() * 1.2);
    while (Date.now() < at && !halted()) await new Promise(r => setTimeout(r, Math.max(1, Math.min(tick, at - Date.now()))));
  };
  await Promise.all(Array.from({ length: Math.min(lanes, list.length) }, async () => {
    while (list.length && !halted()) {
      const item = list.shift();
      if (gap) { await slot(); if (halted()) return; }
      await work(item);
    }
  }));
}
