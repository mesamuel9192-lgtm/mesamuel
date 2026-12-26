/**
 * Admin → Location map: where visitors last viewed the site and where members last signed in (approximate).
 *  - Visitors (Website project, site_events): each visitor's latest page view, with the city-level point the hosting
 *    platform gave for the request.
 *  - Sign-ins (Admin project, ip_history): each member's latest sign-in or registration, and (Super Admin only) each
 *    administrator's latest sign-in.
 * Rows without a stored point are placed at their city's ZIP-code centre when the city is known (US only).
 * VPN / proxy / Tor / hosting flags come from the IP intelligence cache: signals to review, never proof of fraud.
 */
import { db } from '../db.js';
import { config } from '../config.js';
import { memberNames } from './jobs.js';
import { displayName } from './present.js';

const FLAG_NAMES = r => (r ? [r.is_vpn && 'VPN', r.is_proxy && 'Proxy', r.is_tor && 'Tor', r.is_datacenter && 'Hosting'].filter(Boolean) : []);
const placeOf = r => [r.city, r.region, r.country].filter(Boolean).join(', ') || null;

/** Centre of a US city from the ZIP code table, for rows that only have a city name. */
async function cityCentres(rows) {
  const want = rows.filter(r => r.lat == null && r.city && r.region && (!r.country || r.country === 'US'));
  if (!want.length) return new Map();
  const keys = [...new Set(want.map(r => `${r.city.toLowerCase()}|${r.region.toUpperCase()}`))].slice(0, 500);
  const found = await db.website.many(
    `SELECT lower(z.city) || '|' || z.state AS k, avg(z.lat) AS lat, avg(z.lng) AS lng
       FROM zip_codes z WHERE lower(z.city) || '|' || z.state = ANY($1) GROUP BY 1`, [keys]).catch(() => []);
  return new Map(found.map(f => [f.k, { lat: Number(f.lat), lng: Number(f.lng) }]));
}
function placePoint(r, centres) {
  if (r.lat != null && r.lng != null) return { lat: r.lat, lng: r.lng, precision: 'city' };
  const c = r.city && r.region ? centres.get(`${r.city.toLowerCase()}|${r.region.toUpperCase()}`) : null;
  return c ? { lat: c.lat, lng: c.lng, precision: 'city centre' } : { lat: null, lng: null, precision: null };
}

/**
 * @param {object} o
 * @param {number} o.days       look-back window (1–90)
 * @param {(p: string) => boolean} o.can  the admin's permissions
 * @param {boolean} o.superAdmin  include administrators' sign-ins
 */
export async function locationMap({ days = 7, can, superAdmin = false }) {
  days = Math.min(90, Math.max(1, Math.floor(Number(days) || 7)));
  const showVisitors = can('analytics.view'), showSignIns = can('fraud.review') || can('users.manage');
  const [visits, signIns] = await Promise.all([
    showVisitors ? db.website.many(
      `WITH last AS (
         SELECT DISTINCT ON (visitor) visitor, at, host(ip) AS ip, user_id, role, country, region, city, lat, lng, path, user_agent
           FROM site_events WHERE at > now() - make_interval(days => $1) AND kind = 'view'
          ORDER BY visitor, at DESC)
       SELECT l.*, (SELECT count(*)::int FROM site_events e WHERE e.visitor = l.visitor AND e.kind = 'view' AND e.at > now() - make_interval(days => $1)) AS views
         FROM last l ORDER BY l.at DESC LIMIT 2000`, [days]) : [],
    showSignIns ? db.admin.many(
      `SELECT DISTINCT ON (coalesce(h.account_id, h.admin_id)) h.account_id, h.admin_id, h.event, host(h.ip) AS ip, h.created_at AS at, h.user_agent,
              coalesce(h.country, i.country) AS country, coalesce(h.region, i.region) AS region, coalesce(h.city, i.city) AS city,
              coalesce(h.lat, i.lat) AS lat, coalesce(h.lng, i.lng) AS lng, a.first_name AS admin_first, a.last_name AS admin_last, a.role AS admin_role
         FROM ip_history h LEFT JOIN ip_intel i ON i.ip = h.ip LEFT JOIN admin_users a ON a.id = h.admin_id
        WHERE h.created_at > now() - make_interval(days => $1) AND (h.account_id IS NOT NULL OR ($2 AND h.admin_id IS NOT NULL))
        ORDER BY coalesce(h.account_id, h.admin_id), h.created_at DESC`, [days, superAdmin]) : [],
  ]);
  const ips = [...new Set([...visits, ...signIns].map(r => r.ip).filter(Boolean))];
  const [intel, centres, names] = await Promise.all([
    ips.length ? db.admin.many('SELECT host(ip) AS ip, is_vpn, is_proxy, is_tor, is_datacenter, provider, fetched_at FROM ip_intel WHERE ip = ANY($1::inet[])', [ips]) : [],
    cityCentres([...visits, ...signIns]),
    memberNames([...visits.map(v => v.user_id), ...signIns.map(s => s.account_id)]),
  ]);
  const byIp = new Map(intel.map(r => [r.ip, r]));
  // Checked = the provider said whether it is a VPN, proxy, Tor or hosting address (a location alone is not a check).
  const ipInfo = ip => { const r = byIp.get(ip); return { flags: FLAG_NAMES(r), checked: !!r && r.is_vpn != null, checkedAt: r?.fetched_at ?? null }; };
  const memberName = id => { const n = names.get(id); return n ? (n.orgName || displayName(n.first, n.last)) : null; };

  const points = [
    ...visits.map(v => ({
      kind: v.user_id ? 'member-visit' : 'visitor', id: `v:${v.visitor}`, visitor: v.visitor, accountId: v.user_id,
      name: v.user_id ? (memberName(v.user_id) || 'Signed-in member') : 'Visitor', role: v.user_id ? (names.get(v.user_id)?.role || v.role) : null,
      ip: v.ip, place: placeOf(v), at: v.at, path: v.path, views: v.views, userAgent: v.user_agent, ...placePoint(v, centres), ...ipInfo(v.ip),
    })),
    ...signIns.map(s => ({
      kind: s.admin_id ? 'admin-sign-in' : 'sign-in', id: s.admin_id ? `a:${s.admin_id}` : `s:${s.account_id}`, accountId: s.account_id,
      name: s.admin_id ? `${s.admin_first} ${s.admin_last}` : (memberName(s.account_id) || 'Member'),
      role: s.admin_id ? s.admin_role : (names.get(s.account_id)?.role ?? null), event: s.event,
      ip: s.ip, place: placeOf(s), at: s.at, userAgent: s.user_agent, ...placePoint(s, centres), ...ipInfo(s.ip),
    })),
  ];
  return {
    days, showVisitors, showSignIns, provider: config.ipintel.driver,
    points, unmapped: points.filter(p => p.lat == null).length,
  };
}
