/**
 * Jobs uploaded by an admin's browser extension (job_sources kind 'extension', e.g. "Bandana (browser extension)").
 *
 * The extension reads job pages in the admin's own browser and sends what it read. Nothing is trusted or filled in:
 *  - a job needs a title, a company, an https link and a known US city and state (from the Website project's ZIP
 *    list), or it is refused with the reason, and the extension does not send it again;
 *  - only a short summary of the description is kept, never the full text;
 *  - pay is kept only as stated (figures and period); nothing is guessed;
 *  - Apply goes to the job's own link, and the listing credits the source (job_sources.config credit/url);
 *  - new jobs wait for an admin (Job moderation) when the source has "review all" on (the default);
 *  - the same job from another source (same link, or same company, title and city) is not saved twice.
 * A job the extension sends again is marked as seen, so it stays open; jobs not seen for stale_days close as usual.
 */
import { db } from '../db.js';
import { sha256 } from '../lib/crypto.js';
import { places, locationIds } from './careFeed.js';

const em = () => db.employer;
export const MAX_BATCH = 100;
const SUMMARY_CHARS = 600;

// ---------- Categories (same rules as the Python collector: collector/processing/categorize.py) ----------
const CARE_RULES = [
  ['dishwashing', /dish ?wash|dish ?washer|dishwashing|pot ?washer|dish (?:room|machine)|steward(?:ing)?\b/],
  ['housekeeping', /housekeep|house ?cleaner|cleaner\b|cleaning (?:technician|associate|specialist)|janitor|custodian|maid\b|room attendant/],
  ['child-care', /nanny|babysit|child ?care|daycare|day care|preschool|infant|toddler/],
  ['pet-care', /pet (?:sitter|care)|dog walker|kennel|animal care|groomer/],
  ['tutoring', /\btutor/],
  ['adult-care', /direct support professional|\bdsp\b|disabilit|adult day/],
  ['senior-care', /caregiver|care giver|home health aide|\bhha\b|personal care aide|\bcna\b|nursing assistant|companion|senior care|elder ?care|home care/],
];
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hits = (word, text) => (text.match(new RegExp(`(?<![a-z0-9])${esc(word.toLowerCase())}(?![a-z0-9])`, 'g')) || []).length;

export function categorize(title, description, categories) {
  const t = title.toLowerCase(), d = (description || '').slice(0, 6000).toLowerCase();
  let best = null, bestScore = 0;
  for (const c of categories) {
    if (c.enabled === false) continue;
    const kws = c.keywords || [];
    const titleHits = kws.reduce((n, kw) => n + Math.min(hits(kw, t), 1), 0);
    const descScore = kws.reduce((n, kw) => n + Math.min(hits(kw, d), 3), 0);
    if (!titleHits && descScore < 6) continue;
    const score = 5 * titleHits + descScore;
    if (score > bestScore || (score === bestScore && score && (c.sort ?? 100) < (best.sort ?? 100))) { best = c; bestScore = score; }
  }
  return best && bestScore >= 2 ? best.slug : null;
}

export function careCategory(title, description, category) {
  const t = title.toLowerCase();
  for (const [slug, re] of CARE_RULES) if (re.test(t)) return slug;
  if (category === 'restaurant-food-service' && /dish/.test((description || '').slice(0, 2000).toLowerCase())) return 'dishwashing';
  return 'other';
}

// ---------- Reading one uploaded job ----------
const STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR'.split(' '));
const STATE_NAMES = { alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'puerto rico': 'PR' };

/** "Brooklyn, NY", "Austin, Texas 78701", "123 Main St, Chicago, IL 60614, USA" -> { city, state } or null. */
export function parseLocation(text) {
  const parts = String(text || '').split(',').map(s => s.trim()).filter(Boolean);
  while (parts.length && /^(us|usa|united states( of america)?)$/i.test(parts[parts.length - 1])) parts.pop();
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1].replace(/\s+\d{5}(-\d{4})?$/, '').trim();
  const state = STATES.has(last.toUpperCase()) ? last.toUpperCase() : STATE_NAMES[last.toLowerCase()];
  const city = parts[parts.length - 2].replace(/\s+\d{5}(-\d{4})?$/, '').trim();
  return state && city && city.length <= 80 && !/\d{3,}/.test(city) ? { city, state } : null;
}

const str = (v, max) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null);
const https = v => { try { const u = new URL(String(v)); return u.protocol === 'https:' ? u.href : null; } catch { return null; } };
const amount = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 10_000_000 ? v : null);
const PERIOD = { hour: 'hour', hourly: 'hour', hr: 'hour', day: 'day', daily: 'day', week: 'week', weekly: 'week', month: 'month', monthly: 'month', year: 'year', yearly: 'year', annual: 'year', annually: 'year' };
const EMPLOYMENT = [[/full/i, 'full_time'], [/part/i, 'part_time'], [/contract/i, 'contract'], [/temp|seasonal|internship/i, 'temporary'], [/per ?diem|occasional|gig/i, 'occasional']];

/** The opening of the description in the poster's own words, cut at a sentence or word boundary. */
export function summary(text) {
  const s = String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length <= SUMMARY_CHARS) return s;
  const cut = s.slice(0, SUMMARY_CHARS);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > SUMMARY_CHARS / 2 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))} ...`;
}

/** An uploaded job as the values to save, or { error } (permanent: sending it again cannot help). */
export function readJob(j) {
  const id = str(j?.id, 200);
  if (!id) return { error: 'The job has no id.' };
  const title = str(j.title, 200), company = str(j.company, 200);
  const url = https(j.url), applyUrl = https(j.applyUrl) || url;
  if (!title) return { id, error: 'no job title' };
  if (!company) return { id, error: 'no company' };
  if (!applyUrl) return { id, error: 'no https link to the job' };
  const place = parseLocation(j.location);
  if (!place) return { id, error: 'no US city and state' };
  const lo = amount(j.salaryMin), hi = amount(j.salaryMax);
  const period = PERIOD[String(j.salaryPeriod || '').toLowerCase().trim()] || null;
  const [min, max] = lo && hi && hi < lo ? [hi, lo] : [lo, hi];
  const currency = /^[A-Z]{3}$/.test(String(j.salaryCurrency || '')) ? j.salaryCurrency : 'USD';
  const usPay = (min || max) && period && currency === 'USD';
  const desc = summary(j.description);
  const v = {
    id, ext: url || applyUrl, title, company, url: url || applyUrl, applyUrl, city: place.city, state: place.state,
    description: desc ? `${desc}\n\nRead the full listing on the original job page.` : '',
    employment_type: (EMPLOYMENT.find(([re]) => re.test(String(j.employmentType || ''))) || [null, 'not_stated'])[1],
    is_remote: /remote/i.test(String(j.workplaceType || '')),
    // pay_min/pay_max/pay_unit drive pay search and are filled only for hourly or yearly US pay; the stated figures
    // and period are always kept in salary_*.
    pay_min: usPay && ['hour', 'year'].includes(period) ? min : null,
    pay_max: usPay && ['hour', 'year'].includes(period) ? max : null,
    pay_unit: usPay && period === 'year' ? 'year' : 'hour',
    salary_min: min, salary_max: max, salary_period: (min || max) ? period : null, salary_currency: currency,
  };
  v.content_hash = sha256(JSON.stringify([v.title, v.company, v.url, v.applyUrl, v.city, v.state, v.description, v.employment_type,
    v.salary_min, v.salary_max, v.salary_period, v.is_remote]));
  return v;
}

// ---------- Saving a batch ----------
/** Returns one result per uploaded job: { id, status: 'uploaded' | 'existing' | 'failed', jobId?, error?, permanent? }. */
export async function saveUploads(source, jobs) {
  const results = new Map();
  const ok = [];
  for (const j of jobs) {
    const v = readJob(j);
    if (v.error) { if (v.id || j?.id) results.set(String(v.id || j.id), { id: String(v.id || j.id), status: 'failed', error: v.error, permanent: true }); continue; }
    ok.push(v);
  }
  // The same job twice in one batch: keep the last.
  const list = [...new Map(ok.map(v => [v.ext, v])).values()];
  for (const v of ok) if (!list.includes(v)) results.set(v.id, { id: v.id, status: 'existing', ext: v.ext });

  const existing = new Map((await em().many(
    `SELECT id, external_identifier, content_hash, status FROM jobs WHERE source_id=$1 AND external_identifier = ANY($2)`,
    [source.id, list.map(v => v.ext)])).map(r => [r.external_identifier, r]));

  const caches = { places: new Map(), locations: new Map() };
  await places(list.map(v => `${v.city}|${v.state}`), caches.places);
  const categories = await em().many('SELECT slug, keywords, enabled, sort FROM job_categories ORDER BY sort');

  const seen = [], changed = [], fresh = [];
  for (const v of list) {
    const e = existing.get(v.ext);
    const place = caches.places.get(`${v.city}|${v.state}`);
    if (!place) { results.set(v.id, { id: v.id, status: 'failed', error: `unknown US city: ${v.city}, ${v.state}`, permanent: true }); continue; }
    v.place = place;
    if (e && e.content_hash === v.content_hash) { seen.push(e.id); results.set(v.id, { id: v.id, status: 'existing', jobId: e.id }); continue; }
    v.category = categorize(v.title, v.description, categories);
    v.care_category = careCategory(v.title, v.description, v.category);
    (e ? changed : fresh).push(v);
    if (e) results.set(v.id, { id: v.id, status: 'existing', jobId: e.id });
  }

  // Another source already lists it, or an admin rejected the copy another person's extension sent (same link, or same company, title, city and state): keep that one.
  if (fresh.length) {
    const dupes = await em().many(
      `SELECT DISTINCT ON (x.ext) x.ext, j.id
         FROM jsonb_to_recordset($1::jsonb) AS x(ext text, url text, company text, title text, city text, state text)
         JOIN jobs j ON j.source_type = 'aggregated' AND j.source_id <> $2
         JOIN job_sources s ON s.id = j.source_id AND (j.status IN ('published', 'pending_approval') OR (j.status = 'rejected' AND s.kind = 'extension'))
         LEFT JOIN locations l ON l.id = j.location_id
        WHERE j.original_job_url = x.url OR j.application_url = x.url
           OR (lower(j.company_name) = lower(x.company) AND lower(j.title) = lower(x.title) AND lower(l.city) = lower(x.city) AND l.state = x.state)`,
      [JSON.stringify(fresh.map(v => ({ ext: v.ext, url: v.url, company: v.company, title: v.title, city: v.place.city, state: v.place.state }))), source.id]);
    const d = new Map(dupes.map(r => [r.ext, r.id]));
    if (d.size) {
      // Two people can find the same job: it counts as seen whoever sent it first.
      await em().query(`UPDATE jobs j SET last_seen_at = now() FROM job_sources s WHERE s.id = j.source_id AND s.kind = 'extension' AND j.id = ANY($1) AND j.status IN ('published', 'pending_approval')`, [[...d.values()]]);
      await em().query(
        `INSERT INTO job_duplicates (source_id, external_identifier, title, original_job_url, duplicate_of, rule)
         SELECT $1, x.ext, x.title, x.url, x.dup, 'same_url_or_company_title_location' FROM jsonb_to_recordset($2::jsonb) AS x(ext text, title text, url text, dup uuid)
         ON CONFLICT (source_id, external_identifier) DO UPDATE SET duplicate_of = EXCLUDED.duplicate_of, detected_at = now()`,
        [source.id, JSON.stringify(fresh.filter(v => d.has(v.ext)).map(v => ({ ext: v.ext, title: v.title, url: v.url, dup: d.get(v.ext) })))]);
      for (let i = fresh.length - 1; i >= 0; i--) {
        const v = fresh[i];
        if (d.has(v.ext)) { results.set(v.id, { id: v.id, status: 'existing', jobId: d.get(v.ext) }); fresh.splice(i, 1); }
      }
    }
  }
  await locationIds(source.id, [...changed, ...fresh].map(v => v.place), caches.locations);
  const COLS = `ext text, title text, description text, company text, url text, apply text, location_id bigint, category text, care text,
    employment_type text, is_remote boolean, pay_min numeric, pay_max numeric, pay_unit text, salary_min numeric, salary_max numeric,
    salary_period text, salary_currency text, content_hash text, id uuid`;
  const row = (v, id = null) => ({ ext: v.ext, title: v.title, description: v.description, company: v.company, url: v.url, apply: v.applyUrl,
    location_id: caches.locations.get(v.place.zip), category: v.category, care: v.care_category, employment_type: v.employment_type,
    is_remote: v.is_remote, pay_min: v.pay_min, pay_max: v.pay_max, pay_unit: v.pay_unit, salary_min: v.salary_min, salary_max: v.salary_max,
    salary_period: v.salary_period, salary_currency: v.salary_currency, content_hash: v.content_hash, id });

  if (seen.length) {
    // Still listed: seen again; reopen one that closed for not being seen (never one an admin rejected).
    await em().query(
      `UPDATE jobs SET last_seen_at = now(),
              status = CASE WHEN status = 'expired' AND verification_status IN ('unavailable', 'expired') THEN 'published'::job_status ELSE status END,
              verification_status = CASE WHEN status = 'expired' AND verification_status IN ('unavailable', 'expired') THEN 'active' ELSE verification_status END
        WHERE id = ANY($1)`, [seen]);
  }
  if (changed.length) {
    await em().query(
      `UPDATE jobs j SET title = x.title, description = x.description, company_name = x.company, original_job_url = x.url, application_url = x.apply,
              location_id = x.location_id, category = x.category, care_category = x.care, employment_type = x.employment_type, is_remote = x.is_remote,
              pay_min = x.pay_min, pay_max = x.pay_max, pay_unit = x.pay_unit, salary_min = x.salary_min, salary_max = x.salary_max,
              salary_period = x.salary_period, salary_currency = x.salary_currency, content_hash = x.content_hash, last_seen_at = now(), updated_at = now()
         FROM jsonb_to_recordset($1::jsonb) AS x(${COLS})
        WHERE j.id = x.id AND j.status <> 'rejected'`, [JSON.stringify(changed.map(v => row(v, existing.get(v.ext).id)))]);
  }
  if (fresh.length) {
    const status = source.requires_review ? 'pending_approval' : 'published';
    await em().tx(async c => {
      const made = await c.query(
        `INSERT INTO jobs (title, description, care_category, employment_type, pay_min, pay_max, pay_unit, schedule, status, location_id, published_at,
                           source_type, application_type, source_id, external_identifier, company_name, category, country, application_url,
                           original_job_url, last_seen_at, verification_status, content_hash, salary_period, salary_min, salary_max, salary_currency, is_remote)
         SELECT x.title, x.description, x.care, x.employment_type, x.pay_min, x.pay_max, x.pay_unit, '{}', $3::job_status, x.location_id,
                CASE WHEN $3 = 'published' THEN now() END, 'aggregated', 'external', $2, x.ext, x.company, x.category, 'US', x.apply,
                x.url, now(), 'unverified', x.content_hash, x.salary_period, x.salary_min, x.salary_max, x.salary_currency, x.is_remote
           FROM jsonb_to_recordset($1::jsonb) AS x(${COLS})
         ON CONFLICT (source_id, external_identifier) WHERE source_id IS NOT NULL DO NOTHING
         RETURNING id, external_identifier`, [JSON.stringify(fresh.map(v => row(v))), source.id, status]);
      if (made.rows.length) {
        await c.query(`INSERT INTO job_status_history (job_id, to_status, note) SELECT unnest($1::uuid[]), $2::job_status, $3`,
          [made.rows.map(r => r.id), status, `uploaded by the ${source.name} extension`]);
      }
      const byExt = new Map(made.rows.map(r => [r.external_identifier, r.id]));
      for (const v of fresh) results.set(v.id, byExt.has(v.ext) ? { id: v.id, status: 'uploaded', jobId: byExt.get(v.ext) } : { id: v.id, status: 'existing' });
    });
  }
  // Jobs repeated inside the batch take the result of the copy that was kept.
  for (const [id, r] of results) if (r.ext) { const kept = [...results.values()].find(x => x.id !== id && list.find(v => v.id === x.id)?.ext === r.ext); results.set(id, { id, status: 'existing', jobId: kept?.jobId }); }
  return jobs.map(j => results.get(String(j?.id ?? '')) || { id: j?.id ?? null, status: 'failed', error: 'The job has no id.', permanent: true });
}
