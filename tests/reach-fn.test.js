import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { handle, validFragment, base62 } from '../netlify/functions/reach.mjs';
import { encodeReach, decodeReach, reachIdFromPath, shortReachUrl, isReachId } from '../src/lib/sharelink.js';

const fakeStore = () => {
  const m = new Map();
  return {
    m,
    get: async (k, o) => (m.has(k) ? (o?.type === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null),
    setJSON: async (k, v) => { m.set(k, JSON.stringify(v)); },
  };
};
const sha = f => createHash('sha256').update(f).digest();
const home = { name: 'Chicago', lat: 41.88, lon: -87.62 };
const rides = [
  { date: '2026-06-01', distanceMi: 24.3 }, { date: '2026-06-03', distanceMi: 31 }, { date: '2026-06-03T18:00', distanceMi: 5 },
  { date: '2026-09-12', distanceMi: 62.5 },
];
const frag = encodeReach({ home, rides, scope: '2026', unit: 'mi', trip: { kind: 'to', to: 'Denver' } });
const deps = (store, extra = {}) => ({ store, hash: sha, now: () => Date.parse('2027-01-01T12:00:00Z'), ...extra });

describe('reach function', () => {
  it('keeps a globe link and gives it back by a short id', async () => {
    const store = fakeStore();
    const made = await handle({ method: 'POST', body: { f: frag }, ...deps(store) });
    expect(made.status).toBe(200);
    expect(made.body.id).toMatch(/^[0-9A-Za-z]{8}$/);
    expect(JSON.parse(store.m.get(made.body.id))).toEqual({ f: frag, day: '2027-01-01' });
    const read = await handle({ method: 'GET', id: made.body.id, ...deps(store) });
    expect(read).toEqual({ status: 200, body: { f: frag }, immutable: true });
    expect(decodeReach(read.body.f).rides.length).toBe(3);
  });

  it('gives the same season the same link, kept once', async () => {
    const store = fakeStore();
    const a = await handle({ method: 'POST', body: { f: frag }, ...deps(store) });
    const b = await handle({ method: 'POST', body: { f: frag }, ...deps(store) });
    expect(b.body.id).toBe(a.body.id);
    expect(store.m.size).toBe(1);
  });

  it('lengthens the id when a different season already has those 8 characters', async () => {
    const store = fakeStore();
    const clash = () => new Uint8Array(32).fill(7); // every fragment hashes alike
    const other = encodeReach({ home, rides: rides.slice(0, 1), scope: '2026', unit: 'mi' });
    const a = await handle({ method: 'POST', body: { f: frag }, ...deps(store, { hash: clash }) });
    const b = await handle({ method: 'POST', body: { f: other }, ...deps(store, { hash: clash }) });
    expect(a.body.id).toHaveLength(8);
    expect(b.body.id).toHaveLength(9);
    expect((await handle({ method: 'GET', id: b.body.id, ...deps(store) })).body.f).toBe(other);
  });

  it('keeps only globe links', async () => {
    const store = fakeStore();
    const junk = Buffer.from(JSON.stringify({ hello: 'world' })).toString('base64url');
    const v2 = Buffer.from(JSON.stringify({ v: 2, a: 1, o: 1, d: '2026-01-01', r: '0.a' })).toString('base64url');
    for (const f of [undefined, '', 'not base64 !', junk, v2, 'A'.repeat(60001)]) {
      expect((await handle({ method: 'POST', body: { f }, ...deps(store) })).status).toBe(400);
    }
    expect((await handle({ method: 'POST', body: null, ...deps(store) })).status).toBe(400);
    expect(store.m.size).toBe(0);
  });

  it('says so for an unknown or malformed id, and other methods', async () => {
    const store = fakeStore();
    expect((await handle({ method: 'GET', id: 'Zz12Zz12', ...deps(store) })).status).toBe(404);
    expect((await handle({ method: 'GET', id: '../x', ...deps(store) })).status).toBe(400);
    expect((await handle({ method: 'GET', id: null, ...deps(store) })).status).toBe(400);
    expect((await handle({ method: 'DELETE', ...deps(store) })).status).toBe(405);
  });

  it('accepts what encodeReach writes, including a long world season', () => {
    const many = Array.from({ length: 1500 }, (_, i) => ({ date: new Date(Date.UTC(2020, 0, 1) + i * 1.7 * 864e5).toISOString().slice(0, 10), distanceMi: 20 + (i % 40) }));
    const big = encodeReach({ home: { name: 'São Paulo', lat: -23.55, lon: -46.63 }, rides: many, scope: 'All time', unit: 'km', trip: { kind: 'world' } });
    expect(validFragment(frag)).toBe(true);
    expect(validFragment(big)).toBe(true);
  });

  it('writes ids from letters and digits only', () => {
    expect(base62(new Uint8Array(32).fill(255), 8)).toMatch(/^[0-9A-Za-z]{8}$/);
    expect(base62(new Uint8Array(32), 8)).toBe('00000000');
  });
});

describe('short link helpers', () => {
  it('builds and reads /r/<id>', () => {
    expect(shortReachUrl('https://x.app/', 'Ab3xK9pQ')).toBe('https://x.app/r/Ab3xK9pQ');
    expect(reachIdFromPath('/r/Ab3xK9pQ')).toBe('Ab3xK9pQ');
    expect(reachIdFromPath('/r/Ab3xK9pQ/')).toBe('Ab3xK9pQ');
    expect(reachIdFromPath('/r/')).toBeNull();
    expect(reachIdFromPath('/r/index.html')).toBeNull();
    expect(reachIdFromPath('/r/og.png')).toBeNull();
    expect(reachIdFromPath('/r/short')).toBeNull();
    expect(reachIdFromPath('/')).toBeNull();
    expect(isReachId('Ab3xK9pQ')).toBe(true);
    expect(isReachId('Ab3x-9pQ')).toBe(false);
  });
});
