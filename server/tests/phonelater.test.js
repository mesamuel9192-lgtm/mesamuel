// SIGNUP_PHONE_CODE=later (no SMS service yet): sign-up needs the email code only, members count as verified with a
// verified email, and the phone check is switched off rather than shown as a broken feature.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, register, signUp, publishedJob, testOutbox, testSms, lastCode } from './helpers.js';
import { config } from '../src/config.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => { config.phoneCodes = true; return closeAll(); });

describe('email first, phone check later', { skip }, () => {
  before(async () => { await resetDb(); config.phoneCodes = false; });

  test('sign-up sends only the email code and creates the account once it is right', async () => {
    const c = client();
    const sentSms = testSms.length;
    const start = c.remember(await c.post('/api/auth/register', {
      role: 'caregiver', firstName: 'Email', lastName: 'First', email: 'emailfirst@example.com', phone: '3125557001',
      password: 'Password123', preferredContact: 'email', acceptedTerms: true, heardFrom: 'search', bestTimeToContact: 'Evenings', onboarding: { zip: '60614', careTypes: ['senior-care'] },
    }));
    assert.equal(start.status, 202, JSON.stringify(start.body));
    assert.equal(start.body.pending.phoneRequired, false);
    assert.equal(testSms.length, sentSms, 'no text message is sent');
    assert.equal(await db.jobseeker.one("SELECT 1 FROM users WHERE email='emailfirst@example.com'"), null, 'no account before the code');
    const code = lastCode(testOutbox.filter(m => m.to === 'emailfirst@example.com').at(-1).text);
    const done = c.remember(await c.post('/api/auth/register/verify', { kind: 'email', code }));
    assert.equal(done.status, 201, JSON.stringify(done.body));
    assert.equal(done.body.user.emailVerified, true);
    assert.equal(done.body.user.phoneVerified, false, 'the phone is kept but not marked checked');
    assert.equal(done.body.user.verified, true);
    assert.equal(done.body.user.phoneCodes, false);
  });

  test('a member with a verified email can apply and message; the phone check is off', async () => {
    const emp = await signUp('employer');
    const job = await publishedJob(emp);
    const seeker = await signUp('caregiver');
    assert.equal(seeker.user.verified, true);
    assert.equal((await seeker.post(`/api/jobs/${job.id}/apply`, { coverNote: 'Hello' })).status, 201);
    assert.equal((await seeker.post('/api/conversations', { recipientId: emp.user.id, jobId: job.id, body: 'Hi' })).status, 201);
    const send = await seeker.post('/api/auth/verify/phone/send');
    assert.equal(send.status, 400);
    assert.match(send.body.error, /not available yet/);
  });

  test('an unverified email still blocks applying', async () => {
    const emp = await signUp('employer');
    const job = await publishedJob(emp);
    const seeker = await signUp('caregiver', { verify: false });
    const r = await seeker.post(`/api/jobs/${job.id}/apply`, {});
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'Verify your email first.');
  });
});
