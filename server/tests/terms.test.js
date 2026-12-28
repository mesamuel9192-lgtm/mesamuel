// Sign-up asks people to accept the Terms of use and Privacy policy; the server requires it and records it.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, register } from './helpers.js';
import { TERMS_VERSION } from '../src/routes/auth.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const body = (role, n, extra = {}) => ({
  role, firstName: 'Terry', lastName: 'Terms', email: `terms${n}@example.com`, phone: String(3125558800 + n),
  password: 'Password123', preferredContact: 'email', heardFrom: 'search',
  onboarding: { zip: '60614', careTypes: ['senior-care'] }, ...extra,
});

describe('accepting the Terms of use and Privacy policy', { skip }, () => {
  before(() => resetDb());

  test('sign-up without ticking the box is refused, with the reason on the box, and nothing is started', async () => {
    for (const acceptedTerms of [undefined, false, 'yes']) {
      const res = await client().post('/api/auth/register', body('caregiver', 1, acceptedTerms === undefined ? {} : { acceptedTerms }));
      assert.equal(res.status, 400, String(acceptedTerms));
      assert.match(res.body.fields?.acceptedTerms || '', /Terms of use and Privacy policy/);
    }
    assert.equal(await db.jobseeker.one("SELECT 1 FROM pending_signups WHERE email='terms1@example.com'"), null);
    assert.equal(await db.jobseeker.one("SELECT 1 FROM users WHERE email='terms1@example.com'"), null);
  });

  test('a job seeker and an employer who accept have the time and version recorded with the account', async () => {
    for (const [role, project, n] of [['caregiver', 'jobseeker', 2], ['employer', 'employer', 3]]) {
      const res = await register(client(), body(role, n, { acceptedTerms: true }));
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const u = await db[project].one('SELECT terms_accepted_at, terms_version FROM users WHERE email=$1', [`terms${n}@example.com`]);
      assert.ok(u.terms_accepted_at, `${role}: time recorded`);
      assert.ok(Date.now() - new Date(u.terms_accepted_at).getTime() < 60_000);
      assert.equal(u.terms_version, TERMS_VERSION);
    }
  });
});
