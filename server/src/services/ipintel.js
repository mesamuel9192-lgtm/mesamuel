/**
 * IP intelligence: VPN / proxy / Tor / datacenter indicators and approximate location.
 * Providers (IPINTEL_DRIVER):
 *   none      - no lookups (development)
 *   ipapi_is  - https://ipapi.is   (IPINTEL_API_KEY optional for the free tier)
 *   ipinfo    - https://ipinfo.io  (privacy flags need a plan that includes privacy detection)
 *   proxycheck - https://proxycheck.io (100 lookups a day without IPINTEL_API_KEY, 1,000 with a free key)
 * Results are cached in admin.ip_intel for 7 days. Private and reserved addresses are never sent out.
 * These are indicators only. A VPN or a shared IP is not evidence of fraud.
 */
import { db } from '../db.js';
import { config } from '../config.js';
import { isPrivateIp } from '../lib/ip.js';

const CACHE_DAYS = 7;

async function fetchJson(url, headers = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`IP lookup failed with ${res.status}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

/** Provider response -> common shape. Exported for tests. */
/** A provider's point, kept only when it is a real place on Earth. */
const point = (lat, lng) => (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : { lat: null, lng: null });

export const PARSERS = {
  // Without an API key ipapi.is answers with location fields only (no VPN flags): the flags stay unknown then.
  ipapi_is: d => {
    const has = 'is_vpn' in d, flag = k => (has ? !!d[k] : null);
    return {
      is_vpn: flag('is_vpn'), is_proxy: flag('is_proxy'), is_tor: flag('is_tor'), is_datacenter: flag('is_datacenter'),
      country: d.location?.country_code || d.location?.country || d.country || null, region: d.location?.state || d.region || null,
      city: d.location?.city || d.city || null,
      ...(d.location ? point(d.location.latitude, d.location.longitude) : point(d.lat, d.lon)),
    };
  },
  ipinfo: d => ({
    is_vpn: d.privacy ? !!d.privacy.vpn : null, is_proxy: d.privacy ? !!d.privacy.proxy : null,
    is_tor: d.privacy ? !!d.privacy.tor : null, is_datacenter: d.privacy ? !!d.privacy.hosting : null,
    country: d.country || null, region: d.region || null, city: d.city || null,
    ...point(...String(d.loc || '').split(',').map(x => (x === '' ? NaN : Number(x)))),
  }),
};

/** proxycheck.io answers { status, "<ip>": { proxy: 'yes'|'no', type: 'VPN'|'Hosting'|'TOR'|'Residential'|..., ... } }. */
function proxycheckRecord(d) {
  if (!d || !['ok', 'warning'].includes(d.status)) throw new Error(`IP lookup refused: ${d?.message || d?.status || 'no answer'}`);
  const rec = Object.values(d).find(v => v && typeof v === 'object' && 'proxy' in v);
  if (!rec) throw new Error('IP lookup gave no result');
  return rec;
}
PARSERS.proxycheck = d => {
  const r = d.proxy ? d : proxycheckRecord(d), type = String(r.type || '').toLowerCase(), yes = r.proxy === 'yes';
  return {
    is_vpn: type === 'vpn', is_proxy: yes && !['vpn', 'tor'].includes(type), is_tor: type === 'tor', is_datacenter: type === 'hosting',
    country: r.isocode || r.country || null, region: r.region || null, city: r.city || null, ...point(r.latitude, r.longitude),
  };
};

const URLS = {
  proxycheck: (ip, key) => `https://proxycheck.io/v2/${encodeURIComponent(ip)}?vpn=1&asn=1${key ? `&key=${encodeURIComponent(key)}` : ''}`,
  ipapi_is: (ip, key) => `https://api.ipapi.is/?q=${encodeURIComponent(ip)}${key ? `&key=${encodeURIComponent(key)}` : ''}`,
  ipinfo: (ip, key) => `https://ipinfo.io/${encodeURIComponent(ip)}${key ? `?token=${encodeURIComponent(key)}` : ''}`,
};

/** Cached intelligence for an IP, or null when unavailable (no provider, private IP, provider error). */
export async function lookupIp(ip) {
  if (!ip || isPrivateIp(ip)) return null;
  const cached = await db.admin.one(`SELECT * FROM ip_intel WHERE ip=$1 AND fetched_at > now() - make_interval(days => $2)`, [ip, CACHE_DAYS]);
  if (cached) return cached;
  const driver = config.ipintel.driver;
  if (driver === 'none' || !PARSERS[driver]) return null;
  let raw;
  try { raw = await fetchJson(URLS[driver](ip, config.ipintel.apiKey)); if (driver === 'proxycheck') raw = proxycheckRecord(raw); } catch (e) {
    if (!config.isTest) console.error('[ipintel]', e.message);
    return null;
  }
  const v = PARSERS[driver](raw);
  return db.admin.one(
    `INSERT INTO ip_intel (ip, provider, is_vpn, is_proxy, is_tor, is_datacenter, country, region, city, raw, fetched_at, lat, lng)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now(), $11, $12)
     ON CONFLICT (ip) DO UPDATE SET provider=EXCLUDED.provider, is_vpn=EXCLUDED.is_vpn, is_proxy=EXCLUDED.is_proxy, is_tor=EXCLUDED.is_tor,
       is_datacenter=EXCLUDED.is_datacenter, country=EXCLUDED.country, region=EXCLUDED.region, city=EXCLUDED.city, raw=EXCLUDED.raw, fetched_at=now(), lat=EXCLUDED.lat, lng=EXCLUDED.lng
     RETURNING *`,
    [ip, driver, v.is_vpn, v.is_proxy, v.is_tor, v.is_datacenter, v.country, v.region, v.city, raw, v.lat, v.lng]);
}
