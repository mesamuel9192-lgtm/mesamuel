// Messaging, blocks, reviews: Employer project (the marketplace's shared interaction data; both roles take part).
// Notifications: each member's own project. Reports: Admin project.
import { Router } from 'express';
import { z } from 'zod';
import { db, userDb } from '../db.js';
import { config } from '../config.js';
import { parse, notFound, forbidden, badRequest, conflict, paging, zText, zReqText, CARE_CATEGORIES, EMPLOYMENT_TYPES, DAYS, SLOTS, HttpError } from '../lib/http.js';
import { requireAuth, requireRole, requireVerified } from '../middleware/auth.js';
import { messageLimiter } from '../middleware/limits.js';
import { notifySafe } from '../services/notify.js';
import { audit } from '../services/audit.js';
import { isGhost, ghostReported, recordGhostEvent, isSeekerGhost, hiddenSeekerGhostIds, seekerGhostReported } from '../services/ghost.js';
import { displayName } from '../services/present.js';
import { memberNames } from '../services/jobs.js';
import { lookupZip } from '../services/geo.js';
import { getSetting } from '../services/settings.js';
import { alarmSettings } from '../services/templates.js';
import { deliverDueReminders } from '../services/alerts.js';

const r = Router();
const em = db.employer;
const member = requireRole('caregiver', 'employer');
const nameOf = n => (n ? n.orgName || displayName(n.first, n.last) : 'Former member');

/** An active member by id, looked up in both user projects. Returns { id, role } or null. */
async function findMember(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  const [cg, emp] = await Promise.all([
    db.jobseeker.one("SELECT id FROM users WHERE id=$1 AND status='active'", [id]),
    em.one("SELECT id FROM users WHERE id=$1 AND status='active'", [id]),
  ]);
  return cg ? { id: cg.id, role: 'caregiver' } : emp ? { id: emp.id, role: 'employer' } : null;
}

const blocked = (a, b) => em.one('SELECT 1 FROM blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1)', [a, b]);

// ---------- Messaging ----------
/**
 * Who can start a conversation:
 *  - an employer, with any caregiver whose profile is visible;
 *  - a caregiver, with an employer who has an open job they're asking about,
 *    or who they've applied to or been invited by.
 * Nobody can message someone who has blocked them, or someone they blocked.
 */
async function canStart(me, other, jobId) {
  if (me.role === 'employer') {
    return other.role === 'caregiver' && !!(await db.jobseeker.one(
      `SELECT 1 FROM caregiver_profiles p JOIN users u ON u.id=p.user_id WHERE p.user_id=$1 AND p.is_visible
          AND (u.is_ghost IS NOT TRUE OR EXISTS (SELECT 1 FROM ghost_viewers gv WHERE gv.ghost_id=u.id AND gv.viewer_id=$2 AND gv.hidden_at IS NULL))`, [other.id, me.id]));
  }
  if (other.role !== 'employer') return false;
  if (jobId && await em.one("SELECT 1 FROM jobs WHERE id=$1 AND employer_id=$2 AND status='published'", [jobId, other.id])) return true;
  return !!(await em.one(
    `SELECT 1 FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.caregiver_id=$1 AND j.employer_id=$2
     UNION SELECT 1 FROM invitations WHERE caregiver_id=$1 AND employer_id=$2 LIMIT 1`, [me.id, other.id]));
}

const participant = (convId, userId) => em.one(
  'SELECT c.* FROM conversations c JOIN conversation_participants p ON p.conversation_id=c.id WHERE c.id=$1 AND p.user_id=$2', [convId, userId]).catch(() => null);

async function sendMessage(conv, me, body) {
  const other = await em.one('SELECT user_id, role FROM conversation_participants WHERE conversation_id=$1 AND user_id<>$2', [conv.id, me.id]);
  if (await blocked(me.id, other.user_id)) throw forbidden("You can't message this person.");
  if (await em.one('SELECT 1 FROM ghost_hidden WHERE ghost_id=$1 AND viewer_id=$2', [other.user_id, me.id])) throw notFound('Conversation not found.');
  if (other.role === 'caregiver' && (await hiddenSeekerGhostIds(me.id)).has(other.user_id)) throw notFound('Conversation not found.');
  // Email only for the first unread message, so a busy conversation doesn't flood an inbox.
  const hadUnread = await em.one(
    `SELECT 1 FROM messages m JOIN conversation_participants p ON p.conversation_id=m.conversation_id AND p.user_id=$2
      WHERE m.conversation_id=$1 AND m.sender_id<>$2 AND (p.last_read_at IS NULL OR m.created_at > p.last_read_at) LIMIT 1`,
    [conv.id, other.user_id]);
  const msg = await em.tx(async c => {
    const m = (await c.query('INSERT INTO messages (conversation_id, sender_id, body) VALUES ($1,$2,$3) RETURNING *', [conv.id, me.id, body])).rows[0];
    await c.query('UPDATE conversations SET last_message_at=now() WHERE id=$1', [conv.id]);
    await c.query('UPDATE conversation_participants SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2', [conv.id, me.id]);
    return m;
  });
  // A message to a ghost account: kept for the Super Admins, who answer it in Admin → Ghost accounts.
  if (me.role === 'employer' && await isSeekerGhost(other.user_id)) await recordGhostEvent({ ghostId: other.user_id, accountId: me.id, kind: 'messaged', detail: { conversationId: conv.id, messageId: msg.id } });
  if (me.role === 'caregiver' && await isGhost(other.user_id)) await recordGhostEvent({ ghostId: other.user_id, accountId: me.id, kind: 'messaged', detail: { conversationId: conv.id, messageId: msg.id } });
  await notifySafe(other.role, other.user_id, { tpl: 'message.new', vars: { senderName: displayName(me.first_name, me.last_name), preview: body.slice(0, 140) }, link: `/dashboard#messages?c=${conv.id}`, email: !hadUnread });
  return msg;
}

const msgOut = (m, meId) => ({ id: m.id, body: m.body, createdAt: m.created_at, mine: m.sender_id === meId });

r.get('/conversations', member, async (req, res) => {
  const rows = await em.many(
    `SELECT c.id, c.job_id, c.last_message_at, j.title AS job_title, op.user_id AS other_id, op.role AS other_role,
            (SELECT body FROM messages WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 1) AS last_body,
            (SELECT count(*)::int FROM messages m WHERE m.conversation_id=c.id AND m.sender_id<>$1 AND (me.last_read_at IS NULL OR m.created_at > me.last_read_at)) AS unread,
            EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=$1 AND b.blocked_id=op.user_id) AS blocked_by_me
       FROM conversation_participants me JOIN conversations c ON c.id=me.conversation_id
       JOIN conversation_participants op ON op.conversation_id=c.id AND op.user_id<>$1
       LEFT JOIN jobs j ON j.id=c.job_id
      WHERE me.user_id=$1 AND NOT EXISTS (SELECT 1 FROM ghost_hidden gh WHERE gh.viewer_id=$1 AND gh.ghost_id=op.user_id)
      ORDER BY c.last_message_at DESC`, [req.user.id]);
  // Ghost job seekers this employer reported or was taken off the list for: gone from the inbox too.
  if (req.user.role === 'employer') {
    const gone = await hiddenSeekerGhostIds(req.user.id);
    if (gone.size) rows.splice(0, rows.length, ...rows.filter(x => !gone.has(x.other_id)));
  }
  const names = await memberNames(rows.map(x => x.other_id));
  res.json({
    results: rows.map(x => ({
      id: x.id, job: x.job_id ? { id: x.job_id, title: x.job_title } : null, lastMessageAt: x.last_message_at,
      lastMessage: x.last_body, unread: x.unread, blockedByMe: x.blocked_by_me,
      other: { id: x.other_id, role: x.other_role, name: nameOf(names.get(x.other_id)) },
    })),
  });
});

r.post('/conversations', member, requireVerified, messageLimiter, async (req, res) => {
  const b = parse(z.object({ recipientId: z.uuid(), jobId: z.uuid().optional(), body: zReqText(5000, 'Write a message.') }), req.body);
  const other = await findMember(b.recipientId);
  if (!other || other.id === req.user.id) throw notFound('That person could not be found.');
  if (await blocked(req.user.id, other.id)) throw forbidden("You can't message this person.");
  if (!(await canStart(req.user, other, b.jobId))) throw forbidden('You can message this person after you apply to one of their jobs or they invite you.');
  // One conversation per pair of people.
  let conv = await em.one(
    `SELECT c.* FROM conversations c JOIN conversation_participants a ON a.conversation_id=c.id AND a.user_id=$1
       JOIN conversation_participants b ON b.conversation_id=c.id AND b.user_id=$2 LIMIT 1`, [req.user.id, other.id]);
  if (!conv) {
    conv = await em.tx(async c => {
      const cv = (await c.query('INSERT INTO conversations (job_id) VALUES ($1) RETURNING *', [b.jobId || null])).rows[0];
      await c.query('INSERT INTO conversation_participants (conversation_id, user_id, role) VALUES ($1,$2,$3),($1,$4,$5)',
        [cv.id, req.user.id, req.user.role, other.id, other.role]);
      return cv;
    });
  }
  const msg = await sendMessage(conv, req.user, b.body);
  res.status(201).json({ conversationId: conv.id, message: msgOut(msg, req.user.id) });
});

r.get('/conversations/:id/messages', member, async (req, res) => {
  const conv = await participant(req.params.id, req.user.id);
  if (!conv) throw notFound('Conversation not found.');
  if (req.user.role === 'employer') {
    const gone = await hiddenSeekerGhostIds(req.user.id);
    if (gone.size && await em.one('SELECT 1 FROM conversation_participants WHERE conversation_id=$1 AND user_id = ANY($2)', [conv.id, [...gone]])) throw notFound('Conversation not found.');
  }
  if (await em.one('SELECT 1 FROM conversation_participants p JOIN ghost_hidden g ON g.ghost_id=p.user_id AND g.viewer_id=$2 WHERE p.conversation_id=$1', [conv.id, req.user.id])) throw notFound('Conversation not found.');
  const before = req.query.before ? Number(req.query.before) : null;
  const rows = await em.many(
    'SELECT * FROM messages WHERE conversation_id=$1 AND ($2::bigint IS NULL OR id < $2) ORDER BY id DESC LIMIT 50', [conv.id, before]);
  await em.query('UPDATE conversation_participants SET last_read_at=now() WHERE conversation_id=$1 AND user_id=$2', [conv.id, req.user.id]);
  const other = await em.one('SELECT user_id, role, last_read_at FROM conversation_participants WHERE conversation_id=$1 AND user_id<>$2', [conv.id, req.user.id]);
  const names = await memberNames([other.user_id]);
  res.json({
    other: { id: other.user_id, role: other.role, name: nameOf(names.get(other.user_id)), lastReadAt: other.last_read_at },
    messages: rows.reverse().map(m => msgOut(m, req.user.id)),
    hasMore: rows.length === 50,
  });
});

r.post('/conversations/:id/messages', member, requireVerified, messageLimiter, async (req, res) => {
  const { body } = parse(z.object({ body: zReqText(5000, 'Write a message.') }), req.body);
  const conv = await participant(req.params.id, req.user.id);
  if (!conv) throw notFound('Conversation not found.');
  const msg = await sendMessage(conv, req.user, body);
  res.status(201).json({ message: msgOut(msg, req.user.id) });
});

// ---------- Blocking and reporting ----------
r.get('/blocks', member, async (req, res) => {
  const rows = await em.many('SELECT blocked_id, created_at FROM blocks WHERE blocker_id=$1 ORDER BY created_at DESC', [req.user.id]);
  const names = await memberNames(rows.map(x => x.blocked_id));
  res.json({ results: rows.map(x => ({ id: x.blocked_id, name: nameOf(names.get(x.blocked_id)), blockedAt: x.created_at })) });
});
r.put('/blocks/:userId', member, async (req, res) => {
  if (req.params.userId === req.user.id) throw badRequest("You can't block yourself.");
  const names = await memberNames([req.params.userId]).catch(() => new Map());
  if (!names.has(req.params.userId)) throw notFound();
  await em.query('INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.user.id, req.params.userId]);
  await audit(req, 'user.block', 'account', req.params.userId);
  res.json({ blocked: true });
});
r.delete('/blocks/:userId', member, async (req, res) => {
  await em.query('DELETE FROM blocks WHERE blocker_id=$1 AND blocked_id=$2', [req.user.id, req.params.userId]).catch(() => {});
  res.json({ blocked: false });
});

/** Reports go to the Admin project, where staff review them. */
r.post('/reports', requireAuth, async (req, res) => {
  const b = parse(z.object({
    targetType: z.enum(['user', 'job', 'message']),
    targetId: z.string().min(1).max(64),
    reason: z.enum(['scam', 'harassment', 'inappropriate', 'fake_profile', 'safety', 'discrimination', 'other'], { message: 'Choose a reason.' }),
    details: zReqText(2000, 'Tell us what happened.').refine(s => s.length >= 10, 'Tell us a little more (at least 10 characters).'),
  }), req.body);
  // Work out which account is being reported, and check the reporter could see the thing they report.
  // A listing from another job site has no employer account here: the report is about the listing itself.
  let accountId = null, excerpt = null, found = false;
  if (b.targetType === 'user') found = !!(accountId = (await findMember(b.targetId))?.id);
  else if (b.targetType === 'job') {
    const j = /^[0-9a-f-]{36}$/i.test(b.targetId) ? await em.one('SELECT employer_id FROM jobs WHERE id=$1', [b.targetId]) : null;
    found = !!j; accountId = j?.employer_id ?? null;
  } else {
    const m = await em.one('SELECT m.sender_id, m.body FROM messages m JOIN conversation_participants p ON p.conversation_id=m.conversation_id WHERE m.id=$1 AND p.user_id=$2 AND m.sender_id<>$2',
      [Number(b.targetId) || 0, req.user.id]);
    found = !!(accountId = m?.sender_id);
    excerpt = m?.body?.slice(0, 2000) ?? null;
  }
  if (!found) throw notFound("We couldn't find what you're reporting.");
  // Reporting a ghost account: it is hidden from the reporter at once and they are marked safe (services/ghost.js).
  if (accountId && req.user.role === 'employer' && await isSeekerGhost(accountId)) await seekerGhostReported({ ghostId: accountId, reporterId: req.user.id, targetType: b.targetType, reason: b.reason });
  if (accountId && await isGhost(accountId)) await ghostReported({ ghostId: accountId, reporterId: req.user.id, targetType: b.targetType, targetId: b.targetId, reason: b.reason });
  const admin = db.admin;
  try {
    if (await admin.one("SELECT 1 FROM reports WHERE reporter_id=$1 AND target_type=$2 AND target_id=$3 AND status IN ('open','reviewing')", [req.user.id, b.targetType, b.targetId])) {
      throw conflict("You've already reported this. Our team is reviewing it.");
    }
    const rep = await admin.one(
      `INSERT INTO reports (reporter_id, reporter_role, target_type, target_id, reported_account_id, reason, details, message_excerpt)
       VALUES ($1,$2,$3,$4,(SELECT id FROM accounts WHERE id=$5),$6,$7,$8) RETURNING id`,
      [req.user.id, req.user.role, b.targetType, b.targetId, accountId, b.reason, b.details, excerpt]);
    await audit(req, 'report.create', 'report', String(rep.id), { targetType: b.targetType });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(503, "We couldn't send your report right now. Please try again in a minute.");
  }
  res.status(201).json({ ok: true });
});

// ---------- Notifications (member's own project) ----------
// Reminders whose time has come are delivered on these polls too, so they ring on time while the site is open.
const dueReminders = req => (['caregiver', 'employer'].includes(req.user.role) ? deliverDueReminders(req.user.role, req.user.id).catch(() => 0) : 0);
r.get('/notifications', requireAuth, async (req, res) => {
  const { pageSize, offset } = paging(req.query);
  const u = userDb(req.user.role);
  await dueReminders(req);
  const alarms = await alarmSettings();
  const rows = await u.many(
    `SELECT id, type, title, body, link, read_at, created_at FROM notifications WHERE user_id=$1 AND ($2::boolean IS NOT TRUE OR read_at IS NULL)
      ORDER BY created_at DESC LIMIT $3 OFFSET $4`, [req.user.id, req.query.unread === 'true', pageSize, offset]);
  const { n } = await u.one('SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND read_at IS NULL', [req.user.id]);
  // alarm: whether this type rings the pop-up alarm (Admin → Templates decides); sound: whether the alarm plays a chime.
  res.json({ unread: n, sound: alarms.sound, results: rows.map(x => ({ id: x.id, type: x.type, title: x.title, body: x.body, link: x.link, read: !!x.read_at, createdAt: x.created_at, alarm: alarms.types.has(x.type) })) });
});
r.get('/notifications/unread-count', requireAuth, async (req, res) => {
  await dueReminders(req);
  const { n } = await userDb(req.user.role).one('SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND read_at IS NULL', [req.user.id]);
  const { m } = await em.one(
    `SELECT count(*)::int AS m FROM messages msg JOIN conversation_participants p ON p.conversation_id=msg.conversation_id AND p.user_id=$1
      WHERE msg.sender_id<>$1 AND (p.last_read_at IS NULL OR msg.created_at > p.last_read_at)`, [req.user.id]);
  res.json({ notifications: n, messages: m });
});
r.post('/notifications/read', requireAuth, async (req, res) => {
  const b = parse(z.object({ ids: z.array(z.number().int()).max(200).optional(), all: z.boolean().optional() }), req.body);
  const u = userDb(req.user.role);
  if (b.all) await u.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL', [req.user.id]);
  else if (b.ids?.length) await u.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND id = ANY($2) AND read_at IS NULL', [req.user.id, b.ids]);
  res.json({ ok: true });
});

// ---------- Reviews ----------
r.post('/reviews', member, requireVerified, async (req, res) => {
  const b = parse(z.object({ applicationId: z.uuid(), rating: z.number().int().min(1, 'Choose 1 to 5 stars.').max(5), body: zText(2000).optional() }), req.body);
  // Only the two people on an accepted application can review each other.
  const app = await em.one("SELECT a.id, a.caregiver_id, j.employer_id FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=$1 AND a.status='accepted'", [b.applicationId]);
  if (!app || ![app.caregiver_id, app.employer_id].includes(req.user.id)) throw forbidden('You can review someone after a job between you was accepted.');
  const subjectIsCaregiver = req.user.id === app.employer_id;
  const subject = subjectIsCaregiver ? app.caregiver_id : app.employer_id;
  await em.query('INSERT INTO reviews (reviewer_id, reviewer_role, subject_id, application_id, rating, body) VALUES ($1,$2,$3,$4,$5,$6)',
    [req.user.id, req.user.role, subject, app.id, b.rating, b.body || null])
    .catch(e => { if (e.code === '23505') throw conflict("You've already reviewed this job."); throw e; });
  await notifySafe(subjectIsCaregiver ? 'caregiver' : 'employer', subject, { tpl: 'review.new', vars: { rating: b.rating } });
  res.status(201).json({ ok: true });
});
r.get('/users/:id/reviews', async (req, res) => {
  const rows = await em.many('SELECT reviewer_id, rating, body, created_at FROM reviews WHERE subject_id=$1 ORDER BY created_at DESC LIMIT 50', [req.params.id]).catch(() => []);
  const names = await memberNames(rows.map(x => x.reviewer_id));
  res.json({ results: rows.map(x => ({ rating: x.rating, body: x.body, createdAt: x.created_at, by: nameOf(names.get(x.reviewer_id)) })) });
});

// ---------- Public lookups (Website project) ----------
r.get('/geo/zip/:zip', async (req, res) => {
  if (!/^\d{5}$/.test(req.params.zip)) throw badRequest('Enter a 5-digit ZIP code.');
  const z = await lookupZip(req.params.zip);
  if (!z) throw notFound("We couldn't find that ZIP code.");
  res.json({ zip: z.zip, city: z.city, state: z.state, lat: z.lat, lng: z.lng });
});

r.get('/meta', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=3600');   // same for everyone: the edge keeps it 5 minutes
  const [map, limits, cats, types, ann, intro] = await Promise.all([
    getSetting('map'), getSetting('invitation_limits'),
    db.website.many('SELECT slug, name FROM care_categories WHERE active ORDER BY sort_order, name').catch(() => []),
    db.website.many('SELECT slug, name FROM job_categories WHERE active ORDER BY sort_order, name').catch(() => []),
    db.website.many("SELECT id, title, body, link, audience, updated_at FROM announcements WHERE published AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now()) ORDER BY starts_at DESC LIMIT 5").catch(() => []),
    getSetting('intro_offer').catch(() => null),
  ]);
  res.json({
    careCategories: CARE_CATEGORIES, employmentTypes: EMPLOYMENT_TYPES, days: DAYS, slots: SLOTS,
    categories: cats, jobCategories: types, announcements: ann,
    map: { provider: config.googleMapsKey ? 'google' : 'openstreetmap', googleMapsKey: config.googleMapsKey || null, defaultRadius: map.default_radius, maxRadius: map.max_radius, radiusOptions: map.radius_options },
    invitationLimits: { free: limits.free, paid: limits.paid, windowDays: limits.window_days },
    // The free introductory period, shown on the pricing page and in accounts. Paid features are never switched on here.
    introOffer: intro?.enabled && intro.free_until >= new Date().toISOString().slice(0, 10)
      ? { freeUntil: intro.free_until, noticeDays: intro.notice_days, futureEmployerMonthlyUsd: intro.future_employer_monthly_usd, futurePlanNote: intro.future_plan_note || '' }
      : null,
  });
});

export default r;
