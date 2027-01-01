import { describe, it, expect } from 'vitest';
import { bestRideWindow, addMinutes } from '../src/lib/window.js';
import { scoreHour, hourInputs } from '../src/lib/scoring.js';

// A pleasant 65°F day; `bad` maps hour → overrides (e.g. rain) to shape the scores.
function day(date, bad = {}) {
  const H = { time: [], temperature_2m: [], apparent_temperature: [], relative_humidity_2m: [], wind_speed_10m: [], wind_gusts_10m: [], weather_code: [], precipitation_probability: [], uv_index: [] };
  for (let h = 0; h < 24; h++) {
    const o = { t: 65, w: 5, c: 1, p: 0, ...(bad[h] || {}) };
    H.time.push(`${date}T${String(h).padStart(2, '0')}:00`);
    H.temperature_2m.push(o.t); H.apparent_temperature.push(o.t); H.relative_humidity_2m.push(40);
    H.wind_speed_10m.push(o.w); H.wind_gusts_10m.push(o.w + 3); H.weather_code.push(o.c);
    H.precipitation_probability.push(o.p); H.uv_index.push(2);
  }
  return H;
}
const D = '2027-06-01';
const sun = { date: D, sunrise: `${D}T05:30`, sunset: `${D}T20:20` };
const rain = { c: 63, p: 80 }, wind = { w: 22 };

describe('bestRideWindow', () => {
  it('finds a window as long as the ride, not the single best hour', () => {
    // 12 PM is the best single hour but sits between two rainy hours; 3–5 PM is clear.
    const H = day(D, { 11: rain, 13: rain, 14: wind, 17: wind, 18: wind, 19: wind, 20: wind });
    [5, 6, 7, 8, 9, 10].forEach(h => { H.wind_speed_10m[h] = 22; });
    const w = bestRideWindow(H, { ...sun, mins: 113 });
    expect(w.fits).toBe(true);
    expect(w.start).toBe(`${D}T15:00`);
    expect(w.finish).toBe(`${D}T16:53`);
    expect(w.hours.map(x => x.m)).toEqual([60, 53]);
  });

  it('never starts before fromHour', () => {
    const w = bestRideWindow(day(D), { ...sun, mins: 90, fromHour: 11 });
    expect(w.startHour).toBeGreaterThanOrEqual(11);
  });

  it('finishes at least 15 minutes before sunset', () => {
    // Only the last hours are good; a 2-hour ride must still be off the road by 8:05 PM.
    const bad = {}; for (let h = 5; h <= 17; h++) bad[h] = rain;
    const w = bestRideWindow(day(D, bad), { ...sun, mins: 120 });
    expect(w.fits).toBe(true);
    expect(w.finish <= `${D}T20:05`).toBe(true);
  });

  it('weights the last partial hour by the minutes ridden in it', () => {
    const H = day(D);
    const w = bestRideWindow(H, { ...sun, mins: 75, fromHour: 11 });
    const s = w.hours.map(x => Math.max(0, Math.min(100, 100 + scoreHour(hourInputs(H, x.i)).delta)));
    expect(w.score).toBe(Math.round((s[0] * 60 + s[1] * 15) / 75));
  });

  it('says so when the ride is longer than the daylight left', () => {
    const w = bestRideWindow(day(D), { ...sun, mins: 240, fromHour: 18 });
    expect(w.fits).toBe(false);
    expect(w.start).toBe(`${D}T18:00`);
    expect(w.mins).toBeLessThan(240);
  });

  it('returns null with no daylight hour left to start in', () => {
    expect(bestRideWindow(day(D), { ...sun, mins: 60, fromHour: 21 })).toBeNull();
    expect(bestRideWindow(day(D), { ...sun, mins: 0 })).toBeNull();
  });

  it('ignores hours from other days', () => {
    const H = day(D); const N = day('2027-06-02');
    for (const k of Object.keys(H)) H[k] = H[k].concat(N[k]);
    const w = bestRideWindow(H, { ...sun, mins: 60, fromHour: 19 });
    expect(w.start.startsWith(D)).toBe(true);
  });
});

describe('addMinutes', () => {
  it('adds minutes on the wall clock', () => {
    expect(addMinutes('2027-01-01T11:00', 113)).toBe('2027-01-01T12:53');
    expect(addMinutes('2027-01-01T08:00', 188)).toBe('2027-01-01T11:08');
  });
});

describe('bestRideWindow — go now', () => {
  it('starts now when no on-the-hour start fits but leaving now does', () => {
    // 2:10 PM, sunset 4:30: a 113-min ride from 3 PM ends 4:53; from 2:10 it ends 4:03.
    const H = day('2027-01-01');
    const w = bestRideWindow(H, { date: '2027-01-01', sunrise: '2027-01-01T07:18', sunset: '2027-01-01T16:30', mins: 113, fromHour: 15, nowF: 14 + 10 / 60 });
    expect(w).toMatchObject({ fits: true, now: true, start: '2027-01-01T14:10', finish: '2027-01-01T16:03', startHour: 14 });
    expect(w.hours.map(x => x.m)).toEqual([50, 60, 3]);
  });
  it('rounds the start up to the next 5 minutes', () => {
    const H = day('2027-01-01');
    const w = bestRideWindow(H, { date: '2027-01-01', sunrise: '2027-01-01T07:18', sunset: '2027-01-01T16:30', mins: 60, fromHour: 16, nowF: 14 + 11 / 60 });
    expect(w.start).toBe('2027-01-01T14:15');
  });
  it('still says it does not fit when leaving now is too late', () => {
    const H = day('2027-01-01');
    const w = bestRideWindow(H, { date: '2027-01-01', sunrise: '2027-01-01T07:18', sunset: '2027-01-01T16:30', mins: 113, fromHour: 15, nowF: 14.5 });
    expect(w.fits).toBe(false);
    expect(w.now).toBeUndefined();
  });
  it('prefers an on-the-hour start whenever one fits', () => {
    const w = bestRideWindow(day(D), { ...sun, mins: 60, fromHour: 11, nowF: 10.6 });
    expect(w.now).toBeUndefined();
    expect(w.startHour).toBeGreaterThanOrEqual(11);
  });
});
