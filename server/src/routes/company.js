// Company site (com.skiledjob.com) Contact page: people who want to work or collaborate with SkiledJob.
// Messages are saved in the Admin project (Admin → Company messages, Super Admins only), and active Super Admins get an
// email about each new one. Limits are counted in the database, so they hold on every server instance.
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { parse, zText, zEmail, HttpError } from '../lib/http.js';
import { clientIp } from '../lib/ip.js';
import { sendMail } from '../services/mailer.js';
import { config } from '../config.js';

const r = Router();
const PER_IP_DAY = 3, PER_DAY = 200;

const linkedin = z.string().trim().max(300).refine(v => {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && /(^|\.)linkedin\.com$/i.test(u.hostname) && u.pathname.length > 1;
  } catch { return false; }
}, 'Enter your LinkedIn profile address, like https://www.linkedin.com/in/your-profile.');

const schema = z.object({
  fullName: zText(120).min(2, 'Enter your full name.'),
  email: zEmail,
  country: zText(80).min(2, 'Choose your country or region.'),
  citizenship: zText(80).min(2, 'Choose your citizenship.'),
  linkedinUrl: linkedin,
  timeZone: z.string().trim().min(1, 'Choose your time zone.').max(64).regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+)*$|^UTC$/, 'Choose your time zone.'),
  bestTime: zText(200).optional().or(z.literal('')),
  about: zText(4000).min(20, 'Tell us a little more about yourself (at least 20 characters).'),
  approach: zText(4000).min(20, 'Tell us a little more about how you would work with us (at least 20 characters).'),
  agreed: z.literal(true, { errorMap: () => ({ message: 'Please confirm that you have read how we work.' }) }),
  // Left empty by people; bots that fill every field are quietly ignored.
  website: z.string().max(200).optional(),
});

r.post('/company/contact', async (req, res) => {
  const b = parse(schema, req.body);
  if (b.website) return res.status(201).json({ ok: true });
  const ip = clientIp(req);
  const A = db.admin;
  const { n } = await A.one("SELECT count(*)::int AS n FROM company_messages WHERE ip=$1::inet AND created_at > now() - interval '1 day'", [ip]).catch(() => ({ n: 0 }));
  if (n >= PER_IP_DAY) throw new HttpError(429, "Thanks! We already have your message. You can send another one tomorrow.");
  const { d } = await A.one("SELECT count(*)::int AS d FROM company_messages WHERE created_at > now() - interval '1 day'");
  if (d >= PER_DAY) throw new HttpError(429, "We're getting a lot of messages right now. Please try again tomorrow.");
  const row = await A.one(
    `INSERT INTO company_messages (full_name, email, country, citizenship, linkedin_url, time_zone, best_time, about, approach, agreed, ip, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,$11) RETURNING id`,
    [b.fullName, b.email, b.country, b.citizenship, b.linkedinUrl, b.timeZone, b.bestTime || null, b.about, b.approach,
      ip, String(req.get('user-agent') || '').slice(0, 300)]);
  // Tell the Super Admins. The message itself stays in Admin; the email only says that one arrived and from whom.
  const admins = await A.many("SELECT email FROM admin_users WHERE role='super_admin' AND status='active'").catch(() => []);
  const link = `${config.adminAppUrl.replace(/\/$/, '')}/#company-messages`;
  for (const a of admins) {
    await sendMail({
      to: a.email,
      subject: `New message on the company site from ${b.fullName}`,
      text: `${b.fullName} (${b.country}) sent a message through the SkiledJob company site's Contact page.\n\nRead it in Admin → Company messages:\n${link}\n`,
    }).catch(e => console.error('company message email failed', e.message));
  }
  res.status(201).json({ ok: true, id: row.id });
});

export default r;
