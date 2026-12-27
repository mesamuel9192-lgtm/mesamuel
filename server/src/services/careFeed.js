/**
 * Care Jobs from the CareJobs.Now standard XML feed (free, no key): https://carejobs.now/feeds/standard.xml
 *
 * The feed's own rules (https://carejobs.now/job-feed):
 *  - each listing links to the url the feed gives for it (kept exactly as given, tracking tags included);
 *  - pay is shown as the feed states it, naming CareJobs.Now as the source with a link;
 *  - read the whole file about once a day (it is rebuilt each morning, US time), with a streaming reader;
 *  - a complete file ends with </source>; if a copy stops short, keep what you had;
 *  - a reference number that is no longer in a complete file has closed;
 *  - the file is for this site only: it is never sold or passed on.
 *
 * Only caregiving jobs of the eight CARE_JOB_TYPES are imported, recognised from the listing's own title. Nothing
 * is invented: a job without a company, a known US city and state, or a link is skipped; pay, company, place and
 * description are the feed's own. Jobs are saved in the Employer project's jobs table (source_type 'aggregated'),
 * where the rest of the site already shows external listings, with a "Apply on the employer's site" link.
 */
import { db } from '../db.js';
import { sha256 } from '../lib/crypto.js';
import { htmlToText } from '../lib/text.js';

const em = () => db.employer;
export const FEED_URL = 'https://carejobs.now/feeds/standard.xml';
export const FEED_SITE = 'https://carejobs.now';
const USER_AGENT = 'SkiledJob care jobs import (+https://skiledjob.com)';

/** The eight care job types, in the order they are shown. */
export const CARE_JOB_TYPES = {
  caregiver: 'Caregiver',
  'home-health-aide': 'Home Health Aide',
  cna: 'CNA',
  'personal-care-assistant': 'Personal Care Assistant',
  'direct-support-professional': 'Direct Support Professional',
  'nursing-assistant': 'Nursing Assistant',
  housekeeper: 'Housekeeper',
  'companion-caregiver': 'Companion Caregiver',
};

// Title rules, most specific first: the first match names the job type.
const TYPE_RULES = [
  ['direct-support-professional', /\bdirect support (professional|specialist|staff|worker|associate)s?\b|\bDSPs?\b/i],
  ['home-health-aide', /\bhome health aides?\b|\bHHAs?\b/i],
  ['cna', /\bcertified nurs(e|ing) (assistant|aide)s?\b/i, /\bCNAs?\b/],   // "CNA" in capitals only
  ['nursing-assistant', /\bnurs(e|ing) (assistant|aide)s?\b|\bSTNAs?\b|\bGNAs?\b/i],
  ['personal-care-assistant', /\bpersonal care (assistant|aide|attendant|worker|provider)s?\b|\bPCAs?\b|\bpersonal attendants?\b/i],
  ['companion-caregiver', /\bcompanions?\b/i],
  ['housekeeper', /\bhousekeep(er|ers|ing)\b/i],
  ['caregiver', /\bcare ?givers?\b|\bhome care aides?\b|\bin-home aides?\b/i],
];
// Not a hands-on care job, even if a care job is named (managers, trainers, recruiters, nurses).
const NOT_CARE_WORK = /\b(manager|director|supervisor|coordinator|instructor|educator|recruiter|recruiting|scheduler|scheduling|administrator|trainer|teacher|payroll|billing|intake|marketing|sales|liaison|RN|LPN|LVN|registered nurse|licensed (practical|vocational) nurse|nurse practitioner|therapist|physician)s?\b/i;

/** The care job type a listing title names, or null. */
export function careJobType(title) {
  const t = String(title || '');
  if (!t || NOT_CARE_WORK.test(t)) return null;
  for (const [slug, ...res] of TYPE_RULES) if (res.some(re => re.test(t))) return slug;
  return null;
}

// ---------- XML ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
  return ENT[e.toLowerCase()] ?? m;
});
/** One field of a <job> element: CDATA or plain text, or null when absent/empty. */
export function field(xml, tag) {
  const open = xml.indexOf(`<${tag}>`);
  if (open === -1) return null;
  const start = open + tag.length + 2;
  const end = xml.indexOf(`</${tag}>`, start);
  if (end === -1) return null;
  let v = xml.slice(start, end);
  v = v.startsWith('<![CDATA[') ? v.slice(9, v.lastIndexOf(']]>') === -1 ? undefined : v.lastIndexOf(']]>')) : decode(v);
  v = v.trim();
  return v || null;
}

/**
 * Read the feed as a stream and call onJob(xml) for every <job> element. Returns { complete, builtAt }:
 * complete is true only when the file ended with </source>.
 */
export async function readJobs(stream, onJob, { signal } = {}) {
  const decoder = new TextDecoder('utf-8');
  let buf = '', builtAt = null, head = true;
  for await (const chunk of stream) {
    if (signal?.aborted) throw new Error('stopped: time limit');
    buf += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (head) {
      const j = buf.indexOf('<job>');
      if (j !== -1 || buf.length > 100_000) {
        const b = field(buf.slice(0, j === -1 ? undefined : j), 'lastBuildDate');
        builtAt = b && !Number.isNaN(Date.parse(b)) ? new Date(b) : null;
        head = false;
      }
    }
    let end;
    while ((end = buf.indexOf('</job>')) !== -1) {
      const start = buf.lastIndexOf('<job>', end);
      if (start !== -1) await onJob(buf.slice(start + 5, end));
      buf = buf.slice(end + 6);
    }
    if (buf.length > 20_000_000) throw new Error('A job in the feed is too large to read.');
  }
  buf += decoder.decode();
  return { complete: /<\/source>\s*$/.test(buf), builtAt };
}

// ---------- One listing ----------
const PERIOD = { hour: 'hour', hourly: 'hour', day: 'day', daily: 'day', week: 'week', weekly: 'week', month: 'month', monthly: 'month', year: 'year', yearly: 'year', annual: 'year', annually: 'year' };
const num = s => { const n = Number(String(s ?? '').replace(/[$,\s]/g, '')); return s != null && s !== '' && Number.isFinite(n) && n > 0 && n < 10_000_000 ? Math.round(n * 100) / 100 : null; };
const date = s => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);
const EMPLOYMENT = { fulltime: 'full_time', parttime: 'part_time', contract: 'contract', temporary: 'temporary', perdiem: 'occasional', internship: 'temporary' };

/**
 * A feed <job> as the values to save, or { skip: reason }. Only what the feed says: nothing is filled in.
 */
export function mapJob(xml) {
  const ref = field(xml, 'referencenumber');
  const title = field(xml, 'title');
  if (!ref || !title) return { skip: 'incomplete' };
  if ((field(xml, 'country') || 'US').toUpperCase() !== 'US') return { skip: 'not_us' };
  const type = careJobType(title);
  if (!type) return { skip: 'not_care' };
  const url = field(xml, 'url');
  const company = field(xml, 'company');
  const city = field(xml, 'city'), state = (field(xml, 'state') || '').toUpperCase();
  if (!url || !/^https:\/\/([a-z0-9-]+\.)*carejobs\.now\//i.test(url) || url.length > 2000) return { skip: 'no_link' };
  if (!company) return { skip: 'no_company' };
  if (!city || !/^[A-Z]{2}$/.test(state)) return { skip: 'no_place' };
  const description = htmlToText(field(xml, 'description') || '');
  if (!description) return { skip: 'no_description' };

  // Pay exactly as stated. Figures go into the pay filters only when they are per hour or per year, in US dollars.
  const salaryText = (field(xml, 'salary') || '').slice(0, 200) || null;
  const period = PERIOD[(field(xml, 'salaryperiod') || '').toLowerCase()] || null;
  const currency = (field(xml, 'salarycurrency') || 'USD').toUpperCase();
  let sMin = num(field(xml, 'salarymin')), sMax = num(field(xml, 'salarymax'));
  if (sMin != null && sMax != null && sMin > sMax) [sMin, sMax] = [sMax, sMin];
  const payable = currency === 'USD' && (period === 'hour' || period === 'year') && (sMin != null || sMax != null);
  const jobtype = (field(xml, 'jobtype') || '').toLowerCase().split(',')[0].replace(/[\s_-]/g, '');

  const v = {
    ref: ref.slice(0, 500), title: title.slice(0, 300), company: company.slice(0, 200), url, city: city.slice(0, 100), state,
    description, care_job_type: type, employment_type: EMPLOYMENT[jobtype] || 'not_stated',
    pay_min: payable ? sMin : null, pay_max: payable ? sMax : null, pay_unit: payable ? period : 'hour',
    salary_text: salaryText, salary_period: period, salary_min: sMin, salary_max: sMax, salary_currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD',
    posted_at: date(field(xml, 'date')), expires_at: date(field(xml, 'expirationdate')),
    is_remote: /remote/i.test(field(xml, 'remotetype') || ''),
  };
  v.content_hash = sha256(JSON.stringify([v.title, v.company, v.url, v.city, v.state, v.description, v.care_job_type, v.employment_type,
    v.salary_text, v.salary_period, v.salary_min, v.salary_max, v.salary_currency, v.posted_at, v.expires_at, v.is_remote]));
  return v;
}

// ---------- Places (Website project's ZIP list) ----------
const VARIANTS = [['st. ', 'saint '], ['st ', 'saint '], ['ft. ', 'fort '], ['mt. ', 'mount ']];
/** Spellings to try, best first: St. Louis / Saint Louis, Wilkes-Barre / Wilkes Barre, Toms River Township / Toms River. */
function cityNames(city) {
  const out = [city];
  const add = n => { if (n && !out.includes(n)) out.push(n); };
  const low = city.toLowerCase();
  for (const [short, long] of VARIANTS) {
    if (low.startsWith(short)) add(long + city.slice(short.length));
    if (low.startsWith(long)) add(short + city.slice(long.length));
  }
  for (const n of [...out]) {
    add(n.replace(/-/g, ' '));
    add(n.replace(/\s+(township|twp\.?)$/i, ''));
  }
  return out;
}

/** The most central ZIP of each city (keys "city|ST"); unknown cities map to null. Cached in `cache`. */
export async function places(keys, cache) {
  const todo = [...new Set(keys)].filter(k => !cache.has(k));
  if (!todo.length) return;
  const input = todo.flatMap(k => { const [city, state] = k.split('|'); return cityNames(city).map((name, pri) => ({ k, name, state, pri })); });
  const rows = await db.website.many(
    `WITH i AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(k text, name text, state text, pri int)),
          c AS (SELECT i.k, i.pri, z.zip, z.city, z.state, z.lat, z.lng FROM i JOIN zip_codes z ON z.state = i.state AND lower(z.city) = lower(i.name)),
          b AS (SELECT k, min(pri) AS pri FROM c GROUP BY k),
          c2 AS (SELECT c.* FROM c JOIN b USING (k, pri)),
          m AS (SELECT k, avg(lat) AS lat, avg(lng) AS lng FROM c2 GROUP BY k)
     SELECT DISTINCT ON (c2.k) c2.k, c2.zip, c2.city, c2.state, c2.lat, c2.lng
       FROM c2 JOIN m USING (k) ORDER BY c2.k, (c2.lat - m.lat) ^ 2 + (c2.lng - m.lng) ^ 2`, [JSON.stringify(input)]);
  for (const k of todo) cache.set(k, null);
  for (const r of rows) cache.set(r.k, { zip: r.zip, city: r.city, state: r.state, lat: r.lat, lng: r.lng });
}

/** Location rows (Employer project) for ZIP centres, shared by this source's jobs: zip -> location id. */
export async function locationIds(sourceId, list, cache) {
  const need = [...new Map(list.filter(p => !cache.has(p.zip)).map(p => [p.zip, p])).values()];
  if (!need.length) return;
  const found = await em().many(
    `SELECT DISTINCT ON (l.zip) l.zip, l.id FROM locations l JOIN jobs j ON j.location_id = l.id
      WHERE j.source_id = $1 AND l.precision = 'zip' AND l.zip = ANY($2) ORDER BY l.zip, l.id`, [sourceId, need.map(p => p.zip)]);
  for (const r of found) cache.set(r.zip.trim(), r.id);
  const add = need.filter(p => !cache.has(p.zip));
  if (!add.length) return;
  const made = await em().many(
    `INSERT INTO locations (zip, city, state, lat, lng, geog, public_lat, public_lng, public_geog, precision)
     SELECT zip, city, state, lat, lng, ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography,
            lat, lng, ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography, 'zip'
       FROM jsonb_to_recordset($1::jsonb) AS x(zip text, city text, state text, lat float8, lng float8)
     RETURNING id, zip`, [JSON.stringify(add)]);
  for (const r of made) cache.set(r.zip.trim(), r.id);
}

// ---------- Saving ----------
const COLS = `ext text, title text, description text, care_job_type text, employment_type text, pay_min numeric, pay_max numeric,
  pay_unit text, company text, url text, posted_at timestamptz, expires_at timestamptz, content_hash text, location_id bigint,
  salary_text text, salary_period text, salary_min numeric, salary_max numeric, salary_currency text, is_remote boolean, id uuid`;
const row = (v, locationId, id = null) => ({
  ext: v.ref, title: v.title, description: v.description, care_job_type: v.care_job_type, employment_type: v.employment_type,
  pay_min: v.pay_min, pay_max: v.pay_max, pay_unit: v.pay_unit, company: v.company, url: v.url, posted_at: v.posted_at,
  expires_at: v.expires_at, content_hash: v.content_hash, location_id: locationId, salary_text: v.salary_text,
  salary_period: v.salary_period, salary_min: v.salary_min, salary_max: v.salary_max, salary_currency: v.salary_currency,
  is_remote: v.is_remote, id,
});

/** Save one batch of mapped listings. Returns counts. */
async function saveBatch(sourceId, batch, caches) {
  const counts = { created: 0, updated: 0, unchanged: 0, duplicates: 0, skipped: 0 };
  // The same reference twice in one file: keep the last.
  const byRef = new Map(batch.map(v => [v.ref, v]));
  const list = [...byRef.values()];
  const existing = new Map((await em().many(
    `SELECT j.id, j.external_identifier, j.content_hash, j.status, l.zip FROM jobs j LEFT JOIN locations l ON l.id = j.location_id
      WHERE j.source_id = $1 AND j.external_identifier = ANY($2)`, [sourceId, list.map(v => v.ref)])).map(r => [r.external_identifier, r]));

  await places(list.filter(v => !existing.has(v.ref) || existing.get(v.ref).content_hash !== v.content_hash).map(v => `${v.city}|${v.state}`), caches.places);

  const same = [], changed = [], fresh = [];
  for (const v of list) {
    const e = existing.get(v.ref);
    if (e && e.content_hash === v.content_hash) { same.push(e.id); continue; }
    const place = caches.places.get(`${v.city}|${v.state}`);
    if (!place) { counts.skipped++; caches.skips.no_place = (caches.skips.no_place || 0) + 1; continue; }
    v.place = place;
    (e ? changed : fresh).push(v);
  }
  // Another source already lists the same job (same company, title, city and state): keep the one already here.
  if (fresh.length) {
    const dupes = await em().many(
      `SELECT DISTINCT ON (x.ext) x.ext, j.id
         FROM jsonb_to_recordset($1::jsonb) AS x(ext text, company text, title text, city text, state text)
         JOIN jobs j ON lower(j.company_name) = lower(x.company) AND lower(j.title) = lower(x.title)
         JOIN locations l ON l.id = j.location_id AND lower(l.city) = lower(x.city) AND l.state = x.state
        WHERE j.source_type = 'aggregated' AND j.source_id <> $2 AND j.status IN ('published', 'pending_approval')`,
      [JSON.stringify(fresh.map(v => ({ ext: v.ref, company: v.company, title: v.title, city: v.place.city, state: v.place.state }))), sourceId]);
    if (dupes.length) {
      const d = new Map(dupes.map(r => [r.ext, r.id]));
      await em().query(
        `INSERT INTO job_duplicates (source_id, external_identifier, title, original_job_url, duplicate_of, rule)
         SELECT $1, x.ext, x.title, x.url, x.dup, 'same_company_title_location' FROM jsonb_to_recordset($2::jsonb) AS x(ext text, title text, url text, dup uuid)
         ON CONFLICT (source_id, external_identifier) DO UPDATE SET duplicate_of = EXCLUDED.duplicate_of, detected_at = now()`,
        [sourceId, JSON.stringify(fresh.filter(v => d.has(v.ref)).map(v => ({ ext: v.ref, title: v.title, url: v.url, dup: d.get(v.ref) })))]);
      counts.duplicates += d.size;
      for (let i = fresh.length - 1; i >= 0; i--) if (d.has(fresh[i].ref)) fresh.splice(i, 1);
    }
  }
  await locationIds(sourceId, [...changed, ...fresh].map(v => v.place), caches.locations);

  if (same.length) {
    // Still listed: seen today; reopen a listing an earlier run closed (never one an admin rejected).
    await em().query(
      `UPDATE jobs SET last_seen_at = now(), last_verified_at = now(),
              verification_status = CASE WHEN status = 'rejected' THEN verification_status ELSE 'active' END,
              status = CASE WHEN status = 'expired' AND verification_status IN ('unavailable', 'expired') THEN 'published'::job_status ELSE status END,
              published_at = CASE WHEN status = 'expired' AND verification_status IN ('unavailable', 'expired') THEN now() ELSE published_at END
        WHERE id = ANY($1)`, [same]);
    counts.unchanged += same.length;
  }
  if (changed.length) {
    await em().query(
      `UPDATE jobs j SET title = x.title, description = x.description, care_job_type = x.care_job_type, employment_type = x.employment_type,
              pay_min = x.pay_min, pay_max = x.pay_max, pay_unit = x.pay_unit, company_name = x.company,
              application_url = x.url, original_job_url = x.url, posted_at = coalesce(x.posted_at, j.posted_at), expires_at = x.expires_at,
              content_hash = x.content_hash, location_id = x.location_id, salary_text = x.salary_text, salary_period = x.salary_period,
              salary_min = x.salary_min, salary_max = x.salary_max, salary_currency = x.salary_currency, is_remote = x.is_remote,
              last_seen_at = now(), last_verified_at = now(), updated_at = now(),
              verification_status = CASE WHEN j.status = 'rejected' THEN j.verification_status ELSE 'active' END,
              status = CASE WHEN j.status = 'expired' THEN 'published'::job_status ELSE j.status END,
              published_at = CASE WHEN j.status = 'expired' THEN now() ELSE j.published_at END
         FROM jsonb_to_recordset($1::jsonb) AS x(${COLS})
        WHERE j.id = x.id`, [JSON.stringify(changed.map(v => row(v, caches.locations.get(v.place.zip), existing.get(v.ref).id)))]);
    counts.updated += changed.length;
  }
  if (fresh.length) {
    await em().tx(async c => {
      const made = await c.query(
        `INSERT INTO jobs (title, description, care_category, care_job_type, employment_type, pay_min, pay_max, pay_unit, schedule, status,
                           location_id, published_at, source_type, application_type, source_id, external_identifier, company_name, category,
                           country, application_url, original_job_url, posted_at, expires_at, last_seen_at, last_verified_at,
                           verification_status, content_hash, salary_text, salary_period, salary_min, salary_max, salary_currency, is_remote)
         SELECT x.title, x.description, 'other', x.care_job_type, x.employment_type, x.pay_min, x.pay_max, x.pay_unit, '{}', 'published',
                x.location_id, now(), 'aggregated', 'external', $2, x.ext, x.company, NULL,
                'US', x.url, x.url, x.posted_at, x.expires_at, now(), now(),
                'active', x.content_hash, x.salary_text, x.salary_period, x.salary_min, x.salary_max, x.salary_currency, x.is_remote
           FROM jsonb_to_recordset($1::jsonb) AS x(${COLS})
         ON CONFLICT (source_id, external_identifier) WHERE source_id IS NOT NULL DO NOTHING
         RETURNING id`, [JSON.stringify(fresh.map(v => row(v, caches.locations.get(v.place.zip)))), sourceId]);
      if (made.rows.length) {
        await c.query(`INSERT INTO job_status_history (job_id, to_status, note) SELECT unnest($1::uuid[]), 'published', 'imported from the CareJobs.Now feed'`,
          [made.rows.map(r => r.id)]);
      }
      counts.created += made.rows.length;
    });
  }
  return counts;
}

// ---------- A run ----------
export async function feedSource() {
  return em().one("SELECT * FROM job_sources WHERE kind = 'xml_feed' AND identifier = $1", [FEED_URL]);
}

/** Start a run unless one is already going. Returns the run id, or null when another run is in progress. */
async function startRun(sourceId, trigger) {
  return em().tx(async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('carejobs-feed'))");
    await c.query(`UPDATE collection_runs SET status = 'failed', finished_at = now(), message = coalesce(message, 'Stopped before it finished.')
                    WHERE source_id = $1 AND status = 'running' AND started_at < now() - interval '10 minutes'`, [sourceId]);
    const busy = await c.query("SELECT 1 FROM collection_runs WHERE source_id = $1 AND status = 'running'", [sourceId]);
    if (busy.rows.length) return null;
    const r = await c.query("INSERT INTO collection_runs (source_id, kind, trigger, status) VALUES ($1, 'collect', $2, 'running') RETURNING id", [sourceId, trigger]);
    return r.rows[0].id;
  });
}

/** Close listings that are no longer in a complete file, and those past the expiry date the feed gave. */
async function closeGone(sourceId, runStart) {
  const gone = await em().many(
    `UPDATE jobs SET status = 'expired', verification_status = 'unavailable', verification_note = 'No longer in the CareJobs.Now feed (closed)',
            last_verified_at = now(), updated_at = now()
      WHERE source_id = $1 AND status IN ('published', 'pending_approval') AND (last_seen_at IS NULL OR last_seen_at < $2)
      RETURNING id`, [sourceId, runStart]);
  const past = await em().many(
    `UPDATE jobs SET status = 'expired', verification_status = 'expired', verification_note = 'Past the expiry date in the feed', updated_at = now()
      WHERE source_id = $1 AND status IN ('published', 'pending_approval') AND expires_at <= now()
      RETURNING id`, [sourceId]);
  const ids = [...gone, ...past].map(r => r.id);
  if (ids.length) {
    await em().query("INSERT INTO job_status_history (job_id, from_status, to_status, note) SELECT unnest($1::uuid[]), 'published', 'expired', 'closed at CareJobs.Now'", [ids]);
  }
  return ids.length;
}

/**
 * Fetch the feed and bring the saved care jobs up to date. One run at a time.
 * options: trigger ('manual' | 'schedule'), deadlineMs (stop before the function's time limit), fetchImpl/stream (tests).
 */
export async function runCareFeed({ trigger = 'schedule', deadlineMs = null, fetchImpl = fetch, force = false } = {}) {
  const source = await feedSource();
  if (!source) return { ok: false, status: 'failed', message: 'The CareJobs.Now source is missing. Run the database migrations.' };
  if (!source.enabled && trigger === 'schedule') return { ok: true, status: 'skipped', message: 'The CareJobs.Now source is turned off.' };
  const runId = await startRun(source.id, trigger);
  if (!runId) return { ok: false, status: 'busy', message: 'A fetch is already running. Try again in a few minutes.' };

  const runStart = (await em().one('SELECT started_at FROM collection_runs WHERE id = $1', [runId])).started_at;
  const counts = { fetched: 0, created: 0, updated: 0, unchanged: 0, duplicates: 0, skipped: 0, closed: 0, errors: 0 };
  const caches = { places: new Map(), locations: new Map(), skips: {} };
  const abort = new AbortController();
  const timer = deadlineMs ? setTimeout(() => abort.abort(), deadlineMs) : null;
  let status = 'success', message = null, builtAt = null, complete = false, notModified = false;
  const cfg = source.config || {};
  try {
    const headers = { 'User-Agent': USER_AGENT, Accept: 'application/xml' };
    // The file has an ETag: when it has not changed since the last complete read, nothing needs downloading.
    if (!force && cfg.etag && source.last_success_at) headers['If-None-Match'] = cfg.etag;
    const res = await fetchImpl(source.identifier, { headers, redirect: 'follow', signal: abort.signal });
    if (res.status === 304) {
      notModified = true;
      await em().query("UPDATE jobs SET last_seen_at = now() WHERE source_id = $1 AND status = 'published'", [source.id]);
      message = 'The feed has not changed since the last fetch.';
    } else {
      if (!res.ok || !res.body) throw new Error(`The feed answered HTTP ${res.status}.`);
      let batch = [];
      const flush = async () => {
        if (!batch.length) return;
        const b = batch; batch = [];
        const c = await saveBatch(source.id, b, caches);
        for (const k of Object.keys(c)) counts[k] += c[k];
      };
      const result = await readJobs(res.body, async xml => {
        counts.fetched++;
        const v = mapJob(xml);
        if (v.skip) { if (v.skip !== 'not_care' && v.skip !== 'not_us') { counts.skipped++; caches.skips[v.skip] = (caches.skips[v.skip] || 0) + 1; } return; }
        batch.push(v);
        if (batch.length >= 500) await flush();
      }, { signal: abort.signal });
      await flush();
      complete = result.complete; builtAt = result.builtAt;
      if (!complete) {
        status = 'partial';
        message = 'The feed file stopped short (no closing tag). Saved listings were kept; nothing was closed.';
      } else {
        // Closing guard: a complete file that suddenly lists far fewer care jobs is more likely a feed problem.
        const open = (await em().one("SELECT count(*)::int AS n FROM jobs WHERE source_id = $1 AND status = 'published'", [source.id])).n;
        const seen = (await em().one('SELECT count(*)::int AS n FROM jobs WHERE source_id = $1 AND last_seen_at >= $2', [source.id, runStart])).n;
        if (open > 200 && seen < open * 0.5) {
          status = 'partial';
          message = `Only ${seen} of ${open} open care jobs are still in the feed. Nothing was closed; this is checked again on the next fetch.`;
        } else {
          counts.closed = await closeGone(source.id, runStart);
        }
      }
      const etag = res.headers.get('etag');
      if (complete && etag) await em().query("UPDATE job_sources SET config = config || jsonb_build_object('etag', $2::text) WHERE id = $1", [source.id, etag]);
    }
    if (builtAt) await em().query("UPDATE job_sources SET config = config || jsonb_build_object('feedBuiltAt', $2::text) WHERE id = $1", [source.id, builtAt.toISOString()]);
  } catch (e) {
    status = counts.created + counts.updated + counts.unchanged > 0 ? 'partial' : 'failed';
    message = abort.signal.aborted ? 'Stopped at the time limit before the end of the feed. Saved listings were kept; nothing was closed.' : String(e.message || e).slice(0, 500);
    counts.errors++;
    await em().query("INSERT INTO collection_errors (run_id, source_id, stage, message) VALUES ($1, $2, 'fetch', $3)", [runId, source.id, message]).catch(() => {});
  } finally {
    if (timer) clearTimeout(timer);
  }
  const skips = Object.entries(caches.skips).map(([k, n]) => `${n} ${k.replace('_', ' ')}`).join(', ');
  if (skips && !message) message = `Skipped: ${skips}.`;
  else if (skips) message += ` Skipped: ${skips}.`;
  await em().query(
    `UPDATE collection_runs SET status = $2, finished_at = now(), fetched = $3, created = $4, updated = $5, unchanged = $6, duplicates = $7,
            skipped = $8, closed = $9, errors = $10, message = $11 WHERE id = $1`,
    [runId, status, counts.fetched, counts.created, counts.updated, counts.unchanged, counts.duplicates, counts.skipped, counts.closed, counts.errors, message]);
  const ok = status === 'success' || notModified;
  await em().query(
    `UPDATE job_sources SET last_run_at = now(), last_success_at = CASE WHEN $2 THEN now() ELSE last_success_at END,
            consecutive_failures = CASE WHEN $2 THEN 0 ELSE consecutive_failures + 1 END, last_error = CASE WHEN $2 THEN NULL ELSE $3 END,
            next_run_at = now() + make_interval(hours => interval_hours), updated_at = now() WHERE id = $1`, [source.id, ok, message]);
  return { ok, status, runId, notModified, complete, feedBuiltAt: builtAt, message, ...counts };
}

/** What the admin page shows: last successful fetch, the last run's counts, open care jobs by type. */
export async function careFeedStatus() {
  const s = await feedSource();
  if (!s) return { installed: false };
  const [last, lastOk, open, byType] = await Promise.all([
    em().one('SELECT * FROM collection_runs WHERE source_id = $1 ORDER BY started_at DESC LIMIT 1', [s.id]),
    em().one("SELECT * FROM collection_runs WHERE source_id = $1 AND status = 'success' ORDER BY started_at DESC LIMIT 1", [s.id]),
    em().one("SELECT count(*)::int AS n FROM jobs WHERE source_id = $1 AND status = 'published'", [s.id]),
    em().many("SELECT care_job_type AS type, count(*)::int AS n FROM jobs WHERE source_id = $1 AND status = 'published' GROUP BY 1", [s.id]),
  ]);
  const run = r => r && {
    id: r.id, trigger: r.trigger, status: r.status, startedAt: r.started_at, finishedAt: r.finished_at, fetched: r.fetched,
    created: r.created, updated: r.updated, unchanged: r.unchanged, duplicates: r.duplicates, skipped: r.skipped, closed: r.closed, message: r.message,
  };
  const counts = Object.fromEntries(byType.map(r => [r.type, r.n]));
  return {
    installed: true, sourceId: s.id, enabled: s.enabled, feedUrl: s.identifier, lastSuccessAt: s.last_success_at, lastRunAt: s.last_run_at,
    lastError: s.last_error, feedBuiltAt: s.config?.feedBuiltAt || null, running: last?.status === 'running',
    lastRun: run(last), lastSuccessfulRun: run(lastOk), openJobs: open.n,
    byType: Object.entries(CARE_JOB_TYPES).map(([slug, name]) => ({ slug, name, count: counts[slug] || 0 })),
  };
}
