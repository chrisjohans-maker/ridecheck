import { describe, it, expect } from 'vitest';
import { weatherPenalty, scoreHour, dewPointF, onBikeFeelsLike, hourInputs, daylightPenalty, coldPenalty } from '../src/lib/scoring.js';

describe('weatherPenalty — golden values', () => {
  it('perfect conditions deduct nothing', () => {
    // 68°F, dry, calm, mainly-clear (code 1, so no clear-sky bonus), low UV
    expect(weatherPenalty({ fl: 68, humid: 40, wind: 5, code: 1, pop: 0, uv: 2 })).toBe(0);
  });

  it('clear sky (code 0) gives the +2 bonus', () => {
    expect(weatherPenalty({ fl: 68, humid: 40, wind: 5, code: 0, pop: 0, uv: 2 })).toBe(2);
  });

  it('hot + humid + breezy + high UV stacks penalties', () => {
    // temp -28 (90–95), dew point ~81°F -12, humidity×heat -15, wind -5 (10–16), pop>10 -3, UV -8 = -71
    expect(weatherPenalty({ fl: 92, humid: 70, wind: 10, code: 1, pop: 20, uv: 9 })).toBe(-71);
  });

  it('a full winter storm case', () => {
    // 30°F in 20 mph wind feels ~14°F on the bike: cold curve -56, dew point ~27°F 0
    // (cold air can't be muggy), wind 20 -25, freezing precip -50 = -131
    expect(weatherPenalty({ fl: 30, humid: 90, wind: 20, code: 66, pop: 0, uv: 0 })).toBe(-131);
  });
});

describe('weatherPenalty — freezing rain regression', () => {
  // Locks the OTHER half of the freezing-rain fix: 66/67 must incur the heavy
  // precip penalty, not be treated like plain rain.
  it('freezing rain/ice (56/57/66/67) is a -50 precip hit', () => {
    for (const code of [56, 57, 66, 67]) {
      expect(weatherPenalty({ code })).toBe(-50);
    }
  });
  it('thunderstorms are also -50', () => {
    expect(weatherPenalty({ code: 95 })).toBe(-50);
  });
  it('plain rain (63) is only -25 — proving 66 is not treated as plain rain', () => {
    // 12 mph wind (−5) keeps the hour under the rain cap so the −25 shows alone
    expect(weatherPenalty({ code: 63, wind: 12 })).toBe(-30);
  });
  it('rain-probability is skipped when a precip code is already set', () => {
    // code 66 is in the exclusion list, so pop must not add on top
    expect(weatherPenalty({ code: 66, pop: 90 })).toBe(-50);
  });
});

describe('dew point replaces raw humidity', () => {
  it('dewPointF matches known values', () => {
    expect(dewPointF(40, 88)).toBeCloseTo(36.8, 0);
    expect(dewPointF(90, 50)).toBeCloseTo(69.1, 0);
    expect(dewPointF(70, null)).toBe(null);
  });
  it('a humid winter day takes no humidity penalty or "oppressive" pill', () => {
    // Chicago, Jan 1 2027 10 AM: 40°F air, 88% RH, dew point ~37°F
    const humid = scoreHour({ airTemp: 40, fl: 34.5, humid: 88, wind: 5 });
    const dry   = scoreHour({ airTemp: 40, fl: 34.5, humid: 30, wind: 5 });
    expect(humid.delta).toBe(dry.delta);
    expect(humid.factors.some(f => /humid|dew point/i.test(f.text))).toBe(false);
  });
  it('a muggy summer afternoon is penalized and says why', () => {
    const r = scoreHour({ airTemp: 85, fl: 92, humid: 75 }); // dew point ~76°F
    expect(r.factors.some(f => /Oppressive — dew point 7\d°F/.test(f.text))).toBe(true);
  });
  it('a cool humid morning is only mildly sticky', () => {
    // 65°F / 95% RH used to cost -12 ("oppressive"); dew point ~63.5°F = -2
    expect(weatherPenalty({ airTemp: 65, fl: 65, humid: 95, code: 1 })).toBe(-2);
  });
});

describe('on-bike wind chill applies on every surface', () => {
  it('uses air temp + ground wind + 15 mph riding speed below 60°F', () => {
    const r = onBikeFeelsLike(40, 34.5, 6);
    expect(r.chilled).toBe(true);
    expect(r.fl).toBeCloseTo(30, 0);
  });
  it('a small gap still scores on the bike, just without the pill', () => {
    // Jan 5 2027 11 AM: 45.1°F air, feels 39.2, wind 8.8 → on-bike ~36.4 (2.8°F colder)
    const r = onBikeFeelsLike(45.1, 39.2, 8.8);
    expect(r.fl).toBeCloseTo(36.4, 0);
    expect(r.chilled).toBe(false);
    const s = scoreHour({ airTemp: 45.1, fl: 39.2, wind: 8.8, code: 3 });
    expect(s.delta).toBe(coldPenalty(r.fl) - 3); // scored at ~36.4°F on the bike, overcast -3
    expect(s.factors.some(f => /on the bike/.test(f.text))).toBe(false);
  });
  it('is skipped at 60°F and above', () => {
    expect(onBikeFeelsLike(65, 65, 10)).toEqual({ fl: 65, chilled: false });
  });
  it('weatherPenalty (forecast + best window) now includes it when given air temp', () => {
    // feels 34.5 alone would be the 32–38 bracket (-28); on the bike it's ~30°F (-40)
    expect(weatherPenalty({ airTemp: 40, fl: 34.5, humid: 88, wind: 6, code: 1 })).toBe(-40);
  });
});

describe('ice warnings follow air temperature, not wind chill', () => {
  const texts = r => r.factors.map(f => f.text);
  it('40°F air that feels 30°F on the bike: cold pill, no ice pill', () => {
    const t = texts(scoreHour({ airTemp: 40, fl: 34.5, wind: 6 }));
    expect(t).toContain('Bitter cold — full winter kit');
    expect(t.some(x => /ice|icy/i.test(x))).toBe(false);
  });
  it('air at or below freezing warns about ice', () => {
    expect(texts(scoreHour({ airTemp: 30, fl: 24, wind: 5 }))).toContain('Below freezing — watch for ice');
  });
  it('near freezing and wet warns about icy patches', () => {
    expect(texts(scoreHour({ airTemp: 34, fl: 28, wind: 5, code: 61 }))).toContain('Near freezing and wet — icy patches possible');
    expect(texts(scoreHour({ airTemp: 34, fl: 28, wind: 5, code: 3 })).some(x => /icy/.test(x))).toBe(false);
  });
});

describe('gusts count on every surface', () => {
  it('gusts over 25 / 35 mph cost 5 / 12', () => {
    expect(weatherPenalty({ gusts: 30, code: 1 })).toBe(-5);
    expect(weatherPenalty({ gusts: 40, code: 1 })).toBe(-12);
  });
});

describe('hourInputs', () => {
  const hourly = {
    temperature_2m: [40], apparent_temperature: [null], relative_humidity_2m: [88],
    wind_speed_10m: [6], wind_gusts_10m: [12], weather_code: [3], precipitation_probability: [20], uv_index: [1],
  };
  it('reads one hour and falls back to air temp when feels-like is missing', () => {
    expect(hourInputs(hourly, 0)).toEqual({ airTemp: 40, fl: 40, humid: 88, wind: 6, gusts: 12, code: 3, pop: 20, uv: 1 });
  });
});

describe('daylightPenalty', () => {
  // Chicago in January: sunrise 7:18 (hour 7), sunset 4:30 PM (hour 16)
  it('drops dark hours and penalizes dusk', () => {
    expect(daylightPenalty(6, 7, 16)).toBe(null);
    expect(daylightPenalty(7, 7, 16)).toBe(0);
    expect(daylightPenalty(15, 7, 16)).toBe(-5);
    expect(daylightPenalty(16, 7, 16)).toBe(-15);
    expect(daylightPenalty(17, 7, 16)).toBe(null);
  });
});

describe('cold-side curve', () => {
  it('has no cliffs: a 0.2°F change never moves it more than 1 point', () => {
    for (let t = 0; t <= 60; t += 0.2) {
      expect(Math.abs(coldPenalty(t + 0.2) - coldPenalty(t))).toBeLessThanOrEqual(1);
    }
  });
  it('gets steadily worse as it gets colder (never better)', () => {
    for (let t = 0; t <= 60; t += 0.5) expect(coldPenalty(t)).toBeLessThanOrEqual(coldPenalty(t + 0.5));
  });
  it('is zero in the 55–75°F sweet spot', () => {
    expect(coldPenalty(55)).toBe(0);
    expect(weatherPenalty({ airTemp: 65, fl: 65, humid: 40, code: 1 })).toBe(0);
  });
  it('a day that needs full layers (45°F or colder on the bike) cannot read Great', () => {
    // best possible other conditions: calm, dry, clear sky (+2). airTemp >= 60 isolates the curve.
    for (let feel = 20; feel <= 45; feel += 0.5) {
      expect(100 + weatherPenalty({ airTemp: 60, fl: feel, humid: 30, code: 0 })).toBeLessThan(75);
    }
    expect(100 + weatherPenalty({ airTemp: 60, fl: 48, humid: 30, code: 0 })).toBeGreaterThanOrEqual(75);
  });
  it('Dec 18 case: 41–43°F air that feels mid-30s on the bike reads Rideable, not Great', () => {
    const score = 100 + weatherPenalty({ airTemp: 42, fl: 36, humid: 80, wind: 8, code: 3 });
    expect(score).toBeGreaterThanOrEqual(55);
    expect(score).toBeLessThan(75);
  });
  it('below freezing keeps getting worse instead of flattening at -40', () => {
    expect(coldPenalty(30)).toBe(-40);
    expect(coldPenalty(20)).toBe(-50);
    expect(coldPenalty(0)).toBe(-65);
  });
});

describe('snow', () => {
  it('is scored by intensity, like rain', () => {
    expect(weatherPenalty({ code: 85 })).toBe(-30); // snow showers — used to cost 0
    expect(weatherPenalty({ code: 77 })).toBe(-30);
    expect(weatherPenalty({ code: 71 })).toBe(-30);
    expect(weatherPenalty({ code: 73 })).toBe(-40);
    expect(weatherPenalty({ code: 75 })).toBe(-50);
    expect(weatherPenalty({ code: 86 })).toBe(-50);
  });
  it('rain chance is not added on top of falling snow', () => {
    expect(weatherPenalty({ code: 85, pop: 90 })).toBe(-30);
  });
  it('snow near freezing warns about icy patches', () => {
    const r = scoreHour({ airTemp: 34, fl: 28, wind: 5, code: 85 });
    expect(r.factors.map(f => f.text)).toContain('Near freezing and wet — icy patches possible');
  });
});

import { RAIN_CAP } from '../src/lib/scoring.js';
describe('rain cap — rain is never a "Great day to ride"', () => {
  const score = x => 100 + weatherPenalty(x);
  it('62°F light rain tops out at Rideable (was 88)', () => {
    const x = { airTemp: 62, fl: 62, humid: 90, wind: 8, gusts: 14, code: 61, pop: 85, uv: 1 };
    expect(score(x)).toBe(RAIN_CAP);
    expect(scoreHour(x).cats.rain).toBe(26);               // 12 for the drizzle + 14 from the cap
  });
  it('a better-than-even chance of rain is capped too', () => {
    expect(score({ airTemp: 66, fl: 66, humid: 50, code: 2, pop: 60 })).toBe(RAIN_CAP);
    expect(score({ airTemp: 66, fl: 66, humid: 50, code: 2, pop: 40 })).toBe(92);   // 40%: −8, not capped
  });
  it('never raises a score that is already below the cap', () => {
    const x = { airTemp: 45, fl: 40, wind: 14, code: 63 };
    expect(scoreHour(x).cats.rain).toBe(25);
    expect(score(x)).toBeLessThan(RAIN_CAP);
  });
  it('dry hours are untouched', () => {
    expect(score({ airTemp: 66, fl: 66, humid: 45, wind: 5, code: 0 })).toBe(102);
  });
});
