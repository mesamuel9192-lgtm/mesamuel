// The company page: its own address (com.skiledjob.com) and /company on the main site.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
process.env.NODE_ENV = 'test';
const { app, closeAll } = await import('./helpers.js');
after(() => closeAll());
const HOST = 'com.skiledjob.com';

describe('company page', () => {
  test('the company address shows the company page', async () => {
    const res = await request(app).get('/').set('Host', HOST);
    assert.equal(res.status, 200);
    assert.match(res.text, /<title>Our company \| SkiledJob<\/title>/);
    assert.match(res.text, /rel="canonical" href="https:\/\/com\.skiledjob\.com\/"/);
  });

  test('other pages on the company address move to the main site, keeping the query', async () => {
    const res = await request(app).get('/jobs?x=1').set('Host', HOST);
    assert.equal(res.status, 301);
    assert.match(res.headers.location, /\/jobs\?x=1$/);
    assert.doesNotMatch(res.headers.location, /com\.skiledjob/);
  });

  test('styles, photos and the API still work on the company address', async () => {
    assert.equal((await request(app).get('/styles.css').set('Host', HOST)).status, 200);
    assert.equal((await request(app).get('/images/cat-office.jpg').set('Host', HOST)).status, 200);
    assert.notEqual((await request(app).get('/api/auth/me').set('Host', HOST)).status, 301);
  });

  test('the main site has the company page at /company, and its home page is unchanged', async () => {
    assert.match((await request(app).get('/company')).text, /Our company \| SkiledJob/);
    assert.doesNotMatch((await request(app).get('/')).text, /Our company \| SkiledJob<\/title>/);
  });
});

// "Jobs at SkiledJob": the company account chosen by a Super Admin, and its open jobs on the company page.
const { db, dbAvailable, resetDb, adminClient, signUp, publishedJob } = await import('./helpers.js');
const { hashPassword } = await import('../src/lib/crypto.js');
const { clearSettingsCache } = await import('../src/services/settings.js');
const dbOk = await dbAvailable();

describe('jobs at SkiledJob', { skip: dbOk ? false : 'test databases not configured or not reachable' }, () => {
  async function signInAdmin(email, role) {
    const password = 'AdminPassword1';
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3)", [role, email, await hashPassword(password)]);
    const a = adminClient();
    const r = a.remember(await a.post('/api/admin/auth/login', { email, password }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return a;
  }

  test('no company account: no jobs; a Super Admin links one and its open jobs appear', async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    clearSettingsCache?.();
    assert.deepEqual((await request(app).get('/api/company/jobs')).body, { jobs: [] });

    const company = await signUp('employer', { email: 'jobs@skiledjob.example' });
    const other = await signUp('employer');
    const job = await publishedJob(company, { title: 'Customer Support Specialist' });
    await publishedJob(other, { title: 'Someone else\u2019s job' });

    const plain = await signInAdmin('plain@example.com', 'admin');
    assert.equal((await plain.put('/api/admin/company-jobs', { email: 'jobs@skiledjob.example' })).status, 403, 'Super Admin only');

    const sup = await signInAdmin('super@example.com', 'super_admin');
    assert.equal((await sup.put('/api/admin/company-jobs', { email: 'nobody@example.com' })).status, 400);
    const res = await sup.put('/api/admin/company-jobs', { email: 'jobs@skiledjob.example' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    clearSettingsCache?.();

    const list = (await request(app).get('/api/company/jobs')).body.jobs;
    assert.deepEqual(list.map(j => j.title), ['Customer Support Specialist']);
    assert.equal(list[0].id, job.id ?? list[0].id);
    assert.doesNotMatch(JSON.stringify(list), /jobs@skiledjob\.example/, 'no contact details');

    assert.equal((await sup.put('/api/admin/company-jobs', { email: '' })).status, 200);
    clearSettingsCache?.();
    assert.deepEqual((await request(app).get('/api/company/jobs')).body, { jobs: [] });
  });
});
