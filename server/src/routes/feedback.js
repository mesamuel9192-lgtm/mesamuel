// Feedback and "Contact us" messages (Website project). Anyone can send one; Admin → Feedback reads them.
// Who sent it (user id, role) comes from the session, never from the form. Limits are counted in the database,
// so they hold across every server instance: a few messages per address per hour and a daily cap for the site.
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { parse, zText, HttpError } from '../lib/http.js';
import { clientIp } from '../lib/ip.js';

const r = Router();
export const FEEDBACK_KINDS = ['feedback', 'question', 'safety', 'business', 'press', 'other'];
const PER_IP_HOUR = 5, PER_DAY = 500;

const schema = z.object({
  kind: z.enum(FEEDBACK_KINDS).default('feedback'),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  name: zText(120).nullable().optional(),
  email: z.string().trim().toLowerCase().max(254).email('Enter an email address, like name@example.com, or leave it empty.').nullable().optional().or(z.literal('')),
  message: zText(4000).min(3, 'Write a few words.'),
  page: z.string().max(300).nullable().optional(),
  // The sender's own tick: "SkiledJob may show my feedback on the site". Without it a message is never shown.
  mayPublish: z.boolean().optional(),
  // Left empty by people; bots that fill every field are quietly ignored.
  website: z.string().max(200).optional(),
});

r.post('/feedback', async (req, res) => {
  const b = parse(schema, req.body);
  if (b.website) return res.status(201).json({ ok: true });
  const ip = clientIp(req);
  const web = db.website;
  const { n } = await web.one("SELECT count(*)::int AS n FROM feedback WHERE ip=$1::inet AND created_at > now() - interval '1 hour'", [ip]).catch(() => ({ n: 0 }));
  if (n >= PER_IP_HOUR) throw new HttpError(429, "Thanks! You've sent several messages already. Please try again in an hour.");
  const { d } = await web.one("SELECT count(*)::int AS d FROM feedback WHERE created_at > now() - interval '1 day'");
  if (d >= PER_DAY) throw new HttpError(429, "We're getting a lot of messages right now. Please try again tomorrow.");
  const page = typeof b.page === 'string' && b.page.startsWith('/') ? b.page.slice(0, 300) : null;
  await web.query(
    `INSERT INTO feedback (kind, rating, name, email, message, page, user_id, role, ip, user_agent, may_publish)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [b.kind, b.rating ?? null, b.name || null, b.email || null, b.message, page,
      req.user?.id || null, req.user?.role || null, ip, String(req.get('user-agent') || '').slice(0, 300), b.kind === 'feedback' && b.mayPublish === true],
  );
  res.status(201).json({ ok: true });
});

// "What people say" on the home page: feedback an admin chose, from people who agreed to it being shown.
// Only the words, the stars, the name the admin set (a first name, or none), member or visitor, and the month.
// Never an email, a full name, a page or anything else about the sender.
export const SHOWCASE_MAX = 12, SHOWCASE_CHARS = 400;
let shown = { at: 0, rows: [] };
export const forgetShowcase = () => { shown = { at: 0, rows: [] }; };
r.get('/feedback/showcase', async (req, res) => {
  if (Date.now() - shown.at > 60e3) {
    const rows = await db.website.many(
      `SELECT message, rating, showcase_name, role, created_at FROM feedback
        WHERE showcase_at IS NOT NULL AND may_publish AND kind='feedback' ORDER BY showcase_at DESC LIMIT ${SHOWCASE_MAX}`).catch(() => null);
    if (rows) shown = { at: Date.now(), rows };
  }
  const cut = t => (t.length > SHOWCASE_CHARS ? t.slice(0, SHOWCASE_CHARS - 1).replace(/\s+\S*$/, '') + '…' : t);
  res.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=3600');   // same for everyone: the edge keeps it for 5 minutes
  res.json({ results: shown.rows.map(x => ({
    message: cut(x.message), rating: x.rating, name: x.showcase_name || null,
    who: x.role === 'employer' ? 'Employer' : x.role === 'caregiver' ? 'Job seeker' : 'Visitor',
    month: new Date(x.created_at).toISOString().slice(0, 7),
  })) });
});

export default r;
