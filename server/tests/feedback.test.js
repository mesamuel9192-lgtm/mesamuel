// Feedback / Contact us: anyone can send; who sent it comes from the session; limits per address; Admin reads it.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
// helpers.js first: it switches to the test databases before any app code reads the settings.
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

async function signInAdmin(email, permissions = []) {
  const { id } = await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('admin','Fe','Back',$1,$2) RETURNING id", [email, await hashPassword('AdminPassword1')]);
  for (const p of permissions) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission) VALUES ($1,$2)', [id, p]);
  const a = adminClient();
  a.remember(await a.post('/api/admin/auth/login', { email, password: 'AdminPassword1' }));
  return a;
}

describe('feedback', { skip }, () => {
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6') ON CONFLICT DO NOTHING");
  });

  test('a visitor sends feedback; a member is recorded from the session, not from the form', async () => {
    assert.equal((await client().post('/api/feedback', { message: 'Love the job map!', rating: 5, page: '/search' })).status, 201);
    const seeker = await signUp('caregiver');
    const fake = '00000000-0000-0000-0000-000000000000';
    assert.equal((await seeker.post('/api/feedback', { kind: 'question', message: 'How do I add references?', user_id: fake, role: 'employer' })).status, 201);
    const rows = await db.website.many('SELECT kind, rating, message, page, user_id, role FROM feedback ORDER BY id');
    assert.deepEqual(rows[0], { kind: 'feedback', rating: 5, message: 'Love the job map!', page: '/search', user_id: null, role: null });
    assert.equal(rows[1].user_id, seeker.user.id);
    assert.equal(rows[1].role, 'caregiver');
  });

  test('bad input is refused, the spam trap is ignored, and one address is limited', async () => {
    const c = client();
    assert.equal((await c.post('/api/feedback', { message: '' })).status, 400);
    assert.equal((await c.post('/api/feedback', { message: 'Hi there', email: 'not-an-email' })).status, 400);
    assert.equal((await c.post('/api/feedback', { message: 'Hi there', kind: 'hack' })).status, 400);
    const before = (await db.website.one('SELECT count(*)::int n FROM feedback')).n;
    assert.equal((await c.post('/api/feedback', { message: 'Buy cheap pills', website: 'http://spam.example' })).status, 201);
    assert.equal((await db.website.one('SELECT count(*)::int n FROM feedback')).n, before, 'spam is not saved');

    await db.website.query('DELETE FROM feedback');
    for (let i = 0; i < 5; i++) assert.equal((await c.post('/api/feedback', { message: `Note ${i}` })).status, 201);
    assert.equal((await c.post('/api/feedback', { message: 'One more' })).status, 429);
  });

  test('Admin → Feedback needs reports.review; marking a message is recorded', async () => {
    const no = await signInAdmin('nofeedback@example.com');
    assert.equal((await no.get('/api/admin/feedback')).status, 403);
    const a = await signInAdmin('feedback@example.com', ['reports.review']);
    const list = await a.get('/api/admin/feedback?status=new');
    assert.equal(list.status, 200);
    assert.ok(list.body.results.length >= 1);
    const id = list.body.results[0].id;
    assert.equal((await a.post(`/api/admin/feedback/${id}`, { status: 'done' })).status, 200);
    assert.equal((await db.website.one('SELECT status FROM feedback WHERE id=$1', [id])).status, 'done');
    const log = await db.admin.one("SELECT action FROM audit_logs WHERE action='admin.feedback_update' ORDER BY id DESC LIMIT 1").catch(() => null);
    assert.ok(log, 'the change is in the audit log');
  });

  test('home page "What people say": only feedback the sender agreed to show, chosen by an admin, without contact details', async () => {
    await db.website.query('DELETE FROM feedback');
    const { forgetShowcase } = await import('../src/routes/feedback.js');
    const c = client();
    assert.equal((await c.post('/api/feedback', { message: 'Found a job in two days!', rating: 5, email: 'private@example.com', mayPublish: true })).status, 201);
    assert.equal((await c.post('/api/feedback', { message: 'Please keep this private', rating: 4 })).status, 201);
    assert.equal((await c.post('/api/feedback', { kind: 'safety', message: 'Report about a job', mayPublish: true })).status, 201);
    const rows = await db.website.many('SELECT id, message, may_publish FROM feedback ORDER BY id');
    assert.deepEqual(rows.map(r => r.may_publish), [true, false, false], 'only feedback can be agreed to, and only when ticked');
    forgetShowcase();
    assert.deepEqual((await client().get('/api/feedback/showcase')).body.results, [], 'nothing shown before an admin chooses');

    const a = await signInAdmin('showcase@example.com', ['reports.review']);
    const list = (await a.get('/api/admin/feedback?status=all')).body.results;
    assert.equal(list.find(f => f.id === rows[0].id).mayPublish, true);
    assert.equal((await a.post(`/api/admin/feedback/${rows[1].id}/showcase`, { show: true, name: 'Sam' })).status, 400, 'not without the sender agreeing');
    assert.equal((await a.post(`/api/admin/feedback/${rows[2].id}/showcase`, { show: true })).status, 400, 'never a report');
    assert.equal((await a.post(`/api/admin/feedback/${rows[0].id}/showcase`, { show: true, name: 'Maria' })).status, 200);
    const shown = (await client().get('/api/feedback/showcase')).body.results;
    assert.equal(shown.length, 1);
    assert.deepEqual(Object.keys(shown[0]).sort(), ['message', 'month', 'name', 'rating', 'who']);
    assert.deepEqual({ ...shown[0], month: undefined }, { message: 'Found a job in two days!', rating: 5, name: 'Maria', who: 'Visitor', month: undefined });
    assert.ok(!JSON.stringify(shown).includes('private@example.com'));
    assert.ok(await db.admin.one("SELECT 1 FROM audit_logs WHERE action='admin.feedback_showcase'").catch(() => null), 'recorded');
    assert.equal((await a.post(`/api/admin/feedback/${rows[0].id}/showcase`, { show: false })).status, 200);
    assert.deepEqual((await client().get('/api/feedback/showcase')).body.results, []);
  });
});
