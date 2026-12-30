// Card payments (Stripe): off until a Super Admin switches them on; keys are write-only and stored encrypted;
// unlocks are granted only after the payment is checked with Stripe. Stripe's API is simulated here.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { forgetPaymentConfig, STRIPE_API } from '../src/services/payments.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';

// ---- Simulated Stripe API ----
const realFetch = globalThis.fetch;
const sessions = new Map();   // id -> session object Stripe would return
const calls = [];
let nextId = 1;
globalThis.fetch = async (url, opts = {}) => {
  if (!String(url).startsWith(STRIPE_API)) return realFetch(url, opts);
  const path = String(url).slice(STRIPE_API.length), auth = opts.headers?.Authorization || '';
  calls.push({ method: opts.method, path, body: opts.body ? new URLSearchParams(opts.body) : null, auth });
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (!auth.includes('sk_test_good')) return json(401, { error: { message: 'Invalid API Key provided' } });
  if (opts.method === 'GET' && path.startsWith('/checkout/sessions?')) return json(200, { data: [] });
  if (opts.method === 'POST' && path === '/checkout/sessions') {
    const b = new URLSearchParams(opts.body);
    const s = { object: 'checkout.session', id: `cs_test_${String(nextId++).padStart(10, '0')}`, url: 'https://checkout.stripe.com/c/pay/x',
      client_reference_id: b.get('client_reference_id'), metadata: { kind: b.get('metadata[kind]') }, payment_status: 'unpaid',
      amount_total: Number(b.get('line_items[0][price_data][unit_amount]')), currency: b.get('line_items[0][price_data][currency]'), payment_intent: null };
    sessions.set(s.id, s);
    return json(200, s);
  }
  const m = path.match(/^\/checkout\/sessions\/([^/?]+)$/);
  if (opts.method === 'GET' && m && sessions.has(decodeURIComponent(m[1]))) return json(200, sessions.get(decodeURIComponent(m[1])));
  return json(404, { error: { message: 'No such resource' } });
};
const pay = id => Object.assign(sessions.get(id), { payment_status: 'paid', payment_intent: `pi_${id.slice(-6)}` });

after(() => { globalThis.fetch = realFetch; return closeAll(); });

async function signInAdmin(email, role = 'admin') {
  const password = 'AdminPassword1';
  await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3)", [role, email, await hashPassword(password)]);
  const a = adminClient();
  assert.equal(a.remember(await a.post('/api/admin/auth/login', { email, password })).status, 200);
  return a;
}
const sign = (raw, secret, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
const WHSEC = 'whsec_testsecret1234567890';

describe('card payments (Stripe)', { skip }, () => {
  let boss, seeker;
  before(async () => {
    await resetDb();
    forgetPaymentConfig();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    boss = await signInAdmin('boss@example.com', 'super_admin');
    seeker = await signUp('caregiver');
  });

  test('off by default: searching is free and unlimited, and paying is not offered', async () => {
    const q = (await seeker.get('/api/jobs/search-quota')).body;
    assert.equal(q.limitActive, false);
    assert.equal(q.paidUnlock.available, false);
    for (const f of ['special=1', 'care=1', 'radius=50']) assert.equal((await seeker.get(`/api/jobs/nearby?${f}`)).status, 200, f);
    assert.equal((await seeker.post('/api/payments/search-unlock/checkout', {})).status, 409);
  });

  test('only a Super Admin sees and changes the settings; keys are checked with Stripe, stored encrypted, never shown', async () => {
    const staff = await signInAdmin('staff@example.com');
    assert.equal((await staff.get('/api/admin/payments')).status, 403);
    assert.equal((await boss.put('/api/admin/payments', { enabled: true, priceUsd: 4.99, days: 30 })).status, 400, 'no key yet');
    assert.equal((await boss.put('/api/admin/payments', { enabled: false, priceUsd: 4.99, days: 30, secretKey: 'sk_test_bad1234567890' })).status, 400, 'Stripe refuses the key');
    assert.equal((await boss.put('/api/admin/payments', { enabled: false, priceUsd: 4.99, days: 30, secretKey: 'not-a-key' })).status, 400);
    const saved = await boss.put('/api/admin/payments', { enabled: true, priceUsd: 4.99, days: 30, secretKey: 'sk_test_good1234567890', webhookSecret: WHSEC });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const view = (await boss.get('/api/admin/payments')).body;
    assert.deepEqual([view.config.enabled, view.config.live, view.config.mode, view.config.secretKeyLast4, view.config.webhookSecretSet, view.config.priceCents], [true, true, 'test', '7890', true, 499]);
    assert.ok(!JSON.stringify(view).includes('sk_test_good') && !JSON.stringify(view).includes(WHSEC), 'secrets are never sent back');
    const row = await db.admin.one('SELECT secret_key_enc, webhook_secret_enc FROM payment_config WHERE id=1');
    assert.ok(row.secret_key_enc && !row.secret_key_enc.includes('sk_test'), 'stored encrypted');
    const log = await db.admin.many("SELECT details::text AS d FROM audit_log WHERE action='super.payments_update'").catch(() => []);
    assert.ok(log.every(x => !x.d.includes('sk_test_good')), 'not in the audit log');
    assert.equal((await boss.post('/api/admin/payments/test', {})).body.mode, 'test');
  });

  test('switched on: 1 free search a day, then a card payment checked with Stripe unlocks unlimited searches', async () => {
    forgetPaymentConfig();
    assert.equal((await seeker.get('/api/jobs/nearby?special=1')).status, 200);
    assert.equal((await seeker.get('/api/jobs/nearby?care=1')).status, 429, 'second search refused');
    const q = (await seeker.get('/api/jobs/search-quota')).body;
    assert.deepEqual([q.limitActive, q.paidUnlock.available, q.paidUnlock.priceCents, q.paidUnlock.days], [true, true, 499, 30]);

    const start = await seeker.post('/api/payments/search-unlock/checkout', {});
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.match(start.body.url, /^https:\/\/checkout\.stripe\.com\//);
    const created = calls.filter(c => c.method === 'POST').at(-1).body;
    assert.equal(created.get('client_reference_id'), seeker.user.id);
    assert.equal(created.get('line_items[0][price_data][unit_amount]'), '499');
    assert.equal(created.get('mode'), 'payment', 'one payment, not a subscription');
    const sid = [...sessions.keys()].at(-1);

    assert.equal((await seeker.post('/api/payments/search-unlock/confirm', { sessionId: sid })).status, 402, 'not paid yet: nothing unlocked');
    const other = await signUp('caregiver');
    assert.equal((await other.post('/api/payments/search-unlock/confirm', { sessionId: sid })).status, 404, "someone else's payment");

    pay(sid);
    const done = await seeker.post('/api/payments/search-unlock/confirm', { sessionId: sid });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    const days = (new Date(done.body.unlockedUntil) - Date.now()) / 86_400_000;
    assert.ok(days > 29.9 && days <= 30, `about 30 days (${days})`);
    assert.equal((await seeker.post('/api/payments/search-unlock/confirm', { sessionId: sid })).status, 200, 'confirming again is harmless');
    assert.equal((await db.jobseeker.one("SELECT count(*)::int n FROM search_unlocks WHERE user_id=$1 AND status='paid'", [seeker.user.id])).n, 1);
    for (const f of ['care=1', 'radius=10', 'radius=50&care=1']) assert.equal((await seeker.get(`/api/jobs/nearby?${f}`)).status, 200, `unlimited: ${f}`);
  });

  test('a session whose amount does not match is not granted', async () => {
    const c = await signUp('caregiver');
    await c.post('/api/payments/search-unlock/checkout', {});
    const sid = [...sessions.keys()].at(-1);
    Object.assign(pay(sid), { amount_total: 1 });
    assert.equal((await c.post('/api/payments/search-unlock/confirm', { sessionId: sid })).status, 402);
    assert.equal((await c.get('/api/jobs/search-quota')).body.unlockedUntil, null);
  });

  test('webhook: only events signed by Stripe count; a refund ends the unlock', async () => {
    const c = await signUp('caregiver');
    await c.post('/api/payments/search-unlock/checkout', {});
    const sid = [...sessions.keys()].at(-1);
    const event = raw => client().agent.post('/api/payments/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', sign(raw, WHSEC)).send(raw);
    const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: pay(sid) } });
    const forged = await client().agent.post('/api/payments/stripe/webhook').set('Content-Type', 'application/json').set('Stripe-Signature', sign(body, 'whsec_wrongsecret12345')).send(body);
    assert.equal(forged.status, 400);
    assert.equal((await c.get('/api/jobs/search-quota')).body.unlockedUntil, null);
    assert.equal((await event(body)).status, 200);
    assert.ok((await c.get('/api/jobs/search-quota')).body.unlockedUntil, 'unlocked by the signed event');
    const refund = JSON.stringify({ type: 'charge.refunded', data: { object: { object: 'charge', refunded: true, payment_intent: sessions.get(sid).payment_intent } } });
    assert.equal((await event(refund)).status, 200);
    assert.equal((await c.get('/api/jobs/search-quota')).body.unlockedUntil, null);
    assert.equal((await db.jobseeker.one('SELECT status FROM search_unlocks WHERE stripe_session_id=$1', [sid])).status, 'refunded');
  });

  test('switching off makes searching free again and stops new payments', async () => {
    assert.equal((await boss.put('/api/admin/payments', { enabled: false, priceUsd: 4.99, days: 30 })).status, 200);
    forgetPaymentConfig();
    const c = await signUp('caregiver');
    for (const f of ['special=1', 'care=1']) assert.equal((await c.get(`/api/jobs/nearby?${f}`)).status, 200);
    assert.equal((await c.post('/api/payments/search-unlock/checkout', {})).status, 409);
  });
});
