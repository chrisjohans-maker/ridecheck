import { describe, it, expect } from 'vitest';
import { geoArea } from 'd3-geo';
import { milestones, distanceInContext, EARTH_MI } from '../src/lib/context.js';
import { rideSeries, milesAtTime, timeAtMiles, replayPlan, replayAt } from '../src/lib/replay.js';
import { decode, landGeometry } from '../src/lib/landgeo.js';
import { fitZoom, followExtent, ZMAX } from '../src/lib/globe.js';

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

describe('replay', () => {
  const season = [5, 7, 10, 13, 14, 16, 19, 22, 28].map(d => ride(`2026-06-${String(d).padStart(2, '0')}`, 80))
    .concat(['2026-07-15', '2026-08-06', '2026-09-12', '2026-11-07'].map(d => ride(d, 300)));
  const s = rideSeries(season);
  const m = milestones(season, CHI);
  it('runs the total over the real dates, ride by ride', () => {
    expect(s.total).toBe(9 * 80 + 4 * 300);
    expect(milesAtTime(s, s.t0)).toBe(0);
    expect(milesAtTime(s, new Date('2026-06-06T12:00').getTime())).toBe(80);   // after the Jun 5 ride
    expect(milesAtTime(s, s.t1)).toBe(s.total);
    // the date for a distance is the ride that got there
    expect(new Date(timeAtMiles(s, 100)).getDate()).toBe(7);   // 80 → 160 on Jun 7
    expect(new Date(timeAtMiles(s, 160)).getDate()).toBe(7);
    expect(new Date(timeAtMiles(s, 0)).getDate()).toBe(5);     // before any miles: the first ride
    for (const mi of [50, 400, 1000, 1900]) {
      const t = timeAtMiles(s, mi);
      expect(milesAtTime(s, t)).toBeGreaterThanOrEqual(mi);
      expect(milesAtTime(s, t - 1)).toBeLessThan(mi);
    }
  });
  it('gives every city a beat, however busy the week', () => {
    const plan = replayPlan(s, m.stops);
    const cities = plan.segs.filter(g => g.stop);
    expect(cities.map(g => g.stop.name)).toEqual(m.reached.map(c => c.name));
    for (const g of cities) expect(g.grow + g.hold).toBeGreaterThanOrEqual(0.9);
    // a long gap takes longer than a busy week
    const june = cities.find(g => g.stop.name === 'Indianapolis');
    expect(Math.max(...plan.segs.map(g => g.grow))).toBeGreaterThan(june.grow + 0.2);
    expect(plan.total).toBeGreaterThan(cities.length * 0.9);
    expect(plan.total).toBeLessThanOrEqual(30);
  });
  it('holds on each city, and ends on the total', () => {
    const plan = replayPlan(s, m.stops);
    let t = 0, prev = 0;
    for (const g of plan.segs) {
      t += g.grow;
      if (g.stop) expect(replayAt(plan, t + g.hold / 2).mi).toBeCloseTo(g.stop.mi, 6);
      t += g.hold;
    }
    for (let x = 0; x <= plan.total + 1; x += 0.05) { const at = replayAt(plan, x); expect(at.mi).toBeGreaterThanOrEqual(prev - 1e-9); prev = at.mi; }
    expect(replayAt(plan, plan.total + 0.01)).toMatchObject({ mi: s.total, done: true });
  });
  it('fits years of rides into half a minute', () => {
    const years = days(700, 40);   // ~28,000 mi: dozens of cities and a lap
    const mm = milestones(years, CHI), plan = replayPlan(rideSeries(years), mm.stops);
    expect(plan.segs.filter(g => g.stop).length).toBeGreaterThan(20);
    expect(plan.total).toBeLessThanOrEqual(32);
  });
  it('starts from where the replay was paused', () => {
    const plan = replayPlan(s, m.stops, { fromMi: 1000 });
    expect(plan.segs[0].from).toBe(1000);
    expect(plan.segs.every(g => !g.stop || g.stop.mi > 1000)).toBe(true);
  });
});

describe('land geometry', () => {
  it('decodes tenths, delta-coded', () => {
    expect(decode('10,20 5,-3')).toEqual([[1, 2], [1.5, 1.7]]);
  });
  it('winds every land and lake ring so its inside is the small side', () => {
    const g = landGeometry();
    expect(g.land.geometries.length).toBeGreaterThan(100);
    for (const p of [...g.land.geometries, ...g.lakes.geometries]) expect(geoArea(p)).toBeLessThan(2 * Math.PI);
    // all the land together is ~29% of the Earth
    const share = g.land.geometries.reduce((x, p) => x + geoArea(p), 0) / (4 * Math.PI);
    expect(share).toBeGreaterThan(0.25); expect(share).toBeLessThan(0.33);
  });
});

describe('globe camera', () => {
  // the sheet's canvas on a 390 px phone: 390 × 300, globe radius 136
  const W = 390, H = 300, R = 136;
  const mm = milestones(days(120, 35), CHI);
  const cities = mm.stops.filter(c => !c.world);
  it('frames the reach and the next city it is heading for', () => {
    expect(followExtent(0, cities)).toBeCloseTo(cities[0].mi / (EARTH_MI / 360) * 1.25, 6);
    const mid = (cities[2].mi + cities[3].mi) / 2;   // past the third city, short of the fourth
    expect(followExtent(mid, cities)).toBeCloseTo(cities[3].mi / (EARTH_MI / 360) * 1.25, 6);
    expect(followExtent(1e6, cities)).toBeCloseTo(1e6 / (EARTH_MI / 360) * 1.25, 6);   // nothing left ahead: the reach
  });
  it('closes in while the miles are few and pulls back as they grow', () => {
    const z = mi => fitZoom(followExtent(mi, cities), W, H, R);
    expect(z(0)).toBe(ZMAX);
    const zs = [0, 200, 600, 1200, 2500, 4200].map(z);
    for (let i = 1; i < zs.length; i++) expect(zs[i]).toBeLessThanOrEqual(zs[i - 1]);
    expect(z(4200)).toBe(1);   // a big season: the whole globe, as before
  });
  it('fits what it frames inside the canvas, and never zooms out past the globe', () => {
    for (const ext of [2, 5, 10, 20, 40]) {
      const z = fitZoom(ext, W, H, R);
      if (z < ZMAX && z > 1) expect(R * z * Math.sin(ext * Math.PI / 180)).toBeCloseTo(Math.min(W, H) / 2 - 18, 6);
    }
    expect(fitZoom(90, W, H, R)).toBe(1);
    expect(fitZoom(0, W, H, R)).toBe(ZMAX);
  });
});

describe('the ride that reached a city', () => {
  const opts = { scopeLabel: '2026', allTime: false, perDay: false, date: d => d.slice(5, 10), dist: mi => `${Math.round(mi)} mi` };
  it('is the ride that took the total past it, counted in date order', async () => {
    const { crossingRides } = await import('../src/lib/milessheet.js');
    const rides = [ride('2026-06-03', 50), ride('2026-06-01', 50), ride('2026-06-05', 80), ride('2026-06-06', 10)];
    const m = milestones(rides, CHI);
    const x = crossingRides(rides, m.reached);
    expect(x.get('Milwaukee')).toMatchObject({ n: 2, e: { date: '2026-06-03T08:00' } });   // 100 mi ≥ 81
    expect(x.get('Indianapolis')).toMatchObject({ n: 3, e: { date: '2026-06-05T08:00' } });
    expect(x.has('Detroit')).toBe(false);
  });
  it('names the ride, with how long, the weather and how it felt', async () => {
    const { rideLine } = await import('../src/lib/milessheet.js');
    const e = { date: '2026-09-12T10:45', distanceMi: 32.1, durationMins: 135, tempF: 61, weatherIcon: '🌤️', feel: 'great' };
    expect(rideLine({ e, n: 98 }, opts)).toBe('🏁 Your 98th ride of 2026 got you there: 09-12 · 32 mi · 2h 15m · 🌤️ 61°F · 😄 Great');
    expect(rideLine({ e, n: 98 }, { ...opts, tempUnit: 'C' })).toContain('🌤️ 16°C');
    expect(rideLine({ e: { ...e, durationMins: 45, feel: null, tempF: null }, n: 1 }, { ...opts, allTime: true })).toBe('🏁 Your 1st ride got you there: 09-12 · 32 mi · 45 min');
    expect(rideLine({ e, n: 12 }, { ...opts, scopeLabel: 'Dec 2026' })).toContain('Your 12th ride of Dec 2026');
  });
  it("doesn't claim what a rebuilt entry or a texted link never recorded", async () => {
    const { rideLine } = await import('../src/lib/milessheet.js');
    const e = { date: '2026-09-12T10:45', distanceMi: 32.1, durationMins: 135, tempF: 61, feel: 'great', source: 'reconstructed' };
    expect(rideLine({ e, n: 98 }, opts)).toBe('🏁 Your 98th ride of 2026 got you there: 09-12 · 32 mi');
    expect(rideLine({ e: { date: '2026-09-12T12:00', distanceMi: 32.1 }, n: 98 }, { ...opts, perDay: true })).toBe('🏁 Day 98 on the bike in 2026 got you there: 09-12 · 32 mi that day');
    expect(rideLine({ e, n: 5 }, { ...opts, scopeLabel: 'Rides' })).toMatch(/^🏁 Your 5th ride got you there/);
  });
  it('counts ordinals the English way', async () => {
    const { ordinal } = await import('../src/lib/milessheet.js');
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 112].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th', '112th']);
  });
});
