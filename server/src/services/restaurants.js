import { db } from '../db.js';

/**
 * Restaurants, cafés and fast-food places across the US, stored in the Website project.
 *
 * They come from the Overture Maps Foundation's open places data (CDLA-Permissive-2.0), loaded in bulk by
 * `npm run import-restaurants` (scripts/import-restaurants.js), so a page never waits on an outside service.
 * These are places that may need dishwashers, with their public business details (name, address, phone,
 * website). They are not job openings and the site never says they are hiring: positions only come from
 * employers who post a job here.
 */
export const RESTAURANT_SOURCE = { name: 'Overture Maps Foundation', url: 'https://overturemaps.org/', license: 'CDLA-Permissive-2.0' };

/** Overture's basic_category → the kind shown on the site. Anything else is not loaded. */
export const KIND_OF = {
  restaurant: 'restaurant', casual_eatery: 'restaurant',
  fast_food_restaurant: 'fast_food',
  cafe: 'cafe', coffee_shop: 'cafe',
};
const t = (v, max) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
const url = v => {
  const s = t(v, 300); if (!s) return null;
  try {
    // Without the query string (mostly tracking codes); too long or not http(s): no link.
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    const out = u.origin + u.pathname;
    return /^https?:$/.test(u.protocol) && out.length <= 300 ? out : null;
  } catch { return null; }
};
/** "+13125550199" → "(312) 555-0199"; anything else is kept as given. */
const phone = v => {
  const s = t(v, 40); if (!s) return null;
  const d = s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : s;
};
/** "mexican_restaurant" → "Mexican"; generic categories give nothing. */
const cuisine = v => {
  const s = t(v, 80); if (!s) return null;
  const c = s.replace(/_(restaurant|food)$/, '').replace(/_/g, ' ');
  return Object.hasOwn(KIND_OF, s) || /^(restaurant|food|eat and drink)$/.test(c) ? null : c[0].toUpperCase() + c.slice(1);
};

/** One Overture place (as the import selects it) → one row, or null without a name, a position, a state or a wanted kind. */
export function toPlace(p) {
  const name = t(p?.name, 200), kind = KIND_OF[p?.category];
  const lat = Number(p?.lat), lng = Number(p?.lng);
  const state = String(p?.state ?? '').toUpperCase().replace(/^US-/, '');
  if (!name || !kind || !Number.isFinite(lat) || !Number.isFinite(lng) || !/^[A-Z]{2}$/.test(state)) return null;
  const zip = /^\d{5}/.exec(String(p.zip ?? ''))?.[0] ?? null;
  return {
    name, kind, cuisine: cuisine(p.cuisine),
    street: t(p.street, 200), city: t(p.city, 100), state, zip,
    phone: phone(p.phone), website: url(p.website), lat, lng,
  };
}

const COLS = ['name', 'kind', 'cuisine', 'street', 'city', 'state', 'zip', 'phone', 'website', 'lat', 'lng'];
/** Insert rows in one statement (the import sends batches of a thousand), on `client` (a transaction) or the pool. */
export async function storePlaces(rows, client = db.website) {
  if (!rows.length) return 0;
  const vals = [], ph = rows.map((r, i) => `(${COLS.map((c, j) => { vals.push(r[c]); return `$${i * COLS.length + j + 1}`; }).join(',')})`);
  await client.query(`INSERT INTO restaurants (${COLS.join(',')}) VALUES ${ph.join(',')}`, vals);
  return rows.length;
}

const R = 3958.8;
/** Stored restaurants within `radius` miles of a point, nearest first. */
export async function nearbyRestaurants({ lat, lng }, radius, limit = 150) {
  const dLat = radius / 69, dLng = radius / (69 * Math.max(0.2, Math.cos(lat * Math.PI / 180)));
  const rows = await db.website.many(
    `SELECT * FROM (
       SELECT r.*, ${R} * 2 * asin(sqrt(power(sin(radians(r.lat-$1)/2),2) + cos(radians($1))*cos(radians(r.lat))*power(sin(radians(r.lng-$2)/2),2))) AS distance_miles
         FROM restaurants r WHERE r.lat BETWEEN $1-$3 AND $1+$3 AND r.lng BETWEEN $2-$4 AND $2+$4) x
      WHERE distance_miles <= $5 ORDER BY distance_miles LIMIT $6`, [lat, lng, dLat, dLng, radius, limit]);
  return rows.map(restaurantOut);
}

export function restaurantOut(r) {
  return {
    id: `r${r.id}`, name: r.name, kind: r.kind, cuisine: r.cuisine,
    address: { street: r.street, city: r.city, state: r.state, zip: r.zip },
    phone: r.phone, website: r.website,
    mapPoint: { lat: r.lat, lng: r.lng },
    distanceMiles: r.distance_miles != null ? Math.round(r.distance_miles * 10) / 10 : null,
  };
}

/** How many restaurants are stored. */
export async function restaurantStats() {
  return db.website.one('SELECT count(*)::int AS total FROM restaurants');
}
