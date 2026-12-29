import { config } from '../config.js';
import { Router } from 'express';
import { recordGhostEvent } from '../services/ghost.js';
import { z } from 'zod';
import { db } from '../db.js';
import { parse, notFound, badRequest, conflict, tooMany, zText, zReqText, zZip, zEmail, zPhone } from '../lib/http.js';
import { requireRole, requireVerified, isVerified } from '../middleware/auth.js';
import { createLocation } from '../services/geo.js';
import { caregiverCard, jobCard, displayName } from '../services/present.js';
import { upload, saveUpload, fileOut } from './files.js';
import { audit } from '../services/audit.js';
import { background } from '../lib/background.js';
import { checkSignInLocations } from '../services/locationFlags.js';
import { applied as referralApplied } from '../services/referrals.js';
import { notifySafe } from '../services/notify.js';
import { currentPlan, invitationQuota } from '../services/plans.js';
import { getSetting } from '../services/settings.js';
import { createApplication } from './applications.js';
import { getJobRow, OPEN_JOB, JOB_FROM, caregiverRowsByIds, memberNames } from '../services/jobs.js';
import { zCareTypes, zJobCategories, checkJobCategories } from '../services/jobTypes.js';

const r = Router();
const employerOnly = requireRole('employer');
const caregiverOnly = requireRole('caregiver');
const em = db.employer, js = db.jobseeker; // employer data / caregiver data
const logo = id => (id ? `/api/files/employer/${id}` : null);
/** A visible, active caregiver in the Job Seeker project. */
// A ghost job seeker counts only for an employer chosen for it (services/ghost.js).
const visibleCaregiver = (id, viewerId = null) => js.one(
  `SELECT u.id, u.first_name, u.last_name, u.is_ghost FROM users u JOIN caregiver_profiles p ON p.user_id=u.id WHERE u.id=$1 AND u.status='active' AND p.is_visible
      AND (u.is_ghost IS NOT TRUE OR EXISTS (SELECT 1 FROM ghost_viewers gv WHERE gv.ghost_id=u.id AND gv.viewer_id=$2 AND gv.hidden_at IS NULL))`, [id, viewerId]).catch(() => null);

// ---------- Employer profile ----------
async function profileOut(userId) {
  const p = await em.one('SELECT p.*, l.zip, l.city, l.state, l.precision AS location_precision, l.lat AS location_lat, l.lng AS location_lng FROM employer_profiles p LEFT JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1', [userId]);
  const docs = await em.many("SELECT * FROM files WHERE owner_id=$1 AND kind='verification' ORDER BY created_at DESC", [userId]);
  return {
    orgName: p.org_name, contactPerson: p.contact_person, logoUrl: logo(p.logo_file_id),
    description: p.description, phone: p.phone, email: p.email, website: p.website, orgType: p.org_type,
    careCategories: p.care_categories || [], jobCategories: p.job_categories || [],
    streetAddress: p.street_address, hiringHours: p.hiring_hours,
    share: { phone: p.show_phone, email: p.show_email, address: p.show_address },
    // The exact point is shown only to its owner (this is their own profile), so they can move it.
    location: p.zip ? { zip: p.zip, city: p.city, state: p.state, precision: p.location_precision,
      point: p.location_precision === 'zip' ? null : { lat: p.location_lat, lng: p.location_lng } } : null,
    verificationStatus: p.verification_status, verificationDocuments: docs.map(f => fileOut(f, 'employer')),
  };
}

r.get('/employer/profile', employerOnly, async (req, res) => res.json({ profile: await profileOut(req.user.id) }));

const profileSchema = z.object({
  orgName: zText(120).nullable().optional(),
  contactPerson: zReqText(120, 'Enter a contact person.').optional(),
  description: zText(3000).nullable().optional(),
  phone: zPhone.nullable().optional(),
  email: zEmail.nullable().optional(),
  website: z.string().trim().max(200).url('Enter a full web address, like https://example.com.').refine(u => /^https?:\/\//.test(u), 'Use an http or https address.').nullable().optional().or(z.literal('').transform(() => null)),
  orgType: z.enum(['family', 'agency', 'facility', 'business', 'other']).optional(),
  careCategories: zCareTypes.optional(),
  jobCategories: zJobCategories.optional(),
  zip: zZip.optional(),
  // The exact spot the employer placed on the map (their restaurant or home). Private: used for distances only.
  manualLocation: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable().optional(),
  streetAddress: zText(200).nullable().optional().transform(v => (v === '' ? null : v)),
  hiringHours: zText(200).nullable().optional().transform(v => (v === '' ? null : v)),
  share: z.object({ phone: z.boolean().optional(), email: z.boolean().optional(), address: z.boolean().optional() }).optional(),
});

r.put('/employer/profile', employerOnly, async (req, res) => {
  const b = parse(profileSchema, req.body);
  if (b.jobCategories) b.jobCategories = await checkJobCategories(b.jobCategories);
  let moved = false;
  await em.tx(async c => {
    // Same ZIP and no manualLocation sent (left out, not null): keep the current location and its pin.
    const cur = b.zip ? (await c.query('SELECT l.zip FROM employer_profiles p JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1', [req.user.id])).rows[0] : null;
    const keep = b.manualLocation === undefined && cur?.zip === b.zip;
    const loc = b.zip && !keep ? await createLocation(c, b.manualLocation ? { zip: b.zip, ...b.manualLocation, precision: 'manual' } : { zip: b.zip }) : undefined;
    const set = [], vals = [req.user.id];
    const col = (n, v) => { if (v !== undefined) { vals.push(v); set.push(`${n}=$${vals.length}`); } };
    moved = !!b.zip && cur?.zip !== b.zip;
    col('org_name', b.orgName); col('contact_person', b.contactPerson); col('description', b.description);
    col('phone', b.phone); col('email', b.email); col('website', b.website); col('org_type', b.orgType);
    col('care_categories', b.careCategories); col('job_categories', b.jobCategories); col('location_id', loc);
    col('street_address', b.streetAddress); col('hiring_hours', b.hiringHours);
    col('show_phone', b.share?.phone); col('show_email', b.share?.email); col('show_address', b.share?.address);
    set.push('updated_at=now()');
    await c.query(`UPDATE employer_profiles SET ${set.join(', ')} WHERE user_id=$1`, vals);
  });
  await audit(req, 'employer.profile_updated', 'account', req.user.id);
  if (moved) background(() => checkSignInLocations(req.user.id), 'sign-in location check');
  res.json({ profile: await profileOut(req.user.id) });
});

r.post('/employer/profile/logo', employerOnly, upload.single('file'), async (req, res) => {
  const f = await saveUpload(req, 'photo');
  await em.query('UPDATE employer_profiles SET logo_file_id=$2, updated_at=now() WHERE user_id=$1', [req.user.id, f.id]);
  res.status(201).json({ logoUrl: logo(f.id) });
});

r.post('/employer/verification-documents', employerOnly, upload.single('file'), async (req, res) => {
  const f = await saveUpload(req, 'verification');
  await em.query("UPDATE employer_profiles SET verification_status='pending', updated_at=now() WHERE user_id=$1 AND verification_status IN ('unverified','rejected')", [req.user.id]);
  res.status(201).json({ document: fileOut(f, 'employer'), profile: await profileOut(req.user.id) });
});

/** Public employer page: name, type, description, location and open jobs. No contact details. */
r.get('/employers/:id', async (req, res) => {
  const p = await em.one(
    `SELECT u.id, u.first_name, u.last_name, p.org_name, p.org_type, p.description, p.website, p.logo_file_id, p.verification_status, l.city, l.state
       FROM users u JOIN employer_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id
      WHERE u.id=$1 AND u.status='active' AND NOT u.is_ghost`, [req.params.id]).catch(() => null);
  if (!p) throw notFound('Employer not found.');
  const jobs = await em.many(`SELECT j.*, l.city, l.state, l.zip, l.public_lat, l.public_lng, eu.first_name AS emp_first, eu.last_name AS emp_last, ep.org_name, ep.org_type, ep.logo_file_id, ep.verification_status ${JOB_FROM} WHERE j.employer_id=$1 AND ${OPEN_JOB} ORDER BY j.published_at DESC`, [p.id]);
  res.json({
    employer: {
      id: p.id, name: p.org_name || displayName(p.first_name, p.last_name), type: p.org_type, description: p.description,
      website: p.website, logoUrl: logo(p.logo_file_id), verified: p.verification_status === 'verified',
      location: p.city ? { city: p.city, state: p.state } : null,
      jobs: jobs.map(j => jobCard(j)),
    },
  });
});

/** Jobs at SkiledJob: open jobs of the company's own employer account (Admin → Settings), for the company page. */
r.get('/company/jobs', async (_req, res) => {
  const id = (await getSetting('company_jobs'))?.employer_id;
  if (!id) return res.json({ jobs: [] });
  const jobs = await em.many(`SELECT j.*, l.city, l.state, l.zip, l.public_lat, l.public_lng, eu.first_name AS emp_first, eu.last_name AS emp_last, ep.org_name, ep.org_type, ep.logo_file_id, ep.verification_status ${JOB_FROM} WHERE j.employer_id=$1 AND eu.status='active' AND ${OPEN_JOB} ORDER BY j.published_at DESC LIMIT 50`, [id]).catch(() => []);
  res.set('Cache-Control', 'public, max-age=60').json({ jobs: jobs.map(j => jobCard(j)) });
});

r.get('/employer/subscription', employerOnly, async (req, res) => {
  res.json({ ...(await currentPlan(req.user.id)), invitations: await invitationQuota(req.user.id), pricing: await getSetting('pricing') });
});

// ---------- Saved caregivers ----------
r.get('/employer/saved-caregivers', employerOnly, async (req, res) => {
  // The saved list is in the Employer project; the caregiver cards come from the Job Seeker project.
  const saved = await em.many('SELECT caregiver_id, created_at FROM saved_caregivers WHERE employer_id=$1 ORDER BY created_at DESC', [req.user.id]);
  const cgs = await caregiverRowsByIds(saved.map(s => s.caregiver_id));
  res.json({ results: saved.filter(s => cgs.has(s.caregiver_id)).map(s => ({ ...caregiverCard(cgs.get(s.caregiver_id)), savedAt: s.created_at })) });
});
r.put('/employer/saved-caregivers/:id', employerOnly, async (req, res) => {
  const c = await visibleCaregiver(req.params.id, req.user.id);
  if (!c) throw notFound('Caregiver not found.');
  await em.query('INSERT INTO saved_caregivers (employer_id, caregiver_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.user.id, c.id]);
  res.json({ saved: true });
});
r.delete('/employer/saved-caregivers/:id', employerOnly, async (req, res) => {
  await em.query('DELETE FROM saved_caregivers WHERE employer_id=$1 AND caregiver_id=$2', [req.user.id, req.params.id]).catch(() => {});
  res.json({ saved: false });
});

// ---------- Invitations ----------
function inviteOut(x, viewer, names) {
  const n = names.get(viewer === 'employer' ? x.caregiver_id : x.employer_id) || {};
  return {
    id: x.id, status: x.status, message: x.message, createdAt: x.created_at, viewedAt: x.viewed_at,
    respondedAt: x.responded_at, expiresAt: x.expires_at,
    job: { id: x.job_id, title: x.job_title },
    ...(viewer === 'employer'
      ? { caregiver: { id: x.caregiver_id, name: n.first ? displayName(n.first, n.last) : 'Former member' } }
      : { employer: { id: x.employer_id, name: n.orgName || (n.first ? displayName(n.first, n.last) : 'Former member') } }),
  };
}

r.get('/employer/invitations/quota', employerOnly, async (req, res) => res.json(await invitationQuota(req.user.id)));

r.post('/employer/invitations', employerOnly, requireVerified, async (req, res) => {
  const b = parse(z.object({
    caregiverId: z.uuid('Choose a caregiver.'),
    jobId: z.uuid('Choose one of your jobs.'),
    message: zText(1000).optional(),
  }), req.body);
  const job = await getJobRow(b.jobId);
  if (!job || job.employer_id !== req.user.id) throw notFound('Job not found.');
  if (job.status !== 'published') throw badRequest('Publish this job before inviting caregivers to it.');
  const cg = await visibleCaregiver(b.caregiverId, req.user.id);
  if (!cg) throw notFound('Caregiver not found.');
  if (await em.one('SELECT 1 FROM blocks WHERE blocker_id=$1 AND blocked_id=$2', [cg.id, req.user.id])) throw badRequest("You can't invite this caregiver.");

  const limits = await getSetting('invitation_limits');
  const inv = await em.tx(async c => {
    // Serialise this employer's invitations so two requests at once can't both squeeze under the limit.
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['invite:' + req.user.id]);
    const quota = await invitationQuota(req.user.id, c);
    if (quota.remaining <= 0) {
      throw tooMany(`You've used all ${quota.limit} invitations for this ${quota.windowDays}-day period${quota.plan === 'free' ? '. Upgrade to send more' : ''}.`);
    }
    if ((await c.query("SELECT 1 FROM applications WHERE job_id=$1 AND caregiver_id=$2 AND status<>'withdrawn'", [job.id, cg.id])).rowCount) throw conflict('This caregiver has already applied to this job.');
    if ((await c.query("SELECT 1 FROM invitations WHERE job_id=$1 AND caregiver_id=$2 AND status IN ('sent','viewed')", [job.id, cg.id])).rowCount) throw conflict("You've already invited this caregiver to this job.");
    // Don't re-invite someone who declined this job in the last 30 days.
    if ((await c.query("SELECT 1 FROM invitations WHERE job_id=$1 AND caregiver_id=$2 AND status='declined' AND responded_at > now() - interval '30 days'", [job.id, cg.id])).rowCount) throw conflict('This caregiver recently declined an invitation to this job.');
    return (await c.query(
      `INSERT INTO invitations (employer_id, caregiver_id, job_id, message, expires_at)
       VALUES ($1,$2,$3,$4, now() + make_interval(days => $5)) RETURNING *`,
      [req.user.id, cg.id, job.id, b.message || null, limits.expires_after_days],
    )).rows[0];
  });
  await audit(req, 'invitation.create', 'invitation', inv.id, { caregiverId: cg.id, jobId: job.id });
  if (cg.is_ghost) await recordGhostEvent({ ghostId: cg.id, accountId: req.user.id, kind: 'employer_invited', jobId: job.id, detail: { invitationId: inv.id } });
  await notifySafe('caregiver', cg.id, { tpl: 'invitation.new', vars: { jobTitle: job.title, message: b.message ? b.message.slice(0, 200) : '' }, link: '/dashboard#invitations' });
  res.status(201).json({ invitation: { id: inv.id, status: inv.status, expiresAt: inv.expires_at }, quota: await invitationQuota(req.user.id) });
});

r.get('/employer/invitations', employerOnly, async (req, res) => {
  const rows = await em.many(
    `SELECT i.*, j.title AS job_title FROM invitations i JOIN jobs j ON j.id=i.job_id
      WHERE i.employer_id=$1 ORDER BY i.created_at DESC`, [req.user.id]);
  const names = await memberNames(rows.map(x => x.caregiver_id));
  res.json({ results: rows.map(x => inviteOut(x, 'employer', names)), quota: await invitationQuota(req.user.id) });
});

r.get('/caregiver/invitations', caregiverOnly, async (req, res) => {
  const rows = await em.many(
    `SELECT i.*, j.title AS job_title FROM invitations i JOIN jobs j ON j.id=i.job_id
      WHERE i.caregiver_id=$1 AND NOT EXISTS (SELECT 1 FROM ghost_hidden gh WHERE gh.viewer_id=$1 AND gh.ghost_id=i.employer_id)
      ORDER BY i.created_at DESC`, [req.user.id]);
  const names = await memberNames(rows.map(x => x.employer_id));
  // Seeing the list counts as viewing new invitations.
  const fresh = rows.filter(x => x.status === 'sent');
  if (fresh.length) {
    await em.query("UPDATE invitations SET status='viewed', viewed_at=now() WHERE id = ANY($1) AND status='sent'", [fresh.map(x => x.id)]);
    fresh.forEach(x => { x.status = 'viewed'; x.viewed_at = new Date(); });
  }
  res.json({ results: rows.map(x => inviteOut(x, 'caregiver', names)) });
});

r.post('/caregiver/invitations/:id/respond', caregiverOnly, async (req, res) => {
  const b = parse(z.object({ action: z.enum(['accept', 'decline']), coverNote: zText(3000).optional() }), req.body);
  const inv = await em.one('SELECT i.*, j.title FROM invitations i JOIN jobs j ON j.id=i.job_id WHERE i.id=$1 AND i.caregiver_id=$2', [req.params.id, req.user.id]).catch(() => null);
  if (!inv) throw notFound('Invitation not found.');
  if (!['sent', 'viewed'].includes(inv.status)) throw badRequest(`This invitation is ${inv.status}.`);
  if (new Date(inv.expires_at) < new Date()) {
    await em.query("UPDATE invitations SET status='expired' WHERE id=$1", [inv.id]);
    throw badRequest('This invitation has expired.');
  }
  if (b.action === 'accept' && !isVerified(req.user)) throw badRequest(config.phoneCodes ? 'Verify your email and phone number before applying.' : 'Verify your email before applying.');
  let applicationId = null;
  await em.tx(async c => {
    if (b.action === 'accept') {
      const job = await getJobRow(inv.job_id);
      if (!job || job.status !== 'published') throw badRequest('This job is no longer accepting applications.');
      applicationId = (await createApplication(c, { job, caregiverId: req.user.id, coverNote: b.coverNote, actorId: req.user.id, source: 'invitation' })).id;
    }
    await c.query('UPDATE invitations SET status=$2, responded_at=now() WHERE id=$1', [inv.id, b.action === 'accept' ? 'accepted' : 'declined']);
  });
  await audit(req, `invitation.${b.action}`, 'invitation', inv.id);
  if (applicationId) await referralApplied(req.user.id).catch(e => console.error('referral progress not recorded', e.message));
  await notifySafe('employer', inv.employer_id, {
    tpl: b.action === 'accept' ? 'invitation.accepted' : 'invitation.declined',
    vars: { candidateName: displayName(req.user.first_name, req.user.last_name), jobTitle: inv.title },
    link: b.action === 'accept' ? `/dashboard#applications?job=${inv.job_id}` : '/dashboard#invitations',
  });
  res.json({ ok: true, applicationId });
});

export default r;
