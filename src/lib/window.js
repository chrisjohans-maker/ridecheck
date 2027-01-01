// Best ride window (pure): the best stretch of the day as long as the ride itself.
//
// One finder for the Today hero, the week cards, the day sheet and the share
// text. They used to run three different searches (best 1–3 hours, a fixed 3
// hours, and the best single hour grown outward), so the hero could say
// "Ride at 12:00 PM" for a two-hour ride while the Today card counted hours
// that had already gone by.
//
// Rules:
//   - the ride starts on the hour, no earlier than `fromHour` (today: the next hour)
//   - every hour it touches is daylight (daylightPenalty, the same rule as everywhere)
//   - it finishes at least `marginMin` before sunset (the latestSafeStart margin)
//   - each hour scores like everywhere else (scoreHour + the dusk penalty), and the
//     window's score weights each hour by the minutes ridden in it
//
// Times are the location's wall clock ("YYYY-MM-DDTHH:MM"), read by slicing so the
// browser's own time zone never enters into it.
import { scoreHour, hourInputs, daylightPenalty } from './scoring.js';

const clamp = s => Math.max(0, Math.min(100, s));
const hourOf = t => +t.slice(11, 13);
const hourF = t => +t.slice(11, 13) + +t.slice(14, 16) / 60;
const pad = n => String(n).padStart(2, '0');

// Wall-clock time `mins` after an on-the-hour time on the same day.
export function addMinutes(t, mins) {
  const total = hourOf(t) * 60 + +t.slice(14, 16) + Math.round(mins);
  return `${t.slice(0, 11)}${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

// Returns null when no daylight hour is left to start in. When the ride is longer
// than the daylight left, returns the best window that does fit, with fits: false
// and its (shorter) length in `mins`.
export function bestRideWindow(hourly, { date, sunrise, sunset, mins, fromHour = 0, marginMin = 15 } = {}) {
  if (!hourly?.time?.length || !date || !(mins > 0)) return null;
  const sr = sunrise ? hourOf(sunrise) : 6;
  const ssH = sunset ? hourOf(sunset) : 20;
  const latestFinish = (sunset ? hourF(sunset) : 20) - marginMin / 60;

  const day = [];
  hourly.time.forEach((t, i) => {
    if (!t.startsWith(date)) return;
    const h = hourOf(t);
    const dusk = daylightPenalty(h, sr, ssH);
    if (dusk === null) return;
    day.push({ i, h, t, s: clamp(100 + scoreHour(hourInputs(hourly, i)).delta + dusk) });
  });
  const firstStart = day.findIndex(d => d.h >= fromHour);
  if (firstStart < 0) return null;

  const search = (len, mustFinish) => {
    const n = Math.ceil(len / 60);
    let best = null;
    for (let k = firstStart; k + n <= day.length; k++) {
      if (day[k + n - 1].h - day[k].h !== n - 1) continue;          // contiguous hours
      if (mustFinish && day[k].h + len / 60 > latestFinish) continue;
      const hours = day.slice(k, k + n).map((d, j) => ({ ...d, m: Math.min(60, len - 60 * j) }));
      const score = hours.reduce((a, d) => a + d.s * d.m, 0) / len;
      if (!best || score > best.score + 1e-9) best = { hours, score };
    }
    return best;
  };

  let len = mins, fits = true, best = search(len, true);
  if (!best) {
    fits = false;
    const room = Math.floor((latestFinish - day[firstStart].h) * 60);
    len = Math.max(60, Math.min(mins, room));
    best = search(len, room >= 60) || search(60, false);
    if (!best) return null;
    len = Math.min(len, best.hours.length * 60);
  }
  const start = best.hours[0].t;
  return {
    fits, mins: len, score: Math.round(best.score),
    start, finish: addMinutes(start, len), startHour: best.hours[0].h,
    startIdx: best.hours[0].i, idx: best.hours.map(d => d.i), hours: best.hours,
  };
}
