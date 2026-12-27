// Employer hiring analytics: numbers come from real records, and only the employer's own jobs count.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, dbAvailable, resetDb, signUp, caregiverWithProfile, publishedJob } from './helpers.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

describe('Employer analytics', { skip }, () => {
  let emp, other, job, job2, a, b;
  before(async () => {
    await resetDb();
    emp = await signUp('employer', { first: 'Rosa', last: 'Diaz' });
    other = await signUp('employer', { first: 'Sam', last: 'Lee' });
    job = await publishedJob(emp);
    job2 = await publishedJob(emp, { title: 'Second job' });
    a = await caregiverWithProfile({}, { first: 'Maria', last: 'Gomez' });
    b = await caregiverWithProfile({}, { first: 'Ana', last: 'Ruiz' });
  });

  test('views, funnel, hires, per job and filters', async () => {
    // Views: once per person per day; the employer's own visits do not count.
    await a.get(`/api/jobs/${job.id}`); await a.get(`/api/jobs/${job.id}`); await b.get(`/api/jobs/${job.id}`); await emp.get(`/api/jobs/${job.id}`);
    await new Promise(r => setTimeout(r, 100));
    const appA = (await a.post(`/api/jobs/${job.id}/apply`, {})).body.application.id;
    const appB = (await b.post(`/api/jobs/${job.id}/apply`, {})).body.application.id;
    await a.post(`/api/jobs/${job2.id}/apply`, {});
    assert.equal((await emp.post(`/api/employer/applications/${appA}/status`, { status: 'shortlisted' })).status, 200);
    assert.equal((await emp.post(`/api/employer/applications/${appA}/status`, { status: 'accepted' })).status, 200);
    assert.equal((await emp.post(`/api/employer/applications/${appB}/status`, { status: 'rejected' })).status, 200);

    const r = await emp.get('/api/employer/analytics?days=30');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = r.body;
    assert.equal(d.views.total, 2);
    assert.equal(d.applications.total, 3);
    assert.deepEqual(d.funnel.map(f => f.n), [3, 1, 1, 1], 'a hire counts as having passed every earlier stage');
    assert.equal(d.hires.total, 1);
    assert.equal(d.jobs.active, 2);
    assert.equal(d.series.unit, 'day');
    assert.equal(d.series.points.reduce((s, p) => s + p.applications, 0), 3);
    const pj = d.perJob.find(j => j.id === job.id);
    assert.equal(pj.applications, 2); assert.equal(pj.hired, 1); assert.equal(pj.views, 2);

    const one = (await emp.get(`/api/employer/analytics?days=90&jobId=${job2.id}`)).body;
    assert.equal(one.applications.total, 1);
    assert.equal(one.series.unit, 'week');
    // Another employer's job can't be looked at, and their own numbers are empty.
    assert.equal((await other.get(`/api/employer/analytics?jobId=${job.id}`)).status, 404);
    assert.equal((await other.get('/api/employer/analytics')).body.applications.total, 0);
    assert.equal((await a.get('/api/employer/analytics')).status, 403);
  });
});
