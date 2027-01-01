// Season replay for "Your miles, mapped" (pure): the running total over the
// rides' real dates, and the pacing of the replay.
//
// The replay is paced by city, not by calendar: a calendar-even replay rips
// through a busy June (eight cities in a week and a half) and then crawls.
// Here the reach grows out to each city, easing in, and holds there for a
// beat; a long gap between two cities takes a little longer than a busy week,
// so the season's rhythm still shows. The scrubber stays on the calendar.

const DAY = 864e5;

// Running total over time: [t, miles] points, starting at zero the day before
// the first ride, then one per ride.
export function rideSeries(rides) {
  const sorted = (rides || []).filter(e => e && typeof e.date === 'string' && e.distanceMi > 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!sorted.length) return null;
  const t0 = new Date(sorted[0].date).getTime() - DAY;
  const pts = [[t0, 0]];
  let run = 0;
  for (const e of sorted) { run += e.distanceMi; pts.push([Math.max(new Date(e.date).getTime(), pts[pts.length - 1][0]), run]); }
  return { pts, t0, t1: pts[pts.length - 1][0], total: run };
}

// Miles as of a time: every ride on or before it.
export function milesAtTime(s, t) {
  const p = s.pts;
  if (t < p[1][0]) return 0;
  if (t >= s.t1) return s.total;
  let lo = 1, hi = p.length - 1;            // the last ride at or before t
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (p[mid][0] <= t) lo = mid; else hi = mid; }
  return p[hi][0] <= t ? p[hi][1] : p[lo][1];
}

// The date of the ride that took the total to `mi`, so the date on screen
// as a city lights up is the one its row shows. Before any miles: the
// first ride.
export function timeAtMiles(s, mi) {
  const p = s.pts;
  if (mi <= 0) return p[1][0];
  if (mi >= s.total) return s.t1;
  let lo = 0, hi = p.length - 1;            // the first ride whose total reaches mi
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (p[mid][1] < mi - 1e-9) lo = mid; else hi = mid; }
  return p[hi][0];
}

// The replay from `fromMi` to the total: one segment per stop passed on the
// way (a city, or a lap of the world), then the last stretch to the total.
//   grow: seconds for the reach to travel to the stop, `minGrow` plus
//         `perDay` for each day the rides took, at most `maxGrow`
//   hold: seconds it rests on the stop
// If the whole replay would run longer than `maxTotal` seconds (years of
// rides), every segment shrinks to fit, down to a floor.
export function replayPlan(s, stops, { fromMi = 0, minGrow = 0.5, maxGrow = 1.4, perDay = 0.02, hold = 0.45, maxTotal = 30, minGrowFloor = 0.3, holdFloor = 0.25 } = {}) {
  const segs = [];
  let at = fromMi;
  const targets = (stops || []).filter(c => c.mi > fromMi && c.mi <= s.total);
  const add = (to, stop) => {
    const days = Math.max(0, (timeAtMiles(s, to) - timeAtMiles(s, at)) / DAY);
    segs.push({ from: at, to, grow: Math.min(maxGrow, minGrow + perDay * days), hold: stop ? hold : 0, stop: stop || null });
    at = to;
  };
  for (const c of targets) add(c.mi, c);
  if (s.total - at > 1e-9) add(s.total, null);
  let total = segs.reduce((x, g) => x + g.grow + g.hold, 0);
  if (total > maxTotal) {
    const k = maxTotal / total;
    for (const g of segs) { g.grow = Math.max(minGrowFloor, g.grow * k); if (g.hold) g.hold = Math.max(holdFloor, g.hold * k); }
    total = segs.reduce((x, g) => x + g.grow + g.hold, 0);
  }
  return { segs, total };
}

const ease = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

// Where the replay is `sec` seconds in: { mi, done, index } (index = segment).
export function replayAt(plan, sec) {
  let t = sec;
  for (let i = 0; i < plan.segs.length; i++) {
    const g = plan.segs[i];
    if (t < g.grow) return { mi: g.from + (g.to - g.from) * ease(Math.max(0, t) / g.grow), done: false, index: i };
    t -= g.grow;
    if (t < g.hold) return { mi: g.to, done: false, index: i };
    t -= g.hold;
  }
  const last = plan.segs[plan.segs.length - 1];
  return { mi: last ? last.to : 0, done: true, index: plan.segs.length - 1 };
}
