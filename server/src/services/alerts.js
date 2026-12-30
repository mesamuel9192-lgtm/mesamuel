// Alerts and reminders that members create for themselves.
//  - Job alerts (Job Seeker project): new jobs near a ZIP code, by section / category / keywords.
//  - Candidate alerts (Employer project): new visible candidates near a ZIP code, by type of work.
//  - Reminders (both projects): a note at a time the member chose.
// runAlerts() is called every few minutes (GitHub Actions → /api/cron/alerts, and the daily Vercel cron);
// reminders are also delivered right away while the member has the site open (deliverDueReminders on each poll).
import { db, userDb } from '../db.js';
import { config } from '../config.js';
import { notifySafe } from './notify.js';
import { searchJobs, searchCaregivers } from './jobs.js';
import { displayName } from './present.js';

const PER_RUN = 200;                       // alerts checked per project per run (oldest check first)
const MIN_GAP_MIN = 5;                     // an 'instant' alert is checked at most every 5 minutes (hourly, daily, weekly: their own gap)

/** Deliver reminders whose time has come. With userId: only that member's (used while they have the site open). */
export async function deliverDueReminders(role, userId = null) {
  const rows = await userDb(role).many(
    `UPDATE reminders SET sent_at=now()
      WHERE id IN (SELECT id FROM reminders WHERE sent_at IS NULL AND remind_at <= now() ${userId ? 'AND user_id=$1' : ''}
                    ORDER BY remind_at LIMIT 500 FOR UPDATE SKIP LOCKED)
      RETURNING id, user_id, title, note, link, email`, userId ? [userId] : []);
  for (const r of rows) {
    await notifySafe(role, r.user_id, { tpl: 'reminder', vars: { title: r.title, note: r.note || '' }, link: r.link || '/dashboard#reminders', email: r.email });
  }
  return rows.length;
}

const alertName = a => [a.label, `near ${a.place}`].filter(Boolean).join(' ');

/** Check job alerts: jobs published since the last check. */
async function checkJobAlerts(minGap) {
  const js = db.jobseeker;
  const due = await js.many(
    `SELECT a.*, now() AS checked_now FROM job_alerts a JOIN users u ON u.id=a.user_id
      WHERE a.active AND u.status='active' AND a.last_checked_at <= now() - make_interval(mins => CASE a.frequency WHEN 'hourly' THEN 60 WHEN 'daily' THEN 1440 WHEN 'weekly' THEN 10080 ELSE $1 END)
      ORDER BY a.last_checked_at LIMIT $2`, [minGap, PER_RUN]);
  let sent = 0;
  for (const a of due) {
    const q = { publishedAfter: a.last_checked_at.toISOString(), q: a.keywords || undefined, jobCategory: a.job_category || undefined };
    if (a.section === 'special') q.special = '1';
    if (a.section === 'care') q.care = '1';
    const rows = await searchJobs(q, { origin: { lat: a.lat, lng: a.lng }, radius: a.radius, limit: 50 });
    await js.query('UPDATE job_alerts SET last_checked_at=$2 WHERE id=$1', [a.id, a.checked_now]);
    if (!rows.length) continue;
    await js.query('UPDATE job_alerts SET last_sent_at=now() WHERE id=$1', [a.id]);
    await notifySafe('caregiver', a.user_id, {
      tpl: 'alert.jobs',
      vars: { count: rows.length, alertName: alertName({ label: jobAlertLabel(a), place: a.place }), titles: rows.slice(0, 3).map(j => j.title).join(' · ') + (rows.length > 3 ? ' …' : '') },
      link: jobAlertLink(a), email: a.email, stopUrl: `/alerts-stop?k=job&t=${a.stop_token}`,
    });
    sent++;
  }
  return { checked: due.length, sent };
}

/** Check candidate alerts: visible candidates who joined since the last check. */
async function checkCandidateAlerts(minGap) {
  const em = db.employer;
  const due = await em.many(
    `SELECT a.*, now() AS checked_now FROM candidate_alerts a JOIN users u ON u.id=a.user_id
      WHERE a.active AND u.status='active' AND a.last_checked_at <= now() - make_interval(mins => CASE a.frequency WHEN 'hourly' THEN 60 WHEN 'daily' THEN 1440 WHEN 'weekly' THEN 10080 ELSE $1 END)
      ORDER BY a.last_checked_at LIMIT $2`, [minGap, PER_RUN]);
  let sent = 0;
  for (const a of due) {
    const q = { joinedAfter: a.last_checked_at.toISOString(), category: a.care_category || undefined, jobCategory: a.job_category || undefined };
    const rows = await searchCaregivers(q, { origin: { lat: a.lat, lng: a.lng }, radius: a.radius, limit: 50, viewerId: a.user_id });
    await em.query('UPDATE candidate_alerts SET last_checked_at=$2 WHERE id=$1', [a.id, a.checked_now]);
    if (!rows.length) continue;
    await em.query('UPDATE candidate_alerts SET last_sent_at=now() WHERE id=$1', [a.id]);
    await notifySafe('employer', a.user_id, {
      tpl: 'alert.candidates',
      vars: { count: rows.length, alertName: alertName({ label: candidateAlertLabel(a), place: a.place }), names: rows.slice(0, 3).map(c => displayName(c.first_name, c.last_name)).join(' · ') + (rows.length > 3 ? ' …' : '') },
      link: candidateAlertLink(a), email: a.email, stopUrl: `/alerts-stop?k=candidate&t=${a.stop_token}`,
    });
    sent++;
  }
  return { checked: due.length, sent };
}

/** minGapMin: how long since an alert's last check before it is checked again (tests use 0). */
export async function runAlerts({ minGapMin = MIN_GAP_MIN } = {}) {
  const out = {};
  const step = async (name, fn) => {
    try { out[name] = await fn(); } catch (e) { out[name] = { error: e.message }; if (!config.isTest) console.error(`[alerts] ${name} failed:`, e.message); }
  };
  await step('reminders_jobseeker', () => deliverDueReminders('caregiver'));
  await step('reminders_employer', () => deliverDueReminders('employer'));
  await step('job_alerts', () => checkJobAlerts(minGapMin));
  await step('candidate_alerts', () => checkCandidateAlerts(minGapMin));
  return out;
}

// ---------- Names and links (shared with the routes) ----------
const SECTION = { special: 'Special Jobs', care: 'Care jobs', all: 'All jobs' };
export const jobAlertLabel = a => [a.keywords && `"${a.keywords}"`, a.job_category_name || a.job_category?.replaceAll('-', ' '), a.job_category && a.section === 'all' ? null : SECTION[a.section]].filter(Boolean).join(', ');
export const candidateAlertLabel = a => [a.job_category_name || a.job_category?.replaceAll('-', ' '), a.care_category?.replaceAll('-', ' '), 'Candidates'].filter(Boolean).join(', ');
export function jobAlertLink(a) {
  const p = new URLSearchParams({ type: 'jobs', zip: a.zip, radius: String(a.radius) });
  if (a.section === 'special') p.set('special', '1');
  if (a.section === 'care') p.set('care', '1');
  if (a.keywords) p.set('q', a.keywords);
  if (a.job_category) p.set('jobCategory', a.job_category);
  return `/search?${p}`;
}
export function candidateAlertLink(a) {
  const p = new URLSearchParams({ type: 'caregivers', zip: a.zip, radius: String(a.radius) });
  if (a.care_category) p.set('category', a.care_category);
  return `/search?${p}`;
}
