import { describe, it, expect } from 'vitest';
import { scoreHour } from '../src/lib/scoring.js';
import { severity, causeFor, hazardsFor, hazardWhy, verdict, verdictText, averageCats } from '../src/lib/bands.js';

const hour = x => { const r = scoreHour(x); return { score: Math.max(0, Math.min(100, 100 + r.delta)), r, h: { ...x, feelsOnBike: r.feelsOnBike } }; };
const judge = (x, ctx) => { const { score, r, h } = hour(x); return verdict({ score, cats: r.cats, hazards: hazardsFor(h, ctx) }); };

describe('scoreHour cats', () => {
  it('names what the points were lost to, without changing the delta', () => {
    const r = scoreHour({ airTemp: 52, fl: 52, humid: 55, wind: 21, gusts: 30, code: 2 });
    const lost = Object.values(r.cats).reduce((a, b) => a + b, 0);
    expect(lost).toBe(-r.delta);          // no bonus in play (code 2), so the cats sum to the delta
    expect(r.cats.wind).toBe(30);         // 21 mph (−25) + gusts 30 (−5)
    expect(r.cats.cold).toBeGreaterThan(20);
  });
  it('omits the clear-sky bonus from cats', () => {
    expect(scoreHour({ airTemp: 66, fl: 66, humid: 45, wind: 5, code: 0 }).cats).toEqual({});
  });
});

describe('severity', () => {
  it('uses the same cutoffs the hero always has', () => {
    expect([100, 75, 74, 55, 54, 35, 34, 0].map(severity))
      .toEqual(['great', 'great', 'rideable', 'rideable', 'tough', 'tough', 'no', 'no']);
  });
});

describe('causeFor', () => {
  it('rideable names the prep', () => {
    expect(causeFor('rideable', { cold: 39 })).toBe('with thermal prep');
    expect(causeFor('rideable', { heat: 24, sun: 3 })).toBe('with heat prep');
    expect(causeFor('rideable', { wind: 26 })).toBe('with wind prep');
    expect(causeFor('rideable', { rain: 12 })).toBe('with rain gear');
  });
  it('small costs only get a generic suffix', () => {
    expect(causeFor('rideable', { sky: 3, sun: 3, heat: 2 })).toBe('with prep');
  });
  it('tough names a close runner-up', () => {
    expect(causeFor('tough', { wind: 30, cold: 29 })).toBe('wind & cold');
    expect(causeFor('tough', { cold: 54, sky: 3 })).toBe('cold');
    expect(causeFor('tough', { cold: 36, wind: 14 })).toBe('cold');   // 14 < 60% of 36
  });
  it('lightning and freezing rain are the whole story', () => {
    expect(causeFor('no', { storm: 50, heat: 34, wind: 17 })).toBe('thunderstorms');
    expect(causeFor('no', { freezing: 50, cold: 40 })).toBe('freezing rain');
  });
  it('great has no suffix', () => { expect(causeFor('great', { cold: 10 })).toBeNull(); });
});

describe('hazardsFor', () => {
  it('ice follows air temperature and wet roads, not wind chill', () => {
    expect(hazardsFor({ airTemp: 31, fl: 25, code: 3 }, { recentWet: true }).map(h => h.key)).toEqual(['ice']);
    expect(hazardsFor({ airTemp: 34, fl: 28, code: 61 }).map(h => h.key)).toEqual(['ice']);
    expect(hazardsFor({ airTemp: 28, fl: 20, code: 0 })).toEqual([]);          // dry cold: pill, not banner
    expect(hazardsFor({ airTemp: 40, fl: 30, code: 61 })).toEqual([]);         // 40°F air can't freeze a road
  });
  it('gusts, heat, smoke, fog, dark', () => {
    expect(hazardsFor({ airTemp: 63, fl: 63, gusts: 41 }).map(h => h.key)).toEqual(['gusts']);
    expect(hazardsFor({ airTemp: 63, fl: 63, gusts: 35 })).toEqual([]);
    expect(hazardsFor({ airTemp: 92, fl: 97, humid: 30 }).map(h => h.key)).toEqual(['heat']);
    expect(hazardsFor({ airTemp: 88, fl: 92, humid: 55 }).map(h => h.key)).toEqual(['heat']);
    expect(hazardsFor({ airTemp: 70, fl: 70 }, { aqi: 151 }).map(h => h.key)).toEqual(['air']);
    expect(hazardsFor({ airTemp: 60, fl: 60, code: 45 }).map(h => h.key)).toEqual(['fog']);
    expect(hazardsFor({ airTemp: 60, fl: 60 }, { dark: 'after' })[0].label).toBe('after dark');
  });
  it('explains itself in the rider’s units', () => {
    const [ice] = hazardsFor({ airTemp: 31, fl: 25, code: 3 }, { recentWet: true });
    expect(hazardWhy(ice)).toMatch(/^Air 31°F and the roads are still wet\./);
    expect(hazardWhy(ice, { temp: f => `${Math.round((f - 32) * 5 / 9)}°C` })).toMatch(/^Air -1°C/);
  });
});

describe('verdict — the mock scenarios', () => {
  const cases = [
    ['great spring day', { airTemp: 66, fl: 66, humid: 45, wind: 7, gusts: 14, code: 1, pop: 5, uv: 5 }, {}, 'Great day to ride', null],
    ['cold but clear (Jan 1)', { airTemp: 40.7, fl: 35, humid: 88, wind: 6.5, gusts: 11.6, code: 2, uv: 2 }, {}, 'Rideable with thermal prep', null],
    ['warm and sticky', { airTemp: 84, fl: 88, humid: 62, wind: 6, gusts: 12, code: 1, pop: 10, uv: 7 }, {}, 'Rideable with heat prep', null],
    ['windy and cool', { airTemp: 52, fl: 52, humid: 55, wind: 21, gusts: 30, code: 2, pop: 5, uv: 3 }, {}, 'Tough ride: wind & cold', null],
    ['icy morning', { airTemp: 31, fl: 25, humid: 92, wind: 5, gusts: 9, code: 3, pop: 10, uv: 1 }, { recentWet: true }, 'Tough ride: cold', 'ice'],
    ['gusty spring day', { airTemp: 63, fl: 63, humid: 50, wind: 17, gusts: 41, code: 2, pop: 15, uv: 4 }, {}, 'Rideable with wind prep', 'gusts'],
    ['thunderstorms', { airTemp: 82, fl: 86, humid: 75, wind: 14, gusts: 38, code: 95, pop: 90, uv: 3 }, {}, 'Not a riding day: thunderstorms', null],
  ];
  for (const [name, x, ctx, text, caution] of cases) {
    it(name, () => {
      const v = judge(x, ctx);
      expect(verdictText(v)).toBe(text);
      expect(v.caution?.key ?? null).toBe(caution);
    });
  }
  it('lightning beats the score and beats caution', () => {
    const v = verdict({ score: 80, cats: { storm: 50 }, hazards: [{ key: 'gusts' }] });
    expect(v.sev).toBe('no');
    expect(v.caution).toBeNull();
  });
});

describe('averageCats', () => {
  it('averages comfort costs but keeps lightning at full strength', () => {
    expect(averageCats([{ cold: 30 }, { cold: 40, storm: 50 }, { cold: 20 }])).toEqual({ cold: 30, storm: 50 });
    expect(averageCats([])).toEqual({});
  });
});

import { mergeHazards } from '../src/lib/bands.js';
describe('mergeHazards', () => {
  it('keeps the worst of each kind, most urgent first', () => {
    const m = mergeHazards([[{ key: 'gusts', gusts: 38 }], [{ key: 'gusts', gusts: 44 }, { key: 'ice', air: 32 }], [{ key: 'ice', air: 30 }]]);
    expect(m).toEqual([{ key: 'ice', air: 30 }, { key: 'gusts', gusts: 44 }]);
  });
});
