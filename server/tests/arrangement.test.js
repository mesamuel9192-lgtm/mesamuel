// On site, hybrid or remote: employers choose it, job seekers see it and can filter by it.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, dbAvailable, resetDb, signUp, caregiverWithProfile, publishedJob } from './helpers.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

describe('Work arrangement', { skip }, () => {
  let emp, seeker, onsite, remote;
  before(async () => {
    await resetDb();
    emp = await signUp('employer');
    onsite = await publishedJob(emp);
    remote = await publishedJob(emp, { title: 'Remote scheduler', workArrangement: 'remote' });
    seeker = await caregiverWithProfile();
  });
  test('stored, shown and filtered', async () => {
    assert.equal(onsite.workArrangement, 'onsite', 'on site by default');
    assert.equal((await seeker.get(`/api/jobs/${remote.id}`)).body.job.workArrangement, 'remote');
    const r = await seeker.get('/api/jobs/nearby?zip=60657&radius=25&arrangement=remote');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.results.map(j => j.id), [remote.id]);
    const bad = await emp.post('/api/employer/jobs', { title: 'X job', description: 'Something', careCategory: 'senior-care', employmentType: 'part_time', zip: '60657', workArrangement: 'moon' });
    assert.equal(bad.status, 400);
  });
});
