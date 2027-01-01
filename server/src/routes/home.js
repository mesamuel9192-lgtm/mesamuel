import { Router } from 'express';
import { db } from '../db.js';
import { JOB_FROM, OPEN_JOB } from '../services/jobs.js';
import { lookupZip } from '../services/geo.js';
import { nearestZip } from './geo.js';
import { background } from '../lib/background.js';

/**
 * GET /api/public/home: real figures and listings for the public home page (no sign-in).
 *  - totals: open jobs (posted here and collected), cities with open jobs, businesses hiring here
 *  - latest: the newest jobs posted here by businesses (never by families, never collected listings, whose
 *    sources may not allow republishing): title, business name, city and pay only
 *  - categories: open jobs per job category
 *  - employers: businesses with open jobs posted here (name and number of open jobs)
 *  - topCities: the cities with the most open jobs (posted here and collected), each with its most common ZIP code
 * Development sample data is left out. The counts can take many seconds after a quiet spell, so nobody waits for them:
 * figures older than a minute are sent as they are and refreshed in the background (up to a day old; the 10-minute
 * alerts job and the site icon, asked for by Cloudflare's check page, keep them fresh).
 */
const r = Router();
const em = db.employer;
const BUSINESS = "ep.org_type IN ('business','agency','facility','other')";
const FRESH = 60_000, KEEP = 24 * 3600_000;
let cache = null, loading = null;

/** One refresh at a time, shared by everyone who asks for it. */
function refreshHome() {
  if (loading) return loading;
  const mine = loadHome().then(body => { if (loading === mine) cache = { at: Date.now(), body }; return body; })
    .finally(() => { if (loading === mine) loading = null; });
  return (loading = mine);
}
/** Gets the figures ready before a visitor needs them. */
export const warmHome = async () => { if (!cache || cache.at < Date.now() - FRESH) await refreshHome(); };

async function loadHome() {
  const [totals, latest, categories, employers, topCities] = await Promise.all([
    em.one(`SELECT count(*)::int AS open_jobs,
                   count(DISTINCT (l.city, l.state))::int AS cities,
                   count(DISTINCT j.employer_id) FILTER (WHERE j.source_type='employer' AND ${BUSINESS})::int AS businesses
              ${JOB_FROM} WHERE ${OPEN_JOB} AND NOT j.is_sample`),
    em.many(`SELECT j.id, j.title, coalesce(ep.org_name, 'A local business') AS employer, l.city, l.state, j.pay_min, j.pay_max, j.pay_unit,
                    coalesce(j.posted_at, j.published_at) AS posted_at, jc.name AS category,
                    ep.verification_status='verified' AS verified, j.employment_type, j.schedule, j.easy_apply,
                    EXISTS (SELECT 1 FROM job_status_history h WHERE h.job_id=j.id AND h.from_status='pending_approval' AND h.to_status='published') AS checked
               ${JOB_FROM}
              WHERE ${OPEN_JOB} AND NOT j.is_sample AND j.source_type='employer' AND ${BUSINESS}
              ORDER BY coalesce(j.posted_at, j.published_at) DESC NULLS LAST LIMIT 6`),
    em.many(`SELECT jc.slug, jc.name, count(j.id)::int AS n FROM job_categories jc
               JOIN jobs j ON j.category=jc.slug LEFT JOIN users eu ON eu.id=j.employer_id
              WHERE ${OPEN_JOB} AND NOT j.is_sample GROUP BY jc.slug, jc.name HAVING count(j.id) > 0 ORDER BY 3 DESC`),
    em.many(`SELECT ep.org_name AS name, count(*)::int AS open_jobs, min(l.city) AS city, min(l.state) AS state, ep.verification_status='verified' AS verified
               ${JOB_FROM}
              WHERE ${OPEN_JOB} AND NOT j.is_sample AND j.source_type='employer' AND ${BUSINESS} AND ep.org_name IS NOT NULL
              GROUP BY ep.user_id, ep.org_name, ep.verification_status ORDER BY 2 DESC, 1 LIMIT 8`),
    em.many(`SELECT l.city, l.state, count(*)::int AS n, mode() WITHIN GROUP (ORDER BY l.zip) AS zip
               ${JOB_FROM} WHERE ${OPEN_JOB} AND NOT j.is_sample AND l.city IS NOT NULL AND l.state ~ '^[A-Z]{2}$' AND l.zip ~ '^[0-9]{5}$'
              GROUP BY l.city, l.state ORDER BY 3 DESC LIMIT 6`),
  ]);
  return {
    totals: { openJobs: totals.open_jobs, cities: totals.cities, businesses: totals.businesses },
    latest: latest.map(j => ({ id: j.id, title: j.title, employer: j.employer, city: j.city, state: j.state, category: j.category, postedAt: j.posted_at,
      verified: j.verified, employmentType: j.employment_type, shift: shiftText(j.schedule), easyApply: j.easy_apply !== false, checked: j.checked,
      pay: j.pay_min == null && j.pay_max == null ? null : { min: j.pay_min == null ? null : Number(j.pay_min), max: j.pay_max == null ? null : Number(j.pay_max), unit: j.pay_unit } })),
    categories: categories.map(c => ({ slug: c.slug, name: c.name, openJobs: c.n })),
    topCities: topCities.map(c => ({ city: c.city, state: c.state, zip: c.zip, openJobs: c.n })),
    employers: employers.map(e => ({ name: e.name, openJobs: e.open_jobs, city: e.city, state: e.state, verified: e.verified })),
  };
}

r.get('/public/home', async (_req, res) => {
  const age = cache ? Date.now() - cache.at : Infinity;
  let body = cache?.body;
  if (age > KEEP) body = await refreshHome();
  else if (age > FRESH) background(refreshHome(), 'home figures');
  // Same for everyone: the edge keeps it 5 minutes, then sends the kept copy while it asks for a new one.
  res.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=86400').json(body);
});

const MILE = 1609.344;
const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAMES = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
const PART = { morning: 'Mornings', afternoon: 'Afternoons', evening: 'Evenings', overnight: 'Overnight' };
/** A few words about when the work happens, from the job's schedule; null when the employer gave none. */
export function shiftText(g) {
  if (!g || typeof g !== 'object') return null;
  const days = g.days && typeof g.days === 'object' ? g.days : g;
  const on = DAY_KEYS.filter(d => Array.isArray(days[d]) && days[d].length);
  if (!on.length) return null;
  const run = on.length > 1 && DAY_KEYS.indexOf(on.at(-1)) - DAY_KEYS.indexOf(on[0]) === on.length - 1;
  const dayText = on.length === 7 ? 'Every day' : run ? `${DAY_NAMES[on[0]]}–${DAY_NAMES[on.at(-1)]}` : on.length <= 3 ? on.map(d => DAY_NAMES[d]).join(', ') : `${on.length} days a week`;
  if (g.days) return dayText;                                     // exact hours: the job page shows them
  const parts = [...new Set(on.flatMap(d => days[d]))].filter(p => PART[p]);
  return parts.length && parts.length <= 2 ? `${dayText} · ${parts.map(p => PART[p]).join(', ')}` : dayText;
}

/** Where "near you" is: a ZIP code, or a point the visitor's browser shared (rounded, used only for this answer). */
async function origin(q) {
  if (/^\d{5}$/.test(String(q.zip || ''))) {
    const z = await lookupZip(String(q.zip));
    return z ? { lat: Number(z.lat), lng: Number(z.lng), city: z.city, state: z.state, zip: z.zip } : null;
  }
  const lat = Math.round(Number(q.lat) * 100) / 100, lng = Math.round(Number(q.lng) * 100) / 100;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 17 || lat > 72 || lng < -180 || lng > -64) return null;
  const z = await nearestZip(lat, lng);
  return { lat, lng, city: z?.city || null, state: z?.state || null, zip: z?.zip || null };
}

/**
 * GET /api/public/home/near?zip=77008 (or lat & lng): the home page's "near you" figures.
 *  - openJobs: open jobs within 25 miles (posted here and collected)
 *  - jobs: the nearest open jobs posted here by businesses, within 50 miles (the same rule as "latest": never
 *    families, never collected listings), with distance, pay, employment type, a few words on the shift, and
 *    checked: true only when an admin approved the listing in Job moderation before it went live
 * Nothing about the request is stored.
 */
r.get('/public/home/near', async (req, res) => {
  const o = await origin(req.query);
  if (!o) return res.json({ found: false });
  const pt = 'ST_SetSRID(ST_MakePoint($1,$2),4326)::geography';
  const [count, jobs] = await Promise.all([
    em.one(`SELECT count(*)::int AS n ${JOB_FROM} WHERE ${OPEN_JOB} AND NOT j.is_sample AND ST_DWithin(l.public_geog, ${pt}, $3)`, [o.lng, o.lat, 25 * MILE]),
    em.many(`SELECT j.id, j.title, coalesce(ep.org_name, 'A local business') AS employer, ep.verification_status='verified' AS verified,
                    l.city, l.state, j.pay_min, j.pay_max, j.pay_unit, j.employment_type, j.schedule, j.easy_apply,
                    coalesce(j.posted_at, j.published_at) AS posted_at, jc.name AS category,
                    ST_Distance(l.public_geog, ${pt}) / ${MILE} AS miles,
                    EXISTS (SELECT 1 FROM job_status_history h WHERE h.job_id=j.id AND h.from_status='pending_approval' AND h.to_status='published') AS checked
               ${JOB_FROM}
              WHERE ${OPEN_JOB} AND NOT j.is_sample AND j.source_type='employer' AND ${BUSINESS} AND ST_DWithin(l.public_geog, ${pt}, $3)
              ORDER BY miles, posted_at DESC NULLS LAST LIMIT 6`, [o.lng, o.lat, 50 * MILE]),
  ]);
  res.set('Cache-Control', 'private, max-age=60').json({
    found: true,
    area: { city: o.city, state: o.state, zip: o.zip },
    openJobs: count.n,
    radiusMiles: 25,
    jobs: jobs.map(j => ({
      id: j.id, title: j.title, employer: j.employer, verified: j.verified, city: j.city, state: j.state, category: j.category,
      postedAt: j.posted_at, miles: Math.round(Number(j.miles) * 10) / 10, employmentType: j.employment_type,
      shift: shiftText(j.schedule), easyApply: j.easy_apply !== false, checked: j.checked,
      pay: j.pay_min == null && j.pay_max == null ? null : { min: j.pay_min == null ? null : Number(j.pay_min), max: j.pay_max == null ? null : Number(j.pay_max), unit: j.pay_unit },
    })),
  });
});

export const clearHomeCache = () => { cache = null; loading = null; };
/** Tests: makes the kept figures look older. */
export const ageHomeCache = ms => { if (cache) cache.at -= ms; };
export default r;
