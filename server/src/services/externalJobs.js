import { db } from '../db.js';
import { config } from '../config.js';

/**
 * Dishwashing jobs from other job sites, imported through job-search APIs and stored in the Website project
 * (table external_jobs), apart from the jobs employers post here. Two sources, each used when its key is set:
 *
 *  - Jooble (JOOBLE_API_KEY, free at jooble.org/api/about): 100 requests a day per key (reset at midnight UTC),
 *    so each area is fetched at most once a day and this site stops at 90 requests a day.
 *    Listings link to Jooble's page for the job and are labelled "Jooble".
 *  - Adzuna (ADZUNA_APP_ID/ADZUNA_APP_KEY): its terms allow showing listings only on public pages, labelled
 *    "Adzuna" with a link to Adzuna. Fetched again after 12 hours.
 *
 * For both: a listing that stops appearing expires 3 days after it was last seen and is deleted; only the short
 * snippet the API returns is stored; no contact details (the APIs give none); people apply on the original ad.
 * Nothing is invented: with no key nothing is imported and the page says so.
 */
const KEEP_DAYS = 3;
const FETCH_KM = 80; // about 50 miles around the searched ZIP code
export const JOOBLE_DAILY_BUDGET = 90;

// Titles that are dishwashing work, and ones that only mention a dishwasher (appliance repair, sales...).
const WANT = /dish ?wash|dish ?machine|dish ?room|pot ?wash|kitchen porter|kitchen steward|steward(ing)? \/ dish|kitchen utility|utility (worker|porter)|\bdish (crew|staff|team|attendant|associate)/i;
const SKIP = /repair|technician|install|appliance (sales|tech)|engineer|manufactur|assembl|sales (associate|rep)|driver|delivery/i;

let override = null;
/** For tests: replace the API keys ({ keys: {appId, appKey}, jooble: 'key' }) and the HTTP fetch. */
export function setExternalSource(o) { override = o; }
const adzunaKeys = () => (override ? override.keys : config.adzuna) || {};
const joobleKey = () => (override ? override.jooble : config.jooble.apiKey) || '';
const http = () => override?.fetch ?? fetch;

const STATES = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE',
  'District of Columbia': 'DC', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA',
  Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN',
  Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ',
  'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR',
  Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT',
  Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY',
};

const clean = (s, max) => {
  const t = String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};
const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

const isDishTitle = t => WANT.test(t) && !SKIP.test(t);

/** One Adzuna result → one row, or null when it isn't a dishwashing job or can't be placed on the map. */
export function toRow(x) {
  const title = clean(x?.title, 200);
  if (!title || !isDishTitle(title)) return null;
  const lat = num(x.latitude), lng = num(x.longitude);
  if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  let url;
  try { url = new URL(String(x.redirect_url)); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const area = Array.isArray(x.location?.area) ? x.location.area : [];
  let min = num(x.salary_min), max = num(x.salary_max);
  // Hourly ads come through as small numbers; everything else is a yearly amount.
  const unit = (max ?? min) == null ? null : (max ?? min) < 200 ? 'hour' : 'year';
  if (min != null && max != null && min > max) [min, max] = [max, min];
  return {
    source_id: String(x.id), title, company: clean(x.company?.display_name, 200), snippet: clean(x.description, 1000),
    location_label: clean(x.location?.display_name, 200), state: STATES[area[1]] || null, city: clean(area[area.length - 1], 100),
    lat, lng, pay_min: min, pay_max: max, pay_unit: unit,
    pay_estimated: String(x.salary_is_predicted) === '1',
    employment_type: x.contract_time === 'part_time' ? 'part_time' : x.contract_time === 'full_time' ? 'full_time' : null,
    url: url.toString(), posted_at: x.created && !Number.isNaN(Date.parse(x.created)) ? new Date(x.created) : null,
  };
}

/** Ask Adzuna for dishwashing jobs around a ZIP code (up to 2 pages of 50). */
async function fetchAdzuna(zip) {
  const { appId, appKey } = adzunaKeys();
  const all = [];
  for (let page = 1; page <= 2; page++) {
    const q = new URLSearchParams({
      app_id: appId, app_key: appKey, results_per_page: '50', what_or: 'dishwasher dishwashers dishwashing',
      where: zip, distance: String(FETCH_KM), max_days_old: '30', sort_by: 'date', 'content-type': 'application/json',
    });
    const res = await http()(`https://api.adzuna.com/v1/api/jobs/us/search/${page}?${q}`, {
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Job search API answered ${res.status}`);
    const body = await res.json();
    const results = Array.isArray(body?.results) ? body.results : [];
    all.push(...results);
    if (results.length < 50) break;
  }
  return all.map(toRow).filter(Boolean);
}

/** "$16.5 - $19.5 per hour", "$35k per year"... → { min, max, unit }. */
export function parseSalary(text) {
  const s = String(text || '');
  const nums = [...s.matchAll(/\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/gi)].map(m => Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1)).filter(n => n > 0);
  if (!nums.length) return { min: null, max: null, unit: null };
  let [min, max = min] = nums;
  if (min > max) [min, max] = [max, min];
  const unit = /hour|hr\b/i.test(s) ? 'hour' : /year|annual|yr\b/i.test(s) ? 'year' : max < 200 ? 'hour' : max >= 10000 ? 'year' : null;
  return unit ? { min, max, unit } : { min: null, max: null, unit: null };
}

/**
 * One Jooble result → one row, or null when it isn't a dishwashing job, has no https link on jooble, or its
 * "City, ST" location isn't a US city we know (the point is that city's centre, so it is approximate).
 */
export async function joobleRow(x, places = new Map()) {
  const title = clean(x?.title, 200);
  if (!title || !isDishTitle(title)) return null;
  let url;
  try { url = new URL(String(x.link)); } catch { return null; }
  if (url.protocol !== 'https:' || !/(^|\.)jooble\.org$/.test(url.hostname)) return null;
  // The numeric id is larger than JavaScript numbers hold exactly; the job page's id in the link is exact.
  const id = /\/jdp\/(-?\d+)/.exec(url.pathname)?.[1];
  if (!id) return null;
  const m = /^\s*([^,]+?),\s*([A-Z]{2})\b/.exec(String(x.location || ''));
  if (!m) return null;
  const key = `${m[1].toLowerCase()}|${m[2]}`;
  if (!places.has(key)) {
    places.set(key, await db.website.one(
      'SELECT avg(lat)::float AS lat, avg(lng)::float AS lng, min(city) AS city, min(zip) AS zip FROM zip_codes WHERE lower(city)=lower($1) AND state=$2',
      [m[1], m[2]]));
  }
  const place = places.get(key);
  if (place?.lat == null) return null;
  const p = parseSalary(x.salary);
  const type = String(x.type || '').toLowerCase();
  return {
    source_id: id, title, company: clean(x.company, 200), snippet: clean(x.snippet, 1000),
    location_label: clean(x.location, 200), state: m[2], city: place.city, zip: place.zip, lat: place.lat, lng: place.lng,
    pay_min: p.min, pay_max: p.max, pay_unit: p.unit, pay_estimated: false,
    employment_type: /part/.test(type) ? 'part_time' : /full/.test(type) ? 'full_time' : null,
    url: url.toString(), posted_at: x.updated && !Number.isNaN(Date.parse(x.updated)) ? new Date(x.updated) : null,
  };
}

/** Count one Jooble request against today's budget (UTC day). False when today's budget is used up. */
async function spendJooble() {
  const r = await db.website.one(
    `INSERT INTO external_api_usage (source, day, requests) VALUES ('jooble', (now() AT TIME ZONE 'utc')::date, 1)
     ON CONFLICT (source, day) DO UPDATE SET requests = external_api_usage.requests + 1
       WHERE external_api_usage.requests < $1 RETURNING requests`, [JOOBLE_DAILY_BUDGET]);
  return !!r;
}

/** Ask Jooble for dishwashing jobs around a ZIP code's city: one request of up to 100 listings. */
async function fetchJooble(zip) {
  const z = await db.website.one('SELECT city, state FROM zip_codes WHERE zip=$1', [zip]);
  if (!z) return [];
  if (!(await spendJooble())) throw new Error('Daily Jooble request budget used up');
  const res = await http()(`https://jooble.org/api/${encodeURIComponent(joobleKey())}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ keywords: 'dishwasher', location: `${z.city}, ${z.state}`, radius: String(FETCH_KM), page: '1', ResultOnPage: '100' }),
  });
  if (!res.ok) throw new Error(res.status === 429 ? 'Jooble daily limit reached' : `Job search API answered ${res.status}`);
  const body = await res.json();
  const rows = [];
  const places = new Map();
  for (const x of Array.isArray(body?.jobs) ? body.jobs : []) { const r = await joobleRow(x, places); if (r) rows.push(r); }
  return rows;
}

/** The sources: name and link for labels, how often an area is fetched again, and whether listings may be shown
 * inside signed-in accounts (Adzuna's terms: public pages only). */
export const SOURCES = {
  jooble: { name: 'Jooble', url: 'https://jooble.org', refreshHours: 24, inAccounts: true, configured: () => !!joobleKey(), fetch: fetchJooble },
  adzuna: { name: 'Adzuna', url: 'https://www.adzuna.com', refreshHours: 12, inAccounts: false, configured: () => !!(adzunaKeys().appId && adzunaKeys().appKey), fetch: fetchAdzuna },
};
const active = () => Object.entries(SOURCES).filter(([, x]) => x.configured()).map(([k]) => k);
export const externalConfigured = () => active().length > 0;
/** Labels for the sources that are switched on. */
export const attributions = () => active().map(k => ({ id: k, name: SOURCES[k].name, url: SOURCES[k].url, inAccounts: SOURCES[k].inAccounts }));

const COLS = ['source_id', 'title', 'company', 'snippet', 'location_label', 'city', 'state', 'zip', 'lat', 'lng',
  'pay_min', 'pay_max', 'pay_unit', 'pay_estimated', 'employment_type', 'url', 'posted_at'];
/** Store what the API returned in one statement: new listings are added, ones seen again stay alive for another few days. */
async function store(source, rows) {
  const web = db.website;
  const seen = new Set(), list = [];
  for (const r of rows) {
    if (seen.has(r.source_id)) continue;
    seen.add(r.source_id);
    if (!r.zip) {
      // Nearest ZIP code, for the city/state/ZIP shown on the card.
      const z = await web.one(
        `SELECT zip, city, state FROM zip_codes WHERE lat BETWEEN $1-0.5 AND $1+0.5 AND lng BETWEEN $2-0.6 AND $2+0.6
          ORDER BY (lat-$1)*(lat-$1) + ((lng-$2)*cos(radians($1)))*((lng-$2)*cos(radians($1))) LIMIT 1`, [r.lat, r.lng]).catch(() => null);
      list.push({ ...r, zip: z?.zip || null, city: z?.city || r.city, state: z?.state || r.state });
    } else list.push(r);
  }
  if (!list.length) return 0;
  const vals = [source, KEEP_DAYS];
  const ph = list.map(r => `($1,${COLS.map(c => { vals.push(r[c] ?? null); return `$${vals.length}`; }).join(',')}, now() + make_interval(days => $2))`);
  await web.query(
    `INSERT INTO external_jobs (source, ${COLS.join(', ')}, expires_at) VALUES ${ph.join(',')}
     ON CONFLICT (source, source_id) DO UPDATE SET
       title=EXCLUDED.title, company=EXCLUDED.company, snippet=EXCLUDED.snippet, location_label=EXCLUDED.location_label,
       city=EXCLUDED.city, state=EXCLUDED.state, zip=EXCLUDED.zip, lat=EXCLUDED.lat, lng=EXCLUDED.lng,
       pay_min=EXCLUDED.pay_min, pay_max=EXCLUDED.pay_max, pay_unit=EXCLUDED.pay_unit, pay_estimated=EXCLUDED.pay_estimated,
       employment_type=EXCLUDED.employment_type, url=EXCLUDED.url, posted_at=EXCLUDED.posted_at,
       last_seen_at=now(), expires_at=EXCLUDED.expires_at`, vals);
  return list.length;
}

/**
 * Make sure an area's listings are fresh: for each source that is switched on, fetch the area if it was never
 * fetched or not within that source's refresh time. Areas are 3-digit ZIP prefixes, so nearby searches share one
 * fetch. Returns what happened, per source.
 */
export async function refreshArea(zip, { force = false } = {}) {
  if (!externalConfigured() || !/^\d{5}$/.test(zip)) return { fetched: false, reason: 'not_configured' };
  const out = {};
  for (const source of active()) out[source] = await refreshSource(source, zip, force);
  const all = Object.values(out);
  return { fetched: all.some(x => x.fetched), found: all.reduce((n, x) => n + (x.found || 0), 0), bySource: out,
    reason: all.find(x => !x.fetched)?.reason, error: all.find(x => x.error)?.error };
}

async function refreshSource(source, zip, force) {
  const { refreshHours, fetch: fetchRows } = SOURCES[source];
  const area = zip.slice(0, 3);
  const web = db.website;
  const last = await web.one('SELECT fetched_at FROM external_job_fetches WHERE area=$1 AND source=$2', [area, source]);
  await web.query(
    `INSERT INTO external_job_fetches (area, source, zip, fetched_at) VALUES ($1,$2,$3,'epoch')
     ON CONFLICT (area, source) DO UPDATE SET last_wanted_at=now()`, [area, source, zip]);
  const fresh = last && Date.now() - new Date(last.fetched_at).getTime() < refreshHours * 3600e3;
  if (fresh && !force) return { fetched: false, reason: 'fresh' };
  // Claim the refresh, so two visitors at once don't both call the API.
  const claim = await web.one(
    `UPDATE external_job_fetches SET fetched_at=now(), zip=$3 WHERE area=$1 AND source=$2
       AND ($4 OR fetched_at < now() - make_interval(hours => $5)) RETURNING area`, [area, source, zip, force, refreshHours]);
  if (!claim) return { fetched: false, reason: 'fresh' };
  try {
    const found = await store(source, await fetchRows(zip));
    await web.query('UPDATE external_job_fetches SET found=$3, error=NULL WHERE area=$1 AND source=$2', [area, source, found]);
    return { fetched: true, found };
  } catch (e) {
    // Let the next visitor try again in an hour.
    await web.query(
      `UPDATE external_job_fetches SET error=$3, fetched_at=now() - make_interval(hours => $4) WHERE area=$1 AND source=$2`,
      [area, source, String(e.message).slice(0, 300), refreshHours - 1]);
    return { fetched: false, reason: 'error', error: e.message };
  }
}

const R = 3958.8;
/** Stored listings within `radius` miles of a point, nearest first. */
export async function nearbyExternal({ lat, lng }, radius, limit = 50) {
  const dLat = radius / 69, dLng = radius / (69 * Math.max(0.2, Math.cos(lat * Math.PI / 180)));
  const rows = await db.website.many(
    `SELECT * FROM (
       SELECT e.*, ${R} * 2 * asin(sqrt(power(sin(radians(e.lat-$1)/2),2) + cos(radians($1))*cos(radians(e.lat))*power(sin(radians(e.lng-$2)/2),2))) AS distance_miles
         FROM external_jobs e
        WHERE NOT e.hidden AND e.expires_at > now() AND e.care_category='dishwashing' AND e.source = ANY($7)
          AND e.lat BETWEEN $1-$3 AND $1+$3 AND e.lng BETWEEN $2-$4 AND $2+$4) x
      WHERE distance_miles <= $5 ORDER BY distance_miles, posted_at DESC NULLS LAST LIMIT $6`,
    [lat, lng, dLat, dLng, radius, limit, active()]);
  return rows.map(externalOut);
}

export function externalOut(e) {
  return {
    id: `web-${e.id}`, source: SOURCES[e.source]?.name || e.source, sourceUrl: SOURCES[e.source]?.url, inAccounts: !!SOURCES[e.source]?.inAccounts, title: e.title, company: e.company, snippet: e.snippet,
    location: e.city ? { city: e.city, state: e.state, zip: e.zip } : null, locationLabel: e.location_label,
    mapPoint: { lat: e.lat, lng: e.lng, approximate: true },
    distanceMiles: e.distance_miles != null ? Math.round(e.distance_miles * 10) / 10 : null,
    pay: { min: e.pay_min != null ? Number(e.pay_min) : null, max: e.pay_max != null ? Number(e.pay_max) : null, unit: e.pay_unit || 'hour', estimated: e.pay_estimated },
    employmentType: e.employment_type, url: e.url, postedAt: e.posted_at,
  };
}

/** Maintenance: refresh areas people looked at in the last 3 days (a few per run), delete expired listings. */
export async function maintainExternal({ maxAreas = 5 } = {}) {
  const deleted = (await db.website.query('DELETE FROM external_jobs WHERE expires_at < now()')).rowCount;
  if (!externalConfigured()) return { deleted, refreshed: 0 };
  let refreshed = 0;
  for (const source of active()) {
    const areas = await db.website.many(
      `SELECT zip FROM external_job_fetches WHERE source=$1 AND last_wanted_at > now() - interval '3 days'
         AND fetched_at < now() - make_interval(hours => $2) ORDER BY last_wanted_at DESC LIMIT $3`, [source, SOURCES[source].refreshHours, maxAreas]);
    for (const a of areas) if ((await refreshSource(source, a.zip, false)).fetched) refreshed++;
  }
  return { deleted, refreshed };
}

// ---------------- Automatic search (set up by admins: Admin → Web job search) ----------------

/** The 40 big US cities searched by default (one ZIP code each). */
export const DEFAULT_AREAS = ['10001', '90012', '60614', '77002', '85004', '19103', '78205', '92101', '75201', '95113', '78701',
  '32202', '76102', '43215', '28202', '94103', '46204', '98101', '80202', '20001', '37203', '73102', '79901', '02108', '97204',
  '89101', '48226', '38103', '40202', '21202', '53202', '87102', '85701', '93721', '95814', '64105', '30303', '33130', '55401', '70112'];
export const AUTO_SEARCH_KEY = 'web_job_search';
export const AUTO_SEARCH_DEFAULT = { enabled: true, zips: DEFAULT_AREAS };

/** Today's requests per source (UTC day) and Jooble's daily budget. */
export async function apiUsageToday() {
  const rows = await db.website.many("SELECT source, requests FROM external_api_usage WHERE day = (now() AT TIME ZONE 'utc')::date");
  return { day: new Date().toISOString().slice(0, 10), bySource: Object.fromEntries(rows.map(r => [r.source, r.requests])), joobleBudget: JOOBLE_DAILY_BUDGET };
}

/**
 * Search many areas now: a few at a time, skipping areas searched within their source's refresh time unless
 * force is set, and starting no new area once `timeBudgetMs` has passed or the daily request budget is used up
 * (so it fits in one serverless call). Returns one result per area that was looked at, and the areas left over.
 */
export async function autoSearch(zips, { force = false, timeBudgetMs = 40000, concurrency = 4 } = {}) {
  const queue = [...new Set(zips)].filter(z => /^\d{5}$/.test(z));
  if (!externalConfigured()) return { results: [], skipped: queue, reason: 'not_configured' };
  const started = Date.now(), results = [];
  let stop = null;
  const worker = async () => {
    while (queue.length && !stop) {
      if (Date.now() - started > timeBudgetMs) { stop = 'time'; break; }
      const zip = queue.shift();
      const r = await refreshArea(zip, { force }).catch(e => ({ fetched: false, reason: 'error', error: e.message }));
      results.push({ zip, fetched: r.fetched, found: r.found || 0, reason: r.fetched ? null : r.reason, error: r.error || null });
      if (/budget|limit/i.test(r.error || '')) stop = 'budget';
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return { results, skipped: queue, reason: stop };
}

/** Per-area state for the admin page: last search, listings found, error, live listings now. */
export async function areaReport(zips) {
  const areas = [...new Set(zips.map(z => z.slice(0, 3)))];
  const [fetches, live, labels] = await Promise.all([
    db.website.many('SELECT area, source, zip, fetched_at, last_wanted_at, found, error FROM external_job_fetches ORDER BY last_wanted_at DESC LIMIT 500'),
    db.website.many(`SELECT left(zip, 3) AS area, count(*)::int AS n FROM external_jobs WHERE NOT hidden AND expires_at > now() AND zip IS NOT NULL GROUP BY 1`),
    db.website.many('SELECT zip, city, state FROM zip_codes WHERE zip = ANY($1)', [zips]),
  ]);
  const liveBy = new Map(live.map(x => [x.area, x.n])), label = new Map(labels.map(x => [x.zip, `${x.city}, ${x.state}`]));
  const list = zips.map(zip => {
    const f = fetches.filter(x => x.area === zip.slice(0, 3));
    const last = f.sort((a, b) => new Date(b.fetched_at) - new Date(a.fetched_at))[0];
    return { zip, label: label.get(zip) || null, auto: true, lastSearchedAt: last && new Date(last.fetched_at).getTime() > 0 ? last.fetched_at : null,
      found: last?.found ?? null, error: last?.error ?? null, liveListings: liveBy.get(zip.slice(0, 3)) || 0 };
  });
  // Areas searched because visitors looked there, not on the automatic list.
  const extra = fetches.filter(x => !areas.includes(x.area)).map(x => ({ zip: x.zip, label: null, auto: false,
    lastSearchedAt: new Date(x.fetched_at).getTime() > 0 ? x.fetched_at : null, found: x.found, error: x.error, liveListings: liveBy.get(x.area) || 0, lastWantedAt: x.last_wanted_at }));
  return { areas: list, visitors: extra.slice(0, 100) };
}
