/**
 * Search and recommendations across projects.
 *  - Jobs, applications and invitations: Employer project.
 *  - Caregiver profiles and points: Job Seeker project.
 *  - Weights and map settings: Website project.
 * Distances use PostGIS inside the project that holds the rows being searched; the other side's point is passed
 * in as plain coordinates. All scores are computed here, never taken from the browser.
 */
import { db } from '../db.js';
import { config } from '../config.js';
import { METERS_PER_MILE, placeFilter } from './geo.js';
import { CARE_JOB_TYPES } from './careFeed.js';
import { JOB_CARD_SQL, CAREGIVER_CARD_SQL, caregiverCard, attachRatings } from './present.js';
import { scoreMatch, getWeights } from './matching.js';
import { getSetting } from './settings.js';
import { notify } from './notify.js';
import { matchCards, matchEmail } from './matchEmail.js';
import { background } from '../lib/background.js';
import { CARE_CATEGORIES, EMPLOYMENT_TYPES, JOB_SEARCH_TYPES, DAYS } from '../lib/http.js';

const em = () => db.employer, js = () => db.jobseeker;

export const JOB_FROM = `
  FROM jobs j
  LEFT JOIN users eu ON eu.id = j.employer_id
  LEFT JOIN employer_profiles ep ON ep.user_id = j.employer_id
  LEFT JOIN job_sources src ON src.id = j.source_id
  LEFT JOIN job_categories jc ON jc.slug = j.category
  LEFT JOIN locations l ON l.id = j.location_id`;
/** Whether any listing has another place (checked at most once a minute): search skips that part while none has. */
let placesSeen = { at: 0, any: false };
async function hasJobPlaces() {
  if (Date.now() - placesSeen.at > 60e3) {
    const r = await em().one('SELECT EXISTS (SELECT 1 FROM job_places) AS any').catch(() => ({ any: false }));
    placesSeen = { at: Date.now(), any: r.any };
  }
  return placesSeen.any;
}
/** Call after adding a place to a listing, so this server's next search sees it. */
export const jobPlacesChanged = () => { placesSeen = { at: 0, any: false }; };
/** The same, with l = one of the listing's other places (job_places), for search. */
const JOB_FROM_PLACES = JOB_FROM.replace('LEFT JOIN locations l ON l.id = j.location_id',
  'JOIN job_places jp ON jp.job_id = j.id JOIN locations l ON l.id = jp.location_id');

/**
 * A job is open to the public when published and its deadline hasn't passed, and
 *  - direct employer jobs: the employer's account is active;
 *  - external listings: the source still lists it (not unavailable or expired) and it hasn't reached its expiry date.
 */
// A ghost account's jobs (services/ghost.js) are never open to the public: only invited members see them.
export const OPEN_JOB = `j.status='published' AND (j.deadline IS NULL OR j.deadline >= current_date)
  AND ((j.source_type='employer' AND eu.status='active' AND eu.is_ghost IS NOT TRUE)
    OR (j.source_type='aggregated' AND j.verification_status IN ('active','unverified') AND (j.expires_at IS NULL OR j.expires_at > now())))`;

/** The same rule for a row already loaded with JOB_CARD_SQL. */
export function jobIsOpen(r) {
  if (!r || r.status !== 'published') return false;
  if (r.deadline && r.deadline < new Date().toISOString().slice(0, 10)) return false;
  if (r.source_type === 'aggregated') return ['active', 'unverified'].includes(r.listing_status) && (!r.expires_at || new Date(r.expires_at) > new Date());
  return r.emp_status === 'active';
}

export const getJobRow = id => em().one(`SELECT ${JOB_CARD_SQL}, j.moderation_note, j.location_id ${JOB_FROM} WHERE j.id=$1`, [id]);

/** Published jobs (Employer project) near a point, with optional filters. */
/** Family caregiving work: the Care Jobs section, kept out of Special Jobs. */
const CARE_JOB_TYPE_SLUGS = Object.keys(CARE_JOB_TYPES);
const FAMILY_CARE = ['child-care', 'senior-care', 'adult-care', 'pet-care', 'tutoring'];
/** A card without the long texts, for the searches that show many short cards (they can be megabytes for 500 jobs). */
const JOB_CARD_LIGHT = JOB_CARD_SQL.replace(/\bj\.(description|responsibilities|benefits)\b/g, 'NULL::text AS $1');
/** Lowest listed pay per hour (yearly pay over 2,080 hours), or NULL when the job gives no pay. */
const HOURLY_LOW = "(CASE WHEN j.pay_unit='year' THEN coalesce(j.pay_min, j.pay_max)/2080 ELSE coalesce(j.pay_min, j.pay_max) END)";
export async function searchJobs(q, { origin, radius, limit = 300, excludeAppliedBy = null, light = false }) {
  const params = [origin.lng, origin.lat, radius * METERS_PER_MILE];
  const where = [OPEN_JOB];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
  // Location: a chosen state (and city) replaces the distance limit; otherwise jobs within the radius.
  const place = placeFilter(q);
  if (place) {
    where.push('$3::float8 IS NOT NULL');   // the radius is not used here, but its parameter must still be typed
    add('l.state = ?', place.state);
    if (place.city) add('lower(l.city) = lower(?)', place.city);
  } else where.push('ST_DWithin(l.public_geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, $3)');
  // Care job types (Caregiver, CNA, Home Health Aide...), set from the listing's own title.
  const careTypes = [].concat(q.careJobType || []).flatMap(c => String(c).split(',')).filter(c => CARE_JOB_TYPE_SLUGS.includes(c));
  // Housekeeper also covers housekeeping jobs posted here (the same work; the feed itself has none).
  if (careTypes.length) {
    params.push(careTypes);
    where.push(`(j.care_job_type = ANY($${params.length}) OR ('housekeeper' = ANY($${params.length}) AND j.source_type = 'employer' AND j.care_category = 'housekeeping'))`);
  }
  const cats = [].concat(q.category || []).flatMap(c => String(c).split(',')).filter(c => CARE_CATEGORIES.includes(c));
  if (cats.length) add('j.care_category = ANY(?)', cats);
  // Marketplace filters: job category, where the job comes from, how recent, experience level.
  const jobCats = [].concat(q.jobCategory || []).flatMap(c => String(c).split(',')).filter(c => /^[a-z0-9-]{2,40}$/.test(c));
  if (jobCats.length) add('j.category = ANY(?)', jobCats);
  if (q.source === 'employer' || q.source === 'aggregated') add('j.source_type = ?', q.source);
  if (['onsite', 'hybrid', 'remote'].includes(q.arrangement)) add('j.work_arrangement = ?', q.arrangement);
  if (Number(q.postedWithin) > 0) add("coalesce(j.posted_at, j.published_at) >= now() - make_interval(days => ?::int)", Math.min(365, Math.floor(Number(q.postedWithin))));
  if (['entry', 'mid', 'senior'].includes(q.experienceLevel)) {
    add("(j.experience_level = ? OR (j.experience_level IS NULL AND CASE WHEN j.experience_years < 2 THEN 'entry' WHEN j.experience_years < 5 THEN 'mid' ELSE 'senior' END = ?))", q.experienceLevel);
  }
  if (q.maxExperience !== undefined && q.maxExperience !== '' && Number(q.maxExperience) >= 0) add('j.experience_years <= ?', Number(q.maxExperience));
  if (q.employmentType && JOB_SEARCH_TYPES.includes(q.employmentType)) add('j.employment_type = ?', q.employmentType);
  // What the listing says about requirements (only listings that say so match; "not stated" never counts as "none").
  for (const f of [].concat(q.requirement || []).flatMap(x => String(x).split(','))) {
    if (f === 'entry') where.push('j.entry_level');
    if (f === 'no-experience') where.push("j.experience_required = 'none'");
    if (f === 'little-experience') where.push("j.experience_required IN ('none','little')");
    if (f === 'no-degree') where.push("j.education_required IN ('none','high_school')");
    if (f === 'trade') where.push('j.skilled_trade');
    if (f === 'pay') where.push('(j.pay_min IS NOT NULL OR j.pay_max IS NOT NULL)');
  }
  // Job alerts: only jobs that went live after the alert's last check.
  if (q.publishedAfter) add('j.published_at > ?::timestamptz', q.publishedAfter);
  if (q.payMin) add("(CASE WHEN j.pay_unit='year' THEN coalesce(j.pay_max, j.pay_min)/2080 ELSE coalesce(j.pay_max, j.pay_min) END) >= ?", Number(q.payMin) || 0);
  // Two job sections. Special Jobs: onsite work in the marketplace categories (posted here or found on job sites);
  // family care jobs stay out. Care Jobs: caregiving jobs posted here only.
  const special = q.special === '1' || q.special === 'true';
  if (special) where.push(`j.category IS NOT NULL AND j.care_job_type IS NULL AND NOT (j.source_type = 'employer' AND j.care_category::text = ANY('{${FAMILY_CARE.join(',')}}'::text[]))`);
  // Care Jobs: caregiving jobs posted here, and caregiving jobs from the CareJobs.Now feed (care job type set).
  if (q.care === '1' || q.care === 'true') where.push(`((j.source_type = 'employer' AND j.care_category::text = ANY('{${[...FAMILY_CARE, 'housekeeping'].join(',')}}'::text[])) OR j.care_job_type IS NOT NULL)`);
  // Pay cap (hourly; yearly pay / 2080), only when the searcher picks one: hides jobs whose listed pay starts above
  // it. Jobs without pay stay.
  // payMax=unlisted: only the jobs that don't show pay (the site lists them apart from jobs with pay).
  if (q.payMax === 'unlisted') where.push('j.pay_min IS NULL AND j.pay_max IS NULL');
  const payCap = ['any', 'unlisted'].includes(q.payMax) ? null : Number(q.payMax) > 0 ? Number(q.payMax) : null;
  if (payCap) add(`(${HOURLY_LOW} IS NULL OR ${HOURLY_LOW} <= ?)`, payCap);
  if (q.skills) add('lower((j.skills || j.preferred_skills)::text)::text[] && ?', String(q.skills).split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  if (q.day && DAYS.includes(q.day)) add("(jsonb_exists(j.schedule, ?) OR jsonb_exists(COALESCE(j.schedule->'days', '{}'::jsonb), ?))", q.day);
  if (q.startsBefore) add('j.show_start_date AND j.start_date <= ?::date', q.startsBefore);
  if (q.startsAfter) add('j.show_start_date AND j.start_date >= ?::date', q.startsAfter);
  if (q.q) add("(j.title ILIKE '%' || ? || '%' OR j.description ILIKE '%' || ? || '%')", String(q.q).slice(0, 80).replace(/[%_\\]/g, ''));
  if (excludeAppliedBy) add("NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id=j.id AND a.caregiver_id=? AND a.status <> 'withdrawn')", excludeAppliedBy);
  params.push(limit);
  // Each listing once, at its place nearest the searcher (its main place, or another ZIP the admin added).
  const pick = from => `SELECT ${light ? JOB_CARD_LIGHT : JOB_CARD_SQL}, coalesce(j.posted_at, j.published_at) AS sort_at,
            ST_Distance(l.public_geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) / ${METERS_PER_MILE} AS distance_miles
     ${from} WHERE ${where.join(' AND ')}`;
  if (!(await hasJobPlaces())) {
    return em().many(`${pick(JOB_FROM)} ORDER BY distance_miles, sort_at DESC LIMIT $${params.length}`, params)
      .then(rows => rows.map(({ sort_at, ...r }) => r));
  }
  const rows = await em().many(
    `SELECT h.* FROM (
       SELECT DISTINCT ON (x.id) x.* FROM ((${pick(JOB_FROM)} ORDER BY distance_miles, sort_at DESC LIMIT $${params.length})
         UNION ALL (${pick(JOB_FROM_PLACES)} ORDER BY distance_miles, sort_at DESC LIMIT $${params.length})) x ORDER BY x.id, x.distance_miles
     ) h ORDER BY h.distance_miles, h.sort_at DESC, h.id LIMIT $${params.length}`,
    params,
  );
  return rows.map(({ sort_at, ...r }) => r);
}

/** Job rows by id (Employer project), keyed by id. */
export async function jobRowsByIds(ids) {
  if (!ids.length) return new Map();
  const rows = await em().many(`SELECT ${JOB_CARD_SQL} ${JOB_FROM} WHERE j.id = ANY($1)`, [ids]);
  return new Map(rows.map(r => [r.id, r]));
}

/** A caregiver's own matching data and point (Job Seeker project). Their own precise point is fine for their own distances. */
export async function caregiverForMatching(userId) {
  return js().one(
    `SELECT p.*, l.lat, l.lng, l.zip, l.city, l.state FROM caregiver_profiles p
       LEFT JOIN locations l ON l.id = p.location_id WHERE p.user_id=$1`,
    [userId],
  );
}

/** Visible caregivers (Job Seeker project) near a point, by their public (ZIP centre) point. */
export async function searchCaregivers(q, { origin, radius, limit = 200, categoryOrEmpty = null, viewerId = null }) {
  const params = [origin.lng, origin.lat, radius * METERS_PER_MILE];
  const where = ["u.status='active'", 'p.is_visible', 'p.location_id IS NOT NULL',
    'ST_DWithin(l.public_geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, $3)'];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
  if (q.category && CARE_CATEGORIES.includes(q.category)) add('? = ANY(p.care_categories)', q.category);
  if (categoryOrEmpty) add('(cardinality(p.care_categories)=0 OR ? = ANY(p.care_categories))', categoryOrEmpty);
  if (q.minExperience) add('p.experience_years >= ?', Number(q.minExperience) || 0);
  if (q.jobCategory && /^[a-z0-9-]{2,40}$/.test(q.jobCategory)) add('? = ANY(p.job_categories)', q.jobCategory);
  // Candidate alerts: only people who joined after the alert's last check.
  if (q.joinedAfter) add('u.created_at > ?::timestamptz', q.joinedAfter);
  if (q.skills) add('lower(p.skills::text)::text[] @> ?', String(q.skills).split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  if (q.certifications) add('lower(p.certifications::text)::text[] @> ?', String(q.certifications).split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  if (q.maxRate) add('(p.rate_min IS NULL OR p.rate_min <= ?)', Number(q.maxRate));
  if (q.availableBy) add('(p.share_availability AND (p.available_from IS NULL OR p.available_from <= ?::date))', q.availableBy);
  if (q.day && DAYS.includes(q.day)) add("(p.share_availability AND jsonb_exists(coalesce(p.availability->'days', p.availability), ?))", q.day);
  if (q.employmentType && EMPLOYMENT_TYPES.includes(q.employmentType)) add('? = ANY(p.employment_types)', q.employmentType);
  if (q.hasReferences === 'true') where.push('EXISTS (SELECT 1 FROM caregiver_references cr WHERE cr.caregiver_id=u.id)');
  if (q.verifiedOnly === 'true') where.push(config.phoneCodes ? 'u.email_verified_at IS NOT NULL AND u.phone_verified_at IS NOT NULL' : 'u.email_verified_at IS NOT NULL');
  params.push(limit);
  const lim = params.length;
  const pick = (from, extra) => `SELECT ${CAREGIVER_CARD_SQL},
            p.availability AS raw_availability, p.available_from AS raw_available_from,
            ST_Distance(l.public_geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) / ${METERS_PER_MILE} AS distance_miles,
            p.updated_at
       ${from} WHERE ${[...where, extra].join(' AND ')}
      ORDER BY distance_miles, p.updated_at DESC LIMIT $${lim}`;
  // Ghost job seekers (services/ghost.js) are left out, except for the employers a Super Admin chose: to each of them
  // the ghost appears at its place near that employer (ghost_viewers.location_id).
  let sql = pick('FROM users u JOIN caregiver_profiles p ON p.user_id=u.id JOIN locations l ON l.id=p.location_id', 'u.is_ghost IS NOT TRUE');
  if (viewerId) {
    params.push(viewerId);
    sql = `SELECT * FROM ((${sql}) UNION ALL (${pick(`FROM users u JOIN caregiver_profiles p ON p.user_id=u.id
         JOIN ghost_viewers gv ON gv.ghost_id=u.id AND gv.viewer_id=$${params.length} AND gv.hidden_at IS NULL JOIN locations l ON l.id=gv.location_id`, 'u.is_ghost')})) x
      ORDER BY distance_miles, updated_at DESC LIMIT $${lim}`;
  }
  const rows = await js().many(sql, params);
  return attachRatings(em(), rows);
}

/** Caregiver cards by id (Job Seeker project), keyed by id. Includes non-visible profiles (for the employer's own applicants). */
export async function caregiverRowsByIds(ids) {
  if (!ids.length) return new Map();
  const rows = await js().many(
    `SELECT ${CAREGIVER_CARD_SQL}, p.is_visible, u.status FROM users u JOIN caregiver_profiles p ON p.user_id=u.id
       LEFT JOIN locations l ON l.id=p.location_id WHERE u.id = ANY($1)`, [ids]);
  await attachRatings(em(), rows);
  return new Map(rows.map(r => [r.id, r]));
}

/** Display names of members by id, from both user projects: Map(id -> { name, role, orgName }). */
export async function memberNames(ids) {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Map();
  const [cg, emp] = await Promise.all([
    js().many('SELECT id, first_name, last_name FROM users WHERE id = ANY($1)', [uniq]),
    em().many('SELECT u.id, u.first_name, u.last_name, p.org_name FROM users u LEFT JOIN employer_profiles p ON p.user_id=u.id WHERE u.id = ANY($1)', [uniq]),
  ]);
  const out = new Map();
  for (const r of cg) out.set(r.id, { role: 'caregiver', first: r.first_name, last: r.last_name, orgName: null });
  for (const r of emp) out.set(r.id, { role: 'employer', first: r.first_name, last: r.last_name, orgName: r.org_name });
  return out;
}

/** Save the latest scores (Employer project) so they can be reviewed and used for "new matching job" alerts. */
export async function storeScores(rows) {
  if (!rows.length) return;
  await em().query(
    `INSERT INTO match_scores (job_id, caregiver_id, score, breakdown, computed_at)
     SELECT * , now() FROM unnest($1::uuid[], $2::uuid[], $3::smallint[], $4::jsonb[])
     ON CONFLICT (job_id, caregiver_id) DO UPDATE SET score=EXCLUDED.score, breakdown=EXCLUDED.breakdown, computed_at=now()`,
    [rows.map(r => r.jobId), rows.map(r => r.caregiverId), rows.map(r => r.score), rows.map(r => JSON.stringify(r.factors))],
  );
}

/** Ranked caregivers for one of an employer's jobs. */
export async function rankCaregiversForJob(job, { radius, q = {} }) {
  const loc = await em().one('SELECT lat, lng FROM locations WHERE id=$1', [job.location_id]);
  if (!loc) return { origin: null, results: [] };
  const rows = await searchCaregivers({}, {
    origin: { lat: loc.lat, lng: loc.lng }, radius, limit: 500, viewerId: job.employer_id,
    categoryOrEmpty: q.allCategories === 'true' ? null : job.care_category,
  });
  const ids = rows.map(r => r.id);
  const [applied, invited] = ids.length ? await Promise.all([
    em().many("SELECT caregiver_id FROM applications WHERE job_id=$1 AND caregiver_id = ANY($2) AND status<>'withdrawn'", [job.id, ids]),
    em().many("SELECT caregiver_id FROM invitations WHERE job_id=$1 AND caregiver_id = ANY($2) AND status IN ('sent','viewed','accepted')", [job.id, ids]),
  ]) : [[], []];
  const appliedSet = new Set(applied.map(r => r.caregiver_id)), invitedSet = new Set(invited.map(r => r.caregiver_id));
  const weights = await getWeights('caregivers');
  const results = rows.map(row => {
    // Private availability still counts toward the score, but isn't shown.
    const m = scoreMatch(job, { ...row, availability: row.raw_availability, available_from: row.raw_available_from }, { distanceMiles: row.distance_miles, radius, weights });
    if (!row.share_availability) {
      const hide = s => !/^Available|^Not available|^Weekly availability|^Can start/.test(s);
      m.reasons = m.reasons.filter(hide); m.gaps = m.gaps.filter(hide);
      m.factors.availability.detail = 'Availability is private';
    }
    return { ...caregiverCard(row), applied: appliedSet.has(row.id), invited: invitedSet.has(row.id), match: { score: m.score, reasons: m.reasons, gaps: m.gaps, factors: m.factors } };
  });
  results.sort((a, b) => b.match.score - a.match.score || a.distanceMiles - b.distanceMiles);
  background(storeScores(results.map(c => ({ jobId: job.id, caregiverId: c.id, score: c.match.score, factors: c.match.factors }))), 'store scores');
  return { origin: { lat: loc.lat, lng: loc.lng }, results };
}

/**
 * When a job is published, tell nearby caregivers who match it well.
 * Job and "already notified" state: Employer project. Caregivers and their notifications: Job Seeker project.
 */
export async function notifyMatchingCaregivers(jobId) {
  const job = await em().one('SELECT j.*, l.lat, l.lng FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.id=$1', [jobId]);
  if (!job || job.status !== 'published') return 0;
  const { new_match_notify_threshold: threshold = 70 } = (await getSetting('jobs')) || {};
  const weights = await getWeights('jobs');
  const already = new Set((await em().many('SELECT caregiver_id FROM match_scores WHERE job_id=$1 AND notified_at IS NOT NULL', [job.id])).map(r => r.caregiver_id));
  const rows = (await js().many(
    `SELECT p.*, u.id AS uid, l.lat AS m_lat, l.lng AS m_lng,
            ST_Distance(l.geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) / ${METERS_PER_MILE} AS distance_miles
       FROM caregiver_profiles p JOIN users u ON u.id=p.user_id JOIN locations l ON l.id=p.location_id
      WHERE u.status='active' AND u.is_ghost IS NOT TRUE
        AND ST_DWithin(l.geog, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, p.max_travel_miles * ${METERS_PER_MILE})
        AND ((cardinality(p.care_categories)=0 AND cardinality(p.job_categories)=0)
             OR $3 = ANY(p.care_categories) OR ($4::text IS NOT NULL AND $4 = ANY(p.job_categories)))
      LIMIT 1000`,
    [job.lng, job.lat, job.care_category, job.category],
  )).filter(c => !already.has(c.uid));
  let sent = 0;
  for (const c of rows) {
    const m = scoreMatch(job, c, { distanceMiles: c.distance_miles, radius: c.max_travel_miles, weights });
    const notifyNow = m.score >= threshold;
    await em().query(
      `INSERT INTO match_scores (job_id, caregiver_id, score, breakdown, notified_at) VALUES ($1,$2,$3,$4, CASE WHEN $5 THEN now() END)
       ON CONFLICT (job_id, caregiver_id) DO UPDATE SET score=EXCLUDED.score, breakdown=EXCLUDED.breakdown, computed_at=now(),
         notified_at = coalesce(match_scores.notified_at, EXCLUDED.notified_at)`,
      [job.id, c.uid, m.score, JSON.stringify(m.factors), notifyNow],
    );
    if (notifyNow) {
      // The email shows this job and the member's other recent top matches as cards (services/matchEmail.js).
      const mail = async to => { const cards = await matchCards({ jobId: job.id, caregiverId: c.uid, score: m.score, miles: c.distance_miles, threshold, point: { lat: c.m_lat, lng: c.m_lng }, from: JOB_FROM }); return cards && matchEmail({ firstName: to.first_name, cards }); };
      await notify('caregiver', c.uid, { tpl: 'job.match', vars: { jobTitle: job.title, score: m.score, miles: c.distance_miles.toFixed(1) }, link: `/job?id=${job.id}`, mail })
        .catch(e => { if (!config.isTest) console.error('match notify failed', e.message); });
      sent++;
    }
  }
  return sent;
}
