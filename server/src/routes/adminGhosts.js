/**
 * Admin → Ghost accounts (Super Admins only; mounted after requireSuperAdmin in admin.js).
 * A ghost is an employer account run by Super Admins to find fraud. It cannot sign in and gets no email, and it and its
 * jobs are never shown in search, on the map, in lists, counts or on employer pages (services/ghost.js, OPEN_JOB).
 * Super Admins post its jobs (near the members they want to check), invite chosen members to them, read and answer
 * messages sent to it, and hide it from a member. What members do with it is listed here: indicators for a person to
 * review. A member who reports it is marked safe and no longer sees it.
 */
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { parse, notFound, badRequest, conflict, zText, zReqText, zEmail } from '../lib/http.js';
import { audit } from '../services/audit.js';
import { emailHash } from '../services/accounts.js';
import { createLocation, lookupZip, nearbyZip, zipMiles } from '../services/geo.js';
import { hashPassword, randomToken } from '../lib/crypto.js';
import { memberNames } from '../services/jobs.js';
import { notifySafe } from '../services/notify.js';
import { getSetting } from '../services/settings.js';
import { recordGhostEvent, hideGhostFrom } from '../services/ghost.js';
import { jobSchema, createEmployerJob } from './jobs.js';
import { createApplication } from './applications.js';
import { copyResume, dropResumeCopy } from '../services/easyApply.js';
import { upload } from './files.js';
import { fileTypeFromBuffer } from 'file-type';
import { putFile } from '../services/storage.js';
import { hideSeekerGhostFrom } from '../services/ghost.js';
import { getJobRow } from '../services/jobs.js';
import { checkJobCategories, zJobCategories } from '../services/jobTypes.js';

const r = Router();
const em = db.employer, A = db.admin, JS = db.jobseeker;
const uuid = v => /^[0-9a-f-]{36}$/i.test(String(v || ''));
const name = m => (m ? `${m.first || ''} ${m.last || ''}`.trim() || m.orgName || 'Member' : 'Deleted account');
export const DECOY_DAYS = 14; // a ghost's job closes on its own after this many days unless a deadline is given

async function ghostOr404(id) {
  if (!uuid(id)) throw notFound('Ghost account not found.');
  const g = await em.one(
    `SELECT u.id, u.first_name, u.last_name, u.status, u.created_at, p.org_name, p.org_type, l.zip, l.city, l.state,
            u.ghost_contact_email, u.ghost_contact_phone, u.ghost_show_contact, u.ghost_twin_id, u.ghost_invite_message
       FROM users u JOIN employer_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id WHERE u.id=$1 AND u.is_ghost`, [id]);
  if (!g) throw notFound('Ghost account not found.');
  return g;
}

r.get('/', async (_req, res) => {
  const rows = await em.many(
    `SELECT u.id, u.first_name, u.last_name, u.status, u.created_at, p.org_name, p.org_type, l.city, l.state, l.zip,
            (SELECT count(*)::int FROM jobs j WHERE j.employer_id=u.id AND j.status='published' AND (j.deadline IS NULL OR j.deadline >= current_date)) AS open_jobs,
            (SELECT count(*)::int FROM invitations i WHERE i.employer_id=u.id) AS invitations,
            (SELECT count(*)::int FROM ghost_hidden h WHERE h.ghost_id=u.id) AS hidden_from
       FROM users u JOIN employer_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id
      WHERE u.is_ghost ORDER BY u.created_at DESC`);
  const ev = rows.length ? await A.many('SELECT ghost_id, kind, count(*)::int AS n FROM ghost_events WHERE ghost_id = ANY($1) GROUP BY 1, 2', [rows.map(x => x.id)]) : [];
  const count = (id, k) => ev.find(e => e.ghost_id === id && e.kind === k)?.n || 0;
  res.json({ results: rows.map(x => ({ ...x, applied: count(x.id, 'applied'), messaged: count(x.id, 'messaged'), reported: count(x.id, 'reported') })) });
});

// A new ghost: an employer account nobody can sign in to (unknown random password, an address that cannot receive mail).
r.post('/', async (req, res) => {
  const b = parse(z.object({
    firstName: zReqText(60, 'Enter a first name.'),
    lastName: zReqText(60, 'Enter a last name.'),
    orgName: zText(120).optional(),
    orgType: z.enum(['family', 'agency', 'facility', 'business', 'other']).default('business'),
    zip: z.string().regex(/^\d{5}$/, 'Enter a 5-digit ZIP code.'),
    ...CONTACT,
    // The same made-up person as a job seeker: shown only to the employers you choose (POST /:id/seeker/viewers).
    asSeeker: z.boolean().default(false),
    seeker: SEEKER.optional(),
  }), req.body);
  if (!(await lookupZip(b.zip))) throw badRequest("We couldn't find that ZIP code.", { zip: "We couldn't find that ZIP code." });
  const seekerCats = b.asSeeker ? await checkJobCategories(b.seeker?.jobCategories || [], 'jobCategories') : [];
  const id = crypto.randomUUID();
  const email = `ghost-${id.slice(0, 8)}@ghost.skiledjob.invalid`;
  const pw = await hashPassword(randomToken(32));
  await A.query("INSERT INTO accounts (id, role, email_hash, state, status, is_ghost, activated_at) VALUES ($1,'employer',$2,'active','active',true, now())", [id, emailHash(email)]);
  try {
    await em.tx(async c => {
      await c.query('INSERT INTO users (id, first_name, last_name, email, password_hash, is_ghost, ghost_contact_email, ghost_contact_phone, ghost_show_contact) VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8)',
        [id, b.firstName, b.lastName, email, pw, b.contactEmail || null, b.contactPhone || null, b.showContact]);
      const loc = await createLocation(c, { zip: b.zip });
      await c.query('INSERT INTO employer_profiles (user_id, contact_person, email, location_id, org_type, org_name) VALUES ($1,$2,NULL,$3,$4,$5)',
        [id, `${b.firstName} ${b.lastName}`, loc, b.orgType, b.orgName || null]);
    });
  } catch (e) {
    await A.query("UPDATE accounts SET state='released', updated_at=now() WHERE id=$1", [id]).catch(() => {});
    throw e;
  }
  let seekerId = null;
  if (b.asSeeker) seekerId = await createSeekerTwin({ id, first_name: b.firstName, last_name: b.lastName, zip: b.zip }, { ...b.seeker, jobCategories: seekerCats },
    { contactEmail: b.contactEmail, contactPhone: b.contactPhone, showContact: b.showContact });
  await audit(req, 'super.ghost_create', 'account', id, { zip: b.zip, orgType: b.orgType, seekerId, showContact: b.showContact });
  res.status(201).json({ id, seekerId });
});

r.get('/:id', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const [jobs, invites, hidden, convs, events] = await Promise.all([
    em.many(`SELECT j.id, j.title, j.status, j.deadline, j.created_at, l.zip, l.city, l.state,
                    (SELECT count(*)::int FROM invitations i WHERE i.job_id=j.id) AS invitations,
                    (SELECT count(*)::int FROM applications a WHERE a.job_id=j.id) AS applications
               FROM jobs j LEFT JOIN locations l ON l.id=j.location_id WHERE j.employer_id=$1 ORDER BY j.created_at DESC`, [g.id]),
    em.many(`SELECT i.id, i.caregiver_id, i.job_id, i.status, i.created_at, j.title AS job_title FROM invitations i JOIN jobs j ON j.id=i.job_id
              WHERE i.employer_id=$1 ORDER BY i.created_at DESC LIMIT 300`, [g.id]),
    em.many('SELECT viewer_id, reason, created_at FROM ghost_hidden WHERE ghost_id=$1 ORDER BY created_at DESC', [g.id]),
    em.many(`SELECT c.id, c.last_message_at, op.user_id AS other_id,
                    (SELECT body FROM messages WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 1) AS last_body,
                    (SELECT count(*)::int FROM messages m WHERE m.conversation_id=c.id AND m.sender_id<>$1 AND (me.last_read_at IS NULL OR m.created_at > me.last_read_at)) AS unread
               FROM conversation_participants me JOIN conversations c ON c.id=me.conversation_id
               JOIN conversation_participants op ON op.conversation_id=c.id AND op.user_id<>$1
              WHERE me.user_id=$1 ORDER BY c.last_message_at DESC LIMIT 100`, [g.id]),
    A.many(`SELECT e.id, e.created_at, e.account_id, e.kind, e.job_id, e.detail, a.trust_status, a.status AS account_status
              FROM ghost_events e LEFT JOIN accounts a ON a.id=e.account_id WHERE e.ghost_id=$1 ORDER BY e.created_at DESC LIMIT 300`, [g.id]),
  ]);
  const seeker = g.ghost_twin_id ? await seekerOut(g.ghost_twin_id) : null;
  if (seeker) convs.push(...(await ghostConvs(seeker.id)).map(x => ({ ...x, asSeeker: true })));
  const names = await memberNames([...invites.map(x => x.caregiver_id), ...hidden.map(x => x.viewer_id), ...convs.map(x => x.other_id), ...events.map(x => x.account_id).filter(Boolean),
    ...(seeker?.viewers || []).map(v => v.viewer_id)]);
  const who = id => ({ id, name: name(names.get(id)) });
  const titles = new Map(jobs.map(j => [j.id, j.title]));
  res.json({
    ghost: g,
    jobs,
    invitations: invites.map(x => ({ ...x, caregiver: who(x.caregiver_id) })),
    hidden: hidden.map(x => ({ ...x, member: who(x.viewer_id) })),
    conversations: convs.map(x => ({ id: x.id, lastMessageAt: x.last_message_at, lastMessage: x.last_body, unread: x.unread, other: who(x.other_id), asSeeker: !!x.asSeeker })),
    seeker: seeker && { ...seeker, viewers: seeker.viewers.map(v => ({ ...v, employer: who(v.viewer_id) })) },
    events: events.map(x => ({ ...x, member: x.account_id ? who(x.account_id) : null, jobTitle: x.job_id ? titles.get(x.job_id) || null : null })),
  });
});

// Every job seeker the ghost could invite (ghost accounts left out), newest first, 25 a page, searchable by name, email,
// ZIP or city. Says whether this ghost already invited them or is hidden from them. Super Admins only (see top of file).
const MEMBERS_PAGE = 25;
r.get('/:id/members', async (req, res) => {
  await ghostOr404(req.params.id);
  const { q, page } = parse(z.object({ q: z.string().trim().max(100).default(''), page: z.coerce.number().int().min(1).max(10000).default(1) }), req.query);
  const like = `%${q.replace(/[\\%_]/g, m => '\\' + m)}%`;
  const where = `NOT u.is_ghost${q ? ` AND (u.first_name || ' ' || u.last_name ILIKE $1 OR u.email ILIKE $1 OR l.zip LIKE $1 OR l.city ILIKE $1)` : ''}`;
  const args = q ? [like] : [];
  const from = `FROM users u LEFT JOIN caregiver_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id WHERE ${where}`;
  const [{ n }, rows] = await Promise.all([
    JS.one(`SELECT count(*)::int AS n ${from}`, args),
    JS.many(`SELECT u.id, u.first_name, u.last_name, u.email, u.status, u.created_at, l.zip, l.city, l.state ${from}
              ORDER BY u.created_at DESC, u.id LIMIT ${MEMBERS_PAGE} OFFSET ${(page - 1) * MEMBERS_PAGE}`, args),
  ]);
  const ids = rows.map(m => m.id);
  const [hidden, invited] = ids.length ? await Promise.all([
    em.many('SELECT viewer_id FROM ghost_hidden WHERE ghost_id=$1 AND viewer_id = ANY($2)', [req.params.id, ids]),
    A.many("SELECT DISTINCT account_id FROM ghost_events WHERE ghost_id=$1 AND kind='invited' AND account_id = ANY($2)", [req.params.id, ids]),
  ]) : [[], []];
  const H = new Set(hidden.map(x => x.viewer_id)), I = new Set(invited.map(x => x.account_id));
  res.json({
    total: n, page, pages: Math.max(1, Math.ceil(n / MEMBERS_PAGE)),
    results: rows.map(m => ({ id: m.id, name: `${m.first_name} ${m.last_name}`.trim(), email: m.email, status: m.status, joined: m.created_at,
      zip: m.zip, city: m.city, state: m.state, hidden: H.has(m.id), invited: I.has(m.id) })),
  });
});

// A member to check, found by email: their name and ZIP, so a job can be posted near them.
r.get('/:id/member', async (req, res) => {
  await ghostOr404(req.params.id);
  const email = parse(z.object({ email: zEmail }), req.query).email;
  const m = await JS.one(
    `SELECT u.id, u.first_name, u.last_name, u.status, l.zip, l.city, l.state FROM users u
       LEFT JOIN caregiver_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id WHERE u.email=$1`, [email]);
  if (!m) throw notFound('No job seeker account uses this email.');
  const hidden = !!(await em.one('SELECT 1 FROM ghost_hidden WHERE ghost_id=$1 AND viewer_id=$2', [req.params.id, m.id]));
  // A ZIP code a few miles away, for posting a job "near them" (never their own ZIP).
  const near = m.zip ? await nearbyZip(m.zip, ...NEAR_MILES) : null;
  res.json({ member: { id: m.id, name: `${m.first_name} ${m.last_name}`, status: m.status, zip: m.zip, city: m.city, state: m.state, hidden, near } });
});

// A ghost's job: published at once, never in search or on the map, and no "new job near you" emails go out for it.
r.post('/:id/jobs', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const b = parse(jobSchema, req.body);
  if (b.careCategory === 'other') [b.jobCategory] = await checkJobCategories([b.jobCategory], 'jobCategory');
  if (!b.deadline) b.deadline = new Date(Date.now() + DECOY_DAYS * 864e5).toISOString().slice(0, 10);
  const jobId = await createEmployerJob(g.id, b, { adminId: req.admin.id });
  await audit(req, 'super.ghost_job', 'job', jobId, { ghostId: g.id, title: b.title, zip: b.zip });
  res.status(201).json({ job: { id: jobId, deadline: b.deadline } });
});

// A copy of a ghost job at another ZIP code: same details, open for DECOY_DAYS from today.
const COPY_COLS = ['title', 'description', 'care_category', 'skills', 'experience_years', 'certifications', 'responsibilities', 'benefits',
  'employment_type', 'pay_min', 'pay_max', 'pay_unit', 'schedule', 'schedule_note', 'start_date', 'show_start_date', 'positions',
  'allow_reapply', 'category', 'easy_apply', 'work_arrangement', 'employer_id'];
async function copyJobTo(jobId, zip, adminId) {
  return em.tx(async c => {
    const loc = await createLocation(c, { zip });
    const cols = COPY_COLS.join(', ');
    const j = (await c.query(
      `INSERT INTO jobs (${cols}, deadline, location_id, posted_by_admin, status, published_at)
       SELECT ${cols}, current_date + ${DECOY_DAYS}, $2, $3, 'published', now() FROM jobs WHERE id=$1 RETURNING id`, [jobId, loc, adminId])).rows[0];
    await c.query("INSERT INTO job_status_history (job_id, to_status, changed_by, note) VALUES ($1,'published',$2,'ghost job placed near a member')", [j.id, adminId]);
    await c.query('INSERT INTO job_questions (job_id, position, question, kind, options, required) SELECT $2, position, question, kind, options, required FROM job_questions WHERE job_id=$1', [jobId, j.id]);
    return j.id;
  });
}
export const NEAR_MILES = [2, 6]; // a job placed "near them" is this many miles from the member's ZIP (never their own ZIP)

// Invite one member to one of the ghost's jobs. Only invited members can see a ghost's job.
// near (default): the ghost seems to be close to the member. Unless the job is already 1-8 miles from them, a copy of
// it is posted at a ZIP code 2-6 miles from the member's ZIP and the member is invited to that copy.
r.post('/:id/invite', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const b = parse(z.object({ caregiverId: z.uuid('Choose a member.'), jobId: z.uuid('Choose one of the ghost account\'s jobs.'), message: zText(1000).optional(), near: z.boolean().default(true), saveAsDefault: z.boolean().default(false) }), req.body);
  // No message written: the ghost's default message is used (if it has one).
  const usedDefault = !b.message && !!g.ghost_invite_message;
  if (usedDefault) b.message = g.ghost_invite_message;
  let job = await em.one("SELECT j.id, j.title, l.zip FROM jobs j LEFT JOIN locations l ON l.id=j.location_id WHERE j.id=$1 AND j.employer_id=$2 AND j.status='published' AND (j.deadline IS NULL OR j.deadline >= current_date)", [b.jobId, g.id]);
  if (!job) throw badRequest('Choose an open job of this ghost account.', { jobId: 'Choose an open job.' });
  const cg = await JS.one("SELECT u.id, l.zip FROM users u LEFT JOIN caregiver_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id WHERE u.id=$1 AND u.status='active'", [b.caregiverId]);
  if (!cg) throw notFound('That member was not found or is not active.');
  let placed = null;
  if (b.near && cg.zip) {
    const d = job.zip ? await zipMiles(job.zip, cg.zip) : null;
    if (d == null || d < 1 || d > 8) {
      const nz = await nearbyZip(cg.zip, ...NEAR_MILES);
      if (nz) {
        const copyId = await copyJobTo(job.id, nz.zip, req.admin.id);
        await audit(req, 'super.ghost_job', 'job', copyId, { ghostId: g.id, copiedFrom: job.id, zip: nz.zip, nearMember: cg.id });
        placed = { jobId: copyId, zip: nz.zip, city: nz.city, state: nz.state, miles: nz.miles };
        job = { id: copyId, title: job.title, zip: nz.zip };
      }
    }
  }
  if (await em.one('SELECT 1 FROM ghost_hidden WHERE ghost_id=$1 AND viewer_id=$2', [g.id, cg.id])) throw conflict('This ghost account is hidden from that member (they reported it, or it was hidden). Unhide it first.');
  const days = (await getSetting('invitation_limits'))?.expires_after_days || 14;
  let inv;
  try {
    inv = await em.one(`INSERT INTO invitations (employer_id, caregiver_id, job_id, message, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(days => $5)) RETURNING id`,
      [g.id, cg.id, job.id, b.message || null, days]);
  } catch (e) {
    if (e.code === '23505') throw conflict('That member already has an open invitation to this job.');
    throw e;
  }
  await recordGhostEvent({ ghostId: g.id, accountId: cg.id, kind: 'invited', jobId: job.id, adminId: req.admin.id, detail: placed ? { placedNear: true, zip: placed.zip, miles: placed.miles } : null });
  await audit(req, 'super.ghost_invite', 'invitation', inv.id, { ghostId: g.id, caregiverId: cg.id, jobId: job.id, defaultMessage: usedDefault });
  // "Save as the default message": only once the invitation went out.
  if (b.saveAsDefault && b.message && b.message !== g.ghost_invite_message) {
    await em.query('UPDATE users SET ghost_invite_message=$2 WHERE id=$1 AND is_ghost', [g.id, b.message]);
    await audit(req, 'super.ghost_invite_message', 'account', g.id, { length: b.message.length });
  }
  await notifySafe('caregiver', cg.id, { tpl: 'invitation.new', vars: { jobTitle: job.title, message: b.message ? b.message.slice(0, 200) : '' }, link: '/dashboard#invitations' });
  res.status(201).json({ invitation: { id: inv.id, jobId: job.id }, placed });
});

// Messages sent to the ghost, and answers written by a Super Admin as the ghost.
async function ghostConversation(ghostId, convId) {
  if (!uuid(convId)) throw notFound('Conversation not found.');
  const twin = (await em.one('SELECT ghost_twin_id FROM users WHERE id=$1', [ghostId]))?.ghost_twin_id || ghostId;
  const c = await em.one(`SELECT c.id, me.user_id AS me_id, op.user_id AS other_id, op.role AS other_role FROM conversations c
      JOIN conversation_participants me ON me.conversation_id=c.id AND me.user_id = ANY($1::uuid[])
      JOIN conversation_participants op ON op.conversation_id=c.id AND op.user_id<>me.user_id WHERE c.id=$2`, [[ghostId, twin], convId]);
  if (!c) throw notFound('Conversation not found.');
  return c;
}
r.get('/:id/conversations/:cid', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const c = await ghostConversation(g.id, req.params.cid);
  const msgs = await em.many('SELECT id, sender_id, body, created_at FROM messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT 200', [c.id]);
  await em.query('UPDATE conversation_participants SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2', [c.id, c.me_id]);
  const names = await memberNames([c.other_id]);
  res.json({ other: { id: c.other_id, name: name(names.get(c.other_id)) }, asSeeker: c.me_id !== g.id, messages: msgs.reverse().map(m => ({ id: m.id, body: m.body, createdAt: m.created_at, mine: m.sender_id === c.me_id })) });
});
r.post('/:id/conversations/:cid', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const c = await ghostConversation(g.id, req.params.cid);
  const { body } = parse(z.object({ body: zReqText(5000, 'Write a message.') }), req.body);
  if (await em.one('SELECT 1 FROM ghost_hidden WHERE ghost_id=$1 AND viewer_id=$2', [g.id, c.other_id])) throw conflict('This ghost account is hidden from that member, so it cannot message them.');
  if (c.me_id !== g.id && !(await JS.one('SELECT 1 FROM ghost_viewers WHERE ghost_id=$1 AND viewer_id=$2 AND hidden_at IS NULL', [c.me_id, c.other_id]))) {
    throw conflict('That employer is no longer on the list for the job seeker ghost, so it cannot message them.');
  }
  const m = await em.tx(async t => {
    const x = (await t.query('INSERT INTO messages (conversation_id, sender_id, body) VALUES ($1,$2,$3) RETURNING id, created_at', [c.id, c.me_id, body])).rows[0];
    await t.query('UPDATE conversations SET last_message_at=now() WHERE id=$1', [c.id]);
    await t.query('UPDATE conversation_participants SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2', [c.id, c.me_id]);
    return x;
  });
  await audit(req, 'super.ghost_message', 'conversation', c.id, { ghostId: g.id });
  const ghostName = c.me_id !== g.id ? `${g.first_name} ${g.last_name}` : g.org_name || `${g.first_name} ${g.last_name}`;
  await notifySafe(c.other_role, c.other_id, { tpl: 'message.new', vars: { senderName: ghostName, preview: body.slice(0, 140) }, link: `/dashboard#messages?c=${c.id}` });
  res.status(201).json({ message: { id: m.id, createdAt: m.created_at } });
});

// Hide the ghost from a member (or show it again).
r.post('/:id/hide', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const { caregiverId } = parse(z.object({ caregiverId: z.uuid('Choose a member.') }), req.body);
  await hideGhostFrom(g.id, caregiverId, 'admin', req.admin.id);
  await audit(req, 'super.ghost_hide', 'account', caregiverId, { ghostId: g.id });
  res.json({ ok: true });
});
r.delete('/:id/hide/:caregiverId', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  if (!uuid(req.params.caregiverId)) throw notFound('Member not found.');
  const row = await em.one('DELETE FROM ghost_hidden WHERE ghost_id=$1 AND viewer_id=$2 RETURNING viewer_id', [g.id, req.params.caregiverId]);
  if (!row) throw notFound('The ghost account is not hidden from this member.');
  await recordGhostEvent({ ghostId: g.id, accountId: row.viewer_id, kind: 'unhidden', adminId: req.admin.id });
  await audit(req, 'super.ghost_unhide', 'account', row.viewer_id, { ghostId: g.id });
  res.json({ ok: true });
});

// Close a ghost's job at once.
r.post('/:id/jobs/:jobId/close', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  if (!uuid(req.params.jobId)) throw notFound('Job not found.');
  const j = await em.one("UPDATE jobs SET status='expired', updated_at=now() WHERE id=$1 AND employer_id=$2 AND status='published' RETURNING id", [req.params.jobId, g.id]);
  if (!j) throw notFound('Open job not found.');
  await audit(req, 'super.ghost_job_close', 'job', j.id, { ghostId: g.id });
  res.json({ ok: true });
});

// ---------- The job seeker side of a ghost (Job Seeker project) ----------
// The same made-up person as the employer ghost. Never in candidate search, on the map, in alerts or recommendations,
// except for the employers chosen here: each of them sees it at a ZIP code 2-6 miles from their own. It cannot sign in
// and gets no email. Its contact details are your own monitored email and phone, shown only with the switch on.
const CONTACT = {
  contactEmail: zEmail.optional().or(z.literal('').transform(() => undefined)),
  contactPhone: z.string().trim().max(30).regex(/^[0-9+().\-\s]*$/, 'Enter a phone number.').optional(),
  showContact: z.boolean().default(false),
};
const SEEKER = z.object({
  headline: zText(120).optional(),
  intro: zText(3000).optional(),
  jobCategories: zJobCategories.default([]),   // as many as a real job seeker may choose
  experienceYears: z.coerce.number().min(0).max(60).default(0),
  skills: z.array(zText(60)).max(20).default([]),
});

async function createSeekerTwin(g, sk = {}, contact = {}) {
  const sid = crypto.randomUUID();
  const email = `ghost-${sid.slice(0, 8)}@ghost.skiledjob.invalid`;
  const pw = await hashPassword(randomToken(32));
  const zip = g.zip || (await em.one('SELECT l.zip FROM employer_profiles p JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1', [g.id]))?.zip;
  await A.query("INSERT INTO accounts (id, role, email_hash, state, status, is_ghost, activated_at) VALUES ($1,'caregiver',$2,'active','active',true, now())", [sid, emailHash(email)]);
  try {
    await JS.tx(async c => {
      await c.query(`INSERT INTO users (id, first_name, last_name, email, password_hash, is_ghost, ghost_contact_email, ghost_contact_phone, ghost_show_contact, ghost_twin_id)
                     VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8,$9)`,
        [sid, g.first_name, g.last_name, email, pw, contact.contactEmail || null, contact.contactPhone || null, !!contact.showContact, g.id]);
      const loc = zip ? await createLocation(c, { zip }) : null;
      await c.query(`INSERT INTO caregiver_profiles (user_id, headline, intro, experience_years, job_categories, skills, location_id, is_visible)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
        [sid, sk.headline || null, sk.intro || null, sk.experienceYears || 0, sk.jobCategories || [], sk.skills || [], loc]);
    });
  } catch (e) {
    await A.query("UPDATE accounts SET state='released', updated_at=now() WHERE id=$1", [sid]).catch(() => {});
    throw e;
  }
  await em.query('UPDATE users SET ghost_twin_id=$2 WHERE id=$1', [g.id, sid]);
  return sid;
}

async function seekerOut(sid) {
  const u = await JS.one(
    `SELECT u.id, u.status, p.headline, p.intro, p.experience_years, p.job_categories, p.skills, l.zip, l.city, l.state
       FROM users u JOIN caregiver_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id WHERE u.id=$1 AND u.is_ghost`, [sid]);
  if (!u) return null;
  const [viewers, files] = await Promise.all([
    JS.many(`SELECT v.viewer_id, v.created_at, v.hidden_at, v.hidden_reason, l.zip, l.city, l.state FROM ghost_viewers v LEFT JOIN locations l ON l.id=v.location_id
              WHERE v.ghost_id=$1 ORDER BY v.created_at DESC`, [sid]),
    JS.many("SELECT id, original_name, mime, size_bytes, created_at FROM files WHERE owner_id=$1 AND kind='resume' ORDER BY created_at DESC", [sid]),
  ]);
  return { ...u, viewers, resumes: files.map(f => ({ id: f.id, name: f.original_name, size: f.size_bytes, createdAt: f.created_at, url: `/api/admin/ghosts/files/${f.id}` })) };
}
const ghostConvs = id => em.many(`SELECT c.id, c.last_message_at, op.user_id AS other_id,
            (SELECT body FROM messages WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 1) AS last_body,
            (SELECT count(*)::int FROM messages m WHERE m.conversation_id=c.id AND m.sender_id<>$1 AND (me.last_read_at IS NULL OR m.created_at > me.last_read_at)) AS unread
       FROM conversation_participants me JOIN conversations c ON c.id=me.conversation_id
       JOIN conversation_participants op ON op.conversation_id=c.id AND op.user_id<>$1
      WHERE me.user_id=$1 ORDER BY c.last_message_at DESC LIMIT 100`, [id]);

async function twinOr404(id) {
  const g = await ghostOr404(id);
  if (!g.ghost_twin_id) throw notFound('This ghost account has no job seeker side yet. Add one first.');
  return { g, sid: g.ghost_twin_id };
}

// Add the job seeker side to a ghost made before (or without) it.
r.post('/:id/seeker', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  if (g.ghost_twin_id) throw conflict('This ghost account already has a job seeker side.');
  const sk = parse(SEEKER, req.body || {});
  sk.jobCategories = await checkJobCategories(sk.jobCategories, 'jobCategories');
  const sid = await createSeekerTwin(g, sk, { contactEmail: g.ghost_contact_email, contactPhone: g.ghost_contact_phone, showContact: g.ghost_show_contact });
  await audit(req, 'super.ghost_seeker_create', 'account', sid, { ghostId: g.id });
  res.status(201).json({ seekerId: sid });
});

// The job seeker side's profile: headline, introduction, job types, experience, skills.
r.put('/:id/seeker', async (req, res) => {
  const { sid, g } = await twinOr404(req.params.id);
  const sk = parse(SEEKER, req.body || {});
  sk.jobCategories = await checkJobCategories(sk.jobCategories, 'jobCategories');
  await JS.query('UPDATE caregiver_profiles SET headline=$2, intro=$3, experience_years=$4, job_categories=$5, skills=$6, updated_at=now() WHERE user_id=$1',
    [sid, sk.headline || null, sk.intro || null, sk.experienceYears, sk.jobCategories, sk.skills]);
  await audit(req, 'super.ghost_seeker_update', 'account', sid, { ghostId: g.id });
  res.json({ ok: true });
});

// The default invitation message: the invite form starts with it, and an invitation sent without a message uses it.
// An empty message removes the default.
r.put('/:id/invite-message', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const b = parse(z.object({ message: z.string().trim().max(1000, 'Keep the message under 1,000 characters.').optional() }), req.body);
  const message = b.message || null;
  await em.query('UPDATE users SET ghost_invite_message=$2 WHERE id=$1 AND is_ghost', [g.id, message]);
  await audit(req, 'super.ghost_invite_message', 'account', g.id, { length: message ? message.length : 0 });
  res.json({ message });
});

// Contact details (your own monitored email and phone) and whether members see them, on both sides of the ghost.
r.put('/:id/contact', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const b = parse(z.object(CONTACT), req.body);
  const vals = [b.contactEmail || null, b.contactPhone || null, b.showContact];
  await em.query('UPDATE users SET ghost_contact_email=$2, ghost_contact_phone=$3, ghost_show_contact=$4 WHERE id=$1 AND is_ghost', [g.id, ...vals]);
  if (g.ghost_twin_id) await JS.query('UPDATE users SET ghost_contact_email=$2, ghost_contact_phone=$3, ghost_show_contact=$4 WHERE id=$1 AND is_ghost', [g.ghost_twin_id, ...vals]);
  await audit(req, 'super.ghost_contact', 'account', g.id, { showContact: b.showContact, hasEmail: !!b.contactEmail, hasPhone: !!b.contactPhone });
  res.json({ ok: true });
});

// A resume for the job seeker side: PDF or Word. Seen only by the employers on its list.
const RESUME_TYPES = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword', 'application/x-cfb'];
r.post('/:id/seeker/resume', upload.single('file'), async (req, res) => {
  const { sid, g } = await twinOr404(req.params.id);
  if (!req.file) throw badRequest('Choose a file to upload.');
  const type = await fileTypeFromBuffer(req.file.buffer);
  if (!type || !RESUME_TYPES.includes(type.mime)) throw badRequest('Upload the resume as a PDF or Word file.');
  const ext = type.mime === 'application/pdf' ? 'pdf' : type.ext === 'cfb' ? 'doc' : type.ext;
  const mime = type.mime === 'application/x-cfb' ? 'application/msword' : type.mime;
  const key = await putFile('jobseeker', req.file.buffer, ext, mime);
  const fname = String(req.file.originalname || 'resume').replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  const f = await JS.one("INSERT INTO files (owner_id, kind, storage_key, mime, size_bytes, original_name) VALUES ($1,'resume',$2,$3,$4,$5) RETURNING id",
    [sid, key, mime, req.file.size, fname]);
  await audit(req, 'super.ghost_resume', 'file', f.id, { ghostId: g.id });
  res.status(201).json({ file: { id: f.id, name: fname } });
});

// Let an employer see the job seeker side (found by the employer's email): it appears 2-6 miles from them.
r.post('/:id/seeker/viewers', async (req, res) => {
  const { sid, g } = await twinOr404(req.params.id);
  const { email } = parse(z.object({ email: zEmail }), req.body);
  const emp = await em.one(
    `SELECT u.id, u.first_name, u.last_name, u.status, p.org_name, l.zip FROM users u JOIN employer_profiles p ON p.user_id=u.id
       LEFT JOIN locations l ON l.id=p.location_id WHERE u.email=$1 AND NOT u.is_ghost`, [email]);
  if (!emp) throw notFound('No employer account uses this email.');
  if (emp.status !== 'active') throw badRequest('That employer account is not active.');
  const near = emp.zip ? await nearbyZip(emp.zip, ...NEAR_MILES) : null;
  const zip = near?.zip || (await JS.one('SELECT l.zip FROM caregiver_profiles p JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1', [sid]))?.zip;
  if (!zip) throw badRequest('That employer has no ZIP code yet, and the ghost has none either.');
  await JS.tx(async c => {
    const loc = await createLocation(c, { zip });
    await c.query(`INSERT INTO ghost_viewers (ghost_id, viewer_id, location_id, added_by) VALUES ($1,$2,$3,$4)
                   ON CONFLICT (ghost_id, viewer_id) DO UPDATE SET location_id=EXCLUDED.location_id, added_by=EXCLUDED.added_by, hidden_at=NULL, hidden_reason=NULL`,
      [sid, emp.id, loc, req.admin.id]);
  });
  await recordGhostEvent({ ghostId: sid, accountId: emp.id, kind: 'shown', adminId: req.admin.id, detail: { zip, miles: near?.miles ?? null } });
  await audit(req, 'super.ghost_seeker_show', 'account', emp.id, { ghostId: g.id, seekerId: sid, zip });
  res.status(201).json({ employer: { id: emp.id, name: emp.org_name || `${emp.first_name} ${emp.last_name}` }, zip, miles: near?.miles ?? null });
});
r.delete('/:id/seeker/viewers/:viewerId', async (req, res) => {
  const { sid, g } = await twinOr404(req.params.id);
  if (!uuid(req.params.viewerId)) throw notFound('Employer not found.');
  if (!(await JS.one('SELECT 1 FROM ghost_viewers WHERE ghost_id=$1 AND viewer_id=$2 AND hidden_at IS NULL', [sid, req.params.viewerId]))) throw notFound('That employer is not on the list.');
  await hideSeekerGhostFrom(sid, req.params.viewerId, 'admin', req.admin.id);
  await audit(req, 'super.ghost_seeker_unshow', 'account', req.params.viewerId, { ghostId: g.id, seekerId: sid });
  res.json({ ok: true });
});

// Open jobs (taking applications here) of the employers on the job seeker side's list, for "Apply as the ghost".
r.get('/:id/seeker/jobs', async (req, res) => {
  const { sid } = await twinOr404(req.params.id);
  const viewers = (await JS.many('SELECT viewer_id FROM ghost_viewers WHERE ghost_id=$1 AND hidden_at IS NULL', [sid])).map(v => v.viewer_id);
  const rows = viewers.length ? await em.many(
    `SELECT j.id, j.title, j.employer_id, coalesce(p.org_name, u.first_name || ' ' || u.last_name) AS employer, l.zip,
            EXISTS (SELECT 1 FROM applications a WHERE a.job_id=j.id AND a.caregiver_id=$2 AND a.status<>'withdrawn') AS applied
       FROM jobs j JOIN users u ON u.id=j.employer_id JOIN employer_profiles p ON p.user_id=j.employer_id LEFT JOIN locations l ON l.id=j.location_id
      WHERE j.employer_id = ANY($1) AND j.status='published' AND j.application_type='internal' AND (j.deadline IS NULL OR j.deadline >= current_date)
      ORDER BY j.published_at DESC LIMIT 200`, [viewers, sid]) : [];
  res.json({ results: rows });
});

// Apply, as the job seeker side, to an open job of an employer on its list.
r.post('/:id/seeker/apply', async (req, res) => {
  const { sid, g } = await twinOr404(req.params.id);
  const b = parse(z.object({ jobId: z.uuid('Choose a job.'), coverNote: zText(3000).optional() }), req.body);
  const job = await getJobRow(b.jobId).catch(() => null);
  const today = new Date().toISOString().slice(0, 10);
  if (!job || job.status !== 'published' || job.application_type !== 'internal' || (job.deadline && job.deadline < today)) throw badRequest('Choose an open job that takes applications here.', { jobId: 'Not open.' });
  if (!(await JS.one('SELECT 1 FROM ghost_viewers WHERE ghost_id=$1 AND viewer_id=$2 AND hidden_at IS NULL', [sid, job.employer_id]))) {
    throw badRequest('Add that employer to the list first: only employers on the list may see the job seeker ghost.', { jobId: 'Employer not on the list.' });
  }
  // Its newest resume goes with the application, copied as a real application's is.
  const last = await JS.one("SELECT id FROM files WHERE owner_id=$1 AND kind='resume' ORDER BY created_at DESC LIMIT 1", [sid]);
  const resume = last ? await copyResume(sid, last.id) : null;
  const app = await em.tx(c => createApplication(c, { job, caregiverId: sid, coverNote: b.coverNote, actorId: sid, source: 'easy_apply', resume }))
    .catch(async e => { await dropResumeCopy(resume?.id); throw e; });
  await recordGhostEvent({ ghostId: sid, accountId: job.employer_id, kind: 'ghost_applied', jobId: job.id, adminId: req.admin.id, detail: { applicationId: app.id } });
  await audit(req, 'super.ghost_seeker_apply', 'application', app.id, { ghostId: g.id, seekerId: sid, jobId: job.id });
  await notifySafe('employer', job.employer_id, { tpl: 'application.new', vars: { jobTitle: job.title, applicantName: `${g.first_name} ${g.last_name[0] || ''}.`, match: '' }, link: '/dashboard#applications' });
  res.status(201).json({ application: { id: app.id } });
});

// Open a ghost job seeker's resume (Super Admins).
r.get('/files/:fileId', async (req, res) => {
  if (!uuid(req.params.fileId)) throw notFound('File not found.');
  const f = await JS.one('SELECT f.* FROM files f JOIN users u ON u.id=f.owner_id AND u.is_ghost WHERE f.id=$1', [req.params.fileId]);
  if (!f) throw notFound('File not found.');
  const { sendFile } = await import('./files.js');
  await sendFile(res, f, 'jobseeker');
});

export default r;
