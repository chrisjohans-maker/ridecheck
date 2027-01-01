// Overlay one Open-Meteo series onto another by matching time strings.
//
// Used for US locations: the base forecast is Open-Meteo best_match (HRRR/GFS),
// and from TOMORROW on its temperature, feels-like and humidity are replaced
// with NOAA's National Blend of Models (Open-Meteo `ncep_nbm_conus`).
//
// Why those fields and that cut-off (verified 2027-01-01 against ASOS
// observations at MDW/ORD/MKE, winter 2026-11-15..12-31 + summer 2026-07/08,
// scoring each hour through scoreHour and comparing the band):
//   - NBM temp/RH for day+1..+5 got the band right more often (e.g. winter
//     day+3 65.9% → 69.3%); for "today" it was a wash, and best_match had the
//     lower temperature error in the first day — so today stays best_match.
//   - NBM's weather code cost ~6 pts in summer (calls rain on dry hours), and
//     its wind/gusts didn't move the band — so those stay best_match.
// (This replaced an NWS hourly overlay that had silently matched 0 hours since
// Aug 2026: NWS keys were "T05:00:00", Open-Meteo's are "T05:00". NWS's own
// temperatures track NBM within ~1°F, without NWS's text-to-code mapping.)
//
// Keeps base's time axis, so every array stays index-aligned with base.time.
// Only overwrites where `over` has a non-null value for the same time, at or
// after `from` (ISO strings compare correctly as text).
export function overlayByTime(base, over, fields, from = '') {
  if (!base?.time?.length || !over?.time?.length) return base;
  const at = new Map(over.time.map((t, j) => [t, j]));
  const out = { ...base };
  for (const k of fields) if (Array.isArray(base[k])) out[k] = base[k].slice();
  base.time.forEach((t, i) => {
    if (t < from) return;
    const j = at.get(t);
    if (j == null) return;
    for (const k of fields) {
      const v = over[k]?.[j];
      if (v != null && Array.isArray(out[k])) out[k][i] = v;
    }
  });
  return out;
}

export const NBM_HOURLY = ['temperature_2m', 'apparent_temperature', 'relative_humidity_2m'];
export const NBM_DAILY = ['temperature_2m_max', 'temperature_2m_min', 'apparent_temperature_max', 'apparent_temperature_min'];

// Apply NBM from tomorrow on. `today` = the location's date, "YYYY-MM-DD".
export function withNBM(weather, nbm, today) {
  if (!weather || !nbm || !today) return weather;
  const tomorrow = weather.daily?.time?.find(d => d > today);
  if (!tomorrow) return weather;
  return {
    ...weather,
    hourly: overlayByTime(weather.hourly, nbm.hourly, NBM_HOURLY, tomorrow + 'T00:00'),
    daily:  overlayByTime(weather.daily, nbm.daily, NBM_DAILY, tomorrow),
  };
}
