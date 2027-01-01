// The world outline (src/lib/land.js) as GeoJSON geometry for d3-geo, built
// once on first use. Loaded with the globe, never at startup.
import { geoArea } from 'd3-geo';
import { LAND, LAKES, BORDERS, STATES } from './land.js';

// "x,y x,y …" in tenths of a degree, first point absolute, then deltas → [[lon, lat], …]
export function decode(s) {
  const pts = [];
  let x = 0, y = 0;
  for (const pair of s.split(' ')) {
    const c = pair.indexOf(',');
    x += +pair.slice(0, c); y += +pair.slice(c + 1);
    pts.push([x / 10, y / 10]);
  }
  return pts;
}

// A closed ring as a polygon. d3-geo reads winding on the sphere (the
// smaller side is inside), so a ring wound the other way would fill the
// whole world but the island: flip any that covers more than half the globe.
function polygon(s) {
  const ring = decode(s);
  ring.push(ring[0]);
  const g = { type: 'Polygon', coordinates: [ring] };
  if (geoArea(g) > 2 * Math.PI) ring.reverse();
  return g;
}

let built = null;
export function landGeometry() {
  if (!built) {
    built = {
      land: { type: 'GeometryCollection', geometries: LAND.map(polygon) },
      lakes: { type: 'GeometryCollection', geometries: LAKES.map(polygon) },
      borders: { type: 'MultiLineString', coordinates: BORDERS.map(decode) },
      states: { type: 'MultiLineString', coordinates: STATES.map(decode) },
    };
  }
  return built;
}
