// Sign-up with verification first: the account is created only after the email code and the phone code are both
// confirmed. Until then the sign-up waits in pending_signups (in the member's own project) for 30 minutes.
//
// Repeated requests for the same email are limited: more than SIGNUP_LIMIT sign-up / resend requests within an
// hour, or FAILED_LIMIT sign-ups cancelled for wrong codes, block that email for BLOCK_HOURS (Admin project).
import crypto from 'node:crypto';
import { db, userDb } from '../db.js';
import { config } from '../config.js';
import { sha256, randomCode } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';
import { emailHash } from './accounts.js';
import { sendMail } from './mailer.js';
import { render } from './templates.js';
import { startPhoneVerification, providerOwnsCodes, checkPhoneWithProvider } from './sms.js';

export const PENDING_MIN = 30;
export const CODE_MIN = 30;          // a code works while the sign-up is pending
export const MAX_WRONG = 5;          // wrong codes before the sign-up is cancelled
export const MAX_RESENDS = 5;
export const RESEND_GAP_SEC = 45;
export const SIGNUP_LIMIT = 6;       // sign-up + resend requests per email per hour
export const FAILED_LIMIT = 2;       // cancelled sign-ups per email per day
export const BLOCK_HOURS = 24;
export const SIGNUP_COOKIE = 'cjb_signup';

/** Whether the phone code is needed to finish sign-up (SIGNUP_PHONE_CODE=later: verify the phone after sign-up). */
export const phoneCodeRequired = () => config.phoneCodes;

const tooMany = (msg) => new HttpError(429, msg);
const hint = email => { const [u, d] = String(email).split('@'); return `${u.slice(0, 2)}***@${d || ''}`; };
const codeHash = (id, kind, code) => sha256(`signup:${id}:${kind}:${code}`);
const fmt = d => new Date(d).toUTCString().replace(':00 GMT', ' UTC');

/** Throws when this email is blocked. */
export async function assertNotBlocked(email) {
  const b = await db.admin.one('SELECT blocked_until FROM blocked_signup_emails WHERE email_hash=$1 AND released_at IS NULL AND blocked_until > now()', [emailHash(email)]);
  if (b) throw tooMany(`This email is blocked from signing up until ${fmt(b.blocked_until)} because of too many requests. If this is a mistake, contact us through the help center.`);
}

/** Record a request (or a failed sign-up) for this email, and block it when the limits are passed. */
export async function recordAttempt(email, kind, ip) {
  const h = emailHash(email);
  await db.admin.query('INSERT INTO signup_attempts (email_hash, kind, ip) VALUES ($1,$2,$3)', [h, kind, ip || null]);
  const c = await db.admin.one(
    `SELECT count(*) FILTER (WHERE kind IN ('request','resend') AND created_at > now() - interval '1 hour')::int AS req,
            count(*) FILTER (WHERE kind = 'failed' AND created_at > now() - interval '1 day')::int AS failed
       FROM signup_attempts WHERE email_hash=$1
        AND created_at > coalesce((SELECT released_at FROM blocked_signup_emails WHERE email_hash=$1), '-infinity')`, [h]);
  const reason = c.req > SIGNUP_LIMIT ? `More than ${SIGNUP_LIMIT} sign-up or code requests within an hour`
    : c.failed >= FAILED_LIMIT ? `${c.failed} sign-ups cancelled for wrong codes within a day` : null;
  if (!reason) return;
  await db.admin.query(
    `INSERT INTO blocked_signup_emails (email_hash, email_hint, reason, blocked_until) VALUES ($1,$2,$3, now() + make_interval(hours => $4))
     ON CONFLICT (email_hash) DO UPDATE SET reason=EXCLUDED.reason, blocked_until=EXCLUDED.blocked_until, created_at=now(), released_at=NULL, released_by=NULL`,
    [h, hint(email), reason, BLOCK_HOURS]);
  await db.admin.query("INSERT INTO security_events (kind, meta) VALUES ('signup_email_blocked', $1)", [JSON.stringify({ email: hint(email), reason })]).catch(() => {});
  throw tooMany(`Too many sign-up requests for this email. It is blocked for ${BLOCK_HOURS} hours.`);
}

/** Admin: emails blocked now (masked hints only). */
export async function listBlockedSignupEmails() {
  return db.admin.many(`SELECT email_hash AS id, email_hint AS "emailHint", reason, blocked_until AS "blockedUntil", created_at AS "createdAt"
    FROM blocked_signup_emails WHERE released_at IS NULL AND blocked_until > now() ORDER BY created_at DESC LIMIT 200`);
}

/** Admin: lift a block. Earlier requests stop counting toward a new block. */
export async function releaseSignupEmail(id, adminId) {
  return db.admin.one(`UPDATE blocked_signup_emails SET released_at=now(), released_by=$2
    WHERE email_hash=$1 AND released_at IS NULL RETURNING email_hint AS "emailHint"`, [id, adminId]);
}

async function sendCode(p, kind, project) {
  const code = randomCode();
  const col = kind === 'email' ? 'email_code_hash' : 'phone_code_hash';
  await project.query(`UPDATE pending_signups SET ${col}=$2, last_sent_at=now() WHERE id=$1`, [p.id, codeHash(p.id, kind, code)]);
  if (kind === 'email') {
    await sendMail({ to: p.email, ...(await render('email.verify', { firstName: p.data.firstName, code, minutes: CODE_MIN })) });
  } else {
    await startPhoneVerification(p.phone, code);
  }
}

/** Create a pending sign-up and send both codes. Returns the cookie token. */
/** emailVerified: the email was already confirmed by Google, so no email code is sent or needed. */
export async function startSignup(role, { email, phone, passwordHash, data, ip, emailVerified = false }) {
  const project = userDb(role);
  const id = crypto.randomUUID(), token = crypto.randomBytes(32).toString('base64url');
  // One pending sign-up per email: a new attempt replaces the earlier one (in either project).
  for (const r of ['caregiver', 'employer']) await userDb(r).query('DELETE FROM pending_signups WHERE lower(email)=lower($1) OR expires_at < now()', [email]);
  const p = await project.one(
    `INSERT INTO pending_signups (id, token_hash, email, phone, password_hash, data, ip, expires_at, email_ok)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(mins => $8), $9) RETURNING *`,
    [id, sha256(token), email, phone, passwordHash, JSON.stringify({ ...data, role }), ip, PENDING_MIN, emailVerified]);
  await Promise.allSettled([emailVerified ? null : sendCode(p, 'email', project), phoneCodeRequired() ? sendCode(p, 'phone', project) : null]);
  return { token, pending: p };
}

/** The pending sign-up for this cookie token, or null. */
export async function findPending(token) {
  if (!token || typeof token !== 'string' || token.length > 100) return null;
  for (const role of ['caregiver', 'employer']) {
    const p = await userDb(role).one('SELECT * FROM pending_signups WHERE token_hash=$1 AND expires_at > now()', [sha256(token)]);
    if (p) return { ...p, role };
  }
  return null;
}

export const pendingOut = p => ({
  email: p.email, phone: p.phone, role: p.role, expiresAt: p.expires_at,
  emailVerified: p.email_ok, phoneVerified: p.phone_ok, phoneRequired: phoneCodeRequired(),
});

/** Check one code. Wrong codes count; at MAX_WRONG the sign-up is cancelled (and counted towards a block). */
export async function checkSignupCode(p, kind, code, ip) {
  const project = userDb(p.role);
  const clean = String(code || '').trim();
  let ok = false;
  if (/^\d{6}$/.test(clean)) {
    if (kind === 'phone' && providerOwnsCodes()) ok = await checkPhoneWithProvider(p.phone, clean).catch(() => false);
    else {
      const stored = kind === 'email' ? p.email_code_hash : p.phone_code_hash;
      ok = !!stored && stored === codeHash(p.id, kind, clean);   // a code works while the sign-up is pending (30 minutes)
    }
  }
  if (ok) {
    const col = kind === 'email' ? 'email_ok' : 'phone_ok';
    return project.one(`UPDATE pending_signups SET ${col}=true WHERE id=$1 RETURNING *`, [p.id]).then(x => ({ ...x, role: p.role }));
  }
  const { wrong_codes: wrong } = await project.one('UPDATE pending_signups SET wrong_codes=wrong_codes+1 WHERE id=$1 RETURNING wrong_codes', [p.id]);
  if (wrong >= MAX_WRONG) {
    await project.query('DELETE FROM pending_signups WHERE id=$1', [p.id]);
    await recordAttempt(p.email, 'failed', ip);
    throw new HttpError(400, 'Too many wrong codes. Your sign-up was cancelled and no account was created. You can start again.', { cancelled: true });
  }
  throw new HttpError(400, "That code isn't right.", { fields: { code: `That code isn't right. ${MAX_WRONG - wrong} tries left.` } });
}

/** Send one code again (limited). */
export async function resendSignupCode(p, kind, ip) {
  if (kind === 'phone' && !phoneCodeRequired()) throw new HttpError(400, 'No phone code is needed now.');
  if (Date.now() - new Date(p.last_sent_at).getTime() < RESEND_GAP_SEC * 1000) throw tooMany('Please wait a moment before asking for another code.');
  if (p.resends >= MAX_RESENDS) throw tooMany('Too many codes sent for this sign-up. Start again in a while.');
  await recordAttempt(p.email, 'resend', ip);
  const project = userDb(p.role);
  await project.query('UPDATE pending_signups SET resends=resends+1 WHERE id=$1', [p.id]);
  await sendCode(p, kind, project);
}

export const signupComplete = p => p.email_ok && (p.phone_ok || !phoneCodeRequired());

/** Housekeeping: expired pending sign-ups and old attempt records. */
export async function pruneSignups() {
  let n = 0;
  for (const r of ['caregiver', 'employer']) n += (await userDb(r).query('DELETE FROM pending_signups WHERE expires_at < now()')).rowCount;
  await db.admin.query("DELETE FROM signup_attempts WHERE created_at < now() - interval '7 days'");
  return { expiredPendingSignups: n };
}

export const signupCookieOpts = { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/api/auth', maxAge: PENDING_MIN * 60_000 };
