// Gear recommendation engine (pure — weather/ride state passed explicitly).
import { WMO_SHORT, SNOW_CODES } from './weather-codes.js';
import { toDisplay, toWindDisplay, unitLabel } from './units.js';

// "41°F, feels 36°F": the air temperature the ride table shows, then the
// feels-like the kit is chosen on. One number when they round the same.
export function airFeels(air, feels, tempUnit) {
  const deg = t => `${toDisplay(t, tempUnit)}${unitLabel(tempUnit)}`;
  if (feels == null) return air == null ? '' : deg(air);
  if (air == null || toDisplay(air, tempUnit) === toDisplay(feels, tempUnit)) return deg(feels);
  return `${deg(air)}, feels ${deg(feels)}`;
}

// Rain and storms, freezing drizzle and freezing rain included (snow is separate).
const RAIN_CODES = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99];

// `ride` says which hours the list is for. Prep passes the ride's own hours, so
// the pack list reads the same hours as its "During your ride" table:
//   hours     how many hours of `hourly` (from the first at or after now) the ride
//             covers; default 4, the old fixed look-ahead
//   later     the ride starts in a later hour, so it's "at your start", not "right now"
//   layer     Prep's layering() for the ride ({ kind, delta }): the extra-layer
//             item follows it, so it can't disagree with "Layer to carry"
//   daylight  { fits, spareMin }: the ride doesn't fit before dark, or finishes
//             within 30 minutes of sunset, so it needs lights
export function buildGearList(current, hourly, rideType, duration, bikeType, intensity, tempUnit, ride = {}) {
  if (rideType === 'stationary' || bikeType === 'stationary') return buildIndoorGearList(duration);

  const gear = [];
  const fl    = current.apparent_temperature ?? current.temperature_2m ?? 65;
  const wind  = current.wind_speed_10m ?? 0;
  const gusts = current.wind_gusts_10m;
  const uv    = current.uv_index ?? 0;
  const wmo   = current.weather_code;

  const isRaining = RAIN_CODES.includes(wmo);
  const isSnowing = SNOW_CODES.includes(wmo);
  const isFoggy   = [45,48].includes(wmo);

  // Intensity shifts the effective temperature felt by the body
  // Hard effort generates more heat — dress as if it's warmer
  // Easy effort generates less heat — dress as if it's cooler
  const intensityOffset = intensity === 'hard' ? 8
                        : intensity === 'easy' ? -6
                        : 0;
  const flEff = fl + intensityOffset; // effective feels-like for clothing decisions

  // The ride's hours: from the first hour at or after now (Prep hands over the
  // hourly block from the ride's start), as many as the ride covers.
  const span      = Math.max(1, Math.round(ride.hours ?? 4));
  const ahead     = ride.hours != null ? 'during your ride' : 'in the next 4 hours';
  const now       = new Date();
  const hourlyTimes = hourly?.time || [];
  const nowIdx    = hourlyTimes.findIndex(t => new Date(t) >= now);
  const startIdx  = nowIdx >= 0 ? nowIdx : 0;
  const next      = k => (hourly?.[k] || []).slice(startIdx, startIdx + span).filter(Number.isFinite);
  const nextPop   = next('precipitation_probability');
  const nextFL    = next('apparent_temperature').length ? next('apparent_temperature') : next('temperature_2m');
  const nextCodes = next('weather_code');
  const maxPop    = Math.max(...nextPop, 0);
  const minFL     = nextFL.length ? Math.min(...nextFL) : fl;
  const uvMax     = Math.max(uv, ...next('uv_index'));
  const rainAhead = nextCodes.some(c => RAIN_CODES.includes(c));
  const snowAhead = isSnowing || nextCodes.some(c => SNOW_CODES.includes(c));
  const wetWord   = snowAhead && !isRaining && !rainAhead ? 'snow' : 'rain';
  const rainLikely  = isRaining || isSnowing || rainAhead || snowAhead || maxPop > 50;
  const dropF     = ride.layer ? (ride.layer.kind === 'add' ? ride.layer.delta : 0) : Math.max(0, fl - minFL);
  const coldComing  = ride.layer ? ride.layer.kind === 'add' : dropF > 8;
  const degDelta  = f => `${Math.round(tempUnit === 'C' ? f * 5 / 9 : f)}${unitLabel(tempUnit)}`;
  const when      = ride.later ? 'at your start' : 'right now';

  // BASE LAYER — uses intensity-adjusted effective temp
  // The kit is picked on feels-like shifted for effort, so say which effort.
  const forEffort = intensity === 'hard' ? ' for a hard effort'
                  : intensity === 'easy' ? ' for an easy pace'
                  : '';
  const temps = airFeels(current.temperature_2m, fl, tempUnit);
  if (isSnowing || flEff < 32)    gear.push({ icon:'🧥', cat:'Clothing', name:'Thermal bib tights + long sleeve base layer', reason:`${flEff < 32 ? 'Freezing' : 'Snow'}${forEffort}: ${temps} — full thermal coverage essential` });
  else if (flEff < 45)            gear.push({ icon:'🧥', cat:'Clothing', name:'Bib tights + thermal jersey', reason:`Cold${forEffort}: ${temps} — keep legs and core warm` });
  else if (flEff < 58)            gear.push({ icon:'👕', cat:'Clothing', name:'Bib shorts + thermal jersey', reason:`Cool${forEffort}: ${temps} — light warmth on the bike` });
  else if (flEff < 75)            gear.push({ icon:'👕', cat:'Clothing', name:'Bib shorts + short sleeve jersey', reason:`Perfect temp${forEffort}: ${temps}` });
  else                            gear.push({ icon:'👕', cat:'Clothing', name:'Bib shorts + lightweight jersey', reason:`Warm${forEffort}: ${temps} — go light and breathe` });

  // MID / WIND LAYER — also intensity-adjusted
  if (flEff < 45 || (wind > 18 && flEff < 65))
    gear.push({ icon:'🦺', cat:'Clothing', name:'Wind vest / gilet', reason: flEff < 45 ? 'Insulates core without overheating arms' : `${toWindDisplay(wind, tempUnit)} wind — protect your chest` });

  // GLOVES — based directly on feels-like temp, no intensity fudge (hands don't
  // warm up from effort the way core/legs do — a hard-effort offset would mask
  // genuinely cool conditions and silently skip the glove recommendation)
  if (fl < 32 || isSnowing)         gear.push({ icon:'🧤', cat:'Clothing', name:'Insulated full-finger gloves', reason:'Below freezing — bare hands lose grip and dexterity fast' });
  else if (fl < 52 || gusts > 22)   gear.push({ icon:'🧤', cat:'Clothing', name:'Light cycling gloves', reason: fl < 52 ? `Hands don't warm up with effort — fingers numb below ${toDisplay(52, tempUnit)}${unitLabel(tempUnit)} feels-like` : `Gusts to ${toWindDisplay(gusts, tempUnit)} adds wind chill to hands` });

  // NECK / EARS
  if (flEff < 45)               gear.push({ icon:'🧣', cat:'Clothing', name:'Neck gaiter + ear covers', reason:'Seals the cold gap between collar and helmet' });

  // RAIN GEAR — for wet weather anywhere in the ride's hours, not just at the start
  if (isRaining)               gear.push({ icon:'🌧️', cat:'Rain gear', name:'Waterproof cycling jacket', reason:`${WMO_SHORT[wmo] || 'Rain'} ${when} — stay dry or you'll get cold fast` });
  else if (isSnowing)          gear.push({ icon:'🌨️', cat:'Rain gear', name:'Waterproof cycling jacket', reason:`Snow ${when} — a waterproof shell keeps melting snow out of your layers` });
  else if (rainLikely)         gear.push({ icon:'🌂', cat:'Rain gear', name: wetWord === 'snow' ? 'Packable waterproof shell' : 'Packable rain cape',
    reason: maxPop > 50 ? `${Math.round(maxPop)}% chance of ${wetWord} ${ahead}` : `${wetWord === 'snow' ? 'Snow' : 'Rain'} forecast ${ahead}` });
  if (isRaining || isSnowing || (rainLikely && duration !== 'short')) {
    const shoeType = bikeType === 'mtb' ? 'Waterproof MTB shoe covers' : 'Shoe covers / overshoes';
    gear.push({ icon:'👟', cat:'Rain gear', name:shoeType, reason:'Wet feet destroy comfort within 20 minutes' });
  }
  // Tyre advice for wet conditions by bike type
  if (isRaining && bikeType === 'road') gear.push({ icon:'🔧', cat:'Pre-ride checks', name:'Drop tyre pressure 5–10 psi', reason:'Lower pressure improves wet grip on road tyres significantly' });
  if (isRaining && bikeType === 'gravel') gear.push({ icon:'🔧', cat:'Pre-ride checks', name:'Mudguards / fenders if fitted', reason:'Gravel + rain = rooster tail up your back without coverage' });

  if (coldComing)              gear.push({ icon:'🧥', cat:'Clothing', name:'Extra layer in jersey pocket', reason: ride.layer
    ? `Cools ${degDelta(dropF)} on the bike by the finish`
    : `Feels-like drops ${degDelta(dropF)} ${ahead}` });

  // EYEWEAR + SUN — the strongest sun of the ride, not just its first hour
  const uvAt = uvMax > uv + 0.5 ? ` ${ahead}` : '';
  if (uvMax >= 6)              gear.push({ icon:'🕶️', cat:'Sun & visibility', name:'Sunglasses + SPF 50 sunscreen', reason:`UV index ${Math.round(uvMax)}${uvAt} — high burn risk on exposed skin` });
  else if (uvMax >= 3 || isFoggy) gear.push({ icon:'🕶️', cat:'Sun & visibility', name:'Sunglasses / clear lenses', reason: isFoggy ? 'Clear lenses improve contrast in fog' : `UV ${Math.round(uvMax)}${uvAt} — protect your eyes` });
  // LIGHTS — in fog, or when the ride runs past sunset or finishes close to it
  const dl = ride.daylight;
  const dusk = dl && (dl.fits === false || (dl.spareMin != null && dl.spareMin < 30));
  if (isFoggy)                 gear.push({ icon:'🔦', cat:'Sun & visibility', name:'Front + rear lights (flashing)', reason:'Fog cuts driver visibility dramatically — be seen' });
  else if (dusk)               gear.push({ icon:'🔦', cat:'Sun & visibility', name:'Front + rear lights', reason: dl.fits === false
    ? "The full ride doesn't fit before dark — bring lights if you ride it all"
    : `You finish ${Math.max(0, dl.spareMin)} min before sunset, as the light goes` });

  // HELMET — always
  gear.push({ icon:'⛑️', cat:'Safety', name:'Helmet', reason:'Always.' });

  // HYDRATION & FUEL — what to WEAR/CARRY on the bike
  const hotThresh = 82 - intensityOffset;
  const isHot  = fl > hotThresh;
  const isWarm = fl > 68 - intensityOffset;
  const humid  = current.relative_humidity_2m ?? 60;
  const isLong = duration === 'long';
  const isMed  = duration === 'medium';

  // BOTTLES
  if (duration === 'short') {
    gear.push({ icon:'💧', cat:'Hydration & fuel', name:'1 water bottle', reason:'One bottle is plenty' + (isHot ? ` — sip every 10 min at ${temps}` : ' for a short ride') });
  } else if (isHot || isLong) {
    gear.push({ icon:'💧', cat:'Hydration & fuel', name:'2 water bottles + electrolyte tabs', reason: isHot ? `High sweat rate at ${temps} — salts prevent cramps` : 'Long ride — two bottles minimum, electrolytes prevent bonking' });
    if (isLong) gear.push({ icon:'💧', cat:'Hydration & fuel', name:'Plan water refill points', reason:'Know where to top up on route — carry enough or plan refills' });
  } else {
    gear.push({ icon:'💧', cat:'Hydration & fuel', name:'2 water bottles', reason:`Standard setup for this distance at ${temps}` });
  }

  // HYDRATION PACK/VEST for longer or hot off-road rides
  if (isLong && (rideType === 'mtb' || rideType === 'gravel')) {
    gear.push({ icon:'🎒', cat:'Hydration & fuel', name:'Hydration vest or pack', reason:'Off-road long ride — a vest carries 1.5–2L without stopping to refill' });
  } else if (isLong && isHot) {
    gear.push({ icon:'🎒', cat:'Hydration & fuel', name:'Consider a hydration vest', reason:'Hot long ride — a vest lets you carry more water than two bottles' });
  }

  // ON-BIKE FUEL STORAGE
  if (duration !== 'short') {
    if (isMed) {
      gear.push({ icon:'⚡', cat:'Hydration & fuel', name:'2 gels or bars in back jersey pocket', reason:'Fuel every 30–45 min — pocket keeps it accessible without stopping' });
    } else {
      gear.push({ icon:'🍱', cat:'Hydration & fuel', name:'Bento box or top-tube bag', reason:'Long ride needs frequent fuelling — bento box keeps food reachable without unzipping' });
      gear.push({ icon:'🥙', cat:'Hydration & fuel', name:'Gels, bars + real food (banana, rice cake)', reason:'3h+ ride — mix formats to avoid flavour fatigue and gut issues' });
    }
  }

  // ELECTROLYTES for heat or humidity
  if ((isHot || (humid > 75 && fl >= 45)) && duration !== 'short') {
    gear.push({ icon:'🧂', cat:'Hydration & fuel', name:'Electrolyte capsules in pocket', reason: isHot ? `Carry salt caps — heavy sweating at ${temps} depletes sodium fast` : 'High humidity = high sweat rate even when it feels cool' });
  }
  // NUTRITION
  if (duration === 'medium')   gear.push({ icon:'⚡', cat:'Hydration & fuel', name:'1–2 energy gels or bars', reason:'Fuel at 45–60 min to avoid the bonk' });
  else if (duration === 'long') gear.push({ icon:'🥙', cat:'Hydration & fuel', name:'3+ gels/bars + real food', reason:'Fuel every 30–45 min — more on hot days' });

  // RIDE-TYPE EXTRAS
  if (rideType === 'commute') {
    gear.push({ icon:'💼', cat:'Commute essentials', name:'Pannier or dry bag', reason:'Keep work clothes and laptop dry and crumple-free' });
    if (rainLikely) gear.push({ icon:'🔒', cat:'Commute essentials', name:'D-lock or chain lock', reason:'Leaving your bike outside while you work' });
  }
  if (rideType === 'mtb') {
    gear.push({ icon:'🛡️', cat:'MTB extras', name:'Knee & elbow pads', reason:'Trail riding — protection matters more than weight' });
    gear.push({ icon:'🧰', cat:'MTB extras', name:'Tube, tyre levers, mini pump', reason:'Remote trails — flats happen and help is far away' });
  }
  if (rideType === 'gravel') {
    gear.push({ icon:'🧰', cat:'Gravel extras', name:'Saddle bag: tube, CO₂, tyre plugs, multi-tool', reason:'Gravel roads eat tyres — carry more than you think you need' });
    gear.push({ icon:'📱', cat:'Gravel extras', name:'Phone with offline maps downloaded', reason:'Gravel routes often have no signal' });
  }
  if (rideType === 'road' && duration !== 'short') {
    gear.push({ icon:'🧰', cat:'Road essentials', name:'Saddle bag: tube, CO₂, tyre levers', reason:'Road tyres flat without warning — be self-sufficient' });
  }

  return gear;
}

// Indoor/stationary rides skip weather entirely — no wind, sun, rain, or
// road hazards. The dominant factor indoors is the lack of airflow, which
// drives sweat rate and fluid needs far higher than an equivalent outdoor ride.
export function buildIndoorGearList(duration) {
  const gear = [];
  const isLong = duration === 'long';
  const isMed  = duration === 'medium';

  gear.push({ icon:'🌀', cat:'Indoor setup', name:'High-volume fan (or two)', reason:'No airflow indoors — without a fan, sweat rate and core temp run much higher than outdoors at the same effort' });
  gear.push({ icon:'🧺', cat:'Indoor setup', name:'Sweat towel + trainer mat', reason:'Indoor sweat volume drips straight onto the frame and floor — protect both' });
  gear.push({ icon:'👕', cat:'Clothing', name:'Lightweight bib shorts + breathable/mesh jersey', reason:'Dress cooler than you would outside — there’s no wind to help you shed heat' });
  gear.push({ icon:'🧴', cat:'Clothing', name:'Chamois cream', reason:'Longer time in the saddle with no coasting or terrain breaks increases friction' });

  if (duration === 'short') {
    gear.push({ icon:'💧', cat:'Hydration & fuel', name:'1–2 bottles + electrolyte mix', reason:'Indoor sweat rate is high even for a short session — start with electrolytes, not just water' });
  } else {
    gear.push({ icon:'💧', cat:'Hydration & fuel', name:'2+ bottles or a jug within reach + electrolyte tabs', reason:'No evaporative cooling indoors means significantly higher fluid and sodium loss than the same ride outside' });
  }
  if (isMed)  gear.push({ icon:'⚡', cat:'Hydration & fuel', name:'1–2 gels or bars', reason:'Fuel at 45–60 min to avoid the bonk, same as outdoors' });
  else if (isLong) gear.push({ icon:'🥙', cat:'Hydration & fuel', name:'Gels/bars + real food within reach', reason:'Long indoor session — fuel every 30–45 min since there’s no coasting to recover on' });

  gear.push({ icon:'🔧', cat:'Pre-ride checks', name:'Trainer calibration / spin-down (or tyre pressure if wheel-on)', reason:'Indoor setups drift out of calibration — a quick spin-down keeps power and resistance accurate' });
  gear.push({ icon:'📺', cat:'Indoor setup', name:'Zwift / TrainerRoad / entertainment queued up', reason:'Indoor sessions live and die on distraction — queue it before you clip in' });

  return gear;
}

// Once a distance is set, the fueling plan is the one source for how much water
// and fuel to carry. The rules above only know the duration bucket, so Prep used
// to say "2 water bottles" under What to wear and "3 bottles" under Hydration,
// and list gels twice. Bottle lines take the plan's count; the gel/bar lines
// collapse into one with the plan's numbers. Outdoors the bottle line carries
// at most two (the cages) and names the refill stops for the rest, which stands
// in for the separate "Plan water refill points" line. Storage items (bento box,
// vest) and electrolytes are left alone.
export function alignGearWithFuel(gear, plan, { indoor = false } = {}) {
  if (!plan) return gear;
  const isFuel = g => g.cat === 'Hydration & fuel' && /\b(gels?|bars?)\b/i.test(g.name) && !/bento|top-tube/i.test(g.name);
  const fuelItems = gear.filter(isFuel);
  const realFood = fuelItems.some(g => /real food/i.test(g.name));
  const hasVest = gear.some(g => /hydration vest/i.test(g.name));
  const b = indoor ? plan.bottles : (plan.carryBottles ?? Math.min(plan.bottles, 2));
  const stops = indoor ? 0 : (plan.refillStops ?? 0);
  const out = [];
  let fuelPlaced = false;
  for (const g of gear) {
    if (g.cat === 'Hydration & fuel' && /^[\d–+]+ (water )?bottles?/.test(g.name)) {
      const name = g.name.replace(/^[\d–+]+ (water )?bottles?/, (m, water) => `${b} ${water || ''}bottle${b === 1 ? '' : 's'}`);
      const refill = stops ? ` — two bottles won't hold it, so plan ${stops} refill stop${stops === 1 ? '' : 's'}${hasVest ? ' (fewer with a vest)' : ''}` : '';
      out.push({ ...g, name, reason: `${plan.waterOz} oz to drink on this ride${refill}` });
    } else if (stops && /^Plan water refill points$/.test(g.name)) {
      continue; // the bottle line now says how many stops
    } else if (isFuel(g)) {
      if (fuelPlaced || !plan.totalCarbsDuring) continue;
      fuelPlaced = true;
      out.push({ ...g, name: `${plan.gelsNeeded} gels or ${plan.barsNeeded} bars${realFood ? ' + real food' : ''}`,
        reason: `${plan.totalCarbsDuring} g carbs${realFood ? ' — mix formats to avoid flavour fatigue and gut issues' : ' — start at 45 min, before you feel hungry'}` });
    } else out.push(g);
  }
  return out;
}
