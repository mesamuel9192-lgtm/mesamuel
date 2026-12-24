/**
 * Site traffic for the admin dashboard (Website project, site_events): page views and clicks by day,
 * top pages and clicks, and activity by IP address. Signed-in members are named from their own projects;
 * VPN/hosting flags come from the Admin project's IP cache (signals, never proof).
 */
import { db } from '../db.js';
import { memberNames } from './jobs.js';

const web = () => db.website;
export const TRAFFIC_RETENTION_DAYS = 90;

export async function trafficReport(days = 30) {
  const d = Math.min(Math.max(Number(days) || 30, 1), TRAFFIC_RETENTION_DAYS);
  const since = `now() - make_interval(days => ${d})`;
  const [daily, totals, pages, clicks, ips] = await Promise.all([
    web().many(
      `SELECT to_char(g.day, 'YYYY-MM-DD') AS day,
              count(e.id) FILTER (WHERE e.kind='view')::int AS views, count(e.id) FILTER (WHERE e.kind='click')::int AS clicks,
              count(DISTINCT e.visitor)::int AS visitors, count(DISTINCT e.ip)::int AS ips
         FROM generate_series(date_trunc('day', now() - make_interval(days => $1 - 1)), date_trunc('day', now()), interval '1 day') AS g(day)
         LEFT JOIN site_events e ON e.at >= g.day AND e.at < g.day + interval '1 day'
        GROUP BY g.day ORDER BY g.day`, [d]),
    web().one(
      `SELECT count(*) FILTER (WHERE kind='view')::int AS views, count(*) FILTER (WHERE kind='click')::int AS clicks,
              count(DISTINCT visitor)::int AS visitors, count(DISTINCT ip)::int AS ips, count(DISTINCT user_id)::int AS members,
              count(*) FILTER (WHERE at > now() - interval '24 hours')::int AS last24h
         FROM site_events WHERE at > ${since}`),
    web().many(`SELECT split_part(path, '#', 1) AS path, count(*)::int AS views, count(DISTINCT visitor)::int AS visitors
                  FROM site_events WHERE kind='view' AND at > ${since} GROUP BY 1 ORDER BY views DESC LIMIT 12`),
    web().many(`SELECT target, split_part(path, '#', 1) AS path, count(*)::int AS n FROM site_events
                 WHERE kind='click' AND target IS NOT NULL AND at > ${since} GROUP BY 1, 2 ORDER BY n DESC LIMIT 15`),
    web().many(
      `SELECT host(ip) AS ip, count(*) FILTER (WHERE kind='view')::int AS views, count(*) FILTER (WHERE kind='click')::int AS clicks,
              count(DISTINCT visitor)::int AS visitors, min(at) AS first_at, max(at) AS last_at,
              max(country) AS country, max(region) AS region, max(city) AS city,
              array_remove(array_agg(DISTINCT user_id), NULL) AS user_ids, (array_agg(user_agent ORDER BY at DESC))[1] AS user_agent
         FROM site_events WHERE at > ${since} AND ip IS NOT NULL GROUP BY ip ORDER BY last_at DESC LIMIT 200`),
  ]);
  const names = await memberNames(ips.flatMap(r => r.user_ids)).catch(() => new Map());
  const intel = ips.length ? await db.admin.many('SELECT host(ip) AS ip, is_vpn, is_proxy, is_tor, is_datacenter FROM ip_intel WHERE ip = ANY($1::inet[])', [ips.map(r => r.ip)]).catch(() => []) : [];
  const flags = new Map(intel.map(r => [r.ip, [r.is_vpn && 'VPN', r.is_proxy && 'Proxy', r.is_tor && 'Tor', r.is_datacenter && 'Hosting'].filter(Boolean)]));
  return {
    days: d, retentionDays: TRAFFIC_RETENTION_DAYS, daily, totals, topPages: pages, topClicks: clicks,
    ips: ips.map(r => ({
      ip: r.ip, views: r.views, clicks: r.clicks, visitors: r.visitors, firstAt: r.first_at, lastAt: r.last_at,
      place: [r.city, r.region, r.country].filter(Boolean).join(', ') || null, userAgent: r.user_agent, flags: flags.get(r.ip) || [],
      members: r.user_ids.map(id => { const n = names.get(id); return { id, role: n?.role || null, name: n ? (n.orgName || `${n.first} ${n.last}`.trim()) : 'Unknown member' }; }),
    })),
  };
}

/** The latest events from one IP address. */
export async function trafficForIp(ip, limit = 200) {
  return web().many(
    `SELECT at, kind, path, target, visitor, user_id, role, referrer, user_agent, country, region, city
       FROM site_events WHERE ip = $1::inet ORDER BY at DESC LIMIT $2`, [ip, limit]);
}

export const pruneTraffic = () => web().query(`DELETE FROM site_events WHERE at < now() - make_interval(days => ${TRAFFIC_RETENTION_DAYS})`);
