import { describe, it, expect } from 'vitest';
import { encodeReach, decodeReach, reachUrl } from '../src/lib/sharelink.js';

const HOME = { name: 'Chicago', lat: 41.87563, lon: -87.62441 };
const ride = (date, distanceMi, extra = {}) => ({ date, distanceMi, ...extra });

describe('share link', () => {
  it('round-trips the rides as miles per day', () => {
    const rides = [ride('2026-06-01T07:10', 30.2), ride('2026-06-01T18:00', 10), ride('2026-06-03T08:00', 25.55), ride('2026-11-07T10:45', 32.1)];
    const d = decodeReach(encodeReach({ home: HOME, rides, scope: '2026', unit: 'mi', trip: { kind: 'to', to: 'Honolulu' } }));
    expect(d.rides).toEqual([
      { date: '2026-06-01T12:00', distanceMi: 40.2 },
      { date: '2026-06-03T12:00', distanceMi: 25.6 },
      { date: '2026-11-07T12:00', distanceMi: 32.1 },
    ]);
    expect(d).toMatchObject({ scope: '2026', unit: 'mi', trip: { kind: 'to', from: 'Chicago', to: 'Honolulu' } });
  });
  it('rounds home to about 10 km and carries nothing else about the rides', () => {
    const rides = [ride('2026-06-01T07:10', 30, { notes: 'secret', feel: 'great', bikeType: 'road', location: '123 Main St', tempF: 41 })];
    const frag = encodeReach({ home: HOME, rides, scope: 'Jun 2026', unit: 'km', trip: null });
    const d = decodeReach(frag);
    expect(d.home).toEqual({ name: 'Chicago', lat: 41.9, lon: -87.6 });
    const raw = JSON.parse(Buffer.from(frag.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
    expect(Object.keys(raw).sort()).toEqual(['a', 'd', 'n', 'o', 'r', 's', 'u', 'v']);
    expect(JSON.stringify(raw)).not.toMatch(/secret|great|road|Main|07:10/);
    expect(d.unit).toBe('km');
    expect(d.trip).toBeNull();
  });
  it('keeps a season short enough to text', () => {
    const rides = Array.from({ length: 160 }, (_, i) => ride(new Date(Date.UTC(2026, 5, 1) + i * 864e5).toISOString().slice(0, 10) + 'T08:00', 20 + (i % 17) * 1.7));
    const url = reachUrl('https://ridecheckforvampires.netlify.app', encodeReach({ home: HOME, rides, scope: '2026', unit: 'mi', trip: { kind: 'to', to: 'Honolulu' } }));
    expect(url.startsWith('https://ridecheckforvampires.netlify.app/r/#')).toBe(true);
    expect(url.length).toBeLessThan(1600);
    expect(url).toMatch(/^[A-Za-z0-9:/._#-]+$/);   // nothing a messaging app would cut the link at
  });
  it('has nothing to share without a home or rides', () => {
    expect(encodeReach({ home: null, rides: [ride('2026-06-01', 5)] })).toBeNull();
    expect(encodeReach({ home: HOME, rides: [] })).toBeNull();
    expect(encodeReach({ home: HOME, rides: [ride('2026-06-01', 0)] })).toBeNull();
  });
  it('refuses anything malformed', () => {
    const good = encodeReach({ home: HOME, rides: [ride('2026-06-01', 5)], scope: '2026', unit: 'mi' });
    expect(decodeReach(good)).not.toBeNull();
    expect(decodeReach('#' + good)).not.toBeNull();
    const enc = o => Buffer.from(JSON.stringify(o)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const base = { v: 1, n: 'X', a: 1, o: 2, s: '', u: 'mi', d: '2026-06-01', r: '0.a' };
    for (const bad of ['', 'not base64!', '%%%', enc({ ...base, v: 2 }), enc({ ...base, a: 95 }), enc({ ...base, o: 'x' }),
      enc({ ...base, d: '2026-13-45' }), enc({ ...base, r: '0.a,0.b' }), enc({ ...base, r: '0.0' }), enc({ ...base, r: 'zz' }), enc({ ...base, n: 5 })]) {
      expect(decodeReach(bad)).toBeNull();
    }
  });
  it('never lets a name become markup', () => {
    const d = decodeReach(encodeReach({ home: { ...HOME, name: '<img src=x onerror=alert(1)>' }, rides: [ride('2026-06-01', 5)] }));
    expect(d.home.name).toBe('<img src=x onerror=alert(1)>'.slice(0, 60));   // kept as text; the page escapes it
  });
});
