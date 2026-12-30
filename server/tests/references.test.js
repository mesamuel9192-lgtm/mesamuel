// References: job seekers can add them at sign-up (or later); employers can find people who have them, but only see
// who they are once the job seeker applied to them or was invited.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, dbAvailable, resetDb, client, register, signUp, caregiverWithProfile, publishedJob } from './helpers.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const REFS = [
  { name: 'Maria Lopez', relationship: 'Former manager', phone: '3125559001', email: 'maria.ref@example.com' },
  { name: 'Sam Lee', relationship: 'Coworker', email: 'sam.ref@example.com' },
];
const base = (email, phone) => ({
  role: 'caregiver', firstName: 'Ref', lastName: 'Seeker', email, phone, password: 'Password123',
  preferredContact: 'both', acceptedTerms: true, heardFrom: 'search', onboarding: { zip: '60614', careTypes: ['senior-care'] },
});

describe('references', { skip }, () => {
  let withRefs, without, emp, other;
  before(async () => {
    await resetDb();
    // Signs up with two references, then fills in the profile (references are kept).
    withRefs = client();
    const res = await register(withRefs, { ...base('refseeker@example.com', '3125558801'), references: REFS });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const p = await withRefs.put('/api/caregiver/profile', { headline: 'Has references', careCategories: ['senior-care'], experienceYears: 2, zip: '60614' });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    without = await caregiverWithProfile({ headline: 'No references' });
    emp = await signUp('employer');
    other = await signUp('employer');
  });

  test('references given at sign-up are saved to the profile', async () => {
    const p = (await withRefs.get('/api/caregiver/profile')).body.profile;
    assert.deepEqual(p.references.map(r => [r.name, r.relationship, r.phone, r.email]),
      [['Maria Lopez', 'Former manager', '+13125559001', 'maria.ref@example.com'], ['Sam Lee', 'Coworker', null, 'sam.ref@example.com']]);
  });

  test('a reference without a name is refused at sign-up, and employers cannot send references', async () => {
    const bad = await client().post('/api/auth/register', { ...base('noname@example.com', '3125558802'), references: [{ name: '', phone: '3125559002' }] });
    assert.equal(bad.status, 400);
    const noContact = await client().post('/api/auth/register', { ...base('nocontact@example.com', '3125558804'), references: [{ name: 'Pat Doe' }] });
    assert.equal(noContact.status, 400, 'a reference needs an email address or a phone number');
    assert.match(Object.values(noContact.body.fields || {}).join(' '), /email address or a phone number/);
    const c = client();
    const res = await register(c, { ...base('emp-refs@example.com', '3125558803'), role: 'employer', references: REFS });
    assert.equal(res.status, 201, JSON.stringify(res.body));   // accepted, but the references are dropped
  });

  test('employers see how many references, can filter and sort by them, but not who they are', async () => {
    const all = (await emp.get('/api/caregivers/nearby?zip=60614&radius=25')).body.results;
    const a = all.find(c => c.id === withRefs.user.id), b = all.find(c => c.id === without.user.id);
    assert.equal(a.referenceCount, 2);
    assert.equal(b.referenceCount, 0);
    assert.ok(!JSON.stringify(all).includes('Maria Lopez') && !JSON.stringify(all).includes('maria.ref@example.com'), 'search leaks references');

    const only = (await emp.get('/api/caregivers/nearby?zip=60614&radius=25&hasReferences=true')).body.results;
    assert.deepEqual(only.map(c => c.id), [withRefs.user.id]);

    const sorted = (await emp.get('/api/caregivers/nearby?zip=60614&radius=25&sort=references')).body.results;
    assert.equal(sorted[0].id, withRefs.user.id);

    const prof = (await emp.get(`/api/caregivers/${withRefs.user.id}`)).body.caregiver;
    assert.equal(prof.referenceCount, 2);
    assert.equal(prof.references, undefined);
  });

  test('an employer the job seeker applied to sees the reference details; others still do not', async () => {
    const job = await publishedJob(emp);
    const ap = await withRefs.post(`/api/jobs/${job.id}/apply`, { coverNote: 'Hello' });
    assert.ok([200, 201].includes(ap.status), JSON.stringify(ap.body));
    const seen = (await emp.get(`/api/caregivers/${withRefs.user.id}`)).body.caregiver;
    assert.deepEqual(seen.references.map(r => r.name).sort(), ['Maria Lopez', 'Sam Lee']);
    const notSeen = (await other.get(`/api/caregivers/${withRefs.user.id}`)).body.caregiver;
    assert.equal(notSeen.references, undefined);
    assert.equal(notSeen.referenceCount, 2);
  });
});
