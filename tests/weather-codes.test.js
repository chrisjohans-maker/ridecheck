import { describe, it, expect } from 'vitest';
import { nwsTextToWMO, nwsWind, nwsDir, WMO_CODES, SNOW_CODES, worstCode } from '../src/lib/weather-codes.js';

describe('nwsTextToWMO', () => {
  // Regression: "Freezing Rain" contains "rain" — freezing must be matched FIRST, not as plain rain.
  it('maps freezing/ice to 66 before the plain-rain branch', () => {
    expect(nwsTextToWMO('Freezing Rain')).toBe(66);
    expect(nwsTextToWMO('Light Freezing Rain')).toBe(66);
    expect(nwsTextToWMO('Sleet')).toBe(66);
    expect(nwsTextToWMO('Wintry Mix')).toBe(66);
    expect(nwsTextToWMO('Ice Pellets')).toBe(66);
  });

  it('maps ordinary conditions correctly', () => {
    expect(nwsTextToWMO('Rain')).toBe(63);
    expect(nwsTextToWMO('Heavy Rain')).toBe(65);
    expect(nwsTextToWMO('Sunny')).toBe(0);
    expect(nwsTextToWMO('Partly Sunny')).toBe(2); // 'partly' branch
    expect(nwsTextToWMO('Partly Cloudy')).toBe(2); // 'partly' branch, not overcast
    expect(nwsTextToWMO('Mostly Cloudy')).toBe(3); // still overcast, unaffected by the partly fix
    expect(nwsTextToWMO('Overcast')).toBe(3);
    expect(nwsTextToWMO('Thunderstorm')).toBe(95);
    expect(nwsTextToWMO('')).toBe(2); // unknown default
  });
});

describe('WMO_CODES table', () => {
  it('includes freezing-rain codes with a rain flag', () => {
    expect(WMO_CODES[66].label).toMatch(/freezing/i);
    expect(WMO_CODES[67].label).toMatch(/freezing/i);
    expect(WMO_CODES[66].rain).toBe(true);
  });
  it('clear sky is not rain', () => {
    expect(WMO_CODES[0].rain).toBe(false);
  });
});

describe('nwsWind / nwsDir', () => {
  it('parses NWS wind speed strings (takes the upper bound when a range)', () => {
    expect(nwsWind('10 mph')).toBe(10);
    expect(nwsWind('10 to 15 mph')).toBe(15);
    expect(nwsWind('')).toBe(0);
    expect(nwsWind(null)).toBe(0);
  });
  it('maps compass directions to degrees', () => {
    expect(nwsDir('N')).toBe(0);
    expect(nwsDir('E')).toBe(90);
    expect(nwsDir('SW')).toBe(225);
    expect(nwsDir('???')).toBe(0); // unknown fallback
  });
});

describe('snow (NWS text)', () => {
  // These used to map to Rain / Light rain / Partly cloudy.
  it.each([
    ['Snow Showers', 85],
    ['Snow Showers Likely', 85],
    ['Chance Snow Showers', 71],
    ['Slight Chance Snow Showers', 2],
    ['Flurries', 71],
    ['Chance Flurries', 71],
    ['Light Snow', 71],
    ['Snow', 73],
    ['Snow Likely', 73],
    ['Heavy Snow', 75],
    ['Heavy Snow Showers', 86],
    ['Blizzard', 75],
    ['Rain And Snow Showers', 85],
    ['Chance Rain And Snow', 71],
    ['Blowing Snow', 71],
  ])('%s → %i', (text, code) => expect(nwsTextToWMO(text)).toBe(code));
  it('leaves rain and freezing rain alone', () => {
    expect(nwsTextToWMO('Rain Showers Likely')).toBe(63);
    expect(nwsTextToWMO('Chance Rain Showers')).toBe(61);
    expect(nwsTextToWMO('Freezing Rain')).toBe(66);
    expect(nwsTextToWMO('Wintry Mix')).toBe(66);
  });
});

describe('snow (Open-Meteo codes)', () => {
  it('every snow code has a label and is not flagged as rain', () => {
    for (const c of SNOW_CODES) {
      expect(WMO_CODES[c]?.label).toBeTruthy();
      expect(WMO_CODES[c].rain).toBe(false);
    }
  });
  it('96 (thunderstorm with hail) has a label', () => {
    expect(WMO_CODES[96].label).toMatch(/thunder/i);
  });
});

describe('worstCode', () => {
  it('ranks by severity, not by number', () => {
    expect(worstCode([85, 75])).toBe(75); // heavy snow beats light snow showers
    expect(worstCode([3, 61, 2])).toBe(61);
    expect(worstCode([66, 85])).toBe(66); // freezing rain beats snow showers
    expect(worstCode([95, 66])).toBe(95);
    expect(worstCode([0, 1, 2])).toBe(2);
  });
  it('handles empty input', () => {
    expect(worstCode([])).toBe(null);
  });
});
