import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import YAML from 'yaml';
import swaggerUi from 'swagger-ui-express';
import { config, SITE_DIR, SERVER_DIR, ADMIN_APP_DIR } from './config.js';
import { pingAll } from './db.js';
import { HttpError } from './lib/http.js';
import { loadUser, loadAdmin, csrf, requireApprovedNetwork } from './middleware/auth.js';
import { apiLimiter } from './middleware/limits.js';
import authRoutes from './routes/auth.js';
import paymentRoutes, { stripeWebhook } from './routes/payments.js';
import caregiverRoutes from './routes/caregivers.js';
import referralRoutes from './routes/referrals.js';
import employerRoutes from './routes/employers.js';
import jobRoutes from './routes/jobs.js';
import applicationRoutes from './routes/applications.js';
import socialRoutes from './routes/social.js';
import fileRoutes from './routes/files.js';
import adminRoutes from './routes/admin.js';
import geoRoutes from './routes/geo.js';
import dishwashingRoutes from './routes/dishwashing.js';
import trackRoutes from './routes/track.js';
import alertRoutes from './routes/alerts.js';
import analyticsRoutes from './routes/analytics.js';
import homeRoutes, { warmHome } from './routes/home.js';
import { background } from './lib/background.js';
import feedbackRoutes from './routes/feedback.js';
import companyRoutes from './routes/company.js';
import { robots, sitemap, searchRules } from './routes/seo.js';
import localJobRoutes from './routes/localJobs.js';
import ingestRoutes from './routes/ingest.js';
import calendarFeedRoutes from './routes/calendarFeed.js';
import { jobAdTemplatesForEmployers } from './routes/admin.js';
import { compressedStatic } from './lib/compressStatic.js';
import { siteGate, humanPass } from './services/siteGate.js';
import { cloudflareClientIp } from './lib/cloudflare.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  // Behind Cloudflare's proxy: the visitor's real address (only for requests that really come from Cloudflare).
  // The Admin app below does not use this: admin's hostname stays direct, not through Cloudflare.
  app.use(cloudflareClientIp);

  app.use(securityHeaders());
  app.use(searchRules);
  // Liveness for the hosting provider: the process is up. Database status is at /api/health.
  app.get('/healthz', (_req, res) => res.set('Cache-Control', 'no-store').type('text/plain').send('ok'));

  // ---------- Upload API for an admin's browser extension (key only: no cookies, so before the session/CSRF checks) ----------
  app.use('/api/ingest', ingestRoutes, errorHandler);
  // ---------- Stripe webhook (signed by Stripe over the raw body: before the JSON parser and session/CSRF checks) ----------
  app.post('/api/payments/stripe/webhook', stripeWebhook, errorHandler);
  // ---------- /favicon.ico: browsers ask for it while Cloudflare's check page is open. It starts the server and gets
  // the home page figures ready, so they are waiting when the visitor has passed the check. ----------
  app.get('/favicon.ico', (_req, res) => {
    background(warmHome(), 'warm home');
    res.set('Cache-Control', 'public, max-age=0' + (config.onVercel ? ', s-maxage=60' : '')).sendFile(path.join(SITE_DIR, 'favicon-32.png'), { cacheControl: false });
  });

  // ---------- Site-wide human check: the pass a visitor gets after Cloudflare confirms them (before the session/CSRF
  // checks, because a signed-in visitor whose pass ran out has no CSRF token on the check page) ----------
  app.post('/api/human-pass', humanPass, errorHandler);

  // ---------- API ----------
  const api = express.Router();
  api.use(apiLimiter);
  api.use(express.json({ limit: '200kb' }));
  api.use(cookieParser());
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  // The admin API is not served here at all: it runs only on the admin server (createAdminApp).
  api.use(loadUser, csrf);
  api.get('/health', health);
  api.use(geoRoutes);
  api.use('/auth', authRoutes);
  api.use('/files', fileRoutes);
  api.use(caregiverRoutes);
  api.use(referralRoutes);
  api.use(employerRoutes);
  api.use(jobRoutes);
  api.use(dishwashingRoutes);
  api.use(trackRoutes);
  api.use(applicationRoutes);
  api.use(socialRoutes);
  api.use(alertRoutes);
  api.use(analyticsRoutes);
  api.use(homeRoutes);
  api.use(feedbackRoutes);
  api.use(paymentRoutes);
  api.use(companyRoutes);
  api.use(calendarFeedRoutes);
  api.get('/job-ad-templates', jobAdTemplatesForEmployers);
  api.use((_req, _res, next) => next(new HttpError(404, 'Not found.')));
  api.use(errorHandler);
  app.use('/api', api);

  // ---------- API documentation ----------
  const spec = YAML.parse(fs.readFileSync(path.join(SERVER_DIR, 'openapi.yaml'), 'utf8'));
  app.get('/api-docs/openapi.json', (_req, res) => res.json(spec));
  app.use('/api-docs', (_req, res, next) => {
    // Swagger UI needs inline styles and scripts, only on this page.
    res.set('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:");
    next();
  }, swaggerUi.serve, swaggerUi.setup(spec, { customSiteTitle: 'SkiledJob API' }));

  // ---------- Frontend ----------
  // "Check every visitor" (Admin, human check): while on, no page opens without a pass (services/siteGate.js).
  app.use(siteGate);
  // The company site (com.skiledjob.com) is its own site with four pages: /, /about, /careers, /contact. Photos, styles
  // and scripts load from the same address; any other page address there moves to the same page on the job board.
  // On a developer's computer the company site is at /company/ (same pages); on the live job board /company... moves
  // to the company site's address. The page files (company*.html) are never served under their own names.
  // Vercel gives every file the same old date (2018), so a browser asking "changed since then?" was always told no and
  // kept showing the page from before an update. Pages carry the time this deployment started instead.
  const started = new Date().toUTCString();
  const pageDate = res => (config.onVercel ? res.set('Last-Modified', started) : res);
  const COMPANY_PAGES = { '': 'company.html', about: 'company-about.html', careers: 'company-careers.html', contact: 'company-contact.html' };
  const sendCompany = (res, page) => pageDate(res).set('Cache-Control', 'public, max-age=0, must-revalidate' + (config.onVercel ? ', s-maxage=86400, stale-while-revalidate=604800' : '')).sendFile(path.join(SITE_DIR, COMPANY_PAGES[page]));
  const liveJobBoard = config.onVercel && config.isProd;
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.hostname === config.companyHost) {
      if (req.path.startsWith('/api/') || /\.(?!html$)[a-z0-9]+$/i.test(req.path)) return next();
      const page = req.path.replace(/^\/+|\/+$/g, '');
      if (page in COMPANY_PAGES) return sendCompany(res, page);
      return res.redirect(301, config.appUrl.replace(/\/$/, '') + req.originalUrl);
    }
    if (/^\/company(-[a-z]+)?(\.html)?$/i.test(req.path) && req.path !== '/company') return next(); // company-about etc.: not found here
    const m = req.path.match(/^\/company(?:\/([a-z]*))?\/?$/i);
    if (!m) return next();
    const page = (m[1] || '').toLowerCase();
    if (!(page in COMPANY_PAGES)) return next();
    if (liveJobBoard) return res.redirect(301, `https://${config.companyHost}/${page}`);
    if (req.path === '/company') return res.redirect(302, '/company/'); // relative links between the pages need the slash
    return sendCompany(res, page);
  });
  // The page files themselves are not pages of the job board.
  app.use((req, res, next) => (/^\/company(-[a-z]+)?\.html$|^\/company-[a-z]+$/i.test(req.path) ? res.status(404).sendFile(path.join(SITE_DIR, 'index.html')) : next()));
  app.get('/robots.txt', robots);
  app.get('/sitemap.xml', sitemap);
  // Public job pages by place, and jobs businesses posted here (their page frame is not a page itself).
  app.get(['/jobs-template', '/jobs-template.html'], (_req, res) => res.status(404).sendFile(path.join(SITE_DIR, 'index.html')));
  app.use(localJobRoutes);
  // The old "Find jobs" page (/jobs) was removed: its address now opens the job search.
  app.get(['/jobs', '/jobs/'], (_req, res) => res.redirect(301, '/search?type=jobs'));
  app.use('/vendor/leaflet', express.static(path.join(SERVER_DIR, 'node_modules', 'leaflet', 'dist'), { maxAge: '7d' }));
  // On Vercel, let its CDN keep public pages and photos for a day (each new deployment clears that cache).
  // Pages, styles and scripts: browsers always check for a newer version (a quick "not modified" when unchanged),
  // so an update shows at once and a new page is never paired with an old stylesheet. Photos are kept for a day.
  // On Vercel its CDN also keeps them (s-maxage); every new deployment clears that cache.
  // Also while the site runs in test mode: pages are the same for everyone, and each deployment starts a fresh cache.
  // Without it every page view started the server function (slow after a quiet spell). Browsers still check each time.
  const shared = config.onVercel ? ', s-maxage=86400, stale-while-revalidate=604800' : '';
  // A stylesheet or script asked for with a version (?v=...) never changes: every edit bumps the version in the pages.
  const VERSIONED = 'public, max-age=31536000, immutable';
  // Pages: the CDN keeps them 5 minutes (and serves the kept copy while it fetches a new one), so switching on the
  // site-wide human check applies within minutes. While that check is on, pages are per visitor: never kept by the CDN.
  const pageShared = config.onVercel ? ', s-maxage=300, stale-while-revalidate=86400' : '';
  const staticHeaders = (res, file) => (/\.html$/.test(file) ? pageDate(res) : res).set('Cache-Control', /\.(css|js)$/.test(file) && res.req?.query?.v ? VERSIONED
    : /\.html$/.test(file) ? (res.locals?.gated ? 'private, no-cache' : 'public, max-age=0, must-revalidate' + pageShared)
    : /\.(css|js)$/.test(file) ? 'public, max-age=0, must-revalidate' + shared
    : 'public, max-age=' + (config.isProd ? 86400 : 0) + shared);
  // Clean addresses: /about, /search?..., and / for the home page. An address ending in .html moves there (301).
  app.use((req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !/\.html$/i.test(req.path)) return next();
    const clean = req.path.replace(/(^|\/)index\.html$/i, '$1').replace(/\.html$/i, '') || '/';
    res.redirect(301, clean + req.originalUrl.slice(req.originalUrl.indexOf('?') === -1 ? req.originalUrl.length : req.originalUrl.indexOf('?')));
  });
  // Compressed pages, styles and scripts when running on its own (Vercel's network compresses everything already).
  if (!config.onVercel) app.use(compressedStatic(SITE_DIR, staticHeaders));
  app.use(express.static(SITE_DIR, { extensions: ['html'], setHeaders: staticHeaders }));
  app.use((_req, res) => res.status(404).sendFile(path.join(SITE_DIR, 'index.html')));
  return app;
}

/** Each Supabase project is checked separately, so a partial outage is visible. Details are not exposed. */
async function health(_req, res) {
  const r = await pingAll();
  const projects = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === true ? 'up' : 'down']));
  const ok = Object.values(projects).every(v => v === 'up');
  res.status(ok ? 200 : 503).json({ ok, projects });
}

function securityHeaders() {
  // With a Google Maps key, allow what the Maps JavaScript API loads (Google's published CSP allowlist);
  // without one, nothing from Google but the home page embed.
  const g = config.googleMapsKey
    ? { script: ['https://maps.googleapis.com', 'https://*.gstatic.com', "'unsafe-eval'", 'blob:'],
        img: ['https://*.googleapis.com', 'https://*.gstatic.com', 'https://*.google.com', 'https://*.googleusercontent.com'],
        connect: ['https://*.googleapis.com', 'https://*.google.com', 'https://*.gstatic.com', 'data:', 'blob:'] }
    : { script: [], img: [], connect: [] };
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // Cloudflare Turnstile (human check on sign-up, log in and forgot password) loads its script and a frame.
        scriptSrc: ["'self'", 'https://challenges.cloudflare.com', ...g.script],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org', 'https://*.tile.openstreetmap.org', ...g.img],
        connectSrc: ["'self'", ...g.connect],
        frameSrc: ['https://challenges.cloudflare.com', ...(config.googleMapsKey ? ['https://*.google.com'] : [])],
        ...(config.googleMapsKey ? { workerSrc: ["'self'", 'blob:'] } : {}),
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    // Send only our site's address (not the page path) to other sites. OpenStreetMap's tile servers refuse
    // browser requests that carry no Referer, which left the maps blank with 'Access blocked' tiles.
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
}

/**
 * The separate Admin frontend and the admin API, on their own port (ADMIN_PORT).
 * Every request, pages included, must come from an approved network (VPN allowlist in the Admin project).
 * In production, put this behind its own hostname and never expose it on the public site's address.
 */
export function createAdminApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(securityHeaders());
  // Liveness only, for the hosting provider's health check (which comes from outside the allowlist).
  // It says nothing about the databases or the app; /api/health stays behind the network check.
  app.get('/healthz', (_req, res) => res.set('Cache-Control', 'no-store').type('text/plain').send('ok'));
  app.use(requireApprovedNetwork);
  app.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }); next(); });

  const api = express.Router();
  api.use(apiLimiter);
  api.use(express.json({ limit: '200kb' }));
  api.use(cookieParser());
  api.use(loadAdmin, csrf);
  api.get('/health', health);
  api.use('/admin', adminRoutes);
  api.use((_req, _res, next) => next(new HttpError(404, 'Not found.')));
  api.use(errorHandler);
  app.use('/api', api);

  // Shared with the public site (one copy, so they can't drift apart): the API helper and the stylesheet.
  // Files asked for with a version (?v=...) are kept by the admin's browser (private: never by a shared cache).
  const keepVersioned = (res, file) => { if (res.req?.query?.v && /\.(css|js|svg|png)$/.test(file)) res.set('Cache-Control', 'private, max-age=31536000, immutable'); };
  app.get('/js/api.js', (req, res) => { keepVersioned(res, 'api.js'); res.sendFile(path.join(SITE_DIR, 'js', 'api.js')); });
  app.get('/styles.css', (req, res) => { keepVersioned(res, 'styles.css'); res.sendFile(path.join(SITE_DIR, 'styles.css')); });
  // The shared stylesheet's self-hosted fonts (on Vercel its network serves them).
  app.use('/fonts', express.static(path.join(SITE_DIR, 'fonts'), { maxAge: '365d', immutable: true }));
  // Map library for Admin → Location map (same copy as the public site).
  app.use('/vendor/leaflet', express.static(path.join(SERVER_DIR, 'node_modules', 'leaflet', 'dist'), { maxAge: '7d' }));
  app.use(express.static(ADMIN_APP_DIR, { extensions: ['html'], maxAge: 0, setHeaders: keepVersioned }));
  app.use((_req, res) => res.status(404).sendFile(path.join(ADMIN_APP_DIR, 'login.html')));
  app.use(errorHandler);
  return app;
}

/** Turns errors into safe JSON responses. Internal details are logged, never sent. */
export function errorHandler(err, req, res, _next) {
  let status = 500, body = { error: 'Something went wrong on our side. Please try again.' };
  if (err instanceof HttpError) { status = err.status; body = { error: err.message, ...err.extra }; }
  else if (err.type === 'entity.parse.failed') { status = 400; body = { error: 'The request was not valid JSON.' }; }
  else if (err.type === 'entity.too.large') { status = 413; body = { error: 'That request is too large.' }; }
  else if (err.code === 'LIMIT_FILE_SIZE') { status = 400; body = { error: `Files must be under ${Math.round(config.uploadMaxBytes / 1048576)} MB.` }; }
  else if (err.code === 'LIMIT_UNEXPECTED_FILE') { status = 400; body = { error: 'Upload one file in the "file" field.' }; }
  else if (err.code === '22P02') { status = 404; body = { error: 'Not found.' }; } // malformed id in a URL
  else if (err.code === '23505') { status = 409; body = { error: 'That already exists.' }; }
  if (status >= 500 && !config.isTest) console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`, err);
  if (status >= 500 && config.isTest && process.env.DEBUG_ERRORS) console.error(err);
  res.status(status).json(body);
}
