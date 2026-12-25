/**
 * Company logos for collected jobs: the icon the employer's own website publishes (apple-touch-icon or a PNG icon,
 * then /apple-touch-icon.png, then /favicon.ico), fetched and served by this server like job images (jobImage.js):
 * https only, public addresses only, images only (no SVG), size and time limits.
 *
 * The company's site comes from where the job is applied to (careers.sweetgreen.com -> sweetgreen.com). Hiring
 * platforms and job boards host many employers, so their icon would not be the company's: those get no logo, and the
 * page keeps showing the company's initial.
 */
import { fetchJobImage, publicHost } from './jobImage.js';

const PLATFORMS = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|myworkdayjobs\.com|myworkdaysite\.com|workday\.com|icims\.com|jobvite\.com|taleo\.net|oraclecloud\.com|successfactors\.(com|eu)|bamboohr\.com|breezy\.hr|recruitee\.com|workable\.com|applytojob\.com|jazzhr\.com|paylocity\.com|ultipro\.com|ukg\.com|adp\.com|paycomonline\.net|paycor\.com|dayforcehcm\.com|rippling\.com|pinpointhq\.com|teamtailor\.com|personio\.(de|com)|jooble\.org|usajobs\.gov|remoteok\.com|arbeitnow\.com|indeed\.com|linkedin\.com|ziprecruiter\.com|glassdoor\.com|monster\.com|careerbuilder\.com|simplyhired\.com|snagajob\.com|google\.com|github\.io)$/i;
const SECOND_LEVEL = /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/i;

/** The employer's own website domain for a job's apply/original link, or null (platform, job board, bad URL). */
export function companyDomain(...urls) {
  for (const url of urls) {
    let host;
    try { host = new URL(url).hostname.toLowerCase(); } catch { continue; }
    if (!host || PLATFORMS.test(host) || !/\.[a-z]{2,}$/.test(host)) continue;
    const parts = host.split('.');
    const keep = parts.length >= 3 && SECOND_LEVEL.test(parts.slice(-2).join('.')) ? 3 : 2;
    return parts.slice(-keep).join('.');
  }
  return null;
}

const MAX_HTML = 600 * 1024;
const cache = new Map();          // domain -> { at, img } (img null = none found); per server instance
const TTL = 12 * 60 * 60 * 1000;

async function fetchHtml(url, fetchImpl) {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!(await publicHost(current))) return null;
    const res = await fetchImpl(current, {
      redirect: 'manual', signal: AbortSignal.timeout(6000),
      headers: { 'User-Agent': 'SkiledJob logo preview (+https://skiledjob.com)', Accept: 'text/html' },
    }).catch(() => null);
    if (!res) return null;
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { current = new URL(res.headers.get('location'), current).href; continue; }
    if (!res.ok || !/text\/html/i.test(res.headers.get('content-type') || '')) return null;
    const reader = res.body?.getReader(); if (!reader) return null;
    const chunks = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length; chunks.push(Buffer.from(value));
      if (size > MAX_HTML) { await reader.cancel().catch(() => {}); break; }
    }
    return { html: Buffer.concat(chunks).toString('utf8'), url: current };
  }
  return null;
}

/** Icon links in a page, best first: apple-touch-icon, then the largest non-SVG icon. */
export function iconLinks(html, base) {
  const out = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const attr = n => (tag.match(new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')) || []).slice(1).find(v => v != null);
    const rel = (attr('rel') || '').toLowerCase(), href = attr('href');
    if (!href || !/(^|\s)(icon|apple-touch-icon(-precomposed)?)(\s|$)/.test(rel)) continue;
    if (/\.svg(\?|#|$)/i.test(href) || /svg/i.test(attr('type') || '')) continue;
    let abs; try { abs = new URL(href.replace(/&amp;/g, '&'), base).href; } catch { continue; }
    const size = Math.max(0, ...String(attr('sizes') || '').split(/\s+/).map(s => parseInt(s, 10) || 0));
    out.push({ url: abs, score: (rel.includes('apple-touch-icon') ? 1000 : 0) + size });
  }
  return out.sort((a, b) => b.score - a.score).map(x => x.url);
}

/** { type, body } or null. */
export async function fetchCompanyLogo(domain, { fetchImpl = fetch } = {}) {
  if (!domain) return null;
  const hit = cache.get(domain);
  if (hit && Date.now() - hit.at < TTL) return hit.img;
  let img = null;
  const page = await fetchHtml(`https://${domain}/`, fetchImpl);
  const origin = page ? new URL(page.url).origin : `https://${domain}`;
  const tries = [...(page ? iconLinks(page.html, page.url) : []), `${origin}/apple-touch-icon.png`, `${origin}/favicon.ico`];
  for (const url of [...new Set(tries)].slice(0, 5)) {
    img = await fetchJobImage(url, { fetchImpl, icons: true });
    if (img && img.body.length >= 100) break;
    img = null;
  }
  cache.set(domain, { at: Date.now(), img });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return img;
}
