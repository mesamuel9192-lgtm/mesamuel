import { db } from '../db.js';
import { getSetting } from './settings.js';

/** 'paid' if the employer has a paid subscription active right now, else 'free'. Subscriptions: Employer project. */
export async function currentPlan(employerId, client = db.employer) {
  const r = (await client.query(
    `SELECT plan, ends_at FROM subscriptions WHERE employer_id=$1 AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
      ORDER BY (plan='paid') DESC, starts_at DESC LIMIT 1`, [employerId])).rows[0];
  return { plan: r?.plan || 'free', endsAt: r?.ends_at || null };
}

/** How many invitations this employer may still send in the current window (limits: Website project). */
export async function invitationQuota(employerId, client = db.employer) {
  const limits = await getSetting('invitation_limits');
  const { plan } = await currentPlan(employerId, client);
  const limit = limits[plan];
  const q = (await client.query(
    'SELECT count(*)::int AS n, min(created_at) AS oldest FROM invitations WHERE employer_id=$1 AND created_at > now() - make_interval(days => $2)',
    [employerId, limits.window_days])).rows[0];
  const resetsAt = q.oldest ? new Date(new Date(q.oldest).getTime() + limits.window_days * 86_400_000) : null;
  return { plan, limit, used: q.n, remaining: Math.max(0, limit - q.n), windowDays: limits.window_days, nextSlotAt: q.n >= limit ? resetsAt : null };
}
