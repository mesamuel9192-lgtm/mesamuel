// Job seeker sign-up asks "Are you actively looking for new opportunities?" and, when yes,
// "Have you been out of work for the last 2 months?". Saved privately with the account.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, register } from './helpers.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const body = (role, n, extra = {}) => ({
  role, firstName: 'Jo', lastName: 'Search', email: `search${n}@example.com`, phone: String(3125557700 + n),
  password: 'Password123', preferredContact: 'email', heardFrom: 'search', acceptedTerms: true,
  onboarding: { zip: '60614', careTypes: ['senior-care'] }, ...extra,
});
const row = n => db.jobseeker.one('SELECT actively_looking, unemployed_2_months FROM users WHERE email=$1', [`search${n}@example.com`]);

describe('job search questions at sign-up', { skip }, () => {
  before(() => resetDb());

  test('a job seeker must answer whether they are actively looking', async () => {
    const res = await client().post('/api/auth/register', { ...body('caregiver', 1), activelyLooking: undefined });
    assert.equal(res.status, 400);
    assert.match(res.body.fields?.activelyLooking || '', /actively looking/);
  });

  test('when actively looking, the 2-month question must be answered', async () => {
    const res = await client().post('/api/auth/register', body('caregiver', 2, { activelyLooking: true }));
    assert.equal(res.status, 400);
    assert.match(res.body.fields?.unemployed2Months || '', /2 months/);
  });

  test('yes + yes, yes + no and no are saved; the 2-month answer is dropped when not looking', async () => {
    for (const [n, looking, out, want] of [[3, true, true, [true, true]], [4, true, false, [true, false]], [5, false, true, [false, null]]]) {
      const res = await register(client(), body('caregiver', n, { activelyLooking: looking, unemployed2Months: out }));
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const u = await row(n);
      assert.deepEqual([u.actively_looking, u.unemployed_2_months], want, `case ${n}`);
    }
  });

  test('employers are not asked', async () => {
    const res = await register(client(), body('employer', 6));
    assert.equal(res.status, 201, JSON.stringify(res.body));
  });
});
