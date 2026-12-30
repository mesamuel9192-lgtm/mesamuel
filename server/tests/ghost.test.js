// Ghost accounts: employer accounts run by Super Admins to find fraud. Never visible in search, on the map, in lists or
// on employer pages; their jobs are seen only by invited members; a member who reports one no longer sees it and is
// marked safe; applying or messaging is recorded for review.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp, caregiverWithProfile, publishedJob } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

async function signInAdmin(email, role = 'super_admin', permissions = []) {
  const password = 'AdminPassword1';
  const { id } = await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3) RETURNING id", [role, email, await hashPassword(password)]);
  for (const p of permissions) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission) VALUES ($1,$2)', [id, p]);
  const a = adminClient();
  const r = a.remember(await a.post('/api/admin/auth/login', { email, password }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return a;
}
const JOB = {
  title: 'Weekend caregiver', description: 'Help an older man on Saturdays and Sundays.', careCategory: 'senior-care',
  employmentType: 'part_time', payMin: 24, payMax: 28, payUnit: 'hour', zip: '60657',
};

describe('ghost accounts', { skip }, () => {
  let sup, staff, ghostId, jobId, invited, reporter, other, normalJob;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    sup = await signInAdmin('super@example.com');
    staff = await signInAdmin('mod@example.com', 'admin', ['jobs.moderate', 'users.manage']);
    normalJob = await publishedJob(await signUp('employer'));
    invited = await caregiverWithProfile({}, { email: 'checked@example.com' });
    reporter = await caregiverWithProfile({}, { email: 'careful@example.com' });
    other = await caregiverWithProfile({}, { email: 'someone@example.com' });
  });

  test('only Super Admins run ghost accounts; a ghost cannot sign in', async () => {
    assert.equal((await staff.get('/api/admin/ghosts')).status, 403);
    const bad = await sup.post('/api/admin/ghosts', { firstName: 'Pat', lastName: 'Lane', zip: '1' });
    assert.equal(bad.status, 400);
    const g = await sup.post('/api/admin/ghosts', { firstName: 'Pat', lastName: 'Lane', orgName: 'Lane Home Care', orgType: 'agency', zip: '60657' });
    assert.equal(g.status, 201, JSON.stringify(g.body));
    ghostId = g.body.id;
    const acc = await db.admin.one('SELECT is_ghost, state FROM accounts WHERE id=$1', [ghostId]);
    assert.deepEqual([acc.is_ghost, acc.state], [true, 'active']);
    const u = await db.employer.one('SELECT email, is_ghost, email_verified_at FROM users WHERE id=$1', [ghostId]);
    assert.equal(u.is_ghost, true);
    assert.match(u.email, /\.invalid$/, 'an address that cannot receive mail');
    assert.equal(u.email_verified_at, null, 'so no email is ever sent to it');
    // The general "post a job for an employer" refuses ghosts and does not list them.
    assert.equal((await staff.post('/api/admin/jobs/post', { employerId: ghostId, ...JOB })).status, 400);
    const picker = await staff.get('/api/admin/jobs/employers?q=Lane');
    assert.equal(picker.body.results.length, 0);
  });

  test("a ghost's job: never in search, on the map or on employer pages; only invited members see it", async () => {
    const j = await sup.post(`/api/admin/ghosts/${ghostId}/jobs`, JOB);
    assert.equal(j.status, 201, JSON.stringify(j.body));
    jobId = j.body.job.id;
    assert.ok(j.body.job.deadline, 'it closes on its own');
    for (const c of [invited, other]) {
      const near = await c.get('/api/jobs/nearby?zip=60657&radius=25');
      assert.equal(near.status, 200);
      assert.ok(near.body.results.some(x => x.id === normalJob.id), 'ordinary jobs are listed');
      assert.ok(!near.body.results.some(x => x.id === jobId), 'the ghost job is not');
      const map = await c.get('/api/jobs/map?zip=60657&radius=25');
      assert.ok(!JSON.stringify(map.body).includes(jobId));
      assert.equal((await c.get(`/api/jobs/${jobId}`)).status, 404, 'not even by its link before an invitation');
    }
    assert.equal((await client().get(`/api/employers/${ghostId}`)).status, 404, 'no public employer page');
    assert.equal((await other.post(`/api/jobs/${jobId}/apply`, { coverNote: 'Hi' })).status, 404);

    // A member to check, found by email (with their ZIP, to post near them), then invited.
    const m = await sup.get(`/api/admin/ghosts/${ghostId}/member?email=checked@example.com`);
    assert.equal(m.status, 200);
    const inv = await sup.post(`/api/admin/ghosts/${ghostId}/invite`, { caregiverId: m.body.member.id, jobId, message: 'Saw your profile' });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal((await invited.get(`/api/jobs/${jobId}`)).status, 200, 'the invited member sees it');
    assert.equal((await other.get(`/api/jobs/${jobId}`)).status, 404, 'others still do not');
    const list = await invited.get('/api/caregiver/invitations');
    assert.ok(list.body.results.some(x => x.job?.id === jobId || x.jobId === jobId || JSON.stringify(x).includes(jobId)));

    // Applying is recorded for review.
    assert.equal((await invited.post(`/api/jobs/${jobId}/apply`, { coverNote: 'I can start now' })).status, 201);
    const d = await sup.get(`/api/admin/ghosts/${ghostId}`);
    assert.equal(d.status, 200);
    assert.ok(d.body.events.some(e => e.kind === 'applied' && e.member.id === m.body.member.id));
    const acct = await sup.get(`/api/admin/accounts/${m.body.member.id}`);
    assert.ok(acct.body.ghostEvents.some(e => e.kind === 'applied'), "it shows on the member's account");
    assert.deepEqual((await staff.get(`/api/admin/accounts/${m.body.member.id}`)).body.ghostEvents, [], 'to Super Admins only');
    assert.equal((await staff.get(`/api/admin/accounts/${ghostId}`)).status, 404, 'other admins do not see ghost accounts');
    const listed = await staff.get('/api/admin/accounts?q=Lane');
    assert.ok(!JSON.stringify(listed.body).includes(ghostId));
  });

  test('the member list: every job seeker to choose from, searchable, marked when already invited; Super Admins only', async () => {
    assert.equal((await staff.get(`/api/admin/ghosts/${ghostId}/members`)).status, 403);
    const all = await sup.get(`/api/admin/ghosts/${ghostId}/members`);
    assert.equal(all.status, 200);
    const emails = all.body.results.map(m => m.email);
    for (const e of ['checked@example.com', 'careful@example.com', 'someone@example.com']) assert.ok(emails.includes(e), e);
    assert.equal(all.body.page, 1);
    assert.equal(all.body.results.find(m => m.email === 'checked@example.com').invited, true, 'invited in the test before');
    assert.equal(all.body.results.find(m => m.email === 'someone@example.com').invited, false);
    const one = await sup.get(`/api/admin/ghosts/${ghostId}/members?q=someone`);
    assert.deepEqual(one.body.results.map(m => m.email), ['someone@example.com']);
    assert.equal((await sup.get(`/api/admin/ghosts/${ghostId}/members?q=${encodeURIComponent('%')}`)).body.total, 0, '% is searched as text');
  });

  test('messages to a ghost are answered in Admin', async () => {
    const start = await invited.post('/api/conversations', { recipientId: ghostId, jobId, body: 'Is the job still open?' });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    const d = await sup.get(`/api/admin/ghosts/${ghostId}`);
    const conv = d.body.conversations[0];
    assert.equal(conv.unread, 1);
    assert.ok(d.body.events.some(e => e.kind === 'messaged'));
    const msgs = await sup.get(`/api/admin/ghosts/${ghostId}/conversations/${conv.id}`);
    assert.equal(msgs.body.messages[0].body, 'Is the job still open?');
    assert.equal((await sup.post(`/api/admin/ghosts/${ghostId}/conversations/${conv.id}`, { body: 'Yes, it is.' })).status, 201);
    const seen = await invited.get(`/api/conversations/${conv.id}/messages`);
    assert.equal(seen.body.messages.at(-1).body, 'Yes, it is.');
  });

  test('a member who reports the ghost no longer sees it and is marked safe', async () => {
    const m = await sup.get(`/api/admin/ghosts/${ghostId}/member?email=careful@example.com`);
    await sup.post(`/api/admin/ghosts/${ghostId}/invite`, { caregiverId: m.body.member.id, jobId });
    assert.equal((await reporter.get(`/api/jobs/${jobId}`)).status, 200);
    const rep = await reporter.post('/api/reports', { targetType: 'job', targetId: jobId, reason: 'scam', details: 'This looks like a fake job offer.' });
    assert.equal(rep.status, 201, JSON.stringify(rep.body));
    assert.equal((await reporter.get(`/api/jobs/${jobId}`)).status, 404, 'hidden from the reporter');
    const invs = await reporter.get('/api/caregiver/invitations');
    assert.ok(!JSON.stringify(invs.body).includes(jobId), 'the invitation is gone from their list');
    const acc = await db.admin.one('SELECT trust_status FROM accounts WHERE id=$1', [m.body.member.id]);
    assert.equal(acc.trust_status, 'safe');
    const again = await sup.post(`/api/admin/ghosts/${ghostId}/invite`, { caregiverId: m.body.member.id, jobId });
    assert.equal(again.status, 409, 'a hidden member cannot be invited again until unhidden');
    assert.equal((await sup.del(`/api/admin/ghosts/${ghostId}/hide/${m.body.member.id}`)).status, 200);
    // The invited member can still see it; an admin can hide it from them too.
    assert.equal((await invited.get(`/api/jobs/${jobId}`)).status, 200);
    const im = await sup.get(`/api/admin/ghosts/${ghostId}/member?email=checked@example.com`);
    assert.equal((await sup.post(`/api/admin/ghosts/${ghostId}/hide`, { caregiverId: im.body.member.id })).status, 200);
    assert.equal((await invited.get(`/api/jobs/${jobId}`)).status, 404);
    const convs = await invited.get('/api/conversations');
    assert.equal(convs.body.results.length, 0, 'and the conversation with it');
    const apps = await invited.get('/api/caregiver/applications');
    assert.ok(!JSON.stringify(apps.body).includes(jobId));
    assert.ok((await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action LIKE 'super.ghost_%'")).n >= 4);
  });

  test('to an invited member the ghost seems close by: the job is placed a few miles from them, never at their ZIP', async () => {
    const far = await sup.post(`/api/admin/ghosts/${ghostId}/jobs`, { ...JOB, title: 'Live-in companion', zip: '90210' });
    assert.equal(far.status, 201);
    const m = await sup.get(`/api/admin/ghosts/${ghostId}/member?email=someone@example.com`);
    assert.equal(m.body.member.zip, '60614');
    assert.ok(m.body.member.near && m.body.member.near.zip !== '60614', 'a nearby ZIP is suggested for posting');
    const inv = await sup.post(`/api/admin/ghosts/${ghostId}/invite`, { caregiverId: m.body.member.id, jobId: far.body.job.id });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const p = inv.body.placed;
    assert.ok(p, 'a copy was placed near them');
    assert.notEqual(p.zip, '60614', 'never their own ZIP');
    assert.ok(p.miles >= 1 && p.miles <= 8, `placed ${p.miles} miles away`);
    assert.notEqual(inv.body.invitation.jobId, far.body.job.id);
    const seen = await other.get(`/api/jobs/${inv.body.invitation.jobId}`);
    assert.equal(seen.status, 200);
    assert.ok(seen.body.job.distanceMiles <= 8, 'the job page says it is close');
    assert.equal((await other.get(`/api/jobs/${far.body.job.id}`)).status, 404, 'the far original stays unseen');
    const emp = await other.get(`/api/jobs/${inv.body.invitation.jobId}/employer`);
    assert.equal(emp.status, 200, JSON.stringify(emp.body));
    assert.equal(emp.body.employer.area.zip, p.zip, "the employer's area is the job's area, not the ghost's own ZIP");
    assert.deepEqual(emp.body.openings.map(o => o.id), [inv.body.invitation.jobId], 'only the jobs they were invited to');
    assert.equal(emp.body.contact.email, null);
    assert.ok(!JSON.stringify(emp.body).includes('.invalid'));
    // Already close (1-8 miles): no copy is made.
    const again = await sup.post(`/api/admin/ghosts/${ghostId}/invite`, { caregiverId: m.body.member.id, jobId });
    assert.equal(again.status, 201);
    assert.equal(again.body.placed, null);
  });

  test('a ghost has a default invitation message: used when none is written, and can be replaced from the invite form', async () => {
    assert.equal((await staff.put(`/api/admin/ghosts/${ghostId}/invite-message`, { message: 'x' })).status, 403, 'Super Admins only');
    const set = await sup.put(`/api/admin/ghosts/${ghostId}/invite-message`, { message: 'Hi! We have a shift near you.' });
    assert.equal(set.status, 200);
    assert.equal((await sup.get(`/api/admin/ghosts/${ghostId}`)).body.ghost.ghost_invite_message, 'Hi! We have a shift near you.');
    const job = await sup.post(`/api/admin/ghosts/${ghostId}/jobs`, { ...JOB, title: 'Weekend helper', zip: '60657' });
    const a = await caregiverWithProfile({}, { email: 'default-msg@example.com' });
    const b = await caregiverWithProfile({}, { email: 'own-msg@example.com' });
    const idOf = async email => (await sup.get(`/api/admin/ghosts/${ghostId}/member?email=${email}`)).body.member.id;
    const inv1 = await sup.post(`/api/admin/ghosts/${ghostId}/invite`, { caregiverId: await idOf('default-msg@example.com'), jobId: job.body.job.id, near: false });
    assert.equal(inv1.status, 201, JSON.stringify(inv1.body));
    assert.equal((await db.employer.one('SELECT message FROM invitations WHERE id=$1', [inv1.body.invitation.id])).message, 'Hi! We have a shift near you.', 'no message written: the default is sent');
    const inv2 = await sup.post(`/api/admin/ghosts/${ghostId}/invite`, { caregiverId: await idOf('own-msg@example.com'), jobId: job.body.job.id, near: false, message: 'Your experience fits this job.', saveAsDefault: true });
    assert.equal(inv2.status, 201);
    assert.equal((await db.employer.one('SELECT message FROM invitations WHERE id=$1', [inv2.body.invitation.id])).message, 'Your experience fits this job.');
    assert.equal((await db.employer.one('SELECT ghost_invite_message FROM users WHERE id=$1', [ghostId])).ghost_invite_message, 'Your experience fits this job.', 'saved as the new default');
    const audits = await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='super.ghost_invite_message'");
    assert.equal(audits.n, 2, 'both changes are in the audit log');
    assert.equal((await sup.put(`/api/admin/ghosts/${ghostId}/invite-message`, { message: '' })).body.message, null, 'an empty message removes the default');
    assert.ok(a && b);
  });

  test('the public home page counts do not include ghost jobs', async () => {
    const home = await client().get('/api/home');
    assert.ok(!JSON.stringify(home.body).includes(jobId));
  });
});
