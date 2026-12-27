import { Router } from 'express';
import { db } from '../db.js';
import { JOB_FROM, OPEN_JOB } from '../services/jobs.js';

/**
 * GET /api/public/home: real figures and listings for the public home page (no sign-in).
 *  - totals: open jobs (posted here and collected), cities with open jobs, businesses hiring here
 *  - latest: the newest jobs posted here by businesses (never by families, never collected listings, whose
 *    sources may not allow republishing): title, business name, city and pay only
 *  - categories: open jobs per job category
 *  - employers: businesses with open jobs posted here (name and number of open jobs)
 * Development sample data is left out. Cached for a minute.
 */
const r = Router();
const em = db.employer;
const BUSINESS = "ep.org_type IN ('business','agency','facility','other')";
let cache = null;

r.get('/public/home', async (_req, res) => {
  if (!cache || cache.at < Date.now() - 60_000) {
    const [totals, latest, categories, employers] = await Promise.all([
      em.one(`SELECT count(*)::int AS open_jobs,
                     count(DISTINCT (l.city, l.state))::int AS cities,
                     count(DISTINCT j.employer_id) FILTER (WHERE j.source_type='employer' AND ${BUSINESS})::int AS businesses
                ${JOB_FROM} WHERE ${OPEN_JOB} AND NOT j.is_sample`),
      em.many(`SELECT j.id, j.title, coalesce(ep.org_name, 'A local business') AS employer, l.city, l.state, j.pay_min, j.pay_max, j.pay_unit,
                      coalesce(j.posted_at, j.published_at) AS posted_at, jc.name AS category
                 ${JOB_FROM}
                WHERE ${OPEN_JOB} AND NOT j.is_sample AND j.source_type='employer' AND ${BUSINESS}
                ORDER BY coalesce(j.posted_at, j.published_at) DESC NULLS LAST LIMIT 6`),
      em.many(`SELECT jc.slug, jc.name, count(j.id)::int AS n FROM job_categories jc
                 JOIN jobs j ON j.category=jc.slug LEFT JOIN users eu ON eu.id=j.employer_id
                WHERE ${OPEN_JOB} AND NOT j.is_sample GROUP BY jc.slug, jc.name HAVING count(j.id) > 0 ORDER BY 3 DESC LIMIT 12`),
      em.many(`SELECT ep.org_name AS name, count(*)::int AS open_jobs, min(l.city) AS city, min(l.state) AS state, ep.verification_status='verified' AS verified
                 ${JOB_FROM}
                WHERE ${OPEN_JOB} AND NOT j.is_sample AND j.source_type='employer' AND ${BUSINESS} AND ep.org_name IS NOT NULL
                GROUP BY ep.user_id, ep.org_name, ep.verification_status ORDER BY 2 DESC, 1 LIMIT 8`),
    ]);
    cache = {
      at: Date.now(),
      body: {
        totals: { openJobs: totals.open_jobs, cities: totals.cities, businesses: totals.businesses },
        latest: latest.map(j => ({ id: j.id, title: j.title, employer: j.employer, city: j.city, state: j.state, category: j.category, postedAt: j.posted_at,
          pay: j.pay_min == null && j.pay_max == null ? null : { min: j.pay_min == null ? null : Number(j.pay_min), max: j.pay_max == null ? null : Number(j.pay_max), unit: j.pay_unit } })),
        categories: categories.map(c => ({ slug: c.slug, name: c.name, openJobs: c.n })),
        employers: employers.map(e => ({ name: e.name, openJobs: e.open_jobs, city: e.city, state: e.state, verified: e.verified })),
      },
    };
  }
  res.set('Cache-Control', 'public, max-age=60').json(cache.body);
});

export const clearHomeCache = () => { cache = null; };
export default r;
