/**
 * Vercel entry point. vercel.json sends every request here; the Express apps from server/ do the rest.
 *
 * Deploy the repository as TWO Vercel projects, each with its own domain:
 *   - public site:  SERVE=site   (pages, member API, background jobs via Vercel Cron)
 *   - admin app:    SERVE=admin  (admin pages and API, approved networks only)
 * See docs/DEPLOY-VERCEL.md. For local development keep using `npm start` in server/.
 *
 * Nothing is imported at the top level: the app is loaded on the first request, inside try/catch, so a missing
 * setting or a failed import shows a plain 503 page and a "[startup]" line in the Vercel logs instead of
 * crashing the function (FUNCTION_INVOCATION_FAILED).
 */
import crypto from 'node:crypto';

let ready; // Promise of the request handler, created on the first request

function load() {
  ready ??= (async () => {
    try {
      const { config, assertConfig } = await import('../server/src/config.js');
      assertConfig();
      const { createApp, createAdminApp } = await import('../server/src/app.js');
      const { runMaintenance } = await import('../server/src/maintenance.js');
      const { runAlerts } = await import('../server/src/services/alerts.js');
      const { warmHome } = await import('../server/src/routes/home.js');
      const { runCareFeed } = await import('../server/src/services/careFeed.js');
      const app = config.serve === 'admin' ? createAdminApp() : createApp();
      // Care jobs feed: once a day (CareJobs.Now rebuilds the file each morning, US time). Stops before the 300 s limit.
      const careFeed = () => runCareFeed({ trigger: 'schedule', deadlineMs: 270_000 });
      // Every 10 minutes, with the alerts: the home page figures are refreshed too, so no visitor waits for them.
      const alerts = async () => (await Promise.all([runAlerts(), warmHome().catch(e => console.error('[cron] home figures', e.message))]))[0];
      const jobs = { '/api/cron/maintenance': runMaintenance, '/api/cron/alerts': alerts, '/api/cron/carejobs': careFeed };
      return (req, res) => { const job = jobs[req.url.split('?')[0]]; return job ? cron(req, res, config, job) : app(req, res); };
    } catch (e) {
      console.error(`[startup] ${e?.stack || e}`);
      return notConfigured;
    }
  })();
  return ready;
}

function notConfigured(_req, res) {
  res.statusCode = 503;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end('This site is not configured yet. The owner can find the reason in the Vercel project logs (search for "[startup]").');
}

/** Background jobs, called with CRON_SECRET: maintenance and the care jobs feed (daily, Vercel Cron) and alerts / reminders (every 10 minutes, GitHub Actions). */
async function cron(req, res, config, runJob) {
  const name = req.url.split('?')[0].replace('/api/cron/', '');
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
  try {
    const result = await runJob();
    console.log(`[cron] ${name}`, JSON.stringify(result));
    send(200, { ok: true, result });
  } catch (e) {
    console.error(`[cron] ${name} failed`, e);
    send(500, { error: `${name} failed.` });
  }
}

export default async function handler(req, res) {
  try {
    (await load())(req, res);
  } catch (e) {
    console.error(`[request] ${e?.stack || e}`);
    if (!res.headersSent) notConfigured(req, res);
  }
}
