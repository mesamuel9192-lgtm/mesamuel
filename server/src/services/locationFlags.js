/**
 * Sign-in location checks for admin review. The member is never told: these only open an alert in Admin → Fraud.
 *
 *  - location_mismatch: the member's own ZIP is in one US state, but they sign in from another state (or country).
 *  - many_locations:    sign-ins from many different places in a short time.
 *
 * Sign-in places are approximate (city level, from the hosting platform's headers). Travel, VPNs, mobile networks and
 * company networks often show another place, so a flag is a reason for a person to look, never proof of anything, and
 * nothing is blocked automatically. Limits are part of the fraud rules a Super Admin can change.
 */
import { db, userDb } from '../db.js';
import { getFraudRules } from './risk.js';

const DAY = 86_400_000;
const PROFILE_TABLE = { caregiver: 'caregiver_profiles', employer: 'employer_profiles' };

/** "TX" for a US sign-in, the country code ("MX") for any other; null when the place is unknown. */
export function placeOf(s) {
  const country = String(s.country || '').toUpperCase();
  if (!country) return null;
  if (country !== 'US') return country;
  const region = String(s.region || '').toUpperCase().replace(/^US-/, '');
  return /^[A-Z]{2}$/.test(region) ? region : null;
}

const countBy = list => list.reduce((m, k) => ({ ...m, [k]: (m[k] || 0) + 1 }), {});

/**
 * Pure: which location flags fire.
 * profileState: two-letter state of the member's own ZIP (or null). signIns: newest first, each
 * { country, region, city, created_at }, covering at least the last 30 days.
 */
export function locationFindings(profileState, signIns, rules, now = Date.now()) {
  const recent = signIns
    .filter(s => now - new Date(s.created_at) <= 30 * DAY)
    .map(s => ({ ...s, place: placeOf(s) }))
    .filter(s => s.place);
  const out = [];
  if (!recent.length) return out;

  const state = profileState ? String(profileState).toUpperCase() : null;
  if (state) {
    const away = recent.filter(s => s.place !== state);
    if (away.length >= rules.location_mismatch_min) {
      const last = away[0];
      out.push({
        kind: 'location_mismatch',
        severity: away.length >= Math.max(3, rules.location_mismatch_min * 3) ? 'medium' : 'low',
        details: {
          fired: [`Profile in ${state}, signs in from ${[...new Set(away.map(s => s.place))].join(', ')}`],
          profileState: state, signInsAway: away.length, signIns30d: recent.length, places: countBy(recent.map(s => s.place)),
          last: { place: last.place, city: last.city || null, at: last.created_at },
        },
      });
    }
  }

  const places30 = new Set(recent.map(s => s.place));
  const week = recent.filter(s => now - new Date(s.created_at) <= 7 * DAY);
  const cities7 = new Set(week.map(s => `${s.place}|${String(s.city || '').toLowerCase()}`));
  const manyPlaces = places30.size >= rules.location_states_30d;
  const manyCities = cities7.size >= rules.location_cities_7d;
  if (manyPlaces || manyCities) {
    out.push({
      kind: 'many_locations',
      severity: manyPlaces && manyCities ? 'medium' : 'low',
      details: {
        fired: [manyPlaces && `${places30.size} states/countries in 30 days`, manyCities && `${cities7.size} cities in 7 days`].filter(Boolean),
        places30d: places30.size, cities7d: cities7.size, places: countBy(recent.map(s => s.place)),
        cities: [...new Set(week.map(s => [s.city, s.place].filter(Boolean).join(', ')))].slice(0, 12),
      },
    });
  }
  return out;
}

/** The state of the member's own ZIP, from their user project. */
async function profileStateOf(accountId, role) {
  const table = PROFILE_TABLE[role];
  if (!table) return null;
  const row = await userDb(role).one(`SELECT l.state FROM ${table} p JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1`, [accountId]).catch(() => null);
  return row?.state || null;
}

/**
 * Check one account after a sign-in or a change to its own location, and open (or update) an alert in the Admin project.
 * An alert an admin dismissed is not opened again for 30 days.
 */
export async function checkSignInLocations(accountId) {
  const A = db.admin;
  const acc = await A.one('SELECT id, role, state FROM accounts WHERE id=$1', [accountId]);
  if (!acc || acc.state === 'released' || !PROFILE_TABLE[acc.role]) return [];
  const [rules, signIns, profileState] = await Promise.all([
    getFraudRules(),
    A.many(`SELECT country, region, city, created_at FROM ip_history
             WHERE account_id=$1 AND event IN ('register','login') AND country IS NOT NULL AND created_at > now() - interval '30 days'
             ORDER BY created_at DESC LIMIT 500`, [accountId]),
    profileStateOf(accountId, acc.role),
  ]);
  const found = locationFindings(profileState, signIns, rules);
  for (const f of found) {
    const dismissed = await A.one(
      "SELECT 1 AS x FROM fraud_alerts WHERE account_id=$1 AND kind=$2 AND status='dismissed' AND resolved_at > now() - interval '30 days' LIMIT 1",
      [accountId, f.kind]);
    if (dismissed) continue;
    await A.query(
      `INSERT INTO fraud_alerts (account_id, kind, severity, details) VALUES ($1,$2,$3,$4)
       ON CONFLICT (account_id, kind) WHERE status IN ('open','acknowledged')
       DO UPDATE SET severity=EXCLUDED.severity, details=EXCLUDED.details, updated_at=now()`,
      [accountId, f.kind, f.severity, f.details]);
  }
  return found;
}
