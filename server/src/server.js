import { createApp, createAdminApp } from './app.js';
import { config, assertConfig, PROJECTS } from './config.js';
import { db, pingAll, closeAll } from './db.js';
import { startScheduler } from './maintenance.js';

try { assertConfig(); } catch (e) { console.error(e.message); process.exit(1); }

// All four Supabase projects must be reachable and migrated before the server starts.
const ping = await pingAll();
const down = PROJECTS.filter(p => ping[p] !== true);
if (down.length) {
  for (const p of down) console.error(`Can't reach the ${p} project: ${ping[p]}`);
  console.error('Check the <PROJECT>_DB_URL values in server/.env (see README: "Connecting the Supabase projects").');
  process.exit(1);
}
const TABLE_OF = { jobseeker: 'caregiver_profiles', employer: 'jobs', website: 'settings', admin: 'accounts' };
for (const p of PROJECTS) {
  const { t } = await db[p].one('SELECT to_regclass($1) AS t', [`public.${TABLE_OF[p]}`]);
  if (!t) { console.error(`The ${p} project has no tables yet. Run: npm run migrate`); process.exit(1); }
}
const { n } = await db.website.one('SELECT count(*)::int AS n FROM zip_codes');
if (!n) console.warn('Warning: no ZIP codes loaded, so location search will not work. Run: npm run zips');
const { a } = await db.admin.one('SELECT count(*)::int AS a FROM vpn_networks');
if (!a) console.warn('Warning: no approved admin networks yet. Run: npm run create-super-admin');

// SERVE=all runs both apps (local use). SERVE=site or SERVE=admin runs one app on PORT, for hosts with one port per service.
const servers = [];
if (config.serve !== 'admin') {
  servers.push(createApp().listen(config.port, () => {
    console.log(`Care Job Board:  ${config.serve === 'all' ? `http://localhost:${config.port}` : `port ${config.port}, public address ${config.appUrl}`}  (API docs: /api-docs)`);
    if (config.mail.driver === 'log' || config.sms.driver === 'log') console.log('Email/SMS are in log mode: codes are printed here and saved to server/logs/outbox.log');
  }));
}
if (config.serve !== 'site') {
  const port = config.serve === 'admin' ? config.port : config.adminPort;
  servers.push(createAdminApp().listen(port, () => {
    console.log(`Admin app:       ${config.serve === 'all' ? `http://localhost:${port}` : `port ${port}, public address ${config.adminAppUrl}`}  (approved networks only)`);
  }));
}
// Background jobs (outbox delivery, reconciliation, expiry, retention) run once: in the process that serves the site.
const timer = config.serve !== 'admin' ? startScheduler() : null;

const shutdown = () => {
  if (timer) clearInterval(timer);
  Promise.all(servers.map(s => new Promise(r => s.close(r)))).then(closeAll).then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
