import { describe, it, expect } from 'vitest';
import { overlayByTime, withNBM, NBM_HOURLY } from '../src/lib/weather-merge.js';

// Real Open-Meteo time format: "YYYY-MM-DDTHH:MM" (no seconds). The old NWS
// merge tests wrote "T05:00:00" on both sides and passed while production
// matched zero hours — so these fixtures use the format the API actually sends.
const hours = (day, from, n) => Array.from({ length: n }, (_, k) => `${day}T${String(from + k).padStart(2, '0')}:00`);

function bestMatch() {
  const time = [...hours('2027-01-01', 0, 24), ...hours('2027-01-02', 0, 24)];
  return {
    hourly: {
      time,
      temperature_2m: time.map(() => 40), apparent_temperature: time.map(() => 35), relative_humidity_2m: time.map(() => 80),
      wind_speed_10m: time.map(() => 6), wind_gusts_10m: time.map(() => 12), weather_code: time.map(() => 2), uv_index: time.map(() => 1),
    },
    daily: { time: ['2027-01-01', '2027-01-02'], temperature_2m_max: [41, 42], apparent_temperature_max: [36, 37], uv_index_max: [2, 2], sunrise: ['2027-01-01T07:18', '2027-01-02T07:18'] },
  };
}
function nbm() {
  const time = [...hours('2027-01-01', 0, 24), ...hours('2027-01-02', 0, 24)];
  return {
    hourly: { time, temperature_2m: time.map(() => 44), apparent_temperature: time.map(() => 39), relative_humidity_2m: time.map(() => 70),
      wind_speed_10m: time.map(() => 15), weather_code: time.map(() => 61) },
    daily: { time: ['2027-01-01', '2027-01-02'], temperature_2m_max: [45, 46], apparent_temperature_max: [40, 41] },
  };
}

describe('withNBM', () => {
  it('replaces temperature, feels-like and humidity from tomorrow on — today stays best_match', () => {
    const w = withNBM(bestMatch(), nbm(), '2027-01-01');
    const h = w.hourly, i = h.time.indexOf('2027-01-02T10:00'), k = h.time.indexOf('2027-01-01T10:00');
    expect([h.temperature_2m[i], h.apparent_temperature[i], h.relative_humidity_2m[i]]).toEqual([44, 39, 70]);
    expect([h.temperature_2m[k], h.apparent_temperature[k], h.relative_humidity_2m[k]]).toEqual([40, 35, 80]);
    expect(h.time.indexOf('2027-01-02T00:00')).toBe(24);
    expect(h.temperature_2m[23]).toBe(40);                 // 11 PM today: still best_match
    expect(h.temperature_2m[24]).toBe(44);                 // midnight: NBM
  });
  it('never takes NBM wind, gusts, weather code or UV', () => {
    const h = withNBM(bestMatch(), nbm(), '2027-01-01').hourly;
    expect(new Set(h.wind_speed_10m)).toEqual(new Set([6]));
    expect(new Set(h.weather_code)).toEqual(new Set([2]));
    expect(new Set(h.uv_index)).toEqual(new Set([1]));
    expect(NBM_HOURLY).not.toContain('weather_code');
  });
  it('daily: hi/lo from tomorrow on; UV and sunrise untouched', () => {
    const d = withNBM(bestMatch(), nbm(), '2027-01-01').daily;
    expect(d.temperature_2m_max).toEqual([41, 46]);
    expect(d.apparent_temperature_max).toEqual([36, 41]);
    expect(d.uv_index_max).toEqual([2, 2]);
    expect(d.sunrise).toEqual(bestMatch().daily.sunrise);
  });
  it('does nothing without NBM (outside CONUS, or the request failed)', () => {
    const w = bestMatch();
    expect(withNBM(w, null, '2027-01-01')).toBe(w);
  });
  it('does not mutate its inputs', () => {
    const w = bestMatch(); withNBM(w, nbm(), '2027-01-01');
    expect(w.hourly.temperature_2m[30]).toBe(40);
  });
});

describe('overlayByTime', () => {
  it('skips nulls in the overlay (NBM has gaps near coasts/borders)', () => {
    const base = { time: ['a', 'b'], x: [1, 2] }, over = { time: ['a', 'b'], x: [null, 9] };
    expect(overlayByTime(base, over, ['x']).x).toEqual([1, 9]);
  });
  it('keeps the base axis when the overlay starts later or is shorter', () => {
    const base = { time: ['2027-01-01T05:00', '2027-01-01T06:00', '2027-01-01T07:00'], x: [1, 2, 3] };
    const over = { time: ['2027-01-01T07:00'], x: [30] };
    expect(overlayByTime(base, over, ['x'])).toEqual({ time: base.time, x: [1, 2, 30] });
  });
  it('matches nothing across formats — the bug the old merge had', () => {
    const base = { time: ['2027-01-01T05:00'], x: [1] }, over = { time: ['2027-01-01T05:00:00'], x: [9] };
    expect(overlayByTime(base, over, ['x']).x).toEqual([1]);
  });
});
