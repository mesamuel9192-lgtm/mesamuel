import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { db } from '../db.js';
import { config } from '../config.js';
import { clientIp } from '../lib/ip.js';
import { parse } from '../lib/http.js';

/**
 * POST /api/track: page views and clicks from the public site, for the admin traffic dashboard (Website project).
 * Only the page path, the clicked link or button's label, the IP address and the signed-in member's id are kept;
 * never form contents. The browser sends batches; anything malformed is dropped without an error.
 */
const r = Router();
const limiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false, handler: (_q, res) => res.status(204).end() });
const cut = (s, n) => (s == null ? null : String(s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n) || null);
const pathOnly = s => { try { const u = new URL(String(s), 'https://x.invalid'); return (u.pathname + (u.hash && u.hash.length < 40 ? u.hash : '')).slice(0, 300); } catch { return null; } };
const header = (req, name) => { const v = req.get(name); if (!v) return null; try { return decodeURIComponent(v).slice(0, 80); } catch { return v.slice(0, 80); } };

const schema = z.object({
  visitor: z.string().regex(/^[A-Za-z0-9_-]{8,40}$/),
  events: z.array(z.object({ kind: z.enum(['view', 'click']), path: z.string().max(600), target: z.string().max(600).optional().nullable(), referrer: z.string().max(600).optional().nullable() })).min(1).max(25),
});

r.post('/track', limiter, async (req, res) => {
  let b;
  try { b = parse(schema, req.body); } catch { return res.status(204).end(); }
  const loc = config.onVercel ? { country: header(req, 'x-vercel-ip-country'), region: header(req, 'x-vercel-ip-country-region'), city: header(req, 'x-vercel-ip-city') } : {};
  const rows = b.events.map(e => ({ ...e, path: pathOnly(e.path) })).filter(e => e.path);
  if (!rows.length) return res.status(204).end();
  const ip = clientIp(req), ua = cut(req.get('user-agent'), 300);
  await db.website.query(
    `INSERT INTO site_events (kind, path, target, referrer, visitor, user_id, role, ip, country, region, city, user_agent)
     SELECT k, p, t, rf, $5, $6, $7, $8::inet, $9, $10, $11, $12 FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS x(k, p, t, rf)`,
    [rows.map(e => e.kind), rows.map(e => e.path), rows.map(e => cut(e.target, 200)), rows.map(e => cut(e.referrer, 300)),
      b.visitor, req.user?.id || null, req.user?.role || null, ip, loc.country || null, loc.region || null, loc.city || null, ua],
  ).catch(e => { if (!config.isTest) console.error('[track]', e.message); });
  res.status(204).end();
});

export default r;
