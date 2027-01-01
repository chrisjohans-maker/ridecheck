// Short links for "Text these insights": the text carries
// https://ridecheckforvampires.netlify.app/r/Ab3xK9pQ instead of /r/#<a
// thousand-plus characters>.
//
//   POST { f }       → { id }   keep a globe link's data (src/lib/sharelink.js, format 1)
//   GET  ?id=<id>    → { f }    the /r/<id> page reads it back (src/share.js)
//
// What's kept is exactly what the long link carried and nothing more: the home
// city's name and position rounded to 0.1° (about 10 km), the period shown,
// the distance unit, the Insights line's trip, and miles per day. No account,
// address, device or time of day; only the date it was kept. The id comes
// from the data itself, so sharing the same season twice gives the same link
// and keeps it once. Anyone with the link can open it, as with the long one.
//
// Functions v2 (a default export taking a Request): Netlify Blobs is set up
// for these automatically. Lambda-style handlers need connectLambda(event).
import { getStore } from '@netlify/blobs';
import { createHash } from 'node:crypto';

const MAX_F = 60000;                 // the cap decodeReach() enforces
const ID_RE = /^[0-9A-Za-z]{8,12}$/;
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

// n base-62 digits of a hash: letters and digits only, so nothing at the end
// of a link gets mistaken for punctuation by a messaging app.
export function base62(bytes, n) {
  let x = 0n;
  for (const b of bytes) x = (x << 8n) | BigInt(b);
  let s = '';
  while (s.length < n) { s = B62[Number(x % 62n)] + s; x /= 62n; }
  return s;
}

// Only globe links are kept: the shape encodeReach() writes, within its limits.
export function validFragment(f) {
  if (typeof f !== 'string' || !f || f.length > MAX_F || !/^[A-Za-z0-9_-]+$/.test(f)) return false;
  try {
    const d = JSON.parse(Buffer.from(f, 'base64url').toString('utf8'));
    return !!d && d.v === 1
      && typeof d.r === 'string' && /^[0-9a-z]+\.[0-9a-z]+(,[0-9a-z]+\.[0-9a-z]+)*$/.test(d.r)
      && typeof d.d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.d)
      && Number.isFinite(d.a) && Math.abs(d.a) <= 90
      && Number.isFinite(d.o) && Math.abs(d.o) <= 180;
  } catch { return false; }
}

// Core logic, with the store, hash and clock passed in so tests use fakes.
export async function handle({ method, id, body, store, hash, now }) {
  if (method === 'GET') {
    if (!ID_RE.test(id || '')) return { status: 400, body: { error: 'Bad link' } };
    const rec = await store.get(id, { type: 'json' });
    if (!rec || !validFragment(rec.f)) return { status: 404, body: { error: 'No rides behind this link' } };
    return { status: 200, body: { f: rec.f }, immutable: true };
  }
  if (method === 'POST') {
    const f = body && body.f;
    if (!validFragment(f)) return { status: 400, body: { error: 'Not a globe link' } };
    const h = hash(f);
    // 8 characters; a longer id only if a different season already has those 8.
    for (let n = 8; n <= 12; n++) {
      const key = base62(h, n);
      const rec = await store.get(key, { type: 'json' });
      if (rec && rec.f === f) return { status: 200, body: { id: key } };
      if (!rec) {
        await store.setJSON(key, { f, day: new Date(now()).toISOString().slice(0, 10) });
        return { status: 200, body: { id: key } };
      }
    }
    return { status: 500, body: { error: 'No free link' } };
  }
  return { status: 405, body: { error: 'Method not allowed' } };
}

const reply = (status, body, immutable) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json',
    // An id always means the same data, so a read can be cached for good.
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-store',
  },
});

export default async (req) => {
  try {
    let body = null;
    if (req.method === 'POST') {
      const text = await req.text();
      if (text.length > MAX_F + 1000) return reply(413, { error: 'Too big' });
      try { body = JSON.parse(text); } catch { return reply(400, { error: 'Not JSON' }); }
    }
    // Strong consistency: the person texted may open the link seconds after
    // it's made, possibly through a different region.
    const store = getStore({ name: 'ridecheck-reach', consistency: 'strong' });
    const res = await handle({
      method: req.method,
      id: new URL(req.url).searchParams.get('id'),
      body,
      store,
      hash: f => createHash('sha256').update(f).digest(),
      now: () => Date.now(),
    });
    return reply(res.status, res.body, res.immutable);
  } catch (err) {
    console.error('reach failed:', err);
    return reply(500, { error: 'Server error' });
  }
};
