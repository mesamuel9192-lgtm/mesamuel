// Copies the jobs collected on THIS COMPUTER from one source (Bandana unless another is named) to the LIVE Employer
// project, so they appear on skiledjob.com. The opposite direction of pull-live-jobs.js.
//
//   npm run push-local-jobs                         shows what would be added; changes nothing
//   npm run push-local-jobs -- --yes                adds them to the live site
//   npm run push-local-jobs -- --source jooble      another source, by its identifier
//
// Only adds: no live job is edited, closed or deleted. Copied: open jobs (published, or waiting for review, and they
// keep that state) with their location. Left out: jobs live already has (same listing, same link, or same company,
// title and place). A listing live already has from this source is only marked as seen, so it does not go stale.
//
// Connections as in pull-live-jobs.js: live is EMPLOYER_MIGRATION_DB_URL in server/.env.production, local is
// EMPLOYER_MIGRATION_DB_URL (or EMPLOYER_DB_URL) in server/.env and must point at this computer.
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
const LOCAL = ['localhost', '127.0.0.1', '::1', '[::1]'];
const hostOf = u => { try { return new URL(u).hostname; } catch { return ''; } };
const list = cols => cols.map(c => `"${c}"`).join(', ');

const args = process.argv.slice(2);
const write = args.includes('--yes');
const at = args.indexOf('--source');
const identifier = at >= 0 ? args[at + 1] : 'bandana';

async function push(live, local) {
  const columns = async (table, except) => {
    const q = `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND is_generated='NEVER'`;
    const [a, b] = await Promise.all([local.query(q, [table]), live.query(q, [table])]);
    const there = new Set(b.rows.map(r => r.column_name));
    return a.rows.map(r => r.column_name).filter(c => there.has(c) && !except.includes(c));
  };
  // Sources have different ids in the two databases: match them by kind and identifier.
  const mine = (await local.query('SELECT id, kind, name FROM job_sources WHERE identifier=$1', [identifier])).rows;
  if (mine.length !== 1) throw new Error(`${mine.length || 'No'} local job source${mine.length > 1 ? 's' : ''} with the identifier "${identifier}".`);
  const [src] = mine;
  const theirs = (await live.query('SELECT id FROM job_sources WHERE kind=$1 AND identifier=$2', [src.kind, identifier])).rows[0];
  if (!theirs) throw new Error(`The live site has no "${src.name}" source. Run the migrations there first.`);

  const locCols = await columns('locations', ['id']);
  const jobCols = await columns('jobs', ['location_id', 'source_id']);
  const jobs = (await local.query(
    `SELECT ${list(jobCols)}, location_id AS local_location_id FROM jobs
      WHERE source_type='aggregated' AND source_id=$1 AND status IN ('published', 'pending_approval')
        AND (expires_at IS NULL OR expires_at > now()) ORDER BY id`, [src.id])).rows;

  const slugs = new Set((await live.query('SELECT slug FROM job_categories')).rows.map(r => r.slug));
  const count = { added: 0, waiting: 0, already: 0, duplicate: 0 };
  for (const { local_location_id, ...job } of jobs) {
    const same = await live.query(
      `UPDATE jobs SET last_seen_at = greatest(last_seen_at, $3::timestamptz) WHERE source_id=$1 AND external_identifier=$2 RETURNING id`,
      [theirs.id, job.external_identifier, job.last_seen_at]);
    if (same.rowCount) { count.already++; continue; }

    const loc = local_location_id == null ? null
      : (await local.query(`SELECT ${list(locCols)} FROM locations WHERE id=$1`, [local_location_id])).rows[0];
    const dupe = await live.query(
      `SELECT 1 FROM jobs j LEFT JOIN locations l ON l.id = j.location_id
        WHERE j.id = $1 OR (j.source_type = 'aggregated' AND j.status IN ('published', 'pending_approval')
          AND (j.original_job_url = $2 OR j.application_url = $3
            OR (lower(j.company_name) = lower($4) AND lower(j.title) = lower($5) AND lower(l.city) = lower($6) AND l.state = $7))) LIMIT 1`,
      [job.id, job.original_job_url, job.application_url, job.company_name, job.title, loc?.city ?? null, loc?.state ?? null]);
    if (dupe.rowCount) { count.duplicate++; continue; }

    const location_id = loc ? (await live.query(
      `INSERT INTO locations (${list(locCols)}) SELECT ${list(locCols)} FROM json_populate_record(null::locations, $1) RETURNING id`,
      [JSON.stringify(loc)])).rows[0].id : null;
    const row = { ...job, source_id: theirs.id, location_id, category: slugs.has(job.category) ? job.category : null };
    const cols = [...jobCols, 'source_id', 'location_id'];
    await live.query(`INSERT INTO jobs (${list(cols)}) SELECT ${list(cols)} FROM json_populate_record(null::jobs, $1)`, [JSON.stringify(row)]);
    await live.query(`INSERT INTO job_status_history (job_id, to_status, note) VALUES ($1, $2::job_status, 'collected')`, [job.id, job.status]);
    count.added++;
    if (job.status === 'pending_approval') count.waiting++;
  }
  console.log(`${src.name}: ${jobs.length} open jobs on this computer.`);
  console.log(`  ${count.added} ${write ? 'added to' : 'would be added to'} the live site${count.waiting ? ` (${count.waiting} of them wait for review in Admin)` : ''}`);
  console.log(`  ${count.already} already there, ${count.duplicate} skipped as duplicates`);
}

async function main() {
  if (!identifier || identifier.startsWith('--')) throw new Error('Name the source after --source, for example: --source bandana');
  const liveUrl = readEnv('.env.production').EMPLOYER_MIGRATION_DB_URL;
  const localEnv = readEnv('.env');
  const localUrl = localEnv.EMPLOYER_MIGRATION_DB_URL || localEnv.EMPLOYER_DB_URL;
  if (!liveUrl) throw new Error('EMPLOYER_MIGRATION_DB_URL is not set in server/.env.production.');
  if (!localUrl) throw new Error('EMPLOYER_MIGRATION_DB_URL is not set in server/.env.');
  if (!LOCAL.includes(hostOf(localUrl))) throw new Error('The local Employer connection in server/.env does not point at this computer.');
  if (LOCAL.includes(hostOf(liveUrl))) throw new Error('The live Employer connection in server/.env.production points at this computer.');

  const live = new pg.Client({ connectionString: liveUrl, ssl: { rejectUnauthorized: false }, application_name: 'cjb-push-local-jobs' });
  const local = new pg.Client({ connectionString: localUrl, application_name: 'cjb-push-local-jobs' });
  try {
    await Promise.all([live.connect(), local.connect()]);
    await Promise.all([live, local].map(c => c.query('SET search_path TO public, extensions')));
    await live.query('BEGIN');
    await push(live, local);
    // Without --yes the same steps run and are then undone, so the counts shown are the real ones.
    await live.query(write ? 'COMMIT' : 'ROLLBACK');
    console.log(write ? 'Done.' : 'Nothing was changed. To add them, run: npm run push-local-jobs -- --yes');
  } finally {
    await Promise.all([live.end().catch(() => {}), local.end().catch(() => {})]);   // an open transaction is rolled back
  }
}

main().catch(e => { console.error('Push failed, nothing was changed on the live site:', e.message); process.exitCode = 1; });
