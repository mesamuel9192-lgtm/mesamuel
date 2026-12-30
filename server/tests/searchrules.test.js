// Searches stay near the member's own profile location, and job seekers get 1 free job search a day.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, signUp } from './helpers.js';
import { encrypt } from '../src/lib/crypto.js';
import { forgetPaymentConfig } from '../src/services/payments.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

describe('local searches and the daily job search limit', { skip }, () => {
  before(async () => {
    await resetDb();
    // The daily limit applies only while card payments are switched on (Admin). Switch them on for these tests.
    await db.admin.query("INSERT INTO payment_config (id, enabled, secret_key_enc, secret_key_last4, unlock_price_cents) VALUES (1, true, $1, '7890', 499) ON CONFLICT (id) DO UPDATE SET enabled=true, secret_key_enc=$1, unlock_price_cents=499", [encrypt('sk_test_good1234567890')]);
    forgetPaymentConfig();
  });
  after(() => db.admin.query('UPDATE payment_config SET enabled=false'));

  test('a job seeker gets 1 free search a day; paging, sorting and the map of that search are free', async () => {
    const c = await signUp('caregiver');
    let quota = (await c.get('/api/jobs/search-quota')).body;
    assert.deepEqual([quota.limitActive, quota.limit, quota.used, quota.remaining, quota.paidUnlock.available], [true, 1, 0, 1, true]);

    const first = await c.get('/api/jobs/nearby?special=1&radius=25');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    for (const url of ['/api/jobs/nearby?special=1&radius=25&page=2', '/api/jobs/nearby?radius=25&special=1&sort=newest', '/api/jobs/map?special=1&radius=25',
      '/api/jobs/nearby?special=1&radius=25&zip=90001']) {
      assert.equal((await c.get(url)).status, 200, `${url} is the same search`);
    }
    const second = await c.get('/api/jobs/nearby?care=1&radius=25');
    assert.equal(second.status, 429);
    assert.equal(second.body.code, 'search_limit');
    assert.equal(second.body.quota.remaining, 0);
    assert.match(second.body.error, /unlock unlimited searches/);
    quota = (await c.get('/api/jobs/search-quota')).body;
    assert.deepEqual([quota.used, quota.remaining], [1, 0]);

    // The next day (UTC) brings a new free search.
    await db.jobseeker.query("UPDATE search_usage SET day = day - 1 WHERE user_id=$1", [c.user.id]);
    assert.equal((await c.get('/api/jobs/nearby?care=1&radius=25')).status, 200);
  });

  test('employers are not limited, and every search starts from their profile ZIP', async () => {
    const e = await signUp('employer');
    for (const q of ['special=1', 'care=1', 'radius=10', 'zip=90001', 'state=CA']) {
      const r = await e.get(`/api/jobs/nearby?${q}`);
      assert.equal(r.status, 200, q);
      assert.match(r.body.origin.label, /60614/, q);
    }
    const cands = await e.get('/api/caregivers/nearby?zip=90001&lat=34&lng=-118&radius=3000');
    assert.equal(cands.status, 200);
    assert.match(cands.body.origin.label, /60614/);
    assert.equal(cands.body.radius, 100, 'distance is capped at 100 miles');
  });

  test('a member without a location in their profile is asked to add one, and no search is counted', async () => {
    const c = await signUp('caregiver');
    await db.jobseeker.query('UPDATE caregiver_profiles SET location_id=NULL WHERE user_id=$1', [c.user.id]);
    const r = await c.get('/api/jobs/nearby?special=1&zip=60614');
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'needs_location');
    assert.equal((await c.get('/api/jobs/search-quota')).body.used, 0);
  });
});
