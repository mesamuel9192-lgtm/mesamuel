// One marketplace: direct employer jobs and external (aggregated) listings in the same jobs table, search, map and
// recommendations; their different application workflows; Admin → Job collection; site traffic; the admin network setting.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from 'otplib';
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp, register, caregiverWithProfile, publishedJob, member } from './helpers.js';
const pub = member();
import { hashPassword } from '../src/lib/crypto.js';
import { createLocation } from '../src/services/geo.js';
import { setBoardFetcher } from '../src/services/boardCheck.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const em = () => db.employer;

/** An external listing as the collector stores it (collector/database/job_repository.py). */
async function externalJob(sourceId, ext, { title = 'Dishwasher', zip = '60657', care = 'dishwashing', category = 'restaurant-food-service', status = 'published',
  verification = 'active', company = 'Blue Plate Diner', url = `https://jobs.example.com/blue/${ext}`, expires = null, posted = '2026-12-20', reasons = [] } = {}) {
  return em().tx(async c => {
    const loc = await createLocation(c, { zip });
    return (await c.query(
      `INSERT INTO jobs (title, description, care_category, skills, employment_type, pay_min, pay_max, pay_unit, status, location_id, published_at,
         source_type, application_type, source_id, external_identifier, company_name, category, application_url, original_job_url,
         posted_at, expires_at, last_seen_at, verification_status, suspicious_reasons)
       VALUES ($1,'Wash dishes and pots during dinner service.',$2,'{Dishwashing}','part_time',17,19,'hour',$3::job_status,$4,now(),
         'aggregated','external',$5,$6,$7,$8,$9,$9,$10,$11,now(),$12,$13) RETURNING id`,
      [title, care, status, loc, sourceId, ext, company, category, url, posted, expires, verification, reasons])).rows[0].id;
  });
}

async function signInAdmin(email, { role = 'admin', permissions = [] } = {}) {
  const password = 'AdminPassword1';
  const { id } = await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3) RETURNING id", [role, email, await hashPassword(password)]);
  for (const p of permissions) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission) VALUES ($1,$2)', [id, p]);
  const a = adminClient();
  const step1 = a.remember(await a.post('/api/admin/auth/login', { email, password }));
  assert.equal(step1.status, 200, JSON.stringify(step1.body));
  assert.equal(step1.body.mfa, 'off', 'two-step verification is off until the admin turns it on');
  return a;
}

describe('unified marketplace: direct and external jobs', { skip }, () => {
  let source, emp, direct, ext, extClosed, extHeld, seeker;
  before(async () => {
    await resetDb();
    source = (await em().one("INSERT INTO job_sources (name, kind, identifier, terms_note) VALUES ('Blue Plate','greenhouse','blueplate','test') RETURNING id")).id;
    emp = await signUp('employer');
    direct = await publishedJob(emp, { title: 'Evening dishwasher', careCategory: 'dishwashing', skills: ['Dishwashing'], schedule: { fri: ['evening'] }, startDate: '2027-01-10', zip: '60614' });
    ext = await externalJob(source, 'a1');
    extClosed = await externalJob(source, 'a2', { title: 'Closed dishwasher', verification: 'unavailable' });
    extHeld = await externalJob(source, 'a3', { title: 'Held dishwasher', status: 'pending_approval', reasons: ['unusual pay'] });
    await externalJob(source, 'a4', { title: 'Warehouse picker', care: 'other', category: 'warehouse-distribution', zip: '60640', posted: '2026-01-01' });
    seeker = await caregiverWithProfile({ careCategories: ['dishwashing'], skills: ['Dishwashing'], zip: '60614' });
  });

  test('Special Jobs and Care Jobs are separate searches; a chosen pay cap hides jobs that pay more', async () => {
    const extra = await externalJob(source, 'a6', { title: 'Shift supervisor', care: 'other', category: 'restaurant-food-service', zip: '60614' });
    await em().query("UPDATE jobs SET pay_min=40, pay_max=45 WHERE id=$1", [extra]);
    const unsorted = await externalJob(source, 'a7', { title: 'Software engineer', care: 'other', category: null, zip: '60614' });
    try {
      const titles = async q => (await pub.get(`/api/jobs/nearby?zip=60614&radius=25&pageSize=50&${q}`)).body.results.map(j => j.title);
      const special = await titles('special=1');
      assert.ok(special.includes('Dishwasher') && special.includes('Evening dishwasher'), 'web and direct onsite jobs');
      assert.ok(special.includes('Shift supervisor'), 'no pay cap unless the searcher picks one');
      assert.ok(!(await titles('special=1&payMax=25')).includes('Shift supervisor'), 'listed pay above a $25 cap is hidden');
      assert.ok(!special.includes('Software engineer'), 'jobs outside the 16 categories are not Special Jobs');
      assert.ok((await titles('special=1&payMax=any')).includes('Shift supervisor'));
      assert.ok(!(await titles('special=1&payMax=15')).includes('Dishwasher'), '$17–19/hr is above a $15 cap');
      const care = await titles('care=1');
      assert.ok(!care.includes('Dishwasher') && !care.includes('Warehouse picker'), 'Care Jobs never include jobs from other sites');
    } finally { await em().query('DELETE FROM jobs WHERE id = ANY($1)', [[extra, unsorted]]); }
  });

  test('Special Jobs: jobs that show pay come first; jobs without pay are kept apart and can be listed alone', async () => {
    const nopay = await externalJob(source, 'a8', { title: 'Prep cook', care: 'other', category: 'restaurant-food-service', zip: '60614' });
    await em().query('UPDATE jobs SET pay_min=NULL, pay_max=NULL WHERE id=$1', [nopay]);
    try {
      const r = (await pub.get('/api/jobs/nearby?zip=60614&radius=25&pageSize=50&special=1&sort=distance')).body.results;
      const firstNoPay = r.findIndex(j => j.pay.min == null && j.pay.max == null);
      assert.ok(firstNoPay > 0, 'some jobs show pay, and they come first');
      assert.ok(r.slice(firstNoPay).every(j => j.pay.min == null && j.pay.max == null), 'every job after the first without pay also has none');
      const only = (await pub.get('/api/jobs/nearby?zip=60614&radius=25&pageSize=50&special=1&payMax=unlisted')).body.results;
      assert.ok(only.length && only.every(j => j.pay.min == null && j.pay.max == null));
      assert.ok(only.some(j => j.title === 'Prep cook'));
    } finally { await em().query('DELETE FROM jobs WHERE id=$1', [nopay]); }
  });

  test('search distance stays local (up to 100 miles); map points carry what the popup shows; job images are served only when safe', async () => {
    assert.equal((await pub.get('/api/jobs/nearby?zip=60614&radius=50&special=1')).body.radius, 50);
    assert.equal((await pub.get('/api/jobs/nearby?zip=60614&radius=1000&special=1')).body.radius, 100, 'a 1,000-mile search is cut to 100');
    const pts = (await pub.get('/api/jobs/map?zip=60614&radius=25&special=1')).body.points;
    const p = pts.find(x => x.id === ext);
    assert.ok(p.location.city && p.category && 'postedAt' in p && 'imageUrl' in p && 'employmentType' in p && p.applyDomain);
    assert.equal(p.imageUrl, null);
    assert.equal((await client().get(`/api/jobs/${ext}/image`)).status, 404, 'no image yet');
    await em().query("UPDATE jobs SET image_url='https://127.0.0.1/secret.png' WHERE id=$1", [ext]);
    try {
      assert.equal((await pub.get(`/api/jobs/${ext}`)).body.job.imageUrl, `/api/jobs/${ext}/image`);
      assert.equal((await client().get(`/api/jobs/${ext}/image`)).status, 404, 'an address inside the network is never fetched');
    } finally { await em().query('UPDATE jobs SET image_url=NULL WHERE id=$1', [ext]); }
  });

  test('job details show clean description text; the stored record is not changed', async () => {
    const raw = '<div><p>Join our team &amp; grow.</p><ul><li>Wash dishes</li><li>Keep the kitchen clean</li></ul><script>alert(1)</script></div>';
    const id = await externalJob(source, 'a9', { title: 'Kitchen helper', care: 'other', category: 'restaurant-food-service', zip: '60614' });
    await em().query('UPDATE jobs SET description=$2 WHERE id=$1', [id, raw]);
    try {
      const d = (await pub.get(`/api/jobs/${id}`)).body.job;
      assert.equal(d.description, 'Join our team & grow.\n\n• Wash dishes\n• Keep the kitchen clean');
      assert.ok(!/[<>]/.test(d.description));
      assert.equal((await em().one('SELECT description FROM jobs WHERE id=$1', [id])).description, raw, 'the original text is kept');
    } finally { await em().query('DELETE FROM jobs WHERE id=$1', [id]); }
  });

  test('search shows both kinds together, each labelled, and only open, approved listings', async () => {
    const r = await pub.get('/api/jobs/nearby?zip=60614&radius=25&pageSize=50');
    const byId = new Map(r.body.results.map(j => [j.id, j]));
    assert.equal(byId.get(direct.id).sourceType, 'employer');
    assert.equal(byId.get(direct.id).external, null);
    const e = byId.get(ext);
    assert.equal(e.sourceType, 'aggregated');
    assert.equal(e.applicationType, 'external');
    assert.equal(e.employer.name, 'Blue Plate Diner');
    assert.equal(e.external.company, 'Blue Plate Diner');
    assert.equal(e.external.applyDomain, 'jobs.example.com');
    assert.equal(e.category.slug, 'restaurant-food-service');
    assert.equal(byId.get(direct.id).category.slug, 'restaurant-food-service', 'direct jobs get a category from their care type');
    assert.ok(!byId.has(extClosed), 'unavailable listings are hidden');
    assert.ok(!byId.has(extHeld), 'held listings are hidden');
  });

  test('filters: source, job category, date posted', async () => {
    const ids = async q => (await pub.get(`/api/jobs/nearby?zip=60614&radius=25&pageSize=50&${q}`)).body.results.map(j => j.id);
    assert.deepEqual(await ids('source=employer'), [direct.id]);
    assert.ok(!(await ids('source=aggregated')).includes(direct.id));
    assert.deepEqual((await pub.get('/api/jobs/nearby?zip=60614&radius=25&jobCategory=warehouse-distribution')).body.results.map(j => j.title), ['Warehouse picker']);
    // The 18 categories, in order; Transportation & Delivery lists its 16 driving job types; every category has job types.
    const cats = (await client().get('/api/job-categories')).body.results;
    assert.equal(cats.length, 18);
    const rec = cats.find(c => c.slug === 'recruitment-talent-acquisition');
    assert.equal(rec.name, 'Recruitment & Talent Acquisition');
    assert.ok(['Recruiter', 'Talent Acquisition Specialist', 'Recruiting Coordinator'].every(t => rec.jobTypes.some(j => j.title === t)));
    assert.ok(cats.some(c => c.slug === 'professional-business-services') && !cats.some(c => c.slug === 'beauty-personal-care'));
    const beauty = cats.find(c => c.slug === 'personal-community-services');
    assert.equal(beauty.name, 'Beauty & Personal Care');
    assert.ok(['Barber', 'Esthetician', 'Pet Sitter'].every(t => beauty.jobTypes.some(j => j.title === t)));
    assert.equal(cats.find(c => c.slug === 'healthcare-support').name, 'Healthcare & Medical');
    assert.ok(cats.find(c => c.slug === 'general-labor-construction').jobTypes.some(t => t.title === 'Electrician'));
    const transport = cats.find(c => c.slug === 'transportation-delivery');
    assert.equal(transport.jobTypes.length, 16);
    assert.deepEqual(transport.jobTypes[0], { title: 'Taxi Driver', work: 'Traditional taxi services', search: 'taxi' });
    assert.ok(cats.every(c => c.jobTypes.length >= 5 && c.jobTypes.every(j => j.title && j.work && j.search)), 'every category has job types');
    assert.ok(!(await ids('postedWithin=30')).some(Boolean) || !(await ids('postedWithin=30')).includes((await em().one("SELECT id FROM jobs WHERE external_identifier='a4'")).id));
  });

  test('the map shows both kinds', async () => {
    const pts = (await pub.get('/api/jobs/map?zip=60614&radius=25')).body.points;
    assert.ok(pts.some(p => p.id === direct.id && p.sourceType === 'employer'));
    assert.ok(pts.some(p => p.id === ext && p.sourceType === 'aggregated' && p.source === 'Blue Plate'));
  });

  test('recommendations rank external listings with the same engine', async () => {
    const r = await seeker.get('/api/caregiver/recommended-jobs?radius=25');
    const e = r.body.results.find(j => j.id === ext);
    assert.ok(e, 'external dishwashing listing is recommended');
    assert.ok(e.match.score > 0);
    assert.equal(e.match.factors.availability.detail, 'The listing does not give a schedule');
    assert.ok(r.body.results.some(j => j.id === direct.id));
  });

  test('external jobs: no application here, a redirect to the employer’s own page instead', async () => {
    const detail = (await pub.get(`/api/jobs/${ext}`)).body.job;
    assert.equal(detail.appliesHere, false);
    assert.equal(detail.external.applyUrl, `/api/jobs/${ext}/apply-external`);
    const apply = await seeker.post(`/api/jobs/${ext}/apply`, {});
    assert.equal(apply.status, 400);
    assert.match(apply.body.error, /external listing/);
    await assert.rejects(em().query("INSERT INTO applications (job_id, caregiver_id) VALUES ($1, $2)", [ext, seeker.user.id]), /external jobs/, 'the database refuses it too');
    const go = await pub.get(`/api/jobs/${ext}/apply-external`);
    assert.equal(go.status, 302);
    assert.equal(go.headers.location, 'https://jobs.example.com/blue/a1');
    assert.equal((await pub.get(`/api/jobs/${extClosed}/apply-external`)).status, 404);
    assert.equal((await pub.get(`/api/jobs/${direct.id}/apply-external`)).status, 404);
    assert.equal((await pub.get(`/api/jobs/${ext}/employer`)).status, 404);
  });

  test('direct jobs: applications through SkiledJob reach the employer', async () => {
    assert.equal((await pub.get(`/api/jobs/${direct.id}`)).body.job.appliesHere, true);
    const a = await seeker.post(`/api/jobs/${direct.id}/apply`, { coverNote: 'Hi' });
    assert.equal(a.status, 201);
    const mine = await emp.get(`/api/employer/applications?jobId=${direct.id}`);
    assert.equal(mine.status, 200);
    assert.ok(JSON.stringify(mine.body).includes(a.body.application.id));
  });

  test('the dishwasher pages list external listings from the same table', async () => {
    const r = await pub.get('/api/external-jobs?zip=60614&radius=25');
    assert.equal(r.body.configured, true);
    assert.deepEqual(r.body.results.map(x => x.jobId), [ext]);
    assert.equal(r.body.results[0].url, `/api/jobs/${ext}/apply-external`);
    const mine = await seeker.get('/api/caregiver/dishwashing-jobs?radius=25');
    if (mine.body.ready) assert.ok(!mine.body.results.some(j => j.id === ext), 'the direct list does not repeat external listings');
  });
});

describe('Admin → Job collection', { skip }, () => {
  let staff, other, superA, source, held;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    staff = await signInAdmin('collect@example.com', { permissions: ['collector.manage'] });
    other = await signInAdmin('mod@example.com', { permissions: ['jobs.moderate'] });
    superA = await signInAdmin('super@example.com', { role: 'super_admin' });
    source = (await em().one("INSERT INTO job_sources (name, kind, identifier, terms_note) VALUES ('Blue Plate','greenhouse','blueplate','test') RETURNING id")).id;
    held = await externalJob(source, 'h1', { status: 'pending_approval', reasons: ['unusual pay'] });
  });

  test('needs the "collector.manage" permission', async () => {
    assert.equal((await other.get('/api/admin/collector')).status, 403);
    const r = await staff.get('/api/admin/collector');
    assert.equal(r.status, 200);
    assert.ok(r.body.categories.some(c => c.slug === 'restaurant-food-service'));
    assert.equal(r.body.stats.held, 1);
    assert.equal(r.body.sources[0].url, 'https://job-boards.greenhouse.io/blueplate');
  });

  test('sources: a reason for permission is required; bad identifiers are refused; changes are audited', async () => {
    const noTerms = await staff.post('/api/admin/collector/sources', { name: 'Acme', kind: 'lever', identifier: 'acme' });
    assert.equal(noTerms.status, 400);
    assert.ok(noTerms.body.fields.termsNote);
    assert.equal((await staff.post('/api/admin/collector/sources', { name: 'Feed', kind: 'rss', identifier: 'http://insecure.example/feed', termsNote: 'x' })).status, 400);
    assert.equal((await staff.post('/api/admin/collector/sources', { name: 'API', kind: 'authorized_api', identifier: 'scrapeit', termsNote: 'x', config: { zips: ['60614'] } })).status, 400);
    const okSrc = await staff.post('/api/admin/collector/sources', { name: 'Acme', kind: 'lever', identifier: 'acme', termsNote: 'Lever Postings API' });
    assert.equal(okSrc.status, 201);
    const off = await staff.put(`/api/admin/collector/sources/${okSrc.body.source.id}`, { name: 'Acme', kind: 'lever', identifier: 'acme', termsNote: 'Lever Postings API', enabled: false });
    assert.equal(off.body.source.enabled, false);
    assert.equal((await staff.post(`/api/admin/collector/sources/${okSrc.body.source.id}/run`)).status, 404, 'a switched-off source is not run');
    assert.equal((await staff.post(`/api/admin/collector/sources/${source}/run`)).status, 200);
    const logged = await db.admin.many("SELECT action FROM audit_logs WHERE action LIKE 'collector.%' ORDER BY id");
    assert.deepEqual(logged.map(x => x.action), ['collector.source_add', 'collector.source_update', 'collector.source_run']);
  });

  test('SmartRecruiters: several employer identifiers at once, one source each; duplicates and bad identifiers are refused', async () => {
    const terms = 'SmartRecruiters public Posting API; employer allows reuse of its postings';
    const bad = await staff.post('/api/admin/collector/sources', { name: 'SR', kind: 'smartrecruiters', identifier: 'Good, bad/one', termsNote: terms });
    assert.equal(bad.status, 400); assert.match(bad.body.fields.identifier, /bad\/one/);
    const many = await staff.post('/api/admin/collector/sources', { name: 'SmartRecruiters', kind: 'smartrecruiters', identifier: 'AcmeFoods, BlueMart\nAcmeFoods', termsNote: terms });
    assert.equal(many.status, 201);
    assert.deepEqual(many.body.sources.map(x => [x.identifier, x.name]).sort(), [['AcmeFoods', 'SmartRecruiters (AcmeFoods)'], ['BlueMart', 'SmartRecruiters (BlueMart)']]);
    const again = await staff.post('/api/admin/collector/sources', { name: 'SmartRecruiters', kind: 'smartrecruiters', identifier: 'BlueMart, CornerShop', termsNote: terms });
    assert.deepEqual([again.body.sources.map(x => x.identifier), again.body.existing], [['CornerShop'], ['BlueMart']]);
    const one = await staff.post('/api/admin/collector/sources', { name: 'Solo', kind: 'smartrecruiters', identifier: 'SoloCo,', termsNote: terms });
    assert.equal(one.body.source.identifier, 'SoloCo', 'a stray comma is not stored');
    assert.equal((await staff.put(`/api/admin/collector/sources/${one.body.source.id}`, { name: 'Solo', kind: 'smartrecruiters', identifier: 'SoloCo, Other', termsNote: terms })).status, 400);
    const d = (await staff.get('/api/admin/collector')).body;
    assert.ok(d.kinds.includes('smartrecruiters'));
    await em().query("DELETE FROM job_sources WHERE kind='smartrecruiters'");
  });

  test('moderation: held listings are approved or rejected with a reason', async () => {
    const list = await staff.get('/api/admin/collector/jobs?filter=held');
    assert.deepEqual(list.body.results.map(j => j.id), [held]);
    assert.equal((await staff.post(`/api/admin/collector/jobs/${held}/moderate`, { action: 'reject' })).status, 400, 'reject needs a reason');
    assert.equal((await staff.post(`/api/admin/collector/jobs/${held}/moderate`, { action: 'approve' })).status, 200);
    const shown = await pub.get(`/api/jobs/${held}`);
    assert.equal(shown.status, 200);
    assert.equal((await staff.post(`/api/admin/collector/jobs/${held}/moderate`, { action: 'expire', note: 'Filled, the employer told us' })).status, 200);
    assert.equal((await pub.get(`/api/jobs/${held}/apply-external`)).status, 404);
  });

  test('categories are configurable; global settings are Super Admin only', async () => {
    const c = await staff.put('/api/admin/collector/categories/warehouse-distribution', { name: 'Warehouse & Distribution', keywords: ['warehouse', 'picker'], enabled: true, sort: 40 });
    assert.equal(c.status, 200);
    const s = { enabled: true, moderation: 'all', verify_batch: 100, stale_days: 14, max_age_days: 45 };
    assert.equal((await staff.put('/api/admin/collector/settings', s)).status, 403);
    const r = await superA.put('/api/admin/collector/settings', s);
    assert.equal(r.status, 200);
    assert.equal(r.body.settings.moderation, 'all');
  });
});

describe('site traffic and the admin network setting', { skip }, () => {
  let analyst, superA;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    analyst = await signInAdmin('stats@example.com', { permissions: ['analytics.view'] });
    superA = await signInAdmin('owner@example.com', { role: 'super_admin' });
  });

  test('page views and clicks are recorded with the IP address, and nothing malformed is', async () => {
    const visitor = 'v_1234567890abcdef';
    const r = await client().post('/api/track', { visitor, events: [
      { kind: 'view', path: '/dishwashing.html?zip=60614#map', referrer: 'https://www.google.com/search' },
      { kind: 'click', path: '/dishwashing.html', target: 'Apply on company site → /api/jobs/x/apply-external' },
    ] });
    assert.equal(r.status, 204);
    assert.equal((await client().post('/api/track', { visitor: 'bad id!', events: [{ kind: 'view', path: '/' }] })).status, 204);
    const rows = await db.website.many('SELECT kind, path, target, ip::text AS ip FROM site_events ORDER BY id');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].path, '/dishwashing.html#map', 'query strings are not kept');
    assert.ok(rows[0].ip);
  });

  test('a signed-in member can send events without a CSRF header (beacons can’t send one)', async () => {
    const m = await signUp('caregiver');
    const r = await m.agent.post('/api/track').set('Content-Type', 'application/json').send({ visitor: 'v_member_123456', events: [{ kind: 'view', path: '/dashboard.html' }] });
    assert.equal(r.status, 204);
    const row = await db.website.one("SELECT user_id, role FROM site_events WHERE visitor='v_member_123456'");
    assert.equal(row.role, 'caregiver');
  });

  test('admins with "analytics.view" see the traffic report: by day, pages, clicks and IP addresses', async () => {
    const r = await analyst.get('/api/admin/traffic?days=7');
    assert.equal(r.status, 200);
    assert.equal(r.body.daily.length, 7);
    assert.equal(r.body.totals.views, 2);
    assert.equal(r.body.totals.clicks, 1);
    assert.ok(r.body.topPages.some(p => p.path === '/dishwashing.html'));
    assert.ok(r.body.ips.length >= 1);
    const ip = r.body.ips[0].ip;
    const one = await analyst.get(`/api/admin/traffic/ip/${encodeURIComponent(ip)}`);
    assert.equal(one.status, 200, ip + ' ' + JSON.stringify(one.body));
    assert.ok(one.body.events.length >= 1);
    assert.equal((await analyst.get('/api/admin/traffic/ip/not-an-ip')).status, 400);
  });

  test('network setting: "any network" for a VPN, Super Admin only, and it cannot lock you out', async () => {
    assert.equal((await analyst.put('/api/admin/vpn-networks/mode', { mode: 'any' })).status, 403);
    const r = await superA.put('/api/admin/vpn-networks/mode', { mode: 'any' });
    assert.equal(r.status, 200);
    await db.admin.query('DELETE FROM vpn_networks');
    assert.equal((await superA.get('/api/admin/vpn-networks')).body.mode, 'any', 'still reachable with no approved networks');
    const back = await superA.put('/api/admin/vpn-networks/mode', { mode: 'approved' });
    assert.equal(back.status, 409, 'switching back is refused while your own address is not approved');
    const logged = await db.admin.many("SELECT action FROM audit_logs WHERE action='super.network_mode'");
    assert.equal(logged.length, 1);
  });
});

describe('admin dashboard figures', { skip }, () => {
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
  });

  test('each block follows the admin\'s permissions; series cover the period and the one before', async () => {
    const sup = await signInAdmin('dash-super@example.com', { role: 'super_admin' });
    const all = await sup.get('/api/admin/dashboard?days=7');
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.equal(all.body.days, 7);
    for (const k of ['members', 'jobs', 'applications', 'traffic']) assert.ok(all.body[k], `super admin sees ${k}`);
    assert.equal(all.body.traffic.views.points.length, 7);
    assert.ok('direct' in all.body.jobs.kinds && 'external' in all.body.jobs.kinds && 'held' in all.body.jobs.kinds);

    const analyst = await signInAdmin('dash-analyst@example.com', { permissions: ['analytics.view'] });
    const some = await analyst.get('/api/admin/dashboard?days=999');
    assert.equal(some.status, 200);
    assert.equal(some.body.days, 14, 'unknown periods fall back to 14 days');
    assert.ok(some.body.traffic);
    assert.equal(some.body.members, undefined);
    assert.equal(some.body.applications, undefined);
    assert.equal(some.body.jobs, undefined);
  });
});

describe('admin account settings', { skip }, () => {
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
  });

  test('profile, password, authenticator and devices: each sensitive change needs the current password and is audited', async () => {
    const a = await signInAdmin('own@example.com');
    const other = adminClient();   // a second signed-in device for the same admin
    const s1 = other.remember(await other.post('/api/admin/auth/login', { email: 'own@example.com', password: 'AdminPassword1' }));
    const { mfa_secret } = await db.admin.one("SELECT mfa_secret FROM admin_users WHERE email='own@example.com'");
    assert.ok(s1.status === 200 && s1.body.mfa === 'off' && !mfa_secret, 'no authenticator until the admin turns it on');

    const acct = await a.get('/api/admin/account');
    assert.equal(acct.status, 200);
    assert.equal(acct.body.account.email, 'own@example.com');
    assert.equal(acct.body.account.mfa_secret, undefined, 'secrets never leave the server');

    assert.equal((await a.put('/api/admin/account', { firstName: 'Ada', lastName: 'Lovelace', email: 'own@example.com' })).status, 200);
    assert.equal((await a.put('/api/admin/account', { firstName: 'Ada', lastName: 'Lovelace', email: 'new@example.com' })).status, 400, 'email change needs the password');
    assert.equal((await a.put('/api/admin/account', { firstName: 'Ada', lastName: 'Lovelace', email: 'new@example.com', currentPassword: 'AdminPassword1' })).status, 200);
    assert.equal((await a.get('/api/admin/auth/me')).body.user.name, 'Ada Lovelace');

    assert.equal((await a.post('/api/admin/account/password', { currentPassword: 'wrong', newPassword: 'NewAdminPass22' })).status, 400);
    assert.equal((await a.post('/api/admin/account/password', { currentPassword: 'AdminPassword1', newPassword: 'NewAdminPass22' })).status, 200);
    const fresh = adminClient();
    assert.equal((await fresh.post('/api/admin/auth/login', { email: 'new@example.com', password: 'NewAdminPass22' })).status, 200, 'the new password works');
    assert.equal((await a.get('/api/admin/account')).status, 200, 'this device stays signed in');

    const start = await a.post('/api/admin/account/mfa/start', { currentPassword: 'NewAdminPass22' });
    assert.equal(start.status, 200);
    assert.equal((await a.post('/api/admin/account/mfa/confirm', { code: '000000' })).status, 400);
    assert.equal((await a.post('/api/admin/account/mfa/confirm', { code: await generate({ secret: start.body.secret }) })).status, 200);
    const after = await db.admin.one("SELECT mfa_secret, mfa_pending_secret FROM admin_users WHERE email='new@example.com'");
    assert.notEqual(after.mfa_secret, mfa_secret, 'the new authenticator replaced the old one');
    assert.equal(after.mfa_pending_secret, null);

    const actions = (await db.admin.many("SELECT action FROM audit_logs WHERE action LIKE 'admin.%' ORDER BY created_at")).map(x => x.action);
    for (const k of ['admin.account_update', 'admin.password_change', 'admin.mfa_change']) assert.ok(actions.includes(k), k);
  });
});

describe('admin location map', { skip }, () => {
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
  });

  test('latest viewing place per visitor and latest sign-in place per member, with VPN flags from the cache', async () => {
    const seeker = await signUp('caregiver');
    // Two visits by one visitor: only the latest is shown. One older row has a city but no point (placed at the city centre).
    await db.website.query(`INSERT INTO site_events (kind, path, visitor, ip, country, region, city, lat, lng, at) VALUES
      ('view','/jobs.html','visitorAAAA1','203.0.113.7','US','IL','Chicago',41.88,-87.63, now() - interval '2 hours'),
      ('view','/index.html','visitorAAAA1','203.0.113.7','US','IL','Chicago',41.88,-87.63, now() - interval '1 hour'),
      ('view','/search.html','visitorBBBB2','198.51.100.9','US','IL','Chicago',NULL,NULL, now())`);
    await db.website.query("INSERT INTO zip_codes (zip, city, state, lat, lng) VALUES ('60601','Chicago','IL',41.886,-87.618) ON CONFLICT DO NOTHING");
    await db.admin.query(`INSERT INTO ip_history (account_id, event, ip, city, region, country, lat, lng) VALUES ($1,'login','192.0.2.44','Denver','CO','US',39.74,-104.99)`, [seeker.user.id]);
    await db.admin.query("INSERT INTO ip_intel (ip, provider, is_vpn, is_proxy, is_tor, is_datacenter) VALUES ('192.0.2.44','test',true,false,false,true)");

    const viewer = await signInAdmin('viewer@example.com', { permissions: ['analytics.view'] });
    const v = (await viewer.get('/api/admin/locations?days=7')).body;
    assert.equal(v.showSignIns, false, 'sign-ins need fraud or account permissions');
    const a = v.points.find(p => p.visitor === 'visitorAAAA1');
    assert.equal(a.path, '/index.html'); assert.equal(a.views, 2); assert.equal(a.lat, 41.88);
    const b = v.points.find(p => p.visitor === 'visitorBBBB2');
    assert.equal(b.precision, 'city centre'); assert.ok(Math.abs(b.lat - 41.85) < 0.2 && Math.abs(b.lng + 87.68) < 0.3, 'placed in Chicago');

    const fraud = await signInAdmin('fraud@example.com', { permissions: ['fraud.review'] });
    const f = (await fraud.get('/api/admin/locations?days=7')).body;
    assert.equal(f.showVisitors, false);
    const s = f.points.find(p => p.kind === 'sign-in');
    assert.equal(s.place, 'Denver, CO, US'); assert.deepEqual(s.flags, ['VPN', 'Hosting']); assert.equal(s.lat, 39.74);
    assert.ok(!f.points.some(p => p.kind === 'admin-sign-in'), 'only a Super Admin sees administrators');
    // No provider in tests: the check is refused with a clear message, not faked.
    const c = await fraud.post('/api/admin/locations/check', { ips: ['192.0.2.44'] });
    assert.equal(c.status, 409);
    assert.equal((await viewer.post('/api/admin/locations/check', { ips: ['192.0.2.44'] })).status, 403);
  });
});

describe('admin: all jobs', { skip }, () => {
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
  });

  test('every posted job in one list, with filters and paging; needs job moderation or collection access', async () => {
    const employer = await signUp('employer');
    const job = await publishedJob(employer, { title: 'Weekend companion', zip: '60657' });
    const draft = (await employer.post('/api/employer/jobs', { title: 'Draft job', description: 'Not posted yet.', careCategory: 'senior-care', skills: [], certifications: [], experienceYears: 0, employmentType: 'part_time', payUnit: 'hour', schedule: {}, zip: '60657' })).body.job;

    const mod = await signInAdmin('mod@example.com', { permissions: ['jobs.moderate'] });
    const r0 = await mod.get('/api/admin/jobs/all');
    const r = r0.body;
    assert.deepEqual(r.results.map(j => j.id), [job.id], 'published jobs by default');
    const j = r.results[0];
    assert.equal(j.source_type, 'employer'); assert.equal(j.city, 'Chicago'); assert.ok(j.company);
    assert.equal(r.counts.employer, 1); assert.equal(r.counts.all, 2);
    assert.equal((await mod.get('/api/admin/jobs/all?status=all')).body.total, 2);
    assert.deepEqual((await mod.get('/api/admin/jobs/all?status=draft')).body.results.map(x => x.id), [draft.id]);
    assert.equal((await mod.get('/api/admin/jobs/all?q=companion')).body.total, 1);
    assert.equal((await mod.get('/api/admin/jobs/all?q=60657')).body.total, 1, 'search by ZIP');
    assert.equal((await mod.get('/api/admin/jobs/all?source=aggregated')).body.total, 0);
    assert.equal((await mod.get('/api/admin/jobs/all?state=IL')).body.total, 1);
    assert.equal((await mod.get('/api/admin/jobs/all?status=bad;drop')).status, 400);
    // Near a ZIP code: the job in 60657 is about 9 miles from Evanston (60201) and 1,700 from Beverly Hills (90210).
    const near = (await mod.get('/api/admin/jobs/all?zip=60201&radius=25')).body;
    assert.equal(near.total, 1); assert.equal(near.area.city, 'Evanston'); assert.equal(near.area.radius, 25);
    assert.equal((await mod.get('/api/admin/jobs/all?zip=60201&radius=5')).body.total, 0, 'outside the distance');
    assert.equal((await mod.get('/api/admin/jobs/all?zip=90210')).body.total, 0, '25 miles when no distance is given');
    assert.equal((await mod.get('/api/admin/jobs/all?zip=90210&radius=500')).body.total, 0);
    const nm = (await mod.get('/api/admin/jobs/map?zip=60201&radius=25')).body;
    assert.equal(nm.jobs, 1); assert.equal(nm.area.zip, '60201');
    assert.equal((await mod.get('/api/admin/jobs/all?zip=6020')).status, 400, 'a ZIP code has 5 digits');
    assert.equal((await mod.get('/api/admin/jobs/all?zip=99999')).status, 400, 'an unknown ZIP code is refused, not ignored');
    assert.equal((await mod.get('/api/admin/jobs/all?zip=60201&radius=900')).status, 400);

    // "Find low pay jobs": the highest listed pay under the limit, yearly pay counted as 2,080 hours, 0 = not listed.
    const low = async limit => (await mod.get(`/api/admin/jobs/all?payBelow=${limit}&sort=payLow`)).body.total;
    await db.employer.query("UPDATE jobs SET pay_unit='hour', pay_min=8, pay_max=9 WHERE id=$1", [job.id]);
    assert.equal(await low(12), 1); assert.equal(await low(8), 0);
    await db.employer.query("UPDATE jobs SET pay_min=0, pay_max=0 WHERE id=$1", [job.id]);
    assert.equal(await low(12), 0, 'a pay of 0 means no pay was given, not low pay');
    await db.employer.query("UPDATE jobs SET pay_unit='year', pay_min=NULL, pay_max=20000 WHERE id=$1", [job.id]);
    assert.equal(await low(12), 1, '$20,000 a year is about $9.62 an hour'); assert.equal(await low(9), 0);
    assert.equal((await mod.get('/api/admin/jobs/all?payBelow=abc')).status, 400);
    const cats = (await mod.get('/api/admin/job-categories')).body.results;
    assert.ok(cats.length > 0 && cats[0].slug && cats[0].name, 'Admin has its own category list (the public one is not served there)');
    assert.equal((await mod.get('/api/admin/jobs/map?payBelow=12')).body.jobs, 1, 'the map uses the same filter');

    // The map: one point per place [lat, lng, kind, jobs]; the jobs of a place, then one job's details.
    const m = (await mod.get('/api/admin/jobs/map')).body;
    assert.equal(m.places.length, 1); assert.equal(m.jobs, 1);
    const [lat, lng, kind, n] = m.places[0];
    assert.ok(lat && lng); assert.equal(kind & 2, 2, 'published'); assert.equal(n, 1);
    const row = (await mod.get('/api/admin/jobs/all')).body.results.find(x => x.id === job.id);
    assert.deepEqual([row.lat, row.lng, row.map_kind], [lat, lng, kind], 'a table row knows its map place');
    const at = (await mod.get(`/api/admin/jobs/map/at?lat=${lat}&lng=${lng}&kind=${kind}`)).body;
    assert.equal(at.total, 1); assert.equal(at.results[0].id, job.id);
    assert.equal((await mod.get(`/api/admin/jobs/map/at?lat=${lat}&lng=${lng}&kind=${kind ^ 1}`)).body.total, 0, 'only jobs of that kind');
    assert.equal((await mod.get('/api/admin/jobs/map/at?lat=x&lng=1&kind=2')).status, 400);
    assert.equal((await mod.get(`/api/admin/jobs/map/at?lat=${lat}&lng=${lng}&kind=9`)).status, 400);
    const one = (await mod.get(`/api/admin/jobs/map/${job.id}`)).body;
    assert.equal(one.city, 'Chicago'); assert.equal(one.id, job.id);
    assert.equal((await mod.get('/api/admin/jobs/map/not-an-id')).status, 404);
    // The dashboard colour map: open jobs per state and each state's share.
    const bs = (await mod.get('/api/admin/jobs/by-state')).body;
    assert.equal(bs.total, 1); assert.deepEqual(bs.states, [{ state: 'IL', n: 1, pct: 100 }]); assert.equal(bs.noState, 0);
    assert.equal((await mod.get('/api/admin/jobs/by-state?source=aggregated')).body.total, 0, 'the same filters as All jobs');
    const all = (await mod.get('/api/admin/jobs/map?status=all')).body;
    assert.equal(all.jobs, 2, 'status=all puts every job on the map');
    const collector = await signInAdmin('col@example.com', { permissions: ['collector.manage'] });
    assert.equal((await collector.get('/api/admin/jobs/all')).status, 200);
    const viewer = await signInAdmin('view@example.com', { permissions: ['analytics.view'] });
    assert.equal((await viewer.get('/api/admin/jobs/all')).status, 403);
    assert.equal((await viewer.get('/api/admin/jobs/map')).status, 403);
    assert.equal((await viewer.get('/api/admin/jobs/by-state')).status, 403);
    assert.equal((await viewer.get('/api/admin/jobs/map/at?lat=1&lng=1&kind=2')).status, 403);
  });
});

describe('job collection: requirement filters and the company registry', { skip }, () => {
  let source;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    source = (await em().one("INSERT INTO job_sources (name, kind, identifier, terms_note) VALUES ('Blue Plate','greenhouse','blueplate','test') RETURNING id")).id;
  });
  after(() => setBoardFetcher(null));

  test('search filters use only what the listing says', async () => {
    const a = await externalJob(source, 'r-1', { title: 'Dishwasher' });
    const b = await externalJob(source, 'r-2', { title: 'Journeyman Electrician', category: 'general-labor-construction', care: 'other' });
    const c = await externalJob(source, 'r-3', { title: 'Prep Cook' });
    await em().query("UPDATE jobs SET entry_level=true, experience_required='none', education_required='high_school', employment_type='contract' WHERE id=$1", [a]);
    await em().query("UPDATE jobs SET skilled_trade=true, experience_required='some', education_required='degree', pay_min=NULL, pay_max=NULL WHERE id=$1", [b]);
    const titles = async q => (await pub.get(`/api/jobs/nearby?zip=60614&radius=25&pageSize=50&special=1&payMax=any&${q}`)).body.results.map(j => j.title).sort();
    assert.deepEqual(await titles('requirement=entry'), ['Dishwasher']);
    assert.deepEqual(await titles('requirement=no-experience'), ['Dishwasher']);
    assert.deepEqual(await titles('requirement=no-degree'), ['Dishwasher'], 'a listing that does not say is not counted as "no degree"');
    assert.deepEqual(await titles('requirement=trade'), ['Journeyman Electrician']);
    assert.deepEqual(await titles('requirement=pay'), ['Dishwasher', 'Prep Cook']);
    assert.deepEqual(await titles('employmentType=contract'), ['Dishwasher']);
    const job = (await pub.get(`/api/jobs/${a}`)).body.job;
    assert.deepEqual(job.requirements, { entryLevel: true, experience: 'none', education: 'high_school', skilledTrade: false, remote: false });
    assert.equal((await pub.get(`/api/jobs/${c}`)).body.job.requirements.education, null);
  });

  test('an admin registers a company: the board is checked through its public API, then collected', async () => {
    const asked = [];
    setBoardFetcher(async url => {
      asked.push(url);
      if (url.endsWith('/boards/acmefoods')) return { data: { name: 'Acme Foods' } };
      if (url.endsWith('/boards/acmefoods/jobs')) return { data: { jobs: [{ id: 1 }, { id: 2 }] } };
      if (url.includes('/boards/nosuch')) return { notFound: true };
      if (url.includes('api.lever.co/v0/postings/flaky')) throw new Error('HTTP 503');
      throw new Error('unexpected ' + url);
    });
    const col = await signInAdmin('companies@example.com', { permissions: ['collector.manage'] });
    const r = await col.post('/api/admin/collector/companies', { companyName: 'Acme Foods', greenhouse: 'https://boards.greenhouse.io/acmefoods/jobs/123' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.company.greenhouse_board_token, 'acmefoods', 'the board token is taken from a pasted address');
    assert.equal(r.body.company.check_status, 'valid'); assert.equal(r.body.company.open_jobs, 2);
    assert.ok(asked.every(u => u.startsWith('https://boards-api.greenhouse.io/v1/boards/')));
    const src = await em().one('SELECT * FROM job_sources WHERE id=$1', [r.body.company.greenhouse_source_id]);
    assert.equal(src.kind, 'greenhouse'); assert.equal(src.identifier, 'acmefoods'); assert.equal(src.enabled, true); assert.equal(src.config.specialOnly, true);
    assert.equal((await col.post('/api/admin/collector/companies', { companyName: 'Acme again', greenhouse: 'acmefoods' })).status, 409);
    const missing = await col.post('/api/admin/collector/companies', { companyName: 'Nobody', greenhouse: 'nosuch' });
    assert.equal(missing.status, 400); assert.match(missing.body.error || missing.body.message, /no Greenhouse job board/i);
    assert.equal((await col.post('/api/admin/collector/companies', { companyName: 'Bad', greenhouse: 'bad name!' })).status, 400);
    const flaky = await col.post('/api/admin/collector/companies', { companyName: 'Flaky', lever: 'flaky' });
    assert.equal(flaky.status, 201); assert.equal(flaky.body.company.check_status, 'pending', 'a network problem leaves it for the collector to re-check');
    assert.equal(flaky.body.company.lever_source_id, null, 'nothing is collected before the board is confirmed');

    const list = (await col.get('/api/admin/collector/companies?q=acme')).body;
    assert.equal(list.total, 1); assert.equal(list.results[0].company_name, 'Acme Foods');

    // Remove: collection stops, open listings close, records stay.
    const listing = await externalJob(src.id, 'acme-1');
    const del = await col.del(`/api/admin/collector/companies/${r.body.company.id}`);
    assert.equal(del.status, 200); assert.equal(del.body.closed, 1);
    assert.equal((await em().one('SELECT enabled FROM job_sources WHERE id=$1', [src.id])).enabled, false);
    assert.equal((await em().one('SELECT status FROM jobs WHERE id=$1', [listing])).status, 'expired');
    assert.equal((await col.post(`/api/admin/collector/companies/${r.body.company.id}/activate`)).status, 200);
    assert.equal((await em().one('SELECT enabled FROM job_sources WHERE id=$1', [src.id])).enabled, true);
    const log = await db.admin.many("SELECT action FROM audit_logs WHERE action LIKE 'collector.company%' ORDER BY id");
    assert.deepEqual(log.map(x => x.action), ['collector.company_add', 'collector.company_add', 'collector.company_remove', 'collector.company_activate']);

    const overview = (await col.get('/api/admin/collector')).body;
    assert.ok(overview.kinds.includes('remoteok') && overview.kinds.includes('arbeitnow'));
    assert.ok(overview.providers.some(p => p.kind === 'greenhouse'));
    const viewer = await signInAdmin('view2@example.com', { permissions: ['analytics.view'] });
    assert.equal((await viewer.get('/api/admin/collector/companies')).status, 403);
  });
});

describe('job types at sign-up, Special jobs posted here, admin posting for an employer', { skip }, () => {
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
  });
  const base = n => ({ firstName: 'Jo', lastName: 'Kim', email: `types${n}@example.com`, phone: String(3125557000 + n), password: 'Password123', preferredContact: 'both', acceptedTerms: true, heardFrom: 'search' });

  test('job types are optional at sign-up; any choices are checked, saved and editable', async () => {
    const none = await client().post('/api/auth/register', { role: 'caregiver', ...base(1) });
    assert.equal(none.body.fields?.jobTypes, undefined);
    const empNone = await client().post('/api/auth/register', { role: 'employer', ...base(2), onboarding: { careTypes: [], jobCategories: [] } });
    assert.equal(empNone.status, 202, JSON.stringify(empNone.body)); assert.equal(empNone.body.fields?.jobTypes, undefined);
    assert.equal((await client().post('/api/auth/register', { role: 'caregiver', ...base(3), onboarding: { jobCategories: ['no-such-type'] } })).status, 400);

    const c = client();
    const ok = await register(c, { role: 'caregiver', ...base(4), onboarding: { careTypes: ['senior-care'], jobCategories: ['warehouse-distribution', 'restaurant-food-service'] } });
    assert.equal(ok.status, 201);
    const p = (await c.get('/api/caregiver/profile')).body.profile;
    assert.deepEqual(p.careCategories, ['senior-care']);
    assert.deepEqual(p.jobCategories.sort(), ['restaurant-food-service', 'warehouse-distribution']);
    assert.equal((await c.put('/api/caregiver/profile', { jobCategories: ['bogus'] })).status, 400);

    const e = client();
    await register(e, { role: 'employer', ...base(5), onboarding: { jobCategories: ['warehouse-distribution'] } });
    assert.deepEqual((await e.get('/api/employer/profile')).body.profile.jobCategories, ['warehouse-distribution']);
    assert.equal((await e.put('/api/employer/profile', { careCategories: ['child-care'], jobCategories: [] })).status, 200);
    assert.deepEqual((await e.get('/api/employer/profile')).body.profile.careCategories, ['child-care']);
  });

  test('an employer posts a Special job: it is in Special Jobs, not Care Jobs', async () => {
    const employer = await signUp('employer');
    const body = { title: 'Warehouse associate', description: 'Pick and pack orders on the day shift.', careCategory: 'other', jobCategory: 'warehouse-distribution',
      skills: [], certifications: [], experienceYears: 0, employmentType: 'full_time', payMin: 18, payMax: 20, payUnit: 'hour', schedule: {}, zip: '60657' };
    assert.equal((await employer.post('/api/employer/jobs', { ...body, jobCategory: null })).status, 400, 'a Special job needs a category');
    assert.equal((await employer.post('/api/employer/jobs', { ...body, jobCategory: 'nope' })).status, 400);
    const r = await employer.post('/api/employer/jobs', body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.job.category.slug, 'warehouse-distribution');
    await employer.post(`/api/employer/jobs/${r.body.job.id}/status`, { status: 'published' });
    const ids = async q => (await pub.get(`/api/jobs/nearby?zip=60614&radius=25&pageSize=50&${q}`)).body.results.map(j => j.id);
    assert.ok((await ids('special=1')).includes(r.body.job.id));
    assert.ok(!(await ids('care=1')).includes(r.body.job.id));
    // Edit into a Care job: the category follows the care type again.
    const edited = await employer.put(`/api/employer/jobs/${r.body.job.id}`, { ...body, careCategory: 'senior-care', jobCategory: null });
    assert.equal(edited.status, 200); assert.equal(edited.body.job.category.slug, 'healthcare-support');
  });

  test('an admin posts a job on behalf of an employer: it is theirs, live, and audited', async () => {
    const employer = await signUp('employer');
    const mod = await signInAdmin('poster@example.com', { permissions: ['jobs.moderate'] });
    const found = (await mod.get(`/api/admin/jobs/employers?q=${encodeURIComponent(employer.user.email)}`)).body.results;
    assert.equal(found.length, 1); assert.equal(found[0].id, employer.user.id);
    const job = { title: 'Line cook', description: 'Grill and prep for dinner service.', careCategory: 'other', jobCategory: 'restaurant-food-service',
      employmentType: 'part_time', payMin: 17, payMax: 19, payUnit: 'hour', zip: '60657' };
    assert.equal((await mod.post('/api/admin/jobs/post', job)).status, 400, 'an employer must be chosen');
    const r = await mod.post('/api/admin/jobs/post', { ...job, employerId: employer.user.id });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const row = await em().one('SELECT employer_id, status, category, posted_by_admin, source_type FROM jobs WHERE id=$1', [r.body.job.id]);
    assert.equal(row.employer_id, employer.user.id); assert.equal(row.status, 'published'); assert.equal(row.category, 'restaurant-food-service');
    assert.equal(row.source_type, 'employer'); assert.ok(row.posted_by_admin);
    const mine = (await employer.get('/api/employer/jobs')).body.results.map(j => j.id);
    assert.ok(mine.includes(r.body.job.id), 'the job is in the employer\'s own list, so applications reach them');
    assert.ok(await db.admin.one("SELECT 1 FROM audit_logs WHERE action='job.post_for_employer' AND target_id=$1", [r.body.job.id]));
    const care = await mod.post('/api/admin/jobs/post', { ...job, careCategory: 'child-care', jobCategory: null, title: 'Nanny', employerId: employer.user.id });
    assert.equal(care.status, 201);
    const viewer = await signInAdmin('noperm@example.com', { permissions: ['analytics.view'] });
    assert.equal((await viewer.post('/api/admin/jobs/post', { ...job, employerId: employer.user.id })).status, 403);
  });
});
