import { describe, it, expect } from 'vitest';
import { milestones, greatCircle, crowMiles, distanceInContext, EARTH_MI } from '../src/lib/context.js';
import { milesMapSvg, frame, decode } from '../src/lib/milesmap.js';
import * as land from '../src/lib/land.js';

const CHI = { name: 'Chicago', lat: 41.8756, lon: -87.6244 };
const ride = (date, distanceMi) => ({ date: `${date}T08:00`, distanceMi });
// n rides of `mi` each, one a day from Jun 1 2026
const days = (n, mi) => Array.from({ length: n }, (_, i) => ride(new Date(2026, 5, 1 + i).toISOString().slice(0, 10), mi));

describe('milestones', () => {
  it('marks each city with the ride that took the total past it', () => {
    const m = milestones([ride('2026-06-03', 50), ride('2026-06-01', 50), ride('2026-06-05', 80)], CHI);
    expect(m.total).toBe(180);
    expect(m.reached.map(c => [c.name, c.date.slice(0, 10)])).toEqual([['Milwaukee', '2026-06-03'], ['Indianapolis', '2026-06-05']]);
    expect(m.next).toMatchObject({ name: 'Detroit' });
    expect(Math.round(m.next.toGo)).toBe(Math.round(m.next.mi - 180));
  });
  it('keeps one city per stretch of distance', () => {
    const m = milestones(days(100, 50), CHI);
    const all = [...m.reached, m.next].filter(c => !c.world);
    for (let i = 1; i < all.length; i++) expect(all[i].mi / all[i - 1].mi).toBeGreaterThan(1.12);
  });
  it('always includes the city the Insights line names', () => {
    const rides = days(16, 50);   // 800 mi: the line says Dallas
    const trip = distanceInContext(800, CHI);
    expect(trip.to).toBe('Dallas');
    const m = milestones(rides, CHI, { pin: trip.to });
    expect([...m.reached, m.next].map(c => c.name)).toContain('Dallas');
  });
  it('counts laps of the world past the farthest city', () => {
    const m = milestones(days(30, 1000), CHI);
    expect(m.reached.at(-1)).toMatchObject({ name: 'Around the world', world: true, mi: EARTH_MI });
    expect(m.next).toMatchObject({ name: '2 times around the world', world: true });
  });
  it('has nothing to say without a home', () => {
    expect(milestones(days(3, 50), null)).toBeNull();
    expect(milestones([], CHI)).toMatchObject({ total: 0, reached: [] });
  });
});

describe('greatCircle', () => {
  it('runs between the two places, bending toward the pole', () => {
    const LON = { lat: 51.51, lon: -0.13 };
    const p = greatCircle(CHI, LON, 20);
    expect(p[0].lat).toBeCloseTo(CHI.lat, 6); expect(p.at(-1).lon).toBeCloseTo(LON.lon, 6);
    expect(Math.max(...p.map(q => q.lat))).toBeGreaterThan(54);
    const legs = p.slice(1).reduce((s, q, i) => s + crowMiles(p[i], q), 0);
    expect(legs).toBeCloseTo(crowMiles(CHI, LON), 0);
  });
});

describe('milesmap', () => {
  it('decodes tenths, delta-coded', () => {
    expect(decode('10,20 5,-3')).toEqual(Object.assign([[1, 2], [1.5, 1.7]], { box: [1, 1.5, 1.7, 2] }));
  });
  it('frames a short reach on the region, not the world', () => {
    const v = frame(CHI, [{ name: 'Milwaukee', lat: 43.05, lon: -87.95, mi: 83 }]);
    expect(v.w).toBeGreaterThanOrEqual(9); expect(v.w).toBeLessThan(20);
    expect(v.w / v.h).toBeGreaterThanOrEqual(1.29); expect(v.w / v.h).toBeLessThanOrEqual(1.91);
  });
  it('draws the lines, the highlighted city and tap targets', () => {
    const m = milestones(days(20, 50), CHI);
    const svg = milesMapSvg(m, land);
    expect(svg.startsWith('<svg class="mm-svg"')).toBe(true);
    expect((svg.match(/class="mm-line mm-sel"/g) || []).length).toBe(1);
    expect(svg).toContain(`data-mm="${m.reached.at(-1).name}"`);
    expect(svg).toContain(`data-mm="${m.next.name}"`);
    expect(svg).toMatch(/class="mm-land" d="M/);
    expect(svg).not.toMatch(/NaN|undefined/);
  });
  it('draws a long line across the date line without a jump', () => {
    const m = milestones(days(30, 1000), CHI);
    const svg = milesMapSvg(m, land, { selected: 'Tokyo' });
    const d = svg.match(/class="mm-line mm-sel" d="([^"]+)"/)[1];
    const xs = d.slice(1).split('L').map(p => +p.split(' ')[0]);
    for (let i = 1; i < xs.length; i++) expect(Math.abs(xs[i] - xs[i - 1])).toBeLessThan(30);
  });
});
