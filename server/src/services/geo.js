import { db } from '../db.js';
import { badRequest } from '../lib/http.js';
import { getSetting } from './settings.js';

export const METERS_PER_MILE = 1609.344;

/** ZIP centres are reference data in the Website project. */
export async function lookupZip(zip) {
  return db.website.one('SELECT zip, city, state, lat, lng FROM zip_codes WHERE zip=$1', [zip]);
}

/**
 * Create a location row in a user project (client: a pg client or db handle of that project) from a ZIP code,
 * optionally with an exact point: one the member placed on the map ('manual') or their device's ('device').
 * The exact point is private (distances only). The public point is always the ZIP centre, so a home address can
 * never be worked out from it. An exact point must lie within MAX_PIN_MILES of the ZIP centre.
 */
export const MAX_PIN_MILES = 50;

/**
 * A ZIP code a few miles from another one (used to place a ghost account's job near a member it checks, never at the
 * member's own ZIP). One of the ZIPs between minMi and maxMi away, else the nearest other ZIP within 15 miles, else
 * the same ZIP.
 */
export async function nearbyZip(zip, minMi = 2, maxMi = 6) {
  const o = await lookupZip(zip);
  if (!o) return null;
  const rows = await db.website.many(
    `SELECT zip, city, state, d FROM (
       SELECT zip, city, state, 7917.6 * asin(sqrt(power(sin(radians(lat::float8 - $1::float8) / 2), 2)
              + cos(radians($1::float8)) * cos(radians(lat::float8)) * power(sin(radians(lng::float8 - $2::float8) / 2), 2))) AS d
         FROM zip_codes WHERE zip <> $3 AND lat BETWEEN $1::float8 - 0.3 AND $1::float8 + 0.3 AND lng BETWEEN $2::float8 - 0.4 AND $2::float8 + 0.4) x
      WHERE d <= 15 ORDER BY d`, [o.lat, o.lng, zip]);
  const band = rows.filter(r => r.d >= minMi && r.d <= maxMi);
  const pick = band.length ? band[Math.floor(Math.random() * band.length)] : rows[0];
  return pick ? { zip: pick.zip, city: pick.city, state: pick.state, miles: Math.round(pick.d * 10) / 10 } : { zip, city: o.city, state: o.state, miles: 0 };
}

/** Miles between the centres of two ZIP codes (null when one is unknown). */
export async function zipMiles(a, b) {
  if (a === b) return 0;
  const [x, y] = await Promise.all([lookupZip(a), lookupZip(b)]);
  if (!x || !y) return null;
  const r = Math.PI / 180, h = Math.sin((y.lat - x.lat) * r / 2) ** 2 + Math.cos(x.lat * r) * Math.cos(y.lat * r) * Math.sin((y.lng - x.lng) * r / 2) ** 2;
  return 7917.6 * Math.asin(Math.sqrt(h));
}
const milesApart = (a, b) => {
  const r = x => (x * Math.PI) / 180, R = 3958.8;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
export async function createLocation(client, { zip, lat = null, lng = null, precision = 'device' }) {
  const z = await lookupZip(zip);
  if (!z) throw badRequest("We couldn't find that ZIP code.", { zip: "We couldn't find that ZIP code." });
  const exact = lat != null && lng != null;
  if (exact && milesApart(z, { lat, lng }) > MAX_PIN_MILES) {
    const msg = `The location you chose is more than ${MAX_PIN_MILES} miles from ZIP code ${z.zip} (${z.city}, ${z.state}). Check the ZIP code or move the pin.`;
    throw badRequest(msg, { zip: msg });
  }
  const device = exact;
  const pLat = device ? lat : z.lat, pLng = device ? lng : z.lng;
  const r = await client.query(
    `INSERT INTO locations (zip, city, state, lat, lng, geog, public_lat, public_lng, public_geog, precision)
     VALUES ($1,$2,$3,$4,$5, ST_SetSRID(ST_MakePoint($5,$4),4326)::geography, $6,$7, ST_SetSRID(ST_MakePoint($7,$6),4326)::geography, $8)
     RETURNING id`,
    [z.zip, z.city, z.state, pLat, pLng, z.lat, z.lng, exact ? (precision === 'manual' ? 'manual' : 'device') : 'zip'],
  );
  return r.rows[0].id;
}

/**
 * The centre point of a search, from ?zip= or ?lat=&lng=.
 * Device coordinates are used for this one search only and are never stored.
 */
export async function searchOrigin(q, fallback = null) {
  if (q.lat != null && q.lng != null && q.lat !== '' && q.lng !== '') {
    const lat = Number(q.lat), lng = Number(q.lng);
    if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) throw badRequest('That location is not valid.');
    return { lat, lng, label: 'Your location' };
  }
  if (q.zip) {
    if (!/^\d{5}$/.test(q.zip)) throw badRequest('Enter a 5-digit ZIP code.', { zip: 'Enter a 5-digit ZIP code.' });
    const z = await lookupZip(q.zip);
    if (!z) throw badRequest("We couldn't find that ZIP code.", { zip: "We couldn't find that ZIP code." });
    return { lat: z.lat, lng: z.lng, label: `${z.city}, ${z.state} ${z.zip}` };
  }
  // A state (and city) chosen in the location filter: start from the city's centre, or the state's.
  const place = await placeOrigin(q);
  if (place) return place;
  if (fallback) return fallback;
  throw badRequest('Enter a ZIP code or share your location to search nearby.', { zip: 'Enter a ZIP code.' });
}

export async function searchRadius(q) {
  const map = await getSetting('map');
  const r = q.radius == null || q.radius === '' ? map.default_radius : Number(q.radius);
  if (!(r > 0)) throw badRequest('Choose a search radius.');
  return Math.min(r, map.max_radius);
}

/** The 50 states, DC and Puerto Rico, for the location filter. */
export const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', PR: 'Puerto Rico', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas',
  UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

/** ?state=XX and optional ?city=Name, checked: { state, city } or null. */
export function placeFilter(q) {
  const state = String(q.state || '').toUpperCase();
  if (!US_STATES[state]) return null;
  const city = String(q.city || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  return { state, city: city || null };
}

/** The centre of a chosen city (its most central ZIP) or state, as a search origin. */
export async function placeOrigin(q) {
  const f = placeFilter(q);
  if (!f) return null;
  if (f.city) {
    const c = await db.website.one(
      `WITH c AS (SELECT zip, city, state, lat, lng FROM zip_codes WHERE state=$1 AND lower(city)=lower($2)), m AS (SELECT avg(lat) AS lat, avg(lng) AS lng FROM c)
       SELECT c.* FROM c, m ORDER BY (c.lat-m.lat)^2 + (c.lng-m.lng)^2 LIMIT 1`, [f.state, f.city]);
    if (!c) throw badRequest(`We couldn't find ${f.city} in ${US_STATES[f.state]}.`, { city: 'Pick a city from the list.' });
    return { lat: c.lat, lng: c.lng, label: `${c.city}, ${c.state}`, place: f };
  }
  const s = await db.website.one('SELECT avg(lat) AS lat, avg(lng) AS lng FROM zip_codes WHERE state=$1', [f.state]);
  if (s?.lat == null) throw badRequest('That state is not in our ZIP code list.');
  return { lat: s.lat, lng: s.lng, label: US_STATES[f.state], place: f };
}

// ---------- Default ZIP for a city and state that are not a postal city in zip_codes ----------
// A few common names that are areas, not places.
const AREA_ALIASES = { 'hamptons|NY': 'Southampton', 'the hamptons|NY': 'Southampton', 'manhattan|NY': 'New York', 'brooklyn|NY': 'Brooklyn' };
const cleanCity = c => String(c || '').replace(/\s+/g, ' ').trim().slice(0, 120);
/** Names to try for a city: as written, without "Township"/"Twp"/"Village"/"Borough", and St./Saint, Ft./Fort, Mt./Mount. */
function cityNames(city, state) {
  const c = cleanCity(city);
  const out = [AREA_ALIASES[`${c.toLowerCase()}|${state}`], c, c.replace(/\b(township|twp\.?|village|borough|city|town|cdp)\b/gi, '').replace(/\s+/g, ' ').trim()];
  for (const n of [...out]) {
    if (!n) continue;
    out.push(n.replace(/^st\.? /i, 'Saint '), n.replace(/^saint /i, 'St. '), n.replace(/^ft\.? /i, 'Fort '), n.replace(/^mt\.? /i, 'Mount '));
  }
  return [...new Set(out.filter(n => n && n.length > 1))];
}

/**
 * The city's common ZIP code: for a postal city, its ZIP nearest the middle of its ZIPs (as the collector does); for any
 * other place in the GeoNames list (a city whose ZIPs carry another postal name, a township, a neighbourhood), the ZIP
 * nearest the place's centre. Returns { zip, city, state, via } or null when the place is not found.
 */
export async function defaultZipFor(city, state) {
  state = String(state || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(state) || !cleanCity(city)) return null;
  for (const name of cityNames(city, state)) {
    const z = await db.website.one(
      `WITH c AS (SELECT zip, city, state, lat, lng FROM zip_codes WHERE state=$1 AND lower(city)=lower($2)), m AS (SELECT avg(lat) AS lat, avg(lng) AS lng FROM c)
       SELECT c.zip, c.city, c.state FROM c, m ORDER BY (c.lat-m.lat)^2 + (c.lng-m.lng)^2 LIMIT 1`, [state, name]);
    if (z) return { ...z, via: 'postal city' };
  }
  for (const name of cityNames(city, state)) {
    const p = await db.website.one(
      `SELECT name, lat, lng FROM geo_places WHERE state=$1 AND (lower(name)=lower($2) OR lower(ascii_name)=lower($2) OR lower(name) LIKE lower($2)||' district' OR lower(name)=lower($2)||' township')
        ORDER BY (lower(name)=lower($2) OR lower(ascii_name)=lower($2)) DESC, population DESC, (feature LIKE 'PPLA%' OR feature='PPLC') DESC, (feature='PPLX') ASC LIMIT 1`, [state, name]).catch(() => null);
    if (!p) continue;
    const z = await db.website.one(
      `SELECT zip, city, state FROM zip_codes WHERE state=$1 AND lat BETWEEN $2::float8-1 AND $2::float8+1 AND lng BETWEEN $3::float8-1.3 AND $3::float8+1.3
        ORDER BY (lat-$2::float8)^2 + ((lng-$3::float8)*cos(radians($2::float8)))^2 LIMIT 1`, [state, p.lat, p.lng]);
    if (z) return { ...z, via: `nearest ZIP to ${p.name}` };
  }
  return null;
}
