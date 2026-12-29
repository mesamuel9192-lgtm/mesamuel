// Invite friends: codes, sign-up attribution, email invitations, progress, rewards and Admin → Referrals.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, adminClient, register, signUp, publishedJob, testOutbox } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { clearSettingsCache } from '../src/services/settings.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

let seq = 3125559000;
async function joinWith(ref, role = 'caregiver', email, heardFrom = 'friend', extra = {}) {
  const c = client(); const n = seq++;
  const res = await register(c, {
    role, firstName: 'Friend', lastName: `Number${n}`, email: email || `friend${n}@example.com`, phone: String(n), password: 'Password123',
    preferredContact: 'email', acceptedTerms: true, heardFrom, onboarding: { zip: '60614', careTypes: ['senior-care'] }, ref, ...extra,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return c;
}
const completeProfile = c => c.put('/api/caregiver/profile', {
  skills: ['Companionship'], availability: { tz: 'America/Chicago', days: { mon: [{ from: '07:00', to: '12:00' }] } }, zip: '60614',
});
async function signInAdmin(email, { role = 'admin', permissions = [] } = {}) {
  const password = 'AdminPassword1';
  const { id } = await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3) RETURNING id", [role, email, await hashPassword(password)]);
  for (const p of permissions) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission) VALUES ($1,$2)', [id, p]);
  const a = adminClient();
  a.remember(await a.post('/api/admin/auth/login', { email, password }));
  return a;
}
const setProgram = async v => {
  await db.website.query("INSERT INTO settings (key, value) VALUES ('referral_program', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [v]);
  clearSettingsCache();
};

describe('invite friends', { skip }, () => {
  let sam;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    sam = await signUp('caregiver', { first: 'Sam', last: 'Lee' });
  });

  test('every job seeker gets one code and link; employers have no referral page', async () => {
    const a = await sam.get('/api/caregiver/referrals');
    assert.equal(a.status, 200);
    assert.match(a.body.code, /^[A-Z0-9]{8}$/);
    assert.ok(a.body.link.endsWith(`/register?ref=${a.body.code}`));
    assert.equal((await sam.get('/api/caregiver/referrals')).body.code, a.body.code, 'the same code every time');
    assert.deepEqual(a.body.program, { enabled: false });
    const emp = await signUp('employer');
    assert.equal((await emp.get('/api/caregiver/referrals')).status, 403);
  });

  test('a friend who signs up with the code is linked once; bad codes and employers are ignored', async () => {
    const { code } = (await sam.get('/api/caregiver/referrals')).body;
    const friend = await joinWith(code.toLowerCase());
    await joinWith('ZZZZZZZZ', 'caregiver', undefined, 'search');            // unknown code: sign-up still works
    await joinWith('not a code!', 'caregiver', undefined, 'search');            // malformed: ignored, sign-up still works
    await joinWith(code, 'employer');         // only job seeker accounts count
    const s = (await sam.get('/api/caregiver/referrals')).body;
    assert.equal(s.stats.registered, 1);
    assert.equal(s.referrals[0].status, 'registered');
    assert.match(s.referrals[0].name, /^Friend N\.$/, 'first name and last initial only');
    assert.equal(JSON.stringify(s).includes('@example.com'), false, "friends' emails are never shown");
    const row = await db.jobseeker.one('SELECT * FROM referrals WHERE referred_id=$1', [friend.user.id]);
    assert.deepEqual(row.flags, ['same_network'], 'same network as the referrer is flagged for review');
    assert.equal(row.review_status, 'flagged');
  });

  test('you cannot refer yourself, and a person is credited once', async () => {
    await assert.rejects(db.jobseeker.query(
      "INSERT INTO referrals (referrer_id, referred_id, code) VALUES ($1,$1,'AAAAAAAA')", [sam.user.id]));
    const r = await db.jobseeker.one('SELECT referred_id FROM referrals LIMIT 1');
    await assert.rejects(db.jobseeker.query(
      "INSERT INTO referrals (referrer_id, referred_id, code) VALUES ($1,$2,'AAAAAAAA')", [sam.user.id, r.referred_id]));
  });

  test('email invitations: one email with the link, masked in the list, limits and no account check leak', async () => {
    const { link } = (await sam.get('/api/caregiver/referrals')).body;
    testOutbox.length = 0;
    const a = await sam.post('/api/caregiver/referrals/invite', { email: 'Maria.G@example.org' });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(testOutbox.length, 1);
    assert.equal(testOutbox[0].to, 'maria.g@example.org');
    assert.ok(testOutbox[0].text.includes(link));
    assert.match(testOutbox[0].subject, /Sam L\. invited you/);
    assert.equal((await sam.post('/api/caregiver/referrals/invite', { email: 'maria.g@example.org' })).status, 409, 'same friend twice');
    assert.equal((await sam.post('/api/caregiver/referrals/invite', { email: sam.user.email })).status, 400, 'own email');
    // An address that already has an account gets the same answer, but no email.
    const emp = await signUp('employer');
    testOutbox.length = 0;
    assert.equal((await sam.post('/api/caregiver/referrals/invite', { email: emp.user.email })).status, 201);
    assert.equal(testOutbox.length, 0);
    const s = (await sam.get('/api/caregiver/referrals')).body;
    assert.equal(s.stats.invited, 2);
    assert.equal(s.invites.find(i => i.email.startsWith('m•')).email, 'm•••@example.org');
    // The invited friend signs up: the invitation shows as registered.
    await joinWith(undefined, 'caregiver', undefined, 'search'); // someone without a code changes nothing
    const { code } = s;
    await joinWith(code, 'caregiver', 'maria.g@example.org');
    const after = (await sam.get('/api/caregiver/referrals')).body;
    assert.equal(after.invites.find(i => i.email.startsWith('m•')).status, 'registered');
    assert.ok(after.referrals.find(r => r.invitedAt));
    // Daily limit
    await setProgram({ invitesPerDay: 3 });
    assert.equal((await sam.post('/api/caregiver/referrals/invite', { email: 'one@example.org' })).status, 201);
    assert.equal((await sam.post('/api/caregiver/referrals/invite', { email: 'two@example.org' })).status, 429);
  });

  test('progress and rewards: qualification from real events, rewards only when on, approved by a person', async () => {
    const lee = await signUp('caregiver', { first: 'Lee', last: 'Park' });
    const { code } = (await lee.get('/api/caregiver/referrals')).body;
    // Rewards off: a friend can qualify, but no reward is created.
    await setProgram({ enabled: false, qualifyOn: 'profile_completed' });
    const f1 = await joinWith(code);
    assert.equal((await completeProfile(f1)).status, 200);
    let s = (await lee.get('/api/caregiver/referrals')).body;
    assert.equal(s.stats.profileCompleted, 1);
    assert.equal(s.stats.qualified, 1);
    assert.equal(s.rewards.length, 0);

    // Rewards on, qualify when the friend applies.
    await setProgram({ enabled: true, qualifyOn: 'applied', rewardAmount: 50, maxRewardsPerUser: 5, flagSameNetwork: false });
    const f2 = await joinWith(code);
    await completeProfile(f2);
    s = (await lee.get('/api/caregiver/referrals')).body;
    assert.equal(s.referrals[0].status, 'profile_completed', 'not qualified before applying');
    const emp = await signUp('employer');
    const job = await publishedJob(emp);
    assert.equal((await f2.post(`/api/jobs/${job.id}/apply`, {})).status, 201);
    s = (await lee.get('/api/caregiver/referrals')).body;
    assert.equal(s.stats.applications, 1);
    assert.equal(s.referrals[0].status, 'qualified');
    assert.equal(s.rewards.length, 1);
    assert.equal(s.rewards[0].status, 'pending');
    assert.deepEqual(s.stats.points, { approved: 0, pending: 50 });
    assert.equal(s.program.rewardAmount, 50);

    // Admin: permission, approve, member told, no double decision, audit.
    const outsider = await signInAdmin('mod@example.com', { permissions: ['jobs.moderate'] });
    assert.equal((await outsider.get('/api/admin/referrals')).status, 403);
    const staff = await signInAdmin('ref@example.com', { permissions: ['referrals.manage'] });
    const pending = (await staff.get('/api/admin/referrals/rewards?status=pending')).body.results;
    assert.equal(pending.length, 1);
    assert.equal((await staff.post(`/api/admin/referrals/rewards/${pending[0].id}`, { action: 'reject' })).status, 400, 'reject needs a reason');
    assert.equal((await staff.post(`/api/admin/referrals/rewards/${pending[0].id}`, { action: 'approve' })).status, 200);
    assert.equal((await staff.post(`/api/admin/referrals/rewards/${pending[0].id}`, { action: 'approve' })).status, 409);
    s = (await lee.get('/api/caregiver/referrals')).body;
    assert.deepEqual(s.stats.points, { approved: 50, pending: 0 });
    const events = await db.jobseeker.many('SELECT action, actor_type FROM referral_reward_events WHERE reward_id=$1 ORDER BY id', [pending[0].id]);
    assert.deepEqual(events.map(e => e.action), ['created', 'approved']);
    assert.ok(await db.jobseeker.one("SELECT 1 FROM notifications WHERE user_id=$1 AND type='referral.reward'", [lee.user.id]));

    // Only the Super Admin changes the program.
    const body = { enabled: true, qualifyOn: 'registered', rewardType: 'points', rewardAmount: 10, maxRewardsPerUser: 5, rewardExpiresDays: 0, invitesPerDay: 5, maxReferralsPerDay: 10, flagSameNetwork: true };
    assert.equal((await staff.put('/api/admin/referrals/program', body)).status, 403);
    const sup = await signInAdmin('boss@example.com', { role: 'super_admin' });
    assert.equal((await sup.put('/api/admin/referrals/program', { ...body, startsAt: '2027-02-01', endsAt: '2027-01-01' })).status, 400, 'end before start');
    assert.equal((await sup.put('/api/admin/referrals/program', body)).status, 200);
  });

  test('flagged referrals wait for a person; rejecting one declines its reward', async () => {
    await setProgram({ enabled: true, qualifyOn: 'registered', rewardAmount: 20, flagSameNetwork: true });
    const kim = await signUp('caregiver', { first: 'Kim', last: 'Ray' });
    const { code } = (await kim.get('/api/caregiver/referrals')).body;
    await joinWith(code);
    const sup = await signInAdmin('boss2@example.com', { role: 'super_admin' });
    const [ref] = (await sup.get(`/api/admin/referrals?q=${code}`)).body.results;
    assert.equal(ref.review_status, 'flagged');
    const [w] = (await sup.get('/api/admin/referrals/rewards?status=pending')).body.results.filter(x => x.code === code);
    assert.equal((await sup.post(`/api/admin/referrals/rewards/${w.id}`, { action: 'approve' })).status, 409, 'warning must be reviewed first');
    assert.equal((await sup.post(`/api/admin/referrals/${ref.id}/review`, { action: 'reject' })).status, 400, 'reason required');
    assert.equal((await sup.post(`/api/admin/referrals/${ref.id}/review`, { action: 'reject', note: 'Same person, two accounts' })).status, 200);
    assert.equal((await db.jobseeker.one('SELECT status FROM referral_rewards WHERE id=$1', [w.id])).status, 'rejected');
    const s = (await kim.get('/api/caregiver/referrals')).body;
    assert.equal(s.referrals[0].status, 'rejected');
    assert.equal(s.rewards[0].note, 'Same person, two accounts');

    // Overview and CSV export (spreadsheet formulas are neutralised).
    const ov = await sup.get('/api/admin/referrals/overview');
    assert.equal(ov.status, 200);
    assert.ok(ov.body.totals.registered >= 1);
    assert.equal(ov.body.last30Days.length, 30);
    await db.jobseeker.query("UPDATE users SET first_name='=HYPERLINK(1)' WHERE id=$1", [kim.user.id]);
    const csv = await sup.get('/api/admin/referrals/export.csv');
    assert.equal(csv.status, 200);
    assert.match(csv.headers['content-type'], /text\/csv/);
    assert.ok(csv.text.includes("'=HYPERLINK(1)"));
    assert.ok(await db.admin.one("SELECT 1 FROM audit_logs WHERE action='admin.referral_export'"));
  });
});

describe('sign-up: heard about it from a friend', { skip }, () => {
  before(async () => { await resetDb(); });
  const body = (n, extra) => ({
    role: 'caregiver', firstName: 'Pat', lastName: `Friend${n}`, email: `pat${n}@example.com`, phone: String(3125558800 + n), password: 'Password123',
    preferredContact: 'email', acceptedTerms: true, heardFrom: 'friend', onboarding: { zip: '60614', careTypes: ['senior-care'] }, ...extra,
  });

  test('a friend\'s code, or their name and where they live, is required', async () => {
    const none = await client().post('/api/auth/register', body(1, {}));
    assert.equal(none.status, 400);
    assert.match(JSON.stringify(none.body), /referral code, or their name/);
    const nameOnly = await client().post('/api/auth/register', body(2, { referrerName: 'Sam Lee' }));
    assert.equal(nameOnly.status, 400, 'a name without a location is not enough');
    const badCode = await client().post('/api/auth/register', body(3, { ref: 'ZZZZZZZZ' }));
    assert.equal(badCode.status, 400);
    assert.match(JSON.stringify(badCode.body), /couldn't find that referral code/);
  });

  test('the name and location are saved, and shown to admins', async () => {
    const c = client();
    const res = await register(c, body(4, { referrerName: 'Sam Lee', referrerLocation: 'Chicago, IL' }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const u = await db.jobseeker.one('SELECT referred_by_code, referred_by_name, referred_by_location FROM users WHERE id=$1', [c.user.id]);
    assert.deepEqual(u, { referred_by_code: null, referred_by_name: 'Sam Lee', referred_by_location: 'Chicago, IL' });
    // An unknown code is fine when the name and location are given too; the typed code is kept for admins.
    const c2 = client();
    assert.equal((await register(c2, body(5, { ref: 'zzzzzzzz', referrerName: 'Sam Lee', referrerLocation: '60614' }))).status, 201);
    assert.equal((await db.jobseeker.one('SELECT referred_by_code FROM users WHERE id=$1', [c2.user.id])).referred_by_code, 'ZZZZZZZZ');
  });

  test('a real code alone is enough', async () => {
    const sam = await signUp('caregiver');
    const { code } = (await sam.get('/api/caregiver/referrals')).body;
    const c = client();
    assert.equal((await register(c, body(6, { ref: code }))).status, 201);
    assert.equal((await db.jobseeker.one('SELECT referred_by_code FROM users WHERE id=$1', [c.user.id])).referred_by_code, code);
  });
});
