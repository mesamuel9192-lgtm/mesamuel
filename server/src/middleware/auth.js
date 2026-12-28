/**
 * Sessions and access control.
 * Members: session rows live in the member's own project (Job Seeker or Employer). The cookie value is
 *   "<js|em>.<random token>"; only the SHA-256 of the token is stored. Every request reloads the member and their
 *   status from their project, so a suspension or ban takes effect immediately.
 * Staff: separate cookie, separate sessions in the Admin project, only on the admin port.
 */
import { db, userDb } from '../db.js';
import { config } from '../config.js';
import { randomToken, sha256, safeEqual } from '../lib/crypto.js';
import { HttpError, unauthorized, forbidden } from '../lib/http.js';
import { clientIp } from '../lib/ip.js';
import { securityEvent } from '../services/audit.js';
import { background } from '../lib/background.js';

export { clientIp };
export const USER_COOKIE = 'cjb_sid';
export const ADMIN_COOKIE = 'cjb_admin';
const PREFIX = { caregiver: 'js', employer: 'em' };
const ROLE_OF = { js: 'caregiver', em: 'employer' };
const cookieOpts = maxAgeMs => ({ httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/', maxAge: maxAgeMs });

// ---------------------------------------------------------------- Members
/** user must include .role */
export async function createSession(req, res, user) {
  const token = randomToken();
  const csrf = randomToken(24);
  await userDb(user.role).query(
    `INSERT INTO sessions (id_hash, user_id, csrf_token, ip, user_agent, expires_at)
     VALUES ($1,$2,$3,$4,$5, now() + make_interval(hours => $6))`,
    [sha256(token), user.id, csrf, clientIp(req), String(req.get('user-agent') || '').slice(0, 300), config.sessionTtlHours],
  );
  res.cookie(USER_COOKIE, `${PREFIX[user.role]}.${token}`, cookieOpts(config.sessionTtlHours * 3600_000));
  return csrf;
}

function parseCookie(value) {
  const m = /^(js|em)\.([\w-]{20,})$/.exec(value || '');
  return m ? { role: ROLE_OF[m[1]], token: m[2] } : null;
}

export async function destroySession(req, res) {
  const c = parseCookie(req.cookies?.[USER_COOKIE]);
  if (c) await userDb(c.role).query('UPDATE sessions SET revoked_at = now() WHERE id_hash=$1', [sha256(c.token)]).catch(() => {});
  res.clearCookie(USER_COOKIE, { path: '/' });
}

export const revokeAllSessions = (role, userId, exceptHash = null) =>
  userDb(role).query('UPDATE sessions SET revoked_at = now() WHERE user_id=$1 AND revoked_at IS NULL AND ($2::text IS NULL OR id_hash <> $2)', [userId, exceptHash]);

/** Attaches req.user (with .role) and req.session for caregivers and employers. */
export async function loadUser(req, _res, next) {
  const c = parseCookie(req.cookies?.[USER_COOKIE]);
  if (!c) return next();
  const u = userDb(c.role);
  const row = await u.one(
    `SELECT s.id_hash, s.csrf_token, s.last_seen_at,
            u.id, u.first_name, u.last_name, u.email, u.phone, u.status, u.email_verified_at, u.phone_verified_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [sha256(c.token)],
  );
  if (row && row.status === 'active') {
    row.role = c.role;
    req.session = row; req.user = row;
    if (Date.now() - new Date(row.last_seen_at).getTime() > 5 * 60_000) {
      background(u.query('UPDATE sessions SET last_seen_at = now() WHERE id_hash=$1', [row.id_hash]), 'session touch');
    }
  }
  next();
}

// ---------------------------------------------------------------- CSRF
/**
 * - Requests with a session must send the session's token in the X-CSRF-Token header.
 * - Requests from another site (Origin header) are refused.
 * - Bodies must be JSON or multipart, so plain HTML forms on other sites can't post here.
 */
export function csrf(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    let ok = false;
    try { ok = new URL(origin).host === req.get('host'); } catch { ok = false; }
    if (!ok) return next(forbidden('Request blocked.'));
  }
  const type = req.get('content-type') || '';
  if (req.get('content-length') !== '0' && type && !type.startsWith('application/json') && !type.startsWith('multipart/form-data')) {
    return next(new HttpError(415, 'Unsupported request.'));
  }
  const s = req.adminSession || req.session;
  // Page-view beacons can't carry headers; they only record traffic (same-site Origin is still required above).
  if (s && !(req.path === '/track' && !req.adminSession) && !safeEqual(req.get('x-csrf-token') || '', s.csrf_token)) {
    return next(forbidden('Your session has expired. Refresh the page and try again.'));
  }
  next();
}

export const requireAuth = (req, _res, next) => (req.user ? next() : next(unauthorized()));
/** Job search, job pages, caregiver search and profiles are for signed-in members only. */
export const membersOnly = (req, _res, next) => (req.user ? next() : next(unauthorized('Log in or join free to search and apply for jobs.')));

export const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (!roles.includes(req.user.role)) return next(forbidden());
  next();
};

/** Posting, applying, inviting and messaging need a verified email and phone. */
/** Verified: email, and phone too once phone codes are on (config.phoneCodes). */
export const isVerified = u => !!u?.email_verified_at && (!!u.phone_verified_at || !config.phoneCodes);
export const requireVerified = (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (!isVerified(req.user)) {
    return next(new HttpError(403, config.phoneCodes ? 'Verify your email and phone number first.' : 'Verify your email first.', { code: 'verification_required' }));
  }
  next();
};

// ---------------------------------------------------------------- Staff (admin app only)
export async function createAdminSession(req, res, adminUser, { mfaPassed = false } = {}) {
  const token = randomToken();
  const csrf = randomToken(24);
  await db.admin.query(
    `INSERT INTO admin_sessions (id_hash, admin_id, csrf_token, mfa_passed, ip, user_agent, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(hours => $7))`,
    [sha256(token), adminUser.id, csrf, mfaPassed, clientIp(req), String(req.get('user-agent') || '').slice(0, 300), config.adminSessionTtlHours],
  );
  res.cookie(ADMIN_COOKIE, token, { ...cookieOpts(config.adminSessionTtlHours * 3600_000), sameSite: 'strict' });
  return csrf;
}

export async function destroyAdminSession(req, res) {
  const token = req.cookies?.[ADMIN_COOKIE];
  if (token) await db.admin.query('UPDATE admin_sessions SET revoked_at = now() WHERE id_hash=$1', [sha256(token)]).catch(() => {});
  res.clearCookie(ADMIN_COOKIE, { path: '/' });
}

export const revokeAdminSessions = adminId => db.admin.query('UPDATE admin_sessions SET revoked_at=now() WHERE admin_id=$1 AND revoked_at IS NULL', [adminId]);

/** Attaches req.admin and req.adminSession. */
export async function loadAdmin(req, _res, next) {
  const token = req.cookies?.[ADMIN_COOKIE];
  if (!token) return next();
  const row = await db.admin.one(
    `SELECT s.id_hash, s.csrf_token, s.mfa_passed, s.last_seen_at,
            a.id, a.role, a.first_name, a.last_name, a.email, a.status, a.mfa_enabled_at
       FROM admin_sessions s JOIN admin_users a ON a.id = s.admin_id
      WHERE s.id_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [sha256(token)],
  );
  if (row && row.status === 'active') {
    req.adminSession = row; req.admin = row;
    if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
      background(db.admin.query('UPDATE admin_sessions SET last_seen_at = now() WHERE id_hash=$1', [row.id_hash]), 'admin session touch');
    }
  }
  next();
}

// Super Admin setting (Admin project, security_config 'admin_network'):
//   approved: only from networks on the approved list (default)
//   any:      from any network (for VPNs whose address changes); password and authenticator code are still required
let networkCache = { at: 0, mode: 'approved' };
export async function adminNetworkMode() {
  if (Date.now() - networkCache.at < 30_000) return networkCache.mode;
  const row = await db.admin.one("SELECT value FROM security_config WHERE key='admin_network'").catch(() => null);
  networkCache = { at: Date.now(), mode: row?.value?.mode === 'any' ? 'any' : 'approved' };
  return networkCache.mode;
}
export const forgetNetworkMode = () => { networkCache.at = 0; };

export async function ipAllowed(ip) {
  if (await adminNetworkMode() === 'any') return true;
  if (!ip) return false;
  return !!(await db.admin.one('SELECT 1 FROM vpn_networks WHERE $1::inet <<= cidr LIMIT 1', [ip]).catch(() => null));
}

/** Approved VPN network on every admin request. */
export async function requireApprovedNetwork(req, _res, next) {
  if (await ipAllowed(clientIp(req))) return next();
  await securityEvent(req, 'admin_ip_blocked', { adminId: req.admin?.id ?? null, meta: { path: req.path } });
  // Showing visitors their own address leaks nothing and lets the owner confirm TRUST_PROXY is right behind a host.
  next(forbidden(`Admin access is only available from an approved network. Your address, as this server sees it: ${clientIp(req) || 'unknown'}.`));
}

/** Signed in as staff, with two-step verification completed. */
export function requireAdmin(req, _res, next) {
  if (!req.admin) return next(unauthorized('Please sign in to the admin area.'));
  if (!req.adminSession.mfa_passed) return next(new HttpError(401, 'Two-step verification is required.', { code: 'mfa_required' }));
  next();
}

export const requireSuperAdmin = (req, _res, next) => (req.admin?.role === 'super_admin' ? next() : next(forbidden('Only a Super Admin can do this.')));

export const ADMIN_PERMISSIONS = ['users.manage', 'applications.manage', 'fraud.review', 'jobs.moderate', 'reports.review', 'audit.view', 'employers.verify', 'webjobs.manage', 'analytics.view', 'collector.manage', 'templates.manage', 'referrals.manage'];

/**
 * What each permission covers, for the Super Admin's permission form. view: what "View only" allows; edit: what
 * "View and change" adds (null: there is nothing to change, so only "View" is offered).
 * webjobs.manage is not listed: nothing in the Admin uses it yet, so offering it would promise access that does nothing.
 */
export const PERMISSION_INFO = [
  { key: 'users.manage', label: 'Accounts', view: 'Search accounts and open their details', edit: 'Block, suspend, unblock, add notes and delete accounts' },
  { key: 'fraud.review', label: 'Fraud monitoring', view: 'See fraud alerts, risk scores and blocked emails', edit: 'Resolve alerts, release blocked emails, recompute risk and check IP addresses' },
  { key: 'applications.manage', label: 'Applications', view: 'See every application to employer jobs and its history', edit: 'Change an application\'s status (new, reviewing, shortlisted, hired, not selected)' },
  { key: 'jobs.moderate', label: 'Job moderation', view: 'See jobs waiting for review', edit: 'Approve, reject and take down jobs, and post jobs' },
  { key: 'reports.review', label: 'Reports and feedback', view: 'Read reports and feedback', edit: 'Resolve or dismiss reports and mark feedback as read or done' },
  { key: 'employers.verify', label: 'Employer verification', view: 'See verification requests', edit: 'Approve or reject employer verification' },
  { key: 'collector.manage', label: 'Job collection', view: 'See job sources, imported listings, runs and errors', edit: 'Add and change sources, run collection, approve or reject listings, edit categories and companies' },
  { key: 'templates.manage', label: 'Email, alarm and job ad templates', view: 'See the templates', edit: 'Edit, test and delete templates' },
  { key: 'referrals.manage', label: 'Referrals', view: 'See referrals and rewards', edit: 'Review referrals and approve or reject rewards' },
  { key: 'analytics.view', label: 'Site traffic and dashboard', view: 'See traffic, charts and the location map', edit: null },
  { key: 'audit.view', label: 'Audit log', view: 'Read the audit log', edit: null },
];

/** Looking (GET) needs the permission at either level; any change (POST, PUT, PATCH, DELETE) needs "edit". */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const requirePermission = perm => async (req, _res, next) => {
  if (req.admin?.role === 'super_admin') return next();
  const row = await db.admin.one('SELECT access FROM admin_permissions WHERE admin_id=$1 AND permission=$2', [req.admin.id, perm]);
  if (!row) return next(forbidden(`You need the "${perm}" permission.`));
  if (READ_METHODS.has(req.method) || row.access === 'edit') return next();
  return next(forbidden(`You can view this but not change it ("${perm}" is view only). A Super Admin can give you change access.`));
};
