import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT_DIR = path.resolve(SERVER_DIR, '..');
export const SITE_DIR = path.join(ROOT_DIR, 'site');
export const ADMIN_APP_DIR = path.join(ROOT_DIR, 'admin-app');
// ENV_FILE picks another settings file, e.g. ENV_FILE=.env.production to run migrations or create-super-admin
// against the live Supabase projects without touching the local .env. Variables already set (e.g. on Render) win.
dotenv.config({ path: path.resolve(SERVER_DIR, process.env.ENV_FILE || '.env'), quiet: true });

const env = process.env.NODE_ENV || 'development';
const isTest = env === 'test';
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const e = name => process.env[name] || undefined;

/** The four Supabase projects. Each has its own credentials; nothing is shared between them. */
export const PROJECTS = ['jobseeker', 'employer', 'website', 'admin'];
const project = key => {
  const K = key.toUpperCase();
  return {
    // Runtime connection: the restricted cjb_backend role (or postgres in local development).
    dbUrl: isTest ? e(`${K}_DB_URL_TEST`) : e(`${K}_DB_URL`),
    // Owner connection, used only by `npm run migrate` and setup scripts. Falls back to dbUrl.
    migrationUrl: isTest ? e(`${K}_DB_URL_TEST`) : (e(`${K}_MIGRATION_DB_URL`) || e(`${K}_DB_URL`)),
    // Supabase API, used only for Storage (server-side, never sent to the browser).
    supabaseUrl: e(`${K}_SUPABASE_URL`),
    serviceRoleKey: e(`${K}_SERVICE_ROLE_KEY`),
  };
};

// Set by Vercel in its build and function environments. Serverless: no listen(), no local disk, no timers.
const onVercel = !!process.env.VERCEL;

export const config = {
  env,
  onVercel,
  isProd: env === 'production',
  isTest,
  port: num(process.env.PORT, 8000),
  adminPort: num(process.env.ADMIN_PORT, 8100),
  appUrl: process.env.APP_URL || 'http://localhost:8000',
  adminAppUrl: process.env.ADMIN_APP_URL || 'http://localhost:8100',
  // The company page's own address ("About our company"). Its other page links go to the main site.
  companyHost: (process.env.COMPANY_HOST || 'com.skiledjob.com').toLowerCase(),
  trustProxy: num(process.env.TRUST_PROXY, 0),
  // Which app this process runs. "all" (default) runs both, on PORT and ADMIN_PORT.
  // On hosts that give each service one port (Render, Railway, Fly), run two services: SERVE=site and SERVE=admin,
  // each listening on PORT. Background jobs run only in the process that serves the site.
  serve: ['site', 'admin', 'all'].includes(process.env.SERVE) ? process.env.SERVE : 'all',
  projects: Object.fromEntries(PROJECTS.map(p => [p, project(p)])),
  db: {
    // off | require (encrypted) | verify (encrypted + certificate checked against DB_SSL_CA_FILE)
    ssl: process.env.DB_SSL || '',
    caFile: process.env.DB_SSL_CA_FILE ? path.resolve(SERVER_DIR, process.env.DB_SSL_CA_FILE) : null,
    poolMax: num(process.env.DB_POOL_MAX, 5),
  },
  mfaKey: process.env.MFA_ENCRYPTION_KEY || '',
  sessionTtlHours: num(process.env.SESSION_TTL_HOURS, 336),
  adminSessionTtlHours: num(process.env.ADMIN_SESSION_TTL_HOURS, 8),
  mail: { driver: process.env.MAIL_DRIVER || 'log', smtpUrl: process.env.SMTP_URL, from: process.env.MAIL_FROM || 'SkiledJob <no-reply@example.com>' },
  sms: {
    driver: process.env.SMS_DRIVER || 'log',
    twilioSid: process.env.TWILIO_ACCOUNT_SID,
    twilioToken: process.env.TWILIO_AUTH_TOKEN,
    twilioVerifySid: process.env.TWILIO_VERIFY_SERVICE_SID,
  },
  storage: {
    driver: process.env.STORAGE_DRIVER || 'local', // local | supabase
    dir: path.resolve(SERVER_DIR, process.env.STORAGE_DIR || './storage'),
    bucket: process.env.STORAGE_BUCKET || 'private-files',
  },
  ipintel: {
    driver: isTest ? 'none' : (process.env.IPINTEL_DRIVER || 'none'), // none | ipapi_is | ipinfo | proxycheck
    apiKey: process.env.IPINTEL_API_KEY || '',
  },
  // Vercel rejects request bodies over 4.5 MB, so uploads default to 4 MB there.
  uploadMaxBytes: num(process.env.UPLOAD_MAX_MB, onVercel ? 4 : 8) * 1024 * 1024,
  cronSecret: process.env.CRON_SECRET || '',
  // Admin -> Job collection -> "Start collection now": asks GitHub to start the collector workflow (GitHub Actions).
  // A fine-grained token limited to this repository with "Actions: Read and write". Server-side only.
  // Lead Discovery (separate app): Super Admins see its overview numbers in the admin. Empty = not connected.
  leadDiscovery: {
    url: (process.env.LEAD_DISCOVERY_URL || '').trim().replace(/\/+$/, ''),
    apiKey: (process.env.LEAD_DISCOVERY_API_KEY || '').trim(),
    // The address an administrator's browser opens ("Market"), e.g. https://market.skiledjob.com or http://localhost:8080.
    // Empty: the "Open Market" button is not shown.
    appUrl: (process.env.LEAD_DISCOVERY_APP_URL || '').trim().replace(/\/+$/, ''),
  },
  collectorDispatch: {
    token: process.env.GITHUB_DISPATCH_TOKEN || '',
    repo: process.env.GITHUB_REPO || 'mesamuel9192-lgtm/mesamuel',
    workflow: process.env.GITHUB_COLLECTOR_WORKFLOW || 'collector.yml',
    ref: process.env.GITHUB_REF_NAME_FOR_DISPATCH || 'main',
  },
  testMode: process.env.TEST_MODE === '1',
  // SIGNUP_PHONE_CODE=later: no SMS service yet. Sign-up and "verified" need the email code only; the phone number
  // is kept and checked once SMS is set up (then remove this setting).
  phoneCodes: process.env.SIGNUP_PHONE_CODE !== 'later',
  // Google Maps JavaScript API browser key. It is sent to browsers (that is how Google Maps works), so it must be
  // restricted in Google Cloud to this site's address (HTTP referrers) and to the Maps JavaScript API only.
  // Empty: maps use OpenStreetMap instead.
  googleMapsKey: (process.env.GOOGLE_MAPS_API_KEY || '').trim(),
  // "Sign in with Google" (OAuth client of type Web application). Off while either is empty.
  google: { clientId: (process.env.GOOGLE_CLIENT_ID || '').trim(), clientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim() },
};

export function assertConfig() {
  const missing = PROJECTS.filter(p => !config.projects[p].dbUrl).map(p => `${p.toUpperCase()}_DB_URL${config.isTest ? '_TEST' : ''}`);
  if (missing.length) throw new Error(`Missing database settings: ${missing.join(', ')}. Copy server/.env.example to server/.env and fill them in.`);
  if (!config.isProd) return;
  const problems = [];
  // TEST_MODE=1: a production deployment for trying the site before email, SMS and file storage are set up.
  // Codes are written to the server log (Vercel → Logs) instead of being sent, and uploads fail until storage is
  // configured. Everything else (secure cookies, HTTPS, proxy, database and key checks) stays as in production.
  if (config.testMode) console.warn('[startup] TEST_MODE is on: verification codes go to the server log, not to people. Turn it off before real users sign up.');
  if (Buffer.from(config.mfaKey, 'base64').length !== 32) problems.push('MFA_ENCRYPTION_KEY must be 32 bytes, base64');
  if (config.mail.driver !== 'smtp' && !(config.testMode && config.mail.driver === 'log')) problems.push('MAIL_DRIVER must be smtp in production');
  if (config.sms.driver !== 'twilio' && !(config.sms.driver === 'log' && (config.testMode || !config.phoneCodes))) problems.push('SMS_DRIVER must be twilio in production (or set SIGNUP_PHONE_CODE=later)');
  if (!config.appUrl.startsWith('https://')) problems.push('APP_URL must use https in production');
  if (config.serve !== 'site' && !config.adminAppUrl.startsWith('https://')) problems.push('ADMIN_APP_URL must use https in production');
  if (config.serve !== 'all' && !config.trustProxy) problems.push('TRUST_PROXY must be set behind a hosting proxy, or every visitor looks like the proxy');
  if (config.db.ssl === 'off') problems.push('DB_SSL must not be off in production');
  if (config.storage.driver === 'local' && !process.env.STORAGE_DIR) problems.push('Set STORAGE_DRIVER=supabase, or STORAGE_DIR to a private disk path');
  if (config.storage.driver === 'supabase' && !config.testMode) {
    for (const p of ['jobseeker', 'employer']) {
      if (!config.projects[p].supabaseUrl || !config.projects[p].serviceRoleKey) problems.push(`${p.toUpperCase()}_SUPABASE_URL and ${p.toUpperCase()}_SERVICE_ROLE_KEY are needed for Supabase Storage`);
    }
  }
  if (config.onVercel) {
    if (config.serve === 'all') problems.push('SERVE must be site (public site project) or admin (admin project) on Vercel');
    if (config.storage.driver !== 'supabase') problems.push('STORAGE_DRIVER must be supabase on Vercel: its disk is not kept between requests');
    if (config.uploadMaxBytes > 4 * 1024 * 1024) problems.push('UPLOAD_MAX_MB must be 4 or less on Vercel (it rejects request bodies over 4.5 MB)');
    if (config.serve === 'site' && config.cronSecret.length < 16) problems.push('CRON_SECRET must be set (16+ characters) so only Vercel Cron can run background jobs');
  }
  if (problems.length) throw new Error('Unsafe production configuration:\n - ' + problems.join('\n - '));
}
