/**
 * Uploads from the SkiledJob browser extension:
 *   GET  /api/ingest/status   is the key right, and is the source switched on?
 *   POST /api/ingest/jobs     { jobs: [...] }, up to 100 at a time; one result per job
 *
 * Signed with "Authorization: Bearer <upload key>". An admin makes the key in Job collection -> Sources. No cookie is
 * read here, so another site cannot use a visitor's session, and these routes stand before the CSRF check.
 */
import express, { Router } from 'express';
import { z } from 'zod';
import { parse, unauthorized, forbidden, zText, zReqText } from '../lib/http.js';
import { sourceForKey, saveUploads } from '../services/ingest.js';

const r = Router();

r.use(async (req, _res, next) => {
  const key = /^Bearer (\S{20,200})$/.exec(req.get('authorization') || '')?.[1];
  const source = key ? await sourceForKey(key) : null;
  if (!source) throw unauthorized('This upload key is not valid. Make a new one in Admin → Job collection → Sources.');
  if (!source.enabled || !source.terms_note) {
    throw forbidden(`"${source.name}" is switched off. In Admin → Job collection → Sources, write why collecting is permitted and switch it on.`);
  }
  req.ingestSource = source;
  next();
});

const optional = max => zText(max).nullish();
const zLink = z.string().trim().max(2000).url().regex(/^https?:\/\//i, 'Use a web address.').nullish();
const zAmount = z.number().min(0).max(9_999_999).nullish();
const uploadSchema = z.object({ jobs: z.array(z.looseObject({ id: zReqText(100) })).min(1).max(100) });
const jobSchema = z.object({
  id: zReqText(100),
  title: optional(300), company: optional(200), location: optional(200), url: zLink, applyUrl: zLink,
  description: optional(50_000), employmentType: optional(100), workplaceType: optional(100), experience: optional(1000),
  salaryMin: zAmount, salaryMax: zAmount, salaryPeriod: z.enum(['hour', 'day', 'week', 'month', 'year']).nullish(),
  salaryCurrency: z.string().regex(/^[A-Z]{3}$/).nullish(),
});

r.get('/status', (req, res) => {
  res.json({ ok: true, source: req.ingestSource.name, requiresReview: req.ingestSource.requires_review });
});

r.post('/jobs', express.json({ limit: '4mb' }), async (req, res) => {
  // One bad job must not hold back the rest of the batch, so each is checked by itself.
  const checked = parse(uploadSchema, req.body).jobs.map(job => ({ id: job.id, ...jobSchema.safeParse(job) }));
  const saved = await saveUploads(req.ingestSource, checked.filter(c => c.success).map(c => c.data));
  res.json({
    results: checked.map(c => (c.success ? saved.shift()
      : { id: c.id, status: 'failed', permanent: true, error: `${c.error.issues[0].path.join('.')}: ${c.error.issues[0].message}` })),
  });
});

export default r;
