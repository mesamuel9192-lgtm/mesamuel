// Search rules for members (enforced here, never trusted from the browser):
//  - Local only: job and candidate searches start from the member's own profile location. A ZIP code, device
//    coordinates, state or city sent by the browser are ignored, and the distance is capped at LOCAL_MAX_RADIUS.
//  - Daily limit: only while the Super Admin has the payment section switched on (services/payments.js). Then a job
//    seeker has FREE_SEARCHES_PER_DAY free job searches a day (UTC), unless they paid to unlock unlimited searches.
//    Paging, sorting and loading the map for a search already made are not new searches.
import crypto from 'node:crypto';
import { db } from '../db.js';
import { HttpError } from '../lib/http.js';
import { searchRadius } from './geo.js';
import { searchLimitActive, unlockedUntil, unlockOffer } from './payments.js';

export const LOCAL_MAX_RADIUS = 100;
export const FREE_SEARCHES_PER_DAY = 1;

const js = () => db.jobseeker;
const em = () => db.employer;

/** The member's own place: the location saved in their profile. Null when none is saved. */
export async function ownOrigin(user) {
  if (!user) return null;
  const sql = user.role === 'employer'
    ? 'SELECT l.lat, l.lng, l.zip, l.city, l.state FROM employer_profiles p JOIN locations l ON l.id = p.location_id WHERE p.user_id=$1'
    : 'SELECT l.lat, l.lng, l.zip, l.city, l.state FROM caregiver_profiles p JOIN locations l ON l.id = p.location_id WHERE p.user_id=$1';
  const row = await (user.role === 'employer' ? em() : js()).one(sql, [user.id]);
  return row?.lat != null ? { lat: Number(row.lat), lng: Number(row.lng), label: `${row.city}, ${row.state} ${row.zip || ''}`.trim() } : null;
}

/** Like ownOrigin, but a member without a saved location is told how to add one. */
export async function requireOwnOrigin(user) {
  const origin = await ownOrigin(user);
  if (!origin) {
    throw new HttpError(400, 'Add your ZIP code to your profile first. Searches show jobs and candidates near the place in your profile.', { code: 'needs_location' });
  }
  return origin;
}

/** The search filters without any place the browser sent: the place always comes from the profile. */
export function localQuery(q) {
  const { zip, lat, lng, state, city, ...rest } = q || {};
  return rest;
}

export async function localRadius(q) {
  return Math.min(await searchRadius(q), LOCAL_MAX_RADIUS);
}

// What makes two requests "the same search": every filter except paging, sort and display settings.
const NOT_PART_OF_SEARCH = new Set(['page', 'pageSize', 'sort', 'units', 'type', 'zip', 'lat', 'lng', 'state', 'city', '_']);
export function searchKey(q) {
  const parts = Object.entries(q || {})
    .filter(([k, v]) => !NOT_PART_OF_SEARCH.has(k) && v !== '' && v != null)
    .map(([k, v]) => [k, [].concat(v).map(String).sort().join(',')])
    .sort(([a], [b]) => a.localeCompare(b));
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

const today = () => new Date().toISOString().slice(0, 10);
const resetsAt = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return d.toISOString(); };

/** A job seeker's searching today: whether a limit applies, how much is used, a paid unlock and what paying offers. */
export async function searchQuota(user) {
  const [limitActive, until, offer] = await Promise.all([searchLimitActive(), unlockedUntil(user.id), unlockOffer()]);
  const row = await js().one('SELECT count(*)::int AS n FROM search_usage WHERE user_id=$1 AND day=$2', [user.id, today()]);
  const used = row?.n || 0;
  return { limitActive, limit: FREE_SEARCHES_PER_DAY, used, remaining: Math.max(0, FREE_SEARCHES_PER_DAY - used), resetsAt: resetsAt(), unlockedUntil: until, paidUnlock: offer };
}

/**
 * Count a job seeker's search. The same search again today (another page, another sort, the map) is free;
 * a new search after the free ones are used is refused with 429 (code search_limit). Other members are not limited.
 */
export async function useDailySearch(user, q) {
  if (user?.role !== 'caregiver') return;
  if (!(await searchLimitActive())) return;           // payment section off: searching is unlimited and free
  if (await unlockedUntil(user.id)) return;            // paid unlock still running
  const key = searchKey(q), day = today();
  await js().tx(async c => {
    // One at a time per member, so two searches sent together cannot both use the last free one.
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`search:${user.id}`]);
    const seen = await c.query('SELECT 1 FROM search_usage WHERE user_id=$1 AND day=$2 AND query_hash=$3', [user.id, day, key]);
    if (seen.rowCount) return;
    const n = (await c.query('SELECT count(*)::int AS n FROM search_usage WHERE user_id=$1 AND day=$2', [user.id, day])).rows[0].n;
    if (n >= FREE_SEARCHES_PER_DAY) {
      throw new HttpError(429, `You have used today's free job search. You get ${FREE_SEARCHES_PER_DAY} free search a day; the next one is available after midnight (UTC). You can still open the results of today's search, or unlock unlimited searches.`,
        { code: 'search_limit', quota: { limitActive: true, limit: FREE_SEARCHES_PER_DAY, used: n, remaining: 0, resetsAt: resetsAt() } });
    }
    await c.query('INSERT INTO search_usage (user_id, day, query_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [user.id, day, key]);
    // Old days are not needed.
    await c.query("DELETE FROM search_usage WHERE user_id=$1 AND day < $2::date - 7", [user.id, day]);
  });
}

