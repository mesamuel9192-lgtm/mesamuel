/**
 * Match scoring between a caregiver and a job.
 *
 * Every factor scores 0..1, then the factors are combined with the weights a
 * Super Admin sets (settings: match_weights_jobs / match_weights_caregivers).
 * Only job-related facts are used: distance, skills, experience, availability and
 * start date, certifications, pay and employment type. Nothing about age, gender,
 * race, religion, family status or any other protected characteristic is stored or used.
 *
 * Scores are only ever computed here, on the server, so they can't be changed from a browser.
 */
import { getSetting } from './settings.js';

export const FACTORS = ['distance', 'skills', 'experience', 'availability', 'certifications', 'pay'];
export const DEFAULT_WEIGHTS = { distance: 35, skills: 25, experience: 15, availability: 15, certifications: 10, pay: 0 };
const DAY_NAMES = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

const norm = s => String(s).trim().toLowerCase();
const clamp = x => Math.max(0, Math.min(1, x));
const listOf = xs => (xs.length <= 3 ? xs.join(', ') : `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more`);
const fmtDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86_400_000);
export const hourly = (amount, unit) => (amount == null ? null : unit === 'year' ? amount / 2080 : amount);

function overlap(required, have) {
  const h = new Set((have || []).map(norm));
  const req = [...new Set((required || []).map(s => s.trim()))].filter(Boolean);
  const matched = req.filter(r => h.has(norm(r)));
  return { req, matched, missing: req.filter(r => !h.has(norm(r))) };
}

function slots(grid) {
  const out = [];
  for (const [day, list] of Object.entries(grid || {})) for (const s of list || []) out.push(`${day}:${s}`);
  return out;
}

// Job schedules use four shifts a day. Exact availability ({ tz, days }) is turned into those shifts:
// a shift counts when the caregiver is free for at least half of it. Overnight runs 10pm to 6am the next day.
const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const SHIFT_MINUTES = { morning: [360, 720], afternoon: [720, 1020], evening: [1020, 1320], overnight: [1320, 1800] };
const toMinutes = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
export function availabilityGrid(av) {
  if (!av || typeof av !== 'object') return {};
  if (!av.days) return av; // the older shift grid
  const week = 7 * 1440, free = new Uint8Array(week);
  WEEK.forEach((d, i) => {
    for (const r of av.days[d] || []) {
      const from = toMinutes(r.from), to = toMinutes(r.to) > from ? toMinutes(r.to) : toMinutes(r.to) + 1440;
      for (let t = from; t < to; t++) free[(i * 1440 + t) % week] = 1;
    }
  });
  const grid = {};
  WEEK.forEach((d, i) => {
    for (const [shift, [a, b]] of Object.entries(SHIFT_MINUTES)) {
      let n = 0;
      for (let t = a; t < b; t++) n += free[(i * 1440 + t) % week];
      if (n * 2 >= b - a) (grid[d] ??= []).push(shift);
    }
  });
  return grid;
}

// ---------- individual factors ----------
export function distanceFactor(miles, radius, maxTravel) {
  if (miles == null) return { score: 0.5, detail: 'Distance unknown' };
  let score = miles <= 1 ? 1 : clamp(1 - miles / Math.max(radius, 1));
  let detail = `${miles < 0.1 ? 'Less than 0.1' : miles.toFixed(1)} miles away`;
  if (maxTravel && miles > maxTravel) { score *= 0.5; detail += ` (beyond the caregiver's ${maxTravel}-mile travel range)`; }
  return { score, detail };
}

export function skillsFactor(required, have) {
  const { req, matched, missing } = overlap(required, have);
  if (!req.length) return { score: 1, detail: 'No specific skills required', matched, missing };
  return {
    score: matched.length / req.length,
    detail: matched.length ? `Has ${matched.length} of ${req.length} required skills: ${listOf(matched)}` : `None of the required skills yet (${listOf(req)})`,
    matched, missing,
  };
}

export function certificationsFactor(required, have) {
  const { req, matched, missing } = overlap(required, have);
  if (!req.length) return { score: 1, detail: 'No certifications required', matched, missing };
  return {
    score: matched.length / req.length,
    detail: matched.length ? `Holds ${listOf(matched)}` : `Missing required certification${req.length > 1 ? 's' : ''}: ${listOf(req)}`,
    matched, missing,
  };
}

export function experienceFactor(required, have) {
  const r = Number(required) || 0, h = Number(have) || 0;
  if (r <= 0) return { score: 1, detail: h ? `${h} years of experience` : 'No minimum experience required' };
  return { score: clamp(h / r), detail: h >= r ? `${h} years of experience (${r} required)` : `${h} of the ${r} years of experience required` };
}

/** Weekly schedule overlap, then reduced if the caregiver can only start after the job's start date. */
export function availabilityFactor(jobSchedule, jobStart, cgAvailability, cgAvailableFrom) {
  const need = slots(availabilityGrid(jobSchedule)), have = new Set(slots(availabilityGrid(cgAvailability)));
  let score, detail;
  if (!need.length) { score = 1; detail = 'Flexible schedule'; }
  else if (!have.size) { score = 0.5; detail = 'Weekly availability not shared yet'; }
  else {
    const covered = need.filter(s => have.has(s));
    score = covered.length / need.length;
    const days = [...new Set(covered.map(s => DAY_NAMES[s.split(':')[0]]))];
    detail = covered.length === need.length ? 'Available for every scheduled shift'
      : covered.length ? `Available for ${covered.length} of ${need.length} shifts (${days.join(', ')})`
        : 'Not available at the scheduled times';
  }
  let start = null;
  if (jobStart && cgAvailableFrom) {
    const late = daysBetween(jobStart, cgAvailableFrom);
    if (late > 0) { score *= clamp(1 - late / 30); start = `Can start ${fmtDate(cgAvailableFrom)}, ${late} day${late > 1 ? 's' : ''} after the job starts`; }
    else start = `Can start by ${fmtDate(jobStart)}`;
  }
  return { score, detail: start ? `${detail}. ${start}` : detail };
}

export function payFactor(job, caregiver) {
  const offered = hourly(job.pay_max ?? job.pay_min, job.pay_unit);
  const wanted = caregiver.rate_min;
  if (offered == null || wanted == null) return { score: 0.5, detail: 'Pay expectations not compared' };
  if (offered >= wanted) return { score: 1, detail: `Pay of $${offered.toFixed(2)}/hr meets the $${Number(wanted).toFixed(2)}/hr expected` };
  return { score: clamp(offered / wanted), detail: `Pay of $${offered.toFixed(2)}/hr is below the $${Number(wanted).toFixed(2)}/hr expected` };
}

/**
 * Score one caregiver against one job.
 * @returns {{score:number, factors:object, reasons:string[], gaps:string[]}}
 */
export function scoreMatch(job, caregiver, { distanceMiles, radius = 25, weights = DEFAULT_WEIGHTS }) {
  const f = {
    distance: distanceFactor(distanceMiles, radius, caregiver.max_travel_miles),
    skills: skillsFactor(job.skills, caregiver.skills),
    experience: experienceFactor(job.experience_years, caregiver.experience_years),
    // A collected listing without a schedule says nothing about shifts: neutral, not a perfect fit.
    availability: job.source_type === 'aggregated' && !Object.keys(job.schedule || {}).length && !job.start_date
      ? { score: 0.5, detail: 'The listing does not give a schedule' }
      : availabilityFactor(job.schedule, job.start_date, caregiver.availability, caregiver.available_from),
    certifications: certificationsFactor(job.certifications, caregiver.certifications),
    pay: payFactor(job, caregiver),
  };
  let total = 0, sum = 0;
  for (const k of FACTORS) {
    const w = Math.max(0, Number(weights[k]) || 0);
    f[k].weight = w;
    total += w * f[k].score;
    sum += w;
  }
  let score = sum ? total / sum : 0;
  const gaps = [];
  const types = caregiver.employment_types || [];
  if (types.length && job.employment_type && !types.includes(job.employment_type)) {
    score *= 0.85;
    gaps.push(`${job.employment_type.replace('_', '-')} isn't one of the preferred employment types`);
  }
  const reasons = [];
  for (const k of FACTORS) {
    if (!f[k].weight) continue;
    if (f[k].score >= 0.7) reasons.push(f[k].detail);
    else if (f[k].score < 0.5) gaps.push(f[k].detail);
  }
  for (const k of FACTORS) f[k].score = Math.round(f[k].score * 100) / 100;
  return { score: Math.round(score * 100), factors: f, reasons, gaps };
}

export async function getWeights(kind) {
  const w = await getSetting(kind === 'caregivers' ? 'match_weights_caregivers' : 'match_weights_jobs');
  return { ...DEFAULT_WEIGHTS, ...(w || {}) };
}
