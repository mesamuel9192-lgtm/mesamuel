// Public home page figures: real counts; the latest-jobs list shows businesses only, never families.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, signUp, publishedJob } from './helpers.js';
import { ageHomeCache, clearHomeCache, warmHome } from '../src/routes/home.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

describe('Home page figures', { skip }, () => {
  before(() => resetDb());
  test('counts and business-only latest jobs', async () => {
    const family = await signUp('employer', { first: 'Fam', last: 'Ily' });
    const biz = await signUp('employer', { first: 'Bo', last: 'Owner' });
    await db.employer.query("UPDATE employer_profiles SET org_type='business', org_name='Corner Cafe' WHERE user_id=$1", [biz.user.id]);
    await publishedJob(family, { title: 'Nanny for twins' });
    await publishedJob(biz, { title: 'Barista', careCategory: 'other', jobCategory: 'restaurant-food-service' });
    clearHomeCache();
    const r = await client().get('/api/public/home');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.totals.openJobs, 2);
    assert.equal(r.body.totals.businesses, 1);
    assert.deepEqual(r.body.latest.map(j => [j.title, j.employer]), [['Barista', 'Corner Cafe']], 'family jobs are never listed publicly');
    assert.deepEqual(r.body.employers.map(e => e.name), ['Corner Cafe']);
    assert.ok(r.body.categories.some(c => c.slug === 'restaurant-food-service' && c.openJobs === 1));
    assert.equal(r.body.topCities.reduce((t, c) => t + c.openJobs, 0), 2, 'cities count the same open jobs');
    assert.ok(r.body.topCities.every(c => /^\d{5}$/.test(c.zip) && /^[A-Z]{2}$/.test(c.state)), 'each city links to a ZIP code');
    assert.equal(JSON.stringify(r.body).includes('Fam'), false);
  });
});

describe('Home page figures are ready before anyone asks', { skip }, () => {
  before(() => resetDb());
  const open = async () => (await client().get('/api/public/home')).body.totals.openJobs;
  test('older figures are sent at once and refreshed after; very old ones are not used', async () => {
    const biz = await signUp('employer', { first: 'Bo', last: 'Owner' });
    await publishedJob(biz, { title: 'Barista', careCategory: 'other', jobCategory: 'restaurant-food-service' });
    clearHomeCache();
    assert.equal(await open(), 1);
    await publishedJob(biz, { title: 'Host', careCategory: 'other', jobCategory: 'restaurant-food-service' });
    assert.equal(await open(), 1, 'kept for a minute');
    ageHomeCache(2 * 60_000);
    assert.equal(await open(), 1, 'sent as they are, without waiting');
    await warmHome();
    assert.equal(await open(), 2, 'refreshed in the background');
    await publishedJob(biz, { title: 'Cook', careCategory: 'other', jobCategory: 'restaurant-food-service' });
    ageHomeCache(25 * 3600_000);
    assert.equal(await open(), 3, 'older than a day: asked again first');
  });
  test('/favicon.ico is a small icon and gets the figures ready', async () => {
    clearHomeCache();
    const r = await client().get('/favicon.ico');
    assert.equal(r.status, 200);
    await warmHome();
    ageHomeCache(2 * 60_000);
    assert.equal(await open(), 3);
  });
});

describe('Home page: jobs near you', { skip }, () => {
  before(() => resetDb());
  test('count within 25 miles, nearest business jobs, checked only after admin approval, no families', async () => {
    const family = await signUp('employer', { first: 'Fam', last: 'Ily' });
    const biz = await signUp('employer', { first: 'Bo', last: 'Owner' });
    await db.employer.query("UPDATE employer_profiles SET org_type='business', org_name='Corner Cafe' WHERE user_id=$1", [biz.user.id]);
    await publishedJob(family, { title: 'Nanny for twins' });
    const near = await publishedJob(biz, { title: 'Barista', careCategory: 'other', jobCategory: 'restaurant-food-service' });
    const approved = await publishedJob(biz, { title: 'Line cook', careCategory: 'other', jobCategory: 'restaurant-food-service', zip: '60201' });
    await publishedJob(biz, { title: 'Far away host', careCategory: 'other', jobCategory: 'hotel-hospitality', zip: '90210' });
    await db.employer.query("INSERT INTO job_status_history (job_id, from_status, to_status) VALUES ($1,'pending_approval','published')", [approved.id]);

    const r = await client().get('/api/public/home/near?zip=60614');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.found, true);
    assert.deepEqual(r.body.area, { city: 'Chicago', state: 'IL', zip: '60614' });
    assert.equal(r.body.openJobs, 3, 'family and business jobs within 25 miles count; Beverly Hills does not');
    assert.deepEqual(r.body.jobs.map(j => j.title), ['Barista', 'Line cook'], 'business jobs only, nearest first');
    assert.equal(r.body.jobs[0].id, near.id);
    assert.equal(r.body.jobs[0].checked, false);
    assert.equal(r.body.jobs[1].checked, true, 'approved in Job moderation');
    assert.ok(r.body.jobs[0].miles >= 0 && r.body.jobs[0].miles < r.body.jobs[1].miles);
    assert.equal(JSON.stringify(r.body).includes('Nanny'), false);

    const byPoint = await client().get('/api/public/home/near?lat=41.9227&lng=-87.6533');
    assert.equal(byPoint.body.found, true);
    assert.equal(byPoint.body.jobs.length, 2);
    for (const bad of ['zip=00000', 'zip=abc', 'lat=51.5&lng=-0.12', '']) {
      assert.equal((await client().get('/api/public/home/near?' + bad)).body.found, false, bad);
    }
  });
});
