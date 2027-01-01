// "Check every visitor" (site-wide Cloudflare Turnstile): off by default; when a Super Admin switches it on, pages need
// a pass that the server gives after Cloudflare confirms a token. The API, styles and scripts are never blocked.
// Cloudflare's siteverify is simulated here.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, adminClient } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { forgetHumanCheck, SITEVERIFY } from '../src/services/humanCheck.js';
import { PASS_COOKIE } from '../src/services/siteGate.js';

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
  if (!t.startsWith('good-') || used.has(t)) return json({ success: false, 'error-codes': ['invalid-input-response'] });
  used.add(t);
  return json({ success: true });
};
after(() => { globalThis.fetch = realFetch; return closeAll(); });

let n = 0;
const token = () => `good-gate-${++n}`;
const page = (c, url = '/') => c.agent.get(url).set('Accept', 'text/html');

describe('check every visitor (site-wide human check)', { skip }, () => {
  let boss;
  before(async () => {
    await resetDb();
    forgetHumanCheck();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('super_admin','Ada','Admin','boss@example.com',$1)", [await hashPassword('AdminPassword1')]);
    boss = adminClient();
    assert.equal(boss.remember(await boss.post('/api/admin/auth/login', { email: 'boss@example.com', password: 'AdminPassword1' })).status, 200);
  });

  test('off by default: pages open without any check', async () => {
    const r = await page(client());
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes('Checking that you are human'));
  });

  test('it needs the human check on, and only a Super Admin setting switches it on', async () => {
    const r = await boss.put('/api/admin/human-check', { enabled: false, gateSite: true, siteKey: SITE, secretKey: SECRET });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    const on = await boss.put('/api/admin/human-check', { enabled: true, gateSite: true, siteKey: SITE, secretKey: SECRET });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.gateSite, true);
    forgetHumanCheck();
  });

  test('on: a page without a pass shows the check page, never cached; files and the API still work', async () => {
    const c = client();
    for (const url of ['/', '/search?type=jobs', '/about', '/no-such-page']) {
      const r = await page(c, url);
      assert.equal(r.status, 403, url);
      assert.match(r.text, /Checking that you are human/);
      assert.match(r.text, new RegExp(`data-sitekey="${SITE}"`));
      assert.equal(r.headers['cache-control'], 'no-store');
    }
    assert.equal((await c.agent.get('/styles.css')).status, 200);
    assert.equal((await c.agent.get('/js/human-gate.js')).status, 200);
    assert.equal((await c.get('/api/auth/human-check')).status, 200);
    assert.equal((await c.agent.get('/robots.txt')).status, 200);
  });

  test('a failed or missing token gets no pass', async () => {
    const c = client();
    assert.equal((await c.post('/api/human-pass', {})).status, 400);
    assert.equal((await c.post('/api/human-pass', { token: 'bad-token' })).status, 400);
    assert.equal((await page(c)).status, 403);
    const cross = await c.agent.post('/api/human-pass').set('Origin', 'https://evil.example').send({ token: token() });
    assert.equal(cross.status, 403, 'another site cannot get a pass for the visitor');
  });

  test('a confirmed token gives this browser a pass: pages open and are kept out of the shared cache', async () => {
    const c = client();
    const r = await c.post('/api/human-pass', { token: token() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const cookie = (r.headers['set-cookie'] || []).find(x => x.startsWith(PASS_COOKIE + '='));
    assert.ok(cookie && /HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie));
    const p = await page(c);
    assert.equal(p.status, 200);
    assert.ok(!p.text.includes('Checking that you are human'));
    assert.match(p.headers['cache-control'], /private/);
    assert.ok(!/s-maxage/.test(p.headers['cache-control']));
    assert.equal((await page(c, '/search?type=jobs')).status, 200);
    // Used tokens don't work twice.
    assert.equal((await client().post('/api/human-pass', { token: `good-gate-${n}` })).status, 400);
  });

  test('a copied pass does not work in another browser, and a changed one is refused', async () => {
    const c = client();
    const r = await c.agent.post('/api/human-pass').set('User-Agent', 'Browser A').send({ token: token() });
    const pass = (r.headers['set-cookie'] || []).find(x => x.startsWith(PASS_COOKIE + '=')).split(';')[0];
    const other = client();
    assert.equal((await other.agent.get('/').set('Cookie', pass).set('User-Agent', 'Browser A')).status, 200);
    assert.equal((await other.agent.get('/').set('Cookie', pass).set('User-Agent', 'Browser B')).status, 403);
    const changed = pass.replace(/=(\d+)\./, (_m, exp) => `=${Number(exp) + 3600}.`);
    assert.equal((await other.agent.get('/').set('Cookie', changed).set('User-Agent', 'Browser A')).status, 403);
  });

  test('switched off again: pages open for everyone', async () => {
    assert.equal((await boss.put('/api/admin/human-check', { enabled: true, gateSite: false, siteKey: SITE })).status, 200);
    forgetHumanCheck();
    assert.equal((await page(client())).status, 200);
  });
});
