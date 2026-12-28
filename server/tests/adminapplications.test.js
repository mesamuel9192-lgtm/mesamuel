// Admin → Applications: every application to employer jobs, and changing its status (permission applications.manage).
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, adminClient, signUp, publishedJob } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

async function addAdmin(email, role, grants = []) {
  const { id } = await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3) RETURNING id", [role, email, await hashPassword('AdminPassword1')]);
  for (const [permission, access] of grants) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission, access) VALUES ($1,$2,$3)', [id, permission, access]);
  const a = adminClient();
  const r = a.remember(await a.post('/api/admin/auth/login', { email, password: 'AdminPassword1' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return a;
}

describe('admin applications', { skip }, () => {
  test('list, search, filter; change status with a reason; view-only and no-permission admins are refused', async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    const sup = await addAdmin('super@example.com', 'super_admin');
    const viewer = await addAdmin('viewer@example.com', 'admin', [['applications.manage', 'view']]);
    const editor = await addAdmin('editor@example.com', 'admin', [['applications.manage', 'edit']]);
    const none = await addAdmin('none@example.com', 'admin', [['users.manage', 'edit']]);

    const emp = await signUp('employer');
    const seeker = await signUp('caregiver', { first: 'Nora', last: 'Quinn' });
    const other = await signUp('caregiver', { first: 'Owen', last: 'Park' });
    const job = await publishedJob(emp, { title: 'Evening companion' });
    const job2 = await publishedJob(emp, { title: 'Weekend helper' });
    const appId = (await seeker.post(`/api/jobs/${job.id}/apply`, { coverNote: 'Hello' })).body.application.id;
    const otherId = (await other.post(`/api/jobs/${job2.id}/apply`, {})).body.application.id;
    assert.ok(appId && otherId);

    assert.equal((await none.get('/api/admin/applications')).status, 403);
    const list = await viewer.get('/api/admin/applications');
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal(list.body.total, 2);
    const mine = list.body.results.find(a => a.id === appId);
    assert.equal(mine.applicant.name, 'Nora Quinn');
    assert.equal(mine.job.title, 'Evening companion');
    assert.equal(mine.status, 'submitted');
    assert.equal(list.body.counts.submitted, 2);

    const found = await viewer.get('/api/admin/applications?q=nora');
    assert.deepEqual(found.body.results.map(a => a.id), [appId], 'search by applicant name');
    assert.deepEqual((await viewer.get('/api/admin/applications?q=weekend')).body.results.map(a => a.id), [otherId], 'search by job title');

    // View only cannot change; a reason is required; withdrawn cannot be set by an admin.
    assert.equal((await viewer.post(`/api/admin/applications/${appId}/status`, { status: 'rejected', note: 'x' })).status, 403);
    const noReason = await editor.post(`/api/admin/applications/${appId}/status`, { status: 'rejected' });
    assert.equal(noReason.status, 400);
    assert.ok(noReason.body.fields?.note);
    assert.equal((await editor.post(`/api/admin/applications/${appId}/status`, { status: 'withdrawn', note: 'x' })).status, 400);

    const set = await editor.post(`/api/admin/applications/${appId}/status`, { status: 'rejected', note: 'Duplicate of another application' });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.equal((await db.employer.one('SELECT status FROM applications WHERE id=$1', [appId])).status, 'rejected');
    assert.equal((await viewer.get('/api/admin/applications?status=rejected')).body.results.length, 1);
    // The applicant sees the new status on their own list, and the change is in the history and the audit log.
    const own = await seeker.get('/api/caregiver/applications');
    assert.equal(own.body.results.find(a => a.id === appId).status, 'rejected');
    const hist = await viewer.get(`/api/admin/applications/${appId}/history`);
    assert.equal(hist.status, 200);
    const last = hist.body.results.at(-1);
    assert.equal(last.to, 'rejected');
    assert.match(last.by, /Ada Admin \(admin\)/);
    assert.equal(last.note, 'Duplicate of another application');
    assert.equal((await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='admin.application_status' AND target_id=$1", [appId])).n, 1);

    // Back to New (a mistake fixed), by a Super Admin.
    assert.equal((await sup.post(`/api/admin/applications/${appId}/status`, { status: 'submitted', note: 'Rejected by mistake' })).status, 200);
    assert.equal((await db.employer.one('SELECT status FROM applications WHERE id=$1', [appId])).status, 'submitted');

    // An application the applicant withdrew stays withdrawn.
    assert.equal((await other.post(`/api/caregiver/applications/${otherId}/withdraw`, {})).status, 200);
    const w = await editor.post(`/api/admin/applications/${otherId}/status`, { status: 'shortlisted', note: 'x' });
    assert.equal(w.status, 400);
    assert.equal((await editor.post('/api/admin/applications/not-an-id/status', { status: 'shortlisted', note: 'x' })).status, 404);
  });
});
