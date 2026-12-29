/**
 * Upload API for an admin's browser extension (e.g. "Bandana to SkillJob"):
 *   GET  /api/ingest/status  checks the key: { ok, source }
 *   POST /api/ingest/jobs    { jobs: [...] } (at most 100) -> { results: [{ id, status, jobId?, error?, permanent? }] }
 *
 * Authorization: Bearer <upload key>. Each key belongs to one source (job_sources kind 'extension'); only its SHA-256
 * hash is stored (Employer project, ingest_keys). Uploads are refused while the source is switched off or has no
 * note saying why collecting is permitted. The key is the only credential: no cookies, so this router sits before the
 * site's session and CSRF checks, with its own body limit and rate limit.
 */
import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { db } from '../db.js';
import { sha256, safeEqual } from '../lib/crypto.js';
import { HttpError, badRequest, unauthorized, forbidden } from '../lib/http.js';
import { config } from '../config.js';
import { saveUploads, MAX_BATCH } from '../services/ingest.js';

const r = Router();
r.use(rateLimit({
  windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false, skip: () => config.isTest,
  message: { error: 'Too many uploads. Wait a minute and try again.' },
}));
r.use(express.json({ limit: '3mb' }));
r.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

/** The source an upload key belongs to; refuses unknown keys and sources that may not receive uploads. */
async function sourceFor(req) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(req.get('authorization') || '');
  if (!m) throw unauthorized('Send the upload key as "Authorization: Bearer <key>".');
  const hash = sha256(m[1]);
  const row = await db.employer.one(
    `SELECT s.id, s.name, s.kind, s.identifier, s.config, s.enabled, s.terms_note, s.requires_review, k.key_hash
       FROM ingest_keys k JOIN job_sources s ON s.id = k.source_id WHERE k.key_hash = $1`, [hash]);
  if (!row || !safeEqual(row.key_hash, hash) || row.kind !== 'extension') throw unauthorized('SkiledJob does not know this upload key. Make a new one in Admin.');
  if (!row.enabled) throw forbidden(row.config?.person ? 'This connection was turned off by the SkiledJob admin.' : `The "${row.name}" source is switched off in Admin -> Job collection -> Sources.`);
  if (!row.terms_note) throw forbidden(`Write why collecting is permitted on the "${row.name}" source in Admin before uploading.`);
  await db.employer.query('UPDATE ingest_keys SET last_used_at = now() WHERE source_id = $1', [row.id]);
  return row;
}

r.get('/status', async (req, res) => {
  const s = await sourceFor(req);
  res.json({ ok: true, source: s.name, extension: s.identifier.split(':')[0], person: s.config?.person ?? null, reviewAll: s.requires_review, maxBatch: MAX_BATCH });
});

r.post('/jobs', async (req, res) => {
  const s = await sourceFor(req);
  const jobs = req.body?.jobs;
  if (!Array.isArray(jobs) || !jobs.length) throw badRequest('Send { "jobs": [...] } with at least one job.');
  if (jobs.length > MAX_BATCH) throw badRequest(`Send at most ${MAX_BATCH} jobs at a time.`);
  const results = await saveUploads(s, jobs);
  const n = k => results.filter(x => x.status === k).length;
  await db.employer.query(
    `INSERT INTO collection_runs (source_id, kind, trigger, status, finished_at, fetched, created, errors, message)
     VALUES ($1, 'collect', 'manual', $2, now(), $3, $4, $5, $6)`,
    [s.id, n('failed') ? 'partial' : 'success', jobs.length, n('uploaded'), n('failed'),
     `Upload from the extension: ${n('uploaded')} new, ${n('existing')} already here, ${n('failed')} refused`]);
  await db.employer.query(
    `UPDATE job_sources SET last_run_at = now(), last_success_at = now(), consecutive_failures = 0, last_error = NULL, updated_at = now() WHERE id = $1`, [s.id]);
  res.json({ results });
});

r.use((_req, _res, next) => next(new HttpError(404, 'Not found.')));
export default r;
