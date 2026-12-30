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

  test('the main site has the company pages under /company/, and its home page is unchanged', async () => {
    const r = await request(app).get('/company');
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, '/company/');
    assert.match((await request(app).get('/company/')).text, /Our company \| SkiledJob/);
    assert.doesNotMatch((await request(app).get('/')).text, /Our company \| SkiledJob<\/title>/);
  });

  test('About us, Careers and Contact are their own pages, on both addresses', async () => {
    for (const [page, text] of [['about', /Real work, close to home/], ['careers', /Jobs at SkiledJob/], ['contact', /id="co-form"/]]) {
      const local = await request(app).get(`/company/${page}`);
      assert.equal(local.status, 200, page);
      assert.match(local.text, text);
      const com = await request(app).get(`/${page}`).set('Host', HOST);
      assert.equal(com.status, 200, page);
      assert.match(com.text, text);
    }
  });

  test('the page files cannot be opened by their file names', async () => {
    assert.equal((await request(app).get('/company-about.html')).status, 404);
    assert.equal((await request(app).get('/company-contact')).status, 404);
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

// The company site's Contact page: saved in the Admin project, emailed to Super Admins, read on Admin -> Company messages.
const { testOutbox } = await import('./helpers.js');

describe('company contact form', { skip: dbOk ? false : 'test databases not configured or not reachable' }, () => {
  const good = () => ({
    fullName: 'Rae Rivera', email: 'rae@example.com', country: 'Canada', citizenship: 'Canada',
    linkedinUrl: 'https://www.linkedin.com/in/rae-rivera', timeZone: 'America/Toronto', bestTime: 'Weekday mornings',
    about: 'I build web apps and enjoy helping people find work.', approach: 'Remote, written updates, a weekly call.', agreed: true,
  });
  async function admin(email, role) {
    const password = 'AdminPassword1';
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3)", [role, email, await hashPassword(password)]);
    const a = adminClient();
    const r = a.remember(await a.post('/api/admin/auth/login', { email, password }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return a;
  }

  test('a message is saved, the Super Admins get an email, and only they can read and update it', async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    const sup = await admin('super@example.com', 'super_admin');
    const plain = await admin('plain@example.com', 'admin');
    testOutbox.length = 0;

    const res = await request(app).post('/api/company/contact').send(good());
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const mail = testOutbox.filter(m => m.to === 'super@example.com');
    assert.equal(mail.length, 1);
    assert.match(mail[0].subject, /Rae Rivera/);
    assert.equal(testOutbox.filter(m => m.to === 'plain@example.com').length, 0, 'only Super Admins are emailed');
    assert.doesNotMatch(mail[0].text, /weekly call/, 'the message itself stays in Admin');

    assert.equal((await plain.get('/api/admin/company-messages')).status, 403);
    const list = await sup.get('/api/admin/company-messages');
    assert.equal(list.status, 200);
    assert.equal(list.body.results.length, 1);
    const m = list.body.results[0];
    assert.equal(m.full_name, 'Rae Rivera');
    assert.equal(m.status, 'new');
    assert.equal(list.body.counts.new, 1);

    assert.equal((await plain.post(`/api/admin/company-messages/${m.id}`, { status: 'read' })).status, 403);
    assert.equal((await sup.post(`/api/admin/company-messages/${m.id}`, { status: 'replied' })).status, 200);
    assert.equal((await sup.get('/api/admin/company-messages?status=replied')).body.results.length, 1);
    assert.equal((await sup.post('/api/admin/company-messages/999999', { status: 'read' })).status, 404);
    const logged = await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='super.company_message_update'");
    assert.equal(logged.n, 1, 'recorded in the audit log');
  });

  test('bad input is refused with a clear reason, and nothing is saved', async () => {
    await resetDb();
    for (const [change, re] of [
      [{ linkedinUrl: 'https://example.com/me' }, /LinkedIn/i],
      [{ agreed: false }, /how we work/],
      [{ about: 'too short' }, /./],
      [{ email: 'not-an-email' }, /./],
      [{ timeZone: 'Nowhere; DROP' }, /./],
    ]) {
      const r = await request(app).post('/api/company/contact').send({ ...good(), ...change });
      assert.equal(r.status, 400, JSON.stringify(change));
      assert.equal(typeof r.body.error, 'string');
      assert.match(Object.values(r.body.fields || {}).join(' '), re, 'the reason names the field');
    }
    assert.equal((await db.admin.one('SELECT count(*)::int AS n FROM company_messages')).n, 0);
  });

  test('a filled-in hidden field (a bot) looks accepted but is not saved', async () => {
    await resetDb();
    const r = await request(app).post('/api/company/contact').send({ ...good(), website: 'http://spam.example' });
    assert.equal(r.status, 201);
    assert.equal((await db.admin.one('SELECT count(*)::int AS n FROM company_messages')).n, 0);
  });

  test('one network can send 3 messages a day', async () => {
    await resetDb();
    for (let i = 0; i < 3; i++) assert.equal((await request(app).post('/api/company/contact').send(good())).status, 201);
    const r = await request(app).post('/api/company/contact').send(good());
    assert.equal(r.status, 429);
    assert.equal((await db.admin.one('SELECT count(*)::int AS n FROM company_messages')).n, 3);
  });
});
