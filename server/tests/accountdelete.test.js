// Admins delete member accounts (everywhere: Job Seeker, Employer, Website and the Admin registry) and Super Admins
// delete administrator accounts; the Accounts list shows each account's last IP with its VPN and proxy check.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from 'otplib';
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp, caregiverWithProfile, publishedJob } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { emailHash } from '../src/services/accounts.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

async function signInAdmin(email, { role = 'admin', permissions = [] } = {}) {
  const password = 'AdminPassword1';
  const { id } = await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3) RETURNING id", [role, email, await hashPassword(password)]);
  for (const p of permissions) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission) VALUES ($1,$2)', [id, p]);
  const a = adminClient();
  const step1 = a.remember(await a.post('/api/admin/auth/login', { email, password }));
  assert.equal(step1.status, 200, JSON.stringify(step1.body));
  assert.equal((await a.post('/api/admin/auth/mfa', { code: await generate({ secret: step1.body.secret }) })).status, 200);
  a.id = id;
  return a;
}

describe('deleting accounts', { skip }, () => {
  let staff, emp, seeker, job;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    staff = await signInAdmin('people@example.com', { permissions: ['users.manage'] });
    emp = await signUp('employer');
    job = await publishedJob(emp);
    seeker = await caregiverWithProfile({}, { email: 'leaving@example.com' });
    assert.equal((await seeker.post(`/api/jobs/${job.id}/apply`, { coverNote: 'Hello' })).status, 201);
    assert.equal((await seeker.post('/api/conversations', { recipientId: emp.user.id, jobId: job.id, body: 'Hi there' })).status, 201);
    assert.equal((await seeker.put(`/api/caregiver/saved-jobs/${job.id}`)).status, 200);
  });

  test('the Accounts list shows the last IP with its VPN and proxy check', async () => {
    await db.admin.query("UPDATE accounts SET last_login_ip='203.0.113.7' WHERE id=$1", [seeker.user.id]);
    await db.admin.query("INSERT INTO ip_intel (ip, provider, is_vpn, is_proxy, is_tor, is_datacenter) VALUES ('203.0.113.7','proxycheck',true,false,false,false) ON CONFLICT (ip) DO UPDATE SET is_vpn=true, is_proxy=false");
    const list = await staff.get('/api/admin/accounts');
    assert.equal(list.status, 200);
    const row = list.body.results.find(x => x.id === seeker.user.id);
    assert.equal(row.lastIp, '203.0.113.7');
    assert.deepEqual({ vpn: row.lastIpCheck.vpn, proxy: row.lastIpCheck.proxy, tor: row.lastIpCheck.tor }, { vpn: true, proxy: false, tor: false });
    const other = list.body.results.find(x => x.id === emp.user.id);
    assert.equal(other.lastIpCheck, null, 'not checked (no lookup service in tests)');
  });

  test('a reason and DELETE are required; other admins without the permission are refused', async () => {
    assert.equal((await staff.post(`/api/admin/accounts/${seeker.user.id}/delete`, { confirm: 'DELETE' })).status, 400);
    const wrong = await staff.post(`/api/admin/accounts/${seeker.user.id}/delete`, { reason: 'Asked us to', confirm: 'delete' });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.fields?.confirm);
    const mod = await signInAdmin('mod@example.com', { permissions: ['jobs.moderate'] });
    assert.equal((await mod.post(`/api/admin/accounts/${seeker.user.id}/delete`, { reason: 'x', confirm: 'DELETE' })).status, 403);
    assert.ok(await db.jobseeker.one('SELECT 1 FROM users WHERE id=$1', [seeker.user.id]), 'nothing deleted');
  });

  test('deleting a job seeker removes their data in every project and keeps the audit trail', async () => {
    const id = seeker.user.id;
    const r = await staff.post(`/api/admin/accounts/${id}/delete`, { reason: 'The member asked us to delete it', confirm: 'DELETE' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await db.jobseeker.one('SELECT 1 FROM users WHERE id=$1', [id]), null);
    assert.equal(await db.jobseeker.one('SELECT 1 FROM saved_jobs WHERE caregiver_id=$1', [id]), null);
    assert.equal(await db.employer.one('SELECT 1 FROM applications WHERE caregiver_id=$1', [id]), null);
    assert.equal(await db.employer.one('SELECT 1 FROM conversation_participants WHERE user_id=$1', [id]), null);
    assert.equal(await db.employer.one('SELECT 1 FROM messages WHERE sender_id=$1', [id]), null);
    const acc = await db.admin.one('SELECT state, email_hash, phone_hash, deleted_at FROM accounts WHERE id=$1', [id]);
    assert.equal(acc.state, 'deleted');
    assert.notEqual(acc.email_hash, emailHash('leaving@example.com'));
    assert.equal(acc.phone_hash, null);
    assert.ok(acc.deleted_at);
    assert.equal((await db.admin.one("SELECT result FROM account_actions WHERE account_id=$1 AND action='delete'", [id])).result, 'done');
    assert.ok(await db.admin.one("SELECT 1 FROM audit_logs WHERE action='admin.account_delete' AND target_id=$1", [id]));
    // Signed out, can't sign in, gone from the list, and the email can be used again.
    assert.equal((await seeker.get('/api/auth/me')).body.user ?? null, null);
    assert.equal((await client().post('/api/auth/login', { email: 'leaving@example.com', password: 'Password123' })).status, 401);
    assert.ok(!(await staff.get('/api/admin/accounts')).body.results.some(x => x.id === id));
    assert.equal((await staff.post(`/api/admin/accounts/${id}/delete`, { reason: 'again', confirm: 'DELETE' })).status, 404);
    const again = await signUp('caregiver', { email: 'leaving@example.com' });
    assert.ok(again.user.id && again.user.id !== id);
  });

  test("deleting an employer removes its jobs, and job seekers' saved copies of them", async () => {
    const other = await caregiverWithProfile();
    await other.put(`/api/caregiver/saved-jobs/${job.id}`);
    const r = await staff.post(`/api/admin/accounts/${emp.user.id}/delete`, { reason: 'Fake business', confirm: 'DELETE' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await db.employer.one('SELECT 1 FROM users WHERE id=$1', [emp.user.id]), null);
    assert.equal(await db.employer.one('SELECT 1 FROM jobs WHERE id=$1', [job.id]), null);
    assert.equal(await db.jobseeker.one('SELECT 1 FROM saved_jobs WHERE job_id=$1', [job.id]), null);
  });

  test('a deletion that stops part-way leaves the account blocked, and pressing Delete again finishes it', async () => {
    const c = await signUp('caregiver');
    await db.admin.query("UPDATE accounts SET state='deleting' WHERE id=$1", [c.user.id]);
    const list = (await staff.get('/api/admin/accounts')).body.results;
    assert.equal(list.find(x => x.id === c.user.id).state, 'deleting', 'still listed, so it can be finished');
    assert.equal((await staff.post(`/api/admin/accounts/${c.user.id}/delete`, { reason: 'Finish', confirm: 'DELETE' })).status, 200);
    assert.equal((await db.admin.one('SELECT state FROM accounts WHERE id=$1', [c.user.id])).state, 'deleted');
  });
});

describe('deleting administrators', { skip }, () => {
  let boss, helper;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    boss = await signInAdmin('boss@example.com', { role: 'super_admin' });
    helper = await signInAdmin('helper@example.com', { permissions: ['users.manage'] });
  });

  test('only a Super Admin can delete, never themselves, and never the last Super Admin', async () => {
    assert.equal((await helper.post(`/api/admin/admins/${boss.id}/delete`, { reason: 'x', confirm: 'DELETE' })).status, 403);
    const self = await boss.post(`/api/admin/admins/${boss.id}/delete`, { reason: 'x', confirm: 'DELETE' });
    assert.equal(self.status, 400);
    const second = await signInAdmin('second@example.com', { role: 'super_admin' });
    await db.admin.query("UPDATE admin_users SET status='suspended' WHERE id=$1", [boss.id]);
    const last = await second.post(`/api/admin/admins/${boss.id}/delete`, { reason: 'x', confirm: 'DELETE' });
    assert.equal(last.status, 200, 'a suspended Super Admin can go while an active one remains');
    const lone = await second.post(`/api/admin/admins/${second.id}/delete`, { reason: 'x', confirm: 'DELETE' });
    assert.equal(lone.status, 400);
    await db.admin.query("UPDATE admin_users SET status='active' WHERE email='second@example.com'");
    boss = second;
  });

  test('a deleted administrator is signed out, cannot sign in, is not listed, and stays in the audit log', async () => {
    const r = await boss.post(`/api/admin/admins/${helper.id}/delete`, { reason: 'Left the company', confirm: 'DELETE' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await helper.get('/api/admin/accounts')).status, 401);
    assert.equal((await adminClient().post('/api/admin/auth/login', { email: 'helper@example.com', password: 'AdminPassword1' })).status, 401);
    const list = (await boss.get('/api/admin/admins')).body.results;
    assert.ok(!list.some(a => a.id === helper.id));
    const row = await db.admin.one('SELECT status, email, first_name, deleted_by FROM admin_users WHERE id=$1', [helper.id]);
    assert.equal(row.status, 'deleted');
    assert.equal(row.first_name, 'Ada', 'name kept for the audit log');
    assert.ok(!row.email.includes('helper@'));
    assert.equal(row.deleted_by, boss.id);
    assert.equal(await db.admin.one('SELECT 1 FROM admin_permissions WHERE admin_id=$1', [helper.id]), null);
    assert.ok(await db.admin.one("SELECT 1 FROM audit_logs WHERE action='super.admin_delete' AND target_id=$1", [helper.id]));
  });
});
