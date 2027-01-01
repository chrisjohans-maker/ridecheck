import { describe, it, expect } from 'vitest';
import { planRows, planVerdict, layering, wetAround, windSwings, conditionsAt, hourlyFrom, resolvePlan, packKey, rideSnapshot, ridePrompt, logEntryFromRide, onRide } from '../src/lib/plan.js';
import { bestRideWindow, rideStarts } from '../src/lib/window.js';

const D = '2027-01-06';
function day(over = {}) {
  const H = { time: [], temperature_2m: [], apparent_temperature: [], relative_humidity_2m: [], wind_speed_10m: [], wind_gusts_10m: [], wind_direction_10m: [], weather_code: [], precipitation_probability: [], uv_index: [] };
  for (let h = 0; h < 24; h++) {
    const o = { t: 40 + Math.max(0, h - 8), w: 8, d: 180, c: 3, p: 10, ...(over[h] || {}) };
    H.time.push(`${D}T${String(h).padStart(2, '0')}:00`);
    H.temperature_2m.push(o.t); H.apparent_temperature.push(o.t - 4); H.relative_humidity_2m.push(70);
    H.wind_speed_10m.push(o.w); H.wind_gusts_10m.push(o.w + 6); H.wind_direction_10m.push(o.d);
    H.weather_code.push(o.c); H.precipitation_probability.push(o.p); H.uv_index.push(1);
  }
  return H;
}
const sun = { date: D, sunrise: `${D}T07:18`, sunset: `${D}T16:34` };

describe('planRows', () => {
  it('runs from the start hour to the hour nearest the finish', () => {
    const H = day();
    const at = (h, mins) => rideStarts(H, { ...sun, mins }).find(s => s.startHour === h);
    expect(planRows(H, at(8, 188)).map(r => r.t.slice(11))).toEqual(['08:00', '09:00', '10:00', '11:00']);   // 11:08 → 11
    expect(planRows(H, at(11, 113)).map(r => r.t.slice(11))).toEqual(['11:00', '12:00', '13:00']);         // 12:53 → 1 PM
  });
});

describe('layering', () => {
  const rows = (a, b) => [{ bike: a }, { bike: b }];
  it('sheds when it warms 6°F or more on the bike', () => expect(layering(rows(34, 41))).toMatchObject({ kind: 'shed', delta: 7 }));
  it('adds when it cools 6°F or more', () => expect(layering(rows(50, 43))).toMatchObject({ kind: 'add', delta: 7 }));
  it('steady otherwise', () => expect(layering(rows(32, 33)).kind).toBe('steady'));
});

describe('wetAround', () => {
  it('finds rain that ends right at the start, and rain after the finish', () => {
    const H = day({ 9: { c: 53 }, 10: { c: 53 }, 11: { c: 53 }, 12: { c: 53 }, 16: { c: 61 } });
    const w = rideStarts(H, { ...sun, mins: 113 }).find(s => s.startHour === 13);
    const wet = wetAround(H, w);
    expect(wet.before).toMatchObject({ kind: 'drizzle', from: `${D}T09:00`, until: `${D}T13:00`, justBefore: true });
    expect(wet.after).toMatchObject({ kind: 'rain', from: `${D}T16:00` });
  });
  it('early rain that clears well before is not "just before"', () => {
    const H = day({ 5: { c: 53 }, 6: { c: 53 } });
    const w = rideStarts(H, { ...sun, mins: 113 }).find(s => s.startHour === 10);
    expect(wetAround(H, w).before.justBefore).toBe(false);
  });
});

describe('planVerdict', () => {
  it('judges the ride hours only', () => {
    // Thunderstorms at 3 PM don't make a 9 AM ride a storm day.
    const H = day({ 15: { c: 95, p: 90 } });
    const w = rideStarts(H, { ...sun, mins: 94 }).find(s => s.startHour === 9);
    expect(planVerdict(H, w).sev).not.toBe('no');
  });
  it('flags ice when it drizzled earlier and the ride is at freezing', () => {
    const H = day({ 7: { c: 53, t: 31 }, 8: { t: 31 }, 9: { t: 31 }, 10: { t: 31 } });
    const w = rideStarts(H, { ...sun, mins: 94 }).find(s => s.startHour === 8);
    expect(planVerdict(H, w).caution?.key).toBe('ice');
  });
});

describe('windSwings', () => {
  it('only when the direction turns more than 60° and there is wind', () => {
    expect(windSwings([{ dir: 180, wind: 12 }, { dir: 270, wind: 12 }])).toBe(true);
    expect(windSwings([{ dir: 350, wind: 12 }, { dir: 20, wind: 12 }])).toBe(false);
    expect(windSwings([{ dir: 180, wind: 4 }, { dir: 0, wind: 5 }])).toBe(false);
  });
});

describe('conditionsAt / hourlyFrom', () => {
  it('reads one hour as a current-style block, and slices from it', () => {
    const H = day();
    expect(conditionsAt(H, 10)).toMatchObject({ time: `${D}T10:00`, temperature_2m: 42, apparent_temperature: 38, wind_direction_10m: 180 });
    expect(hourlyFrom(H, 10).time[0]).toBe(`${D}T10:00`);
  });
});

describe('resolvePlan', () => {
  const now = { today: D, nowHour: 10 };
  it('defaults to today\'s best window', () => expect(resolvePlan(null, now)).toEqual({ date: D, startHour: null, picked: false }));
  it('keeps a pick for later today or another day', () => {
    expect(resolvePlan({ date: D, startHour: 13 }, now)).toEqual({ date: D, startHour: 13, picked: true });
    expect(resolvePlan({ date: '2027-01-07', startHour: null }, now)).toEqual({ date: '2027-01-07', startHour: null, picked: true });
  });
  it('lapses once the start hour has passed or the day is gone', () => {
    expect(resolvePlan({ date: D, startHour: 9 }, now).picked).toBe(false);
    expect(resolvePlan({ date: '2027-01-05', startHour: 13 }, now).picked).toBe(false);
  });
});

describe('packKey', () => {
  it('is the ride day, so a new start time keeps the list', () => {
    const H = day();
    const a = rideStarts(H, { ...sun, mins: 94 });
    expect(packKey(a[0])).toBe(D);
    expect(packKey(a[0])).toBe(packKey(a[1]));
    expect(packKey(bestRideWindow(H, { ...sun, mins: 94 }))).toBe(D);
  });
});

describe('rideStarts', () => {
  it('lists only starts that finish 15 min before sunset', () => {
    const s = rideStarts(day(), { ...sun, mins: 113 });
    expect(s[0].startHour).toBe(7);
    expect(s[s.length - 1].finish <= `${D}T16:19`).toBe(true);
    expect(s.every(x => x.fits)).toBe(true);
  });
  it('respects fromHour', () => expect(rideStarts(day(), { ...sun, mins: 60, fromHour: 12 })[0].startHour).toBe(12));
});

describe('after the ride', () => {
  const w = { start: `${D}T12:00`, finish: `${D}T13:53`, mins: 113 };
  const snap = rideSnapshot(w, { verdictText: 'Rideable with thermal prep', setup: { bikeType: 'road', rideType: 'road', distanceMi: 30, unit: 'mi', intensity: 'moderate' }, startRow: { air: 42, code: 3 } });

  it('snapshots the ride', () => {
    expect(snap).toMatchObject({ date: D, start: `${D}T12:00`, finish: `${D}T13:53`, mins: 113, distanceMi: 30, verdict: 'Rideable with thermal prep', tempF: 42, code: 3 });
  });

  it('asks only after the finish, for 36 hours', () => {
    expect(ridePrompt(snap, [], `${D}T13:30`)).toBeNull();
    expect(ridePrompt(snap, [], `${D}T14:00`)).toEqual({ snap, entry: null });
    expect(ridePrompt(snap, [], '2027-01-07T20:00')).not.toBeNull();
    expect(ridePrompt(snap, [], '2027-01-08T02:00')).toBeNull();
  });

  it('stays quiet once answered or already logged with a feel', () => {
    expect(ridePrompt({ ...snap, answered: 'skipped' }, [], `${D}T15:00`)).toBeNull();
    expect(ridePrompt(snap, [{ date: `${D}T14:10:00`, feel: 'good' }], `${D}T15:00`)).toBeNull();
  });

  it('asks only for the feel when a synced ride has none', () => {
    const strava = { id: 9, date: `${D}T12:04:00`, feel: null, source: 'strava' };
    expect(ridePrompt(snap, [strava], `${D}T15:00`)).toEqual({ snap, entry: strava });
  });

  it('a morning ride before the planned one does not count', () => {
    expect(ridePrompt(snap, [{ date: `${D}T07:30:00`, feel: 'good' }], `${D}T15:00`)).toEqual({ snap, entry: null });
  });

  it('builds a log entry like a manual one', () => {
    const e = logEntryFromRide(snap, 'great', { id: 1, location: 'Chicago', icon: '☁️', label: 'Overcast' });
    expect(e).toMatchObject({ id: 1, date: `${D}T12:00:00`, distanceMi: 30, distanceVal: 30, distanceUnit: 'mi', durationMins: 113, feel: 'great', rideType: 'road', tempF: 42, weatherIcon: '☁️', source: 'plan' });
    expect(logEntryFromRide({ ...snap, unit: 'km' }, 'good', { id: 2 }).distanceVal).toBe(48.3);
  });
});

describe('onRide — the picked ride is under way', () => {
  const snap = { date: D, start: `${D}T12:00`, finish: `${D}T13:53` };
  it('only between start and finish', () => {
    expect(onRide(snap, day(), `${D}T11:59`)).toBeNull();
    expect(onRide(snap, day(), `${D}T12:00`)).toMatchObject({ finish: `${D}T13:53`, minsLeft: 113, wet: null });
    expect(onRide(snap, day(), `${D}T13:10`)).toMatchObject({ minsLeft: 43 });
    expect(onRide(snap, day(), `${D}T13:53`)).toBeNull();
    expect(onRide({ ...snap, answered: true }, day(), `${D}T12:30`)).toBeNull();
    expect(onRide(null, day(), `${D}T12:30`)).toBeNull();
  });
  it('names rain still ahead before the finish', () => {
    expect(onRide(snap, day({ 13: { c: 61 } }), `${D}T12:20`).wet).toEqual({ kind: 'rain', from: `${D}T13:00` });
  });
  it('counts the current hour, ignores rain that has passed or comes after', () => {
    expect(onRide(snap, day({ 12: { c: 53 } }), `${D}T12:40`).wet).toEqual({ kind: 'drizzle', from: `${D}T12:00` });
    expect(onRide(snap, day({ 12: { c: 61 } }), `${D}T13:05`).wet).toBeNull();
    expect(onRide(snap, day({ 14: { c: 95 } }), `${D}T12:20`).wet).toBeNull();
  });
});
