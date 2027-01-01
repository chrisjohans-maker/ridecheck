import { describe, it, expect } from 'vitest';
import { crowMiles, homeFor, distanceInContext, contextLine, EARTH_MI } from '../src/lib/context.js';
import { CITIES } from '../src/lib/cities.js';

const CHI = { name: 'Chicago', lat: 41.8756, lon: -87.6244 };
const line = (mi, home = CHI) => contextLine(distanceInContext(mi, home));

describe('crowMiles', () => {
  it('measures great-circle miles', () => {
    expect(Math.round(crowMiles(CHI, { lat: 33.75, lon: -84.39 }))).toBe(588); // Atlanta
    expect(crowMiles(CHI, CHI)).toBe(0);
  });
});

describe('cities table', () => {
  it('has unique names and sane rows', () => {
    expect(new Set(CITIES.map(c => c[0])).size).toBe(CITIES.length);
    for (const [name, lat, lon, pop, iso] of CITIES) {
      expect(name).toBeTruthy(); expect(Math.abs(lat)).toBeLessThanOrEqual(90); expect(Math.abs(lon)).toBeLessThanOrEqual(180);
      expect(pop).toBeGreaterThanOrEqual(300); expect(iso).toBeTruthy();
    }
  });
});

describe('distanceInContext', () => {
  it('reads a total as a one-way trip from home', () => {
    expect(line(600)).toBe("That's about Chicago → Atlanta in a straight line");
    expect(line(170)).toBe("That's about Chicago → Indianapolis in a straight line");
  });
  it('uses there-and-back in the home country before a city abroad', () => {
    expect(line(2500)).toBe("That's about Chicago → Miami and back in a straight line");
  });
  it('abroad, only cities of a million or more', () => {
    const c = distanceInContext(7000, CHI);
    expect(c).toMatchObject({ kind: 'to', to: 'Delhi' });
  });
  it('says "farther than" when nothing lands within 10%', () => {
    expect(line(100)).toBe("That's farther than Chicago → Milwaukee in a straight line");
  });
  it('stays quiet for short totals', () => {
    expect(distanceInContext(12, CHI)).toBeNull();
    expect(distanceInContext(60, CHI)).toBeNull();
    expect(distanceInContext(0, CHI)).toBeNull();
    expect(distanceInContext(600, null)).toBeNull();
  });
  it('counts laps of the world near and past one', () => {
    expect(line(30000)).toBe("That's 1.2× around the world");
    expect(line(EARTH_MI * 0.95)).toBe("That's 95% of the way around the world");
  });
  it('works outside the US', () => {
    expect(line(900, { name: 'London', lat: 51.51, lon: -0.13 })).toBe("That's about London → Rome in a straight line");
  });
});

describe('homeFor', () => {
  const places = [{ label: 'Chicago, Illinois, US', city: 'Chicago', lat: 41.88, lon: -87.62 }, { label: 'Denver, Colorado, US', city: 'Denver', lat: 39.74, lon: -104.99 }];
  it('is where most rides were logged, not where the rider is now', () => {
    const rides = [1, 2, 3].map(() => ({ location: 'Chicago, Illinois, US' })).concat([{ location: 'Denver, Colorado, US' }]);
    expect(homeFor(rides, places, { label: 'Denver, Colorado, US', city: 'Denver', lat: 39.74, lon: -104.99 })).toMatchObject({ name: 'Chicago' });
  });
  it('falls back to the current location', () => {
    expect(homeFor([{ location: null }], places, { label: 'Chicago, Illinois, US', city: 'Chicago', lat: 41.88, lon: -87.62 })).toMatchObject({ name: 'Chicago', lat: 41.88 });
    expect(homeFor([], [], null)).toBeNull();
  });
  it('skips a logged place with no coordinates', () => {
    const rides = [{ location: 'Nowhere' }, { location: 'Nowhere' }, { location: 'Denver, Colorado, US' }];
    expect(homeFor(rides, [...places, { label: 'Nowhere', lat: null, lon: null }], null)).toMatchObject({ name: 'Denver' });
  });
});
