// Human check (Cloudflare Turnstile): off until a Super Admin switches it on; then sign-up, log in (members and Admin)
// and forgot password need a token Cloudflare confirms. Cloudflare's siteverify is simulated here.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { forgetHumanCheck, SITEVERIFY } from '../src/services/humanCheck.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';

const SECRET = '0x4AAAAAAAgoodsecretkey', SITE = '0x4AAAAAAAsitekey12345';
const realFetch = globalThis.fetch;
const used = new Set();
globalThis.fetch = async (url, opts = {}) => {
  if (String(url) !== SITEVERIFY) return realFetch(url, opts);
  const b = new URLSearchParams(opts.body);
  const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (b.get('secret') !== SECRET) return json({ success: false, 'error-codes': ['invalid-input-secret'] });
  const t = b.get('response');
  if (!t.startsWith('good-') || used.has(t)) return json({ success: false, 'error-codes': [used.has(t) ? 'timeout-or-duplicate' : 'invalid-input-response'] });
  used.add(t);
  return json({ success: true });
};
after(() => { globalThis.fetch = realFetch; return closeAll(); });

let n = 0;
const token = () => `good-${++n}`;

describe('human check (Cloudflare Turnstile)', { skip }, () => {
  let boss, member;
  const adminPw = 'AdminPassword1';
  before(async () => {
    await resetDb();
    forgetHumanCheck();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('super_admin','Ada','Admin','boss@example.com',$1)", [await hashPassword(adminPw)]);
    boss = adminClient();
    assert.equal(boss.remember(await boss.post('/api/admin/auth/login', { email: 'boss@example.com', password: adminPw })).status, 200);
    member = await signUp('caregiver', { email: 'human@example.com' });
  });

  test('off by default: pages are told not to show it, and forms work without a token', async () => {
    assert.deepEqual((await client().get('/api/auth/human-check')).body, { enabled: false });
    const c = client();
    assert.equal((await c.post('/api/auth/login', { email: 'human@example.com', password: 'Password123' })).status, 200);
  });

  test('a Super Admin switches it on; the secret is checked with Cloudflare and never shown', async () => {
    assert.equal((await boss.put('/api/admin/human-check', { enabled: true, siteKey: SITE })).status, 400, 'no secret yet');
    assert.equal((await boss.put('/api/admin/human-check', { enabled: true, siteKey: SITE, secretKey: '0x4AAAAAAAwrongsecret' })).status, 400, 'Cloudflare refuses it');
    const r = await boss.put('/api/admin/human-check', { enabled: true, siteKey: SITE, secretKey: SECRET });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(!JSON.stringify((await boss.get('/api/admin/human-check')).body).includes(SECRET));
    assert.deepEqual((await client().get('/api/auth/human-check')).body, { enabled: true, siteKey: SITE });
  });

  test('on: log in, sign-up and forgot password need a valid, unused token', async () => {
    const login = body => client().post('/api/auth/login', { email: 'human@example.com', password: 'Password123', ...body });
    const none = await login({});
    assert.equal(none.status, 400);
    assert.ok(none.body.fields?.humanCheck);
    assert.equal((await login({ humanToken: 'bad-token' })).status, 400);
    const t = token();
    assert.equal((await login({ humanToken: t })).status, 200);
    assert.equal((await login({ humanToken: t })).status, 400, 'a token works once');

    assert.equal((await client().post('/api/auth/password/forgot', { email: 'human@example.com' })).status, 400);
    assert.equal((await client().post('/api/auth/password/forgot', { email: 'human@example.com', humanToken: token() })).status, 200);

    const reg = { role: 'employer', firstName: 'Hu', lastName: 'Man', email: 'newhuman@example.com', phone: '3125556611', password: 'Password123',
      preferredContact: 'email', acceptedTerms: true, heardFrom: 'search', onboarding: { zip: '60614', careTypes: ['senior-care'] } };
    assert.equal((await client().post('/api/auth/register', reg)).status, 400);
    assert.equal((await client().post('/api/auth/register', { ...reg, humanToken: token() })).status, 202);
  });

  test('on: the Admin login needs it too', async () => {
    const a = adminClient();
    assert.deepEqual((await a.get('/api/admin/auth/human-check')).body, { enabled: true, siteKey: SITE });
    assert.equal((await a.post('/api/admin/auth/login', { email: 'boss@example.com', password: adminPw })).status, 400);
    assert.equal((await a.post('/api/admin/auth/login', { email: 'boss@example.com', password: adminPw, humanToken: token() })).status, 200);
  });

  test('switched off again: no token needed', async () => {
    assert.equal((await boss.put('/api/admin/human-check', { enabled: false, siteKey: SITE })).status, 200);
    assert.equal((await client().post('/api/auth/login', { email: 'human@example.com', password: 'Password123' })).status, 200);
    void member;
  });
});
