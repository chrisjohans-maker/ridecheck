// The link in "Text these insights" that opens the rider's globe for the
// person they text (the /r/ page). Pure.
//
// The data goes one of two ways. Normally the app keeps it on RideCheck's
// server (netlify/functions/reach.mjs) and texts a short link, /r/<id>: a
// thousand-character link reads as junk in a text. With no connection, the
// data travels in the link itself, after the "#", which browsers never send
// to a server. Either way it's the same data:
//   - home: the city name and its position rounded to 0.1° (about 10 km)
//   - the period shown (e.g. "2026"), the distance unit, and the Insights
//     line's trip (so the page says what the text said)
//   - miles per day ridden. No times, routes, notes, feel or bike.
// Format 1: base64url of JSON; each day is "<days since the one before>.<tenths
// of a mile>", in base 36.

const DAY = 864e5;
const KINDS = ['to', 'back', 'past', 'world'];
const round1 = x => Math.round(x * 10) / 10;
const isoDay = t => new Date(t).toISOString().slice(0, 10);

function b64url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

// → the fragment (without "#"), or null when there's nothing to share.
export function encodeReach({ home, rides, scope, unit, trip }) {
  if (!home || !Number.isFinite(home.lat) || !Number.isFinite(home.lon)) return null;
  const byDay = new Map();
  for (const e of rides || []) {
    if (!e || typeof e.date !== 'string' || !(e.distanceMi > 0)) continue;
    const d = e.date.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    byDay.set(d, (byDay.get(d) || 0) + e.distanceMi);
  }
  const days = [...byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!days.length) return null;
  let prev = Date.parse(days[0][0] + 'T00:00Z');
  const r = days.map(([d, mi]) => {
    const t = Date.parse(d + 'T00:00Z'), gap = Math.round((t - prev) / DAY);
    prev = t;
    return `${gap.toString(36)}.${Math.max(1, Math.round(mi * 10)).toString(36)}`;
  }).join(',');
  const body = { v: 1, n: String(home.name || 'Home').slice(0, 60), a: round1(home.lat), o: round1(home.lon), s: String(scope || '').slice(0, 24), u: unit === 'km' ? 'km' : 'mi', d: days[0][0], r };
  if (trip && KINDS.includes(trip.kind)) { body.k = trip.kind; if (trip.to) body.c = String(trip.to).slice(0, 60); }
  return b64url(JSON.stringify(body));
}

export const reachUrl = (origin, fragment) => `${origin.replace(/\/$/, '')}/r/#${fragment}`;

// The short form: /r/<id>, the id from netlify/functions/reach.mjs.
const REACH_ID = /^[0-9A-Za-z]{8,12}$/;
export const isReachId = id => typeof id === 'string' && REACH_ID.test(id);
export const shortReachUrl = (origin, id) => `${origin.replace(/\/$/, '')}/r/${id}`;
// The id in a /r/<id> path, or null (the long form's path is plain /r/).
export function reachIdFromPath(pathname) {
  const m = /^\/r\/([^/]+)\/?$/.exec(String(pathname || ''));
  return m && isReachId(m[1]) ? m[1] : null;
}

// ← { home, rides: [{ date, distanceMi }], scope, unit, trip } or null for
// anything malformed (the fragment is whatever someone pasted).
export function decodeReach(fragment) {
  try {
    const s = String(fragment || '').replace(/^#/, '');
    if (!s || s.length > 60000 || !/^[A-Za-z0-9_-]+$/.test(s)) return null;
    const b = JSON.parse(unb64url(s));
    if (!b || b.v !== 1) return null;
    const lat = +b.a, lon = +b.o;
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180) || typeof b.n !== 'string' || typeof b.r !== 'string') return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.d) || Number.isNaN(Date.parse(b.d + 'T00:00Z'))) return null;
    const parts = b.r.split(',');
    if (!parts.length || parts.length > 20000) return null;
    let t = Date.parse(b.d + 'T00:00Z');
    const rides = [];
    for (let i = 0; i < parts.length; i++) {
      const m = /^([0-9a-z]+)\.([0-9a-z]+)$/.exec(parts[i]);
      if (!m) return null;
      const gap = parseInt(m[1], 36), tenths = parseInt(m[2], 36);
      if (!(gap >= 0 && gap <= 20000) || (i > 0 && gap === 0) || !(tenths > 0 && tenths <= 20000)) return null;
      t += gap * DAY;
      rides.push({ date: `${isoDay(t)}T12:00`, distanceMi: tenths / 10 });
    }
    const home = { name: b.n.slice(0, 60) || 'Home', lat, lon };
    const trip = KINDS.includes(b.k) ? { kind: b.k, from: home.name, to: typeof b.c === 'string' ? b.c.slice(0, 60) : null } : null;
    return { home, rides, scope: typeof b.s === 'string' ? b.s.slice(0, 24) : '', unit: b.u === 'km' ? 'km' : 'mi', trip };
  } catch {
    return null;
  }
}
