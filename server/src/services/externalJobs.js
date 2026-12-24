import { db } from '../db.js';
import { config } from '../config.js';

/**
 * Dishwashing jobs from other job sites, imported through Adzuna's job-search API and stored in the
 * Website project (table external_jobs), apart from the jobs employers post here.
 *
 * Rules that come from Adzuna's API terms, and from this site's own:
 *  - Shown only on public pages (no sign-in): showing them behind a login needs a commercial licence.
 *  - Every listing is labelled "Adzuna" with a link to Adzuna, and links to the original ad. People apply there.
 *  - Kept fresh: an area is fetched again after 12 hours when someone looks at it; a listing that stops
 *    appearing expires 3 days after it was last seen, and expired listings are deleted.
 *  - Only the short snippet the API returns is stored. No contact details: the API gives none.
 *  - Nothing is invented: with no API key nothing is imported and the page says so.
 */
const SOURCE = 'adzuna';
const REFRESH_HOURS = 12;
const KEEP_DAYS = 3;
const FETCH_KM = 80; // about 50 miles around the searched ZIP code
export const ATTRIBUTION = { name: 'Adzuna', url: 'https://www.adzuna.com' };

// Titles that are dishwashing work, and ones that only mention a dishwasher (appliance repair, sales...).
const WANT = /dish ?wash|dish ?machine|dish ?room|pot ?wash|kitchen porter|kitchen steward|steward(ing)? \/ dish|kitchen utility|utility (worker|porter)|\bdish (crew|staff|team|attendant|associate)/i;
const SKIP = /repair|technician|install|appliance (sales|tech)|engineer|manufactur|assembl|sales (associate|rep)|driver|delivery/i;

let override = null;
/** For tests: replace the API keys and the HTTP fetch. */
export function setExternalSource(o) { override = o; }
const keys = () => override?.keys ?? config.adzuna;
const http = () => override?.fetch ?? fetch;
export const externalConfigured = () => !!(keys()?.appId && keys()?.appKey);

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

/** One API result → one row, or null when it isn't a dishwashing job or can't be placed on the map. */
export function toRow(x) {
  const title = clean(x?.title, 200);
  if (!title || !WANT.test(title) || SKIP.test(title)) return null;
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

/** Ask the API for dishwashing jobs around a ZIP code (up to 2 pages of 50). */
async function fetchFromApi(zip) {
  const { appId, appKey } = keys();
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
  return all;
}

/** Store what the API returned: new listings are added, ones seen again stay alive for another few days. */
async function store(rows) {
  const web = db.website;
  let n = 0;
  for (const r of rows) {
    // Nearest ZIP code, for the city/state/ZIP shown on the card.
    const z = await web.one(
      `SELECT zip, city, state FROM zip_codes WHERE lat BETWEEN $1-0.5 AND $1+0.5 AND lng BETWEEN $2-0.6 AND $2+0.6
        ORDER BY (lat-$1)*(lat-$1) + ((lng-$2)*cos(radians($1)))*((lng-$2)*cos(radians($1))) LIMIT 1`, [r.lat, r.lng]).catch(() => null);
    await web.query(
      `INSERT INTO external_jobs (source, source_id, title, company, snippet, location_label, city, state, zip, lat, lng,
                                  pay_min, pay_max, pay_unit, pay_estimated, employment_type, url, posted_at, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18, now() + make_interval(days => $19))
       ON CONFLICT (source, source_id) DO UPDATE SET
         title=EXCLUDED.title, company=EXCLUDED.company, snippet=EXCLUDED.snippet, location_label=EXCLUDED.location_label,
         city=EXCLUDED.city, state=EXCLUDED.state, zip=EXCLUDED.zip, lat=EXCLUDED.lat, lng=EXCLUDED.lng,
         pay_min=EXCLUDED.pay_min, pay_max=EXCLUDED.pay_max, pay_unit=EXCLUDED.pay_unit, pay_estimated=EXCLUDED.pay_estimated,
         employment_type=EXCLUDED.employment_type, url=EXCLUDED.url, posted_at=EXCLUDED.posted_at,
         last_seen_at=now(), expires_at=EXCLUDED.expires_at`,
      [SOURCE, r.source_id, r.title, r.company, r.snippet, r.location_label, z?.city || r.city, z?.state || r.state, z?.zip || null,
        r.lat, r.lng, r.pay_min, r.pay_max, r.pay_unit, r.pay_estimated, r.employment_type, r.url, r.posted_at, KEEP_DAYS]);
    n++;
  }
  return n;
}

/**
 * Make sure an area's listings are fresh: fetch it if it was never fetched or not in the last 12 hours.
 * Areas are 3-digit ZIP prefixes, so nearby searches share one fetch. Returns what happened.
 */
export async function refreshArea(zip, { force = false } = {}) {
  if (!externalConfigured() || !/^\d{5}$/.test(zip)) return { fetched: false, reason: 'not_configured' };
  const area = zip.slice(0, 3);
  const web = db.website;
  const last = await web.one('SELECT fetched_at, error FROM external_job_fetches WHERE area=$1 AND source=$2', [area, SOURCE]);
  await web.query(
    `INSERT INTO external_job_fetches (area, source, zip, fetched_at) VALUES ($1,$2,$3,'epoch')
     ON CONFLICT (area, source) DO UPDATE SET last_wanted_at=now()`, [area, SOURCE, zip]);
  const fresh = last && Date.now() - new Date(last.fetched_at).getTime() < REFRESH_HOURS * 3600e3;
  if (fresh && !force) return { fetched: false, reason: 'fresh' };
  // Claim the refresh, so two visitors at once don't both call the API.
  const claim = await web.one(
    `UPDATE external_job_fetches SET fetched_at=now(), zip=$3 WHERE area=$1 AND source=$2
       AND ($4 OR fetched_at < now() - make_interval(hours => $5)) RETURNING area`, [area, SOURCE, zip, force, REFRESH_HOURS]);
  if (!claim) return { fetched: false, reason: 'fresh' };
  try {
    const rows = (await fetchFromApi(zip)).map(toRow).filter(Boolean);
    const found = await store(rows);
    await web.query('UPDATE external_job_fetches SET found=$3, error=NULL WHERE area=$1 AND source=$2', [area, SOURCE, found]);
    return { fetched: true, found };
  } catch (e) {
    // Let the next visitor try again in an hour instead of 12.
    await web.query(
      `UPDATE external_job_fetches SET error=$3, fetched_at=now() - make_interval(hours => $4) WHERE area=$1 AND source=$2`,
      [area, SOURCE, String(e.message).slice(0, 300), REFRESH_HOURS - 1]);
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
        WHERE NOT e.hidden AND e.expires_at > now() AND e.care_category='dishwashing'
          AND e.lat BETWEEN $1-$3 AND $1+$3 AND e.lng BETWEEN $2-$4 AND $2+$4) x
      WHERE distance_miles <= $5 ORDER BY distance_miles, posted_at DESC NULLS LAST LIMIT $6`,
    [lat, lng, dLat, dLng, radius, limit]);
  return rows.map(externalOut);
}

export function externalOut(e) {
  return {
    id: `web-${e.id}`, source: ATTRIBUTION.name, title: e.title, company: e.company, snippet: e.snippet,
    location: e.city ? { city: e.city, state: e.state, zip: e.zip } : null, locationLabel: e.location_label,
    mapPoint: { lat: e.lat, lng: e.lng, approximate: true },
    distanceMiles: e.distance_miles != null ? Math.round(e.distance_miles * 10) / 10 : null,
    pay: { min: e.pay_min != null ? Number(e.pay_min) : null, max: e.pay_max != null ? Number(e.pay_max) : null, unit: e.pay_unit || 'hour', estimated: e.pay_estimated },
    employmentType: e.employment_type, url: e.url, postedAt: e.posted_at,
  };
}

/** Maintenance: refresh areas people looked at in the last 3 days (a few per run), delete expired listings. */
export async function maintainExternal({ maxAreas = 10 } = {}) {
  const deleted = (await db.website.query('DELETE FROM external_jobs WHERE expires_at < now()')).rowCount;
  if (!externalConfigured()) return { deleted, refreshed: 0 };
  const areas = await db.website.many(
    `SELECT zip FROM external_job_fetches WHERE source=$1 AND last_wanted_at > now() - interval '3 days'
       AND fetched_at < now() - make_interval(hours => $2) ORDER BY last_wanted_at DESC LIMIT $3`, [SOURCE, REFRESH_HOURS, maxAreas]);
  let refreshed = 0;
  for (const a of areas) if ((await refreshArea(a.zip)).fetched) refreshed++;
  return { deleted, refreshed };
}
