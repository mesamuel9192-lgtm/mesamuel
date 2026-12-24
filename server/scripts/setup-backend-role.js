// Lets the backend sign in to each project as the restricted role `cjb_backend` (created by `npm run migrate`).
// Each project gets its OWN password, read from the environment, never from the command line:
//   JOBSEEKER_BACKEND_PASSWORD, EMPLOYER_BACKEND_PASSWORD, WEBSITE_BACKEND_PASSWORD, ADMIN_BACKEND_PASSWORD
// Then point <PROJECT>_DB_URL at that role (see README), and keep the owner connection only in
// <PROJECT>_MIGRATION_DB_URL for migrations.
// Usage: npm run setup-backend-role            (all projects)
//        npm run setup-backend-role -- admin   (one project)
import pg from 'pg';
import { PROJECTS, config } from '../src/config.js';
import { sslFor } from '../src/db.js';

const only = process.argv.slice(2).filter(a => PROJECTS.includes(a));
let failed = false;
for (const p of only.length ? only : PROJECTS) {
  const pw = process.env[`${p.toUpperCase()}_BACKEND_PASSWORD`];
  if (!pw || pw.length < 24) { console.error(`[${p}] set ${p.toUpperCase()}_BACKEND_PASSWORD (24+ random characters) first`); failed = true; continue; }
  const url = config.projects[p].migrationUrl;
  const c = new pg.Client({ connectionString: url, ssl: sslFor(url) });
  try {
    await c.connect();
    if (!(await c.query("SELECT 1 FROM pg_roles WHERE rolname='cjb_backend'")).rowCount) throw new Error('role cjb_backend does not exist yet: run npm run migrate first');
    // Identifiers can't be parameters; the password is passed as a literal safely quoted by the server.
    // Only LOGIN and PASSWORD are set: on Supabase the owner is not a superuser, and PostgreSQL refuses even
    // NOSUPERUSER/NOBYPASSRLS from a non-superuser. The role is created without them; check that instead.
    const { rows } = await c.query('SELECT format($$ALTER ROLE cjb_backend WITH LOGIN PASSWORD %L$$, $1::text) AS sql', [pw]);
    await c.query(rows[0].sql);
    const r = (await c.query("SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication FROM pg_roles WHERE rolname='cjb_backend'")).rows[0];
    const extra = Object.entries(r).filter(([, v]) => v).map(([k]) => k.replace(/^rol/, ''));
    if (extra.length) throw new Error(`cjb_backend has permissions it must not have (${extra.join(', ')}). Remove them in the Supabase SQL editor before going live.`);
    console.log(`[${p}] cjb_backend can now sign in`);
  } catch (e) {
    console.error(`[${p}] ${e.message}`); failed = true;
  } finally {
    await c.end().catch(() => {});
  }
}
process.exit(failed ? 1 : 0);
