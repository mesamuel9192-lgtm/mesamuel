import { pruneTraffic } from './services/traffic.js';
import { config } from './config.js';
import { db, PROJECTS_WITH_USERS } from './db.js';
import { getSetting } from './services/settings.js';
import { notifySafe } from './services/notify.js';
import { flushOutbox } from './services/sync.js';
import { reconcilePendingAccounts, reconcileActions } from './services/accounts.js';
import { runAlerts } from './services/alerts.js';
import { pruneSignups } from './services/signup.js';
import { expireRewards } from './services/referrals.js';

/**
 * Periodic housekeeping. Safe to run any number of times, and each part runs on its own,
 * so one unreachable project doesn't stop the work in the others.
 *  - deliver queued cross-project events (outbox) to the Admin project
 *  - finish or roll back registrations and admin actions interrupted by a failure
 *  - expire jobs and invitations; remind both sides before interviews and employers before deadlines
 *  - delete expired sessions and codes, and old data past its retention period
 *  - the automatic web job search (areas chosen in Admin → Web job search), then listings for areas people
 *    looked at, and delete expired ones
 */
export async function runMaintenance() {
  const out = {};
  const step = async (name, fn) => {
    try { out[name] = await fn(); } catch (e) { out[name] = { error: e.message }; console.error(`[maintenance] ${name} failed:`, e.message); }
  };

  for (const p of PROJECTS_WITH_USERS) await step(`outbox_${p}`, () => flushOutbox(db[p]));
  await step('pending_accounts', reconcilePendingAccounts);
  await step('pending_actions', reconcileActions);
  await step('jobs', expireJobs);
  await step('reminders', sendReminders);
  await step('alerts', runAlerts);
  await step('signups', pruneSignups);
  await step('referral_rewards', expireRewards);
  await step('retention', applyRetention);
  await step('traffic_retention', pruneTraffic);
  return out;
}

/**
 * The automatic web job search: areas not searched within a day, a few at a time, within about 30 seconds.
 * Only on the live site (NODE_ENV=production) unless AUTO_WEB_SEARCH=1: a developer's computer starting the server
 * must not spend the shared daily requests of the API key.
 */
async function expireJobs() {
  const em = db.employer;
  const jobsCfg = (await getSetting('jobs')) || { default_days_open: 60 };
  const expired = await em.many(
    `UPDATE jobs SET status='expired', updated_at=now()
      WHERE status IN ('published','paused') AND source_type='employer'
        AND ((deadline IS NOT NULL AND deadline < current_date)
          OR (deadline IS NULL AND published_at < now() - make_interval(days => $1)))
      RETURNING id, employer_id, title`, [jobsCfg.default_days_open]);
  for (const j of expired) {
    await em.query("INSERT INTO job_status_history (job_id, from_status, to_status, note) VALUES ($1,'published','expired','Deadline passed')", [j.id]);
    await notifySafe('employer', j.employer_id, { tpl: 'job.expired', vars: { jobTitle: j.title }, link: '/dashboard#jobs' });
  }
  const inv = await em.query("UPDATE invitations SET status='expired' WHERE status IN ('sent','viewed') AND expires_at < now()");
  return { expiredJobs: expired.length, expiredInvitations: inv.rowCount };
}

async function sendReminders() {
  const em = db.employer;
  const soon = await em.many(
    `UPDATE jobs SET expiry_reminded_at=now()
      WHERE status='published' AND expiry_reminded_at IS NULL AND deadline IS NOT NULL AND deadline <= current_date + 3 AND deadline >= current_date
      RETURNING employer_id, title, deadline`);
  for (const j of soon) {
    await notifySafe('employer', j.employer_id, { tpl: 'job.expiring', vars: { jobTitle: j.title, deadline: j.deadline }, link: '/dashboard#jobs' });
  }
  const interviews = await em.many(
    `UPDATE interviews i SET reminder_sent_at=now() FROM applications a JOIN jobs j ON j.id=a.job_id
      WHERE i.application_id=a.id AND i.status='scheduled' AND i.reminder_sent_at IS NULL
        AND i.scheduled_at BETWEEN now() AND now() + interval '24 hours'
      RETURNING i.employer_id, i.caregiver_id, i.scheduled_at, j.title`);
  for (const i of interviews) {
    const n = { tpl: 'interview.reminder', vars: { jobTitle: i.title, when: new Date(i.scheduled_at).toUTCString() }, link: '/dashboard#interviews' };
    await notifySafe('employer', i.employer_id, n);
    await notifySafe('caregiver', i.caregiver_id, n);
  }
  return { expiringReminders: soon.length, interviewReminders: interviews.length };
}

/** Retention periods are documented in docs/ARCHITECTURE.md. Audit logs and security events are kept. */
async function applyRetention() {
  const del = async (d, sql) => (await d.query(sql)).rowCount;
  const out = {};
  for (const p of PROJECTS_WITH_USERS) {
    const d = db[p];
    out[p] = {
      sessions: await del(d, "DELETE FROM sessions WHERE expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'"),
      codes: await del(d, "DELETE FROM verification_codes WHERE created_at < now() - interval '2 days'"),
      outbox: await del(d, "DELETE FROM outbox WHERE delivered_at < now() - interval '30 days'"),
    };
  }
  out.admin = {
    sessions: await del(db.admin, "DELETE FROM admin_sessions WHERE expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'"),
    ipIntel: await del(db.admin, "DELETE FROM ip_intel WHERE fetched_at < now() - interval '30 days'"),
    ipHistory: await del(db.admin, "DELETE FROM ip_history WHERE created_at < now() - interval '365 days'"),
  };
  return out;
}

export function startScheduler(everyMs = 5 * 60_000) {
  const tick = () => runMaintenance().catch(e => console.error('maintenance failed:', e.message));
  setTimeout(tick, 5_000);
  // Alerts and reminders every minute (on Vercel: GitHub Actions calls /api/cron/alerts every 10 minutes).
  setInterval(() => runAlerts().catch(e => console.error('alerts failed:', e.message)), 60_000);
  return setInterval(tick, everyMs);
}
