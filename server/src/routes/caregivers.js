import { Router } from 'express';
import { seekerGhostView } from '../services/ghost.js';
import { z } from 'zod';
import { db } from '../db.js';
import {
  parse, notFound, zText, zZip, zDate, zTags, zAvailability, zResumeUrl, zReferences, paging,
  CARE_CATEGORIES, EMPLOYMENT_TYPES,
} from '../lib/http.js';
import { requireRole, membersOnly } from '../middleware/auth.js';
import { createLocation } from '../services/geo.js';
import { requireOwnOrigin, localQuery, localRadius } from '../services/searchRules.js';
import { caregiverCard, CAREGIVER_CARD_SQL, attachRatings } from '../services/present.js';
import { searchCaregivers } from '../services/jobs.js';
import { upload, saveUpload, fileOut } from './files.js';
import { audit } from '../services/audit.js';
import { background } from '../lib/background.js';
import { checkSignInLocations } from '../services/locationFlags.js';
import { profileSaved } from '../services/referrals.js';
import { zJobCategories, checkJobCategories } from '../services/jobTypes.js';
import { getFile } from '../services/storage.js';
import { pdfText, readResume } from '../services/resumeRead.js';
import { rateLimit } from 'express-rate-limit';

const r = Router();
const js = db.jobseeker, em = db.employer; // caregiver data / employer-side data
const caregiverOnly = requireRole('caregiver');

// ---------- Own profile ----------
async function ownProfile(userId) {
  const p = await js.one(
    `SELECT p.*, l.zip, l.city, l.state, l.precision AS location_precision, l.lat AS location_lat, l.lng AS location_lng
       FROM caregiver_profiles p LEFT JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1`,
    [userId],
  );
  const [employment, references, files] = await Promise.all([
    js.many('SELECT id, employer_name, role, start_date, end_date, description FROM caregiver_employment WHERE caregiver_id=$1 ORDER BY start_date DESC NULLS LAST', [userId]),
    js.many('SELECT id, name, relationship, phone, email FROM caregiver_references WHERE caregiver_id=$1 ORDER BY id', [userId]),
    js.many("SELECT * FROM files WHERE owner_id=$1 AND kind IN ('resume','document') ORDER BY created_at DESC", [userId]),
  ]);
  return {
    photoUrl: p.photo_file_id ? `/api/files/jobseeker/${p.photo_file_id}` : null,
    headline: p.headline, intro: p.intro,
    experienceYears: p.experience_years, experienceText: p.experience_text,
    careCategories: p.care_categories, jobCategories: p.job_categories || [], skills: p.skills, certifications: p.certifications,
    education: p.education, languages: p.languages,
    availability: p.availability, availableFrom: p.available_from, hoursPerWeek: p.hours_per_week,
    shareAvailability: p.share_availability,
    resumeUrl: p.resume_url, resumePublic: p.resume_public,
    employmentTypes: p.employment_types, rateMin: p.rate_min, rateMax: p.rate_max,
    hasTransportation: p.has_transportation, maxTravelMiles: p.max_travel_miles,
    isVisible: p.is_visible,
    // The exact point is shown only to its owner (this is their own profile), so they can move it.
    location: p.zip ? { zip: p.zip, city: p.city, state: p.state, usesDeviceLocation: p.location_precision === 'device', precision: p.location_precision,
      point: p.location_precision === 'zip' ? null : { lat: p.location_lat, lng: p.location_lng } } : null,
    employment: employment.map(e => ({ id: e.id, employerName: e.employer_name, role: e.role, startDate: e.start_date, endDate: e.end_date, description: e.description })),
    references: references.map(x => ({ id: x.id, name: x.name, relationship: x.relationship, phone: x.phone, email: x.email })),
    documents: files.map(f => fileOut(f, 'jobseeker')),
    updatedAt: p.updated_at,
  };
}

r.get('/caregiver/profile', caregiverOnly, async (req, res) => res.json({ profile: await ownProfile(req.user.id) }));

const profileSchema = z.object({
  headline: zText(120).nullable().optional(),
  intro: zText(2000).nullable().optional(),
  experienceYears: z.number().min(0, 'Enter 0 or more.').max(70).optional(),
  experienceText: zText(4000).nullable().optional(),
  careCategories: z.array(z.enum(CARE_CATEGORIES)).max(CARE_CATEGORIES.length).optional(),
  jobCategories: zJobCategories.optional(),
  skills: zTags(40).optional(),
  certifications: zTags(20).optional(),
  education: zText(1000).nullable().optional(),
  languages: zTags(10).optional(),
  availability: zAvailability.optional(),
  resumeUrl: zResumeUrl.optional(),
  resumePublic: z.boolean().optional(),
  availableFrom: zDate.nullable().optional(),
  hoursPerWeek: z.number().int().min(1).max(80).nullable().optional(),
  shareAvailability: z.boolean().optional(),
  employmentTypes: z.array(z.enum(EMPLOYMENT_TYPES)).max(5).optional(),
  rateMin: z.number().min(0).max(1000).nullable().optional(),
  rateMax: z.number().min(0).max(1000).nullable().optional(),
  hasTransportation: z.boolean().optional(),
  maxTravelMiles: z.number().int().min(1).max(200).optional(),
  isVisible: z.boolean().optional(),
  zip: zZip.optional(),
  // A device location the caregiver chose to share for distance matching. Never shown to anyone.
  deviceLocation: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable().optional(),
  // A point the caregiver placed on the map themselves (more exact than the ZIP centre). Never shown to anyone.
  manualLocation: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable().optional(),
  employment: z.array(z.object({
    employerName: zText(120).min(1, 'Enter the employer or family name.'),
    role: zText(120).min(1, 'Enter your role.'),
    startDate: zDate.nullable().optional(), endDate: zDate.nullable().optional(),
    description: zText(1000).nullable().optional(),
  })).max(20).optional(),
  references: zReferences.optional(),
}).refine(b => b.rateMin == null || b.rateMax == null || b.rateMax >= b.rateMin, { message: 'The maximum rate must be at least the minimum.', path: ['rateMax'] });

r.put('/caregiver/profile', caregiverOnly, async (req, res) => {
  const b = parse(profileSchema, req.body);
  const set = [], vals = [req.user.id];
  const col = (name, v) => { if (v !== undefined) { vals.push(v); set.push(`${name}=$${vals.length}`); } };
  col('headline', b.headline); col('intro', b.intro);
  col('experience_years', b.experienceYears); col('experience_text', b.experienceText);
  col('care_categories', b.careCategories); col('job_categories', b.jobCategories === undefined ? undefined : await checkJobCategories(b.jobCategories));
  col('skills', b.skills); col('certifications', b.certifications);
  col('education', b.education); col('languages', b.languages);
  col('availability', b.availability === undefined ? undefined : JSON.stringify(b.availability));
  col('available_from', b.availableFrom); col('hours_per_week', b.hoursPerWeek); col('share_availability', b.shareAvailability);
  col('resume_url', b.resumeUrl); col('resume_public', b.resumePublic);
  col('employment_types', b.employmentTypes); col('rate_min', b.rateMin); col('rate_max', b.rateMax);
  col('has_transportation', b.hasTransportation); col('max_travel_miles', b.maxTravelMiles); col('is_visible', b.isVisible);

  let moved = false;
  await js.tx(async c => {
    if (b.zip) {
      // Same ZIP and no new point (manualLocation/deviceLocation left out, not null): keep the current location,
      // so a form that only knows the ZIP never wipes a pin the caregiver placed.
      const cur = await c.query('SELECT l.zip FROM caregiver_profiles p JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1', [req.user.id]);
      const keep = b.manualLocation === undefined && b.deviceLocation === undefined && cur.rows[0]?.zip === b.zip;
      if (!keep) {
        const locId = await createLocation(c, b.manualLocation ? { zip: b.zip, ...b.manualLocation, precision: 'manual' } : { zip: b.zip, ...(b.deviceLocation || {}) });
        col('location_id', locId);
        moved = cur.rows[0]?.zip !== b.zip;
      }
    }
    set.push('updated_at=now()');
    await c.query(`UPDATE caregiver_profiles SET ${set.join(', ')} WHERE user_id=$1`, vals);
    if (b.employment) {
      await c.query('DELETE FROM caregiver_employment WHERE caregiver_id=$1', [req.user.id]);
      for (const e of b.employment) {
        await c.query('INSERT INTO caregiver_employment (caregiver_id, employer_name, role, start_date, end_date, description) VALUES ($1,$2,$3,$4,$5,$6)',
          [req.user.id, e.employerName, e.role, e.startDate || null, e.endDate || null, e.description || null]);
      }
    }
    if (b.references) {
      await c.query('DELETE FROM caregiver_references WHERE caregiver_id=$1', [req.user.id]);
      for (const x of b.references) {
        await c.query('INSERT INTO caregiver_references (caregiver_id, name, relationship, phone, email) VALUES ($1,$2,$3,$4,$5)',
          [req.user.id, x.name, x.relationship || null, x.phone || null, x.email || null]);
      }
    }
  });
  await audit(req, 'caregiver.profile_updated', 'account', req.user.id);
  // A new ZIP: compare it with recent sign-in places (an alert for Admin only; the member is not told).
  if (moved) background(() => checkSignInLocations(req.user.id), 'sign-in location check');
  await profileSaved(req.user.id).catch(e => console.error('referral progress not recorded', e.message));
  res.json({ profile: await ownProfile(req.user.id) });
});

r.post('/caregiver/profile/photo', caregiverOnly, upload.single('file'), async (req, res) => {
  const f = await saveUpload(req, 'photo');
  await js.query('UPDATE caregiver_profiles SET photo_file_id=$2, updated_at=now() WHERE user_id=$1', [req.user.id, f.id]);
  res.status(201).json({ photoUrl: `/api/files/jobseeker/${f.id}` });
});

r.post('/caregiver/documents', caregiverOnly, upload.single('file'), async (req, res) => {
  const kind = req.query.kind === 'resume' ? 'resume' : 'document';
  const f = await saveUpload(req, kind);
  res.status(201).json({ document: fileOut(f, 'jobseeker') });
});

// Read the caregiver's own resume PDF and return what it clearly says, for the profile form to offer. Nothing is saved:
// the person checks the suggestions and saves the profile themselves. Only their own resume files can be read.
const readLimit = rateLimit({ windowMs: 10 * 60_000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: req => req.user.id,
  handler: (_q, res) => res.status(429).json({ error: { message: 'Too many resumes read. Try again in a few minutes.' } }) });
r.post('/caregiver/documents/:id/read', caregiverOnly, readLimit, async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound();
  const f = await js.one("SELECT * FROM files WHERE id=$1 AND owner_id=$2 AND kind='resume'", [req.params.id, req.user.id]);
  if (!f) throw notFound();
  let text = '';
  try { text = await pdfText(await getFile('jobseeker', f.storage_key)); } catch { text = ''; }
  if (text.replace(/\s/g, '').length < 40) {
    return res.json({ found: {}, readable: false, message: 'We could not read text in this PDF (it may be a scanned picture). Fill in your profile by hand.' });
  }
  res.json({ found: readResume(text), readable: true });
});

// ---------- Search (employers and the public): Job Seeker project, by public (ZIP centre) points ----------
function sortCards(cards, sort) {
  const by = {
    distance: (a, b) => a.distanceMiles - b.distanceMiles,
    experience: (a, b) => b.experienceYears - a.experienceYears,
    rate: (a, b) => (a.rate.min ?? 1e9) - (b.rate.min ?? 1e9),
    // People with references first (most first), then nearest.
    references: (a, b) => b.referenceCount - a.referenceCount || a.distanceMiles - b.distanceMiles,
    match: (a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0) || a.distanceMiles - b.distanceMiles,
  }[sort];
  return by ? cards.sort(by) : cards;
}

// Candidate searches start from the member's own profile location only (services/searchRules.js).
r.get('/caregivers/nearby', membersOnly, async (req, res) => {
  const q = localQuery(req.query);
  const origin = await requireOwnOrigin(req.user);
  const radius = await localRadius(q);
  const { page, pageSize, offset } = paging(q);
  const rows = await searchCaregivers(q, { origin, radius, viewerId: req.user.role === 'employer' ? req.user.id : null });
  const cards = sortCards(rows.map(caregiverCard), q.sort || 'distance');
  res.json({ origin: { label: origin.label, lat: origin.lat, lng: origin.lng }, radius, total: cards.length, page, pageSize, results: cards.slice(offset, offset + pageSize) });
});

/** Map points: approximate (ZIP-centre) positions only. */
r.get('/caregivers/map', membersOnly, async (req, res) => {
  const q = localQuery(req.query);
  const origin = await requireOwnOrigin(req.user);
  const radius = await localRadius(q);
  const rows = await searchCaregivers(q, { origin, radius, limit: 500, viewerId: req.user.role === 'employer' ? req.user.id : null });
  res.json({
    origin: { label: origin.label, lat: origin.lat, lng: origin.lng }, radius,
    points: rows.map(x => { const c = caregiverCard(x); return { id: c.id, name: c.name, headline: c.headline, lat: c.mapPoint.lat, lng: c.mapPoint.lng, distanceMiles: c.distanceMiles, rate: c.rate }; }),
  });
});

// ---------- Profile (members only) ----------
r.get('/caregivers/:id', membersOnly, async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound('Caregiver not found.');
  const row = await js.one(
    `SELECT ${CAREGIVER_CARD_SQL}, p.intro, p.experience_text, p.education, p.is_visible, p.resume_url, p.resume_public,
            u.email, u.phone, u.show_email, u.show_phone, u.preferred_contact, u.best_time_to_contact,
            u.is_ghost, u.ghost_contact_email, u.ghost_contact_phone, u.ghost_show_contact
       FROM users u JOIN caregiver_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id
      WHERE u.id=$1 AND u.status='active'`,
    [req.params.id],
  );
  const viewer = req.user;
  const isSelf = viewer?.id === req.params.id;
  if (!row || (!row.is_visible && !isSelf)) throw notFound('Caregiver not found.');
  // A ghost job seeker: only for the employers chosen for it, and shown at its place near them.
  if (row.is_ghost) {
    const view = viewer?.role === 'employer' ? await seekerGhostView(row.id, viewer.id) : null;
    if (!view) throw notFound('Caregiver not found.');
    const at = view.location_id ? await js.one('SELECT city, state, zip, public_lat, public_lng FROM locations WHERE id=$1', [view.location_id]) : null;
    if (at) Object.assign(row, at);
  }
  await attachRatings(em, [row]);
  const profile = { ...caregiverCard(row), intro: row.intro, experienceText: row.experience_text, education: row.education };
  profile.employment = (await js.many('SELECT employer_name, role, start_date, end_date, description FROM caregiver_employment WHERE caregiver_id=$1 ORDER BY start_date DESC NULLS LAST', [row.id]))
    .map(e => ({ employerName: e.employer_name, role: e.role, startDate: e.start_date, endDate: e.end_date, description: e.description }));
  // Reviews of caregivers are written by employers: Employer project.
  profile.reviews = (await em.many(
    `SELECT rv.rating, rv.body, rv.created_at, u.first_name, u.last_name, ep.org_name FROM reviews rv
       JOIN users u ON u.id=rv.reviewer_id LEFT JOIN employer_profiles ep ON ep.user_id=u.id
      WHERE rv.subject_id=$1 ORDER BY rv.created_at DESC LIMIT 20`, [row.id]))
    .map(x => ({ rating: x.rating, body: x.body, createdAt: x.created_at, by: x.org_name || `${x.first_name} ${x.last_name[0]}.` }));

  // Contact details: only to signed-in employers, only the ones the caregiver chose to show, only if verified.
  if (viewer?.role === 'employer' || isSelf) {
    profile.contact = {
      email: row.is_ghost ? (row.ghost_show_contact ? row.ghost_contact_email : null) : row.show_email && row.email_verified_at ? row.email : null,
      phone: row.is_ghost ? (row.ghost_show_contact ? row.ghost_contact_phone : null) : row.show_phone && row.phone_verified_at ? row.phone : null,
      preferred: row.preferred_contact, bestTime: row.best_time_to_contact,
    };
  }
  // Resume: to employers the caregiver has applied to or been invited by, or to every signed-in employer when the
  // caregiver made it public. References and other documents: only the first group.
  profile.resumePublic = !!row.resume_public;
  if (viewer?.role === 'employer' || isSelf) {
    const related = isSelf || !!(await em.one(
      `SELECT 1 FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.caregiver_id=$1 AND j.employer_id=$2
       UNION SELECT 1 FROM invitations WHERE caregiver_id=$1 AND employer_id=$2 LIMIT 1`, [row.id, viewer.id]));
    if (related || row.resume_public) {
      profile.resumeUrl = row.resume_url;
      profile.resumeFiles = (await js.many("SELECT * FROM files WHERE owner_id=$1 AND kind='resume' ORDER BY created_at DESC", [row.id])).map(f => fileOut(f, 'jobseeker'));
    }
    if (related) {
      profile.references = await js.many('SELECT name, relationship, phone, email FROM caregiver_references WHERE caregiver_id=$1', [row.id]);
      profile.documents = (await js.many("SELECT * FROM files WHERE owner_id=$1 AND kind IN ('resume','document') ORDER BY created_at DESC", [row.id])).map(f => fileOut(f, 'jobseeker'));
    }
    if (viewer?.role === 'employer') {
      profile.saved = !!(await em.one('SELECT 1 FROM saved_caregivers WHERE employer_id=$1 AND caregiver_id=$2', [viewer.id, row.id]));
    }
  }
  res.json({ caregiver: profile });
});

export default r;
