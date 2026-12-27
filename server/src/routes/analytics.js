import { Router } from 'express';
import { db } from '../db.js';
import { notFound } from '../lib/http.js';
import { requireRole } from '../middleware/auth.js';

/**
 * GET /api/employer/analytics: the signed-in employer's own hiring numbers (Employer project), with the number of
 * applicants who joined through a friend's invitation (Job Seeker project, counts only). Everything is computed from
 * real records: jobs, job views, applications and their status history, interviews and invitations.
 * Query: days (7, 30, 90 or 365; default 30) and jobId (one of the employer's jobs; default all).
 */
const r = Router();
const em = db.employer, js = db.jobseeker;
const PERIODS = [7, 30, 90, 365];
const REACHED = {
  shortlisted: ['shortlisted', 'interview_requested', 'interview_scheduled', 'accepted'],
  interview: ['interview_requested', 'interview_scheduled', 'accepted'],
  hired: ['accepted'],
};
const median = xs => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round1 = x => (x == null ? null : Math.round(x * 100) / 100);
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);

r.get('/employer/analytics', requireRole('employer'), async (req, res) => {
  const days = PERIODS.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  let jobId = null;
  if (req.query.jobId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(req.query.jobId))) throw notFound('Job not found.');
    const own = await em.one('SELECT id FROM jobs WHERE id=$1 AND employer_id=$2', [req.query.jobId, req.user.id]);
    if (!own) throw notFound('Job not found.');
    jobId = own.id;
  }
  const P = [req.user.id, jobId, days];
  const JOBS = "j.employer_id=$1 AND ($2::uuid IS NULL OR j.id=$2) AND COALESCE(j.application_type,'internal')='internal'";
  const SINCE = "now() - make_interval(days => $3::int)";
  // Each application in the period with the furthest stage it ever reached (from its history and current status).
  const apps = await em.many(
    `SELECT a.id, a.job_id, a.caregiver_id, a.status, a.source, a.created_at,
            ARRAY(SELECT DISTINCT h.to_status::text FROM application_status_history h WHERE h.application_id=a.id) || a.status::text AS seen,
            (SELECT min(h.created_at) FROM application_status_history h WHERE h.application_id=a.id AND h.to_status <> 'submitted') AS first_move
       FROM applications a JOIN jobs j ON j.id=a.job_id
      WHERE ${JOBS} AND a.created_at >= ${SINCE}`, P);
  const reached = (a, k) => a.seen.some(s => REACHED[k].includes(s));

  const [jobs, views, interviews, hires, invites, perJob, series] = await Promise.all([
    em.one(`SELECT count(*) FILTER (WHERE j.published_at >= ${SINCE})::int AS posted,
                   count(*) FILTER (WHERE j.status='published')::int AS active,
                   count(*) FILTER (WHERE j.status='filled')::int AS filled
              FROM jobs j WHERE ${JOBS}`, P),
    em.one(`SELECT count(*)::int AS n, count(DISTINCT v.viewer_id)::int AS people FROM job_views v JOIN jobs j ON j.id=v.job_id
             WHERE ${JOBS} AND v.day >= (${SINCE})::date`, P),
    em.one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE i.status IN ('scheduled','completed'))::int AS confirmed,
                   count(*) FILTER (WHERE i.status='completed')::int AS completed
              FROM interviews i JOIN applications a ON a.id=i.application_id JOIN jobs j ON j.id=a.job_id
             WHERE ${JOBS} AND i.created_at >= ${SINCE}`, P),
    // Hires made in the period (whenever the person applied), with the days from application to hire.
    em.many(`SELECT DISTINCT ON (a.id) a.id, EXTRACT(EPOCH FROM (h.created_at - a.created_at))/86400 AS days
               FROM application_status_history h JOIN applications a ON a.id=h.application_id JOIN jobs j ON j.id=a.job_id
              WHERE ${JOBS} AND h.to_status='accepted' AND h.created_at >= ${SINCE} ORDER BY a.id, h.created_at`, P),
    em.one(`SELECT count(*)::int AS sent, count(*) FILTER (WHERE i.status='accepted')::int AS accepted
              FROM invitations i JOIN jobs j ON j.id=i.job_id WHERE ${JOBS} AND i.created_at >= ${SINCE}`, P),
    em.many(`SELECT j.id, j.title, j.status, j.published_at,
                    (SELECT count(*) FROM job_views v WHERE v.job_id=j.id AND v.day >= (${SINCE})::date)::int AS views
               FROM jobs j WHERE ${JOBS} AND (j.status IN ('published','paused','filled') OR j.published_at >= ${SINCE})
              ORDER BY j.published_at DESC NULLS LAST LIMIT 50`, P),
    // Applications and hires per day (7 or 30 days) or per week (90 or 365 days).
    em.many(`WITH b AS (SELECT generate_series(date_trunc($4, ${SINCE}), date_trunc($4, now()), ('1 ' || $4)::interval) AS start)
             SELECT b.start::date AS start,
                    (SELECT count(*) FROM applications a JOIN jobs j ON j.id=a.job_id WHERE ${JOBS} AND date_trunc($4, a.created_at)=b.start)::int AS applications,
                    (SELECT count(DISTINCT h.application_id) FROM application_status_history h JOIN applications a ON a.id=h.application_id JOIN jobs j ON j.id=a.job_id
                      WHERE ${JOBS} AND h.to_status='accepted' AND date_trunc($4, h.created_at)=b.start)::int AS hires
               FROM b ORDER BY b.start`, [...P, days > 30 ? 'week' : 'day']),
  ]);

  // Applicants who joined SkiledJob through a friend's invitation (counts only; no names).
  const ids = [...new Set(apps.map(a => a.caregiver_id))];
  const referred = ids.length ? (await js.one('SELECT count(*)::int AS n FROM referrals WHERE referred_id = ANY($1::uuid[])', [ids]).catch(() => ({ n: 0 }))).n : 0;

  const count = k => apps.filter(a => reached(a, k)).length;
  const total = apps.length;
  const byJob = new Map(perJob.map(j => [j.id, { id: j.id, title: j.title, status: j.status, publishedAt: j.published_at, views: j.views, applications: 0, shortlisted: 0, interviews: 0, hired: 0 }]));
  for (const a of apps) {
    const j = byJob.get(a.job_id); if (!j) continue;
    j.applications++; if (reached(a, 'shortlisted')) j.shortlisted++; if (reached(a, 'interview')) j.interviews++; if (reached(a, 'hired')) j.hired++;
  }
  const responded = apps.filter(a => a.first_move).map(a => (new Date(a.first_move) - new Date(a.created_at)) / 86400000);

  res.json({
    days, jobId,
    jobs,
    views: { total: views.n, people: views.people },
    applications: {
      total,
      withdrawn: apps.filter(a => a.status === 'withdrawn').length,
      rejected: apps.filter(a => a.status === 'rejected').length,
      open: apps.filter(a => ['submitted', 'under_review'].includes(a.status)).length,
    },
    funnel: [
      { key: 'applied', label: 'Applied', n: total },
      { key: 'shortlisted', label: 'Shortlisted', n: count('shortlisted') },
      { key: 'interview', label: 'Interview', n: count('interview') },
      { key: 'hired', label: 'Hired', n: count('hired') },
    ],
    conversion: { viewToApply: pct(total, views.n), applyToInterview: pct(count('interview'), total), applyToHire: pct(count('hired'), total) },
    interviews,
    hires: { total: hires.length, medianDaysToHire: round1(median(hires.map(h => Number(h.days)))) },
    medianDaysToFirstResponse: round1(median(responded)),
    sources: [
      { key: 'easy_apply', label: 'Easy Apply', n: apps.filter(a => (a.source || 'easy_apply') === 'easy_apply').length },
      { key: 'invitation', label: 'Your invitations', n: apps.filter(a => a.source === 'invitation').length },
    ],
    invitations: invites,
    referredApplicants: referred,
    series: { unit: days > 30 ? 'week' : 'day', points: series.map(s => ({ start: s.start, applications: s.applications, hires: s.hires })) },
    perJob: [...byJob.values()].map(j => ({ ...j, conversion: pct(j.hired, j.applications) })),
  });
});

export default r;
