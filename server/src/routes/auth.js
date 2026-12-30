import { config } from '../config.js';
import { humanCheck, humanCheckPublic } from '../services/humanCheck.js';
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { userDb } from '../db.js';
import {
  parse, unauthorized, forbidden, badRequest, HttpError, zEmail, zPhone, zPassword, zReqText, zText, zZip, zReferences, CARE_CATEGORIES,
} from '../lib/http.js';
import { hashPassword, verifyPassword, dummyVerify, sha256 } from '../lib/crypto.js';
import { clientIp } from '../lib/ip.js';
import { requestGeo } from '../lib/geo.js';
import { createSession, destroySession, revokeAllSessions, requireAuth, USER_COOKIE, isVerified } from '../middleware/auth.js';
import { authLimiter, codeLimiter } from '../middleware/limits.js';
import { sendEmailCode, sendPhoneCode, sendPasswordResetCode, checkCode } from '../services/verification.js';
import { audit, securityEvent } from '../services/audit.js';
import { createLocation } from '../services/geo.js';
import { createAccount, changeContact, takenFields } from '../services/accounts.js';
import {
  SIGNUP_COOKIE, signupCookieOpts, assertNotBlocked, recordAttempt, startSignup, findPending, pendingOut,
  checkSignupCode, resendSignupCode, signupComplete,
} from '../services/signup.js';
import { emit } from '../services/sync.js';
import { attachReferral, codeExists } from '../services/referrals.js';
import { zCareTypes, zJobCategories, checkJobCategories } from '../services/jobTypes.js';
import {
  googleEnabled, googleStart, googleFinish, sealTicket, readTicket, safeNext,
  GOOGLE_FLOW_COOKIE, GOOGLE_TICKET_COOKIE, flowCookieOpts, ticketCookieOpts,
} from '../services/google.js';

const r = Router();
const MAX_FAILS = 5, LOCK_MIN = 15;

export function meResponse(u, csrf) {
  return {
    user: {
      id: u.id, role: u.role, status: u.status, firstName: u.first_name, lastName: u.last_name,
      email: u.email, phone: u.phone,
      emailVerified: !!u.email_verified_at, phoneVerified: !!u.phone_verified_at, verified: isVerified(u), phoneCodes: config.phoneCodes,
      preferredContact: u.preferred_contact, bestTimeToContact: u.best_time_to_contact,
      additionalContact: u.additional_contact, showEmail: u.show_email, showPhone: u.show_phone,
      createdAt: u.created_at,
    },
    csrfToken: csrf,
  };
}

/** A member's full row from their own project, with .role attached. */
async function fullUser(role, id) {
  const u = await userDb(role).one('SELECT * FROM users WHERE id=$1', [id]);
  return u && { ...u, role };
}

/**
 * Find a member by email in both user projects (an email is registered in at most one of them).
 * If a project can't be reached and the email wasn't found in the other, the answer is unknown: 503.
 */
async function findMemberByEmail(email) {
  const results = await Promise.allSettled(['caregiver', 'employer'].map(role =>
    userDb(role).one('SELECT * FROM users WHERE email=$1', [email]).then(u => u && { ...u, role })));
  const found = results.find(x => x.status === 'fulfilled' && x.value)?.value;
  if (found) return found;
  if (results.some(x => x.status === 'rejected')) throw new HttpError(503, "We couldn't check that right now. Please try again in a minute.");
  return null;
}

// ---------------------------------------------------------------- Register
export const HEARD_FROM = ['search', 'social', 'friend', 'job_site', 'ad', 'employer', 'other'];
const registerSchema = z.object({
  role: z.enum(['caregiver', 'employer'], { message: 'Choose whether you need care or want a care job.' }),
  firstName: zReqText(60, 'Enter your first name.'),
  lastName: zReqText(60, 'Enter your last name.'),
  email: zEmail,
  phone: zPhone,
  // Not needed with Google: the account then has no password until the person sets one (Forgot password).
  password: zPassword.optional(),
  // Sign-up started with Google: the verified email comes from the Google cookie, never from this body.
  google: z.boolean().optional(),
  preferredContact: z.enum(['email', 'phone', 'both'], { message: 'Choose how you prefer to be contacted.' }),
  // The person ticked "I agree to the Terms of use and Privacy policy". Required; recorded with the account (TERMS_VERSION).
  acceptedTerms: z.literal(true, { message: 'Please accept the Terms of use and Privacy policy to create your account.' }),
  bestTimeToContact: zText(100).optional(),
  additionalContact: zText(300).optional(),
  // How the person heard about SkiledJob. Free text is kept only for "other".
  heardFrom: z.enum(HEARD_FROM, { message: 'Tell us how you heard about SkiledJob.' }),
  heardFromOther: zText(100).optional(),
  // Job seekers only: actively looking for new opportunities? If yes: out of work for the last 2 months? Private (Admin only).
  activelyLooking: z.boolean().optional(),
  unemployed2Months: z.boolean().optional(),
  // A friend's referral code (Invite friends). Checked on the server when the account is created; a bad one is ignored.
  ref: z.string().max(20).optional().catch(undefined),
  // "Friend, family or coworker": their referral code, or their name and where they live (checked below).
  referrerName: zText(80).optional(),
  referrerLocation: zText(80).optional(),
  // Job seekers only, optional: people who agreed to vouch for them. Saved to the profile when the account is created.
  references: zReferences.optional(),
  onboarding: z.object({
    careType: z.enum(CARE_CATEGORIES).optional(),
    // The kinds of jobs a job seeker is looking for, or an employer plans to post (at least one is required).
    careTypes: zCareTypes.optional(),
    jobCategories: zJobCategories.optional(),
    zip: zZip.optional(),
    orgType: z.enum(['family', 'agency', 'facility', 'business', 'other']).optional(),
  }).optional(),
}).superRefine((b, ctx) => {
  if (!b.google && !b.password) ctx.addIssue({ code: 'custom', path: ['password'], message: 'Choose a password.' });
  if (b.heardFrom === 'friend' && !b.ref?.trim() && !(b.referrerName?.trim() && b.referrerLocation?.trim())) {
    ctx.addIssue({ code: 'custom', path: ['ref'], message: "Enter your friend's referral code, or their name and where they live." });
  }
  if (b.role === 'caregiver' && typeof b.activelyLooking !== 'boolean') ctx.addIssue({ code: 'custom', path: ['activelyLooking'], message: 'Tell us whether you are actively looking for new opportunities.' });
  if (b.role === 'caregiver' && b.activelyLooking === true && typeof b.unemployed2Months !== 'boolean') ctx.addIssue({ code: 'custom', path: ['unemployed2Months'], message: 'Tell us whether you have been out of work for the last 2 months.' });
  const o = b.onboarding || {};
  if (!o.careType && !o.careTypes?.length && !o.jobCategories?.length) {
    ctx.addIssue({ code: 'custom', path: ['jobTypes'], message: b.role === 'employer' ? 'Choose the kinds of jobs you will post.' : 'Choose the kinds of jobs you are looking for.' });
  }
});

// Sign-up has two steps, and no account exists until both codes are confirmed:
//  1. POST /register checks the details and sends a code to the email and to the phone (a pending sign-up, 30 min)
//  2. POST /register/verify takes each code; when both are right, the account is created and signed in.
// Repeated requests for one email block it for a while (services/signup.js).
/** The Terms of use and Privacy policy that sign-up asks people to accept. Change it when either page changes. */
export const TERMS_VERSION = '2026-12-28';

// Human check (Cloudflare Turnstile): whether pages show it, and its public site key. Off until a Super Admin turns it on.
r.get('/human-check', async (_req, res) => { res.json(await humanCheckPublic()); });

r.post('/register', authLimiter, humanCheck, async (req, res) => {
  const b = parse(registerSchema, req.body);
  await checkJobCategories(b.onboarding?.jobCategories, 'jobTypes');
  // A friend's code that does not exist is refused, unless their name and location were given instead.
  if (b.heardFrom === 'friend' && b.ref?.trim() && !(await codeExists(b.ref)) && !(b.referrerName?.trim() && b.referrerLocation?.trim())) {
    throw badRequest("We couldn't find that referral code. Check it, or enter your friend's name and where they live.", { ref: "We couldn't find that referral code." });
  }
  // With Google, the email must be the one Google verified in this browser.
  const ticket = b.google ? readTicket(req.cookies?.[GOOGLE_TICKET_COOKIE]) : null;
  if (b.google && !ticket) throw new HttpError(410, 'Your Google sign-up has expired. Please press "Continue with Google" again.');
  if (ticket && ticket.email !== b.email) throw badRequest('Use the email address of your Google account.', { email: 'This must be your Google email address.' });
  const ip = clientIp(req);
  await assertNotBlocked(b.email);
  await recordAttempt(b.email, 'request', ip);
  const taken = await takenFields(b.email, b.phone);
  if (taken) throw taken;
  const { password, ...data } = b;
  if (b.role !== 'caregiver') { delete data.references; delete data.activelyLooking; delete data.unemployed2Months; }   // job seekers only
  else if (!b.activelyLooking) delete data.unemployed2Months;   // asked only when actively looking
  // Google sign-up without a password: a random one nobody knows, so only Google (or a password reset) signs in.
  const passwordHash = await hashPassword(password || crypto.randomBytes(32).toString('base64url'));
  const { token, pending } = await startSignup(b.role, { email: b.email, phone: b.phone, passwordHash, data: { ...data, google: !!ticket }, ip, emailVerified: !!ticket });
  if (ticket) res.clearCookie(GOOGLE_TICKET_COOKIE, { path: ticketCookieOpts.path });
  // Google already confirmed the email: with no phone code needed, the account is created right away.
  const p = { ...pending, role: b.role };
  if (signupComplete(p)) return completeSignup(req, res, p);
  res.cookie(SIGNUP_COOKIE, token, signupCookieOpts);
  res.status(202).json({ pending: pendingOut(p) });
});

r.get('/register/pending', async (req, res) => {
  const p = await findPending(req.cookies?.[SIGNUP_COOKIE]);
  res.json({ pending: p ? pendingOut(p) : null });
});

r.post('/register/resend', codeLimiter, async (req, res) => {
  const p = await findPending(req.cookies?.[SIGNUP_COOKIE]);
  if (!p) throw new HttpError(410, 'Your sign-up has expired. Please start again.');
  const kind = req.body?.kind === 'phone' ? 'phone' : 'email';
  await resendSignupCode(p, kind, clientIp(req));
  res.json({ ok: true });
});

r.post('/register/verify', authLimiter, async (req, res) => {
  let p = await findPending(req.cookies?.[SIGNUP_COOKIE]);
  if (!p) throw new HttpError(410, 'Your sign-up has expired. Please start again.');
  const kind = req.body?.kind === 'phone' ? 'phone' : 'email';
  try {
    p = await checkSignupCode(p, kind, req.body?.code, clientIp(req));
  } catch (e) {
    if (e.extra?.cancelled) res.clearCookie(SIGNUP_COOKIE, { path: signupCookieOpts.path });
    throw e;
  }
  if (!signupComplete(p)) return res.json({ pending: pendingOut(p) });
  return completeSignup(req, res, p);
});

/** Every check passed (codes, or Google for the email): create the account, already verified, and sign it in. */
async function completeSignup(req, res, p) {
  const b = p.data;
  const id = crypto.randomUUID();
  const careTypes = [...new Set([...(b.onboarding?.careTypes || []), ...(b.onboarding?.careType ? [b.onboarding.careType] : [])])];
  const jobCategories = await checkJobCategories(b.onboarding?.jobCategories, 'jobTypes');
  const ip = clientIp(req);
  const pwHash = p.password_hash;
  await createAccount({ id, role: b.role, email: b.email, phone: b.phone, ip, userAgent: String(req.get('user-agent') || '').slice(0, 300), geo: requestGeo(req) }, async c => {
    await c.query(
      `INSERT INTO users (id, first_name, last_name, email, phone, password_hash, preferred_contact, best_time_to_contact, additional_contact, registration_ip, heard_from, heard_from_other)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, b.firstName, b.lastName, b.email, b.phone, pwHash, b.preferredContact, b.bestTimeToContact || null, b.additionalContact || null, ip,
        b.heardFrom, b.heardFrom === 'other' ? (b.heardFromOther || null) : null],
    );
    await c.query('UPDATE users SET email_verified_at=now(), phone_verified_at = CASE WHEN $2 THEN now() END WHERE id=$1', [id, p.phone_ok]);
    if (b.heardFrom === 'friend') {
      await c.query('UPDATE users SET referred_by_code=$2, referred_by_name=$3, referred_by_location=$4 WHERE id=$1',
        [id, b.ref?.trim().toUpperCase() || null, b.referrerName?.trim() || null, b.referrerLocation?.trim() || null]);
    }
    // When the person accepted the Terms of use and Privacy policy (ticked on the sign-up form), and which version.
    if (b.acceptedTerms === true) await c.query('UPDATE users SET terms_accepted_at=now(), terms_version=$2 WHERE id=$1', [id, TERMS_VERSION]);
    await c.query('DELETE FROM pending_signups WHERE id=$1', [p.id]);
    const zip = b.onboarding?.zip;
    const locationId = zip ? await createLocation(c, { zip }).catch(() => null) : null;
    if (b.role === 'caregiver') {
      if (typeof b.activelyLooking === 'boolean') {
        await c.query('UPDATE users SET actively_looking=$2, unemployed_2_months=$3 WHERE id=$1',
          [id, b.activelyLooking, b.activelyLooking && typeof b.unemployed2Months === 'boolean' ? b.unemployed2Months : null]);
      }
      await c.query('INSERT INTO caregiver_profiles (user_id, care_categories, job_categories, location_id) VALUES ($1,$2,$3,$4)',
        [id, careTypes, jobCategories, locationId]);
      for (const x of b.references || []) {
        await c.query('INSERT INTO caregiver_references (caregiver_id, name, relationship, phone, email) VALUES ($1,$2,$3,$4,$5)',
          [id, x.name, x.relationship || null, x.phone || null, x.email || null]);
      }
    } else {
      await c.query('INSERT INTO employer_profiles (user_id, contact_person, email, phone, location_id, org_type, care_categories, job_categories) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, `${b.firstName} ${b.lastName}`, b.email, b.phone, locationId, b.onboarding?.orgType || 'family', careTypes, jobCategories]);
    }
  });

  const user = await fullUser(b.role, id);
  req.user = user;
  await audit(req, 'user.register', 'account', id, { role: b.role, method: b.google ? 'google' : 'password' });
  // Invite friends: only a job seeker account counts, only once, and never with your own code.
  if (b.role === 'caregiver' && b.ref) await attachReferral({ referredId: id, code: b.ref, email: b.email, ip }).catch(e => console.error('referral not recorded', e.message));
  if (p.phone_ok) await emit(userDb(b.role), 'account_verified', { accountId: id });
  res.clearCookie(SIGNUP_COOKIE, { path: signupCookieOpts.path });
  const csrf = await createSession(req, res, user);
  res.status(201).json(meResponse(user, csrf));
}

// ---------------------------------------------------------------- Login / logout
const loginSchema = z.object({ email: zEmail, password: z.string().min(1, 'Enter your password.').max(200) });

r.post('/login', authLimiter, humanCheck, async (req, res) => {
  const b = parse(loginSchema, req.body);
  const fail = () => unauthorized("That email and password don't match an account.");
  const u = await findMemberByEmail(b.email);
  if (!u) { await dummyVerify(b.password); throw fail(); }
  const project = userDb(u.role);
  const ev = { accountId: u.id, role: u.role };
  if (u.locked_until && new Date(u.locked_until) > new Date()) {
    await securityEvent(req, 'login_locked', ev);
    throw forbidden(`Too many failed attempts. Try again in ${LOCK_MIN} minutes, or reset your password.`);
  }
  if (!(await verifyPassword(u.password_hash, b.password))) {
    const fails = u.failed_logins + 1;
    await project.query(
      'UPDATE users SET failed_logins=$2, locked_until = CASE WHEN $3 THEN now() + make_interval(mins => $4) END WHERE id=$1',
      [u.id, fails >= MAX_FAILS ? 0 : fails, fails >= MAX_FAILS, LOCK_MIN],
    );
    await securityEvent(req, fails >= MAX_FAILS ? 'account_locked' : 'login_failed', ev);
    throw fail();
  }
  if (u.status !== 'active') {
    await securityEvent(req, 'login_blocked_status', { ...ev, meta: { status: u.status } });
    throw forbidden('This account is not active. Contact us through the help center.');
  }
  await project.query('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [u.id]);
  req.user = u;
  const csrf = await createSession(req, res, u);
  await emit(project, 'ip_seen', { accountId: u.id, event: 'login', ip: clientIp(req), userAgent: String(req.get('user-agent') || '').slice(0, 300), geo: requestGeo(req) });
  await audit(req, 'user.login', 'account', u.id);
  res.json(meResponse(u, csrf));
});

// ---------------------------------------------------------------- Sign in with Google
// Google confirms the email address; which account it opens, and whether that account may sign in, is decided here.
r.get('/providers', (req, res) => res.json({ google: googleEnabled() }));

r.get('/google/start', authLimiter, (req, res) => {
  const role = ['caregiver', 'employer'].includes(req.query.role) ? req.query.role : undefined;
  const { url, cookie } = googleStart({ redirectUri: `${config.appUrl}/api/auth/google/callback`, extra: { role, next: safeNext(req.query.next, undefined) } });
  res.cookie(GOOGLE_FLOW_COOKIE, cookie, flowCookieOpts('/api/auth/google'));
  res.redirect(302, url);
});

r.get('/google/callback', authLimiter, async (req, res) => {
  const flow = req.cookies?.[GOOGLE_FLOW_COOKIE];
  res.clearCookie(GOOGLE_FLOW_COOKIE, { path: '/api/auth/google' });
  const back = msg => res.redirect(302, `/login?google_error=${encodeURIComponent(msg)}`);
  let g, u;
  try {
    g = await googleFinish({ cookie: flow, query: req.query });
    u = await findMemberByEmail(g.profile.email);
  } catch (e) {
    return back(e.status && e.status < 500 ? e.message : "Google sign-in didn't work. Please try again.");
  }
  if (!u) {
    // No account with this email yet: the rest of the sign-up form, with the verified email and name filled in.
    res.cookie(GOOGLE_TICKET_COOKIE, sealTicket(g.profile), ticketCookieOpts);
    return res.redirect(302, g.extra.role ? `/signup?role=${g.extra.role}&google=1` : '/register?google=1');
  }
  const ev = { accountId: u.id, role: u.role, meta: { method: 'google' } };
  if (u.locked_until && new Date(u.locked_until) > new Date()) {
    await securityEvent(req, 'login_locked', ev);
    return back(`Too many failed attempts. Try again in ${LOCK_MIN} minutes.`);
  }
  if (u.status !== 'active') {
    await securityEvent(req, 'login_blocked_status', { ...ev, meta: { method: 'google', status: u.status } });
    return back('This account is not active. Contact us through the help center.');
  }
  const project = userDb(u.role);
  // Google has just confirmed this person owns the email address.
  await project.query('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now(), email_verified_at=coalesce(email_verified_at, now()) WHERE id=$1', [u.id]);
  req.user = u;
  await createSession(req, res, u);
  await emit(project, 'ip_seen', { accountId: u.id, event: 'login', ip: clientIp(req), userAgent: String(req.get('user-agent') || '').slice(0, 300), geo: requestGeo(req) });
  await audit(req, 'user.login', 'account', u.id, { method: 'google' });
  res.redirect(302, g.extra.next || '/dashboard');
});

/** The Google sign-up in progress (verified email and name), for the sign-up form; null when there is none. */
r.get('/google/pending', (req, res) => {
  const t = readTicket(req.cookies?.[GOOGLE_TICKET_COOKIE]);
  res.json({ google: t ? { email: t.email, firstName: t.firstName, lastName: t.lastName } : null });
});

r.post('/logout', async (req, res) => {
  await destroySession(req, res);
  res.json({ ok: true });
});

r.get('/me', async (req, res) => {
  if (!req.user) return res.json({ user: null });
  res.json(meResponse(await fullUser(req.user.role, req.user.id), req.session.csrf_token));
});

// ---------------------------------------------------------------- Email and phone verification
async function afterVerified(req, u) {
  if (isVerified(u)) await emit(userDb(u.role), 'account_verified', { accountId: u.id });
  return meResponse(u, req.session.csrf_token);
}
r.post('/verify/email/send', requireAuth, codeLimiter, async (req, res) => {
  const u = await fullUser(req.user.role, req.user.id);
  if (u.email_verified_at) return res.json({ ok: true, alreadyVerified: true });
  await sendEmailCode(u);
  res.json({ ok: true });
});
r.post('/verify/email', requireAuth, async (req, res) => {
  const u = await fullUser(req.user.role, req.user.id);
  await checkCode(u, 'email', req.body?.code, u.email);
  await userDb(u.role).query('UPDATE users SET email_verified_at=now() WHERE id=$1', [u.id]);
  await audit(req, 'user.email_verified', 'account', u.id);
  res.json(await afterVerified(req, await fullUser(u.role, u.id)));
});
r.post('/verify/phone/send', requireAuth, codeLimiter, async (req, res) => {
  if (!config.phoneCodes) throw badRequest('Phone checks are not available yet. Your email is enough for now.');
  const u = await fullUser(req.user.role, req.user.id);
  if (u.phone_verified_at) return res.json({ ok: true, alreadyVerified: true });
  await sendPhoneCode(u);
  res.json({ ok: true });
});
r.post('/verify/phone', requireAuth, async (req, res) => {
  if (!config.phoneCodes) throw badRequest('Phone checks are not available yet. Your email is enough for now.');
  const u = await fullUser(req.user.role, req.user.id);
  await checkCode(u, 'phone', req.body?.code, u.phone);
  await userDb(u.role).query('UPDATE users SET phone_verified_at=now() WHERE id=$1', [u.id]);
  await audit(req, 'user.phone_verified', 'account', u.id);
  res.json(await afterVerified(req, await fullUser(u.role, u.id)));
});

// ---------------------------------------------------------------- Password reset
r.post('/password/forgot', authLimiter, humanCheck, async (req, res) => {
  const { email } = parse(z.object({ email: zEmail }), req.body);
  const u = await findMemberByEmail(email).catch(() => null);
  if (u && u.status === 'active') await sendPasswordResetCode(u).catch(() => {});
  // Same answer whether or not the account exists, so emails can't be discovered here.
  res.json({ ok: true });
});

r.post('/password/reset', authLimiter, async (req, res) => {
  const b = parse(z.object({ email: zEmail, code: z.string(), password: zPassword }), req.body);
  const u = await findMemberByEmail(b.email);
  if (!u) throw badRequest("That code isn't right or has expired.", { code: "That code isn't right or has expired." });
  await checkCode(u, 'password_reset', b.code, u.email);
  // A reset code proves access to the inbox, so it also verifies the email.
  await userDb(u.role).query('UPDATE users SET password_hash=$2, failed_logins=0, locked_until=NULL, email_verified_at=coalesce(email_verified_at, now()) WHERE id=$1',
    [u.id, await hashPassword(b.password)]);
  await revokeAllSessions(u.role, u.id);
  req.user = u;
  await audit(req, 'user.password_reset', 'account', u.id);
  await securityEvent(req, 'password_reset', { accountId: u.id, role: u.role });
  res.json({ ok: true });
});

r.post('/password/change', requireAuth, async (req, res) => {
  const b = parse(z.object({ currentPassword: z.string().min(1, 'Enter your current password.'), newPassword: zPassword }), req.body);
  const u = await fullUser(req.user.role, req.user.id);
  if (!(await verifyPassword(u.password_hash, b.currentPassword))) throw badRequest('Your current password is wrong.', { currentPassword: 'Your current password is wrong.' });
  await userDb(u.role).query('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, await hashPassword(b.newPassword)]);
  await revokeAllSessions(u.role, u.id, req.session.id_hash);
  await audit(req, 'user.password_changed', 'account', u.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- Sessions
r.get('/sessions', requireAuth, async (req, res) => {
  const rows = await userDb(req.user.role).many(
    `SELECT id_hash, ip, user_agent, created_at, last_seen_at FROM sessions
      WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`, [req.user.id]);
  res.json({
    sessions: rows.map(s => ({
      id: sha256(s.id_hash).slice(0, 16), current: s.id_hash === req.session.id_hash,
      ip: s.ip, device: s.user_agent, createdAt: s.created_at, lastSeenAt: s.last_seen_at,
    })),
  });
});
r.delete('/sessions/:id', requireAuth, async (req, res) => {
  const u = userDb(req.user.role);
  const rows = await u.many('SELECT id_hash FROM sessions WHERE user_id=$1 AND revoked_at IS NULL', [req.user.id]);
  const s = rows.find(x => sha256(x.id_hash).slice(0, 16) === req.params.id);
  if (s) await u.query('UPDATE sessions SET revoked_at=now() WHERE id_hash=$1', [s.id_hash]);
  if (s?.id_hash === req.session.id_hash) res.clearCookie(USER_COOKIE, { path: '/' });
  res.json({ ok: true });
});
r.post('/sessions/revoke-others', requireAuth, async (req, res) => {
  await revokeAllSessions(req.user.role, req.user.id, req.session.id_hash);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- Account details & contact preferences
const accountSchema = z.object({
  firstName: zReqText(60, 'Enter your first name.').optional(),
  lastName: zReqText(60, 'Enter your last name.').optional(),
  email: zEmail.optional(),
  phone: zPhone.optional(),
  preferredContact: z.enum(['email', 'phone', 'both']).optional(),
  bestTimeToContact: zText(100).nullable().optional(),
  additionalContact: zText(300).nullable().optional(),
  showEmail: z.boolean().optional(),
  showPhone: z.boolean().optional(),
});

r.patch('/account', requireAuth, async (req, res) => {
  const b = parse(accountSchema, req.body);
  const u = await fullUser(req.user.role, req.user.id);
  const project = userDb(u.role);
  const emailChanged = !!b.email && b.email !== u.email.toLowerCase();
  const phoneChanged = !!b.phone && b.phone !== u.phone;
  const update = () => project.query(
    `UPDATE users SET
       first_name = coalesce($2, first_name), last_name = coalesce($3, last_name),
       email = coalesce($4, email), phone = coalesce($5, phone),
       email_verified_at = CASE WHEN $6 THEN NULL ELSE email_verified_at END,
       phone_verified_at = CASE WHEN $7 THEN NULL ELSE phone_verified_at END,
       preferred_contact = coalesce($8, preferred_contact),
       best_time_to_contact = CASE WHEN $9 THEN $10 ELSE best_time_to_contact END,
       additional_contact = CASE WHEN $11 THEN $12 ELSE additional_contact END,
       show_email = coalesce($13, show_email), show_phone = coalesce($14, show_phone),
       updated_at = now()
     WHERE id=$1`,
    [u.id, b.firstName, b.lastName, emailChanged ? b.email : null, phoneChanged ? b.phone : null, emailChanged, phoneChanged, b.preferredContact,
      'bestTimeToContact' in b, b.bestTimeToContact ?? null, 'additionalContact' in b, b.additionalContact ?? null, b.showEmail, b.showPhone],
  );
  // A new email or phone must be unique across both user projects: the registry is updated first.
  if (emailChanged || phoneChanged) await changeContact(u, { email: emailChanged ? b.email : null, phone: phoneChanged ? b.phone : null }, update);
  else await update();
  const fresh = await fullUser(u.role, u.id);
  // Changed contact details must be verified again before they're shown as verified.
  if (emailChanged) await sendEmailCode(fresh).catch(() => {});
  if (phoneChanged) await sendPhoneCode(fresh).catch(() => {});
  await audit(req, 'user.account_updated', 'account', u.id, { emailChanged, phoneChanged });
  res.json(meResponse(fresh, req.session.csrf_token));
});

export default r;
