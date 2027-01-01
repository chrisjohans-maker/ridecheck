import { describe, it, expect } from 'vitest';
import { knownPlace, fromOpenMeteo, openMeteoGeocodeUrl } from '../src/lib/places.js';

const hist = [
  { postal: 'Chicago', label: 'Chicago, Illinois, US', city: 'Chicago', state: 'Illinois', country: 'US', lat: 41.92, lon: -87.65 },
  { postal: '60201', label: 'Evanston, Illinois, US', city: 'Evanston', state: 'Illinois', country: 'US', lat: 42.04, lon: -87.69 },
  { postal: 'Oak Park', label: 'Oak Park, Illinois, US', city: 'Oak Park', lat: null, lon: null }, // migrated, never looked up
];

describe('knownPlace', () => {
  it('matches what was typed, the label, or the city, ignoring case and spaces', () => {
    expect(knownPlace('chicago ', hist)).toMatchObject({ lat: 41.92, lon: -87.65, label: 'Chicago, Illinois, US' });
    expect(knownPlace('60201', hist)).toMatchObject({ city: 'Evanston', postal: '60201' });
    expect(knownPlace('Evanston, Illinois, US', hist)).toMatchObject({ lat: 42.04 });
    expect(knownPlace('evanston', hist)).toMatchObject({ lat: 42.04 });
  });

  it('skips entries without coordinates, and unknown or empty queries', () => {
    expect(knownPlace('Oak Park', hist)).toBeNull();
    expect(knownPlace('Denver', hist)).toBeNull();
    expect(knownPlace('', hist)).toBeNull();
    expect(knownPlace('Chicago', [null, undefined])).toBeNull();
    expect(knownPlace('Chicago', null)).toBeNull();
  });

  it('takes the first match, so the last check wins over older history', () => {
    const last = { postal: 'Chicago', label: 'Chicago, Illinois, US', city: 'Chicago', lat: 41.88, lon: -87.63 };
    expect(knownPlace('Chicago', [last, ...hist]).lat).toBe(41.88);
  });

  it('fills a missing city and label from what is there', () => {
    expect(knownPlace('x', [{ postal: 'x', city: 'Aurora', state: 'Illinois', lat: 41.7, lon: -88.3 }]))
      .toMatchObject({ label: 'Aurora, Illinois', city: 'Aurora' });
    expect(knownPlace('x', [{ postal: 'x', label: 'Aurora, Illinois, US', lat: 41.7, lon: -88.3 }]))
      .toMatchObject({ city: 'Aurora' });
  });
});

describe('Open-Meteo geocoding', () => {
  it('maps results to the app’s place shape', () => {
    const data = { results: [
      { name: 'Chicago', admin1: 'Illinois', country_code: 'us', country: 'United States', latitude: 41.85, longitude: -87.65 },
      { name: 'Nowhere', latitude: null, longitude: 1 },
      { name: 'Reykjavík', country_code: 'IS', country: 'Iceland', latitude: 64.1, longitude: -21.9 },
    ] };
    expect(fromOpenMeteo(data)).toEqual([
      { lat: 41.85, lon: -87.65, city: 'Chicago', state: 'Illinois', country: 'US', countryName: 'United States', label: 'Chicago, Illinois, US' },
      { lat: 64.1, lon: -21.9, city: 'Reykjavík', state: '', country: 'IS', countryName: 'Iceland', label: 'Reykjavík, IS' },
    ]);
  });

  it('finds nothing in an empty or malformed answer', () => {
    expect(fromOpenMeteo({})).toEqual([]);
    expect(fromOpenMeteo(null)).toEqual([]);
  });

  it('encodes the query', () => {
    expect(openMeteoGeocodeUrl(' Chicago, IL ', 6)).toBe('https://geocoding-api.open-meteo.com/v1/search?name=Chicago%2C%20IL&count=6&language=en&format=json');
  });
});
