// Applies the SQL migrations of each Supabase project to that project only, then its RLS policies.
//   migrations/<project>/*.sql   in name order, each once, each in a transaction (tracked in schema_migrations)
//   migrations/rls.sql           every project, every run (idempotent)
//   migrations/<project>/rls_extra.sql  that project, every run (idempotent)
// Connects with <PROJECT>_MIGRATION_DB_URL (the project's owner connection), falling back to <PROJECT>_DB_URL.
// Usage: npm run migrate                    all four projects
//        npm run migrate -- admin website   only these
// NODE_ENV=test uses the *_DB_URL_TEST databases.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { SERVER_DIR, PROJECTS, config } from '../src/config.js';
import { sslFor } from '../src/db.js';

const DIR = path.join(SERVER_DIR, 'migrations');

async function migrateProject(project, { quiet }) {
  const url = config.projects[project].migrationUrl;
  if (!url) throw new Error(`No connection for the ${project} project. Set ${project.toUpperCase()}_MIGRATION_DB_URL (or ${project.toUpperCase()}_DB_URL) in server/.env.`);
  const client = new pg.Client({ connectionString: url, ssl: sslFor(url), application_name: 'cjb-migrate' });
  await client.connect();
  // PostGIS and citext live in the extensions schema (as on Supabase).
  await client.query('CREATE SCHEMA IF NOT EXISTS extensions');
  await client.query('SET search_path TO public, extensions');
  // Make it the default for this role too, so the backend finds PostGIS when it connects with this login.
  await client.query('ALTER ROLE CURRENT_USER SET search_path = public, extensions');
  const log = (...a) => { if (!quiet) console.log(`[${project}]`, ...a); };
  try {
    // Serialise concurrent runs against the same project.
    await client.query("SELECT pg_advisory_lock(hashtext('cjb-migrate'))");
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    const dir = path.join(DIR, project);
    const files = fs.readdirSync(dir).filter(f => /^\d+_.+\.sql$/.test(f)).sort();
    for (const f of files.filter(f => !done.has(f))) {
      try {
        await client.query('BEGIN');
        await client.query(fs.readFileSync(path.join(dir, f), 'utf8'));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await client.query('COMMIT');
        log('applied', f);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`[${project}] migration ${f} failed: ${e.message}`);
      }
    }
    for (const f of [path.join(DIR, 'rls.sql'), path.join(dir, 'rls_extra.sql')].filter(fs.existsSync)) {
      await client.query(fs.readFileSync(f, 'utf8'));
      log('applied', path.relative(DIR, f).replace(/\\/g, '/'));
    }
    log('up to date');
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('cjb-migrate'))").catch(() => {});
    await client.end();
  }
}

export async function migrate({ projects = PROJECTS, quiet = false } = {}) {
  for (const p of projects) await migrateProject(p, { quiet });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const only = process.argv.slice(2).filter(a => PROJECTS.includes(a));
  migrate({ projects: only.length ? only : PROJECTS })
    .then(() => process.exit(0))
    .catch(e => { console.error(e.message); process.exit(1); });
}
