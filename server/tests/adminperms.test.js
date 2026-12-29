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

  test("the bell's counts: all of them for a Super Admin, only the permitted ones for an Admin", async () => {
    const all = await sup.get('/api/admin/tasks');
    assert.equal(all.status, 200, JSON.stringify(all.body));
    for (const k of ['openReports', 'openAlerts', 'highRisk', 'held', 'failedRuns7d']) assert.equal(typeof all.body[k], 'number', k);
    const viewer = await signIn('viewer@example.com');   // users.manage, audit.view, templates.manage only
    const some = await viewer.get('/api/admin/tasks');
    assert.equal(some.status, 200);
    assert.deepEqual(some.body, { openReports: null, openAlerts: null, highRisk: null, held: null, failedRuns7d: null }, 'nothing outside its permissions');
    assert.equal((await adminClient().get('/api/admin/tasks')).status, 401, 'signed in only');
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
    // A new account's risk score is worked out in the background just after sign-up: set ours once that is done.
    const setRisk = () => db.admin.query('UPDATE accounts SET risk_score = CASE id WHEN $1 THEN 10 WHEN $2 THEN 90 WHEN $3 THEN 50 END WHERE id IN ($1,$2,$3)', [a.user.id, b.user.id, c.user.id]);
    for (let i = 0; i < 20; i++) {
      await setRisk();
      await new Promise(r => setTimeout(r, 150));
      const n = await db.admin.one('SELECT count(*)::int AS n FROM accounts WHERE (id=$1 AND risk_score=10) OR (id=$2 AND risk_score=90) OR (id=$3 AND risk_score=50)', [a.user.id, b.user.id, c.user.id]);
      if (n.n === 3) break;
    }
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

describe("an Admin sees a member's full profile and files", { skip }, () => {
  test('profile, contact details and resume; the file opens only under its owner, and each opening is audited', async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    const sup = await addAdmin('super3@example.com', 'super_admin');
    const seeker = await signUp('caregiver'), other = await signUp('caregiver');
    const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    const up = await seeker.agent.post('/api/caregiver/documents?kind=resume').set('X-CSRF-Token', seeker.csrf).set('Accept', 'application/json').attach('file', PDF, 'Rae CV.pdf');
    assert.ok([200, 201].includes(up.status), JSON.stringify(up.body));

    const d = (await sup.get(`/api/admin/accounts/${seeker.user.id}`)).body;
    assert.equal(d.member.email, seeker.user.email);
    assert.equal(d.profile.kind, 'caregiver');
    assert.equal(d.profile.location.zip, '60614');
    const resume = d.profile.files.find(f => f.kind === 'resume');
    assert.equal(resume.name, 'Rae CV.pdf');

    const file = await sup.get(`/api/admin/accounts/${seeker.user.id}/files/${resume.id}`);
    assert.equal(file.status, 200);
    assert.match(file.headers['content-type'], /pdf/);
    assert.equal((await sup.get(`/api/admin/accounts/${other.user.id}/files/${resume.id}`)).status, 404, 'not under another account');
    const seen = await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='admin.member_file_viewed' AND target_id=$1", [resume.id]);
    assert.equal(seen.n, 1);

    // Without the Accounts permission: no profile, no files.
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('admin','No','Perm','noperm@example.com',$1)", [await hashPassword('AdminPassword1')]);
    const plain = await signIn('noperm@example.com');
    assert.equal((await plain.get(`/api/admin/accounts/${seeker.user.id}/files/${resume.id}`)).status, 403);
  });
});
