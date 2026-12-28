// A private calendar link of the member's interviews (an iCal feed). Google Calendar, Outlook and Apple Calendar can
// subscribe to it, so new and changed interviews appear there by themselves. Free: no paid API and no app registration.
//
// The link holds a random secret. Only its SHA-256 hash is stored, in the member's own project (Job Seeker or Employer).
// The member makes the link, can make a new one (the old one stops working) and can turn it off. A blocked or deleted
// account's link stops working. The feed holds only what a calendar needs: the job title, the time, the kind of
// interview and its status. Addresses, meeting links and contact details stay in the dashboard.
import { Router } from 'express';
import crypto from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { db, userDb } from '../db.js';
import { config } from '../config.js';
import { requireRole } from '../middleware/auth.js';
import { audit } from '../services/audit.js';

const r = Router();
const em = db.employer;
const members = requireRole('caregiver', 'employer');
const PREFIX = { caregiver: 'j', employer: 'e' };
const ROLE_OF = { j: 'caregiver', e: 'employer' };
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const feedUrl = token => `${config.appUrl.replace(/\/$/, '')}/api/calendar/${token}.ics`;

r.get('/calendar/feed', members, async (req, res) => {
  const row = await userDb(req.user.role).one('SELECT calendar_feed_created_at FROM users WHERE id=$1', [req.user.id]);
  res.json({ enabled: !!row?.calendar_feed_created_at, createdAt: row?.calendar_feed_created_at || null });
});

/** Make the link (or a new one, which ends the old one). The full link is returned only now. */
r.post('/calendar/feed', members, async (req, res) => {
  const token = PREFIX[req.user.role] + crypto.randomBytes(24).toString('base64url');
  await userDb(req.user.role).query('UPDATE users SET calendar_feed_hash=$2, calendar_feed_created_at=now() WHERE id=$1', [req.user.id, hash(token)]);
  await audit(req, 'calendar.feed_created', 'user', req.user.id);
  const url = feedUrl(token);
  res.status(201).json({ url, webcal: url.replace(/^https?:/, 'webcal:') });
});

r.delete('/calendar/feed', members, async (req, res) => {
  await userDb(req.user.role).query('UPDATE users SET calendar_feed_hash=NULL, calendar_feed_created_at=NULL WHERE id=$1', [req.user.id]);
  await audit(req, 'calendar.feed_removed', 'user', req.user.id);
  res.json({ ok: true });
});

// ----- The feed itself (read by the calendar app: no cookies, the secret in the link is the key) -----
const feedLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
const esc = s => String(s || '').replace(/[\\;,]/g, m => `\\${m}`).replace(/\r?\n/g, '\\n');
const stamp = d => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
/** Lines longer than 75 octets are folded, as the iCalendar format asks. */
const fold = line => {
  const out = []; let cur = '';
  for (const ch of line) { if (Buffer.byteLength(cur + ch) > 73) { out.push(cur); cur = ' '; } cur += ch; }
  return [...out, cur].join('\r\n');
};
const MODE = { phone: 'Phone', video: 'Video', in_person: 'In-person' };
const STATE = { requested: 'TENTATIVE', reschedule_requested: 'TENTATIVE', scheduled: 'CONFIRMED', completed: 'CONFIRMED', cancelled: 'CANCELLED', declined: 'CANCELLED' };

export function interviewsIcs(rows, role, now = new Date()) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SkiledJob//Interviews//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:SkiledJob interviews', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const i of rows) {
    const start = new Date(i.scheduled_at), end = new Date(start.getTime() + i.duration_minutes * 60000);
    const waiting = i.status === 'requested' ? (role === 'caregiver' ? ' (waiting for your answer)' : ' (waiting for an answer)')
      : i.status === 'reschedule_requested' ? ' (new time asked)' : '';
    lines.push('BEGIN:VEVENT', `UID:interview-${i.id}@skiledjob.com`, `DTSTAMP:${stamp(i.updated_at || now)}`, `LAST-MODIFIED:${stamp(i.updated_at || now)}`,
      `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`,
      fold(`SUMMARY:${esc(`${MODE[i.mode] || ''} interview: ${i.job_title}${waiting}`)}`),
      fold(`DESCRIPTION:${esc(`Open your SkiledJob dashboard for the details, the address or meeting link, and to answer or reschedule: ${config.appUrl.replace(/\/$/, '')}/dashboard#interviews`)}`),
      `STATUS:${STATE[i.status] || 'CONFIRMED'}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

r.get('/calendar/:token.ics', feedLimit, async (req, res) => {
  const token = req.params.token;
  const role = ROLE_OF[token[0]];
  const notFound = () => res.status(404).type('text/plain').send('This calendar link is not valid any more. Make a new one in your SkiledJob calendar.');
  if (!role || !/^[je][A-Za-z0-9_-]{32}$/.test(token)) return notFound();
  const u = await userDb(role).one("SELECT id FROM users WHERE calendar_feed_hash=$1 AND status='active'", [hash(token)]);
  if (!u) return notFound();
  const mine = role === 'employer' ? 'employer_id' : 'caregiver_id';
  // From 60 days ago onwards; calendar apps keep what they already have.
  const rows = await em.many(
    `SELECT i.id, i.scheduled_at, i.duration_minutes, i.mode, i.status, i.updated_at, j.title AS job_title
       FROM interviews i JOIN applications a ON a.id=i.application_id JOIN jobs j ON j.id=a.job_id
      WHERE i.${mine}=$1 AND i.scheduled_at > now() - interval '60 days' ORDER BY i.scheduled_at LIMIT 500`, [u.id]);
  res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="skiledjob-interviews.ics"', 'Cache-Control': 'private, max-age=900', 'X-Robots-Tag': 'noindex' });
  res.send(interviewsIcs(rows, role));
});

export default r;
