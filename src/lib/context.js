// "Distance in context" for the Log's insights: a total like 600 mi read as a
// trip the rider knows, "Chicago → Atlanta", measured from where they ride.
// Straight-line (great-circle) miles, so the wording says "as the crow flies".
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
  const nearest = all.reduce((a, b) => (b.d < a.d ? b : a));
  const homeIso = nearest.d < 500 ? nearest.iso : null;
  const local = all.filter(c => c.iso === homeIso), abroad = all.filter(c => c.iso !== homeIso && c.pop >= worldPopK);
  const biggest = list => list.length ? list.reduce((a, b) => (b.pop > a.pop ? b : a)) : null;
  const near = (list, target) => biggest(list.filter(c => Math.abs(c.d - target) <= tol * target));
  const as = (kind, c) => c && { kind, from: home.name, to: c.name, mi: c.d };
  return as('to', near(local, totalMi)) || as('back', near(local, totalMi / 2))
    || as('to', near(abroad, totalMi)) || as('back', near(abroad, totalMi / 2))
    || as('past', biggest(local.filter(c => c.d <= totalMi && c.d >= totalMi * 0.6)))
    || null;
}

// "That's about Chicago → Atlanta, as the crow flies"
export function contextLine(c) {
  if (!c) return '';
  if (c.kind === 'world') {
    return c.times < 1 ? `That's ${Math.round(c.times * 100)}% of the way around the world`
      : `That's ${c.times >= 10 ? Math.round(c.times) : c.times.toFixed(1)}× around the world`;
  }
  if (c.kind === 'past') return `That's farther than ${c.from} → ${c.to}, as the crow flies`;
  return `That's about ${c.from} → ${c.to}${c.kind === 'back' ? ' and back' : ''}, as the crow flies`;
}
