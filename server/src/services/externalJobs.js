/**
 * External job listings for the dishwasher pages ("From other job sites"), read from the unified jobs table
 * (Employer project, source_type = 'aggregated'). They are collected by the Python collector (collector/) from
 * authorized sources only: Greenhouse, Lever and Ashby public job boards, RSS feeds and licensed job APIs (Jooble, USAJOBS).
 * Each listing links to the employer's own application page; SkiledJob never takes those applications.
 */
import { htmlToText } from '../lib/text.js';
import { db } from '../db.js';
import { searchJobs } from './jobs.js';

/** Where a source's listings can be seen, for the "Jobs by ..." credit. */
export function sourceUrl(kind, identifier, config = {}) {
  if (config?.url && /^https?:\/\//.test(config.url)) return config.url;
  switch (kind) {
    case 'greenhouse': return `https://job-boards.greenhouse.io/${encodeURIComponent(identifier)}`;
    case 'lever': return `https://jobs.lever.co/${encodeURIComponent(identifier)}`;
    case 'ashby': return `https://jobs.ashbyhq.com/${encodeURIComponent(identifier)}`;
    case 'smartrecruiters': return `https://careers.smartrecruiters.com/${encodeURIComponent(identifier)}`;
    case 'workable': return `https://apply.workable.com/${encodeURIComponent(identifier)}/`;
    case 'teamtailor': return `https://${encodeURIComponent(identifier)}.teamtailor.com/jobs`;
    case 'pinpoint': return `https://${encodeURIComponent(identifier)}.pinpointhq.com/`;
    case 'rss': try { return new URL(identifier).origin; } catch { return null; }
    case 'remoteok': return 'https://remoteok.com';
    case 'arbeitnow': return 'https://www.arbeitnow.com';
    case 'authorized_api': return { jooble: 'https://jooble.org', usajobs: 'https://www.usajobs.gov', bandana: 'https://www.bandana.com', apify: 'https://apify.com/storesignal/ats-jobs-scraper' }[String(identifier).split(':')[0]] || null;
    default: return null;
  }
}

/** Enabled sources, for credits. */
export async function sourceCredits() {
  const rows = await db.employer.many('SELECT name, kind, identifier, config FROM job_sources WHERE enabled ORDER BY name').catch(() => []);
  // An extension can have several connections, all with the same public name: credit it once.
  return [...new Map(rows.map(s => [`${s.kind}|${s.name}`, s])).values()].map(s => ({ name: s.name, url: sourceUrl(s.kind, s.identifier, s.config), inAccounts: true }));
}

/** External listings of one care type (default: dishwashing) near a point, nearest first. */
export function nearbyExternal(origin, radius, { careCategory = 'dishwashing', limit = 100 } = {}) {
  return searchJobs({ category: careCategory, source: 'aggregated' }, { origin, radius, limit });
}

const snippet = t => { const s = htmlToText(t).replace(/•/g, ' ').replace(/\s+/g, ' ').trim(); return s.length > 240 ? s.slice(0, 237).replace(/\s\S*$/, '') + '…' : s || null; };

export function externalOut(r) {
  return {
    id: `web-${r.id}`, jobId: r.id, source: r.source_name, sourceUrl: r.original_job_url || null, inAccounts: true,
    title: r.title, company: r.company_name, snippet: snippet(r.description),
    location: r.city ? { city: r.city, state: r.state, zip: r.zip } : null, locationLabel: null,
    mapPoint: { lat: r.public_lat, lng: r.public_lng, approximate: true },
    distanceMiles: r.distance_miles != null ? Math.round(r.distance_miles * 10) / 10 : null,
    pay: { min: r.pay_min != null ? Number(r.pay_min) : null, max: r.pay_max != null ? Number(r.pay_max) : null, unit: r.pay_unit || 'hour', estimated: false },
    employmentType: r.employment_type, url: `/api/jobs/${r.id}/apply-external`, detailUrl: `/job?id=${r.id}`, postedAt: r.posted_at || r.published_at,
  };
}
