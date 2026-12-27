// Copies the collected job listings from the LIVE Employer project into this computer's Employer database, so the
// local site and Admin show the same jobs as skiledjob.com. One way only: the live database is opened read-only.
//
//   npm run pull-live-jobs
//
// Copied: job categories, job sources, and every job collected from the web (source_type 'aggregated') with its
// location. NOT copied: accounts, employer-posted jobs, applications, messages or any other personal data.
// Replaced locally: all job sources and collected jobs (and what belongs to them locally: collection runs, errors,
// duplicates, test applications to collected jobs). Jobs that employers posted on this computer are kept.
//
// Live connection: EMPLOYER_MIGRATION_DB_URL in server/.env.production. Local connection: EMPLOYER_MIGRATION_DB_URL
// (or EMPLOYER_DB_URL) in server/.env, and it must point at this computer (localhost), so it can never write to live.
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { SERVER_DIR } from '../src/config.js';

function readEnv(file) {
  const p = path.join(SERVER_DIR, file);
  if (!fs.existsSync(p)) throw new Error(`server/${file} is missing.`);
  return Object.fromEntries(fs.readFileSync(p, 'utf8').split(/\r?\n/)
    .filter(l => l.includes('=') && !l.trim().startsWith('#'))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^(["'])(.*)\1$/, '$2')]; }));
}
const hostOf = u => { try { return new URL(u).hostname; } catch { return ''; } };

const liveUrl = readEnv('.env.production').EMPLOYER_MIGRATION_DB_URL;
const localEnv = readEnv('.env');
const localUrl = localEnv.EMPLOYER_MIGRATION_DB_URL || localEnv.EMPLOYER_DB_URL;
if (!liveUrl) throw new Error('EMPLOYER_MIGRATION_DB_URL is not set in server/.env.production.');
if (!localUrl) throw new Error('EMPLOYER_MIGRATION_DB_URL is not set in server/.env.');
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostOf(localUrl))) {
  throw new Error('The local Employer connection in server/.env does not point at this computer; nothing was copied.');
}
if (hostOf(liveUrl) === hostOf(localUrl)) throw new Error('The live and local connections are the same database; nothing was copied.');

const live = new pg.Client({ connectionString: liveUrl, ssl: { rejectUnauthorized: false }, application_name: 'cjb-pull-live-jobs' });
const local = new pg.Client({ connectionString: localUrl, application_name: 'cjb-pull-live-jobs' });
const BATCH = 1000;

/** Columns both databases have (they can differ for a moment while a migration is applied to one of them). */
async function columns(table, except = []) {
  const q = `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND is_generated='NEVER'`;
  const [a, b] = await Promise.all([live.query(q, [table]), local.query(q, [table])]);
  const there = new Set(b.rows.map(r => r.column_name));
  return a.rows.map(r => r.column_name).filter(c => there.has(c) && !except.includes(c));
}
const list = cols => cols.map(c => `"${c}"`).join(', ');

async function main() {
  await live.connect();
  await local.connect();
  await live.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
  await local.query('SET search_path TO public, extensions');
  await live.query('SET search_path TO public, extensions');
  await live.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');   // one consistent snapshot of live

  const catCols = await columns('job_categories');
  const srcCols = await columns('job_sources');
  const locCols = await columns('locations', ['id']);
  const jobCols = await columns('jobs', ['location_id']);

  const cats = (await live.query(`SELECT ${list(catCols)} FROM job_categories`)).rows;
  const sources = (await live.query(`SELECT ${list(srcCols)} FROM job_sources ORDER BY id`)).rows;
  const { n: total } = (await live.query(`SELECT count(*)::int AS n FROM jobs WHERE source_type='aggregated'`)).rows[0];
  console.log(`Live: ${sources.length} sources, ${total} collected jobs. Copying...`);

  await local.query('BEGIN');
  try {
    // Categories: update or add (jobs refer to them by slug); local ones that live doesn't have are kept.
    await local.query(
      `INSERT INTO job_categories (${list(catCols)}) SELECT ${list(catCols)} FROM json_populate_recordset(null::job_categories, $1)
       ON CONFLICT (slug) DO UPDATE SET ${catCols.filter(c => c !== 'slug').map(c => `"${c}"=EXCLUDED."${c}"`).join(', ')}`,
      [JSON.stringify(cats)]);
    // Sources: replaced with live's, same ids. Deleting them also removes the local collected jobs, runs and errors.
    await local.query(`DELETE FROM jobs WHERE source_type='aggregated'`);
    await local.query('DELETE FROM job_sources');
    await local.query(
      `INSERT INTO job_sources (${list(srcCols)}) OVERRIDING SYSTEM VALUE
       SELECT ${list(srcCols)} FROM json_populate_recordset(null::job_sources, $1)`, [JSON.stringify(sources)]);
    await local.query(`SELECT setval(pg_get_serial_sequence('job_sources','id'), greatest((SELECT max(id) FROM job_sources), 1))`);

    // Jobs in batches, each with its location (locations get new local ids: local employer profiles use the same table).
    let done = 0, lastId = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const rows = (await live.query(
        `SELECT ${list(jobCols.map(c => c))}, j.location_id AS live_location_id
           FROM jobs j WHERE source_type='aggregated' AND id > $1 ORDER BY id LIMIT ${BATCH}`, [lastId])).rows;
      if (!rows.length) break;
      lastId = rows[rows.length - 1].id;
      const locIds = [...new Set(rows.map(r => r.live_location_id).filter(Boolean))];
      const locs = locIds.length ? (await live.query(`SELECT id, ${list(locCols)} FROM locations WHERE id = ANY($1)`, [locIds])).rows : [];
      const map = new Map();
      for (const l of locs) {
        const { id, ...rest } = l;
        const r = await local.query(
          `INSERT INTO locations (${list(locCols)}) SELECT ${list(locCols)} FROM json_populate_record(null::locations, $1) RETURNING id`,
          [JSON.stringify(rest)]);
        map.set(String(id), r.rows[0].id);
      }
      const out = rows.map(({ live_location_id, ...j }) => ({ ...j, location_id: live_location_id == null ? null : map.get(String(live_location_id)) ?? null }));
      const cols = [...jobCols, 'location_id'];
      await local.query(`INSERT INTO jobs (${list(cols)}) SELECT ${list(cols)} FROM json_populate_recordset(null::jobs, $1)`, [JSON.stringify(out)]);
      done += rows.length;
      process.stdout.write(`\r  ${done} / ${total} jobs`);
    }
    // Locations nothing uses any more (from the collected jobs that were replaced).
    const { rowCount: freed } = await local.query(
      `DELETE FROM locations l WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE location_id=l.id)
         AND NOT EXISTS (SELECT 1 FROM employer_profiles WHERE location_id=l.id)`);
    await local.query('COMMIT');
    console.log(`\nDone: ${sources.length} sources and ${done} collected jobs copied from live (${freed} unused local locations removed).`);
  } catch (e) {
    await local.query('ROLLBACK');
    throw e;
  } finally {
    await live.query('ROLLBACK').catch(() => {});
  }
}

main()
  .catch(e => { console.error('Copy failed, nothing was changed on this computer:', e.message); process.exitCode = 1; })
  .finally(async () => { await live.end().catch(() => {}); await local.end().catch(() => {}); });
