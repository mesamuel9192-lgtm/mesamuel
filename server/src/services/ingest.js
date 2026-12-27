/**
 * Jobs sent by the SkiledJob browser extension, saved in the Employer project's jobs table next to the other
 * collected listings (source_type 'aggregated'). Nothing is invented: a job without a title, a company, a link or a
 * known US city and state is refused with the reason, which the extension shows.
 */
import { db } from '../db.js';
import { sha256 } from '../lib/crypto.js';
import { htmlToText } from '../lib/text.js';
import { places, locationIds } from './careFeed.js';

const em = () => db.employer;
const SUMMARY_CHARS = 600;
const EMPLOYMENT = { fulltime: 'full_time', parttime: 'part_time', contract: 'contract', contractor: 'contract', temporary: 'temporary', temp: 'temporary',
  seasonal: 'temporary', internship: 'temporary', perdiem: 'occasional' };
const LEVEL = [['entry', /\bentry\b/i], ['mid', /\bmid\b/i], ['senior', /\bsenior\b/i]];
const TRACKING = /^(utm_.+|gclid|fbclid|msclkid)$/i;

/** One spelling per address, so the same page always gives the same identifier. */
export function normalizeUrl(value) {
  const u = new URL(value);
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  u.pathname = u.pathname.replace(/\/+$/, '') || '/';
  return u.href;
}

/** The posting's own words, cut at a sentence or word (as collector/sources/bandana.py does). */
export function summary(text) {
  const s = text.replace(/\s+/g, ' ').trim();
  if (s.length <= SUMMARY_CHARS) return s;
  const cut = s.slice(0, SUMMARY_CHARS);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > SUMMARY_CHARS / 2 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))} ...`;
}

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hits = (word, text) => (text.match(new RegExp(`(?<![a-z0-9])${escapeRe(word.toLowerCase())}(?![a-z0-9])`, 'g')) || []).length;

/** The best matching category, with the collector's own rules (collector/processing/categorize.py). */
export function categorize(title, description, categories) {
  const t = title.toLowerCase(), d = description.slice(0, 6000).toLowerCase();
  let best = null, bestScore = 0;
  for (const c of categories) {
    const inTitle = c.keywords.filter(k => hits(k, t)).length;
    const inText = c.keywords.reduce((n, k) => n + Math.min(hits(k, d), 3), 0);
    if (!inTitle && inText < 6) continue;
    const score = 5 * inTitle + inText;
    if (score > bestScore) { best = c.slug; bestScore = score; }
  }
  return bestScore >= 2 ? best : null;
}

/** An uploaded job as the values to save, or { error }. */
export function mapUpload(job, { categories, summaryOnly }) {
  if (!job.title) return { error: 'The job has no title.' };
  if (!job.company) return { error: 'The job has no company name.' };
  if (!job.url) return { error: 'The job has no link to its page.' };
  const place = /^(.+?),\s*([A-Za-z]{2})(?:\s+\d{5})?$/.exec(job.location || '');
  if (!place) return { error: 'The job has no city and state, like "Alabaster, AL".' };

  const url = normalizeUrl(job.url);
  const full = htmlToText(job.description || '');
  const period = job.salaryPeriod ?? null;
  const [min, max] = [job.salaryMin ?? null, job.salaryMax ?? null];
  // Pay goes into the pay filters only when it is per hour or per year. Other pay is kept as stated, never converted.
  const payable = (period === 'hour' || period === 'year') && (job.salaryCurrency ?? 'USD') === 'USD' && (min != null || max != null);
  const v = {
    ext: url.length <= 500 ? url : `sha256:${sha256(url)}`,
    title: job.title, company: job.company, city: place[1], state: place[2].toUpperCase(),
    description: summaryOnly && full ? `${summary(full)}\n\nRead the full listing on the employer's application page.` : full,
    category: categorize(job.title, full, categories),
    employment_type: EMPLOYMENT[(job.employmentType || '').toLowerCase().replace(/[^a-z]/g, '')] || 'not_stated',
    experience_level: LEVEL.find(([, re]) => re.test(job.experience || ''))?.[0] ?? null,
    pay_min: payable ? min : null, pay_max: payable ? max : null, pay_unit: payable ? period : 'hour',
    salary_period: period, salary_min: min, salary_max: max, salary_currency: job.salaryCurrency ?? 'USD',
    is_remote: /remote/i.test(job.workplaceType || ''),
    application_url: job.applyUrl || job.url, original_job_url: job.url,
  };
  v.content_hash = sha256(JSON.stringify(v));
  return v;
}

/** The source an upload key belongs to, or null. */
export const sourceForKey = key => em().one(
  `UPDATE ingest_keys k SET last_used_at = now() FROM job_sources s
    WHERE k.key_hash = $1 AND s.id = k.source_id AND s.kind = 'browser_extension' RETURNING s.*`, [sha256(key)]);

const COLUMNS = ['title', 'description', 'category', 'employment_type', 'experience_level', 'pay_min', 'pay_max', 'pay_unit',
  'salary_period', 'salary_min', 'salary_max', 'salary_currency', 'is_remote', 'application_url', 'original_job_url', 'content_hash'];

async function saveOne(source, v, locationId) {
  const values = [...COLUMNS.map(c => v[c]), v.company, locationId];
  const existing = await em().one('SELECT id, content_hash, status FROM jobs WHERE source_id = $1 AND external_identifier = $2', [source.id, v.ext]);
  if (existing) {
    const changed = existing.content_hash !== v.content_hash;
    // Seen again: a listing that was closed for not being seen opens again, never one an admin rejected.
    await em().query(
      `UPDATE jobs SET last_seen_at = now(), last_verified_at = now(),
              verification_status = CASE WHEN status = 'rejected' THEN verification_status ELSE 'active' END,
              status = CASE WHEN status = 'expired' AND verification_status IN ('unavailable', 'expired')
                            THEN (CASE WHEN published_at IS NULL THEN 'pending_approval' ELSE 'published' END)::job_status ELSE status END
        WHERE id = $1`, [existing.id]);
    if (changed) {
      await em().query(
        `UPDATE jobs SET ${COLUMNS.map((c, i) => `${c} = $${i + 2}`).join(', ')}, company_name = $${COLUMNS.length + 2},
                location_id = $${COLUMNS.length + 3}, updated_at = now() WHERE id = $1`, [existing.id, ...values]);
    }
    return { status: 'existing', jobId: existing.id, count: changed ? 'updated' : 'unchanged' };
  }

  const twin = await em().one(
    `SELECT j.id FROM jobs j JOIN locations l ON l.id = j.location_id
      WHERE j.source_type = 'aggregated' AND j.source_id <> $1 AND j.status IN ('published', 'pending_approval')
        AND lower(j.company_name) = lower($2) AND lower(j.title) = lower($3) AND lower(l.city) = lower($4) AND l.state = $5 LIMIT 1`,
    [source.id, v.company, v.title, v.city, v.state]);
  if (twin) {
    await em().query(
      `INSERT INTO job_duplicates (source_id, external_identifier, title, original_job_url, duplicate_of, rule)
       VALUES ($1, $2, $3, $4, $5, 'same_company_title_location')
       ON CONFLICT (source_id, external_identifier) DO UPDATE SET duplicate_of = EXCLUDED.duplicate_of, detected_at = now()`,
      [source.id, v.ext, v.title, v.original_job_url, twin.id]);
    return { status: 'existing', jobId: twin.id, count: 'duplicates' };
  }

  const status = source.requires_review ? 'pending_approval' : 'published';
  const n = COLUMNS.length;
  const made = await em().tx(async c => {
    const row = (await c.query(
      `INSERT INTO jobs (${COLUMNS.join(', ')}, company_name, location_id, source_id, external_identifier, status, moderation_note, published_at,
                         care_category, schedule, source_type, application_type, country, last_seen_at, last_verified_at, verification_status)
       VALUES (${values.map((_, i) => `$${i + 1}`).join(', ')}, $${n + 3}, $${n + 4}, $${n + 5}::job_status,
               CASE WHEN $${n + 5} = 'pending_approval' THEN 'Held for review' END, CASE WHEN $${n + 5} = 'published' THEN now() END,
               'other', '{}', 'aggregated', 'external', 'US', now(), now(), 'active')
       ON CONFLICT (source_id, external_identifier) WHERE source_id IS NOT NULL DO NOTHING RETURNING id`,
      [...values, source.id, v.ext, status])).rows[0];
    if (row) await c.query("INSERT INTO job_status_history (job_id, to_status, note) VALUES ($1, $2::job_status, 'sent by the browser extension')", [row.id, status]);
    return row;
  });
  if (made) return { status: 'uploaded', jobId: made.id, count: status === 'published' ? 'created' : 'held' };
  // Another upload saved the same job at the same moment.
  const other = await em().one('SELECT id FROM jobs WHERE source_id = $1 AND external_identifier = $2', [source.id, v.ext]);
  return { status: 'existing', jobId: other.id, count: 'unchanged' };
}

/** Save uploaded jobs. Returns one result per job, in order. */
export async function saveUploads(source, jobs) {
  const categories = await em().many('SELECT slug, keywords FROM job_categories WHERE enabled ORDER BY sort');
  const summaryOnly = source.config?.summaryOnly !== false;
  const mapped = jobs.map(job => mapUpload(job, { categories, summaryOnly }));
  const found = new Map(), locations = new Map();
  await places(mapped.filter(v => !v.error).map(v => `${v.city}|${v.state}`), found);

  const counts = { fetched: jobs.length, created: 0, updated: 0, unchanged: 0, duplicates: 0, skipped: 0, held: 0, errors: 0 };
  const results = [];
  for (const [i, v] of mapped.entries()) {
    const { id } = jobs[i];
    const place = v.error ? null : found.get(`${v.city}|${v.state}`);
    const error = v.error || (place ? null : `${v.city}, ${v.state} is not in SkiledJob's list of US cities.`);
    if (error) {
      counts.skipped++;
      results.push({ id, status: 'failed', permanent: true, error });
      continue;
    }
    try {
      await locationIds(source.id, [place], locations);
      const { count, ...result } = await saveOne(source, { ...v, city: place.city, state: place.state }, locations.get(place.zip.trim()));
      counts[count]++;
      results.push({ id, ...result });
    } catch (e) {
      console.error('[ingest]', e);
      counts.errors++;
      results.push({ id, status: 'failed', error: 'SkiledJob could not save this job.' });
    }
  }
  await recordRun(source.id, counts);
  return results;
}

/** One line a day in Admin -> Job collection -> Runs, not one per upload. */
async function recordRun(sourceId, counts) {
  const cols = Object.keys(counts), values = Object.values(counts);
  await em().tx(async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('ingest-run'), $1::int)", [sourceId]);
    const today = await c.query(
      `UPDATE collection_runs SET finished_at = now(), ${cols.map((k, i) => `${k} = ${k} + $${i + 2}`).join(', ')}
        WHERE id = (SELECT id FROM collection_runs WHERE source_id = $1 AND started_at >= date_trunc('day', now()) ORDER BY id DESC LIMIT 1)`, [sourceId, ...values]);
    if (!today.rowCount) {
      await c.query(
        `INSERT INTO collection_runs (source_id, kind, trigger, status, finished_at, message, ${cols.join(', ')})
         VALUES ($1, 'collect', 'manual', 'success', now(), 'Sent by the browser extension', ${cols.map((_, i) => `$${i + 2}`).join(', ')})`, [sourceId, ...values]);
    }
    await c.query('UPDATE job_sources SET last_run_at = now(), last_success_at = now(), consecutive_failures = 0, last_error = NULL WHERE id = $1', [sourceId]);
  });
}
