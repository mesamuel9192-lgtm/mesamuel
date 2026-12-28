// Sign-in location alerts: a sign-in away from the member's own state, and sign-ins from many places.
// These open alerts for Admin only; nothing is blocked and the member is not told.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
const { locationFindings, placeOf } = await import('../src/services/locationFlags.js');
const { DEFAULT_RULES } = await import('../src/services/risk.js');
const { db, closeAll, dbAvailable, resetDb, caregiverWithProfile } = await import('./helpers.js');

const NOW = Date.parse('2026-12-28T12:00:00Z');
const ago = days => new Date(NOW - days * 86_400_000).toISOString();
const at = (region, city, days, country = 'US') => ({ country, region, city, created_at: ago(days) });

describe('location rules (no database)', () => {
  test('place: US state code, or the country for other countries', () => {
    assert.equal(placeOf({ country: 'US', region: 'TX' }), 'TX');
    assert.equal(placeOf({ country: 'us', region: 'US-ca' }), 'CA');
    assert.equal(placeOf({ country: 'MX', region: 'JAL' }), 'MX');
    assert.equal(placeOf({ country: null, region: 'TX' }), null);
    assert.equal(placeOf({ country: 'US', region: null }), null);
  });

  test('profile in CA, signs in from TX: a low alert, repeated sign-ins make it medium', () => {
    let f = locationFindings('CA', [at('TX', 'Dallas', 1)], DEFAULT_RULES, NOW);
    assert.deepEqual(f.map(x => [x.kind, x.severity]), [['location_mismatch', 'low']]);
    assert.equal(f[0].details.profileState, 'CA');
    assert.equal(f[0].details.last.place, 'TX');
    f = locationFindings('CA', [at('TX', 'Dallas', 1), at('TX', 'Dallas', 2), at('TX', 'Austin', 3)], DEFAULT_RULES, NOW);
    assert.equal(f[0].severity, 'medium');
  });

  test('signing in from the own state, or only long ago from elsewhere, raises nothing', () => {
    assert.deepEqual(locationFindings('CA', [at('CA', 'Los Angeles', 1), at('CA', 'San Diego', 5)], DEFAULT_RULES, NOW), []);
    assert.deepEqual(locationFindings('CA', [at('TX', 'Dallas', 40)], DEFAULT_RULES, NOW), []);
    assert.deepEqual(locationFindings(null, [at('TX', 'Dallas', 1)], DEFAULT_RULES, NOW), []);
  });

  test('the mismatch limit can be raised', () => {
    const rules = { ...DEFAULT_RULES, location_mismatch_min: 2 };
    assert.deepEqual(locationFindings('CA', [at('TX', 'Dallas', 1)], rules, NOW), []);
    assert.equal(locationFindings('CA', [at('TX', 'Dallas', 1), at('NV', 'Reno', 2)], rules, NOW).length, 1);
  });

  test('many places: 3 states in 30 days, or 4 cities in a week', () => {
    const states = [at('IL', 'Chicago', 1), at('NY', 'New York', 10), at('FL', 'Miami', 20)];
    let f = locationFindings('IL', states, DEFAULT_RULES, NOW).find(x => x.kind === 'many_locations');
    assert.equal(f.severity, 'low');
    assert.equal(f.details.places30d, 3);
    const cities = [at('IL', 'Chicago', 1), at('IL', 'Peoria', 2), at('IL', 'Springfield', 3), at('IL', 'Rockford', 4)];
    f = locationFindings('IL', cities, DEFAULT_RULES, NOW);
    assert.deepEqual(f.map(x => x.kind), ['many_locations']);
    assert.equal(f[0].details.cities7d, 4);
    assert.deepEqual(locationFindings('IL', cities.slice(0, 3), DEFAULT_RULES, NOW), []);
  });

  test('a sign-in from another country counts as away from the own state', () => {
    const f = locationFindings('TX', [at('JAL', 'Guadalajara', 1, 'MX')], DEFAULT_RULES, NOW);
    assert.equal(f[0].kind, 'location_mismatch');
    assert.match(f[0].details.fired[0], /MX/);
  });
});

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

describe('location alerts in Admin', { skip }, () => {
  let seeker, checkSignInLocations;
  before(async () => {
    await resetDb();
    ({ checkSignInLocations } = await import('../src/services/locationFlags.js'));
    seeker = await caregiverWithProfile(); // ZIP 60614: Chicago, IL
  });
  const signIn = (region, city, country = 'US') => db.admin.query(
    "INSERT INTO ip_history (account_id, event, ip, city, region, country) VALUES ($1,'login','192.0.2.50',$2,$3,$4)", [seeker.user.id, city, region, country]);
  const alerts = () => db.admin.many('SELECT kind, severity, status, details FROM fraud_alerts WHERE account_id=$1 ORDER BY id', [seeker.user.id]);

  test('sign-ins from the own state open no alert', async () => {
    await signIn('IL', 'Chicago');
    await checkSignInLocations(seeker.user.id);
    assert.deepEqual(await alerts(), []);
  });

  test('a sign-in from Texas opens one alert, updated (not duplicated) by the next one', async () => {
    await signIn('TX', 'Dallas');
    await checkSignInLocations(seeker.user.id);
    let a = await alerts();
    assert.deepEqual(a.map(x => [x.kind, x.severity, x.status]), [['location_mismatch', 'low', 'open']]);
    assert.equal(a[0].details.profileState, 'IL');
    await signIn('TX', 'Houston');
    await checkSignInLocations(seeker.user.id);
    a = await alerts();
    assert.equal(a.length, 1); // 2 states and 3 cities are under the "many places" limits
    assert.equal(a[0].details.signInsAway, 2);
  });

  test('a dismissed alert is not opened again within 30 days', async () => {
    await db.admin.query("UPDATE fraud_alerts SET status='dismissed', resolved_at=now() WHERE account_id=$1", [seeker.user.id]);
    await signIn('TX', 'Austin');
    await checkSignInLocations(seeker.user.id);
    const a = await alerts();
    assert.ok(a.filter(x => x.kind === 'location_mismatch').every(x => x.status === 'dismissed'));
    // Chicago, Dallas, Houston and Austin in one week: the other kind of alert opens on its own.
    assert.deepEqual(a.filter(x => x.status === 'open').map(x => x.kind), ['many_locations']);
  });

  test('setting the own location to California while signing in from Illinois and Texas opens an alert; the member sees nothing', async () => {
    await db.admin.query('DELETE FROM fraud_alerts WHERE account_id=$1', [seeker.user.id]);
    const res = await seeker.put('/api/caregiver/profile', { zip: '90210' });
    assert.equal(res.status, 200);
    assert.doesNotMatch(JSON.stringify(res.body), /fraud|alert|location_mismatch/i);
    let a = [];
    for (let i = 0; i < 40 && !a.some(x => x.kind === 'location_mismatch'); i++) { await new Promise(r => setTimeout(r, 50)); a = await alerts(); }
    const m = a.find(x => x.kind === 'location_mismatch');
    assert.equal(m.details.profileState, 'CA');
    assert.equal(m.severity, 'medium'); // 5 sign-ins, all outside California
    const me = await seeker.get('/api/auth/me');
    assert.equal(me.status, 200);
    assert.doesNotMatch(JSON.stringify(me.body), /fraud|location_mismatch|many_locations/i);
  });
});
