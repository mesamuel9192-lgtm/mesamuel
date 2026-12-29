// Uploads from an admin's browser extension (POST /api/ingest/jobs): key checks, what is saved and refused,
// no duplicates, review, and who can make the upload key.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { db, closeAll, dbAvailable, resetDb, app, adminClient, client } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { parseLocation, summary } from '../src/services/ingest.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';

const job = (id, over = {}) => ({
  id, title: 'Line Cook', company: 'Corner Diner', location: 'Chicago, IL', url: `https://bandana.com/jobs/${id}`,
  applyUrl: `https://apply.example.com/${id}`, description: '<p>Cook breakfast and lunch.</p>', employmentType: 'Full-time',
  salaryMin: 18, salaryMax: 20, salaryPeriod: 'hour', salaryCurrency: 'USD', ...over,
});
const upload = (key, jobs) => request(app).post('/api/ingest/jobs').set('Authorization', `Bearer ${key}`).send({ jobs });

describe('extension uploads', { skip }, () => {
  let key, sup, sourceId;
  before(async () => {
    await resetDb();
    // As migration 022 seeds it: switched off, review all, no note yet.
    sourceId = (await db.employer.one(
      `INSERT INTO job_sources (name, kind, identifier, config, enabled, requires_review)
       VALUES ('Bandana (browser extension)', 'extension', 'bandana-extension', '{"url":"https://www.bandana.com","credit":"Job from Bandana"}', false, true) RETURNING id`)).id;
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','t'),('::1/128','t6') ON CONFLICT DO NOTHING");
    await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('super_admin','S','A','ix-super@example.com',$1) RETURNING id", [await hashPassword('AdminPassword1')]);
    sup = adminClient();
    sup.remember(await sup.post('/api/admin/auth/login', { email: 'ix-super@example.com', password: 'AdminPassword1' }));
  });
  after(closeAll);

  test('reading places and summaries', () => {
    assert.deepEqual(parseLocation('Chicago, IL'), { city: 'Chicago', state: 'IL' });
    assert.deepEqual(parseLocation('123 Main St, Evanston, Illinois 60201, USA'), { city: 'Evanston', state: 'IL' });
    assert.equal(parseLocation('Remote'), null);
    assert.equal(parseLocation('Toronto, ON'), null);
    assert.ok(summary('A sentence. '.repeat(200)).length <= 600);
  });

  test('an admin makes the upload key; it is shown once and only its hash is kept', async () => {
    assert.equal((await adminClient().post(`/api/admin/collector/sources/${sourceId}/upload-key`)).status, 401);
    const r = await sup.post(`/api/admin/collector/sources/${sourceId}/upload-key`);
    assert.equal(r.status, 201);
    key = r.body.key;
    assert.match(key, /^sjx_/);
    assert.match(r.body.endpoint, /\/api\/ingest\/jobs$/);
    const row = await db.employer.one('SELECT key_hash, key_hint FROM ingest_keys WHERE source_id=$1', [sourceId]);
    assert.notEqual(row.key_hash, key);
    assert.equal(row.key_hint, key.slice(-4));
    const list = await sup.get('/api/admin/collector');
    const src = list.body.sources.find(s => s.id === sourceId);
    assert.equal(src.upload_key.key_hint, key.slice(-4));
    assert.equal(JSON.stringify(list.body).includes(key), false, 'the key is never listed');
    assert.equal((await sup.post(`/api/admin/collector/sources/${sourceId}/run`)).status, 400, 'the collector does not run it');
  });

  test('refused without a valid key, while switched off, or without a permission note', async () => {
    assert.equal((await request(app).get('/api/ingest/status')).status, 401);
    assert.equal((await request(app).get('/api/ingest/status').set('Authorization', 'Bearer sjx_notarealkeynotarealkey')).status, 401);
    const off = await request(app).get('/api/ingest/status').set('Authorization', `Bearer ${key}`);
    assert.equal(off.status, 403);
    assert.match(off.body.error, /switched off/);
    await db.employer.query("UPDATE job_sources SET enabled=true WHERE id=$1", [sourceId]);
    assert.match((await upload(key, [job('a')])).body.error, /why collecting is permitted/);
    assert.equal(await db.employer.one('SELECT count(*)::int AS n FROM jobs').then(r => r.n), 0);
    await db.employer.query("UPDATE job_sources SET terms_note='Bandana approved SkiledJob showing its jobs.' WHERE id=$1", [sourceId]);
    const st = await request(app).get('/api/ingest/status').set('Authorization', `Bearer ${key}`).set('Origin', 'chrome-extension://abc');
    assert.equal(st.status, 200, 'an extension origin is fine: the key is the credential');
    assert.equal(st.body.source, 'Bandana (browser extension)');
  });

  test('saves what was read, refuses incomplete jobs, holds new jobs for review', async () => {
    const r = await upload(key, [
      job('a'),
      job('b', { title: 'Dishwasher', salaryMin: 900, salaryMax: 900, salaryPeriod: 'week', description: 'x'.repeat(5000) }),
      job('c', { company: '' }),
      job('d', { location: 'Remote' }),
      job('e', { url: 'http://insecure.example.com/e', applyUrl: null }),
      job('f', { location: 'Nowhereville, IL' }),
      { title: 'No id' },
    ]);
    assert.equal(r.status, 200);
    const by = Object.fromEntries(r.body.results.filter(x => x.id).map(x => [x.id, x]));
    assert.equal(by.a.status, 'uploaded');
    assert.ok(by.a.jobId);
    assert.equal(by.b.status, 'uploaded');
    assert.deepEqual([by.c.status, by.c.error, by.c.permanent], ['failed', 'no company', true]);
    assert.equal(by.d.error, 'no US city and state');
    assert.equal(by.e.error, 'no https link to the job');
    assert.match(by.f.error, /unknown US city/);
    assert.equal(r.body.results.length, 7, 'one result per job sent');

    const a = await db.employer.one(
      `SELECT j.*, l.city, l.state, l.zip FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.external_identifier=$1`, ['https://bandana.com/jobs/a']);
    assert.equal(a.status, 'pending_approval', 'review all is on');
    assert.equal(a.source_type, 'aggregated');
    assert.equal(a.application_type, 'external');
    assert.equal(a.application_url, 'https://apply.example.com/a');
    assert.equal(a.original_job_url, 'https://bandana.com/jobs/a');
    assert.equal(a.company_name, 'Corner Diner');
    assert.deepEqual([a.city, a.state], ['Chicago', 'IL']);
    assert.deepEqual([Number(a.pay_min), Number(a.pay_max), a.pay_unit], [18, 20, 'hour']);
    assert.equal(a.employment_type, 'full_time');
    assert.equal(a.posted_at, null, 'no date is invented');
    assert.match(a.description, /Cook breakfast/);
    assert.doesNotMatch(a.description, /<p>/);
    const b = await db.employer.one("SELECT * FROM jobs WHERE external_identifier='https://bandana.com/jobs/b'");
    assert.equal(b.pay_min, null, 'weekly pay is kept as stated, not converted');
    assert.deepEqual([Number(b.salary_min), b.salary_period], [900, 'week']);
    assert.ok(b.description.length < 700, 'only a summary of the description');
    assert.equal(b.care_category, 'dishwashing');
    const run = await db.employer.one('SELECT * FROM collection_runs WHERE source_id=$1 ORDER BY id DESC LIMIT 1', [sourceId]);
    assert.deepEqual([run.created, run.errors], [2, 5], 'four incomplete jobs and one without an id');
  });

  test('a job sent again is not saved twice; the same job from another source is kept once', async () => {
    const again = await upload(key, [job('a')]);
    assert.equal(again.body.results[0].status, 'existing');
    assert.equal(await db.employer.one("SELECT count(*)::int AS n FROM jobs WHERE company_name='Corner Diner' AND title='Line Cook'").then(r => r.n), 1);

    const other = (await db.employer.one(
      `INSERT INTO job_sources (name, kind, identifier, terms_note) VALUES ('Some board','greenhouse','someboard','test') RETURNING id`)).id;
    const loc = await db.employer.one("SELECT location_id FROM jobs WHERE external_identifier='https://bandana.com/jobs/a'");
    const kept = (await db.employer.one(
      `INSERT INTO jobs (title, description, care_category, employment_type, schedule, status, location_id, published_at, source_type, application_type,
                         source_id, external_identifier, company_name, country, application_url, original_job_url)
       VALUES ('Prep Cook','x','other','full_time','{}','published',$1,now(),'aggregated','external',$2,'gh-1','Corner Diner','US','https://boards.example.com/1','https://boards.example.com/1')
       RETURNING id`, [loc.location_id, other])).id;
    const r = await upload(key, [job('g', { title: 'Prep Cook' }), job('h', { title: 'Server', url: 'https://boards.example.com/1' })]);
    assert.deepEqual(r.body.results.map(x => [x.status, x.jobId]), [['existing', kept], ['existing', kept]]);
    assert.equal(await db.employer.one('SELECT count(*)::int AS n FROM job_duplicates WHERE source_id=$1', [sourceId]).then(x => x.n), 2);
  });

  test('a regular admin connects an extension only with "View and change" access to Job collection', async () => {
    const adminId = (await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('admin','R','A','ix-admin@example.com',$1) RETURNING id", [await hashPassword('AdminPassword1')])).id;
    const reg = adminClient();
    reg.remember(await reg.post('/api/admin/auth/login', { email: 'ix-admin@example.com', password: 'AdminPassword1' }));
    const make = () => reg.post(`/api/admin/collector/sources/${sourceId}/upload-key`);
    assert.equal((await make()).status, 403, 'no access to Job collection');
    await db.admin.query("INSERT INTO admin_permissions (admin_id, permission, access) VALUES ($1,'collector.manage','view')", [adminId]);
    assert.equal((await make()).status, 403, 'view only');
    await db.admin.query("UPDATE admin_permissions SET access='edit' WHERE admin_id=$1", [adminId]);
    const r = await make();
    assert.equal(r.status, 201);
    key = r.body.key;
    assert.equal((await reg.put('/api/admin/collector/settings', {})).status, 403, 'settings stay with the Super Admin');
  });

  test('several people: each has a connection of their own, and one can be switched off alone', async () => {
    const add = person => sup.post('/api/admin/collector/extensions/bandana-extension/connections', { person });
    const [m, o] = [await add('Maria'), await add('Omar')];
    assert.equal(m.status, 201);
    assert.equal((await add('maria')).status, 409, 'one connection per name');
    assert.equal((await sup.post('/api/admin/collector/extensions/other/connections', { person: 'X' })).status, 404);
    const [mk, ok2] = [m, o].map(r => r.body.code.split('#')[1]);
    assert.match(m.body.code, /^https?:\/\/[^/#]+#sjx_/);
    const st = await request(app).get('/api/ingest/status').set('Authorization', `Bearer ${mk}`);
    assert.deepEqual([st.body.extension, st.body.person], ['bandana-extension', 'Maria']);
    assert.equal((await upload(mk, [job('p1', { title: 'Baker' })])).body.results[0].status, 'uploaded');
    assert.equal((await upload(ok2, [job('p1', { title: 'Baker' })])).body.results[0].status, 'existing', 'the same job from two people is saved once');
    await db.employer.query("UPDATE jobs SET status='rejected' WHERE title='Baker'");
    assert.equal((await upload(ok2, [job('p1', { title: 'Baker' })])).body.results[0].status, 'existing', 'a rejected job does not come back through another person');
    assert.equal((await sup.patch(`/api/admin/collector/sources/${m.body.source.id}/enabled`, { enabled: false })).status, 200);
    assert.equal((await upload(mk, [job('p2')])).status, 403);
    assert.equal((await upload(ok2, [job('p3', { title: 'Host' })])).status, 200);
    assert.equal((await upload(key, [job('p4', { title: 'Barista' })])).status, 200, 'the admin connection still works');
    const seen = await sup.get('/api/admin/collector');
    assert.equal(seen.body.sources.filter(s => s.config.person).length, 2);
    assert.equal(m.body.source.name, 'Bandana (browser extension)', 'the name shown to the public has no person in it');
  });

  test('a new key stops the old one; the site API still needs its usual checks', async () => {
    const old = key;
    key = (await sup.post(`/api/admin/collector/sources/${sourceId}/upload-key`)).body.key;
    assert.equal((await upload(old, [job('z')])).status, 401);
    assert.equal((await upload(key, [job('z')])).status, 200);
    assert.equal((await upload(key, Array.from({ length: 101 }, (_, i) => job(`n${i}`)))).status, 400, 'at most 100 a time');
    // The normal site API keeps refusing a cross-site POST.
    const c = client();
    assert.equal((await c.agent.post('/api/auth/logout').set('Origin', 'https://evil.example')).status, 403);
  });
});
