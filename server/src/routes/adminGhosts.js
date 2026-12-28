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
import { checkJobCategories } from '../services/jobTypes.js';

const r = Router();
const em = db.employer, A = db.admin, JS = db.jobseeker;
const uuid = v => /^[0-9a-f-]{36}$/i.test(String(v || ''));
const name = m => (m ? `${m.first || ''} ${m.last || ''}`.trim() || m.orgName || 'Member' : 'Deleted account');
export const DECOY_DAYS = 14; // a ghost's job closes on its own after this many days unless a deadline is given

async function ghostOr404(id) {
  if (!uuid(id)) throw notFound('Ghost account not found.');
  const g = await em.one(
    `SELECT u.id, u.first_name, u.last_name, u.status, u.created_at, p.org_name, p.org_type, l.zip, l.city, l.state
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
  }), req.body);
  if (!(await lookupZip(b.zip))) throw badRequest("We couldn't find that ZIP code.", { zip: "We couldn't find that ZIP code." });
  const id = crypto.randomUUID();
  const email = `ghost-${id.slice(0, 8)}@ghost.skiledjob.invalid`;
  const pw = await hashPassword(randomToken(32));
  await A.query("INSERT INTO accounts (id, role, email_hash, state, status, is_ghost, activated_at) VALUES ($1,'employer',$2,'active','active',true, now())", [id, emailHash(email)]);
  try {
    await em.tx(async c => {
      await c.query('INSERT INTO users (id, first_name, last_name, email, password_hash, is_ghost) VALUES ($1,$2,$3,$4,$5,true)', [id, b.firstName, b.lastName, email, pw]);
      const loc = await createLocation(c, { zip: b.zip });
      await c.query('INSERT INTO employer_profiles (user_id, contact_person, email, location_id, org_type, org_name) VALUES ($1,$2,NULL,$3,$4,$5)',
        [id, `${b.firstName} ${b.lastName}`, loc, b.orgType, b.orgName || null]);
    });
  } catch (e) {
    await A.query("UPDATE accounts SET state='released', updated_at=now() WHERE id=$1", [id]).catch(() => {});
    throw e;
  }
  await audit(req, 'super.ghost_create', 'account', id, { zip: b.zip, orgType: b.orgType });
  res.status(201).json({ id });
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
  const names = await memberNames([...invites.map(x => x.caregiver_id), ...hidden.map(x => x.viewer_id), ...convs.map(x => x.other_id), ...events.map(x => x.account_id).filter(Boolean)]);
  const who = id => ({ id, name: name(names.get(id)) });
  const titles = new Map(jobs.map(j => [j.id, j.title]));
  res.json({
    ghost: g,
    jobs,
    invitations: invites.map(x => ({ ...x, caregiver: who(x.caregiver_id) })),
    hidden: hidden.map(x => ({ ...x, member: who(x.viewer_id) })),
    conversations: convs.map(x => ({ id: x.id, lastMessageAt: x.last_message_at, lastMessage: x.last_body, unread: x.unread, other: who(x.other_id) })),
    events: events.map(x => ({ ...x, member: x.account_id ? who(x.account_id) : null, jobTitle: x.job_id ? titles.get(x.job_id) || null : null })),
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
  const b = parse(z.object({ caregiverId: z.uuid('Choose a member.'), jobId: z.uuid('Choose one of the ghost account\'s jobs.'), message: zText(1000).optional(), near: z.boolean().default(true) }), req.body);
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
  await audit(req, 'super.ghost_invite', 'invitation', inv.id, { ghostId: g.id, caregiverId: cg.id, jobId: job.id });
  await notifySafe('caregiver', cg.id, { tpl: 'invitation.new', vars: { jobTitle: job.title, message: b.message ? b.message.slice(0, 200) : '' }, link: '/dashboard#invitations' });
  res.status(201).json({ invitation: { id: inv.id, jobId: job.id }, placed });
});

// Messages sent to the ghost, and answers written by a Super Admin as the ghost.
async function ghostConversation(ghostId, convId) {
  if (!uuid(convId)) throw notFound('Conversation not found.');
  const c = await em.one(`SELECT c.id, op.user_id AS other_id, op.role AS other_role FROM conversations c
      JOIN conversation_participants me ON me.conversation_id=c.id AND me.user_id=$1
      JOIN conversation_participants op ON op.conversation_id=c.id AND op.user_id<>$1 WHERE c.id=$2`, [ghostId, convId]);
  if (!c) throw notFound('Conversation not found.');
  return c;
}
r.get('/:id/conversations/:cid', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const c = await ghostConversation(g.id, req.params.cid);
  const msgs = await em.many('SELECT id, sender_id, body, created_at FROM messages WHERE conversation_id=$1 ORDER BY id DESC LIMIT 200', [c.id]);
  await em.query('UPDATE conversation_participants SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2', [c.id, g.id]);
  const names = await memberNames([c.other_id]);
  res.json({ other: { id: c.other_id, name: name(names.get(c.other_id)) }, messages: msgs.reverse().map(m => ({ id: m.id, body: m.body, createdAt: m.created_at, mine: m.sender_id === g.id })) });
});
r.post('/:id/conversations/:cid', async (req, res) => {
  const g = await ghostOr404(req.params.id);
  const c = await ghostConversation(g.id, req.params.cid);
  const { body } = parse(z.object({ body: zReqText(5000, 'Write a message.') }), req.body);
  if (await em.one('SELECT 1 FROM ghost_hidden WHERE ghost_id=$1 AND viewer_id=$2', [g.id, c.other_id])) throw conflict('This ghost account is hidden from that member, so it cannot message them.');
  const m = await em.tx(async t => {
    const x = (await t.query('INSERT INTO messages (conversation_id, sender_id, body) VALUES ($1,$2,$3) RETURNING id, created_at', [c.id, g.id, body])).rows[0];
    await t.query('UPDATE conversations SET last_message_at=now() WHERE id=$1', [c.id]);
    await t.query('UPDATE conversation_participants SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2', [c.id, g.id]);
    return x;
  });
  await audit(req, 'super.ghost_message', 'conversation', c.id, { ghostId: g.id });
  const ghostName = g.org_name || `${g.first_name} ${g.last_name}`;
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

export default r;
