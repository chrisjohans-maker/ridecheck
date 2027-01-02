// The /r/ page: the globe a rider texted from Insights. A short link, /r/<id>,
// reads the rides from RideCheck's server (netlify/functions/reach.mjs); a long
// one, /r/#…, carries them after the "#" (src/lib/sharelink.js).
import './miles.css';
import { decodeReach, reachIdFromPath } from './lib/sharelink.js';
import { distanceInContext, EARTH_MI } from './lib/context.js';
import { mountMiles } from './lib/milessheet.js';

const dark = window.matchMedia?.('(prefers-color-scheme: dark)');
const theme = () => document.body.classList.toggle('dark', !!dark?.matches);
theme();
dark?.addEventListener?.('change', theme);

function show(hash) {
  const root = document.getElementById('reach');
  const data = decodeReach(hash);
  if (!data) {
    root.innerHTML = '<p class="r-bad">This link looks incomplete. Ask for it to be sent again: the whole link, including everything after the #.</p>';
    return;
  }
  const { home, rides, scope, unit } = data;
  const total = rides.reduce((x, e) => x + e.distanceMi, 0);
  // The line the text said; worked out again only if the link didn't carry it.
  let trip = data.trip && (data.trip.kind === 'world' || data.trip.to) ? data.trip : distanceInContext(total, home);
  if (trip?.kind === 'world') trip = { kind: 'world', times: total / EARTH_MI };
  const allTime = scope === 'All time';
  document.getElementById('rTitle').textContent = allTime ? 'Miles ridden, mapped'
    : /^\d{4}$/.test(scope) ? 'A year of riding, mapped' : 'A month of riding, mapped';
  const sheet = mountMiles(root, {
    rides, home, trip, scopeLabel: scope || 'Rides', allTime, unit, perDay: true,   // the link carries a day's miles each
    loadGlobe: () => import('./lib/globe.js'), watchCta: true,
    reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  });
  if (!sheet) root.innerHTML = '<p class="r-bad">There are no rides in this link.</p>';
  return sheet;
}

const bad = msg => { document.getElementById('reach').innerHTML = `<p class="r-bad">${msg}</p>`; };
const id = reachIdFromPath(location.pathname);
let current = null;
if (id) {
  // The rides are on the server, not in the link: the footer's line about
  // the link carrying them would be wrong.
  document.getElementById('rHow')?.remove();
  document.getElementById('reach').innerHTML = '<p class="r-wait">Loading the rides…</p>';
  fetch('/.netlify/functions/reach?id=' + id)
    .then(async res => {
      if (res.status === 404 || res.status === 400) return bad('There are no rides behind this link. Ask for it to be sent again.');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const { f } = await res.json();
      current = show(f);
    })
    .catch(() => bad("Couldn't load the rides. Check your connection and reload the page."));
} else {
  current = show(location.hash);
  window.addEventListener('hashchange', () => { current?.destroy(); current = show(location.hash); });
}
