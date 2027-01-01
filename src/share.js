// The /r/ page: the globe a rider texted from Insights. Everything comes from
// the link's "#" part (src/lib/sharelink.js); nothing is fetched but the page.
import './miles.css';
import { decodeReach } from './lib/sharelink.js';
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
    rides, home, trip, scopeLabel: scope || 'Rides', allTime, unit,
    loadGlobe: () => import('./lib/globe.js'), watchCta: true,
    reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  });
  if (!sheet) root.innerHTML = '<p class="r-bad">There are no rides in this link.</p>';
  return sheet;
}

let current = show(location.hash);
window.addEventListener('hashchange', () => { current?.destroy(); current = show(location.hash); });
