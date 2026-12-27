// Invite friends: the job seeker's own referral page and email invitations (Job Seeker project).
// Nothing here trusts the browser: the member is the signed-in user, counts come from the database,
// and an invitation only stores a hash and a masked hint of the friend's address.
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { parse, badRequest, conflict, HttpError, zEmail } from '../lib/http.js';
import { requireRole, requireVerified } from '../middleware/auth.js';
import { messageLimiter } from '../middleware/limits.js';
import { audit } from '../services/audit.js';
import { render } from '../services/templates.js';
import { sendMail } from '../services/mailer.js';
import { displayName } from '../services/present.js';
import {
  memberSummary, programSettings, ensureCode, referralLink, emailHash, maskEmail, INVITE_REPEAT_DAYS,
} from '../services/referrals.js';

const r = Router();
const js = db.jobseeker;
const caregiverOnly = requireRole('caregiver');

r.get('/caregiver/referrals', caregiverOnly, async (req, res) => {
  res.json(await memberSummary(req.user.id));
});

r.post('/caregiver/referrals/invite', caregiverOnly, requireVerified, messageLimiter, async (req, res) => {
  const { email } = parse(z.object({ email: zEmail }), req.body);
  const me = await js.one('SELECT email, first_name, last_name FROM users WHERE id=$1', [req.user.id]);
  if (String(me.email).toLowerCase() === email.toLowerCase()) throw badRequest("That's your own email. Enter your friend's address.", { email: "That's your own email." });
  const p = await programSettings();
  const recent = await js.one("SELECT count(*)::int AS n FROM referral_invites WHERE referrer_id=$1 AND created_at > now() - interval '24 hours'", [req.user.id]);
  if (recent.n >= p.invitesPerDay) throw new HttpError(429, `You can send up to ${p.invitesPerDay} email invitations a day. Try again tomorrow, or share your link instead.`);
  const hash = emailHash(email);
  const dup = await js.one(
    'SELECT created_at FROM referral_invites WHERE referrer_id=$1 AND email_hash=$2 AND created_at > now() - make_interval(days => $3)',
    [req.user.id, hash, INVITE_REPEAT_DAYS]);
  if (dup) throw conflict(`You already invited this friend on ${new Date(dup.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. You can invite them again after ${INVITE_REPEAT_DAYS} days.`);

  const code = await ensureCode(req.user.id);
  const invite = await js.one('INSERT INTO referral_invites (referrer_id, email_hash, email_hint) VALUES ($1,$2,$3) RETURNING id', [req.user.id, hash, maskEmail(email)]);
  // Someone who already has an account (in either project) is not emailed. The answer is the same either way,
  // so the page never tells a member whether an address is registered.
  const exists = (await js.one('SELECT 1 FROM users WHERE email=$1', [email])) || (await db.employer.one('SELECT 1 FROM users WHERE email=$1', [email]));
  if (!exists) {
    try {
      const mail = await render('email.referral_invite', { friendName: displayName(me.first_name, me.last_name), link: referralLink(code) });
      await sendMail({ to: email, subject: mail.subject, text: mail.text, html: mail.html });
    } catch (e) {
      await js.query('DELETE FROM referral_invites WHERE id=$1', [invite.id]);
      console.error('referral invitation email failed', e.message);
      throw new HttpError(503, "We couldn't send the invitation right now. Please try again in a few minutes.");
    }
  }
  await audit(req, 'referral.invite', 'referral_invite', invite.id);
  res.status(201).json({ ok: true });
});

export default r;
