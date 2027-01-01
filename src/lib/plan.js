// Ride plan (pure): what the hours of one planned ride look like.
//
// The Prep tab used to dress you for "right now". A plan is a day + start hour
// (or "the best window" on that day) for the rider's setup; everything here is
// read from the hours the ride actually covers, as picked by src/lib/window.js.
// Temperatures stay °F and wind mph — the app formats units when it renders.
import { scoreHour, hourInputs } from './scoring.js';
import { verdict, averageCats, mergeHazards, hazardsFor, isWetCode } from './bands.js';
import { SNOW_CODES } from './weather-codes.js';
import { addMinutes } from './window.js';

const pad = n => String(n).padStart(2, '0');
const hourOf = t => +t.slice(11, 13);

// Rows from the start hour to the hour nearest the finish (12:53 → 1 PM, 11:08 → 11 AM),
// so the last row is what you finish in.
export function planRows(hourly, w) {
  const f = w.finish;
  const endH = Math.round(hourOf(f) + +f.slice(14, 16) / 60);
  const endI = hourly.time.indexOf(`${f.slice(0, 11)}${pad(endH)}:00`);
  const last = Math.max(w.idx[w.idx.length - 1], endI);
  const rows = [];
  for (let i = w.startIdx; i <= last; i++) {
    const x = hourInputs(hourly, i);
    const r = scoreHour(x);
    rows.push({ i, t: hourly.time[i], air: x.airTemp ?? x.fl, bike: r.feelsOnBike, wind: x.wind, gust: x.gusts,
      dir: hourly.wind_direction_10m?.[i] ?? null, pop: x.pop, code: x.code });
  }
  return rows;
}

// The band for the ride's own hours: the window's score, what it costs, and
// what's dangerous in it. Ice counts wet roads from earlier that day.
export function planVerdict(hourly, w) {
  const date = w.start.slice(0, 10);
  const runs = w.idx.map(i => { const x = hourInputs(hourly, i); return { x, r: scoreHour(x) }; });
  const recentWet = hourly.time.some((t, i) => t.startsWith(date) && i < w.startIdx && isWetCode(hourly.weather_code?.[i]));
  return verdict({
    score: w.score,
    cats: averageCats(runs.map(q => q.r.cats)),
    hazards: mergeHazards(runs.map(q => hazardsFor({ ...q.x, feelsOnBike: q.r.feelsOnBike }, { recentWet }))),
  });
}

// How the on-bike feel moves from start to finish. 6°F either way is worth a
// layer decision; less than that, dress for the start.
export const LAYER_STEP_F = 6;
export function layering(rows) {
  const f0 = Math.round(rows[0].bike), f1 = Math.round(rows[rows.length - 1].bike), d = f1 - f0;
  if (d >= LAYER_STEP_F) return { kind: 'shed', f0, f1, delta: d };
  if (d <= -LAYER_STEP_F) return { kind: 'add', f0, f1, delta: -d };
  return { kind: 'steady', f0, f1, delta: Math.abs(d) };
}

function wetKind(codes) {
  if (codes.some(c => [95, 96, 99].includes(c))) return 'storms';
  if (codes.some(c => SNOW_CODES.includes(c))) return 'snow';
  if (codes.every(c => [51, 53, 55, 56, 57].includes(c))) return 'drizzle';
  return 'rain';
}

// Rain (or snow, storms) on the same day before the start and after the finish.
// before: { kind, from, until, justBefore } — `until` is the end of the last wet
// hour; justBefore when it runs right up to the start (roads will be wet).
// after: { kind, from }.
export function wetAround(hourly, w) {
  const date = w.start.slice(0, 10);
  const lastIdx = w.idx[w.idx.length - 1];
  const before = [], after = [];
  hourly.time.forEach((t, i) => {
    if (!t.startsWith(date) || !isWetCode(hourly.weather_code?.[i])) return;
    const h = hourOf(t);
    if (i < w.startIdx && h >= 5) before.push(i);
    else if (i > lastIdx && h <= 21) after.push(i);
  });
  const out = { before: null, after: null };
  if (before.length) {
    const until = addMinutes(hourly.time[before[before.length - 1]], 60);
    out.before = { kind: wetKind(before.map(i => hourly.weather_code[i])), from: hourly.time[before[0]], until, justBefore: until >= w.start };
  }
  if (after.length) out.after = { kind: wetKind(after.map(i => hourly.weather_code[i])), from: hourly.time[after[0]] };
  return out;
}

// Does the wind swing round between the start and the finish? Only worth saying
// when there's enough wind for direction to matter.
export function windSwings(rows, minMph = 8) {
  const a = rows[0], b = rows[rows.length - 1];
  if (a.dir == null || b.dir == null || Math.max(a.wind, b.wind) < minMph) return false;
  return Math.abs(((b.dir - a.dir + 540) % 360) - 180) > 60;
}

// Conditions at the ride's start, shaped like Open-Meteo's `current` block, so
// the gear and fueling engines can be pointed at the ride instead of at now.
export function conditionsAt(hourly, i) {
  const pick = k => hourly[k]?.[i];
  return {
    time: hourly.time[i], temperature_2m: pick('temperature_2m'), apparent_temperature: pick('apparent_temperature') ?? pick('temperature_2m'),
    relative_humidity_2m: pick('relative_humidity_2m'), wind_speed_10m: pick('wind_speed_10m'), wind_gusts_10m: pick('wind_gusts_10m'),
    wind_direction_10m: pick('wind_direction_10m'), weather_code: pick('weather_code'), uv_index: pick('uv_index'),
    precipitation_probability: pick('precipitation_probability'),
  };
}

// The hourly block from the ride's start on, so the gear engine's "next 4 hours"
// look-ahead starts at the ride.
export function hourlyFrom(hourly, i) {
  return Object.fromEntries(Object.entries(hourly).map(([k, a]) => [k, Array.isArray(a) ? a.slice(i) : a]));
}

// Which plan to show. `saved` is what the rider picked ({ date, startHour|null });
// it lapses once its day is gone, or (today) once its start hour has passed —
// then it's today's best window again. `today` / `nowHour` are location time.
export function resolvePlan(saved, { today, nowHour }) {
  if (!saved?.date || saved.date < today) return { date: today, startHour: null, picked: false };
  if (saved.date === today && saved.startHour != null && saved.startHour <= nowHour) return { date: today, startHour: null, picked: false };
  return { date: saved.date, startHour: saved.startHour ?? null, picked: true };
}

// Key for a plan's pack checklist: one list per ride day, so moving the start
// time keeps what's already packed (ticks are by item name; new items start unticked).
export const packKey = w => w.start.slice(0, 10);
