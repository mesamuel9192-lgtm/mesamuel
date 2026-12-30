// Admin → Lead Discovery: Super Admins see the overview numbers of the separate Lead Discovery app.
// Lead Discovery's answer is served from memory here; nothing is fetched over the network.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, adminClient } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { config } from '../src/config.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';

const STATS = {
  days: 30,
  totals: { profilesDiscovered: '1743', profilesChecked: '1600', usProfiles: '1281', publicEmails: '371', optedIn: '0', awaitingConfirmation: '2', unsubscribed: '0', verifiedEmails: '0', mailable: '0', suppressed: '1', bounces: '0', secretThing: 'x' },
  daily: [{ day: '2026-12-28T00:00:00.000Z', checked: '10', saved: '4', emails: '1' }, { day: '2026-12-29', checked: 1600, saved: 1281, emails: 370 }],
  apiUsage: [{ provider: 'github', endpoint: 'search', requests: '90', failures: '2', rateLimited: '0' }, { provider: 'github', endpoint: 'user', requests: '900', failures: '1', rateLimited: '0' }],
  recentFailures: [{ provider: 'github', endpoint: 'user', status: 500, message: 'person@example.com failed', at: '2026-12-29' }],
  byState: Array.from({ length: 14 }, (_, i) => ({ state: `S${i}`, count: String(100 - i) })),
  byProfession: [{ profession: 'Software developer', count: '94' }, { profession: null, count: '1052' }],
};

describe('Admin Lead Discovery overview', { skip }, () => {
  const saved = { ...config.leadDiscovery };
  const realFetch = globalThis.fetch;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','ld'),('::1/128','ld6') ON CONFLICT DO NOTHING");
  });
  after(async () => { Object.assign(config.leadDiscovery, saved); globalThis.fetch = realFetch; await closeAll(); });

  const signIn = async (email, role) => {
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'L','D',$2,$3)", [role, email, await hashPassword('AdminPassword1')]);
    const a = adminClient();
    a.remember(await a.post('/api/admin/auth/login', { email, password: 'AdminPassword1' }));
    return a;
  };

  test('Super Admin only; "not connected" until the address and key are set; only numbers come through', async () => {
    assert.equal((await adminClient().get('/api/admin/lead-discovery/stats')).status, 401, 'not signed in');
    const admin = await signIn('ld-admin@example.com', 'admin');
    assert.equal((await admin.get('/api/admin/lead-discovery/stats')).status, 403, 'an Admin cannot see it');

    const sup = await signIn('ld-super@example.com', 'super_admin');
    Object.assign(config.leadDiscovery, { url: '', apiKey: '', appUrl: '' });
    assert.deepEqual((await sup.get('/api/admin/lead-discovery/stats')).body, { appUrl: null, configured: false });
    // The 'Open Market' address: plain http(s) only, shown even before the numbers are connected.
    config.leadDiscovery.appUrl = 'https://market.skiledjob.com/';
    assert.equal((await sup.get('/api/admin/lead-discovery/stats')).body.appUrl, 'https://market.skiledjob.com');
    config.leadDiscovery.appUrl = 'javascript:alert(1)';
    assert.equal((await sup.get('/api/admin/lead-discovery/stats')).body.appUrl, null, 'no script links');
    config.leadDiscovery.appUrl = 'http://localhost:8080';
    assert.equal((await admin.get('/api/admin/lead-discovery/stats')).status, 403, 'an Admin does not get the address either');

    Object.assign(config.leadDiscovery, { url: 'http://lead.test', apiKey: 'ld_test_key' });
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      if (!String(url).startsWith('http://lead.test')) return realFetch(url, opts);
      calls.push({ url: String(url), auth: opts.headers.authorization });
      return new Response(JSON.stringify(STATS), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const r = await sup.get('/api/admin/lead-discovery/stats?days=7');
    assert.equal(r.status, 200);
    assert.equal(calls[0].url, 'http://lead.test/api/leads/stats?days=7');
    assert.equal(calls[0].auth, 'Bearer ld_test_key', 'the key is sent by the server');
    const b = r.body;
    assert.equal(b.totals.profilesDiscovered, 1743);
    assert.equal(b.totals.publicEmails, 371);
    assert.equal(b.totals.secretThing, undefined, 'unknown fields are dropped');
    assert.equal(b.failedRequests, 3);
    assert.deepEqual(b.daily[0], { day: '2026-12-28', checked: 10, saved: 4, emails: 1 });
    assert.equal(b.byState.length, 10, 'top 10 states');
    assert.deepEqual(b.byProfession[1], { label: 'Unclassified', count: 1052 });
    const text = JSON.stringify(b);
    assert.ok(!text.includes('@'), 'no email address reaches SkiledJob');
    assert.ok(!text.includes('ld_test_key'), 'the key is never sent to the browser');
    assert.equal(b.appUrl, 'http://localhost:8080');
    assert.equal(b.recentFailures, undefined);

    globalThis.fetch = async (url, opts) => (String(url).startsWith('http://lead.test') ? new Response('no', { status: 401 }) : realFetch(url, opts));
    assert.match((await sup.get('/api/admin/lead-discovery/stats')).body.error, /refused the API key/);
    globalThis.fetch = async (url, opts) => { if (String(url).startsWith('http://lead.test')) throw new Error('down'); return realFetch(url, opts); };
    assert.match((await sup.get('/api/admin/lead-discovery/stats')).body.error, /did not answer/);
  });
});
