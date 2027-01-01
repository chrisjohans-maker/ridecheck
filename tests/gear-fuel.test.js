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
    expect(h).toContain(`${plan.bottles} water bottle${plan.bottles === 1 ? '' : 's'}`);
    expect(h.filter(n => /gels?|bars?/i.test(n))).toEqual([`${plan.gelsNeeded} gels or ${plan.barsNeeded} bars`]);
    expect(gear.find(g => /water bottle/.test(g.name)).reason).toContain(`${plan.waterOz} oz`);
  });

  it('keeps storage items and merges the long-ride fuel lines into one', () => {
    const c = wx(60, 50);
    const plan = buildFuelingPlan(c, 70, 'road', 70, 'moderate', 'road');
    const h = hyd(alignGearWithFuel(buildGearList(c, emptyHourly, 'road', 'long', 'road', 'moderate', 'F'), plan));
    expect(h).toContain('Bento box or top-tube bag');
    expect(h).toContain('Plan water refill points');
    expect(h.filter(n => /gels?|bars?/i.test(n) && !/bento/i.test(n))).toEqual([`${plan.gelsNeeded} gels or ${plan.barsNeeded} bars + real food`]);
    expect(h.find(n => /water bottles/.test(n))).toMatch(/^\d+ water bottles \+ electrolyte tabs$/);
  });

  it('notes a refill when the plan needs more than two cages hold', () => {
    const c = wx(90, 40);
    const plan = buildFuelingPlan(c, 35, 'road', 80, 'hard', 'road');
    expect(plan.bottles).toBeGreaterThan(2);
    const bottle = alignGearWithFuel(buildGearList(c, emptyHourly, 'road', 'medium', 'road', 'hard', 'F'), plan).find(g => /water bottle/.test(g.name));
    expect(bottle.reason).toMatch(/more than two cages hold/);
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

describe('humidity only raises sweat rate when it is not cold', () => {
  it('damp winter air does not add a bottle', () => {
    const dry = buildFuelingPlan(wx(36, 50), 30, 'road', 70, 'moderate', 'road');
    const damp = buildFuelingPlan(wx(36, 90), 30, 'road', 70, 'moderate', 'road');
    expect(damp.bottles).toBe(dry.bottles);
    expect(damp.waterOz).toBe(dry.waterOz);
  });

  it('humid mild air still does', () => {
    const dry = buildFuelingPlan(wx(55, 50), 30, 'road', 70, 'moderate', 'road');
    const damp = buildFuelingPlan(wx(55, 90), 30, 'road', 70, 'moderate', 'road');
    expect(damp.waterOz).toBeGreaterThan(dry.waterOz);
  });

  it('no electrolyte capsules for humidity alone in the cold', () => {
    const cold = hyd(buildGearList(wx(36, 90), emptyHourly, 'road', 'medium', 'road', 'moderate', 'F'));
    const mild = hyd(buildGearList(wx(55, 90), emptyHourly, 'road', 'medium', 'road', 'moderate', 'F'));
    expect(cold).not.toContain('Electrolyte capsules in pocket');
    expect(mild).toContain('Electrolyte capsules in pocket');
  });
});
