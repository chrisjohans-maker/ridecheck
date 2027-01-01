// The map in "Your miles, mapped": an outline of the world (src/lib/land.js,
// passed in so it can load lazily) with the shortest path over the globe from
// home to each city the miles have reached, as one SVG string. Pure.
//
// Flat projection centred on home (x = longitude × cos(mid-latitude), y =
// −latitude), framed on home, the cities and the next one, so a summer of
// Midwest rides shows the Great Lakes and a big year shows the world.
import { greatCircle } from './context.js';

// "x,y x,y …" in tenths of a degree, first point absolute, then deltas.
const decoded = new Map();
export function decode(s) {
  let pts = decoded.get(s);
  if (pts) return pts;
  pts = [];
  let x = 0, y = 0;
  for (const pair of s.split(' ')) {
    const c = pair.indexOf(',');
    x += +pair.slice(0, c); y += +pair.slice(c + 1);
    pts.push([x / 10, y / 10]);
  }
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [a, b] of pts) { if (a < x0) x0 = a; if (a > x1) x1 = a; if (b < y0) y0 = b; if (b > y1) y1 = b; }
  pts.box = [x0, x1, y0, y1];
  decoded.set(s, pts);
  return pts;
}

const wrap = d => ((d % 360) + 540) % 360 - 180;

// The path from home to a city in longitude relative to home, unwrapped so
// it never jumps across the map's edge.
function pathTo(home, c) {
  const n = Math.max(2, Math.min(64, Math.round((c.mi || 0) / 60)));
  let prev = 0;
  return greatCircle(home, c, n).map(p => {
    let x = wrap(p.lon - home.lon);
    while (x - prev > 180) x -= 360;
    while (x - prev < -180) x += 360;
    prev = x;
    return [x, p.lat];
  });
}

// The frame: every path, padded, no smaller than `minSpan` degrees across,
// and between `aspect[0]` and `aspect[1]` wide for each unit tall.
export function frame(home, cities, { minSpan = 9, aspect = [1.3, 1.9] } = {}) {
  const paths = cities.map(c => pathTo(home, c));
  let x0 = 0, x1 = 0, y0 = home.lat, y1 = home.lat;
  for (const p of paths) for (const [x, y] of p) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const kx = Math.max(0.3, Math.cos(((y0 + y1) / 2) * Math.PI / 180));
  let w = (x1 - x0) * kx, h = y1 - y0;
  const cx = ((x0 + x1) / 2) * kx, cy = -(y0 + y1) / 2;
  const pad = Math.max(0.14 * Math.max(w, h), 1.2);
  w = Math.max(w + 2 * pad, minSpan); h = Math.max(h + 2 * pad, minSpan / aspect[1]);
  if (w / h < aspect[0]) w = h * aspect[0];
  if (w / h > aspect[1]) h = w / aspect[1];
  w = Math.min(w, 360 * kx); h = Math.min(h, 170, w);
  return { x: cx - w / 2, y: cy - h / 2, w, h, kx, lon0: home.lon, paths };
}

const f2 = n => Math.round(n * 100) / 100;

// One path for a set of shapes, each drawn at whichever of its copies a
// longitude-turn apart fall in the frame (the map wraps), off-frame ones left out.
function shapesPath(shapes, v, closed) {
  let d = '';
  const vx1 = v.x + v.w, vy1 = v.y + v.h;
  for (const s of shapes) {
    const pts = decode(s), [lo0, lo1, la0, la1] = pts.box;
    if (-la0 < v.y || -la1 > vy1) continue;
    for (let k = -1; k <= 1; k++) {
      const off = k * 360 - v.lon0;
      if ((lo1 + off) * v.kx < v.x || (lo0 + off) * v.kx > vx1) continue;
      d += 'M' + pts.map(([lo, la]) => `${f2((lo + off) * v.kx)} ${f2(-la)}`).join('L') + (closed ? 'Z' : '');
    }
  }
  return d;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// `m` is milestones(); `selected` the city name to draw bold (default: the
// latest one reached, else the next). `pxWidth` is the width it's shown at,
// to size dots and labels.
export function milesMapSvg(m, land, { selected = null, pxWidth = 340 } = {}) {
  const home = m.home;
  const reached = m.reached.filter(c => !c.world);
  const next = m.next && !m.next.world ? m.next : null;
  const cities = [...reached, ...(next ? [next] : [])];
  const v = frame(home, cities);
  const sel = selected || reached[reached.length - 1]?.name || next?.name || null;
  const s = v.w / pxWidth;             // user units per screen pixel
  const P = ([x, y]) => [x * v.kx, -y];
  const line = path => 'M' + path.map(p => P(p).map(f2).join(' ')).join('L');
  const at = c => P(v.paths[cities.indexOf(c)].at(-1));

  const out = [];
  out.push(`<rect class="mm-water" x="${f2(v.x)}" y="${f2(v.y)}" width="${f2(v.w)}" height="${f2(v.h)}"/>`);
  out.push(`<path class="mm-land" d="${shapesPath(land.LAND, v, true)}"/>`);
  out.push(`<path class="mm-lake" d="${shapesPath(land.LAKES, v, true)}"/>`);
  out.push(`<path class="mm-state" d="${shapesPath(land.STATES, v, false)}"/>`);
  out.push(`<path class="mm-border" d="${shapesPath(land.BORDERS, v, false)}"/>`);
  cities.forEach((c, i) => {
    if (c.name === sel) return;
    out.push(`<path class="mm-line${c === next ? ' mm-next' : ''}" d="${line(v.paths[i])}"/>`);
  });
  const selCity = cities.find(c => c.name === sel);
  if (selCity) out.push(`<path class="mm-line mm-sel${selCity === next ? ' mm-next' : ''}" d="${line(v.paths[cities.indexOf(selCity)])}"/>`);
  for (const c of cities) {
    const [x, y] = at(c), on = c.name === sel;
    out.push(`<circle class="mm-dot${c === next ? ' mm-dot-next' : ''}${on ? ' mm-dot-sel' : ''}" cx="${f2(x)}" cy="${f2(y)}" r="${f2((on ? 4.2 : 3) * s)}"/>`);
  }
  const [hx, hy] = P([0, home.lat]);
  out.push(`<circle class="mm-home" cx="${f2(hx)}" cy="${f2(hy)}" r="${f2(5 * s)}"/>`);

  // Labels: home, the selected city, the latest and the next first, then the
  // rest farthest-first; each takes the first spot (right, left, above, below)
  // that overlaps no label already placed, or goes unlabelled.
  const fs = 10.5 * s, boxes = [[hx - 5 * s, hy - 5 * s, hx + 5 * s, hy + 5 * s]];
  const latest = reached[reached.length - 1];
  const order = [{ name: home.name, x: hx, y: hy, home: true },
    ...[selCity, latest, next, ...cities.slice().sort((a, b) => b.mi - a.mi)]
      .filter((c, i, a) => c && a.indexOf(c) === i)
      .map(c => { const [x, y] = at(c); return { name: c.name, x, y, strong: c.name === sel }; })];
  const inside = b => b[0] >= v.x && b[2] <= v.x + v.w && b[1] >= v.y && b[3] <= v.y + v.h;
  const sp = 2 * s;   // breathing room between labels
  const hits = b => boxes.some(o => b[0] < o[2] + sp && b[2] + sp > o[0] && b[1] < o[3] + sp && b[3] + sp > o[1]);
  for (const l of order) {
    const tw = l.name.length * fs * (l.strong || l.home ? 0.66 : 0.6), th = fs * 1.15, g = 6.5 * s;
    const spots = [
      { ax: l.x + g, ay: l.y + th * 0.35, a: 'start', b: [l.x + g, l.y - th / 2, l.x + g + tw, l.y + th / 2] },
      { ax: l.x - g, ay: l.y + th * 0.35, a: 'end', b: [l.x - g - tw, l.y - th / 2, l.x - g, l.y + th / 2] },
      { ax: l.x, ay: l.y - g, a: 'middle', b: [l.x - tw / 2, l.y - g - th, l.x + tw / 2, l.y - g] },
      { ax: l.x, ay: l.y + g + th * 0.8, a: 'middle', b: [l.x - tw / 2, l.y + g, l.x + tw / 2, l.y + g + th] },
    ];
    const spot = spots.find(p => inside(p.b) && !hits(p.b)) || (l.home || l.strong ? spots.find(p => inside(p.b)) : null);
    if (!spot) continue;
    boxes.push(spot.b);
    out.push(`<text class="mm-lbl${l.home ? ' mm-lbl-home' : l.strong ? ' mm-lbl-sel' : ''}" x="${f2(spot.ax)}" y="${f2(spot.ay)}" text-anchor="${spot.a}" font-size="${f2(fs)}" stroke-width="${f2(3 * s)}">${esc(l.name)}</text>`);
  }
  // Generous tap targets over each city, for picking one on the map.
  for (const c of cities) {
    const [x, y] = at(c);
    out.push(`<circle class="mm-hit" data-mm="${esc(c.name)}" cx="${f2(x)}" cy="${f2(y)}" r="${f2(12 * s)}"><title>${esc(c.name)}</title></circle>`);
  }
  const label = `Map: straight lines from ${home.name} to ${reached.length} cit${reached.length === 1 ? 'y' : 'ies'} your miles have reached${next ? `, and on to ${next.name}` : ''}`;
  return `<svg class="mm-svg" viewBox="${f2(v.x)} ${f2(v.y)} ${f2(v.w)} ${f2(v.h)}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet">${out.join('')}</svg>`;
}
