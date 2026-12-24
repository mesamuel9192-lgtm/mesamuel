import { config } from '../config.js';

/**
 * Approximate location of a request from the hosting platform's headers (Vercel adds country, region, city and a
 * city-level latitude/longitude to every request). No outside lookup. Empty off Vercel (local development).
 * Approximate only: VPNs, mobile networks and company networks often show another city.
 */
export function requestGeo(req) {
  if (!config.onVercel) return {};
  const h = name => { const v = req.get(name); if (!v) return null; try { return decodeURIComponent(v).slice(0, 80); } catch { return v.slice(0, 80); } };
  const num = (v, max) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && Math.abs(n) <= max ? n : null; };
  const lat = num(h('x-vercel-ip-latitude'), 90), lng = num(h('x-vercel-ip-longitude'), 180);
  return {
    country: h('x-vercel-ip-country'), region: h('x-vercel-ip-country-region'), city: h('x-vercel-ip-city'),
    lat: lat != null && lng != null ? lat : null, lng: lat != null && lng != null ? lng : null,
  };
}
