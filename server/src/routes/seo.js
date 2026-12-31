import { config } from '../config.js';

/**
 * robots.txt and sitemap.xml for the public site. Only public information pages are listed: job pages, search and
 * profiles are for members (visitors see a sign-up card there), so they are not offered to search engines, and no
 * JobPosting markup is published for them. Accounts, the API and sign-in pages are kept out.
 */
const PAGES = [
  ['/', 'daily', '1.0'], ['/dishwashing', 'daily', '0.8'], ['/caregivers', 'weekly', '0.7'], ['/business', 'monthly', '0.7'],
  ['/pricing', 'monthly', '0.6'], ['/guides', 'weekly', '0.6'], ['/calculator', 'monthly', '0.5'], ['/tax', 'monthly', '0.4'], ['/safety', 'monthly', '0.5'],
  ['/help', 'monthly', '0.5'], ['/about', 'monthly', '0.4'], ['/job-categories', 'monthly', '0.6'], ['/motivation', 'yearly', '0.3'], ['/privacy', 'yearly', '0.2'], ['/terms', 'yearly', '0.2'],
];
const base = () => config.appUrl.replace(/\/$/, '');

export function robots(_req, res) {
  // Only the real site is indexed; local copies and previews ask search engines to stay away.
  const live = /^https:\/\/(www\.)?skiledjob\.com$/.test(base());
  res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(live
    ? ['User-agent: *', 'Disallow: /api/', 'Disallow: /dashboard', 'Disallow: /login', 'Disallow: /register', 'Disallow: /signup', 'Disallow: /verify',
      'Disallow: /reset', 'Disallow: /alerts-stop', 'Disallow: /api-docs', '', `Sitemap: ${base()}/sitemap.xml`, ''].join('\n')
    : 'User-agent: *\nDisallow: /\n');
}

export function sitemap(_req, res) {
  const today = new Date().toISOString().slice(0, 10);
  res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    PAGES.map(([p, f, pr]) => `  <url><loc>${base()}${p}</loc><lastmod>${today}</lastmod><changefreq>${f}</changefreq><priority>${pr}</priority></url>`).join('\n') +
    '\n</urlset>\n');
}
