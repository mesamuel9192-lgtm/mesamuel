// Permission levels: "view" lets an Admin look, "edit" also lets them change. The server enforces it on every request.
// Also: sorting the Accounts list.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, adminClient, signUp } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

async function signIn(email) {
  const a = adminClient();
  const r = a.remember(await a.post('/api/admin/auth/login', { email, password: 'AdminPassword1' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return a;
}
async function addAdmin(email, role) {
  await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3)", [role, email, await hashPassword('AdminPassword1')]);
  return signIn(email);
}

describe('permission levels', { skip }, () => {
  let sup, member;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    sup = await addAdmin('super@example.com', 'super_admin');
    member = await signUp('caregiver');
  });

  test('a Super Admin gives levels; "nothing to change" permissions are stored as view; a plain name still means change', async () => {
    const res = await sup.post('/api/admin/admins', {
      firstName: 'Vic', lastName: 'Viewer', email: 'viewer@example.com', password: 'AdminPassword1', role: 'admin',
      permissions: [{ permission: 'users.manage', access: 'view' }, { permission: 'audit.view', access: 'edit' }, 'templates.manage'],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const rows = await db.admin.many('SELECT permission, access FROM admin_permissions WHERE admin_id=$1 ORDER BY permission', [res.body.id]);
    assert.deepEqual(rows.map(r => [r.permission, r.access]), [['audit.view', 'view'], ['templates.manage', 'edit'], ['users.manage', 'view']]);

    const list = await sup.get('/api/admin/admins');
    const vic = list.body.results.find(a => a.email === 'viewer@example.com');
    assert.deepEqual(vic.access, { 'audit.view': 'view', 'templates.manage': 'edit', 'users.manage': 'view' });
    assert.ok(list.body.permissionInfo.some(p => p.key === 'users.manage' && p.edit), 'the form explains each permission');
    assert.ok(!list.body.permissionInfo.some(p => p.key === 'webjobs.manage'), 'a permission nothing uses is not offered');
  });

  test('"View only" can look but every change is refused with a clear reason; "View and change" can change', async () => {
    const viewer = await signIn('viewer@example.com');
    const me = await viewer.get('/api/admin/auth/me');
    assert.equal(me.body.user.access['users.manage'], 'view');

    assert.equal((await viewer.get('/api/admin/accounts')).status, 200, 'can look');
    assert.equal((await viewer.get(`/api/admin/accounts/${member.user.id}`)).status, 200, 'can open an account');
    for (const [path, body] of [
      [`/api/admin/accounts/${member.user.id}/actions`, { action: 'ban', reason: 'test' }],
      [`/api/admin/accounts/${member.user.id}/notes`, { body: 'a note' }],
    ]) {
      const r = await viewer.post(path, body);
      assert.equal(r.status, 403, path);
      assert.match(r.body.error, /view only/);
    }
    const acct = await db.admin.one('SELECT status FROM accounts WHERE id=$1', [member.user.id]);
    assert.equal(acct.status, 'active', 'nothing changed');

    assert.equal((await viewer.get('/api/admin/fraud/alerts')).status, 403, 'no access at all without the permission');

    // Raised to "View and change": the same change now works.
    const vic = (await sup.get('/api/admin/admins')).body.results.find(a => a.email === 'viewer@example.com');
    assert.equal((await sup.put(`/api/admin/admins/${vic.id}/permissions`, { permissions: [{ permission: 'users.manage', access: 'edit' }] })).status, 200);
    assert.equal((await viewer.post(`/api/admin/accounts/${member.user.id}/notes`, { body: 'a note' })).status, 201);
    const logged = await db.admin.one("SELECT meta FROM audit_logs WHERE action='super.admin_permissions' ORDER BY created_at DESC LIMIT 1");
    assert.deepEqual(logged.meta.permissions, [{ permission: 'users.manage', access: 'edit' }], 'the level is in the audit log');
  });

  test('a level other than view or edit is refused', async () => {
    const vic = (await sup.get('/api/admin/admins')).body.results.find(a => a.email === 'viewer@example.com');
    assert.equal((await sup.put(`/api/admin/admins/${vic.id}/permissions`, { permissions: [{ permission: 'users.manage', access: 'owner' }] })).status, 400);
  });
});

describe('sorting the Accounts list', { skip }, () => {
  test('by risk either way, by type, and an unknown sort falls back to newest', async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    const sup = await addAdmin('super2@example.com', 'super_admin');
    const a = await signUp('caregiver'), b = await signUp('employer'), c = await signUp('caregiver');
    await db.admin.query('UPDATE accounts SET risk_score = CASE id WHEN $1 THEN 10 WHEN $2 THEN 90 WHEN $3 THEN 50 END WHERE id IN ($1,$2,$3)', [a.user.id, b.user.id, c.user.id]);
    // Other test files may add accounts at the same time: look only at these three, in the order the list gives.
    const mine = new Set([a.user.id, b.user.id, c.user.id]);
    const ids = async qs => (await sup.get(`/api/admin/accounts?pageSize=100&${qs}`)).body.results.map(x => x.id).filter(id => mine.has(id));
    assert.deepEqual(await ids('sort=risk&dir=desc'), [b.user.id, c.user.id, a.user.id]);
    assert.deepEqual(await ids('sort=risk&dir=asc'), [a.user.id, c.user.id, b.user.id]);
    const types = (await sup.get('/api/admin/accounts?pageSize=100&sort=type')).body.results.filter(x => mine.has(x.id)).map(x => x.role);
    assert.deepEqual(types, ['caregiver', 'caregiver', 'employer']);
    assert.deepEqual(await ids('sort=nonsense;DROP'), await ids(''), 'unknown sort: newest first');
    assert.deepEqual(await ids(''), [c.user.id, b.user.id, a.user.id]);
  });
});
