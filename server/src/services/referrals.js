// Invite friends (Job Seeker project). Rules:
//  - Every job seeker has one code. A friend is linked to the code's owner only when they create a job seeker account
//    with it, after confirming their email code; never on a click. One person can be referred once (unique referred_id).
//  - The code comes from the browser, but the backend decides: unknown codes, your own code, and blocked referrers
//    are ignored. Progress (profile completed, applications) is recorded only from the backend's own events.
//  - Rewards exist only when the program is switched on (Admin → Referrals, Super Admin). A reward is created when a
//    referral qualifies, starts "pending", and a person approves or rejects it. One reward per referral, a maximum per
//    member, and every change is written to referral_reward_events (plus the Admin audit log for admin decisions).
//  - Sign-ups from the referrer's own network, or many sign-ups in a day, are flagged for a person to review: a shared
//    network alone does not prove fraud, so nothing is rejected automatically.
import crypto from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import { getSetting } from './settings.js';
import { displayName } from './present.js';
import { notifySafe } from './notify.js';
import { sha256 } from '../lib/crypto.js';

const js = () => db.jobseeker;
export const SETTING = 'referral_program';
export const CODE_RE = /^[A-Z0-9]{8}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0 or 1: easy to read out loud
export const QUALIFY_ON = ['registered', 'profile_completed', 'applied'];
export const REWARD_TYPES = ['points'];         // only rewards the platform really gives
export const INVITE_REPEAT_DAYS = 30;            // the same friend is not emailed again by the same member within this

export const PROGRAM_DEFAULTS = Object.freeze({
  enabled: false,              // rewards off: tracking still works
  qualifyOn: 'profile_completed',
  rewardType: 'points',
  rewardAmount: 100,
  rewardNote: '',              // the admin's words for members: what the reward is for
  maxRewardsPerUser: 20,
  startsAt: null,              // ISO date: referrals registered from this day
  endsAt: null,                // ISO date: up to and including this day
  rewardExpiresDays: 365,      // 0 = never
  campaign: '',
  invitesPerDay: 10,           // email invitations per member per 24 hours
  maxReferralsPerDay: 10,      // more sign-ups than this for one member in 24 hours are flagged
  flagSameNetwork: true,
});

export async function programSettings() {
  const saved = (await getSetting(SETTING).catch(() => null)) || {};
  return { ...PROGRAM_DEFAULTS, ...saved };
}

const dayStart = d => (d ? new Date(`${d}T00:00:00Z`) : null);
const dayEnd = d => (d ? new Date(`${d}T23:59:59.999Z`) : null);
/** True when a referral registered at `at` falls inside the campaign dates. */
export function inCampaign(p, at = new Date()) {
  const s = dayStart(p.startsAt), e = dayEnd(p.endsAt);
  return (!s || at >= s) && (!e || at <= e);
}

export const referralLink = code => `${config.appUrl.replace(/\/$/, '')}/register?ref=${code}`;
export const maskEmail = email => {
  const [user, domain] = String(email).split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
};
export const emailHash = email => sha256(`referral:${String(email).trim().toLowerCase()}`);

function newCode() {
  let s = '';
  for (const b of crypto.randomBytes(8)) s += ALPHABET[b % ALPHABET.length];
  return s;
}

/** The member's code, made the first time it is asked for. */
export async function ensureCode(userId, client = js()) {
  const have = await client.one('SELECT code FROM referral_codes WHERE user_id=$1', [userId]);
  if (have) return have.code;
  for (let i = 0; i < 5; i++) {
    const row = await client.one(
      'INSERT INTO referral_codes (user_id, code) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING code', [userId, newCode()]);
    if (row) return row.code;
    const again = await client.one('SELECT code FROM referral_codes WHERE user_id=$1', [userId]);
    if (again) return again.code; // made at the same moment by another request
  }
  throw new Error('Could not make a referral code.');
}

const statusOf = r => (r.review_status === 'rejected' ? 'rejected' : r.qualified_at ? 'qualified' : r.profile_completed_at ? 'profile_completed' : 'registered');

/**
 * A new job seeker account was created with a code (after the email code was confirmed).
 * Returns the referral id, or null when the code doesn't count. Never throws for a bad code.
 */
/** A referral code that belongs to an active job seeker (Invite friends). */
export async function codeExists(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!CODE_RE.test(c)) return false;
  return !!(await js().one(
    `SELECT 1 FROM referral_codes rc JOIN users u ON u.id=rc.user_id WHERE rc.code=$1 AND u.status='active'`, [c]));
}

export async function attachReferral({ referredId, code, email, ip }) {
  const c = String(code || '').trim().toUpperCase();
  if (!CODE_RE.test(c)) return null;
  const p = await programSettings();
  const owner = await js().one(
    `SELECT rc.user_id, u.status FROM referral_codes rc JOIN users u ON u.id=rc.user_id
      JOIN caregiver_profiles cp ON cp.user_id=u.id WHERE rc.code=$1`, [c]);
  if (!owner || owner.user_id === referredId || owner.status !== 'active') return null;

  const flags = [];
  if (p.flagSameNetwork && ip) {
    const same = await js().one(
      `SELECT 1 AS hit FROM users WHERE id=$1 AND host(registration_ip) = $2
        UNION ALL SELECT 1 FROM sessions WHERE user_id=$1 AND host(ip) = $2 LIMIT 1`, [owner.user_id, String(ip)]);
    if (same) flags.push('same_network');
  }
  const today = await js().one("SELECT count(*)::int AS n FROM referrals WHERE referrer_id=$1 AND registered_at > now() - interval '24 hours'", [owner.user_id]);
  if (today.n + 1 > p.maxReferralsPerDay) flags.push('many_in_a_day');
  const invite = email ? await js().one(
    "SELECT id FROM referral_invites WHERE referrer_id=$1 AND email_hash=$2 AND status='sent' ORDER BY created_at DESC LIMIT 1",
    [owner.user_id, emailHash(email)]) : null;

  const id = await js().tx(async t => {
    const row = (await t.query(
      `INSERT INTO referrals (referrer_id, referred_id, code, invite_id, flags, review_status)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (referred_id) DO NOTHING RETURNING id`,
      [owner.user_id, referredId, c, invite?.id || null, flags, flags.length ? 'flagged' : 'ok'])).rows[0];
    if (!row) return null;
    if (invite) await t.query("UPDATE referral_invites SET status='registered' WHERE id=$1", [invite.id]);
    return row.id;
  });
  if (id) await maybeQualify(id);
  return id;
}

/** The referred member's profile has skills, weekly availability and a place: the same rule as job matching. */
async function profileComplete(userId) {
  const r = await js().one(
    "SELECT cardinality(skills) > 0 AND availability <> '{}'::jsonb AND location_id IS NOT NULL AS ok FROM caregiver_profiles WHERE user_id=$1", [userId]);
  return !!r?.ok;
}

/** Called after the referred member saves their profile. Cheap when they weren't referred. */
export async function profileSaved(userId) {
  const ref = await js().one('SELECT id, profile_completed_at FROM referrals WHERE referred_id=$1', [userId]);
  if (!ref || ref.profile_completed_at || !(await profileComplete(userId))) return;
  await js().query(
    "UPDATE referrals SET profile_completed_at=now(), last_activity='profile_completed', last_activity_at=now() WHERE id=$1 AND profile_completed_at IS NULL", [ref.id]);
  await maybeQualify(ref.id);
}

/** Called after the referred member applies to a job on SkiledJob. */
export async function applied(userId) {
  const ref = await js().one(
    `UPDATE referrals SET applications = applications + 1, first_applied_at = coalesce(first_applied_at, now()),
            last_activity='applied', last_activity_at=now() WHERE referred_id=$1 RETURNING id`, [userId]);
  if (ref) await maybeQualify(ref.id);
}

/** Mark the referral qualified when it meets the rule, then create its reward if the program allows one. */
export async function maybeQualify(referralId) {
  const p = await programSettings();
  const r = await js().one('SELECT * FROM referrals WHERE id=$1', [referralId]);
  if (!r || r.qualified_at || r.review_status === 'rejected') return null;
  const met = p.qualifyOn === 'registered' || (p.qualifyOn === 'profile_completed' && r.profile_completed_at) || (p.qualifyOn === 'applied' && r.first_applied_at);
  if (!met) return null;
  const q = await js().one('UPDATE referrals SET qualified_at=now() WHERE id=$1 AND qualified_at IS NULL RETURNING *', [referralId]);
  if (!q) return null;
  const reward = await createReward(q, p);
  const friend = await js().one('SELECT first_name, last_name FROM users WHERE id=$1', [q.referred_id]);
  await notifySafe('caregiver', q.referrer_id, {
    tpl: 'referral.qualified',
    vars: { friendName: friend ? displayName(friend.first_name, friend.last_name) : 'Your friend', reward: reward ? ' Your reward is waiting for review.' : '' },
    link: '/dashboard#refer',
  });
  return q;
}

/** A pending reward for a qualified referral, if the program is on, the dates fit and the member is under the maximum. */
async function createReward(ref, p) {
  if (!p.enabled || !REWARD_TYPES.includes(p.rewardType) || !(p.rewardAmount > 0)) return null;
  if (!inCampaign(p, new Date(ref.registered_at))) return null;
  return js().tx(async t => {
    const one = async (q, v) => (await t.query(q, v)).rows[0] || null;
    // Lock the referrer's row so two qualifications at once can't both pass the maximum.
    const u = await one('SELECT status FROM users WHERE id=$1 FOR UPDATE', [ref.referrer_id]);
    if (u?.status !== 'active') return null;
    const have = await one("SELECT count(*)::int AS n FROM referral_rewards WHERE user_id=$1 AND status <> 'rejected'", [ref.referrer_id]);
    if (have.n >= p.maxRewardsPerUser) return null;
    const expires = p.rewardExpiresDays > 0 ? new Date(Date.now() + p.rewardExpiresDays * 86_400_000) : null;
    const w = await one(
      `INSERT INTO referral_rewards (referral_id, user_id, reward_type, amount, campaign, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (referral_id) DO NOTHING RETURNING id`,
      [ref.id, ref.referrer_id, p.rewardType, p.rewardAmount, p.campaign || null, expires]);
    if (w) await t.query("INSERT INTO referral_reward_events (reward_id, action, actor_type) VALUES ($1,'created','system')", [w.id]);
    return w;
  });
}

/** Rewards past their expiry date (pending or approved) become expired. Run by the daily maintenance. */
export async function expireRewards() {
  const rows = await js().many(
    `UPDATE referral_rewards SET status='expired' WHERE status IN ('pending','approved') AND expires_at IS NOT NULL AND expires_at < now()
      RETURNING id`);
  for (const r of rows) await js().query("INSERT INTO referral_reward_events (reward_id, action, actor_type, note) VALUES ($1,'expired','system','Past its expiry date')", [r.id]);
  return { expired: rows.length };
}

/** Everything the member's "Invite friends" page shows: their own code, counts and history, nothing private about friends. */
export async function memberSummary(userId) {
  const code = await ensureCode(userId);
  const p = await programSettings();
  const [refs, invites, rewards] = await Promise.all([
    js().many(
      `SELECT r.*, u.first_name, u.last_name, u.status AS friend_status, i.created_at AS invited_at
         FROM referrals r JOIN users u ON u.id=r.referred_id LEFT JOIN referral_invites i ON i.id=r.invite_id
        WHERE r.referrer_id=$1 ORDER BY r.registered_at DESC LIMIT 500`, [userId]),
    js().many('SELECT id, email_hint, status, created_at FROM referral_invites WHERE referrer_id=$1 ORDER BY created_at DESC LIMIT 200', [userId]),
    js().many(
      `SELECT w.id, w.reward_type, w.amount, w.status, w.expires_at, w.created_at, w.decided_at, w.decision_note, u.first_name, u.last_name, u.status AS friend_status
         FROM referral_rewards w JOIN referrals r ON r.id=w.referral_id JOIN users u ON u.id=r.referred_id
        WHERE w.user_id=$1 ORDER BY w.created_at DESC LIMIT 200`, [userId]),
  ]);
  const invitedCount = (await js().one('SELECT count(*)::int AS n FROM referral_invites WHERE referrer_id=$1', [userId])).n;
  // A friend's name: first name and last initial, only while their account is active.
  const friend = r => (r.friend_status === 'active' ? displayName(r.first_name, r.last_name) : 'A friend');
  const sum = st => rewards.filter(w => w.status === st).reduce((a, w) => a + w.amount, 0);
  return {
    code,
    link: referralLink(code),
    program: p.enabled ? {
      enabled: true, rewardType: p.rewardType, rewardAmount: p.rewardAmount, rewardNote: p.rewardNote || '',
      qualifyOn: p.qualifyOn, maxRewardsPerUser: p.maxRewardsPerUser, startsAt: p.startsAt, endsAt: p.endsAt,
      active: inCampaign(p), rewardExpiresDays: p.rewardExpiresDays,
    } : { enabled: false },
    invitesPerDay: p.invitesPerDay,
    stats: {
      invited: invitedCount,
      registered: refs.length,
      profileCompleted: refs.filter(r => r.profile_completed_at).length,
      applications: refs.reduce((a, r) => a + r.applications, 0),
      qualified: refs.filter(r => r.qualified_at).length,
      points: { approved: sum('approved'), pending: sum('pending') },
    },
    referrals: refs.map(r => ({
      id: Number(r.id), name: friend(r), invitedAt: r.invited_at, registeredAt: r.registered_at, status: statusOf(r),
      profileCompleted: !!r.profile_completed_at, applied: r.applications > 0, qualified: !!r.qualified_at,
      latestActivity: r.last_activity, latestAt: r.last_activity_at,
    })),
    invites: invites.map(i => ({ id: Number(i.id), email: i.email_hint, status: i.status, sentAt: i.created_at })),
    rewards: rewards.map(w => ({
      id: Number(w.id), type: w.reward_type, amount: w.amount, status: w.status, expiresAt: w.expires_at,
      createdAt: w.created_at, decidedAt: w.decided_at, note: w.status === 'rejected' ? w.decision_note : null,
      friend: friend(w),
    })),
  };
}
