import { Router } from 'express';
import { db } from '../db.js';
import { config } from '../config.js';
import { US_STATES } from '../services/geo.js';
import { CARE_JOB_TYPES } from '../services/careFeed.js';

/**
 * GET /api/geo/ip: the visitor's approximate area, from their IP address (home page, ZIP suggestions, dishwashing jobs).
 *
 * On Vercel the edge network adds the visitor's IP location to every request (x-vercel-ip-* headers), so no
 * outside provider or key is needed and the IP address itself is never sent anywhere. The result is only a
 * suggestion for where to search: it is rounded to the centre of the nearest ZIP code and never stored.
 * Elsewhere (local development, other hosts) there is no location and the page shows the plain map.
 */
const r = Router();

const header = (req, name) => {
  const v = req.get(name);
  if (!v) return '';
  try { return decodeURIComponent(v); } catch { return v; }
};

/** The request's approximate US area (nearest ZIP centre) from its IP address, or null. Never stored. */
export async function ipArea(req) {
  // Only Vercel sets these headers (it replaces any a visitor sends). Elsewhere they are ignored in production.
  if (!config.onVercel && config.isProd) return null;
  const country = header(req, 'x-vercel-ip-country');
  const lat = Number(req.get('x-vercel-ip-latitude'));
  const lng = Number(req.get('x-vercel-ip-longitude'));
  if (country !== 'US' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  // Prefer the ZIP the network reports; otherwise the nearest ZIP centre (about 41,000 rows: a quick scan).
  const postal = header(req, 'x-vercel-ip-postal-code').slice(0, 5);
  let z = /^\d{5}$/.test(postal) ? await db.website.one('SELECT zip, city, state, lat, lng FROM zip_codes WHERE zip=$1', [postal]) : null;
  z ??= await nearestZip(lat, lng);
  return z || null;
}

/** Straight-line miles between two { lat, lng } points. */
export function milesBetween(a, b) {
  const rad = x => (x * Math.PI) / 180, R = 3958.8;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

r.get('/geo/ip', async (req, res) => {
  const z = await ipArea(req);
  if (!z) return res.json({ found: false });
  res.json({ found: true, city: z.city, state: z.state, zip: z.zip, lat: z.lat, lng: z.lng });
});

/**
 * GET /api/geo/near?lat=..&lng=..: the nearest US ZIP area to a point the visitor's browser shared
 * ("Use my exact location"). Used only to name the area; the point is not stored or logged.
 */
r.get('/geo/near', async (req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  // Rough box around the US, Alaska and Hawaii included.
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 17 || lat > 72 || lng < -180 || lng > -64) return res.json({ found: false });
  const z = await nearestZip(lat, lng);
  if (!z) return res.json({ found: false });
  res.json({ found: true, city: z.city, state: z.state, zip: z.zip });
});

/** GET /api/geo/zip/:zip: a ZIP code's city and centre point (public reference data), for the map pin picker. */
r.get('/geo/zip/:zip', async (req, res) => {
  if (!/^\d{5}$/.test(req.params.zip)) return res.json({ found: false });
  const z = await db.website.one('SELECT zip, city, state, lat, lng FROM zip_codes WHERE zip=$1', [req.params.zip]);
  res.json(z ? { found: true, ...z } : { found: false });
});

/** GET /api/geo/states: the states for the location filter. */
r.get('/geo/states', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=86400');
  res.json({ results: Object.entries(US_STATES).map(([code, name]) => ({ code, name })) });
});

/** GET /api/geo/cities?state=XX&q=par: city names in a state (public ZIP reference data), for the city filter. */
r.get('/geo/cities', async (req, res) => {
  const state = String(req.query.state || '').toUpperCase();
  if (!US_STATES[state]) return res.json({ results: [] });
  const q = String(req.query.q || '').trim().slice(0, 40).replace(/[%_\\]/g, '');
  const rows = await db.website.many(
    `SELECT min(city) AS city FROM zip_codes WHERE state=$1 AND ($2 = '' OR lower(city) LIKE lower($2) || '%')
      GROUP BY lower(city) ORDER BY count(*) DESC, 1 LIMIT 25`, [state, q]);
  res.set('Cache-Control', 'public, max-age=3600');
  res.json({ results: rows.map(x => x.city) });
});

/** GET /api/care-job-types: the care job types for the Care Jobs filter. */
r.get('/care-job-types', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=3600, s-maxage=86400');   // fixed list: the edge keeps it too
  res.json({ results: Object.entries(CARE_JOB_TYPES).map(([slug, name]) => ({ slug, name })) });
});

export function nearestZip(lat, lng) {
  return db.website.one(
    'SELECT zip, city, state, lat, lng FROM zip_codes ORDER BY (lat-$1)*(lat-$1) + ((lng-$2)*cos(radians($1)))*((lng-$2)*cos(radians($1))) LIMIT 1',
    [lat, lng]);
}

export default r;
