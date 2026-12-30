/**
 * Admin → Job collection: the automatic job aggregation module (Employer project tables, written by collector/).
 * Sources, collection history and errors, imported listings, moderation, duplicates, categories and settings.
 * Permission "collector.manage"; global settings are Super Admin only. Every change is in the audit log (Admin project).
 */
import { htmlToText } from '../lib/text.js';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { parse, notFound, badRequest, conflict, paging, zText, zReqText } from '../lib/http.js';
import { requirePermission, requireSuperAdmin } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { sourceUrl } from '../services/externalJobs.js';
import { checkBoard, BOARD_TERMS } from '../services/boardCheck.js';
import { runCareFeed, careFeedStatus } from '../services/careFeed.js';
import { background } from '../lib/background.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { config } from '../config.js';
import { createLocation, defaultZipFor } from '../services/geo.js';
import { jobPlacesChanged } from '../services/jobs.js';

const r = Router();
const em = db.employer;
r.use(requirePermission('collector.manage'));

export const SOURCE_KINDS = ['greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workable', 'teamtailor', 'pinpoint', 'rss', 'authorized_api', 'remoteok', 'arbeitnow', 'extension'];
/** Browser extensions that upload to /api/ingest (routes/ingest.js), and how their listings are credited. */
const EXTENSION_INFO = {
  'bandana-extension': { name: 'Bandana (browser extension)', config: { url: 'https://www.bandana.com', credit: 'Job from Bandana' } },
  'adzuna-extension': { name: 'Adzuna (browser extension)', config: { url: 'https://www.adzuna.com', credit: 'Job from Adzuna' } },
};
export const EXTENSIONS = Object.keys(EXTENSION_INFO);
/** "adzuna-extension" is the admin's own connection; "adzuna-extension:3f9c2a1b" is one made for another person. */
const isExtension = id => EXTENSIONS.includes(id) || (/^[a-z-]+:[a-z0-9]{8}$/.test(id) && EXTENSIONS.includes(id.split(':')[0]));
/** SmartRecruiters company identifiers, as in api.smartrecruiters.com/v1/companies/{identifier}/postings. Several may be given at once. */
const SR_ID = /^[A-Za-z0-9._-]{2,100}$/;
const srIds = s => [...new Set(String(s).split(/[\s,]+/).map(x => x.trim()).filter(Boolean))];
export const AUTHORIZED_APIS = ['jooble', 'usajobs', 'onjob', 'yubhub', 'bandana', 'apify'];   // APIs the collector has a licensed client for (collector/sources/authorized_api.py)

/** Systems the Apify ATS Jobs Scraper reads (its boardSystems input). */
const APIFY_SYSTEMS = ['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'recruitee', 'personio', 'teamtailor', 'bamboohr', 'breezy', 'pinpoint', 'rippling'];

const getSettings = async () => (await em.one("SELECT value FROM collection_settings WHERE key='collection'"))?.value || {};

r.get('/', async (_req, res) => {
  const [settings, sources, stats, categories, apiUsage, providers, companies, imported] = await Promise.all([
    getSettings(),
    em.many(
      `SELECT s.*, (SELECT count(*)::int FROM jobs j WHERE j.source_id=s.id AND j.status='published' AND j.verification_status IN ('active','unverified')) AS active_jobs,
              (SELECT count(*)::int FROM jobs j WHERE j.source_id=s.id AND j.status='pending_approval') AS held_jobs,
              (SELECT count(*)::int FROM jobs j WHERE j.source_id=s.id AND j.status IN ('expired','rejected')) AS closed_jobs,
              (SELECT row_to_json(x) FROM (SELECT id, status, started_at, finished_at, fetched, created, updated, duplicates, errors, message
                 FROM collection_runs WHERE source_id=s.id ORDER BY started_at DESC LIMIT 1) x) AS last_run,
              (SELECT row_to_json(k) FROM (SELECT key_hint, created_at, last_used_at FROM ingest_keys WHERE source_id=s.id) k) AS upload_key
         FROM job_sources s WHERE s.config->>'imported' IS NULL ORDER BY s.enabled DESC, s.name`),
    em.one(
      `SELECT count(*) FILTER (WHERE source_type='aggregated' AND status='published' AND verification_status IN ('active','unverified'))::int AS active,
              count(*) FILTER (WHERE source_type='aggregated' AND status='pending_approval')::int AS held,
              count(*) FILTER (WHERE source_type='aggregated' AND status='expired')::int AS expired,
              count(*) FILTER (WHERE source_type='aggregated' AND cardinality(suspicious_reasons) > 0 AND status IN ('published','pending_approval'))::int AS suspicious,
              count(*) FILTER (WHERE source_type='employer' AND status='published')::int AS direct,
              (SELECT count(*)::int FROM job_duplicates WHERE detected_at > now() - interval '7 days') AS duplicates_7d,
              (SELECT count(*)::int FROM collection_errors WHERE created_at > now() - interval '7 days') AS errors_7d,
              (SELECT count(*)::int FROM collection_runs WHERE status='failed' AND started_at > now() - interval '7 days') AS failed_runs_7d
         FROM jobs`),
    em.many(`SELECT c.*, (SELECT count(*)::int FROM jobs j WHERE j.category=c.slug AND j.status='published') AS jobs FROM job_categories c ORDER BY c.sort, c.name`),
    em.many("SELECT api, day, requests FROM collection_api_usage WHERE day > current_date - 7 ORDER BY day DESC"),
    // Jobs by provider (source type), with the last successful sync of any source of that type.
    em.many(
      `SELECT s.kind, count(DISTINCT s.id)::int AS sources, count(DISTINCT s.id) FILTER (WHERE s.enabled)::int AS enabled,
              count(j.id) FILTER (WHERE j.status='published' AND j.verification_status IN ('active','unverified'))::int AS active_jobs,
              count(j.id)::int AS all_jobs, max(s.last_success_at) AS last_success_at,
              count(DISTINCT s.id) FILTER (WHERE s.consecutive_failures > 0)::int AS failing
         FROM job_sources s LEFT JOIN jobs j ON j.source_id = s.id GROUP BY s.kind ORDER BY active_jobs DESC`),
    em.one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE source_type='discovered')::int AS discovered,
                   count(*) FILTER (WHERE is_active AND check_status='valid')::int AS valid FROM companies`).catch(() => null),
    // Company job boards from the job database file (collector/import_db.py): too many to list one by one here.
    em.one(`SELECT count(*)::int AS boards, count(*) FILTER (WHERE s.last_run_at IS NOT NULL)::int AS collected,
                   count(*) FILTER (WHERE s.consecutive_failures > 0)::int AS failing,
                   (SELECT count(*)::int FROM jobs j JOIN job_sources x ON x.id = j.source_id
                     WHERE x.config->>'imported' IS NOT NULL AND j.status='published' AND j.verification_status IN ('active','unverified')) AS active_jobs,
                   (SELECT count(*)::int FROM jobs j JOIN job_sources x ON x.id = j.source_id
                     WHERE x.config->>'imported' IS NOT NULL AND j.status='pending_approval') AS held_jobs
              FROM job_sources s WHERE s.config->>'imported' IS NOT NULL`),
  ]);
  res.json({
    settings, stats, categories, apiUsage, providers, companies, imported, kinds: SOURCE_KINDS, authorizedApis: AUTHORIZED_APIS,
    canStartRun: !!config.collectorDispatch.token,
    sources: sources.map(s => ({ ...s, url: sourceUrl(s.kind, s.identifier, s.config) })),
  });
});

// ---------- Sources ----------
const sourceSchema = z.object({
  name: zReqText(120, 'Enter the company or feed name.'),
  kind: z.enum(SOURCE_KINDS),
  identifier: zReqText(500, 'Enter the board name, feed URL or API name.'),
  config: z.object({
    zips: z.array(z.string().regex(/^\d{5}$/)).max(80).optional(),
    keywords: z.array(z.string().trim().min(2).max(60)).max(20).optional(),
    // A Jooble source that searches every job near each ZIP (one request per place), and the places a USAJOBS source searches.
    allJobs: z.boolean().optional(),
    dailyRequests: z.number().int().min(1).max(45).optional(),   // a second Jooble source's share of the daily requests
    locations: z.array(z.string().trim().min(2).max(60)).max(20).optional(),
    url: z.string().url().max(300).optional(),
    company: z.string().trim().max(120).optional(),
    category: z.string().regex(/^[a-z0-9-]{2,40}$/).optional(),
    complete: z.boolean().optional(),
    location: z.string().trim().max(120).optional(),
    specialOnly: z.boolean().optional(),
    maxDetails: z.number().int().min(10).max(1000).optional(),
    maxPages: z.number().int().min(1).max(20).optional(),
    // Bandana through agent-data (collector/sources/bandana.py): map areas searched in turn.
    areas: z.array(z.object({ name: z.string().trim().max(80).optional(), north: z.number().min(-90).max(90), south: z.number().min(-90).max(90),
      east: z.number().min(-180).max(180), west: z.number().min(-180).max(180), zoom: z.number().int().min(1).max(18).optional() })).max(50).optional(),
    areasPerRun: z.number().int().min(1).max(10).optional(),
    // Shown with every listing from the source (e.g. "Job from Bandana", linked to url).
    credit: z.string().trim().max(120).optional(),
    // Who uses this connection of a browser extension. Shown to admins only.
    person: z.string().trim().max(80).optional(),
    // Apify "ATS Jobs Scraper" (collector/sources/apify.py). keywords = job title keywords, locations = location keywords.
    companies: z.array(z.string().trim().min(2).max(200)).max(500).optional(),
    searchAllBoards: z.boolean().optional(),
    boardSystems: z.array(z.enum(APIFY_SYSTEMS)).max(APIFY_SYSTEMS.length).optional(),
    maxBoards: z.number().int().min(1).max(50000).optional(),
    excludeKeywords: z.array(z.string().trim().min(2).max(60)).max(20).optional(),
    postedWithinDays: z.number().int().min(1).max(365).optional(),
    maxJobsPerCompany: z.number().int().min(1).max(1000).optional(),
    maxJobs: z.number().int().min(1).max(20000).optional(),
    maxChargeUsd: z.number().min(0.1).max(100).optional(),
    includeDescription: z.boolean().optional(),
    waitMinutes: z.number().int().min(1).max(30).optional(),
    checkAgainMinutes: z.number().int().min(10).max(1440).optional(),
    runTimeoutMinutes: z.number().int().min(5).max(240).optional(),
    actor: z.string().regex(/^[A-Za-z0-9_.-]{1,60}[~/][A-Za-z0-9_.-]{1,80}$/).optional(),
  }).default({}),
  termsNote: zText(1000).nullable().optional(),
  enabled: z.boolean().default(true),
  requiresReview: z.boolean().default(false),
  intervalHours: z.number().int().min(1).max(720).default(24),
}).superRefine((b, ctx) => {
  const id = b.identifier.trim();
  if (['greenhouse', 'lever', 'ashby'].includes(b.kind) && !/^[A-Za-z0-9._-]{2,100}$/.test(id)) ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'Enter the board name only, for example "acme" from boards.greenhouse.io/acme.' });
  if (b.kind === 'workable' && !/^[A-Za-z0-9_-]{2,100}$/.test(id)) ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'Enter the Workable account name only, for example "acme" from apply.workable.com/acme.' });
  if (['teamtailor', 'pinpoint'].includes(b.kind) && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(id)) ctx.addIssue({ code: 'custom', path: ['identifier'], message: `Enter the company's ${b.kind === 'teamtailor' ? 'teamtailor.com' : 'pinpointhq.com'} name only, for example "acme" from acme.${b.kind === 'teamtailor' ? 'teamtailor.com' : 'pinpointhq.com'}.` });
  if (b.kind === 'smartrecruiters') {
    const ids = srIds(id);
    const bad = ids.filter(x => !SR_ID.test(x));
    if (!ids.length || bad.length) ctx.addIssue({ code: 'custom', path: ['identifier'], message: `Enter SmartRecruiters company identifiers, for example "AcmeFoods" from jobs.smartrecruiters.com/AcmeFoods${bad.length ? ` (not valid: ${bad.join(', ')})` : ''}.` });
    if (ids.length > 50) ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'Add at most 50 companies at a time.' });
  }
  if (b.kind === 'extension' && !isExtension(id)) ctx.addIssue({ code: 'custom', path: ['identifier'], message: `Supported extensions: ${EXTENSIONS.join(', ')}.` });
  if (b.kind === 'remoteok' && id !== 'remoteok') ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'Enter "remoteok".' });
  if (b.kind === 'arbeitnow' && id !== 'arbeitnow') ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'Enter "arbeitnow".' });
  if (b.kind === 'rss' && !/^https:\/\/\S+$/.test(id)) ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'Enter the feed address, starting with https://.' });
  // "jooble:mountain-west" and the like: a second source of the same API for other places.
  const api = b.kind === 'authorized_api' ? String(id).replace(/:[a-z0-9-]{2,40}$/, '') : null;
  if (b.kind === 'authorized_api' && !AUTHORIZED_APIS.includes(api)) ctx.addIssue({ code: 'custom', path: ['identifier'], message: `Supported APIs: ${AUTHORIZED_APIS.join(', ')}.` });
  if (b.kind === 'authorized_api' && api === 'usajobs' && !(b.config.keywords || []).length && !(b.config.locations || []).length) ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'USAJOBS needs at least one search keyword.' });
  if (b.kind === 'authorized_api' && id === 'bandana' && !(b.config.areas || []).length) ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'Bandana needs at least one search area (north, south, east, west).' });
  if (b.kind === 'authorized_api' && api === 'apify' && !(b.config.companies || []).length && !b.config.searchAllBoards) ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'Apify needs companies (board URLs or ats:slug, for example lever:acme) or "searchAllBoards": true.' });
  if (b.kind === 'authorized_api' && api === 'jooble' && !(b.config.zips || []).length) ctx.addIssue({ code: 'custom', path: ['identifier'], message: 'A search API needs at least one ZIP code to search around.' });
  if (b.enabled && !b.termsNote) ctx.addIssue({ code: 'custom', path: ['termsNote'], message: 'Say why collecting from this source is permitted (public job board API, licence or written permission).' });
});

async function checkZips(zips) {
  if (!zips?.length) return;
  const found = await db.website.many('SELECT zip FROM zip_codes WHERE zip = ANY($1)', [zips]);
  const missing = zips.filter(z => !found.some(f => f.zip === z));
  if (missing.length) throw badRequest(`Unknown ZIP codes: ${missing.join(', ')}.`, { identifier: `Unknown ZIP codes: ${missing.join(', ')}.` });
}

r.post('/sources', async (req, res) => {
  const b = parse(sourceSchema, req.body);
  await checkZips(b.config.zips);
  // SmartRecruiters: one source per employer identifier, so each has its own status, errors and backoff.
  const ids = b.kind === 'smartrecruiters' ? srIds(b.identifier) : [];
  if (ids.length > 1) {
    const created = [], existing = [];
    for (const id of ids) {
      const row = await em.one(
        `INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, requires_review, interval_hours, created_by)
         VALUES ($1,'smartrecruiters',$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (kind, identifier) DO NOTHING RETURNING *`,
        [`${b.name} (${id})`.slice(0, 120), id, b.config, b.termsNote || null, b.enabled, b.requiresReview, b.intervalHours, req.admin.id]);
      if (row) { created.push(row); await audit(req, 'collector.source_add', 'job_source', row.id, { ...b, identifier: id }); } else existing.push(id);
    }
    return res.status(201).json({ sources: created, existing });
  }
  if (ids.length === 1) b.identifier = ids[0];
  const row = await em.one(
    `INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, requires_review, interval_hours, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [b.name, b.kind, b.identifier.trim(), b.config, b.termsNote || null, b.enabled, b.requiresReview, b.intervalHours, req.admin.id],
  ).catch(e => { if (e.code === '23505') throw conflict('That source is already on the list.'); throw e; });
  await audit(req, 'collector.source_add', 'job_source', row.id, b);
  res.status(201).json({ source: row });
});

r.put('/sources/:id', async (req, res) => {
  const b = parse(sourceSchema, req.body);
  await checkZips(b.config.zips);
  const before = await em.one('SELECT * FROM job_sources WHERE id=$1', [Number(req.params.id) || 0]);
  if (!before) throw notFound('Source not found.');
  if (b.kind === 'smartrecruiters') {
    const ids = srIds(b.identifier);
    if (ids.length !== 1) throw badRequest('A saved source is one SmartRecruiters company. Add other companies as new sources.', { identifier: 'Enter one company identifier.' });
    b.identifier = ids[0];
  }
  const row = await em.one(
    `UPDATE job_sources SET name=$2, kind=$3, identifier=$4, config=$5, terms_note=$6, enabled=$7, requires_review=$8, interval_hours=$9,
        consecutive_failures = CASE WHEN $7 AND NOT enabled THEN 0 ELSE consecutive_failures END,
        next_run_at = CASE WHEN $7 AND NOT enabled THEN now() ELSE next_run_at END, updated_at=now()
      WHERE id=$1 RETURNING *`,
    [before.id, b.name, b.kind, b.identifier.trim(), b.config, b.termsNote || null, b.enabled, b.requiresReview, b.intervalHours],
  ).catch(e => { if (e.code === '23505') throw conflict('That source is already on the list.'); throw e; });
  await audit(req, 'collector.source_update', 'job_source', row.id, { before: { name: before.name, enabled: before.enabled, identifier: before.identifier }, after: b });
  res.json({ source: row });
});

// ---------- Upload keys for browser extensions ----------
/** A new upload key for an extension source, made by any admin who can change Job collection. Shown once; only its hash is kept, and it replaces the previous key. */
const newKey = () => `sjx_${randomToken(32)}`;
const site = () => config.appUrl.replace(/\/$/, '');
/** What a person pastes into their extension: the site and the upload key in one line. */
const connectionCode = key => `${new URL(site()).origin}#${key}`;

/**
 * A connection for another person: a source and an upload key of their own, so each can be seen and switched off
 * without touching the others. The source's public name stays the extension's; the person is in config, for admins.
 */
r.post('/extensions/:ext/connections', async (req, res) => {
  const ext = req.params.ext;
  if (!EXTENSIONS.includes(ext)) throw notFound('Extension not found.');
  const b = parse(z.object({ person: zReqText(80, 'Enter the name of the person.'), termsNote: zText(1000).nullable().optional() }), req.body);
  const base = await em.one("SELECT terms_note FROM job_sources WHERE kind='extension' AND identifier=$1", [ext]);
  const termsNote = base?.terms_note || b.termsNote;
  if (!termsNote) throw badRequest('Say why collecting from this source is permitted.', { termsNote: 'Say why collecting is permitted.' });
  if (await em.one("SELECT 1 FROM job_sources WHERE kind='extension' AND split_part(identifier, ':', 1)=$1 AND lower(config->>'person')=lower($2)", [ext, b.person])) {
    throw conflict(`${b.person} already has a connection. Use "New code" next to it, or add another name.`, { person: 'This name is already used.' });
  }
  const key = newKey(), info = EXTENSION_INFO[ext];
  const source = await em.tx(async c => {
    const s = (await c.query(
      `INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, requires_review, interval_hours, created_by)
       VALUES ($1,'extension',$2,$3,$4,true,true,24,$5) RETURNING id, name, identifier`,
      [info.name, `${ext}:${sha256(randomToken()).slice(0, 8)}`, { ...info.config, person: b.person }, termsNote, req.admin.id])).rows[0];
    await c.query('INSERT INTO ingest_keys (source_id, key_hash, key_hint, created_by) VALUES ($1,$2,$3,$4)', [s.id, sha256(key), key.slice(-4), req.admin.id]);
    return s;
  });
  await audit(req, 'collector.connection_add', 'job_source', String(source.id), { person: b.person, extension: ext, hint: key.slice(-4) });
  res.status(201).json({ source, code: connectionCode(key) });
});
/** Switch one extension connection off or on. Uploads with its key are refused while it is off. */
r.patch('/sources/:id/enabled', async (req, res) => {
  const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
  const row = await em.one("UPDATE job_sources SET enabled=$2, updated_at=now() WHERE id=$1 AND kind='extension' AND (terms_note IS NOT NULL OR NOT $2) RETURNING id, enabled", [Number(req.params.id) || 0, enabled]);
  if (!row) throw notFound('Connection not found, or it has no note saying why collecting is permitted.');
  await audit(req, 'collector.connection_switch', 'job_source', String(row.id), { enabled });
  res.json(row);
});

r.post('/sources/:id/upload-key', async (req, res) => {
  const s = await em.one("SELECT id, name FROM job_sources WHERE id=$1 AND kind='extension'", [Number(req.params.id) || 0]);
  if (!s) throw notFound('Extension source not found.');
  const key = newKey();
  await em.query(
    `INSERT INTO ingest_keys (source_id, key_hash, key_hint, created_by) VALUES ($1,$2,$3,$4)
     ON CONFLICT (source_id) DO UPDATE SET key_hash=EXCLUDED.key_hash, key_hint=EXCLUDED.key_hint, created_by=EXCLUDED.created_by, created_at=now(), last_used_at=NULL`,
    [s.id, sha256(key), key.slice(-4), req.admin.id]);
  await audit(req, 'collector.upload_key', 'job_source', String(s.id), { hint: key.slice(-4) });
  res.status(201).json({ key, endpoint: `${site()}/api/ingest/jobs`, websiteUrl: site(), code: connectionCode(key) });
});
r.delete('/sources/:id/upload-key', requireSuperAdmin, async (req, res) => {
  const row = await em.one('DELETE FROM ingest_keys WHERE source_id=$1 RETURNING source_id', [Number(req.params.id) || 0]);
  if (!row) throw notFound('This source has no upload key.');
  await audit(req, 'collector.upload_key_revoke', 'job_source', String(row.source_id));
  res.json({ ok: true });
});

// ---------- Care jobs feed (CareJobs.Now) ----------
/** Last successful fetch, the last run's counts and the open care jobs by type. */
r.get('/carejobs', async (_req, res) => {
  res.json(await careFeedStatus());
});

/**
 * "Fetch Care Jobs Now": starts a fetch in the background (it can take a few minutes) and answers at once; the page
 * then asks for /carejobs until the run has finished. Only one fetch runs at a time.
 */
r.post('/carejobs/fetch', async (req, res) => {
  const now = await careFeedStatus();
  if (!now.installed) throw badRequest('The CareJobs.Now source is missing. Run the database migrations.');
  if (now.running) throw conflict('A fetch is already running. Its result will show here when it ends.');
  await audit(req, 'collector.carejobs_fetch', 'job_source', String(now.sourceId));
  background(() => runCareFeed({ trigger: 'manual', deadlineMs: config.onVercel ? 270_000 : null }), 'care jobs fetch');
  res.status(202).json({ ok: true, started: true });
});

/** Run a source at the next collector run (the collector runs on a schedule; see collector/README.md). */
r.post('/sources/:id/run', async (req, res) => {
  const feed = await em.one("SELECT id FROM job_sources WHERE id=$1 AND kind='xml_feed' AND enabled", [Number(req.params.id) || 0]);
  if (feed) {
    // The care jobs feed is read by this server, not the Python collector.
    await audit(req, 'collector.carejobs_fetch', 'job_source', String(feed.id));
    background(() => runCareFeed({ trigger: 'manual', deadlineMs: config.onVercel ? 270_000 : null }), 'care jobs fetch');
    return res.json({ ok: true, started: true });
  }
  if (await em.one("SELECT 1 FROM job_sources WHERE id=$1 AND kind='extension'", [Number(req.params.id) || 0])) {
    throw badRequest('This source receives jobs from the browser extension: start a run in the extension.');
  }
  // Sources are run in order of next_run_at, so a source due "now" would wait behind every overdue one: put it
  // ahead of them all, as "Run next" promises.
  const row = await em.one("UPDATE job_sources SET next_run_at=LEAST(now(), (SELECT min(next_run_at) FROM job_sources) - interval '1 second'), consecutive_failures=0, updated_at=now() WHERE id=$1 AND enabled RETURNING id, name", [Number(req.params.id) || 0]);
  if (!row) throw notFound('Enabled source not found.');
  await em.query(`UPDATE collection_settings SET value = jsonb_set(value, '{run_requested_at}', to_jsonb(now())), updated_at=now() WHERE key='collection'`);
  await audit(req, 'collector.source_run', 'job_source', row.id);
  res.json({ ok: true, queued: true });
});

// ---------- History ----------
r.get('/runs', async (req, res) => {
  const where = [], params = [];
  if (req.query.source) { params.push(Number(req.query.source) || 0); where.push(`r.source_id=$${params.length}`); }
  if (['success', 'partial', 'failed', 'running'].includes(req.query.status)) { params.push(req.query.status); where.push(`r.status=$${params.length}`); }
  res.json({ results: await em.many(
    `SELECT r.*, s.name AS source_name, s.kind AS source_kind, extract(epoch FROM (r.finished_at - r.started_at))::int AS seconds
       FROM collection_runs r LEFT JOIN job_sources s ON s.id=r.source_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.started_at DESC LIMIT 150`, params) });
});
r.get('/errors', async (req, res) => {
  const run = Number(req.query.run) || null;
  res.json({ results: await em.many(
    `SELECT e.*, s.name AS source_name FROM collection_errors e LEFT JOIN job_sources s ON s.id=e.source_id
      WHERE ($1::bigint IS NULL OR e.run_id=$1) ORDER BY e.created_at DESC LIMIT 200`, [run]) });
});
r.get('/duplicates', async (_req, res) => {
  res.json({ results: await em.many(
    `SELECT d.*, s.name AS source_name, j.title AS kept_title, j.company_name AS kept_company, js.name AS kept_source
       FROM job_duplicates d JOIN job_sources s ON s.id=d.source_id JOIN jobs j ON j.id=d.duplicate_of LEFT JOIN job_sources js ON js.id=j.source_id
      ORDER BY d.detected_at DESC LIMIT 200`) });
});

// ---------- Imported listings and moderation ----------
const LISTING_FILTERS = {
  held: "j.status='pending_approval'",
  active: "j.status='published' AND j.verification_status IN ('active','unverified')",
  suspicious: "cardinality(j.suspicious_reasons) > 0 AND j.status IN ('published','pending_approval')",
  expired: "(j.status='expired' OR j.verification_status IN ('unavailable','expired'))",
  rejected: "j.status='rejected'",
  noplace: "(j.location_id IS NULL AND j.status='pending_approval')",
  all: 'true',
};
/** The WHERE of the Imported listings view (filter, source, title or company); adds its values to params. */
function listingWhere(m, params) {
  const filter = LISTING_FILTERS[m.filter] ? m.filter : 'held';
  const where = ["j.source_type='aggregated'", LISTING_FILTERS[filter]];
  if (m.source) { params.push(Number(m.source) || 0); where.push(`j.source_id=$${params.length}`); }
  if (m.q) { params.push(String(m.q).slice(0, 80).replace(/[%_\\]/g, '')); where.push(`(j.title ILIKE '%'||$${params.length}||'%' OR j.company_name ILIKE '%'||$${params.length}||'%')`); }
  return { filter, where };
}
/** At most this many listings are approved or rejected in one go ("Select all that match"). */
export const BULK_MAX = 2000;

r.get('/jobs', async (req, res) => {
  const { pageSize, offset } = paging(req.query, 100);
  const params = [pageSize, offset];
  const { filter, where } = listingWhere(req.query, params);
  const rows = await em.many(
    `SELECT j.id, j.title, j.company_name, j.status, j.category, j.care_category, j.verification_status, j.verification_note, j.suspicious_reasons,
            j.application_url, j.original_job_url, j.posted_at, j.last_seen_at, j.last_verified_at, j.expires_at, j.moderation_note, j.created_at,
            j.pay_min, j.pay_max, j.pay_unit, left(j.description, 3000) AS description, s.name AS source_name, l.city, l.state, l.zip,
            j.listed_city, j.listed_state, (j.location_id IS NULL) AS needs_place,
            count(*) OVER ()::int AS total_count
       FROM jobs j JOIN job_sources s ON s.id=j.source_id LEFT JOIN locations l ON l.id=j.location_id
      WHERE ${where.join(' AND ')} ORDER BY j.created_at DESC LIMIT $1 OFFSET $2`, params);
  // Listings without a ZIP: the city's common ZIP, chosen by default when they are approved.
  const defaults = new Map();
  for (const x of rows.filter(r => r.needs_place)) {
    const k = `${x.listed_city}|${x.listed_state}`;
    if (!defaults.has(k)) defaults.set(k, await defaultZipFor(x.listed_city, x.listed_state).catch(() => null));
  }
  res.json({ filter, total: rows[0]?.total_count ?? 0, results: rows.map(({ total_count, ...x }) => ({
    ...x, description: htmlToText(x.description).slice(0, 600),
    ...(x.needs_place ? { default_zip: defaults.get(`${x.listed_city}|${x.listed_state}`) || null } : {}),
  })) });
});

/** ZIP codes that may fit a listing whose city is not in the ZIP list ("Flatiron, NY", "North Brunswick Township, NJ"):
 *  same state, and a city name that starts with the listing's (or its first word), largest-sounding first. */
r.get('/zip-suggest', async (req, res) => {
  const state = String(req.query.state || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) return res.json({ results: [] });
  const city = String(req.query.city || '').replace(/\b(township|twp|village|borough|city of|town of)\b/gi, ' ').replace(/[^A-Za-z .'-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  const words = city.split(' ').filter(w => w.length > 2);
  const tries = [...new Set([city, words.slice(0, 2).join(' '), words[0] || ''].filter(Boolean))];
  let rows = [];
  for (const t of tries) {
    // Each city's common ZIP (the one nearest the middle of its ZIPs, as the collector uses for a known city) comes
    // first and is marked main; the closest name match first of all. The first result is the default choice.
    rows = await db.website.many(
      `WITH c AS (SELECT zip, city, state, lat, lng FROM zip_codes WHERE state=$1 AND lower(city) LIKE lower($2)||'%'),
            m AS (SELECT city, avg(lat) AS lat, avg(lng) AS lng FROM c GROUP BY city),
            r AS (SELECT c.zip, c.city, c.state, row_number() OVER (PARTITION BY c.city ORDER BY (c.lat-m.lat)^2 + (c.lng-m.lng)^2) AS n
                    FROM c JOIN m ON m.city=c.city)
       SELECT zip, city, state, (n = 1) AS main FROM r
        ORDER BY (lower(city)=lower($2)) DESC, (n = 1) DESC, length(city), city, n LIMIT 12`, [state, t]);
    if (rows.length) break;
  }
  const def = await defaultZipFor(req.query.city, state).catch(() => null);
  const results = def ? [{ zip: def.zip, city: def.city, state: def.state, main: true, default: true, via: def.via }, ...rows.filter(x => x.zip !== def.zip)] : rows;
  res.json({ results: results.slice(0, 12) });
});

/** Approve or reject many listings at once (the ticked rows on Imported listings). Same rules as one at a time. */
r.post('/jobs/moderate-many', async (req, res) => {
  const b = parse(z.object({
    // The ticked rows, or every listing that matches the view shown ("Select all that match").
    ids: z.array(z.string().regex(/^[0-9a-f-]{36}$/i)).min(1).max(200).optional(),
    match: z.object({ filter: z.string().max(20), source: z.union([z.string(), z.number()]).optional(), q: z.string().max(80).optional() }).optional(),
    action: z.enum(['approve', 'reject']),
    note: zText(500).optional(),
  }).refine(x => x.ids || x.match, { message: 'Choose the listings.', path: ['ids'] }), req.body);
  if (b.action === 'reject' && !b.note) throw badRequest('Give a reason. It is kept in the audit log.', { note: 'Required.' });
  let ids = [...new Set(b.ids || [])];
  if (b.match) {
    const params = [BULK_MAX];
    const { where } = listingWhere(b.match, params);
    ids = (await em.many(`SELECT j.id FROM jobs j WHERE ${where.join(' AND ')} ORDER BY j.created_at DESC LIMIT $1`, params)).map(x => x.id);
    if (!ids.length) return res.json({ ok: true, changed: 0, skipped: 0, placed: 0, ids: [] });
  }
  const placed = [];
  if (b.action === 'approve') {
    const unplaced = await em.many("SELECT id, listed_city, listed_state FROM jobs WHERE id = ANY($1::uuid[]) AND source_type='aggregated' AND status='pending_approval' AND location_id IS NULL", [ids]);
    const zips = new Map();   // one look-up per city
    for (const j of unplaced) {
      const k = `${j.listed_city}|${j.listed_state}`;
      if (!zips.has(k)) zips.set(k, await defaultZipFor(j.listed_city, j.listed_state).catch(() => null));
      const d = zips.get(k);
      if (d) placed.push({ id: j.id, zip: d.zip });
    }
  }
  // Approve: only listings waiting for approval. Reject: any listing not already rejected.
  const done = await em.tx(async c => {
    for (const x of placed) {
      const loc = await createLocation(c, { zip: x.zip });
      await c.query('UPDATE jobs SET location_id=$2 WHERE id=$1 AND location_id IS NULL', [x.id, loc]);
    }
    const rows = (await c.query(
      `UPDATE jobs j SET status = $2::job_status, moderation_note = $3, updated_at = now(),
              published_at = CASE WHEN $2::job_status = 'published' THEN coalesce(j.published_at, now()) ELSE j.published_at END,
              suspicious_reasons = CASE WHEN $2::job_status = 'published' THEN '{}' ELSE j.suspicious_reasons END
         FROM (SELECT id, status AS old FROM jobs WHERE id = ANY($1::uuid[]) AND source_type = 'aggregated'
                 AND (CASE WHEN $2::job_status = 'published' THEN status = 'pending_approval' AND location_id IS NOT NULL ELSE status <> 'rejected' END) FOR UPDATE) x
        WHERE j.id = x.id RETURNING j.id, x.old`, [ids, b.action === 'approve' ? 'published' : 'rejected', b.note || null])).rows;
    if (rows.length) {
      await c.query(
        `INSERT INTO job_status_history (job_id, from_status, to_status, changed_by, note)
         SELECT x.id, x.old::job_status, $2::job_status, $3, $4 FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, old text)`,
        [JSON.stringify(rows), b.action === 'approve' ? 'published' : 'rejected', req.admin.id, b.note || `admin: ${b.action} (bulk)`]);
    }
    return rows;
  });
  if (done.length) await audit(req, `collector.listing_${b.action}_bulk`, 'job', null, { count: done.length, ids: done.map(r => r.id), note: b.note, ...(b.match ? { allMatching: b.match } : {}), ...(placed.length ? { placedWithDefaultZip: placed } : {}) });
  res.json({ ok: true, changed: done.length, skipped: ids.length - done.length, placed: placed.length, ids: done.map(r => r.id) });
});

r.post('/jobs/:id/moderate', async (req, res) => {
  const b = parse(z.object({ action: z.enum(['approve', 'reject', 'expire', 'restore']), note: zText(500).optional(),
    zip: z.string().regex(/^\d{5}$/, 'Enter a 5-digit ZIP code.').optional(),
    // More ZIPs for the same listing (a town with two common ZIPs): it is shown at each one.
    alsoZips: z.array(z.string().regex(/^\d{5}$/, 'Enter 5-digit ZIP codes.')).max(4).optional() }), req.body);
  const j = await em.one("SELECT id, status, title, verification_status, location_id, listed_city, listed_state FROM jobs WHERE id=$1 AND source_type='aggregated'", [req.params.id]).catch(() => null);
  if (!j) throw notFound('Listing not found.');
  if (b.action !== 'approve' && b.action !== 'restore' && !b.note) throw badRequest('Give a reason. It is kept in the audit log.', { note: 'Required.' });
  const to = { approve: 'published', restore: 'published', reject: 'rejected', expire: 'expired' }[b.action];
  if (b.action === 'approve' && j.status !== 'pending_approval') throw badRequest('Only held listings can be approved.');
  // A listing saved without a location (no ZIP found for its city) goes live only with a ZIP: then it is on the map.
  const placeIt = !j.location_id && (b.action === 'approve' || b.action === 'restore');
  if (placeIt && !b.zip) throw badRequest(`Choose the ZIP code for ${j.listed_city || 'this listing'}${j.listed_state ? `, ${j.listed_state}` : ''} so it can go on the map.`, { zip: 'Required.' });
  await em.tx(async c => {
    if (placeIt) {
      const loc = await createLocation(c, { zip: b.zip });
      await c.query('UPDATE jobs SET location_id=$2 WHERE id=$1', [j.id, loc]);
      for (const zip of [...new Set(b.alsoZips || [])].filter(x => x !== b.zip)) {
        const more = await createLocation(c, { zip });
        await c.query('INSERT INTO job_places (job_id, location_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [j.id, more]);
      }
    }
    await c.query(
      `UPDATE jobs SET status=$2::job_status, moderation_note=$3, updated_at=now(),
          published_at = CASE WHEN $2::job_status='published' THEN coalesce(published_at, now()) ELSE published_at END,
          verification_status = CASE WHEN $4 THEN 'active' WHEN $2::job_status='expired' THEN 'expired' ELSE verification_status END,
          suspicious_reasons = CASE WHEN $5 THEN '{}' ELSE suspicious_reasons END
        WHERE id=$1`, [j.id, to, b.note || null, b.action === 'restore', b.action === 'approve']);
    await c.query('INSERT INTO job_status_history (job_id, from_status, to_status, changed_by, note) VALUES ($1,$2,$3,$4,$5)', [j.id, j.status, to, req.admin.id, b.note || `admin: ${b.action}`]);
  });
  if (placeIt && b.alsoZips?.length) jobPlacesChanged();
  await audit(req, `collector.listing_${b.action}`, 'job', j.id, { note: b.note, title: j.title, ...(placeIt ? { zip: b.zip, ...(b.alsoZips?.length ? { alsoZips: b.alsoZips } : {}), listedPlace: `${j.listed_city || ''}, ${j.listed_state || ''}` } : {}) });
  res.json({ ok: true, status: to });
});

// ---------- Categories ----------
const categorySchema = z.object({
  name: zReqText(60, 'Enter a name.'),
  keywords: z.array(z.string().trim().toLowerCase().min(2).max(60)).max(80).default([]),
  enabled: z.boolean().default(true),
  sort: z.number().int().min(0).max(1000).default(100),
});
r.post('/categories', async (req, res) => {
  const b = parse(categorySchema.extend({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'Lowercase letters, numbers and dashes.') }), req.body);
  const row = await em.one('INSERT INTO job_categories (slug, name, keywords, enabled, sort) VALUES ($1,$2,$3,$4,$5) RETURNING *', [b.slug, b.name, b.keywords, b.enabled, b.sort])
    .catch(e => { if (e.code === '23505') throw conflict('A category with that id exists.'); throw e; });
  await audit(req, 'collector.category_add', 'job_category', row.slug, b);
  res.status(201).json({ category: row });
});
r.put('/categories/:slug', async (req, res) => {
  const b = parse(categorySchema, req.body);
  const row = await em.one('UPDATE job_categories SET name=$2, keywords=$3, enabled=$4, sort=$5, updated_at=now() WHERE slug=$1 RETURNING *', [req.params.slug, b.name, b.keywords, b.enabled, b.sort]);
  if (!row) throw notFound('Category not found.');
  await audit(req, 'collector.category_update', 'job_category', row.slug, b);
  res.json({ category: row });
});

// ---------- Company registry (Greenhouse and Lever boards) ----------
// The collector also finds boards on its own (collector/discovery.py) and re-checks every company weekly.
const BOARD_ID = /^[A-Za-z0-9_-]{2,80}$/;
/** "boards.greenhouse.io/acme/jobs/1" or "acme" -> "acme". */
const boardId = (v, host) => {
  const s = String(v || '').trim();
  if (!s) return null;
  const m = s.match(host === 'greenhouse' ? /greenhouse\.io\/(?:embed\/[^?]*\?(?:.*&)?for=)?([A-Za-z0-9_-]+)/i : /lever\.co\/([A-Za-z0-9_-]+)/i);
  return m ? m[1] : s;
};
const COMPANY_SQL = `SELECT c.*, gs.enabled AS greenhouse_enabled, ls.enabled AS lever_enabled,
    (SELECT count(*)::int FROM jobs j WHERE j.source_id IN (c.greenhouse_source_id, c.lever_source_id) AND j.status='published') AS active_jobs
  FROM companies c LEFT JOIN job_sources gs ON gs.id=c.greenhouse_source_id LEFT JOIN job_sources ls ON ls.id=c.lever_source_id`;

r.get('/companies', async (req, res) => {
  const { pageSize, offset } = paging(req.query, 100);
  const where = [], params = [pageSize, offset];
  if (req.query.q) { params.push(String(req.query.q).slice(0, 80).replace(/[%_\\]/g, '')); where.push(`(c.company_name ILIKE '%'||$${params.length}||'%' OR c.greenhouse_board_token ILIKE '%'||$${params.length}||'%' OR c.lever_site_identifier ILIKE '%'||$${params.length}||'%')`); }
  if (['manual', 'discovered'].includes(req.query.type)) { params.push(req.query.type); where.push(`c.source_type=$${params.length}`); }
  if (req.query.status === 'active') where.push('c.is_active');
  if (req.query.status === 'off') where.push('NOT c.is_active');
  if (['valid', 'not_found', 'error', 'pending'].includes(req.query.status)) { params.push(req.query.status); where.push(`c.check_status=$${params.length}`); }
  const rows = await em.many(`SELECT *, count(*) OVER ()::int AS total_count FROM (${COMPANY_SQL}) c ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY c.is_active DESC, c.active_jobs DESC NULLS LAST, c.company_name LIMIT $1 OFFSET $2`, params);
  const checks = await em.one(`SELECT count(*)::int AS tried, count(*) FILTER (WHERE found)::int AS found, max(checked_at) AS last FROM company_board_checks`);
  res.json({ total: rows[0]?.total_count ?? 0, checks, results: rows.map(({ total_count, ...x }) => x) });
});

r.post('/companies', async (req, res) => {
  const b = parse(z.object({
    companyName: zReqText(160, 'Enter the company name.'),
    greenhouse: z.string().trim().max(300).optional(),
    lever: z.string().trim().max(300).optional(),
    website: z.string().trim().url('Enter a full address, starting with https://.').max(300).optional().or(z.literal('')),
  }), req.body);
  const gh = boardId(b.greenhouse, 'greenhouse'), lv = boardId(b.lever, 'lever');
  if (!gh && !lv) throw badRequest('Enter a Greenhouse board token or a Lever site name.', { greenhouse: 'Enter at least one board.' });
  for (const [k, v] of [['greenhouse', gh], ['lever', lv]]) if (v && !BOARD_ID.test(v)) throw badRequest('That board name is not valid.', { [k]: 'Letters, numbers, "-" and "_" only, for example "acme" from boards.greenhouse.io/acme.' });
  // Validate each board through its public API now; a network problem leaves it "pending" for the collector to re-check.
  const checks = {};
  for (const [k, v] of [['greenhouse', gh], ['lever', lv]]) if (v) {
    checks[k] = await checkBoard(k, v);
    if (checks[k].found === false) throw badRequest(`There is no ${k === 'greenhouse' ? 'Greenhouse' : 'Lever'} job board called "${v}".`, { [k]: 'No such job board. Check the name in the company\'s job board address.' });
  }
  const ok = Object.values(checks).every(c => c.found);
  const company = await em.tx(async c => {
    const mk = async (kind, ident) => (await c.query(
      `INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, interval_hours, created_by)
       VALUES ($1,$2,$3,jsonb_build_object('company',$1::text,'specialOnly',true),$4,true,24,$5)
       ON CONFLICT (kind, identifier) DO UPDATE SET enabled=true, updated_at=now() RETURNING id`,
      [b.companyName, kind, ident, BOARD_TERMS[kind], req.admin.id])).rows[0].id;
    const ghSrc = gh && checks.greenhouse.found ? await mk('greenhouse', gh) : null;
    const lvSrc = lv && checks.lever.found ? await mk('lever', lv) : null;
    return (await c.query(
      `INSERT INTO companies (company_name, greenhouse_board_token, lever_site_identifier, website, source_type, check_status, check_note,
                              open_jobs, last_checked_at, greenhouse_source_id, lever_source_id, created_by)
       VALUES ($1,$2,$3,$4,'manual',$5,$6,$7,CASE WHEN $5='valid' THEN now() END,$8,$9,$10) RETURNING *`,
      [b.companyName, gh, lv, b.website || null, ok ? 'valid' : 'pending', ok ? null : Object.values(checks).find(x => x.error)?.error,
       Object.values(checks).reduce((n, x) => n + (x.jobs || 0), 0) || null, ghSrc, lvSrc, req.admin.id])).rows[0];
  }).catch(e => { if (e.code === '23505') throw conflict('That job board is already registered.'); throw e; });
  await audit(req, 'collector.company_add', 'company', company.id, { companyName: b.companyName, greenhouse: gh, lever: lv, status: company.check_status });
  res.status(201).json({ company, checks });
});

/** Remove: stop collecting the company's boards and close its open listings. The records are kept. */
r.delete('/companies/:id', async (req, res) => {
  const c = await em.one('SELECT * FROM companies WHERE id=$1', [Number(req.params.id) || 0]);
  if (!c) throw notFound('Company not found.');
  const srcs = [c.greenhouse_source_id, c.lever_source_id].filter(Boolean);
  const closed = await em.tx(async t => {
    await t.query('UPDATE companies SET is_active=false WHERE id=$1', [c.id]);
    if (!srcs.length) return 0;
    await t.query('UPDATE job_sources SET enabled=false, updated_at=now() WHERE id = ANY($1)', [srcs]);
    const rows = (await t.query(
      `UPDATE jobs SET status='expired', verification_status='unavailable', verification_note='Company removed from collection by an admin', updated_at=now()
        WHERE source_id = ANY($1) AND status IN ('published','pending_approval') RETURNING id, status`, [srcs])).rows;
    for (const j of rows) await t.query("INSERT INTO job_status_history (job_id, to_status, changed_by, note) VALUES ($1,'expired',$2,'company removed from collection')", [j.id, req.admin.id]);
    return rows.length;
  });
  await audit(req, 'collector.company_remove', 'company', c.id, { companyName: c.company_name, closedListings: closed });
  res.json({ ok: true, closed });
});

/** Turn a removed company back on: its boards are collected again at the next run (and re-checked). */
r.post('/companies/:id/activate', async (req, res) => {
  const c = await em.one("UPDATE companies SET is_active=true, check_status='pending' WHERE id=$1 RETURNING *", [Number(req.params.id) || 0]);
  if (!c) throw notFound('Company not found.');
  const srcs = [c.greenhouse_source_id, c.lever_source_id].filter(Boolean);
  if (srcs.length) await em.query('UPDATE job_sources SET enabled=true, next_run_at=now(), consecutive_failures=0, updated_at=now() WHERE id = ANY($1)', [srcs]);
  await audit(req, 'collector.company_activate', 'company', c.id, { companyName: c.company_name });
  res.json({ company: c });
});

// ---------- Global settings (Super Admin) ----------
/** Start the collector now (GitHub Actions workflow_dispatch). Super Admin only; refused while a run is queued or
 *  running, so repeated clicks cannot pile up runs. The token stays on the server. */
const gh = async (path, init = {}) => {
  const { token, repo } = config.collectorDispatch;
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init, signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'SkiledJob-admin', ...(init.headers || {}) },
  });
  return res;
};
r.get('/run-status', async (_req, res) => {
  const { token, workflow } = config.collectorDispatch;
  if (!token) return res.json({ configured: false });
  const g = await gh(`/actions/workflows/${workflow}/runs?per_page=1`).catch(() => null);
  if (!g?.ok) return res.json({ configured: true, error: 'GitHub did not answer.' });
  const run = (await g.json()).workflow_runs?.[0];
  res.json({ configured: true, run: run ? { status: run.status, conclusion: run.conclusion, event: run.event, started_at: run.run_started_at || run.created_at, updated_at: run.updated_at } : null });
});
r.post('/start-run', requireSuperAdmin, async (req, res) => {
  const { token, workflow, ref } = config.collectorDispatch;
  if (!token) throw badRequest('Starting a run from here is not set up yet: GITHUB_DISPATCH_TOKEN is missing on the server.');
  const g = await gh(`/actions/workflows/${workflow}/runs?per_page=5`).catch(() => null);
  if (g?.ok) {
    const busy = ((await g.json()).workflow_runs || []).find(x => x.status === 'queued' || x.status === 'in_progress' || x.status === 'pending');
    if (busy) throw conflict('A collection run is already in progress. It will finish within about 15 minutes.');
  }
  // "Collect all jobs now": every enabled source, due or not (the workflow's force input). Metered APIs (Jooble,
  // Bandana) still stop at their daily budgets, and each source keeps its backoff after failures.
  const d = await gh(`/actions/workflows/${workflow}/dispatches`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref, inputs: { force: true } }) }).catch(() => null);
  if (!d || d.status !== 204) throw badRequest(`GitHub refused to start the run${d ? ` (${d.status})` : ''}. Check that the token can run Actions on this repository.`);
  await audit(req, 'collector.run_start', 'collector', null, { via: 'github_actions', workflow, allSources: true });
  res.status(202).json({ ok: true });
});

r.put('/settings', requireSuperAdmin, async (req, res) => {
  const b = parse(z.object({
    enabled: z.boolean(),
    moderation: z.enum(['none', 'suspicious', 'all']),
    verify_batch: z.number().int().min(0).max(2000),
    stale_days: z.number().int().min(3).max(120),
    max_age_days: z.number().int().min(7).max(365),
    discovery: z.boolean().optional(),
    discovery_checks: z.number().int().min(0).max(200).optional(),
    special_pay_cap: z.number().min(10).max(200).optional(),
    quiet_board_hours: z.number().int().min(24).max(720).optional(),
  }), req.body);
  const before = await getSettings();
  const value = { ...before, ...b };
  await em.query("UPDATE collection_settings SET value=$1, updated_by=$2, updated_at=now() WHERE key='collection'", [value, req.admin.id]);
  await audit(req, 'collector.settings_update', 'collection_settings', 'collection', { before, after: value });
  res.json({ settings: value });
});

export default r;
