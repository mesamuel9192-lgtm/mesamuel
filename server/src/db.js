import fs from 'node:fs';
import pg from 'pg';
import { attachDatabasePool } from '@vercel/functions';
import { config, PROJECTS } from './config.js';

// Return numbers, not strings, for numeric and bigint columns.
pg.types.setTypeParser(1700, v => (v === null ? null : parseFloat(v)));
pg.types.setTypeParser(20, v => (v === null ? null : parseInt(v, 10)));
// Keep DATE columns as 'YYYY-MM-DD' strings instead of shifting them through local time.
pg.types.setTypeParser(1082, v => v);

const isLocal = url => /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url || '');

/** TLS settings. Supabase requires encrypted connections; `verify` also checks the server certificate. */
export function sslFor(url) {
  const mode = config.db.ssl || (isLocal(url) ? 'off' : 'require');
  if (mode === 'off') return false;
  const ca = config.db.caFile ? fs.readFileSync(config.db.caFile, 'utf8') : undefined;
  return { rejectUnauthorized: mode === 'verify', ca };
}

/**
 * One client per Supabase project. Always pass user input through `params`, never string-concatenate it.
 * Projects never share a transaction: see docs/ARCHITECTURE.md for how cross-project work is kept consistent.
 */
function makeDb(name, url) {
  // PostGIS and citext live in the `extensions` schema (as on Supabase). The search_path is a per-role default
  // set by `npm run migrate` (and by rls.sql for cjb_backend), so no extra query is needed per connection.
  // On Vercel, instances are frozen and resumed (attachDatabasePool closes idle clients before a freeze). Idle
  // connections are kept 20 s there: opening a new TLS connection to a database in another region costs far more.
  // Elsewhere, idle connections are closed after 10 s and kept alive at the TCP level, so firewalls and VPN clients
  // that cut quiet connections don't leave dead ones in the pool.
  const pool = new pg.Pool({ connectionString: url, max: config.db.poolMax, ssl: sslFor(url), application_name: `cjb-${name}`,
    keepAlive: true, idleTimeoutMillis: config.onVercel ? 20_000 : 10_000 });
  pool.on('error', e => console.error(`[db:${name}] idle client error:`, e.message));
  // A pooled connection that was cut while idle fails on first use. Read-only statements are retried once on a fresh
  // connection; writes are not, since the server may already have applied them.
  const READ_ONLY = /^\s*(SELECT|SHOW)\b/i;
  const run = (text, params) => pool.query(text, params).catch(e => {
    if ((e.code === 'ECONNRESET' || /Connection terminated unexpectedly/.test(e.message)) && READ_ONLY.test(text)) return pool.query(text, params);
    throw e;
  });
  if (config.onVercel) attachDatabasePool(pool);
  const db = {
    name,
    pool,
    query: (text, params) => run(text, params),
    one: async (text, params) => (await run(text, params)).rows[0] || null,
    many: async (text, params) => (await run(text, params)).rows,
    /** Run fn(client) in a transaction on this project only. */
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
  return db;
}

/** db.jobseeker, db.employer, db.website, db.admin */
export const db = Object.fromEntries(PROJECTS.map(p => [p, makeDb(p, config.projects[p].dbUrl)]));

/** The two projects that hold member accounts (each has users, sessions, notifications and an outbox). */
export const PROJECTS_WITH_USERS = ['jobseeker', 'employer'];

/** The project that holds a member's account. */
export const userDb = role => {
  if (role === 'caregiver') return db.jobseeker;
  if (role === 'employer') return db.employer;
  throw new Error(`No user project for role ${role}`);
};

export async function pingAll() {
  const out = {};
  await Promise.all(PROJECTS.map(async p => {
    try { await db[p].query('SELECT 1'); out[p] = true; } catch (e) { out[p] = e.message; }
  }));
  return out;
}

export const closeAll = () => Promise.all(PROJECTS.map(p => db[p].pool.end().catch(() => {})));
