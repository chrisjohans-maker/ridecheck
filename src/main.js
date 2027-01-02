// ─── Extracted pure logic (unit-tested in tests/) ───
import { WMO_CODES, WMO_SHORT, nwsTextToWMO, nwsWind, nwsDir, SNOW_CODES, worstCode } from './lib/weather-codes.js';
import { toDisplay as _toDisplay, toWindDisplay as _toWindDisplay, unitLabel as _unitLabel, windDir } from './lib/units.js';
import { escHtml, csvCell } from './lib/strings.js';
import { calcStreak } from './lib/streak.js';
import { locationNow as _locationNow } from './lib/time.js';
import { FOOD_DB, matchFood } from './lib/food.js';
import { estimateDuration as _estimateDuration, getDurationBucket } from './lib/duration.js';
import { buildFuelingPlan, buildNutritionPlan } from './lib/fueling.js';
import { scoreHour, weatherPenalty, hourInputs, daylightPenalty } from './lib/scoring.js';
import { BANDS, BAND_ORDER, verdict as bandVerdict, verdictText, hazardsFor, hazardWhy, mergeHazards, averageCats, isWetCode } from './lib/bands.js';
import { summarizeNowcast } from './lib/nowcast.js';
import { windStrategy, latestSafeStart } from './lib/advice.js';
import { computeInsights, lastRideLike } from './lib/insights.js';
import { homeFor, distanceInContext, contextLine } from './lib/context.js';
import { mountMiles } from './lib/milessheet.js';
import { encodeReach, reachUrl, shortReachUrl, isReachId } from './lib/sharelink.js';
import './miles.css';
import { weatherSvg, uiIcon } from './lib/weather-icons.js';
import { updateAvailable } from './lib/version.js';
import { parseBackup, mergeRides } from './lib/backup.js';
import { isValidEmail, normalizeEmail, reconcile } from './lib/sync.js';
import { withNBM } from './lib/weather-merge.js';
import { fetchWithTimeout } from './lib/net.js';
import { knownPlace, openMeteoGeocodeUrl, fromOpenMeteo } from './lib/places.js';
import { buildGearList, alignGearWithFuel, airFeels, kitTier, effortOffset } from './lib/gear.js';
import { bestRideWindow, rideStarts, addMinutes } from './lib/window.js';
import { planRows, planVerdict, layering, wetAround, windSwings, conditionsAt, hourlyFrom, resolvePlan, packKey, rideSnapshot, ridePrompt, logEntryFromRide, onRide } from './lib/plan.js';
import html2canvas from 'html2canvas-pro';

// Build id baked in at build time (Vite `define`); 'dev' in un-built contexts.
const RUNNING_BUILD = typeof __BUILD_ID__ !== 'undefined' ? __BUILD_ID__ : 'dev';
let _updateShown = false;
let _lastUpdateCheck = 0;

// Detect a new deploy so users don't sit on a stale bundle (see version.json).
async function checkForUpdate() {
  const now = Date.now();
  if (now - _lastUpdateCheck < 30000) return; // throttle to every 30s
  _lastUpdateCheck = now;
  try {
    const res = await fetchWithTimeout('/version.json?_=' + now, {}, 5000);
    if (!res.ok) return;
    const { build } = await res.json();
    if (updateAvailable(RUNNING_BUILD, build)) showUpdateBanner();
  } catch (e) { /* offline or missing — ignore */ }
}

function showUpdateBanner() {
  if (_updateShown) return;
  _updateShown = true;
  const b = document.createElement('button');
  b.id = 'updateBanner';
  b.setAttribute('aria-label', 'Update available — tap to refresh');
  b.setAttribute('role', 'status');
  b.textContent = '🔄 Update available — tap to refresh';
  b.setAttribute('style', 'position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 70px);transform:translateX(-50%);z-index:9999;background:var(--green);color:#fff;border:none;border-radius:999px;padding:10px 18px;font-family:inherit;font-size:0.85rem;font-weight:600;box-shadow:0 4px 16px rgba(0,0,0,0.3);cursor:pointer;-webkit-appearance:none;');
  b.addEventListener('click', () => location.reload());
  document.body.appendChild(b);
}


// Thin wrappers: read the global appState and delegate to the pure cores above.
function toDisplay(tempF) { return _toDisplay(tempF, appState.tempUnit); }
function toWindDisplay(mph) { return _toWindDisplay(mph, appState.tempUnit); }
function unitLabel() { return _unitLabel(appState.tempUnit); }
function locationNow() { return _locationNow(appState.weather?.utc_offset_seconds); }
function estimateDuration(distanceMi, rideType) { return _estimateDuration(distanceMi, rideType, appState.elevationM); }

/* ===========================================
   RideCheck — Mobile Cycling Conditions App
   =========================================== */


const TRAIL_TYPES = {
  cycleway:    { label:"Dedicated Cycleway",  icon:"🚲", surface:"paved"   },
  path:        { label:"Shared Path",         icon:"🛤️", surface:"varies"  },
  track:       { label:"Trail / Track",       icon:"🌿", surface:"unpaved" },
  footway:     { label:"Multi-use Path",      icon:"🚶", surface:"paved"   },
  residential: { label:"Residential Street", icon:"🏘️", surface:"paved"   },
  primary:     { label:"Main Road Bike Lane", icon:"🛣️", surface:"paved"   },
  secondary:   { label:"Road with Bike Lane", icon:"🛣️", surface:"paved"   },
};

const AQ_LEVELS = [
  { max:50,       label:"Good",                    color:"#52B788", bg:"#D8EDDF", desc:"Great air. No concerns for cycling." },
  { max:100,      label:"Moderate",                 color:"#E9A01A", bg:"#FDF3DC", desc:"Acceptable. Sensitive riders may notice on long rides." },
  { max:150,      label:"Unhealthy for Sensitive",  color:"#C05621", bg:"#FFF0E0", desc:"Sensitive riders should reduce intensity." },
  { max:200,      label:"Unhealthy",                color:"#C1121F", bg:"#FFE5E7", desc:"Shorten your ride or move indoors." },
  { max:300,      label:"Very Unhealthy",           color:"#7B0D1E", bg:"#FFE5E7", desc:"Avoid outdoor exercise." },
  { max:Infinity, label:"Hazardous",                color:"#4A0000", bg:"#FFE5E7", desc:"Do not ride outdoors." }
];

// ─── STATE ────────────────────────────────────────────────────
const appState = {
  geo: null, weather: null, airQuality: null,
  trails: [], shops: [],
  rideType: 'road', duration: 'medium',
  distanceMi: null, unit: 'mi',
  weightKg: 70, weightUnit: 'lb',
  intensity: 'moderate',
  tempUnit: 'F',
  elevationM: null,
  activeProfile: null,
  forecastDays: null,
  bikeType: 'road',
  leafletMap: null, mapLayers: [],
  activeFilter: 'all',
};

// ─── DOM ──────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

// fetchWithTimeout (src/lib/net.js): one time limit for headers and body.

// Current wall-clock time at the *searched location*, using Open-Meteo's utc_offset_seconds.
// Forecast time strings (Open-Meteo + our NWS mapping) are location-local naive, so comparing
// them against the device clock is wrong whenever the user checks a location in another timezone.
// Falls back to device time until the offset is known.

// ─── STORAGE HELPERS ──────────────────────────────────────────
function getSaved() {
  try { return JSON.parse(localStorage.getItem('ridecheck_saved') || '[]'); } catch { return []; }
}

// Location history — auto-populated, replaces explicit "save"
function getLocationHistory() {
  try {
    const history = JSON.parse(localStorage.getItem('ridecheck_history') || '[]');
    // One-time migration: seed from old saved locations
    if (!history.length) {
      const old = JSON.parse(localStorage.getItem('ridecheck_saved') || '[]');
      if (old.length) {
        old.forEach(s => {
          if (!history.some(h => h.label === s.label)) {
            history.push({ postal: s.postal, label: s.label, city: s.city || s.label.split(',')[0], state: s.state || '', country: '', lat: null, lon: null, lastUsed: Date.now() });
          }
        });
        localStorage.setItem('ridecheck_history', JSON.stringify(history));
      }
    }
    return history;
  } catch { return []; }
}

function addToLocationHistory(geo, postal) {
  const history = getLocationHistory();
  const entry = {
    postal:  postal || geo.postal || '',
    label:   geo.label,
    city:    geo.city  || geo.label.split(',')[0],
    state:   geo.state || '',
    country: geo.country || '',
    lat:     geo.lat,
    lon:     geo.lon,
    lastUsed: Date.now(),
  };
  // Remove existing entry for same city
  const filtered = history.filter(h => h.label !== entry.label);
  filtered.unshift(entry);
  if (filtered.length > 10) filtered.pop();
  localStorage.setItem('ridecheck_history', JSON.stringify(filtered));
}

function removeFromLocationHistory(label) {
  const history = getLocationHistory().filter(h => h.label !== label);
  localStorage.setItem('ridecheck_history', JSON.stringify(history));
}
function getLastUsed() {
  try { return JSON.parse(localStorage.getItem('ridecheck_last') || 'null'); } catch { return null; }
}
function setLastUsed(postal, label) {
  const g = appState.geo || {};
  const city = g.city || label.split(',')[0];
  // The coordinates too, so reopening the app goes straight to the forecast
  // without looking the place up again (see runCheck).
  localStorage.setItem('ridecheck_last', JSON.stringify({
    postal, label, city, state: g.state || '', country: g.country || '',
    lat: g.lat, lon: g.lon, fetchedAt: Date.now(),
  }));
}

// ─── INIT (runs once on page load) ───────────────────────────
function init() {
  renderSavedLocations();
  setupNavigation();
  setupSearchForm();
  setupBackButton();
  setupSaveButton();
  setupGearTab();
  setupRidePlan();
  setupSetupSheet();
  setupAfterRide();
  setupDarkMode();
  setupTempUnit();
  setupProfiles();
  // Settings button on search screen
  $('btnOpenSettings')?.addEventListener('click', openSettings);
  $('btnTopSettings')?.addEventListener('click', openSettings);

  // Restore weight on boot
  const savedWeight     = localStorage.getItem('ridecheck_weight');
  const savedWeightUnit = localStorage.getItem('ridecheck_weight_unit') || 'lb';
  if (savedWeight) {
    const raw = parseFloat(savedWeight);
    appState.weightUnit = savedWeightUnit;
    appState.weightKg   = savedWeightUnit === 'lb' ? raw * 0.453592 : raw;
    const wInput = $('weightInput');
    if (wInput) wInput.value = savedWeight;
    document.querySelectorAll('.unit-btn[data-wunit]').forEach(b => {
      b.classList.toggle('active', b.dataset.wunit === savedWeightUnit);
    });
    updateWeightSettingsSub();
  }

  // Weight row tap — open sheet
  $('settingWeight')?.addEventListener('click', openWeightSheet);
  $('weightSheetBackdrop')?.addEventListener('click', closeWeightSheet);
  $('weightSheetClose')?.addEventListener('click', closeWeightSheet);

  // Unit toggle in weight sheet
  document.querySelectorAll('.unit-btn[data-wunit]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.unit-btn[data-wunit]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const prev = appState.weightUnit;
      appState.weightUnit = btn.dataset.wunit;
      const wInput = $('weightInput');
      if (wInput?.value) {
        const val = parseFloat(wInput.value);
        if (!isNaN(val)) {
          wInput.value = appState.weightUnit === 'kg'
            ? Math.round(val * 0.453592 * 10) / 10
            : Math.round(val * 2.20462);
        }
      }
    });
  });

  // Save button in weight sheet
  $('weightSheetSave')?.addEventListener('click', () => {
    const raw = parseFloat($('weightInput').value);
    if (!isNaN(raw) && raw > 0) {
      appState.weightKg = appState.weightUnit === 'lb' ? raw * 0.453592 : raw;
      localStorage.setItem('ridecheck_weight', $('weightInput').value);
      localStorage.setItem('ridecheck_weight_unit', appState.weightUnit);
      updateWeightSettingsSub();
      if (appState.weather) renderGear();
      if (navigator.vibrate) navigator.vibrate(40);
    }
    closeWeightSheet();
  });

  // Weight input in settings
  $('weightInput')?.addEventListener('input', () => {
    const raw = parseFloat($('weightInput').value);
    if (!isNaN(raw) && raw > 0) {
      appState.weightKg = appState.weightUnit === 'lb' ? raw * 0.453592 : raw;
      localStorage.setItem('ridecheck_weight', $('weightInput').value);
      localStorage.setItem('ridecheck_weight_unit', appState.weightUnit);
      updateWeightSettingsSub();
      if (appState.weather) renderGear();
    } else {
      appState.weightKg = 70;
    }
  });

  // Weight unit toggle in settings
  document.querySelectorAll('.unit-btn[data-wunit]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.unit-btn[data-wunit]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const prev = appState.weightUnit;
      appState.weightUnit = btn.dataset.wunit;
      const input = $('weightInput');
      if (input?.value) {
        const val = parseFloat(input.value);
        if (!isNaN(val)) {
          input.value = appState.weightUnit === 'kg'
            ? Math.round(val * 0.453592 * 10) / 10
            : Math.round(val * 2.20462);
        }
      }
      const raw = parseFloat($('weightInput')?.value);
      if (!isNaN(raw) && raw > 0) {
        appState.weightKg = appState.weightUnit === 'lb' ? raw * 0.453592 : raw;
        localStorage.setItem('ridecheck_weight', $('weightInput').value);
        localStorage.setItem('ridecheck_weight_unit', appState.weightUnit);
        updateWeightSettingsSub();
        if (appState.weather) renderGear();
      }
    });
  });
  setupWeightInterstitial();
  setupLogEdit();
  setupLocationSwitcher();
  setupForecastDetail();
  setupStrava();
  setupFoodChecker();
  setupOnboarding();
  setupVisibilityRefresh();
  setupPullToRefresh();
  setupRideLog();
  setupShare();
  setupLogFilter();
  setupInsightsShare();
  setupMilesSheet();
  setupSettings();
  setupSync();
  autoLoadDefaultProfile();
  autoLoadLastLocation();
}

// Bulletproof delegation for critical buttons
document.addEventListener('click', e => {
  // Log ride save (submit button inside sheet)
  if (e.target.closest('#logSave')) {
    e.preventDefault();
try { saveEntry(); } catch(err) { console.error(err); showToast('Error: ' + err.message); }
    return;
  }
  // Log ride open (green button on Log tab)
  if (e.target.closest('#btnLogRide')) {
try { openLogSheet(); } catch(err) { console.error(err); showToast('Error opening log'); }
    return;
  }
  // Log sheet cancel
  if (e.target.closest('#logSheetCancel') || e.target.closest('#logCancelBtn')) {
try { closeLogSheet(); } catch(err) { console.error(err); }
    return;
  }
});


const STALE_MS = 10 * 60 * 1000; // 10 minutes

function autoLoadLastLocation() {
  let last = getLastUsed();
  // Fall back to most recent history entry
  if (!last) {
    const history = getLocationHistory();
    if (history.length) last = history[0];
  }
  if (!last) return;

  // Show "Loading your last location" hint on search screen
  const hint = $('searchReturning');
  const hintText = $('searchReturningText');
  if (hint && hintText) {
    const city = last.city || (last.label ? last.label.split(',')[0] : last.postal);
    hintText.textContent = `Loading ${city}…`;
    hint.classList.remove('hidden');
  }

  $('postalInput').value = last.postal;
  runCheck(last.postal);
}

// Called when app becomes visible again (tab/app switch back)
function setupVisibilityRefresh() {
  
function updateTimestamp() {
  const el = $('lastUpdated');
  if (!el || !appState._lastFetchTime) return;
  const mins = Math.round((Date.now() - appState._lastFetchTime) / 60000);
  if (mins < 1) el.textContent = 'Updated just now';
  else if (mins === 1) el.textContent = 'Updated 1 min ago';
  else el.textContent = 'Updated ' + mins + ' min ago';
}
// Keep timestamp fresh every 60s
setInterval(updateTimestamp, 60000);

function checkAndRefresh() {
    if (typeof updateTimestamp === 'function') updateTimestamp();
    const last = getLastUsed();
    if (!appState.geo) return;
    const age = last?.fetchedAt ? Date.now() - last.fetchedAt : Infinity;
    if (age > STALE_MS) {
      runCheckFromGeo(appState.geo); // the place on screen
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkAndRefresh();
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) checkAndRefresh();
  });
  window.addEventListener('focus', checkAndRefresh);
}

// ─── NAVIGATION ───────────────────────────────────────────────
function setupNavigation() {
  $('bottomNav').addEventListener('click', e => {
    const item = e.target.closest('.nav-item');
    if (!item) return;
    const tabId = item.dataset.tab;
    document.querySelectorAll('.nav-item').forEach(n => { n.classList.remove('active'); n.removeAttribute('aria-current'); });
    document.querySelectorAll('.tab-pane').forEach(p => {
      p.classList.remove('active');
      p.scrollTop = 0; // reset scroll on every tab switch
    });
    item.classList.add('active');
    item.setAttribute('aria-current', 'page');
    $(tabId).classList.add('active');
    if (tabId === 'tabFood') {
      renderFoodTab();
    }
  });
}

function setupBackButton() {
  // btnBack — topbar back arrow (shown on app screen)
  $('btnBack')?.addEventListener('click', () => {
    $('screenApp').classList.remove('active');
    $('screenSearch').classList.add('active');
    $('searchBackBtn')?.classList.remove('hidden');
    $('postalInput').value = '';
    setTimeout(() => $('postalInput')?.focus(), 200);
  });

  // searchBackBtn — back button on search screen (shown when returning from app)
  $('searchBackBtn')?.addEventListener('click', () => {
    $('screenSearch').classList.remove('active');
    $('screenApp').classList.add('active');
    $('searchBackBtn')?.classList.add('hidden');
  });
}

function setupSaveButton() {
  $('btnSave').addEventListener('click', () => {
    if (!appState.geo) return;
    const saved  = getSaved();
    const postal = $('postalInput').value.trim();
    const label  = appState.geo.label;
    const existing = saved.findIndex(s =>
      s.postal === postal.toUpperCase() ||
      s.postal === postal ||
      s.label  === label
    );
    if (existing >= 0) {
      saved.splice(existing, 1);
      $('btnSave').classList.remove('saved');
      $('btnSave').textContent = 'Save';
    } else {
      saved.unshift({
        postal: postal.toUpperCase(),
        label:  appState.geo.label,
        city:   appState.geo.city  || label.split(',')[0],
        state:  appState.geo.state || '',
      });
      if (saved.length > 5) saved.pop();
      $('btnSave').classList.add('saved');
      $('btnSave').textContent = 'Saved ✓';
    }
    localStorage.setItem('ridecheck_saved', JSON.stringify(saved));
    renderSavedLocations();
    showToast(existing >= 0 ? 'Location removed' : 'Location saved');
  });
}

function setupDarkMode() {
  // Default to dark mode — only go light if user explicitly chose light
  const stored = localStorage.getItem('ridecheck_dark');
  const isDark = stored === null ? true : stored === '1';
  if (isDark) {
    document.body.classList.add('dark');
    updateDarkIcon(true);
  }
  $('btnDark').addEventListener('click', () => {
    const isDark = document.body.classList.toggle('dark');
    localStorage.setItem('ridecheck_dark', isDark ? '1' : '0');
    updateDarkIcon(isDark);
  });
}

function updateDarkIcon(isDark) {
  const btn = $('btnDark');
  // Moon icon for light mode (click to go dark), sun icon for dark mode (click to go light)
  btn.innerHTML = isDark
    ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`
    : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
}

function updateSaveButton() {
  const postal  = $('postalInput').value.trim();
  const label   = appState.geo?.label || '';
  const saved   = getSaved();
  const isSaved = saved.some(s =>
    s.postal === postal.toUpperCase() ||
    s.postal === postal ||
    s.label  === label
  );
  const btn = $('btnSave');
  if (btn) {
    btn.classList.toggle('saved', isSaved);
    btn.textContent = isSaved ? 'Saved ✓' : 'Save';
  }
}

// ─── SAVED LOCATIONS ──────────────────────────────────────────
function renderSavedLocations() {
  const saved = getSaved();
  const section = $('savedSection');
  const list = $('savedList');
  if (!saved.length) { section.classList.add('hidden'); return; }
  section.classList.remove('hidden');
  list.innerHTML = saved.map((s, i) => `
    <div class="saved-item" data-postal="${escHtml(s.postal)}">
      <div class="saved-item-left">
        <span class="saved-item-icon">📍</span>
        <div>
          <div class="saved-item-name">${escHtml(s.city || s.label)}</div>
          <div class="saved-item-code">${escHtml(s.postal)}</div>
        </div>
      </div>
      <button class="saved-item-del" data-index="${i}" aria-label="Remove">✕</button>
    </div>
  `).join('');

  list.querySelectorAll('.saved-item').forEach(el => {
    el.addEventListener('click', e => {
      if (e.target.closest('.saved-item-del')) return;
      $('postalInput').value = el.dataset.postal;
      runCheck(el.dataset.postal);
    });
  });
  list.querySelectorAll('.saved-item-del').forEach(btn => {
    btn.addEventListener('click', () => {
      const saved = getSaved();
      saved.splice(parseInt(btn.dataset.index), 1);
      localStorage.setItem('ridecheck_saved', JSON.stringify(saved));
      renderSavedLocations();
    });
  });
}

// ─── SEARCH FORM + AUTOCOMPLETE ──────────────────────────────
let _acDebounce = null;
let _acResults  = [];
let _acIndex    = -1;
let _acSelected = null; // { lat, lon, label, postal } from autocomplete pick

function setupSearchForm() {
  const input    = $('postalInput');
  const dropdown = $('autocompleteDropdown');
  const clearBtn = $('searchClear');

  // Show/hide clear button
  input.addEventListener('input', () => {
    clearBtn.classList.toggle('hidden', !input.value);
    $('searchHint').textContent = '';
    _acSelected = null;

    clearTimeout(_acDebounce);
    const val = input.value.trim();
    if (val.length < 2) { hideDropdown(); return; }
    _acDebounce = setTimeout(() => fetchSuggestions(val), 300);
  });

  clearBtn.addEventListener('click', () => {
    input.value = '';
    clearBtn.classList.add('hidden');
    hideDropdown();
    input.focus();
    _acSelected = null;
  });

  // Keyboard navigation
  input.addEventListener('keydown', e => {
    if (!_acResults.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      _acIndex = Math.min(_acIndex + 1, _acResults.length - 1);
      highlightItem(_acIndex);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      _acIndex = Math.max(_acIndex - 1, 0);
      highlightItem(_acIndex);
    } else if (e.key === 'Enter' && _acIndex >= 0) {
      e.preventDefault();
      selectResult(_acResults[_acIndex]);
    } else if (e.key === 'Escape') {
      hideDropdown();
    }
  });

  // Close dropdown on outside click
  document.addEventListener('click', e => {
    if (!e.target.closest('#searchForm')) hideDropdown();
  });

  $('searchForm').addEventListener('submit', async e => {
    e.preventDefault();
    hideDropdown();

    // If user picked from dropdown, use that directly
    if (_acSelected) {
      input.blur();
      await runCheckFromGeo(_acSelected);
      return;
    }

    const val = input.value.trim();
    if (val.length < 2) {
      $('searchHint').textContent = 'Please enter a city or postal code.';
      return;
    }
    $('searchHint').textContent = '';
    input.blur();
    // Free-text geocode
    await runCheckFromQuery(val);
  });
}

async function fetchSuggestions(query) {
  const dropdown = $('autocompleteDropdown');
  dropdown.classList.remove('hidden');
  dropdown.innerHTML = `<div class="autocomplete-loading"><div class="spinner"></div><span>Searching…</span></div>`;

  try {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=6&addressdetails=1&featuretype=city,town,village,postcode`;
    let data;
    try {
      const res = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'en' } }, 8000);
      if (!res.ok) throw new Error('Nominatim HTTP ' + res.status);
      data = await res.json();
    } catch (err) {
      // OpenStreetMap down or blocked: Open-Meteo's geocoder still suggests places.
      console.warn('Nominatim suggestions failed:', err);
      const places = await geocodeOpenMeteo(query, 6);
      if (query !== $('postalInput').value.trim()) return; // typed on meanwhile
      _acResults = places.map(p => ({ ...p, postal: '', icon: '🏙️', detail: [p.state, p.countryName].filter(Boolean).join(', '), displayName: p.label }));
      renderDropdown(_acResults);
      return;
    }
    _acResults = data.map(d => {
      const addr = d.address || {};
      const city = addr.city || addr.town || addr.village || addr.municipality || addr.county || d.display_name.split(',')[0].trim();
      const state = addr.state || addr.region || '';
      const country = addr.country || '';
      const postal = addr.postcode || '';
      const type = d.type || d.class || '';
      const icon = type === 'administrative' || ['city','town','village','municipality'].includes(type) ? '🏙️'
                 : postal ? '📮' : '📍';
      const detail = [state, country].filter(Boolean).join(', ');
      return { lat: parseFloat(d.lat), lon: parseFloat(d.lon), city, state, country, postal, label: [city, state, addr.country_code?.toUpperCase()].filter(Boolean).join(', '), icon, detail, displayName: d.display_name };
    });

    renderDropdown(_acResults);
  } catch {
    dropdown.innerHTML = '<div class="autocomplete-loading">Search unavailable</div>';
  }
}

function renderDropdown(results) {
  const dropdown = $('autocompleteDropdown');
  _acIndex = -1;
  if (!results.length) {
    dropdown.innerHTML = '<div class="autocomplete-loading">No results found</div>';
    return;
  }
  dropdown.innerHTML = results.map((r, i) => `
    <div class="autocomplete-item" data-index="${i}">
      <div class="autocomplete-icon">${r.icon}</div>
      <div class="autocomplete-info">
        <div class="autocomplete-name">${escHtml(r.city)}</div>
        <div class="autocomplete-detail">${escHtml(r.detail)}${r.postal ? ` · ${escHtml(r.postal)}` : ''}</div>
      </div>
    </div>
  `).join('');

  dropdown.querySelectorAll('.autocomplete-item').forEach(item => {
    item.addEventListener('mousedown', e => e.preventDefault()); // prevent blur
    item.addEventListener('click', () => {
      selectResult(_acResults[parseInt(item.dataset.index)]);
    });
  });
}

function highlightItem(index) {
  document.querySelectorAll('.autocomplete-item').forEach((el, i) => {
    el.classList.toggle('highlighted', i === index);
  });
}

function selectResult(result) {
  $('postalInput').value = result.city + (result.state ? `, ${result.state}` : '');
  $('searchClear').classList.remove('hidden');
  _acSelected = result;
  _acResults = [];
  hideDropdown();
}

function hideDropdown() {
  $('autocompleteDropdown').classList.add('hidden');
  _acResults = [];
  _acIndex = -1;
}

// Run check using a pre-resolved geo object (from autocomplete)
async function runCheckFromGeo(geo) {
  // Request-sequence guard: if the user picks another location mid-fetch, the older
  // (slower) response must not overwrite/merge into the newer one.
  const myReq = appState._reqSeq = (appState._reqSeq || 0) + 1;
  const isCurrent = () => myReq === appState._reqSeq;
  showLoading('Fetching weather & air quality…');
  try {
    $('postalInput').value = geo.city || geo.label;

    const isUS = geo.lat >= 24 && geo.lat <= 50 && geo.lon >= -125 && geo.lon <= -66;
    const [weather, airQuality, elevationM, nbm] = await Promise.all([
      fetchWeather(geo.lat, geo.lon),
      fetchAirQuality(geo.lat, geo.lon),
      fetchElevation(geo.lat, geo.lon),
      isUS ? fetchNBM(geo.lat, geo.lon) : null,
    ]);
    if (!isCurrent()) return; // superseded by a newer check
    appState.geo = geo;
    // US: NOAA's blend (NBM) for temperature / feels-like / humidity from
    // tomorrow on — measured better for the week view (see weather-merge.js).
    appState.weather    = withNBM(weather, nbm, weather.daily?.time?.[0]);
    appState._lastFetchTime = Date.now();
    appState.airQuality = airQuality;
    appState.elevationM = elevationM;

    // NWS (US only) now supplies just the DAILY summary — the week's icons and
    // air-temp hi/lo. Its hourly feed is no longer overlaid: weather comes as
    // text ("Chance Rain" read as rain falling, thunder dropped from "Chance
    // Showers And Thunderstorms"), wind as a range's top number, and no gusts.
    // Its current-hour override is gone too: Open-Meteo's own current
    // conditions had the lower temperature error for "right now".
    if (isUS) {
      try {
        const nws = await fetchNWSForecast(geo.lat, geo.lon);
        if (!isCurrent()) return; // superseded while waiting on NWS
        if (nws) {
          // Keep Open-Meteo sunrise/sunset, UV and (NBM-adjusted) feels-like
          const omSunrise = appState.weather.daily?.sunrise;
          const omSunset = appState.weather.daily?.sunset;
          const omUVMax = appState.weather.daily?.uv_index_max;
          const omApparentMax = appState.weather.daily?.apparent_temperature_max;
          const omApparentMin = appState.weather.daily?.apparent_temperature_min;

          appState.weather.daily = { ...appState.weather.daily, ...nws.daily };

          if (omSunrise) appState.weather.daily.sunrise = omSunrise;
          if (omSunset) appState.weather.daily.sunset = omSunset;
          if (omUVMax) appState.weather.daily.uv_index_max = omUVMax;
          // NWS daily has no real feels-like — fetchNWSForecast() fills
          // apparent_temperature_max/min with a copy of temperature_2m_max/min.
          if (omApparentMax) appState.weather.daily.apparent_temperature_max = omApparentMax;
          if (omApparentMin) appState.weather.daily.apparent_temperature_min = omApparentMin;
        }
      } catch(e) { console.warn('NWS daily failed:', e); }
    }

    if (!isCurrent()) return; // superseded — let the newer check own the UI
    hideLoading();
    // Only switch to app view if still on search screen
    if (!$('screenApp')?.classList.contains('active')) {
      switchToApp(geo);
    } else {
      showPlace(geo);
    }
    renderAll();
  } catch (err) {
    console.error(err);
    checkFailed("Couldn't get the forecast. Check your connection, then tap Check conditions to try again.");
  }
}

// A check that didn't make it: clear both spinners (the overlay, and the
// "Loading Chicago…" one a reopened app shows on the search screen) and say
// what to do. Leaving either spinning reads as the app being stuck.
function checkFailed(msg) {
  hideLoading();
  $('searchReturning')?.classList.add('hidden');
  $('searchHint').textContent = msg;
  // Already looking at a forecast (picked another city, or a refresh): the
  // search screen's hint is out of sight, so say it here. The forecast on
  // screen stays, with its name.
  if ($('screenApp')?.classList.contains('active')) showToast(msg.replace(', then tap Check conditions to try again', ' and try again'));
}

// Run check from free-text query (fallback if no autocomplete pick)
async function runCheckFromQuery(query) {
  showLoading('Locating…');
  let geo = null, nominatimErr = null;
  try {
    // Try as postal code first, then free text
    const isPostal = /^[A-Z0-9 -]{2,10}$/i.test(query) && query.length <= 10;
    geo = isPostal ? await geocodePostal(query) : null;
    if (!geo) geo = await geocodeFreeText(query);
  } catch (err) { nominatimErr = err; console.warn('Nominatim failed:', err); }
  // OpenStreetMap's geocoder is free and rate-limited, and phone networks share
  // addresses. When it's down, blocked or finds nothing, ask Open-Meteo's.
  if (!geo) {
    try { geo = await geocodeOpenMeteo(query); }
    catch (err) {
      console.warn('Open-Meteo geocoding failed:', err);
      if (nominatimErr) {
        checkFailed("Couldn't look that place up. Check your connection, then tap Check conditions to try again.");
        return;
      }
    }
  }
  if (!geo) {
    checkFailed('Location not found. Try a different city name.');
    return;
  }
  await runCheckFromGeo(geo);
}

async function geocodeOpenMeteo(query, count = 1) {
  const res = await fetchWithTimeout(openMeteoGeocodeUrl(query, count), {}, 8000);
  if (!res.ok) throw new Error('Open-Meteo geocoding HTTP ' + res.status);
  const places = fromOpenMeteo(await res.json());
  return count === 1 ? (places[0] || null) : places;
}

async function geocodeFreeText(query) {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=1&addressdetails=1`;
  const res = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'en' } }, 8000);
  if (!res.ok) throw new Error('Nominatim HTTP ' + res.status);
  const data = await res.json();
  if (!data.length) return null;
  const d = data[0];
  const addr = d.address || {};
  const city = addr.city || addr.town || addr.village || addr.county || d.display_name.split(',')[0].trim();
  const state = addr.state || addr.region || '';
  const country = addr.country_code?.toUpperCase() || '';
  return { lat: parseFloat(d.lat), lon: parseFloat(d.lon), city, state, country, label: [city, state, country].filter(Boolean).join(', ') };
}


// ─── MAIN ORCHESTRATOR ────────────────────────────────────────
// runCheck: used by saved locations + auto-load (accepts postal or city string).
// A place already looked up on this device goes straight to the forecast.
async function runCheck(query) {
  const place = knownPlace(query, [getLastUsed(), ...getLocationHistory(), ...getSaved()]);
  if (place) return runCheckFromGeo(place);
  return runCheckFromQuery(query);
}

// ─── BEST WINDOW ──────────────────────────────────────────────
// Ride length the window finders plan for: the entered or saved distance, else
// 25 mi (the same assumption the latest-start tip makes, and says).
function rideMins() { return estimateDuration(appState.distanceMi || 25, appState.rideType); }
function rideDistLabel() {
  const mi = appState.distanceMi || 25;
  return appState.unit === 'km' ? `${Math.round(mi * 1.60934)} km` : `${Math.round(mi)} mi`;
}

// Today's best window for the ride's length, starting from the next hour
// (src/lib/window.js). bestStart/bestEnd keep the old shape for the callers;
// `finish` is when the ride ends.
function calcBestWindow(hourly) {
  if (!hourly?.time?.length) return null;
  const ln = locationNow();
  const daily = appState.weather?.daily;
  const di = Math.max(0, daily?.time?.indexOf(ln.date) ?? 0);
  const w = bestRideWindow(hourly, { date: ln.date, sunrise: daily?.sunrise?.[di], sunset: daily?.sunset?.[di], mins: rideMins(), fromHour: ln.hour + 1, nowF: ln.hourF });
  if (!w) return null;
  const at = i => {
    const inp = hourInputs(hourly, i);
    return { time: hourly.time[i], hour: parseInt(hourly.time[i].slice(11, 13)), fl: inp.fl, wind: inp.wind, pop: inp.pop, wmo: WMO_CODES[inp.code] || { icon:'☀️', label:'Clear' } };
  };
  return { ...w, bestStart: at(w.startIdx), bestEnd: at(w.idx[w.idx.length - 1]) };
}


function renderBestWindow(hourly) {
  const card = $('bestWindowCard');
  if (!card) return;
  const result = calcBestWindow(hourly);
  if (!result || result.score < 40) {
    card.classList.remove('hidden');
    card.style.background = 'var(--surface)';
    card.style.border = '1px solid var(--border)';
    card.innerHTML = `
      <div class="best-window-icon">😔</div>
      <div class="best-window-info">
        <div class="best-window-label" style="color:var(--text-muted)">Best window today</div>
        <div class="best-window-time" style="color:var(--text);font-size:1rem;">No great window found</div>
        <div class="best-window-desc" style="color:var(--text-muted)">Conditions stay tough all day — consider riding tomorrow.</div>
      </div>
    `;
    return;
  }
  card.style.background = '';
  card.style.border = '';

  const fmt = d => (d instanceof Date ? d : new Date(d)).toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
  const startStr = fmt(result.start);
  const endStr   = fmt(result.finish);

  // Pick icon based on conditions
  const icon = result?.bestStart?.wmo?.icon || '🚲';
  const fl   = toDisplay(result.bestStart.fl);
  const windStr = toWindDisplay(result.bestStart.wind);
  const desc = result.score >= 75
    ? `${fl}${unitLabel()} · ${windStr} · looking great`
    : result.score >= 55
    ? `${fl}${unitLabel()} · ${windStr} · decent window`
    : `${fl}${unitLabel()} · ${windStr} · best available`;

  card.classList.remove('hidden');
  card.innerHTML = `
    <div class="best-window-icon">${icon}</div>
    <div class="best-window-info">
      <div class="best-window-label">Best window today</div>
      <div class="best-window-time">${startStr} – ${endStr}</div>
      <div class="best-window-desc">${desc}</div>
    </div>
  `;
}

// ─── RENDER ALL ───────────────────────────────────────────────
function renderRideTips(current, daily) {
  const el = $('rideTips');
  if (!el) return;
  if (!current) { el.setAttribute('style', 'display:none'); return; }

  const tips = [];

  // Wind strategy (only when meaningful)
  const ws = windStrategy(current.wind_speed_10m, current.wind_direction_10m);
  if (ws && ws.level !== 'calm') tips.push({ icon: '🧭', text: ws.text });

  // Latest safe start — uses the entered distance, else assumes 25 mi (shown in the text)
  const distMi = appState.distanceMi || 25;
  const durationMins = estimateDuration(distMi, appState.rideType);
  const sunsetRaw = daily?.sunset?.[0];
  const sunsetHourF = sunsetRaw ? (new Date(sunsetRaw).getHours() + new Date(sunsetRaw).getMinutes() / 60) : null;
  const ss = latestSafeStart(durationMins, sunsetHourF, locationNow().hourF);
  if (ss) {
    const suffix = appState.distanceMi ? '' : ` (${Math.round(distMi)} mi)`;
    tips.push({ icon: ss.feasible ? uiIcon('sunset', 18) : '🔦', text: ss.text + suffix });
  }

  if (!tips.length) { el.setAttribute('style', 'display:none'); return; }
  el.setAttribute('style', 'background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:12px 18px;margin-bottom:10px;display:flex;flex-direction:column;gap:8px;');
  el.innerHTML = tips.map(t =>
    `<div style="display:flex;align-items:center;gap:10px;font-size:0.9rem;color:var(--text-muted);line-height:1.4;">
      <span style="font-size:1.05rem;line-height:1;flex-shrink:0;">${t.icon}</span>
      <span>${escHtml(t.text)}</span>
    </div>`
  ).join('');
}

function renderNowcast(minutely15) {
  const el = $('precipNowcast');
  if (!el) return;
  // Snow or rain? The minutely feed is just an amount — go by the current
  // conditions and the coming hour.
  const w = appState.weather;
  const ln = locationNow();
  const nextIdx = w?.hourly?.time?.findIndex(t => t.slice(0, 10) === ln.date && parseInt(t.slice(11, 13)) === (ln.hour + 1) % 24);
  const snowy = SNOW_CODES.includes(w?.current?.weather_code) || (nextIdx >= 0 && SNOW_CODES.includes(w.hourly.weather_code?.[nextIdx]));
  const s = summarizeNowcast(minutely15, ln.wall.getTime(), { kind: snowy ? 'snow' : 'rain' });
  if (!s.hasData) { el.setAttribute('style', 'display:none'); return; }

  const icon = s.state === 'dry' ? '🚴' : weatherSvg(snowy ? 85 : s.state === 'stopping' ? 80 : 63, 22);

  let bar = '';
  if (s.peakMm > 0) {
    const bars = s.series.map(b => {
      const h = Math.max(6, Math.round((b.mm / s.peakMm) * 100));
      const op = b.mm >= 0.1 ? 1 : 0.22;
      return `<div style="flex:1;min-width:3px;height:${h}%;background:${snowy ? '#8EC5E6' : '#5AA0E0'};opacity:${op};border-radius:2px 2px 0 0;"></div>`;
    }).join('');
    bar = `<div style="margin-top:10px;">
      <div style="display:flex;align-items:flex-end;gap:3px;height:30px;">${bars}</div>
      <div style="font-size:0.68rem;color:var(--text-faint);margin-top:4px;">next 2 hrs</div>
    </div>`;
  }

  el.setAttribute('style', 'background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:14px 18px;margin-bottom:10px;');
  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;">
      <span style="font-size:1.2rem;line-height:1;color:var(--text);">${icon}</span>
      <span style="font-family:'Space Grotesk',monospace;font-size:0.95rem;font-weight:600;color:var(--text);">${escHtml(s.text)}</span>
    </div>
    ${bar}
  `;
}

function renderAll() {
  const { weather, airQuality } = appState;
  if (!weather?.current) return;
  const current = weather.current;
  const wmo = WMO_CODES[current.weather_code] || { label:'Unknown', icon:'🌡️', rain:false };

  const renders = [
    () => {
      const { score, factors, verdict } = calcConfidence(current, weather.hourly);
      renderConfidence(verdict, factors);
      renderGlanceable(current, weather.hourly, score);
      return { score, factors };
    },
    () => renderNowcast(weather.minutely_15),
    () => renderRideTips(current, weather.daily),
    () => renderConditions(current, weather.daily, airQuality),
    () => renderHourly(weather.hourly),
    () => renderWeeklyGoal(),
    () => { renderWeekForecast(weather.daily); renderMiniOutlook(); },
    () => renderGear(),
    () => renderAfterRide(),
    () => renderLogInsights(),   // distance in context measures from this location
    () => renderBestWindow(weather.hourly),
    () => renderConditionsPills(calcConfidence(current, weather.hourly).factors),
  ];

  let ctx = {};
  const errors = [];
  for (let i = 0; i < renders.length; i++) {
    try { const r = renders[i](ctx); if (r) ctx = r; }
    catch (e) { errors.push(`Step ${i}: ${e.message}`); console.error('Render error step ' + i + ':', e); }
  }

  // Show errors visually if any
  let errEl = $('renderErrors');
  if (!errEl) {
    errEl = document.createElement('div');
    errEl.id = 'renderErrors';
    errEl.style.cssText = 'padding:8px 12px;margin:8px 0;background:#2a1010;border:1px solid #C1121F;border-radius:8px;font-size:0.75rem;color:#ff6b6b;display:none;word-break:break-all;';
    const hero = $('confidenceHero');
    if (hero) hero.parentNode.insertBefore(errEl, hero);
  }
  if (errors.length) {
    errEl.style.display = 'block';
    errEl.textContent = errors.join(' | ');
  } else {
    errEl.style.display = 'none';
  }
}

// The place a check just loaded: its name in the top bar, the place the app
// reopens to (and refreshes when you come back to it), and the top of the
// city list. Runs after every successful check — from the search screen, the
// city list or a refresh — so the name and the forecast can't disagree.
function showPlace(geo) {
  $('searchReturning')?.classList.add('hidden');
  $('topbarLocation').innerHTML = `${escHtml(geo.city || geo.label.split(',')[0])} <span style="font-size:0.65rem;opacity:0.6">▾</span>`;

  // Persist the postal/query so it can be restored
  const query = $('postalInput').value.trim();
  geo.postal = geo.postal || query;

  setLastUsed(query, geo.label);
  addToLocationHistory(geo, query);  // auto-add to history
  updateSaveButton();
  updateTimestamp();
}

function switchToApp(geo) {
  showPlace(geo);
  $('screenSearch').classList.remove('active');
  $('screenApp').classList.add('active');
  // Reset to home tab
  document.querySelectorAll('.nav-item').forEach(n => { n.classList.remove('active'); n.removeAttribute('aria-current'); });
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
  document.querySelector('.nav-item[data-tab="tabHome"]').classList.add('active'); document.querySelector('.nav-item[data-tab="tabHome"]').setAttribute('aria-current','page');
  $('tabHome').classList.add('active');
  // Reset gear result panel
  $('gearResult').classList.add('hidden');
  // Dismiss keyboard and scroll home tab to top
  document.activeElement?.blur();
  setTimeout(() => { $('tabHome').scrollTop = 0; }, 50);

  // Show weight interstitial on first visit if no weight set
  if (!localStorage.getItem('ridecheck_weight') && !localStorage.getItem('ridecheck_weight_skipped',
                    'ridecheck_history',
                    'ridecheck_weekly_goal',
                    'ridecheck_strava')) {
    setTimeout(() => showWeightInterstitial(), 800);
  }
}

// ─── GEOCODING ────────────────────────────────────────────────
async function geocodePostal(postal) {
  const url = `https://nominatim.openstreetmap.org/search?postalcode=${encodeURIComponent(postal)}&format=json&limit=1&addressdetails=1`;
  const res = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'en' } }, 8000);
  if (!res.ok) throw new Error('Nominatim HTTP ' + res.status);
  const data = await res.json();
  if (!data.length) return null;
  const d = data[0];
  const addr = d.address || {};
  const city = addr.city || addr.town || addr.village || addr.county || d.display_name.split(',')[0].trim();
  const state = addr.state || addr.region || '';
  const country = addr.country_code?.toUpperCase() || '';
  return {
    lat: parseFloat(d.lat), lon: parseFloat(d.lon),
    city, state, country,
    label: [city, state, country].filter(Boolean).join(', '),
  };
}

// ─── WEATHER ──────────────────────────────────────────────────

// ── NWS API (US locations) ──

async function fetchNWSForecast(lat, lon) {
  try {
    const pr = await fetchWithTimeout('https://api.weather.gov/points/' + lat.toFixed(4) + ',' + lon.toFixed(4), { headers: { 'User-Agent': 'RideCheck Cycling App (ridecheckforvampires.netlify.app)' } }, 8000);
    if (!pr.ok) return null;
    const pts = await pr.json();
    const hUrl = pts.properties?.forecastHourly;
    if (!hUrl) return null;
    const hr = await fetchWithTimeout(hUrl + '?units=us', { headers: { 'User-Agent': 'RideCheck Cycling App (ridecheckforvampires.netlify.app)' } }, 8000);
    if (!hr.ok) return null;
    const hd = await hr.json();
    const periods = hd.properties?.periods;
    if (!periods?.length) return null;

    const days = {};
    periods.forEach(p => {
      const dk = p.startTime.slice(0,10); // location-local calendar date, not UTC
      if (!days[dk]) days[dk]={t:[],w:[],c:[],h:[]};
      days[dk].t.push(p.temperature); days[dk].w.push(nwsWind(p.windSpeed));
      days[dk].c.push(nwsTextToWMO(p.shortForecast)); days[dk].h.push(p.relativeHumidity?.value??50);
    });
    const dt=[],tmax=[],tmin=[],wmax=[],dc=[],hmax=[];
    Object.keys(days).sort().forEach(k => {
      const d=days[k]; dt.push(k);
      tmax.push(Math.max(...d.t)); tmin.push(Math.min(...d.t));
      wmax.push(Math.max(...d.w)); hmax.push(Math.max(...d.h));
      dc.push(worstCode(d.c)); // most severe, not the highest number
    });

    return {
      daily: { time:dt, temperature_2m_max:tmax, temperature_2m_min:tmin, apparent_temperature_max:tmax, apparent_temperature_min:tmin, wind_speed_10m_max:wmax, weather_code:dc, relative_humidity_2m_max:hmax }
    };
  } catch(e) { console.warn('NWS failed:', e); return null; }
}

// NOAA National Blend of Models via Open-Meteo (CONUS only). Only the fields
// withNBM() uses; any failure just means no overlay.
async function fetchNBM(lat, lon) {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&hourly=temperature_2m,apparent_temperature,relative_humidity_2m` +
      `&daily=temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min` +
      `&models=ncep_nbm_conus&temperature_unit=fahrenheit&timezone=auto&forecast_days=8`;
    const res = await fetchWithTimeout(url, {}, 8000);
    if (!res.ok) return null;
    const data = await res.json();
    return data?.hourly?.time?.length ? data : null;
  } catch (e) { console.warn('NBM failed:', e); return null; }
}

async function fetchWeather(lat, lon) {
  const modelParam = '';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,relative_humidity_2m,precipitation,uv_index` +
    `&hourly=temperature_2m,apparent_temperature,weather_code,precipitation_probability,wind_speed_10m,wind_gusts_10m,wind_direction_10m,relative_humidity_2m,uv_index` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,precipitation_sum,wind_speed_10m_max,sunrise,sunset,uv_index_max,relative_humidity_2m_max` +
    `&minutely_15=precipitation&forecast_minutely_15=8` + // next 2 hrs (HRRR in N. America) for the next-hour nowcast
    `&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=8${modelParam}`;
  const res = await fetchWithTimeout(url, {}, 8000);
  if (!res.ok) throw new Error('Open-Meteo forecast HTTP ' + res.status);
  const data = await res.json();
  if (!data || data.error) throw new Error('Open-Meteo forecast error: ' + (data && data.reason || 'unknown'));
  return data;
}

// ─── AIR QUALITY ──────────────────────────────────────────────
async function fetchAirQuality(lat, lon) {
  // US locations: use AirNow (EPA ground sensors, most accurate)
  const isUS = lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66;
  if (isUS) {
    try {
      // Proxied through a Netlify function so the AirNow API key stays server-side.
      const anUrl = '/.netlify/functions/airnow?lat=' + lat.toFixed(4) + '&lon=' + lon.toFixed(4);
      const res = await fetchWithTimeout(anUrl, {}, 8000);
      if (res.ok) {
        const data = await res.json();
        if (data && data.length) {
          // Find the worst (highest) AQI across all pollutants
          const worst = data.reduce((max, obs) => obs.AQI > max.AQI ? obs : max, data[0]);
          // Return in the same format the app expects
          return {
            current: {
              us_aqi: worst.AQI,
              pm2_5: data.find(d => d.ParameterName === 'PM2.5')?.AQI ?? null,
              pm10: data.find(d => d.ParameterName === 'PM10')?.AQI ?? null,
            },
            _source: 'airnow'
          };
        }
      }
    } catch(e) { console.warn('AirNow failed, falling back to Open-Meteo:', e); }
  }

  // Fallback: Open-Meteo (non-US or AirNow failure)
  try {
    const url = 'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + lat + '&longitude=' + lon + '&current=us_aqi,pm2_5,pm10';
    const res = await fetchWithTimeout(url, {}, 8000);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.error) return null;
    return data;
  } catch(e) { return null; }
}

// Fetch elevation at the searched point (Open-Meteo elevation API — same origin, always works)
async function fetchElevation(lat, lon) {
  try {
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lon}`;
    const res = await fetchWithTimeout(url, {}, 8000);
    if (!res.ok) return null;
    const data = await res.json();
    return data.elevation?.[0] ?? null;
  } catch { return null; }
}

// ─── GEAR TAB ─────────────────────────────────────────────────
// ─── GEAR TAB ─────────────────────────────────────────────────
function setupGearTab() {
  // Weight now managed in Settings

  // rideType derived from bikeType on restore above

  // Restore intensity
  const savedIntensity = localStorage.getItem('ridecheck_intensity');
  if (savedIntensity) appState.intensity = savedIntensity;
  document.querySelectorAll('.ride-pill[data-intensity]').forEach(p => {
    p.classList.toggle('active', p.dataset.intensity === appState.intensity);
  });

  // Restore distance unit
  const savedDistUnit = localStorage.getItem('ridecheck_dist_unit');
  if (savedDistUnit) {
    appState.unit = savedDistUnit;
    document.querySelectorAll('.unit-btn[data-unit]').forEach(b => {
      b.classList.toggle('active', b.dataset.unit === savedDistUnit);
    });
  }

  // Restore distance value
  const savedDist = localStorage.getItem('ridecheck_distance');
  if (savedDist) {
    const distInput = $('distanceInput');
    if (distInput) distInput.value = savedDist;
    const raw = parseFloat(savedDist);
    if (!isNaN(raw) && raw > 0) {
      appState.distanceMi = appState.unit === 'km' ? raw * 0.621371 : raw;
    }
  }

  // Ride type now derived from bike type

  // Unit toggle (mi / km) — only the distance buttons; the weight and log
  // toggles share the .unit-btn class (this used to catch them too, so a tap on
  // "lb" set the distance unit to undefined and cleared every toggle).
  document.querySelectorAll('.unit-btn[data-unit]').forEach(btn => {
    btn.addEventListener('click', () => setDistUnit(btn.dataset.unit));
  });

  // Distance input
  $('distanceInput').addEventListener('input', () => updateDistanceAndRender());

  // Weight input
  $('weightInput').addEventListener('input', () => {
    const raw = parseFloat($('weightInput').value);
    if (!isNaN(raw) && raw > 0) {
      appState.weightKg = appState.weightUnit === 'lb' ? raw * 0.453592 : raw;
      localStorage.setItem('ridecheck_weight', $('weightInput').value);
      localStorage.setItem('ridecheck_weight_unit', appState.weightUnit);
    } else {
      appState.weightKg = 70;
    }
    if (appState.weather) renderGear();
  });

  // Weight unit toggle
  document.querySelectorAll('.unit-btn[data-wunit]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.unit-btn[data-wunit]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const prevUnit = appState.weightUnit;
      appState.weightUnit = btn.dataset.wunit;
      const input = $('weightInput');
      if (input.value && prevUnit !== appState.weightUnit) {
        const val = parseFloat(input.value);
        if (!isNaN(val)) {
          input.value = appState.weightUnit === 'lb'
            ? Math.round(val * 2.20462)
            : Math.round(val * 0.453592);
        }
      }
      const raw = parseFloat(input.value);
      appState.weightKg = (!isNaN(raw) && raw > 0)
        ? (appState.weightUnit === 'lb' ? raw * 0.453592 : raw)
        : 70;
      if (!isNaN(raw) && raw > 0) {
        localStorage.setItem('ridecheck_weight', $('weightInput').value);
        localStorage.setItem('ridecheck_weight_unit', appState.weightUnit);
        }
      if (appState.weather) renderGear();
    });
  });

  // Intensity pills
  document.querySelectorAll('.ride-pill[data-intensity]').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.ride-pill[data-intensity]').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      appState.intensity = pill.dataset.intensity;
      localStorage.setItem('ridecheck_intensity', appState.intensity);
      if (appState.weather) renderGear();
    });
  });

  // Bike type pills — also sets rideType for gear/fueling logic
  document.querySelectorAll('.ride-pill[data-bike]').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.ride-pill[data-bike]').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      appState.bikeType = pill.dataset.bike;
      appState.rideType = bikeTypeToRideType(appState.bikeType);
      localStorage.setItem('ridecheck_bike_type', appState.bikeType);
      localStorage.setItem('ridecheck_ride_type', appState.rideType);
      if (appState.bikeType !== 'stationary') localStorage.setItem(OUTDOOR_BIKE_KEY, appState.bikeType);
      if (appState.weather) renderGear();
      renderPrepSummary();
    });
  });

  

  // Restore bike prefs
  const savedBikeType = localStorage.getItem('ridecheck_bike_type');
  if (savedBikeType) {
    appState.bikeType = savedBikeType;
    appState.rideType = bikeTypeToRideType(savedBikeType);
    document.querySelectorAll('.ride-pill[data-bike]').forEach(p => {
      p.classList.toggle('active', p.dataset.bike === savedBikeType);
    });
  }

}

// mi / km, from Prep's pills or Settings' "Distance unit": one place, so both
// controls agree, the choice survives a reload (ridecheck_dist_unit), the ride
// distance box converts (30 mi → 48 km, not a silent 30 km), and every view
// showing a distance redraws.
function setDistUnit(unit) {
  if (unit !== 'mi' && unit !== 'km') return;
  const prev = appState.unit;
  appState.unit = unit;
  localStorage.setItem('ridecheck_dist_unit', unit);
  document.querySelectorAll('.unit-btn[data-unit]').forEach(b => b.classList.toggle('active', b.dataset.unit === unit));
  const label = $('btnDistUnit');
  if (label) label.textContent = unit;
  const input = $('distanceInput');
  if (input?.value && prev !== unit) {
    const val = parseFloat(input.value);
    if (!isNaN(val)) input.value = unit === 'km' ? Math.round(val * 1.60934) : Math.round(val * 0.621371);
  }
  updateDistanceAndRender();
  if (prev === unit) return;
  if (appState.weather) renderAll();
  renderLogStats();
  renderLogEntries();
}

function updateDistanceAndRender() {
  const raw = parseFloat($('distanceInput').value);
  if (!isNaN(raw) && raw > 0) {
    appState.distanceMi = appState.unit === 'km' ? raw * 0.621371 : raw;
    localStorage.setItem('ridecheck_distance', $('distanceInput').value);
  } else {
    appState.distanceMi = null;
    localStorage.removeItem('ridecheck_distance');
  }
  if (appState.weather) renderGear();
  renderPrepSummary();
}

function renderPrepSummary() {
  const el = $('prepSummary');
  if (!el) return;
  if (!appState.distanceMi) { el.classList.add('hidden'); return; }

  const durationMins = estimateDuration(appState.distanceMi, appState.rideType);
  const hrs = Math.floor(durationMins / 60);
  const mins = durationMins % 60;
  const durLabel = hrs > 0
    ? `${hrs}h${mins > 0 ? ` ${mins}m` : ''}`
    : `${mins}m`;
  const distLabel = appState.unit === 'km'
    ? `${Math.round(appState.distanceMi * 1.60934)} km`
    : `${Math.round(appState.distanceMi)} mi`;

  el.classList.remove('hidden');
  el.innerHTML = `
    <div>
      <div class="prep-summary-label">Planned ride</div>
      <div class="prep-summary-value">${escHtml(distLabel)}</div>
    </div>
    <div class="prep-summary-stats">
      <div class="prep-summary-stat">
        <div class="prep-summary-value">${durLabel}</div>
        <div class="prep-summary-label">est. time</div>
      </div>
      <div class="prep-summary-stat">
        <div class="prep-summary-value">${appState.rideType}</div>
        <div class="prep-summary-label">ride type</div>
      </div>
    </div>
  `;
}

// Called from renderAll and whenever ride type / duration changes
function renderGear() {
  if (!appState.weather) return;
  // With a ride plan, kit, water and fuel are for the ride's start and the hours
  // after it, not for right now (src/lib/plan.js). Indoor rides have no plan.
  const indoor = appState.rideType === 'stationary' || appState.bikeType === 'stationary';
  const plan = indoor ? null : computePlan();
  const onPlan = !!plan?.w;
  const current = onPlan ? conditionsAt(appState.weather.hourly, plan.w.startIdx) : appState.weather.current;
  const hourly  = onPlan ? hourlyFrom(appState.weather.hourly, plan.w.startIdx) : appState.weather.hourly;
  const durationMins = appState.distanceMi
    ? estimateDuration(appState.distanceMi, appState.rideType)
    : onPlan ? plan.w.mins : null;
  const duration = getDurationBucket(durationMins);
  const fuelPlan = appState.distanceMi
    ? buildFuelingPlan(current, appState.distanceMi, appState.rideType, appState.weightKg, appState.intensity, appState.bikeType, appState.elevationM)
    : null;
  // The hours the list is for: the ride's, from its start to its finish row (the
  // rows Prep's "During your ride" table shows), else the ride's length from now.
  const ride = onPlan ? {
    hours: plan.rows.length,
    later: plan.w.start.slice(0, 13) > locationWall().slice(0, 13),
    layer: layering(plan.rows),
    daylight: { fits: plan.w.fits, spareMin: plan.sunset ? Math.round((clockH(plan.sunset) - clockH(plan.w.finish)) * 60) : null },
  } : { hours: Math.max(1, Math.ceil((durationMins || 60) / 60)) };
  const items   = alignGearWithFuel(buildGearList(current, hourly, appState.rideType, duration, appState.bikeType, appState.intensity, appState.tempUnit, ride),
    fuelPlan, { indoor: appState.rideType === 'stationary' || appState.bikeType === 'stationary' });
  const gearResult = $('gearResult');
  gearResult.classList.remove('hidden');

  const grouped = {};
  items.forEach(item => {
    if (!grouped[item.cat]) grouped[item.cat] = [];
    grouped[item.cat].push(item);
  });

  gearResult.innerHTML = Object.entries(grouped).map(([cat, catItems]) => `
    <div class="gear-group">
      <div class="gear-group-label">${escHtml(cat)}</div>
      ${catItems.map(item => `
        <div class="gear-item">
          <div class="gear-item-icon">${escHtml(item.icon)}</div>
          <div class="gear-item-text">
            <div class="gear-item-name">${escHtml(item.name)}</div>
            <div class="gear-item-reason">${escHtml(item.reason)}</div>
          </div>
        </div>
      `).join('')}
    </div>
  `).join('');

  renderRidePlan(plan, items);
  renderFueling(current);
  renderNutrition(current);
  renderProfileContext(onPlan);
  // Auto-open fueling + recovery sections when distance is set
  // Update section headers with item counts
  setTimeout(() => {
    const countItems = (id) => document.querySelectorAll('#' + id + ' .gear-item').length;
    const gearN = countItems('sectionGear');
    const fuelN = countItems('sectionFueling');
    const gearS = $('sectionGear')?.querySelector('summary');
    const fuelS = $('sectionFueling')?.querySelector('summary');
    if (gearS && gearN) gearS.innerHTML = `🎽 What to wear <span class="section-count">${gearN}</span>`;
    if (fuelS && fuelN) fuelS.innerHTML = `💧 Hydration &amp; fueling <span class="section-count">${fuelN}</span>`;
  }, 50);
}

// ─── RIDE PLAN ────────────────────────────────────────────────
// Prep plans the hours you'll actually be out (src/lib/plan.js). Looking is not
// committing: the day and start chips (and "Plan it ›") only change what Prep
// shows, for this session. "Pin this ride" is the commitment: the pinned ride
// goes on Today, and once it's over Today asks how it went. A pin lapses when
// its start hour passes. (Pins saved before pinning was explicit carry no
// `pinned` flag: they were a rider looking around, so they're dropped.)
const PLAN_KEY = 'ridecheck_plan', PACK_KEY = 'ridecheck_pack';
let planView = null;   // { date, startHour } the rider is looking at in Prep, this session only
function savedPlan() {
  try { const p = JSON.parse(localStorage.getItem(PLAN_KEY) || 'null'); if (p && !p.pinned) { localStorage.removeItem(PLAN_KEY); return null; } return p; } catch { return null; }
}
function setPlan(date, startHour) { localStorage.setItem(PLAN_KEY, JSON.stringify({ date, startHour, pinned: true })); }
function viewPlan(date, startHour = null) { planView = date ? { date, startHour } : null; }

function pinnedSel() {
  const ln = locationNow(), saved = savedPlan();
  const p = resolvePlan(saved, { today: ln.date, nowHour: ln.hour });
  if (saved && !p.picked) localStorage.removeItem(PLAN_KEY);   // lapsed
  return p.picked ? { date: p.date, startHour: p.startHour } : null;
}

// The ride for a { date, startHour } selection. `canMove`: with nothing chosen,
// after today's daylight it plans tomorrow instead.
function planFor(sel, { canMove = false } = {}) {
  const W = appState.weather;
  if (!W?.hourly?.time?.length || !W.daily?.time?.length) return null;
  const H = W.hourly, D = W.daily, ln = locationNow();
  const mins = rideMins();
  const opts = date => { const di = D.time.indexOf(date); return { date, sunrise: D.sunrise?.[di], sunset: D.sunset?.[di], mins, ...(date === ln.date ? { fromHour: ln.hour + 1, nowF: ln.hourF } : {}) }; };
  let date = D.time.includes(sel.date) ? sel.date : D.time[0];
  let best = bestRideWindow(H, opts(date));
  if (!best && canMove && D.time[1]) { date = D.time[1]; best = bestRideWindow(H, opts(date)); }
  const di = D.time.indexOf(date);
  if (!best) return { date, di, none: true };
  const starts = best.fits ? rideStarts(H, opts(date)) : [];
  const w = (sel.startHour != null && starts.find(s => s.startHour === sel.startHour)) || best;
  return { date, di, w, best, starts, mins, sunset: D.sunset?.[di],
    rows: planRows(H, w), verdict: planVerdict(H, w), wet: wetAround(H, w) };
}

// What Prep shows: what the rider is looking at, else the pinned ride, else the
// best window. `pinned` when it is the pinned ride; `pinnedSel` names the pin.
function computePlan() {
  const D = appState.weather?.daily;
  if (!D?.time?.length) return null;
  const ln = locationNow(), pin = pinnedSel();
  if (planView && (!D.time.includes(planView.date) || planView.date < ln.date
    || (planView.date === ln.date && planView.startHour != null && planView.startHour <= ln.hour))) planView = null;
  const plan = planFor(planView || pin || { date: ln.date, startHour: null }, { canMove: !planView && !pin });
  if (!plan) return null;
  plan.pinnedSel = pin;
  plan.pinned = !!(pin && plan.w && plan.date === pin.date && (pin.startHour == null || pin.startHour === plan.w.startHour));
  // A pinned ride that's under way (its pin has lapsed with the start hour, or it
  // was a "Go now"): a ride today that would start before it's back can't be
  // pinned on top of it, so Prep says it's under way instead of offering a pin.
  const riding = onRide(getRideSnapshot(), appState.weather.hourly, locationWall());
  plan.riding = riding && plan.w && plan.date === ln.date && plan.w.start < riding.finish ? riding : null;
  if (plan.pinned) keepRideSnapshot(plan);
  return plan;
}

// The pinned ride, for Today.
function pinnedPlan() {
  const pin = pinnedSel();
  const plan = pin ? planFor(pin) : null;
  if (!plan?.w) return null;
  plan.pinned = true;
  keepRideSnapshot(plan);
  return plan;
}
function pinPlan(plan, { fromToday = false } = {}) {
  viewPlan(null);
  if (plan.w.now) {
    // "Go now" starts this hour, and a pin lapses once its start hour comes, so
    // this one would be gone as soon as it was saved. Leaving now means the ride
    // is under way from the tap: Today says when you're back, then asks how it went.
    const start = locationWall(), finish = addMinutes(start, plan.w.mins);
    localStorage.removeItem(PLAN_KEY);   // one pinned ride: this replaces any other
    keepRideSnapshot({ ...plan, w: { ...plan.w, start, finish } }, { fresh: true });
    showToast(`\u{1F6B4} Under way: back by ${fmtClock(finish)}`);
    return;
  }
  setPlan(plan.date, plan.w.startHour);
  keepRideSnapshot(plan, { fresh: true });
  showToast(`\u{1F4CC} Pinned: ${planDayLabel(plan.date)} ${fmtClock(plan.w.start)} \u2013 ${fmtClock(plan.w.finish)}${fromToday ? ' \u00b7 pack list in Prep' : ''}`);
}

// Today's card action: a full-width button that pins the best ride on `date`.
function pinButton(date, label) {
  return '<button class="rp-plan-btn gl-pin" data-plan-pin="' + date + '">\u{1F4CC} ' + escHtml(label) + '</button>';
}
// Today's card: open Prep (what to wear, pack and eat) on the ride, without pinning.
// `date` is the day, or 'keep' for the pinned ride.
function prepButton(date, label) {
  return '<button class="gl-go gl-prep" data-plan-go="' + date + '">\u{1F392} ' + escHtml(label) + ' \u203a</button>';
}
// The card's two actions, side by side: pin the ride, or just look at its prep.
function rideActions(date, pinLabel) {
  return '<div class="gl-actions">' + pinButton(date, pinLabel) + prepButton(date, 'Prep') + '</div>';
}
// The verdict words and colour for a plan, as the pinned line shows them.
function planVerdictHtml(plan) {
  const pv = plan.verdict;
  const pc = pv.caution ? 'var(--band-caution)' : bandColor(pv.sev);
  return '<b style="color:' + pc + '">' + escHtml(pv.caution ? `Ride with caution: ${pv.caution.label}` : verdictText(pv)) + '</b>';
}
// When today's ride is off: say what tomorrow's best ride is (times and verdict,
// so you know what you'd pin) and offer to pin it. If no ride fits before dark
// tomorrow either, open Prep on tomorrow, which says why. { text, button }.
function tomorrowAction(date) {
  const p = planFor({ date, startHour: null });
  if (p?.w?.fits && p.date === date) return {
    text: ' Tomorrow\u2019s best: <span class="gl-time">' + fmtClock(p.w.start) + ' \u2013 ' + fmtClock(p.w.finish) + '</span> \u00b7 ' + planVerdictHtml(p),
    button: rideActions(date, 'Pin tomorrow\u2019s ride'),
  };
  return { text: '', button: '<button class="gl-go" data-plan-go="' + date + '">Plan tomorrow \u203a</button>' };
}
function unpinPlan() {
  const pin = pinnedSel();
  localStorage.removeItem(PLAN_KEY);
  // Forget the ride it would have asked about, unless that ride has started.
  const snap = getRideSnapshot();
  if (pin && snap && snap.date === pin.date && snap.start > locationWall()) localStorage.removeItem(RIDE_KEY);
}

// ─── AFTER THE RIDE ───────────────────────────────────────────
// The picked ride is remembered past its start; once its finish time has gone
// by, Today asks how it went — one tap logs it with the plan's distance, time
// and conditions (or, for a ride Strava already synced, just sets the feel).
const RIDE_KEY = 'ridecheck_ride';
function getRideSnapshot() {
  try { const s = JSON.parse(localStorage.getItem(RIDE_KEY) || 'null'); return s?.pinned ? s : null; } catch { return null; }
}
// `fresh`: a new pin, so an answer to an earlier pin of the same ride ("Take it
// off Today") doesn't carry over and hide it again.
function keepRideSnapshot(plan, { fresh = false } = {}) {
  const prev = fresh ? null : getRideSnapshot();
  const snap = rideSnapshot(plan.w, {
    verdictText: plan.verdict.caution ? `Ride with caution: ${plan.verdict.caution.label}` : verdictText(plan.verdict),
    setup: { bikeType: appState.bikeType, rideType: appState.rideType, distanceMi: appState.distanceMi || null, unit: appState.unit, intensity: appState.intensity },
    startRow: plan.rows[0],
  });
  if (prev?.start === snap.start && prev.answered) snap.answered = prev.answered;
  localStorage.setItem(RIDE_KEY, JSON.stringify({ ...snap, pinned: true }));
}
function locationWall() {
  const ln = locationNow(), m = Math.min(59, Math.round((ln.hourF - ln.hour) * 60));   // 59 at most: never "14:60"
  return `${ln.date}T${String(ln.hour).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
const FEELS = [['great', '😄', 'Great'], ['good', '👍', 'Good'], ['tough', '😤', 'Tough'], ['bad', '😞', 'Bad']];

function renderAfterRide() {
  const el = $('afterRide');
  if (!el) return;
  const pr = appState.weather ? ridePrompt(getRideSnapshot(), getRideLog(), locationWall()) : null;
  if (!pr) { el.innerHTML = ''; el.style.display = 'none'; return; }
  const { snap, entry } = pr;
  const today = locationNow().date;
  const yest = new Date(Date.parse(today + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10);
  const day = snap.date === today ? 'Today' : snap.date === yest ? 'Yesterday' : new Date(snap.date + 'T12:00:00').toLocaleDateString([], { weekday: 'long' });
  const dist = mi => appState.unit === 'km' ? `${Math.round(mi * 1.60934 * 10) / 10} km` : `${Math.round(mi * 10) / 10} mi`;
  const meta = entry
    ? `${entry.source === 'strava' ? 'Synced from Strava' : 'In your log'}${entry.distanceMi ? ` · ${dist(entry.distanceMi)}` : ''}${entry.durationMins ? ` · ${hrsMins(entry.durationMins)}` : ''}`
    : `${day} ${fmtClock(snap.start)} – ${fmtClock(snap.finish)} · ${BIKE_LABEL[snap.bikeType] || cap1(snap.rideType || 'road')}${snap.distanceMi ? ` · ${dist(snap.distanceMi)}` : ''}`;
  el.style.display = 'block';
  el.innerHTML = `<div class="rp-card ar-card">
      <button class="ar-x" data-ar="skip" aria-label="I didn't ride">✕</button>
      <div class="rp-eyebrow">After your ride</div>
      <div class="ar-q">${entry ? 'How did it feel?' : `How was ${snap.date === today ? 'your' : `${day.toLowerCase() === 'yesterday' ? "yesterday's" : day + "'s"}`} ride?`}</div>
      <div class="rp-meta">${escHtml(meta)}${snap.verdict ? `<br>Forecast: ${escHtml(snap.verdict)}` : ''}</div>
      <div class="ar-feels">${FEELS.map(([k, e, l]) => `<button class="ar-feel" data-ar-feel="${k}"><span>${e}</span>${l}</button>`).join('')}</div>
      ${entry ? '' : `<div class="ar-foot"><button class="rp-link" data-ar="edit">Different distance or time?</button><button class="rp-link ar-skip" data-ar="skip">I didn't ride</button></div>`}
    </div>`;
}

function answerRide(how) {
  const snap = getRideSnapshot();
  if (!snap) return;
  snap.answered = how;
  localStorage.setItem(RIDE_KEY, JSON.stringify(snap));
}

function logPlannedRide(feel) {
  const snap = getRideSnapshot();
  const pr = ridePrompt(snap, getRideLog(), locationWall());
  if (!pr) return renderAfterRide();
  const log = getRideLog();
  let entry = pr.entry && log.find(e => e.id === pr.entry.id);
  if (entry) {
    entry.feel = feel;
    // A synced ride has no weather; keep the plan's, so "last ride like this" can use it.
    if (typeof entry.tempF !== 'number' && typeof snap.tempF === 'number') {
      const wmo = WMO_CODES[snap.code] || {};
      Object.assign(entry, { tempF: snap.tempF, weatherLabel: entry.weatherLabel || wmo.label || null });
    }
  }
  else {
    const wmo = WMO_CODES[snap.code] || {};
    entry = logEntryFromRide(snap, feel, { id: Date.now(), location: appState.geo?.label || null, icon: wmo.icon || '🚲', label: wmo.label || null });
    const at = log.findIndex(e => (e.date || '') < entry.date);   // newest first
    log.splice(at < 0 ? log.length : at, 0, entry);
  }
  saveRideLog(log);
  answerRide('logged');
  if (navigator.vibrate) navigator.vibrate(40);
  renderLogEntries();
  updateLogSubtitle();
  if (typeof renderLogStats === 'function') renderLogStats();
  if (typeof renderWeeklyGoal === 'function') renderWeeklyGoal();
  renderRecoveryCard(entry);
  const streak = calcStreak(getRideLog());
  showToast(`Ride logged${streak > 1 ? ` · 🔥 ${streak}-week streak` : ''}`);
  renderAfterRide();
}

function setupAfterRide() {
  $('afterRide')?.addEventListener('click', e => {
    const f = e.target.closest('[data-ar-feel]');
    if (f) return logPlannedRide(f.dataset.arFeel);
    const a = e.target.closest('[data-ar]');
    if (!a) return;
    if (a.dataset.ar === 'skip') { answerRide('skipped'); return renderAfterRide(); }
    if (a.dataset.ar === 'edit') { answerRide('edit'); renderAfterRide(); openLogSheet(); }
  });
  // "Not riding? Take it off Today" on the under-way line.
  document.addEventListener('click', e => {
    if (!e.target.closest('[data-ride-skip]')) return;
    answerRide('skipped');
    localStorage.removeItem(PLAN_KEY);
    showToast('Taken off Today');
    refreshPlan();
  });
}

const fmtClock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtHourOnly = t => new Date(t).toLocaleTimeString([], { hour: 'numeric' });
const clockH = t => +t.slice(11, 13) + +t.slice(14, 16) / 60;
const hrsMins = m => m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m} min`;
function planDayLabel(date, long = false) {
  const D = appState.weather?.daily?.time || [];
  if (date === D[0]) return 'Today';
  if (date === D[1]) return 'Tomorrow';
  return new Date(date + 'T12:00:00').toLocaleDateString([], long ? { weekday: 'long', month: 'short', day: 'numeric' } : { weekday: 'short' });
}
const WET_WORD = { drizzle: 'Drizzle', rain: 'Rain', snow: 'Snow', storms: 'Storms' };
const BIKE_LABEL = { road: 'Road', gravel: 'Gravel', mtb: 'MTB', commuter: 'Commuter', ebike: 'E-bike' };
// An indoor (stationary) setup has no ride plan, and the bike type sticks, so
// one trainer session used to hide the plan with no word why. Planning a ride
// switches back to the rider's outdoor bike: the last one picked, else the
// most recent outdoor bike in the log, else road.
const OUTDOOR_BIKE_KEY = 'ridecheck_outdoor_bike';
const isIndoorSetup = () => appState.rideType === 'stationary' || appState.bikeType === 'stationary';
function outdoorBike() {
  const saved = localStorage.getItem(OUTDOOR_BIKE_KEY);
  if (BIKE_LABEL[saved]) return saved;
  const last = getRideLog().filter(e => BIKE_LABEL[e?.bikeType] && typeof e.date === 'string').sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  return last ? last.bikeType : 'road';
}
function switchToOutdoorBike() {
  const bike = outdoorBike();
  document.querySelector(`.ride-pill[data-bike="${bike}"]`)?.click();
  showToast(`Switched to ${BIKE_LABEL[bike]} · Stationary is still in Prep`);
}
const INDOOR_NOTE = '<div class="gl-indoor">\u{1F3E0} Indoor setup \u00b7 <button class="gl-plan" data-plan-go="keep">Plan an outdoor ride \u203a</button></div>';
// "Last ride near 42°F: Dec 14 · 28 mi · 👍 Good — 'forgot gloves'" from the
// rider's own log (src/lib/insights.js), or '' when there's no such ride yet.
const FEEL_WORD = { great: ['😄', 'Great'], good: ['👍', 'Good'], tough: ['😤', 'Tough'], bad: ['😞', 'Bad'] };
function lastRideLikeHtml(tempF, style = '') {
  const e = lastRideLike(getRideLog(), tempF);
  if (!e) return '';
  const today = locationNow().date;
  const day = e.date.slice(0, 10) === today ? 'Today'
    : new Date(e.date).toLocaleDateString([], { month: 'short', day: 'numeric', ...(Date.now() - new Date(e.date).getTime() > 300 * 864e5 ? { year: 'numeric' } : {}) });
  const dist = e.distanceMi ? ` · ${appState.unit === 'km' ? `${Math.round(e.distanceMi * 1.60934)} km` : `${Math.round(e.distanceMi)} mi`}` : '';
  const [emoji, word] = FEEL_WORD[e.feel] || ['', e.feel];
  const note = e.notes && e.source !== 'strava' ? ` — “${escHtml(e.notes.length > 70 ? e.notes.slice(0, 68) + '…' : e.notes)}”` : '';
  return `<div class="last-like"${style ? ` style="${style}"` : ''}>Last ride near ${toDisplay(tempF)}${unitLabel()}: ${escHtml(day)}${dist} · ${emoji} ${escHtml(word)}${note}</div>`;
}

function getPack(key) {
  try { const p = JSON.parse(localStorage.getItem(PACK_KEY) || 'null'); return p?.key === key ? (p.done || {}) : {}; } catch { return {}; }
}

// ── Ride setup sheet ─────────────────────────────────────────
// "Edit" opens the setup (saved setups, bike, distance, intensity) as a sheet
// over the plan, so the change happens where the rider tapped, and the plan
// behind it updates as they go. The #setupEditor node moves into the sheet and
// back, keeping its listeners; the sheet isn't re-rendered, so typing a
// distance keeps focus.
let _setupHome = null;
const setupSheetOpen = () => !$('setupSheetOverlay')?.classList.contains('hidden');
function openSetupSheet({ focusDistance = false } = {}) {
  const ed = $('setupEditor'), body = $('setupSheetBody');
  if (!ed || !body || setupSheetOpen()) return;
  _setupHome = { parent: ed.parentNode, next: ed.nextSibling };
  body.appendChild(ed);
  ed.style.display = '';
  $('setupSheetOverlay').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  renderProfileChips();
  updateSetupSummary(computePlan());
  if (focusDistance) { const di = $('distanceInput'); di?.focus(); di?.select?.(); }
}
function closeSetupSheet() {
  if (!setupSheetOpen()) return;
  document.activeElement?.blur?.();
  const ed = $('setupEditor');
  const done = () => {
    $('setupSheetOverlay').classList.add('hidden');
    $('setupSheet').style.animation = '';
    document.body.style.overflow = '';
    if (ed && _setupHome?.parent) _setupHome.parent.insertBefore(ed, _setupHome.next);
    refreshPlan();
  };
  $('setupSheet').style.animation = 'sheetDown 0.2s ease forwards';
  setTimeout(done, 200);
}
// The sheet's footer: what the setup means for the ride, live.
function updateSetupSummary(plan) {
  const el = $('setupSheetSummary');
  if (!el || !setupSheetOpen()) return;
  const dist = `${rideDistLabel()}${appState.distanceMi ? '' : ' (assumed)'}`;
  const dur = `<b>${hrsMins(rideMins())}</b>`;
  el.innerHTML = !plan ? `${escHtml(dist)} \u2248 ${dur} on the trainer`
    : plan.none ? `${escHtml(dist)} \u2248 ${dur} \u00b7 no daylight left for it ${escHtml(planDayLabel(plan.date).toLowerCase())}`
    : plan.w.fits ? `${escHtml(dist)} \u2248 ${dur} \u00b7 ${escHtml(planDayLabel(plan.date))} <b>${fmtClock(plan.w.start)} \u2013 ${fmtClock(plan.w.finish)}</b>`
    : `${escHtml(dist)} \u2248 ${dur} \u00b7 not enough daylight ${escHtml(planDayLabel(plan.date).toLowerCase())} (longest: <b>${hrsMins(plan.w.mins)}</b>)`;
}
function setupSetupSheet() {
  $('setupSheetDone')?.addEventListener('click', closeSetupSheet);
  $('setupSheetBackdrop')?.addEventListener('click', closeSetupSheet);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && setupSheetOpen()) closeSetupSheet(); });
  // Enter in the distance box means "done typing", not "close": drop the keyboard.
  $('distanceInput')?.addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
}

// Pinning is the one commitment on this screen, so it gets the one primary
// button; pinned, it turns into a quiet "Pinned to Today · Unpin".
function pinRow(plan) {
  if (plan.riding) return `<div class="rp-pin on"><span>\u{1F6B4} Under way, back by ${fmtClock(plan.riding.finish)}</span><button class="rp-link" data-ride-skip>Take it off</button></div>`;
  if (plan.pinned) return '<div class="rp-pin on"><span>\u{1F4CC} Pinned to the Today tab</span><button class="rp-link" id="rpUnpin">Unpin</button></div>';
  const pin = plan.pinnedSel;
  const other = pin ? `${planDayLabel(pin.date)}${pin.startHour != null ? ' ' + fmtHourOnly(`${pin.date}T${String(pin.startHour).padStart(2, '0')}:00`) : ''}` : '';
  return `<button class="rp-plan-btn" id="rpPin">\u{1F4CC} Pin this ride${pin ? ' instead' : ''}</button>
    <div class="rp-pin-note">${pin ? `Replaces your pinned ride (${escHtml(other)})` : 'Puts it on the Today tab, and asks how it went after'}</div>`;
}

function renderRidePlan(plan, items) {
  const el = $('ridePlan');
  const editor = $('setupEditor');
  const hasDist = !!appState.distanceMi;
  // With a plan, the setup lives behind the header's Edit (a sheet); without
  // one (indoor, or no forecast yet) it stays on the page.
  if (editor && !setupSheetOpen()) editor.style.display = plan ? 'none' : '';
  updateSetupSummary(plan);
  renderProfileChips();   // lit chip + "This setup is saved" follow every change
  const gearSec = $('sectionGear');
  if (gearSec) gearSec.style.display = plan?.w ? 'none' : '';   // the pack list below replaces it
  if (!el) return;
  if (!plan) {
    el.innerHTML = isIndoorSetup()
      ? '<div class="rp-card"><div class="rp-eyebrow">Your ride</div><div class="rp-indoor">\u{1F3E0} Set to indoor: the gear and fueling below are for the trainer.</div><button class="rp-plan-btn" data-plan-go="keep">Plan an outdoor ride</button></div>'
      : '';
    return;
  }
  if (plan.w && !renderRidePlan._fuelOpened && $('sectionFueling')) { $('sectionFueling').open = true; renderRidePlan._fuelOpened = true; }

  const D = appState.weather.daily;
  const chip = (on, attrs, label, cls = '') => `<button class="rp-chip${cls}${on ? ' on' : ''}" ${attrs}>${label}</button>`;
  const dayChips = D.time.slice(0, 7).map(t => chip(t === plan.date, `data-plan-date="${t}" aria-pressed="${t === plan.date}"`, escHtml(planDayLabel(t)))).join('');
  const setupTxt = `${BIKE_LABEL[appState.bikeType] || cap1(appState.rideType || 'road')} · ${rideDistLabel()}${hasDist ? '' : ' assumed'} · ${cap1(appState.intensity || 'moderate')}`;
  // The whole row is the button; "Edit" (or "Set distance") says what it does.
  const setupRow = `<button class="rp-setup rp-setup-btn-row" id="rpEdit" aria-haspopup="dialog"><span class="rp-setup-txt">🚲 ${escHtml(setupTxt)}</span><span class="rp-setup-edit">${hasDist ? 'Edit' : 'Set distance'}</span></button>`;

  if (plan.none) {
    el.innerHTML = `<div class="rp-card"><div class="rp-eyebrow">Your ride</div><div class="rp-chips">${dayChips}</div>
      <div class="rp-meta" style="font-size:.86rem;color:var(--text)">No daylight left ${plan.date === D.time[0] ? 'today' : 'that day'} for ${escHtml(rideDistLabel())}. Pick another day.</div>${setupRow}</div>`;
    return;
  }

  const { w, rows } = plan, v = plan.verdict;
  const isBest = w.start === plan.best.start;
  const spare = plan.sunset ? Math.round((clockH(plan.sunset) - clockH(w.finish)) * 60) : null;
  const startChips = plan.starts.length > 1
    ? `<div class="rp-chips" aria-label="Start time">${plan.starts.map(s => chip(s.startHour === w.startHour, `data-plan-start="${s.startHour}" aria-pressed="${s.startHour === w.startHour}"`, fmtHourOnly(s.start) + (s.start === plan.best.start ? ' ★' : ''), ' sm')).join('')}</div>`
    : '';
  const header = `<div class="rp-card">
      <div class="rp-eyebrow">Your ride</div>
      <div class="rp-chips" aria-label="Day">${dayChips}</div>
      <div class="rp-when">${fmtClock(w.start)} – ${fmtClock(w.finish)}${w.now ? '<span class="rp-pill">Go now</span>' : isBest ? '<span class="rp-pill">Best window</span>' : ''}</div>
      <div class="rp-meta">${escHtml(planDayLabel(plan.date, true))} · ${hrsMins(w.mins)}${w.fits && spare != null ? ` · off the road ${hrsMins(spare)} before sunset (${fmtClock(plan.sunset)})` : ''}</div>
      ${startChips}
      ${w.fits ? '' : `<div class="rp-warn">🔦 Not enough daylight for ${escHtml(rideDistLabel())}. This is the longest ride that finishes before dark (sunset ${fmtClock(plan.sunset)}): shorten it or bring lights.</div>`}
      ${setupRow}
      ${pinRow(plan)}
    </div>`;

  const vColor = v.caution ? 'var(--band-caution)' : bandColor(v.sev);
  const suffix = v.cause ? (v.sev === 'rideable' ? v.cause : cap1(v.cause)) : '';
  const verdictCard = v.caution
    ? `<div class="rp-card" style="padding-left:20px">
        <div aria-hidden="true" style="position:absolute;top:0;bottom:0;left:0;width:6px;background:repeating-linear-gradient(135deg,var(--hazard-yellow) 0 7px,#111 7px 14px)"></div>
        <div class="rp-eyebrow" style="display:flex;align-items:center;gap:6px;color:var(--band-caution)">${HAZARD_ICON} Ride with caution</div>
        <div class="rp-big" style="color:var(--band-caution)">${escHtml(cap1(v.caution.label))}</div>
        <div style="font-size:.84rem;color:var(--text);margin-top:5px;line-height:1.4">${escHtml(hazardWhy(v.caution, hazardFmt()))}</div>
        <div style="font-size:.8rem;color:var(--text-muted);margin-top:5px">Otherwise: <b style="color:${bandColor(v.sev)}">${escHtml(otherwiseText(v))}</b></div>
        ${lastRideLikeHtml(rows[0].air)}
      </div>`
    : `<div class="rp-card" style="border-left:4px solid ${vColor}">
        <div class="rp-eyebrow">For your ride</div>
        <div class="rp-big" style="color:${vColor}">${escHtml(v.label)}</div>
        ${suffix ? `<div class="rp-suffix">${escHtml(suffix)}</div>` : ''}
        ${lastRideLikeHtml(rows[0].air)}
      </div>`;

  const windUnit = appState.tempUnit === 'C' ? 'km/h' : 'mph';
  const wn = mph => Math.round(appState.tempUnit === 'C' ? mph * 1.60934 : mph);
  const rowHtml = rows.map((r, k) => `<tr>
      <td class="rp-t">${fmtHourOnly(r.t)}${k === rows.length - 1 ? ' 🏁' : ''}</td>
      <td class="rp-ic">${weatherSvg(r.code, 18)}</td>
      <td>${toDisplay(r.air)}°</td><td>${toDisplay(r.bike)}°</td>
      <td>${wn(r.wind)} ${windDir(r.dir)?.label || ''}${r.gust > 25 ? ` <span class="rp-gust">g${wn(r.gust)}</span>` : ''}</td>
      <td>${r.pop ?? 0}%</td></tr>`).join('');
  const notes = [];
  const wb = plan.wet.before, wa = plan.wet.after;
  if (wb) notes.push(['💧', wb.justBefore
    ? `${WET_WORD[wb.kind]} until ${fmtClock(wb.until)}, right up to your start. Expect wet roads and spray.`
    : `${WET_WORD[wb.kind]} ${fmtClock(wb.from)}–${fmtClock(wb.until)}, over before you start. Roads may still be damp.`]);
  if (wa) notes.push(['🌧️', `${WET_WORD[wa.kind]} from ${fmtClock(wa.from)}, after you finish.`]);
  const ws = windStrategy(rows[0].wind, rows[0].dir);
  notes.push(['🧭', ws.text + (windSwings(rows) ? '. The wind swings round during the ride.' : '')]);
  const hoursCard = `<div class="rp-card">
      <div class="rp-sec">During your ride <span>start to finish</span></div>
      <table class="rp-table"><tr><th></th><th></th><th>Air</th><th>On bike</th><th>Wind ${windUnit}</th><th>Rain</th></tr>${rowHtml}</table>
      ${notes.map(([i, t]) => `<div class="rp-note"><i>${i}</i><span>${escHtml(t)}</span></div>`).join('')}
    </div>`;

  // Pack list: the kit engine's list for the ride's start, tick as you pack.
  const key = packKey(w), done = getPack(key);
  const lay = layering(rows);
  const dT = f => appState.tempUnit === 'C' ? Math.round(f * 5 / 9) : f;
  const range = `${toDisplay(lay.f0)}° → ${toDisplay(lay.f1)}°`;
  const vest = items.some(g => /vest|gilet/i.test(g.name));
  const layHtml = lay.kind === 'shed' ? `<b>Layer to shed · </b>Warms ${dT(lay.delta)}° on the bike by the finish (${range}). Start in ${vest ? 'the vest' : 'a layer you can pocket'} and take it off when you warm up.`
    : lay.kind === 'add' ? `<b>Layer to carry · </b>Cools ${dT(lay.delta)}° on the bike by the finish (${range}). Carry an extra layer.`
    : `Steady on the bike: ${range}. Dress for the start.`;
  const groups = [];
  items.forEach(g => { let grp = groups.find(x => x.cat === g.cat); if (!grp) groups.push(grp = { cat: g.cat, list: [] }); grp.list.push(g); });
  const nDone = items.filter(g => done[g.name]).length;
  const packCard = `<div class="rp-card">
      <div class="rp-sec">Pack list <span>${nDone} of ${items.length} packed</span></div>
      <div class="rp-prog"><div style="width:${items.length ? Math.round(100 * nDone / items.length) : 0}%"></div></div>
      <div class="rp-layer">${layHtml}</div>
      ${plan.date === D.time[1] ? '<div class="rp-tonight">🌙 Lay it out tonight and tick it off as you pack.</div>' : ''}
      ${groups.map(grp => `<div class="rp-grp">${escHtml(grp.cat)}</div>` + grp.list.map(g => `<button class="rp-item${done[g.name] ? ' done' : ''}" data-pack="${escHtml(g.name)}" aria-pressed="${!!done[g.name]}">
          <span class="rp-box">✓</span><span><span class="rp-nm">${escHtml(g.name)}</span><span class="rp-why">${escHtml(g.reason)}</span></span></button>`).join('')).join('')}
    </div>`;

  el.innerHTML = header + verdictCard + hoursCard + packCard;
  // Keep the picked day / start chip in view in its scrolling row.
  el.querySelectorAll('.rp-chips').forEach(row => {
    const on = row.querySelector('.rp-chip.on');
    if (on && (on.offsetLeft + on.offsetWidth > row.scrollLeft + row.clientWidth || on.offsetLeft < row.scrollLeft)) row.scrollLeft = on.offsetLeft - 24;
  });
}

function refreshPlan(hero = true) {
  if (!appState.weather) return;
  renderGear();
  if (hero) { const W = appState.weather; renderGlanceable(W.current, W.hourly, calcConfidence(W.current, W.hourly).score); }
}

function setupRidePlan() {
  $('tabGear')?.addEventListener('click', e => {
    const day = e.target.closest('[data-plan-date]');
    if (day) { viewPlan(day.dataset.planDate, null); return refreshPlan(false); }
    const st = e.target.closest('[data-plan-start]');
    if (st) { const p = computePlan(); if (p) viewPlan(p.date, +st.dataset.planStart); return refreshPlan(false); }
    if (e.target.closest('#rpPin')) { const p = computePlan(); if (p?.w) pinPlan(p); if (navigator.vibrate) navigator.vibrate(10); return refreshPlan(); }
    if (e.target.closest('#rpUnpin')) { unpinPlan(); showToast('Unpinned'); return refreshPlan(); }
    if (e.target.closest('#rpEdit')) return openSetupSheet({ focusDistance: !appState.distanceMi });
    const it = e.target.closest('[data-pack]');
    if (it) {
      const p = computePlan(); if (!p?.w) return;
      const key = packKey(p.w), done = getPack(key);
      done[it.dataset.pack] = !done[it.dataset.pack];
      localStorage.setItem(PACK_KEY, JSON.stringify({ key, done }));
      if (navigator.vibrate) navigator.vibrate(8);
      return refreshPlan(false);
    }
  });
  // "📌 Pin this ride" on Today's card: pin the best ride that day and stay on
  // Today, which now shows it as "📌 Your ride …" (or, for "Go now", under way).
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-plan-pin]');
    if (!b) return;
    e.preventDefault();
    const p = planFor({ date: b.dataset.planPin, startHour: null });
    if (!p?.w) return refreshPlan();
    pinPlan(p, { fromToday: true });
    if (navigator.vibrate) navigator.vibrate(10);
    refreshPlan();
  });
  // "Plan tomorrow ›" on the hero, "Plan this ride" on a day sheet, "Your ride …" on the
  // hero: open Prep on that day (or on the pinned ride) without pinning anything.
  document.addEventListener('click', e => {
    const go = e.target.closest('[data-plan-go]');
    if (!go) return;
    e.preventDefault();
    if (isIndoorSetup()) switchToOutdoorBike();
    viewPlan(go.dataset.planGo === 'keep' ? null : go.dataset.planGo, null);
    if (!$('forecastDayOverlay')?.classList.contains('hidden')) closeForecastDayDetail();
    document.querySelector('.nav-item[data-tab="tabGear"]')?.click();
    refreshPlan();
  });
}

// ─── FUELING & NUTRITION ENGINE ──────────────────────────────

// Derive estimated duration (minutes) from distance + ride type + elevation

// ── HYDRATION & FUELING (during ride) ────────────────────────

// Build a horizontal row of tappable scored-food chips (by FOOD_DB name).
function foodPickChipsHtml(names) {
  return names.map(name => {
    const f = FOOD_DB.find(fd => fd.name === name);
    if (!f) return '';
    const color = f.score >= 75 ? 'var(--green)' : f.score >= 50 ? '#E9A01A' : '#C1121F';
    const macro = f.carbs != null ? ` · ${f.carbs}g` : '';
    return '<button class="food-pick-chip" data-food="' + escHtml(f.name) + '" style="flex:0 0 auto;display:flex;align-items:center;gap:6px;padding:8px 12px;background:var(--bg);border:1px solid var(--border);border-radius:8px;cursor:pointer;-webkit-appearance:none;font-family:inherit">' +
      '<span style="font-family:var(--font-data);font-weight:700;font-size:0.85rem;color:' + color + '">' + f.score + '</span>' +
      '<span style="font-size:0.82rem;font-weight:600;color:var(--text)">' + escHtml(f.name) + macro + '</span></button>';
  }).join('');
}

// Wire food-pick chips in `container` to open the tapped food's card on the Food tab.
function wireFoodPickChips(container) {
  container?.querySelectorAll('.food-pick-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const food = FOOD_DB.find(f => f.name === btn.dataset.food);
      if (!food) return;
      document.querySelectorAll('.nav-item').forEach(n => { n.classList.remove('active'); n.removeAttribute('aria-current'); });
      document.querySelectorAll('.tab-pane').forEach(p => { p.classList.remove('active'); p.scrollTop = 0; });
      document.querySelector('.nav-item[data-tab="tabFood"]')?.classList.add('active'); document.querySelector('.nav-item[data-tab="tabFood"]')?.setAttribute('aria-current','page');
      $('tabFood')?.classList.add('active');
      renderFoodTab();
      const resultEl = $('foodTabResult');
      renderFoodResult(food, resultEl);
      setTimeout(() => resultEl?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100);
    });
  });
}

function renderFueling(cond) {
  const el = $('fuelingResult');
  if (!el) return;
  if (!appState.weather || !appState.distanceMi) {
    el.innerHTML = '<div class="empty-state">Enter a distance above to see your fueling plan.</div>';
    return;
  }

  const current = cond || appState.weather.current;
  const plan    = buildFuelingPlan(current, appState.distanceMi, appState.rideType, appState.weightKg, appState.intensity, appState.bikeType, appState.elevationM);
  if (!plan) return;

  const distLabel = appState.unit === 'km'
    ? `${Math.round(appState.distanceMi * 1.60934)} km`
    : `${Math.round(appState.distanceMi)} mi`;
  const hrsLabel = plan.durationMins >= 60
    ? `${Math.floor(plan.durationMins/60)}h ${plan.durationMins%60 > 0 ? (plan.durationMins%60)+'m' : ''}`.trim()
    : `${plan.durationMins}m`;

  el.innerHTML = `
    <div class="fueling-stats">
      <div class="nstat">
        <div class="nstat-val">${plan.waterOz} oz</div>
        <div class="nstat-label">water to drink</div>
      </div>
      <div class="nstat">
        <div class="nstat-val">${plan.carryBottles}</div>
        <div class="nstat-label">bottle${plan.carryBottles !== 1 ? 's' : ''}${plan.refillStops ? ` + ${plan.refillStops} refill${plan.refillStops !== 1 ? 's' : ''}` : ' needed'}</div>
      </div>
      <div class="nstat">
        <div class="nstat-val">${plan.totalCarbsDuring > 0 ? plan.totalCarbsDuring+'g' : '—'}</div>
        <div class="nstat-label">carbs en route</div>
      </div>
    </div>

    <div class="fueling-section-label">📍 ${distLabel} · est. ${hrsLabel}</div>
    <div class="fueling-timeline">
      ${plan.events.map((e, i) => `
        <div class="timeline-item">
          <div class="timeline-marker">
            <div class="timeline-dot ${e.dot || ''}"></div>
            ${i < plan.events.length - 1 ? '<div class="timeline-line"></div>' : ''}
          </div>
          <div class="timeline-content">
            <div class="timeline-when">${escHtml(e.when)}</div>
            <div class="timeline-what">${escHtml(e.what)}</div>
            <div class="timeline-why">${escHtml(e.why)}</div>
          </div>
        </div>
      `).join('')}
    </div>
    ${plan.totalCarbsDuring > 0 ? `<div style="margin-top:14px;">
      <div style="font-size:0.72rem;font-weight:600;color:var(--text-muted);margin-bottom:8px;">🍫 On-bike fuel — tap for the scored breakdown</div>
      <div style="display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;padding-bottom:4px;">${foodPickChipsHtml(['Energy gel', 'Energy bar', 'Banana', 'Dates', 'Clif Bloks', 'Stroopwafel'])}</div>
    </div>` : `<div style="margin-top:12px;font-size:0.8rem;color:var(--text-muted)">Under an hour: no food needed on the bike, just water.</div>`}
    <p class="fueling-note">${appState.bikeType === 'ebike' ? '⚡ E-bike: estimates reduced ~50% for assisted effort. ' : ''}Based on ${distLabel} ${appState.rideType} ride at ${airFeels(current.temperature_2m, current.apparent_temperature, appState.tempUnit)}${appState.elevationM && appState.elevationM > 800 ? ` · ${Math.round(appState.elevationM)}m elevation` : ""}. Assumes ${Math.round(appState.weightKg)}kg rider.</p>
  `;
  wireFoodPickChips(el);
}

// ── POST-RIDE NUTRITION ───────────────────────────────────────

function renderNutrition(cond) {
  const el = $('nutritionResult');
  if (!el) return;
  if (!appState.weather) { el.innerHTML = '<div class="empty-state">Search a location to see recovery plan.</div>'; return; }

  const current = cond || appState.weather.current;
  const plan    = buildNutritionPlan(current, appState.distanceMi, appState.rideType, appState.weightKg, appState.intensity, appState.bikeType, appState.elevationM);

  el.innerHTML = `
    <div class="nutrition-stats">
      <div class="nstat">
        <div class="nstat-val">${plan.caloriesBurned}</div>
        <div class="nstat-label">kcal burned</div>
      </div>
      <div class="nstat">
        <div class="nstat-val">${plan.fluidOz} oz</div>
        <div class="nstat-label">fluid to replace</div>
      </div>
      <div class="nstat">
        <div class="nstat-val">${plan.carbsG}g</div>
        <div class="nstat-label">carbs needed</div>
      </div>
      <div class="nstat">
        <div class="nstat-val">${plan.proteinG}g</div>
        <div class="nstat-label">protein target</div>
      </div>
    </div>

    <div class="nutrition-section">
      <div class="nutrition-section-label">⚡ Within 30 minutes</div>
      ${plan.immediate.map(f => `
        <div class="nutrition-item">
          <span class="nutrition-icon">${f.icon}</span>
          <div>
            <div class="nutrition-name">${escHtml(f.name)}</div>
            <div class="nutrition-detail">${escHtml(f.detail)}</div>
          </div>
        </div>`).join('')}
    </div>

    <div class="nutrition-section">
      <div class="nutrition-section-label">🍽️ Recovery meal (1–2 hrs after)</div>
      ${plan.meal.map(f => `
        <div class="nutrition-item">
          <span class="nutrition-icon">${f.icon}</span>
          <div>
            <div class="nutrition-name">${escHtml(f.name)}</div>
            <div class="nutrition-detail">${escHtml(f.detail)}</div>
          </div>
        </div>`).join('')}
    </div>

    <div style="margin-top:14px;">
      <div style="font-size:0.72rem;font-weight:600;color:var(--text-muted);margin-bottom:8px;">🏁 Recovery picks — tap for the scored breakdown</div>
      <div style="display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;padding-bottom:4px;">${foodPickChipsHtml(['Chocolate milk', 'Rice bowl', 'Chicken breast', 'Greek yogurt', 'Sweet potato', 'Berries'])}</div>
    </div>
    <p class="nutrition-note">Based on ${plan.durationMins < 60 ? plan.durationMins+'min' : Math.round(plan.durationMins/60*10)/10+'hr'} ${appState.rideType} ride at ${airFeels(current.temperature_2m, current.apparent_temperature, appState.tempUnit)}${appState.elevationM && appState.elevationM > 800 ? ` · ${Math.round(appState.elevationM)}m elevation` : ''}. Assumes ${Math.round(appState.weightKg)}kg rider.</p>
  `;
  wireFoodPickChips(el);
}

// ─── LOADING ──────────────────────────────────────────────────
function showLoading(msg) { $('loadingMsg').textContent = msg; $('loadingOverlay').classList.remove('hidden'); }
function setLoading(msg)  { $('loadingMsg').textContent = msg; }
function hideLoading()    { $('loadingOverlay').classList.add('hidden'); }

// ─── TEMPERATURE UNIT ─────────────────────────────────────────
function setupTempUnit() {
  const stored = localStorage.getItem('ridecheck_unit');
  // Settings' distance toggle used to save "mi"/"km" here, the temperature's
  // key; it was never a temperature, so clear it.
  if (stored === 'mi' || stored === 'km') localStorage.removeItem('ridecheck_unit');
  if (stored === 'C') {
    appState.tempUnit = 'C';
    $('btnTempUnit').textContent = '°C';
    $('btnTempUnit').classList.add('celsius');
  }
  $('btnTempUnit').addEventListener('click', () => {
    appState.tempUnit = appState.tempUnit === 'F' ? 'C' : 'F';
    const btn = $('btnTempUnit');
    btn.textContent = `°${appState.tempUnit}`;
    btn.classList.toggle('celsius', appState.tempUnit === 'C');
    localStorage.setItem('ridecheck_unit', appState.tempUnit);
    if (appState.weather) renderAll(); // re-render with new unit
  });

  // Distance unit toggle
  const distBtn = $('btnDistUnit');
  if (distBtn) {
    distBtn.textContent = appState.unit === 'km' ? 'km' : 'mi';
    distBtn.addEventListener('click', () => {
      setDistUnit(appState.unit === 'mi' ? 'km' : 'mi');
      showToast('Distance: ' + (appState.unit === 'km' ? 'kilometers' : 'miles'));
    });
  }

}


// ─── SAVED RIDE PROFILES ──────────────────────────────────────
function getProfiles() {
  try { return JSON.parse(localStorage.getItem('ridecheck_profiles') || '[]'); } catch { return []; }
}

// ── Saved setups ─────────────────────────────────────────────
// A setup is a bike, a distance and an intensity. Saving the same one twice is
// a no-op; tapping one applies all of it (bike included) and keeps it, so it
// survives a reload; the chip that matches the current setup is lit.
const INTENSITY_LABEL = { easy: 'Easy', moderate: 'Moderate', hard: 'Hard' };
const setupSig = x => [x.bikeType || 'road', Math.round((x.distanceMi || 0) * 10), x.unit || 'mi', x.intensity || 'moderate'].join('|');
const currentSetup = () => ({ bikeType: appState.bikeType, distanceMi: appState.distanceMi, unit: appState.unit, intensity: appState.intensity });
const setupName = x => `${BIKE_LABEL[x.bikeType] || (x.bikeType === 'stationary' ? 'Stationary' : cap1(x.rideType || 'road'))} \u00b7 ${INTENSITY_LABEL[x.intensity] || 'Moderate'}`;
const setupDist = x => x.distanceMi ? (x.unit === 'km' ? Math.round(x.distanceMi * 1.60934) + ' km' : Math.round(x.distanceMi) + ' mi') : '';

function setupProfiles() {
  renderProfileChips();
  $('btnSaveProfile')?.addEventListener('click', () => {
    if (!appState.distanceMi) { showToast('Add a distance first, then save it'); $('distanceInput')?.focus(); return; }
    const cur = currentSetup();
    const profiles = getProfiles();
    if (profiles.some(p => setupSig(p) === setupSig(cur))) { showToast('Already saved'); return; }
    const dist = parseFloat($('distanceInput')?.value);
    const wt   = parseFloat($('weightInput')?.value);
    const profile = {
      id: Date.now(), isDefault: false,
      label: buildProfileLabel(appState.rideType, appState.distanceMi, appState.unit, appState.intensity),
      rideType: appState.rideType, bikeType: appState.bikeType,
      distanceVal: dist, unit: appState.unit, distanceMi: appState.distanceMi,
      weightVal: wt || null, weightUnit: appState.weightUnit, weightKg: appState.weightKg,
      intensity: appState.intensity,
    };
    profiles.unshift(profile);
    if (profiles.length > 5) profiles.pop();
    localStorage.setItem('ridecheck_profiles', JSON.stringify(profiles));
    appState.activeProfile = profile;
    if (navigator.vibrate) navigator.vibrate(10);
    showToast(`Saved: ${setupName(profile)} \u00b7 ${setupDist(profile)}`);
    renderProfileChips();
  });
}

// Apply a saved setup: state, every control, and storage (so it sticks).
function applySetup(p) {
  appState.bikeType = p.bikeType || (p.rideType === 'commute' ? 'commuter' : p.rideType) || 'road';
  appState.rideType = bikeTypeToRideType(appState.bikeType);
  appState.unit = p.unit || 'mi';
  appState.distanceMi = p.distanceMi || null;
  appState.intensity = p.intensity || 'moderate';
  if (p.weightKg) { appState.weightKg = p.weightKg; appState.weightUnit = p.weightUnit || appState.weightUnit; }
  appState.activeProfile = p;
  document.querySelectorAll('.ride-pill[data-bike]').forEach(b => b.classList.toggle('active', b.dataset.bike === appState.bikeType));
  document.querySelectorAll('.unit-btn[data-unit]').forEach(b => b.classList.toggle('active', b.dataset.unit === appState.unit));
  document.querySelectorAll('.ride-pill[data-intensity]').forEach(b => b.classList.toggle('active', b.dataset.intensity === appState.intensity));
  const di = $('distanceInput');
  const shown = p.distanceVal || (p.distanceMi ? Math.round(appState.unit === 'km' ? p.distanceMi * 1.60934 : p.distanceMi) : '');
  if (di) di.value = shown;
  localStorage.setItem('ridecheck_bike_type', appState.bikeType);
  localStorage.setItem('ridecheck_ride_type', appState.rideType);
  if (appState.bikeType !== 'stationary') localStorage.setItem(OUTDOOR_BIKE_KEY, appState.bikeType);
  localStorage.setItem('ridecheck_dist_unit', appState.unit);
  localStorage.setItem('ridecheck_intensity', appState.intensity);
  if (shown) localStorage.setItem('ridecheck_distance', String(shown)); else localStorage.removeItem('ridecheck_distance');
}

function renderProfileChips() {
  const row = $('setupSelectRow');
  if (!row) return;
  const profiles = getProfiles();
  const curSig = setupSig(currentSetup());
  const saveBtn = $('btnSaveProfile');
  if (saveBtn) {
    const saved = appState.distanceMi && profiles.some(p => setupSig(p) === curSig);
    saveBtn.disabled = !!saved;
    saveBtn.textContent = saved ? '\u2713 This setup is saved' : '\u{1F4BE} Save as a setup';
  }
  if (!profiles.length) { row.style.display = 'none'; return; }
  row.style.display = '';

  const bikeIcon = type => ({ road: '\u{1F6B4}', gravel: '\u{1FAA8}', mtb: '\u{1F33F}', commuter: '\u{1F3D9}\uFE0F', ebike: '\u26A1', stationary: '\u{1F3E0}' }[type] || '\u{1F6B4}');
  row.innerHTML = `
    <div class="log-setups-label">Saved setups</div>
    <div class="prep-setups-scroll">
      ${profiles.map(p => {
        const dist = setupDist(p);
        const on = setupSig(p) === curSig;
        return '<button class="log-setup-chip ' + (on ? 'active' : '') + '" data-id="' + p.id + '" aria-pressed="' + on + '" style="flex-shrink:0">' +
          '<span class="log-chip-icon">' + bikeIcon(p.bikeType || p.rideType) + '</span>' +
          '<span class="log-chip-label">' + escHtml(setupName(p)) + '</span>' +
          (dist ? '<span class="log-chip-dist">' + dist + '</span>' : '') +
          '<span class="profile-chip-del" data-del="' + p.id + '" role="button" aria-label="Delete this setup">\u2715</span>' +
          '</button>';
      }).join('')}
    </div>
  `;

  row.querySelectorAll('.log-setup-chip').forEach(chip => {
    chip.addEventListener('click', e => {
      const del = e.target.closest('.profile-chip-del');
      if (del) {
        const delId = parseInt(del.dataset.del);
        const profs = getProfiles().filter(x => x.id !== delId);
        localStorage.setItem('ridecheck_profiles', JSON.stringify(profs));
        if (appState.activeProfile?.id === delId) appState.activeProfile = null;
        renderProfileChips();
        renderProfileContext();
        showToast('Setup deleted');
        return;
      }
      const p = getProfiles().find(x => x.id === parseInt(chip.dataset.id));
      if (!p) return;
      applySetup(p);
      if (navigator.vibrate) navigator.vibrate(8);
      renderProfileChips();
      if (appState.weather) renderGear();
      renderProfileContext();
    });
  });
}

// ─── ONBOARDING ───────────────────────────────────────────────
function setupOnboarding() {
  if (localStorage.getItem('ridecheck_onboarded')) return;

  const overlay = $('onboardOverlay');
  const steps   = document.querySelectorAll('.onboard-step');
  const dots    = document.querySelectorAll('.onboard-dot');
  const nextBtn = $('onboardNext');
  const skipBtn = $('onboardSkip');
  let current   = 0;

  overlay.classList.remove('hidden');

  function goTo(n) {
    steps[current].classList.remove('active');
    dots[current].classList.remove('active');
    current = n;
    steps[current].classList.add('active');
    dots[current].classList.add('active');
    nextBtn.textContent = current === steps.length - 1 ? 'Get started' : 'Next';
  }

  nextBtn.addEventListener('click', () => {
    if (current < steps.length - 1) {
      goTo(current + 1);
    } else {
      finish();
    }
  });

  skipBtn.addEventListener('click', finish);

  // Weight unit toggle in onboarding
  document.querySelectorAll('[data-owunit]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-owunit]').forEach(b => {
        b.style.background = 'transparent';
        b.style.color = 'var(--text-muted)';
        b.classList.remove('active');
      });
      btn.style.background = 'var(--green)';
      btn.style.color = '#fff';
      btn.classList.add('active');
    });
  });
  $('onboardBackdrop')?.addEventListener('click', finish);

  function finish() {
    // Save weight if entered during onboarding
    const owInput = $('onboardWeight');
    if (owInput && owInput.value) {
      const activeUnit = document.querySelector('[data-owunit].active');
      const owUnit = activeUnit ? activeUnit.dataset.owunit : 'lb';
      const raw = parseFloat(owInput.value);
      if (!isNaN(raw) && raw > 0) {
        const wKg = owUnit === 'lb' ? Math.round(raw * 0.453592) : raw;
        appState.weightKg = wKg;
        appState.weightUnit = owUnit;
        localStorage.setItem('ridecheck_weight', owInput.value);
        localStorage.setItem('ridecheck_weight_unit', owUnit);
      }
    }
    localStorage.setItem('ridecheck_onboarded', '1');
    overlay.classList.add('hidden');
  }
}

// ─── TIMESTAMP ────────────────────────────────────────────────
function updateTimestamp() {
  const el = $('topbarUpdated');
  if (!el) return;
  el.classList.remove('hidden');
  el.textContent = 'Updated just now';
  el.style.cursor = 'pointer';

  // Tap to refresh (wire once)
  if (!el._wired) {
    el._wired = true;
    el.addEventListener('click', async () => {
      if (!appState.geo) return;
      el.textContent = 'Refreshing…';
      try {
        // Use the full check path so US locations get the NWS merge (not raw Open-Meteo)
        await runCheckFromGeo(appState.geo); // showPlace() saves the fetch time
        updateTimestamp();
      } catch(e) {
        el.textContent = 'Refresh failed';
      }
    });
  }
  // Update to relative time every minute
  clearInterval(window._tsInterval);
  window._tsInterval = setInterval(() => {
    const last = getLastUsed();
    if (!last?.fetchedAt) return;
    const mins = Math.round((Date.now() - last.fetchedAt) / 60000);
    if (mins < 1)       el.textContent = 'Updated just now';
    else if (mins < 60) el.textContent = `Updated ${mins} min ago`;
    else {
      const hrs = Math.round(mins / 60);
      el.textContent = `Updated ${hrs}h ago`;
    }
  }, 60000);
}

// ─── PULL TO REFRESH ──────────────────────────────────────────
function setupPullToRefresh() { /* disabled — auto-refresh handles this */ }

function getRideLog() {
  try { return JSON.parse(localStorage.getItem('ridecheck_log') || '[]'); } catch { return []; }
}

function saveRideLog(entries) {
  localStorage.setItem('ridecheck_log', JSON.stringify(entries));
  scheduleSyncPush(); // if signed in, mirror the log to the cloud (debounced)
}

let logUnit = 'mi';
let logFeel = 'good';

function setupRideLog() {
  renderLogEntries();
  updateLogSubtitle();

  // Open sheet
  $('btnLogRide').addEventListener('click', openLogSheet);

  // Backdrop close
  $('logSheetBackdrop')?.addEventListener('click', closeLogSheet);
  $('logSheetCancel')?.addEventListener('click', closeLogSheet);
  $('logCancelBtn')?.addEventListener('click', closeLogSheet);

  // Feel pills
  document.querySelectorAll('.log-feel-btn[data-feel]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.log-feel-btn[data-feel]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      logFeel = btn.dataset.feel;
    });
  });

  // Expand for notes/bike
  $('logMoreBtn')?.addEventListener('click', () => {
    $('logExtra').classList.remove('hidden');
    $('logMoreBtn').classList.add('hidden');
    $('logBike')?.focus();
  });

  // Save - wire directly AND via delegation for robustness
  const logSaveBtn = $('logSave');
  if (logSaveBtn) {
    logSaveBtn.addEventListener('click', saveEntry);
    logSaveBtn.addEventListener('touchend', e => { e.preventDefault(); saveEntry(); });
  }
}

function openLogSheet() {
  // Reset feel to good
  logFeel = 'good';
  document.querySelectorAll('.log-feel-btn[data-feel]').forEach(b => {
    b.classList.toggle('active', b.dataset.feel === 'good');
  });

  // Hide extra fields
  $('logExtra')?.classList.add('hidden');
  $('logMoreBtn')?.classList.remove('hidden');
  if ($('logBike')) $('logBike').value = '';
  if ($('logNotes')) $('logNotes').value = '';

  // Render saved setup chips
  renderLogSetups();

  // Build summary
  renderLogPrefilled();

  // Wire summary card tap to toggle edit mode
  const card = $('logSummaryCard');
  const editEl = $('logSummaryEdit');
  const displayEl = $('logSummaryDisplay');
  if (card && !card._wired) {
    card._wired = true;
    card.addEventListener('click', e => {
      if (e.target.closest('#logSummaryEdit')) return; // don\u0027t toggle when interacting with inputs
      const isEditing = !editEl.classList.contains('hidden');
      editEl.classList.toggle('hidden', isEditing);
      displayEl.classList.toggle('hidden', !isEditing);
      card.style.cursor = isEditing ? 'pointer' : 'default';
      if (!isEditing) $('logDistance')?.focus();
    });
    $('logEditDone')?.addEventListener('click', e => {
      e.stopPropagation();
      editEl.classList.add('hidden');
      displayEl.classList.remove('hidden');
      card.style.cursor = 'pointer';
      // Update summary display with new values
      renderLogSummary();
    });
    // Unit toggle in log form
    document.querySelectorAll('.unit-btn[data-logunit]').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.unit-btn[data-logunit]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const prev = logUnit;
        logUnit = btn.dataset.logunit;
        const input = $('logDistance');
        if (input?.value && prev !== logUnit) {
          const val = parseFloat(input.value);
          if (!isNaN(val)) input.value = logUnit === 'km' ? Math.round(val * 1.60934 * 10)/10 : Math.round(val * 0.621371 * 10)/10;
        }
      });
    });
  }

  // Show sheet
  $('logSheetOverlay').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeLogSheet() {
  const sheet = $('logSheet');
  if (sheet) {
    sheet.style.animation = 'sheetDown 0.2s ease forwards';
    setTimeout(() => {
      $('logSheetOverlay').classList.add('hidden');
      sheet.style.animation = '';
      document.body.style.overflow = '';
    }, 200);
  } else {
    $('logSheetOverlay').classList.add('hidden');
    document.body.style.overflow = '';
  }
}

function renderLogPrefilled() {
  renderLogSummary();
}

function renderLogSummary() {
  const display = $('logSummaryDisplay');
  const bike   = $('logBike')?.value?.trim() || null;
  if (!display) return;

  // Pre-fill the edit fields too
  const distVal = appState.distanceMi
    ? (logUnit === 'km' ? Math.round(appState.distanceMi * 1.60934 * 10) / 10 : Math.round(appState.distanceMi * 10) / 10)
    : null;
  const durVal = appState.distanceMi ? estimateDuration(appState.distanceMi, appState.rideType) : null;
  

  // Set edit field values silently
  const distInput = $('logDistance');
  const durInput  = $('logDuration');
  if (distInput && distVal) distInput.value = distVal;
  if (durInput && durVal) durInput.value = durVal;
  if ($('logBike') && bike) $('logBike').value = bike;

  // Set unit toggle to match
  document.querySelectorAll('.unit-btn[data-logunit]').forEach(b => {
    b.classList.toggle('active', b.dataset.logunit === logUnit);
  });

  // Build summary items
  const items = [];

  if (distVal) {
    const durLabel = durVal
      ? (durVal >= 60 ? `${Math.floor(durVal/60)}h${durVal%60?` ${durVal%60}m`:''}` : `${durVal}m`)
      : null;
    items.push(`<div class="log-summary-item"><span class="log-summary-item-icon">🗺️</span><span>${distVal} ${logUnit}${durLabel ? ` · ${durLabel}` : ''}</span></div>`);
  }

  if (bike) {
    items.push(`<div class="log-summary-item"><span class="log-summary-item-icon">🚲</span><span>${escHtml(bike)}</span></div>`);
  }

  if (appState.weather?.current) {
    const c   = appState.weather.current;
    const wmo = WMO_CODES[c.weather_code] || { icon: '🌡️' };
    items.push(`<div class="log-summary-item"><span class="log-summary-item-icon">${wmo.icon}</span><span>${toDisplay(c.temperature_2m)}${unitLabel()}</span></div>`);
  }

  if (!items.length) {
    display.innerHTML = `<div class="log-summary-item" style="color:var(--text-faint)">Tap to add distance, bike &amp; notes</div>`;
  } else {
    display.innerHTML = items.join('');
  }
}


function resetLogForm() {
  $('logDistance').value = '';
  $('logDuration').value = '';
  if ($('logBike')) $('logBike').value = '';
  $('logNotes').value = '';
  logFeel = 'good';
  document.querySelectorAll('.ride-pill[data-feel]').forEach(p => {
    p.classList.toggle('active', p.dataset.feel === 'good');
  });
}

function saveEntry() {
  // Re-entrancy guard: #logSave is wired via a delegated click, a direct click,
  // and touchend — dedupe so one tap can't create two entries.
  const _t = Date.now();
  if (saveEntry._last && _t - saveEntry._last < 800) return;
  saveEntry._last = _t;
  try {
    const distVal  = parseFloat($('logDistance')?.value) || 0;
    const durVal   = parseInt($('logDuration')?.value) || 0;
    const notes    = $('logNotes')?.value?.trim() || '';
    const bikeVal  = $('logBike')?.value?.trim() || null;

    const current  = appState.weather?.current;
    const wmo      = current ? (WMO_CODES[current.weather_code] || {}) : {};

    const entry = {
      id:        Date.now(),
      date:      (function(){ const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')+'T'+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')+':00'; })(),
      bike:      bikeVal,
      bikeType:  appState.bikeType || appState.rideType || 'road',
      distanceMi: distVal ? (logUnit === 'km' ? distVal * 0.621371 : distVal) : null,
      distanceVal: distVal || null,
      distanceUnit: logUnit || 'mi',
      durationMins: durVal || null,
      feel:      logFeel || 'good',
      rideType:  appState.rideType || 'road',
      notes:     notes || null,
      location:  appState.geo?.label || null,
      tempF:     current?.temperature_2m || null,
      weatherIcon: wmo.icon || '🚲',
      weatherLabel: wmo.label || null,
    };

    const log = getRideLog();
    log.unshift(entry);
    // Safety cap only — well above any real ride history (localStorage holds thousands).
    // Previously 100, which silently dropped the oldest ride on every new log past 100.
    if (log.length > 5000) log.pop();
    saveRideLog(log);

    if (navigator.vibrate) navigator.vibrate(40);

    closeLogSheet();
    renderLogEntries();
    updateLogSubtitle();
    if (typeof renderLogStats === 'function') renderLogStats();
    if (typeof renderWeeklyGoal === 'function') renderWeeklyGoal();
    showToast('Ride logged!');
    renderRecoveryCard(entry);
  } catch(e) {
    alert('Error logging ride: ' + e.message);
    console.error('saveEntry error:', e);
  }
}

function renderLogEntries() {
  const el = $('logEntries');
  if (!el) return;
  const allLog = getRideLog();

  // Refresh the year/month nav from current data (also seeds the default year).
  renderLogTimeNav(allLog);
  // Keep Insights in lockstep with the active filter (it reads activeLogYear/Month).
  renderLogInsights();

  // Apply filters: type/feel (chip bar) AND year/month (time nav) combine.
  const log = allLog.filter(e => {
    if (['road','gravel','mtb','commute','stationary'].includes(activeLogFilter) && e.rideType !== activeLogFilter) return false;
    if (['great','good','tough','bad'].includes(activeLogFilter) && e.feel !== activeLogFilter) return false;
    const d = new Date(e.date);
    if (activeLogYear !== 'all' && activeLogYear !== null && d.getFullYear() !== activeLogYear) return false;
    if (activeLogMonth !== 'all' && d.getMonth() !== activeLogMonth) return false;
    return true;
  });

  if (!log.length) {
    el.innerHTML = allLog.length
      ? `<div class="empty-state">No rides match this filter.</div>`
      : '<div class="log-empty-state"><div class="log-empty-icon">🚴</div><div class="log-empty-title">Ready for your first ride?</div><div class="log-empty-sub">Tap "Log ride" after your next session to start tracking your history.</div></div>';
    return;
  }
  const feelEmoji = { great:'😄', good:'👍', tough:'😤', bad:'😞' };

  // Build entries with date group headers
  const now = new Date();
  const todayStr = now.toDateString();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  const yesterdayStr = yesterday.toDateString();
  const weekAgo = new Date(now); weekAgo.setDate(now.getDate() - 7);
  const twoWeeksAgo = new Date(now); twoWeeksAgo.setDate(now.getDate() - 14);
  const monthAgo = new Date(now); monthAgo.setMonth(now.getMonth() - 1);

  // A single month is selected → the list is already one month; no headers.
  const singleMonth = activeLogYear !== 'all' && activeLogYear !== null && activeLogMonth !== 'all';
  // A specific year (all months) → group by month name alone; the year is implied.
  const yearScoped = activeLogYear !== 'all' && activeLogYear !== null && activeLogMonth === 'all';

  function getGroup(date) {
    if (singleMonth) return '';
    if (yearScoped) return date.toLocaleDateString([], { month: 'long' });
    // Compare using local date only (strip time)
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const y = new Date(t); y.setDate(t.getDate() - 1);
    const diff = Math.round((t - d) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (date >= weekAgo) return 'This week';
    if (date >= twoWeeksAgo) return 'Last week';
    if (date >= monthAgo) return 'This month';
    return date.toLocaleDateString([], { month: 'long', year: 'numeric' });
  }

  let lastGroup = '';
  el.innerHTML = log.map(e => {
    const entryDate = new Date(e.date);
    const group = getGroup(entryDate);
    let groupHeader = '';
    if (group !== lastGroup) {
      lastGroup = group;
      groupHeader = `<div class="log-date-group">${group}</div>`;
    }
    return groupHeader + (function(e) {
    const date = new Date(e.date);
    const dateStr = date.toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' });
    const timeStr = date.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });

    const dist = e.distanceVal
      ? `${e.distanceVal} ${e.distanceUnit}`
      : null;
    const dur = e.durationMins
      ? (e.durationMins >= 60
          ? `${Math.floor(e.durationMins/60)}h ${e.durationMins%60 > 0 ? e.durationMins%60+'m' : ''}`.trim()
          : `${e.durationMins}m`)
      : null;
    const temp = e.tempF ? `${toDisplay(e.tempF)}${unitLabel()}` : null;

    const meta = [dist, dur, temp].filter(Boolean).join(' · ');

    return `<div class="log-entry">
      <div class="log-entry-icon">${e.weatherIcon || '🚲'}</div>
      <div class="log-entry-main" data-editid="${e.id}" style="cursor:pointer">
        <div class="log-entry-date">${escHtml(dateStr)} <span style="font-weight:400;color:var(--text-muted)">${timeStr}</span></div>
        ${meta ? `<div class="log-entry-meta">${escHtml(meta)}</div>` : ''}
        <div class="log-entry-conditions">
          ${e.feel ? `<span class="tag">${feelEmoji[e.feel] || ''} ${e.feel}</span>` : ''}
          ${e.bike ? `<span class="tag">🚲 ${escHtml(e.bike)}</span>` : e.rideType ? `<span class="tag">${escHtml(e.rideType)}</span>` : ''}
          ${e.location ? `<span class="tag">📍 ${escHtml(e.location.split(',')[0])}</span>` : ''}
        </div>
        ${e.notes ? `<div class="log-entry-notes">"${escHtml(e.notes)}"</div>` : ''}
        <div style="font-size:0.72rem;color:var(--text-faint);margin-top:4px;">Tap to edit</div>
      </div>
      <button class="log-entry-del" data-id="${e.id}" aria-label="Delete entry">✕</button>
    </div>`;
  })(e);
  }).join('');

  el.querySelectorAll('.log-entry-main[data-editid]').forEach(main => {
    main.addEventListener('click', () => {
      const entry = getRideLog().find(e => e.id === parseInt(main.dataset.editid));
      if (entry) openLogEdit(entry);
    });
  });

  el.querySelectorAll('.log-entry-del').forEach(btn => {
    let confirming = false;
    btn.addEventListener('click', e => {
      e.stopPropagation();

      if (!confirming) {
        // First tap — ask for confirmation
        confirming = true;
        btn.textContent = 'Delete?';
        btn.classList.add('confirming');
        // Auto-reset after 3 seconds if no second tap
        setTimeout(() => {
          if (confirming) {
            confirming = false;
            btn.textContent = '✕';
            btn.classList.remove('confirming');
          }
        }, 3000);
        return;
      }

      // Second tap — confirmed, animate out then delete
      confirming = false;
      const entry = btn.closest('.log-entry');
      if (entry) {
        entry.style.transition = 'opacity 0.15s, transform 0.15s';
        entry.style.opacity = '0';
        entry.style.transform = 'translateX(20px)';
        setTimeout(() => {
          const updated = getRideLog().filter(e => e.id !== parseInt(btn.dataset.id));
          saveRideLog(updated);
          renderLogEntries();
          updateLogSubtitle();
        }, 150);
      } else {
        const updated = getRideLog().filter(e => e.id !== parseInt(btn.dataset.id));
        saveRideLog(updated);
        renderLogEntries();
        updateLogSubtitle();
      }
    });
  });
}

function updateLogSubtitle() {
  const el = $('logSubtitle');
  if (!el) return;
  const log = getRideLog();
  if (!log.length) { el.textContent = ''; renderLogStats(); return; }

  const totalDist = log.reduce((s, e) => s + (e.distanceMi || 0), 0);
  const count = log.length;
  const distLabel = appState.unit === 'km'
    ? `${Math.round(totalDist * 1.60934)} km`
    : `${Math.round(totalDist)} mi`;
  el.textContent = `${count} ride${count !== 1 ? 's' : ''} · ${distLabel} total`;
  renderLogStats();
}

function renderLogInsights() {
  const el = $('logInsights');
  if (!el) return;
  const log = getRideLog();
  const fYear = (activeLogYear === null || activeLogYear === 'all') ? 'all' : activeLogYear;
  const fMonth = activeLogMonth;
  const ins = computeInsights(log, new Date(), { year: fYear, month: fMonth });
  if (!ins.totalRides) { el.setAttribute('style', 'display:none'); return; }

  const scopeLabel = fYear === 'all'
    ? 'All time'
    : (fMonth === 'all' ? `${fYear}` : `${MONTH_SHORT[fMonth]} ${fYear}`);

  const km = appState.unit === 'km';
  const conv = mi => km ? mi * 1.60934 : mi;
  const uLabel = km ? 'km' : 'mi';
  const num = n => Math.round(n).toLocaleString();

  // ── Stat tiles (magnitude headlines — not a chart) ──
  const tiles = [
    { v: num(ins.totalRides), l: 'rides' },
    { v: num(conv(ins.totalMi)), l: `${uLabel} total` },
    { v: num(conv(ins.avgMi)), l: `${uLabel} avg` },
    { v: num(conv(ins.longestMi)), l: `${uLabel} longest` },
  ].map(t =>
    `<div style="flex:1;min-width:64px;text-align:center;">
      <div style="font-family:'Space Grotesk',monospace;font-size:1.4rem;font-weight:700;color:var(--text);line-height:1.1;">${t.v}</div>
      <div style="font-size:0.68rem;color:var(--text-faint);margin-top:2px;">${t.l}</div>
    </div>`
  ).join('');

  // ── Distance in context: the total as a trip from where they ride
  // (src/lib/context.js), e.g. "That's about Chicago → Atlanta in a straight
  // line". Tapping it opens "Your miles, mapped" for the same slice of rides.
  // Home to 0.1° (about 10 km): all the line and the globe need, and what a
  // shared link carries, so the rider and whoever they text see the same numbers.
  const found = homeFor(log, [...getLocationHistory(), ...getSaved()], appState.geo);
  const home = found && { ...found, lat: Math.round(found.lat * 10) / 10, lon: Math.round(found.lon * 10) / 10 };
  const trip = distanceInContext(ins.totalMi, home);
  milesScope = trip ? { rides: ins.rides, home, trip, scopeLabel, allTime: fYear === 'all' } : null;
  const ctx = trip
    ? `<button type="button" class="log-context" id="logContext" aria-haspopup="dialog"><span class="log-context-ic" aria-hidden="true">${trip.kind === 'world' ? '\u{1F30D}' : '\u{1F5FA}\uFE0F'}</span><span class="log-context-txt">${escHtml(contextLine(trip))}</span><span class="log-context-go">Map \u203A</span></button>`
    : '';

  // ── Monthly distance — labeled bars, current month emphasized. A specific year
  // renders all 12 months in a denser "year in review" style: single-letter labels
  // and no per-bar numbers (they'd collide in 12 narrow columns; the value lives in
  // the header + tap tooltip). The rolling all-time view keeps its richer numbered bars.
  const dense = ins.scoped;
  const HUE = '#5AA0E0';
  const TRACK = 56; // px height of the bar track
  const barMax = dense ? 16 : 26;
  const gap = dense ? 3 : 6;
  const maxMi = Math.max(...ins.months.map(m => m.mi), 0);
  let chart = '';
  if (maxMi > 0) {
    const bars = ins.months.map(m => {
      const barPx = m.mi > 0 ? Math.max(dense ? 3 : 4, Math.round((m.mi / maxMi) * TRACK)) : 0;
      const valBar = m.mi > 0
        ? `<div style="position:relative;width:100%;max-width:${barMax}px;height:${barPx}px;background:${HUE};opacity:${m.isCurrent ? 1 : 0.55};border-radius:4px 4px 0 0;"></div>`
        : '';
      const topNum = dense ? '' :
        `<div style="font-size:0.62rem;font-weight:600;color:${m.isCurrent ? 'var(--text)' : 'var(--text-faint)'};height:12px;">${m.mi > 0 ? num(conv(m.mi)) : ''}</div>`;
      const label = dense ? m.label.charAt(0) : m.label;
      return `<div title="${escHtml(m.label + ': ' + num(conv(m.mi)) + ' ' + uLabel)}" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0;">
        ${topNum}
        <div style="position:relative;width:100%;height:${TRACK}px;display:flex;justify-content:center;align-items:flex-end;">
          <div style="position:absolute;left:50%;transform:translateX(-50%);bottom:0;width:100%;max-width:${barMax}px;height:${TRACK}px;background:var(--border);opacity:0.35;border-radius:4px;"></div>
          ${valBar}
        </div>
        <div style="font-size:${dense ? '0.6rem' : '0.64rem'};color:${m.isCurrent ? 'var(--text)' : 'var(--text-faint)'};font-weight:${m.isCurrent ? 700 : 400};">${escHtml(label)}</div>
      </div>`;
    }).join('');
    const yearTotalMi = ins.months.reduce((s, m) => s + m.mi, 0);
    const headerRight = dense
      ? `<span style="font-size:0.66rem;color:var(--text-faint);">${fYear} total <span style="color:var(--text);font-weight:700;">${num(conv(yearTotalMi))} ${uLabel}</span></span>`
      : `<span style="font-size:0.66rem;color:var(--text-faint);">this month <span style="color:var(--text);font-weight:700;">${num(conv(ins.thisMonthMi))} ${uLabel}</span></span>`;
    chart = `<div style="margin-top:14px;">
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;">
        <span style="font-size:0.72rem;font-weight:600;color:var(--text-muted);">Monthly distance</span>
        ${headerRight}
      </div>
      <div style="display:flex;align-items:flex-end;gap:${gap}px;">${bars}</div>
    </div>`;
  }

  // ── Rides by feel (compact summary line) ──
  const feelIcons = { great: '😄', good: '👍', tough: '😤', bad: '😞' };
  const feelParts = Object.entries(ins.byFeel).filter(([, c]) => c > 0)
    .map(([k, c]) => `${feelIcons[k]} ${c}`).join('  ·  ');
  const feel = feelParts
    ? `<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);font-size:0.8rem;color:var(--text-muted);">${feelParts}</div>`
    : '';

  el.setAttribute('style', 'background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:14px 16px;margin-bottom:12px;');
  el.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <span style="font-size:0.8rem;font-weight:700;color:var(--text);">Insights</span>
      <div style="display:flex;align-items:center;gap:8px;">
        <span style="font-size:0.7rem;font-weight:600;color:var(--text-faint);">${escHtml(scopeLabel)}</span>
        <button type="button" class="insights-share-btn" aria-label="Text these insights" title="Text these insights" style="background:var(--bg);border:1px solid var(--border);border-radius:50%;width:26px;height:26px;display:flex;align-items:center;justify-content:center;color:var(--text-muted);cursor:pointer;flex-shrink:0;-webkit-appearance:none;appearance:none;">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>
        </button>
      </div>
    </div>
    <div style="display:flex;gap:8px;">${tiles}</div>
    ${ctx}
    ${chart}
    ${feel}
  `;
}

function renderLogStats() {
  renderLogInsights();
  let el = $('logStats');
  if (!el) {
    el = document.createElement('div');
    el.id = 'logStats';
    el.className = 'log-stats-strip';
    const header = $('logHeader') || document.querySelector('.log-header');
    if (header) header.insertAdjacentElement('afterend', el);
  }

  const log = getRideLog();
  if (!log.length) { el.style.display = 'none'; return; }
  el.style.display = 'grid';

  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  monday.setHours(0,0,0,0);
  const monthAgo = new Date(now.getFullYear(), now.getMonth(), 1);

  const thisWeek  = log.filter(e => new Date(e.date) >= monday);
  const thisMonth = log.filter(e => new Date(e.date) >= monthAgo);
  const weekDist  = thisWeek.reduce((s, e) => s + (e.distanceMi || 0), 0);
  const monthDist = thisMonth.reduce((s, e) => s + (e.distanceMi || 0), 0);

  // Streak — consecutive days with at least one ride
  const rideDays = new Set(log.map(e => new Date(e.date).toDateString()));
  let streak = 0;
  const check = new Date();
  // Grace: if today hasn't been ridden yet, start counting from yesterday so the streak doesn't reset mid-day.
  if (!rideDays.has(check.toDateString())) check.setDate(check.getDate() - 1);
  while (rideDays.has(check.toDateString())) {
    streak++;
    check.setDate(check.getDate() - 1);
  }

  const fmt = mi => appState.unit === 'km'
    ? `${Math.round(mi * 1.60934)}km`
    : `${Math.round(mi)}mi`;

  el.innerHTML = `
    <div class="log-stat">
      <div class="log-stat-val">${thisWeek.length}</div>
      <div class="log-stat-label">this week</div>
    </div>
    <div class="log-stat">
      <div class="log-stat-val">${fmt(weekDist)}</div>
      <div class="log-stat-label">week dist</div>
    </div>
    <div class="log-stat">
      <div class="log-stat-val">${fmt(monthDist)}</div>
      <div class="log-stat-label">this month</div>
    </div>
    <div class="log-stat">
      <div class="log-stat-val">${streak > 0 ? '🔥 ' + streak : '—'}</div>
      <div class="log-stat-label">day streak</div>
    </div>
  `;
}

// ─── PROFILE CONTEXT BANNER ──────────────────────────────────
function renderProfileContext(onPlan = false) {
  // Find or create the context element inside the Prep tab
  let el = $('profileContext');
  if (!el) {
    el = document.createElement('div');
    el.id = 'profileContext';
    // Insert it just before the first prep-section (What to wear)
    const firstSection = document.querySelector('.prep-section');
    if (firstSection) firstSection.parentNode.insertBefore(el, firstSection);
  }

  // The ride plan already shows the setup and the ride's conditions.
  if (onPlan || !appState.activeProfile || !appState.weather) {
    el.innerHTML = '';
    el.style.display = 'none';
    return;
  }

  const current = appState.weather.current;
  const wmo = WMO_CODES[current.weather_code] || { label: 'current conditions', icon: '🌡️' };
  const temp = `${toDisplay(current.apparent_temperature)}${unitLabel()}`;
  const wind = toWindDisplay(current.wind_speed_10m);
  const p = appState.activeProfile;
  const distLabel = p.unit === 'km'
    ? `${Math.round(p.distanceMi * 1.60934)} km`
    : `${Math.round(p.distanceMi)} mi`;

  el.style.display = 'block';
  el.innerHTML = `
    <div class="profile-context-banner">
      <div class="profile-context-top">
        <span class="profile-context-title">${escHtml(p.label)} · ${distLabel} · ${wmo.icon} ${temp}</span>
      </div>
    </div>
  `;
}

function updateWeightSettingsSub() {
  const el  = $('weightSettingsSub');
  const disp = $('weightDisplay');
  const val = $('weightInput')?.value;
  if (val && parseFloat(val) > 0) {
    if (el) el.textContent = 'Used for fueling and hydration estimates';
    if (disp) disp.textContent = `${val} ${appState.weightUnit}`;
  } else {
    if (el) el.textContent = 'Tap to set — used for fueling estimates';
    if (disp) disp.textContent = '—';
  }
}

function openWeightSheet() {
  const sheet = $('weightSheetOverlay');
  if (sheet) sheet.classList.remove('hidden');
  setTimeout(() => $('weightInput')?.focus(), 300);
}

function closeWeightSheet() {
  const sheet = $('weightSheet');
  if (sheet) {
    sheet.style.animation = 'sheetDown 0.2s ease forwards';
    setTimeout(() => {
      $('weightSheetOverlay').classList.add('hidden');
      sheet.style.animation = '';
    }, 200);
  } else {
    $('weightSheetOverlay')?.classList.add('hidden');
  }
}

// ─── WEIGHT SAVED INDICATOR ──────────────────────────────────
let _weightSavedTimer = null;

function showWeightSaved(flash) {
  const tag = $('weightSavedTag');
  if (!tag) return;
  tag.classList.remove('hidden');
  if (flash) {
    tag.classList.add('flash');
    clearTimeout(_weightSavedTimer);
    _weightSavedTimer = setTimeout(() => tag.classList.remove('flash'), 1500);
  }
}

// ─── PROFILE HELPERS ─────────────────────────────────────────
function autoLoadDefaultProfile() {
  const profiles = getProfiles();
  const def = profiles.find(p => p.isDefault);
  if (!def) return;
  // Apply silently without marking chip active yet
  appState.rideType   = def.rideType;
  appState.distanceMi = def.distanceMi;
  appState.unit       = def.unit;
  appState.weightKg   = def.weightKg || 70;
  appState.weightUnit = def.weightUnit || 'lb';
  appState.intensity  = def.intensity || 'moderate';
  // Update UI
  document.querySelectorAll('.ride-pill[data-type]').forEach(p => p.classList.toggle('active', p.dataset.type === def.rideType));
  if (def.bikeType) {
    appState.bikeType = def.bikeType;
    document.querySelectorAll('.ride-pill[data-bike]').forEach(p => p.classList.toggle('active', p.dataset.bike === def.bikeType));
  }
  
  document.querySelectorAll('.ride-pill[data-intensity]').forEach(p => p.classList.toggle('active', p.dataset.intensity === def.intensity));
  document.querySelectorAll('.unit-btn[data-unit]').forEach(b => b.classList.toggle('active', b.dataset.unit === def.unit));
  document.querySelectorAll('.unit-btn[data-wunit]').forEach(b => b.classList.toggle('active', b.dataset.wunit === def.weightUnit));
  const di = $('distanceInput');
  if (di && def.distanceVal) di.value = def.distanceVal;
  const wi = $('weightInput');
  if (wi && def.weightVal) wi.value = def.weightVal;
}


function buildProfileLabel(rideType, dist, unit, intensity) {
  if (intensity && intensity !== 'moderate') return `${rideType} · ${intensity}`;
  return rideType;
}

// ─── SHARE ────────────────────────────────────────────────────
function setupShare() {
  $('btnShare')?.addEventListener('click', shareConditions);
}

function shareConditions() {
  if (!appState.weather || !appState.geo) return;
  const current = appState.weather.current;
  const wmo     = WMO_CODES[current.weather_code] || { label: 'Unknown', icon: '🌡️' };
  const { verdict: v } = calcConfidence(current, appState.weather.hourly);
  const verdict = v.caution ? `⚠️ Ride with caution: ${v.caution.label} · otherwise ${otherwiseText(v)}` : verdictText(v);
  const temp    = `${toDisplay(current.temperature_2m)}${unitLabel()}`;
  const fl      = `${toDisplay(current.apparent_temperature)}${unitLabel()}`;
  const wind    = toWindDisplay(current.wind_speed_10m);
  const wd      = windDir(current.wind_direction_10m);
  const windStr = wd ? `${wind} ${wd.label}` : wind;

  const best    = calcBestWindow(appState.weather.hourly);
  const bestStr = best && best.score >= 40
    ? `
Best window: ${new Date(best.start).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})} – ${new Date(best.finish).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}${best.fits ? '' : ` (not enough daylight for ${rideDistLabel()})`}`
    : '';

  const aqLevel = appState.airQuality?.current?.us_aqi != null
    ? (AQ_LEVELS.find(l => appState.airQuality.current.us_aqi <= l.max) || AQ_LEVELS[AQ_LEVELS.length-1]).label
    : null;

  // The same kit Today and Prep name: for the best window's start when there is one.
  const shareTier = kitAt(appState.weather.hourly, best?.startIdx, current.apparent_temperature, current.weather_code);
  const shareKit = (['freezing', 'cold'].includes(shareTier.key) ? '🧥 ' : '👕 ') + shareTier.label;

  const text = [
    `🚲 RideCheck — ${appState.geo.city}, ${appState.geo.state || appState.geo.country}`,
    verdict,
    `${wmo.icon} ${wmo.label} · ${temp} (feels ${fl})`,
    `💨 ${windStr}${aqLevel ? ` · AQ: ${aqLevel}` : ''}`,
    bestStr,
    shareKit,
  ].filter(Boolean).join('\n');

  if (navigator.share) {
    navigator.share({ title: 'RideCheck conditions', text }).catch(() => {});
  } else {
    // Fallback — copy to clipboard
    navigator.clipboard?.writeText(text).then(() => {
      showToast('Conditions copied to clipboard');
    }).catch(() => {
      showToast('Share not available on this device');
    });
  }
}

function showToast(msg) {
  let toast = $('appToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'appToast';
    toast.className = 'app-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.remove('show'), 2500);
}

// ─── LOG FILTER ───────────────────────────────────────────────
let activeLogFilter = 'all';
// Time filter. activeLogYear: null = uninitialized (defaults to the latest year
// with rides), a 4-digit number, or 'all'. activeLogMonth: 0–11 or 'all'.
let activeLogYear = null;
let activeLogMonth = 'all';

const MONTH_SHORT = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// Build the year dropdown + month chips from the log's actual dates. Years and
// months with no rides never appear, so there are no dead taps. Called from
// renderLogEntries so the nav always tracks the current data.
function renderLogTimeNav(allLog) {
  const nav = $('logTimeNav');
  if (!nav) return;

  const years = [...new Set(allLog.map(e => new Date(e.date).getFullYear()))]
    .filter(y => !isNaN(y)).sort((a, b) => b - a);

  if (!years.length) { nav.style.display = 'none'; return; }
  nav.style.display = '';
  nav.style.marginBottom = '16px'; // separate the time nav from the type/feel bar

  // Default to the most recent year on first render; heal a stale selection.
  if (activeLogYear === null) activeLogYear = years[0];
  if (activeLogYear !== 'all' && !years.includes(activeLogYear)) {
    activeLogYear = years[0]; activeLogMonth = 'all';
  }

  // Months present in the selected year (only when a specific year is chosen).
  let months = [];
  if (activeLogYear !== 'all') {
    months = [...new Set(allLog
      .filter(e => new Date(e.date).getFullYear() === activeLogYear)
      .map(e => new Date(e.date).getMonth()))]
      .filter(m => !isNaN(m)).sort((a, b) => a - b);
    if (activeLogMonth !== 'all' && !months.includes(activeLogMonth)) activeLogMonth = 'all';
  } else {
    activeLogMonth = 'all';
  }

  const yearOpts = [`<option value="all"${activeLogYear === 'all' ? ' selected' : ''}>All years</option>`]
    .concat(years.map(y => `<option value="${y}"${y === activeLogYear ? ' selected' : ''}>${y}</option>`))
    .join('');

  // Inline styles: rules in the main <style> block don't reliably apply to this
  // late-injected markup, and inline styling matches how the rest of this file
  // styles JS-rendered controls. Month chips reuse the .log-filter chip classes.
  const rowStyle = 'display:flex;align-items:center;gap:10px;margin-bottom:12px;';
  const labelStyle = 'flex:0 0 auto;font-family:var(--font-body);font-size:0.78rem;font-weight:600;color:var(--text-muted);';
  const wrapStyle = 'position:relative;display:inline-flex;align-items:center;';
  const selStyle = '-webkit-appearance:none;appearance:none;font-family:var(--font-body);'
    + 'font-size:0.82rem;font-weight:700;color:var(--text);background:var(--surface);line-height:1;'
    + 'border:1.5px solid var(--border);border-radius:20px;padding:7px 32px 7px 14px;min-height:34px;cursor:pointer;';
  const chevStyle = 'position:absolute;right:13px;top:50%;transform:translateY(-50%);'
    + 'pointer-events:none;color:var(--text-muted);font-size:0.66rem;';
  const barStyle = 'display:flex;gap:6px;overflow-x:auto;padding-bottom:2px;'
    + 'scrollbar-width:none;-webkit-overflow-scrolling:touch;';

  const monthChips = months.length
    ? `<div class="log-month-bar" id="logMonthBar" style="${barStyle}">`
      + `<button class="log-filter log-month${activeLogMonth === 'all' ? ' active' : ''}" data-month="all">All months</button>`
      + months.map(m => `<button class="log-filter log-month${m === activeLogMonth ? ' active' : ''}" data-month="${m}">${MONTH_SHORT[m]}</button>`).join('')
      + `</div>`
    : '';

  nav.innerHTML = `<div class="log-year-row" style="${rowStyle}">`
    + `<label class="log-year-label" for="logYearSelect" style="${labelStyle}">Year</label>`
    + `<span class="log-year-select-wrap" style="${wrapStyle}">`
    + `<select class="log-year-select" id="logYearSelect" aria-label="Filter rides by year" style="${selStyle}">${yearOpts}</select>`
    + `<span aria-hidden="true" style="${chevStyle}">▾</span>`
    + `</span>`
    + `</div>${monthChips}`;
}

// Snapshot the live Insights panel to a PNG and hand it to the native share
// sheet (Messages, AirDrop, etc.) so the text looks like the real view instead
// of a plain-text summary. Button lives inside the captured node, so it's
// hidden for the instant of capture rather than excluded via a second render.
async function shareInsightsImage(btn) {
  const el = $('logInsights');
  if (!el) return;
  btn.disabled = true;
  btn.style.visibility = 'hidden';
  // The short link is made while the image renders, so it adds no wait.
  const linkP = insightsShareLink().catch(() => null);
  try {
    if (document.fonts?.ready) await document.fonts.ready;
    const canvas = await html2canvas(el, { backgroundColor: null, scale: 2 });
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('capture failed');
    const file = new File([blob], 'ridecheck-insights.png', { type: 'image/png' });
    const text = insightsShareText(await linkP);
    if (text && navigator.canShare && navigator.canShare({ files: [file], text })) {
      await navigator.share({ files: [file], text });
    } else if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'RideCheck insights' });
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'ridecheck-insights.png';
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      // No share sheet here (a computer): the image downloads, and the text with
      // the globe link goes on the clipboard to paste next to it.
      if (text && navigator.clipboard?.writeText) {
        try { await navigator.clipboard.writeText(text); showToast('Image saved · text with the globe link copied'); } catch { /* clipboard blocked */ }
      }
    }
  } catch (e) {
    if (e && e.name !== 'AbortError') showToast('Could not create image');
  } finally {
    btn.style.visibility = '';
    btn.disabled = false;
  }
}

// ─── YOUR MILES, MAPPED ───────────────────────────────────────
// Tapping the Insights "That's about Chicago → Atlanta" line opens a sheet
// with the same slice of rides (src/lib/milessheet.js): a globe with the
// rider's reach, everywhere within their miles of home in a straight line,
// lines to each city passed, a replay of the season, and the cities with the
// date each was reached. The globe (src/lib/globe.js) loads the first time
// the sheet opens, so it costs nothing until then and works offline after.
// Nothing leaves the phone unless the rider texts it (insightsShareLink).
let milesScope = null;   // set by renderLogInsights: { rides, home, trip, scopeLabel, allTime }
let milesState = null;   // the mounted sheet while open
const loadGlobe = () => import('./lib/globe.js');
const milesSheetOpen = () => !$('milesSheetOverlay')?.classList.contains('hidden');

function openMilesSheet() {
  if (!milesScope || milesSheetOpen()) return;
  $('milesSheetOverlay').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  $('milesSheet').scrollTop = 0;
  milesState = mountMiles($('milesSheetBody'), {
    ...milesScope, unit: appState.unit, tempUnit: appState.tempUnit, loadGlobe,
    reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  });
  if (!milesState) closeMilesSheet();
}

function closeMilesSheet() {
  if (!milesSheetOpen()) return;
  milesState?.destroy();
  milesState = null;
  const sheet = $('milesSheet');
  sheet.style.animation = 'sheetDown 0.2s ease forwards';
  setTimeout(() => {
    $('milesSheetOverlay').classList.add('hidden');
    sheet.style.animation = '';
    document.body.style.overflow = '';
  }, 200);
}

function setupMilesSheet() {
  $('logInsights')?.addEventListener('click', e => { if (e.target.closest('#logContext')) openMilesSheet(); });
  $('milesSheetDone')?.addEventListener('click', closeMilesSheet);
  $('milesSheetBackdrop')?.addEventListener('click', closeMilesSheet);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && milesSheetOpen()) closeMilesSheet(); });
}

// The link that opens the globe for whoever gets the text: a short /r/<id>
// (the data kept on RideCheck's server, netlify/functions/reach.mjs), or with
// no connection the long /r/#… that carries the data itself
// (src/lib/sharelink.js). Null when there's no Insights line to go with it.
async function insightsShareLink() {
  if (!milesScope) return null;
  const { rides, home, trip, scopeLabel } = milesScope;
  const frag = encodeReach({ home, rides, scope: scopeLabel, unit: appState.unit, trip });
  if (!frag) return null;
  try {
    const res = await fetchWithTimeout('/.netlify/functions/reach', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ f: frag }),
    }, 3000);
    if (res.ok) {
      const { id } = await res.json();
      if (isReachId(id)) return shortReachUrl(location.origin, id);
    }
  } catch (e) { console.warn('Short link failed, sending the long one:', e); }
  return reachUrl(location.origin, frag);
}

// The text that goes with the Insights image: the total, the Insights line,
// and the globe link, last, so iMessage shows it as a preview card.
function insightsShareText(link) {
  if (!milesScope || !link) return null;
  const { rides, trip, scopeLabel } = milesScope;
  const total = rides.reduce((x, e) => x + (e.distanceMi || 0), 0);
  const dist = appState.unit === 'km' ? `${Math.round(total * 1.60934).toLocaleString()} km` : `${Math.round(total).toLocaleString()} mi`;
  const when = scopeLabel === 'All time' ? 'so far' : `in ${scopeLabel}`;
  return `${dist} of riding ${when}. ${contextLine(trip)}. Watch it on a globe: ${link}`;
}

function setupInsightsShare() {
  $('logInsights')?.addEventListener('click', e => {
    const btn = e.target.closest('.insights-share-btn');
    if (!btn) return;
    shareInsightsImage(btn);
  });
}

function setupLogFilter() {
  $('logFilterBar')?.addEventListener('click', e => {
    const btn = e.target.closest('.log-filter');
    if (!btn) return;
    activeLogFilter = btn.dataset.filter;
    document.querySelectorAll('#logFilterBar .log-filter').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    renderLogEntries();
  });

  // Year dropdown (delegated — the <select> is re-rendered each pass).
  $('logTimeNav')?.addEventListener('change', e => {
    if (e.target.id !== 'logYearSelect') return;
    activeLogYear = e.target.value === 'all' ? 'all' : parseInt(e.target.value, 10);
    activeLogMonth = 'all'; // reset month when the year changes
    renderLogEntries();
  });

  // Month chips (delegated).
  $('logTimeNav')?.addEventListener('click', e => {
    const btn = e.target.closest('.log-month');
    if (!btn) return;
    activeLogMonth = btn.dataset.month === 'all' ? 'all' : parseInt(btn.dataset.month, 10);
    renderLogEntries();
  });
}

// ─── SETTINGS ─────────────────────────────────────────────────
function setupSettings() {
  // Open settings — add gear icon to topbar (long-press on location or dedicated button)
  // Trigger via existing dark mode btn long press OR add to search screen
  // For now: add a settings item to the search screen wordmark area
  // Wire the settings from within the app via topbar long-press on location


  $('settingsBackdrop')?.addEventListener('click', closeSettings);
  $('settingsClose')?.addEventListener('click', closeSettings);

  $('settingReplayOnboarding')?.addEventListener('click', () => {
    closeSettings();
    localStorage.removeItem('ridecheck_onboarded');
    setTimeout(() => setupOnboarding(), 300);
  });

  $('settingExportLog')?.addEventListener('click', () => {
    exportLogCSV();
    closeSettings();
  });

  $('settingBackupLog')?.addEventListener('click', () => {
    exportLogJSON();
    closeSettings();
  });

  // Restore via a link or pasted JSON — iOS home-screen PWAs can't open a file
  // picker, so we don't rely on <input type=file>. A URL is fetched; anything
  // else is treated as pasted backup text.
  $('settingRestoreLog')?.addEventListener('click', async () => {
    const input = prompt('Paste a backup link (URL) or the backup text:');
    if (input == null) return;
    let text = input.trim();
    if (!text) return;
    if (/^https?:\/\//i.test(text)) {
      try {
        const res = await fetchWithTimeout(text, {}, 8000);
        if (!res.ok) { showToast('Could not open that link'); return; }
        text = await res.text();
      } catch { showToast('Could not open that link'); return; }
    }
    restoreFromText(text);
    closeSettings();
  });

  $('settingClearLog')?.addEventListener('click', () => {
    if (confirm('Delete all logged rides? This cannot be undone.')) {
      localStorage.removeItem('ridecheck_log');
      renderLogEntries();
      updateLogSubtitle();
      closeSettings();
      showToast('Ride log cleared');
    }
  });

  $('settingClearAll')?.addEventListener('click', () => {
    if (confirm('Reset everything? All saved data, profiles, and preferences will be deleted.')) {
      const keys = ['ridecheck_saved','ridecheck_last','ridecheck_log','ridecheck_profiles',
                    'ridecheck_onboarded','ridecheck_dark','ridecheck_unit','ridecheck_weight',
                    'ridecheck_weight_unit','ridecheck_ride_type','ridecheck_intensity',
                    'ridecheck_dist_unit','ridecheck_distance','ridecheck_bike_type','ridecheck_outdoor_bike',
                    'ridecheck_bike_name',
                    'ridecheck_weight_skipped',
                    'ridecheck_history',
                    'ridecheck_weekly_goal',
                    'ridecheck_strava'];
      keys.forEach(k => localStorage.removeItem(k));
      location.reload();
    }
  });
}

function openSettings() {
  $('settingsOverlay').classList.remove('hidden');
}

function closeSettings() {
  const sheet = $('settingsSheet');
  if (sheet) {
    sheet.style.animation = 'sheetDown 0.2s ease forwards';
    setTimeout(() => {
      $('settingsOverlay').classList.add('hidden');
      sheet.style.animation = '';
    }, 200);
  } else {
    $('settingsOverlay').classList.add('hidden');
  }
}

// Save a generated file. iOS Safari/PWAs ignore programmatic <a download>, so use
// the native share sheet ("Save to Files"/AirDrop) when files can be shared, and
// fall back to a download link on desktop. Must be called from a user gesture.
async function downloadOrShare(filename, text, mime) {
  try {
    const file = new File([text], filename, { type: mime });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return 'cancelled'; // user dismissed the sheet
    // any other error → fall through to the download path
  }
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
  return 'downloaded';
}

async function exportLogJSON() {
  const log = getRideLog();
  if (!log.length) { showToast('No rides to back up'); return; }
  const payload = JSON.stringify({ app: 'ridecheck', type: 'ridelog', version: 1, exportedAt: new Date().toISOString(), rides: log }, null, 2);
  const how = await downloadOrShare('ridecheck-backup.json', payload, 'application/json');
  if (how === 'cancelled') return;
  showToast(how === 'shared' ? 'Backup ready — choose Save to Files' : 'Backup downloaded — keep it safe');
}

function restoreFromText(text) {
  const res = parseBackup(text);
  if (!res.ok) { showToast('Import failed: ' + res.error); return; }
  const { merged, added } = mergeRides(getRideLog(), res.rides);
  saveRideLog(merged);
  renderLogEntries();
  updateLogSubtitle();
  if (typeof renderLogStats === 'function') renderLogStats();
  showToast(added ? `Restored ${added} ride${added !== 1 ? 's' : ''}` : 'No new rides (already in your log)');
}

async function exportLogCSV() {
  const log = getRideLog();
  if (!log.length) { showToast('No rides to export'); return; }
  const rows = log.map(e => [
    new Date(e.date).toLocaleString(),
    e.bike || '',
    e.rideType || '',
    e.distanceMi ? Math.round(e.distanceMi * 10) / 10 : '',
    e.durationMins || '',
    e.feel || '',
    e.location || '',
    e.tempF ? Math.round(e.tempF) : '',
    e.weatherLabel || '',
    e.notes || '',
  ]);
  const csv = [headers, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
  const how = await downloadOrShare('ridecheck-log.csv', csv, 'text/csv');
  if (how === 'cancelled') return;
  showToast(how === 'shared' ? 'CSV ready — choose Save to Files' : 'Log exported as CSV');
}

// ─── WEIGHT INTERSTITIAL ─────────────────────────────────────
function showWeightInterstitial() {
  const el = $('weightInterstitial');
  if (!el) return;
  el.classList.remove('hidden');
  setTimeout(() => $('weightInterstitialInput')?.focus(), 100);
}

function hideWeightInterstitial() {
  const el = $('weightInterstitial');
  if (el) {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s';
    setTimeout(() => {
      el.classList.add('hidden');
      el.style.opacity = '';
      el.style.transition = '';
    }, 200);
  }
}

function setupWeightInterstitial() {
  let wiUnit = 'lb';

  // Unit toggle
  document.querySelectorAll('.unit-btn[data-wiunit]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.unit-btn[data-wiunit]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const prev = wiUnit;
      wiUnit = btn.dataset.wiunit;
      const input = $('weightInterstitialInput');
      if (input?.value) {
        const val = parseFloat(input.value);
        if (!isNaN(val)) {
          input.value = wiUnit === 'kg'
            ? Math.round(val * 0.453592 * 10) / 10
            : Math.round(val * 2.20462);
        }
      }
    });
  });

  // Save
  $('weightInterstitialSave')?.addEventListener('click', () => {
    const raw = parseFloat($('weightInterstitialInput')?.value);
    if (!isNaN(raw) && raw > 0) {
      appState.weightKg   = wiUnit === 'lb' ? raw * 0.453592 : raw;
      appState.weightUnit = wiUnit;
      localStorage.setItem('ridecheck_weight', String(raw));
      localStorage.setItem('ridecheck_weight_unit', wiUnit);
      // Sync to settings sheet display
      const wInput = $('weightInput');
      if (wInput) wInput.value = raw;
      document.querySelectorAll('.unit-btn[data-wunit]').forEach(b => {
        b.classList.toggle('active', b.dataset.wunit === wiUnit);
      });
      updateWeightSettingsSub();
      if (appState.weather) renderGear();
      if (navigator.vibrate) navigator.vibrate(40);
    }
    hideWeightInterstitial();
  });

  // Allow Enter key to save
  $('weightInterstitialInput')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') $('weightInterstitialSave')?.click();
  });

  // Skip
  $('weightInterstitialSkip')?.addEventListener('click', () => {
    localStorage.setItem('ridecheck_weight_skipped',
                    'ridecheck_history',
                    'ridecheck_weekly_goal',
                    'ridecheck_strava', '1');
    hideWeightInterstitial();
  });
}

// Map bike type to ride type for gear/fueling logic
function bikeTypeToRideType(bikeType) {
  const map = { road:'road', gravel:'gravel', mtb:'mtb', commuter:'commute', ebike:'commute', stationary:'stationary' };
  return map[bikeType] || 'road';
}

// ─── LOG ENTRY EDIT ──────────────────────────────────────────
let _editingEntryId = null;
let _editUnit = 'mi';

function openLogEdit(entry) {
  _editingEntryId = entry.id;
  _editUnit = entry.distanceUnit || 'mi';

  // Populate fields
  const distInput = $('editDistance');
  if (distInput) distInput.value = entry.distanceVal || '';

  const durInput = $('editDuration');
  if (durInput) durInput.value = entry.durationMins || '';

  document.querySelectorAll('.unit-btn[data-editunit]').forEach(b => {
    b.classList.toggle('active', b.dataset.editunit === _editUnit);
  });

  document.querySelectorAll('.ride-pill[data-editfeel]').forEach(p => {
    p.classList.toggle('active', p.dataset.editfeel === (entry.feel || 'good'));
  });

  const bikeInput = $('editBike');
  if (bikeInput) bikeInput.value = entry.bike || '';

  const notesInput = $('editNotes');
  if (notesInput) notesInput.value = entry.notes || '';

  $('logEditSheetOverlay').classList.remove('hidden');
}

function closeLogEdit() {
  const sheet = $('logEditSheet');
  if (sheet) {
    sheet.style.animation = 'sheetDown 0.2s ease forwards';
    setTimeout(() => {
      $('logEditSheetOverlay').classList.add('hidden');
      sheet.style.animation = '';
      _editingEntryId = null;
    }, 200);
  } else {
    $('logEditSheetOverlay')?.classList.add('hidden');
    _editingEntryId = null;
  }
}

function setupLogEdit() {
  $('logEditSheetBackdrop')?.addEventListener('click', closeLogEdit);
  $('logEditSheetClose')?.addEventListener('click', closeLogEdit);

  // Unit toggle
  document.querySelectorAll('.unit-btn[data-editunit]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.unit-btn[data-editunit]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const prev = _editUnit;
      _editUnit = btn.dataset.editunit;
      const input = $('editDistance');
      if (input?.value) {
        const val = parseFloat(input.value);
        if (!isNaN(val)) {
          input.value = _editUnit === 'km'
            ? Math.round(val * 1.60934 * 10) / 10
            : Math.round(val * 0.621371 * 10) / 10;
        }
      }
    });
  });

  // Feel pills
  document.querySelectorAll('.ride-pill[data-editfeel]').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.ride-pill[data-editfeel]').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
    });
  });

  // Save
  $('logEditSave')?.addEventListener('click', () => {
    if (!_editingEntryId) return;
    const log = getRideLog();
    const idx = log.findIndex(e => e.id === _editingEntryId);
    if (idx === -1) { closeLogEdit(); return; }

    const distVal   = parseFloat($('editDistance').value);
    const durVal    = parseInt($('editDuration').value);
    const feel      = document.querySelector('.ride-pill[data-editfeel].active')?.dataset.editfeel || log[idx].feel;
    const bike      = $('editBike').value.trim() || null;
    const notes     = $('editNotes').value.trim() || null;

    log[idx] = {
      ...log[idx],
      distanceVal:  distVal  || null,
      distanceUnit: _editUnit,
      distanceMi:   distVal  ? (_editUnit === 'km' ? distVal * 0.621371 : distVal) : null,
      durationMins: durVal   || null,
      feel, bike, notes,
    };

    saveRideLog(log);
    if (navigator.vibrate) navigator.vibrate(40);
    closeLogEdit();
    renderLogEntries();
    updateLogSubtitle();
  });
}

// ─── LOCATION SWITCHER ───────────────────────────────────────
function setupLocationSwitcher() {
  $('topbarLocationBtn')?.addEventListener('click', openLocationSwitcher);
  $('locationSwitcherBackdrop')?.addEventListener('click', closeLocationSwitcher);
  $('locationSwitcherClose')?.addEventListener('click', closeLocationSwitcher);
}

function openLocationSwitcher() {
  const history = getLocationHistory();
  const current = appState.geo;
  const body    = $('locationSwitcherBody');
  if (!body) return;

  if (!history.length) {
    body.innerHTML = `
      <div style="text-align:center;padding:24px 16px;font-size:0.88rem;color:var(--text-muted)">
        Your searched locations will appear here.
      </div>
      <div class="loc-switch-add" id="locSwitchAdd">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
        Search a new location
      </div>`;
  } else {
    const items = history.map(h => {
      const isCurrent = current && h.label === current.label;
      const sub = [h.state, h.country].filter(Boolean).join(', ') || h.label;
      return `
        <div class="loc-switch-item ${isCurrent ? 'loc-switch-current' : ''}"
             data-label="${escHtml(h.label)}" data-postal="${escHtml(h.postal)}"
             data-lat="${h.lat}" data-lon="${h.lon}">
          <div class="loc-switch-icon">${isCurrent ? '📍' : '🕐'}</div>
          <div class="loc-switch-info">
            <div class="loc-switch-name">${escHtml(h.city || h.label)}</div>
            <div class="loc-switch-sub">${escHtml(sub)}</div>
          </div>
          ${isCurrent
            ? '<div class="loc-switch-check">✓</div>'
            : `<button class="loc-switch-del" data-label="${escHtml(h.label)}" aria-label="Remove">✕</button>`
          }
        </div>`;
    }).join('');

    body.innerHTML = items + `
      <div class="loc-switch-add" id="locSwitchAdd">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
        Search a new location
      </div>`;
  }

  // Tap to switch
  body.querySelectorAll('.loc-switch-item').forEach(item => {
    item.addEventListener('click', e => {
      if (e.target.closest('.loc-switch-del')) return;
      const label  = item.dataset.label;
      if (label === current?.label) { closeLocationSwitcher(); return; }
      closeLocationSwitcher();
      const lat = parseFloat(item.dataset.lat);
      const lon = parseFloat(item.dataset.lon);
      const hist = getLocationHistory().find(h => h.label === label);
      if (hist && lat && lon) {
        // Use cached geo — skip geocode round trip
        runCheckFromGeo({ ...hist, lat, lon });
      } else {
        $('postalInput').value = item.dataset.postal || label;
        runCheckFromQuery(item.dataset.postal || label);
      }
    });
  });

  // Delete from history
  body.querySelectorAll('.loc-switch-del').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      removeFromLocationHistory(btn.dataset.label);
      openLocationSwitcher(); // re-render
    });
  });

  // Search new
  $('locSwitchAdd')?.addEventListener('click', () => {
    closeLocationSwitcher();
    $('screenApp').classList.remove('active');
    $('screenSearch').classList.add('active');
    $('searchBackBtn')?.classList.remove('hidden');
    $('postalInput').value = '';
    setTimeout(() => $('postalInput')?.focus(), 200);
  });

  $('locationSwitcherOverlay').classList.remove('hidden');
}

function closeLocationSwitcher() {
  const sheet = $('locationSwitcherSheet');
  if (sheet) {
    sheet.style.animation = 'sheetDown 0.2s ease forwards';
    setTimeout(() => {
      $('locationSwitcherOverlay').classList.add('hidden');
      sheet.style.animation = '';
    }, 200);
  } else {
    $('locationSwitcherOverlay')?.classList.add('hidden');
  }
}

// ─── LOG SETUP CHIPS ─────────────────────────────────────────
function renderLogSetups() {
  const row = $('logSetupsRow');
  if (!row) return;
  const profiles = getProfiles();

  if (!profiles.length) {
    row.innerHTML = '';
    row.style.display = 'none';
    return;
  }

  row.style.display = '';
  const bikeIcon = (type) => ({road:'\u{1F6B4}',gravel:'\u{1FAA8}',mtb:'\u{1F33F}',commuter:'\u{1F3D9}','e-bike':'\u26A1',stationary:'\u{1F3E0}'}[type] || '\u{1F6B4}');
  row.innerHTML = `
    <div class="log-setups-label">Quick fill</div>
    <div class="log-setups-chips">
      ${profiles.map(p => {
        const dist = p.distanceMi ? (p.unit === 'km' ? Math.round(p.distanceMi * 1.60934) + ' km' : Math.round(p.distanceMi) + ' mi') : '';
        return '<button class="log-setup-chip ' + (appState.activeProfile && appState.activeProfile.id === p.id ? 'active' : '') + '" data-id="' + p.id + '">' +
          '<span class="log-chip-icon">' + bikeIcon(p.bikeType || p.rideType) + '</span>' +
          '<span class="log-chip-label">' + escHtml(p.rideType) + '</span>' +
          (dist ? '<span class="log-chip-dist">' + dist + '</span>' : '') +
          '</button>';
      }).join('')}
    </div>
  `;

  row.querySelectorAll('.log-setup-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = getProfiles().find(x => x.id === parseInt(btn.dataset.id));
      if (!p) return;
      appState.rideType   = p.rideType;
      appState.bikeType   = p.bikeType || p.rideType;
      appState.distanceMi = p.distanceMi;
      appState.unit       = p.unit || 'mi';
      appState.intensity  = p.intensity || 'moderate';
      appState.activeProfile = p;
      logUnit = p.unit || 'mi';
      document.querySelectorAll('.unit-btn[data-logunit]').forEach(b => {
        b.classList.toggle('active', b.dataset.logunit === logUnit);
      });
      row.querySelectorAll('.log-setup-chip').forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      renderLogSummary();
    });
  });
}

// ─── FORECAST DAY DETAIL ─────────────────────────────────────
function openForecastDayDetail(dayIndex) {
  try {
  const days   = appState.forecastDays;
  const hourly = appState.weather?.hourly;
  if (!days || !hourly) { console.warn('No days or hourly data'); return; }

  const d = days[dayIndex];
  if (!d) { console.warn('No day at index', dayIndex); return; }

  // Slice hourly data for this specific day — use string match to avoid timezone bugs
  const dayStr = d.t; // e.g. "2026-06-19"

  // Every hourly field for this day (the shared scorer needs humidity, UV and
  // gusts too, not just what the rows below display).
  const idx = [];
  hourly.time.forEach((t, i) => { if (t.startsWith(dayStr)) idx.push(i); });
  const dayHourly = {};
  for (const k of Object.keys(hourly)) {
    if (Array.isArray(hourly[k])) dayHourly[k] = idx.map(i => hourly[k][i]);
  }
  dayHourly.apparent_temperature = idx.map(i => hourly.apparent_temperature?.[i] ?? hourly.temperature_2m[i]);

  const best = d.window;

  // Build sheet content
  const dayDate  = new Date(d.t + 'T12:00:00');
  const today    = new Date(); today.setHours(0,0,0,0);
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const dayCheck = new Date(dayDate); dayCheck.setHours(0,0,0,0);
  const isToday  = dayCheck.getTime() === today.getTime();
  const isTomorrow = dayCheck.getTime() === tomorrow.getTime();
  const dayName  = isToday ? 'Today' : isTomorrow ? 'Tomorrow'
    : dayDate.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });

  const v = d.verdict || bandVerdict({ score: d.score });
  const vColor = bandColor(v.sev);
  const suffix = v.cause ? (v.sev === 'rideable' ? v.cause : cap1(v.cause)) : '';
  const verdictHtml = v.caution
    ? `<div style="position:relative;overflow:hidden;background:var(--bg);border-radius:12px;padding:11px 12px 11px 18px;margin-bottom:12px">
         <div aria-hidden="true" style="position:absolute;top:0;bottom:0;left:0;width:5px;background:repeating-linear-gradient(135deg,var(--hazard-yellow) 0 6px,#111 6px 12px)"></div>
         <div style="display:flex;align-items:center;gap:6px;font-family:'Space Grotesk',monospace;font-size:0.68rem;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:var(--band-caution)">${HAZARD_ICON} Ride with caution</div>
         <div style="font-family:'Space Grotesk',monospace;font-weight:700;font-size:1.4rem;color:var(--band-caution);margin-top:3px">${escHtml(cap1(v.caution.label))}</div>
         <div style="font-size:0.84rem;color:var(--text);margin-top:5px;line-height:1.4">${escHtml(hazardWhy(v.caution, hazardFmt()))}</div>
         <div style="font-size:0.78rem;color:var(--text-muted);margin-top:5px">Otherwise: <b style="color:${vColor}">${escHtml(otherwiseText(v))}</b></div>
       </div>`
    : `<div style="margin-bottom:10px">
         <div style="font-family:'Space Grotesk',monospace;font-weight:700;font-size:1.5rem;line-height:1.1;color:${vColor}">${escHtml(v.label)}</div>
         ${suffix ? `<div style="font-family:'Space Grotesk',monospace;font-weight:500;font-size:1rem;color:var(--text);margin-top:2px">${escHtml(suffix)}</div>` : ''}
       </div>`;

  let bestWindowHtml = '';
  if (best && best.score >= 35) {
    const fmt = t => new Date(t).toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
    const inp = hourInputs(hourly, best.startIdx);
    const fl  = toDisplay(inp.fl);
    const wind = toWindDisplay(inp.wind);
    const wd  = windDir(hourly.wind_direction_10m?.[best.startIdx]);
    const windStr = wd ? `${wind} ${wd.label}` : wind;
    const qual = !best.fits ? `Not enough daylight for ${rideDistLabel()} · longest` : `${best.score >= 70 ? 'Best window' : best.score >= 50 ? 'Decent window' : 'Best available'} · ${rideDistLabel()}`;
    bestWindowHtml = `
      <div class="forecast-detail-window">
        <div class="forecast-detail-window-label">${escHtml(qual)}</div>
        <div class="forecast-detail-window-time">${fmt(best.start)} – ${fmt(best.finish)}</div>
        <div class="forecast-detail-window-meta">${fl}${unitLabel()} · ${windStr} · ${(WMO_CODES[inp.code] || {}).icon || ''}</div>
        <button class="rp-plan-btn" data-plan-go="${d.t}">Plan this ride</button>
      </div>`;
  } else {
    bestWindowHtml = `<div class="forecast-detail-window forecast-detail-no-window">No great riding window — tough conditions all day</div>`
      + (best ? `<button class="rp-plan-btn" data-plan-go="${d.t}">Plan this ride anyway</button>` : '');
  }

  // Hourly breakdown for the day
  const windUnit = appState.tempUnit === 'C' ? 'km/h' : 'mph';
  const hourlyHtml = dayHourly.time.map((t, i) => {
    const hour = new Date(t).getHours();
    if (hour < 5 || hour > 21) return ''; // skip overnight
    const label = new Date(t).toLocaleTimeString([], { hour:'numeric' });
    const wmo   = WMO_CODES[dayHourly.weather_code[i]] || { icon:'🌡️' };
    const temp  = toDisplay(dayHourly.apparent_temperature[i]);
    const pop   = dayHourly.precipitation_probability[i] ?? 0;
    // Per-hour wind: rotated arrow points the way the wind blows (data is the
    // direction it comes FROM, so add 180°), speed in the user's unit, color +
    // ‼ flag once it's strong enough to matter to a rider.
    const wspd  = dayHourly.wind_speed_10m[i] ?? 0;
    const wdeg  = dayHourly.wind_direction_10m[i];
    const wd    = windDir(wdeg);
    const wDisp = appState.tempUnit === 'C' ? Math.round(wspd * 1.60934) : Math.round(wspd);
    const wColor = wspd >= 25 ? '#C1121F' : wspd >= 16 ? '#E9A01A' : 'var(--text-muted)';
    const wFlag  = wspd >= 16 ? '‼' : '';
    const arrow  = wdeg == null ? ''
      : `<span style="display:inline-block;transform:rotate(${Math.round(wdeg) + 180}deg);line-height:1">↑</span>`;
    const windCell = `<span class="forecast-hour-wind" title="Wind from ${wd ? wd.label : '—'}, ${wDisp} ${windUnit}" style="min-width:56px;text-align:right;font-size:0.76rem;font-weight:600;color:${wColor};font-family:var(--font-data)">${arrow} ${wDisp}${wFlag}</span>`;
    return `
      <div class="forecast-hour-item">
        <span class="forecast-hour-time">${label}</span>
        <span class="forecast-hour-icon">${wmo.icon}</span>
        <span class="forecast-hour-temp">${temp}${unitLabel()}</span>
        ${windCell}
        ${pop > 0 ? `<span class="forecast-hour-pop" style="color:${pop > 50 ? '#C1121F' : pop > 20 ? '#E9A01A' : 'var(--text-faint)'};font-size:0.72rem">💧${pop}%</span>` : ''}
      </div>`;
  }).join('');

  $('forecastDayTitle').textContent = dayName;
  $('forecastDayBody').innerHTML = `
    ${verdictHtml}
    <div class="forecast-detail-summary">
      <span style="color:var(--text-muted)">${weatherSvg(d.code ?? 0, 18)}</span> ${d.wmo?.label || ''}  ·
      ${toDisplay(d.maxFL)}${unitLabel()} high · ${toDisplay(d.minFL)}${unitLabel()} low
      ${d.sunset ? ` · <span style="color:var(--text-muted)">${uiIcon('sunset', 13)}</span> ${d.sunset}` : ''}
    </div>
    ${bestWindowHtml}
    <div style="font-size:0.88rem;color:var(--text-muted);margin-bottom:14px;padding:10px 12px;background:var(--bg);border-radius:8px;">
      👕 ${kitAt(hourly, best?.startIdx, d.maxFL, d.code).label}${[51,53,55,61,63,65,80,81,82,95,96,99].includes(d.code ?? 0) ? ' + rain jacket' : ''}
    </div>
    <div class="forecast-detail-section-label">Hourly</div>
    <div class="forecast-hours-grid">${hourlyHtml}</div>
  `;

  $('forecastDayOverlay').classList.remove('hidden');
  } catch(e) { console.error('Forecast detail error:', e); }
}


function closeForecastDayDetail() {
  const sheet = $('forecastDaySheet');
  if (sheet) {
    sheet.style.animation = 'sheetDown 0.2s ease forwards';
    setTimeout(() => {
      $('forecastDayOverlay').classList.add('hidden');
      sheet.style.animation = '';
    }, 200);
  } else {
    $('forecastDayOverlay')?.classList.add('hidden');
  }
}

function setupForecastDetail() {
  // Use delegation since overlay may not exist at init time
  document.addEventListener('click', e => {
    if (e.target.id === 'forecastDayBackdrop' || e.target.id === 'forecastDayClose' || e.target.closest('#forecastDayClose')) {
      closeForecastDayDetail();
    }
  });

  // Event delegation for all day cards (forecast + coming up)
  document.addEventListener('click', e => {
    const card = e.target.closest('[data-daydate]');
    if (!card) return;
    const dateStr = card.dataset.daydate;
    if (!dateStr || !appState.forecastDays) return;
    const idx = appState.forecastDays.findIndex(d => d.t === dateStr);
    if (idx >= 0) openForecastDayDetail(idx);
  });
}

// ─── GLANCEABLE SUMMARY ──────────────────────────────────────
// The kit for a ride starting at hourly index `i` (else for now), on the same
// ladder and effort shift as the pack list. `as`: 'words' (after "in") or 'label'.
function kitAt(hourly, i, nowFeels, nowCode) {
  const at = i != null && Number.isFinite(hourly?.apparent_temperature?.[i]);
  const feels = at ? hourly.apparent_temperature[i] : nowFeels;
  const code = at ? hourly.weather_code?.[i] : nowCode;
  return kitTier(feels + effortOffset(appState.intensity), { snow: SNOW_CODES.includes(code), commute: appState.rideType === 'commute' });
}
const kitWordsAt = (...a) => kitAt(...a).words;
function renderGlanceable(current, hourly, score) {
  const el = $('glanceable');
  if (!el) return;
  // The card's action button (#heroAction, under the reasons); empty unless a branch below sets it.
  const act = $('heroAction') || {};
  act.innerHTML = '';

  const fl = current.apparent_temperature ?? current.temperature_2m ?? 70;
  const wind = current.wind_speed_10m ?? 0;
  const humid = current.relative_humidity_2m ?? 50;
  const code = current.weather_code ?? 0;

  const bestWindow = calcBestWindow(hourly);

  // Clothing: the pack list's kit (kitTier), for the ride's start and your effort,
  // so "Ride 2:00 PM – 3:34 PM in …" names what Prep tells you to pack.
  const kit = kitWordsAt(hourly, bestWindow?.startIdx, fl, code);

  // Best window — as long as the ride, start to finish
  let windowText = '';
  const fmt = t => new Date(t).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'});
  const span = w => '<span class="gl-time">' + fmt(w.start) + ' \u2013 ' + fmt(w.finish) + '</span>';
  const hotAfternoon = w => fl >= 85 && w.startHour >= 11;
  let timeLead = true;   // false when the lead isn't a time ("No daylight left…"), so the kit can't read "…today in tights"
  if (!bestWindow) {
    windowText = 'No daylight left to ride today'; timeLead = false;
  } else if (!bestWindow.fits) {
    windowText = 'Not enough daylight left for ' + rideDistLabel() + ' today'; timeLead = false;
  } else if (bestWindow.score >= 40) {
    windowText = hotAfternoon(bestWindow) ? 'Ride <span class="gl-time">early morning</span> \u2014 afternoon is too hot' : (bestWindow.now ? 'Go now: ride ' : 'Ride ') + span(bestWindow);
  } else if (bestWindow.score >= 20) {
    windowText = hotAfternoon(bestWindow) ? 'Ride <span class="gl-time">early morning</span> if possible' : (bestWindow.now ? 'Go now: ride ' : 'Best window ') + span(bestWindow);
  } else {
    windowText = fl >= 85 ? 'Ride <span class="gl-time">early morning</span> or skip today' : 'No good window today';
    if (fl < 85) timeLead = false;
  }

  // Heat callouts
  let heatWarning = '';
  if (fl > 95) {
    heatWarning = '<div style="margin-top:6px;font-size:0.82rem;color:#C1121F;font-weight:600">\u{1F525} Extreme heat \u2014 extra water, electrolytes, ride early or skip</div>';
  } else if (fl >= 88) {
    heatWarning = '<div style="margin-top:6px;font-size:0.82rem;color:#E9A01A;font-weight:600">\u{1F4A7} Hot \u2014 extra water + electrolytes, avoid midday</div>';
  } else if (fl > 80 && humid > 70) {
    heatWarning = '<div style="margin-top:6px;font-size:0.82rem;color:#E9A01A;font-weight:600">\u{1F4A7} Humid \u2014 hydrate more than usual</div>';
  }

  // Storm callout
  let stormWarning = '';
  const aqiVal = appState.airQuality?.current?.us_aqi ?? 0;
  let aqiWarning = '';
  if (aqiVal > 200) {
    aqiWarning = '<div style="margin-top:6px;font-size:0.82rem;color:#C1121F;font-weight:600">\u{1F637} Hazardous air quality (' + aqiVal + ' AQI) \u2014 ride indoors or skip</div>';
  } else if (aqiVal > 150) {
    aqiWarning = '<div style="margin-top:6px;font-size:0.82rem;color:#C05621;font-weight:600">\u{1F637} Unhealthy air (' + aqiVal + ' AQI) \u2014 limit outdoor effort</div>';
  }
  if ([95,96,99].includes(code)) {
    stormWarning = '<div style="margin-top:6px;font-size:0.82rem;color:#C1121F;font-weight:600">\u26A1 Active thunderstorms \u2014 stay inside</div>';
  }

  // Wind callout
  const windText = wind > 12 ? ' \u00b7 ' + Math.round(wind) + ' mph wind' : '';

  // A ride the rider picked in Prep takes this line until it starts.
  const indoor = appState.rideType === 'stationary' || appState.bikeType === 'stationary';
  // A picked ride that's under way: when it's back and whether it stays dry,
  // not the next window. The after-ride card takes over at the finish.
  const riding = indoor ? null : onRide(getRideSnapshot(), appState.weather?.hourly, locationWall());
  if (riding) {
    const w = riding.wet;
    const ahead = !w ? 'Dry to the finish'
      : w.from.slice(0, 13) <= locationWall().slice(0, 13) ? `${WET_WORD[w.kind]} now`
      : `${WET_WORD[w.kind]} from ${fmtHourOnly(w.from)}`;
    el.innerHTML = '<div class="gl-plan-line" style="cursor:default">\u{1F4CC} Your ride is under way \u00b7 back by <span class="gl-time">' + fmtClock(riding.finish) + '</span> \u00b7 <b style="color:' + (w ? 'var(--band-caution)' : 'var(--band-great)') + '">' + escHtml(ahead) + '</b></div>'
      + '<div class="gl-indoor">Not riding? <button class="gl-plan" data-ride-skip>Take it off Today \u203a</button></div>' + heatWarning + stormWarning + aqiWarning;
    return;
  }
  const plan = indoor ? null : pinnedPlan();
  if (plan) {
    el.innerHTML = '<button class="gl-plan-line" data-plan-go="keep">\u{1F4CC} Your ride <span class="gl-time">' + escHtml(planDayLabel(plan.date)) + ' ' + fmt(plan.w.start) + ' \u2013 ' + fmt(plan.w.finish) + '</span> \u00b7 ' + planVerdictHtml(plan) + ' <span class="gl-plan">\u203a</span></button>' + heatWarning + stormWarning + aqiWarning;
    act.innerHTML = prepButton('keep', 'Prep for this ride');
    return;
  }
  // The card's actions, under the reasons: "Pin this ride" pins it, so Today
  // changes the moment it's tapped (the line above becomes "Your ride ..."), and
  // "Prep" beside it opens the pack list without pinning. Once pinned, the
  // action is "Prep for this ride".
  if (!indoor && timeLead && bestWindow?.fits) act.innerHTML = rideActions(locationNow().date, 'Pin this ride');
  // After dark the low score is the dark, not the weather: point at tomorrow instead of "rest day".
  const tomorrow = appState.weather?.daily?.time?.[1];
  if (!bestWindow && !indoor && tomorrow && hourly?.time?.length) {
    const t = tomorrowAction(tomorrow);
    el.innerHTML = 'No daylight left to ride today.' + t.text + heatWarning + stormWarning + aqiWarning;
    act.innerHTML = t.button;
    return;
  }

  // When today's ride is off (too little daylight left for it, no good window,
  // rest day), point at tomorrow, the same as after dark, instead of a dead end.
  const t = !indoor && tomorrow && hourly?.time?.length ? tomorrowAction(tomorrow) : null;
  if (score < 20) {
    el.innerHTML = 'Consider a rest day or ride indoors.' + (t ? t.text : '') + heatWarning + stormWarning + aqiWarning;
    act.innerHTML = t ? t.button : '';
  } else if (!timeLead) {
    el.innerHTML = windowText + (t ? '.' + t.text : ' \u00b7 <span class="gl-kit">' + cap1(kit) + '</span>' + windText) + heatWarning + stormWarning + aqiWarning + lastRideLikeHtml(current.temperature_2m);
    if (t) act.innerHTML = t.button;
  } else if (score < 35) {
    el.innerHTML = windowText + ' if you must \u2014 ' + kit + heatWarning + stormWarning + aqiWarning + lastRideLikeHtml(current.temperature_2m);
  } else {
    el.innerHTML = windowText + ' in <span class="gl-kit">' + kit + '</span>' + windText + heatWarning + stormWarning + aqiWarning + lastRideLikeHtml(current.temperature_2m);
  }
  if (indoor) el.innerHTML += INDOOR_NOTE;
}


// ─── WEEKLY GOAL ─────────────────────────────────────────────
function renderWeeklyGoal() {
  const el = $('weeklyGoal');
  if (!el) return;

  const log = getRideLog();
  if (!log.length) { el.classList.add('hidden'); return; }

  // This week's rides
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  monday.setHours(0,0,0,0);

  const weekRides = log.filter(e => new Date(e.date) >= monday);
  const weekMi = weekRides.reduce((s, e) => s + (e.distanceMi || 0), 0);

  // Calculate a reasonable weekly goal from recent activity (last 4 weeks avg, rounded up to nearest 10)
  const fourWeeksAgo = new Date(now); fourWeeksAgo.setDate(now.getDate() - 28);
  const recentRides = log.filter(e => new Date(e.date) >= fourWeeksAgo);
  const recentMi = recentRides.reduce((s, e) => s + (e.distanceMi || 0), 0);
  const avgWeekly = recentMi / 4;
  const goal = Math.max(Math.ceil(avgWeekly / 10) * 10, 20); // minimum 20mi goal

  // User can set their own goal in localStorage
  const userGoal = parseInt(localStorage.getItem('ridecheck_weekly_goal',
                    'ridecheck_strava'));
  const effectiveGoal = userGoal > 0 ? userGoal : goal;

  const pct = Math.min(100, Math.round((weekMi / effectiveGoal) * 100));
  const exceeded = weekMi >= effectiveGoal;
  const unit = appState.unit === 'km' ? 'km' : 'mi';
  const weekDisplay = unit === 'km' ? Math.round(weekMi * 1.60934) : Math.round(weekMi);
  const goalDisplay = unit === 'km' ? Math.round(effectiveGoal * 1.60934) : effectiveGoal;

  // Streak
  const streak = calcStreak(log);

  el.classList.remove('hidden');
  el.innerHTML = `
    <div class="weekly-goal-header">
      <span class="weekly-goal-value">${weekDisplay} ${unit}</span>
      ${exceeded 
        ? '<span class="weekly-goal-hit">\u2714 Goal hit</span>' 
        : `<span class="weekly-goal-of">of ${goalDisplay} ${unit}</span>`}
      ${streak > 1 ? `<span class="weekly-goal-streak" title="Weeks in a row with a ride">\u{1F525} ${streak}-week streak</span>` : ''}
      <button class="weekly-goal-edit" id="weeklyGoalEdit">\u270E</button>
    </div>
    <div class="weekly-goal-bar">
      <div class="weekly-goal-fill" style="width:${pct}%;${exceeded ? 'background:var(--green)' : ''}"></div>
    </div>
  `;

  // Wire edit goal
  $('weeklyGoalEdit')?.addEventListener('click', () => {
    const current = effectiveGoal;
    const input = prompt('Weekly distance goal (' + unit + '):', unit === 'km' ? Math.round(current * 1.60934) : current);
    if (input !== null) {
      let val = parseInt(input);
      if (!isNaN(val) && val > 0) {
        if (unit === 'km') val = Math.round(val * 0.621371);
        localStorage.setItem('ridecheck_weekly_goal', String(val));
        renderWeeklyGoal();
      }
    }
  });
}



// ─── 3-DAY OUTLOOK ──────────────────────────────────────────
function renderMiniOutlook() {
  const el = $('miniOutlook');
  if (!el) return;
  const days = appState.forecastDays;
  if (!days || days.length < 4) return;

  // Show next 3 days (skip today at index 0)
  const upcoming = days.slice(1, 4);

  el.innerHTML = `
    <div class="mini-outlook-label">Coming up</div>
    <div class="mini-outlook-row">
      ${upcoming.map((d, i) => {
        const date = new Date(d.t + 'T12:00:00');
        const dayName = i === 0 ? 'Tomorrow' : date.toLocaleDateString([], { weekday: 'short' });
        const v = d.verdict || bandVerdict({ score: d.score });
        const color = v.caution ? 'var(--band-caution)' : bandColor(v.sev);
        const headline = v.caution ? `${HAZARD_ICON} Caution` : v.short;
        // Narrow card: the cause without "with" ("thermal prep", "cold").
        const sub = v.caution ? v.caution.label : (v.cause || '').replace(/^with /, '');
        const icon = weatherSvg(d.code ?? 0, 20);
        return `<div class="mini-outlook-card" data-daydate="${d.t}">
          <div class="mo-day">${dayName}</div>
          <div class="mo-icon">${icon}</div>
          <div style="font-family:'Space Grotesk',monospace;font-weight:700;font-size:0.95rem;color:${color};display:flex;align-items:center;justify-content:center;gap:4px;margin:2px 0">${headline}</div>
          <div class="mo-temps">${toDisplay(d.minFL)}–${toDisplay(d.maxFL)}°</div>
          <div class="mo-verdict" style="color:var(--text-muted)">${escHtml(sub)}</div>
        </div>`;
      }).join('')}
    </div>
  `;

  // Taps handled by event delegation in setupForecastDetail
}

// ─── FOOD CHECKER ────────────────────────────────────────────


// Shown when a search doesn't match a curated food — honest, no fabricated score.
function renderNoFoodMatch(el) {
  if (!el) return;
  el.innerHTML = `
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:16px;">
      <div style="font-size:1.4rem;margin-bottom:6px;">🤷</div>
      <div style="font-weight:600;margin-bottom:4px;color:var(--text);">Not on our list</div>
      <div style="font-size:0.82rem;color:var(--text-muted);line-height:1.5;">We hand-pick foods scored for cycling — try the categories below, or this rule of thumb:</div>
      <div style="margin-top:12px;font-size:0.8rem;color:var(--text-muted);line-height:1.85;">
        <div><b style="color:var(--text);">3–4 hrs before</b> — full meal (pasta, rice, oatmeal)</div>
        <div><b style="color:var(--text);">1–2 hrs</b> — light snack (toast, yogurt, banana)</div>
        <div><b style="color:var(--text);">30–60 min</b> — quick carbs (banana, dates, gel)</div>
        <div><b style="color:var(--text);">During</b> — 30–60g carbs/hr (gels, chews, bananas)</div>
      </div>
    </div>`;
}

function renderFoodResult(food, targetEl) {
  const el = targetEl || $('foodResult') || $('foodTabResult');
  if (!el) return;
  
  if (!food) {
    el.innerHTML = `<div class="food-no-match">
      <div style="font-size:1.5rem;margin-bottom:6px">🤷</div>
      <div style="font-weight:600;margin-bottom:4px">Not in the database</div>
      <div style="font-size:0.82rem;color:var(--text-muted)">Try a different category</div>
    </div>`;
    return;
  }
  
  const scoreColor = food.score >= 75 ? 'var(--green)' : food.score >= 50 ? '#E9A01A' : '#C1121F';
  
  // Timing pills
  const timingPills = food.when.split(',').map(t => {
    const labels = { pre:'Pre-ride', during:'During', post:'Post-ride', avoid:'Avoid' };
    const icons = { pre:'\u{1F550}', during:'\u{1F6B4}', post:'\u{1F3C1}', avoid:'\u26A0\uFE0F' };
    const colors = { pre:'var(--green)', during:'var(--green)', post:'var(--green)', avoid:'#C1121F' };
    return '<span style="display:inline-flex;align-items:center;gap:3px;font-size:0.72rem;font-weight:600;padding:3px 8px;border-radius:6px;background:rgba(45,106,79,0.1);color:' + (colors[t.trim()] || 'var(--text-muted)') + '">' + (icons[t.trim()] || '') + ' ' + (labels[t.trim()] || t) + '</span>';
  }).join(' ') + (food.preTiming ? ' <span style="display:inline-flex;align-items:center;gap:3px;font-size:0.72rem;font-weight:700;padding:3px 8px;border-radius:6px;background:rgba(45,106,79,0.15);color:var(--green)">\u23F0 ' + food.preTiming + '</span>' : '')

  // Nutrient tags (curated foods only; estimated results have none)
  const nutrientTags = (food.nutrients || '').split(',').map(n => n.trim()).filter(Boolean).map(n =>
    `<span style="font-size:0.7rem;font-weight:600;padding:2px 7px;border-radius:4px;background:var(--bg);color:var(--text-muted)">${escHtml(n)}</span>`
  ).join(' ');
  
  const verdict = food.score >= 80 ? 'Great choice' : food.score >= 65 ? 'Solid option' : food.score >= 45 ? 'Not ideal' : 'Skip this';

  // Macro row (per typical serving) when available
  const macroRow = (food.cal != null) ? `
    <div style="margin:10px 0 0;display:flex;gap:16px;align-items:baseline;flex-wrap:wrap;">
      <span style="font-size:0.68rem;color:var(--text-faint);">per ${escHtml(food.serving || 'serving')}</span>
      <span style="font-family:var(--font-data);font-weight:700;font-size:0.92rem;color:var(--text);">${food.cal}<span style="font-size:0.64rem;font-weight:600;color:var(--text-faint);margin-left:2px;">cal</span></span>
      <span style="font-family:var(--font-data);font-weight:700;font-size:0.92rem;color:var(--text);">${food.carbs}g<span style="font-size:0.64rem;font-weight:600;color:var(--text-faint);margin-left:2px;">carbs</span></span>
      <span style="font-family:var(--font-data);font-weight:700;font-size:0.92rem;color:var(--text);">${food.protein}g<span style="font-size:0.64rem;font-weight:600;color:var(--text-faint);margin-left:2px;">protein</span></span>
    </div>` : '';

  el.innerHTML = `
    <div class="food-card">
      <div class="food-card-top">
        <div>
          <div class="food-card-name">${escHtml(food.name)}</div>
          <div class="food-card-verdict" style="color:${scoreColor}">${verdict}</div>
        </div>
        <div class="food-card-score" style="color:${scoreColor}">${food.score}</div>
      </div>
      <div class="food-card-bar"><div class="food-card-bar-fill" style="width:${food.score}%;background:${scoreColor}"></div></div>
      <div style="margin:10px 0 8px;display:flex;gap:4px;flex-wrap:wrap">${timingPills}</div>
      ${macroRow}
      <div class="food-card-why" style="margin-top:10px">${escHtml(food.why)}</div>
      ${nutrientTags ? `<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border);display:flex;gap:4px;flex-wrap:wrap">${nutrientTags}</div>` : ''}
    </div>
  `;
}

function setupFoodChecker() {
  $('btnFoodCheck')?.addEventListener('click', () => {
    $('foodSheetOverlay')?.classList.remove('hidden');
    $('foodResult').innerHTML = '';
    renderFoodCategories();
  });
  
  $('foodSheetBackdrop')?.addEventListener('click', closeFoodSheet);
  $('foodSheetClose')?.addEventListener('click', closeFoodSheet);
}

function renderFoodCategories() {
  const catEl = $('foodCategories');
  const chipsEl = $('foodChips');
  const resultEl = $('foodResult');
  if (!catEl) return;

  const cats = [
    { id:'pre',    label:'\u{1F550} Pre-ride',  filter: f => f.when.includes('pre') },
    { id:'during', label:'\u{1F6B4} During',     filter: f => f.when.includes('during') },
    { id:'post',   label:'\u{1F3C1} Recovery',   filter: f => f.when.includes('post') },
    { id:'avoid',  label:'\u26A0\uFE0F Avoid',  filter: f => f.when === 'avoid' },
    { id:'snacks', label:'\u{1F34C} Snacks',    filter: f => ['Banana', 'Nuts', 'Trail mix', 'Dates', 'Granola', 'Fig bar', 'Energy bar', 'Peanut butter', 'Gummy bears', 'Chocolate chip cookie', 'Jerky', 'Stroopwafel', 'Clif Bloks', 'Protein bar', 'Pickles', 'Greek yogurt', 'Peanut butter toast', 'Bagel'].includes(f.name) },
  ];

  catEl.innerHTML = `
    <div style="margin-bottom:14px;padding:14px;background:var(--surface);border-radius:12px;border:1px solid var(--border)">
      <div style="font-weight:700;font-size:0.88rem;margin-bottom:10px">\u{1F550} Pre-ride eating guide</div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;gap:10px;align-items:baseline">
          <span style="font-family:var(--font-data);font-weight:700;font-size:0.78rem;color:var(--green);white-space:nowrap;min-width:70px">3-4 hrs</span>
          <span style="font-size:0.82rem;color:var(--text-muted)">Full meal \u2014 pasta, rice, oatmeal, eggs</span>
        </div>
        <div style="display:flex;gap:10px;align-items:baseline">
          <span style="font-family:var(--font-data);font-weight:700;font-size:0.78rem;color:var(--green);white-space:nowrap;min-width:70px">1-2 hrs</span>
          <span style="font-size:0.82rem;color:var(--text-muted)">Light snack \u2014 toast, yogurt, energy bar</span>
        </div>
        <div style="display:flex;gap:10px;align-items:baseline">
          <span style="font-family:var(--font-data);font-weight:700;font-size:0.78rem;color:var(--green);white-space:nowrap;min-width:70px">30-60 min</span>
          <span style="font-size:0.82rem;color:var(--text-muted)">Quick fuel \u2014 banana, coffee, fig bar</span>
        </div>
        <div style="display:flex;gap:10px;align-items:baseline">
          <span style="font-family:var(--font-data);font-weight:700;font-size:0.78rem;color:var(--green);white-space:nowrap;min-width:70px">15-30 min</span>
          <span style="font-size:0.82rem;color:var(--text-muted)">Last boost \u2014 gel, honey, dates</span>
        </div>
      </div>
    </div>
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      ${cats.map(c => '<button class="food-cat-pill" data-cat="' + c.id + '">' + c.label + '</button>').join('')}
    </div>
  `;

  function showCategory(catId) {
    const cat = cats.find(c => c.id === catId);
    if (!cat) return;

    catEl.querySelectorAll('.food-cat-pill').forEach(b => b.classList.remove('active'));
    const activeBtn = catEl.querySelector('[data-cat="' + catId + '"]');
    if (activeBtn) activeBtn.classList.add('active');

    // Show/hide pre-ride guide based on category
    const guide = catEl.querySelector('[style*="Pre-ride eating guide"]') || catEl.firstElementChild;
    if (guide) guide.style.display = catId === 'pre' ? '' : 'none';

    const foods = FOOD_DB.filter(cat.filter).sort((a, b) => b.score - a.score);
    if (resultEl) resultEl.innerHTML = '';

    if (chipsEl) {
      chipsEl.innerHTML = foods.map(f => {
        const color = f.score >= 75 ? 'var(--green)' : f.score >= 50 ? '#E9A01A' : '#C1121F';
        return '<button class="food-chip" data-food="' + escHtml(f.name) + '">' +
          '<span class="food-chip-score" style="color:' + color + '">' + f.score + '</span> ' +
          escHtml(f.name) +
          '</button>';
      }).join('');

      chipsEl.querySelectorAll('.food-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          chipsEl.querySelectorAll('.food-chip').forEach(c => c.classList.remove('active'));
          chip.classList.add('active');
          const food = FOOD_DB.find(f => f.name === chip.dataset.food);
          renderFoodResult(food);
          setTimeout(() => $('foodResult')?.scrollIntoView({ behavior:'smooth', block:'start' }), 50);
        });
      });
    }
  }

  catEl.querySelectorAll('.food-cat-pill').forEach(btn => {
    btn.addEventListener('click', () => showCategory(btn.dataset.cat));
  });

  // Auto-select Pre-ride on open
  showCategory('pre');
}


function renderFoodChips(filterFn) {
  const chipsEl = $('foodChips');
  if (!chipsEl) return;
  
  const foods = FOOD_DB.filter(filterFn).sort((a,b) => b.score - a.score);
  
  chipsEl.innerHTML = foods.map(f => {
    const color = f.score >= 75 ? 'var(--green)' : f.score >= 50 ? '#E9A01A' : '#C1121F';
    return `<button class="food-chip" data-fname="${escHtml(f.name)}">
      <span class="food-chip-score" style="color:${color}">${f.score}</span>
      ${escHtml(f.name)}
    </button>`;
  }).join('');

  chipsEl.querySelectorAll('.food-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      chipsEl.querySelectorAll('.food-chip').forEach(c => c.classList.remove('selected'));
      chip.classList.add('selected');
      const food = FOOD_DB.find(f => f.name === chip.dataset.fname);
      if (food) renderFoodResult(food);
    });
  });
  
  $('foodResult').innerHTML = '';
}

function closeFoodSheet() {
  const sheet = $('foodSheet');
  if (sheet) {
    sheet.style.animation = 'sheetDown 0.2s ease forwards';
    setTimeout(() => {
      $('foodSheetOverlay').classList.add('hidden');
      sheet.style.animation = '';
    }, 200);
  }
}

// ─── STRAVA INTEGRATION ─────────────────────────────────────
function getStravaTokens() {
  try { return JSON.parse(localStorage.getItem('ridecheck_strava') || 'null'); } catch { return null; }
}

function saveStravaTokens(tokens) {
  localStorage.setItem('ridecheck_strava', JSON.stringify(tokens));
}

function clearStrava() {
  localStorage.removeItem('ridecheck_strava');
  updateStravaUI();
}

// activity:read_all also pulls in private / "Only You" rides, which most
// cyclists want synced. Downgrade to 'activity:read' if you only want public.
const STRAVA_SCOPE = 'activity:read_all';

// Kick off the OAuth handshake: bounce the user to Strava's own login/consent
// screen. The client_id is public, so we fetch it from the token function
// rather than baking it into the bundle. We never see the user's password.
async function beginStravaAuth() {
  try {
    const res = await fetch('/.netlify/functions/strava-token'); // GET → { client_id }
    if (!res.ok) throw new Error('config');
    const { client_id } = await res.json();
    if (!client_id) throw new Error('config');

    // Return the user to the app root; the boot-time callback handler picks it up.
    const redirectUri = location.origin + location.pathname;
    // CSRF guard: verify this same value comes back in the callback.
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem('strava_oauth_state', state);

    const url = 'https://www.strava.com/oauth/authorize'
      + `?client_id=${encodeURIComponent(client_id)}`
      + `&redirect_uri=${encodeURIComponent(redirectUri)}`
      + '&response_type=code'
      + '&approval_prompt=auto'
      + `&scope=${encodeURIComponent(STRAVA_SCOPE)}`
      + `&state=${encodeURIComponent(state)}`;
    location.href = url;
  } catch (e) {
    console.warn('Strava connect failed:', e);
    showToast('Strava is not set up yet');
  }
}

// Runs on every boot. If we came back from Strava with ?code=…, exchange it
// for tokens, clean the URL, and auto-sync. No-op on a normal load.
async function handleStravaCallback() {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const error = params.get('error');
  const state = params.get('state');
  if (!code && !error) return;

  // Strip the OAuth params so a refresh doesn't re-trigger this.
  const clean = () => history.replaceState(null, '', location.origin + location.pathname);

  if (error) { clean(); showToast('Strava connection cancelled'); return; }

  const expected = sessionStorage.getItem('strava_oauth_state');
  sessionStorage.removeItem('strava_oauth_state');
  if (expected && state !== expected) { clean(); showToast('Strava connect failed'); return; }

  try {
    const res = await fetch('/.netlify/functions/strava-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) throw new Error('exchange failed');
    const tokens = await res.json();
    if (!tokens.access_token) throw new Error('no token');
    saveStravaTokens(tokens);
    clean();
    updateStravaUI();
    showToast('Strava connected');
    syncStrava(); // Auto-populate the log immediately.
  } catch (e) {
    console.warn('Strava code exchange failed:', e);
    clean();
    showToast('Strava connect failed');
  }
}

async function refreshStravaToken() {
  const tokens = getStravaTokens();
  if (!tokens?.refresh_token) return null;

  try {
    const res = await fetch('/.netlify/functions/strava-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: tokens.refresh_token }),
    });
    if (!res.ok) throw new Error('Token refresh failed');
    const data = await res.json();
    const updated = { ...tokens, ...data };
    saveStravaTokens(updated);
    return updated.access_token;
  } catch (e) {
    console.warn('Strava token refresh failed:', e);
    return null;
  }
}

async function getStravaAccessToken() {
  const tokens = getStravaTokens();
  if (!tokens) return null;

  // Check if token is expired (with 5 min buffer)
  const now = Math.floor(Date.now() / 1000);
  if (tokens.expires_at && now < tokens.expires_at - 300) {
    return tokens.access_token;
  }

  // Token expired, refresh
  return refreshStravaToken();
}

// Fetch a single page of activities. Handles one 401 refresh-and-retry.
async function fetchStravaActivities(page = 1, perPage = 200) {
  const token = await getStravaAccessToken();
  if (!token) { showToast('Strava not connected'); return []; }

  try {
    const res = await fetch(
      `https://www.strava.com/api/v3/athlete/activities?page=${page}&per_page=${perPage}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (res.status === 401) {
      // Try one refresh
      const newToken = await refreshStravaToken();
      if (!newToken) { showToast('Strava session expired'); clearStrava(); return []; }
      const retry = await fetch(
        `https://www.strava.com/api/v3/athlete/activities?page=${page}&per_page=${perPage}`,
        { headers: { Authorization: `Bearer ${newToken}` } }
      );
      if (!retry.ok) return [];
      return retry.json();
    }
    if (!res.ok) return [];
    return res.json();
  } catch (e) {
    console.warn('Strava fetch error:', e);
    return [];
  }
}

// Walk every page of the athlete's history, newest-first, until a short page
// signals the end. per_page=200 is Strava's max; maxPages caps runaway loops
// (200 × 25 = 5,000 activities — years of riding) so a huge history can't hang
// the app or hammer the API.
async function fetchAllStravaActivities(perPage = 200, maxPages = 25) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await fetchStravaActivities(page, perPage);
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < perPage) break; // last page reached
  }
  return all;
}

function stravaActivityToLogEntry(activity) {
  const distMi = (activity.distance || 0) * 0.000621371;
  const durationMins = Math.round((activity.moving_time || 0) / 60);
  // Strava's start_date_local is wall-clock time with a misleading 'Z'; store it as a
  // local-naive string (no Z) to match manual entries, so new Date(e.date) reads it back correctly.
  const date = (activity.start_date_local || activity.start_date || '').replace('Z', '').slice(0, 19);

  return {
    // Integer id (Strava's stable activity id) so parseInt() in the delete/edit handlers matches.
    id: activity.id || Math.floor(Date.now() + Math.random() * 100000),
    date: date,
    distanceVal: Math.round(distMi * 10) / 10,
    distanceUnit: 'mi',
    distanceMi: distMi,
    durationMins: durationMins,
    feel: null, // User can edit later
    bike: activity.gear_id ? null : null,
    rideType: activity.type === 'Ride' ? 'road' : activity.type === 'MountainBikeRide' ? 'mtb' : activity.type === 'GravelRide' ? 'gravel' : activity.type === 'VirtualRide' ? 'stationary' : 'road',
    notes: activity.name || null,
    location: null,
    weatherIcon: '🔄',
    stravaId: activity.id, // Track to prevent duplicates
    source: 'strava',
  };
}

// opts.silent = background auto-sync: no button state, no "nothing new" or
// error toasts — only speaks up when new rides are actually added.
async function syncStrava(opts = {}) {
  const silent = opts.silent === true;
  const btn = $('btnStravaSync');
  if (btn && !silent) { btn.textContent = 'Syncing…'; btn.disabled = true; }

  try {
    // Full history on manual sync or the first-ever sync (nothing imported yet);
    // background auto-syncs just grab the most recent page to catch new rides.
    const log = getRideLog();
    const hasImported = log.some(e => e.stravaId);
    const activities = (silent && hasImported)
      ? await fetchStravaActivities(1, 200)
      : await fetchAllStravaActivities();
    if (!activities.length) {
      if (!silent) showToast('No recent Strava rides found');
      return;
    }

    // Filter to cycling activities only
    const rides = activities.filter(a =>
      ['Ride', 'MountainBikeRide', 'GravelRide', 'EBikeRide', 'VirtualRide'].includes(a.type)
    );

    if (!rides.length) {
      if (!silent) showToast('No cycling activities found');
      return;
    }

    // Convert and merge, avoiding duplicates
    const existingStravaIds = new Set(log.filter(e => e.stravaId).map(e => e.stravaId));
    let added = 0;

    rides.forEach(activity => {
      if (!existingStravaIds.has(activity.id)) {
        log.push(stravaActivityToLogEntry(activity));
        added++;
      }
    });

    if (added > 0) {
      // Sort by date, newest first
      log.sort((a, b) => new Date(b.date) - new Date(a.date));
      saveRideLog(log);
      renderLogEntries();
      updateLogSubtitle();
      renderWeeklyGoal();
      showToast(`${added} ride${added > 1 ? 's' : ''} synced from Strava`);
      if (navigator.vibrate) navigator.vibrate(40);
    } else if (!silent) {
      showToast('Already up to date');
      if (navigator.vibrate) navigator.vibrate(40);
    }

  } catch (e) {
    console.warn('Strava sync error:', e);
    if (!silent) showToast('Strava sync failed');
  } finally {
    if (btn && !silent) { btn.textContent = '🔄 Sync Strava'; btn.disabled = false; }
  }
}

// Background auto-sync on app open / foreground. Throttled to every 15 min so
// we don't hammer Strava's API; the manual 🔄 button still force-syncs anytime.
async function autoSyncStrava() {
  if (!getStravaTokens()) return; // only when connected
  const now = Date.now();
  const last = parseInt(localStorage.getItem('ridecheck_strava_lastsync') || '0', 10);
  if (now - last < 15 * 60 * 1000) return; // 15-min throttle
  localStorage.setItem('ridecheck_strava_lastsync', String(now)); // stamp before await to avoid double-fire
  syncStrava({ silent: true });
}

function updateStravaUI() {
  const tokens = getStravaTokens();
  const connected = !!tokens?.access_token;

  const syncBtn = $('btnStravaSync');
  if (syncBtn) syncBtn.style.display = connected ? '' : 'none';

  // Prominent Log-tab CTA: only surface it when there's something to do (connect).
  const connectBanner = $('stravaConnectBanner');
  if (connectBanner) connectBanner.style.display = connected ? 'none' : 'flex';

  const settingsBtn = $('stravaSettingsStatus');
  if (settingsBtn) {
    settingsBtn.textContent = connected ? 'Connected ✓' : 'Not connected';
    settingsBtn.style.color = connected ? 'var(--green)' : 'var(--text-faint)';
  }
}

function setupDebugStamp() {
  const el = $('debugBuild');
  if (el) el.textContent = 'BUILD: Jun 26 2026 17:10 UTC';
}

function setupStrava() {
  // Sync button on Log tab
  $('btnStravaSync')?.addEventListener('click', () => syncStrava()); // no arg: the click event must not become opts

  // Connect button in Settings
  $('stravaConnect')?.addEventListener('click', () => {
    if (getStravaTokens()) {
      if (confirm('Disconnect Strava?')) {
        clearStrava();
        showToast('Strava disconnected');
      }
    } else {
      // Real OAuth: bounce to Strava's login/consent, come back via handleStravaCallback().
      beginStravaAuth();
    }
  });

  // Prominent Connect CTA on the Log tab (only visible when not connected).
  $('stravaConnectBanner')?.addEventListener('click', beginStravaAuth);

  // If we just returned from Strava's consent screen, finish the handshake.
  handleStravaCallback();
  updateStravaUI();
}

// ─── SERVICE WORKER + AUTO-UPDATE ────────────────────────────
(function setupSW() {
  if (!('serviceWorker' in navigator)) return;

  navigator.serviceWorker.register('/sw.js').then(reg => {
    // Check for updates every time the app becomes visible
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update();
    });

    // New SW installed and waiting — reload silently to activate
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          // New version ready — reload to get it
          worker.postMessage('SKIP_WAITING');
        }
      });
    });
  }).catch(err => console.warn('SW registration failed:', err));

  // When new SW takes control, reload to get fresh HTML
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!refreshing) { refreshing = true; location.reload(); }
  });
})();


// ─── CLOUD LOG SYNC ───────────────────────────────────────────
// The ride log lives in localStorage, which iOS wipes when a home-screen PWA is
// uninstalled. Sync mirrors the log to a Netlify-backed store so it auto-restores
// on sign-in. Day-to-day it's invisible: a silent push on every log change and a
// pull on open. The ONLY user-facing step is a one-time magic-link sign-in per
// device (nothing survives an uninstall to identify you automatically).
const SYNC_FN = '/.netlify/functions/sync';

function getSyncSession() {
  try { return JSON.parse(localStorage.getItem('ridecheck_sync') || 'null'); } catch { return null; }
}
function setSyncSession(s) {
  if (s) localStorage.setItem('ridecheck_sync', JSON.stringify(s));
  else localStorage.removeItem('ridecheck_sync');
}

async function syncCall(payload, ms = 10000) {
  const res = await fetchWithTimeout(SYNC_FN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }, ms);
  let data = {}; try { data = await res.json(); } catch {}
  return { ok: res.ok, status: res.status, data };
}

// Sign-in, step 1: email the user a 6-digit code.
async function requestSyncCode(email) {
  showToast('Sending a sign-in code…');
  try {
    const { ok, data } = await syncCall({ action: 'request', email });
    if (!ok) { showToast('Could not send code — try again'); return false; }
    // Dev convenience only: server returns devCode when no mail provider is set
    // AND no allow-list is configured. In production (allow-list set) this never fires.
    if (data.devCode) { console.warn('Sync dev code:', data.devCode); showToast('Dev code in console'); return true; }
    showToast('Check your email for a 6-digit code');
    return true;
  } catch { showToast('Could not send code — try again'); return false; }
}

// Sign-in, step 2: exchange the emailed code for a session, then restore.
async function verifySyncCode(email, code) {
  try {
    const { ok, status, data } = await syncCall({ action: 'verify', email, code: String(code).trim() });
    if (status === 429) { showToast('Too many tries — request a new code'); return; }
    if (!ok || !data.sessionId) { showToast('Wrong or expired code — try again'); return; }
    setSyncSession({ sessionId: data.sessionId, email: data.email });
    updateSyncUI();
    showToast('Auto-sync on — restoring your rides…');
    await syncPull();
  } catch { showToast('Sign-in failed — try again'); }
}

// Drive the two prompts. (Native prompts keep this zero-dependency; both steps
// happen inside the app, so iOS never bounces sign-in out to Safari.)
async function startSyncSignIn() {
  const email = normalizeEmail(prompt('Enter your email to turn on auto-sync.\nWe’ll send a 6-digit sign-in code.') || '');
  if (!email) return;
  if (!isValidEmail(email)) { showToast('Enter a valid email'); return; }
  const sent = await requestSyncCode(email);
  if (!sent) return;
  const code = (prompt('Enter the 6-digit code from your email:') || '').trim();
  if (!code) return;
  await verifySyncCode(email, code);
}

// Pull the server copy and reconcile with whatever's local (union, no dupes).
// On a fresh install the local log is empty, so this restores everything.
async function syncPull() {
  const sess = getSyncSession();
  if (!sess?.sessionId) return;
  try {
    const { ok, status, data } = await syncCall({ action: 'pull', sessionId: sess.sessionId });
    if (status === 401) { setSyncSession(null); updateSyncUI(); showToast('Signed out — sign in again to sync'); return; }
    if (!ok) return;
    const local = getRideLog();
    const { merged, changedLocally, pushNeeded } = reconcile(local, data.rides || []);
    if (changedLocally) {
      localStorage.setItem('ridecheck_log', JSON.stringify(merged)); // write without re-triggering push
      renderLogEntries(); updateLogSubtitle();
      if (typeof renderLogStats === 'function') renderLogStats();
      if (typeof renderWeeklyGoal === 'function') renderWeeklyGoal();
      const added = merged.length - local.length;
      if (added > 0) showToast(`Restored ${added} ride${added !== 1 ? 's' : ''} from the cloud`);
    }
    if (pushNeeded) { saveRideLog(merged); } // server was behind — scheduleSyncPush fires
  } catch { /* offline / transient — try again next open */ }
}

// Debounced background push. Coalesces a burst of edits into one write.
let _syncPushTimer = null;
function scheduleSyncPush() {
  if (!getSyncSession()?.sessionId) return;
  clearTimeout(_syncPushTimer);
  _syncPushTimer = setTimeout(syncPushNow, 1500);
}
async function syncPushNow() {
  const sess = getSyncSession();
  if (!sess?.sessionId) return;
  try {
    const { status } = await syncCall({ action: 'push', sessionId: sess.sessionId, rides: getRideLog() });
    if (status === 401) { setSyncSession(null); updateSyncUI(); }
  } catch { /* transient — next change reschedules */ }
}

function signOutSync() {
  setSyncSession(null);
  updateSyncUI();
  showToast('Auto-sync off on this device');
}

// Reflect sync state in the Settings row.
function updateSyncUI() {
  const sess = getSyncSession();
  const status = $('syncSettingsStatus');
  const sub = $('syncSettingsSub');
  if (status) {
    status.textContent = sess?.sessionId ? 'On' : 'Off';
    status.style.color = sess?.sessionId ? 'var(--accent, #4caf50)' : 'var(--text-faint)';
  }
  if (sub) sub.textContent = sess?.email ? `Backed up as ${sess.email}` : 'Back up your log so an uninstall never wipes it';
}

function setupSync() {
  updateSyncUI();
  $('settingSync')?.addEventListener('click', () => {
    const sess = getSyncSession();
    if (sess?.sessionId) {
      if (confirm(`Auto-sync is on (${sess.email}). Turn it off on this device?\n\nYour rides stay backed up in the cloud — you can sign back in anytime.`)) signOutSync();
    } else {
      startSyncSignIn();
    }
  });
}

// ─── BOOT ─────────────────────────────────────────────────────
init();

// Check for a newer deploy shortly after load and whenever the app regains focus.
setTimeout(checkForUpdate, 4000);
setTimeout(autoSyncStrava, 3000); // background Strava refresh shortly after open

// Cloud log sync: pull the server copy on open (restores a wiped log).
if (getSyncSession()?.sessionId) syncPull();

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { checkForUpdate(); autoSyncStrava(); syncPull(); }
});

// ─── CONFIDENCE ───────────────────────────────────────────────
function calcConfidence(current, hourly, daily = appState.weather?.daily) {
  if (!current) return { score: 0, factors: [], verdict: bandVerdict({ score: 0 }) };

  const fl = current.apparent_temperature ?? current.temperature_2m ?? 65;

  // Rain chance for the current hour (the current block has no probability).
  const nowHour = locationNow().hour;
  const hrIdx = hourly?.time?.findIndex(t => new Date(t).getHours() === nowHour);
  const pop = hrIdx >= 0 ? (hourly.precipitation_probability?.[hrIdx] ?? 0) : 0;

  // Shared per-hour scorer — the same one the forecast and best-window use
  // (src/lib/scoring.js), so "right now" and "today" can't disagree.
  const inputs = {
    airTemp: current.temperature_2m ?? fl,
    fl,
    humid: current.relative_humidity_2m ?? 50,
    wind:  current.wind_speed_10m ?? 0,
    gusts: current.wind_gusts_10m ?? 0,
    code:  current.weather_code ?? 0,
    pop,
    uv:    current.uv_index ?? 0,
  };
  const { delta, factors, cats, feelsOnBike } = scoreHour(inputs);
  let score = 100 + delta;
  let daylightPts = 0, dark = null;

  // ── DAYLIGHT ──
  const hour = locationNow().hourF;
  const sunriseRaw = daily?.sunrise?.[0];
  const sunsetRaw  = daily?.sunset?.[0];
  const sunriseHour = sunriseRaw ? new Date(sunriseRaw).getHours() + new Date(sunriseRaw).getMinutes()/60 : 6;
  const sunsetHour  = sunsetRaw  ? new Date(sunsetRaw).getHours()  + new Date(sunsetRaw).getMinutes()/60 : 20;

  if (hour >= sunsetHour)            { daylightPts = 40; dark = 'after';  factors.push({ text: 'After sunset — use lights', level: 'bad' }); }
  else if (hour >= sunsetHour - 1)   { daylightPts = 8;  factors.push({ text: 'Near sunset', level: 'warn' }); }
  else if (hour < sunriseHour)       { daylightPts = 35; dark = 'before'; factors.push({ text: 'Before sunrise — use lights', level: 'bad' }); }
  score -= daylightPts;

  
  // ── AIR QUALITY ──
  const aqi = appState.airQuality?.current?.us_aqi ?? 0;
  if (aqi > 300)       { score -= 50; factors.push({ text: 'Hazardous air (' + aqi + ' AQI) \u2014 do not ride outdoors', level: 'bad' }); }
  else if (aqi > 200)  { score -= 40; factors.push({ text: 'Very unhealthy air (' + aqi + ' AQI) \u2014 ride indoors', level: 'bad' }); }
  else if (aqi > 150)  { score -= 25; factors.push({ text: 'Unhealthy air (' + aqi + ' AQI) \u2014 shorten your ride', level: 'bad' }); }
  else if (aqi > 100)  { score -= 10; factors.push({ text: 'Air quality unhealthy for sensitive (' + aqi + ' AQI)', level: 'warn' }); }
  else if (aqi > 50)   { score -= 3; }
  const aqPts = aqi > 300 ? 50 : aqi > 200 ? 40 : aqi > 150 ? 25 : aqi > 100 ? 10 : aqi > 50 ? 3 : 0;
  if (aqPts) cats.air = aqPts;

  // ── VERDICT BAND. Judged on the weather (+ air); darkness is a safety
  // call ("Ride with caution: after dark"), not a comfort cost, so it doesn't
  // drag the band — otherwise every evening would read "Tough ride: cold".
  // Wet roads in the last 12 hours count toward ice.
  // Indexed from the location's current hour (hourly starts at local midnight).
  const recentWet = hrIdx > 0 && (hourly.weather_code || [])
    .slice(Math.max(0, hrIdx - 12), hrIdx).some(isWetCode);
  const hazards = hazardsFor({ ...inputs, feelsOnBike }, { recentWet, aqi, dark });
  const verdict = bandVerdict({ score: Math.max(0, Math.min(100, score + daylightPts)), cats, hazards });

  return { score: Math.max(0, Math.min(100, score)), factors, verdict };
}


// ─── VERDICT BANDS (UI) ─────────────────────────────────────
// The rider sees a band + what to prep for, never the number (src/lib/bands.js).
const bandColor = sev => `var(--band-${sev})`;
const HAZARD_ICON = '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" style="vertical-align:-2px;flex-shrink:0"><path d="M12 2.5 1.5 21h21L12 2.5z" fill="#FACC15" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/><path d="M12 9v5.2" stroke="#111" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="17.4" r="1.25" fill="#111"/></svg>';
const cap1 = t => t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
const hazardFmt = () => ({ temp: f => `${toDisplay(f)}${unitLabel()}`, wind: m => toWindDisplay(m) });
// "rideable with thermal prep" / "a tough ride: cold" — for "Otherwise: …" lines.
function otherwiseText(v) {
  if (v.sev === 'great') return 'a great day to ride';
  if (v.sev === 'rideable') return `rideable ${v.cause || 'with prep'}`;
  return `${v.sev === 'tough' ? 'a tough ride' : 'not a riding day'}${v.cause ? ` (${v.cause})` : ''}`;
}
// Four segments, the current band lit. No needle: position inside a band
// would just be the number again.
function bandLadderHtml(sev) {
  const seg = b => `<div style="height:6px;border-radius:3px;background:${b === sev ? bandColor(sev) : 'var(--border)'}"></div>`;
  const lbl = b => `<span style="${b === sev ? `color:${bandColor(sev)};font-weight:700` : ''}">${BANDS[b].short}</span>`;
  return `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:12px">${BAND_ORDER.map(seg).join('')}</div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:4px;font-size:0.6rem;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-faint)">${BAND_ORDER.map(lbl).join('')}</div>`;
}

function renderConfidence(v, factors = []) {
  const hero = $('confidenceHero');
  const verdictEl = $('meterVerdict');
  if (!hero || !verdictEl || !v) return;
  const code = appState.weather?.current?.weather_code;
  const eyebrow = (inner, color = 'var(--text-faint)') =>
    `<div style="display:flex;align-items:center;gap:6px;font-family:'Space Grotesk',monospace;font-size:0.68rem;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${color}">${inner}</div>`;
  const big = (text, color) =>
    `<div style="font-family:'Space Grotesk',monospace;font-weight:700;font-size:1.85rem;line-height:1.05;letter-spacing:-0.02em;color:${color};margin-top:5px">${escHtml(text)}</div>`;

  if (v.caution) {
    verdictEl.innerHTML = eyebrow(`${HAZARD_ICON} Ride with caution`, 'var(--band-caution)')
      + big(cap1(v.caution.label), 'var(--band-caution)')
      + `<div style="font-size:0.86rem;color:var(--text);margin-top:7px;line-height:1.42">${escHtml(hazardWhy(v.caution, hazardFmt()))}</div>`
      + `<div style="font-size:0.78rem;color:var(--text-muted);margin-top:6px">Otherwise: <b style="color:${bandColor(v.sev)}">${escHtml(otherwiseText(v))}</b></div>`;
  } else {
    const suffix = v.cause ? (v.sev === 'rideable' ? v.cause : cap1(v.cause)) : '';
    verdictEl.innerHTML = eyebrow(`<span style="color:var(--text-muted);line-height:0">${code != null ? weatherSvg(code, 14) : ''}</span> Right now`)
      + big(v.label, bandColor(v.sev))
      + (suffix ? `<div style="font-family:'Space Grotesk',monospace;font-weight:500;font-size:1.08rem;color:var(--text);margin-top:2px">${escHtml(suffix)}</div>` : '');
  }
  if ($('meterLadder')) $('meterLadder').innerHTML = bandLadderHtml(v.sev);

  // The "why": up to three reasons, worst first, in the order the scorer gave them.
  const pills = $('heroPills');
  if (pills) {
    const pick = [...factors.filter(f => f.level === 'bad'), ...factors.filter(f => f.level !== 'bad')].slice(0, 3);
    const shown = factors.filter(f => pick.includes(f));
    pills.innerHTML = shown.map(f => `<span style="font-size:0.72rem;padding:4px 9px;border-radius:999px;background:var(--bg);border:1px solid var(--border);color:var(--text-muted)">${escHtml(f.text)}</span>`).join('');
    pills.style.display = shown.length ? 'flex' : 'none';
  }
  if ($('confidenceSummary')) $('confidenceSummary').textContent = verdictText(v);

  const stripe = $('heroHazardStripe');
  if (stripe) stripe.style.display = v.caution ? 'block' : 'none';
  hero.style.borderLeft = v.caution ? '1px solid var(--border)' : `4px solid ${bandColor(v.sev)}`;
  hero.style.paddingLeft = v.caution ? '20px' : '16px';
}

function renderConditionsPills(factors) {
  if (!$('conditionsPills')) return;
  $('conditionsPills').innerHTML = factors.map(f =>
    `<div class="cond-pill ${f.level}">${f.text}</div>`
  ).join('');
}

// Unified current-conditions card — one cohesive card with uniform tiles
// (icon + value + label), replacing the old separate quickStats/sunRow/aqCard.
function renderConditions(current, daily, aq) {
  const el = $('conditions');
  if (!el || !current) return;

  const uv = current.uv_index ?? daily?.uv_index_max?.[0] ?? null;
  const uvLabel = uv == null ? '–' : uv < 3 ? 'Low' : uv < 6 ? 'Mod' : uv < 8 ? 'High' : 'V.High';
  const wd = windDir(current.wind_direction_10m);
  const deg = current.wind_direction_10m ?? 0;
  const arrow = `<svg aria-hidden="true" focusable="false" viewBox="0 0 28 28" width="17" height="17" style="display:inline-block;vertical-align:-3px;transform:rotate(${deg}deg)"><circle cx="14" cy="14" r="12.5" fill="none" stroke="var(--border)" stroke-width="1.2"/><path d="M14 3 L17.5 12 L14 10 L10.5 12 Z" fill="var(--green)" opacity="0.9"/><circle cx="14" cy="14" r="1.8" fill="var(--text-faint)"/></svg>`;
  const windVal = wd ? `${toWindDisplay(current.wind_speed_10m)} ${arrow} ${wd.label}` : toWindDisplay(current.wind_speed_10m);
  const fmtTime = iso => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  const tile = (icon, value, label, opts = {}) => `
    <div style="background:var(--bg);border-radius:12px;padding:11px 13px;display:flex;align-items:center;gap:10px;${opts.span ? 'grid-column:1/-1;' : ''}">
      <span style="line-height:0;flex-shrink:0;color:var(--text-muted);">${icon}</span>
      <div style="min-width:0;">
        <div style="font-family:'Space Grotesk',monospace;font-weight:700;font-size:1.02rem;color:${opts.color || 'var(--text)'};line-height:1.15;">${value}</div>
        <div style="font-size:0.64rem;color:var(--text-faint);text-transform:uppercase;letter-spacing:0.04em;margin-top:2px;">${escHtml(label)}</div>
        ${opts.sub ? `<div style="font-size:0.62rem;color:var(--text-faint);margin-top:1px;">${escHtml(opts.sub)}</div>` : ''}
      </div>
    </div>`;

  const fl = current.apparent_temperature ?? current.temperature_2m;
  const tiles = [
    tile(uiIcon('thermometer', 22), `${toDisplay(fl)}${unitLabel()}`, 'Feels like', { sub: `Air ${toDisplay(current.temperature_2m)}${unitLabel()}` }),
    tile(uiIcon('wind', 22), windVal, 'Wind'),
    tile(uiIcon('droplet', 22), `${current.relative_humidity_2m}%`, 'Humidity'),
    tile(uiIcon('sun', 22), escHtml(uvLabel), `UV ${uv == null ? '' : Math.round(uv)}`),
  ];
  if (daily?.sunrise?.[0]) {
    tiles.push(tile(uiIcon('sunrise', 22), escHtml(fmtTime(daily.sunrise[0])), 'Sunrise'));
    tiles.push(tile(uiIcon('sunset', 22), escHtml(fmtTime(daily.sunset[0])), 'Sunset'));
  }
  if (aq?.current) {
    const aqi = aq.current.us_aqi ?? 0;
    const level = AQ_LEVELS.find(l => aqi <= l.max) || AQ_LEVELS[AQ_LEVELS.length - 1];
    const dot = `<svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" style="display:inline-block;vertical-align:middle"><circle cx="8" cy="8" r="6" fill="${level.color}"/></svg>`;
    tiles.push(tile(dot, `${Math.round(aqi)} AQI`, level.label, { span: true, color: level.color }));
  }

  el.setAttribute('style', 'background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:14px 16px;margin-bottom:10px;');
  el.innerHTML = `
    <div style="font-size:0.8rem;font-weight:700;color:var(--text);margin-bottom:10px;">Conditions</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">${tiles.join('')}</div>
  `;
}

function renderHourly(hourly) {
  if (!$('hourlyStrip')) return;
  const now = locationNow().wall; // location wall clock, comparable to new Date(naive forecast string)
  const windUnit = appState.tempUnit === 'C' ? 'km/h' : 'mph';
  const items = hourly.time
    .map((t,i) => ({ time:new Date(t), temp:(hourly.apparent_temperature?.[i] ?? hourly.temperature_2m[i]), code:hourly.weather_code[i], pop:hourly.precipitation_probability[i], wspd:hourly.wind_speed_10m?.[i], wdeg:hourly.wind_direction_10m?.[i] }))
    .filter(h => h.time > now).slice(0,8);
  $('hourlyStrip').innerHTML = items.map(h => {
    const wmo = WMO_CODES[h.code] || { icon:'🌡️' };
    const hr = h.time.getHours();
    const label = hr===0?'12am':hr===12?'12pm':hr<12?`${hr}am`:`${hr-12}pm`;
    // Per-hour wind, split into two card components: a direction arrow that
    // points the way the wind blows (data is the direction it comes FROM, so
    // add 180°) with its compass label, and a separate speed in the user's
    // unit — colored + ‼ once it's strong enough to matter to a rider.
    const wspd  = h.wspd ?? 0;
    const wd    = windDir(h.wdeg);
    const wDisp = appState.tempUnit === 'C' ? Math.round(wspd * 1.60934) : Math.round(wspd);
    const wColor = wspd >= 25 ? '#C1121F' : wspd >= 16 ? '#E9A01A' : 'var(--text-muted)';
    const wFlag  = wspd >= 16 ? '‼' : '';
    const arrow  = h.wdeg == null ? ''
      : `<span style="display:inline-block;transform:rotate(${Math.round(h.wdeg) + 180}deg);line-height:1">↑</span>`;
    return `<div class="hour-card">
      <span class="hour-time">${label}</span>
      <span class="hour-icon" style="color:var(--text-muted)">${weatherSvg(h.code, 22)}</span>
      <span class="hour-temp">${toDisplay(h.temp)}${unitLabel()}</span>
      <span class="hour-pop" style="opacity:${h.pop>15?1:0}">${h.pop>15?`💧${h.pop}%`:'-'}</span>
      <span class="hour-wind-dir" title="Wind from ${wd ? wd.label : '—'}">${arrow} ${wd ? wd.label : '—'}</span>
      <span class="hour-wind" title="Wind ${wDisp} ${windUnit}" style="color:${wColor}">${wDisp} ${windUnit}${wFlag}</span>
    </div>`;
  }).join('');
}

function renderWeekForecast(daily) {
  if (!daily?.time) { $('weekForecast').innerHTML = '<div class="empty-state">No forecast available.</div>'; return; }
  const days = daily.time.map((t,i) => {
    const code  = daily.weather_code[i];
    const wmo   = WMO_CODES[code] || { icon:'🌡️', rain:false };
    const maxT  = daily.temperature_2m_max[i];
    const minT  = daily.temperature_2m_min[i];
    // Use feels-like if available, fall back to air temp
    const maxFL = daily.apparent_temperature_max?.[i] ?? maxT;
    const minFL = daily.apparent_temperature_min?.[i] ?? minT;
    const wind  = daily.wind_speed_10m_max[i];
    const precip = daily.precipitation_sum[i];
    // ── HOURLY WINDOW-BASED SCORING ──
    // Score each rideable hour, then use the best 3-hour window
    const hourly = appState.weather?.hourly;
    let score = 0;
    let hourScores = null;      // hoisted out of the if-block so the timing-verdict logic below can read them
    let bestWindowStart = null;
    let hourRuns = [];          // { i, hour, input, r } per scored hour — for the verdict band
    let verdict = null, precipNote = '';
    let rideWin = null;

    if (hourly?.time) {
      const dayStr = t;
      hourScores = [];
      // Only hours with daylight count — the same rule as the Today and
      // day-detail window finders (it used to score 5 AM–9 PM, so a January
      // "evening" window landed after a 4:30 sunset).
      const sunriseH = daily.sunrise?.[i] ? new Date(daily.sunrise[i]).getHours() : 5;
      const sunsetH  = daily.sunset?.[i]  ? new Date(daily.sunset[i]).getHours()  : 21;
      const rideHour = hour => hour >= 5 && hour <= 21 && daylightPenalty(hour, sunriseH, sunsetH) !== null;

      hourly.time.forEach((ht, hi) => {
        if (!ht.startsWith(dayStr)) return;
        const hour = new Date(ht).getHours();
        if (!rideHour(hour)) return; // dark, or overnight

        // Shared per-hour scorer — see src/lib/scoring.js
        const input = hourInputs(hourly, hi);
        const r = scoreHour(input);
        hourRuns.push({ i: hi, hour, input, r });
        hourScores.push(Math.max(0, Math.min(100, 100 + r.delta + daylightPenalty(hour, sunriseH, sunsetH))));
      });
      
      // Best window as long as the ride (src/lib/window.js) — the same one the
      // hero, day sheet and share text use. Today starts from the next hour;
      // after dark it falls back to the day that was.
      const winOpts = { date: dayStr, sunrise: daily.sunrise?.[i], sunset: daily.sunset?.[i], mins: rideMins() };
      rideWin = bestRideWindow(hourly, { ...winOpts, ...(i === 0 ? { fromHour: locationNow().hour + 1, nowF: locationNow().hourF } : {}) })
        || (i === 0 ? bestRideWindow(hourly, winOpts) : null);
      bestWindowStart = rideWin ? Math.max(0, hourRuns.findIndex(w => w.i === rideWin.startIdx)) : 0;
      score = rideWin ? rideWin.score : 0;
      
      // No day-wide hazard penalty: storms, snow or heat inside the window are
      // already scored hour by hour, and outside it the ride misses them. It
      // used to take 15 off for snow at 4 PM, so the card said "Not a riding
      // day" for a noon ride the plan called Tough. The card now says when the
      // ride dodges them ("before snow", "before the heat").

      // ── VERDICT BAND for the best window: what it costs (cats) and what's
      // dangerous in it (hazards). Ice counts wet roads from earlier that day.
      const win = rideWin ? hourRuns.filter(w => rideWin.idx.includes(w.i)) : [];
      if (win.length) {
        const startIdx = win[0].i, endIdx = win[win.length - 1].i;
        const dayIdx = hourly.time.map((ht, hi) => ht.startsWith(dayStr) ? hi : -1).filter(hi => hi >= 0);
        const recentWet = dayIdx.some(hi => hi < startIdx && isWetCode(hourly.weather_code[hi]));
        const hazards = mergeHazards(win.map(w => hazardsFor({ ...w.input, feelsOnBike: w.r.feelsOnBike }, { recentWet })));
        verdict = bandVerdict({ score: Math.max(0, Math.min(100, score)), cats: averageCats(win.map(w => w.r.cats)), hazards });
        // Rain outside the window: say whether the window dodges it.
        const wetRide = hourRuns.filter(w => (w.i < startIdx || w.i > endIdx) && isWetCode(w.input.code));
        if (wetRide.length) {
          const codes = wetRide.map(w => w.input.code);
          const kind = codes.some(c => [95, 96, 99].includes(c)) ? 'storms'
            : codes.some(c => SNOW_CODES.includes(c)) ? 'snow'
            : codes.every(c => [51, 53, 55].includes(c)) ? 'drizzle' : 'rain';
          if (wetRide.every(w => w.i < startIdx)) precipNote = `after ${kind}`;
          else if (wetRide.every(w => w.i > endIdx)) precipNote = `before ${kind}`;
        }
        // Dangerous heat (feels over 95°F) outside the window, same idea.
        const hotRide = hourRuns.filter(w => (w.i < startIdx || w.i > endIdx) && w.input.fl > 95);
        const heatNote = !hotRide.length ? ''
          : hotRide.every(w => w.i > endIdx) ? 'before the heat'
          : hotRide.every(w => w.i < startIdx) ? 'after the heat' : '';
        precipNote = [precipNote, heatNote].filter(Boolean).join(', ');
      }

    } else {
      // Fallback to daily data if no hourly available
      score = 50;
      if (wmo.rain) score -= 25;
      if (maxFL > 95) score -= 30;
      else if (maxFL > 88) score -= 15;
      if (wind > 20) score -= 15;
    }
    
    score = Math.max(0, Math.min(100, score));
    
    // Store timing info for verdict labels
    const windowHour = bestWindowStart != null ? (hourRuns[bestWindowStart]?.hour ?? null) : null;
    const allDayGood = hourScores != null && hourScores.length > 0 && Math.min(...hourScores) >= 50;
    const timingHint = allDayGood ? 'all-day' 
      : windowHour !== null && windowHour < 11 ? 'morning'
      : windowHour !== null && windowHour >= 16 ? 'evening'  
      : windowHour !== null ? 'afternoon' : null;
    const sunsetRaw = daily.sunset?.[i];
    const sunset = sunsetRaw ? new Date(sunsetRaw).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : null;
    const sunriseRaw = daily.sunrise?.[i];
    const sunrise = sunriseRaw ? new Date(sunriseRaw).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : null;
    score = Math.max(0, Math.min(100, score));
    return { t, wmo, code, maxT, minT, maxFL, minFL, score, sunset, sunrise, timingHint: typeof timingHint !== 'undefined' ? timingHint : null,
      verdict: verdict || bandVerdict({ score }), precipNote, window: rideWin };
  });
  const bestScore = Math.max(...days.slice(1).map(d => d.score));
  appState.forecastDays = days;
  $('weekForecast').innerHTML = days.map((d,i) => {
    const date = new Date(d.t + 'T12:00:00');
    const dayName = i===0?'Today':i===1?'Tomorrow':date.toLocaleDateString([],{weekday:'short'});
    const isBest = d.score === bestScore && i > 0;
    const v = d.verdict;
    const color = bandColor(v.sev);
    // Today's card is the day's best window (the hero is "right now").
    const timing = i === 0 ? 'Best window'
      : d.timingHint === 'morning' ? 'Morning' : d.timingHint === 'afternoon' ? 'Afternoon' : d.timingHint === 'evening' ? 'Evening' : d.timingHint === 'all-day' ? 'All day' : '';
    const timingLabel = [timing, d.timingHint === 'all-day' ? '' : d.precipNote].filter(Boolean).join(', ');
    const bandHtml = v.caution
      ? `<div style="display:inline-flex;align-items:center;gap:5px;font-family:'Space Grotesk',monospace;font-weight:700;font-size:0.95rem;color:var(--band-caution)">${HAZARD_ICON} Caution</div>
         <div style="font-size:0.72rem;color:var(--text);margin-top:1px">${escHtml(v.caution.label)}</div>`
      : `<div style="display:inline-flex;align-items:center;gap:5px;font-family:'Space Grotesk',monospace;font-weight:700;font-size:0.95rem;color:${color}"><i style="width:8px;height:8px;border-radius:50%;background:${color};display:inline-block"></i>${v.short}</div>
         ${v.cause ? `<div style="font-size:0.72rem;color:var(--text);margin-top:1px">${escHtml(v.cause)}</div>` : ''}`;
    return `<div class="day-card ${isBest?'best-day':''}" data-daydate="${d.t}" style="cursor:pointer;position:relative;overflow:hidden;${v.caution ? 'padding-left:20px' : `border-left:4px solid ${color}`}">
      ${v.caution ? '<div aria-hidden="true" style="position:absolute;top:0;bottom:0;left:0;width:5px;background:repeating-linear-gradient(135deg,var(--hazard-yellow) 0 6px,#111 6px 12px)"></div>' : ''}
      <div class="day-name">${dayName}</div>
      <div class="day-icon" style="color:var(--text-muted)">${weatherSvg(d.code ?? 0, 28, d.wmo?.label || 'weather')}</div>
      <div class="day-temps">
        <div class="day-high">${toDisplay(d.maxFL)}${unitLabel()}</div>
        <div class="day-low">${toDisplay(d.minFL)}${unitLabel()}</div>
        <div style="font-size:0.68rem;color:var(--text-faint);margin-top:1px;">feels like</div>
        ${d.sunset ? `<div style="font-size:0.7rem;color:var(--text-faint);margin-top:3px;">${uiIcon('sunset', 12)} ${d.sunset}</div>` : ''}
      </div>
      <div class="day-score-wrap" style="text-align:right;max-width:128px">
        ${isBest?'<span class="best-day-badge">Best day</span>':''}
        ${bandHtml}
        ${timingLabel ? `<div class="day-score-label" style="margin-top:2px">${escHtml(timingLabel)}</div>` : ''}
      </div>
    </div>`;
  }).join('');

  // Click handler wired via delegation in setupForecastDetail
}


  

// ── FOOD TAB ──
// The ride the Food tab plans meals around: the pinned ride, else today's best
// window while it's still ahead. { date, start, leadH, feels } or null. After
// today's last chance, tomorrow's pinned ride or best window (for dinner).
function nextRideForFood() {
  const W = appState.weather;
  if (!W?.hourly?.time?.length) return null;
  if (appState.rideType === 'stationary' || appState.bikeType === 'stationary') return null;
  const ln = locationNow(), wall = locationWall();
  const lead = start => (Date.parse(start.slice(0, 16) + ':00Z') - Date.parse(wall + ':00Z')) / 3.6e6;
  const shape = p => p?.w?.fits && p.w.start > wall
    ? { date: p.date, start: p.w.start, leadH: lead(p.w.start), feels: W.hourly.apparent_temperature?.[p.w.startIdx] ?? null } : null;
  const pin = pinnedPlan();
  if (pin) return shape(pin);
  return shape(planFor({ date: ln.date, startHour: null })) || (W.daily?.time?.[1] ? shape(planFor({ date: W.daily.time[1], startHour: null })) : null);
}

function renderFoodTab() {
  const catEl = $('foodTabCategories');
  const chipsEl = $('foodTabChips');
  const resultEl = $('foodTabResult');
  if (!catEl) return;

  // Free-text food search (wired once; the input persists across re-renders).
  const searchEl = $('foodTabSearch');
  const searchResultEl = $('foodTabSearchResult');
  if (searchEl && !searchEl._wired) {
    searchEl._wired = true;
    searchEl.addEventListener('input', () => {
      const q = searchEl.value.trim();
      if (!q) { if (searchResultEl) searchResultEl.innerHTML = ''; return; }
      const curated = matchFood(q);
      if (curated) renderFoodResult(curated, searchResultEl);
      else renderNoFoodMatch(searchResultEl); // honest: not on our list + a timing rule of thumb
    });
  }
  // Always recalculate smart picks (context changes with time/rides)
  const alreadyWired = catEl._wired;

  // ── SMART PICKS based on context ──
  // Keyed to your ride when there is one: the pinned ride, else today's best
  // window (the one Today suggests), timed by how long until it starts; the
  // evening before tomorrow's ride, dinner for it. Otherwise the clock. Picks
  // used to follow the clock alone, so 3–7 PM said "Post-ride? Refuel" whether
  // or not you had ridden.
  const ln = locationNow(), hour = ln.hour; // location wall-clock, not the device's
  const next = nextRideForFood();
  const nowFl = appState.weather?.current?.apparent_temperature ?? appState.weather?.current?.temperature_2m ?? 70;
  const fl = next?.feels ?? nowFl;   // dress the menu for the ride, like the kit
  const isHot = fl >= 85;
  const isCold = fl < 45;

  // Check if rider recently logged a ride (within 3 hours of its end). Date-only
  // entries (imports) carry no time, so they never count as recent.
  const log = getRideLog();
  const endMs = e => {
    if (typeof e?.date !== 'string' || e.date.length < 16) return NaN;
    const t = new Date(e.date).getTime();   // wall-clock string, read as the device's local time
    return t + ((e.source === 'plan' || e.stravaId) && e.durationMins ? e.durationMins * 60000 : 0);   // those carry the start time
  };
  const recentRide = log.length && (Date.now() - endMs(log[0])) < 3 * 3600000;
  const rodeToday = log.some(e => typeof e?.date === 'string' && e.date.slice(0, 10) === ln.date);

  appState._recoveryPlan = '';
  let smartTitle = '';
  let smartPicks = [];
  // Whether these picks are pre-ride fuel or post-ride recovery — drives the
  // timing label on each card so a recovery pick never reads "3-4 hrs before".
  let smartContext = 'pre';

  if (recentRide) {
    smartContext = 'post';
    const lastRide = log[0];
    const rideDist = lastRide.distanceMi ? Math.round(lastRide.distanceMi) : 0;
    const rideUnit = lastRide.distanceUnit || 'mi';
    const rideFeel = lastRide.feel || 'good';
    const rideDistDisplay = rideUnit === 'km' ? Math.round(rideDist * 1.60934) + ' km' : rideDist + ' mi';

    const isLong = rideDist >= 30;
    const isShort = rideDist < 10;

    if (isShort) {
      smartTitle = '\u{1F3C1} Quick ' + rideDistDisplay + ' ride \u2014 light refuel';
      smartPicks = ['Banana','Greek yogurt','Water','Berries','Dates','Dark chocolate'];
    } else if (isLong) {
      smartTitle = '\u{1F3C1} ' + rideDistDisplay + ' done! Recovery is critical';
      smartPicks = ['Chocolate milk','Protein smoothie','Rice bowl','Pasta','Chicken breast','Sweet potato'];
    } else {
      smartTitle = '\u{1F3C1} ' + rideDistDisplay + ' ride \u2014 recover right';
      smartPicks = ['Chocolate milk','Protein smoothie','Rice bowl','Chicken breast','Greek yogurt','Berries'];
    }

    // Simple recovery advice
    const recoveryTip = isShort ? '' : isLong 
      ? 'Eat within 30 min \u2014 protein + carbs + a full bottle of water' + (isHot ? ' + electrolytes' : '')
      : 'Grab a snack with protein within 30 min' + (isHot ? ' and rehydrate' : '');
    const recoveryPlan = recoveryTip ? '<div style="margin-top:8px;font-size:0.85rem;color:var(--text-muted)">' + recoveryTip + '</div>' : '';

    smartTitle = smartTitle;
    // Store recovery plan to inject after smart picks
    appState._recoveryPlan = recoveryPlan;
  } else if (next && next.date === ln.date) {
    // Before today's ride, by how long until it starts.
    const at = fmtClock(next.start), lead = next.leadH;
    // Each bucket holds foods whose own timing label fits the lead (Pasta "3-4 hrs
    // before" only with 3+ hours to go, and so on).
    if (lead >= 2) {
      smartTitle = '\u{1F35D} Riding at ' + at + '? Eat a real meal now';
      smartPicks = isHot ? ['Oatmeal','Bagel','Eggs','Cereal','Smoothie','Water']
        : lead >= 3 ? ['Pasta','Rice','Oatmeal','Bagel','Eggs','Sweet potato']
        : ['Oatmeal','Bagel','Eggs','Pancakes','Cereal','Peanut butter toast'];
    } else if (lead >= 1) {
      smartTitle = '\u{1F96F} Riding at ' + at + '? A carb snack now';
      smartPicks = isHot ? ['Smoothie','Banana','Energy bar','Fig bar','Coconut water','Water'] : ['Banana','Smoothie','Energy bar','Trail mix','Fig bar','Greek yogurt'];
    } else {
      smartTitle = '\u{1F34C} Riding at ' + at + '? Quick carbs now';
      smartPicks = isHot ? ['Banana','Dates','Energy gel','Electrolyte drink','Water','Watermelon'] : ['Banana','Dates','Fig bar','Energy gel','Coffee','Water'];
    }
  } else if (next && hour >= 15) {
    // The evening before tomorrow's ride: dinner is its fuel.
    smartTitle = '\u{1F319} Riding tomorrow at ' + fmtClock(next.start) + '? Carbs tonight';
    smartPicks = ['Pasta','Rice','Sweet potato','Chicken breast','Salmon','Water'];
    smartContext = 'tonight';
  } else if (hour < 9) {
    smartTitle = '\u{2600}\uFE0F Morning ride? Fuel up';
    smartPicks = ['Oatmeal','Banana','Peanut butter toast','Coffee','Eggs','Greek yogurt'];
    if (isHot) smartPicks = ['Banana','Smoothie','Coffee','Greek yogurt','Watermelon','Water'];
  } else if (hour < 12) {
    smartTitle = '\u{1F6B4} Heading out? Quick fuel';
    smartPicks = ['Banana','Energy bar','Fig bar','Coffee','Dates','Peanut butter toast'];
    if (isHot) smartPicks = ['Banana','Watermelon','Coconut water','Energy gel','Electrolyte tablets','Water'];
  } else if (hour < 15) {
    smartTitle = '\u{1F34C} Afternoon ride picks';
    smartPicks = ['Energy bar','Banana','Trail mix','Fig bar','Stroopwafel','Water'];
    if (isHot) smartPicks = ['Watermelon','Coconut water','Electrolyte tablets','Energy gel','Banana','Water'];
  } else if (hour < 19 && rodeToday) {
    smartTitle = '\u{1F37D}\uFE0F Post-ride? Refuel';
    smartPicks = ['Chicken breast','Rice bowl','Pasta','Chocolate milk','Sweet potato','Protein smoothie'];
    smartContext = 'post';
  } else {
    smartTitle = '\u{1F319} Evening recovery';
    smartPicks = ['Cottage cheese','Greek yogurt','Berries','Dark chocolate','Tuna','Soup'];
    smartContext = 'post';
  }

  // A cold morning before riding: warm food. (This used to replace every pick
  // when cold, recovery and evening included: oatmeal and pancakes at 8 PM.)
  if (isCold && !recentRide && !next && hour < 12) {
    smartTitle = '\u{2744}\uFE0F Cold day picks';
    smartPicks = ['Oatmeal','Soup','Coffee','Pasta','Sweet potato','Pancakes'];
  }

  const smartCards = smartPicks.map(name => {
    const f = FOOD_DB.find(fd => fd.name === name);
    if (!f) return '';
    const color = f.score >= 75 ? 'var(--green)' : f.score >= 50 ? '#E9A01A' : '#C1121F';
    // In a recovery context, show a post-ride label — never the pre-ride
    // "hrs before" timing (foods like Pasta/Sweet potato are edible both ways).
    const timingLabel = smartContext === 'post' ? 'after ride'
      : smartContext === 'tonight' ? 'tonight'
      : (f.preTiming || f.when.split(",")[0]);
    return '<button class="smart-pick" data-food="' + escHtml(f.name) + '" style="flex:0 0 auto;display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 14px;background:var(--surface);border:1px solid var(--border);border-radius:12px;cursor:pointer;-webkit-appearance:none;min-width:80px;font-family:inherit">' +
      '<span style="font-family:var(--font-data);font-weight:700;font-size:1rem;color:' + color + '">' + f.score + '</span>' +
      '<span style="font-size:0.78rem;font-weight:600;color:var(--text)">' + escHtml(f.name) + '</span>' +
      '<span style="font-size:0.65rem;color:var(--text-faint)">' + timingLabel + '</span>' +
      '</button>';
  }).join('');

  // ── CATEGORIES ──
  const cats = [
    { id:'pre',    label:'\u{1F550} Pre-ride',  filter: f => f.when.includes('pre') },
    { id:'during', label:'\u{1F6B4} During',     filter: f => f.when.includes('during') },
    { id:'post',   label:'\u{1F3C1} Recovery',   filter: f => f.when.includes('post') },
    { id:'snacks', label:'\u{1F34C} Snacks',     filter: f => ['Banana','Nuts','Trail mix','Dates','Granola','Fig bar','Energy bar','Peanut butter','Gummy bears','Chocolate chip cookie','Jerky','Stroopwafel','Clif Bloks','Protein bar','Pickles','Greek yogurt','Peanut butter toast','Bagel'].includes(f.name) },
    { id:'avoid',  label:'\u26A0\uFE0F Avoid',  filter: f => f.when === 'avoid' },
  ];

  catEl.innerHTML = `
    <div style="margin-bottom:16px">
      <div style="font-weight:700;font-size:0.92rem;margin-bottom:10px">${smartTitle}</div>
      <div style="display:flex;gap:8px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;padding-bottom:4px">
        ${smartCards}
      </div>
      ${appState._recoveryPlan || ''}
    </div>
    <div style="height:1px;background:var(--border);margin-bottom:14px"></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      ${cats.map(c => '<button class="food-cat-pill" data-fcat="' + c.id + '">' + c.label + '</button>').join('')}
    </div>
  `;

  catEl._wired = true;

  // Wire smart pick taps
  catEl.querySelectorAll('.smart-pick').forEach(btn => {
    btn.addEventListener('click', () => {
      const food = FOOD_DB.find(f => f.name === btn.dataset.food);
      if (food) {
        renderFoodResult(food, resultEl);
        setTimeout(() => resultEl?.scrollIntoView({ behavior:'smooth', block:'start' }), 50);
      }
    });
  });

  function showCat(catId) {
    const cat = cats.find(c => c.id === catId);
    if (!cat) return;
    catEl.querySelectorAll('.food-cat-pill').forEach(b => b.classList.remove('active'));
    const btn = catEl.querySelector('[data-fcat="' + catId + '"]');
    if (btn) btn.classList.add('active');

    const foods = FOOD_DB.filter(cat.filter).sort((a,b) => b.score - a.score);
    if (resultEl) resultEl.innerHTML = '';
    if (chipsEl) {
      chipsEl.innerHTML = foods.map(f => {
        const color = f.score >= 75 ? 'var(--green)' : f.score >= 50 ? '#E9A01A' : '#C1121F';
        return '<button class="food-chip" data-food="' + escHtml(f.name) + '"><span class="food-chip-score" style="color:' + color + '">' + f.score + '</span> ' + escHtml(f.name) + '</button>';
      }).join('');
      chipsEl.querySelectorAll('.food-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          chipsEl.querySelectorAll('.food-chip').forEach(c => c.classList.remove('active'));
          chip.classList.add('active');
          const food = FOOD_DB.find(f => f.name === chip.dataset.food);
          renderFoodResult(food, resultEl);
          setTimeout(() => resultEl?.scrollIntoView({ behavior:'smooth', block:'start' }), 50);
        });
      });
    }
  }

  catEl.querySelectorAll('.food-cat-pill').forEach(btn => {
    btn.addEventListener('click', () => showCat(btn.dataset.fcat));
  });

  // Clear chips/result when smart picks refresh
  if (chipsEl) chipsEl.innerHTML = '';
  if (resultEl) resultEl.innerHTML = '';
}




// ── POST-RIDE RECOVERY CARD ON LOG TAB ──
function renderRecoveryCard(entry) {
  const el = $('logRecoveryCard');
  if (!el) return;

  const dist = entry.distanceMi ? Math.round(entry.distanceMi) : 0;
  const unit = entry.distanceUnit || 'mi';
  const distDisplay = unit === 'km' ? Math.round(dist * 1.60934) + ' km' : dist + ' mi';
  const isLong = dist >= 30;
  const isShort = dist < 10;
  const isHot = (appState.weather?.current?.apparent_temperature ?? 70) >= 85;

  const tip = isShort ? 'A light snack will do' 
    : isLong ? 'Eat within 30 min \u2014 protein + carbs + a full bottle of water' + (isHot ? ' + electrolytes' : '')
    : 'Grab a snack with protein within 30 min' + (isHot ? ' and rehydrate' : '');

  const picks = isShort 
    ? ['Banana','Greek yogurt','Water']
    : isLong 
    ? ['Chocolate milk','Protein smoothie','Rice bowl','Pasta']
    : ['Chocolate milk','Banana','Greek yogurt','Rice bowl'];

  const pickCards = picks.map(name => {
    const f = FOOD_DB.find(fd => fd.name === name);
    if (!f) return '';
    const color = f.score >= 75 ? 'var(--green)' : f.score >= 50 ? '#E9A01A' : '#C1121F';
    return '<button class="recovery-pick" data-food="' + escHtml(f.name) + '" style="flex:0 0 auto;display:flex;align-items:center;gap:6px;padding:8px 12px;background:var(--bg);border:1px solid var(--border);border-radius:8px;cursor:pointer;-webkit-appearance:none;font-family:inherit">' +
      '<span style="font-family:var(--font-data);font-weight:700;font-size:0.85rem;color:' + color + '">' + f.score + '</span>' +
      '<span style="font-size:0.82rem;font-weight:600;color:var(--text)">' + escHtml(f.name) + '</span></button>';
  }).join('');

  el.style.display = '';
  el.innerHTML = '<div style="padding:14px;background:var(--surface);border:1px solid var(--border);border-radius:12px;margin-bottom:14px">' +
    '<div style="font-weight:700;font-size:0.92rem;margin-bottom:4px">\u{1F3C1} ' + distDisplay + ' logged</div>' +
    '<div style="font-size:0.85rem;color:var(--text-muted);margin-bottom:10px">' + tip + '</div>' +
    '<div style="display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;padding-bottom:4px">' + pickCards + '</div>' +
    '<button id="seeAllRecovery" style="margin-top:10px;background:none;border:none;font-family:inherit;font-size:0.82rem;font-weight:600;color:var(--green);cursor:pointer;-webkit-appearance:none;padding:0">See all recovery picks \u2192</button>' +
    '</div>';

  // Wire food detail taps
  el.querySelectorAll('.recovery-pick').forEach(btn => {
    btn.addEventListener('click', () => {
      const food = FOOD_DB.find(f => f.name === btn.dataset.food);
      if (food) {
        // Switch to Food tab and show this food
        document.querySelectorAll('.nav-item').forEach(n => { n.classList.remove('active'); n.removeAttribute('aria-current'); });
        document.querySelectorAll('.tab-pane').forEach(p => { p.classList.remove('active'); p.scrollTop = 0; });
        document.querySelector('.nav-item[data-tab="tabFood"]')?.classList.add('active'); document.querySelector('.nav-item[data-tab="tabFood"]')?.setAttribute('aria-current','page');
        $('tabFood')?.classList.add('active');
        renderFoodTab();
        const resultEl = $('foodTabResult');
        renderFoodResult(food, resultEl);
        setTimeout(() => resultEl?.scrollIntoView({ behavior:'smooth', block:'start' }), 100);
      }
    });
  });

  // Wire "See all" link
  $('seeAllRecovery')?.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach(n => { n.classList.remove('active'); n.removeAttribute('aria-current'); });
    document.querySelectorAll('.tab-pane').forEach(p => { p.classList.remove('active'); p.scrollTop = 0; });
    document.querySelector('.nav-item[data-tab="tabFood"]')?.classList.add('active'); document.querySelector('.nav-item[data-tab="tabFood"]')?.setAttribute('aria-current','page');
    $('tabFood')?.classList.add('active');
    renderFoodTab();
  });

  // Auto-hide after 3 hours
  setTimeout(() => { el.style.display = 'none'; }, 3 * 3600000);
}

// ── TRAIL LINKS IN PREP ──
$('sectionTrails')?.addEventListener('toggle', function () {
  if (!this.open) return;
  const panel = $('trailLinksPrep');
  if (!panel || panel.innerHTML.trim()) return;
  panel.innerHTML = [
    {name:'Komoot', url:'https://www.komoot.com/discover', icon:'\u{1F6B5}', desc:'Routes & navigation'},
    {name:'Strava Heatmap', url:'https://www.strava.com/heatmap', icon:'\u{1F525}', desc:'Popular cycling routes'},
    {name:'RideWithGPS', url:'https://ridewithgps.com/find', icon:'\u{1F4CD}', desc:'Route planning'},
    {name:'OpenCycleMap', url:'https://www.opencyclemap.org/', icon:'\u{1F5FA}', desc:'Cycling-specific maps'},
    {name:'Trailforks', url:'https://www.trailforks.com/', icon:'\u{1F332}', desc:'MTB & gravel trails'},
    {name:'Google Maps Bike Shops', url:'https://www.google.com/maps/search/bike+shops+near+me', icon:'\u{1F6E0}', desc:'Nearby shops & repair'},
  ].map(l => '<a href="' + l.url + '" target="_blank" rel="noopener" style="display:flex;align-items:center;gap:12px;padding:12px;background:var(--surface);border:1px solid var(--border);border-radius:10px;text-decoration:none;color:var(--text)"><span style="font-size:1.2rem">' + l.icon + '</span><div><div style="font-weight:600;font-size:0.88rem">' + l.name + '</div><div style="font-size:0.78rem;color:var(--text-muted)">' + l.desc + '</div></div></a>').join('');
});

