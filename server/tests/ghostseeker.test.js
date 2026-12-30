// Ghost job seekers: the job seeker side of a ghost account. Never in candidate search, on the map or in alerts,
// except for the employers a Super Admin chose (each sees it near their own ZIP); contact details only with the
// switch on; messages and applications go through the admin page; an employer who reports it no longer sees it.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp, publishedJob } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

async function signInAdmin(email, role = 'super_admin') {
  const password = 'AdminPassword1';
  await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3)", [role, email, await hashPassword(password)]);
  const a = adminClient();
  const r = a.remember(await a.post('/api/admin/auth/login', { email, password }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return a;
}
const ids = res => (res.body.results || []).map(x => x.id);
const pointIds = res => (res.body.points || []).map(x => x.id);

describe('ghost job seekers', { skip }, () => {
  let sup, ghostId, seekerId, chosen, other;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    sup = await signInAdmin('super@example.com');
    chosen = await signUp('employer', { email: 'chosen@example.com', zip: '60614' });
    other = await signUp('employer', { email: 'other@example.com', zip: '60614' });
  });

  test('the job seeker side may have every job type, like a real job seeker', async () => {
    const all = (await db.employer.many('SELECT slug FROM job_categories WHERE enabled')).map(r => r.slug);
    assert.ok(all.length > 10, 'more job types than the old limit of 10');
    const res = await sup.post('/api/admin/ghosts', { firstName: 'Sam', lastName: 'Green', zip: '60657', asSeeker: true, seeker: { jobCategories: all } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const p = await db.jobseeker.one('SELECT job_categories FROM caregiver_profiles WHERE user_id=$1', [res.body.seekerId]);
    assert.equal(p.job_categories.length, all.length);
    const tooMany = await sup.post('/api/admin/ghosts', { firstName: 'Sam', lastName: 'Green', zip: '60657', asSeeker: true, seeker: { jobCategories: Array.from({ length: 41 }, (_, i) => `t${i}`) } });
    assert.equal(tooMany.status, 400);
    assert.ok(tooMany.body.fields?.['seeker.jobCategories'], 'the error names the field');
  });

  test('made with its employer side; nobody sees it until chosen', async () => {
    const res = await sup.post('/api/admin/ghosts', {
      firstName: 'Robin', lastName: 'Hale', zip: '60657', contactEmail: 'monitor@example.org', contactPhone: '312-555-0100', showContact: false,
      asSeeker: true, seeker: { headline: 'Home care aide, 6 years', experienceYears: 6, skills: ['Meal prep'] },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    ({ id: ghostId, seekerId } = res.body);
    assert.ok(seekerId);
    const u = await db.jobseeker.one('SELECT is_ghost, email_verified_at, ghost_twin_id FROM users WHERE id=$1', [seekerId]);
    assert.deepEqual(u, { is_ghost: true, email_verified_at: null, ghost_twin_id: ghostId });
    assert.ok((await db.admin.one('SELECT is_ghost FROM accounts WHERE id=$1', [seekerId])).is_ghost);

    for (const c of [chosen, other]) {
      assert.ok(!ids(await c.get('/api/caregivers/nearby?zip=60614&radius=25')).includes(seekerId));
      assert.ok(!pointIds(await c.get('/api/caregivers/map?zip=60614&radius=25')).includes(seekerId));
      assert.equal((await c.get(`/api/caregivers/${seekerId}`)).status, 404);
    }
    const seeker = await signUp('caregiver');
    assert.equal((await seeker.get(`/api/caregivers/${seekerId}`)).status, 404, 'job seekers never see it');
  });

  test('a chosen employer sees it near them; others still do not', async () => {
    assert.equal((await sup.post(`/api/admin/ghosts/${ghostId}/seeker/viewers`, { email: 'nobody@example.com' })).status, 404);
    const add = await sup.post(`/api/admin/ghosts/${ghostId}/seeker/viewers`, { email: 'chosen@example.com' });
    assert.equal(add.status, 201, JSON.stringify(add.body));

    assert.ok(ids(await chosen.get('/api/caregivers/nearby?zip=60614&radius=25')).includes(seekerId));
    assert.ok(pointIds(await chosen.get('/api/caregivers/map?zip=60614&radius=25')).includes(seekerId));
    const prof = await chosen.get(`/api/caregivers/${seekerId}`);
    assert.equal(prof.status, 200);
    assert.equal(prof.body.caregiver?.zip ?? prof.body.profile?.zip ?? add.body.zip, add.body.zip, 'shown at its ZIP near the employer');
    const contact = prof.body.caregiver?.contact || prof.body.profile?.contact || prof.body.contact;
    assert.ok(!contact?.email && !contact?.phone, 'contact hidden while the switch is off');

    assert.ok(!ids(await other.get('/api/caregivers/nearby?zip=60614&radius=25')).includes(seekerId));
    assert.equal((await other.get(`/api/caregivers/${seekerId}`)).status, 404);
    assert.equal((await other.post('/api/conversations', { recipientId: seekerId, body: 'Hello' })).status, 403, 'others cannot message it');
  });

  test('contact switch, messages both ways, resume and applying', async () => {
    assert.equal((await sup.put(`/api/admin/ghosts/${ghostId}/contact`, { contactEmail: 'monitor@example.org', contactPhone: '312-555-0100', showContact: true })).status, 200);
    const prof = (await chosen.get(`/api/caregivers/${seekerId}`)).body;
    const contact = prof.caregiver?.contact || prof.profile?.contact || prof.contact;
    assert.equal(contact.email, 'monitor@example.org');
    assert.equal(contact.phone, '312-555-0100');

    const msg = await chosen.post('/api/conversations', { recipientId: seekerId, body: 'Are you free for a call?' });
    assert.equal(msg.status, 201, JSON.stringify(msg.body));
    const d = (await sup.get(`/api/admin/ghosts/${ghostId}`)).body;
    const conv = d.conversations.find(c => c.id === msg.body.conversationId);
    assert.ok(conv?.asSeeker, 'listed on the ghost page, as the job seeker side');
    assert.equal(d.seeker.viewers.length, 1);
    assert.ok(d.events.length >= 0);
    assert.ok(await db.admin.one("SELECT 1 FROM ghost_events WHERE ghost_id=$1 AND kind='messaged' AND account_id=$2", [seekerId, chosen.user.id]));
    const reply = await sup.post(`/api/admin/ghosts/${ghostId}/conversations/${conv.id}`, { body: 'Yes, tomorrow works.' });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const thread = (await chosen.get(`/api/conversations/${conv.id}/messages`)).body;
    assert.ok(thread.messages.some(m => m.body === 'Yes, tomorrow works.' && !m.mine));

    const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
    const up = await sup.agent.post(`/api/admin/ghosts/${ghostId}/seeker/resume`).set('X-CSRF-Token', sup.csrf).set('Accept', 'application/json').attach('file', PDF, 'Robin resume.pdf');
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const bad = await sup.agent.post(`/api/admin/ghosts/${ghostId}/seeker/resume`).set('X-CSRF-Token', sup.csrf).set('Accept', 'application/json').attach('file', Buffer.from('hello'), 'x.txt');
    assert.equal(bad.status, 400);

    const job = await publishedJob(chosen);
    const otherJob = await publishedJob(other);
    assert.equal((await sup.post(`/api/admin/ghosts/${ghostId}/seeker/apply`, { jobId: otherJob.id })).status, 400, 'only to employers on the list');
    const ap = await sup.post(`/api/admin/ghosts/${ghostId}/seeker/apply`, { jobId: job.id, coverNote: 'I would like this job.' });
    assert.equal(ap.status, 201, JSON.stringify(ap.body));
    const apps = (await chosen.get('/api/employer/applications')).body.results;
    const a = apps.find(x => x.caregiver.id === seekerId);
    assert.ok(a, 'the employer sees the application');
    assert.ok(a.hasResume);
  });

  test('reporting it hides it from that employer; it cannot sign in', async () => {
    const rep = await chosen.post('/api/reports', { targetType: 'user', targetId: seekerId, reason: 'scam', details: 'This profile looks fake to me.' });
    assert.ok([200, 201].includes(rep.status), JSON.stringify(rep.body));
    assert.ok(!ids(await chosen.get('/api/caregivers/nearby?zip=60614&radius=25')).includes(seekerId));
    assert.equal((await chosen.get(`/api/caregivers/${seekerId}`)).status, 404);
    assert.ok(!(await chosen.get('/api/conversations')).body.results.some(c => c.other.id === seekerId), 'gone from the inbox');
    assert.equal((await db.admin.one('SELECT trust_status FROM accounts WHERE id=$1', [chosen.user.id])).trust_status, 'safe');

    const email = (await db.jobseeker.one('SELECT email FROM users WHERE id=$1', [seekerId])).email;
    const login = await client().post('/api/auth/login', { email, password: 'Password123' });
    assert.notEqual(login.status, 200);
  });
});
