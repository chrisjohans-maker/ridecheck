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

// Effort warms you: dress a hard effort as if it were ~8°F warmer, an easy one ~6°F cooler.
export function effortOffset(intensity) {
  return intensity === 'hard' ? 8 : intensity === 'easy' ? -6 : 0;
}

// The one kit ladder. Everything that names a kit uses it: the pack list's main
// item, Today's "Ride 2:00 PM – 3:34 PM in …", the day sheet and the share text.
// They used to keep their own copies, so Today could say "full winter kit" over
// a pack list of tights and a thermal jersey. `feelEff` is feels-like °F shifted
// for effort (effortOffset); snow dresses as freezing. `words` reads after "in";
// `label` stands alone.
// `commute`: everyday clothes for the same bands, not cycling kit.
const COMMUTE_KIT = {
  freezing: ['a winter jacket and warm trousers', 'Winter jacket + warm trousers'],
  cold:     ['a warm jacket and long trousers', 'Warm jacket + trousers'],
  cool:     ['a light jacket and long trousers', 'Light jacket + trousers'],
  mild:     ['light layers', 'Light layers'],
  warm:     ['light clothes and sunscreen', 'Light clothes + sunscreen'],
};
export function kitTier(feelEff, { snow = false, commute = false } = {}) {
  const t = snow || feelEff < 32 ? { key: 'freezing', words: 'a winter jacket and thermal tights', label: 'Winter jacket + thermal tights' }
    : feelEff < 45 ? { key: 'cold', words: 'tights and a thermal jersey', label: 'Tights + thermal jersey' }
    : feelEff < 58 ? { key: 'cool', words: 'knee warmers and long sleeves', label: 'Knee warmers + long sleeves' }
    : feelEff < 75 ? { key: 'mild', words: 'shorts and a jersey', label: 'Shorts + jersey' }
    : { key: 'warm', words: 'light kit and sunscreen', label: 'Light kit + sunscreen' };
  if (commute) [t.words, t.label] = COMMUTE_KIT[t.key];
  return t;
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
  const intensityOffset = effortOffset(intensity);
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
  const deg = f => `${toDisplay(f, tempUnit)}${unitLabel(tempUnit)}`;
  const commute = rideType === 'commute';
  const tier = kitTier(flEff, { snow: isSnowing, commute });
  const wetNow = isRaining || isSnowing;
  // Below freezing the top is a winter jacket over a base layer. (It used to be
  // the base layer and the same wind vest as at 41°F: less on top in the cold.)
  // Wet at the start, the jacket is the waterproof one.
  const jacketInKit = tier.key === 'freezing' && wetNow;
  if (commute) {
    // Commuting: the same bands in everyday clothes, not bib shorts and jerseys.
    const [name, why] = {
      freezing: [jacketInKit ? 'Waterproof winter jacket + thermal base layer + warm trousers' : 'Winter jacket + thermal base layer + warm trousers', jacketInKit ? 'a waterproof jacket keeps the wet out of your warm layers' : 'a windproof jacket over a warm base layer'],
      cold:     ['Insulated jacket + long trousers or tights', 'keep legs and core warm'],
      cool:     ['Light jacket or softshell + long trousers', 'cover up, and open the jacket as you warm up'],
      mild:     ['Breathable shirt + light layers', 'easy riding weather'],
      warm:     ['Light, breathable clothes', "go light and you'll arrive less sweaty"],
    }[tier.key];
    const lead = { freezing: flEff < 20 ? 'Deep cold' : flEff < 32 ? 'Freezing' : 'Snow', cold: 'Cold', cool: 'Cool', mild: 'Perfect temp', warm: 'Warm' }[tier.key];
    gear.push({ icon: ['freezing', 'cold'].includes(tier.key) ? '🧥' : '👕', cat:'Clothing', name, reason:`${lead}${forEffort}: ${temps} — ${why}` });
  }
  else if (tier.key === 'freezing') gear.push({ icon:'🧥', cat:'Clothing',
    name: jacketInKit ? 'Thermal bib tights + base layer + waterproof winter jacket' : 'Thermal bib tights + base layer + winter jacket',
    reason: `${flEff < 20 ? 'Deep cold' : flEff < 32 ? 'Freezing' : 'Snow'}${forEffort}: ${temps} — ${jacketInKit ? 'a waterproof jacket keeps the wet out of your warm layers' : 'a windproof jacket over a warm base layer'}` });
  else if (tier.key === 'cold') gear.push({ icon:'🧥', cat:'Clothing', name:'Bib tights + thermal jersey', reason:`Cold${forEffort}: ${temps} — keep legs and core warm` });
  else if (tier.key === 'cool') gear.push({ icon:'👕', cat:'Clothing', name:'Bib shorts + knee warmers + long-sleeve jersey', reason:`Cool${forEffort}: ${temps} — cover knees and arms, and peel off as you warm up` });
  else if (tier.key === 'mild') gear.push({ icon:'👕', cat:'Clothing', name:'Bib shorts + short sleeve jersey', reason:`Perfect temp${forEffort}: ${temps}` });
  else                            gear.push({ icon:'👕', cat:'Clothing', name:'Bib shorts + lightweight jersey', reason:`Warm${forEffort}: ${temps} — go light and breathe` });

  // MID / WIND LAYER — over a thermal jersey, not under a winter or rain jacket
  // (commuting, the jacket is the layer; on a windy mild day, a light windproof one)
  if (commute) {
    if (!wetNow && tier.key === 'mild' && wind > 18) gear.push({ icon:'🧥', cat:'Clothing', name:'Light windproof jacket', reason:`${toWindDisplay(wind, tempUnit)} wind — a shell over your shirt` });
  }
  else if (!wetNow && tier.key === 'cold')
    gear.push({ icon:'🦺', cat:'Clothing', name:'Wind vest / gilet', reason:'Insulates core without overheating arms' });
  else if (!wetNow && tier.key !== 'freezing' && wind > 18 && flEff < 65)
    gear.push({ icon:'🦺', cat:'Clothing', name:'Wind vest / gilet', reason:`${toWindDisplay(wind, tempUnit)} wind — protect your chest` });

  // GLOVES — based directly on feels-like temp, no intensity fudge (hands don't
  // warm up from effort the way core/legs do — a hard-effort offset would mask
  // genuinely cool conditions and silently skip the glove recommendation)
  if (fl < 25)                      gear.push({ icon:'🧤', cat:'Clothing', name:'Lobster mitts or heavy winter gloves', reason:`Deep cold — mitts keep your fingers together and warm` });
  else if (fl < 40 || isSnowing)    gear.push({ icon:'🧤', cat:'Clothing', name:'Insulated full-finger gloves', reason: fl < 32 ? 'Below freezing — bare hands lose grip and dexterity fast'
    : isSnowing && fl >= 40 ? 'Snow — wet hands get cold fast' : `Light gloves aren't enough below ${deg(40)} feels-like — cold hands brake badly` });
  else if (fl < 52 || gusts > 22)   gear.push({ icon:'🧤', cat:'Clothing', name:'Light cycling gloves', reason: fl < 52 ? `Hands don't warm up with effort — fingers numb below ${deg(52)} feels-like` : `Gusts to ${toWindDisplay(gusts, tempUnit)} adds wind chill to hands` });

  // HEAD / NECK — effort warms the core, so these follow the effort-shifted temp
  if (flEff < 20)               gear.push({ icon:'🧣', cat:'Clothing', name:'Balaclava under the helmet', reason:'Deep cold — covers ears, neck and face' });
  else if (flEff < 32)          gear.push({ icon:'🧣', cat:'Clothing', name:'Thermal cap + neck gaiter', reason:'A thin cap fits under the helmet for your head and ears; the gaiter seals your collar' });
  else if (flEff < 45)          gear.push({ icon:'🧣', cat:'Clothing', name:'Neck gaiter + ear covers', reason:'Seals the cold gap between collar and helmet' });

  // FEET — like hands, they don't warm up with effort, so raw feels-like. Cold
  // feet used to get nothing: shoe covers only came up for rain.
  // (Commuting in everyday shoes: boots and socks rather than overshoes.)
  const wetFeet = wetNow || (rainLikely && duration !== 'short');
  if (fl < 32 || isSnowing)     gear.push({ icon:'🥾', cat:'Clothing', name: commute ? 'Insulated waterproof boots + wool socks' : 'Insulated overshoes + wool socks', reason:`Toes go numb first — ${fl < 32 ? 'below freezing' : 'in snow'} they need insulation${wetFeet ? ' and a waterproof cover' : ''}` });
  else if (fl < 45)             gear.push({ icon:'🧦', cat:'Clothing', name: commute ? (wetFeet ? 'Waterproof shoes + wool socks' : 'Warm shoes + wool socks') : wetFeet ? 'Waterproof overshoes + wool socks' : 'Toe covers + wool socks', reason:`Feet don't warm up with effort${wetFeet ? ', and wet feet get cold fast' : ` — cold toes start below ${deg(45)} feels-like`}` });

  // RAIN GEAR — for wet weather anywhere in the ride's hours, not just at the start
  // (a freezing start's winter jacket is already the waterproof one)
  if (jacketInKit)             { /* in the kit above */ }
  else if (isRaining)          gear.push({ icon:'🌧️', cat:'Rain gear', name:'Waterproof cycling jacket', reason:`${WMO_SHORT[wmo] || 'Rain'} ${when} — stay dry or you'll get cold fast` });
  else if (rainLikely)         gear.push({ icon:'🌂', cat:'Rain gear', name: wetWord === 'snow' ? 'Packable waterproof shell' : 'Packable rain cape',
    reason: maxPop > 50 ? `${Math.round(maxPop)}% chance of ${wetWord} ${ahead}` : `${wetWord === 'snow' ? 'Snow' : 'Rain'} forecast ${ahead}` });
  // Wet feet in mild weather (cold feet are covered above, waterproof when wet)
  if (wetFeet && fl >= 45) {
    const shoeType = commute ? 'Waterproof shoes or overshoes' : bikeType === 'mtb' ? 'Waterproof MTB shoe covers' : 'Shoe covers / overshoes';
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
  else if (commute)            gear.push({ icon:'🔦', cat:'Sun & visibility', name:'Front + rear lights', reason:'Commuting in traffic — be seen, day or night' });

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

  // SALT CAPS on top of the bottles' electrolytes, for heavy sweating in the heat.
  // (Muggy but not hot: the bottle line's electrolyte tabs cover it. This used to
  // fire on relative humidity, so a cool wet 53°F ride packed salt caps.)
  if (isHot && duration !== 'short') {
    gear.push({ icon:'🧂', cat:'Hydration & fuel', name:'Electrolyte capsules in pocket', reason:`Carry salt caps — heavy sweating at ${temps} depletes sodium fast` });
  }
  // NUTRITION
  if (duration === 'medium')   gear.push({ icon:'⚡', cat:'Hydration & fuel', name:'1–2 energy gels or bars', reason:'Fuel at 45–60 min to avoid the bonk' });
  else if (duration === 'long') gear.push({ icon:'🥙', cat:'Hydration & fuel', name:'3+ gels/bars + real food', reason:'Fuel every 30–45 min — more on hot days' });

  // RIDE-TYPE EXTRAS
  if (commute) {
    gear.push({ icon:'💼', cat:'Commute essentials', name:'Pannier or dry bag', reason:'Keep work clothes and laptop dry and crumple-free' });
    // Every commute: the bike waits outside all day, rain or not (this used to
    // come up only when rain was likely).
    gear.push({ icon:'🔒', cat:'Commute essentials', name:'D-lock or chain lock', reason:'Leaving your bike outside while you work' });
    if (tier.key === 'warm') gear.push({ icon:'👕', cat:'Commute essentials', name:'Spare shirt + wipes', reason:'Arrive fresh — a warm commute means a sweaty shirt' });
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
      let name = g.name.replace(/^[\d–+]+ (water )?bottles?/, (m, water) => `${b} ${water || ''}bottle${b === 1 ? '' : 's'}`);
      // Outdoors, electrolytes go in the bottles exactly when the fueling plan's
      // timeline calls for them (fueling.js needsElectrolytes).
      if (!indoor && plan.electrolytes != null) name = name.replace(/ \+ electrolyte tabs$/, '') + (plan.electrolytes ? ' + electrolyte tabs' : '');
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
