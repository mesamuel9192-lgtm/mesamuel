import { config } from '../config.js';
import { directory, businessJobs } from '../services/publicJobs.js';
import { jobPath } from './localJobs.js';

/**
 * What search engines may read: robots.txt, sitemap.xml and the "noindex" answers.
 * Listed: the information pages, the public job pages by place (routes/localJobs.js) and jobs businesses posted here.
 * Kept out: accounts, sign-in, search, people's profiles and the member job page. Those pages answer "noindex"; they
 * are not blocked in robots.txt, because a search engine has to open a page to see that it must not list it.
 */
const PAGES = ['/', '/local-jobs', '/job-categories', '/dishwashing', '/business', '/pricing', '/guides', '/calculator', '/tax', '/safety', '/help', '/about', '/motivation', '/privacy', '/terms'];
const PRIVATE = /^\/(dashboard|login|register|signup|join|verify|reset|alerts-stop|job|search|caregivers?|api-docs|api)(\.html)?(\/|$)/i;
const base = () => config.appUrl.replace(/\/$/, '');
const isLive = () => /^https:\/\/(www\.)?skiledjob\.com$/.test(base());
const hostOf = u => { try { return new URL(u).hostname; } catch { return ''; } };

/** One address per page: www moves to the main address, and copies on other addresses are not listed. */
export function searchRules(req, res, next) {
  if (isLive() && (req.method === 'GET' || req.method === 'HEAD') && !req.path.startsWith('/api/')) {
    const main = hostOf(base());
    if (req.hostname === `www.${main}`) return res.redirect(301, base() + req.originalUrl);
    if (req.hostname !== main && req.hostname !== config.companyHost) res.set('X-Robots-Tag', 'noindex');
  }
  // /job/<title>-<id> is a public page; /job?id= is the member one.
  if (PRIVATE.test(req.path) && !/^\/job\/./i.test(req.path)) res.set('X-Robots-Tag', 'noindex');
  next();
}

export function robots(_req, res) {
  // Only the real site is indexed; local copies and previews ask search engines to stay away.
  // The two /api/ addresses are public figures the home and category pages show: without them Google sees those pages half empty.
  res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(isLive()
    ? ['User-agent: *', 'Allow: /api/public/', 'Allow: /api/job-categories', 'Disallow: /api/', '', `Sitemap: ${base()}/sitemap.xml`, ''].join('\n')
    : 'User-agent: *\nDisallow: /\n');
}

export async function sitemap(_req, res) {
  const urls = PAGES.map(p => [p]);
  let complete = true;
  try {
    const [d, jobs] = await Promise.all([directory(), businessJobs()]);
    for (const s of d.states.values()) if (s.cities.length) urls.push([`/local-jobs/${s.slug}`, s.newest]);
    for (const c of d.cities.values()) {
      urls.push([`/local-jobs/${c.slug}`, c.newest]);
      for (const k of c.categories) urls.push([`/local-jobs/${c.slug}/${k.slug}`, k.newest]);
    }
    for (const j of jobs) urls.push([jobPath(j), j.updated_at]);
  } catch (e) { complete = false; console.error('[sitemap] jobs left out', e.message); }
  const day = d => { const t = new Date(Math.min(new Date(d).getTime(), Date.now())); return Number.isFinite(t.getTime()) ? t.toISOString().slice(0, 10) : null; };
  res.type('application/xml').set('Cache-Control', complete ? 'public, max-age=3600' + (config.onVercel ? ', s-maxage=3600' : '') : 'no-store').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.slice(0, 50_000).map(([p, d]) => `  <url><loc>${base()}${p}</loc>${d && day(d) ? `<lastmod>${day(d)}</lastmod>` : ''}</url>`).join('\n') +
    '\n</urlset>\n');
}
