// Places the app has already looked up, and a second geocoder for when the
// first is down.

const num = v => typeof v === 'number' && Number.isFinite(v);
const norm = v => String(v ?? '').trim().toLowerCase();

// A place this device already has coordinates for (the last check, then the
// location history), matched on what was typed or the place's label. Reopening
// the app, refreshing, or tapping a saved place then needs no geocoder: the
// forecast is one request away instead of two, and a slow or blocked geocoder
// can't keep the rider on the search screen.
export function knownPlace(query, entries) {
  const q = norm(query);
  if (!q) return null;
  const hit = (entries || []).find(p => p && num(p.lat) && num(p.lon) &&
    [p.postal, p.label, p.city].some(v => v && norm(v) === q));
  if (!hit) return null;
  const label = hit.label || [hit.city, hit.state, hit.country].filter(Boolean).join(', ');
  return {
    lat: hit.lat, lon: hit.lon,
    city: hit.city || label.split(',')[0].trim(),
    state: hit.state || '', country: hit.country || '',
    label, postal: hit.postal || String(query).trim(),
  };
}

// Open-Meteo's geocoder (the same service as the forecast) → the app's place
// shape. Used when OpenStreetMap's Nominatim fails or finds nothing. It knows
// cities and US zip codes, not street-level or most non-US postal codes.
export function openMeteoGeocodeUrl(query, count = 1) {
  return `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(String(query).trim())}&count=${count}&language=en&format=json`;
}

export function fromOpenMeteo(data) {
  return (data?.results || [])
    .filter(r => num(r.latitude) && num(r.longitude) && r.name)
    .map(r => {
      const country = (r.country_code || '').toUpperCase();
      return {
        lat: r.latitude, lon: r.longitude,
        city: r.name, state: r.admin1 || '', country,
        countryName: r.country || '',
        label: [r.name, r.admin1, country].filter(Boolean).join(', '),
      };
    });
}
