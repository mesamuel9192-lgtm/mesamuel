import { Router } from 'express';
import { geoAlbersUsa } from 'd3-geo';
import { db } from '../db.js';
import { config } from '../config.js';

/**
 * GET /api/geo/ip: the visitor's approximate area, from their IP address, for the home page map.
 *
 * On Vercel the edge network adds the visitor's IP location to every request (x-vercel-ip-* headers), so no
 * outside provider or key is needed and the IP address itself is never sent anywhere. The result is only a
 * suggestion for where to search: it is rounded to the centre of the nearest ZIP code and never stored.
 * Elsewhere (local development, other hosts) there is no location and the page shows the plain map.
 */
const r = Router();

// The same projection as images/us-map.svg (us-atlas "albers" files: 975 x 610, Alaska and Hawaii as insets).
const projection = geoAlbersUsa().scale(1300).translate([487.5, 305]);

const header = (req, name) => {
  const v = req.get(name);
  if (!v) return '';
  try { return decodeURIComponent(v); } catch { return v; }
};

r.get('/geo/ip', async (req, res) => {
  // Only Vercel sets these headers (it replaces any a visitor sends). Elsewhere they are ignored in production.
  if (!config.onVercel && config.isProd) return res.json({ found: false });
  const country = header(req, 'x-vercel-ip-country');
  const lat = Number(req.get('x-vercel-ip-latitude'));
  const lng = Number(req.get('x-vercel-ip-longitude'));
  if (country !== 'US' || !Number.isFinite(lat) || !Number.isFinite(lng)) return res.json({ found: false, country: country || null });

  // Prefer the ZIP the network reports; otherwise the nearest ZIP centre (about 41,000 rows: a quick scan).
  const postal = header(req, 'x-vercel-ip-postal-code').slice(0, 5);
  let z = /^\d{5}$/.test(postal) ? await db.website.one('SELECT zip, city, state, lat, lng FROM zip_codes WHERE zip=$1', [postal]) : null;
  z ??= await db.website.one(
    'SELECT zip, city, state, lat, lng FROM zip_codes ORDER BY (lat-$1)*(lat-$1) + ((lng-$2)*cos(radians($1)))*((lng-$2)*cos(radians($1))) LIMIT 1',
    [lat, lng]);
  if (!z) return res.json({ found: false, country });

  const p = projection([z.lng, z.lat]);
  res.json({
    found: true,
    city: z.city, state: z.state, zip: z.zip, lat: z.lat, lng: z.lng,
    // Position on the map image, as fractions of its width and height (null if outside the map).
    map: p ? { x: +(p[0] / 975).toFixed(4), y: +(p[1] / 610).toFixed(4) } : null,
  });
});

export default r;
