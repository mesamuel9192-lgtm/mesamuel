// Card payments (services/payments.js): job seekers pay once on Stripe's own page for unlimited job searches.
// Off until the Super Admin switches the payment section on in Admin.
import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/auth.js';

import { audit } from '../services/audit.js';
import { createUnlockCheckout, confirmUnlock, handleWebhook } from '../services/payments.js';
import { HttpError, parse } from '../lib/http.js';

const r = Router();
const seekerOnly = requireRole('caregiver');

/** Start paying: returns Stripe's checkout page address. */
r.post('/payments/search-unlock/checkout', seekerOnly, async (req, res) => {
  const out = await createUnlockCheckout(req.user);
  await audit(req, 'payment.checkout_started', 'account', req.user.id, { kind: 'search_unlock' });
  res.json(out);
});

/** Back from Stripe: the server asks Stripe whether this session is paid before unlocking anything. */
r.post('/payments/search-unlock/confirm', seekerOnly, async (req, res) => {
  const b = parse(z.object({ sessionId: z.string().max(300) }), req.body);
  const out = await confirmUnlock(req.user, b.sessionId);
  await audit(req, 'payment.search_unlocked', 'account', req.user.id, { until: out.unlockedUntil });
  res.json(out);
});
export default r;

/**
 * Stripe webhook (mounted before the JSON body parser and the session/CSRF checks: Stripe signs the raw body).
 * Only events with a valid Stripe signature are used.
 */
export async function stripeWebhook(req, res, next) {
  try {
    const raw = await rawBody(req);
    res.json(await handleWebhook(raw, req.get('stripe-signature')));
  } catch (e) { next(e instanceof HttpError ? e : new HttpError(400, 'Webhook not accepted.')); }
}
function rawBody(req) {
  if (Buffer.isBuffer(req.body)) return Promise.resolve(req.body.toString('utf8'));
  if (typeof req.body === 'string') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > 1_000_000) { reject(new HttpError(413, 'Too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
