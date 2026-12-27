// Uploads from the browser extension: the key, the source switch, saving once, review, summaries and refusals.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, app, adminClient } from './helpers.js';
import request from 'supertest';
import { hashPassword } from '../src/lib/crypto.js';
import { normalizeUrl, summary, categorize } from '../src/services/ingest.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';

const job = (n, extra = {}) => ({
  id: `local-${n}`, title: `Line Cook ${n}`, company: 'Acme Diner', location: 'Chicago, IL', url: `https://bandana.com/jobs/${n}`,
  applyUrl: `https://acme.example/apply/${n}`, description: 'Cook food.\nKeep the kitchen clean.', employmentType: 'Full-time',
  experience: 'Entry-Level', salaryMin: 20, salaryMax: 33, salaryPeriod: 'hour', salaryCurrency: 'USD', ...extra,
});

test('addresses, summaries and categories', () => {
  assert.equal(normalizeUrl('https://b.com/jobs/1/?utm_source=x&b=2&a=1#top'), 'https://b.com/jobs/1?a=1&b=2');
  assert.equal(summary('Short text.'), 'Short text.');
  const long = summary('A sentence here. '.repeat(100));
  assert.ok(long.length <= 600 && long.endsWith('.'));
  const cats = [{ slug: 'food', keywords: ['cook'] }, { slug: 'driving', keywords: ['driver'] }];
  assert.equal(categorize('Line Cook', 'driver', cats), 'food');
  assert.equal(categorize('Bookkeeper', 'We cook', cats), null, 'a passing mention does not decide');
});

describe('browser extension uploads', { skip }, () => {
  let admin, source, key;
  const status = () => request(app).get('/api/ingest/status').set('Authorization', `Bearer ${key}`);
  // The extension's requests carry its own origin; that must not be refused as another site.
  const upload = (jobs, k = key) => request(app).post('/api/ingest/jobs').set('Authorization', `Bearer ${k}`)
    .set('Origin', 'chrome-extension://abcdefghijklmnop').send({ jobs });
  const save = changes => admin.put(`/api/admin/collector/sources/${source.id}`, {
    name: source.name, kind: source.kind, identifier: source.identifier, config: {}, termsNote: 'Approved in writing (test)', enabled: true, requiresReview: true, ...changes });

  before(async () => {
    await resetDb();
    source = await db.employer.one(
      `INSERT INTO job_sources (name, kind, identifier, config, enabled, requires_review)
       VALUES ('Bandana (browser extension)', 'browser_extension', 'bandana', '{"credit": "Job from Bandana", "summaryOnly": true}', false, true) RETURNING *`);
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','in'),('::1/128','in6') ON CONFLICT DO NOTHING");
    await db.admin.query("INSERT INTO admin_users (email, password_hash, first_name, last_name, role) VALUES ('in-super@example.com', $1, 'In', 'Gest', 'super_admin')", [await hashPassword('AdminPassword1')]);
    admin = adminClient();
    admin.remember(await admin.post('/api/admin/auth/login', { email: 'in-super@example.com', password: 'AdminPassword1' }));
  });
  after(closeAll);

  test('an admin makes the key; only its hash is stored, and the old key stops working', async () => {
    const first = await admin.post(`/api/admin/collector/sources/${source.id}/upload-key`);
    assert.equal(first.status, 201);
    key = (await admin.post(`/api/admin/collector/sources/${source.id}/upload-key`)).body.key;
    const row = await db.employer.one('SELECT * FROM ingest_keys');
    assert.ok(!JSON.stringify(row).includes(key));
    assert.equal((await upload([job(1)], first.body.key)).status, 401);
    assert.equal((await request(app).post('/api/ingest/jobs').send({ jobs: [job(1)] })).status, 401);
  });

  test('nothing is accepted until the source has a permission note and is switched on', async () => {
    assert.equal((await status()).status, 403);
    assert.equal((await upload([job(1)])).status, 403);
    assert.equal((await save({ termsNote: null })).status, 400, 'no note, no switching on');
    assert.equal((await save({})).status, 200);
    assert.deepEqual((await status()).body, { ok: true, source: source.name, requiresReview: true });
    const { config } = await db.employer.one('SELECT config FROM job_sources');
    assert.equal(config.credit, 'Job from Bandana', 'saving the form keeps the credit line');
  });

  test('a new job is held for review; sending it again adds nothing; a change updates it', async () => {
    const sent = await upload([job(1), job(2, { salaryMin: 900, salaryMax: null, salaryPeriod: 'week' })]);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual(sent.body.results.map(x => [x.id, x.status]), [['local-1', 'uploaded'], ['local-2', 'uploaded']]);
    const rows = await db.employer.many('SELECT j.*, l.city, l.state FROM jobs j JOIN locations l ON l.id = j.location_id ORDER BY title');
    assert.equal(rows.length, 2);
    assert.deepEqual([rows[0].status, rows[0].city, rows[0].employment_type, rows[0].experience_level], ['pending_approval', 'Chicago', 'full_time', 'entry']);
    assert.equal(rows[0].application_url, 'https://acme.example/apply/1');
    assert.equal(rows[0].original_job_url, 'https://bandana.com/jobs/1');
    assert.match(rows[0].description, /^Cook food\. Keep the kitchen clean\.\n\nRead the full listing/);
    assert.deepEqual([Number(rows[0].pay_min), rows[0].pay_unit], [20, 'hour']);
    assert.deepEqual([rows[1].pay_min, Number(rows[1].salary_min), rows[1].salary_period], [null, 900, 'week'], 'weekly pay is not converted');

    const again = await upload([job(1, { url: 'https://bandana.com/jobs/1/?utm_source=x' })]);
    assert.equal(again.body.results[0].status, 'existing');
    assert.equal(again.body.results[0].jobId, rows[0].id);
    await upload([job(1, { salaryMax: 40 })]);
    const after1 = await db.employer.many("SELECT pay_max FROM jobs WHERE title = 'Line Cook 1'");
    assert.deepEqual(after1.map(x => Number(x.pay_max)), [40]);
  });

  test('a rejected job stays rejected when it is sent again', async () => {
    const { id } = await db.employer.one("SELECT id FROM jobs WHERE title = 'Line Cook 2'");
    assert.equal((await admin.post(`/api/admin/collector/jobs/${id}/moderate`, { action: 'reject', note: 'test' })).status, 200);
    await upload([job(2)]);
    assert.equal((await db.employer.one('SELECT status FROM jobs WHERE id = $1', [id])).status, 'rejected');
  });

  test('incomplete jobs are refused one by one, with the reason', async () => {
    const r = await upload([job(3, { location: 'Hardy' }), job(4, { location: 'Nowhereville, IL' }), job(5, { company: null }), job(6)]);
    assert.deepEqual(r.body.results.map(x => x.status), ['failed', 'failed', 'failed', 'uploaded']);
    assert.match(r.body.results[0].error, /city and state/);
    const mixed = await upload([job(7, { url: 'javascript:alert(1)' }), job(6)]);
    assert.deepEqual(mixed.body.results.map(x => [x.id, x.status]), [['local-7', 'failed'], ['local-6', 'existing']]);
    assert.equal((await upload([])).status, 400);
  });

  test('a job another source already lists is not added twice', async () => {
    const api = await db.employer.one("INSERT INTO job_sources (name, kind, identifier, terms_note) VALUES ('Bandana', 'authorized_api', 'bandana', 'test') RETURNING id");
    await db.employer.query("UPDATE jobs SET source_id = $1, external_identifier = 'uuid-1' WHERE title = 'Line Cook 1'", [api.id]);
    const r = await upload([job(1)]);
    assert.equal(r.body.results[0].status, 'existing');
    assert.equal((await db.employer.one("SELECT count(*)::int AS n FROM jobs WHERE title = 'Line Cook 1'")).n, 1);
    assert.equal((await db.employer.one('SELECT count(*)::int AS n FROM job_duplicates')).n, 1);
  });

  test('without review, jobs are published at once; the day has one run with the counts', async () => {
    assert.equal((await save({ requiresReview: false })).status, 200);
    await upload([job(8)]);
    assert.equal((await db.employer.one("SELECT status FROM jobs WHERE title = 'Line Cook 8'")).status, 'published');
    const runs = await db.employer.many('SELECT held, created, skipped, status FROM collection_runs');
    assert.deepEqual(runs, [{ held: 3, created: 1, skipped: 3, status: 'success' }]);
  });
});
