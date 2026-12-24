// Applications and interviews: stored in the Employer project. Caregiver details come from the Job Seeker project.
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { parse, notFound, badRequest, conflict, zText } from '../lib/http.js';
import { requireRole, requireVerified } from '../middleware/auth.js';
import { notifySafe } from '../services/notify.js';
import { audit } from '../services/audit.js';
import { scoreMatch, getWeights } from '../services/matching.js';
import { caregiverForMatching, getJobRow, caregiverRowsByIds, memberNames } from '../services/jobs.js';
import { jobCard, caregiverCard, displayName } from '../services/present.js';

const r = Router();
const em = db.employer;
const caregiverOnly = requireRole('caregiver');
const employerOnly = requireRole('employer');

/** Change an application's status and record it in the history. Use inside an Employer-project transaction. */
export async function setApplicationStatus(c, app, to, userId, note = null) {
  await c.query('UPDATE applications SET status=$2, updated_at=now() WHERE id=$1', [app.id, to]);
  await c.query('INSERT INTO application_status_history (application_id, from_status, to_status, changed_by, note) VALUES ($1,$2,$3,$4,$5)',
    [app.id, app.status, to, userId, note]);
}

/**
 * Create an application (also used when a caregiver accepts an invitation). c: Employer-project transaction client.
 * The match score is computed here from the caregiver's own data (Job Seeker project).
 */
export async function createApplication(c, { job, caregiverId, coverNote, actorId }) {
  const prev = (await c.query('SELECT status FROM applications WHERE job_id=$1 AND caregiver_id=$2 ORDER BY created_at DESC', [job.id, caregiverId])).rows;
  if (prev.some(p => p.status !== 'withdrawn')) throw conflict("You've already applied to this job.");
  if (prev.length && !job.allow_reapply) throw conflict("You withdrew from this job, and this employer doesn't accept reapplications.");
  const cg = await caregiverForMatching(caregiverId);
  let score = null;
  if (cg?.lat != null) {
    const d = (await c.query('SELECT ST_Distance(l.public_geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography)/1609.344 AS d FROM locations l WHERE l.id=(SELECT location_id FROM jobs WHERE id=$3)', [cg.lng, cg.lat, job.id])).rows[0];
    score = scoreMatch(job, cg, { distanceMiles: d?.d, radius: Math.max(25, cg.max_travel_miles), weights: await getWeights('caregivers') }).score;
  }
  const app = (await c.query(
    'INSERT INTO applications (job_id, caregiver_id, cover_note, match_score) VALUES ($1,$2,$3,$4) RETURNING *',
    [job.id, caregiverId, coverNote || null, score],
  ).catch(e => { if (e.code === '23505') throw conflict("You've already applied to this job."); throw e; })).rows[0];
  await c.query("INSERT INTO application_status_history (application_id, to_status, changed_by) VALUES ($1,'submitted',$2)", [app.id, actorId]);
  return app;
}

// ---------------------------------------------------------------- Caregiver
r.post('/jobs/:id/apply', caregiverOnly, requireVerified, async (req, res) => {
  const { coverNote } = parse(z.object({ coverNote: zText(3000).optional() }), req.body);
  const job = await getJobRow(req.params.id).catch(() => null);
  const today = new Date().toISOString().slice(0, 10);
  if (!job || job.status !== 'published' || (job.deadline && job.deadline < today)) throw notFound('This job is no longer accepting applications.');
  if (job.application_type !== 'internal') throw badRequest("This is an external listing. Apply on the employer's own site with the Apply button.");
  const app = await em.tx(c => createApplication(c, { job, caregiverId: req.user.id, coverNote, actorId: req.user.id }));
  await audit(req, 'application.create', 'application', app.id, { jobId: job.id });
  await notifySafe('employer', job.employer_id, {
    type: 'application.new', title: `New application for ${job.title}`,
    body: `${displayName(req.user.first_name, req.user.last_name)} applied${app.match_score != null ? ` (${app.match_score}% match)` : ''}.`,
    link: `dashboard.html#applications?job=${job.id}`, email: true,
  });
  res.status(201).json({ application: { id: app.id, status: app.status, createdAt: app.created_at } });
});

r.get('/caregiver/applications', caregiverOnly, async (req, res) => {
  const rows = await em.many(
    `SELECT a.id AS app_id, a.status AS app_status, a.created_at AS applied_at, a.updated_at AS app_updated, a.cover_note,
            j.id, j.title, j.care_category, j.employment_type, j.pay_min, j.pay_max, j.pay_unit, j.schedule, j.schedule_note,
            j.start_date, j.show_start_date, j.status, j.deadline, j.positions, j.skills, j.certifications, j.experience_years,
            j.published_at, j.employer_id, l.city, l.state, l.zip, l.public_lat, l.public_lng,
            eu.first_name AS emp_first, eu.last_name AS emp_last, ep.org_name, ep.org_type, ep.logo_file_id, ep.verification_status
       FROM applications a JOIN jobs j ON j.id=a.job_id JOIN users eu ON eu.id=j.employer_id
       LEFT JOIN employer_profiles ep ON ep.user_id=j.employer_id LEFT JOIN locations l ON l.id=j.location_id
      WHERE a.caregiver_id=$1 ORDER BY a.created_at DESC`, [req.user.id]);
  const history = await em.many(
    `SELECT h.application_id, h.to_status, h.created_at FROM application_status_history h
       JOIN applications a ON a.id=h.application_id WHERE a.caregiver_id=$1 ORDER BY h.created_at`, [req.user.id]);
  res.json({
    results: rows.map(x => ({
      id: x.app_id, status: x.app_status, appliedAt: x.applied_at, updatedAt: x.app_updated, coverNote: x.cover_note,
      job: jobCard(x),
      history: history.filter(h => h.application_id === x.app_id).map(h => ({ status: h.to_status, at: h.created_at })),
    })),
  });
});

r.post('/caregiver/applications/:id/withdraw', caregiverOnly, async (req, res) => {
  const app = await em.one('SELECT a.*, j.employer_id, j.title FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=$1 AND a.caregiver_id=$2', [req.params.id, req.user.id]).catch(() => null);
  if (!app) throw notFound('Application not found.');
  if (['accepted', 'rejected', 'withdrawn'].includes(app.status)) throw badRequest(`This application is already ${app.status}.`);
  await em.tx(async c => {
    await setApplicationStatus(c, app, 'withdrawn', req.user.id);
    await c.query("UPDATE interviews SET status='cancelled', updated_at=now() WHERE application_id=$1 AND status IN ('requested','scheduled','reschedule_requested')", [app.id]);
  });
  await audit(req, 'application.withdraw', 'application', app.id);
  await notifySafe('employer', app.employer_id, { type: 'application.withdrawn', title: `An applicant withdrew from ${app.title}`, link: `dashboard.html#applications?job=${app.job_id}` });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- Employer (only applications for their own jobs)
r.get('/employer/applications', employerOnly, async (req, res) => {
  const params = [req.user.id];
  const where = ['j.employer_id=$1'];
  if (req.query.jobId) { params.push(req.query.jobId); where.push(`j.id=$${params.length}::uuid`); }
  if (req.query.status) { params.push(String(req.query.status).split(',')); where.push(`a.status::text = ANY($${params.length})`); }
  else where.push("a.status <> 'withdrawn'");
  const rows = await em.many(
    `SELECT a.id, a.status, a.created_at, a.match_score, a.cover_note, a.caregiver_id, j.id AS job_id, j.title AS job_title
       FROM applications a JOIN jobs j ON j.id=a.job_id WHERE ${where.join(' AND ')} ORDER BY a.created_at DESC`, params,
  ).catch(e => { if (e.code === '22P02') return []; throw e; });
  const cgs = await caregiverRowsByIds([...new Set(rows.map(x => x.caregiver_id))]);
  let results = rows.filter(x => cgs.has(x.caregiver_id)).map(x => ({
    id: x.id, status: x.status, appliedAt: x.created_at, matchScore: x.match_score, coverNote: x.cover_note,
    job: { id: x.job_id, title: x.job_title }, caregiver: caregiverCard(cgs.get(x.caregiver_id)),
  }));
  const sort = {
    oldest: (a, b) => new Date(a.appliedAt) - new Date(b.appliedAt),
    match: (a, b) => (b.matchScore ?? -1) - (a.matchScore ?? -1) || new Date(b.appliedAt) - new Date(a.appliedAt),
    experience: (a, b) => b.caregiver.experienceYears - a.caregiver.experienceYears,
  }[req.query.sort];
  if (sort) results = results.sort(sort);
  res.json({ results });
});

const employerApp = (id, employerId) => em.one(
  'SELECT a.*, j.title, j.employer_id FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=$1 AND j.employer_id=$2',
  [id, employerId]).catch(() => null);

r.get('/employer/applications/:id', employerOnly, async (req, res) => {
  const app = await employerApp(req.params.id, req.user.id);
  if (!app) throw notFound('Application not found.');
  // Opening a new application marks it as under review.
  if (app.status === 'submitted') {
    await em.tx(c => setApplicationStatus(c, app, 'under_review', req.user.id));
    await notifySafe('caregiver', app.caregiver_id, { type: 'application.status', title: `Your application for ${app.title} is being reviewed`, link: 'dashboard.html#applications' });
    app.status = 'under_review';
  }
  const history = await em.many('SELECT from_status, to_status, note, created_at FROM application_status_history WHERE application_id=$1 ORDER BY created_at', [app.id]);
  const interviews = await em.many('SELECT * FROM interviews WHERE application_id=$1 ORDER BY scheduled_at DESC', [app.id]);
  res.json({
    application: {
      id: app.id, status: app.status, appliedAt: app.created_at, matchScore: app.match_score, coverNote: app.cover_note,
      job: { id: app.job_id, title: app.title }, caregiverId: app.caregiver_id,
      history: history.map(h => ({ from: h.from_status, to: h.to_status, note: h.note, at: h.created_at })),
      interviews: interviews.map(i => interviewOut(i)),
    },
  });
});

const STATUS_LABEL = { under_review: 'is being reviewed', shortlisted: 'was shortlisted', accepted: 'was accepted', rejected: "wasn't selected" };

r.post('/employer/applications/:id/status', employerOnly, async (req, res) => {
  const b = parse(z.object({ status: z.enum(['under_review', 'shortlisted', 'accepted', 'rejected']), note: zText(500).optional() }), req.body);
  const app = await employerApp(req.params.id, req.user.id);
  if (!app) throw notFound('Application not found.');
  if (app.status === 'withdrawn') throw badRequest('This applicant withdrew their application.');
  if (app.status === b.status) return res.json({ application: { id: app.id, status: app.status } });
  if (app.status === 'accepted' && b.status !== 'rejected') throw badRequest('This applicant was already accepted.');
  await em.tx(async c => {
    await setApplicationStatus(c, app, b.status, req.user.id, b.note);
    if (b.status === 'rejected') await c.query("UPDATE interviews SET status='cancelled', updated_at=now() WHERE application_id=$1 AND status IN ('requested','scheduled','reschedule_requested')", [app.id]);
  });
  await audit(req, 'application.status', 'application', app.id, { from: app.status, to: b.status });
  await notifySafe('caregiver', app.caregiver_id, { type: 'application.status', title: `Your application for ${app.title} ${STATUS_LABEL[b.status]}`, link: 'dashboard.html#applications', email: ['accepted', 'rejected', 'shortlisted'].includes(b.status) });
  res.json({ application: { id: app.id, status: b.status } });
});

// ---------------------------------------------------------------- Interviews
export function interviewOut(i, names = new Map(), viewerRole = null) {
  const otherId = viewerRole === 'employer' ? i.caregiver_id : viewerRole === 'caregiver' ? i.employer_id : undefined;
  const n = otherId ? names.get(otherId) : null;
  return {
    id: i.id, applicationId: i.application_id, scheduledAt: i.scheduled_at, durationMinutes: i.duration_minutes,
    mode: i.mode, details: i.details, status: i.status, proposedAt: i.proposed_at,
    jobTitle: i.job_title, otherId, otherName: n ? (n.orgName || displayName(n.first, n.last)) : undefined,
  };
}

const interviewSchema = z.object({
  scheduledAt: z.iso.datetime({ offset: true, message: 'Choose a date and time.' }),
  durationMinutes: z.number().int().min(10).max(480).default(30),
  mode: z.enum(['in_person', 'phone', 'video']),
  details: zText(1000).optional(),
}).refine(b => new Date(b.scheduledAt) > new Date(), { message: 'Choose a time in the future.', path: ['scheduledAt'] });

r.post('/employer/applications/:id/interviews', employerOnly, requireVerified, async (req, res) => {
  const b = parse(interviewSchema, req.body);
  const app = await employerApp(req.params.id, req.user.id);
  if (!app) throw notFound('Application not found.');
  if (['withdrawn', 'rejected', 'accepted'].includes(app.status)) throw badRequest(`You can't interview an application that is ${app.status}.`);
  const iv = await em.tx(async c => {
    const i = (await c.query(
      'INSERT INTO interviews (application_id, employer_id, caregiver_id, scheduled_at, duration_minutes, mode, details) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [app.id, req.user.id, app.caregiver_id, b.scheduledAt, b.durationMinutes, b.mode, b.details || null],
    )).rows[0];
    await setApplicationStatus(c, app, 'interview_requested', req.user.id);
    return i;
  });
  await audit(req, 'interview.request', 'interview', iv.id);
  await notifySafe('caregiver', app.caregiver_id, { type: 'interview.request', title: `Interview request for ${app.title}`, body: `Proposed for ${new Date(b.scheduledAt).toUTCString()}. Accept or decline from your dashboard.`, link: 'dashboard.html#interviews', email: true });
  res.status(201).json({ interview: interviewOut(iv) });
});

r.get('/interviews', requireRole('caregiver', 'employer'), async (req, res) => {
  const mine = req.user.role === 'employer' ? 'employer_id' : 'caregiver_id';
  const rows = await em.many(
    `SELECT i.*, j.title AS job_title FROM interviews i JOIN applications a ON a.id=i.application_id JOIN jobs j ON j.id=a.job_id
      WHERE i.${mine}=$1 ORDER BY i.scheduled_at DESC`, [req.user.id]);
  const names = await memberNames(rows.map(i => (req.user.role === 'employer' ? i.caregiver_id : i.employer_id)));
  res.json({ results: rows.map(i => interviewOut(i, names, req.user.role)) });
});

async function myInterview(id, user) {
  const col = user.role === 'employer' ? 'employer_id' : 'caregiver_id';
  return em.one(
    `SELECT i.*, a.status AS app_status, a.id AS app_id, j.title FROM interviews i JOIN applications a ON a.id=i.application_id JOIN jobs j ON j.id=a.job_id
      WHERE i.id=$1 AND i.${col}=$2`, [id, user.id]).catch(() => null);
}

/** Caregiver: accept, decline, or suggest another time. */
r.post('/interviews/:id/respond', caregiverOnly, async (req, res) => {
  const b = parse(z.object({ action: z.enum(['accept', 'decline', 'propose']), proposedAt: z.iso.datetime({ offset: true }).optional() })
    .refine(x => x.action !== 'propose' || (x.proposedAt && new Date(x.proposedAt) > new Date()), { message: 'Choose a future time to suggest.', path: ['proposedAt'] }), req.body);
  const iv = await myInterview(req.params.id, req.user);
  if (!iv) throw notFound('Interview not found.');
  if (!['requested', 'reschedule_requested'].includes(iv.status) && !(iv.status === 'scheduled' && b.action !== 'accept')) throw badRequest(`This interview is ${iv.status}.`);
  const app = { id: iv.app_id, status: iv.app_status };
  await em.tx(async c => {
    if (b.action === 'accept') {
      await c.query("UPDATE interviews SET status='scheduled', proposed_at=NULL, updated_at=now() WHERE id=$1", [iv.id]);
      if (app.status !== 'interview_scheduled') await setApplicationStatus(c, app, 'interview_scheduled', req.user.id);
    } else if (b.action === 'decline') {
      await c.query("UPDATE interviews SET status='declined', updated_at=now() WHERE id=$1", [iv.id]);
    } else {
      await c.query("UPDATE interviews SET status='reschedule_requested', proposed_at=$2, updated_at=now() WHERE id=$1", [iv.id, b.proposedAt]);
    }
  });
  const title = { accept: 'confirmed', decline: 'declined', propose: 'asked for a new time for' }[b.action];
  await notifySafe('employer', iv.employer_id, { type: 'interview.response', title: `The caregiver ${title} the interview for ${iv.title}`, link: 'dashboard.html#interviews', email: true });
  await audit(req, `interview.${b.action}`, 'interview', iv.id);
  res.json({ interview: interviewOut(await em.one('SELECT * FROM interviews WHERE id=$1', [iv.id])) });
});

/** Employer: reschedule (the caregiver must accept again), accept the caregiver's proposed time, cancel, or mark completed. */
r.post('/interviews/:id/update', employerOnly, async (req, res) => {
  const b = parse(z.object({
    action: z.enum(['reschedule', 'accept_proposal', 'cancel', 'complete']),
    scheduledAt: z.iso.datetime({ offset: true }).optional(),
    details: zText(1000).optional(),
  }).refine(x => x.action !== 'reschedule' || (x.scheduledAt && new Date(x.scheduledAt) > new Date()), { message: 'Choose a future time.', path: ['scheduledAt'] }), req.body);
  const iv = await myInterview(req.params.id, req.user);
  if (!iv) throw notFound('Interview not found.');
  if (['cancelled', 'declined', 'completed'].includes(iv.status)) throw badRequest(`This interview is ${iv.status}.`);
  const app = { id: iv.app_id, status: iv.app_status };
  await em.tx(async c => {
    if (b.action === 'reschedule') await c.query("UPDATE interviews SET scheduled_at=$2, details=coalesce($3, details), status='requested', proposed_at=NULL, reminder_sent_at=NULL, updated_at=now() WHERE id=$1", [iv.id, b.scheduledAt, b.details ?? null]);
    else if (b.action === 'accept_proposal') {
      if (!iv.proposed_at) throw badRequest('There is no suggested time to accept.');
      await c.query("UPDATE interviews SET scheduled_at=proposed_at, proposed_at=NULL, status='scheduled', reminder_sent_at=NULL, updated_at=now() WHERE id=$1", [iv.id]);
      if (app.status !== 'interview_scheduled') await setApplicationStatus(c, app, 'interview_scheduled', req.user.id);
    } else if (b.action === 'cancel') await c.query("UPDATE interviews SET status='cancelled', updated_at=now() WHERE id=$1", [iv.id]);
    else await c.query("UPDATE interviews SET status='completed', updated_at=now() WHERE id=$1", [iv.id]);
  });
  const what = { reschedule: 'was moved to a new time', accept_proposal: 'is confirmed for your suggested time', cancel: 'was cancelled', complete: 'was marked as completed' }[b.action];
  await notifySafe('caregiver', iv.caregiver_id, { type: 'interview.update', title: `Your interview for ${iv.title} ${what}`, link: 'dashboard.html#interviews', email: b.action !== 'complete' });
  await audit(req, `interview.${b.action}`, 'interview', iv.id);
  res.json({ interview: interviewOut(await em.one('SELECT * FROM interviews WHERE id=$1', [iv.id])) });
});

export default r;
