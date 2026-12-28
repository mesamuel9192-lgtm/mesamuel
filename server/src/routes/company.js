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
import { rateLimit } from 'express-rate-limit';
import { fileTypeFromBuffer } from 'file-type';
import { upload } from './files.js';
import { jobCard } from '../services/present.js';
import { getSetting } from '../services/settings.js';
import { OPEN_JOB, JOB_FROM } from '../services/jobs.js';
import { pdfText, readResume } from '../services/resumeRead.js';
import multer from 'multer';
import { emailHtml } from '../services/emailHtml.js';
import { lookupIp } from '../services/ipintel.js';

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
  agreed: z.literal(true, { message: 'Please confirm that you have read how we work.' }),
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

// ---------- Careers page: apply for one of SkiledJob's own open jobs, without a SkiledJob account ----------
// The jobs are the open jobs of the company's own employer account (Admin → Platform settings → Company jobs account).
async function companyJob(id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) return null;
  const owner = (await getSetting('company_jobs'))?.employer_id;
  if (!owner) return null;
  return db.employer.one(`SELECT j.*, l.city, l.state, l.zip, l.public_lat, l.public_lng, eu.first_name AS emp_first, eu.last_name AS emp_last,
      ep.org_name, ep.org_type, ep.logo_file_id, ep.verification_status ${JOB_FROM} WHERE j.id=$1 AND j.employer_id=$2 AND ${OPEN_JOB}`, [id, owner]).catch(() => null);
}

r.get('/company/jobs/:id', async (req, res) => {
  const j = await companyJob(req.params.id);
  if (!j) throw new HttpError(404, 'This job is no longer open.');
  res.set('Cache-Control', 'public, max-age=60').json({ job: jobCard(j, { full: true }) });
});

const ipLimit = (limit, message) => rateLimit({ windowMs: 10 * 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: req => clientIp(req), handler: (_q, res) => res.status(429).json({ error: { message } }) });

async function pdfOrNull(file) {
  if (!file) return null;
  const type = await fileTypeFromBuffer(file.buffer);
  if (type?.mime !== 'application/pdf') throw new HttpError(400, 'Upload your resume as a PDF.', { fields: { resume: 'Upload your resume as a PDF.' } });
  return file;
}

// "Autofill from resume": reads the PDF and returns what it clearly says, for the applicant to check. Nothing is saved.
r.post('/company/careers/resume-read', ipLimit(10, 'Too many resumes read. Try again in a few minutes.'), upload.single('resume'), async (req, res) => {
  const f = await pdfOrNull(req.file);
  if (!f) throw new HttpError(400, 'Choose your resume (PDF).');
  let text = '';
  try { text = await pdfText(f.buffer); } catch { text = ''; }
  if (text.replace(/\s/g, '').length < 40) return res.json({ found: {}, readable: false });
  const got = readResume(text);
  const found = {};
  if (got.name) { const parts = got.name.split(/\s+/); found.firstName = parts[0]; found.lastName = parts.slice(1).join(' '); }
  if (got.email) found.email = got.email;
  if (got.phone) found.phone = got.phone;
  const li = text.match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[A-Za-z0-9_%-]+\/?/i);
  if (li) found.linkedinUrl = li[0].startsWith('http') ? li[0] : `https://${li[0]}`;
  res.json({ found, readable: true });
});

const applySchema = z.object({
  jobId: z.string().uuid('This job is no longer open.'),
  firstName: zText(60).min(1, 'Enter your first name.'),
  lastName: zText(60).min(1, 'Enter your last name.'),
  email: zEmail,
  phone: z.string().trim().max(40).regex(/^$|^\+?[\d\s().-]{7,25}$/, 'Enter a phone number, like +1 555 123 4567.').optional(),
  linkedinUrl: z.union([z.literal(''), linkedin]).optional(),
  whyNew: zText(2000).min(10, 'Tell us why you are looking for a new opportunity (at least 10 characters).'),
  salaryExpectation: zText(120).min(1, 'Enter your salary expectation.'),
  currentWork: zText(1000).min(2, 'Tell us whether you are currently working, and on what.'),
  heardFrom: z.enum(['linkedin', 'skiledjob', 'search', 'referral', 'social', 'other'], { message: 'Choose how you learned about this opportunity.' }),
  // Left empty by people; bots that fill every field are quietly ignored.
  website: z.string().max(200).optional(),
});
const APPLY_PER_IP_DAY = 5, APPLY_PER_DAY = 300;
// The apply form sends the resume and, if the applicant adds one, a photo (made small in the browser first).
const applyUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.uploadMaxBytes, files: 2 } })
  .fields([{ name: 'resume', maxCount: 1 }, { name: 'photo', maxCount: 1 }]);
export const PHOTO_MAX = 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
/** A checked photo ({ mime, buffer }) or null; the real file type is read from the bytes, not trusted from the browser. */
export async function photoOrNull(file, max = PHOTO_MAX) {
  if (!file) return null;
  const type = await fileTypeFromBuffer(file.buffer);
  if (!PHOTO_TYPES.includes(type?.mime)) throw new HttpError(400, 'Add your photo as a JPG, PNG or WebP image.', { fields: { photo: 'Add your photo as a JPG, PNG or WebP image.' } });
  if (file.size > max) throw new HttpError(400, `The photo must be ${Math.round(max / 1024 / 1024)} MB or smaller.`, { fields: { photo: 'This photo is too large.' } });
  return { mime: type.mime, buffer: file.buffer };
}

r.post('/company/careers/apply', ipLimit(10, 'Too many tries. Please wait a few minutes.'), applyUpload, async (req, res) => {
  const b = parse(applySchema, req.body);
  const resume = await pdfOrNull(req.files?.resume?.[0]);
  const photo = await photoOrNull(req.files?.photo?.[0]);
  if (b.website) return res.status(201).json({ ok: true });
  if (!resume) throw new HttpError(400, 'Add your resume (PDF).', { fields: { resume: 'Add your resume (PDF).' } });
  const job = await companyJob(b.jobId);
  if (!job) throw new HttpError(404, 'This job is no longer open.');
  const ip = clientIp(req);
  const A = db.admin;
  const { n } = await A.one("SELECT count(*)::int AS n FROM company_applications WHERE ip=$1::inet AND created_at > now() - interval '1 day'", [ip]).catch(() => ({ n: 0 }));
  if (n >= APPLY_PER_IP_DAY) throw new HttpError(429, 'We already have several applications from your network today. Please try again tomorrow.');
  const { d } = await A.one("SELECT count(*)::int AS d FROM company_applications WHERE created_at > now() - interval '1 day'");
  if (d >= APPLY_PER_DAY) throw new HttpError(429, "We're getting a lot of applications right now. Please try again tomorrow.");
  const name = resume ? String(resume.originalname || 'resume.pdf').replace(/[^\w .()-]+/g, '_').slice(0, 120) : null;
  let row;
  try {
    row = await A.tx(async c => {
      const a = (await c.query(
        `INSERT INTO company_applications (job_id, job_title, first_name, last_name, email, phone, linkedin_url, resume_name, resume_size, ip, user_agent,
           why_new, salary_expectation, current_work, heard_from)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [job.id, job.title, b.firstName, b.lastName, b.email, b.phone || null, b.linkedinUrl || null, name, resume?.size ?? null,
          ip, String(req.get('user-agent') || '').slice(0, 300), b.whyNew, b.salaryExpectation, b.currentWork, b.heardFrom])).rows[0];
      if (resume) await c.query("INSERT INTO company_application_files (application_id, mime, data) VALUES ($1, 'application/pdf', $2)", [a.id, resume.buffer]);
      if (photo) await c.query("INSERT INTO company_application_photos (application_id, mime, data, source) VALUES ($1, $2, $3, 'applicant')", [a.id, photo.mime, photo.buffer]);
      return a;
    });
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'You have already applied for this job with this email. We will be in touch.');
    throw e;
  }
  // Look up the network (approximate place, VPN / proxy indicators) now, so Admin shows it without waiting. Indicators only.
  lookupIp(ip).catch(() => null);
  // The applicant gets a confirmation that we received the application.
  const confirm = `Hi ${b.firstName},\n\nThank you for applying for ${job.title} at SkiledJob. We have received your application${resume ? ' and your resume' : ''}.\n\n`
    + 'Our team reads every application. If your experience is a good match, we will email you about the next steps. If you do not hear from us, it means we chose other candidates for this role this time.\n\n'
    + 'You do not need to do anything else. Please do not reply to this email.\n\nThe SkiledJob team';
  await sendMail({ to: b.email, subject: `We received your application: ${job.title}`, text: confirm, html: emailHtml({ heading: 'Application received', text: confirm }) })
    .catch(e => console.error('company application confirmation failed', e.message));
  const admins = await A.many("SELECT email FROM admin_users WHERE role='super_admin' AND status='active'").catch(() => []);
  const link = `${config.adminAppUrl.replace(/\/$/, '')}/#company-applications`;
  for (const a of admins) {
    await sendMail({
      to: a.email,
      subject: `New application: ${job.title}`,
      text: `${b.firstName} ${b.lastName} applied for ${job.title} on the SkiledJob company site's Careers page.\n\nSee it in Admin → Job applications at SkiledJob:\n${link}\n`,
    }).catch(e => console.error('company application email failed', e.message));
  }
  res.status(201).json({ ok: true, id: row.id });
});

export default r;
