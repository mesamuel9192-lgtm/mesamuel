// Manual locations: job seekers and employers place their exact spot on a map; it is used for distances only.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, signUp, caregiverWithProfile, publishedJob, member } from './helpers.js';
const pub = member();

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const PIN = { lat: 41.92531, lng: -87.64012 }; // inside 60614

describe('manual location', { skip }, () => {
  let seeker, emp;
  before(async () => {
    await resetDb();
    seeker = await caregiverWithProfile();
    emp = await signUp('employer');
  });

  test('a job seeker can set an exact pin, and it is kept when only other fields change', async () => {
    const res = await seeker.put('/api/caregiver/profile', { zip: '60614', manualLocation: PIN });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    let p = (await seeker.get('/api/caregiver/profile')).body.profile;
    assert.equal(p.location.precision, 'manual');
    assert.deepEqual({ lat: +p.location.point.lat.toFixed(5), lng: +p.location.point.lng.toFixed(5) }, PIN);

    // The form re-sends the same ZIP code without a location: the pin stays.
    assert.equal((await seeker.put('/api/caregiver/profile', { zip: '60614', headline: 'Still here' })).status, 200);
    p = (await seeker.get('/api/caregiver/profile')).body.profile;
    assert.equal(p.location.precision, 'manual');

    // null goes back to the ZIP centre.
    assert.equal((await seeker.put('/api/caregiver/profile', { zip: '60614', manualLocation: null })).status, 200);
    p = (await seeker.get('/api/caregiver/profile')).body.profile;
    assert.equal(p.location.precision, 'zip');
    assert.equal(p.location.point, null);
  });

  test('a pin far from the ZIP code is refused', async () => {
    const res = await seeker.put('/api/caregiver/profile', { zip: '60614', manualLocation: { lat: 40.7128, lng: -74.006 } });
    assert.equal(res.status, 400);
    const e = await emp.put('/api/employer/profile', { orgType: 'family', zip: '60614', manualLocation: { lat: 34.05, lng: -118.24 } });
    assert.equal(e.status, 400);
  });

  test('the exact pin is never shown to others', async () => {
    await seeker.put('/api/caregiver/profile', { zip: '60614', manualLocation: PIN });
    for (const url of [`/api/caregivers/${seeker.user.id}`, '/api/caregivers/nearby?zip=60614&radius=25', '/api/caregivers/map?zip=60614&radius=25']) {
      const text = JSON.stringify((await pub.get(url)).body);
      assert.ok(!text.includes(String(PIN.lat)) && !text.includes(String(PIN.lng)), `${url} leaks the pin`);
    }
  });

  test("an employer's pin is used for its jobs in the same ZIP code, and is kept on later saves", async () => {
    const res = await emp.put('/api/employer/profile', { orgType: 'business', orgName: 'Corner Cafe', zip: '60614', manualLocation: PIN });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await emp.put('/api/employer/profile', { orgType: 'business', orgName: 'Corner Cafe', zip: '60614' })).status, 200);
    const p = (await emp.get('/api/employer/profile')).body.profile;
    assert.equal(p.location.precision, 'manual');
    assert.ok(Math.abs(p.location.point.lat - PIN.lat) < 1e-4);

    const job = await publishedJob(emp, { zip: '60614' });
    const row = await db.employer.one('SELECT l.lat, l.lng, l.precision FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.id=$1', [job.id]);
    assert.equal(row.precision, 'manual');
    assert.ok(Math.abs(row.lat - PIN.lat) < 1e-4 && Math.abs(row.lng - PIN.lng) < 1e-4);
    // Public job views still show only the city.
    const text = JSON.stringify((await pub.get(`/api/jobs/${job.id}`)).body);
    assert.ok(!text.includes(String(PIN.lat)), 'job page leaks the pin');

    const other = await publishedJob(emp, { zip: '60657' });
    const row2 = await db.employer.one('SELECT l.precision FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.id=$1', [other.id]);
    assert.equal(row2.precision, 'zip', 'a job in another ZIP code uses that ZIP centre');
  });

  test('ZIP lookup for the map picker', async () => {
    const r = await client().get('/api/geo/zip/60614');
    assert.equal(r.body.found, true);
    assert.equal(r.body.state, 'IL');
    assert.equal((await client().get('/api/geo/zip/abc')).body.found, false);
  });
});
