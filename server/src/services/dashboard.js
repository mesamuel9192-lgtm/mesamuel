/**
 * Admin dashboard figures: daily series for the stat-card trend lines (this period and the one before it, for the
 * change %), applications by stage, jobs by kind, and traffic. Each block is included only when the admin may see it.
 * Real data from each project; development sample data is excluded.
 */
import { db } from '../db.js';

const A = () => db.admin, em = () => db.employer, web = () => db.website;

/** Fill missing days with 0 so every series has 2 × days points, oldest first. */
function series(rows, days, key = 'n') {
  const map = new Map(rows.map(r => [r.day, r[key]]));
  const out = [];
  for (let i = 2 * days - 1; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
    out.push({ day, n: map.get(day) || 0 });
  }
  return out;
}
/** { total (this period), previous (the period before), change % or null, points (this period, daily) }. */
function stat(rows, days, key) {
  const s = series(rows, days, key);
  const prev = s.slice(0, days).reduce((a, x) => a + x.n, 0), cur = s.slice(days).reduce((a, x) => a + x.n, 0);
  return { total: cur, previous: prev, change: prev ? Math.round(((cur - prev) / prev) * 100) : null, points: s.slice(days) };
}
const DAY = col => `to_char(date_trunc('day', ${col}), 'YYYY-MM-DD')`;

export async function dashboard(days, can) {
  const d = [7, 14, 30, 90].includes(Number(days)) ? Number(days) : 14;
  const since = `now() - make_interval(days => ${2 * d})`;
  const out = { days: d };
  const jobs = [];

  if (can('users.manage')) {
    jobs.push(A().many(`SELECT ${DAY('created_at')} AS day, role, count(*)::int AS n FROM accounts
                         WHERE created_at > ${since} AND NOT is_sample AND state <> 'released' GROUP BY 1, 2`).then(rows => {
      out.members = {
        jobSeekers: stat(rows.filter(r => r.role === 'caregiver'), d),
        employers: stat(rows.filter(r => r.role === 'employer'), d),
      };
    }));
  }
  if (can('jobs.moderate') || can('collector.manage')) {
    jobs.push(Promise.all([
      em().many(`SELECT ${DAY('coalesce(posted_at, published_at, created_at)')} AS day, count(*)::int AS n FROM jobs
                  WHERE coalesce(posted_at, published_at, created_at) > ${since} AND NOT is_sample AND status IN ('published','filled','expired') GROUP BY 1`),
      em().one(`SELECT count(*) FILTER (WHERE source_type='employer' AND status='published')::int AS direct,
                       count(*) FILTER (WHERE source_type='aggregated' AND status='published' AND verification_status IN ('active','unverified')
                                        AND (expires_at IS NULL OR expires_at > now()))::int AS external,
                       count(*) FILTER (WHERE status='pending_approval')::int AS held
                  FROM jobs WHERE NOT is_sample`),
      // Per day, by how the job arrived: posted here by an employer (the day it was published), or fetched from a job
      // source (the day the collector saved it, whatever its state is now).
      em().many(`SELECT ${DAY('coalesce(posted_at, published_at, created_at)')} AS day, count(*)::int AS n FROM jobs
                  WHERE source_type='employer' AND coalesce(posted_at, published_at, created_at) > ${since} AND NOT is_sample
                    AND status IN ('published','filled','expired') GROUP BY 1`),
      em().many(`SELECT ${DAY('created_at')} AS day, count(*)::int AS n FROM jobs
                  WHERE source_type='aggregated' AND created_at > ${since} AND NOT is_sample GROUP BY 1`),
    ]).then(([rows, kinds, employer, fetched]) => {
      out.jobs = { posted: stat(rows, d), kinds, byDay: { employer: stat(employer, d), fetched: stat(fetched, d) } };
    }));
  }
  if (can('jobs.moderate')) {
    jobs.push(Promise.all([
      em().many(`SELECT ${DAY('a.created_at')} AS day, count(*)::int AS n FROM applications a JOIN jobs j ON j.id=a.job_id
                  WHERE a.created_at > ${since} AND NOT j.is_sample GROUP BY 1`),
      em().many(`SELECT a.status, count(*)::int AS n FROM applications a JOIN jobs j ON j.id=a.job_id
                  WHERE NOT j.is_sample GROUP BY 1`),
    ]).then(([rows, stages]) => { out.applications = { submitted: stat(rows, d), stages }; }));
  }
  if (can('jobs.moderate') || can('analytics.view')) {
    // Hiring across the platform: hires and interviews per day, median days from application to hire, busiest job types.
    jobs.push(Promise.all([
      em().many(`SELECT ${DAY('h.created_at')} AS day, count(DISTINCT h.application_id)::int AS n FROM application_status_history h
                  JOIN applications a ON a.id=h.application_id JOIN jobs j ON j.id=a.job_id
                  WHERE h.to_status='accepted' AND h.created_at > ${since} AND NOT j.is_sample GROUP BY 1`),
      em().many(`SELECT ${DAY('i.created_at')} AS day, count(*)::int AS n FROM interviews i JOIN applications a ON a.id=i.application_id
                  JOIN jobs j ON j.id=a.job_id WHERE i.created_at > ${since} AND NOT j.is_sample GROUP BY 1`),
      em().one(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (h.created_at - a.created_at))/86400) AS median
                  FROM application_status_history h JOIN applications a ON a.id=h.application_id JOIN jobs j ON j.id=a.job_id
                 WHERE h.to_status='accepted' AND h.created_at > now() - make_interval(days => ${d}) AND NOT j.is_sample`),
      em().many(`SELECT coalesce(jc.name, j.care_category) AS label, count(*)::int AS n FROM applications a JOIN jobs j ON j.id=a.job_id
                  LEFT JOIN job_categories jc ON jc.slug=j.category
                 WHERE a.created_at > now() - make_interval(days => ${d}) AND NOT j.is_sample GROUP BY 1 ORDER BY 2 DESC LIMIT 6`).catch(() => []),
    ]).then(([hires, interviews, med, types]) => {
      out.hiring = { hires: stat(hires, d), interviews: stat(interviews, d), medianDaysToHire: med?.median == null ? null : Math.round(Number(med.median) * 10) / 10, topTypes: types };
    }));
  }
  if (can('analytics.view')) {
    jobs.push(web().many(`SELECT ${DAY('at')} AS day, count(*) FILTER (WHERE kind='view')::int AS views,
                                 count(*) FILTER (WHERE kind='click')::int AS clicks, count(DISTINCT visitor)::int AS visitors
                            FROM site_events WHERE at > ${since} GROUP BY 1`).then(rows => {
      out.traffic = { views: stat(rows, d, 'views'), clicks: stat(rows, d, 'clicks'), visitors: stat(rows, d, 'visitors') };
    }).catch(() => { out.traffic = null; }));
  }
  await Promise.all(jobs);
  return out;
}
