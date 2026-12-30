// Card payments with Stripe Checkout: a job seeker pays once for unlimited job searches for a number of days.
//  - The Super Admin enters the Stripe keys, price and days in Admin (payment_config, Admin project). Secrets are
//    stored encrypted and never returned to a browser.
//  - People type their card on Stripe's own page; SkiledJob never sees or stores card details.
//  - The payment section is OFF until the Super Admin switches it on in Admin (SkiledJob is free for now). While it
//    is off nothing can be charged and the daily job search limit is off too. Switching it on needs the keys and price.
//  - An unlock is granted only after the payment is checked with Stripe: the checkout session fetched from Stripe's
//    API with the secret key, or a webhook event with a valid Stripe signature. Never from what a browser says.
//  - One payment, no automatic renewal.
import crypto from 'node:crypto';
import { db } from '../db.js';
import { config } from '../config.js';
import { encrypt, decrypt } from '../lib/crypto.js';
import { HttpError, badRequest } from '../lib/http.js';
import { getSetting } from './settings.js';

const A = () => db.admin;
const js = () => db.jobseeker;
export const STRIPE_API = 'https://api.stripe.com/v1';

// ---------- Settings ----------
let cache = null;
export function forgetPaymentConfig() { cache = null; }

/** The payment settings, with secrets decrypted (server-side use only). */
export async function getPaymentConfig() {
  if (cache && cache.at > Date.now() - 30_000) return cache.value;
  const row = await A().one('SELECT * FROM payment_config WHERE id=1');
  const value = {
    enabled: !!row?.enabled,
    secretKey: row?.secret_key_enc ? safeDecrypt(row.secret_key_enc) : null,
    secretKeyLast4: row?.secret_key_last4 || null,
    webhookSecret: row?.webhook_secret_enc ? safeDecrypt(row.webhook_secret_enc) : null,
    priceCents: row?.unlock_price_cents ?? null,
    days: row?.unlock_days ?? 30,
    currency: row?.currency || 'usd',
    updatedAt: row?.updated_at || null,
  };
  cache = { at: Date.now(), value };
  return value;
}
function safeDecrypt(blob) { try { return decrypt(blob); } catch { return null; } }

/** Whether the key is a Stripe test key or a live key. */
export const keyMode = k => (!k ? null : /_test_/.test(k) ? 'test' : 'live');

/** What Admin may see: never the secrets themselves. */
export async function paymentConfigForAdmin() {
  const c = await getPaymentConfig();
  const free = await freePeriod();
  return {
    enabled: c.enabled, priceCents: c.priceCents, days: c.days, currency: c.currency,
    secretKeySet: !!c.secretKey, secretKeyLast4: c.secretKeyLast4, mode: keyMode(c.secretKey), webhookSecretSet: !!c.webhookSecret,
    webhookUrl: `${config.appUrl}/api/payments/stripe/webhook`,
    freeUntil: free.until, freePeriodActive: free.active,
    live: await paymentsLive(), updatedAt: c.updatedAt,
  };
}

/** Save Admin's changes. A secret is replaced only when a new one is given; '' removes it. */
export async function savePaymentConfig(b, adminId) {
  const sets = ['enabled=$1', 'unlock_price_cents=$2', 'unlock_days=$3', 'updated_at=now()', 'updated_by=$4'];
  const vals = [b.enabled, b.priceCents, b.days, adminId];
  if (b.secretKey !== undefined) {
    vals.push(b.secretKey ? encrypt(b.secretKey) : null); sets.push(`secret_key_enc=$${vals.length}`);
    vals.push(b.secretKey ? b.secretKey.slice(-4) : null); sets.push(`secret_key_last4=$${vals.length}`);
  }
  if (b.webhookSecret !== undefined) { vals.push(b.webhookSecret ? encrypt(b.webhookSecret) : null); sets.push(`webhook_secret_enc=$${vals.length}`); }
  await A().query('INSERT INTO payment_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  await A().query(`UPDATE payment_config SET ${sets.join(', ')} WHERE id=1`, vals);
  forgetPaymentConfig();
}

// ---------- Free period, daily limit, unlocks ----------
export async function freePeriod() {
  const o = await getSetting('intro_offer').catch(() => null);
  const until = o?.enabled ? o.free_until : null;
  return { until, active: !!until && new Date().toISOString().slice(0, 10) <= until };
}

/** The daily job search limit applies only while the Super Admin has the payment section switched on. */
export async function searchLimitActive() {
  return paymentsLive();
}

/** Card payments can be taken: the Super Admin switched the payment section on, with the keys and price set. */
export async function paymentsLive() {
  const c = await getPaymentConfig();
  return !!(c.enabled && c.secretKey && c.priceCents);
}

/** The end of a job seeker's paid unlimited searching, or null. */
export async function unlockedUntil(userId) {
  const r = await js().one("SELECT max(unlocked_until) AS until FROM search_unlocks WHERE user_id=$1 AND status='paid' AND unlocked_until > now()", [userId]);
  return r?.until || null;
}

/** For the search page: whether paying is possible now, and for what. */
export async function unlockOffer() {
  const c = await getPaymentConfig();
  return { available: await paymentsLive(), priceCents: c.priceCents, currency: c.currency, days: c.days };
}

// ---------- Stripe ----------
function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v && typeof v === 'object') form(v, key, out); else if (v !== undefined && v !== null) out.append(key, String(v));
  }
  return out;
}

/** A call to Stripe's API with the saved secret key. */
export async function stripe(method, path, body, secretKey) {
  const key = secretKey || (await getPaymentConfig()).secretKey;
  if (!key) throw new HttpError(503, 'Card payments are not set up yet.');
  let res;
  try {
    res = await fetch(STRIPE_API + path, {
      method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Stripe-Version': '2024-06-20' },
      body: body ? form(body).toString() : undefined,
    });
  } catch { throw new HttpError(502, "We couldn't reach the payment service. Please try again in a minute."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new HttpError(502, `The payment service refused the request: ${data?.error?.message || res.status}`);
    e.stripeStatus = res.status;
    throw e;
  }
  return data;
}

/** Start a card payment: a Stripe Checkout page for unlimited job searches. Returns the page's address. */
export async function createUnlockCheckout(user) {
  if (user?.role !== 'caregiver') throw new HttpError(403, 'Only job seekers can unlock job searches.');
  if (!(await paymentsLive())) throw new HttpError(409, 'Paying to unlock searches is not available yet.', { code: 'payments_off' });
  const c = await getPaymentConfig();
  const base = config.appUrl;
  const session = await stripe('POST', '/checkout/sessions', {
    mode: 'payment',
    client_reference_id: user.id,
    customer_email: user.email || undefined,
    line_items: { 0: { quantity: 1, price_data: { currency: c.currency, unit_amount: c.priceCents, product_data: { name: `SkiledJob: unlimited job searches for ${c.days} days`, description: 'One payment. It does not renew automatically.' } } } },
    metadata: { kind: 'search_unlock', user_id: user.id, days: c.days },
    payment_intent_data: { metadata: { kind: 'search_unlock', user_id: user.id } },
    success_url: `${base}/search?type=jobs&unlock=done&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/search?type=jobs&unlock=cancelled`,
  });
  if (!session?.id || !session?.url) throw new HttpError(502, 'The payment service did not return a checkout page.');
  await js().query('INSERT INTO search_unlocks (user_id, stripe_session_id, amount_cents, currency, days) VALUES ($1,$2,$3,$4,$5)',
    [user.id, session.id, c.priceCents, c.currency, c.days]);
  return { url: session.url };
}

/**
 * Grant the unlock for a checkout session Stripe says is paid. Idempotent. Checks that the session is ours, for this
 * member, paid, and for the amount and currency we asked. The unlock adds its days after any unlock still running.
 */
export async function fulfilSession(s) {
  if (!s || s.object !== 'checkout.session' || s.metadata?.kind !== 'search_unlock') return { ok: false, reason: 'not a search unlock' };
  if (s.payment_status !== 'paid') return { ok: false, reason: 'not paid' };
  return js().tx(async c => {
    const row = (await c.query('SELECT * FROM search_unlocks WHERE stripe_session_id=$1 FOR UPDATE', [s.id])).rows[0];
    if (!row) return { ok: false, reason: 'unknown session' };
    if (row.status === 'paid') return { ok: true, until: row.unlocked_until, already: true };
    if (row.status !== 'pending') return { ok: false, reason: row.status };
    if (s.client_reference_id !== row.user_id || Number(s.amount_total) !== row.amount_cents || String(s.currency).toLowerCase() !== row.currency) {
      return { ok: false, reason: 'does not match' };
    }
    const cur = (await c.query("SELECT max(unlocked_until) AS until FROM search_unlocks WHERE user_id=$1 AND status='paid' AND unlocked_until > now()", [row.user_id])).rows[0]?.until;
    const start = cur ? new Date(cur) : new Date();
    const until = new Date(start.getTime() + row.days * 86_400_000);
    await c.query("UPDATE search_unlocks SET status='paid', paid_at=now(), unlocked_until=$2, stripe_payment_intent=$3 WHERE id=$1",
      [row.id, until, typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id || null]);
    return { ok: true, until };
  });
}

/** After Stripe sends the member back: fetch the session from Stripe (never trust the browser) and grant it. */
export async function confirmUnlock(user, sessionId) {
  if (!/^cs_[A-Za-z0-9_]{8,200}$/.test(String(sessionId || ''))) throw badRequest('That payment reference is not valid.');
  const row = await js().one('SELECT user_id FROM search_unlocks WHERE stripe_session_id=$1', [sessionId]);
  if (!row || row.user_id !== user.id) throw new HttpError(404, 'Payment not found.');
  const s = await stripe('GET', `/checkout/sessions/${encodeURIComponent(sessionId)}`);
  const r = await fulfilSession(s);
  if (!r.ok) throw new HttpError(402, r.reason === 'not paid' ? 'The payment has not gone through yet. If you paid, it can take a minute: reload this page.' : "We couldn't confirm this payment. Please contact us.");
  return { unlockedUntil: r.until };
}

/** Stripe-Signature check: HMAC-SHA256 of "timestamp.body" with the webhook signing secret, within 5 minutes. */
export function verifyStripeSignature(raw, header, secret, now = Date.now()) {
  if (!secret || !header) return false;
  let t = null; const sigs = [];
  for (const p of String(header).split(',')) { const [k, v] = p.split('='); if (k === 't') t = v; if (k === 'v1' && v) sigs.push(v); }
  if (!t || !sigs.length || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return sigs.some(s => s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)));
}

/** A webhook from Stripe. Only events with a valid signature are used. */
export async function handleWebhook(raw, header) {
  const c = await getPaymentConfig();
  if (!verifyStripeSignature(raw, header, c.webhookSecret)) throw new HttpError(400, 'Invalid signature.');
  let event; try { event = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid body.'); }
  const o = event?.data?.object;
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) await fulfilSession(o);
  if (event.type === 'charge.refunded' && o?.payment_intent && o.refunded) {
    // A full refund ends the unlock that payment bought.
    await js().query("UPDATE search_unlocks SET status='refunded', unlocked_until=LEAST(unlocked_until, now()) WHERE stripe_payment_intent=$1 AND status='paid'", [o.payment_intent]);
  }
  return { received: true };
}

/** For Admin: the latest payments (no card details exist to show). */
export async function recentUnlocks(limit = 50) {
  return js().many(`SELECT s.id, s.status, s.amount_cents, s.currency, s.days, s.created_at, s.paid_at, s.unlocked_until,
                           u.first_name, u.last_name, u.email
                      FROM search_unlocks s JOIN users u ON u.id = s.user_id
                     WHERE s.status <> 'pending' OR s.created_at > now() - interval '1 day'
                     ORDER BY s.created_at DESC LIMIT $1`, [limit]);
}
