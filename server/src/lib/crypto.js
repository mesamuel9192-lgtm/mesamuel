import crypto from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { config } from '../config.js';

// Argon2id with OWASP-recommended parameters.
const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 };
export const hashPassword = pw => hash(pw, ARGON);
export const verifyPassword = (h, pw) => verify(h, pw).catch(() => false);
// Used so that a login for an unknown email takes as long as a real one.
let dummyHash;
export const dummyVerify = async pw => { dummyHash ??= await hashPassword('dummy-password-1'); await verifyPassword(dummyHash, pw); };

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
/** 6-digit numeric code. */
export const randomCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
export const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// AES-256-GCM for secrets stored in the database (admin MFA secrets).
function key() {
  const k = Buffer.from(config.mfaKey, 'base64');
  if (k.length === 32) return k;
  if (config.isProd) throw new Error('MFA_ENCRYPTION_KEY is missing');
  return crypto.createHash('sha256').update('development-only-key').digest(); // dev/test fallback
}
export function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map(b => b.toString('base64url')).join('.');
}
export function decrypt(blob) {
  const [iv, tag, data] = blob.split('.').map(s => Buffer.from(s, 'base64url'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}
