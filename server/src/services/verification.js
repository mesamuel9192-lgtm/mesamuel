import { userDb } from '../db.js';
import { randomCode, sha256, safeEqual } from '../lib/crypto.js';
import { badRequest, tooMany } from '../lib/http.js';
import { sendMail } from './mailer.js';
import { startPhoneVerification, providerOwnsCodes, checkPhoneWithProvider } from './sms.js';

const TTL_MIN = { email: 30, phone: 10, password_reset: 30 };
const MAX_ATTEMPTS = 5;
const RESEND_GAP_SEC = 45;

async function issue(user, purpose, target) {
  const last = await userDb(user.role).one(
    'SELECT created_at FROM verification_codes WHERE user_id=$1 AND purpose=$2 ORDER BY created_at DESC LIMIT 1',
    [user.id, purpose],
  );
  if (last && Date.now() - new Date(last.created_at).getTime() < RESEND_GAP_SEC * 1000) {
    throw tooMany('Please wait a moment before asking for another code.');
  }
  // Only the newest code works.
  await userDb(user.role).query('UPDATE verification_codes SET consumed_at = now() WHERE user_id=$1 AND purpose=$2 AND consumed_at IS NULL', [user.id, purpose]);
  const code = randomCode();
  await userDb(user.role).query(
    `INSERT INTO verification_codes (user_id, purpose, target, code_hash, expires_at)
     VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5))`,
    [user.id, purpose, target, sha256(`${purpose}:${user.id}:${code}`), TTL_MIN[purpose]],
  );
  return code;
}

export async function sendEmailCode(user) {
  const code = await issue(user, 'email', user.email);
  await sendMail({
    to: user.email,
    subject: 'Your Care Job Board verification code',
    text: `Hi ${user.first_name},\n\nYour email verification code is ${code}. It expires in ${TTL_MIN.email} minutes.\n\nIf you didn't create an account, you can ignore this email.`,
  });
}

export async function sendPhoneCode(user) {
  if (!user.phone) throw badRequest('Add a phone number first.');
  const code = await issue(user, 'phone', user.phone);
  await startPhoneVerification(user.phone, code);
}

export async function sendPasswordResetCode(user) {
  const code = await issue(user, 'password_reset', user.email);
  await sendMail({
    to: user.email,
    subject: 'Reset your Care Job Board password',
    text: `Hi ${user.first_name},\n\nYour password reset code is ${code}. It expires in ${TTL_MIN.password_reset} minutes.\n\nIf you didn't ask to reset your password, you can ignore this email. Your password won't change.`,
  });
}

/**
 * Check a code. The code must be for the same email/phone the user has now,
 * so changing your email or phone after a code was sent makes the old code useless.
 */
export async function checkCode(user, purpose, code, target) {
  const bad = () => badRequest("That code isn't right or has expired.", { code: "That code isn't right or has expired." });
  if (!/^\d{6}$/.test(String(code || ''))) throw bad();
  const row = await userDb(user.role).one(
    `SELECT id, code_hash, attempts, target FROM verification_codes
      WHERE user_id=$1 AND purpose=$2 AND consumed_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC LIMIT 1`,
    [user.id, purpose],
  );
  if (!row || row.target !== target) throw bad();
  if (row.attempts >= MAX_ATTEMPTS) throw tooMany('Too many wrong codes. Ask for a new code.');

  let ok;
  if (purpose === 'phone' && providerOwnsCodes()) ok = await checkPhoneWithProvider(target, code);
  else ok = safeEqual(row.code_hash, sha256(`${purpose}:${user.id}:${code}`));

  if (!ok) {
    await userDb(user.role).query('UPDATE verification_codes SET attempts = attempts + 1 WHERE id=$1', [row.id]);
    throw bad();
  }
  await userDb(user.role).query('UPDATE verification_codes SET consumed_at = now() WHERE id=$1', [row.id]);
}
