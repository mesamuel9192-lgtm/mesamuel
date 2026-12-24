import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { badRequest, paging, DAYS } from '../lib/http.js';
import { searchRadius } from '../services/geo.js';
import { jobCard } from '../services/present.js';
import { scoreMatch, getWeights, availabilityGrid } from '../services/matching.js';
import { searchJobs, caregiverForMatching, storeScores } from '../services/jobs.js';
import { background } from '../lib/background.js';
import { ipArea, milesBetween } from './geo.js';
import { searchOrigin } from '../services/geo.js';
import { refreshArea, nearbyExternal, externalConfigured, ATTRIBUTION } from '../services/externalJobs.js';
import { nearbyRestaurants, RESTAURANT_SOURCE } from '../services/restaurants.js';

/**
 * Dishwasher / dishwashing jobs for job seekers.
 *
 * Recommendations need three things on the job seeker's profile, checked here on the server: their available
 * times, a ZIP code and the earliest date they can start. Their approximate area from their internet connection
 * (IP address) is detected on every request: it suggests a ZIP code, lets them search "near where I am now", and
 * is never stored. It is only a hint: a VPN or a shared connection can place someone far away, so it never
 * blocks anything or counts against anyone.
 *
 * GET /api/caregiver/dishwashing-jobs
 *   ?origin=profile|ip   search around the profile ZIP (default) or the IP area
 *   &sort=best|distance|pay|start
 *   &shift=morning|afternoon|evening|overnight   only jobs with that shift on some day
 *   &radius=  &page=  &pageSize=
 */
const r = Router();
const SHIFTS = ['morning', 'afternoon', 'evening', 'overnight'];
const hourly = j => (j.pay_max ?? j.pay_min) == null ? null : (j.pay_unit === 'year' ? Number(j.pay_max ?? j.pay_min) / 2080 : Number(j.pay_max ?? j.pay_min));

/** What the job seeker still has to fill in before we can recommend dishwashing jobs. */
export function missingForDishwashing(cg) {
  const missing = [];
  const grid = availabilityGrid(cg?.availability);
  if (!Object.values(grid).some(v => v?.length)) missing.push('availability');
  if (!cg?.zip) missing.push('zip');
  if (!cg?.available_from) missing.push('availableFrom');
  return missing;
}

r.get('/caregiver/dishwashing-jobs', requireRole('caregiver'), async (req, res) => {
  const cg = await caregiverForMatching(req.user.id);
  const ip = await ipArea(req);
  const profileArea = cg?.zip ? { label: `${cg.city}, ${cg.state} ${cg.zip}`, zip: cg.zip, lat: cg.lat, lng: cg.lng } : null;
  const missing = missingForDishwashing(cg);
  const ipOut = ip ? { label: `${ip.city}, ${ip.state} ${ip.zip}`, zip: ip.zip, city: ip.city, state: ip.state,
    milesFromProfile: profileArea ? Math.round(milesBetween(ip, profileArea)) : null } : null;
  if (missing.length) {
    return res.json({ ready: false, missing, ipArea: ipOut, profile: {
      zip: cg?.zip || null, availableFrom: cg?.available_from || null, availability: cg?.availability || {},
      careCategories: cg?.care_categories || [],
    } });
  }

  const useIp = req.query.origin === 'ip';
  if (useIp && !ip) throw badRequest("We couldn't tell your area from your connection. Search from your profile ZIP code instead.");
  const origin = useIp ? { lat: ip.lat, lng: ip.lng, label: ipOut.label } : profileArea;
  const radius = await searchRadius({ radius: req.query.radius ?? cg.max_travel_miles });
  const shift = SHIFTS.includes(req.query.shift) ? req.query.shift : null;

  const rows = (await searchJobs({ category: 'dishwashing' }, { origin, radius, excludeAppliedBy: req.user.id }))
    .filter(j => !shift || DAYS.some(d => (j.schedule?.[d] || []).includes(shift)));
  const weights = await getWeights('jobs');
  const results = rows.map(row => {
    const m = scoreMatch(row, cg, { distanceMiles: row.distance_miles, radius, weights });
    return { ...jobCard(row), match: { score: m.score, reasons: m.reasons, gaps: m.gaps, factors: m.factors }, _pay: hourly(row) };
  });
  const sort = ['best', 'distance', 'pay', 'start'].includes(req.query.sort) ? req.query.sort : 'best';
  const by = {
    best: (a, b) => b.match.score - a.match.score || a.distanceMiles - b.distanceMiles,
    distance: (a, b) => a.distanceMiles - b.distanceMiles || b.match.score - a.match.score,
    pay: (a, b) => (b._pay ?? -1) - (a._pay ?? -1) || b.match.score - a.match.score,
    start: (a, b) => String(a.startDate || '9999').localeCompare(String(b.startDate || '9999')) || b.match.score - a.match.score,
  }[sort];
  results.sort(by);
  results.forEach(x => delete x._pay);
  background(storeScores(results.map(j => ({ jobId: j.id, caregiverId: req.user.id, score: j.match.score, factors: j.match.factors }))), 'store scores');

  const { page, pageSize, offset } = paging(req.query);
  res.json({
    ready: true, origin: { label: origin.label, lat: origin.lat, lng: origin.lng, kind: useIp ? 'ip' : 'profile' },
    ipArea: ipOut, profileArea: { label: profileArea.label, zip: profileArea.zip }, radius, sort, shift,
    availableFrom: cg.available_from,
    total: results.length, page, pageSize, results: results.slice(offset, offset + pageSize),
  });
});

/**
 * GET /api/external-jobs?zip=&radius=   (public, no sign-in)
 * Dishwashing jobs from other job sites near a ZIP code, nearest first. They are listings, not jobs on this site:
 * each one links to the original ad, where people apply. If the area wasn't fetched in the last 12 hours it is
 * fetched now (waiting a few seconds at most; the rest finishes in the background).
 */
r.get('/external-jobs', async (req, res) => {
  const origin = await searchOrigin({ zip: req.query.zip });
  const radius = await searchRadius({ radius: req.query.radius });
  const configured = externalConfigured();
  if (configured) {
    const work = background(() => refreshArea(req.query.zip), 'external jobs refresh');
    await Promise.race([work, new Promise(ok => setTimeout(ok, 6000))]);
  }
  const results = configured ? await nearbyExternal(origin, radius) : [];
  res.set('Cache-Control', 'no-store');
  res.json({ configured, source: ATTRIBUTION, origin: { label: origin.label, lat: origin.lat, lng: origin.lng }, radius, total: results.length, results });
});

/**
 * GET /api/restaurants?zip=&radius=   (public, no sign-in)
 * Restaurants, cafés and fast-food places near a ZIP code, nearest first (at most 150, within 10 miles), from the
 * Overture Maps open places data loaded into the Website project: places a job seeker can ask about dishwasher
 * work. Not job openings.
 */
r.get('/restaurants', async (req, res) => {
  const origin = await searchOrigin({ zip: req.query.zip });
  const radius = Math.min(await searchRadius({ radius: req.query.radius }), 10);
  const results = await nearbyRestaurants(origin, radius);
  res.set('Cache-Control', 'no-store');
  res.json({ source: RESTAURANT_SOURCE, origin: { label: origin.label, lat: origin.lat, lng: origin.lng }, radius, total: results.length, results });
});

export default r;
