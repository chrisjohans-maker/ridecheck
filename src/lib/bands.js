// Verdict bands — what the rider sees instead of a 0–100 number.
//
// Two separate questions:
//   1. How good is it? Four bands from the (hidden) score, plus a suffix naming
//      what cost the most: "Rideable with thermal prep", "Tough ride: wind & cold".
//   2. Is anything dangerous? "Ride with caution: icy patches". Safety, not
//      comfort, so it can sit on top of any band except "Not a riding day"
//      (lightning isn't something to ride carefully through).
//
// The score still exists (ranking, Best day, tests); it just never shows.

import { SNOW_CODES } from './weather-codes.js';

export const BANDS = {
  great:    { label: 'Great day to ride', short: 'Great' },
  rideable: { label: 'Rideable',          short: 'Rideable' },
  tough:    { label: 'Tough ride',        short: 'Tough' },
  no:       { label: 'Not a riding day',  short: 'No ride' },
};
export const BAND_ORDER = ['no', 'tough', 'rideable', 'great'];

export function severity(score) {
  return score >= 75 ? 'great' : score >= 55 ? 'rideable' : score >= 35 ? 'tough' : 'no';
}

// Cause words per band. Rideable reads "Rideable with ___"; the others read
// "Tough ride: ___" / "Not a riding day: ___".
const CAUSE_WORDS = {
  rideable: { cold: 'thermal prep', heat: 'heat prep', wind: 'wind prep', rain: 'rain gear', snow: 'winter prep',
              fog: 'lights', air: 'an easy pace', sun: 'sunscreen' },
  tough:    { cold: 'cold', heat: 'heat', wind: 'wind', rain: 'rain', snow: 'snow', fog: 'fog', air: 'air quality', sun: 'sun' },
  no:       { cold: 'bitter cold', heat: 'heat', wind: 'high winds', rain: 'heavy rain', snow: 'snow', fog: 'fog',
              air: 'unhealthy air', sun: 'sun', storm: 'thunderstorms', freezing: 'freezing rain' },
};
const CAUSES = ['cold', 'heat', 'wind', 'rain', 'snow', 'fog', 'air', 'sun', 'storm', 'freezing']; // 'sky' (overcast −3) never names a verdict
const MIN_CAUSE_PTS = 8;     // smaller costs don't earn a suffix
const SECOND_CAUSE = 0.6;    // a runner-up within 60% of the top cause is named too

// The suffix for a band, from scoreHour()'s cats (points lost per cause).
export function causeFor(sev, cats = {}) {
  if (sev === 'great') return null;
  const ranked = Object.entries(cats)
    .filter(([k, v]) => v >= MIN_CAUSE_PTS && CAUSES.includes(k))
    .sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return sev === 'rideable' ? 'with prep' : null;
  const words = CAUSE_WORDS[sev];
  const [top] = ranked[0];
  if (top === 'storm' || top === 'freezing') return CAUSE_WORDS.no[top];
  if (sev === 'rideable') return `with ${words[top] ?? 'prep'}`;
  const second = ranked[1] && ranked[1][1] >= SECOND_CAUSE * ranked[0][1] ? ranked[1][0] : null;
  const w1 = words[top], w2 = second ? words[second] : null;
  return w2 && w2 !== w1 ? `${w1} & ${w2}` : w1;
}

const WET_CODES = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99, ...SNOW_CODES];

// Safety hazards for one hour. `h` is scoreHour()'s input plus its feelsOnBike;
// ctx: { recentWet, aqi, dark: 'after'|'before' }. Ordered most urgent first.
export function hazardsFor(h, ctx = {}) {
  const out = [];
  const air = h.airTemp ?? h.fl;
  const wetNow = WET_CODES.includes(h.code) || h.code === 48;
  if (air != null && ((air <= 32 && (wetNow || ctx.recentWet)) || (air <= 35 && wetNow)))
    out.push({ key: 'ice', label: 'icy patches', air, wetNow });
  if ((h.gusts ?? 0) > 35)
    out.push({ key: 'gusts', label: 'strong gusts', gusts: h.gusts });
  const feel = h.feelsOnBike ?? h.fl;
  if (feel > 95 || (feel > 90 && (h.humid ?? 0) > 50))
    out.push({ key: 'heat', label: 'heat risk', feel });
  if ((ctx.aqi ?? 0) > 150)
    out.push({ key: 'air', label: 'unhealthy air', aqi: ctx.aqi });
  if ([45, 48].includes(h.code))
    out.push({ key: 'fog', label: 'fog' });
  if (ctx.dark)
    out.push({ key: 'dark', label: ctx.dark === 'before' ? 'before sunrise' : 'after dark' });
  return out;
}

// One line on why it's dangerous and what to do. fmt lets the app pass its
// unit formatters; defaults are °F / mph.
export function hazardWhy(hz, fmt = {}) {
  const t = fmt.temp || (f => `${Math.round(f)}°F`);
  const w = fmt.wind || (m => `${Math.round(m)} mph`);
  switch (hz.key) {
    case 'ice':   return `Air ${t(hz.air)} and ${hz.wetNow ? 'wet' : 'the roads are still wet'}. Bridges and shaded corners freeze first.`;
    case 'gusts': return `Gusts to ${w(hz.gusts)} can push you across the lane. Stay off exposed roads.`;
    case 'heat':  return `Feels ${t(hz.feel)}. Go early, keep it short, carry double water.`;
    case 'air':   return `AQI ${Math.round(hz.aqi)}. Keep it short and easy, or ride indoors.`;
    case 'fog':   return 'Drivers can’t see you. Front and rear lights on, bright kit.';
    case 'dark':  return 'Front and rear lights on, reflective kit.';
    default:      return '';
  }
}

// The verdict. score = the hidden 0–100; cats = points lost per cause;
// hazards = hazardsFor() output. Lightning or freezing rain in the window is
// always "Not a riding day", whatever the score.
export function verdict({ score, cats = {}, hazards = [] }) {
  let sev = severity(score);
  if ((cats.storm || 0) > 0 || (cats.freezing || 0) > 0) sev = 'no';
  const cause = causeFor(sev, cats);
  const caution = sev !== 'no' && hazards.length ? hazards[0] : null;
  return { sev, ...BANDS[sev], cause, caution, hazards };
}

// "Rideable with thermal prep" / "Tough ride: cold" / "Great day to ride".
export function verdictText(v) {
  if (!v.cause) return v.label;
  return v.sev === 'rideable' ? `${v.label} ${v.cause}` : `${v.label}: ${v.cause}`;
}

// Sum cats across several hours (averaged), for a window verdict.
export function averageCats(list) {
  const out = {};
  if (!list.length) return out;
  for (const c of list) for (const [k, v] of Object.entries(c || {})) out[k] = (out[k] || 0) + v;
  for (const k of Object.keys(out)) out[k] /= list.length;
  // Lightning/freezing anywhere in the window counts in full, not averaged away.
  for (const k of ['storm', 'freezing']) {
    const m = Math.max(0, ...list.map(c => (c || {})[k] || 0));
    if (m) out[k] = m;
  }
  return out;
}

export function isWetCode(code) { return WET_CODES.includes(code); }

// Hazards across several hours (a riding window): one per kind, the worst
// value kept (lowest air for ice, strongest gust, hottest feel), most urgent first.
const URGENCY = ['ice', 'gusts', 'heat', 'air', 'fog', 'dark'];
export function mergeHazards(lists) {
  const by = {};
  for (const h of lists.flat()) {
    const cur = by[h.key];
    if (!cur) { by[h.key] = { ...h }; continue; }
    if (h.key === 'ice' && h.air < cur.air) by[h.key] = { ...h };
    if (h.key === 'gusts' && h.gusts > cur.gusts) by[h.key] = { ...h };
    if (h.key === 'heat' && h.feel > cur.feel) by[h.key] = { ...h };
  }
  return URGENCY.filter(k => by[k]).map(k => by[k]);
}
