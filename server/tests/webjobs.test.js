// Admin → Web job search: who may use it, saving the automatic areas, searching now, hiding listings, the daily run.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from 'otplib';
import { db, closeAll, dbAvailable, resetDb, adminClient } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { setExternalSource, AUTO_SEARCH_DEFAULT } from '../src/services/externalJobs.js';
import { runAutoSearch } from '../src/maintenance.js';
import { clearSettingsCache } from '../src/services/settings.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => { setExternalSource(null); return closeAll(); });

/** An admin signed in through password + authenticator code, from an approved network. */
async function signInAdmin(email, { role = 'admin', permissions = [] } = {}) {
  const password = 'AdminPassword1';
  const { id } = await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3) RETURNING id", [role, email, await hashPassword(password)]);
  for (const p of permissions) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission) VALUES ($1,$2)', [id, p]);
  const a = adminClient();
  const step1 = a.remember(await a.post('/api/admin/auth/login', { email, password }));
  assert.equal(step1.status, 200);
  assert.equal((await a.post('/api/admin/auth/mfa', { code: await generate({ secret: step1.body.secret }) })).status, 200);
  return a;
}

const job = (id, title, location = 'Chicago, IL') => ({ title, location, snippet: 'Wash dishes.', salary: '$17 per hour', type: '', link: `https://jooble.org/jdp/${id}`, company: 'Diner', updated: '2026-12-24T00:00:00' });

describe('admin web job search', { skip }, () => {
  let staff, other, calls;
  before(async () => {
    await resetDb();
    clearSettingsCache();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    calls = [];
    setExternalSource({ keys: {}, jooble: 'test-key', fetch: async (url, init) => {
      const { location } = JSON.parse(init.body);
      calls.push(location);
      return { ok: true, json: async () => ({ jobs: [job(calls.length * 10 + 1, 'Dishwasher', location), job(calls.length * 10 + 2, 'Night dishwasher', location)] }) };
    } });
    staff = await signInAdmin('web@example.com', { permissions: ['webjobs.manage'] });
    other = await signInAdmin('mod@example.com', { permissions: ['jobs.moderate'] });
  });

  test('only admins with the "webjobs.manage" permission can use it', async () => {
    assert.equal((await other.get('/api/admin/web-jobs')).status, 403);
    assert.equal((await other.post('/api/admin/web-jobs/run', {})).status, 403);
    const r = await staff.get('/api/admin/web-jobs');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.settings, AUTO_SEARCH_DEFAULT, 'the 40 big cities, switched on, until an admin changes it');
    assert.equal(r.body.configured, true);
    assert.equal(r.body.areas.length, 40);
  });

  test('saving areas checks the ZIP codes and is audited', async () => {
    const bad = await staff.put('/api/admin/web-jobs/settings', { enabled: true, zips: ['60614', '99999'] });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /99999/);
    const r = await staff.put('/api/admin/web-jobs/settings', { enabled: true, zips: ['60614', '60201', '60614'] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.settings, { enabled: true, zips: ['60614', '60201'] });
    await new Promise(ok => setTimeout(ok, 50));
    assert.equal((await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='admin.webjobs_settings'")).n, 1);
  });

  test('"search now" searches each area once, skips areas searched today unless forced', async () => {
    const r = await staff.post('/api/admin/web-jobs/run', {});
    assert.equal(r.status, 200);
    assert.equal(r.body.searched, 2);
    assert.equal(r.body.found, 4);
    assert.deepEqual(calls.sort(), ['Chicago, IL', 'Evanston, IL']);
    assert.equal((await staff.post('/api/admin/web-jobs/run', {})).body.searched, 0, 'fresh areas are not searched again');
    assert.equal(calls.length, 2);
    assert.equal((await staff.post('/api/admin/web-jobs/run', { zips: ['60614'], force: true })).body.searched, 1);
    assert.equal(calls.length, 3);
    const s = await staff.get('/api/admin/web-jobs');
    assert.equal(s.body.usage.bySource.jooble, 3);
    assert.ok(s.body.areas.every(a => a.lastSearchedAt && !a.error));
  });

  test('a hidden listing disappears from the site; a reason is required', async () => {
    const { results } = (await staff.get('/api/admin/web-jobs/listings?zip=60201')).body;
    assert.ok(results.length >= 1);
    const id = results[0].id;
    assert.equal((await staff.post(`/api/admin/web-jobs/listings/${id}/hide`, { hidden: true })).status, 400);
    assert.equal((await staff.post(`/api/admin/web-jobs/listings/${id}/hide`, { hidden: true, reason: 'Not a dish job' })).status, 200);
    assert.equal((await db.website.one('SELECT hidden FROM external_jobs WHERE id=$1', [id])).hidden, true);
    await new Promise(ok => setTimeout(ok, 50));
    assert.equal((await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='admin.webjob_hide'")).n, 1);
  });

  test('the daily run searches the saved areas when switched on, and nothing when off', async () => {
    await db.website.query("UPDATE external_job_fetches SET fetched_at = now() - interval '2 days'");
    const n = calls.length;
    assert.deepEqual(await runAutoSearch(), { skipped: 'not production' }, 'never on a developer\'s computer');
    assert.equal(calls.length, n);
    const on = await runAutoSearch({ force: true });
    assert.equal(on.searched, 2);
    assert.equal(calls.length, n + 2);
    await staff.put('/api/admin/web-jobs/settings', { enabled: false, zips: ['60614'] });
    clearSettingsCache();
    assert.deepEqual(await runAutoSearch({ force: true }), { enabled: false });
    assert.equal(calls.length, n + 2);
  });
});
