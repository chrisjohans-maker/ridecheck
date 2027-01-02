import { describe, it, expect } from 'vitest';
import { buildGearList, buildIndoorGearList, kitTier, effortOffset } from '../src/lib/gear.js';

const emptyHourly = { time: [], precipitation_probability: [], apparent_temperature: [] };
const names = (gear) => gear.map(g => g.name);
const cats  = (gear) => gear.map(g => g.cat);

describe('buildGearList — clothing by temperature', () => {
  it('recommends thermal layers when freezing', () => {
    const current = { apparent_temperature: 20, wind_speed_10m: 5, uv_index: 1, weather_code: 0 };
    const gear = buildGearList(current, emptyHourly, 'road', 'medium', 'road', 'moderate', 'F');
    expect(names(gear)).toContain('Thermal bib tights + base layer + winter jacket');
  });

  it('recommends lightweight kit when warm', () => {
    const current = { apparent_temperature: 80, wind_speed_10m: 5, uv_index: 1, weather_code: 0 };
    const gear = buildGearList(current, emptyHourly, 'road', 'medium', 'road', 'moderate', 'F');
    expect(names(gear)).toContain('Bib shorts + lightweight jersey');
  });

  // Regression: intensity must shift the *effective* temperature bracket, not
  // just annotate the reason text — hard effort at 50°F should dress like ~58°F.
  it('shifts the clothing bracket warmer for hard effort', () => {
    const current = { apparent_temperature: 50, wind_speed_10m: 5, uv_index: 1, weather_code: 0 };
    const moderate = buildGearList(current, emptyHourly, 'road', 'medium', 'road', 'moderate', 'F');
    const hard = buildGearList(current, emptyHourly, 'road', 'medium', 'road', 'hard', 'F');
    expect(names(moderate)).toContain('Bib shorts + knee warmers + long-sleeve jersey');
    expect(names(hard)).toContain('Bib shorts + short sleeve jersey');
  });

  it('formats reasons in the requested temp unit', () => {
    const current = { apparent_temperature: 32, wind_speed_10m: 5, uv_index: 1, weather_code: 0 };
    const fahrenheit = buildGearList(current, emptyHourly, 'road', 'medium', 'road', 'moderate', 'F');
    const celsius = buildGearList(current, emptyHourly, 'road', 'medium', 'road', 'moderate', 'C');
    const base = fahrenheit.find(g => g.name.includes('Bib tights') || g.name.includes('Thermal'));
    const baseC = celsius.find(g => g.name.includes('Bib tights') || g.name.includes('Thermal'));
    expect(base.reason).toContain('°F');
    expect(baseC.reason).toContain('°C');
  });
});

describe('buildGearList — weather hazards', () => {
  const rainy = { apparent_temperature: 60, wind_speed_10m: 5, uv_index: 1, weather_code: 61 };

  it('adds a waterproof jacket when currently raining', () => {
    const gear = buildGearList(rainy, emptyHourly, 'road', 'medium', 'road', 'moderate', 'F');
    expect(names(gear)).toContain('Waterproof cycling jacket');
    expect(names(gear)).toContain('Shoe covers / overshoes');
  });

  it('gives road-specific tyre advice in the rain, gravel-specific otherwise', () => {
    const road = buildGearList(rainy, emptyHourly, 'road', 'medium', 'road', 'moderate', 'F');
    const gravel = buildGearList(rainy, emptyHourly, 'gravel', 'medium', 'gravel', 'moderate', 'F');
    expect(names(road)).toContain('Drop tyre pressure 5–10 psi');
    expect(names(gravel)).toContain('Mudguards / fenders if fitted');
  });

  it('recommends MTB-specific shoe covers over generic overshoes', () => {
    const gear = buildGearList(rainy, emptyHourly, 'mtb', 'medium', 'mtb', 'moderate', 'F');
    expect(names(gear)).toContain('Waterproof MTB shoe covers');
  });

  it('adds sun protection at high UV', () => {
    const sunny = { apparent_temperature: 75, wind_speed_10m: 5, uv_index: 8, weather_code: 0 };
    const gear = buildGearList(sunny, emptyHourly, 'road', 'medium', 'road', 'moderate', 'F');
    expect(names(gear)).toContain('Sunglasses + SPF 50 sunscreen');
  });

  it('always includes a helmet', () => {
    const current = { apparent_temperature: 65, wind_speed_10m: 5, uv_index: 1, weather_code: 0 };
    const gear = buildGearList(current, emptyHourly, 'road', 'short', 'road', 'moderate', 'F');
    expect(names(gear)).toContain('Helmet');
  });
});

describe('buildGearList — ride-type extras', () => {
  const mild = { apparent_temperature: 65, wind_speed_10m: 5, uv_index: 1, weather_code: 0 };

  it('adds MTB protection and repair kit', () => {
    const gear = buildGearList(mild, emptyHourly, 'mtb', 'medium', 'mtb', 'moderate', 'F');
    expect(names(gear)).toContain('Knee & elbow pads');
    expect(names(gear)).toContain('Tube, tyre levers, mini pump');
  });

  it('adds a commute pannier', () => {
    const gear = buildGearList(mild, emptyHourly, 'commute', 'medium', 'commuter', 'moderate', 'F');
    expect(names(gear)).toContain('Pannier or dry bag');
  });

  it('adds a road saddle bag for non-short rides only', () => {
    const long = buildGearList(mild, emptyHourly, 'road', 'long', 'road', 'moderate', 'F');
    const short = buildGearList(mild, emptyHourly, 'road', 'short', 'road', 'moderate', 'F');
    expect(names(long)).toContain('Saddle bag: tube, CO₂, tyre levers');
    expect(names(short)).not.toContain('Saddle bag: tube, CO₂, tyre levers');
  });

  it('adds a hydration vest for long off-road rides', () => {
    const gear = buildGearList(mild, emptyHourly, 'gravel', 'long', 'gravel', 'moderate', 'F');
    expect(names(gear)).toContain('Hydration vest or pack');
  });
});

describe('buildGearList — stationary routes to the indoor list', () => {
  const mild = { apparent_temperature: 65, wind_speed_10m: 5, uv_index: 1, weather_code: 0 };

  it('routes on rideType === stationary', () => {
    const gear = buildGearList(mild, emptyHourly, 'stationary', 'medium', 'road', 'moderate', 'F');
    expect(cats(gear)).toContain('Indoor setup');
    expect(cats(gear)).not.toContain('Rain gear');
    expect(names(gear)).not.toContain('Helmet');
  });

  it('routes on bikeType === stationary even if rideType differs', () => {
    const gear = buildGearList(mild, emptyHourly, 'road', 'medium', 'stationary', 'moderate', 'F');
    expect(cats(gear)).toContain('Indoor setup');
  });
});

describe('buildIndoorGearList', () => {
  it('always recommends a fan and electrolytes', () => {
    const gear = buildIndoorGearList('medium');
    expect(names(gear)).toContain('High-volume fan (or two)');
    expect(gear.some(g => g.name.toLowerCase().includes('electrolyte'))).toBe(true);
  });

  it('scales fueling by duration bucket', () => {
    const short = buildIndoorGearList('short');
    const long = buildIndoorGearList('long');
    expect(names(short)).not.toContain('Gels/bars + real food within reach');
    expect(names(long)).toContain('Gels/bars + real food within reach');
  });
});

// The ride table shows air temperature; the kit is chosen on feels-like. The
// reason quotes both so the two screens can be read together.
describe('kit reasons — temperature wording', () => {
  const base = (current, intensity = 'moderate', unit = 'F') =>
    buildGearList({ wind_speed_10m: 5, uv_index: 1, weather_code: 3, ...current }, emptyHourly, 'road', 'medium', 'road', intensity, unit)
      .find(g => g.name.startsWith('Bib') || g.name.startsWith('Thermal'));

  it('quotes air, then feels-like', () => {
    expect(base({ temperature_2m: 41, apparent_temperature: 36 }).reason).toBe('Cold: 41°F, feels 36°F — keep legs and core warm');
  });
  it('quotes one number when they round the same', () => {
    expect(base({ temperature_2m: 66.2, apparent_temperature: 65.8 }).reason).toBe('Perfect temp: 66°F');
  });
  it('names the effort that moved the bracket', () => {
    expect(base({ temperature_2m: 53, apparent_temperature: 50 }, 'hard').reason).toBe('Perfect temp for a hard effort: 53°F, feels 50°F');
  });
  it('says snow, not freezing, when it snows above freezing', () => {
    expect(base({ temperature_2m: 36, apparent_temperature: 34, weather_code: 71 }).reason).toMatch(/^Snow: 36°F, feels 34°F/);
  });
  it('works in °C', () => {
    expect(base({ temperature_2m: 41, apparent_temperature: 36 }, 'moderate', 'C').reason).toBe('Cold: 5°C, feels 2°C — keep legs and core warm');
  });
  it('gives gloves a reason that reads', () => {
    const gear = buildGearList({ temperature_2m: 53, apparent_temperature: 50, wind_speed_10m: 5, weather_code: 3 }, emptyHourly, 'road', 'medium', 'road', 'hard', 'F');
    expect(gear.find(g => g.name === 'Light cycling gloves').reason).toBe("Hands don't warm up with effort — fingers numb below 52°F feels-like");
  });
});

// Prep hands buildGearList the ride's own hours (`ride.hours` from the start),
// so the pack list reads the same hours as its "During your ride" table.
describe('buildGearList — the ride\'s own hours', () => {
  // Hours from the next hour on, so the look-ahead starts at index 0.
  const hours = (n, f) => {
    const t0 = Date.now() + 3600e3, h = { time: [], precipitation_probability: [], apparent_temperature: [], weather_code: [], uv_index: [] };
    for (let k = 0; k < n; k++) {
      const x = { pop: 0, fl: 60, code: 3, uv: 2, ...f(k) };
      h.time.push(new Date(t0 + k * 3600e3).toISOString().slice(0, 16));
      h.precipitation_probability.push(x.pop); h.apparent_temperature.push(x.fl); h.weather_code.push(x.code); h.uv_index.push(x.uv);
    }
    return h;
  };
  const mild = { temperature_2m: 60, apparent_temperature: 60, wind_speed_10m: 5, uv_index: 2, weather_code: 3 };
  const rainFrom = k0 => hours(8, k => k >= k0 ? { pop: 85, code: 63 } : {});
  const rainItem = g => g.find(x => x.cat === 'Rain gear');

  it('skips rain gear for rain that comes after a short ride is over', () => {
    expect(rainItem(buildGearList(mild, rainFrom(3), 'road', 'short', 'road', 'moderate', 'F', { hours: 1 }))).toBeUndefined();
  });
  it('packs for rain late in a long ride, past the old 4-hour look-ahead', () => {
    const gear = buildGearList(mild, rainFrom(5), 'road', 'long', 'road', 'moderate', 'F', { hours: 7 });
    expect(rainItem(gear)).toMatchObject({ name: 'Packable rain cape', reason: '85% chance of rain during your ride' });
  });
  it('says "at your start" for a ride later on, "right now" for one starting now', () => {
    const wet = { ...mild, weather_code: 63 };
    expect(rainItem(buildGearList(wet, hours(2, () => ({})), 'road', 'medium', 'road', 'moderate', 'F', { hours: 2, later: true })).reason).toMatch(/^Rain at your start/);
    expect(rainItem(buildGearList(wet, hours(2, () => ({})), 'road', 'medium', 'road', 'moderate', 'F', { hours: 2 })).reason).toMatch(/^Rain right now/);
  });
  it('calls snow snow: a shell when it\'s coming, a waterproof jacket when it\'s falling', () => {
    const cold = { ...mild, temperature_2m: 30, apparent_temperature: 24 };
    const coming = rainItem(buildGearList(cold, hours(3, k => k >= 1 ? { pop: 70, code: 73, fl: 24 } : { fl: 24 }), 'road', 'medium', 'road', 'moderate', 'F', { hours: 3 }));
    expect(coming).toMatchObject({ name: 'Packable waterproof shell', reason: '70% chance of snow during your ride' });
    // Falling snow at 24°F: the winter jacket in the kit is the waterproof one, not a second jacket.
    const falling = buildGearList({ ...cold, weather_code: 73 }, hours(3, () => ({ fl: 24 })), 'road', 'medium', 'road', 'moderate', 'F', { hours: 3 });
    expect(names(falling)).toContain('Thermal bib tights + base layer + waterproof winter jacket');
    expect(rainItem(falling)).toBeUndefined();
  });
  it('treats freezing rain as rain', () => {
    expect(rainItem(buildGearList({ ...mild, weather_code: 66 }, hours(2, () => ({})), 'road', 'medium', 'road', 'moderate', 'F', { hours: 2 })).name).toBe('Waterproof cycling jacket');
  });
  it('packs sunscreen for the strongest sun of the ride, not its first hour', () => {
    const gear = buildGearList(mild, hours(4, k => ({ uv: [2, 5, 7, 6][k] })), 'road', 'medium', 'road', 'moderate', 'F', { hours: 4 });
    expect(gear.find(g => /sunscreen/.test(g.name)).reason).toBe('UV index 7 during your ride — high burn risk on exposed skin');
  });
  it('packs lights when the ride finishes near sunset or doesn\'t fit before dark', () => {
    const lights = d => buildGearList(mild, hours(2, () => ({})), 'road', 'medium', 'road', 'moderate', 'F', { hours: 2, daylight: d }).find(g => /lights/.test(g.name));
    expect(lights({ fits: true, spareMin: 56 })).toBeUndefined();
    expect(lights({ fits: true, spareMin: 20 }).reason).toBe('You finish 20 min before sunset, as the light goes');
    expect(lights({ fits: false, spareMin: 15 }).reason).toMatch(/doesn't fit before dark/);
  });
  it('carries an extra layer exactly when Prep says "Layer to carry"', () => {
    const dropping = hours(3, k => ({ fl: 60 - 6 * k }));   // feels-like falls 12°F
    const extra = ride => buildGearList(mild, dropping, 'road', 'medium', 'road', 'moderate', 'F', ride).find(g => /Extra layer/.test(g.name));
    expect(extra({ hours: 3, layer: { kind: 'steady', delta: 4 } })).toBeUndefined();
    expect(extra({ hours: 3, layer: { kind: 'add', delta: 9 } }).reason).toBe('Cools 9°F on the bike by the finish');
    expect(extra({ hours: 3 }).reason).toBe('Feels-like drops 12°F during your ride');   // no plan: its own check
  });
  it('converts the temperature drop, not just its label, in °C', () => {
    const r = buildGearList(mild, hours(3, () => ({})), 'road', 'medium', 'road', 'moderate', 'C', { hours: 3, layer: { kind: 'add', delta: 18 } }).find(g => /Extra layer/.test(g.name)).reason;
    expect(r).toBe('Cools 10°C on the bike by the finish');
  });
});

describe('buildGearList — cold kit', () => {
  const wx = (air, feels, extra = {}) => ({ temperature_2m: air, apparent_temperature: feels, wind_speed_10m: 9, uv_index: 1, weather_code: 3, ...extra });
  const list = (c, intensity = 'moderate') => names(buildGearList(c, emptyHourly, 'road', 'medium', 'road', intensity, 'F'));

  it('41°F air, feels 34°F: tights, thermal jersey, vest, winter gloves, gaiter, toe covers', () => {
    expect(list(wx(41, 34))).toEqual(expect.arrayContaining(['Bib tights + thermal jersey', 'Wind vest / gilet', 'Insulated full-finger gloves', 'Neck gaiter + ear covers', 'Toe covers + wool socks']));
  });
  it('below freezing never puts less on top than at 41°F: a winter jacket, not a vest', () => {
    const l = list(wx(30, 24));
    expect(l).toContain('Thermal bib tights + base layer + winter jacket');
    expect(l).not.toContain('Wind vest / gilet');
    expect(l).toEqual(expect.arrayContaining(['Lobster mitts or heavy winter gloves', 'Thermal cap + neck gaiter', 'Insulated overshoes + wool socks']));
  });
  it('deep cold: a balaclava, and the reason says so', () => {
    const gear = buildGearList(wx(10, -4), emptyHourly, 'road', 'medium', 'road', 'moderate', 'F');
    expect(names(gear)).toContain('Balaclava under the helmet');
    expect(gear[0].reason).toMatch(/^Deep cold: 10°F, feels -4°F/);
  });
  it('cold and raining: waterproof overshoes, and no second pair of shoe covers', () => {
    const l = list(wx(42, 38, { weather_code: 63 }));
    expect(l).toContain('Waterproof overshoes + wool socks');
    expect(l).not.toContain('Shoe covers / overshoes');
    expect(l).not.toContain('Wind vest / gilet');   // the rain jacket blocks the wind
  });
  it('mild rain still gets shoe covers', () => {
    expect(list(wx(58, 56, { weather_code: 63 }))).toContain('Shoe covers / overshoes');
  });
  it('snow above freezing: gloves say snow, not "below freezing"', () => {
    const g = buildGearList(wx(42, 41, { weather_code: 73 }), emptyHourly, 'road', 'medium', 'road', 'moderate', 'F').find(x => /gloves/.test(x.name));
    expect(g.reason).toBe('Snow — wet hands get cold fast');
  });
});

describe('kitTier — one ladder for every kit name', () => {
  it('names the kit by effort-shifted feels-like', () => {
    expect([20, 31, 32, 44, 45, 57, 58, 74, 75].map(f => kitTier(f).key))
      .toEqual(['freezing', 'freezing', 'cold', 'cold', 'cool', 'cool', 'mild', 'mild', 'warm']);
    expect(kitTier(40, { snow: true }).key).toBe('freezing');
  });
  it('matches the pack list\'s main item', () => {
    for (const [f, key] of [[25, 'freezing'], [38, 'cold'], [50, 'cool'], [65, 'mild'], [85, 'warm']]) {
      const first = buildGearList({ temperature_2m: f, apparent_temperature: f, wind_speed_10m: 5, uv_index: 1, weather_code: 3 }, emptyHourly, 'road', 'medium', 'road', 'moderate', 'F')[0].name;
      const expected = { freezing: /winter jacket/, cold: /thermal jersey/, cool: /knee warmers/, mild: /short sleeve/, warm: /lightweight/ }[key];
      expect(kitTier(f).key).toBe(key);
      expect(first).toMatch(expected);
    }
  });
  it('effort shifts it: hard +8°F, easy −6°F', () => {
    expect([effortOffset('hard'), effortOffset('moderate'), effortOffset('easy')]).toEqual([8, 0, -6]);
  });
});

describe('buildGearList — commuting', () => {
  const wx = (air, feels, extra = {}) => ({ temperature_2m: air, apparent_temperature: feels, wind_speed_10m: 9, uv_index: 1, weather_code: 3, ...extra });
  const list = c => names(buildGearList(c, emptyHourly, 'commute', 'short', 'commuter', 'moderate', 'F'));

  it('names everyday clothes, not cycling kit', () => {
    const l = list(wx(41, 34));
    expect(l).toContain('Insulated jacket + long trousers or tights');
    expect(l.some(n => /bib|jersey|Wind vest/i.test(n))).toBe(false);
    expect(l).toContain('Warm shoes + wool socks');
  });
  it('packs a lock on every commute, not only when rain is likely', () => {
    expect(list(wx(65, 65))).toContain('D-lock or chain lock');
  });
  it('always packs lights, and a spare shirt when it\'s warm', () => {
    const l = list(wx(82, 84, { uv_index: 7 }));
    expect(l).toEqual(expect.arrayContaining(['Front + rear lights', 'Spare shirt + wipes', 'Light, breathable clothes']));
  });
  it('wet and mild: waterproof shoes, not cycling overshoes', () => {
    expect(list(wx(58, 56, { weather_code: 63 }))).toContain('Waterproof shoes or overshoes');
  });
  it('kitTier says the same words for a commute', () => {
    expect(kitTier(34, { commute: true })).toMatchObject({ key: 'cold', words: 'a warm jacket and long trousers' });
    expect(kitTier(34).words).toBe('tights and a thermal jersey');
  });
});
