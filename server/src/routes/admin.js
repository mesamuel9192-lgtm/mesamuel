// Admin API. Mounted only on the admin server (ADMIN_PORT), behind the approved-network check.
// Staff, the account registry, fraud data, reports and logs: Admin project.
// Member details: the Job Seeker / Employer projects. Site settings and content: Website project.
import { htmlToText } from '../lib/text.js';
import { Router } from 'express';
import { z } from 'zod';
import QRCode from 'qrcode';
import { generateSecret, generateURI, verify as verifyTotp } from 'otplib';
import { db, userDb } from '../db.js';
import { parse, notFound, forbidden, badRequest, conflict, unauthorized, paging, zEmail, zPassword, zReqText, zText } from '../lib/http.js';
import { hashPassword, verifyPassword, dummyVerify, encrypt, decrypt } from '../lib/crypto.js';
import { clientIp, isPrivateIp } from '../lib/ip.js';
import { upload } from './files.js';
import { photoOrNull } from './company.js';
import { requestGeo } from '../lib/geo.js';
import { lookupZip } from '../services/geo.js';
import { config } from '../config.js';
import {
  createAdminSession, destroyAdminSession, revokeAdminSessions, requireAdmin, requireSuperAdmin, requirePermission, PERMISSION_INFO,
  ipAllowed, ADMIN_PERMISSIONS, adminNetworkMode, forgetNetworkMode,
} from '../middleware/auth.js';
import { authLimiter } from '../middleware/limits.js';
import { audit, securityEvent } from '../services/audit.js';
import { getSetting, setSetting } from '../services/settings.js';
import { notifySafe } from '../services/notify.js';
import { sendFile } from './files.js';
import { FACTORS } from '../services/matching.js';
import { displayName } from '../services/present.js';
import { memberNames, notifyMatchingCaregivers } from '../services/jobs.js';
import { forgetShowcase } from './feedback.js';
import { ACCOUNT_ACTIONS, performAccountAction, deleteMemberAccount } from '../services/accounts.js';
import { background } from '../lib/background.js';
import { analyzeAccount, getFraudRules, SIGNALS } from '../services/risk.js';
import { listBlockedSignupEmails, releaseSignupEmail } from '../services/signup.js';
import { humanCheck, humanCheckPublic, humanCheckForAdmin, saveHumanCheck, getHumanCheck, testHumanCheckSecret } from '../services/humanCheck.js';
import { paymentConfigForAdmin, savePaymentConfig, getPaymentConfig, recentUnlocks, stripe as stripeCall, keyMode } from '../services/payments.js';
import { lookupIp } from '../services/ipintel.js';
import { trafficReport, trafficForIp } from '../services/traffic.js';
import { dashboard } from '../services/dashboard.js';
import { locationMap } from '../services/locations.js';
import collectorRoutes from './adminCollector.js';
import ghostRoutes from './adminGhosts.js';
import referralAdminRoutes from './adminReferrals.js';
import leadDiscoveryRoutes from './adminLeads.js';
import { jobSchema, createEmployerJob } from './jobs.js';
import { setApplicationStatus, STATUS_LABEL } from './applications.js';
import { checkJobCategories } from '../services/jobTypes.js';
import { TEMPLATES, TEMPLATE_SETTING, loadTemplates, fill, placeholders, render } from '../services/templates.js';
import { sendMail } from '../services/mailer.js';
import { CARE_CATEGORIES, EMPLOYMENT_TYPES, zTags } from '../lib/http.js';
import crypto from 'node:crypto';
import { googleEnabled, googleStart, googleFinish, GOOGLE_FLOW_COOKIE, flowCookieOpts } from '../services/google.js';

const r = Router();
const A = db.admin, em = db.employer, js = db.jobseeker, web = db.website;
const nameOf = n => (n ? n.orgName || displayName(n.first, n.last) : 'Unknown member');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ================= Sign-in =================
/** Admin sign-in is refused outright from networks that aren't on the approved VPN list. */
async function vpnGate(req) {
  if (!(await ipAllowed(clientIp(req)))) {
    await securityEvent(req, 'admin_ip_blocked', { meta: { path: req.path } });
    throw forbidden('Admin access is only available from an approved network.');
  }
}

r.get('/auth/human-check', async (_req, res) => { res.json(await humanCheckPublic()); });
r.post('/auth/login', authLimiter, humanCheck, async (req, res) => {
  await vpnGate(req);
  const b = parse(z.object({ email: zEmail, password: z.string().min(1).max(200) }), req.body);
  const u = await A.one('SELECT * FROM admin_users WHERE email=$1', [b.email]);
  const fail = () => unauthorized("That email and password don't match an admin account.");
  if (!u) { await dummyVerify(b.password); await securityEvent(req, 'admin_login_failed', { meta: { unknownEmail: true } }); throw fail(); }
  if (u.locked_until && new Date(u.locked_until) > new Date()) throw forbidden('Too many failed attempts. Try again later.');
  if (!(await verifyPassword(u.password_hash, b.password))) {
    const fails = u.failed_logins + 1;
    await A.query("UPDATE admin_users SET failed_logins=$2, locked_until = CASE WHEN $3 THEN now() + interval '30 minutes' END WHERE id=$1", [u.id, fails >= 5 ? 0 : fails, fails >= 5]);
    await securityEvent(req, fails >= 5 ? 'admin_locked' : 'admin_login_failed', { adminId: u.id });
    throw fail();
  }
  if (u.status !== 'active') { await securityEvent(req, 'admin_login_inactive', { adminId: u.id }); throw forbidden('This admin account is not active.'); }
  await A.query('UPDATE admin_users SET failed_logins=0, locked_until=NULL WHERE id=$1', [u.id]);
  // With two-step verification off, the password alone completes the sign-in.
  const csrf = await createAdminSession(req, res, u, { mfaPassed: !u.mfa_enabled_at });
  await securityEvent(req, 'admin_password_ok', { adminId: u.id });

  // Two-step verification is optional: an admin turns it on in Account. With it on, the code is asked next.
  if (!u.mfa_enabled_at) {
    req.admin = req.admin || { id: u.id, role: u.role, email: u.email };
    await finishLogin(req, u);
    return res.json({ csrfToken: csrf, mfa: 'off' });
  }
  res.json({ csrfToken: csrf, mfa: 'required' });
});

/** Everything a completed sign-in records: last sign-in, new address check, IP history, security event, audit. */
async function finishLogin(req, u) {
  await A.query('UPDATE admin_users SET last_login_at=now() WHERE id=$1', [u.id]);
  // A sign-in from an address this admin hasn't used before is recorded as a security event.
  const seen = await A.one("SELECT 1 FROM ip_history WHERE admin_id=$1 AND event='admin_login' AND ip=$2::inet LIMIT 1", [u.id, clientIp(req)]).catch(() => null);
  if (!seen) await securityEvent(req, 'admin_new_ip', { adminId: u.id, meta: { networkMode: await adminNetworkMode() } });
  const g = requestGeo(req);
  await A.query("INSERT INTO ip_history (admin_id, event, ip, user_agent, country, region, city, lat, lng) VALUES ($1,'admin_login',$2,$3,$4,$5,$6,$7,$8)",
    [u.id, clientIp(req), String(req.get('user-agent') || '').slice(0, 300), g.country ?? null, g.region ?? null, g.city ?? null, g.lat ?? null, g.lng ?? null]);
  await securityEvent(req, 'admin_login', { adminId: u.id });
  await audit(req, 'admin.login', 'admin', u.id);
}

r.post('/auth/mfa', authLimiter, async (req, res) => {
  await vpnGate(req);
  if (!req.admin || !req.adminSession) throw unauthorized('Please sign in again.');
  const { code } = parse(z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app.') }), req.body);
  const u = await A.one('SELECT * FROM admin_users WHERE id=$1', [req.admin.id]);
  const ok = u.mfa_enabled_at && u.mfa_secret && (await verifyTotp({ secret: decrypt(u.mfa_secret), token: code, epochTolerance: 30 }).catch(() => ({ valid: false }))).valid;
  if (!ok) {
    await securityEvent(req, 'admin_mfa_failed', { adminId: u.id });
    const { n } = await A.one("SELECT count(*)::int AS n FROM security_events WHERE admin_id=$1 AND kind='admin_mfa_failed' AND created_at > now() - interval '15 minutes'", [u.id]);
    if (n >= 5) { await destroyAdminSession(req, res); throw forbidden('Too many wrong codes. Sign in again.'); }
    throw badRequest("That code isn't right.", { code: "That code isn't right. Check your authenticator app's time." });
  }
  await A.query('UPDATE admin_sessions SET mfa_passed=true WHERE id_hash=$1', [req.adminSession.id_hash]);
  await finishLogin(req, u);
  res.json({ ok: true, csrfToken: req.adminSession.csrf_token });
});

// ---------- Sign in with Google (existing admin accounts only) ----------
// Google stands in for the password only. The approved-network rule, the account status and lock, and the
// authenticator code (when the admin turned it on) are still checked here, exactly as for a password sign-in.
const ADMIN_GOOGLE_PATH = '/api/admin/auth/google';
r.get('/auth/providers', (req, res) => res.json({ google: googleEnabled() }));

r.get('/auth/google/start', authLimiter, async (req, res) => {
  await vpnGate(req);
  const { url, cookie } = googleStart({ redirectUri: `${config.adminAppUrl}${ADMIN_GOOGLE_PATH}/callback` });
  res.cookie(GOOGLE_FLOW_COOKIE, cookie, flowCookieOpts(ADMIN_GOOGLE_PATH));
  res.redirect(302, url);
});

r.get('/auth/google/callback', authLimiter, async (req, res) => {
  const flow = req.cookies?.[GOOGLE_FLOW_COOKIE];
  res.clearCookie(GOOGLE_FLOW_COOKIE, { path: ADMIN_GOOGLE_PATH });
  const back = msg => res.redirect(302, `/login?google_error=${encodeURIComponent(msg)}`);
  let g;
  try {
    await vpnGate(req);
    g = await googleFinish({ cookie: flow, query: req.query });
  } catch (e) {
    return back(e.status && e.status < 500 ? e.message : "Google sign-in didn't work. Please try again.");
  }
  const u = await A.one('SELECT * FROM admin_users WHERE email=$1', [g.profile.email]);
  if (!u) {
    await securityEvent(req, 'admin_login_failed', { meta: { unknownEmail: true, method: 'google' } });
    return back("This Google account doesn't belong to an admin. Admin accounts are created by a Super Admin.");
  }
  if (u.locked_until && new Date(u.locked_until) > new Date()) return back('Too many failed attempts. Try again later.');
  if (u.status !== 'active') { await securityEvent(req, 'admin_login_inactive', { adminId: u.id, meta: { method: 'google' } }); return back('This admin account is not active.'); }
  await A.query('UPDATE admin_users SET failed_logins=0, locked_until=NULL WHERE id=$1', [u.id]);
  await createAdminSession(req, res, u, { mfaPassed: !u.mfa_enabled_at });
  await securityEvent(req, 'admin_password_ok', { adminId: u.id, meta: { method: 'google' } });
  if (!u.mfa_enabled_at) {
    req.admin = req.admin || { id: u.id, role: u.role, email: u.email };
    await finishLogin(req, u);
    return res.redirect(302, '/');
  }
  res.redirect(302, '/login?step=mfa');   // the authenticator code is asked next
});

/** A sign-in that still needs its authenticator code (after Google): its security token, for the code form. */
r.get('/auth/session', (req, res) => {
  if (!req.admin || !req.adminSession) return res.json({ session: null });
  res.json({ session: { mfa: req.adminSession.mfa_passed ? 'done' : 'required' }, csrfToken: req.adminSession.csrf_token });
});

r.post('/auth/logout', async (req, res) => {
  if (req.admin) await audit(req, 'admin.logout', 'admin', req.admin.id);
  await destroyAdminSession(req, res);
  res.json({ ok: true });
});

// Everything below: approved network + admin + MFA, checked on every request.
r.use(requireAdmin);

r.get('/auth/me', async (req, res) => {
  const rows = req.admin.role === 'super_admin' ? ADMIN_PERMISSIONS.map(permission => ({ permission, access: 'edit' }))
    : await A.many('SELECT permission, access FROM admin_permissions WHERE admin_id=$1', [req.admin.id]);
  const perms = rows.map(p => p.permission);
  // access: "view" (look only) or "edit" (look and change) for each permission. The server checks it on every request.
  const access = Object.fromEntries(rows.map(p => [p.permission, p.access]));
  res.json({ user: { id: req.admin.id, role: req.admin.role, name: `${req.admin.first_name} ${req.admin.last_name}`, email: req.admin.email, permissions: perms, access }, siteUrl: config.appUrl, csrfToken: req.adminSession.csrf_token });
});

// ================= My account (the signed-in admin's own settings) =================
/** Checks the admin's current password before a sensitive change; wrong answers are security events. */
async function confirmPassword(req, password) {
  const u = await A.one('SELECT * FROM admin_users WHERE id=$1', [req.admin.id]);
  if (!password || !(await verifyPassword(u.password_hash, password))) {
    await securityEvent(req, 'admin_password_check_failed', { adminId: u.id });
    throw badRequest('Your current password is not right.', { currentPassword: 'Your current password is not right.' });
  }
  return u;
}
const otherSessions = req => A.query('UPDATE admin_sessions SET revoked_at=now() WHERE admin_id=$1 AND id_hash<>$2 AND revoked_at IS NULL', [req.admin.id, req.adminSession.id_hash]);

r.get('/account', async (req, res) => {
  const [u, sessions, signIns] = await Promise.all([
    A.one('SELECT id, role, first_name, last_name, email, mfa_enabled_at, last_login_at, password_changed_at, created_at FROM admin_users WHERE id=$1', [req.admin.id]),
    A.many(`SELECT id_hash = $2 AS current, host(ip) AS ip, user_agent, created_at, last_seen_at FROM admin_sessions
              WHERE admin_id=$1 AND revoked_at IS NULL AND expires_at > now() AND mfa_passed ORDER BY last_seen_at DESC`, [req.admin.id, req.adminSession.id_hash]),
    A.many("SELECT host(ip) AS ip, user_agent, created_at FROM ip_history WHERE admin_id=$1 AND event='admin_login' ORDER BY created_at DESC LIMIT 10", [req.admin.id]),
  ]);
  res.json({ account: u, sessions, signIns });
});

r.put('/account', authLimiter, async (req, res) => {
  const b = parse(z.object({ firstName: zReqText(60), lastName: zReqText(60), email: zEmail, currentPassword: z.string().max(200).optional() }), req.body);
  const before = await A.one('SELECT first_name, last_name, email FROM admin_users WHERE id=$1', [req.admin.id]);
  const emailChanged = b.email.toLowerCase() !== String(before.email).toLowerCase();
  if (emailChanged) await confirmPassword(req, b.currentPassword);
  await A.query('UPDATE admin_users SET first_name=$2, last_name=$3, email=$4 WHERE id=$1', [req.admin.id, b.firstName, b.lastName, b.email])
    .catch(e => { if (e.code === '23505') throw conflict('Another admin account uses that email.'); throw e; });
  await audit(req, 'admin.account_update', 'admin', req.admin.id, { before, after: { first_name: b.firstName, last_name: b.lastName, email: b.email } });
  if (emailChanged) await securityEvent(req, 'admin_email_changed', { adminId: req.admin.id });
  res.json({ ok: true });
});

r.post('/account/password', authLimiter, async (req, res) => {
  const b = parse(z.object({ currentPassword: z.string().max(200), newPassword: zPassword }), req.body);
  const u = await confirmPassword(req, b.currentPassword);
  if (await verifyPassword(u.password_hash, b.newPassword)) throw badRequest('Choose a password you have not used here.', { newPassword: 'That is your current password.' });
  await A.query('UPDATE admin_users SET password_hash=$2, password_changed_at=now() WHERE id=$1', [u.id, await hashPassword(b.newPassword)]);
  await otherSessions(req);
  await audit(req, 'admin.password_change', 'admin', u.id);
  await securityEvent(req, 'admin_password_changed', { adminId: u.id });
  res.json({ ok: true });
});

/** Move to a new authenticator app: start (password) → scan the QR code → confirm with a code from the new app. */
r.post('/account/mfa/start', authLimiter, async (req, res) => {
  const b = parse(z.object({ currentPassword: z.string().max(200) }), req.body);
  const u = await confirmPassword(req, b.currentPassword);
  const secret = generateSecret();
  await A.query('UPDATE admin_users SET mfa_pending_secret=$2, mfa_pending_at=now() WHERE id=$1', [u.id, encrypt(secret)]);
  const uri = generateURI({ secret, label: u.email, issuer: 'SkiledJob Admin' });
  res.json({ qrDataUrl: await QRCode.toDataURL(uri), secret });
});

r.post('/account/mfa/confirm', authLimiter, async (req, res) => {
  const { code } = parse(z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code from your new authenticator app.') }), req.body);
  const u = await A.one("SELECT * FROM admin_users WHERE id=$1 AND mfa_pending_at > now() - interval '15 minutes'", [req.admin.id]);
  if (!u?.mfa_pending_secret) throw badRequest('Start again: the new code setup expired after 15 minutes.');
  const ok = (await verifyTotp({ secret: decrypt(u.mfa_pending_secret), token: code, epochTolerance: 30 }).catch(() => ({ valid: false }))).valid;
  if (!ok) {
    await securityEvent(req, 'admin_mfa_failed', { adminId: u.id, meta: { during: 'authenticator change' } });
    throw badRequest("That code isn't right.", { code: "That code isn't right. Use the code from the new app." });
  }
  await A.query('UPDATE admin_users SET mfa_secret=mfa_pending_secret, mfa_enabled_at=now(), mfa_pending_secret=NULL, mfa_pending_at=NULL WHERE id=$1', [u.id]);
  await otherSessions(req);
  await audit(req, 'admin.mfa_change', 'admin', u.id);
  await securityEvent(req, 'admin_mfa_changed', { adminId: u.id });
  res.json({ ok: true });
});

/** Turn two-step verification off: current password and a code from the app. */
r.post('/account/mfa/disable', authLimiter, async (req, res) => {
  const b = parse(z.object({ currentPassword: z.string().max(200), code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app.') }), req.body);
  const u = await confirmPassword(req, b.currentPassword);
  if (!u.mfa_enabled_at) throw badRequest('Two-step verification is already off.');
  const ok = u.mfa_secret && (await verifyTotp({ secret: decrypt(u.mfa_secret), token: b.code, epochTolerance: 30 }).catch(() => ({ valid: false }))).valid;
  if (!ok) {
    await securityEvent(req, 'admin_mfa_failed', { adminId: u.id, meta: { during: 'turn off' } });
    throw badRequest("That code isn't right.", { code: "That code isn't right. Check your authenticator app's time." });
  }
  await A.query('UPDATE admin_users SET mfa_secret=NULL, mfa_enabled_at=NULL, mfa_pending_secret=NULL, mfa_pending_at=NULL WHERE id=$1', [u.id]);
  await audit(req, 'admin.mfa_disable', 'admin', u.id);
  await securityEvent(req, 'admin_mfa_disabled', { adminId: u.id });
  res.json({ ok: true });
});

r.post('/account/sessions/revoke-others', async (req, res) => {
  const { rowCount } = await otherSessions(req);
  await audit(req, 'admin.sessions_revoke_others', 'admin', req.admin.id, { count: rowCount });
  res.json({ ok: true, signedOut: rowCount });
});

// ================= Accounts (both user projects, through the registry) =================
/** Member ids whose name, email or phone matches, from both user projects. */
async function searchMemberIds(q) {
  const term = String(q).slice(0, 80).replace(/[%_\\]/g, '');
  const sql = `SELECT id FROM users WHERE email ILIKE '%' || $1 || '%' OR (first_name || ' ' || last_name) ILIKE '%' || $1 || '%' OR phone LIKE '%' || $1 || '%' LIMIT 500`;
  const ids = UUID.test(term) ? [term] : [];
  const [a, b] = await Promise.all([js.many(sql, [term]), em.many(sql, [term])]);
  return [...ids, ...a.map(x => x.id), ...b.map(x => x.id)];
}

/** Contact and verification details from the member's own project, for many ids at once. */
async function memberDetails(rows) {
  const out = new Map();
  for (const role of ['caregiver', 'employer']) {
    const ids = rows.filter(x => x.role === role).map(x => x.id);
    if (!ids.length) continue;
    const list = await userDb(role).many(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.phone, u.email_verified_at, u.phone_verified_at, u.status
              ${role === 'employer' ? ', p.org_name FROM users u LEFT JOIN employer_profiles p ON p.user_id=u.id' : ', NULL AS org_name FROM users u'}
        WHERE u.id = ANY($1)`, [ids]).catch(() => []);
    for (const u of list) out.set(u.id, u);
  }
  return out;
}

r.get('/accounts', requirePermission('users.manage'), async (req, res) => {
  const { pageSize, offset, page } = paging(req.query, 100);
  const params = [];
  const where = ["a.state IN ('active','deleting')"];
  if (req.admin.role !== 'super_admin') where.push('NOT a.is_ghost'); // ghost accounts: Super Admins only
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
  if (['caregiver', 'employer'].includes(req.query.role)) add('a.role = ?', req.query.role);
  if (['active', 'suspended', 'banned'].includes(req.query.status)) add('a.status = ?', req.query.status);
  if (req.query.minRisk) add('a.risk_score >= ?', Math.max(0, Math.min(100, Number(req.query.minRisk) || 0)));
  if (req.query.q) add('a.id = ANY(?::uuid[])', await searchMemberIds(req.query.q));
  // Sort by a column the account registry (Admin project) holds. Name, email and verification live in the Job Seeker
  // and Employer projects, so they cannot order the whole list across pages and are not offered.
  const SORTS = {
    joined: 'a.created_at', risk: 'a.risk_score', type: 'a.role', status: 'a.status', lastip: 'coalesce(a.last_login_ip, a.registration_ip)',
    lastlogin: 'a.last_login_at',
    alerts: "(SELECT count(*) FROM fraud_alerts f WHERE f.account_id=a.id AND f.status IN ('open','acknowledged'))",
    reports: "(SELECT count(*) FROM reports rp WHERE rp.reported_account_id=a.id AND rp.status IN ('open','reviewing'))",
  };
  const sortKey = SORTS[req.query.sort] ? req.query.sort : 'joined';
  const dir = req.query.dir === 'asc' ? 'ASC' : req.query.dir === 'desc' ? 'DESC' : (['type', 'status', 'lastip'].includes(sortKey) ? 'ASC' : 'DESC');
  const order = `${SORTS[sortKey]} ${dir} NULLS LAST, a.created_at DESC, a.id`;
  const total = (await A.one(`SELECT count(*)::int AS n FROM accounts a WHERE ${where.join(' AND ')}`, params)).n;
  params.push(pageSize, offset);
  const rows = await A.many(
    `SELECT a.id, a.role, a.state, a.status, a.risk_score, a.verification_required, host(a.registration_ip) AS registration_ip,
            a.created_at, a.last_login_at, host(a.last_login_ip) AS last_login_ip, a.is_sample,
            (SELECT count(*)::int FROM reports rp WHERE rp.reported_account_id=a.id AND rp.status IN ('open','reviewing')) AS open_reports,
            (SELECT count(*)::int FROM fraud_alerts f WHERE f.account_id=a.id AND f.status IN ('open','acknowledged')) AS open_alerts
       FROM accounts a WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  const [det, ipChecks] = await Promise.all([memberDetails(rows), lastIpChecks(rows)]);
  res.json({
    total, page, pageSize,
    results: rows.map(x => {
      const d = det.get(x.id);
      const lastIp = x.last_login_ip || x.registration_ip || null;
      return {
        ...x, name: d ? (d.org_name || `${d.first_name} ${d.last_name}`) : null, email: d?.email ?? null, phone: d?.phone ?? null,
        emailVerified: !!d?.email_verified_at, phoneVerified: !!d?.phone_verified_at, projectReachable: !!d,
        emailVerifiedAt: d?.email_verified_at ?? null, phoneVerifiedAt: d?.phone_verified_at ?? null,
        lastIp, lastIpCheck: lastIp ? ipChecks.get(lastIp) || null : null,
      };
    }),
  });
});

/**
 * VPN / proxy indicators for each account's last IP (the last sign-in, else the registration IP), from the IP
 * intelligence cache. IPs not checked yet are looked up now (at most 25 a page; results are cached). Indicators only:
 * a VPN or a shared IP is not proof of fraud.
 */
async function lastIpChecks(rows) {
  const ips = [...new Set(rows.map(x => x.last_login_ip || x.registration_ip).filter(Boolean))];
  const out = new Map();
  if (!ips.length) return out;
  const known = await A.many('SELECT host(ip) AS ip, is_vpn, is_proxy, is_tor, is_datacenter, country, region, city, provider, fetched_at FROM ip_intel WHERE ip = ANY($1::inet[])', [ips]).catch(() => []);
  // Approximate place of the IP (city level, from the lookup service): where the network is, not the member's address.
  const put = r => out.set(r.ip, { vpn: r.is_vpn, proxy: r.is_proxy, tor: r.is_tor, datacenter: r.is_datacenter, provider: r.provider, checkedAt: r.fetched_at,
    place: [r.city, r.region, r.country].filter(Boolean).join(', ') || null });
  known.forEach(put);
  const missing = ips.filter(ip => !out.has(ip)).slice(0, 25);
  await Promise.all(missing.map(async ip => { const r = await lookupIp(ip).catch(() => null); if (r) put({ ...r, ip }); }));
  return out;
}

r.get('/accounts/:id', requirePermission('users.manage'), async (req, res) => {
  if (!UUID.test(req.params.id)) throw notFound('Account not found.');
  const acc = await A.one(
    `SELECT id, role, state, status, status_reason, verification_required, host(registration_ip) AS registration_ip, created_at, activated_at,
            last_login_at, host(last_login_ip) AS last_login_ip, risk_score, risk_updated_at, is_sample, is_ghost, trust_status, trust_reason, trust_at FROM accounts WHERE id=$1`, [req.params.id]);
  if (!acc) throw notFound('Account not found.');
  // Ghost accounts are known to Super Admins only.
  if (acc.is_ghost && req.admin.role !== 'super_admin') throw notFound('Account not found.');
  const u = userDb(acc.role);
  const [member, sessions, ipHistory, alerts, notes, risk, actions, reports, events] = await Promise.all([
    u.one(`SELECT first_name, last_name, email, phone, status, email_verified_at, phone_verified_at, preferred_contact, best_time_to_contact,
                  additional_contact, created_at, last_login_at, failed_logins, locked_until, heard_from, heard_from_other, referred_by_code, referred_by_name, referred_by_location, ${acc.role === 'caregiver' ? 'actively_looking, unemployed_2_months' : 'NULL AS actively_looking, NULL AS unemployed_2_months'} FROM users WHERE id=$1`, [acc.id]).catch(() => null),
    u.many('SELECT host(ip) AS ip, user_agent, created_at, last_seen_at FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC', [acc.id]).catch(() => []),
    A.many(
      `SELECT h.event, host(h.ip) AS ip, h.user_agent, h.created_at, i.is_vpn, i.is_proxy, i.is_tor, i.is_datacenter, i.country, i.region, i.city, i.provider,
              (SELECT count(DISTINCT h2.account_id)::int FROM ip_history h2 WHERE h2.ip=h.ip AND h2.account_id IS NOT NULL) AS accounts_on_ip
         FROM ip_history h LEFT JOIN ip_intel i ON i.ip=h.ip WHERE h.account_id=$1 ORDER BY h.created_at DESC LIMIT 100`, [acc.id]),
    A.many('SELECT id, kind, severity, details, status, note, created_at, resolved_at FROM fraud_alerts WHERE account_id=$1 ORDER BY created_at DESC', [acc.id]),
    A.many(`SELECT n.id, n.body, n.created_at, au.first_name || ' ' || au.last_name AS by FROM admin_notes n LEFT JOIN admin_users au ON au.id=n.admin_id
             WHERE n.account_id=$1 ORDER BY n.created_at DESC`, [acc.id]),
    A.many('SELECT score, signals, computed_at FROM risk_scores WHERE account_id=$1 ORDER BY computed_at DESC LIMIT 20', [acc.id]),
    A.many(`SELECT x.action, x.reason, x.result, x.error, x.created_at, x.completed_at, au.email AS by FROM account_actions x LEFT JOIN admin_users au ON au.id=x.admin_id
             WHERE x.account_id=$1 ORDER BY x.created_at DESC`, [acc.id]),
    A.many('SELECT id, target_type, reason, details, message_excerpt, status, created_at FROM reports WHERE reported_account_id=$1 ORDER BY created_at DESC LIMIT 50', [acc.id]),
    A.many('SELECT kind, host(ip) AS ip, meta, created_at FROM security_events WHERE account_id=$1 ORDER BY created_at DESC LIMIT 100', [acc.id]),
  ]);
  const [jobs, applications] = acc.role === 'employer'
    ? [await em.many('SELECT id, title, status, created_at FROM jobs WHERE employer_id=$1 ORDER BY created_at DESC LIMIT 50', [acc.id]).catch(() => []), []]
    : [[], await em.many('SELECT a.id, a.status, a.created_at, j.title FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.caregiver_id=$1 ORDER BY a.created_at DESC LIMIT 50', [acc.id]).catch(() => [])];
  const profile = member ? await memberProfile(acc.role, acc.id).catch(() => null) : null;
  await audit(req, 'admin.account_viewed', 'account', acc.id);
  // Activity with ghost accounts (fraud finding): indicators for a person to review. Super Admins only.
  const ghostEvents = req.admin.role !== 'super_admin' ? [] : await A.many('SELECT e.kind, e.created_at, e.ghost_id, e.job_id FROM ghost_events e WHERE e.account_id=$1 AND e.kind IN (\'applied\',\'messaged\',\'reported\',\'invited\') ORDER BY e.created_at DESC LIMIT 50', [acc.id]).catch(() => []);
  res.json({ ghostEvents, account: acc, member, profile, projectReachable: !!member, sessions, ipHistory, alerts, notes, riskHistory: risk, actions, reports, securityEvents: events, jobs, applications });
});

/**
 * Everything the member put in their profile, for Admins with the Accounts permission: photo, resume files and link,
 * work history, references, skills, availability, pay, and their ZIP area (city, state and ZIP; the exact point is
 * not shown). The member's files are opened through /accounts/:id/files/:fileId, and each opening is audited.
 */
async function memberProfile(role, id) {
  const u = userDb(role);
  const fileList = sql => u.many(sql, [id]).then(rows => rows.map(f => ({ id: f.id, kind: f.kind, name: f.original_name, mime: f.mime, size: f.size_bytes, createdAt: f.created_at })));
  if (role === 'caregiver') {
    const p = await u.one(
      `SELECT p.*, l.zip, l.city, l.state FROM caregiver_profiles p LEFT JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1`, [id]);
    if (!p) return { kind: 'caregiver', missing: true };
    const [files, employment, references] = await Promise.all([
      fileList("SELECT id, kind, original_name, mime, size_bytes, created_at FROM files WHERE owner_id=$1 AND kind IN ('photo','resume','document') ORDER BY created_at DESC"),
      u.many('SELECT employer_name, role, start_date, end_date, description FROM caregiver_employment WHERE caregiver_id=$1 ORDER BY start_date DESC NULLS LAST', [id]),
      u.many('SELECT name, relationship, phone, email FROM caregiver_references WHERE caregiver_id=$1 ORDER BY id', [id]).catch(() => []),
    ]);
    return {
      kind: 'caregiver', photoFileId: p.photo_file_id, headline: p.headline, intro: p.intro, experienceYears: Number(p.experience_years) || 0,
      experienceText: p.experience_text, careCategories: p.care_categories, jobCategories: p.job_categories || [], skills: p.skills,
      certifications: p.certifications, education: p.education, languages: p.languages, availability: p.availability,
      availableFrom: p.available_from, hoursPerWeek: p.hours_per_week, employmentTypes: p.employment_types, rateMin: p.rate_min, rateMax: p.rate_max,
      hasTransportation: p.has_transportation, maxTravelMiles: p.max_travel_miles, isVisible: p.is_visible,
      resumeUrl: p.resume_url, resumePublic: p.resume_public, location: p.zip ? { zip: p.zip, city: p.city, state: p.state } : null,
      files, employment, references,
    };
  }
  const p = await u.one(
    `SELECT p.*, l.zip, l.city, l.state FROM employer_profiles p LEFT JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1`, [id]);
  if (!p) return { kind: 'employer', missing: true };
  const files = await fileList('SELECT id, kind, original_name, mime, size_bytes, created_at FROM files WHERE owner_id=$1 ORDER BY created_at DESC');
  return {
    kind: 'employer', photoFileId: p.logo_file_id, orgName: p.org_name, contactPerson: p.contact_person, description: p.description,
    phone: p.phone, email: p.email, website: p.website, orgType: p.org_type, verificationStatus: p.verification_status,
    location: p.zip ? { zip: p.zip, city: p.city, state: p.state } : null, files,
  };
}

/** A file of this member (photo, resume, document, logo or verification file), for Admins with the Accounts permission. */
r.get('/accounts/:id/files/:fileId', requirePermission('users.manage'), async (req, res) => {
  if (!UUID.test(req.params.id) || !UUID.test(req.params.fileId)) throw notFound();
  const acc = await A.one('SELECT id, role FROM accounts WHERE id=$1', [req.params.id]);
  if (!acc) throw notFound();
  // Only a file this member owns: a file id from another member's account is not found here.
  const f = await userDb(acc.role).one('SELECT * FROM files WHERE id=$1 AND owner_id=$2', [req.params.fileId, acc.id]).catch(() => null);
  if (!f) throw notFound('File not found.');
  await audit(req, 'admin.member_file_viewed', 'file', f.id, { account: acc.id, kind: f.kind });
  await sendFile(res, f, acc.role === 'employer' ? 'employer' : 'jobseeker');
});

r.post('/accounts/:id/actions', requirePermission('users.manage'), async (req, res) => {
  const b = parse(z.object({ action: z.enum(ACCOUNT_ACTIONS), reason: zReqText(500, 'Give a reason. It is kept in the audit log.') }), req.body);
  if (!UUID.test(req.params.id)) throw notFound('Account not found.');
  const out = await performAccountAction(req.admin.id, req.params.id, b.action, b.reason);
  await audit(req, `admin.account_${b.action}`, 'account', req.params.id, { reason: b.reason, actionId: out.actionId });
  await securityEvent(req, `account_${b.action}`, { accountId: req.params.id, adminId: req.admin.id, meta: { reason: b.reason } });
  res.json({ ok: true });
});

/** Delete a member account and its personal data in every project (services/accounts.js deleteMemberAccount). */
r.post('/accounts/:id/delete', requirePermission('users.manage'), async (req, res) => {
  const b = parse(z.object({
    reason: zReqText(500, 'Give a reason. It is kept in the audit log.'),
    confirm: z.literal('DELETE', { message: 'Type DELETE to confirm.' }),
  }), req.body);
  if (!UUID.test(req.params.id)) throw notFound('Account not found.');
  const out = await deleteMemberAccount(req.admin.id, req.params.id, b.reason);
  await audit(req, 'admin.account_delete', 'account', req.params.id, { reason: b.reason, role: out.role, actionId: out.actionId });
  await securityEvent(req, 'account_deleted', { accountId: req.params.id, adminId: req.admin.id, meta: { reason: b.reason } });
  res.json({ ok: true });
});

r.post('/accounts/:id/notes', requirePermission('users.manage'), async (req, res) => {
  const { body } = parse(z.object({ body: zReqText(4000, 'Write a note.') }), req.body);
  if (!UUID.test(req.params.id)) throw notFound('Account not found.');
  const row = await A.one('INSERT INTO admin_notes (account_id, admin_id, body) SELECT id, $2, $3 FROM accounts WHERE id=$1 RETURNING id', [req.params.id, req.admin.id, body]);
  if (!row) throw notFound('Account not found.');
  await audit(req, 'admin.note_add', 'account', req.params.id);
  res.status(201).json({ id: row.id });
});

/** Recompute the risk score now (it is also recomputed after every login). */
r.post('/accounts/:id/analyze', requirePermission('fraud.review'), async (req, res) => {
  if (!UUID.test(req.params.id)) throw notFound('Account not found.');
  const result = await analyzeAccount(req.params.id);
  if (!result) throw notFound('Account not found.');
  await audit(req, 'admin.risk_recomputed', 'account', req.params.id, { score: result.score });
  res.json(result);
});

// ================= Fraud monitoring =================
r.get('/fraud/alerts', requirePermission('fraud.review'), async (req, res) => {
  const status = ['open', 'acknowledged', 'resolved', 'dismissed', 'all'].includes(req.query.status) ? req.query.status : 'open';
  const rows = await A.many(
    `SELECT f.id, f.account_id, f.kind, f.severity, f.details, f.status, f.note, f.created_at, a.role, a.status AS account_status, a.risk_score,
            host(a.registration_ip) AS registration_ip, host(a.last_login_ip) AS last_login_ip, a.created_at AS registered_at
       FROM fraud_alerts f JOIN accounts a ON a.id=f.account_id
      WHERE ($1='all' OR f.status=$1) ORDER BY CASE f.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, f.created_at DESC LIMIT 200`, [status]);
  const names = await memberNames(rows.map(x => x.account_id));
  res.json({ results: rows.map(x => ({ ...x, name: nameOf(names.get(x.account_id)) })) });
});

r.post('/fraud/alerts/:id', requirePermission('fraud.review'), async (req, res) => {
  const b = parse(z.object({ status: z.enum(['acknowledged', 'resolved', 'dismissed']), note: zText(1000).optional() }), req.body);
  const row = await A.one(
    `UPDATE fraud_alerts SET status=$2, note=coalesce($3, note), updated_at=now(),
            resolved_by = CASE WHEN $2 IN ('resolved','dismissed') THEN $4::uuid ELSE resolved_by END,
            resolved_at = CASE WHEN $2 IN ('resolved','dismissed') THEN now() ELSE resolved_at END
      WHERE id=$1 RETURNING id, account_id`, [Number(req.params.id) || 0, b.status, b.note || null, req.admin.id]);
  if (!row) throw notFound('Alert not found.');
  await audit(req, 'admin.alert_update', 'fraud_alert', String(row.id), { accountId: row.account_id, ...b });
  res.json({ ok: true });
});

/** Emails blocked from signing up for too many requests or failed codes. Only a masked hint is kept. */
r.get('/fraud/blocked-emails', requirePermission('fraud.review'), async (req, res) => {
  res.json({ results: await listBlockedSignupEmails() });
});

r.post('/fraud/blocked-emails/:id/release', requirePermission('fraud.review'), async (req, res) => {
  if (!/^[0-9a-f]{64}$/.test(req.params.id)) throw notFound('Block not found.');
  const row = await releaseSignupEmail(req.params.id, req.admin.id);
  if (!row) throw notFound('Block not found.');
  await audit(req, 'admin.signup_block_release', 'signup_email', row.emailHint);
  res.json({ ok: true });
});

/** IP addresses used by several member accounts. A shared address alone is not proof of anything (families, offices, mobile carriers). */
r.get('/fraud/shared-ips', requirePermission('fraud.review'), async (req, res) => {
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
  const rows = await A.many(
    `SELECT host(h.ip) AS ip, count(DISTINCT h.account_id)::int AS accounts, array_agg(DISTINCT h.account_id) AS account_ids, max(h.created_at) AS last_seen,
            i.is_vpn, i.is_proxy, i.is_tor, i.is_datacenter, i.country, i.city
       FROM ip_history h LEFT JOIN ip_intel i ON i.ip=h.ip
      WHERE h.account_id IS NOT NULL AND h.created_at > now() - make_interval(days => $1)
      GROUP BY h.ip, i.is_vpn, i.is_proxy, i.is_tor, i.is_datacenter, i.country, i.city
     HAVING count(DISTINCT h.account_id) >= 2 ORDER BY accounts DESC, last_seen DESC LIMIT 100`, [days]);
  res.json({ results: rows });
});

/** Look up one IP address with the configured intelligence provider (cached). */
r.get('/fraud/ip/:ip', requirePermission('fraud.review'), async (req, res) => {
  const accounts = await A.many('SELECT DISTINCT account_id FROM ip_history WHERE ip=$1::inet AND account_id IS NOT NULL LIMIT 100', [req.params.ip])
    .catch(e => { if (e.code === '22P02') throw badRequest('Enter a valid IP address.'); throw e; });
  const info = await lookupIp(req.params.ip).catch(() => null);
  const names = await memberNames(accounts.map(a => a.account_id));
  res.json({ ip: req.params.ip, intel: info, accounts: accounts.map(a => ({ id: a.account_id, name: nameOf(names.get(a.account_id)), role: names.get(a.account_id)?.role ?? null })) });
});

// ================= Job moderation (Employer project) =================
/** The All jobs filters (source, status, category, state, q, payBelow), shared by the table and the map. */
function allJobsFilter(q, area = null) {
  const params = [], where = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
  // Near a ZIP code (zipArea below): jobs whose map area is within the distance of the ZIP centre (a box first, so the
  // index on the places is used, then the exact distance in miles).
  if (area) {
    params.push(area.lat, area.lng, area.radius);
    const a = `$${params.length - 2}::float8`, b = `$${params.length - 1}::float8`, r = `$${params.length}::float8`;
    where.push(`l.public_lat IS NOT NULL AND l.public_lat BETWEEN ${a} - ${r} / 69.0 AND ${a} + ${r} / 69.0
      AND 7917.6 * asin(sqrt(power(sin(radians(l.public_lat::float8 - ${a}) / 2), 2) + cos(radians(${a})) * cos(radians(l.public_lat::float8)) * power(sin(radians(l.public_lng::float8 - ${b}) / 2), 2))) <= ${r}`);
  }
  if (['employer', 'aggregated'].includes(q.source)) add('j.source_type = ?', q.source);
  const status = q.status || 'published';
  if (status !== 'all') {
    if (!/^[a-z_]{3,30}$/.test(status)) throw badRequest('Unknown status.');
    add('j.status::text = ?', status);
  }
  if (q.category === 'none') where.push('j.category IS NULL');
  else if (/^[a-z0-9-]{2,40}$/.test(q.category || '')) add('j.category = ?', q.category);
  if (/^[A-Za-z]{2}$/.test(q.state || '')) add('l.state = ?', q.state.toUpperCase());
  // Low pay: the highest listed pay is under this many dollars an hour (yearly pay counted as 2,080 hours).
  // Jobs without a listed pay (none, or 0) are left out.
  if (q.payBelow !== undefined && q.payBelow !== '') {
    const limit = Number(q.payBelow);
    if (!Number.isFinite(limit) || limit <= 0 || limit > 200) throw badRequest('The low pay limit must be between 1 and 200 dollars an hour.');
    // A pay of 0 means the job site gave no pay, so it is not counted as low pay.
    add("coalesce(nullif(j.pay_max, 0), nullif(j.pay_min, 0)) > 0 AND (CASE WHEN j.pay_unit = 'year' THEN coalesce(nullif(j.pay_max, 0), j.pay_min) / 2080.0 ELSE coalesce(nullif(j.pay_max, 0), j.pay_min) END) < ?", limit);
  }
  if (q.q) {
    const text = String(q.q).slice(0, 80).replace(/[%_\\]/g, '');
    add("(j.title ILIKE '%'||?||'%' OR j.company_name ILIKE '%'||?||'%' OR ep.org_name ILIKE '%'||?||'%' OR (u.first_name||' '||u.last_name) ILIKE '%'||?||'%' OR l.city ILIKE '%'||?||'%' OR l.zip = ?)", text);
  }
  const from = `FROM jobs j LEFT JOIN locations l ON l.id = j.location_id LEFT JOIN users u ON u.id = j.employer_id
       LEFT JOIN employer_profiles ep ON ep.user_id = j.employer_id LEFT JOIN job_sources s ON s.id = j.source_id
       LEFT JOIN job_categories c ON c.slug = j.category`;
  return { from, where: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}
/** All jobs near a ZIP code: ?zip= (5 digits) and ?radius= in miles (1 to 500, 25 if not given). The ZIP centre comes
 *  from the Website project's ZIP list. Null when no ZIP was asked for. */
async function zipArea(q) {
  if (!q.zip) return null;
  if (!/^\d{5}$/.test(String(q.zip))) throw badRequest('Enter a 5-digit ZIP code.', { zip: 'Enter a 5-digit ZIP code.' });
  const z = await lookupZip(String(q.zip));
  if (!z || z.lat == null) throw badRequest('That ZIP code was not found.', { zip: 'That ZIP code was not found.' });
  const radius = q.radius === undefined || q.radius === '' ? 25 : Number(q.radius);
  if (!(radius >= 1 && radius <= 500)) throw badRequest('The distance must be between 1 and 500 miles.');
  return { zip: z.zip, city: z.city, state: z.state, lat: Number(z.lat), lng: Number(z.lng), radius };
}
async function canSeeAllJobs(req) {
  if (req.admin.role === 'super_admin') return;
  if (!(await A.one("SELECT 1 FROM admin_permissions WHERE admin_id=$1 AND permission IN ('jobs.moderate','collector.manage') LIMIT 1", [req.admin.id]))) {
    throw forbidden('You need job moderation or job collection access.');
  }
}

/** GET /api/admin/job-categories: the enabled job categories (as the public /api/job-categories, which the Admin
 *  server does not serve), for the All jobs filter and "Post a job". */
r.get('/job-categories', async (_req, res) => {
  const rows = await em.many('SELECT slug, name, job_types FROM job_categories WHERE enabled ORDER BY sort, name');
  res.json({ results: rows.map(c => ({ slug: c.slug, name: c.name, jobTypes: c.job_types })) });
});

/** GET /api/admin/jobs/all: every job on the site in one list: posted by employers here and collected from job sites.
 *  Filters: source (employer | aggregated), status (default published; 'all' for every status), category, state, q. */
r.get('/jobs/all', async (req, res) => {
  await canSeeAllJobs(req);
  const { page, pageSize, offset } = paging(req.query, 50);
  const area = await zipArea(req.query);
  const { from, where: w, params } = allJobsFilter(req.query, area);
  const sorts = { newest: 'coalesce(j.posted_at, j.published_at, j.created_at) DESC', oldest: 'coalesce(j.posted_at, j.published_at, j.created_at)', title: 'j.title', pay: "(CASE WHEN j.pay_unit='year' THEN coalesce(j.pay_max, j.pay_min)/2080 ELSE coalesce(j.pay_max, j.pay_min) END) DESC NULLS LAST",
    payLow: "(CASE WHEN j.pay_unit='year' THEN coalesce(j.pay_max, j.pay_min)/2080 ELSE coalesce(j.pay_max, j.pay_min) END) ASC NULLS LAST" };
  const order = sorts[req.query.sort] || sorts.newest;
  const [rows, totals, states] = await Promise.all([
    em.many(`SELECT j.id, j.title, j.status, j.source_type, j.category, c.name AS category_name, j.care_category, j.employment_type,
            j.pay_min, j.pay_max, j.pay_unit, j.posted_at, j.published_at, j.created_at, j.application_url, j.original_job_url,
            j.verification_status, l.city, l.state, l.zip, ${PLACE_LAT} AS lat, ${PLACE_LNG} AS lng, ${PLACE_KIND} AS map_kind, s.name AS source_name, s.kind AS source_kind,
            coalesce(j.company_name, ep.org_name, u.first_name || ' ' || u.last_name) AS company, j.employer_id,
            count(*) OVER ()::int AS total_count
       ${from} ${w} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${offset}`, params),
    em.many(`SELECT j.source_type, j.status::text AS status, count(*)::int AS n FROM jobs j GROUP BY 1, 2`),
    em.many("SELECT DISTINCT l.state FROM jobs j JOIN locations l ON l.id = j.location_id WHERE j.status = 'published' ORDER BY 1"),
  ]);
  const sum = f => totals.filter(f).reduce((a, r) => a + r.n, 0);
  res.json({
    page, pageSize, total: rows[0]?.total_count ?? 0, area,
    counts: { all: sum(() => true), published: sum(r => r.status === 'published'), employer: sum(r => r.source_type === 'employer' && r.status === 'published'), aggregated: sum(r => r.source_type === 'aggregated' && r.status === 'published'), waiting: sum(r => r.status === 'pending_approval') },
    states: states.map(r => r.state),
    results: rows.map(({ total_count, ...x }) => x),
  });
});

// A map place: a job's approximate area (as on the public map), rounded to 4 decimals (about 10 m), and its kind
// (+1 posted here, +2 published). Many jobs share a place, so the map draws one point per place, not per job.
const PLACE_LAT = 'round(l.public_lat::numeric, 4)::float8', PLACE_LNG = 'round(l.public_lng::numeric, 4)::float8';
const PLACE_KIND = "(CASE WHEN j.source_type = 'employer' THEN 1 ELSE 0 END) + (CASE WHEN j.status = 'published' THEN 2 ELSE 0 END)";

/** GET /api/admin/jobs/map: every place with jobs of the same filter as the All jobs list, as [lat, lng, kind, jobs].
 *  One small answer (a few thousand places) instead of one point per job; the jobs of a place come from
 *  /jobs/map/at when its point is clicked. */
r.get('/jobs/map', async (req, res) => {
  await canSeeAllJobs(req);
  const area = await zipArea(req.query);
  const { from, where: w, params } = allJobsFilter(req.query, area);
  const rows = await em.many(
    `SELECT ${PLACE_LAT} AS lat, ${PLACE_LNG} AS lng, ${PLACE_KIND} AS k, count(*)::int AS n
       ${from} ${w ? w + ' AND' : 'WHERE'} l.public_lat IS NOT NULL GROUP BY 1, 2, 3`, params);
  res.json({ area, places: rows.map(x => [x.lat, x.lng, x.k, x.n]), jobs: rows.reduce((t, x) => t + x.n, 0) });
});

/** GET /api/admin/jobs/by-state: open jobs per US state (same filters as All jobs: source, category, status...), for
 *  the dashboard heat map's table. Each state's share is of all matching jobs that have a US state (jobs without a
 *  place are counted apart, in `noState`). */
r.get('/jobs/by-state', async (req, res) => {
  await canSeeAllJobs(req);
  const { from, where: w, params } = allJobsFilter(req.query, await zipArea(req.query));
  const [rows, all] = await Promise.all([
    em.many(`SELECT l.state, count(*)::int AS n ${from} ${w ? w + ' AND' : 'WHERE'} l.state ~ '^[A-Z]{2}$' GROUP BY 1 ORDER BY 2 DESC`, params),
    em.one(`SELECT count(*)::int AS n ${from} ${w}`, params),
  ]);
  const total = rows.reduce((t, x) => t + x.n, 0);
  res.json({ total, noState: Math.max(0, all.n - total),
    states: rows.map(x => ({ state: x.state, n: x.n, pct: total ? Math.round((x.n / total) * 10000) / 100 : 0 })) });
});

/** GET /api/admin/jobs/map/at?lat=&lng=&kind=&page=: the jobs (same filter) at one map place, 10 at a time, newest first. */
r.get('/jobs/map/at', async (req, res) => {
  await canSeeAllJobs(req);
  const lat = Number(req.query.lat), lng = Number(req.query.lng), kind = Number(req.query.kind);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || ![0, 1, 2, 3].includes(kind)) throw badRequest('Bad map place.');
  const { page, pageSize, offset } = paging({ page: req.query.page, pageSize: 10 }, 10);
  const { from, where: w, params } = allJobsFilter(req.query, await zipArea(req.query));
  params.push(lat, lng, kind);
  const n = params.length;
  const rows = await em.many(
    `SELECT j.id, j.title, j.status, j.source_type, coalesce(j.company_name, ep.org_name, u.first_name || ' ' || u.last_name) AS company,
            count(*) OVER ()::int AS total_count
       ${from} ${w ? w + ' AND' : 'WHERE'} l.public_lat IS NOT NULL AND ${PLACE_LAT} = $${n - 2} AND ${PLACE_LNG} = $${n - 1} AND ${PLACE_KIND} = $${n}
      ORDER BY coalesce(j.posted_at, j.published_at, j.created_at) DESC, j.id LIMIT ${pageSize} OFFSET ${offset}`, params);
  res.json({ page, pageSize, total: rows[0]?.total_count ?? 0, results: rows.map(({ total_count, ...x }) => x) });
});

/** GET /api/admin/jobs/map/:id: the details shown when a point on the map is clicked. */
r.get('/jobs/map/:id', async (req, res) => {
  await canSeeAllJobs(req);
  if (!UUID.test(req.params.id)) throw notFound();
  const j = await em.one(
    `SELECT j.id, j.title, j.status, j.source_type, c.name AS category_name, j.pay_min, j.pay_max, j.pay_unit,
            coalesce(j.posted_at, j.published_at, j.created_at) AS posted, l.city, l.state, l.zip,
            coalesce(j.company_name, ep.org_name, u.first_name || ' ' || u.last_name) AS company, s.name AS source_name,
            j.employment_type, j.work_arrangement, j.positions, coalesce(j.deadline, j.expires_at::date) AS closes,
            CASE WHEN j.original_job_url ~* '^https?://' THEN j.original_job_url END AS original_job_url
       ${allJobsFilter({ status: 'all' }).from} WHERE j.id = $1`, [req.params.id]);
  if (!j) throw notFound();
  res.json(j);
});

/** Employers an admin can post a job for (search by name, organization, email or ZIP). */
r.get('/jobs/employers', requirePermission('jobs.moderate'), async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80).replace(/[%_\\]/g, '');
  const rows = await em.many(
    `SELECT u.id, u.first_name, u.last_name, u.email, u.status, p.org_name, p.org_type, p.care_categories, p.job_categories, l.zip, l.city, l.state
       FROM users u JOIN employer_profiles p ON p.user_id=u.id LEFT JOIN locations l ON l.id=p.location_id
      WHERE NOT u.is_ghost AND ($1 = '' OR u.first_name ILIKE '%'||$1||'%' OR u.last_name ILIKE '%'||$1||'%' OR p.org_name ILIKE '%'||$1||'%' OR u.email ILIKE '%'||$1||'%' OR l.zip = $1)
      ORDER BY (u.status = 'active') DESC, coalesce(p.org_name, u.first_name) LIMIT 30`, [q]);
  res.json({ results: rows.map(x => ({ id: x.id, name: x.org_name || displayName(x.first_name, x.last_name), contact: displayName(x.first_name, x.last_name),
    email: x.email, status: x.status, orgType: x.org_type, careCategories: x.care_categories, jobCategories: x.job_categories, zip: x.zip, city: x.city, state: x.state })) });
});

/** POST /api/admin/jobs/post: an admin posts a Care or Special job on an employer's behalf. The job belongs to that
 *  employer (applications go to them), is published at once, and the action is in the audit log. */
r.post('/jobs/post', requirePermission('jobs.moderate'), async (req, res) => {
  const { employerId } = parse(z.object({ employerId: z.string().uuid('Choose an employer.') }), req.body);
  const { employerId: _ignored, ...rest } = req.body || {};
  const b = parse(jobSchema, rest);
  if (b.careCategory === 'other') [b.jobCategory] = await checkJobCategories([b.jobCategory], 'jobCategory');
  const emp = await em.one("SELECT u.id, u.status, u.is_ghost FROM users u JOIN employer_profiles p ON p.user_id=u.id WHERE u.id=$1", [employerId]);
  if (!emp) throw notFound('Employer not found.');
  if (emp.is_ghost) throw badRequest('This is a ghost account. Post its jobs in Super Admin → Ghost accounts.');
  if (emp.status !== 'active') throw badRequest('This employer account is not active, so it cannot have open jobs.');
  const id = await createEmployerJob(employerId, b, { adminId: req.admin.id });
  await audit(req, 'job.post_for_employer', 'job', id, { employerId, title: b.title, careCategory: b.careCategory, jobCategory: b.jobCategory || null });
  background(notifyMatchingCaregivers(id), 'match notify');
  res.status(201).json({ job: { id, status: 'published' } });
});

r.get('/jobs', requirePermission('jobs.moderate'), async (req, res) => {
  const { pageSize, offset } = paging(req.query, 100);
  const status = req.query.status || 'pending_approval';
  const rows = await em.many(
    `SELECT j.id, j.title, j.status, j.care_category, j.created_at, j.published_at, j.moderation_note, j.description,
            u.id AS employer_id, u.email AS employer_email, coalesce(ep.org_name, u.first_name || ' ' || u.last_name) AS employer_name
       FROM jobs j JOIN users u ON u.id=j.employer_id LEFT JOIN employer_profiles ep ON ep.user_id=u.id
      WHERE j.source_type='employer' AND ($1='all' OR j.status::text=$1) ORDER BY j.created_at DESC LIMIT $2 OFFSET $3`, [status, pageSize, offset]);
  const counts = await A.many("SELECT target_id, count(*)::int AS n FROM reports WHERE target_type='job' AND target_id = ANY($1) AND status IN ('open','reviewing') GROUP BY target_id", [rows.map(x => String(x.id))]).catch(() => []);
  const byJob = new Map(counts.map(c => [c.target_id, c.n]));
  res.json({ results: rows.map(x => ({ ...x, description: htmlToText(x.description), open_reports: byJob.get(String(x.id)) || 0 })) });
});

// ---------- Applications: every application to jobs employers posted on SkiledJob (Employer project) ----------
// Applicant names and emails come from the Job Seeker project, joined here by the stable user id.
const ADMIN_APP_STATUSES = ['submitted', 'under_review', 'shortlisted', 'accepted', 'rejected'];
r.get('/applications', requirePermission('applications.manage'), async (req, res) => {
  const { pageSize, offset } = paging(req.query, 100);
  const status = [...ADMIN_APP_STATUSES, 'interview', 'withdrawn', 'all'].includes(req.query.status) ? req.query.status : 'all';
  const q = String(req.query.q || '').trim().slice(0, 100);
  const params = [status];
  // "interview": an interview asked for or set.
  let where = "j.source_type='employer' AND ($1='all' OR a.status::text=$1 OR ($1='interview' AND a.status IN ('interview_requested','interview_scheduled')))";
  if (q) {
    const people = await db.jobseeker.many(
      "SELECT id FROM users WHERE email ILIKE $1 OR (first_name || ' ' || last_name) ILIKE $1 LIMIT 500", [`%${q}%`]);
    params.push(`%${q}%`, people.map(p => p.id));
    where += ` AND (j.title ILIKE $2 OR ep.org_name ILIKE $2 OR eu.email ILIKE $2 OR (eu.first_name || ' ' || eu.last_name) ILIKE $2 OR a.caregiver_id = ANY($3::uuid[]))`;
  }
  const from = `FROM applications a JOIN jobs j ON j.id=a.job_id JOIN users eu ON eu.id=j.employer_id LEFT JOIN employer_profiles ep ON ep.user_id=eu.id WHERE ${where}`;
  const [rows, total, counts] = await Promise.all([
    em.many(`SELECT a.id, a.status, a.created_at, a.updated_at, a.match_score, a.caregiver_id,
                    (a.resume_file_id IS NOT NULL OR a.resume_link IS NOT NULL) AS has_resume,
                    j.id AS job_id, j.title AS job_title, eu.id AS employer_id, eu.email AS employer_email,
                    coalesce(ep.org_name, eu.first_name || ' ' || eu.last_name) AS employer_name
               ${from} ORDER BY a.created_at DESC LIMIT ${pageSize} OFFSET ${offset}`, params),
    em.one(`SELECT count(*)::int AS n ${from}`, params),
    em.many("SELECT a.status::text AS status, count(*)::int AS n FROM applications a JOIN jobs j ON j.id=a.job_id WHERE j.source_type='employer' GROUP BY 1"),
  ]);
  const ids = [...new Set(rows.map(x => x.caregiver_id))];
  const people = ids.length ? await db.jobseeker.many('SELECT id, first_name, last_name, email, status FROM users WHERE id = ANY($1)', [ids]) : [];
  const byId = new Map(people.map(p => [p.id, p]));
  res.json({
    total: total.n, pageSize, counts: Object.fromEntries(counts.map(c => [c.status, c.n])),
    results: rows.map(x => {
      const p = byId.get(x.caregiver_id);
      return {
        id: x.id, status: x.status, appliedAt: x.created_at, updatedAt: x.updated_at, matchScore: x.match_score, hasResume: x.has_resume,
        job: { id: x.job_id, title: x.job_title },
        employer: { id: x.employer_id, name: x.employer_name, email: x.employer_email },
        applicant: p ? { id: p.id, name: `${p.first_name} ${p.last_name}`, email: p.email, status: p.status } : { id: x.caregiver_id, name: 'Deleted account', email: null, status: 'deleted' },
      };
    }),
  });
});

r.get('/applications/:id/history', requirePermission('applications.manage'), async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound('Application not found.');
  const rows = await em.many('SELECT from_status, to_status, changed_by, note, created_at FROM application_status_history WHERE application_id=$1 ORDER BY created_at', [req.params.id]);
  const staff = await A.many('SELECT id, first_name, last_name FROM admin_users WHERE id = ANY($1)', [rows.map(r => r.changed_by).filter(Boolean)]);
  const names = await memberNames(rows.map(r => r.changed_by));
  const who = id => {
    const s = staff.find(x => x.id === id);
    if (s) return `${s.first_name} ${s.last_name} (admin)`;
    const m = names.get(id);
    return m ? `${m.orgName || displayName(m.first, m.last)} (${m.role === 'employer' ? 'employer' : 'applicant'})` : '—';
  };
  res.json({ results: rows.map(r => ({ from: r.from_status, to: r.to_status, by: who(r.changed_by), note: r.note, at: r.created_at })) });
});

r.post('/applications/:id/status', requirePermission('applications.manage'), async (req, res) => {
  const b = parse(z.object({ status: z.enum(ADMIN_APP_STATUSES, { message: 'Choose a status.' }), note: zReqText(500, 'Add a reason. It is kept in the history and the audit log.') }), req.body);
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound('Application not found.');
  const app = await em.one("SELECT a.*, j.title, j.employer_id FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=$1 AND j.source_type='employer'", [req.params.id]);
  if (!app) throw notFound('Application not found.');
  if (app.status === 'withdrawn') throw badRequest('The applicant withdrew this application, so its status cannot be changed.');
  if (app.status === b.status) return res.json({ application: { id: app.id, status: app.status } });
  await em.tx(async c => {
    await setApplicationStatus(c, app, b.status, req.admin.id, b.note);
    if (b.status === 'rejected') await c.query("UPDATE interviews SET status='cancelled', updated_at=now() WHERE application_id=$1 AND status IN ('requested','scheduled','reschedule_requested')", [app.id]);
  });
  await audit(req, 'admin.application_status', 'application', app.id, { from: app.status, to: b.status, note: b.note, jobId: app.job_id });
  // The applicant hears about it the same way as when the employer changes it; going back to "New" sends nothing.
  if (STATUS_LABEL[b.status]) {
    await notifySafe('caregiver', app.caregiver_id, { tpl: 'application.status', vars: { jobTitle: app.title, status: STATUS_LABEL[b.status] }, link: '/dashboard#applications', email: ['accepted', 'rejected', 'shortlisted'].includes(b.status) });
  }
  res.json({ application: { id: app.id, status: b.status } });
});

r.post('/jobs/:id/moderate', requirePermission('jobs.moderate'), async (req, res) => {
  const b = parse(z.object({ action: z.enum(['approve', 'reject', 'unpublish']), note: zText(500).optional() }), req.body);
  const j = await em.one("SELECT id, status, employer_id, title FROM jobs WHERE id=$1 AND source_type='employer'", [req.params.id]).catch(() => null);
  if (!j) throw notFound('Job not found.');
  if (b.action === 'approve' && j.status !== 'pending_approval') throw badRequest('Only jobs waiting for approval can be approved.');
  if (b.action !== 'approve' && !b.note) throw badRequest('Add a note explaining why. The employer will see it.', { note: 'Add a note for the employer.' });
  const to = b.action === 'approve' ? 'published' : 'rejected';
  await em.tx(async c => {
    await c.query(`UPDATE jobs SET status=$2::job_status, moderation_note=$3, updated_at=now(), published_at = CASE WHEN $2::job_status='published' THEN coalesce(published_at, now()) ELSE published_at END WHERE id=$1`, [j.id, to, b.note || null]);
    // changed_by is a staff id here (no FK: staff live in the Admin project).
    await c.query('INSERT INTO job_status_history (job_id, from_status, to_status, changed_by, note) VALUES ($1,$2,$3,$4,$5)', [j.id, j.status, to, req.admin.id, b.note || null]);
  });
  await audit(req, `admin.job_${b.action}`, 'job', j.id, { note: b.note });
  await notifySafe('employer', j.employer_id, { tpl: b.action === 'approve' ? 'job.approved' : 'job.rejected', vars: { jobTitle: j.title, note: b.note || '' }, link: '/dashboard#jobs' });
  if (to === 'published') background(notifyMatchingCaregivers(j.id), 'match notify');
  res.json({ ok: true, status: to });
});

// ================= Job collection (aggregated jobs) =================
r.use('/collector', collectorRoutes);
r.use('/referrals', referralAdminRoutes);
r.use('/lead-discovery', leadDiscoveryRoutes);

// ================= Reports (Admin project) =================
// ================= Site traffic =================
r.get('/traffic', requirePermission('analytics.view'), async (req, res) => res.json(await trafficReport(req.query.days)));
r.get('/traffic/ip/:ip', requirePermission('analytics.view'), async (req, res) => {
  const ip = String(req.params.ip);
  if (!/^[0-9a-f.:]{3,45}$/i.test(ip)) throw badRequest('Not an IP address.');
  res.json({ ip, events: await trafficForIp(ip).catch(e => { if (e.code === '22P02') throw badRequest('Not an IP address.'); throw e; }) });
});

/**
 * GET /api/admin/tasks: only the counts behind the top bar's bell, for the sections this admin may see. Small and
 * quick, so a page load no longer downloads the whole analytics and job collection data just for these numbers.
 */
r.get('/tasks', async (req, res) => {
  const perms = req.admin.role === 'super_admin' ? null
    : new Set((await A.many('SELECT permission FROM admin_permissions WHERE admin_id=$1', [req.admin.id])).map(p => p.permission));
  const may = p => !perms || perms.has(p);
  const [rep, fraud, col] = await Promise.all([
    may('reports.review') ? A.one("SELECT count(*)::int AS n FROM reports WHERE status='open'") : null,
    may('fraud.review') ? A.one(`SELECT (SELECT count(*) FROM fraud_alerts WHERE status IN ('open','acknowledged'))::int AS open_alerts,
                                       (SELECT count(*) FROM accounts WHERE risk_score >= 70 AND state='active')::int AS high_risk`) : null,
    may('collector.manage') ? em.one(`SELECT (SELECT count(*) FROM jobs WHERE source_type='aggregated' AND status='pending_approval')::int AS held,
                                            (SELECT count(*) FROM collection_runs WHERE status='failed' AND started_at > now() - interval '7 days')::int AS failed_runs_7d`) : null,
  ]);
  res.json({
    openReports: rep?.n ?? null, openAlerts: fraud?.open_alerts ?? null, highRisk: fraud?.high_risk ?? null,
    held: col?.held ?? null, failedRuns7d: col?.failed_runs_7d ?? null,
  });
});

/** GET /api/admin/dashboard?days=7|14|30|90: stat cards and charts; only the blocks this admin may see. */
r.get('/dashboard', async (req, res) => {
  const perms = req.admin.role === 'super_admin' ? null
    : new Set((await A.many('SELECT permission FROM admin_permissions WHERE admin_id=$1', [req.admin.id])).map(p => p.permission));
  res.json(await dashboard(req.query.days, p => !perms || perms.has(p)));
});

// ================= Location map =================
/** Where visitors last viewed the site and where members last signed in (approximate, city level). */
r.get('/locations', async (req, res) => {
  const perms = req.admin.role === 'super_admin' ? null
    : new Set((await A.many('SELECT permission FROM admin_permissions WHERE admin_id=$1', [req.admin.id])).map(p => p.permission));
  const can = p => !perms || perms.has(p);
  if (!can('analytics.view') && !can('fraud.review') && !can('users.manage')) throw forbidden('You do not have permission to see locations.');
  res.json(await locationMap({ days: req.query.days, can, superAdmin: req.admin.role === 'super_admin' }));
});
/** Check up to 25 IP addresses for VPN / proxy / Tor / hosting with the IP intelligence provider (cached 7 days). */
r.post('/locations/check', requirePermission('fraud.review'), async (req, res) => {
  const { ips } = parse(z.object({ ips: z.array(z.string().trim().min(2).max(45)).min(1).max(25) }), req.body);
  if (config.ipintel.driver === 'none') throw conflict('VPN and proxy checks are off. Choose an IP intelligence provider (IPINTEL_DRIVER) on the server first.');
  const results = {};
  for (const ip of [...new Set(ips)]) {
    const i = await lookupIp(ip).catch(() => null);
    results[ip] = i && i.is_vpn != null ? { checked: true, flags: [i.is_vpn && 'VPN', i.is_proxy && 'Proxy', i.is_tor && 'Tor', i.is_datacenter && 'Hosting'].filter(Boolean), place: [i.city, i.region, i.country].filter(Boolean).join(', ') || null }
      : { checked: false, flags: [], place: i ? [i.city, i.region, i.country].filter(Boolean).join(', ') || null : null };
  }
  await audit(req, 'ip.check', 'ip', null, { count: Object.keys(results).length });
  res.json({ provider: config.ipintel.driver, results });
});

r.get('/reports', requirePermission('reports.review'), async (req, res) => {
  const status = req.query.status || 'open';
  const rows = await A.many(
    `SELECT r.*, a.status AS reported_status, a.role AS reported_role, a.risk_score AS reported_risk
       FROM reports r LEFT JOIN accounts a ON a.id=r.reported_account_id
      WHERE ($1='all' OR r.status=$1) ORDER BY r.created_at DESC LIMIT 200`, [status]);
  const names = await memberNames(rows.flatMap(x => [x.reporter_id, x.reported_account_id]));
  res.json({
    results: rows.map(x => ({
      ...x, message: x.message_excerpt,
      reporter_name: nameOf(names.get(x.reporter_id)), reported_name: x.reported_account_id ? nameOf(names.get(x.reported_account_id)) : null,
    })),
  });
});

// ---------- Feedback and "Contact us" messages (Website project) ----------
r.get('/feedback', requirePermission('reports.review'), async (req, res) => {
  const status = ['new', 'read', 'done', 'all'].includes(req.query.status) ? req.query.status : 'new';
  const rows = await web.many(
    `SELECT id, created_at, kind, rating, name, email, message, page, user_id, role, status, handled_at, may_publish, showcase_at, showcase_name
       FROM feedback WHERE ($1='all' OR status=$1) ORDER BY created_at DESC LIMIT 200`, [status]);
  const counts = await web.many('SELECT status, count(*)::int AS n FROM feedback GROUP BY status');
  const names = await memberNames(rows.map(x => x.user_id));
  res.json({
    counts: Object.fromEntries(counts.map(c => [c.status, c.n])),
    results: rows.map(x => ({ id: x.id, createdAt: x.created_at, kind: x.kind, rating: x.rating, name: x.name, email: x.email, message: x.message,
      page: x.page, member: x.user_id ? { id: x.user_id, role: x.role, name: nameOf(names.get(x.user_id)) } : null, status: x.status, handledAt: x.handled_at,
      mayPublish: x.kind === 'feedback' && x.may_publish, showcase: x.showcase_at ? { at: x.showcase_at, name: x.showcase_name } : null })),
  });
});

r.post('/feedback/:id', requirePermission('reports.review'), async (req, res) => {
  const b = parse(z.object({ status: z.enum(['new', 'read', 'done']) }), req.body);
  const row = await web.one('UPDATE feedback SET status=$2, handled_by=$3, handled_at=now() WHERE id=$1 RETURNING id', [Number(req.params.id) || 0, b.status, req.admin.id]);
  if (!row) throw notFound('Message not found.');
  await audit(req, 'admin.feedback_update', 'feedback', String(row.id), b);
  res.json({ ok: true });
});

// Show a message on the home page ("What people say"), or take it off. Only feedback whose sender agreed to it.
r.post('/feedback/:id/showcase', requirePermission('reports.review'), async (req, res) => {
  const b = parse(z.object({ show: z.boolean(), name: z.string().trim().max(40).optional().nullable() }), req.body);
  const id = Number(req.params.id) || 0;
  const f = await web.one('SELECT id, kind, may_publish FROM feedback WHERE id=$1', [id]);
  if (!f) throw notFound('Message not found.');
  if (b.show && !(f.kind === 'feedback' && f.may_publish)) throw badRequest("This person didn't agree to their feedback being shown on the site.");
  await web.query(b.show ? 'UPDATE feedback SET showcase_at=now(), showcase_name=$2, showcase_by=$3 WHERE id=$1' : 'UPDATE feedback SET showcase_at=NULL, showcase_name=NULL, showcase_by=NULL WHERE id=$1',
    b.show ? [id, b.name || null, req.admin.id] : [id]);
  forgetShowcase();
  await audit(req, b.show ? 'admin.feedback_showcase' : 'admin.feedback_unshowcase', 'feedback', String(id), b.show ? { name: b.name || null } : {});
  res.json({ ok: true });
});

r.post('/reports/:id', requirePermission('reports.review'), async (req, res) => {
  const b = parse(z.object({ status: z.enum(['reviewing', 'resolved', 'dismissed']), resolutionNote: zText(1000).optional() }), req.body);
  const rep = await A.one('UPDATE reports SET status=$2, resolution_note=coalesce($3, resolution_note), reviewed_by=$4, updated_at=now() WHERE id=$1 RETURNING id', [Number(req.params.id) || 0, b.status, b.resolutionNote || null, req.admin.id]);
  if (!rep) throw notFound('Report not found.');
  await audit(req, 'admin.report_update', 'report', String(rep.id), b);
  res.json({ ok: true });
});

// ================= Employer verification (Employer project) =================
r.get('/employer-verifications', requirePermission('employers.verify'), async (_req, res) => {
  const rows = await em.many(
    `SELECT u.id, u.email, u.first_name, u.last_name, p.org_name, p.org_type, p.website, p.verification_status, p.updated_at,
            coalesce((SELECT json_agg(json_build_object('id', f.id, 'name', f.original_name, 'createdAt', f.created_at) ORDER BY f.created_at DESC)
                        FROM files f WHERE f.owner_id=u.id AND f.kind='verification'), '[]') AS documents
       FROM employer_profiles p JOIN users u ON u.id=p.user_id WHERE p.verification_status='pending' ORDER BY p.updated_at`);
  res.json({ results: rows });
});

r.get('/files/:id', requirePermission('employers.verify'), async (req, res) => {
  const f = await em.one("SELECT * FROM files WHERE id=$1 AND kind='verification'", [req.params.id]).catch(() => null);
  if (!f) throw notFound();
  await audit(req, 'admin.file_viewed', 'file', f.id);
  await sendFile(res, f, 'employer');
});

r.post('/employers/:id/verification', requirePermission('employers.verify'), async (req, res) => {
  const b = parse(z.object({ status: z.enum(['verified', 'rejected']), note: zText(500).optional() }), req.body);
  const p = await em.one('UPDATE employer_profiles SET verification_status=$2, updated_at=now() WHERE user_id=$1 RETURNING user_id', [req.params.id, b.status]).catch(() => null);
  if (!p) throw notFound('Employer not found.');
  await audit(req, 'admin.employer_verification', 'account', p.user_id, b);
  await notifySafe('employer', p.user_id, { tpl: b.status === 'verified' ? 'employer.verified' : 'employer.not_verified', vars: { note: b.note || '' }, link: '/dashboard#profile' });
  res.json({ ok: true });
});

// ================= Audit (Admin project) =================
r.get('/audit-logs', requirePermission('audit.view'), async (req, res) => {
  const { pageSize, offset } = paging(req.query, 200);
  const rows = await A.many(
    `SELECT a.id, a.actor_type, a.actor_id, a.action, a.target_type, a.target_id, host(a.ip) AS ip, a.meta, a.created_at, au.email AS admin_email
       FROM audit_logs a LEFT JOIN admin_users au ON a.actor_type='admin' AND au.id=a.actor_id
      WHERE ($1::text IS NULL OR a.action ILIKE $1 || '%') AND ($2::text IS NULL OR a.actor_type=$2)
      ORDER BY a.created_at DESC LIMIT $3 OFFSET $4`, [req.query.action || null, req.query.actorType || null, pageSize, offset]);
  const names = await memberNames(rows.filter(x => x.actor_type === 'caregiver' || x.actor_type === 'employer').map(x => x.actor_id));
  res.json({ results: rows.map(x => ({ ...x, actor: x.admin_email || (names.get(x.actor_id) ? nameOf(names.get(x.actor_id)) : x.actor_type) })) });
});

// ================= Templates: email texts, alarm texts, job ad templates (permission templates.manage) =================
// Stored in the Website project's settings. Only what differs from the built-in default is kept, so "Reset" simply
// removes the admin's version. Every change is recorded in the audit log (Admin project).
const tplPerm = requirePermission('templates.manage');
const tplEdit = z.object({
  subject: zText(200).optional(), text: zText(5000).optional(),
  title: zText(300).optional(), body: zText(1000).optional(),
  email: z.boolean().optional(), alarm: z.boolean().optional(),
});
function checkTemplate(key, t) {
  const def = TEMPLATES[key];
  const fields = def.kind === 'email' ? ['subject', 'text'] : ['title', 'body'];
  const errors = {};
  for (const f of fields) {
    const v = t[f] ?? def[f];
    const unknown = placeholders(v).filter(p => !(p in def.vars));
    if (unknown.length) errors[f] = `Unknown field: {{${unknown.join('}}, {{')}}}. You can use: ${Object.keys(def.vars).map(v => `{{${v}}}`).join(', ') || 'none'}.`;
  }
  if (def.kind === 'email' && !String(t.subject ?? def.subject).trim()) errors.subject = 'Write a subject.';
  if (def.kind === 'alarm' && !String(t.title ?? def.title).trim()) errors.title = 'Write a title.';
  for (const need of def.required || []) {
    if (!fields.some(f => placeholders(t[f] ?? def[f]).includes(need))) errors[fields[1]] = `Keep {{${need}}} in the text: without it this email is useless.`;
  }
  if (Object.keys(errors).length) throw badRequest('Check the template.', errors);
}
const tplOut = t => ({
  key: t.key, kind: t.kind, group: t.group, label: t.label, vars: t.vars, required: t.required || [], changed: t.changed,
  subject: t.subject, text: t.text, title: t.title, body: t.body, email: t.email, alarm: t.alarm,
  defaults: { subject: TEMPLATES[t.key].subject, text: TEMPLATES[t.key].text, title: TEMPLATES[t.key].title, body: TEMPLATES[t.key].body, email: TEMPLATES[t.key].email, alarm: TEMPLATES[t.key].alarm },
});
const savedTemplates = async () => (await getSetting(TEMPLATE_SETTING)) || {};

r.get('/templates', tplPerm, async (_req, res) => {
  const { templates, sound } = await loadTemplates();
  res.json({ sound, results: Object.values(templates).map(tplOut) });
});
r.put('/templates/:key', tplPerm, async (req, res) => {
  const key = req.params.key;
  if (!TEMPLATES[key]) throw notFound('Unknown template.');
  const b = parse(tplEdit, req.body);
  const def = TEMPLATES[key];
  // Keep only fields that belong to this kind of template and differ from the default.
  const allowed = def.kind === 'email' ? ['subject', 'text'] : ['title', 'body', 'email', 'alarm'];
  const mine = Object.fromEntries(allowed.filter(f => b[f] !== undefined && b[f] !== def[f]).map(f => [f, b[f]]));
  checkTemplate(key, mine);
  const saved = await savedTemplates();
  const before = saved.templates?.[key] || null;
  const templates = { ...(saved.templates || {}) };
  if (Object.keys(mine).length) templates[key] = mine; else delete templates[key];
  await setSetting(TEMPLATE_SETTING, { ...saved, templates }, req.admin.id);
  await audit(req, 'template.update', 'template', key, { before, after: templates[key] || null });
  res.json({ template: tplOut((await loadTemplates()).templates[key]) });
});
r.delete('/templates/:key', tplPerm, async (req, res) => {
  const key = req.params.key;
  if (!TEMPLATES[key]) throw notFound('Unknown template.');
  const saved = await savedTemplates();
  const before = saved.templates?.[key] || null;
  const templates = { ...(saved.templates || {}) };
  delete templates[key];
  await setSetting(TEMPLATE_SETTING, { ...saved, templates }, req.admin.id);
  await audit(req, 'template.reset', 'template', key, { before });
  res.json({ template: tplOut((await loadTemplates()).templates[key]) });
});
r.put('/templates-sound', tplPerm, async (req, res) => {
  const { sound } = parse(z.object({ sound: z.boolean() }), req.body);
  const saved = await savedTemplates();
  await setSetting(TEMPLATE_SETTING, { ...saved, sound }, req.admin.id);
  await audit(req, 'template.sound', 'template', 'sound', { sound });
  res.json({ sound });
});
/** Send one template, filled with its sample values, to the signed-in admin's own address. */
r.post('/templates/:key/test', tplPerm, async (req, res) => {
  const key = req.params.key;
  if (!TEMPLATES[key]) throw notFound('Unknown template.');
  const b = parse(tplEdit, req.body || {});
  const def = TEMPLATES[key];
  const t = { ...(await loadTemplates()).templates[key], ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) };
  checkTemplate(key, t);
  const me = await A.one('SELECT email FROM admin_users WHERE id=$1', [req.admin.id]);
  let subject, text;
  // The same text + designed HTML members get (services/templates.js render).
  const mail = def.kind === 'email' ? await render(key, def.vars)
    : await render('email.notification', { firstName: 'Maria', title: fill(t.title, def.vars), body: fill(t.body, def.vars), link: `${config.appUrl}/dashboard#notifications` });
  subject = mail.subject; text = mail.text;
  await sendMail({ to: me.email, subject: `[Test] ${subject}`.slice(0, 250), text, html: mail.html, attachments: mail.attachments });
  await audit(req, 'template.test_send', 'template', key, {});
  res.json({ ok: true, to: me.email, delivered: config.mail.driver === 'smtp' });
});

// ----- Job ad templates: ready-made job posts employers can start from -----
const JOB_AD_SETTING = 'job_ad_templates';
const jobAdIn = z.object({
  name: zText(80).refine(s => s.trim().length > 0, 'Give the template a name.'),
  kind: z.enum(['care', 'special']),
  careCategory: z.enum(CARE_CATEGORIES).nullable().optional(),
  jobCategory: z.string().regex(/^[a-z0-9-]{2,40}$/).nullable().optional(),
  title: zText(120).refine(s => s.trim().length > 0, 'Write a job title.'),
  employmentType: z.enum(EMPLOYMENT_TYPES).nullable().optional(),
  description: zText(5000).refine(s => s.trim().length > 0, 'Write a description.'),
  responsibilities: zText(3000).nullable().optional(),
  benefits: zText(2000).nullable().optional(),
  skills: zTags(30).default([]),
  certifications: zTags(15).default([]),
  experienceYears: z.number().min(0).max(40).default(0),
  payMin: z.number().min(0).max(1_000_000).nullable().optional(),
  payMax: z.number().min(0).max(1_000_000).nullable().optional(),
  payUnit: z.enum(['hour', 'year']).default('hour'),
  active: z.boolean().default(true),
}).refine(b => b.kind !== 'special' || !!b.jobCategory, { message: 'Choose a job category.', path: ['jobCategory'] })
  .refine(b => b.kind !== 'care' || !!b.careCategory, { message: 'Choose a type of care.', path: ['careCategory'] })
  .refine(b => b.payMin == null || b.payMax == null || b.payMax >= b.payMin, { message: 'The maximum pay must be at least the minimum.', path: ['payMax'] });
const jobAds = async () => (await getSetting(JOB_AD_SETTING))?.templates || [];
async function saveJobAds(list, req, action, id, meta) {
  await setSetting(JOB_AD_SETTING, { templates: list }, req.admin.id);
  await audit(req, action, 'job_ad_template', id, meta);
}
r.get('/job-ad-templates', tplPerm, async (_req, res) => res.json({
  results: await jobAds(),
  categories: await em.many('SELECT slug, name FROM job_categories ORDER BY sort, name'),
}));
r.post('/job-ad-templates', tplPerm, async (req, res) => {
  const b = parse(jobAdIn, req.body);
  if (b.jobCategory) await checkJobCategories([b.jobCategory]);
  const list = await jobAds();
  if (list.length >= 100) throw conflict('You can keep up to 100 job ad templates.');
  const t = { id: crypto.randomUUID(), ...b, updatedAt: new Date().toISOString() };
  await saveJobAds([...list, t], req, 'job_ad_template.create', t.id, { name: t.name });
  res.status(201).json({ template: t });
});
r.put('/job-ad-templates/:id', tplPerm, async (req, res) => {
  const b = parse(jobAdIn, req.body);
  if (b.jobCategory) await checkJobCategories([b.jobCategory]);
  const list = await jobAds();
  const i = list.findIndex(t => t.id === req.params.id);
  if (i < 0) throw notFound('Template not found.');
  const t = { ...list[i], ...b, updatedAt: new Date().toISOString() };
  const next = [...list]; next[i] = t;
  await saveJobAds(next, req, 'job_ad_template.update', t.id, { name: t.name });
  res.json({ template: t });
});
r.delete('/job-ad-templates/:id', tplPerm, async (req, res) => {
  const list = await jobAds();
  const t = list.find(x => x.id === req.params.id);
  if (!t) throw notFound('Template not found.');
  await saveJobAds(list.filter(x => x.id !== t.id), req, 'job_ad_template.delete', t.id, { name: t.name });
  res.json({ ok: true });
});

// ================= Super Admin only =================
r.use(requireSuperAdmin);
// Ghost accounts for finding fraud (Super Admins only).
r.use('/ghosts', ghostRoutes);

r.get('/security-events', async (req, res) => {
  const { pageSize, offset } = paging(req.query, 200);
  const rows = await A.many(
    `SELECT e.id, e.kind, host(e.ip) AS ip, e.meta, e.created_at, e.account_id, au.email AS admin_email FROM security_events e LEFT JOIN admin_users au ON au.id=e.admin_id
      WHERE ($1::text IS NULL OR e.kind=$1) ORDER BY e.created_at DESC LIMIT $2 OFFSET $3`, [req.query.kind || null, pageSize, offset]);
  res.json({ results: rows });
});

// ----- Administrators -----
r.get('/admins', async (_req, res) => {
  const rows = await A.many(
    `SELECT u.id, u.role, u.first_name, u.last_name, u.email, u.status, u.mfa_enabled_at, u.last_login_at, u.created_at,
            coalesce(array_agg(p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions,
            coalesce(jsonb_object_agg(p.permission, p.access) FILTER (WHERE p.permission IS NOT NULL), '{}') AS access
       FROM admin_users u LEFT JOIN admin_permissions p ON p.admin_id=u.id WHERE u.status <> 'deleted' GROUP BY u.id ORDER BY u.created_at`);
  res.json({ results: rows, availablePermissions: ADMIN_PERMISSIONS, permissionInfo: PERMISSION_INFO });
});

// A permission is sent as its name (look and change, as before) or as { permission, access: 'view' | 'edit' }.
// Permissions with nothing to change (audit.view, analytics.view) are always stored as "view".
const zPermGrants = z.array(z.union([
  z.enum(ADMIN_PERMISSIONS),
  z.object({ permission: z.enum(ADMIN_PERMISSIONS), access: z.enum(['view', 'edit']) }),
])).max(50);
function grants(list) {
  const viewOnly = new Set(PERMISSION_INFO.filter(p => !p.edit).map(p => p.key));
  const out = new Map();
  for (const g of list) {
    const permission = typeof g === 'string' ? g : g.permission;
    out.set(permission, viewOnly.has(permission) ? 'view' : (typeof g === 'string' ? 'edit' : g.access));
  }
  return [...out].map(([permission, access]) => ({ permission, access }));
}

r.post('/admins', async (req, res) => {
  const b = parse(z.object({
    firstName: zReqText(60), lastName: zReqText(60), email: zEmail, password: zPassword,
    role: z.enum(['admin', 'super_admin']).default('admin'),
    permissions: zPermGrants.default([]),
  }), req.body);
  const given = grants(b.permissions);
  if (await A.one('SELECT 1 FROM admin_users WHERE email=$1', [b.email])) throw conflict('That email is already used.', { email: 'That email is already used by another administrator.' });
  const id = await A.tx(async c => {
    const u = (await c.query(
      'INSERT INTO admin_users (role, first_name, last_name, email, password_hash, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [b.role, b.firstName, b.lastName, b.email, await hashPassword(b.password), req.admin.id])).rows[0];
    for (const g of given) await c.query('INSERT INTO admin_permissions (admin_id, permission, access, granted_by) VALUES ($1,$2,$3,$4)', [u.id, g.permission, g.access, req.admin.id]);
    return u.id;
  });
  await audit(req, 'super.admin_create', 'admin', id, { role: b.role, permissions: given });
  await securityEvent(req, 'admin_created', { adminId: req.admin.id, meta: { newAdmin: id, role: b.role } });
  res.status(201).json({ id });
});

r.put('/admins/:id/permissions', async (req, res) => {
  const permissions = grants(parse(z.object({ permissions: zPermGrants }), req.body).permissions);
  const u = await A.one("SELECT id FROM admin_users WHERE id=$1 AND role='admin'", [req.params.id]).catch(() => null);
  if (!u) throw notFound('Administrator not found.');
  await A.tx(async c => {
    await c.query('DELETE FROM admin_permissions WHERE admin_id=$1', [u.id]);
    for (const g of permissions) await c.query('INSERT INTO admin_permissions (admin_id, permission, access, granted_by) VALUES ($1,$2,$3,$4)', [u.id, g.permission, g.access, req.admin.id]);
  });
  await audit(req, 'super.admin_permissions', 'admin', u.id, { permissions });
  res.json({ ok: true });
});

r.post('/admins/:id/status', async (req, res) => {
  const b = parse(z.object({ status: z.enum(['active', 'suspended']), reason: zReqText(300) }), req.body);
  if (req.params.id === req.admin.id) throw badRequest("You can't change your own status.");
  const u = await A.one('SELECT id FROM admin_users WHERE id=$1', [req.params.id]).catch(() => null);
  if (!u) throw notFound('Administrator not found.');
  await A.query('UPDATE admin_users SET status=$2, status_reason=$3 WHERE id=$1', [u.id, b.status, b.reason]);
  if (b.status !== 'active') await revokeAdminSessions(u.id);
  await audit(req, 'super.admin_status', 'admin', u.id, b);
  res.json({ ok: true });
});

/**
 * Delete an administrator: sign-in, sessions, authenticator, permissions and email are removed at once. The row stays
 * (status 'deleted', name kept) so the audit log still says who did what. Not yourself, and never the last Super Admin.
 */
r.post('/admins/:id/delete', async (req, res) => {
  const b = parse(z.object({
    reason: zReqText(300, 'Give a reason. It is kept in the audit log.'),
    confirm: z.literal('DELETE', { message: 'Type DELETE to confirm.' }),
  }), req.body);
  if (req.params.id === req.admin.id) throw badRequest("You can't delete your own administrator account.");
  const u = UUID.test(req.params.id) ? await A.one("SELECT id, role, email FROM admin_users WHERE id=$1 AND status <> 'deleted'", [req.params.id]) : null;
  if (!u) throw notFound('Administrator not found.');
  await A.tx(async c => {
    if (u.role === 'super_admin') {
      const others = (await c.query("SELECT count(*)::int AS n FROM admin_users WHERE role='super_admin' AND status='active' AND id<>$1", [u.id])).rows[0].n;
      if (!others) throw badRequest('This is the last active Super Admin. Make another Super Admin first.');
    }
    await c.query(`UPDATE admin_users SET status='deleted', status_reason=$2, deleted_at=now(), deleted_by=$3,
                     email='deleted-' || id::text || '@deleted.invalid', password_hash='!', mfa_secret=NULL, mfa_enabled_at=NULL WHERE id=$1`,
      [u.id, b.reason, req.admin.id]);
    await c.query('DELETE FROM admin_permissions WHERE admin_id=$1', [u.id]);
  });
  await revokeAdminSessions(u.id);
  const hint = u.email.replace(/^(.).*(@.*)$/, '$1***$2');
  await audit(req, 'super.admin_delete', 'admin', u.id, { reason: b.reason, role: u.role, email: hint });
  await securityEvent(req, 'admin_deleted', { adminId: req.admin.id, meta: { deletedAdmin: u.id, role: u.role } });
  res.json({ ok: true });
});

r.post('/admins/:id/reset-mfa', async (req, res) => {
  const u = await A.one('SELECT id FROM admin_users WHERE id=$1', [req.params.id]).catch(() => null);
  if (!u) throw notFound('Administrator not found.');
  await A.query('UPDATE admin_users SET mfa_secret=NULL, mfa_enabled_at=NULL WHERE id=$1', [u.id]);
  await revokeAdminSessions(u.id);
  await audit(req, 'super.admin_mfa_reset', 'admin', u.id);
  await securityEvent(req, 'admin_mfa_reset', { adminId: u.id, meta: { by: req.admin.id } });
  res.json({ ok: true });
});

// ----- Platform settings (Website project) -----
const weights = z.object(Object.fromEntries(FACTORS.map(f => [f, z.number().min(0).max(100)])))
  .refine(w => Object.values(w).some(v => v > 0), 'At least one weight must be above 0.');
const SETTING_SCHEMAS = {
  match_weights_jobs: weights,
  match_weights_caregivers: weights,
  map: z.object({
    provider: z.enum(['openstreetmap']).default('openstreetmap'),
    default_radius: z.number().int().min(1).max(200), max_radius: z.number().int().min(5).max(3000),
    radius_options: z.array(z.number().int().min(1).max(500)).min(1).max(8),
  }).refine(m => m.default_radius <= m.max_radius, 'The default radius must not exceed the maximum.'),
  invitation_limits: z.object({ free: z.number().int().min(0).max(1000), paid: z.number().int().min(0).max(10000), window_days: z.number().int().min(1).max(365), expires_after_days: z.number().int().min(1).max(90) }),
  jobs: z.object({ require_approval: z.boolean(), default_days_open: z.number().int().min(1).max(365), new_match_notify_threshold: z.number().int().min(0).max(100) }),
  pricing: z.object({ paid_monthly_usd: z.number().min(0).max(10000).nullable(), currency: z.literal('USD') }),
  // Free introductory period: a message only (see migrations/website/011_intro_offer.sql). Nothing here can charge anyone.
  intro_offer: z.object({
    enabled: z.boolean(),
    free_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-12-31.'),
    notice_days: z.number().int().min(14).max(180),
    future_employer_monthly_usd: z.number().min(0).max(10000).nullable(),
    future_plan_note: z.string().trim().max(400),
  }),
};

// Messages from the company site's Contact page (Admin project, Super Admins only).
r.get('/company-messages', async (req, res) => {
  const status = ['new', 'read', 'replied', 'archived', 'all'].includes(req.query.status) ? req.query.status : 'new';
  const rows = await A.many(
    `SELECT id, created_at, full_name, email, country, citizenship, linkedin_url, time_zone, best_time, about, approach, status, handled_at
       FROM company_messages WHERE ($1='all' OR status=$1) ORDER BY created_at DESC LIMIT 200`, [status]);
  const counts = await A.many('SELECT status, count(*)::int AS n FROM company_messages GROUP BY status');
  res.json({ results: rows, counts: Object.fromEntries(counts.map(c => [c.status, c.n])) });
});
r.post('/company-messages/:id', async (req, res) => {
  const b = parse(z.object({ status: z.enum(['new', 'read', 'replied', 'archived']) }), req.body);
  const row = await A.one('UPDATE company_messages SET status=$2, handled_by=$3, handled_at=now() WHERE id=$1 RETURNING id', [Number(req.params.id) || 0, b.status, req.admin.id]);
  if (!row) throw notFound('Message not found.');
  await audit(req, 'super.company_message_update', 'company_message', String(row.id), b);
  res.json({ ok: true });
});

// Applications for SkiledJob's own jobs, sent on the company site's Careers page (Admin project, Super Admins only).
const APP_STATUS = ['new', 'reviewing', 'interview', 'hired', 'rejected', 'archived'];
r.get('/company-applications', async (req, res) => {
  const status = [...APP_STATUS, 'all'].includes(req.query.status) ? req.query.status : 'new';
  const rows = await A.many(
    `SELECT a.id, a.created_at, a.job_id, a.job_title, a.first_name, a.last_name, a.email, a.phone, a.linkedin_url,
            a.resume_name, a.resume_size, a.status, a.handled_at, (f.application_id IS NOT NULL) AS has_resume,
            a.why_new, a.salary_expectation, a.current_work, a.heard_from, host(a.ip) AS ip,
            (ph.application_id IS NOT NULL) AS has_photo, ph.source AS photo_source, ph.updated_at AS photo_at
       FROM company_applications a LEFT JOIN company_application_files f ON f.application_id=a.id
       LEFT JOIN company_application_photos ph ON ph.application_id=a.id
      WHERE ($1='all' OR a.status=$1) ORDER BY a.created_at DESC LIMIT 200`, [status]);
  const counts = await A.many('SELECT status, count(*)::int AS n FROM company_applications GROUP BY status');
  // The network each application came from: approximate place and VPN / proxy / Tor / data-center indicators from the
  // IP intelligence provider (cached 7 days). Indicators only: a VPN or a shared network does not prove fraud.
  const ips = [...new Set(rows.map(x => x.ip).filter(Boolean))];
  const intel = new Map();
  await Promise.all(ips.slice(0, 50).map(async ip => {
    if (isPrivateIp(ip)) { intel.set(ip, { private: true }); return; }
    const i = await lookupIp(ip).catch(() => null);
    if (i) intel.set(ip, { country: i.country, region: i.region, city: i.city, vpn: i.is_vpn, proxy: i.is_proxy, tor: i.is_tor, datacenter: i.is_datacenter, provider: i.provider, checkedAt: i.fetched_at });
  }));
  res.json({
    results: rows.map(x => ({ ...x, network: x.ip ? (intel.get(x.ip) || { unavailable: true, provider: config.ipintel.driver }) : null })),
    counts: Object.fromEntries(counts.map(c => [c.status, c.n])),
  });
});
// The applicant's photo (added by them, or uploaded here by a Super Admin).
r.get('/company-applications/:id/photo', async (req, res) => {
  const f = await A.one('SELECT mime, data FROM company_application_photos WHERE application_id=$1', [Number(req.params.id) || 0]);
  if (!f) throw notFound('No photo for this application.');
  res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
  res.send(f.data);
});
r.post('/company-applications/:id/photo', upload.single('file'), async (req, res) => {
  const app = await A.one('SELECT id FROM company_applications WHERE id=$1', [Number(req.params.id) || 0]);
  if (!app) throw notFound('Application not found.');
  const photo = await photoOrNull(req.file, 2 * 1024 * 1024);
  if (!photo) throw badRequest('Choose a photo.');
  await A.query(`INSERT INTO company_application_photos (application_id, mime, data, source, uploaded_by, updated_at) VALUES ($1,$2,$3,'admin',$4, now())
    ON CONFLICT (application_id) DO UPDATE SET mime=EXCLUDED.mime, data=EXCLUDED.data, source='admin', uploaded_by=EXCLUDED.uploaded_by, updated_at=now()`,
  [app.id, photo.mime, photo.buffer, req.admin.id]);
  await audit(req, 'super.company_application_photo', 'company_application', String(app.id), { action: 'upload' });
  res.json({ ok: true });
});
r.delete('/company-applications/:id/photo', async (req, res) => {
  const row = await A.one('DELETE FROM company_application_photos WHERE application_id=$1 RETURNING application_id', [Number(req.params.id) || 0]);
  if (!row) throw notFound('No photo for this application.');
  await audit(req, 'super.company_application_photo', 'company_application', String(row.application_id), { action: 'remove' });
  res.json({ ok: true });
});
r.post('/company-applications/:id', async (req, res) => {
  const b = parse(z.object({ status: z.enum(APP_STATUS) }), req.body);
  const row = await A.one('UPDATE company_applications SET status=$2, handled_by=$3, handled_at=now() WHERE id=$1 RETURNING id', [Number(req.params.id) || 0, b.status, req.admin.id]);
  if (!row) throw notFound('Application not found.');
  await audit(req, 'super.company_application_update', 'company_application', String(row.id), b);
  res.json({ ok: true });
});
r.get('/company-applications/:id/resume', async (req, res) => {
  const f = await A.one(`SELECT a.id, a.resume_name, f.data FROM company_applications a JOIN company_application_files f ON f.application_id=a.id WHERE a.id=$1`, [Number(req.params.id) || 0]);
  if (!f) throw notFound('No resume for this application.');
  await audit(req, 'super.company_application_resume_viewed', 'company_application', String(f.id), {});
  const name = String(f.resume_name || 'resume.pdf').replace(/[^\w .()-]+/g, '_');
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(f.data);
});

// The SkiledJob employer account: its open jobs appear on the company page ("Jobs at SkiledJob").
// Chosen by email; only the account id and email are stored (Website project setting "company_jobs").
r.get('/company-jobs', async (_req, res) => res.json({ value: (await getSetting('company_jobs')) || { employer_id: null, email: null } }));
r.put('/company-jobs', async (req, res) => {
  const b = parse(z.object({ email: z.union([zEmail, z.literal('')]) }), req.body);
  let value = { employer_id: null, email: null };
  if (b.email) {
    const u = await db.employer.one('SELECT id, email, status FROM users WHERE email=$1', [b.email]);
    if (!u) throw badRequest('No employer account uses this email. Create the SkiledJob employer account on the site first.');
    if (u.status !== 'active') throw badRequest('That employer account is not active.');
    value = { employer_id: u.id, email: u.email };
  }
  const before = await getSetting('company_jobs');
  await setSetting('company_jobs', value, req.admin.id);
  await audit(req, 'super.setting_update', 'setting', 'company_jobs', { before, after: value });
  res.json({ value });
});

r.get('/settings', async (_req, res) => {
  res.json({ results: await web.many('SELECT key, value, updated_at FROM settings ORDER BY key') });
});
r.put('/settings/:key', async (req, res) => {
  const schema = SETTING_SCHEMAS[req.params.key];
  if (!schema) throw notFound('Unknown setting.');
  const value = parse(schema, req.body);
  const before = await getSetting(req.params.key);
  await setSetting(req.params.key, value, req.admin.id);
  await audit(req, 'super.setting_update', 'setting', req.params.key, { before, after: value });
  res.json({ key: req.params.key, value });
});

// ----- Human check (Cloudflare Turnstile), Super Admins only. Off until switched on. The secret key is write-only. -----
r.get('/human-check', async (_req, res) => { res.json(await humanCheckForAdmin()); });
const humanSchema = z.object({
  enabled: z.boolean(),
  siteKey: z.string().trim().regex(/^$|^0x[A-Za-z0-9_-]{10,}$/, 'A Turnstile site key starts with 0x.').optional().default(''),
  secretKey: z.string().trim().regex(/^$|^0x[A-Za-z0-9_-]{10,}$/, 'A Turnstile secret key starts with 0x.').optional(),
  gateSite: z.boolean().optional(),   // check every visitor before any page opens
});
r.put('/human-check', async (req, res) => {
  const b = parse(humanSchema, req.body);
  const cur = await getHumanCheck();
  const secret = b.secretKey !== undefined ? b.secretKey : cur.secret;
  if (b.enabled && !b.siteKey) throw badRequest('Enter the site key before switching the human check on.', { siteKey: 'Required to switch it on.' });
  if (b.enabled && !secret) throw badRequest('Enter the secret key before switching the human check on.', { secretKey: 'Required to switch it on.' });
  if (b.gateSite && !b.enabled) throw badRequest('Switch the human check on to check every visitor.', { gateSite: 'Needs the human check on.' });
  if (b.secretKey && !(await testHumanCheckSecret(b.secretKey))) throw badRequest('Cloudflare did not accept this secret key.', { secretKey: 'Cloudflare did not accept this key.' });
  await saveHumanCheck({ enabled: b.enabled, siteKey: b.siteKey, secretKey: b.secretKey, gateSite: b.gateSite }, req.admin.id);
  await audit(req, 'super.human_check_update', 'setting', 'human_check', { enabled: b.enabled, siteKey: b.siteKey || null, secretKeyChanged: b.secretKey !== undefined, ...(b.gateSite !== undefined ? { gateSite: b.gateSite } : {}) });
  res.json(await humanCheckForAdmin());
});

// ----- Card payments (Stripe), Super Admins only. Off until switched on here. Secrets are write-only. -----
r.get('/payments', async (_req, res) => {
  res.json({ config: await paymentConfigForAdmin(), payments: await recentUnlocks(50) });
});
const paymentSchema = z.object({
  enabled: z.boolean(),
  priceUsd: z.number().min(0.5, 'The price must be at least $0.50.').max(1000).nullable(),
  days: z.number().int().min(1).max(365),
  // Omitted = keep the saved one; '' = remove it.
  secretKey: z.string().trim().regex(/^$|^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/, 'A Stripe secret key starts with sk_test_, sk_live_, rk_test_ or rk_live_.').optional(),
  webhookSecret: z.string().trim().regex(/^$|^whsec_[A-Za-z0-9+/=]{10,}$/, 'A Stripe webhook signing secret starts with whsec_.').optional(),
});
/** Check a key with Stripe: it must be able to read checkout sessions. */
async function checkStripeKey(key) {
  try { await stripeCall('GET', '/checkout/sessions?limit=1', null, key); }
  catch (e) { throw badRequest(`Stripe did not accept this key: ${e.message.replace(/^The payment service refused the request: /, '')}`, { secretKey: 'Stripe did not accept this key.' }); }
}
r.put('/payments', async (req, res) => {
  const b = parse(paymentSchema, req.body);
  const cur = await getPaymentConfig();
  const key = b.secretKey !== undefined ? b.secretKey : cur.secretKey;
  if (b.enabled && !key) throw badRequest('Enter the Stripe secret key before switching payments on.', { secretKey: 'Required to switch payments on.' });
  if (b.enabled && b.priceUsd == null) throw badRequest('Set the price before switching payments on.', { priceUsd: 'Required to switch payments on.' });
  if (b.secretKey) await checkStripeKey(b.secretKey);
  else if (b.enabled && !cur.enabled && key) await checkStripeKey(key);
  await savePaymentConfig({ enabled: b.enabled, priceCents: b.priceUsd == null ? null : Math.round(b.priceUsd * 100), days: b.days, secretKey: b.secretKey, webhookSecret: b.webhookSecret }, req.admin.id);
  // Never the secrets themselves in the audit log.
  await audit(req, 'super.payments_update', 'setting', 'payment_config', {
    enabled: b.enabled, priceUsd: b.priceUsd, days: b.days, secretKeyChanged: b.secretKey !== undefined, keyMode: keyMode(key), webhookSecretChanged: b.webhookSecret !== undefined,
  });
  res.json({ config: await paymentConfigForAdmin() });
});
r.post('/payments/test', async (req, res) => {
  const cur = await getPaymentConfig();
  if (!cur.secretKey) throw badRequest('No Stripe secret key is saved yet.');
  await checkStripeKey(cur.secretKey);
  await audit(req, 'super.payments_test', 'setting', 'payment_config', { keyMode: keyMode(cur.secretKey) });
  res.json({ ok: true, mode: keyMode(cur.secretKey) });
});

// ----- Fraud rules (Admin project security_config) -----
const fraudRulesSchema = z.object({
  weights: z.object(Object.fromEntries(SIGNALS.map(s => [s, z.number().int().min(0).max(100)]))),
  thresholds: z.object({ alert: z.number().int().min(1).max(100), high: z.number().int().min(1).max(100) }).refine(t => t.alert <= t.high, 'The alert threshold must not be above the high threshold.'),
  shared_ip_min_accounts: z.number().int().min(2).max(100),
  failed_logins_min: z.number().int().min(1).max(100),
  reports_min: z.number().int().min(1).max(100),
  message_burst_min: z.number().int().min(5).max(10000),
  invitation_burst_min: z.number().int().min(2).max(10000),
  location_mismatch_min: z.number().int().min(1).max(100).default(1),
  location_states_30d: z.number().int().min(2).max(50).default(3),
  location_cities_7d: z.number().int().min(2).max(100).default(4),
});
r.get('/fraud-rules', async (_req, res) => res.json({ value: await getFraudRules(), signals: SIGNALS }));
r.put('/fraud-rules', async (req, res) => {
  const value = parse(fraudRulesSchema, req.body);
  const before = await getFraudRules();
  await A.query(`INSERT INTO security_config (key, value, updated_by) VALUES ('fraud_rules', $1, $2)
                 ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`, [value, req.admin.id]);
  await audit(req, 'super.fraud_rules_update', 'security_config', 'fraud_rules', { before, after: value });
  await securityEvent(req, 'fraud_rules_changed', { adminId: req.admin.id });
  res.json({ value });
});

// ----- Announcements (Website project) -----
const announcementSchema = z.object({
  title: zReqText(150, 'Enter a title.'), body: zText(2000).nullable().optional(), link: zText(300).refine(v => !v || /^(https?:\/\/|\/(?!\/))/i.test(v), 'Start the link with https:// or with / for a page on SkiledJob.').nullable().optional(),
  audience: z.enum(['all', 'caregiver', 'employer']).default('all'),
  startsAt: z.iso.datetime({ offset: true }).optional(), endsAt: z.iso.datetime({ offset: true }).nullable().optional(),
  published: z.boolean().default(false),
});
r.get('/announcements', async (_req, res) => res.json({ results: await web.many('SELECT * FROM announcements ORDER BY created_at DESC LIMIT 200') }));
r.post('/announcements', async (req, res) => {
  const b = parse(announcementSchema, req.body);
  const row = await web.one(
    'INSERT INTO announcements (title, body, link, audience, starts_at, ends_at, published, created_by) VALUES ($1,$2,$3,$4,coalesce($5::timestamptz, now()),$6,$7,$8) RETURNING *',
    [b.title, b.body ?? null, b.link ?? null, b.audience, b.startsAt ?? null, b.endsAt ?? null, b.published, req.admin.id]);
  await audit(req, 'super.announcement_create', 'announcement', String(row.id));
  res.status(201).json(row);
});
r.put('/announcements/:id', async (req, res) => {
  const b = parse(announcementSchema, req.body);
  const row = await web.one(
    `UPDATE announcements SET title=$2, body=$3, link=$4, audience=$5, starts_at=coalesce($6::timestamptz, starts_at), ends_at=$7, published=$8, updated_at=now()
      WHERE id=$1 RETURNING *`, [Number(req.params.id) || 0, b.title, b.body ?? null, b.link ?? null, b.audience, b.startsAt ?? null, b.endsAt ?? null, b.published]);
  if (!row) throw notFound();
  await audit(req, 'super.announcement_update', 'announcement', String(row.id));
  res.json(row);
});
r.delete('/announcements/:id', async (req, res) => {
  const row = await web.one('DELETE FROM announcements WHERE id=$1 RETURNING id', [Number(req.params.id) || 0]);
  if (!row) throw notFound();
  await audit(req, 'super.announcement_delete', 'announcement', String(row.id));
  res.json({ ok: true });
});

// ----- Approved VPN networks -----
r.get('/vpn-networks', async (req, res) => {
  res.json({ results: await A.many('SELECT id, cidr::text AS cidr, label, created_at FROM vpn_networks ORDER BY id'), yourIp: clientIp(req), mode: await adminNetworkMode(),
    recentSignIns: await A.many(
      `SELECT host(h.ip) AS ip, max(h.created_at) AS last_at, count(*)::int AS n, a.email FROM ip_history h JOIN admin_users a ON a.id=h.admin_id
        WHERE h.event='admin_login' AND h.created_at > now() - interval '30 days' GROUP BY h.ip, a.email ORDER BY last_at DESC LIMIT 50`) });
});
/** approved: only approved networks. any: any network (VPNs with changing addresses); password + authenticator code still required. */
r.put('/vpn-networks/mode', async (req, res) => {
  const b = parse(z.object({ mode: z.enum(['approved', 'any']) }), req.body);
  if (b.mode === 'approved' && !(await A.one('SELECT 1 FROM vpn_networks WHERE $1::inet <<= cidr', [clientIp(req)]).catch(() => null))) {
    throw conflict('Your current address is not on the approved list, so this would lock you out. Add your network first.');
  }
  await A.query(`INSERT INTO security_config (key, value, updated_by) VALUES ('admin_network', $1, $2)
    ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`, [JSON.stringify({ mode: b.mode }), req.admin.id]);
  forgetNetworkMode();
  await audit(req, 'super.network_mode', 'security_config', 'admin_network', b);
  await securityEvent(req, 'admin_network_mode', { adminId: req.admin.id, meta: b });
  res.json({ ok: true, mode: b.mode });
});
r.post('/vpn-networks', async (req, res) => {
  const b = parse(z.object({ cidr: z.string().trim().min(3).max(50), label: zReqText(100) }), req.body);
  const row = await A.one('INSERT INTO vpn_networks (cidr, label, created_by) VALUES ($1::cidr, $2, $3) RETURNING id, cidr::text AS cidr, label', [b.cidr, b.label, req.admin.id])
    .catch(e => {
      if (e.code === '22P02') throw badRequest('Enter a network like 203.0.113.0/24 or 203.0.113.7/32.', { cidr: 'Enter a network like 203.0.113.0/24.' });
      if (e.code === '23505') throw conflict('That network is already on the list.');
      throw e;
    });
  await audit(req, 'super.vpn_add', 'vpn_network', String(row.id), b);
  await securityEvent(req, 'vpn_network_added', { adminId: req.admin.id, meta: b });
  res.status(201).json(row);
});
r.delete('/vpn-networks/:id', async (req, res) => {
  const id = Number(req.params.id) || 0;
  // Refuse a change that would lock out the person making it.
  const still = await A.one('SELECT 1 FROM vpn_networks WHERE id<>$1 AND $2::inet <<= cidr', [id, clientIp(req)]);
  if (!still) throw conflict('Removing this network would lock you out. Add your new network first.');
  const row = await A.one('DELETE FROM vpn_networks WHERE id=$1 RETURNING cidr::text AS cidr', [id]);
  if (!row) throw notFound();
  await audit(req, 'super.vpn_remove', 'vpn_network', String(id), row);
  await securityEvent(req, 'vpn_network_removed', { adminId: req.admin.id, meta: row });
  res.json({ ok: true });
});

// ----- Subscriptions (Employer project) -----
r.get('/subscriptions', async (req, res) => {
  const rows = await em.many(
    `SELECT s.*, u.email, coalesce(ep.org_name, u.first_name || ' ' || u.last_name) AS employer_name FROM subscriptions s
       JOIN users u ON u.id=s.employer_id LEFT JOIN employer_profiles ep ON ep.user_id=u.id
      WHERE ($1::uuid IS NULL OR s.employer_id=$1) ORDER BY s.created_at DESC LIMIT 200`, [UUID.test(req.query.employerId || '') ? req.query.employerId : null]);
  res.json({ results: rows });
});
r.post('/subscriptions', async (req, res) => {
  const b = parse(z.object({ employerId: z.uuid(), plan: z.enum(['free', 'paid']), months: z.number().int().min(1).max(36).nullable().default(1), note: zText(300).optional() }), req.body);
  const emp = await em.one('SELECT id FROM users WHERE id=$1', [b.employerId]);
  if (!emp) throw notFound('Employer not found.');
  await em.tx(async c => {
    // End any current subscription, then start the new one.
    await c.query('UPDATE subscriptions SET ends_at=now() WHERE employer_id=$1 AND (ends_at IS NULL OR ends_at > now())', [emp.id]);
    await c.query('INSERT INTO subscriptions (employer_id, plan, ends_at, granted_by, note) VALUES ($1,$2, CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(months => $3) END, $4, $5)',
      [emp.id, b.plan, b.months, req.admin.id, b.note || null]);
  });
  await audit(req, 'super.subscription_set', 'account', emp.id, b);
  await notifySafe('employer', emp.id, { tpl: b.plan === 'paid' ? 'subscription.paid' : 'subscription.free', link: '/dashboard#subscription' });
  res.status(201).json({ ok: true });
});

// ----- Analytics (all projects; development sample data excluded) -----
r.get('/analytics', async (_req, res) => {
  const signupsSql = "SELECT date_trunc('day', created_at)::date AS day, count(*)::int AS n FROM users WHERE created_at > now() - interval '30 days' AND NOT is_sample GROUP BY 1 ORDER BY 1";
  const [accounts, jobs, apps, cgSignups, emSignups, totals, risk] = await Promise.all([
    A.many("SELECT role, status, count(*)::int AS n FROM accounts WHERE state='active' AND NOT is_sample GROUP BY role, status ORDER BY role"),
    em.many('SELECT status, count(*)::int AS n FROM jobs WHERE NOT is_sample GROUP BY status'),
    em.many('SELECT a.status, count(*)::int AS n FROM applications a JOIN jobs j ON j.id=a.job_id WHERE NOT j.is_sample GROUP BY a.status'),
    js.many(signupsSql), em.many(signupsSql),
    em.one(`SELECT (SELECT count(*) FROM messages WHERE created_at > now() - interval '30 days')::int AS messages_30d,
                   (SELECT count(*) FROM invitations WHERE created_at > now() - interval '30 days')::int AS invitations_30d,
                   (SELECT count(*) FROM interviews WHERE created_at > now() - interval '30 days')::int AS interviews_30d,
                   (SELECT count(*) FROM applications WHERE created_at > now() - interval '30 days')::int AS applications_30d,
                   (SELECT count(*) FROM subscriptions WHERE plan='paid' AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now()))::int AS paid_employers`),
    A.one(`SELECT (SELECT count(*) FROM fraud_alerts WHERE status IN ('open','acknowledged'))::int AS open_alerts,
                  (SELECT count(*) FROM accounts WHERE risk_score >= 70 AND state='active')::int AS high_risk,
                  -- New reports nobody has looked at yet (the Open tab). A report marked Reviewing has been seen.
                  (SELECT count(*) FROM reports WHERE status='open')::int AS open_reports`),
  ]);
  res.json({
    users: accounts, jobs, applications: apps, totals: { ...totals, ...risk },
    signups: [...cgSignups.map(x => ({ ...x, role: 'caregiver' })), ...emSignups.map(x => ({ ...x, role: 'employer' }))].sort((a, b) => new Date(a.day) - new Date(b.day)),
    note: 'Development sample data is excluded.',
  });
});

export default r;

/** For the site (employers posting a job): the active job ad templates, without admin details. */
export async function jobAdTemplatesForEmployers(req, res) {
  if (req.user?.role !== 'employer') throw forbidden('Only employers can use job ad templates.');
  const list = ((await getSetting('job_ad_templates'))?.templates || []).filter(t => t.active !== false);
  res.json({ results: list.map(({ active, updatedAt, ...t }) => t) });
}
