// Alerts and reminders that members manage themselves (services/alerts.js does the checking).
//  /api/caregiver/job-alerts        job seekers: new jobs near a ZIP code
//  /api/employer/candidate-alerts   employers: new candidates near a ZIP code
//  /api/reminders                   both: a reminder at a chosen time
// Every row belongs to the signed-in member; the user id always comes from the session, never from the request.
import { Router } from 'express';
import { z } from 'zod';
import { db, userDb } from '../db.js';
import { parse, notFound, badRequest, conflict, zText, CARE_CATEGORIES } from '../lib/http.js';
import { requireRole } from '../middleware/auth.js';
import { searchOrigin } from '../services/geo.js';
import { jobAlertLabel, candidateAlertLabel, jobAlertLink, candidateAlertLink } from '../services/alerts.js';

const r = Router();
const MAX_ALERTS = 10;
const MAX_REMINDERS = 50;
const zZip5 = z.string().regex(/^\d{5}$/, 'Enter a 5-digit ZIP code.');
const zRadius = z.coerce.number().int().min(1).max(500);
const zSlug = z.string().regex(/^[a-z0-9-]{2,40}$/).nullable().optional();
const idOf = req => { const n = Number(req.params.id); if (!Number.isInteger(n) || n < 1) throw notFound(); return n; };

async function checkJobCategory(slug) {
  if (!slug) return null;
  const c = await db.employer.one('SELECT slug, name FROM job_categories WHERE slug=$1', [slug]);
  if (!c) throw badRequest('Choose a job type from the list.', { jobCategory: 'Choose a job type from the list.' });
  return c;
}
async function place(zip) {
  const o = await searchOrigin({ zip });
  return { lat: o.lat, lng: o.lng, place: o.label };
}

// ---------- Job alerts (Job Seeker project) ----------
const jobAlertIn = z.object({
  section: z.enum(['special', 'care', 'all']).default('special'),
  keywords: zText(80).nullable().optional(),
  jobCategory: zSlug,
  zip: zZip5,
  radius: zRadius.default(25),
  email: z.boolean().default(true),
  frequency: z.enum(['instant', 'hourly', 'daily', 'weekly']).default('instant'),
});
const jobAlertOut = (a, names = new Map()) => {
  const x = { ...a, job_category_name: names.get(a.job_category) };
  return {
    id: a.id, section: a.section, keywords: a.keywords, jobCategory: a.job_category, zip: a.zip, place: a.place, radius: a.radius,
    email: a.email, active: a.active, frequency: a.frequency, label: jobAlertLabel(x), link: jobAlertLink(a), lastSentAt: a.last_sent_at, createdAt: a.created_at,
  };
};
const categoryNames = async () => new Map((await db.employer.many('SELECT slug, name FROM job_categories')).map(c => [c.slug, c.name]));

r.get('/caregiver/job-alerts', requireRole('caregiver'), async (req, res) => {
  const rows = await db.jobseeker.many('SELECT * FROM job_alerts WHERE user_id=$1 ORDER BY created_at DESC', [req.user.id]);
  const names = await categoryNames();
  res.json({ results: rows.map(a => jobAlertOut(a, names)), max: MAX_ALERTS });
});
r.post('/caregiver/job-alerts', requireRole('caregiver'), async (req, res) => {
  const b = parse(jobAlertIn, req.body);
  const cat = await checkJobCategory(b.jobCategory);
  const { n } = await db.jobseeker.one('SELECT count(*)::int AS n FROM job_alerts WHERE user_id=$1', [req.user.id]);
  if (n >= MAX_ALERTS) throw conflict(`You can keep up to ${MAX_ALERTS} job alerts. Delete one to add another.`);
  const p = await place(b.zip);
  const a = await db.jobseeker.one(
    `INSERT INTO job_alerts (user_id, section, keywords, job_category, zip, place, lat, lng, radius, email, frequency)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [req.user.id, b.section, b.keywords?.trim() || null, cat?.slug || null, b.zip, p.place, p.lat, p.lng, b.radius, b.email, b.frequency]);
  res.status(201).json({ alert: jobAlertOut(a, await categoryNames()) });
});
r.patch('/caregiver/job-alerts/:id', requireRole('caregiver'), async (req, res) => {
  const b = parse(z.object({ active: z.boolean().optional(), email: z.boolean().optional(), frequency: z.enum(['instant', 'hourly', 'daily', 'weekly']).optional() }), req.body);
  const a = await db.jobseeker.one(
    `UPDATE job_alerts SET active=coalesce($3, active), email=coalesce($4, email), frequency=coalesce($5, frequency),
            last_checked_at = CASE WHEN $3 IS TRUE AND NOT active THEN now() ELSE last_checked_at END
      WHERE id=$1 AND user_id=$2 RETURNING *`, [idOf(req), req.user.id, b.active ?? null, b.email ?? null, b.frequency ?? null]);
  if (!a) throw notFound('Alert not found.');
  res.json({ alert: jobAlertOut(a, await categoryNames()) });
});
r.delete('/caregiver/job-alerts/:id', requireRole('caregiver'), async (req, res) => {
  const { rowCount } = await db.jobseeker.query('DELETE FROM job_alerts WHERE id=$1 AND user_id=$2', [idOf(req), req.user.id]);
  if (!rowCount) throw notFound('Alert not found.');
  res.json({ ok: true });
});

// ---------- Candidate alerts (Employer project) ----------
const candAlertIn = z.object({
  careCategory: z.enum(CARE_CATEGORIES).nullable().optional(),
  jobCategory: zSlug,
  zip: zZip5,
  radius: zRadius.default(25),
  email: z.boolean().default(true),
  frequency: z.enum(['instant', 'hourly', 'daily', 'weekly']).default('instant'),
});
const candAlertOut = (a, names = new Map()) => {
  const x = { ...a, job_category_name: names.get(a.job_category) };
  return {
    id: a.id, careCategory: a.care_category, jobCategory: a.job_category, zip: a.zip, place: a.place, radius: a.radius,
    email: a.email, active: a.active, frequency: a.frequency, label: candidateAlertLabel(x), link: candidateAlertLink(a), lastSentAt: a.last_sent_at, createdAt: a.created_at,
  };
};
r.get('/employer/candidate-alerts', requireRole('employer'), async (req, res) => {
  const rows = await db.employer.many('SELECT * FROM candidate_alerts WHERE user_id=$1 ORDER BY created_at DESC', [req.user.id]);
  const names = await categoryNames();
  res.json({ results: rows.map(a => candAlertOut(a, names)), max: MAX_ALERTS });
});
r.post('/employer/candidate-alerts', requireRole('employer'), async (req, res) => {
  const b = parse(candAlertIn, req.body);
  const cat = await checkJobCategory(b.jobCategory);
  const { n } = await db.employer.one('SELECT count(*)::int AS n FROM candidate_alerts WHERE user_id=$1', [req.user.id]);
  if (n >= MAX_ALERTS) throw conflict(`You can keep up to ${MAX_ALERTS} candidate alerts. Delete one to add another.`);
  const p = await place(b.zip);
  const a = await db.employer.one(
    `INSERT INTO candidate_alerts (user_id, care_category, job_category, zip, place, lat, lng, radius, email, frequency)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [req.user.id, b.careCategory || null, cat?.slug || null, b.zip, p.place, p.lat, p.lng, b.radius, b.email, b.frequency]);
  res.status(201).json({ alert: candAlertOut(a, await categoryNames()) });
});
r.patch('/employer/candidate-alerts/:id', requireRole('employer'), async (req, res) => {
  const b = parse(z.object({ active: z.boolean().optional(), email: z.boolean().optional(), frequency: z.enum(['instant', 'hourly', 'daily', 'weekly']).optional() }), req.body);
  const a = await db.employer.one(
    `UPDATE candidate_alerts SET active=coalesce($3, active), email=coalesce($4, email), frequency=coalesce($5, frequency),
            last_checked_at = CASE WHEN $3 IS TRUE AND NOT active THEN now() ELSE last_checked_at END
      WHERE id=$1 AND user_id=$2 RETURNING *`, [idOf(req), req.user.id, b.active ?? null, b.email ?? null, b.frequency ?? null]);
  if (!a) throw notFound('Alert not found.');
  res.json({ alert: candAlertOut(a, await categoryNames()) });
});
r.delete('/employer/candidate-alerts/:id', requireRole('employer'), async (req, res) => {
  const { rowCount } = await db.employer.query('DELETE FROM candidate_alerts WHERE id=$1 AND user_id=$2', [idOf(req), req.user.id]);
  if (!rowCount) throw notFound('Alert not found.');
  res.json({ ok: true });
});

// ---------- "Stop these emails" link in alert emails (no login: the random key is the permission) ----------
r.post('/alerts/stop', async (req, res) => {
  const b = parse(z.object({ kind: z.enum(['job', 'candidate']), token: z.string().regex(/^[0-9a-f]{32}$/, 'This link is not valid.') }), req.body);
  const [dbx, table] = b.kind === 'job' ? [db.jobseeker, 'job_alerts'] : [db.employer, 'candidate_alerts'];
  const a = await dbx.one(`UPDATE ${table} SET email=false WHERE stop_token=$1 RETURNING *`, [b.token]);
  if (!a) throw notFound('This link is not valid any more. The alert may have been deleted.');
  const names = await categoryNames();
  res.json({ ok: true, label: b.kind === 'job' ? jobAlertOut(a, names).label : candAlertOut(a, names).label, place: a.place });
});

// ---------- Reminders (each member's own project) ----------
const reminderIn = z.object({
  title: zText(120).refine(s => s.trim().length > 0, 'Write what to remind you about.'),
  note: zText(500).nullable().optional(),
  remindAt: z.string().datetime({ offset: true }),
  link: z.string().max(300).regex(/^\/[a-z0-9_\-/#?=&.%]*$/i).nullable().optional(),
  email: z.boolean().default(true),
});
const reminderOut = x => ({ id: x.id, title: x.title, note: x.note, remindAt: x.remind_at, link: x.link, email: x.email, sentAt: x.sent_at, createdAt: x.created_at });
const member = requireRole('caregiver', 'employer');

r.get('/reminders', member, async (req, res) => {
  const rows = await userDb(req.user.role).many(
    `SELECT * FROM reminders WHERE user_id=$1 AND (sent_at IS NULL OR sent_at > now() - interval '30 days')
      ORDER BY sent_at IS NOT NULL, remind_at LIMIT 200`, [req.user.id]);
  res.json({ results: rows.map(reminderOut), max: MAX_REMINDERS });
});
r.post('/reminders', member, async (req, res) => {
  const b = parse(reminderIn, req.body);
  const at = new Date(b.remindAt);
  if (at.getTime() < Date.now() - 60_000) throw badRequest('Choose a time in the future.', { remindAt: 'Choose a time in the future.' });
  if (at.getTime() > Date.now() + 366 * 86400_000) throw badRequest('Choose a time within the next year.', { remindAt: 'Choose a time within the next year.' });
  const u = userDb(req.user.role);
  const { n } = await u.one('SELECT count(*)::int AS n FROM reminders WHERE user_id=$1 AND sent_at IS NULL', [req.user.id]);
  if (n >= MAX_REMINDERS) throw conflict(`You can keep up to ${MAX_REMINDERS} upcoming reminders.`);
  const x = await u.one('INSERT INTO reminders (user_id, title, note, remind_at, link, email) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [req.user.id, b.title.trim(), b.note?.trim() || null, at.toISOString(), b.link || null, b.email]);
  res.status(201).json({ reminder: reminderOut(x) });
});
r.delete('/reminders/:id', member, async (req, res) => {
  const { rowCount } = await userDb(req.user.role).query('DELETE FROM reminders WHERE id=$1 AND user_id=$2', [idOf(req), req.user.id]);
  if (!rowCount) throw notFound('Reminder not found.');
  res.json({ ok: true });
});

export default r;
