import { describe, it, expect } from 'vitest';
import { buildGearList, buildIndoorGearList, alignGearWithFuel } from '../src/lib/gear.js';
import { buildFuelingPlan } from '../src/lib/fueling.js';

const emptyHourly = { time: [], precipitation_probability: [], apparent_temperature: [] };
const hyd = gear => gear.filter(g => g.cat === 'Hydration & fuel').map(g => g.name);
const wx = (fl, rh) => ({ apparent_temperature: fl, relative_humidity_2m: rh, wind_speed_10m: 5, uv_index: 1, weather_code: 3 });

describe('alignGearWithFuel — one source for water and fuel', () => {
  // Regression: Prep said "2 water bottles" under What to wear and "3 bottles"
  // under Hydration for the same 30 mi ride, and listed gels twice.
  it('takes the bottle count and one gel line from the fueling plan', () => {
    const c = wx(36, 86);
    const plan = buildFuelingPlan(c, 30, 'road', 70, 'moderate', 'road');
    const gear = alignGearWithFuel(buildGearList(c, emptyHourly, 'road', 'medium', 'road', 'moderate', 'F'), plan);
    const h = hyd(gear);
    expect(h).toContain(`${plan.carryBottles} water bottle${plan.carryBottles === 1 ? '' : 's'}`);
    expect(h.filter(n => /gels?|bars?/i.test(n))).toEqual([`${plan.gelsNeeded} gels or ${plan.barsNeeded} bars`]);
    expect(gear.find(g => /water bottle/.test(g.name)).reason).toContain(`${plan.waterOz} oz`);
  });

  it('keeps storage items and merges the long-ride fuel lines into one', () => {
    const c = wx(60, 50);
    const plan = buildFuelingPlan(c, 70, 'road', 70, 'moderate', 'road');
    const h = hyd(alignGearWithFuel(buildGearList(c, emptyHourly, 'road', 'long', 'road', 'moderate', 'F'), plan));
    expect(h).toContain('Bento box or top-tube bag');
    expect(h).not.toContain('Plan water refill points'); // folded into the bottle line
    expect(h.filter(n => /gels?|bars?/i.test(n) && !/bento/i.test(n))).toEqual([`${plan.gelsNeeded} gels or ${plan.barsNeeded} bars + real food`]);
    expect(h.find(n => /water bottles/.test(n))).toBe('2 water bottles + electrolyte tabs');
  });

  it('notes a refill when the plan needs more than two cages hold', () => {
    const c = wx(90, 40);
    const plan = buildFuelingPlan(c, 35, 'road', 80, 'hard', 'road');
    expect(plan.bottles).toBeGreaterThan(2);
    const bottle = alignGearWithFuel(buildGearList(c, emptyHourly, 'road', 'medium', 'road', 'hard', 'F'), plan).find(g => /water bottle/.test(g.name));
    expect(bottle.name).toBe('2 water bottles + electrolyte tabs');
    expect(bottle.reason).toBe(`${plan.waterOz} oz to drink on this ride — two bottles won't hold it, so plan ${plan.refillStops} refill stop${plan.refillStops === 1 ? '' : 's'}`);
  });

  it('rewrites indoor bottle counts without the cage note', () => {
    const c = wx(70, 50);
    const plan = buildFuelingPlan(c, 30, 'stationary', 70, 'moderate', 'stationary');
    const gear = alignGearWithFuel(buildIndoorGearList('medium'), plan, { indoor: true });
    const bottle = gear.find(g => /bottle/.test(g.name));
    expect(bottle.name).toBe(`${plan.bottles} bottles or a jug within reach + electrolyte tabs`);
    expect(bottle.reason).not.toMatch(/cages/);
  });

  it('leaves the list alone with no distance set', () => {
    const gear = buildGearList(wx(50, 50), emptyHourly, 'road', 'short', 'road', 'moderate', 'F');
    expect(alignGearWithFuel(gear, null)).toBe(gear);
  });
});

describe('bottles — 21 oz cages, two on the bike', () => {
  const p = (fl, mi, int = 'moderate', type = 'road') => buildFuelingPlan(wx(fl, 50), mi, type, 70, int, type);
  it('counts 21 oz fills, so a 20 oz ride is one bottle', () => {
    const plan = p(75, 15);
    expect(plan.waterOz).toBe(20);
    expect(plan.bottles).toBe(1);
  });
  it('carries two and turns the rest into refill stops', () => {
    const plan = p(88, 70, 'hard');          // ~162 oz: 8 fills
    expect(plan.bottles).toBe(8);
    expect(plan.carryBottles).toBe(2);
    expect(plan.refillStops).toBe(3);        // 2 on board + 3 stops × 2
  });
  it('one refill covers a third or fourth bottle', () => {
    expect(p(75, 30, 'hard').refillStops).toBe(1);   // 3 fills
    expect(p(75, 40, 'moderate').refillStops).toBe(1); // 3 fills
  });
  it('indoors keeps every bottle within reach', () => {
    const plan = p(70, 40, 'hard', 'stationary');
    expect(plan.carryBottles).toBe(plan.bottles);
    expect(plan.refillStops).toBe(0);
  });
  it('keeps a long-ride refill line when two bottles cover it', () => {
    const c = wx(40, 50);
    const plan = buildFuelingPlan(c, 40, 'road', 70, 'moderate', 'road'); // ~34 oz
    expect(plan.refillStops).toBe(0);
    expect(hyd(alignGearWithFuel(buildGearList(c, emptyHourly, 'road', 'long', 'road', 'moderate', 'F'), plan))).toContain('Plan water refill points');
  });
});

describe('humidity only raises sweat rate when it is not cold', () => {
  it('damp winter air does not add a bottle', () => {
    const dry = buildFuelingPlan(wx(36, 50), 30, 'road', 70, 'moderate', 'road');
    const damp = buildFuelingPlan(wx(36, 90), 30, 'road', 70, 'moderate', 'road');
    expect(damp.bottles).toBe(dry.bottles);
    expect(damp.waterOz).toBe(dry.waterOz);
  });

  // Sweat goes by dew point, not relative humidity: 90% at 55°F is a dry ~52°F
  // dew point (a cool wet day), while 85% at 66°F is a sticky ~61°F.
  it('sticky air (dew point 60°F or more) adds sweat; damp cool air doesn\'t', () => {
    const at = (fl, rh) => buildFuelingPlan(wx(fl, rh), 30, 'road', 70, 'moderate', 'road').waterOz;
    expect(at(55, 90)).toBe(at(55, 50));
    expect(at(66, 85)).toBeGreaterThan(at(66, 40));
  });

  it('salt caps only in the heat, not for humidity alone', () => {
    const caps = (fl, rh) => hyd(buildGearList(wx(fl, rh), emptyHourly, 'road', 'medium', 'road', 'moderate', 'F')).includes('Electrolyte capsules in pocket');
    expect([caps(36, 90), caps(55, 90), caps(66, 85), caps(90, 50)]).toEqual([false, false, false, true]);
  });
});

// The timeline's electrolyte step and the pack list's bottle line follow one rule
// (needsElectrolytes): 2 hours or more, hot, or muggy.
describe('electrolytes — the timeline and the pack list agree', () => {
  const both = (fl, rh, mi, dur = 'medium') => {
    const plan = buildFuelingPlan(wx(fl, rh), mi, 'road', 77, 'moderate', 'road');
    const bottle = hyd(alignGearWithFuel(buildGearList(wx(fl, rh), emptyHourly, 'road', dur, 'road', 'moderate', 'F'), plan)).find(n => /bottle/.test(n));
    return { timeline: plan.events.some(e => /Electrolyte/.test(e.what)), packed: / \+ electrolyte tabs$/.test(bottle), why: plan.events.find(e => /Electrolyte/.test(e.what))?.why };
  };
  it('a cold 94-minute ride: neither (it used to be in the timeline only)', () => {
    expect(both(34, 90, 25)).toMatchObject({ timeline: false, packed: false });
  });
  it('a cold ride over 2 hours: both', () => {
    expect(both(34, 60, 35)).toMatchObject({ timeline: true, packed: true });
  });
  it('a hot 94-minute ride: both, and no hyponatremia scare', () => {
    const r = both(90, 50, 25);
    expect(r).toMatchObject({ timeline: true, packed: true });
    expect(r.why).toMatch(/^Replaces the ~\d+mg of sodium you'll sweat out/);
  });
  it('a muggy 94-minute ride: both', () => {
    expect(both(66, 85, 25)).toMatchObject({ timeline: true, packed: true });
  });
});

describe('caffeine', () => {
  it('lands in the final third, as it says', () => {
    const e = buildFuelingPlan(wx(60, 50), 30, 'road', 77, 'moderate', 'road').events.find(x => /Caffeine/.test(x.what));
    expect(e.when).toBe('~75 min in (final third)');   // 30 mi road = 113 min; 2/3 of it
  });
});
