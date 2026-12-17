/* Campaign page dashboard ("the deck"): the small bits of math behind its rings and charts, kept pure so they're tested
   without a browser. Nothing here reads or writes the server: every number comes from what the page already loads. */

/** Ring segments for a donut drawn with stroke-dasharray: each value gets its share of the circle, in order, with a small
 *  gap between neighbours. Returns { len, off } per value (0 for a value of 0), offsets measured clockwise from the top. */
export function ringSegs(values, circ, gap = 0) {
  const vals = values.map(v => Math.max(0, +v || 0)), total = vals.reduce((a, b) => a + b, 0);
  const shown = vals.filter(v => v > 0).length, g = shown > 1 ? gap : 0;
  let at = 0;
  return vals.map(v => {
    if (!total || !v) return { len: 0, off: at };
    const len = Math.max(0, v / total * circ - g), seg = { len, off: at };
    at += v / total * circ;
    return seg;
  });
}

/** SVG path of an arc on a circle centred at (cx, cy), from angle a0 to a1 in degrees (0 = top, clockwise). */
export function arcPath(cx, cy, r, a0, a1) {
  const pt = a => { const t = (a - 90) * Math.PI / 180; return [cx + r * Math.cos(t), cy + r * Math.sin(t)].map(n => +n.toFixed(2)); };
  const [x0, y0] = pt(a0), [x1, y1] = pt(a1), large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  return `M${x0} ${y0}A${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

/** The hour of the day in Pacific time as a fraction (14.5 = 2:30 PM), and that day as YYYY-MM-DD. */
export function ptClock(now = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(now)).map(x => [x.type, x.value]));
  return { hour: (+p.hour % 24) + +p.minute / 60, day: `${p.year}-${p.month}-${p.day}` };
}

/** Today's sends as this screen saw them: [hour, sent] pairs kept per campaign and Pacific day in the browser.
 *  A new point is added when the count moves or every 10 minutes; at most 200 are kept. */
export function addSample(list, hour, sent) {
  const out = Array.isArray(list) ? list.filter(p => Array.isArray(p) && p.length === 2 && isFinite(p[0]) && isFinite(p[1])) : [];
  const last = out[out.length - 1];
  if (last && hour < last[0]) return out;   // the clock went backwards (a time-zone change): keep what we have
  if (!last || last[1] !== sent || hour - last[0] >= 1 / 6) out.push([+hour.toFixed(3), sent]);
  else out[out.length - 1] = [last[0], sent];
  return out.slice(-200);
}

/** Where the even pace says the campaign should be at a given hour: the day's target spread evenly over the sending hours. */
export function evenPace(target, start, end, hour) {
  if (!(end > start) || !(target > 0)) return 0;
  return Math.round(target * Math.min(1, Math.max(0, (hour - start) / (end - start))));
}
