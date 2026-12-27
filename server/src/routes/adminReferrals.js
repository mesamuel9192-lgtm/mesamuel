// Admin → Referrals (permission referrals.manage; the program settings: Super Admin only).
// Referral data lives in the Job Seeker project; every admin decision is written to the Admin audit log and,
// for rewards, to referral_reward_events next to the reward.
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { parse, notFound, badRequest, conflict, zText } from '../lib/http.js';
import { requirePermission, requireSuperAdmin } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { notifySafe } from '../services/notify.js';
import { setSetting } from '../services/settings.js';
import { programSettings, SETTING, QUALIFY_ON, REWARD_TYPES, PROGRAM_DEFAULTS } from '../services/referrals.js';

const r = Router();
const js = db.jobseeker;
r.use(requirePermission('referrals.manage'));

const LIST_SQL = `
  SELECT r.id, r.code, r.registered_at, r.profile_completed_at, r.first_applied_at, r.applications, r.qualified_at,
         r.flags, r.review_status, r.review_note, r.reviewed_at, r.last_activity, r.last_activity_at, i.created_at AS invited_at,
         a.id AS referrer_id, a.first_name AS referrer_first, a.last_name AS referrer_last, a.email AS referrer_email, a.status AS referrer_status,
         b.id AS referred_id, b.first_name AS referred_first, b.last_name AS referred_last, b.email AS referred_email, b.status AS referred_status,
         host(b.registration_ip) AS referred_ip, w.id AS reward_id, w.status AS reward_status, w.amount AS reward_amount
    FROM referrals r JOIN users a ON a.id=r.referrer_id JOIN users b ON b.id=r.referred_id
    LEFT JOIN referral_invites i ON i.id=r.invite_id LEFT JOIN referral_rewards w ON w.referral_id=r.id`;

function listWhere(q) {
  const where = [], vals = [];
  const add = (sql, v) => { vals.push(v); where.push(sql.replaceAll('?', `$${vals.length}`)); };
  const term = String(q.q || '').trim().slice(0, 100);
  if (term) add("(r.code = upper(?) OR a.email ILIKE '%' || ? || '%' OR b.email ILIKE '%' || ? || '%' OR (a.first_name || ' ' || a.last_name) ILIKE '%' || ? || '%' OR (b.first_name || ' ' || b.last_name) ILIKE '%' || ? || '%')", term);
  if (q.filter === 'flagged') where.push("r.review_status='flagged'");
  if (q.filter === 'qualified') where.push('r.qualified_at IS NOT NULL');
  if (q.filter === 'rejected') where.push("r.review_status='rejected'");
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', vals };
}

r.get('/overview', async (_req, res) => {
  const [t, w, top, days] = await Promise.all([
    js.one(`SELECT (SELECT count(*)::int FROM referral_codes) AS codes, (SELECT count(*)::int FROM referral_invites) AS invites,
                   count(*)::int AS registered, count(profile_completed_at)::int AS profile_completed,
                   count(first_applied_at)::int AS applied, coalesce(sum(applications),0)::int AS applications,
                   count(qualified_at)::int AS qualified, count(*) FILTER (WHERE review_status='flagged')::int AS flagged,
                   count(*) FILTER (WHERE review_status='rejected')::int AS rejected
              FROM referrals`),
    js.many('SELECT status, count(*)::int AS n, coalesce(sum(amount),0)::int AS points FROM referral_rewards GROUP BY status'),
    js.many(`SELECT u.id, u.first_name, u.last_name, u.email, count(*)::int AS referrals, count(r.qualified_at)::int AS qualified
               FROM referrals r JOIN users u ON u.id=r.referrer_id GROUP BY u.id ORDER BY referrals DESC LIMIT 10`),
    js.many(`SELECT to_char(d, 'YYYY-MM-DD') AS day, (SELECT count(*)::int FROM referrals WHERE registered_at::date = d) AS registered
               FROM generate_series(current_date - 29, current_date, interval '1 day') AS d ORDER BY d`),
  ]);
  res.json({ program: await programSettings(), totals: t, rewards: w, topReferrers: top, last30Days: days });
});

r.get('/', async (req, res) => {
  const { sql, vals } = listWhere(req.query);
  const rows = await js.many(`${LIST_SQL} ${sql} ORDER BY r.registered_at DESC LIMIT 300`, vals);
  res.json({ results: rows });
});

const idParam = v => { const n = Number(v); if (!Number.isSafeInteger(n) || n < 1) throw notFound(); return n; };

r.post('/:id/review', async (req, res) => {
  const id = idParam(req.params.id);
  const b = parse(z.object({ action: z.enum(['clear', 'reject']), note: zText(500).optional() }), req.body);
  if (b.action === 'reject' && !b.note) throw badRequest('Write why this referral is rejected.', { note: 'Write a reason.' });
  const status = b.action === 'clear' ? 'cleared' : 'rejected';
  const ref = await js.one(
    'UPDATE referrals SET review_status=$2, review_note=$3, reviewed_by=$4, reviewed_at=now() WHERE id=$1 RETURNING id, review_status',
    [id, status, b.note || null, req.admin.id]);
  if (!ref) throw notFound('Referral not found.');
  if (status === 'rejected') {
    // Its reward (if any, and not yet decided) is rejected with it.
    const w = await js.one(
      "UPDATE referral_rewards SET status='rejected', decided_by=$2, decided_at=now(), decision_note=$3 WHERE referral_id=$1 AND status='pending' RETURNING id",
      [ref.id, req.admin.id, b.note]);
    if (w) await js.query("INSERT INTO referral_reward_events (reward_id, action, actor_type, actor_id, note) VALUES ($1,'rejected','admin',$2,$3)", [w.id, req.admin.id, `Referral rejected: ${b.note}`]);
  }
  await audit(req, `admin.referral_${b.action}`, 'referral', ref.id, { note: b.note || null });
  res.json({ ok: true, reviewStatus: ref.review_status });
});

r.get('/rewards', async (req, res) => {
  const status = ['pending', 'approved', 'rejected', 'expired'].includes(req.query.status) ? req.query.status : 'pending';
  const rows = await js.many(
    `SELECT w.*, r.code, r.flags, r.review_status, r.qualified_at,
            a.first_name AS referrer_first, a.last_name AS referrer_last, a.email AS referrer_email, a.status AS referrer_status,
            b.first_name AS referred_first, b.last_name AS referred_last, b.email AS referred_email, b.status AS referred_status,
            (SELECT json_agg(json_build_object('action', e.action, 'actorType', e.actor_type, 'note', e.note, 'at', e.created_at) ORDER BY e.created_at)
               FROM referral_reward_events e WHERE e.reward_id=w.id) AS history
       FROM referral_rewards w JOIN referrals r ON r.id=w.referral_id JOIN users a ON a.id=w.user_id JOIN users b ON b.id=r.referred_id
      WHERE w.status=$1 ORDER BY w.created_at ${status === 'pending' ? 'ASC' : 'DESC'} LIMIT 300`, [status]);
  res.json({ results: rows });
});

r.post('/rewards/:id', async (req, res) => {
  const id = idParam(req.params.id);
  const b = parse(z.object({ action: z.enum(['approve', 'reject']), note: zText(500).optional() }), req.body);
  if (b.action === 'reject' && !b.note) throw badRequest('Write why this reward is rejected.', { note: 'Write a reason.' });
  const w = await js.one(
    `SELECT w.*, r.review_status, a.status AS referrer_status FROM referral_rewards w
       JOIN referrals r ON r.id=w.referral_id JOIN users a ON a.id=w.user_id WHERE w.id=$1`, [id]);
  if (!w) throw notFound('Reward not found.');
  if (w.status !== 'pending') throw conflict(`This reward is already ${w.status}.`);
  if (b.action === 'approve') {
    if (w.review_status === 'flagged') throw conflict('This referral has a warning. Review it first (Clear or Reject) in the Referrals list.');
    if (w.review_status === 'rejected') throw conflict('This referral was rejected.');
    if (w.referrer_status !== 'active') throw conflict("The member's account isn't active, so the reward can't be approved.");
    if (w.expires_at && new Date(w.expires_at) < new Date()) throw conflict('This reward has expired.');
  }
  const status = b.action === 'approve' ? 'approved' : 'rejected';
  const done = await js.one(
    "UPDATE referral_rewards SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1 AND status='pending' RETURNING id",
    [w.id, status, req.admin.id, b.note || null]);
  if (!done) throw conflict('Someone else decided this reward a moment ago.');
  await js.query('INSERT INTO referral_reward_events (reward_id, action, actor_type, actor_id, note) VALUES ($1,$2,$3,$4,$5)', [w.id, status, 'admin', req.admin.id, b.note || null]);
  await audit(req, `admin.referral_reward_${b.action}`, 'referral_reward', w.id, { amount: w.amount, type: w.reward_type, note: b.note || null });
  await notifySafe('caregiver', w.user_id, {
    tpl: 'referral.reward', vars: { result: status, amount: `${w.amount} ${w.reward_type}`, note: status === 'rejected' ? b.note : '' }, link: '/dashboard#refer',
  });
  res.json({ ok: true });
});

// ---------- CSV export ----------
const cell = v => {
  let s = v == null ? '' : v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join(' ') : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;       // spreadsheets must not run a cell as a formula
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
const csv = (heads, rows) => [heads.join(','), ...rows.map(r => r.map(cell).join(','))].join('\r\n') + '\r\n';

r.get('/export.csv', async (req, res) => {
  const kind = req.query.kind === 'rewards' ? 'rewards' : 'referrals';
  let body;
  if (kind === 'rewards') {
    const rows = await js.many(
      `SELECT w.id, w.created_at, w.status, w.reward_type, w.amount, w.campaign, w.expires_at, w.decided_at, w.decision_note, r.code, a.email AS member_email
         FROM referral_rewards w JOIN referrals r ON r.id=w.referral_id JOIN users a ON a.id=w.user_id ORDER BY w.created_at DESC LIMIT 50000`);
    body = csv(['Reward id', 'Created', 'Status', 'Type', 'Amount', 'Campaign', 'Expires', 'Decided', 'Decision note', 'Code', 'Member email'],
      rows.map(x => [x.id, x.created_at, x.status, x.reward_type, x.amount, x.campaign, x.expires_at, x.decided_at, x.decision_note, x.code, x.member_email]));
  } else {
    const { sql, vals } = listWhere(req.query);
    const rows = await js.many(`${LIST_SQL} ${sql} ORDER BY r.registered_at DESC LIMIT 50000`, vals);
    body = csv(['Referral id', 'Code', 'Referrer', 'Referrer email', 'Friend', 'Friend email', 'Invited', 'Registered', 'Profile completed', 'First application', 'Applications', 'Qualified', 'Review', 'Flags', 'Reward', 'Reward amount'],
      rows.map(x => [x.id, x.code, `${x.referrer_first} ${x.referrer_last}`, x.referrer_email, `${x.referred_first} ${x.referred_last}`, x.referred_email, x.invited_at, x.registered_at,
        x.profile_completed_at, x.first_applied_at, x.applications, x.qualified_at, x.review_status, x.flags, x.reward_status, x.reward_amount]));
  }
  await audit(req, 'admin.referral_export', 'referral', null, { kind });
  res.set('Content-Disposition', `attachment; filename="skiledjob-${kind}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.type('text/csv').send(body);
});

// ---------- Program settings (Super Admin) ----------
const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-31.').nullable().optional();
const programSchema = z.object({
  enabled: z.boolean(),
  qualifyOn: z.enum(QUALIFY_ON),
  rewardType: z.enum(REWARD_TYPES),
  rewardAmount: z.number().int().min(1).max(100000),
  rewardNote: zText(300).optional(),
  maxRewardsPerUser: z.number().int().min(1).max(10000),
  startsAt: zDay, endsAt: zDay,
  rewardExpiresDays: z.number().int().min(0).max(3650),
  campaign: zText(80).optional(),
  invitesPerDay: z.number().int().min(1).max(100),
  maxReferralsPerDay: z.number().int().min(1).max(1000),
  flagSameNetwork: z.boolean(),
}).refine(b => !b.startsAt || !b.endsAt || b.startsAt <= b.endsAt, { message: 'The end date must be on or after the start date.', path: ['endsAt'] });

r.put('/program', requireSuperAdmin, async (req, res) => {
  const b = parse(programSchema, req.body);
  const value = { ...PROGRAM_DEFAULTS, ...b, rewardNote: b.rewardNote || '', campaign: b.campaign || '', startsAt: b.startsAt || null, endsAt: b.endsAt || null };
  await setSetting(SETTING, value, req.admin.id);
  await audit(req, 'admin.referral_program_update', 'setting', SETTING, value);
  res.json({ program: value });
});

export default r;
