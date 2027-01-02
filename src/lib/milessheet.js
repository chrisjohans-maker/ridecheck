// "Your miles, mapped" — the body of the sheet in the app and of the /r/ page
// a rider texts: the total, the Insights line, the globe with its player, the
// highlighted city, how far to the next, and the cities reached. The globe
// (src/lib/globe.js) loads through `loadGlobe`, so it costs nothing until
// shown; if it can't load, the list still works.
//
//   const sheet = mountMiles(root, { rides, home, trip, scopeLabel, allTime, unit, loadGlobe, watchCta })
//   sheet.destroy()
import { milestones, contextLine } from './context.js';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function mountMiles(root, { rides, home, trip, scopeLabel, allTime, unit = 'mi', loadGlobe, watchCta = false, reduced = false }) {
  const m = milestones(rides, home, { pin: trip && trip.kind !== 'world' ? trip.to : null });
  if (!m) return null;
  const dist = mi => unit === 'km' ? `${Math.round(mi * 1.60934).toLocaleString()} km` : `${Math.round(mi).toLocaleString()} mi`;
  const years = new Set(m.reached.map(r => r.date.slice(0, 4)));
  const withYear = allTime && years.size > 1;
  const date = t => { const d = new Date(t); return `${MON[d.getMonth()]} ${d.getDate()}${withYear ? `, ${d.getFullYear()}` : ''}`; };
  const $ = sel => root.querySelector(sel);
  const cities = m.reached.filter(c => !c.world);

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
    $('.mm-cap').innerHTML = !sel ? ''
      : `<b>${esc(sel.name)}</b> · ${dist(sel.mi)} from ${esc(home.name)} · ${when ? `reached ${date(when.date)}` : `${dist(sel.mi - mi)} to go`}`;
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
