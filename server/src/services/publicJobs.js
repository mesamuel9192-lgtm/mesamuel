/**
 * Jobs for the public pages search engines may list (routes/localJobs.js): open jobs by state, city and category, and
 * the jobs businesses posted here. Real open jobs only, with the same limits as everywhere else a visitor looks:
 *  - never a family's job, a ghost account's job or sample data;
 *  - collected listings: facts only (title, company, town, pay, hours, source), as GET /api/jobs/visitor sends them.
 *    Never their text, link or id, and none from sources that ask for a link back to their own page with each listing.
 */
import { db } from '../db.js';
import { JOB_FROM, OPEN_JOB } from './jobs.js';
import { JOB_CARD_SQL } from './present.js';
import { US_STATES } from './geo.js';

const em = () => db.employer;

/** A city (or a category in a city) gets its own page from this many open jobs: fewer makes an almost empty page. */
export const MIN_JOBS = 20;
const LIST = 50;
const KEEP_MS = 30 * 60_000;

/** A job a business posted here under its own name. */
const BUSINESS_JOB = `j.source_type='employer' AND ep.org_type IN ('business','agency','facility','other') AND nullif(trim(ep.org_name), '') IS NOT NULL`;
const LISTED = `${OPEN_JOB} AND NOT j.is_sample AND (${BUSINESS_JOB} OR (j.source_type='aggregated'
  AND coalesce(src.kind, '') NOT IN ('remoteok', 'xml_feed') AND coalesce(src.config->>'applyOnSource', '') <> 'true'))`;
const LOCAL = `${LISTED} AND j.is_remote IS NOT TRUE AND l.state = ANY($1) AND nullif(trim(l.city), '') IS NOT NULL`;

export const slugOf = s => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Keep an answer for half an hour; when a refresh fails, keep using the old one. One query at a time. */
function kept(load) {
  let value = null, at = 0, running = null;
  const get = async () => {
    if (value && Date.now() - at < KEEP_MS) return value;
    running ??= load().then(v => { value = v; at = Date.now(); return v; }).finally(() => { running = null; });
    try { return await running; } catch (e) { if (value) return value; throw e; }
  };
  get.clear = () => { value = null; at = 0; };
  return get;
}

/** Every state with open jobs, and every city and city category with enough of them for a page. */
export const directory = kept(async () => {
  const rows = await em().many(
    `SELECT l.state, lower(trim(l.city)) AS city_key, mode() WITHIN GROUP (ORDER BY trim(l.city)) AS city, j.category, min(jc.name) AS category_name,
            grouping(lower(trim(l.city))) AS all_cities, grouping(j.category) AS all_categories, count(*)::int AS n,
            max(coalesce(j.posted_at, j.published_at)) AS newest
       ${JOB_FROM} WHERE ${LOCAL}
      GROUP BY GROUPING SETS ((l.state), (l.state, lower(trim(l.city))), (l.state, lower(trim(l.city)), j.category))
     HAVING grouping(lower(trim(l.city))) = 1 OR count(*) >= ${MIN_JOBS}`, [Object.keys(US_STATES)]);
  const states = new Map(), cities = new Map(), cityOfKey = new Map();
  for (const r of rows.filter(r => r.all_cities)) {
    const slug = slugOf(US_STATES[r.state]);
    states.set(slug, { slug, code: r.state, name: US_STATES[r.state], jobs: r.n, newest: r.newest, cities: [] });
  }
  // Two spellings of one city ("St. Louis", "St Louis") share a page.
  for (const r of rows.filter(r => !r.all_cities && r.all_categories).sort((a, b) => b.n - a.n)) {
    const slug = `${slugOf(r.city)}-${r.state.toLowerCase()}`;
    let c = cities.get(slug);
    if (!c) {
      c = { slug, name: r.city, state: r.state, keys: [], jobs: 0, newest: null, categories: [] };
      cities.set(slug, c);
      states.get(slugOf(US_STATES[r.state])).cities.push(c);
    }
    c.keys.push(r.city_key); c.jobs += r.n;
    if (!c.newest || r.newest > c.newest) c.newest = r.newest;
    cityOfKey.set(`${r.state}|${r.city_key}`, c);
  }
  for (const r of rows.filter(r => !r.all_cities && !r.all_categories && r.category && r.category_name).sort((a, b) => b.n - a.n)) {
    const c = cityOfKey.get(`${r.state}|${r.city_key}`);
    const same = c?.categories.find(x => x.slug === r.category);
    if (same) same.jobs += r.n;
    else c?.categories.push({ slug: r.category, name: r.category_name, jobs: r.n, newest: r.newest });
  }
  return { states, cities, jobs: [...states.values()].reduce((n, s) => n + s.jobs, 0) };
});

/** What a city's page shows: the newest jobs, who is hiring and the usual hourly pay (from the jobs that state it). */
export async function cityJobs(city, category = null) {
  const params = [[city.state], city.keys, category];
  const where = `${LOCAL} AND lower(trim(l.city)) = ANY($2) AND ($3::text IS NULL OR j.category = $3)`;
  const low = 'coalesce(j.pay_min, j.pay_max)';
  const [jobs, employers, facts] = await Promise.all([
    em().many(
      `SELECT * FROM (
         SELECT DISTINCT ON (lower(j.title), lower(coalesce(j.company_name, ep.org_name))) j.id, j.title, j.source_type, coalesce(j.company_name, ep.org_name) AS company,
                j.pay_min, j.pay_max, j.pay_unit, j.employment_type, jc.name AS category, src.name AS source, src.config->>'credit' AS credit, src.config->>'url' AS credit_url,
                coalesce(j.posted_at, j.published_at) AS posted_at
           ${JOB_FROM} WHERE ${where}
          ORDER BY lower(j.title), lower(coalesce(j.company_name, ep.org_name)), coalesce(j.posted_at, j.published_at) DESC NULLS LAST) x
        ORDER BY x.source_type = 'employer' DESC, x.posted_at DESC NULLS LAST, x.id LIMIT ${LIST}`, params),
    em().many(
      `SELECT coalesce(j.company_name, ep.org_name) AS name, count(*)::int AS n ${JOB_FROM}
        WHERE ${where} AND coalesce(j.company_name, ep.org_name) IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 12`, params),
    em().one(
      `SELECT count(*)::int AS n, count(DISTINCT lower(coalesce(j.company_name, ep.org_name)))::int AS employers,
              count(*) FILTER (WHERE j.pay_unit='hour' AND ${low} BETWEEN 7 AND 200)::int AS paid,
              percentile_cont(0.25) WITHIN GROUP (ORDER BY ${low}) FILTER (WHERE j.pay_unit='hour' AND ${low} BETWEEN 7 AND 200) AS pay_low,
              percentile_cont(0.75) WITHIN GROUP (ORDER BY ${low}) FILTER (WHERE j.pay_unit='hour' AND ${low} BETWEEN 7 AND 200) AS pay_high
         ${JOB_FROM} WHERE ${where}`, params),
  ]);
  return { jobs, employers, facts };
}

/** Jobs posted here by businesses, for the sitemap. */
export const businessJobs = kept(() => em().many(
  `SELECT j.id, j.title, j.updated_at ${JOB_FROM} WHERE ${OPEN_JOB} AND NOT j.is_sample AND ${BUSINESS_JOB} ORDER BY j.published_at DESC NULLS LAST LIMIT 20000`));

/** One open job posted here by a business, or null. */
export const businessJob = id => em().one(
  `SELECT ${JOB_CARD_SQL} ${JOB_FROM} WHERE j.id=$1 AND ${OPEN_JOB} AND NOT j.is_sample AND ${BUSINESS_JOB}`, [id]);

export const clearPublicJobs = () => { directory.clear(); businessJobs.clear(); };
