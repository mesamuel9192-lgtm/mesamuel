// "Check every visitor" (site-wide Cloudflare Turnstile). Off until a Super Admin switches it on in Admin, next to the
// human check keys. When on, a visitor must pass the check once before any page of the job board opens:
//   - a page request without a valid pass gets a small check page (403, never cached) at the same address;
//   - passing posts the Turnstile token to /api/human-pass; Cloudflare confirms it (siteverify) and the server sets
//     a signed, HttpOnly cookie for PASS_HOURS, tied to this browser; the page then reloads and opens.
// Only pages are covered. The API (browser extension, job collector, cron, Admin), photos, styles and scripts are
// not, so nothing that talks to the server in the background breaks. The company site is not covered either.
// While it is on, pages are per visitor, so they are not kept in the shared CDN cache.
import crypto from 'node:crypto';
import express from 'express';
import { config } from '../config.js';
import { getHumanCheck, humanTokenOk } from './humanCheck.js';
import { HttpError, badRequest, forbidden } from '../lib/http.js';
import { authLimiter } from '../middleware/limits.js';

export const PASS_COOKIE = 'sj_human';
export const PASS_HOURS = 12;

const KEY = crypto.createHash('sha256').update('skiledjob-site-gate|' + (config.mfaKey || 'development-only-key')).digest();
const browser = req => crypto.createHash('sha256').update(String(req.get('user-agent') || '')).digest('base64url').slice(0, 16);
const mac = (exp, req) => crypto.createHmac('sha256', KEY).update(`${exp}|${browser(req)}`).digest('base64url');

/** A pass for this browser, valid for PASS_HOURS. */
export function makePass(req, now = Date.now()) {
  const exp = Math.floor(now / 1000) + PASS_HOURS * 3600;
  return `${exp}.${mac(exp, req)}`;
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

export function hasPass(req) {
  const m = readCookie(req, PASS_COOKIE).match(/^(\d{9,11})\.([A-Za-z0-9_-]{43})$/);
  if (!m || Number(m[1]) < Date.now() / 1000) return false;
  const want = Buffer.from(mac(m[1], req)), got = Buffer.from(m[2]);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** Whether the site-wide check is on right now (switched on and the keys are set). */
export async function gateOn() {
  const c = await getHumanCheck();
  return c.enabled && c.gateSite ? c : null;
}

// A page of the job board: GET/HEAD, not the API, not a file (photo, style, script, icon) other than .html.
const SKIP = /^\/(api|api-docs|healthz|robots\.txt|sitemap\.xml|vendor|\.well-known)(\/|$)/i;
const isPage = req => (req.method === 'GET' || req.method === 'HEAD') && req.hostname !== config.companyHost
  && !SKIP.test(req.path) && !/\.(?!html$)[a-z0-9]+$/i.test(req.path);

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function gatePage(siteKey) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>One moment | SkiledJob</title>
<link rel="icon" href="/favicon.svg?v=7" type="image/svg+xml">
<style>
*{box-sizing:border-box}html,body{margin:0;min-height:100%}
body{min-height:100vh;display:grid;place-items:center;padding:24px;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#fff;
background:radial-gradient(ellipse 55% 45% at 12% 20%,rgb(46 125 50/.22),rgb(46 125 50/0) 70%),radial-gradient(ellipse 50% 40% at 90% 85%,rgb(46 125 50/.18),rgb(46 125 50/0) 70%),#071112}
.card{width:100%;max-width:440px;padding:32px 28px;border-radius:22px;text-align:center;background:linear-gradient(135deg,rgb(255 255 255/.1),rgb(255 255 255/.03));border:1px solid rgb(255 255 255/.18);box-shadow:0 20px 50px rgb(0 0 0/.35)}
.brand{display:inline-flex;align-items:center;gap:10px;font-weight:800;font-size:24px;letter-spacing:-.01em;margin-bottom:18px}
.brand img{width:74px;height:auto}.brand b{color:#B9F27C;font-weight:800}
h1{margin:0 0 8px;font-size:22px;line-height:1.25}
p{margin:0 0 18px;color:rgb(255 255 255/.8)}
#hg-box{min-height:66px;display:flex;justify-content:center}
#hg-msg{min-height:1.55em;margin:14px 0 0;font-size:14px;color:#D9F99D}
small{display:block;margin-top:18px;color:rgb(255 255 255/.55);font-size:12.5px}
</style></head>
<body data-sitekey="${esc(siteKey)}"><main class="card">
<div class="brand"><img src="/images/logo-road-mark.webp?v=6" alt="" width="118" height="48"><span>Skiled<b>Job</b></span></div>
<h1>Checking that you are human</h1>
<p>Complete the Cloudflare check below to open SkiledJob. It keeps bots out and usually takes a second.</p>
<div id="hg-box"></div>
<p id="hg-msg" role="status" aria-live="polite"></p>
<noscript><p>Please turn on JavaScript in your browser to complete the check.</p></noscript>
<small>Protected by Cloudflare Turnstile. You'll only be asked again after ${PASS_HOURS} hours.</small>
</main><script src="/js/human-gate.js?v=1" defer></script></body></html>`;
}

/** Middleware for the job board's pages: no pass, no page (while the site-wide check is on). */
export function siteGate(req, res, next) {
  if (!isPage(req)) return next();
  gateOn().then(c => {
    if (!c) return next();
    res.locals.gated = true;      // pages are per visitor now: keep them out of the shared CDN cache
    if (hasPass(req)) return next();
    res.status(403).set('Cache-Control', 'no-store').type('html').send(gatePage(c.siteKey));
  }, next);
}

/** POST /api/human-pass {token}: Cloudflare confirms the token, the browser gets its pass cookie. */
export const humanPass = [authLimiter, express.json({ limit: '8kb' }), (req, res, next) => (async () => {
  res.set('Cache-Control', 'no-store');
  const origin = req.get('origin');
  if (origin) {
    let same = false;
    try { same = new URL(origin).host === req.get('host'); } catch { same = false; }
    if (!same) throw forbidden('Request blocked.');
  }
  if (!(await gateOn())) return res.json({ ok: true });
  const token = typeof req.body?.token === 'string' ? req.body.token.slice(0, 2048) : '';
  if (!token) throw badRequest('Please complete the check first.');
  let ok;
  try { ok = await humanTokenOk(token, req.ip); }
  catch (e) { throw e instanceof HttpError ? e : new HttpError(503, "We couldn't check that you are human right now. Please try again in a minute."); }
  if (!ok) throw badRequest('The check did not pass or has expired. Please try it again.');
  res.cookie(PASS_COOKIE, makePass(req), { httpOnly: true, secure: config.isProd, sameSite: 'lax', path: '/', maxAge: PASS_HOURS * 3600_000 });
  res.json({ ok: true });
})().catch(next)];
