// Employer info and contact details for job seekers, and dishwashing listings imported from other job sites.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, signUp, caregiverWithProfile, publishedJob } from './helpers.js';
import { setExternalSource, toRow, refreshArea, maintainExternal, parseSalary, JOOBLE_DAILY_BUDGET } from '../src/services/externalJobs.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => { setExternalSource(null); return closeAll(); });

const DISH = { title: 'Dishwasher', careCategory: 'dishwashing', skills: ['Dishwashing'], certifications: [], experienceYears: 0, positions: 2 };

describe('employer info and contact for job seekers', { skip }, () => {
  let restaurant, family, seeker, other, dishJob, homeJob;
  before(async () => {
    await resetDb();
    restaurant = await signUp('employer');
    assert.equal((await restaurant.put('/api/employer/profile', {
      orgName: "Rosa's Diner", orgType: 'business', phone: '+13125550101', email: 'jobs@rosas.example', zip: '60614',
      streetAddress: '100 W Main St', hiringHours: 'Mon–Fri 2–4 pm', contactPerson: 'Rosa M.',
      share: { phone: true, email: false, address: true },
    })).status, 200);
    dishJob = await publishedJob(restaurant, DISH);
    await publishedJob(restaurant, { ...DISH, title: 'Line cook helper', positions: 1 });

    family = await signUp('employer', { first: 'Pat', last: 'Lee' });
    assert.equal((await family.put('/api/employer/profile', {
      orgType: 'family', phone: '+13125550102', email: 'pat@example.test', zip: '60657', streetAddress: '5 Quiet Ln',
      share: { phone: true, email: true, address: true },
    })).status, 200);
    homeJob = await publishedJob(family);
    seeker = await caregiverWithProfile();
    other = await caregiverWithProfile();
  });

  test('a restaurant: open positions, and the details it shares, to any signed-in job seeker', async () => {
    const r = await seeker.get(`/api/jobs/${dishJob.id}/employer`);
    assert.equal(r.status, 200);
    assert.equal(r.body.employer.kind, 'restaurant');
    assert.equal(r.body.employer.name, "Rosa's Diner");
    assert.equal(r.body.employer.contactPerson, 'Rosa M.');
    assert.equal(r.body.employer.hiringHours, 'Mon–Fri 2–4 pm');
    assert.equal(r.body.openings.length, 2);
    assert.equal(r.body.openings[0].id, dishJob.id, 'the job that was clicked comes first');
    assert.equal(r.body.totalOpenPositions, 3);
    assert.equal(r.body.contact.phone, '+13125550101');
    assert.equal(r.body.contact.address, '100 W Main St, Chicago, IL 60614');
    assert.equal(r.body.contact.email, null);
    assert.equal(r.body.contact.hidden.email, 'not_shared');
  });

  test('signed out: who they are and the openings, no contact details', async () => {
    const r = await client().get(`/api/jobs/${dishJob.id}/employer`);
    assert.equal(r.status, 200);
    assert.equal(r.body.contact.phone, null);
    assert.equal(r.body.contact.address, null);
    assert.equal(r.body.contact.hidden.phone, 'sign_in');
    assert.equal(r.body.employer.contactPerson, null);
    assert.equal(r.body.openings.length, 2);
  });

  test('a private home: area only; phone and email after applying; the address only once hired', async () => {
    let r = await seeker.get(`/api/jobs/${homeJob.id}/employer`);
    assert.equal(r.body.employer.kind, 'home');
    assert.deepEqual(r.body.employer.area, { city: 'Chicago', state: 'IL', zip: '60657' });
    assert.equal(r.body.contact.phone, null);
    assert.equal(r.body.contact.hidden.phone, 'after_applying');
    assert.equal(r.body.contact.hidden.address, 'after_interview');
    assert.ok(!JSON.stringify(r.body).includes('Quiet Ln'), 'the home address is nowhere in the answer');

    const app = await seeker.post(`/api/jobs/${homeJob.id}/apply`, {});
    assert.equal(app.status, 201);
    r = await seeker.get(`/api/jobs/${homeJob.id}/employer`);
    assert.equal(r.body.contact.phone, '+13125550102');
    assert.equal(r.body.contact.email, 'pat@example.test');
    assert.equal(r.body.contact.address, null);
    assert.equal(r.body.relation.applicationStatus, 'submitted');

    assert.equal((await family.post(`/api/employer/applications/${app.body.application.id}/status`, { status: 'accepted' })).status, 200);
    r = await seeker.get(`/api/jobs/${homeJob.id}/employer`);
    assert.equal(r.body.contact.address, '5 Quiet Ln, Chicago, IL 60657');
    assert.equal(r.body.relation.hired, true);

    // Another job seeker still sees none of it.
    const o = await other.get(`/api/jobs/${homeJob.id}/employer`);
    assert.equal(o.body.contact.phone, null);
    assert.ok(!JSON.stringify(o.body).includes('Quiet Ln'));
  });

  test('details the employer turns off disappear at once', async () => {
    await restaurant.put('/api/employer/profile', { share: { phone: false, address: false } });
    const r = await seeker.get(`/api/jobs/${dishJob.id}/employer`);
    assert.equal(r.body.contact.phone, null);
    assert.equal(r.body.contact.hidden.phone, 'not_shared');
    assert.equal(r.body.contact.address, null);
    const own = await restaurant.get('/api/employer/profile');
    assert.deepEqual(own.body.profile.share, { phone: false, email: false, address: false });
  });

  test('closed or unknown jobs answer 404', async () => {
    assert.equal((await seeker.get('/api/jobs/00000000-0000-0000-0000-000000000000/employer')).status, 404);
    await restaurant.post(`/api/employer/jobs/${dishJob.id}/status`, { status: 'paused' });
    assert.equal((await seeker.get(`/api/jobs/${dishJob.id}/employer`)).status, 404);
    assert.equal((await restaurant.get(`/api/jobs/${dishJob.id}/employer`)).status, 200, 'the employer can still preview it');
  });
});

// A fake of the job-search API: records the calls and answers with these results.
const ad = (id, title, extra = {}) => ({
  id: String(id), title, description: `<b>${title}</b> wanted &amp; trained.`, created: '2026-12-20T10:00:00Z',
  redirect_url: `https://www.adzuna.com/land/ad/${id}`, company: { display_name: 'Lakeview Bistro' },
  location: { display_name: 'Lincoln Park, Chicago', area: ['US', 'Illinois', 'Cook County', 'Chicago'] },
  latitude: 41.925, longitude: -87.65, salary_min: 16, salary_max: 18, salary_is_predicted: '0', contract_time: 'part_time', ...extra,
});
function fakeApi(results) {
  const calls = [];
  return { calls, fetch: async url => { calls.push(String(url)); return { ok: true, json: async () => ({ results }) }; } };
}

describe('dishwashing jobs from other job sites', { skip }, () => {
  before(resetDb);

  test('without an API key nothing is imported and the page is told so', async () => {
    setExternalSource({ keys: { appId: '', appKey: '' } });
    const r = await client().get('/api/external-jobs?zip=60614');
    assert.equal(r.status, 200);
    assert.equal(r.body.configured, false);
    assert.deepEqual(r.body.results, []);
  });

  test('turns API results into listings and keeps only dishwashing work that can be mapped', () => {
    assert.equal(toRow(ad(1, 'Dishwasher')).pay_unit, 'hour');
    assert.equal(toRow(ad(1, 'Dishwasher')).snippet, 'Dishwasher wanted & trained.');
    assert.equal(toRow(ad(1, 'Dishwasher')).state, 'IL');
    assert.equal(toRow(ad(2, 'Dishwasher Repair Technician')), null);
    assert.equal(toRow(ad(3, 'Flight attendant / steward')), null);
    assert.equal(toRow(ad(4, 'Dishwasher', { latitude: null })), null);
    assert.equal(toRow(ad(5, 'Dishwasher', { redirect_url: 'http://insecure.example/x' })), null);
    assert.equal(toRow(ad(6, 'Kitchen Porter', { salary_min: 31000, salary_max: 35000 })).pay_unit, 'year');
  });

  test('a search fetches the area once, stores the listings and returns them nearest first', async () => {
    const api = fakeApi([ad(10, 'Dishwasher'), ad(11, 'Evening Dishwasher', { latitude: 42.046, longitude: -87.694 }), ad(12, 'Appliance installer')]);
    setExternalSource({ keys: { appId: 'id', appKey: 'key' }, fetch: api.fetch });
    const r = await client().get('/api/external-jobs?zip=60614&radius=25');
    assert.equal(r.status, 200);
    assert.equal(r.body.configured, true);
    assert.deepEqual(r.body.sources.map(x => x.name), ['Adzuna']);
    assert.equal(r.body.results[0].source, 'Adzuna');
    assert.equal(r.body.results[0].inAccounts, false, 'Adzuna listings stay off signed-in pages');
    assert.deepEqual(r.body.results.map(x => x.title), ['Dishwasher', 'Evening Dishwasher']);
    assert.equal(r.body.results[0].location.zip, '60614');
    assert.equal(r.body.results[0].url, 'https://www.adzuna.com/land/ad/10');
    assert.ok(r.body.results[0].id.startsWith('web-'));
    assert.equal(api.calls.length, 1);
    assert.match(api.calls[0], /\/jobs\/us\/search\/1\?/);
    assert.match(api.calls[0], /where=60614/);

    // A nearby ZIP in the same area within 12 hours uses what is stored.
    await client().get('/api/external-jobs?zip=60657');
    assert.equal(api.calls.length, 1);
    // Imported listings are not jobs on this site.
    assert.equal((await db.employer.one('SELECT count(*)::int AS n FROM jobs')).n, 0);
  });

  test('listings that stop appearing expire and are deleted; an API error is recorded, not thrown', async () => {
    await db.website.query("UPDATE external_jobs SET expires_at = now() - interval '1 minute' WHERE source_id='11'");
    const r = await client().get('/api/external-jobs?zip=60614&radius=25');
    assert.deepEqual(r.body.results.map(x => x.title), ['Dishwasher']);
    const m = await maintainExternal();
    assert.equal(m.deleted, 1);

    setExternalSource({ keys: { appId: 'id', appKey: 'key' }, fetch: async () => ({ ok: false, status: 401 }) });
    const res = await refreshArea('60614', { force: true });
    assert.equal(res.reason, 'error');
    const f = await db.website.one("SELECT error FROM external_job_fetches WHERE area='606'");
    assert.match(f.error, /401/);
  });
});

describe('dishwashing jobs from Jooble', { skip }, () => {
  const job = (id, title, extra = {}) => ({ title, location: 'Chicago, IL', snippet: '&nbsp;...Hiring <b>Dishwashers.</b>...&nbsp;', salary: '$16.5 - $19.5 per hour',
    source: 'Lensa.com', type: 'Part-time', link: `https://jooble.org/jdp/${id}`, company: 'PF Diner', updated: '2026-12-24T00:00:00.0000000', id: Number(id), ...extra });
  let calls;
  const fakeJooble = jobs => async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true, json: async () => ({ totalCount: jobs.length, jobs }) }; };
  before(async () => { await resetDb(); calls = []; });

  test('salaries in words turn into hourly or yearly pay', () => {
    assert.deepEqual(parseSalary('$16.5 - $19.5 per hour'), { min: 16.5, max: 19.5, unit: 'hour' });
    assert.deepEqual(parseSalary('$35k - $40k per year'), { min: 35000, max: 40000, unit: 'year' });
    assert.deepEqual(parseSalary(''), { min: null, max: null, unit: null });
  });

  test('a search asks Jooble once for the city, keeps mappable dishwashing jobs, labelled Jooble', async () => {
    setExternalSource({ keys: {}, jooble: 'test-key', fetch: fakeJooble([
      job('-2759155569060437060', 'Dishwasher'),
      job('-111', 'Dishwasher / Kitchen Attendant', { location: 'Evanston, IL', type: 'Full-time', salary: '' }),
      job('-222', 'Dishwasher Repair Technician'),
      job('-333', 'Dishwasher', { location: 'Remote' }),
      job('-444', 'Dishwasher', { link: 'https://evil.example/jdp/-444' }),
    ]) });
    const r = await client().get('/api/external-jobs?zip=60614&radius=25');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.sources.map(x => x.name), ['Jooble']);
    assert.deepEqual(r.body.results.map(x => x.title), ['Dishwasher', 'Dishwasher / Kitchen Attendant']);
    const d = r.body.results[0];
    assert.equal(d.source, 'Jooble');
    assert.equal(d.inAccounts, true);
    assert.equal(d.url, 'https://jooble.org/jdp/-2759155569060437060');
    assert.equal(d.snippet, '...Hiring Dishwashers. ...');
    assert.deepEqual([d.pay.min, d.pay.max, d.pay.unit], [16.5, 19.5, 'hour']);
    assert.equal(d.employmentType, 'part_time');
    assert.equal(d.location.city, 'Chicago');
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /jooble\.org\/api\/test-key$/);
    assert.equal(calls[0].body.location, 'Chicago, IL');
    // The same area within a day uses what is stored.
    await client().get('/api/external-jobs?zip=60657');
    assert.equal(calls.length, 1);
    assert.equal((await db.website.one("SELECT requests FROM external_api_usage WHERE source='jooble'")).requests, 1);
  });

  test('the daily request budget is never passed', async () => {
    await db.website.query("UPDATE external_api_usage SET requests=$1 WHERE source='jooble'", [JOOBLE_DAILY_BUDGET]);
    const res = await refreshArea('90210', { force: true });
    assert.equal(res.bySource.jooble.fetched, false);
    assert.match(res.bySource.jooble.error, /budget/);
    assert.equal(calls.length, 1, 'no request was sent');
    setExternalSource(null);
  });
});

describe('dishwasher and restaurant accounts', { skip }, () => {
  before(resetDb);
  const reg = (role, onboarding, n) => client().post('/api/auth/register', {
    role, firstName: 'Dana', lastName: 'Lee', email: `dish${n}@example.com`, phone: String(3125559100 + n),
    password: 'Password123', preferredContact: 'both', onboarding,
  });

  test('a dishwasher account starts with the dishwashing job type; a restaurant account as a business', async () => {
    const seeker = await reg('caregiver', { careType: 'dishwashing', zip: '60614' }, 1);
    assert.equal(seeker.status, 201);
    const cg = await db.jobseeker.one('SELECT care_categories FROM caregiver_profiles WHERE user_id=$1', [seeker.body.user.id]);
    assert.deepEqual(cg.care_categories, ['dishwashing']);

    const restaurant = await reg('employer', { careType: 'dishwashing', orgType: 'business', zip: '60614' }, 2);
    assert.equal(restaurant.status, 201);
    const ep = await db.employer.one('SELECT org_type FROM employer_profiles WHERE user_id=$1', [restaurant.body.user.id]);
    assert.equal(ep.org_type, 'business');

    const family = await reg('employer', { zip: '60614' }, 3);
    assert.equal((await db.employer.one('SELECT org_type FROM employer_profiles WHERE user_id=$1', [family.body.user.id])).org_type, 'family');
    assert.equal((await reg('employer', { orgType: 'casino' }, 4)).status, 400);
  });
});

describe('restaurants near a ZIP code (Overture open data)', { skip }, () => {
  const place = (id, name, lat, lng, more = {}) => ({ id, name, category: 'restaurant', lat, lng, ...more });
  before(async () => {
    await resetDb();
    const { toPlace, storePlaces } = await import('../src/services/restaurants.js');
    await storePlaces([
      place('a1', 'Corner Diner', 41.925, -87.65, { street: '12 N Clark St', city: 'Chicago', state: 'IL', zip: '60614-1234', phone: '+13125550199', website: 'cornerdiner.example', cuisine: 'american_restaurant' }),
      place('a2', 'Far Cafe', 41.98, -87.66, { category: 'coffee_shop', state: 'US-IL' }),
      place('a3', 'Burger Spot', 41.923, -87.653, { category: 'fast_food_restaurant', state: 'IL' }),
      place('a4', 'Downstate Grill', 40.1, -88.2, { state: 'IL' }), place('a7', 'Nowhere Diner', 41.92, -87.65),
      place('a5', '', 41.92, -87.65), place('a6', 'Some Bar', 41.92, -87.65, { category: 'bar' }),
    ].map(toPlace).filter(Boolean));
  });

  test('stored restaurants/cafés/fast food come back nearest first, with tidy public details', async () => {
    assert.equal((await db.website.one('SELECT count(*)::int AS n FROM restaurants')).n, 4, 'no name, a bar or no state: not stored');
    const r = await client().get('/api/restaurants?zip=60614&radius=10');
    assert.equal(r.status, 200);
    assert.equal(r.body.source.name, 'Overture Maps Foundation');
    assert.deepEqual(r.body.results.map(x => x.name), ['Burger Spot', 'Corner Diner', 'Far Cafe']);
    const d = r.body.results.find(x => x.name === 'Corner Diner');
    assert.deepEqual(d.address, { street: '12 N Clark St', city: 'Chicago', state: 'IL', zip: '60614' });
    assert.equal(d.phone, '(312) 555-0199');
    assert.equal(d.website, 'https://cornerdiner.example/');
    assert.equal(d.cuisine, 'American');
    assert.equal(r.body.results.find(x => x.name === 'Far Cafe').kind, 'cafe');
    assert.equal(r.body.results.find(x => x.name === 'Burger Spot').kind, 'fast_food');
    // The radius is capped at 10 miles; Downstate Grill is far away.
    const wide = await client().get('/api/restaurants?zip=60614&radius=100');
    assert.equal(wide.body.radius, 10);
    assert.ok(!wide.body.results.some(x => x.name === 'Downstate Grill'));
    // Restaurants are not jobs on this site.
    assert.equal((await db.employer.one('SELECT count(*)::int AS n FROM jobs')).n, 0);
  });

  test('an area with no stored restaurants gives an empty list', async () => {
    const r = await client().get('/api/restaurants?zip=90210');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.results, []);
  });

  test('a website that is not http(s) is dropped', async () => {
    const { toPlace } = await import('../src/services/restaurants.js');
    assert.equal(toPlace(place('x', 'X', 1, 1, { state: 'IL', website: 'javascript:alert(1)' })).website, null);
  });
});
