import { fetchJobImage } from '../services/jobImage.js';
import { companyDomain, fetchCompanyLogo } from '../services/companyLogo.js';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import {
  parse, notFound, badRequest, conflict, paging, zText, zReqText, zZip, zDate, zTags, zWeekGrid, zAvailability,
  CARE_CATEGORIES, EMPLOYMENT_TYPES,
} from '../lib/http.js';
import { requireRole, requireVerified, membersOnly } from '../middleware/auth.js';
import { createLocation, searchRadius } from '../services/geo.js';
import { requestGeo } from '../lib/geo.js';
import { config } from '../config.js';
import { ownOrigin, requireOwnOrigin, localQuery, localRadius, useDailySearch, searchQuota } from '../services/searchRules.js';
import { jobCard, ownJob, JOB_CARD_SQL } from '../services/present.js';
import { scoreMatch, getWeights } from '../services/matching.js';
import {
  searchJobs, getJobRow, caregiverForMatching, storeScores, rankCaregiversForJob,
  notifyMatchingCaregivers, jobRowsByIds, JOB_FROM, OPEN_JOB, jobIsOpen,
} from '../services/jobs.js';
import { getSetting } from '../services/settings.js';
import { audit } from '../services/audit.js';
import { ghostJobVisible } from '../services/ghost.js';
import { employerInfo } from '../services/employerInfo.js';
import { background } from '../lib/background.js';
import { checkJobCategories } from '../services/jobTypes.js';
import { zQuestions, saveQuestions, jobQuestions } from '../services/easyApply.js';

const r = Router();
const em = db.employer, js = db.jobseeker; // jobs & applications / caregiver data
const employerOnly = requireRole('employer');
const caregiverOnly = requireRole('caregiver');

/** Attach a match score to each job card when a caregiver is signed in. */
async function withMatches(rows, user, radius) {
  const cards = rows.map(x => jobCard(x));
  if (user?.role !== 'caregiver') return cards;
  const cg = await caregiverForMatching(user.id);
  if (!cg) return cards;
  const weights = await getWeights('jobs');
  rows.forEach((row, i) => {
    const m = scoreMatch(row, cg, { distanceMiles: row.distance_miles, radius, weights });
    cards[i].match = { score: m.score, reasons: m.reasons, gaps: m.gaps, factors: m.factors };
  });
  return cards;
}

function sortJobs(cards, sort) {
  const pay = c => (c.pay.unit === 'year' ? (c.pay.max ?? c.pay.min ?? 0) / 2080 : c.pay.max ?? c.pay.min ?? 0);
  const by = {
    distance: (a, b) => a.distanceMiles - b.distanceMiles,
    newest: (a, b) => new Date(b.publishedAt) - new Date(a.publishedAt),
    pay: (a, b) => pay(b) - pay(a),
    match: (a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0) || a.distanceMiles - b.distanceMiles,
  }[sort];
  return by ? cards.sort(by) : cards;
}

/** Special Jobs: jobs that show pay first, then the ones that don't (kept apart, in the same order otherwise). */
const noPay = c => c.pay.min == null && c.pay.max == null;
const payListedFirst = (cards, q) => (q.special === '1' || q.special === 'true' ? [...cards.filter(c => !noPay(c)), ...cards.filter(noPay)] : cards);

// ---------- Job search (members only: visitors see a Join / Log in card) ----------
/** GET /api/job-categories: the enabled job categories (configurable in Admin → Job collection), for the search filter. */
r.get('/job-categories', async (_req, res) => {
  // Same for everyone: Vercel's edge keeps it for 5 minutes, so page views don't each start the server function.
  res.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=3600');
  // jobTypes: the job titles inside a category (e.g. the driving jobs), each with its typical work and search words.
  const rows = await em.many('SELECT slug, name, job_types FROM job_categories WHERE enabled ORDER BY sort, name');
  res.json({ results: rows.map(c => ({ slug: c.slug, name: c.name, jobTypes: c.job_types })) });
});

// Searches start from the member's own profile location only (services/searchRules.js); job seekers have a daily limit.
r.get('/jobs/search-quota', membersOnly, async (req, res) => {
  const place = (await ownOrigin(req.user))?.label || null;   // shown on the search page: where searches start
  res.json({ place, ...(req.user.role === 'caregiver' ? await searchQuota(req.user) : { limit: null, used: 0, remaining: null, paidUnlock: false }) });
});

// ---------- Visitors: local jobs, as a summary ----------
// A visitor (not signed in) sees the jobs near the place their internet connection shows: the city-level location the
// hosting platform adds to each request (lib/geo.js, no outside lookup; approximate, a VPN shows another city). No place
// can be chosen: a ZIP code, coordinates, state or city sent by the browser are ignored. Only a summary is sent (title,
// company, town, distance, pay, hours, category): no job ids, links, descriptions, contacts or apply addresses, so seeing
// a job's details and applying stay for members. Listings whose source asks that each one links back to its own page
// (followOriginal in services/present.js) are left out here, since visitors get no links.
const VISITOR_FILTERS = ['radius', 'employmentType', 'jobCategory', 'care', 'special'];
function visitorOrigin(req) {
  let g = requestGeo(req);
  // Local development only (never on Vercel): VISITOR_GEO_DEV="lat,lng,City,ST" stands in for the platform's location.
  if (!config.onVercel && process.env.VISITOR_GEO_DEV) {
    const [lat, lng, city, region] = process.env.VISITOR_GEO_DEV.split(',');
    g = { country: 'US', lat: Number(lat), lng: Number(lng), city, region };
  }
  if (g.country !== 'US' || g.lat == null || g.lng == null || !Number.isFinite(g.lat) || !Number.isFinite(g.lng)) return null;
  return { lat: g.lat, lng: g.lng, label: [g.city, g.region].filter(Boolean).join(', ') || 'your area' };
}
r.get('/jobs/visitor', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const q = Object.fromEntries(VISITOR_FILTERS.filter(k => req.query[k] != null && req.query[k] !== '').map(k => [k, String(req.query[k]).slice(0, 80)]));
  const radius = await localRadius(q);
  const origin = visitorOrigin(req);
  if (!origin) return res.json({ origin: null, radius, total: 0, results: [], points: [] });
  const rows = await searchJobs(q, { origin, radius, limit: 500, light: true });
  const cards = payListedFirst(sortJobs(rows.map(x => jobCard(x)), 'distance'), q).filter(c => !c.external?.followOriginal);
  const summary = (c, i) => ({
    key: `v${i}`, title: c.title, employer: c.employer.name, employerVerified: !!c.employer.verified,
    location: c.location ? { city: c.location.city, state: c.location.state } : null, distanceMiles: c.distanceMiles,
    pay: c.pay, employmentType: c.employmentType, category: c.category, careCategory: c.careCategory, careJobType: c.careJobType,
    sourceType: c.sourceType, credit: c.external?.credit || null,
  });
  res.json({
    origin: { label: origin.label, lat: origin.lat, lng: origin.lng }, radius, total: cards.length,
    results: cards.slice(0, 20).map(summary),
    points: cards.flatMap((c, i) => (c.mapPoint ? [{ ...summary(c, i), lat: c.mapPoint.lat, lng: c.mapPoint.lng }] : [])),
  });
});

r.get('/jobs/nearby', membersOnly, async (req, res) => {
  const q = localQuery(req.query);
  const origin = await requireOwnOrigin(req.user);
  const radius = await localRadius(q);
  await useDailySearch(req.user, { ...q, radius });
  const { page, pageSize, offset } = paging(q);
  const rows = await searchJobs(q, { origin, radius });
  const cards = payListedFirst(sortJobs(await withMatches(rows, req.user, radius), q.sort || (req.user?.role === 'caregiver' ? 'match' : 'distance')), q);
  res.json({ origin: { label: origin.label, lat: origin.lat, lng: origin.lng }, radius, total: cards.length, page, pageSize, results: cards.slice(offset, offset + pageSize) });
});

r.get('/jobs/map', membersOnly, async (req, res) => {
  const q = localQuery(req.query);
  const origin = await requireOwnOrigin(req.user);
  const radius = await localRadius(q);
  await useDailySearch(req.user, { ...q, radius });
  const rows = await searchJobs(q, { origin, radius, limit: 500, light: true });
  res.json({
    origin: { label: origin.label, lat: origin.lat, lng: origin.lng }, radius,
    // Everything the map popup shows: who, where (area only), how far, pay, type, category, posting date, picture.
    points: rows.map(x => { const c = jobCard(x); return {
      id: c.id, title: c.title, employer: c.employer.name, employerVerified: c.employer.verified, lat: c.mapPoint.lat, lng: c.mapPoint.lng,
      distanceMiles: c.distanceMiles, pay: c.pay, sourceType: c.sourceType, source: c.external?.source || null,
      applyDomain: c.external?.applyDomain || null, credit: c.external?.credit || null, location: c.location, category: c.category, careCategory: c.careCategory,
      employmentType: c.employmentType, postedAt: c.external?.postedAt || c.publishedAt, imageUrl: c.imageUrl,
    }; }),
  });
});

/** The employer's own image for a collected job, fetched and served by this server (see services/jobImage.js). */
r.get('/jobs/:id/image', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound('No image.');
  const row = await em.one("SELECT image_url FROM jobs WHERE id=$1 AND status='published' AND image_url IS NOT NULL", [req.params.id]);
  const img = row && await fetchJobImage(row.image_url);
  if (!img) { res.set('Cache-Control', 'public, max-age=3600'); throw notFound('No image.'); }
  res.set({ 'Content-Type': img.type, 'Cache-Control': 'public, max-age=86400, s-maxage=604800', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  res.send(img.body);
});

/** The company's logo for a collected job: its own website's icon, fetched and served here (services/companyLogo.js). */
r.get('/jobs/:id/logo', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound('No logo.');
  const row = await em.one("SELECT application_url, original_job_url FROM jobs WHERE id=$1 AND status='published' AND source_type='aggregated'", [req.params.id]);
  const img = row && await fetchCompanyLogo(companyDomain(row.application_url, row.original_job_url));
  if (!img) { res.set('Cache-Control', 'public, max-age=86400'); throw notFound('No logo.'); }
  res.set({ 'Content-Type': img.type, 'Cache-Control': 'public, max-age=604800, s-maxage=2592000', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  res.send(img.body);
});

r.get('/jobs/:id', membersOnly, async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound('Job not found.');
  const row = await getJobRow(req.params.id);
  const isOwner = row && req.user?.id === row.employer_id;
  const open = jobIsOpen(row);
  if (!row || (!open && !isOwner && !['paused', 'filled', 'expired'].includes(row.status))) throw notFound('Job not found.');
  if (!(await ghostJobVisible(row, req.user?.id))) throw notFound('Job not found.');
  const job = isOwner ? ownJob(row) : jobCard(row, { full: true });
  job.acceptingApplications = !!open;
  // Count the view for the employer's analytics (a member other than the employer, once a day, jobs posted here only).
  if (!isOwner && req.user && (row.application_type || 'internal') === 'internal') em.query('INSERT INTO job_views (job_id, viewer_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [row.id, req.user.id]).catch(() => {});
  // External listings are applied to on the employer's own site, never through SkiledJob.
  job.appliesHere = row.application_type === 'internal';
  // The employer's questions are shown to signed-in job seekers who can apply (and to the employer).
  job.questions = job.easyApply && open && (req.user?.role === 'caregiver' || isOwner) ? await jobQuestions(row.id) : [];
  if (req.user?.role === 'caregiver') {
    const cg = await caregiverForMatching(req.user.id);
    if (cg?.lat != null) {
      const d = await em.one(`SELECT ST_Distance(l.public_geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography)/1609.344 AS d FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.id=$3`, [cg.lng, cg.lat, row.id]);
      job.distanceMiles = d ? Math.round(d.d * 10) / 10 : null;
      const m = scoreMatch(row, cg, { distanceMiles: d?.d, radius: Math.max(cg.max_travel_miles, 25), weights: await getWeights('jobs') });
      job.match = { score: m.score, reasons: m.reasons, gaps: m.gaps, factors: m.factors };
    }
    const app = await em.one("SELECT id, status, created_at FROM applications WHERE job_id=$1 AND caregiver_id=$2 ORDER BY created_at DESC LIMIT 1", [row.id, req.user.id]);
    job.myApplication = app ? { id: app.id, status: app.status, createdAt: app.created_at } : null;
    job.saved = !!(await js.one('SELECT 1 FROM saved_jobs WHERE caregiver_id=$1 AND job_id=$2', [req.user.id, row.id]));
  }
  res.json({ job });
});

/**
 * GET /api/jobs/:id/apply-external: an external listing's application page on the employer's own site.
 * A redirect (not a form): SkiledJob does not submit or record external applications.
 */
r.get('/jobs/:id/apply-external', membersOnly, async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound('Job not found.');
  const row = await getJobRow(req.params.id);
  if (!row || row.application_type !== 'external' || !jobIsOpen(row) || !/^https?:\/\//.test(row.application_url || '')) throw notFound('This listing is no longer available.');
  res.redirect(302, row.application_url);
});

/**
 * The employer behind a job: who they are, their open positions, and the contact details this viewer may see
 * (decided on the server, see services/employerInfo.js). Open jobs only, or the employer's own.
 */
r.get('/jobs/:id/employer', membersOnly, async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound('Job not found.');
  const row = await getJobRow(req.params.id);
  const today = new Date().toISOString().slice(0, 10);
  const open = row && row.status === 'published' && (!row.deadline || row.deadline >= today);
  if (!row || (!open && req.user?.id !== row.employer_id)) throw notFound('Job not found.');
  if (!(await ghostJobVisible(row, req.user?.id))) throw notFound('Job not found.');
  if (row.source_type === 'aggregated') throw notFound('This is an external listing: contact details are on the employer\'s own site.');
  if (!(await em.one("SELECT 1 FROM users WHERE id=$1 AND status='active'", [row.employer_id]))) throw notFound('Job not found.');
  res.json(await employerInfo(row, req.user));
});

// ---------- Caregiver: recommendations and saved jobs ----------
r.get('/caregiver/recommended-jobs', caregiverOnly, async (req, res) => {
  const cg = await caregiverForMatching(req.user.id);
  // Recommendations start from the member's own profile location only.
  const origin = cg?.lat != null ? { lat: cg.lat, lng: cg.lng, label: `${cg.city}, ${cg.state} ${cg.zip}` } : null;
  if (!origin) return res.json({ needsLocation: true, results: [] });
  const radius = await localRadius({ radius: req.query.radius ?? cg.max_travel_miles });
  const q = localQuery(req.query);
  if (q.allCategories !== 'true' && !q.category && cg.care_categories.length) q.category = cg.care_categories;
  const rows = await searchJobs(q, { origin, radius, excludeAppliedBy: req.user.id });
  const weights = await getWeights('jobs');
  const results = payListedFirst(rows.map(row => {
    const m = scoreMatch(row, cg, { distanceMiles: row.distance_miles, radius, weights });
    return { ...jobCard(row), match: { score: m.score, reasons: m.reasons, gaps: m.gaps, factors: m.factors } };
  }).sort((a, b) => b.match.score - a.match.score || a.distanceMiles - b.distanceMiles), q);
  background(storeScores(results.map(j => ({ jobId: j.id, caregiverId: req.user.id, score: j.match.score, factors: j.match.factors }))), 'store scores');
  const { page, pageSize, offset } = paging(req.query);
  res.json({
    origin: { label: origin.label, lat: origin.lat, lng: origin.lng }, radius,
    profileComplete: !!(cg.skills.length && Object.keys(cg.availability).length),
    total: results.length, page, pageSize, results: results.slice(offset, offset + pageSize),
  });
});

r.get('/caregiver/saved-jobs', caregiverOnly, async (req, res) => {
  // Saved list: Job Seeker project. The jobs themselves: Employer project.
  const saved = await js.many('SELECT job_id, created_at FROM saved_jobs WHERE caregiver_id=$1 ORDER BY created_at DESC', [req.user.id]);
  const jobs = await jobRowsByIds(saved.map(s => s.job_id));
  res.json({ results: saved.filter(s => jobs.has(s.job_id)).map(s => { const x = jobs.get(s.job_id); return { ...jobCard(x), savedAt: s.created_at, open: x.status === 'published' }; }) });
});
r.put('/caregiver/saved-jobs/:jobId', caregiverOnly, async (req, res) => {
  const j = await em.one(`SELECT j.id ${JOB_FROM} WHERE j.id=$1 AND ${OPEN_JOB}`, [req.params.jobId]).catch(() => null);
  if (!j) throw notFound('Job not found.');
  await js.query('INSERT INTO saved_jobs (caregiver_id, job_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.user.id, j.id]);
  res.json({ saved: true });
});
r.delete('/caregiver/saved-jobs/:jobId', caregiverOnly, async (req, res) => {
  await js.query('DELETE FROM saved_jobs WHERE caregiver_id=$1 AND job_id=$2', [req.user.id, req.params.jobId]).catch(() => {});
  res.json({ saved: false });
});

// ---------- Employer: manage jobs ----------
export const jobSchema = z.object({
  title: zReqText(120, 'Enter a job title.'),
  description: zReqText(5000, 'Describe the job.'),
  // A Care job names its type of care. A Special job uses 'other' and names its job category instead.
  careCategory: z.enum([...CARE_CATEGORIES, 'other'], { message: 'Choose a type of care.' }),
  jobCategory: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/).nullable().optional(),
  skills: zTags(30).default([]),
  experienceYears: z.number().min(0).max(40).default(0),
  certifications: zTags(15).default([]),
  responsibilities: zText(3000).nullable().optional(),
  benefits: zText(2000).nullable().optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES, { message: 'Choose an employment type.' }),
  payMin: z.number().min(0).max(1_000_000).nullable().optional(),
  payMax: z.number().min(0).max(1_000_000).nullable().optional(),
  payUnit: z.enum(['hour', 'year']).default('hour'),
  // Exact hours ({ tz, days: { mon: [{ from, to }] } }); jobs saved earlier keep the older shift grid.
  schedule: z.union([zAvailability, zWeekGrid]).default({}),
  scheduleNote: zText(300).nullable().optional(),
  startDate: zDate.nullable().optional(),
  showStartDate: z.boolean().default(true),
  positions: z.number().int().min(1).max(100).default(1),
  deadline: zDate.nullable().optional(),
  allowReapply: z.boolean().default(false),
  // Easy Apply on by default; off = job seekers message the employer instead. Questions: undefined keeps the current ones.
  easyApply: z.boolean().default(true),
  workArrangement: z.enum(['onsite', 'hybrid', 'remote']).default('onsite'),
  questions: zQuestions.optional(),
  zip: zZip,
}).refine(b => b.careCategory !== 'other' || !!b.jobCategory, { message: 'Choose a job category.', path: ['jobCategory'] })
  .refine(b => b.payMin == null || b.payMax == null || b.payMax >= b.payMin, { message: 'The maximum pay must be at least the minimum.', path: ['payMax'] })
  .refine(b => !b.deadline || b.deadline >= new Date().toISOString().slice(0, 10), { message: 'The deadline must be today or later.', path: ['deadline'] })
  // Dishwasher jobs are matched on shifts, area and start date, so those are required for them.
  .refine(b => b.careCategory !== 'dishwashing' || Object.values(b.schedule.days || b.schedule).some(v => Array.isArray(v) && v.length), { message: 'Choose the shifts you need a dishwasher for.', path: ['schedule'] })
  .refine(b => b.careCategory !== 'dishwashing' || !!b.startDate, { message: 'Enter the date the dishwasher starts.', path: ['startDate'] });

const ownJobQuery = (id, userId) => em.one(`SELECT ${JOB_CARD_SQL}, j.moderation_note, j.location_id ${JOB_FROM} WHERE j.id=$1 AND j.employer_id=$2`, [id, userId]);

r.get('/employer/jobs', employerOnly, async (req, res) => {
  const rows = await em.many(
    `SELECT ${JOB_CARD_SQL}, j.moderation_note,
            (SELECT count(*) FROM applications a WHERE a.job_id=j.id AND a.status<>'withdrawn') AS application_count
     ${JOB_FROM} WHERE j.employer_id=$1 ORDER BY j.created_at DESC`,
    [req.user.id],
  );
  res.json({ results: rows.map(ownJob) });
});

r.get('/employer/jobs/:id', employerOnly, async (req, res) => {
  const row = await ownJobQuery(req.params.id, req.user.id).catch(() => null);
  if (!row) throw notFound('Job not found.');
  res.json({ job: { ...ownJob(row), questions: await jobQuestions(row.id) } });
});

async function writeJob(c, b, locationId) {
  return [b.title, b.description, b.careCategory, b.skills, b.experienceYears, b.certifications,
    b.responsibilities ?? null, b.benefits ?? null, b.employmentType, b.payMin ?? null, b.payMax ?? null, b.payUnit,
    JSON.stringify(b.schedule), b.scheduleNote ?? null, b.startDate ?? null, b.showStartDate, b.positions,
    b.deadline ?? null, b.allowReapply, locationId, b.careCategory === 'other' ? b.jobCategory : null, b.easyApply, b.workArrangement];
}

/** A Special job's category must be one that exists and is switched on. */
async function checkJob(b) {
  if (b.careCategory === 'other') [b.jobCategory] = await checkJobCategories([b.jobCategory], 'jobCategory');
  return b;
}

/**
 * Create a job for an employer (the employer themselves, or an admin on their behalf: adminId).
 * An admin-posted job is published at once; an employer's own job starts as a draft.
 */
export async function createEmployerJob(employerId, b, { adminId = null } = {}) {
  return em.tx(async c => {
    const loc = await jobLocation(c, employerId, b.zip);
    const j = (await c.query(
      `INSERT INTO jobs (title, description, care_category, skills, experience_years, certifications, responsibilities, benefits,
         employment_type, pay_min, pay_max, pay_unit, schedule, schedule_note, start_date, show_start_date, positions, deadline,
         allow_reapply, location_id, category, easy_apply, work_arrangement, employer_id, posted_by_admin, status, published_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26::job_status,
               CASE WHEN $26 = 'published' THEN now() END) RETURNING id`,
      [...(await writeJob(c, b, loc)), employerId, adminId, adminId ? 'published' : 'draft'],
    )).rows[0];
    await c.query('INSERT INTO job_status_history (job_id, to_status, changed_by, note) VALUES ($1,$2::job_status,$3,$4)',
      [j.id, adminId ? 'published' : 'draft', adminId || employerId, adminId ? 'posted by an admin for the employer' : null]);
    if (b.questions) await saveQuestions(c, j.id, b.questions);
    return j.id;
  });
}

/** A job's location: the employer's own map pin when the job is in the same ZIP code, otherwise the ZIP centre. */
async function jobLocation(c, employerId, zip) {
  const pin = await c.query(
    "SELECT l.lat, l.lng FROM employer_profiles p JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1 AND l.zip=$2 AND l.precision='manual'",
    [employerId, zip]);
  return createLocation(c, pin.rows[0] ? { zip, lat: pin.rows[0].lat, lng: pin.rows[0].lng, precision: 'manual' } : { zip });
}

r.post('/employer/jobs', employerOnly, async (req, res) => {
  const b = await checkJob(parse(jobSchema, req.body));
  const id = await createEmployerJob(req.user.id, b);
  await audit(req, 'job.create', 'job', id);
  res.status(201).json({ job: ownJob(await ownJobQuery(id, req.user.id)) });
});

r.put('/employer/jobs/:id', employerOnly, async (req, res) => {
  const existing = await ownJobQuery(req.params.id, req.user.id).catch(() => null);
  if (!existing) throw notFound('Job not found.');
  const b = await checkJob(parse(jobSchema, req.body));
  await em.tx(async c => {
    const loc = b.zip === existing.zip ? existing.location_id : await jobLocation(c, req.user.id, b.zip);
    await c.query(
      `UPDATE jobs SET title=$1, description=$2, care_category=$3, skills=$4, experience_years=$5, certifications=$6,
         responsibilities=$7, benefits=$8, employment_type=$9, pay_min=$10, pay_max=$11, pay_unit=$12, schedule=$13,
         schedule_note=$14, start_date=$15, show_start_date=$16, positions=$17, deadline=$18, allow_reapply=$19,
         location_id=$20, category=$21, easy_apply=$22, work_arrangement=$23, updated_at=now() WHERE id=$24`,
      [...(await writeJob(c, b, loc)), existing.id],
    );
    if (b.questions) await saveQuestions(c, existing.id, b.questions);
  });
  await audit(req, 'job.update', 'job', existing.id);
  res.json({ job: ownJob(await ownJobQuery(existing.id, req.user.id)) });
});

// Which status changes an employer may make.
const EMPLOYER_MOVES = {
  draft: ['published'],
  pending_approval: ['draft'],
  published: ['paused', 'filled', 'expired'],
  paused: ['published', 'filled', 'expired'],
  filled: ['published'],
  expired: ['published'],
  rejected: ['draft'],
};

r.post('/employer/jobs/:id/status', employerOnly, requireVerified, async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['draft', 'published', 'paused', 'filled', 'expired']) }), req.body);
  const job = await ownJobQuery(req.params.id, req.user.id).catch(() => null);
  if (!job) throw notFound('Job not found.');
  if (!EMPLOYER_MOVES[job.status]?.includes(status)) throw badRequest(`A ${job.status.replace('_', ' ')} job can't be changed to ${status}.`);
  let next = status;
  if (status === 'published') {
    if (job.deadline && job.deadline < new Date().toISOString().slice(0, 10)) throw badRequest('The application deadline has passed. Change the deadline first.');
    const { require_approval } = (await getSetting('jobs')) || {};
    if (require_approval && ['draft', 'rejected'].includes(job.status)) next = 'pending_approval';
  }
  await em.tx(async c => {
    await c.query(`UPDATE jobs SET status=$2::job_status, updated_at=now(), published_at = CASE WHEN $2::job_status='published' THEN coalesce(published_at, now()) ELSE published_at END WHERE id=$1`, [job.id, next]);
    await c.query('INSERT INTO job_status_history (job_id, from_status, to_status, changed_by) VALUES ($1,$2,$3,$4)', [job.id, job.status, next, req.user.id]);
  });
  await audit(req, 'job.status', 'job', job.id, { from: job.status, to: next });
  if (next === 'published') background(notifyMatchingCaregivers(job.id), 'match notify');
  res.json({ job: ownJob(await ownJobQuery(job.id, req.user.id)) });
});

r.delete('/employer/jobs/:id', employerOnly, async (req, res) => {
  const job = await ownJobQuery(req.params.id, req.user.id).catch(() => null);
  if (!job) throw notFound('Job not found.');
  if (job.status !== 'draft') throw conflict('Only drafts can be deleted. Close the job instead.');
  await em.query('DELETE FROM jobs WHERE id=$1', [job.id]);
  await audit(req, 'job.delete', 'job', job.id);
  res.json({ ok: true });
});

// ---------- Employer: recommended caregivers for a job ----------
r.get('/employer/jobs/:id/recommended-caregivers', employerOnly, async (req, res) => {
  const job = await em.one('SELECT * FROM jobs WHERE id=$1 AND employer_id=$2', [req.params.id, req.user.id]).catch(() => null);
  if (!job) throw notFound('Job not found.');
  const radius = await searchRadius(req.query);
  const { origin, results } = await rankCaregiversForJob(job, { radius, q: req.query });
  const { page, pageSize, offset } = paging(req.query);
  res.json({ origin, radius, total: results.length, page, pageSize, results: results.slice(offset, offset + pageSize) });
});

export default r;
