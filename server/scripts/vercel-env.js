// Writes the settings for the two Vercel projects, ready to paste into Vercel (Settings → Environment Variables):
//   server/.env.vercel-site   (public site project)
//   server/.env.vercel-admin  (admin project)
// Reads server/.env.production. Both output files are ignored by git and hold secrets: never commit or share them.
//
// The runtime database URLs use the restricted cjb_backend role through Supabase's transaction pooler (port 6543),
// which suits serverless functions. They are built from each <PROJECT>_MIGRATION_DB_URL and
// <PROJECT>_BACKEND_PASSWORD unless <PROJECT>_DB_URL is already filled in.
// The owner (migration) URLs and backend passwords are never copied to Vercel.
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { SERVER_DIR } from '../src/config.js';

const src = path.join(SERVER_DIR, '.env.production');
if (!fs.existsSync(src)) { console.error('server/.env.production not found (see docs/DEPLOY-VERCEL.md).'); process.exit(1); }
const env = dotenv.parse(fs.readFileSync(src));
const problems = [];

function runtimeUrl(P) {
  if (env[`${P}_DB_URL`]) return env[`${P}_DB_URL`];
  const owner = env[`${P}_MIGRATION_DB_URL`], pw = env[`${P}_BACKEND_PASSWORD`];
  if (!owner) problems.push(`${P}_MIGRATION_DB_URL`);
  if (!pw) problems.push(`${P}_BACKEND_PASSWORD`);
  if (!owner || !pw) return '';
  let u;
  try { u = new URL(owner); } catch { problems.push(`${P}_MIGRATION_DB_URL is not a valid URL`); return ''; }
  const ref = decodeURIComponent(u.username).split('.')[1];
  if (!ref || !u.hostname.endsWith('.pooler.supabase.com')) {
    problems.push(`${P}_MIGRATION_DB_URL should be the Supabase pooler string (user postgres.<ref>, host ...pooler.supabase.com)`);
    return '';
  }
  u.username = encodeURIComponent(`cjb_backend.${ref}`);
  u.password = encodeURIComponent(pw);
  u.port = '6543';
  return u.toString();
}

const PROJECTS = ['JOBSEEKER', 'EMPLOYER', 'WEBSITE', 'ADMIN'];
const urls = Object.fromEntries(PROJECTS.map(P => [P, runtimeUrl(P)]));
const need = ['APP_URL', 'ADMIN_APP_URL', 'MFA_ENCRYPTION_KEY', 'SMTP_URL', 'MAIL_FROM', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN',
  'TWILIO_VERIFY_SERVICE_SID', 'JOBSEEKER_SUPABASE_URL', 'JOBSEEKER_SERVICE_ROLE_KEY', 'EMPLOYER_SUPABASE_URL', 'EMPLOYER_SERVICE_ROLE_KEY', 'CRON_SECRET'];
for (const k of need) if (!env[k]) problems.push(k);

const shared = {
  NODE_ENV: 'production',
  NODEJS_HELPERS: '0',
  TRUST_PROXY: env.TRUST_PROXY || '1',
  APP_URL: env.APP_URL,
  ADMIN_APP_URL: env.ADMIN_APP_URL,
  ...Object.fromEntries(PROJECTS.map(P => [`${P}_DB_URL`, urls[P]])),
  DB_SSL: env.DB_SSL || 'require',
  ...(env.DB_SSL_CA_FILE ? { DB_SSL_CA_FILE: env.DB_SSL_CA_FILE } : {}),
  DB_POOL_MAX: '2',
  JOBSEEKER_SUPABASE_URL: env.JOBSEEKER_SUPABASE_URL,
  JOBSEEKER_SERVICE_ROLE_KEY: env.JOBSEEKER_SERVICE_ROLE_KEY,
  EMPLOYER_SUPABASE_URL: env.EMPLOYER_SUPABASE_URL,
  EMPLOYER_SERVICE_ROLE_KEY: env.EMPLOYER_SERVICE_ROLE_KEY,
  STORAGE_DRIVER: 'supabase',
  STORAGE_BUCKET: env.STORAGE_BUCKET || 'private-files',
  UPLOAD_MAX_MB: '4',
  MFA_ENCRYPTION_KEY: env.MFA_ENCRYPTION_KEY,
  SESSION_TTL_HOURS: env.SESSION_TTL_HOURS || '336',
  ADMIN_SESSION_TTL_HOURS: env.ADMIN_SESSION_TTL_HOURS || '8',
  MAIL_DRIVER: 'smtp',
  SMTP_URL: env.SMTP_URL,
  MAIL_FROM: env.MAIL_FROM,
  SMS_DRIVER: 'twilio',
  TWILIO_ACCOUNT_SID: env.TWILIO_ACCOUNT_SID,
  TWILIO_AUTH_TOKEN: env.TWILIO_AUTH_TOKEN,
  TWILIO_VERIFY_SERVICE_SID: env.TWILIO_VERIFY_SERVICE_SID,
  IPINTEL_DRIVER: env.IPINTEL_DRIVER || 'none',
  ...(env.IPINTEL_API_KEY ? { IPINTEL_API_KEY: env.IPINTEL_API_KEY } : {}),
};

const write = (file, vars) => {
  const body = Object.entries(vars).map(([k, v]) => `${k}=${/[\s#"'<>]/.test(v ?? '') ? JSON.stringify(v) : (v ?? '')}`).join('\n') + '\n';
  fs.writeFileSync(path.join(SERVER_DIR, file), body, { mode: 0o600 });
  console.log(`wrote server/${file} (${Object.keys(vars).length} settings)`);
};
write('.env.vercel-site', { SERVE: 'site', ...shared, CRON_SECRET: env.CRON_SECRET, ...(env.GOOGLE_MAPS_API_KEY ? { GOOGLE_MAPS_API_KEY: env.GOOGLE_MAPS_API_KEY } : {}),
  ...(env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY ? { ADZUNA_APP_ID: env.ADZUNA_APP_ID, ADZUNA_APP_KEY: env.ADZUNA_APP_KEY } : {}),
  ...(env.JOOBLE_API_KEY ? { JOOBLE_API_KEY: env.JOOBLE_API_KEY } : {}) });
write('.env.vercel-admin', { SERVE: 'admin', ...shared });

if (problems.length) {
  console.warn('\nStill empty or wrong in server/.env.production (the live site will not start until these are set):\n - ' + [...new Set(problems)].join('\n - '));
  process.exitCode = 1;
}
