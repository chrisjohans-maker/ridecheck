// "Your miles, mapped" — the body of the sheet in the app and of the /r/ page
// a rider texts: the total, the Insights line, the globe with its player, the
// highlighted city, how far to the next, and the cities reached. The globe
// (src/lib/globe.js) loads through `loadGlobe`, so it costs nothing until
// shown; if it can't load, the list still works.
//
//   const sheet = mountMiles(root, { rides, home, trip, scopeLabel, allTime, unit, tempUnit, perDay, loadGlobe, watchCta })
//   sheet.destroy()
// `perDay`: the rides are a day's miles each (a texted link), not log entries.
import { milestones, contextLine } from './context.js';
import { toDisplay } from './units.js';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const FEEL = { great: '\u{1F604} Great', good: '\u{1F44D} Good', tough: '\u{1F624} Tough', bad: '\u{1F61E} Bad' };
export const ordinal = n => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const duration = m => (m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)}h${Math.round(m % 60) ? ` ${Math.round(m % 60)}m` : ''}`);

// The ride that took the total past each city: city name → { e, n }, the
// log entry and which ride of the slice it was (1 = the first). Same order
// as milestones(), so it's the ride whose date the city's row shows.
export function crossingRides(rides, reached) {
  const sorted = (rides || []).filter(e => e && typeof e.date === 'string' && e.distanceMi > 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const cities = reached.filter(c => !c.world), out = new Map();
  let run = 0, i = 0;
  sorted.forEach((e, k) => {
    run += e.distanceMi;
    while (i < cities.length && cities[i].mi <= run) out.set(cities[i++].name, { e, n: k + 1 });
  });
  return out;
}

// "🏁 Your 98th ride of 2026 got you there: Sep 12 · 32 mi · 2h 15m · 🌤️ 61°F · 😄 Great".
// A texted link only has each day's miles: "Day 98 on the bike in 2026 …: Sep 12 · 32 mi
// that day". A rebuilt log entry's time and feel were never reported: date and miles only.
export function rideLine({ e, n }, { scopeLabel, allTime, perDay, date, dist, tempUnit = 'F' }) {
  const scoped = !allTime && /^(?:[A-Z][a-z]{2} )?\d{4}$/.test(scopeLabel || '');
  const who = perDay ? `Day ${n} on the bike${scoped ? ` in ${scopeLabel}` : ''}` : `Your ${ordinal(n)} ride${scoped ? ` of ${scopeLabel}` : ''}`;
  const bits = [date(e.date), dist(e.distanceMi) + (perDay ? ' that day' : '')];
  if (!perDay && e.source !== 'reconstructed') {
    if (e.durationMins > 0) bits.push(duration(e.durationMins));
    if (typeof e.tempF === 'number' && isFinite(e.tempF)) bits.push(`${e.weatherIcon ? `${e.weatherIcon} ` : ''}${toDisplay(e.tempF, tempUnit)}\u00b0${tempUnit}`);
    if (FEEL[e.feel]) bits.push(FEEL[e.feel]);
  }
  return `\u{1F3C1} ${who} got you there: ${bits.join(' \u00b7 ')}`;
}

export function mountMiles(root, { rides, home, trip, scopeLabel, allTime, unit = 'mi', tempUnit = 'F', perDay = false, loadGlobe, watchCta = false, reduced = false }) {
  const m = milestones(rides, home, { pin: trip && trip.kind !== 'world' ? trip.to : null });
  if (!m) return null;
  const dist = mi => unit === 'km' ? `${Math.round(mi * 1.60934).toLocaleString()} km` : `${Math.round(mi).toLocaleString()} mi`;
  const years = new Set(m.reached.map(r => r.date.slice(0, 4)));
  const withYear = allTime && years.size > 1;
  // A date-only string ("2026-06-14", an imported ride) is that day, not UTC
  // midnight, which is still the day before west of Greenwich.
  const date = t => { const d = new Date(typeof t === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t}T12:00` : t); return `${MON[d.getMonth()]} ${d.getDate()}${withYear ? `, ${d.getFullYear()}` : ''}`; };
  const $ = sel => root.querySelector(sel);
  const cities = m.reached.filter(c => !c.world);
  const crossing = crossingRides(rides, m.reached);
  const rideOf = c => { const x = crossing.get(c.name); return x ? rideLine(x, { scopeLabel, allTime, perDay, date, dist, tempUnit }) : ''; };

  const row = c => c.world
    ? `<div class="mm-row mm-row-world" data-mi="${c.mi}"><span class="mm-date">${date(c.date)}</span><span class="mm-name">\u{1F30D} ${esc(c.name)}</span><span class="mm-mi">${dist(c.mi)}</span></div>`
    : `<button type="button" class="mm-row" data-mm="${esc(c.name)}" data-mi="${c.mi}"><span class="mm-date">${date(c.date)}</span><span class="mm-name">${esc(c.name)}</span><span class="mm-mi">${dist(c.mi)}</span></button>`;
  root.innerHTML = `
    <div class="mm-head"><b>${dist(m.total)}</b> · ${esc(scopeLabel)}<div class="mm-head-line">${esc(contextLine(trip))}</div></div>
    <div class="mm-stick">
      <div class="mm-globe">
        <canvas class="mm-canvas" role="img" aria-label="${esc(`Globe: everywhere within ${dist(m.total)} of ${home.name} in a straight line, with the ${cities.length} cities these miles reached`)}"></canvas>
        <div class="mm-map-msg">Loading the globe…</div>
        ${watchCta ? '<button type="button" class="mm-watch" hidden>▶ Watch the season</button>' : ''}
        <div class="mm-hint" hidden>Drag to spin · pinch to zoom · double-tap for home</div>
      </div>
      <div class="mm-player" hidden>
        <button type="button" class="mm-play" aria-label="Play the season">▶</button>
        <div class="mm-ctr"><b class="mm-ctr-date"></b><span class="mm-ctr-mi"></span></div>
        <input type="range" class="mm-scrub" min="0" max="1000" value="1000" aria-label="Move through the rides">
      </div>
      <div class="mm-cap" aria-live="polite"></div>
    </div>
    <button type="button" class="mm-next" hidden>
      <span class="mm-next-top"><span><span class="mm-next-k">Next</span> <span class="mm-next-name"></span></span><b class="mm-next-go"></b></span>
      <span class="mm-next-bar"><span></span></span>
    </button>
    ${m.reached.length ? `<div class="mm-grp">Reached</div>${m.reached.map(row).reverse().join('')}` : ''}
    <p class="mm-foot">The green circle is everywhere within ${dist(m.total)} of ${esc(home.name)} in a straight line. The roads ridden are longer.</p>`;

  // Everything that follows the globe: date and running total, scrubber,
  // play/pause, the highlighted city, how far to the next, and which cities
  // are reached so far in the replay.
  function update({ mi, t, frac, next, sel, playing, atEnd }) {
    $('.mm-ctr-date').textContent = date(t);
    $('.mm-ctr-mi').textContent = dist(mi);
    const scrub = $('.mm-scrub');
    scrub.value = String(Math.round(frac * 1000));
    scrub.style.setProperty('--p', `${(frac * 100).toFixed(1)}%`);
    scrub.setAttribute('aria-valuetext', `${date(t)}, ${dist(mi)}`);
    const play = $('.mm-play');
    play.textContent = playing ? '❚❚' : atEnd ? '↻' : '▶';
    play.setAttribute('aria-label', playing ? 'Pause' : atEnd ? 'Replay the season' : 'Play the season');
    const nx = $('.mm-next');
    nx.hidden = !next;
    if (next) {
      const prev = m.stops.filter(c => c.mi <= mi + 1e-9).pop();
      const from = prev ? prev.mi : 0;
      $('.mm-next-name').textContent = `${next.world ? '\u{1F30D} ' : ''}${next.name}`;
      $('.mm-next-go').textContent = `${dist(next.mi - mi)} to go`;
      $('.mm-next-bar > span').style.width = `${Math.max(0, Math.min(100, ((mi - from) / (next.mi - from)) * 100)).toFixed(1)}%`;
      if (next.world) delete nx.dataset.mm; else nx.dataset.mm = next.name;
      nx.classList.toggle('mm-next-world', !!next.world);
    }
    const when = sel && m.reached.find(c => c.name === sel.name && c.mi <= mi + 1e-9);
    // A city reached: how far it is, and the ride that got there. One ahead: how far to go.
    const ride = when ? rideOf(sel) : '';
    $('.mm-cap').innerHTML = !sel ? ''
      : `<b>${esc(sel.name)}</b> · ${dist(sel.mi)} from ${esc(home.name)}${when ? (ride ? '' : ` · reached ${date(when.date)}`) : ` · ${dist(sel.mi - mi)} to go`}`
        + (ride ? `<span class="mm-ride">${esc(ride)}</span>` : '');
    root.querySelectorAll('.mm-row').forEach(r => {
      r.classList.toggle('ahead', +r.dataset.mi > mi + 1e-9);
      r.classList.toggle('on', !!sel && r.dataset.mm === sel.name);
    });
    nx.classList.toggle('on', !!sel && !!next && sel.name === next.name);
  }

  // Until the globe is up (or if it can't load): the end of the season.
  const lastRide = rides.map(r => r.date).filter(Boolean).sort().pop();
  update({ mi: m.total, t: lastRide ? new Date(lastRide).getTime() : Date.now(), frac: 1, next: m.next,
    sel: cities[cities.length - 1] || (m.next && !m.next.world ? m.next : null), playing: false, atEnd: true });

  let globe = null, gone = false;
  const ac = new AbortController();
  root.addEventListener('click', e => {
    if (!globe) return;
    if (e.target.closest('.mm-play')) { globe.toggle(); return; }
    if (e.target.closest('.mm-watch')) { e.target.closest('.mm-watch').hidden = true; globe.play(); return; }
    const t = e.target.closest('[data-mm]');
    if (t) globe.select(t.dataset.mm);   // the globe stays in view above the list
  }, { signal: ac.signal });
  root.addEventListener('input', e => { if (e.target.matches('.mm-scrub')) globe?.scrub(+e.target.value / 1000); }, { signal: ac.signal });

  loadGlobe().then(mod => {
    if (gone) return;
    $('.mm-map-msg')?.remove();
    $('.mm-hint').hidden = false;
    $('.mm-player').hidden = false;
    const watch = $('.mm-watch');
    if (watch) watch.hidden = false;
    globe = mod.createGlobe($('.mm-canvas'), {
      home, stops: m.stops, rides, reduced,
      onChange: s => { if (s.playing && watch) watch.hidden = true; update(s); },
    });
  }).catch(() => {
    const el = $('.mm-map-msg');
    if (el && !gone) el.textContent = 'The globe needs a connection the first time it opens.';
  });

  return {
    m,
    destroy() { gone = true; ac.abort(); globe?.destroy(); globe = null; },
  };
}
