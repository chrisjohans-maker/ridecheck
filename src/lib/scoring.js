// The ONE per-hour weather scorer. Every surface — the Today hero score
// (calcConfidence), the best-window finders, and the 7-day forecast — scores an
// hour through scoreHour(), so they can't drift apart again. (They used to keep
// separate bracket copies; the on-bike wind-chill fix landed in only one of them
// and the Today hero and the forecast disagreed by 15+ points on cold days.)
//
// Callers add only what is specific to them: the hero adds daylight + air
// quality for "right now"; the window finders add the sunset-hour rule below.

import { SNOW_CODES } from './weather-codes.js';

const PRECIP_CODES = [51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99, ...SNOW_CODES];
export const RAIN_CAP = 74; // top of the Rideable band

// Dew point (°F) from air temp (°F) and relative humidity (%), Magnus formula.
export function dewPointF(airF, rh) {
  if (airF == null || rh == null || !(rh > 0)) return null;
  const c = (airF - 32) * 5 / 9;
  const a = 17.27, b = 237.7;
  const g = Math.log(Math.min(rh, 100) / 100) + (a * c) / (b + c);
  return ((b * g) / (a - g)) * 9 / 5 + 32;
}

// What a MOVING rider feels. Below 60°F air: the NWS wind-chill formula in
// imperial units (T °F, V mph) with V = ground wind + ~15 mph of self-generated
// riding wind, never warmer than the forecast feels-like. Always used for the
// score — an earlier ">3°F colder" cutoff made a 0.4°F wobble swing an hour by
// 10 points. `chilled` only decides whether the gap is big enough to be worth
// a "Feels X on the bike" pill.
export function onBikeFeelsLike(airTemp, fl, wind = 0) {
  if (airTemp == null || airTemp >= 60) return { fl, chilled: false };
  const v016 = Math.pow((wind ?? 0) + 15, 0.16);
  const bikeChill = 35.74 + 0.6215 * airTemp - 35.75 * v016 + 0.4275 * airTemp * v016;
  return { fl: Math.min(fl, bikeChill), chilled: bikeChill < fl - 3 };
}

// Cold-side comfort penalty: piecewise-linear through these anchors (on-bike
// feels-like °F → points), replacing steps that made 37.9°F vs 38.1°F a
// 10-point swing. Shape: it drops fast from 50 to 45°F — the point where you
// go from arm warmers to full layers — so a day that needs full layers can't
// read "Great" (45°F or colder tops out at 74 even clear, calm and dry). Once
// you're in full kit it eases off, then steepens again below freezing.
const COLD_CURVE = [[55, 0], [50, -10], [45, -28], [38, -32], [32, -38], [30, -40], [20, -50], [5, -65]];

export function coldPenalty(feel) {
  const c = COLD_CURVE;
  if (feel >= c[0][0]) return 0;
  for (let k = 1; k < c.length; k++) {
    const [xHi, yHi] = c[k - 1], [xLo, yLo] = c[k];
    if (feel >= xLo) return Math.round(yLo + (yHi - yLo) * (feel - xLo) / (xHi - xLo));
  }
  return c[c.length - 1][1];
}

// Score one hour. Returns the net delta vs a base of 100 (negative = worse,
// +2 for clear sky) plus the human-readable factors behind it.
//   airTemp  air temperature °F (drives on-bike chill, dew point, ice)
//   fl       forecast feels-like °F (Open-Meteo apparent temperature)
export function scoreHour({ airTemp, fl = 65, humid = 50, wind = 0, gusts = 0, code = 0, pop = 0, uv = 0 } = {}) {
  const air = airTemp ?? fl;
  const { fl: feel, chilled } = onBikeFeelsLike(air, fl, wind);
  let d = 0;
  const factors = [];
  // cats: points LOST per cause (positive numbers), so a verdict can name what
  // cost the most ("Rideable with thermal prep"). Doesn't change the delta.
  const cats = {};
  const add = (pts, text, level, cat) => {
    d += pts;
    if (cat && pts < 0) cats[cat] = (cats[cat] || 0) - pts;
    if (text) factors.push({ text, level });
  };

  if (chilled) factors.push({ text: `Feels ${Math.round(feel)}°F on the bike`, level: 'warn' });

  // ── TEMPERATURE (comfort, on-bike feels-like). Sweet spot 55–75°F per the
  // cycling temp guide. This is how cold it FEELS — ice is judged separately
  // below, from the air temperature. Cold side is a smooth curve (no cliffs);
  // the pills still follow the guide's bands.
  if (feel < 55)                     add(coldPenalty(feel), null, null, 'cold');
  else if (feel > 75 && feel <= 80)  add(-3, null, null, 'heat');
  else if (feel > 80 && feel <= 85)  add(-8,  'Warm — hydrate extra', 'warn', 'heat');
  else if (feel > 85 && feel <= 90)  add(-16, 'Hot — ride early or late', 'bad', 'heat');
  else if (feel > 90 && feel <= 95)  add(-28, 'Very hot — heat risk', 'bad', 'heat');
  else if (feel > 95)                add(-45, 'Extreme heat — consider skipping', 'bad', 'heat');

  // How cold it is on the bike, not what to wear: the kit comes from the pack
  // list (gear.js kitTier), which reads feels-like and effort. These used to name
  // a kit too ("full winter kit"), and it didn't match the one Prep packed.
  if (feel < 32)       factors.push({ text: 'Bitter cold', level: 'bad' });
  else if (feel < 38)  factors.push({ text: 'Very cold', level: 'bad' });
  else if (feel < 45)  factors.push({ text: 'Cold', level: 'warn' });
  else if (feel < 50)  factors.push({ text: 'Cool', level: 'warn' });

  // ── ICE (air temperature, not wind chill — 40°F air can't freeze a road no
  // matter how cold it feels). Text only: at or below 32°F air the on-bike
  // feels-like is always under 32°F, so the −40 above already carries it.
  const wet = PRECIP_CODES.includes(code) || code === 48;
  if (air <= 32)              factors.push({ text: 'Below freezing — watch for ice', level: 'bad' });
  else if (air <= 35 && wet)  factors.push({ text: 'Near freezing and wet — icy patches possible', level: 'warn' });

  // ── HUMIDITY, by dew point. Relative humidity alone misleads: 88% at 40°F
  // is a dry, comfortable dew point of ~37°F, yet used to read "oppressive".
  // Dew point is what makes air feel sticky, and it's only high when it's warm.
  const dp = dewPointF(air, humid);
  if (dp != null) {
    if (dp >= 75)      add(-12, `Oppressive — dew point ${Math.round(dp)}°F`, 'bad', 'heat');
    else if (dp >= 70) add(-8,  `Muggy — dew point ${Math.round(dp)}°F`, 'warn', 'heat');
    else if (dp >= 65) add(-5,  `Sticky — dew point ${Math.round(dp)}°F`, 'warn', 'heat');
    else if (dp >= 60) add(-2, null, null, 'heat');
  }

  // ── HUMIDITY x HEAT (additional penalty)
  if (feel > 90 && humid > 50)      add(-15, 'Dangerous heat + humidity combo', 'bad', 'heat');
  else if (feel > 85 && humid > 60) add(-10, null, null, 'heat');
  else if (feel > 80 && humid > 70) add(-8, null, null, 'heat');

  // ── WIND. Under 10 mph is ideal/excellent per the guide.
  if (wind < 10)      { /* calm */ }
  else if (wind < 16) add(-5,  `${Math.round(wind)} mph wind — noticeable`, 'warn', 'wind');
  else if (wind < 20) add(-14, `${Math.round(wind)} mph wind — hard work`, 'warn', 'wind');
  else if (wind < 25) add(-25, `${Math.round(wind)} mph wind — exhausting`, 'bad', 'wind');
  else                add(-40, `${Math.round(wind)} mph wind — dangerous`, 'bad', 'wind');

  // ── GUSTS
  if (gusts > 35)      add(-12, `Gusts to ${Math.round(gusts)} mph`, 'bad', 'wind');
  else if (gusts > 25) add(-5,  `Gusts to ${Math.round(gusts)} mph`, 'warn', 'wind');

  // ── PRECIPITATION
  if ([95,96,99].includes(code))         add(-50, 'Thunderstorms — stay inside', 'bad', 'storm');
  else if ([56,57,66,67].includes(code)) add(-50, 'Freezing rain / ice — do not ride', 'bad', 'freezing');
  else if ([65,82].includes(code))       add(-35, 'Heavy rain', 'bad', 'rain');
  else if ([63,81].includes(code))       add(-25, 'Rain', 'bad', 'rain');
  else if ([55].includes(code))          add(-18, 'Heavy drizzle', 'warn', 'rain');
  else if ([51,53,61,80].includes(code)) add(-12, 'Light rain/drizzle', 'warn', 'rain');
  else if ([75,86].includes(code))       add(-50, 'Heavy snow', 'bad', 'snow');
  else if ([73].includes(code))          add(-40, 'Snow', 'bad', 'snow');
  else if ([71,77,85].includes(code))    add(-30, 'Light snow — slick roads', 'bad', 'snow');
  else if ([45,48].includes(code))       add(-12, 'Fog — reduced visibility', 'warn', 'fog');

  // ── RAIN PROBABILITY (only when not already precipitating)
  if (!PRECIP_CODES.includes(code)) {
    if (pop > 70)      add(-22, `${pop}% rain chance`, 'bad', 'rain');
    else if (pop > 50) add(-15, `${pop}% rain chance`, 'warn', 'rain');
    else if (pop > 30) add(-8,  `${pop}% rain chance`, 'warn', 'rain');
    else if (pop > 10) add(-3, null, null, 'rain');
  }

  // ── SKY
  if (code === 0)      add(2);
  else if (code === 3) add(-3, 'Overcast skies', 'warn', 'sky');

  // ── UV
  if (uv >= 8)      add(-8, `Very high UV (${uv}) — sunscreen essential`, 'warn', 'sun');
  else if (uv >= 6) add(-3, `High UV (${uv})`, 'warn', 'sun');

  // ── RAIN CAP. Riding in the rain can be fine with the right kit, but it's
  // never a "Great day to ride" (62°F light rain used to score 88 because
  // drizzle only costs 12). Rain falling, or a better-than-even chance of it,
  // tops the hour out at Rideable — the same way full layers do on the cold side.
  if ((PRECIP_CODES.includes(code) || pop > 50) && 100 + d > RAIN_CAP) {
    add(RAIN_CAP - (100 + d), null, null, 'rain');
  }

  return { delta: d, factors, cats, feelsOnBike: feel, dewPoint: dp };
}

// Just the number — for callers that don't show the factors.
export function weatherPenalty(args) {
  return scoreHour(args).delta;
}

// Read hour i of an Open-Meteo-shaped hourly block into scoreHour()'s inputs.
export function hourInputs(hourly, i) {
  const air = hourly.temperature_2m?.[i];
  return {
    airTemp: air ?? undefined,
    fl:      hourly.apparent_temperature?.[i] ?? air ?? 65,
    humid:   hourly.relative_humidity_2m?.[i] ?? 50,
    wind:    hourly.wind_speed_10m?.[i] ?? 0,
    gusts:   hourly.wind_gusts_10m?.[i] ?? 0,
    code:    hourly.weather_code?.[i] ?? 0,
    pop:     hourly.precipitation_probability?.[i] ?? 0,
    uv:      hourly.uv_index?.[i] ?? 0,
  };
}

// Daylight rule shared by the window finders. Returns null when the hour is
// outside sunrise..sunset (skip it), else the penalty for riding into dusk.
export function daylightPenalty(hour, sunriseH, sunsetH) {
  if (hour < sunriseH || hour > sunsetH) return null;
  if (hour >= sunsetH) return -15;
  if (hour >= sunsetH - 1) return -5;
  return 0;
}
