/**
 * Public job pages that search engines may list, made on the server from the open jobs (services/publicJobs.js):
 *   /local-jobs                          every state with open jobs
 *   /local-jobs/texas                    a state and its cities
 *   /local-jobs/houston-tx               a city: newest jobs, who is hiring, usual pay
 *   /local-jobs/houston-tx/<category>    one kind of work in a city
 *   /job/<title>-<id>                    a job a business posted on SkiledJob
 * The page around them is site/jobs-template.html.
 */
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config, SITE_DIR } from '../config.js';
import { directory, cityJobs, businessJob, slugOf } from '../services/publicJobs.js';
import { jobCard } from '../services/present.js';
import { US_STATES } from '../services/geo.js';

const r = Router();
export const siteUrl = () => config.appUrl.replace(/\/$/, '');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => Number(n).toLocaleString('en-US');
const jobsWord = n => `${num(n)} open ${n === 1 ? 'job' : 'jobs'}`;
const money = n => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const TYPES = { full_time: 'Full-time', part_time: 'Part-time', occasional: 'Occasional', live_in: 'Live-in', temporary: 'Temporary', contract: 'Contract' };
const GOOGLE_TYPES = { full_time: 'FULL_TIME', part_time: 'PART_TIME', occasional: 'PER_DIEM', live_in: 'FULL_TIME', temporary: 'TEMPORARY', contract: 'CONTRACTOR' };
const dateText = d => new Date(d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const clip = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…');

function payText(min, max, unit) {
  const lo = Number(min) || null, hi = Number(max) || null;
  if (!lo && !hi) return null;
  return `${lo && hi && lo !== hi ? `${money(lo)} to ${money(hi)}` : money(hi || lo)} ${unit === 'year' ? 'a year' : 'an hour'}`;
}

let template = null;
function page(res, { url, title, description, main, data = [], noindex = false, status = 200 }) {
  if (!template || !config.isProd) {
    template = fs.readFileSync(path.join(SITE_DIR, 'jobs-template.html'), 'utf8').replace(/<!--seo:classes[\s\S]*?-->/, '');
  }
  const full = siteUrl() + url;
  const head = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}">`,
    noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${esc(full)}">`,
    '<meta property="og:type" content="website">', '<meta property="og:site_name" content="SkiledJob">',
    `<meta property="og:title" content="${esc(title)}">`, `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${esc(full)}">`, `<meta property="og:image" content="${siteUrl()}/images/og-skiledjob.jpg?v=2">`,
    '<meta property="og:image:width" content="1200">', '<meta property="og:image:height" content="630">', '<meta property="og:image:alt" content="SkiledJob: Find real jobs near you">',
    '<meta name="twitter:card" content="summary_large_image">',
    ...data.map(d => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...d }).replace(/</g, '\\u003c')}</script>`),
  ].join('\n');
  // The CDN keeps a page for an hour; not while the site-wide human check is on (then pages are per visitor).
  const cache = status >= 500 ? 'no-store' : res.locals.gated ? 'private, no-cache' : 'public, max-age=0, must-revalidate' + (config.onVercel ? ', s-maxage=3600, stale-while-revalidate=86400' : '');
  res.status(status).set('Cache-Control', cache).type('html').send(template.replace('<!--seo:head-->', () => head).replace('<!--seo:main-->', () => main));
}

const trailData = trail => ({ '@type': 'BreadcrumbList', itemListElement: trail.map(([name, url], i) => ({ '@type': 'ListItem', position: i + 1, name, item: siteUrl() + url })) });
const trailHtml = trail => `<nav class="lj-crumbs" aria-label="Breadcrumb">${trail.map(([name, url], i) => (i === trail.length - 1 ? `<span aria-current="page">${esc(name)}</span>` : `<a href="${esc(url)}">${esc(name)}</a>`)).join(' / ')}</nav>`;
const top = (trail, h1, lede) => `<section class="pagehead slim"><div class="wrap">${trailHtml(trail)}<h1>${esc(h1)}</h1><p class="lede">${esc(lede)}</p></div></section>`;
const section = (h2, body) => (body ? `<section class="lj-sec"><h2>${esc(h2)}</h2>${body}</section>` : '');
const links = items => (items.length ? `<ul class="lj-links">${items.map(([name, url, n]) => `<li><a href="${esc(url)}">${esc(name)}${n == null ? '' : `<span>(${num(n)})</span>`}</a></li>`).join('')}</ul>` : '');
const HOME = ['Home', '/'], HUB = ['Local jobs', '/local-jobs'];
const JOIN = '<p class="lj-cta"><a class="btn main" href="/register">Join free to apply</a><a class="btn line" href="/search?type=jobs">Jobs near me on the map</a></p>';

export const jobPath = j => `/job/${slugOf(j.title).slice(0, 70).replace(/-+$/, '') || 'job'}-${j.id}`;

function jobItem(j, place) {
  const facts = [payText(j.pay_min, j.pay_max, j.pay_unit), TYPES[j.employment_type], j.category].filter(Boolean);
  const own = j.source_type === 'employer';
  const from = own ? 'Posted on SkiledJob' : j.credit ? (/^https?:\/\//.test(j.credit_url || '') ? `<a href="${esc(j.credit_url)}" rel="nofollow noopener">${esc(j.credit)}</a>` : esc(j.credit)) : j.source ? `Source: ${esc(j.source)}` : '';
  return `<li class="rcard"><h3>${own ? `<a href="${esc(jobPath(j))}">${esc(j.title)}</a>` : esc(j.title)}</h3><p class="meta"><b>${esc(j.company || 'Local employer')}</b> · ${esc(place)}</p>`
    + (facts.length ? `<p class="meta">${facts.map(esc).join(' · ')}</p>` : '')
    + `<p class="meta">${[j.posted_at ? `Posted ${dateText(j.posted_at)}` : '', from].filter(Boolean).join(' · ')}</p></li>`;
}

function notFound(res, what) {
  page(res, { url: '/local-jobs', status: 404, noindex: true, title: `${what} | SkiledJob`, description: 'See open local jobs by state and city on SkiledJob.',
    main: `${top([HOME, HUB], what, 'It may have been filled or taken down. There are more open jobs to look at.')}<div class="wrap pagebody"><p class="lj-cta"><a class="btn main" href="/local-jobs">Jobs by state and city</a></p></div>` });
}

/** A database problem answers "come back later", so a search engine keeps the page it knows. */
const safely = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => {
  console.error('[public jobs]', e.message);
  res.set('Retry-After', '600');
  page(res, { url: '/local-jobs', status: 503, noindex: true, title: 'Back in a moment | SkiledJob', description: 'Jobs could not be loaded right now.',
    main: top([HOME, HUB], 'Back in a moment', "We couldn't load the jobs right now. Please try again in a few minutes.") });
});

r.get('/local-jobs', safely(async (_req, res) => {
  const d = await directory();
  const states = [...d.states.values()].sort((a, b) => a.name.localeCompare(b.name));
  const cities = [...d.cities.values()].sort((a, b) => b.jobs - a.jobs).slice(0, 48);
  const trail = [HOME, HUB];
  page(res, { url: '/local-jobs', noindex: !d.jobs, title: 'Local Jobs Hiring Now by City and State | SkiledJob',
    description: `Find local jobs hiring now. Browse ${jobsWord(d.jobs)} by state and city, with pay, employer and hours where they are listed. Free for job seekers.`,
    data: [trailData(trail)],
    main: `${top(trail, 'Local jobs by city and state', `${jobsWord(d.jobs)} across the United States. Pick a place to see who is hiring there now.`)}<div class="wrap pagebody">`
      + section('Cities with the most open jobs', links(cities.map(c => [`${c.name}, ${c.state}`, `/local-jobs/${c.slug}`, c.jobs])))
      + section('Jobs by state', links(states.map(s => [s.name, `/local-jobs/${s.slug}`, s.jobs]))) + JOIN + '</div>' });
}));

function statePage(res, s) {
  const trail = [HOME, HUB, [s.name, `/local-jobs/${s.slug}`]];
  const names = s.cities.slice(0, 3).map(c => c.name);
  page(res, { url: `/local-jobs/${s.slug}`, noindex: !s.cities.length, title: `Jobs in ${s.name}: Local Jobs Hiring Now | SkiledJob`,
    description: `${jobsWord(s.jobs)} in ${s.name}${names.length ? `, including ${names.join(', ')}` : ''}. See who is hiring in each city, with pay where it is listed.`,
    data: [trailData(trail)],
    main: `${top(trail, `Jobs in ${s.name}`, `${jobsWord(s.jobs)} in ${s.name}. Choose a city to see its newest jobs.`)}<div class="wrap pagebody">`
      + section(`Cities hiring in ${s.name}`, links(s.cities.map(c => [c.name, `/local-jobs/${c.slug}`, c.jobs]))) + JOIN + '</div>' });
}

async function cityPage(res, d, city, category) {
  const { jobs, employers, facts } = await cityJobs(city, category?.slug);
  if (!jobs.length) return notFound(res, 'No open jobs here right now');
  const place = `${city.name}, ${city.state}`, state = d.states.get(slugOf(US_STATES[city.state]));
  const url = `/local-jobs/${city.slug}${category ? `/${category.slug}` : ''}`;
  const trail = [HOME, HUB, [state.name, `/local-jobs/${state.slug}`], [city.name, `/local-jobs/${city.slug}`], ...(category ? [[category.name, url]] : [])];
  const h1 = category ? `${category.name} jobs in ${place}` : `Jobs in ${place}`;
  const pay = facts.paid >= 10 ? { low: money(Math.round(facts.pay_low)), high: money(Math.round(facts.pay_high)) } : null;
  const payLine = pay && (pay.low === pay.high ? `Most jobs here that list hourly pay start at about ${pay.low} an hour` : `Half of the jobs here that list hourly pay start between ${pay.low} and ${pay.high} an hour`);
  const nearby = state.cities.filter(c => c !== city).slice(0, 16);
  const other = city.categories.filter(c => c.slug !== category?.slug);
  page(res, { url, title: category ? `${category.name} Jobs in ${place} | SkiledJob` : `Jobs in ${place} Hiring Now | SkiledJob`,
    description: clip(`${jobsWord(facts.n)} in ${place}${category ? ` in ${category.name}` : ''} from ${num(facts.employers)} ${facts.employers === 1 ? 'employer' : 'employers'}${employers.length > 1 ? `, including ${employers.slice(0, 2).map(e => e.name).join(' and ')}` : ''}. See pay and hours where listed.`, 165),
    data: [trailData(trail)],
    main: `${top(trail, h1, `${jobsWord(facts.n)} from ${num(facts.employers)} ${facts.employers === 1 ? 'employer' : 'employers'}.${payLine ? ` ${payLine} (${num(facts.paid)} jobs).` : ''}`)}<div class="wrap pagebody">`
      + `<section><h2 class="lj-h">${jobs.length < facts.n ? `Newest ${category ? `${esc(category.name)} ` : ''}jobs in ${esc(place)}` : `Open jobs in ${esc(place)}`}</h2><ul class="lj-list">${jobs.map(j => jobItem(j, place)).join('')}</ul></section>`
      + (jobs.length < facts.n ? `<p class="meta">This page shows ${num(jobs.length)} of ${jobsWord(facts.n)}. Members can search them all.</p>` : '') + JOIN
      + section(`Who is hiring in ${city.name}`, employers.length ? `<ul class="lj-links">${employers.map(e => `<li>${esc(e.name)} <span>(${num(e.n)})</span></li>`).join('')}</ul>` : '')
      + section(`${category ? 'Other kinds' : 'Kinds'} of work in ${city.name}`, links(other.map(c => [`${c.name} jobs`, `/local-jobs/${city.slug}/${c.slug}`, c.jobs])))
      + section(`More cities in ${state.name}`, links(nearby.map(c => [c.name, `/local-jobs/${c.slug}`, c.jobs]))) + '</div>' });
}

r.get('/local-jobs/:place{/:category}', safely(async (req, res) => {
  const place = req.params.place.toLowerCase(), cat = req.params.category?.toLowerCase();
  const d = await directory();
  if (d.states.has(place) && !cat) return req.params.place === place ? statePage(res, d.states.get(place)) : res.redirect(301, `/local-jobs/${place}`);
  const city = d.cities.get(place), category = cat && city?.categories.find(c => c.slug === cat);
  if (!city || (cat && !category)) return notFound(res, 'No open jobs here right now');
  if (req.params.place !== place || (cat && req.params.category !== cat)) return res.redirect(301, `/local-jobs/${place}${cat ? `/${cat}` : ''}`);
  return cityPage(res, d, city, category);
}));

/** People's contact details don't belong on a page anyone can copy: applying and messages go through SkiledJob. */
const withoutContacts = s => String(s || '').replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[contact through SkiledJob]').replace(/(?<![\d$])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g, '[contact through SkiledJob]');

r.get('/job/:slug', safely(async (req, res) => {
  const id = req.params.slug.match(/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i)?.[1];
  const row = id && await businessJob(id.toLowerCase());
  if (!row) return notFound(res, 'This job is no longer open');
  const url = jobPath(row);
  if (req.path !== url) return res.redirect(301, url);
  const j = jobCard(row, { full: true });
  const description = withoutContacts(j.description), duties = withoutContacts(j.responsibilities), benefits = withoutContacts(j.benefits);
  const place = j.location ? `${j.location.city}, ${j.location.state}` : 'United States';
  const pay = payText(row.pay_min, row.pay_max, row.pay_unit);
  const d = await directory().catch(() => null);
  const citySlug = j.location && `${slugOf(j.location.city)}-${j.location.state.toLowerCase()}`;
  const trail = [HOME, HUB, ...(d?.cities.has(citySlug) ? [[place, `/local-jobs/${citySlug}`]] : []), [j.title, url]];
  const lo = Number(row.pay_min) || null, hi = Number(row.pay_max) || null;
  const text = h => h.split(/\n{2,}/).map(p => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');
  const posting = {
    '@type': 'JobPosting', title: j.title, url: siteUrl() + url,
    description: text(description) + (duties ? `<p>Responsibilities</p>${text(duties)}` : '') + (benefits ? `<p>Benefits</p>${text(benefits)}` : ''),
    identifier: { '@type': 'PropertyValue', name: 'SkiledJob', value: j.id },
    datePosted: new Date(j.publishedAt || row.created_at).toISOString(),
    ...(row.deadline ? { validThrough: `${new Date(row.deadline).toISOString().slice(0, 10)}T23:59:59Z` } : {}),
    ...(GOOGLE_TYPES[row.employment_type] ? { employmentType: GOOGLE_TYPES[row.employment_type] } : {}),
    hiringOrganization: { '@type': 'Organization', name: j.employer.name },
    ...(j.location ? { jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: j.location.city, addressRegion: j.location.state, ...(j.location.zip ? { postalCode: j.location.zip } : {}), addressCountry: 'US' } } } : {}),
    ...(row.work_arrangement === 'remote' ? { jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: { '@type': 'Country', name: 'USA' } } : {}),
    ...(lo || hi ? { baseSalary: { '@type': 'MonetaryAmount', currency: 'USD', value: { '@type': 'QuantitativeValue', unitText: row.pay_unit === 'year' ? 'YEAR' : 'HOUR', ...(lo && hi && lo !== hi ? { minValue: lo, maxValue: hi } : { value: hi || lo }) } } } : {}),
  };
  const facts = [pay, TYPES[row.employment_type], j.category?.name, row.deadline ? `Apply by ${dateText(row.deadline)}` : ''].filter(Boolean);
  page(res, { url, title: `${clip(j.title, 60)} at ${clip(j.employer.name, 40)}, ${place} | SkiledJob`,
    description: clip(`${j.title} job at ${j.employer.name} in ${place}.${pay ? ` Pay: ${pay}.` : ''} ${description.replace(/\s+/g, ' ')}`, 165),
    data: [trailData(trail), posting],
    main: `${top(trail, j.title, `${j.employer.name} · ${place}`)}<div class="wrap pagebody doc">${facts.length ? `<p class="meta"><b>${facts.map(esc).join(' · ')}</b></p>` : ''}`
      + `<p class="lj-cta"><a class="btn main" href="/job?id=${esc(j.id)}" rel="nofollow">Apply on SkiledJob</a></p>`
      + section('About the job', `<div class="lj-text">${esc(description)}</div>`) + section('Responsibilities', duties && `<div class="lj-text">${esc(duties)}</div>`)
      + section('Benefits', benefits && `<div class="lj-text">${esc(benefits)}</div>`) + `<p class="meta">Posted ${dateText(j.publishedAt || row.created_at)}</p></div>` });
}));

export default r;
