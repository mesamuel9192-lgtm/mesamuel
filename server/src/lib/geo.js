import { config } from '../config.js';
import { viaCloudflare } from './cloudflare.js';

const text = v => { if (!v) return null; try { return decodeURIComponent(v).slice(0, 80); } catch { return String(v).slice(0, 80); } };

/**
 * One location header from the network in front of the server. Through Cloudflare's proxy, Cloudflare's visitor
 * location header (cf-ip*) describes the visitor, while Vercel's describes Cloudflare's server, so Cloudflare's wins;
 * Vercel's is the fallback when Cloudflare sends none (usually the same metro area). Cloudflare headers are only read
 * when the request really came from Cloudflare (see lib/cloudflare.js), so a visitor cannot fake them.
 */
const EDGE = {
  country: ['cf-ipcountry', 'x-vercel-ip-country'],
  region: ['cf-region-code', 'x-vercel-ip-country-region'],
  city: ['cf-ipcity', 'x-vercel-ip-city'],
  postal: ['cf-postal-code', 'x-vercel-ip-postal-code'],
};
export function edgeHeader(req, key) {
  const [cf, vercel] = EDGE[key];
  if (viaCloudflare(req)) {
    const v = text(req.get(cf));
    // XX = unknown, T1 = Tor: no real country.
    if (v && !(key === 'country' && /^(XX|T1)$/i.test(v))) return v;
    // With Cloudflare's location headers on, a missing city/region/ZIP stays missing: Vercel's would be Cloudflare's.
    if (key !== 'country' && req.get('cf-iplatitude')) return null;
  }
  return text(req.get(vercel));
}

/** Latitude and longitude as one pair from the same network (Cloudflare's when it sent both), or [null, null]. */
export function edgeLatLng(req) {
  const num = (v, max) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && Math.abs(n) <= max ? n : null; };
  const pair = (a, b) => { const x = num(text(req.get(a)), 90), y = num(text(req.get(b)), 180); return x != null && y != null ? [x, y] : null; };
  return (viaCloudflare(req) && pair('cf-iplatitude', 'cf-iplongitude')) || pair('x-vercel-ip-latitude', 'x-vercel-ip-longitude') || [null, null];
}

/**
 * Approximate location of a request from the hosting network's headers (country, region, city and a city-level
 * latitude/longitude). No outside lookup. Empty off Vercel (local development).
 * Approximate only: VPNs, mobile networks and company networks often show another city.
 */
export function requestGeo(req) {
  if (!config.onVercel) return {};
  const [lat, lng] = edgeLatLng(req);
  return { country: edgeHeader(req, 'country'), region: edgeHeader(req, 'region'), city: edgeHeader(req, 'city'), lat, lng };
}
