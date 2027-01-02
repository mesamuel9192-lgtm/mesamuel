// Visitors (not signed in) see the jobs near the area their connection shows, as a summary only.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, dbAvailable, resetDb, signUp, publishedJob, client } from './helpers.js';
import { searchJobs } from '../src/services/jobs.js';
import { jobCard } from '../src/services/present.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => { delete process.env.VISITOR_GEO_DEV; return closeAll(); });

describe('local jobs for visitors', { skip }, () => {
  before(async () => {
    await resetDb();
    const emp = await signUp('employer');
    await publishedJob(emp, { title: 'Evening companion', zip: '60657' });
  });

  test('a visitor near the job sees a summary: no job id, link, description, contact or apply address', async () => {
    process.env.VISITOR_GEO_DEV = '41.94,-87.65,Chicago,IL';
    const res = await client().get('/api/jobs/visitor?radius=25');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.origin.label, 'Chicago, IL');
    assert.equal(res.body.total, 1);
    const j = res.body.results[0];
    assert.equal(j.title, 'Evening companion');
    assert.deepEqual(Object.keys(j.location), ['city', 'state']);
    for (const k of ['id', 'description', 'external', 'applyUrl', 'easyApply', 'contact', 'match']) assert.equal(j[k], undefined, `${k} is not sent`);
    const p = res.body.points[0];
    assert.equal(p.key, j.key);
    assert.equal(p.id, undefined);
    assert.ok(Number.isFinite(p.lat) && Number.isFinite(p.lng));
    assert.match(res.headers['cache-control'], /no-store/);
  });

  test('the searches with many short cards leave the long texts in the database; other searches keep them', async () => {
    const where = { origin: { lat: 41.94, lng: -87.65 }, radius: 25 };
    const [short] = await searchJobs({}, { ...where, light: true });
    const [full] = await searchJobs({}, where);
    assert.equal(short.title, 'Evening companion');
    assert.equal(short.description, null);
    assert.ok(full.description, 'matching and job alerts still read the description');
    assert.deepEqual(jobCard(short), jobCard(full), 'the card is the same');
  });

  test('a place sent by the browser is ignored: the server decides the area', async () => {
    process.env.VISITOR_GEO_DEV = '41.94,-87.65,Chicago,IL';
    const res = await client().get('/api/jobs/visitor?radius=25&zip=90001&lat=34.05&lng=-118.24&state=CA&city=Los%20Angeles');
    assert.equal(res.body.origin.label, 'Chicago, IL');
    assert.equal(res.body.total, 1);
    process.env.VISITOR_GEO_DEV = '34.05,-118.24,Los Angeles,CA';
    const far = await client().get('/api/jobs/visitor?radius=25&zip=60657');
    assert.equal(far.body.origin.label, 'Los Angeles, CA');
    assert.equal(far.body.total, 0, 'a ZIP code in the request does not move the search');
  });

  test('no known area: nothing is shown, and the member searches stay closed to visitors', async () => {
    delete process.env.VISITOR_GEO_DEV;
    const none = await client().get('/api/jobs/visitor');
    assert.equal(none.status, 200);
    assert.equal(none.body.origin, null);
    assert.equal(none.body.results.length, 0);
    for (const url of ['/api/jobs/nearby?radius=25', '/api/jobs/map?radius=25']) assert.equal((await client().get(url)).status, 401, url);
  });
});
