// The globe in "Your miles, mapped": an orthographic globe centred on home,
// with the rider's reach (everywhere within their miles in a straight line)
// as a glowing circle, lines to the cities passed, and a replay of the
// season. Canvas, drawn with d3-geo. Loaded only when the sheet opens.
//
//   const g = createGlobe(canvas, { home, stops, rides, onChange })
//   g.toggle()  play / pause        g.scrub(0..1)  a point in the season
//   g.select(name)  swing to a city  g.destroy()
// The camera follows the reach: close in on home while the miles are few,
// pulling back as the circle grows, so the first cities aren't a clump.
// Drag to spin, pinch (or trackpad pinch) to zoom, double-tap for home.
// onChange({ mi, t, frac, next, sel, playing, atEnd }) after every change.
import { geoOrthographic, geoPath, geoCircle, geoGraticule10, geoDistance, geoInterpolate } from 'd3-geo';
import { landGeometry } from './landgeo.js';
import { rideSeries, milesAtTime, timeAtMiles, replayPlan, replayAt } from './replay.js';
import { EARTH_MI } from './context.js';

const MI_PER_DEG = EARTH_MI / 360;
const TILT = 8;   // home sits a little above the middle (at the whole-globe view)
export const ZMAX = 7;   // closest zoom: about 800 mi across; the land outline is 1:110m
const FRAME = 1.25;      // room round what's framed, as a share of its reach
const PAD = 18;          // px kept clear at the canvas edge

// The zoom (1 = the whole globe in view) at which everything within `ext`
// degrees of the view's centre fits a w × h canvas whose globe radius is r px.
export function fitZoom(ext, w, h, r, zmax = ZMAX) {
  const s = Math.sin(Math.min(90, Math.max(0.05, ext)) * Math.PI / 180);
  return Math.max(1, Math.min(zmax, (Math.min(w, h) / 2 - PAD) / (r * s)));
}
// What the camera frames at `mi` miles, in degrees from home: the reach and
// the next city it's heading for.
export function followExtent(mi, cities) {
  const next = cities.find(c => !c.world && c.mi > mi + 1e-9);
  return Math.max(mi, next ? next.mi : 0) / MI_PER_DEG * FRAME;
}
const rad = Math.PI / 180;

const PAL = {
  dark: { glow: 'rgba(82,183,136,0.16)', ocean0: '#1b2a3a', ocean1: '#0a1119', grat: 'rgba(255,255,255,0.05)', land: '#2a303b', landLit: '#2f5a47', coast: 'rgba(255,255,255,0.16)', border: 'rgba(255,255,255,0.14)', state: 'rgba(255,255,255,0.06)', lake: '#122030', cap: 'rgba(82,183,136,0.10)', edge: '#6fd3a2', arc: 'rgba(111,211,162,0.45)', arcSel: '#8ef0bd', dot: '#6fd3a2', dotFar: 'rgba(255,255,255,0.28)', home: '#ffffff', text: '#f0eff8', muted: '#a09fb5', halo: 'rgba(10,17,25,0.85)' },
  light: { glow: 'rgba(45,106,79,0.10)', ocean0: '#e6eff8', ocean1: '#bfd3e6', grat: 'rgba(0,0,0,0.05)', land: '#f3f0e7', landLit: '#cfe8d8', coast: 'rgba(0,0,0,0.22)', border: 'rgba(0,0,0,0.2)', state: 'rgba(0,0,0,0.08)', lake: '#d5e3f0', cap: 'rgba(45,106,79,0.07)', edge: '#2D6A4F', arc: 'rgba(45,106,79,0.45)', arcSel: '#1f5a40', dot: '#2D6A4F', dotFar: 'rgba(0,0,0,0.25)', home: '#111310', text: '#111310', muted: '#6B7068', halo: 'rgba(255,255,255,0.9)' },
};

// The point `dist` degrees from `p` on initial bearing `brng` (degrees).
function destination(p, brng, dist) {
  const φ1 = p.lat * rad, λ1 = p.lon * rad, θ = brng * rad, δ = dist * rad;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: φ2 / rad, lon: ((λ2 / rad + 540) % 360) - 180 };
}
function bearing(a, b) {
  const φ1 = a.lat * rad, φ2 = b.lat * rad, Δλ = (b.lon - a.lon) * rad;
  return Math.atan2(Math.sin(Δλ) * Math.cos(φ2), Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ)) / rad;
}

export function createGlobe(canvas, { home, stops, rides, onChange = () => {}, reduced = false }) {
  const ctx = canvas.getContext('2d');
  const geo = landGeometry();
  const series = rideSeries(rides);
  const total = series ? series.total : 0;
  const cities = stops.filter(c => !c.world && Number.isFinite(c.lat));
  const H_LL = [home.lon, home.lat];
  const proj = geoOrthographic().clipAngle(90).precision(0.4);
  const path = geoPath(proj, ctx);
  const SPHERE = { type: 'Sphere' }, GRAT = geoGraticule10();
  const far = cities.length ? cities[cities.length - 1] : null;
  const farBearing = far ? bearing(home, far) : 90;

  let W = 0, H = 0, R = 0;
  let mi = total, selected = null, playing = null, follow = true, target = null, raf = 0, last = 0;
  let z = 1, zTarget = null;   // zoom, and the zoom it's easing to
  let scrubT = null;   // the calendar point the scrubber is on, while it's the one in charge
  const pops = [];
  const radius = m => Math.min(m / MI_PER_DEG, 180);
  // Follows the reach: centred on home until the circle nears the edge of
  // the visible half, then turning away from home so the last uncovered
  // patch, round the far side, stays in view; once the circle closes over
  // the whole world, back home.
  // Zoomed in, the camera frames the reach and the next city; the tilt
  // shrinks with the zoom so home stays near the middle.
  function view(m) {
    const r = radius(m), θ = r >= 179.5 ? 0 : Math.min(180, Math.max(0, (r - 65) * 180 / 115));
    const c = θ > 0 ? destination(home, farBearing, θ) : home;
    const zz = θ > 0 ? 1 : fitZoom(followExtent(m, cities), W, H, R);
    return { rot: [-c.lon, -c.lat + TILT * (1 - θ / 180) / zz, 0], z: zz };
  }
  let rot = [0, 0, 0];

  function size() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    W = canvas.clientWidth; H = canvas.clientHeight; R = Math.max(40, Math.min(W, H) / 2 - 14);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    proj.translate([W / 2, H / 2]).clipExtent([[-2, -2], [W + 2, H + 2]]);
  }
  const visible = ll => geoDistance(ll, [-rot[0], -rot[1]]) < Math.PI / 2 - 0.02;
  const nextCity = () => cities.find(c => c.mi > mi + 1e-9) || null;
  const selCity = () => {
    const n = nextCity();
    const s = selected && cities.find(c => c.name === selected && (c.mi <= mi + 1e-9 || c === n));
    return s || [...cities].reverse().find(c => c.mi <= mi + 1e-9) || n;
  };

  function draw(now) {
    const P = PAL[document.body.classList.contains('dark') ? 'dark' : 'light'];
    const RZ = R * z;
    proj.rotate(rot).scale(RZ);
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
    const cx = W / 2, cy = H / 2;
    let g = ctx.createRadialGradient(cx, cy, RZ * 0.92, cx, cy, RZ * 1.14);
    g.addColorStop(0, P.glow); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, RZ * 1.14, 0, 2 * Math.PI); ctx.fill();
    g = ctx.createRadialGradient(cx - RZ * 0.35, cy - RZ * 0.4, RZ * 0.05, cx, cy, RZ * 1.02);
    g.addColorStop(0, P.ocean0); g.addColorStop(1, P.ocean1);
    ctx.beginPath(); path(SPHERE); ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); path(GRAT); ctx.strokeStyle = P.grat; ctx.lineWidth = 0.6; ctx.stroke();
    ctx.beginPath(); path(geo.land); ctx.fillStyle = P.land; ctx.fill();

    // The reach: land inside it lit, the circle's edge glowing.
    const r = radius(mi);
    const full = r >= 179.5;
    const cap = r > 0.05 && !full ? geoCircle().center(H_LL).radius(r).precision(0.8)() : null;
    if (cap || full) {
      ctx.save();
      ctx.beginPath(); path(full ? SPHERE : cap); ctx.clip();
      ctx.beginPath(); path(geo.land); ctx.fillStyle = P.landLit; ctx.fill();
      ctx.beginPath(); path(full ? SPHERE : cap); ctx.fillStyle = P.cap; ctx.fill();
      ctx.restore();
    }
    ctx.beginPath(); path(geo.land); ctx.strokeStyle = P.coast; ctx.lineWidth = 0.6; ctx.stroke();
    ctx.beginPath(); path(geo.lakes); ctx.fillStyle = P.lake; ctx.fill();
    ctx.beginPath(); path(geo.states); ctx.strokeStyle = P.state; ctx.lineWidth = 0.5; ctx.stroke();
    ctx.beginPath(); path(geo.borders); ctx.strokeStyle = P.border; ctx.lineWidth = 0.6; ctx.stroke();
    if (cap) {
      ctx.save(); ctx.shadowColor = P.edge; ctx.shadowBlur = 12;
      ctx.beginPath(); path({ type: 'LineString', coordinates: cap.coordinates[0] });
      ctx.strokeStyle = P.edge; ctx.lineWidth = 1.8; ctx.stroke(); ctx.restore();
    }

    const next = nextCity(), sel = selCity();
    const arc = c => ({ type: 'LineString', coordinates: [H_LL, [c.lon, c.lat]] });
    ctx.lineCap = 'round';
    for (const c of cities) {
      if (c.mi > mi + 1e-9 || c === sel) continue;
      ctx.beginPath(); path(arc(c)); ctx.strokeStyle = P.arc; ctx.lineWidth = 1.1; ctx.stroke();
    }
    if (next) {
      ctx.save(); ctx.setLineDash([4, 4]);
      ctx.beginPath(); path(arc(next)); ctx.strokeStyle = P.muted; ctx.lineWidth = sel === next ? 2 : 1.3; ctx.stroke();
      ctx.restore();
    }
    if (sel && sel !== next) { ctx.beginPath(); path(arc(sel)); ctx.strokeStyle = P.arcSel; ctx.lineWidth = 2.6; ctx.stroke(); }
    // Cities: lit once reached, faint while still ahead.
    for (const c of cities) {
      const ll = [c.lon, c.lat];
      if (!visible(ll)) continue;
      const [x, y] = proj(ll), on = c.mi <= mi + 1e-9;
      ctx.beginPath(); ctx.arc(x, y, c === sel ? 4.4 : on ? 3.2 : 2.2, 0, 2 * Math.PI);
      if (on) { ctx.fillStyle = P.dot; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = P.halo; ctx.stroke(); }
      else if (c === next) { ctx.fillStyle = P.halo; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = P.muted; ctx.stroke(); }
      else { ctx.fillStyle = P.dotFar; ctx.fill(); }
    }
    // A ring pops out of each city as the edge passes it.
    for (let i = pops.length - 1; i >= 0; i--) {
      const p = pops[i], k = (now - p.at) / 900;
      if (k >= 1) { pops.splice(i, 1); continue; }
      const ll = [p.c.lon, p.c.lat];
      if (!visible(ll)) continue;
      const [x, y] = proj(ll);
      ctx.beginPath(); ctx.arc(x, y, 4 + 18 * k, 0, 2 * Math.PI);
      ctx.globalAlpha = 1 - k; ctx.strokeStyle = P.edge; ctx.lineWidth = 2; ctx.stroke(); ctx.globalAlpha = 1;
    }
    if (visible(H_LL)) {
      const [hx, hy] = proj(H_LL);
      ctx.beginPath(); ctx.arc(hx, hy, 5, 0, 2 * Math.PI); ctx.fillStyle = P.home; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = P.halo; ctx.stroke();
    }

    // Labels: home, the highlighted city, the next one, whatever was just
    // passed; each takes the first free spot, or goes unlabelled.
    const boxes = [];
    const label = (txt, ll, strong, color) => {
      if (!visible(ll)) return;
      const [x, y] = proj(ll);
      ctx.font = `${strong ? 600 : 500} ${strong ? 12 : 11}px "DM Sans", system-ui, sans-serif`;
      const w = ctx.measureText(txt).width, h = 13;
      for (const [tx, ty, al] of [[x + 8, y + 4, 'left'], [x - 8, y + 4, 'right'], [x - w / 2, y - 9, 'left'], [x - w / 2, y + 17, 'left']]) {
        const bx = al === 'right' ? tx - w : tx, b = [bx - 2, ty - h + 2, bx + w + 2, ty + 3];
        if (b[0] < 4 || b[2] > W - 4 || b[1] < 4 || b[3] > H - 4) continue;
        if (boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) continue;
        boxes.push(b);
        ctx.textAlign = al; ctx.lineJoin = 'round'; ctx.lineWidth = 3.5; ctx.strokeStyle = P.halo;
        ctx.strokeText(txt, tx, ty); ctx.fillStyle = color; ctx.fillText(txt, tx, ty);
        return;
      }
    };
    label(home.name, H_LL, true, P.text);
    if (sel) label(sel.name, [sel.lon, sel.lat], true, P.text);
    if (next && next !== sel) label(next.name, [next.lon, next.lat], false, P.muted);
    for (const p of pops) if (p.c !== sel) label(p.c.name, [p.c.lon, p.c.lat], false, P.text);
    // Zoomed in there's room: name the other cities reached, where they fit.
    if (z >= 1.5) for (const c of [...cities].reverse()) if (c.mi <= mi + 1e-9 && c !== sel) label(c.name, [c.lon, c.lat], false, P.muted);
  }

  function notify() {
    const t = !series ? Date.now() : scrubT ?? timeAtMiles(series, mi);
    const sel = selCity();
    onChange({
      mi, t, frac: series && series.t1 > series.t0 ? (t - series.t0) / (series.t1 - series.t0) : 1,
      next: stops.find(c => c.mi > mi + 1e-9) || null, sel, playing: !!playing, atEnd: mi >= total - 1e-6,
    });
  }

  // One animation loop: the replay, the rotation easing to its target, pops.
  function frame(now) {
    raf = 0;
    const dt = last ? now - last : 16;
    last = now;
    if (playing) {
      const at = replayAt(playing.plan, (now - playing.start) / 1000);
      for (const c of cities) if (c.mi > mi + 1e-9 && c.mi <= at.mi + 1e-9) pops.push({ c, at: now });
      mi = at.mi;
      if (at.done) { mi = total; playing = null; }
      notify();
    }
    if (follow) { const v = view(mi); target = v.rot; zTarget = v.z; }
    let moving = false;
    if (zTarget != null) {   // eased in log space, so zooming in and out feel alike
      const k = 1 - Math.exp(-dt / 160), dz = Math.log(zTarget / z);
      if (Math.abs(dz * (1 - k)) < 0.002) { z = zTarget; if (!follow) zTarget = null; }
      else { z *= Math.exp(dz * k); moving = true; }
    }
    if (target) {
      const k = 1 - Math.exp(-dt / 110);
      const dl = ((target[0] - rot[0]) % 360 + 540) % 360 - 180, dp = target[1] - rot[1];
      if (Math.abs(dl * (1 - k)) < 0.05 && Math.abs(dp * (1 - k)) < 0.05) {   // close enough: land on it
        rot = target.slice();
        if (!follow) target = null;
      } else {
        rot = [rot[0] + dl * k, rot[1] + dp * k, 0];
        moving = true;
      }
    }
    draw(now);
    if (playing || pops.length || moving) kick(); else last = 0;
  }
  const kick = () => { if (!raf) raf = requestAnimationFrame(frame); };

  function play() {
    if (!series) return;
    selected = null; follow = true; scrubT = null;
    if (reduced) { mi = total; notify(); kick(); return; }
    if (mi >= total - 1e-6) mi = 0;
    playing = { plan: replayPlan(series, stops, { fromMi: mi }), start: performance.now() };
    notify(); kick();
  }
  function pause() { if (playing) { playing = null; notify(); kick(); } }
  function scrub(frac) {
    if (!series) return;
    playing = null; selected = null; follow = true;
    scrubT = series.t0 + Math.max(0, Math.min(1, frac)) * (series.t1 - series.t0);
    mi = milesAtTime(series, scrubT);
    notify(); kick();
  }
  // Swing to a city: home and the city both in view, as close as fits.
  function select(name) {
    const c = cities.find(x => x.name === name);
    if (!c) return;
    if (playing) playing = null;
    selected = name; follow = false;
    const ll = [c.lon, c.lat], mid = geoInterpolate(H_LL, ll)(0.4);
    zTarget = fitZoom(geoDistance(H_LL, ll) / rad * 0.6 * FRAME + 0.6, W, H, R);
    target = [-mid[0], -mid[1] + TILT / zTarget, 0];
    if (reduced) { rot = target.slice(); z = zTarget; }
    notify(); kick();
  }
  function recentre() { follow = true; if (reduced) ({ rot, z } = view(mi)); kick(); }
  // Zoom to `zz`. With `at` ([lon, lat] and the canvas point it should stay
  // under), the globe turns so that place stays put: under the fingers, or the
  // pointer, instead of sliding toward the middle.
  const zoomTo = (zz, at) => {
    follow = false; target = null; zTarget = null; z = Math.max(1, Math.min(ZMAX, zz));
    if (at) for (let i = 0; i < 3; i++) {
      const p = proj.rotate(rot).scale(R * z)(at.ll), k = 180 / (Math.PI * R * z);
      if (!p) break;
      rot = [rot[0] + (at.x - p[0]) * k, Math.max(-85, Math.min(85, rot[1] - (at.y - p[1]) * k)), 0];
    }
    kick();
  };
  // The place under a canvas point, or null off the globe's edge.
  const placeAt = (x, y) => {
    const ll = proj.rotate(rot).scale(R * z).invert([x, y]);
    return ll && Number.isFinite(ll[0]) && Number.isFinite(ll[1]) && visible(ll) ? ll : null;
  };
  const local = (cx, cy) => { const b = canvas.getBoundingClientRect(); return [cx - b.left, cy - b.top]; };
  const anchorAt = (cx, cy, ll) => { const [x, y] = local(cx, cy); return ll ? { ll, x, y } : null; };

  // Drag to spin; pinch to zoom; tap a city to pick it; double-tap to come back home.
  let drag = null, lastTap = 0, pinch = null;
  const pts = new Map();   // pointers down: id → { x, y }
  const spread = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  const midpoint = () => { const [a, b] = [...pts.values()]; return [(a.x + b.x) / 2, (a.y + b.y) / 2]; };
  const grab = (x, y, moved) => ({ x, y, r: rot.slice(), moved });
  const down = e => {
    try { canvas.setPointerCapture(e.pointerId); } catch { /* not every pointer can be captured */ }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {   // a pinch holds on to the place between the fingers
      const [mx, my] = midpoint();
      pinch = { d: spread(), z, ll: placeAt(...local(mx, my)) }; drag = null; lastTap = 0; zoomTo(z);
    }
    else if (pts.size === 1) drag = grab(e.clientX, e.clientY, false);
  };
  const move = e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) { if (pts.size >= 2) zoomTo(pinch.z * spread() / pinch.d, anchorAt(...midpoint(), pinch.ll)); return; }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    drag.moved = true; follow = false; target = null; zTarget = null;
    const k = 180 / (Math.PI * R * z);   // the land follows the finger at any zoom
    rot = [drag.r[0] + dx * k, Math.max(-85, Math.min(85, drag.r[1] - dy * k)), 0];
    kick();
  };
  const up = e => {
    pts.delete(e.pointerId);
    if (pinch) {   // a pinch is never a tap; the finger left keeps spinning
      if (pts.size < 2) pinch = null;
      const [p] = pts.values();
      drag = !pinch && p ? grab(p.x, p.y, true) : null;
      return;
    }
    const d = drag; drag = null;
    if (!d || d.moved) return;
    const now = performance.now();
    if (now - lastTap < 320) { lastTap = 0; recentre(); return; }
    lastTap = now;
    const box = canvas.getBoundingClientRect(), px = e.clientX - box.left, py = e.clientY - box.top;
    const next = nextCity();
    let best = null, bd = 22;
    for (const c of cities) {
      if (c.mi > mi + 1e-9 && c !== next) continue;
      const ll = [c.lon, c.lat];
      if (!visible(ll)) continue;
      const [x, y] = proj(ll), dd = Math.hypot(x - px, y - py);
      if (dd < bd) { bd = dd; best = c; }
    }
    if (best) select(best.name);
  };
  const cancel = e => { pts.delete(e.pointerId); pinch = null; drag = null; };
  // A trackpad pinch: ctrl + wheel in Chrome and Firefox, gesture events in
  // Safari (which, on a phone, also fire beside the pointers: those win).
  const wheel = e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomTo(z * Math.exp(-e.deltaY * 0.01), anchorAt(e.clientX, e.clientY, placeAt(...local(e.clientX, e.clientY))));
  };
  let gz = 1, gll = null;
  const gStart = e => { if (pts.size) return; e.preventDefault(); gz = z; gll = placeAt(...local(e.clientX, e.clientY)); };
  const gChange = e => { if (pts.size) return; e.preventDefault(); zoomTo(gz * e.scale, anchorAt(e.clientX, e.clientY, gll)); };
  const onResize = () => { size(); kick(); };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', cancel);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('gesturestart', gStart);
  canvas.addEventListener('gesturechange', gChange);
  window.addEventListener('resize', onResize);

  size();
  ({ rot, z } = view(mi));
  draw(performance.now());
  notify();
  // A canvas only uses a web font once it has loaded; redraw the labels then.
  Promise.all(['600 12px "DM Sans"', '500 11px "DM Sans"'].map(f => document.fonts?.load?.(f))).then(() => kick(), () => {});

  return {
    toggle: () => (playing ? pause() : play()),
    play, pause, scrub, select, recentre,
    destroy() {
      playing = null; if (raf) cancelAnimationFrame(raf); raf = 0;
      canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', cancel);
      canvas.removeEventListener('wheel', wheel); canvas.removeEventListener('gesturestart', gStart); canvas.removeEventListener('gesturechange', gChange);
      window.removeEventListener('resize', onResize);
    },
  };
}
