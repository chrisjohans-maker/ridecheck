// "Distance in context" for the Log's insights: a total like 600 mi read as a
// trip the rider knows, "Chicago → Atlanta", measured from where they ride.
// Straight-line (great-circle) miles, so the wording says "in a straight line".
// Pure: the caller passes the rides, known places and the current location.
import { CITIES } from './cities.js';

export const EARTH_MI = 24901;

export function crowMiles(a, b) {
  const r = x => x * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

// Where the rider rides from: the location most of these rides were logged at
// (log entries carry the location's label; `places` — saved and recent
// locations — carry its coordinates), else the current location. A week away
// doesn't move home. Returns { name, lat, lon } or null.
export function homeFor(rides, places, current) {
  const counts = new Map();
  for (const e of rides || []) if (e?.location) counts.set(e.location, (counts.get(e.location) || 0) + 1);
  const byLabel = new Map((places || []).filter(p => p?.label && Number.isFinite(p.lat) && Number.isFinite(p.lon)).map(p => [p.label, p]));
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  for (const [label] of ranked) {
    const p = byLabel.get(label) || (current?.label === label ? current : null);
    if (p && Number.isFinite(p.lat) && Number.isFinite(p.lon)) return { name: p.city || label.split(',')[0], lat: p.lat, lon: p.lon };
  }
  if (current && Number.isFinite(current.lat) && Number.isFinite(current.lon)) {
    return { name: current.city || (current.label || '').split(',')[0] || 'Home', lat: current.lat, lon: current.lon };
  }
  return null;
}

// The trip a total reads as, from the rider's home, each within `tol` of the
// distance: a one-way trip, then there-and-back, in the rider's own country
// first, then to a big city abroad (a million people or more, so it's a name
// people know); failing those, "farther than" the biggest home-country city it
// passes. The biggest city wins a tie. From ~90% of the way round the Earth
// on, laps of the world instead. Returns null when nothing fits.
//   { kind: 'to' | 'back' | 'past', from, to, mi } | { kind: 'world', times }
export function distanceInContext(totalMi, home, { cities = CITIES, tol = 0.1, minMi = 25, worldPopK = 1000 } = {}) {
  if (!home || !(totalMi >= minMi)) return null;
  if (totalMi >= EARTH_MI * 0.9) return { kind: 'world', times: totalMi / EARTH_MI };
  const all = cities.map(([name, lat, lon, pop, iso]) => ({ name, pop, iso, d: crowMiles(home, { lat, lon }) }))
    .filter(c => c.d >= minMi);
  if (!all.length) return null;
  const homeIso = homeCountry(all);
  const local = all.filter(c => c.iso === homeIso), abroad = all.filter(c => c.iso !== homeIso && c.pop >= worldPopK);
  const biggest = list => list.length ? list.reduce((a, b) => (b.pop > a.pop ? b : a)) : null;
  const near = (list, target) => biggest(list.filter(c => Math.abs(c.d - target) <= tol * target));
  const as = (kind, c) => c && { kind, from: home.name, to: c.name, mi: c.d };
  return as('to', near(local, totalMi)) || as('back', near(local, totalMi / 2))
    || as('to', near(abroad, totalMi)) || as('back', near(abroad, totalMi / 2))
    || as('past', biggest(local.filter(c => c.d <= totalMi && c.d >= totalMi * 0.6)))
    || null;
}

// The rider's country: that of the nearest city, if one is within 500 mi.
function homeCountry(list) {
  if (!list.length) return null;
  const nearest = list.reduce((a, b) => (b.d < a.d ? b : a));
  return nearest.d < 500 ? nearest.iso : null;
}

// "That's about Chicago → Atlanta in a straight line"
export function contextLine(c) {
  if (!c) return '';
  if (c.kind === 'world') {
    return c.times < 1 ? `That's ${Math.round(c.times * 100)}% of the way around the world`
      : `That's ${c.times >= 10 ? Math.round(c.times) : c.times.toFixed(1)}× around the world`;
  }
  if (c.kind === 'past') return `That's farther than ${c.from} → ${c.to} in a straight line`;
  return `That's about ${c.from} → ${c.to}${c.kind === 'back' ? ' and back' : ''} in a straight line`;
}

// The cities the miles have reached so far, for "Your miles, mapped": a ladder
// of cities at growing straight-line distances from home, each marked with the
// ride that took the running total past it. The ladder keeps one city per
// stretch of distance (no two within `tol` of each other), home-country cities
// first and then big cities abroad, the biggest winning; `pin` (the city the
// Insights line names) always makes it, so the map and the line agree. Past
// the farthest city, laps of the world.
//   { home, total, reached: [{ name, lat, lon, mi, date, world? }], next: { …, toGo } | null }
export function milestones(rides, home, { cities = CITIES, pin = null, tol = 0.12, minMi = 25, localPopK = 500, worldPopK = 3000 } = {}) {
  if (!home) return null;
  const sorted = (rides || []).filter(e => e && typeof e.date === 'string' && e.distanceMi > 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const total = sorted.reduce((s, e) => s + e.distanceMi, 0);
  const all = cities.map(([name, lat, lon, pop, iso]) => ({ name, lat, lon, pop, iso, d: crowMiles(home, { lat, lon }) }))
    .filter(c => c.d >= minMi);
  const homeIso = homeCountry(all);
  const byPop = (a, b) => b.pop - a.pop;
  const order = [
    ...all.filter(c => c.name === pin),
    ...all.filter(c => c.name !== pin && c.iso === homeIso && c.pop >= localPopK).sort(byPop),
    ...all.filter(c => c.name !== pin && c.iso !== homeIso && c.pop >= worldPopK).sort(byPop),
  ];
  const ladder = [];
  for (const c of order) {
    if (!ladder.some(a => Math.abs(a.d - c.d) <= tol * Math.max(a.d, c.d))) ladder.push(c);
  }
  ladder.sort((a, b) => a.d - b.d);
  const stops = ladder.map(c => ({ name: c.name, lat: c.lat, lon: c.lon, mi: c.d }));
  for (let k = 1; k <= Math.floor(total / EARTH_MI) + 1; k++) {
    stops.push({ name: k === 1 ? 'Around the world' : `${k} times around the world`, mi: k * EARTH_MI, world: true });
  }
  const reached = [];
  let run = 0, i = 0;
  for (const e of sorted) {
    run += e.distanceMi;
    while (i < stops.length && stops[i].mi <= run) reached.push({ ...stops[i++], date: e.date });
  }
  const next = stops[i] ? { ...stops[i], toGo: stops[i].mi - total } : null;
  return { home, total, reached, next };
}

// Points along the shortest path over the globe from a to b ({lat, lon}), for
// drawing the line on a flat map, where long ones curve. [{lat, lon}, …]
export function greatCircle(a, b, n = 48) {
  const r = Math.PI / 180;
  const v = p => [Math.cos(p.lat * r) * Math.cos(p.lon * r), Math.cos(p.lat * r) * Math.sin(p.lon * r), Math.sin(p.lat * r)];
  const A = v(a), B = v(b);
  const w = Math.acos(Math.max(-1, Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2])));
  if (w < 1e-9 || Math.PI - w < 1e-6) return [{ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon }];
  const out = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n, s1 = Math.sin((1 - t) * w) / Math.sin(w), s2 = Math.sin(t * w) / Math.sin(w);
    const x = s1 * A[0] + s2 * B[0], y = s1 * A[1] + s2 * B[1], z = s1 * A[2] + s2 * B[2];
    out.push({ lat: Math.atan2(z, Math.hypot(x, y)) / r, lon: Math.atan2(y, x) / r });
  }
  return out;
}
