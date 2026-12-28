/**
 * "Sign in with Google" (OAuth 2.0 authorization code flow with PKCE, OpenID Connect).
 *
 * Off until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set; the pages show no Google button while it is off.
 * Google only tells us who the person is (a verified email address). Everything else is decided here, on the server:
 * which account that email belongs to, whether it is active, and (for admins) whether the authenticator code is
 * still needed. Nothing the browser sends about the account is trusted.
 *
 * The state, PKCE verifier and nonce of a sign-in travel in a short-lived encrypted, httpOnly cookie, so no
 * database table is needed.
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { encrypt, decrypt } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const FLOW_MIN = 10;            // minutes to finish at Google
export const TICKET_MIN = 30;   // minutes to finish a Google sign-up (the rest of the form)

export const GOOGLE_FLOW_COOKIE = 'cjb_google';
export const GOOGLE_TICKET_COOKIE = 'cjb_google_signup';

export const googleEnabled = () => !!(config.google.clientId && config.google.clientSecret);

const b64u = b => b.toString('base64url');
const sealed = obj => encrypt(JSON.stringify(obj));
function unseal(value) {
  try { const o = JSON.parse(decrypt(String(value || ''))); return o && o.exp > Date.now() ? o : null; } catch { return null; }
}

export const flowCookieOpts = path => ({ httpOnly: true, secure: config.isProd, sameSite: 'lax', path, maxAge: FLOW_MIN * 60_000 });
export const ticketCookieOpts = { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/api/auth', maxAge: TICKET_MIN * 60_000 };

/** Where to send the person at Google, plus the cookie that proves the answer comes back to the same browser. */
export function googleStart({ redirectUri, extra = {} }) {
  if (!googleEnabled()) throw new HttpError(404, 'Google sign-in is not available.');
  const state = b64u(crypto.randomBytes(24)), verifier = b64u(crypto.randomBytes(48)), nonce = b64u(crypto.randomBytes(24));
  const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
  const url = `${AUTH_URL}?${new URLSearchParams({
    client_id: config.google.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile',
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  })}`;
  return { url, cookie: sealed({ state, verifier, nonce, redirectUri, extra, exp: Date.now() + FLOW_MIN * 60_000 }) };
}

/** Google's answer: checks it belongs to this browser's sign-in, swaps the code for the ID token, checks the token. */
export async function googleFinish({ cookie, query }) {
  const s = unseal(cookie);
  if (!s) throw new HttpError(400, 'The Google sign-in took too long or was started in another browser. Please try again.');
  if (typeof query.state !== 'string' || query.state !== s.state) throw new HttpError(400, 'The Google sign-in could not be confirmed. Please try again.');
  if (query.error) throw new HttpError(400, 'Google sign-in was cancelled.');
  if (typeof query.code !== 'string' || !query.code) throw new HttpError(400, 'Google did not send a sign-in code. Please try again.');

  let tok;
  try {
    const res = await fetch(TOKEN_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: query.code, client_id: config.google.clientId, client_secret: config.google.clientSecret,
        redirect_uri: s.redirectUri, grant_type: 'authorization_code', code_verifier: s.verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    tok = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(tok.error || `HTTP ${res.status}`);
  } catch (e) {
    console.error('google token exchange failed:', e.message);
    throw new HttpError(502, "Google didn't confirm the sign-in. Please try again.");
  }
  let claims;
  try { claims = JSON.parse(Buffer.from(String(tok.id_token).split('.')[1], 'base64url').toString('utf8')); } catch { claims = null; }
  // The ID token came straight from Google's token endpoint over TLS in exchange for our client secret, so its
  // signature check may be skipped (OpenID Connect Core 1.0, 3.1.3.7). Its claims are still checked.
  if (!claims || !ISSUERS.includes(claims.iss) || claims.aud !== config.google.clientId || !(claims.exp * 1000 > Date.now()) || claims.nonce !== s.nonce) {
    throw new HttpError(400, 'The Google sign-in could not be confirmed. Please try again.');
  }
  if (!claims.email || claims.email_verified !== true) throw new HttpError(400, 'Your Google account has no verified email address.');
  return {
    profile: { sub: String(claims.sub), email: String(claims.email).trim().toLowerCase(), firstName: claims.given_name || '', lastName: claims.family_name || '' },
    extra: s.extra || {},
  };
}

/** A Google sign-up in progress: the verified email and name, kept while the person fills in the rest of the form. */
export const sealTicket = profile => sealed({ ...profile, exp: Date.now() + TICKET_MIN * 60_000 });
export const readTicket = value => unseal(value);

/** Only same-site paths are allowed as the place to go after signing in. */
export const safeNext = (v, fallback) => (typeof v === 'string' && /^\/(?![/\\])[\w\-./?=&%#]*$/.test(v) ? v : fallback);
