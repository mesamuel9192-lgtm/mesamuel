// Public job pages for search engines: real open jobs by place, and nothing private on them.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.APP_URL = 'https://skiledjob.com';
const { closeAll, client, db, dbAvailable, publishedJob, resetDb, signUp } = await import('./helpers.js');
const { clearPublicJobs, MIN_JOBS } = await import('../src/services/publicJobs.js');
const skip = await dbAvailable() ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const get = (url, host = 'skiledjob.com') => client().agent.get(url).set('Host', host);
const dataOf = html => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => JSON.parse(m[1]));

describe('public job pages', { skip }, () => {
  let job, family, ghost;
  const place = async (city, state) => (await db.employer.one(
    `INSERT INTO locations (zip, city, state, lat, lng, geog, public_lat, public_lng, public_geog, precision)
     SELECT '77008',$1,$2,29.8,-95.4,g,29.8,-95.4,g,'zip' FROM (SELECT ST_SetSRID(ST_MakePoint(-95.4,29.8),4326)::geography AS g) x RETURNING id`, [city, state])).id;
  const collected = (n, loc, over = {}) => db.employer.query(
    `INSERT INTO jobs (title, description, care_category, employment_type, source_type, application_type, status, source_id, location_id, company_name, category, pay_min, pay_max, posted_at, published_at, application_url, original_job_url, external_identifier)
     SELECT $1 || ' ' || g, 'SECRET TEXT of the source', 'other', 'full_time', 'aggregated', 'external', 'published', $2, $3, 'Acme ' || (g % 3), $4, 15, 20, now(), now(), 'https://apply.example/' || g, 'https://apply.example/' || g, $1 || g
       FROM generate_series(1, $5) g`, [over.title || 'Picker', over.source, loc, over.category ?? 'warehouse-distribution', n]);
  before(async () => {
    await resetDb();
    const biz = await signUp('employer'), fam = await signUp('employer'), gho = await signUp('employer');
    await db.employer.query("UPDATE employer_profiles SET org_type='business', org_name='Corner <Cafe>' WHERE user_id=$1", [biz.user.id]);
    await db.employer.query("UPDATE employer_profiles SET org_type='business', org_name='Ghost Diner' WHERE user_id=$1", [gho.user.id]);
    job = await publishedJob(biz, { title: 'Line cook </script>', description: 'Cook lunch. Call 312-555-0147 or mail boss@cafe.example. Pay $18.50.' });
    family = await publishedJob(fam, { title: 'Companion for my father' });
    ghost = await publishedJob(gho, { title: 'Ghost waiter' });
    await db.employer.query('UPDATE users SET is_ghost=true WHERE id=$1', [gho.user.id]);
    const source = async (kind, name, config = {}) => (await db.employer.one('INSERT INTO job_sources (kind, name, identifier, config) VALUES ($1,$2,$2,$3) RETURNING id', [kind, name, JSON.stringify(config)])).id;
    const ok = await source('greenhouse', 'acme'), linkBack = await source('remoteok', 'remote'), onSource = await source('rss', 'onsource', { applyOnSource: 'true' });
    const houston = await place('Houston', 'TX');
    await collected(MIN_JOBS + 5, houston, { source: ok });
    await collected(3, houston, { source: linkBack, title: 'Linkback' });
    await collected(3, houston, { source: onSource, title: 'Onsource' });
    await collected(2, await place('Tinytown', 'TX'), { source: ok, title: 'Tiny' });
    clearPublicJobs();
  });

  test('hub, state, city and category pages: own title, description, address and heading, from real counts', async () => {
    const seen = new Set();
    for (const [url, h1] of [['/local-jobs', 'Local jobs by city and state'], ['/local-jobs/texas', 'Jobs in Texas'], ['/local-jobs/houston-tx', 'Jobs in Houston, TX'],
      ['/local-jobs/houston-tx/warehouse-distribution', 'Warehouse &amp; Distribution jobs in Houston, TX']]) {
      const res = await get(url);
      assert.equal(res.status, 200, url);
      assert.equal((res.text.match(/<h1/g) || []).length, 1);
      assert.ok(res.text.includes(`<h1>${h1}</h1>`), url);
      assert.ok(res.text.includes(`<link rel="canonical" href="https://skiledjob.com${url}">`), url);
      assert.ok(!/noindex/.test(res.text) && !res.headers['x-robots-tag'], url);
      assert.ok(!res.text.includes('seo:'), 'no template marks left');
      const title = res.text.match(/<title>(.*?)<\/title>/)[1], about = res.text.match(/name="description" content="(.*?)"/)[1];
      assert.ok(!seen.has(title) && !seen.has(about)); seen.add(title).add(about);
      assert.equal(dataOf(res.text)[0]['@type'], 'BreadcrumbList');
    }
    const city = (await get('/local-jobs/houston-tx')).text;
    assert.ok(city.includes(`${MIN_JOBS + 5} open jobs`));
    assert.match(city, /\$15 to \$20 an hour/);
  });

  test('collected jobs show facts only; sources that want a link back are left out', async () => {
    const { text } = await get('/local-jobs/houston-tx');
    for (const s of ['SECRET TEXT', 'apply.example', 'Linkback', 'Onsource', 'JobPosting', 'apply-external']) assert.ok(!text.includes(s), s);
    const ids = await db.employer.many("SELECT id FROM jobs WHERE source_type='aggregated'");
    assert.ok(!ids.some(r => text.includes(r.id)), 'no ids of collected jobs');
  });

  test('a place with too few jobs, or none, has no page', async () => {
    for (const url of ['/local-jobs/tinytown-tx', '/local-jobs/nowhere', '/local-jobs/houston-tx/nope', '/local-jobs/texas/nope', '/jobs-template', '/jobs-template.html']) {
      const res = await get(url);
      assert.equal(res.status, 404, url);
    }
    assert.match((await get('/local-jobs/nowhere')).text, /name="robots" content="noindex"/);
    assert.equal((await get('/local-jobs/Houston-TX')).headers.location, '/local-jobs/houston-tx');
  });

  test("a business's job: full page with job data, no contact details; any other title in the address moves to the right one", async () => {
    const res = await get(`/job/line-cook-script-${job.id}`);
    assert.equal(res.status, 200);
    const posting = dataOf(res.text).find(d => d['@type'] === 'JobPosting');
    assert.equal(posting.title, 'Line cook </script>');
    assert.equal(posting.hiringOrganization.name, 'Corner <Cafe>');
    assert.deepEqual([posting.baseSalary.value.minValue, posting.baseSalary.value.maxValue, posting.employmentType], [22, 26, 'PART_TIME']);
    assert.equal(posting.jobLocation.address.addressLocality, 'Chicago');
    for (const s of ['555-0147', 'boss@cafe.example', 'Corner <Cafe>']) assert.ok(!res.text.replace(/\\u003c/g, '').includes(s), s);
    assert.ok(res.text.includes('$18.50'), 'pay is not taken for a phone number');
    assert.equal((await get(`/job/other-${job.id}`)).headers.location, `/job/line-cook-script-${job.id}`);
  });

  test("a family's job, a ghost's job, sample data and a closed job have no public page and are not in the sitemap", async () => {
    await db.employer.query("UPDATE jobs SET status='paused' WHERE id=$1", [job.id]);
    for (const id of [family.id, ghost.id, job.id]) assert.equal((await get(`/job/x-${id}`)).status, 404);
    await db.employer.query("UPDATE jobs SET status='published', is_sample=true WHERE id=$1", [job.id]);
    assert.equal((await get(`/job/x-${job.id}`)).status, 404);
    await db.employer.query('UPDATE jobs SET is_sample=false WHERE id=$1', [job.id]);
    clearPublicJobs();
    const { text } = await get('/sitemap.xml');
    for (const id of [family.id, ghost.id]) assert.ok(!text.includes(id));
    assert.ok(text.includes(`/job/line-cook-script-${job.id}</loc>`));
  });

  test('every address in the sitemap opens, may be listed and names itself as the main address', async () => {
    const { text } = await get('/sitemap.xml');
    const urls = [...text.matchAll(/<loc>https:\/\/skiledjob\.com(.*?)<\/loc>/g)].map(m => m[1]);
    assert.ok(urls.includes('/local-jobs/houston-tx/warehouse-distribution'));
    for (const u of urls) {
      const res = await get(u);
      assert.equal(res.status, 200, u);
      assert.ok(!res.headers['x-robots-tag'] && !/name="robots"/.test(res.text), u);
      assert.ok(res.text.includes(`rel="canonical" href="https://skiledjob.com${u}"`), u);
    }
  });

  test('private pages answer noindex and are not blocked, so the answer is seen; www and copies are one site', async () => {
    for (const u of ['/dashboard', '/login', '/register', '/signup', '/search', '/job?id=1', '/caregiver', '/caregivers', '/verify', '/reset', '/api/health']) {
      assert.equal((await get(u)).headers['x-robots-tag'], 'noindex', u);
    }
    const robots = (await get('/robots.txt')).text;
    assert.ok(!/Disallow: \/(login|dashboard)/.test(robots) && /Disallow: \/api\//.test(robots) && /Allow: \/api\/public\//.test(robots));
    const www = await get('/about?a=1', 'www.skiledjob.com');
    assert.deepEqual([www.status, www.headers.location], [301, 'https://skiledjob.com/about?a=1']);
    assert.equal((await get('/about', 'mesamuel.vercel.app')).headers['x-robots-tag'], 'noindex');
    assert.equal((await get('/', 'com.skiledjob.com')).headers['x-robots-tag'], undefined);
  });
});
