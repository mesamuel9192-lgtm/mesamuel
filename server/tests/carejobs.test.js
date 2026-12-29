// Care jobs from the CareJobs.Now XML feed: parsing, saving without duplicates, closing, pay as stated, filters,
// and the admin "Fetch Care Jobs Now" button. The feed is served from memory here; nothing is downloaded.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from 'otplib';
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { runCareFeed, mapJob, careJobType, field, careFeedStatus, FEED_URL } from '../src/services/careFeed.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';

const cdata = v => `<![CDATA[${v}]]>`;
/** One <job> element, in the feed's layout. */
function job({ ref, title, company = 'Sunrise Home Care', city = 'Chicago', state = 'IL', country = 'US', url, salary, min, max, period, jobtype = 'parttime', description = '<p>Help clients at home.</p><ul><li>Meal prep</li></ul>', category = 'Caregivers & Home Health Aides', expires }) {
  const f = (t, v) => (v == null ? '' : `<${t}>${cdata(v)}</${t}>`);
  return `<job>${f('title', title)}${f('date', 'Thu, 10 Dec 2026 06:35:52 GMT')}${f('referencenumber', ref)}${f('url', url ?? `https://carejobs.now/jobs/sunrise/${ref}?utm_source=standard&utm_medium=feed`)}${f('company', company)}${f('companyid', 'sunrise')}${f('city', city)}${f('state', state)}${f('country', country)}${f('description', description)}${f('jobtype', jobtype)}${f('category', category)}${f('salary', salary)}${f('salarymin', min)}${f('salarymax', max)}${f('salarycurrency', min ? 'USD' : null)}${f('salaryperiod', period)}${f('expirationdate', expires)}</job>\n`;
}
const feed = (jobs, { complete = true } = {}) =>
  `<?xml version="1.0" encoding="utf-8"?>\n<source>\n<publisher>${cdata('CareJobs.Now')}</publisher>\n<lastBuildDate>${cdata('Sat, 26 Dec 2026 07:51:51 GMT')}</lastBuildDate>\n${jobs.join('')}${complete ? '</source>\n' : ''}`;

/** A fetch stand-in serving the given XML in small chunks (as a network stream would). */
function serve(xml, { etag = '"v1"', status = 200 } = {}) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, headers: opts.headers });
    if (opts.headers['If-None-Match'] && opts.headers['If-None-Match'] === etag) return new Response(null, { status: 304 });
    const bytes = new TextEncoder().encode(xml);
    const body = new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += 700) c.enqueue(bytes.slice(i, i + 700)); c.close(); } });
    return new Response(body, { status, headers: { ETag: etag, 'Content-Type': 'application/xml' } });
  };
  fn.calls = calls;
  return fn;
}

const BASE = [
  job({ ref: 'cg-1', title: 'Overnight Caregiver - Lincoln Park', salary: '$19/hr', min: '19', max: '19', period: 'hour' }),
  job({ ref: 'hha-1', title: 'Home Health Aide (HHA) Evanston', city: 'Evanston', salary: '$14–$16/hr', min: '14', max: '16', period: 'hour', jobtype: 'fulltime' }),
  job({ ref: 'cna-1', title: 'Certified Nursing Assistant - Nights', company: 'Lakeview Rehab', salary: '$900/week', min: '900', max: '900', period: 'week', category: 'Nursing Assistants & Patient Care Techs', jobtype: null }),
  job({ ref: 'dsp-1', title: 'Direct Support Professional (DSP)', city: 'Beverly Hills', state: 'CA' }),
  job({ ref: 'comp-1', title: 'Senior Companion', jobtype: 'per diem' }),
  job({ ref: 'rn-1', title: 'Registered Nurse - Home Health', category: 'Registered Nurses & LPNs' }),     // not a care job type
  job({ ref: 'mgr-1', title: 'Caregiver Scheduling Coordinator' }),                                       // office work
  job({ ref: 'ca-1', title: 'Caregiver', country: 'CA', city: 'Toronto', state: 'ON' }),                 // not in the US
  job({ ref: 'nocomp-1', title: 'Caregiver', company: null }),                                           // no employer: never invented
  job({ ref: 'noplace-1', title: 'Caregiver', city: 'Nowhereville' }),                                   // unknown city: never placed
  job({ ref: 'badlink-1', title: 'Caregiver', url: 'https://example.com/jobs/1' }),                      // link not from the feed
];

async function addSource() {
  await db.employer.query(
    `INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, interval_hours)
     VALUES ('CareJobs.Now', 'xml_feed', $1, '{"url": "https://carejobs.now", "feed": "carejobs", "careOnly": true}', 'test', true, 24)
     ON CONFLICT (kind, identifier) DO NOTHING`, [FEED_URL]);
}
const jobs = () => db.employer.many(
  `SELECT j.external_identifier AS ref, j.title, j.status, j.care_job_type, j.company_name, j.application_url, j.original_job_url, j.pay_min, j.pay_max,
          j.pay_unit, j.salary_text, j.salary_period, j.salary_min, j.employment_type, j.category, j.verification_status, j.description, l.city, l.state, l.zip
     FROM jobs j JOIN locations l ON l.id = j.location_id WHERE j.source_type = 'aggregated' ORDER BY j.external_identifier`);

describe('care jobs feed (CareJobs.Now)', { skip }, () => {
  before(async () => { await resetDb(); await addSource(); });
  after(closeAll);

  test('titles map to the eight care job types; managers, nurses and other work do not', () => {
    const cases = {
      'Overnight Caregiver': 'caregiver', 'Home Health Aide Dayton 45432': 'home-health-aide', 'HHA / CNA': 'home-health-aide',
      'Certified Nursing Assistant, Per Diem': 'cna', 'CNA - Nights': 'cna', 'Nursing Assistant - Cardiac Unit': 'nursing-assistant',
      'Personal Care Assistant (PCA)- Bilingual Spanish': 'personal-care-assistant', 'Direct Support Professional - New Windsor, NY': 'direct-support-professional',
      'DSP Hiring Event - Staten Island': 'direct-support-professional', 'Housekeeper - Assisted Living': 'housekeeper', 'Companion Caregiver': 'companion-caregiver',
      'Registered Nurse - Home Health': null, 'CNA Instructor': null, 'Home Care Recruiter': null, 'Physical Therapist': null, 'Medical Assistant': null,
    };
    for (const [t, want] of Object.entries(cases)) assert.equal(careJobType(t), want, t);
  });

  test('fields are read from CDATA or plain text with entities', () => {
    assert.equal(field('<title><![CDATA[A & B <i>x</i>]]></title>', 'title'), 'A & B <i>x</i>');
    assert.equal(field('<title>Tom &amp; Jerry&#39;s</title>', 'title'), "Tom & Jerry's");
    assert.equal(field('<title></title>', 'title'), null);
    assert.equal(field('<city>x</city>', 'title'), null);
  });

  test('only what the listing says: weekly pay keeps its text and stays out of the hourly pay figures', () => {
    const v = mapJob(BASE[2].slice(5, -7));
    assert.equal(v.salary_text, '$900/week');
    assert.equal(v.salary_period, 'week');
    assert.equal(v.pay_min, null, 'weekly pay is never converted to hourly');
    assert.equal(v.employment_type, 'not_stated', 'no job type in the listing: not guessed');
    assert.match(v.description, /Help clients at home\.\n+• Meal prep/);
    assert.equal(mapJob(BASE[8].slice(5, -7)).skip, 'no_company');
  });

  test('a fetch saves care jobs once, with the exact links, places and stated pay; nothing else is imported', async () => {
    const r = await runCareFeed({ trigger: 'manual', fetchImpl: serve(feed(BASE)) });
    assert.equal(r.status, 'success', JSON.stringify(r));
    assert.equal(r.fetched, BASE.length);
    assert.equal(r.created, 5);
    assert.equal(r.skipped, 3, 'no company, unknown city, foreign link');
    const rows = await jobs();
    assert.deepEqual(rows.map(x => x.ref), ['cg-1', 'cna-1', 'comp-1', 'dsp-1', 'hha-1']);
    const cg = rows.find(x => x.ref === 'cg-1');
    assert.equal(cg.application_url, 'https://carejobs.now/jobs/sunrise/cg-1?utm_source=standard&utm_medium=feed', 'the feed link, unchanged');
    assert.equal(cg.original_job_url, cg.application_url);
    assert.equal(cg.care_job_type, 'caregiver');
    assert.equal(cg.category, null, 'care jobs stay out of the Special Jobs categories');
    assert.deepEqual([Number(cg.pay_min), Number(cg.pay_max), cg.pay_unit, cg.salary_text], [19, 19, 'hour', '$19/hr']);
    assert.equal(cg.status, 'published');
    assert.deepEqual([cg.city, cg.state], ['Chicago', 'IL']);
    assert.equal(rows.find(x => x.ref === 'dsp-1').zip, '90210');
    assert.equal(rows.find(x => x.ref === 'comp-1').employment_type, 'occasional');
    const run = await db.employer.one("SELECT status, trigger, created FROM collection_runs ORDER BY id DESC LIMIT 1");
    assert.deepEqual(run, { status: 'success', trigger: 'manual', created: 5 });
  });

  test('a second fetch of the same file creates no duplicates; a changed listing is updated; an unchanged file is not downloaded', async () => {
    const same = await runCareFeed({ fetchImpl: serve(feed(BASE), { etag: '"v2"' }) });
    assert.deepEqual([same.created, same.updated, same.unchanged], [0, 0, 5]);
    const changed = BASE.map(x => x.replace('$19/hr', '$20/hr').replace('<salarymin><![CDATA[19]]>', '<salarymin><![CDATA[20]]>'));
    const upd = await runCareFeed({ fetchImpl: serve(feed(changed), { etag: '"v3"' }) });
    assert.deepEqual([upd.created, upd.updated], [0, 1]);
    assert.equal((await jobs()).find(x => x.ref === 'cg-1').salary_text, '$20/hr');
    assert.equal((await db.employer.one("SELECT count(*)::int AS n FROM jobs WHERE source_type='aggregated'")).n, 5);
    const f = serve(feed(changed), { etag: '"v3"' });
    const nm = await runCareFeed({ fetchImpl: f });
    assert.equal(f.calls[0].headers['If-None-Match'], '"v3"');
    assert.equal(nm.notModified, true);
    assert.equal(nm.ok, true);
  });

  test('a file that stops short closes nothing; a complete file closes listings that left it, and brings back ones that return', async () => {
    const short = await runCareFeed({ fetchImpl: serve(feed(BASE.slice(0, 2), { complete: false }), { etag: '"v4"' }), force: true });
    assert.equal(short.status, 'partial');
    assert.equal(short.closed, 0);
    assert.equal((await jobs()).filter(x => x.status === 'published').length, 5);

    const without = BASE.filter(x => !x.includes('comp-1'));
    const r = await runCareFeed({ fetchImpl: serve(feed(without), { etag: '"v5"' }) });
    assert.equal(r.closed, 1);
    const comp = (await jobs()).find(x => x.ref === 'comp-1');
    assert.deepEqual([comp.status, comp.verification_status], ['expired', 'unavailable']);

    const back = await runCareFeed({ fetchImpl: serve(feed(BASE), { etag: '"v6"' }) });
    assert.equal(back.closed, 0);
    assert.equal((await jobs()).find(x => x.ref === 'comp-1').status, 'published', 'listed again: open again');
  });

  test('a listing past the expiry date in the feed is closed', async () => {
    const list = [...BASE, job({ ref: 'old-1', title: 'Caregiver - Weekends', expires: 'Mon, 01 Jun 2026 00:00:00 GMT' })];
    const r = await runCareFeed({ fetchImpl: serve(feed(list), { etag: '"v7"' }) });
    assert.equal(r.closed, 1);
    assert.equal((await jobs()).find(x => x.ref === 'old-1').verification_status, 'expired');
  });

  test('Care Jobs on the site: feed jobs with their type, stated pay and source; filters by care job type, state and city', async () => {
    const c = await signUp('employer');
    const care = await c.get('/api/jobs/nearby?care=1&zip=60614&radius=25');
    assert.equal(care.status, 200);
    const titles = care.body.results.map(j => j.title);
    assert.ok(titles.includes('Overnight Caregiver - Lincoln Park'));
    const cg = care.body.results.find(j => j.title.startsWith('Overnight'));
    assert.deepEqual(cg.careJobType, { slug: 'caregiver', name: 'Caregiver' });
    assert.equal(cg.pay.text, '$19/hr');
    assert.equal(cg.pay.source, 'CareJobs.Now');
    assert.equal(cg.pay.sourceUrl, 'https://carejobs.now');
    assert.equal(cg.sourceType, 'aggregated');
    const cna = care.body.results.find(j => j.title.startsWith('Certified'));
    assert.equal(cna.employmentType, null, 'not stated in the listing');
    assert.equal(cna.pay.text, '$900/week');

    const special = await c.get('/api/jobs/nearby?special=1&zip=60614&radius=25');
    assert.ok(!special.body.results.some(j => j.careJobType), 'care feed jobs are not Special Jobs');

    const onlyCna = await c.get('/api/jobs/nearby?care=1&zip=60614&radius=25&careJobType=cna');
    assert.deepEqual(onlyCna.body.results.map(j => j.careJobType.slug), ['cna']);

    const ca = await c.get('/api/jobs/nearby?care=1&state=CA');
    assert.equal(ca.status, 200, JSON.stringify(ca.body));
    assert.deepEqual(ca.body.results.map(j => j.title), ['Direct Support Professional (DSP)'], 'a state needs no ZIP and has no distance limit');
    const evanston = await c.get('/api/jobs/nearby?care=1&state=IL&city=evanston');
    assert.deepEqual(evanston.body.results.map(j => j.location.city), ['Evanston']);
    assert.equal((await c.get('/api/jobs/nearby?care=1&state=IL&city=Atlantis')).status, 400);
    const map = await c.get('/api/jobs/map?care=1&state=IL');
    assert.ok(map.body.points.length >= 3);

    const detail = await c.get(`/api/jobs/${cg.id}`);
    assert.equal(detail.body.job.external.followOriginal, true, 'a followed link back to the listing, as the feed asks');
    const go = await c.agent.get(`/api/jobs/${cg.id}/apply-external`).redirects(0);
    assert.equal(go.status, 302);
    assert.equal(go.headers.location, 'https://carejobs.now/jobs/sunrise/cg-1?utm_source=standard&utm_medium=feed');

    assert.equal((await c.get('/api/geo/states')).body.results.length, 52);
    assert.deepEqual((await c.get('/api/geo/cities?state=IL&q=ev')).body.results, ['Evanston']);
    assert.equal((await c.get('/api/care-job-types')).body.results.length, 8);
  });

  test('a job seeker applies to a feed job on CareJobs.Now, not here, and can report it with a message', async () => {
    const seeker = await signUp('caregiver');
    const job = (await seeker.get('/api/jobs/nearby?care=1&zip=60614&radius=25&careJobType=cna')).body.results[0];
    assert.equal(job.applicationType, 'external');
    const applied = await seeker.post(`/api/jobs/${job.id}/apply`, { coverNote: 'I am interested' });
    assert.equal(applied.status, 400, 'our own application form is not used for listings from other sites');
    assert.equal((await seeker.post('/api/reports', { targetType: 'job', targetId: job.id, reason: 'scam' })).status, 400, 'a message is required');
    const rep = await seeker.post('/api/reports', { targetType: 'job', targetId: job.id, reason: 'scam', details: 'The listing asks for a fee to apply.' });
    assert.equal(rep.status, 201, JSON.stringify(rep.body));
    const saved = await db.admin.one("SELECT reported_account_id, details FROM reports WHERE target_type='job' AND target_id=$1", [job.id]);
    assert.equal(saved.reported_account_id, null);
    assert.equal(saved.details, 'The listing asks for a fee to apply.');
    assert.equal((await seeker.post('/api/reports', { targetType: 'job', targetId: 'not-a-job', reason: 'scam', details: 'Something is wrong here.' })).status, 404);

    // The admin bell counts new reports only: once marked Reviewing, the report stops ringing it.
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','rp'),('::1/128','rp6') ON CONFLICT DO NOTHING");
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('super_admin','R','P','rp-super@example.com',$1)", [await hashPassword('AdminPassword1')]);
    const a = adminClient();
    const s1 = a.remember(await a.post('/api/admin/auth/login', { email: 'rp-super@example.com', password: 'AdminPassword1' }));
    assert.equal(s1.body.mfa, 'off', 'two-step verification is off until the admin turns it on');
    assert.equal((await a.get('/api/admin/analytics')).body.totals.open_reports, 1);
    const open = await a.get('/api/admin/reports?status=open');
    assert.equal(open.body.results.length, 1);
    assert.equal(open.body.results[0].details, 'The listing asks for a fee to apply.');
    assert.equal((await a.post(`/api/admin/reports/${open.body.results[0].id}`, { status: 'reviewing' })).status, 200);
    assert.equal((await a.get('/api/admin/analytics')).body.totals.open_reports, 0);
    assert.equal((await a.get('/api/admin/reports?status=open')).body.results.length, 0);
    assert.equal((await a.get('/api/admin/reports?status=reviewing')).body.results.length, 1);
  });

  test('"Start collection now": Super Admin only, and not offered while no GitHub token is set', async () => {
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','cr'),('::1/128','cr6') ON CONFLICT DO NOTHING");
    const signIn = async (email, role, permissions) => {
      const { id } = await db.admin.one('INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,\'C\',\'R\',$2,$3) RETURNING id', [role, email, await hashPassword('AdminPassword1')]);
      for (const p of permissions) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission) VALUES ($1,$2)', [id, p]);
      const a = adminClient();
      const s1 = a.remember(await a.post('/api/admin/auth/login', { email, password: 'AdminPassword1' }));
      assert.equal(s1.body.mfa, 'off', 'two-step verification is off until the admin turns it on');
      return a;
    };
    assert.equal((await adminClient().post('/api/admin/collector/start-run', {})).status, 401, 'not signed in');
    const admin = await signIn('cr-admin@example.com', 'admin', ['collector.manage']);
    assert.equal((await admin.post('/api/admin/collector/start-run', {})).status, 403, 'an Admin cannot start runs');
    const sup = await signIn('cr-super@example.com', 'super_admin', []);
    const ov = await sup.get('/api/admin/collector');
    assert.equal(ov.status, 200);
    assert.equal(ov.body.canStartRun, false, 'no token in tests: the button is not shown');
    assert.equal((await sup.get('/api/admin/collector/run-status')).body.configured, false);
    assert.equal((await sup.post('/api/admin/collector/start-run', {})).status, 400, 'not set up: refused, nothing started');
    const audit = await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='collector.run_start'");
    assert.equal(audit.n, 0);
  });

  test('"Fetch Care Jobs Now": admins with job collection access only; it shows the last successful fetch and counts', async () => {
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','cj'),('::1/128','cj6') ON CONFLICT DO NOTHING");
    const signIn = async (email, permissions) => {
      const { id } = await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('admin','C','J',$1,$2) RETURNING id", [email, await hashPassword('AdminPassword1')]);
      for (const p of permissions) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission) VALUES ($1,$2)', [id, p]);
      const a = adminClient();
      const s1 = a.remember(await a.post('/api/admin/auth/login', { email, password: 'AdminPassword1' }));
      assert.equal(s1.body.mfa, 'off', 'two-step verification is off until the admin turns it on');
      return a;
    };
    assert.equal((await adminClient().post('/api/admin/collector/carejobs/fetch', {})).status, 401, 'not signed in');
    const other = await signIn('cj-other@example.com', ['users.manage']);
    assert.equal((await other.post('/api/admin/collector/carejobs/fetch', {})).status, 403, 'no job collection permission');
    assert.equal((await client().post('/api/admin/collector/carejobs/fetch', {})).status, 404, 'not on the public site');

    const a = await signIn('cj-admin@example.com', ['collector.manage']);
    const st = await a.get('/api/admin/collector/carejobs');
    assert.equal(st.status, 200);
    assert.ok(st.body.lastSuccessAt);
    assert.equal(st.body.openJobs, 5);
    assert.equal(st.body.byType.find(t => t.slug === 'caregiver').count, 1);
    assert.equal(st.body.lastSuccessfulRun.status, 'success');

    // A run already going: the button says so instead of starting another.
    await db.employer.query("INSERT INTO collection_runs (source_id, kind, trigger, status) SELECT id, 'collect', 'manual', 'running' FROM job_sources WHERE kind='xml_feed'");
    assert.equal((await a.post('/api/admin/collector/carejobs/fetch', {})).status, 409);
    const busy = await runCareFeed({ fetchImpl: serve(feed(BASE)) });
    assert.equal(busy.status, 'busy');
    await db.employer.query("DELETE FROM collection_runs WHERE status='running'");
    const audit = await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='collector.carejobs_fetch'");
    assert.equal(audit.n, 0, 'nothing started, nothing logged');
    const s = await careFeedStatus();
    assert.equal(s.running, false);
    // Approve or reject many listings at once.
    const held = (await db.employer.many("UPDATE jobs SET status='pending_approval' WHERE external_identifier IN ('cg-1','hha-1') RETURNING id")).map(r => r.id);
    const pub = (await db.employer.one("SELECT id FROM jobs WHERE external_identifier='dsp-1'")).id;
    const many = await a.post('/api/admin/collector/jobs/moderate-many', { ids: [...held, pub], action: 'approve' });
    assert.equal(many.status, 200, JSON.stringify(many.body));
    assert.deepEqual([many.body.changed, many.body.skipped], [2, 1], 'only listings waiting for approval are approved');
    assert.equal((await db.employer.one("SELECT count(*)::int AS n FROM jobs WHERE id = ANY($1) AND status='published'", [held])).n, 2);
    assert.equal((await a.post('/api/admin/collector/jobs/moderate-many', { ids: held, action: 'reject' })).status, 400, 'a reason is needed');
    const rej = await a.post('/api/admin/collector/jobs/moderate-many', { ids: held, action: 'reject', note: 'Not a real opening' });
    assert.equal(rej.body.changed, 2);
    assert.equal((await db.employer.one("SELECT count(*)::int AS n FROM job_status_history WHERE job_id = ANY($1)", [held])).n >= 4, true);
    assert.equal((await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action LIKE 'collector.listing_%_bulk'")).n, 2);
    assert.equal((await other.post('/api/admin/collector/jobs/moderate-many', { ids: held, action: 'approve' })).status, 403);

    // "Select all that match": every listing in the view, on every page, found again by the server.
    await db.employer.query("UPDATE jobs SET status='pending_approval' WHERE id = ANY($1)", [held]);
    assert.equal((await a.post('/api/admin/collector/jobs/moderate-many', { action: 'approve' })).status, 400, 'ids or match is needed');
    const heldNow = (await a.get('/api/admin/collector/jobs?filter=held')).body.total;
    const every = await a.post('/api/admin/collector/jobs/moderate-many', { match: { filter: 'held' }, action: 'approve' });
    assert.equal(every.status, 200, JSON.stringify(every.body));
    assert.equal(every.body.changed + every.body.skipped, heldNow, 'every held listing was tried');
    assert.equal((await db.employer.one("SELECT count(*)::int AS n FROM jobs WHERE id = ANY($1) AND status='published'", [held])).n, 2);
    assert.ok(await db.admin.one("SELECT 1 FROM audit_logs WHERE action='collector.listing_approve_bulk' AND meta ? 'allMatching'"));
    assert.equal((await db.admin.query("DELETE FROM audit_logs WHERE action='collector.listing_approve_bulk' AND meta ? 'allMatching'")).rowCount, 1);

    // A listing whose city had no ZIP: saved without a location; it goes live (and on the map) only with a ZIP.
    const zipOf = (await db.employer.one("SELECT l.zip FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.external_identifier='dsp-1'")).zip;
    const np = (await db.employer.one("UPDATE jobs SET status='pending_approval', location_id=NULL, listed_city='Flatiron', listed_state='NY' WHERE external_identifier='cg-1' RETURNING id")).id;
    const listed = await a.get('/api/admin/collector/jobs?filter=held');
    const row = listed.body.results.find(x => x.id === np);
    assert.equal(row.needs_place, true);
    assert.deepEqual([row.listed_city, row.listed_state], ['Flatiron', 'NY']);
    assert.equal((await a.post('/api/admin/collector/jobs/moderate-many', { ids: [np], action: 'approve' })).body.skipped, 1, 'bulk approve skips it');
    const noZip = await a.post(`/api/admin/collector/jobs/${np}/moderate`, { action: 'approve' });
    assert.equal(noZip.status, 400);
    assert.match(JSON.stringify(noZip.body), /Flatiron, NY/);
    assert.equal((await a.post(`/api/admin/collector/jobs/${np}/moderate`, { action: 'approve', zip: '00000' })).status, 400, 'an unknown ZIP is refused');
    assert.equal((await a.get('/api/admin/collector/zip-suggest?city=Flatiron&state=NY')).status, 200);
    const placed = await a.post(`/api/admin/collector/jobs/${np}/moderate`, { action: 'approve', zip: zipOf });
    assert.equal(placed.status, 200, JSON.stringify(placed.body));
    const after = await db.employer.one('SELECT j.status, l.zip, l.public_lat FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.id=$1', [np]);
    assert.equal(after.status, 'published');
    assert.equal(after.zip, zipOf);
    assert.ok(after.public_lat != null, 'it has a point on the map');

    // A town with two common ZIPs: the listing is placed at both, and a search near either finds it (once).
    const zip2 = ['60657', '60610'].find(z => z !== zipOf);
    const two = (await db.employer.one("UPDATE jobs SET status='pending_approval', location_id=NULL, listed_city='Wall', listed_state='NJ' WHERE external_identifier='comp-1' RETURNING id")).id;
    assert.equal((await a.post(`/api/admin/collector/jobs/${two}/moderate`, { action: 'approve', zip: zipOf, alsoZips: ['00000'] })).status, 400, 'an unknown extra ZIP is refused');
    assert.equal((await db.employer.one('SELECT status FROM jobs WHERE id=$1', [two])).status, 'pending_approval', 'nothing changed');
    const both = await a.post(`/api/admin/collector/jobs/${two}/moderate`, { action: 'approve', zip: zipOf, alsoZips: [zip2] });
    assert.equal(both.status, 200, JSON.stringify(both.body));
    const extra = await db.employer.one('SELECT l.zip, l.lat, l.lng FROM job_places p JOIN locations l ON l.id=p.location_id WHERE p.job_id=$1', [two]);
    assert.equal(extra.zip, zip2);
    const { searchJobs } = await import('../src/services/jobs.js');
    const near = await searchJobs({}, { origin: { lat: extra.lat, lng: extra.lng }, radius: 5, limit: 1000 });
    assert.deepEqual(near.filter(x => x.id === two).map(x => x.zip), [zip2], 'found once, at the ZIP near the searcher');
    assert.ok(await db.admin.one("SELECT 1 FROM audit_logs WHERE action='collector.listing_approve' AND meta->'alsoZips' ? $1", [zip2]));

    // Approving many: a listing without a ZIP is placed at its city's common ZIP when one is found.
    const town = await db.employer.one("SELECT l.city, l.state FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.external_identifier='dsp-1'");
    const np2 = (await db.employer.one("UPDATE jobs SET status='pending_approval', location_id=NULL, listed_city=$1, listed_state=$2 WHERE external_identifier='hha-1' RETURNING id", [`${town.city} Township`, town.state])).id;
    const shown = (await a.get('/api/admin/collector/jobs?filter=noplace')).body.results;
    assert.deepEqual(shown.map(x => x.id), [np2], 'the No ZIP yet filter');
    assert.ok(shown[0].default_zip?.zip, 'a default ZIP is offered');
    const sug = await a.get(`/api/admin/collector/zip-suggest?city=${encodeURIComponent(town.city + ' Township')}&state=${town.state}`);
    assert.equal(sug.body.results[0].zip, shown[0].default_zip.zip, 'the default comes first');
    assert.equal(sug.body.results[0].default, true);
    const all = await a.post('/api/admin/collector/jobs/moderate-many', { ids: [np2], action: 'approve' });
    assert.deepEqual([all.body.changed, all.body.placed, all.body.skipped], [1, 1, 0], JSON.stringify(all.body));
    const after2 = await db.employer.one('SELECT j.status, l.zip FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.id=$1', [np2]);
    assert.deepEqual([after2.status, after2.zip], ['published', shown[0].default_zip.zip]);
    await db.admin.query("DELETE FROM vpn_networks WHERE label IN ('cj','cj6')");
  });
});
