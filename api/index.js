/**
 * Vercel entry point. vercel.json sends every request here; the Express apps from server/ do the rest.
 *
 * Deploy the repository as TWO Vercel projects, each with its own domain:
 *   - public site:  SERVE=site   (pages, member API, background jobs via Vercel Cron)
 *   - admin app:    SERVE=admin  (admin pages and API, approved networks only)
 * See docs/DEPLOY-VERCEL.md. For local development keep using `npm start` in server/.
 */
import crypto from 'node:crypto';
import { config, assertConfig } from '../server/src/config.js';

let handler;
try {
  assertConfig();
  const { createApp, createAdminApp } = await import('../server/src/app.js');
  const app = config.serve === 'admin' ? createAdminApp() : createApp();
  const { runMaintenance } = await import('../server/src/maintenance.js');
  handler = (req, res) => (req.url.split('?')[0] === '/api/cron/maintenance' ? cron(req, res, runMaintenance) : app(req, res));
} catch (e) {
  // Don't crash the function: log why (Vercel → Logs) and answer with a plain 503.
  console.error(`[startup] ${e.message}`);
  handler = (_req, res) => {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end('This site is not configured yet. The owner can find the reason in the Vercel project logs.');
  };
}

/** Background jobs (outbox delivery, reconciliation, expiry, retention), called by Vercel Cron with CRON_SECRET. */
async function cron(req, res, runMaintenance) {
  const send = (status, body) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(body));
  };
  if (config.serve === 'admin') return send(404, { error: 'Not found.' }); // jobs run once: in the site project
  const digest = s => crypto.createHash('sha256').update(String(s)).digest();
  const ok = config.cronSecret && crypto.timingSafeEqual(digest(req.headers.authorization || ''), digest(`Bearer ${config.cronSecret}`));
  if (!ok) return send(401, { error: 'Not authorized.' });
  const result = await runMaintenance();
  console.log('[cron] maintenance', JSON.stringify(result));
  send(200, { ok: true, result });
}

export default (req, res) => handler(req, res);
