// Integration tests: real HTTP requests against the site app and the admin app, with four test databases
// standing in for the four Supabase projects (JOBSEEKER/EMPLOYER/WEBSITE/ADMIN_DB_URL_TEST).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from 'otplib';
import {
  db, closeAll, dbAvailable, resetDb, client, adminClient, signUp, register, caregiverWithProfile, publishedJob, testOutbox, testSms, lastCode, member,
} from './helpers.js';
const pub = member();
const seekerView = member('caregiver');
import { flushOutbox, enqueue } from '../src/services/sync.js';
import { emailHash } from '../src/services/accounts.js';
import { hashPassword } from '../src/lib/crypto.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable (set the four *_DB_URL_TEST values; see README)';
after(() => closeAll());

describe('registration and verification', { skip }, () => {
  before(resetDb);

  test('registers a caregiver with contact details and preferences', async () => {
    const c = client();
    const res = await register(c, {
      role: 'caregiver', firstName: 'Ana', lastName: 'Lee', email: 'ana@example.com', phone: '(312) 555-1000',
      password: 'Password123', preferredContact: 'phone', acceptedTerms: true, heardFrom: 'search', bestTimeToContact: 'Weekday mornings', onboarding: { careTypes: ['child-care'] },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.user.email, 'ana@example.com');
    assert.equal(res.body.user.phone, '+13125551000');
    assert.equal(res.body.user.preferredContact, 'phone');
    assert.equal(res.body.user.emailVerified, true, 'the account exists only once both codes were confirmed');
    assert.equal(res.body.user.phoneVerified, true);
    const row = await db.jobseeker.one('SELECT password_hash FROM users WHERE email=$1', ['ana@example.com']);
    assert.match(row.password_hash, /^\$argon2id\$/);
  });

  test('rejects duplicate email and phone', async () => {
    const c = client();
    const res = await c.post('/api/auth/register', {
      role: 'employer', firstName: 'B', lastName: 'C', email: 'ana@example.com', phone: '312-555-1000',
      password: 'Password123', preferredContact: 'email', acceptedTerms: true, heardFrom: 'search', onboarding: { careTypes: ['child-care'] },
    });
    assert.equal(res.status, 409);
    assert.ok(res.body.fields.email);
    assert.ok(res.body.fields.phone);
  });

  test('asks how the person heard about SkiledJob and keeps free text only for "other"', async () => {
    const c = client();
    const base = { firstName: 'Hal', lastName: 'Ng', password: 'Password123', preferredContact: 'email', acceptedTerms: true, onboarding: { careTypes: ['child-care'] } };
    const missing = await c.post('/api/auth/register', { ...base, role: 'caregiver', email: 'heard0@example.com', phone: '3125554400' });
    assert.equal(missing.status, 400);
    assert.ok(missing.body.fields.heardFrom);
    const bad = await c.post('/api/auth/register', { ...base, role: 'caregiver', email: 'heard0@example.com', phone: '3125554400', heardFrom: 'billboard' });
    assert.equal(bad.status, 400);
    const other = await register(client(), { ...base, role: 'employer', email: 'heard1@example.com', phone: '3125554401', heardFrom: 'other', heardFromOther: 'Church bulletin' });
    assert.equal(other.status, 201);
    assert.deepEqual(await db.employer.one('SELECT heard_from, heard_from_other FROM users WHERE email=$1', ['heard1@example.com']), { heard_from: 'other', heard_from_other: 'Church bulletin' });
    const friend = await register(client(), { ...base, role: 'caregiver', email: 'heard2@example.com', phone: '3125554402', heardFrom: 'friend', heardFromOther: 'ignored', referrerName: 'Sam Lee', referrerLocation: 'Chicago, IL' });
    assert.equal(friend.status, 201);
    assert.deepEqual(await db.jobseeker.one('SELECT heard_from, heard_from_other FROM users WHERE email=$1', ['heard2@example.com']), { heard_from: 'friend', heard_from_other: null });
  });

  test('rejects weak passwords and admin roles', async () => {
    const c = client();
    const weak = await c.post('/api/auth/register', { role: 'caregiver', firstName: 'A', lastName: 'B', email: 'w@example.com', phone: '3125559999', password: 'short', preferredContact: 'email', acceptedTerms: true, heardFrom: 'search' });
    assert.equal(weak.status, 400);
    assert.ok(weak.body.fields.password);
    const admin = await c.post('/api/auth/register', { role: 'admin', firstName: 'A', lastName: 'B', email: 'x@example.com', phone: '3125559998', password: 'Password123', preferredContact: 'email', acceptedTerms: true, heardFrom: 'search' });
    assert.equal(admin.status, 400);
  });

  test('sign-up: no account until both codes are right; wrong codes and expired sign-ups create nothing', async () => {
    const c = client();
    const body = { role: 'employer', firstName: 'Eve', lastName: 'Ray', email: 'eve@example.com', phone: '3125551001', password: 'Password123', preferredContact: 'both', acceptedTerms: true, heardFrom: 'search', onboarding: { careTypes: ['senior-care'] } };
    const start = await c.post('/api/auth/register', body);
    assert.equal(start.status, 202);
    assert.equal(start.body.pending.email, 'eve@example.com');
    assert.equal(await db.employer.one("SELECT 1 FROM users WHERE email='eve@example.com'"), null, 'no account yet');
    assert.equal((await c.post('/api/auth/login', { email: 'eve@example.com', password: 'Password123' })).status, 401, 'cannot log in before verifying');
    assert.equal((await client().post('/api/auth/register/verify', { kind: 'email', code: '123456' })).status, 410, 'codes only work in the browser that signed up');

    const wrong = await c.post('/api/auth/register/verify', { kind: 'email', code: '000000' });
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.fields.code, /4 tries left/);
    const emailCode = lastCode(testOutbox.filter(m => m.to === 'eve@example.com').at(-1));
    const half = await c.post('/api/auth/register/verify', { kind: 'email', code: emailCode });
    assert.equal(half.status, 200);
    assert.equal(half.body.pending.emailVerified, true);
    assert.equal(await db.employer.one("SELECT 1 FROM users WHERE email='eve@example.com'"), null, 'still no account with only the email code');
    const sms = testSms.filter(x => x.to === '+13125551001').at(-1);
    const done = c.remember(await c.post('/api/auth/register/verify', { kind: 'phone', code: sms.code }));
    assert.equal(done.status, 201);
    assert.equal(done.body.user.emailVerified, true);
    assert.equal(done.body.user.phoneVerified, true);
    assert.equal((await c.get('/api/auth/me')).body.user.email, 'eve@example.com', 'signed in');
    assert.equal((await db.employer.one("SELECT count(*)::int AS n FROM pending_signups WHERE email='eve@example.com'")).n, 0);

    // Five wrong codes cancel the sign-up: nothing is created and the codes stop working.
    const d = client();
    const b2 = { ...body, email: 'dan@example.com', phone: '3125551002' };
    assert.equal((await d.post('/api/auth/register', b2)).status, 202);
    for (let i = 0; i < 4; i++) assert.equal((await d.post('/api/auth/register/verify', { kind: 'phone', code: '111111' })).status, 400);
    const cancelled = await d.post('/api/auth/register/verify', { kind: 'phone', code: '111111' });
    assert.equal(cancelled.status, 400);
    assert.equal(cancelled.body.cancelled, true);
    const late = await d.post('/api/auth/register/verify', { kind: 'email', code: lastCode(testOutbox.filter(m => m.to === 'dan@example.com').at(-1)) });
    assert.equal(late.status, 410);
    assert.equal(await db.employer.one("SELECT 1 FROM users WHERE email='dan@example.com'"), null);
  });

  test('an email that sends too many sign-up requests is blocked for 24 hours; admins can lift it', async () => {
    const body = n => ({ role: 'caregiver', firstName: 'Spam', lastName: 'Bot', email: 'spam@example.com', phone: `31255520${10 + n}`, password: 'Password123', preferredContact: 'email', acceptedTerms: true, heardFrom: 'search', onboarding: { careTypes: ['child-care'] } });
    for (let i = 0; i < 6; i++) assert.equal((await client().post('/api/auth/register', body(i))).status, 202, `request ${i + 1}`);
    const blocked = await client().post('/api/auth/register', body(7));
    assert.equal(blocked.status, 429);
    assert.match(blocked.body.error, /blocked for 24 hours/);
    const again = await client().post('/api/auth/register', body(8));
    assert.equal(again.status, 429);
    assert.match(again.body.error, /blocked from signing up until/);
    const row = await db.admin.one("SELECT email_hint, blocked_until > now() + interval '23 hours' AS long FROM blocked_signup_emails");
    assert.deepEqual(row, { email_hint: 'sp***@example.com', long: true }, 'only a masked hint is stored');
    assert.equal((await client().post('/api/auth/register', { ...body(9), email: 'someone.else@example.com' })).status, 202, 'other emails are not affected');
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','blk'),('::1/128','blk6') ON CONFLICT DO NOTHING");
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('super_admin','Bo','Lock','blocks@example.com',$1)", [await hashPassword('AdminPassword1')]);
    const admin = adminClient();
    const s1 = admin.remember(await admin.post('/api/admin/auth/login', { email: 'blocks@example.com', password: 'AdminPassword1' }));
    assert.equal(s1.body.mfa, 'off', 'two-step verification is off until the admin turns it on');
    const list = await admin.get('/api/admin/fraud/blocked-emails');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.results.map(b => b.emailHint), ['sp***@example.com']);
    assert.equal((await admin.post(`/api/admin/fraud/blocked-emails/${list.body.results[0].id}/release`, {})).status, 200);
    assert.equal((await client().post('/api/auth/register', body(10))).status, 202, 'lifted');
    await db.admin.query("DELETE FROM vpn_networks WHERE label IN ('blk','blk6')");
  });

  test('changing phone clears its verification', async () => {
    const c = await signUp('caregiver');
    const res = await c.patch('/api/auth/account', { phone: '3125557777' });
    assert.equal(res.body.user.phoneVerified, false);
    assert.equal(res.body.user.emailVerified, true);
  });

  test('password reset works with the emailed code and signs out other sessions', async () => {
    const c = await signUp('caregiver', { email: 'reset@example.com' });
    const anon = client();
    assert.equal((await anon.post('/api/auth/password/forgot', { email: 'reset@example.com' })).status, 200);
    assert.equal((await anon.post('/api/auth/password/forgot', { email: 'nobody@example.com' })).status, 200, 'same answer for unknown emails');
    const code = lastCode(testOutbox.filter(m => m.to === 'reset@example.com').at(-1));
    assert.equal((await anon.post('/api/auth/password/reset', { email: 'reset@example.com', code, password: 'NewPassword456' })).status, 200);
    assert.equal((await c.get('/api/caregiver/profile')).status, 401, 'old session revoked');
    assert.equal((await client().post('/api/auth/login', { email: 'reset@example.com', password: 'NewPassword456' })).status, 200);
  });
});

describe('login, sessions and access control', { skip }, () => {
  before(resetDb);

  test('logs in, logs out, and locks after repeated failures', async () => {
    await signUp('employer', { email: 'boss@example.com' });
    const c = client();
    assert.equal((await c.post('/api/auth/login', { email: 'boss@example.com', password: 'nope' })).status, 401);
    c.remember(await c.post('/api/auth/login', { email: 'boss@example.com', password: 'Password123' }));
    assert.equal((await c.get('/api/auth/me')).body.user.email, 'boss@example.com');
    await c.post('/api/auth/logout');
    assert.equal((await c.get('/api/auth/me')).body.user, null);
    for (let i = 0; i < 5; i++) await client().post('/api/auth/login', { email: 'boss@example.com', password: 'wrong' });
    assert.equal((await client().post('/api/auth/login', { email: 'boss@example.com', password: 'Password123' })).status, 403, 'locked');
  });

  test('requires a CSRF token on changes', async () => {
    const c = await signUp('caregiver');
    const token = c.csrf;
    c.csrf = null;
    assert.equal((await c.put('/api/caregiver/profile', { headline: 'x' })).status, 403);
    c.csrf = token;
    assert.equal((await c.put('/api/caregiver/profile', { headline: 'x' })).status, 200);
  });

  test('refuses cross-site requests', async () => {
    const c = await signUp('caregiver');
    const res = await c.agent.put('/api/caregiver/profile').set('X-CSRF-Token', c.csrf).set('Origin', 'https://evil.example').send({ headline: 'x' });
    assert.equal(res.status, 403);
  });

  test('unauthenticated users get 401 on protected endpoints', async () => {
    const anon = client();
    const someId = '00000000-0000-4000-8000-000000000000';
    for (const url of ['/api/jobs/nearby?zip=60614', '/api/jobs/map?zip=60614', `/api/jobs/${someId}`, `/api/jobs/${someId}/employer`, `/api/jobs/${someId}/apply-external`,
      '/api/caregivers/nearby?zip=60614', '/api/caregivers/map?zip=60614', `/api/caregivers/${someId}`, '/api/external-jobs?zip=60614', '/api/restaurants?zip=60614']) {
      const r = await anon.get(url);
      assert.equal(r.status, 401, url);
      assert.equal(r.body.error, 'Log in or join free to search and apply for jobs.');
    }
    for (const url of ['/api/caregiver/profile', '/api/employer/jobs', '/api/employer/applications', '/api/conversations', '/api/notifications', '/api/caregiver/recommended-jobs']) {
      assert.equal((await anon.get(url)).status, 401, url);
    }
  });

  test('caregivers cannot use employer functions and vice versa', async () => {
    const cg = await signUp('caregiver');
    const emp = await signUp('employer');
    assert.equal((await cg.get('/api/employer/jobs')).status, 403);
    assert.equal((await cg.post('/api/employer/jobs', {})).status, 403);
    assert.equal((await cg.get('/api/employer/applications')).status, 403);
    assert.equal((await cg.post('/api/employer/invitations', {})).status, 403);
    assert.equal((await emp.get('/api/caregiver/profile')).status, 403);
    assert.equal((await emp.get('/api/caregiver/recommended-jobs')).status, 403);
  });

  test('the admin API is not served by the public site, and member cookies mean nothing to the admin app', async () => {
    const reg = await register(client(), {
      role: 'caregiver', firstName: 'A', lastName: 'B', email: 'cookie@example.com', phone: '3125550777', password: 'Password123', preferredContact: 'email', acceptedTerms: true, heardFrom: 'search', onboarding: { careTypes: ['child-care'] },
    });
    assert.equal(reg.status, 201);
    const cookie = reg.headers['set-cookie'].map(c => c.split(';')[0]).join('; ');
    assert.equal((await client().agent.get('/api/admin/accounts').set('Cookie', cookie)).status, 404);
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','test'),('::1/128','test6') ON CONFLICT DO NOTHING");
    assert.equal((await adminClient().agent.get('/api/admin/accounts').set('Cookie', cookie)).status, 401);
    await db.admin.query("DELETE FROM vpn_networks WHERE label IN ('test','test6')");
  });
});

describe('profiles, jobs, search, maps and privacy', { skip }, () => {
  let emp, cgNear, cgFar, job;
  before(async () => {
    await resetDb();
    emp = await signUp('employer');
    cgNear = await caregiverWithProfile({ skills: ['Companionship', 'Meal prep'], certifications: ['CPR'] }, { zip: '60614' });
    cgFar = await caregiverWithProfile({ skills: [], certifications: [] }, { zip: '90210' });
    await cgNear.patch('/api/auth/account', { showEmail: false, showPhone: true });
    job = await publishedJob(emp);
  });

  test('caregiver profile saves availability, start date and its sharing choice', async () => {
    const res = await cgNear.put('/api/caregiver/profile', {
      availability: { tz: 'America/Chicago', days: { tue: [{ from: '22:00', to: '06:00' }, { from: '13:30', to: '17:00' }], sat: [] } },
      availableFrom: '2027-01-15', hoursPerWeek: 20, shareAvailability: true,
    });
    assert.deepEqual(res.body.profile.availability, { tz: 'America/Chicago', days: { tue: [{ from: '13:30', to: '17:00' }, { from: '22:00', to: '06:00' }] } });
    assert.equal(res.body.profile.availableFrom, '2027-01-15');
    await cgNear.put('/api/caregiver/profile', { availability: { tz: 'America/New_York', days: { mon: [{ from: '07:00', to: '12:00' }], wed: [{ from: '06:00', to: '11:30' }] } } });
  });

  test('availability needs a real time zone and real times; the old shift grid is no longer accepted', async () => {
    for (const availability of [
      { tz: 'Mars/Olympus', days: { mon: [{ from: '09:00', to: '17:00' }] } },
      { tz: 'America/Chicago', days: { mon: [{ from: '9am', to: '17:00' }] } },
      { tz: 'America/Chicago', days: { mon: [{ from: '09:00', to: '09:00' }] } },
      { tz: 'America/Chicago', days: { mon: Array(4).fill({ from: '09:00', to: '10:00' }) } },
      { mon: ['morning'] },
    ]) assert.equal((await cgNear.put('/api/caregiver/profile', { availability })).status, 400, JSON.stringify(availability));
  });

  test('resume link: https only, shown to related employers only, and can be removed', async () => {
    for (const resumeUrl of ['http://example.com/cv.pdf', 'javascript:alert(1)', 'not a link', 'https://' + 'a'.repeat(600) + '.com'])
      assert.equal((await cgNear.put('/api/caregiver/profile', { resumeUrl })).status, 400, resumeUrl);
    const url = 'https://drive.example.com/file/d/abc123/view';
    const saved = await cgNear.put('/api/caregiver/profile', { resumeUrl: url });
    assert.equal(saved.body.profile.resumeUrl, url);
    assert.equal((await cgNear.get(`/api/caregivers/${cgNear.user.id}`)).body.caregiver.resumeUrl, url); // own profile
    assert.equal((await seekerView.get(`/api/caregivers/${cgNear.user.id}`)).body.caregiver.resumeUrl, undefined);
    assert.equal((await cgNear.put('/api/caregiver/profile', { resumeUrl: '' })).body.profile.resumeUrl, null);
    await cgNear.put('/api/caregiver/profile', { resumeUrl: url });
  });

  test('a job seeker can make the resume public: every signed-in employer sees it, references stay private', async () => {
    const seeker = await signUp('caregiver', { first: 'Resume', last: 'Public' });
    const stranger = await signUp('employer');
    const url = 'https://drive.example.com/file/d/public-cv/view';
    await seeker.put('/api/caregiver/profile', { resumeUrl: url, isVisible: true });
    const view = async c => (await c.get(`/api/caregivers/${seeker.user.id}`)).body.caregiver;
    assert.equal((await view(stranger)).resumeUrl, undefined, 'private by default');
    assert.equal((await view(stranger)).resumePublic, false);

    const on = await seeker.put('/api/caregiver/profile', { resumePublic: true });
    assert.equal(on.body.profile.resumePublic, true);
    const seen = await view(stranger);
    assert.equal(seen.resumeUrl, url);
    assert.deepEqual(seen.resumeFiles, []);
    assert.equal(seen.references, undefined, 'references are only for related employers');
    assert.equal(seen.documents, undefined);
    assert.equal((await client().get(`/api/caregivers/${seeker.user.id}`)).status, 401, 'visitors must log in');
    assert.equal((await view(await signUp('caregiver'))).resumeUrl, undefined, 'other job seekers do not see it');

    await seeker.put('/api/caregiver/profile', { resumePublic: false });
    assert.equal((await view(stranger)).resumeUrl, undefined);
  });

  test('rejects an unknown ZIP code', async () => {
    const res = await cgNear.put('/api/caregiver/profile', { zip: '00000' });
    assert.equal(res.status, 400);
    assert.ok(res.body.fields.zip);
  });

  test('job search is radius-limited and sorted by distance', async () => {
    await publishedJob(emp, { title: 'Far job', zip: '90210' });
    const res = await pub.get('/api/jobs/nearby?zip=60614&radius=10');
    assert.equal(res.status, 200);
    assert.ok(res.body.results.some(j => j.id === job.id));
    assert.ok(!res.body.results.some(j => j.title === 'Far job'));
    const d = res.body.results.map(j => j.distanceMiles);
    assert.deepEqual(d, [...d].sort((a, b) => a - b));
  });

  test('job search filters by pay, day and start date', async () => {
    const anon = pub;
    assert.equal((await anon.get('/api/jobs/nearby?zip=60614&radius=10&payMin=30')).body.results.length, 0);
    assert.ok((await anon.get('/api/jobs/nearby?zip=60614&radius=10&day=mon')).body.results.length >= 1);
    assert.equal((await anon.get('/api/jobs/nearby?zip=60614&radius=10&day=sun')).body.results.length, 0);
    assert.equal((await anon.get('/api/jobs/nearby?zip=60614&radius=10&startsBefore=2027-01-01')).body.results.length, 0);
  });

  test('drafts are not searchable', async () => {
    const draft = await emp.post('/api/employer/jobs', { title: 'Secret draft', description: 'x', careCategory: 'senior-care', employmentType: 'part_time', zip: '60614' });
    const res = await pub.get('/api/jobs/nearby?zip=60614&radius=50');
    assert.ok(!res.body.results.some(j => j.id === draft.body.job.id));
    assert.equal((await pub.get(`/api/jobs/${draft.body.job.id}`)).status, 404);
  });

  test('a hidden start date is not shown to caregivers', async () => {
    const hidden = await publishedJob(emp, { title: 'Hidden start', showStartDate: false });
    const res = await pub.get(`/api/jobs/${hidden.id}`);
    assert.equal(res.body.job.startDate, null);
  });

  test('caregiver search and map never expose contact details or exact locations', async () => {
    // Give the caregiver a precise device location; it must never come back.
    await cgNear.put('/api/caregiver/profile', { zip: '60614', deviceLocation: { lat: 41.92101, lng: -87.64777 } });
    const anon = pub;
    for (const url of ['/api/caregivers/nearby?zip=60614&radius=25', '/api/caregivers/map?zip=60614&radius=25']) {
      const text = JSON.stringify((await anon.get(url)).body);
      assert.ok(!text.includes('@example.com'), 'no emails');
      assert.ok(!text.includes('+1312'), 'no phones');
      assert.ok(!text.includes('41.92101') && !text.includes('-87.64777'), 'no device coordinates');
    }
    const pts = (await anon.get('/api/caregivers/map?zip=60614&radius=25')).body.points;
    const me = pts.find(p => p.id === cgNear.user.id);
    assert.equal(me.lat, 41.9227, 'map point is the ZIP centre');
    assert.equal(me.lng, -87.6533);
  });

  test('profile contact details: hidden from the public, verified opt-in only for employers', async () => {
    const seen = await seekerView.get(`/api/caregivers/${cgNear.user.id}`);
    assert.equal(seen.body.caregiver.contact, undefined);
    assert.equal(seen.body.caregiver.references, undefined);
    const forEmp = await emp.get(`/api/caregivers/${cgNear.user.id}`);
    assert.equal(forEmp.body.caregiver.contact.email, null, 'email not shown: caregiver chose not to');
    assert.equal(forEmp.body.caregiver.contact.phone, cgNear.user.phone, 'verified phone shown by choice');
  });

  test('recommended jobs are ranked with match %, distance and explanations', async () => {
    const res = await cgNear.get('/api/caregiver/recommended-jobs?radius=25');
    assert.equal(res.status, 200);
    const top = res.body.results[0];
    assert.ok(top.match.score >= 0 && top.match.score <= 100);
    assert.ok(top.match.reasons.length > 0);
    assert.equal(typeof top.distanceMiles, 'number');
    const scores = res.body.results.map(j => j.match.score);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  });

  test('clients cannot inject or change match scores', async () => {
    const a = await cgNear.get('/api/caregiver/recommended-jobs?radius=25');
    const b = await cgNear.get('/api/caregiver/recommended-jobs?radius=25&score=100&match=100&weights=%7B%22distance%22:0%7D');
    assert.deepEqual(a.body.results.map(j => [j.id, j.match.score]), b.body.results.map(j => [j.id, j.match.score]));
    const put = await cgNear.put('/api/caregiver/profile', { matchScore: 100 });
    assert.equal(put.status, 200, 'unknown fields are ignored');
    const c = await cgNear.get('/api/caregiver/recommended-jobs?radius=25');
    assert.deepEqual(a.body.results.map(j => j.match.score), c.body.results.map(j => j.match.score));
  });

  test('recommended caregivers for a job: nearby, skilled caregiver ranks first', async () => {
    const res = await emp.get(`/api/employer/jobs/${job.id}/recommended-caregivers?radius=50&allCategories=true`);
    assert.equal(res.status, 200);
    assert.equal(res.body.results[0].id, cgNear.user.id);
    assert.ok(!res.body.results.some(c => c.id === cgFar.user.id), 'outside the radius');
    assert.ok(!JSON.stringify(res.body).includes('@example.com'));
  });

  test('Dishwasher / Dish cleaner jobs: employers post them, matching job seekers get them recommended', async () => {
    const dishJob = await publishedJob(emp, {
      title: 'Dishwasher for a busy kitchen', description: 'Evening shifts washing dishes and keeping the kitchen clean.',
      careCategory: 'dishwashing', skills: ['Dishwashing', 'Kitchen cleaning'], certifications: [], experienceYears: 0,
      schedule: { fri: ['evening'], sat: ['evening'] }, zip: '60614',
    });
    assert.equal(dishJob.careCategory, 'dishwashing');
    const washer = await caregiverWithProfile({
      careCategories: ['dishwashing'], skills: ['Dishwashing', 'Kitchen cleaning'], certifications: [],
      availability: { tz: 'America/Chicago', days: { fri: [{ from: '16:00', to: '23:00' }], sat: [{ from: '16:00', to: '23:00' }] } },
    }, { zip: '60614' });
    const rec = await washer.get('/api/caregiver/recommended-jobs?radius=25');
    assert.equal(rec.body.results[0].id, dishJob.id, 'only dishwashing jobs, the fitting one first');
    assert.ok(rec.body.results.every(j => j.careCategory === 'dishwashing'));
    assert.ok(rec.body.results[0].mapPoint, 'shown on the map');
    const forJob = await emp.get(`/api/employer/jobs/${dishJob.id}/recommended-caregivers?radius=25`);
    assert.equal(forJob.body.results[0].id, washer.user.id);
    assert.ok(forJob.body.results[0].match.score >= 75);
    assert.ok(forJob.body.origin.lat, 'job location for the map');
    assert.equal((await emp.post('/api/employer/jobs', { title: 'x', careCategory: 'dish-washing' })).status, 400);
  });

  test('dishwasher jobs need shifts and a start date', async () => {
    const base = { title: 'Dishwasher', description: 'Wash dishes.', careCategory: 'dishwashing', employmentType: 'part_time', zip: '60614' };
    const noShift = await emp.post('/api/employer/jobs', { ...base, startDate: '2027-03-01' });
    assert.equal(noShift.status, 400); assert.ok(noShift.body.fields.schedule);
    const noStart = await emp.post('/api/employer/jobs', { ...base, schedule: { fri: ['evening'] } });
    assert.equal(noStart.status, 400); assert.ok(noStart.body.fields.startDate);
    const noZip = await emp.post('/api/employer/jobs', { ...base, zip: undefined, schedule: { fri: ['evening'] }, startDate: '2027-03-01' });
    assert.equal(noZip.status, 400);
  });

  test('a job schedule can give exact hours per day; matching and the day filter read them', async () => {
    const job = await publishedJob(emp, {
      title: 'Kitchen helper, weekend evenings', description: 'Prep and clean in a busy kitchen.',
      careCategory: 'dishwashing', skills: ['Kitchen cleaning'], certifications: [], experienceYears: 0, zip: '60614',
      schedule: { tz: 'America/Chicago', days: { sat: [{ from: '17:00', to: '23:00' }], sun: [{ from: '16:30', to: '22:00' }] } },
    });
    assert.deepEqual(job.schedule.days.sat, [{ from: '17:00', to: '23:00' }], 'kept as entered');
    const fits = await caregiverWithProfile({
      careCategories: ['dishwashing'], skills: ['Kitchen cleaning'], certifications: [],
      availability: { tz: 'America/Chicago', days: { sat: [{ from: '15:00', to: '23:30' }], sun: [{ from: '15:00', to: '23:30' }] } },
    }, { zip: '60614' });
    const rec = await fits.get('/api/caregiver/recommended-jobs?radius=25');
    const mine = rec.body.results.find(j => j.id === job.id);
    assert.ok(mine, 'recommended');
    assert.equal(mine.match.factors.availability.score, 1, 'free for every hour the job needs');
    const sat = await fits.get('/api/jobs/nearby?day=sat&category=dishwashing&radius=25&zip=60614');
    assert.ok(sat.body.results.some(j => j.id === job.id), 'found by the Saturday filter');
    const bad = await emp.post('/api/employer/jobs', { title: 'x', description: 'y', careCategory: 'dishwashing', employmentType: 'part_time', zip: '60614', startDate: '2027-03-01',
      schedule: { tz: 'America/Chicago', days: { mon: [{ from: '9am', to: '17:00' }] } } });
    assert.equal(bad.status, 400);
  });

  test('dishwashing recommendations need times, ZIP and start date; IP area is a hint; ranked, sortable, filterable', async () => {
    // Chicago (60614) IP headers, as Vercel would add them.
    const ipChicago = r => r.set('x-vercel-ip-country', 'US').set('x-vercel-ip-latitude', '41.92').set('x-vercel-ip-longitude', '-87.65').set('x-vercel-ip-postal-code', '60614');
    const seeker = await signUp('caregiver', { zip: '60614' }); // a ZIP from sign-up, but no times or start date yet
    const first = await ipChicago(seeker.get('/api/caregiver/dishwashing-jobs'));
    assert.equal(first.status, 200);
    assert.equal(first.body.ready, false);
    assert.deepEqual(first.body.missing, ['availability', 'availableFrom']);
    assert.equal(first.body.ipArea.zip, '60614', 'IP area suggested');
    assert.equal(first.body.results, undefined);

    await seeker.put('/api/caregiver/profile', {
      careCategories: ['dishwashing'], skills: ['Dishwashing'], availableFrom: '2027-02-01', shareAvailability: true,
      availability: { tz: 'America/Chicago', days: { fri: [{ from: '16:00', to: '23:30' }], sat: [{ from: '16:00', to: '23:30' }] } },
    });
    const evening = await publishedJob(emp, { title: 'Evening dishwasher', careCategory: 'dishwashing', skills: ['Dishwashing'], certifications: [], experienceYears: 0,
      schedule: { fri: ['evening'], sat: ['evening'] }, startDate: '2027-02-15', zip: '60614', payMin: 17, payMax: 19 });
    const morning = await publishedJob(emp, { title: 'Breakfast dishwasher', careCategory: 'dishwashing', skills: ['Dishwashing'], certifications: [], experienceYears: 0,
      schedule: { mon: ['morning'] }, startDate: '2027-01-20', zip: '60657', payMin: 28, payMax: 30 });
    await publishedJob(emp, { title: 'Nanny (not dishwashing)', zip: '60614' });

    const best = await ipChicago(seeker.get('/api/caregiver/dishwashing-jobs?radius=25'));
    assert.equal(best.body.ready, true);
    assert.equal(best.body.results[0].id, evening.id, 'the job matching their shifts ranks first');
    assert.ok(best.body.results.every(j => j.careCategory === 'dishwashing'));
    assert.ok(best.body.results[0].match.factors.availability.score > best.body.results.find(j => j.id === morning.id).match.factors.availability.score);
    assert.ok(best.body.results[0].mapPoint);
    assert.equal(best.body.origin.kind, 'profile');
    assert.equal(best.body.ipArea.milesFromProfile, 0);

    const byPay = await seeker.get('/api/caregiver/dishwashing-jobs?radius=25&sort=pay');
    assert.equal(byPay.body.results[0].id, morning.id);
    const bySoonest = await seeker.get('/api/caregiver/dishwashing-jobs?radius=25&sort=start');
    assert.equal(bySoonest.body.results[0].id, morning.id);
    const mornings = await seeker.get('/api/caregiver/dishwashing-jobs?radius=25&shift=morning');
    assert.deepEqual(mornings.body.results.map(j => j.id), [morning.id]);

    const fromIp = await ipChicago(seeker.get('/api/caregiver/dishwashing-jobs?origin=ip'));
    assert.equal(fromIp.body.origin.kind, 'ip');
    assert.equal((await seeker.get('/api/caregiver/dishwashing-jobs?origin=ip')).status, 400, 'no IP area: ask to use the ZIP');
    assert.equal((await emp.get('/api/caregiver/dishwashing-jobs')).status, 403);
  });

  test("employers can't see or manage other employers' jobs", async () => {
    const other = await signUp('employer');
    assert.equal((await other.get(`/api/employer/jobs/${job.id}`)).status, 404);
    assert.equal((await other.put(`/api/employer/jobs/${job.id}`, {})).status, 404);
    assert.equal((await other.post(`/api/employer/jobs/${job.id}/status`, { status: 'paused' })).status, 404);
    assert.equal((await other.get(`/api/employer/jobs/${job.id}/recommended-caregivers`)).status, 404);
  });
});

describe('applications and interviews', { skip }, () => {
  let emp, cg, job;
  before(async () => {
    await resetDb();
    emp = await signUp('employer');
    cg = await caregiverWithProfile();
    job = await publishedJob(emp);
  });

  test('unverified caregivers cannot apply', async () => {
    const u = await signUp('caregiver', { verify: false });
    const res = await u.post(`/api/jobs/${job.id}/apply`, {});
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'verification_required');
  });

  let appId;
  test('applies once; duplicates are refused; the employer is notified', async () => {
    const res = await cg.post(`/api/jobs/${job.id}/apply`, { coverNote: 'I would love to help.' });
    assert.equal(res.status, 201);
    appId = res.body.application.id;
    assert.equal((await cg.post(`/api/jobs/${job.id}/apply`, {})).status, 409);
    const n = await emp.get('/api/notifications');
    assert.ok(n.body.results.some(x => x.type === 'application.new'));
  });

  test("employers see applications to their own jobs only", async () => {
    const mine = await emp.get('/api/employer/applications');
    assert.equal(mine.body.results.length, 1);
    assert.equal(typeof mine.body.results[0].matchScore, 'number');
    const other = await signUp('employer');
    assert.equal((await other.get('/api/employer/applications')).body.results.length, 0);
    assert.equal((await other.get(`/api/employer/applications/${appId}`)).status, 404);
    assert.equal((await other.post(`/api/employer/applications/${appId}/status`, { status: 'rejected' })).status, 404);
  });

  test('status flow: opened -> under review -> shortlisted -> interview -> accepted, with history', async () => {
    const open = await emp.get(`/api/employer/applications/${appId}`);
    assert.equal(open.body.application.status, 'under_review');
    assert.equal((await emp.post(`/api/employer/applications/${appId}/status`, { status: 'shortlisted' })).body.application.status, 'shortlisted');
    const when = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const iv = await emp.post(`/api/employer/applications/${appId}/interviews`, { scheduledAt: when, mode: 'video', durationMinutes: 30 });
    assert.equal(iv.status, 201);
    const resp = await cg.post(`/api/interviews/${iv.body.interview.id}/respond`, { action: 'accept' });
    assert.equal(resp.body.interview.status, 'scheduled');
    const mine = await cg.get('/api/caregiver/applications');
    assert.equal(mine.body.results[0].status, 'interview_scheduled');
    await emp.post(`/api/employer/applications/${appId}/status`, { status: 'accepted' });
    const hist = (await emp.get(`/api/employer/applications/${appId}`)).body.application.history.map(h => h.to);
    assert.deepEqual(hist, ['submitted', 'under_review', 'shortlisted', 'interview_requested', 'interview_scheduled', 'accepted']);
  });

  test('a caregiver can propose another interview time and the employer can accept it', async () => {
    const job2 = await publishedJob(emp, { title: 'Second job' });
    const a = await cg.post(`/api/jobs/${job2.id}/apply`, {});
    const iv = await emp.post(`/api/employer/applications/${a.body.application.id}/interviews`, { scheduledAt: new Date(Date.now() + 86_400_000 * 2).toISOString(), mode: 'phone' });
    const later = new Date(Date.now() + 86_400_000 * 4).toISOString();
    assert.equal((await cg.post(`/api/interviews/${iv.body.interview.id}/respond`, { action: 'propose', proposedAt: later })).body.interview.status, 'reschedule_requested');
    const acc = await emp.post(`/api/interviews/${iv.body.interview.id}/update`, { action: 'accept_proposal' });
    assert.equal(acc.body.interview.status, 'scheduled');
    assert.equal(new Date(acc.body.interview.scheduledAt).toISOString(), later);
  });

  test('withdrawing, then reapplying only when the employer allows it', async () => {
    const strict = await publishedJob(emp, { title: 'No reapply' });
    const a = await cg.post(`/api/jobs/${strict.id}/apply`, {});
    assert.equal((await cg.post(`/api/caregiver/applications/${a.body.application.id}/withdraw`)).status, 200);
    assert.equal((await cg.post(`/api/jobs/${strict.id}/apply`, {})).status, 409);
    const lenient = await publishedJob(emp, { title: 'Reapply ok', allowReapply: true });
    const b = await cg.post(`/api/jobs/${lenient.id}/apply`, {});
    await cg.post(`/api/caregiver/applications/${b.body.application.id}/withdraw`);
    assert.equal((await cg.post(`/api/jobs/${lenient.id}/apply`, {})).status, 201);
  });

  test("a caregiver can't withdraw someone else's application", async () => {
    const other = await caregiverWithProfile();
    assert.equal((await other.post(`/api/caregiver/applications/${appId}/withdraw`)).status, 404);
  });
});

describe('employer invitations and limits', { skip }, () => {
  let emp, job, cgs;
  before(async () => {
    await resetDb();
    emp = await signUp('employer');
    job = await publishedJob(emp);
    cgs = [];
    for (let i = 0; i < 4; i++) cgs.push(await caregiverWithProfile());
  });

  test('free employers can send 2 invitations per 15 days', async () => {
    for (let i = 0; i < 2; i++) {
      const r = await emp.post('/api/employer/invitations', { caregiverId: cgs[i].user.id, jobId: job.id, message: 'Hi!' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    }
    const third = await emp.post('/api/employer/invitations', { caregiverId: cgs[2].user.id, jobId: job.id });
    assert.equal(third.status, 429);
    assert.equal((await emp.get('/api/employer/invitations/quota')).body.remaining, 0);
  });

  test('the limit holds against simultaneous requests', async () => {
    const e2 = await signUp('employer');
    const j2 = await publishedJob(e2);
    const results = await Promise.all(cgs.map(c => e2.post('/api/employer/invitations', { caregiverId: c.user.id, jobId: j2.id })));
    assert.equal(results.filter(r => r.status === 201).length, 2);
    assert.equal((await db.employer.one('SELECT count(*)::int AS n FROM invitations WHERE employer_id=$1', [e2.user.id])).n, 2);
  });

  test('paid employers get 50, and duplicates are refused', async () => {
    const e3 = await signUp('employer');
    const j3 = await publishedJob(e3);
    await db.employer.query("INSERT INTO subscriptions (employer_id, plan, ends_at) VALUES ($1,'paid', now() + interval '30 days')", [e3.user.id]);
    const q = await e3.get('/api/employer/invitations/quota');
    assert.equal(q.body.limit, 50);
    assert.equal((await e3.post('/api/employer/invitations', { caregiverId: cgs[0].user.id, jobId: j3.id })).status, 201);
    assert.equal((await e3.post('/api/employer/invitations', { caregiverId: cgs[0].user.id, jobId: j3.id })).status, 409);
  });

  test('deleting invitation rows is the only way to free a slot (no client counter)', async () => {
    const r = await emp.post('/api/employer/invitations', { caregiverId: cgs[3].user.id, jobId: job.id, used: 0, remaining: 99 });
    assert.equal(r.status, 429);
  });

  test('caregiver sees the invitation as viewed, accepts, and an application is created', async () => {
    const list = await cgs[0].get('/api/caregiver/invitations');
    const inv = list.body.results.find(i => i.job.id === job.id);
    assert.equal(inv.status, 'viewed');
    const res = await cgs[0].post(`/api/caregiver/invitations/${inv.id}/respond`, { action: 'accept' });
    assert.ok(res.body.applicationId);
    const sent = await emp.get('/api/employer/invitations');
    assert.equal(sent.body.results.find(i => i.id === inv.id).status, 'accepted');
    assert.equal((await emp.get(`/api/employer/applications?jobId=${job.id}`)).body.results.length, 1);
  });

  test('cannot invite to a job that is not published', async () => {
    const draft = await emp.post('/api/employer/jobs', { title: 'Draft', description: 'x', careCategory: 'senior-care', employmentType: 'part_time', zip: '60614' });
    const e4 = await signUp('employer');
    const r = await emp.post('/api/employer/invitations', { caregiverId: cgs[3].user.id, jobId: draft.body.job.id });
    assert.equal(r.status, 400);
    assert.equal((await e4.post('/api/employer/invitations', { caregiverId: cgs[3].user.id, jobId: job.id })).status, 404, "can't use another employer's job");
  });
});

describe('messaging', { skip }, () => {
  let emp, cg, stranger;
  before(async () => {
    await resetDb();
    emp = await signUp('employer');
    cg = await caregiverWithProfile();
    stranger = await caregiverWithProfile();
  });

  let convId;
  test('employer messages a caregiver; the caregiver replies; read status updates', async () => {
    const r = await emp.post('/api/conversations', { recipientId: cg.user.id, body: 'Hello, are you available Mondays?' });
    assert.equal(r.status, 201);
    convId = r.body.conversationId;
    assert.equal((await cg.get('/api/notifications/unread-count')).body.messages, 1);
    const msgs = await cg.get(`/api/conversations/${convId}/messages`);
    assert.equal(msgs.body.messages[0].body, 'Hello, are you available Mondays?');
    assert.equal((await cg.get('/api/notifications/unread-count')).body.messages, 0);
    assert.equal((await cg.post(`/api/conversations/${convId}/messages`, { body: 'Yes!' })).status, 201);
  });

  test('outsiders cannot read a conversation', async () => {
    assert.equal((await stranger.get(`/api/conversations/${convId}/messages`)).status, 404);
    assert.equal((await stranger.post(`/api/conversations/${convId}/messages`, { body: 'hi' })).status, 404);
  });

  test("a caregiver can't cold-message an employer they have no connection with", async () => {
    const r = await stranger.post('/api/conversations', { recipientId: emp.user.id, body: 'Hi' });
    assert.equal(r.status, 403);
  });

  test('after applying to a dishwasher job, the job seeker and the restaurant can chat', async () => {
    const job = await publishedJob(emp, { title: 'Dishwasher', careCategory: 'dishwashing', skills: ['Dishwashing'], certifications: [], experienceYears: 0 });
    assert.equal((await stranger.post(`/api/jobs/${job.id}/apply`, { coverNote: 'I can do evenings.' })).status, 201);
    // The dashboard's "Message employer" button uses the employer id from My applications.
    const apps = await stranger.get('/api/caregiver/applications');
    assert.equal(apps.body.results[0].job.employer.id, emp.user.id);
    const first = await stranger.post('/api/conversations', { recipientId: emp.user.id, jobId: job.id, body: 'Hi, I just applied.' });
    assert.equal(first.status, 201);
    // The employer finds the same conversation and replies (one conversation per pair).
    const inbox = await emp.get('/api/conversations');
    const conv = inbox.body.results.find(c => c.other.id === stranger.user.id);
    assert.equal(conv.id, first.body.conversationId);
    assert.equal((await emp.post(`/api/conversations/${conv.id}/messages`, { body: 'Thanks! Can you start Monday?' })).status, 201);
    const again = await emp.post('/api/conversations', { recipientId: stranger.user.id, body: 'One more thing.' });
    assert.equal(again.body.conversationId, conv.id);
    const msgs = await stranger.get(`/api/conversations/${conv.id}/messages`);
    assert.deepEqual(msgs.body.messages.map(m => m.body), ['Hi, I just applied.', 'Thanks! Can you start Monday?', 'One more thing.']);
  });

  test('blocking stops messages', async () => {
    await cg.put(`/api/blocks/${emp.user.id}`);
    assert.equal((await emp.post(`/api/conversations/${convId}/messages`, { body: 'Hello?' })).status, 403);
  });

  test('a message can be reported', async () => {
    const msgs = await cg.get(`/api/conversations/${convId}/messages`);
    const theirs = msgs.body.messages.find(m => !m.mine);
    assert.equal((await cg.post('/api/reports', { targetType: 'message', targetId: String(theirs.id), reason: 'harassment', details: 'Rude messages after I said no.' })).status, 201);
  });

  test('a report needs a message', async () => {
    const msgs = await cg.get(`/api/conversations/${convId}/messages`);
    const theirs = msgs.body.messages.find(m => !m.mine);
    for (const details of [undefined, '', '   ', 'bad']) {
      const r = await cg.post('/api/reports', { targetType: 'message', targetId: String(theirs.id), reason: 'harassment', details });
      assert.equal(r.status, 400);
      assert.ok(r.body.fields?.details);
    }
  });
});

describe('admin access, VPN allowlist and MFA', { skip }, () => {
  const email = 'root@example.com', password = 'AdminPassword1';
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('super_admin','Root','Admin',$1,$2)", [email, await hashPassword(password)]);
  });

  test('admin sign-in is refused from networks not on the VPN allowlist', async () => {
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('10.8.0.0/16','office VPN')");
    const a = adminClient();
    const res = await a.post('/api/admin/auth/login', { email, password });
    assert.equal(res.status, 403);
    assert.equal((await a.get('/login.html')).status, 403, 'the admin pages themselves are refused too');
    await new Promise(r => setTimeout(r, 50));
    const ev = await db.admin.one("SELECT count(*)::int AS n FROM security_events WHERE kind='admin_ip_blocked'");
    assert.ok(ev.n >= 1, 'blocked attempt logged');
  });

  test('admins cannot sign in through the public login', async () => {
    assert.equal((await client().post('/api/auth/login', { email, password })).status, 401);
  });

  let admin;
  test('two-step verification is optional: off signs in with the password; on asks for the code; it can be turned off', async () => {
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    admin = adminClient();
    const step1 = admin.remember(await admin.post('/api/admin/auth/login', { email, password }));
    assert.equal(step1.status, 200);
    assert.equal(step1.body.mfa, 'off');
    assert.equal(step1.body.secret, undefined, 'no QR code or key at sign-in');
    assert.equal((await admin.get('/api/admin/accounts')).status, 200, 'signed in with the password');
    assert.equal((await admin.post('/api/admin/auth/mfa', { code: '000000' })).status, 400, 'no code is accepted while it is off');
    // Turn it on in Account: password, QR code, confirm with a code.
    const start = await admin.post('/api/admin/account/mfa/start', { currentPassword: password });
    assert.equal(start.status, 200);
    assert.equal((await admin.post('/api/admin/account/mfa/confirm', { code: await generate({ secret: start.body.secret }) })).status, 200);
    // Next sign-in needs the code.
    const other = adminClient();
    const s2 = other.remember(await other.post('/api/admin/auth/login', { email, password }));
    assert.equal(s2.body.mfa, 'required');
    assert.equal((await other.get('/api/admin/accounts')).status, 401, 'blocked until the code');
    assert.equal((await other.post('/api/admin/auth/mfa', { code: '000000' })).status, 400);
    assert.equal((await other.post('/api/admin/auth/mfa', { code: await generate({ secret: start.body.secret }) })).status, 200);
    assert.equal((await other.get('/api/admin/accounts')).status, 200);
    // Turning it off needs the password and a current code.
    assert.equal((await other.post('/api/admin/account/mfa/disable', { currentPassword: password, code: '000000' })).status, 400);
    assert.equal((await other.post('/api/admin/account/mfa/disable', { currentPassword: password, code: await generate({ secret: start.body.secret }) })).status, 200);
    const third = adminClient();
    assert.equal((await third.post('/api/admin/auth/login', { email, password })).body.mfa, 'off');
    const acts = (await db.admin.many("SELECT action FROM audit_logs WHERE action IN ('admin.mfa_change','admin.mfa_disable')")).map(x => x.action);
    assert.ok(acts.includes('admin.mfa_change') && acts.includes('admin.mfa_disable'), 'both recorded in the audit log');
    admin = other;
  });

  test('admin access stops as soon as the network is removed from the allowlist', async () => {
    await db.admin.query("DELETE FROM vpn_networks WHERE label IN ('local','local6')");
    assert.equal((await admin.get('/api/admin/accounts')).status, 403);
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
  });

  test('Super Admin creates an admin with limited permissions', async () => {
    const res = await admin.post('/api/admin/admins', { firstName: 'Mod', lastName: 'One', email: 'mod@example.com', password: 'ModPassword1', permissions: ['jobs.moderate'] });
    assert.equal(res.status, 201);
    const mod = adminClient();
    const s1 = mod.remember(await mod.post('/api/admin/auth/login', { email: 'mod@example.com', password: 'ModPassword1' }));
    assert.equal(s1.body.mfa, 'off');
    assert.equal((await mod.get('/api/admin/jobs')).status, 200);
    assert.equal((await mod.get('/api/admin/accounts')).status, 403, 'no users.manage permission');
    assert.equal((await mod.get('/api/admin/settings')).status, 403, 'not a super admin');
    assert.equal((await mod.post('/api/admin/admins', { firstName: 'x', lastName: 'y', email: 'z@example.com', password: 'Password123' })).status, 403);
  });

  test('Super Admin sets recommendation weights, validated', async () => {
    assert.equal((await admin.put('/api/admin/settings/match_weights_jobs', { distance: 0, skills: 0, experience: 0, availability: 0, certifications: 0, pay: 0 })).status, 400);
    const ok = await admin.put('/api/admin/settings/match_weights_jobs', { distance: 50, skills: 20, experience: 10, availability: 10, certifications: 10, pay: 0 });
    assert.equal(ok.status, 200);
    await new Promise(r => setTimeout(r, 50));
    const logged = await db.admin.many("SELECT 1 FROM audit_logs WHERE action='super.setting_update'");
    assert.equal(logged.length, 1);
    const stored = await db.website.one("SELECT value FROM settings WHERE key='match_weights_jobs'");
    assert.equal(stored.value.distance, 50, 'saved in the Website project');
  });

  test('blocking an account is enforced in its own project and recorded in the Admin project', async () => {
    for (const role of ['caregiver', 'employer']) {
      const u = await signUp(role);
      assert.equal((await admin.post(`/api/admin/accounts/${u.user.id}/actions`, { action: 'ban', reason: 'Fraud review' })).status, 200);
      assert.equal((await u.get('/api/auth/sessions')).status, 401, `${role}: signed out`);
      assert.equal((await client().post('/api/auth/login', { email: u.user.email, password: 'Password123' })).status, 403, `${role}: cannot sign in`);
      const projectDb = role === 'caregiver' ? db.jobseeker : db.employer;
      assert.equal((await projectDb.one('SELECT status FROM users WHERE id=$1', [u.user.id])).status, 'banned');
      assert.equal((await db.admin.one('SELECT status FROM accounts WHERE id=$1', [u.user.id])).status, 'banned');
      assert.equal((await db.admin.one("SELECT result FROM account_actions WHERE account_id=$1 AND action='ban'", [u.user.id])).result, 'done');
      assert.equal((await admin.post(`/api/admin/accounts/${u.user.id}/actions`, { action: 'restore', reason: 'Cleared' })).status, 200);
      assert.equal((await client().post('/api/auth/login', { email: u.user.email, password: 'Password123' })).status, 200, `${role}: restored`);
    }
  });

  test('an account can be investigated: IP history, notes and risk', async () => {
    const u = await signUp('employer');
    await new Promise(r => setTimeout(r, 100));
    assert.equal((await admin.post(`/api/admin/accounts/${u.user.id}/notes`, { body: 'Checked documents by phone.' })).status, 201);
    const risk = await admin.post(`/api/admin/accounts/${u.user.id}/analyze`);
    assert.equal(risk.status, 200);
    assert.ok(risk.body.score >= 0 && risk.body.score <= 100);
    const d = await admin.get(`/api/admin/accounts/${u.user.id}`);
    assert.equal(d.status, 200);
    assert.equal(d.body.account.role, 'employer');
    assert.equal(d.body.member.email, u.user.email);
    assert.ok(d.body.ipHistory.some(h => h.event === 'register'), 'registration IP recorded');
    assert.equal(d.body.notes[0].body, 'Checked documents by phone.');
    const list = await admin.get(`/api/admin/accounts?q=${encodeURIComponent(u.user.email)}`);
    assert.equal(list.body.results[0].id, u.user.id);
  });

  test("removing the network you're using is refused", async () => {
    const list = await admin.get('/api/admin/vpn-networks');
    const local = list.body.results.filter(n => n.label.startsWith('local'));
    // Deleting one of two matching networks is allowed; the request comes from just one address family.
    const results = [];
    for (const n of local) results.push((await admin.del(`/api/admin/vpn-networks/${n.id}`)).status);
    assert.ok(results.includes(409), 'the last network covering this admin was protected');
  });
});

describe('maintenance', { skip }, () => {
  before(resetDb);
  test('expires jobs past their deadline', async () => {
    const emp = await signUp('employer');
    const job = await publishedJob(emp);
    await db.employer.query("UPDATE jobs SET deadline = current_date - 1 WHERE id=$1", [job.id]);
    const { runMaintenance } = await import('../src/maintenance.js');
    await runMaintenance();
    assert.equal((await db.employer.one('SELECT status FROM jobs WHERE id=$1', [job.id])).status, 'expired');
  });
});

describe('four projects working together', { skip }, () => {
  before(resetDb);

  test('registration: identity in the role project, one registry entry in the Admin project', async () => {
    const cg = await signUp('caregiver', { verify: false });
    const emp = await signUp('employer', { verify: false });
    assert.ok(await db.jobseeker.one('SELECT 1 FROM caregiver_profiles WHERE user_id=$1', [cg.user.id]));
    assert.equal(await db.employer.one('SELECT 1 FROM users WHERE id=$1', [cg.user.id]), null, 'no caregiver row in the Employer project');
    assert.ok(await db.employer.one('SELECT 1 FROM employer_profiles WHERE user_id=$1', [emp.user.id]));
    const reg = await db.admin.many('SELECT id, role, state FROM accounts ORDER BY created_at');
    assert.deepEqual(reg.map(r => [r.id, r.role, r.state]), [[cg.user.id, 'caregiver', 'active'], [emp.user.id, 'employer', 'active']]);
    const raw = await db.admin.one('SELECT email_hash FROM accounts WHERE id=$1', [cg.user.id]);
    assert.ok(!raw.email_hash.includes('@'), 'the registry stores a hash, not the email');
  });

  test('one person, one identity: an email used as a caregiver cannot register as an employer', async () => {
    const cg = await signUp('caregiver', { verify: false });
    const res = await client().post('/api/auth/register', {
      role: 'employer', firstName: 'A', lastName: 'B', email: cg.user.email, phone: '3125550999', password: 'Password123', preferredContact: 'email', acceptedTerms: true, heardFrom: 'search', onboarding: { careTypes: ['child-care'] },
    });
    assert.equal(res.status, 409);
    assert.ok(res.body.fields.email);
    assert.equal(await db.employer.one('SELECT 1 FROM users WHERE email=$1', [cg.user.email]), null);
  });

  test('a failed registration releases its reservation, so the details can be used again', async () => {
    const c = client();
    const body = { role: 'caregiver', firstName: 'A', lastName: 'B', email: 'retry@example.com', phone: '3125550888', password: 'Password123', preferredContact: 'email', acceptedTerms: true, heardFrom: 'search', onboarding: { careType: 'not-a-category' } };
    assert.equal((await c.post('/api/auth/register', body)).status, 400, 'validation fails before anything is reserved');
    assert.equal(await db.admin.one("SELECT 1 FROM accounts WHERE email_hash=$1 AND state <> 'released'", [emailHash('retry@example.com')]), null);
    body.onboarding = { careTypes: ['child-care'] };
    assert.equal((await register(c, body)).status, 201);
  });

  test('applications: stored in the Employer project, visible on both dashboards', async () => {
    const emp = await signUp('employer');
    const cg = await caregiverWithProfile();
    const job = await publishedJob(emp);
    assert.equal((await cg.post(`/api/jobs/${job.id}/apply`, { coverNote: 'Hello' })).status, 201);
    assert.ok(await db.employer.one('SELECT 1 FROM applications WHERE job_id=$1 AND caregiver_id=$2', [job.id, cg.user.id]));
    const mine = await cg.get('/api/caregiver/applications');
    assert.equal(mine.body.results[0].job.id, job.id);
    const theirs = await emp.get('/api/employer/applications');
    assert.equal(theirs.body.results[0].caregiver.id, cg.user.id, 'caregiver card comes from the Job Seeker project');
    assert.ok(await db.employer.one("SELECT 1 FROM notifications WHERE user_id=$1 AND type='application.new'", [emp.user.id]), 'employer notified in their own project');
  });

  test('events parked in the outbox are delivered once, even if flushed twice', async () => {
    const cg = await signUp('caregiver', { verify: false });
    const id = await db.jobseeker.tx(c => enqueue(c, 'audit', { actorType: 'system', actorId: null, action: 'test.outbox', targetType: 'account', targetId: cg.user.id, meta: {} }));
    assert.ok(id);
    await flushOutbox(db.jobseeker);
    await db.jobseeker.query('UPDATE outbox SET delivered_at=NULL, next_attempt_at=now() WHERE event_id=$1', [id]);
    await flushOutbox(db.jobseeker);
    const rows = await db.admin.many("SELECT 1 FROM audit_logs WHERE action='test.outbox'");
    assert.equal(rows.length, 1, 'idempotent by event id');
  });

  test('settings and categories come from the Website project', async () => {
    const meta = await client().get('/api/meta');
    assert.equal(meta.status, 200);
    assert.ok(meta.body.categories.some(c => c.slug === 'senior-care'));
    assert.ok(meta.body.categories.some(c => c.slug === 'dishwashing' && c.name === 'Dishwasher / Dish cleaner'));
    assert.ok(meta.body.careCategories.includes('dishwashing'));
    assert.equal(meta.body.map.provider, 'openstreetmap'); // no Google Maps key in tests
    assert.equal(meta.body.map.googleMapsKey, null);
    assert.ok(!String(meta.headers['content-security-policy']).includes('maps.googleapis.com'), 'Google scripts only allowed with a key');
  });

  test('health reports each project separately', async () => {
    const h = await client().get('/api/health');
    assert.equal(h.status, 200);
    assert.deepEqual(h.body.projects, { jobseeker: 'up', employer: 'up', website: 'up', admin: 'up' });
  });
});

describe('clean page addresses', { skip }, () => {
  test('pages answer without .html, and old .html addresses move there (query kept)', async () => {
    const c = client();
    const about = await c.get('/about');
    assert.equal(about.status, 200); assert.match(about.text, /<title>About us/);
    const old = await c.get('/about.html');
    assert.equal(old.status, 301); assert.equal(old.headers.location, '/about');
    const home = await c.get('/index.html?x=1');
    assert.equal(home.status, 301); assert.equal(home.headers.location, '/?x=1');
    const search = await c.get('/search.html?type=jobs&special=1');
    assert.equal(search.headers.location, '/search?type=jobs&special=1');
    assert.ok(!(await c.get('/')).text.includes('href="about.html'), 'links on the pages are clean too');
  });
});
