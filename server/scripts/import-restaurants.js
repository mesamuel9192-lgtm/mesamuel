// Load every restaurant, café and fast-food place in the US into the Website project, from the Overture Maps
// Foundation's open places data (https://overturemaps.org, CDLA-Permissive-2.0). Run it again after a new monthly
// Overture release to refresh: each state's rows are replaced in one transaction, so pages keep working meanwhile.
//
// Usage: npm run import-restaurants                          latest release, whole US
//        npm run import-restaurants -- --state IL --state IN only these states
//        npm run import-restaurants -- --release 2026-12-16.0
//        npm run import-restaurants -- --after DE           resume: only states after DE (alphabetically)
//        npm run import-restaurants -- --file us.parquet     re-use a download (written by an earlier run)
//        ENV_FILE=.env.production npm run import-restaurants  into the live Website project
//
// Reads Overture's public S3 bucket with DuckDB (a dev dependency: npm install first). The download step reads
// a few GB over the network and takes several minutes; the US extract is kept in server/.cache/ for re-runs.
// Only open places with a name, a US address and an Overture confidence of at least 0.9 are kept (about 1.1 million;
// lower scores are mostly closed places and duplicates); permanently closed places are skipped.
// Connects like `npm run migrate`: WEBSITE_MIGRATION_DB_URL (the project's owner), falling back to WEBSITE_DB_URL.
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { SERVER_DIR, config } from '../src/config.js';
import { sslFor } from '../src/db.js';
import { toPlace, storePlaces, KIND_OF } from '../src/services/restaurants.js';

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const states = args.flatMap((a, i) => a === '--state' ? [String(args[i + 1] || '').toUpperCase()] : []);
const after = opt('--after')?.toUpperCase();
if ([...states, after ?? 'OK'].some(s => !/^[A-Z]{2}$/.test(s))) { console.error('--state takes a two-letter code, e.g. --state IL'); process.exit(1); }

let duck;
try { duck = await import('@duckdb/node-api'); } catch {
  console.error('This needs DuckDB: run npm install in server/ first.'); process.exit(1);
}
const inst = await duck.DuckDBInstance.create(':memory:');
const c = await inst.connect();
await c.run("INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2'; SET enable_progress_bar=false;");
const url = config.projects.website.migrationUrl;
if (!url) { console.error('Set WEBSITE_MIGRATION_DB_URL (or WEBSITE_DB_URL) first.'); process.exit(1); }
const web = new pg.Pool({ connectionString: url, ssl: sslFor(url), max: 2, idleTimeoutMillis: 5000, application_name: 'cjb-import-restaurants' });
// A connection the server or pooler drops while idle is replaced by the pool; don't crash on it.
web.on('error', e => console.error('(connection dropped:', e.message + ')'));
const q = s => `'${String(s).replace(/'/g, "''")}'`;

async function latestRelease() {
  const res = await fetch('https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/?list-type=2&prefix=release/&delimiter=/');
  if (!res.ok) throw new Error(`Could not list Overture releases (${res.status})`);
  const rel = [...(await res.text()).matchAll(/<Prefix>release\/([^/<]+)\/<\/Prefix>/g)].map(m => m[1]).filter(r => /^\d{4}-\d{2}-\d{2}\.\d+$/.test(r)).sort();
  if (!rel.length) throw new Error('No Overture releases found');
  return rel.at(-1);
}

// 1. The US extract: from --file, or downloaded once per release into server/.cache/.
const release = opt('--release') || await latestRelease();
if (!/^\d{4}-\d{2}-\d{2}\.\d+$/.test(release)) { console.error('--release looks like 2026-12-16.0'); process.exit(1); }
let file = opt('--file');
if (!file) {
  fs.mkdirSync(path.join(SERVER_DIR, '.cache'), { recursive: true });
  file = path.join(SERVER_DIR, '.cache', `overture-us-restaurants-${release}.parquet`);
}
if (!fs.existsSync(file)) {
  console.log(`Downloading US restaurants from Overture release ${release} (several minutes)...`);
  const t0 = Date.now();
  // Lower 48, Alaska and Hawaii, by bounding box first (cheap), then by address country.
  await c.run(`COPY (
    SELECT id, names.primary AS name, basic_category AS category, taxonomy.primary AS cuisine,
           addresses[1].freeform AS street, addresses[1].locality AS city,
           regexp_replace(upper(addresses[1].region), '^US-', '') AS state,
           addresses[1].postcode AS zip, phones[1] AS phone, websites[1] AS website,
           (bbox.ymin + bbox.ymax) / 2 AS lat, (bbox.xmin + bbox.xmax) / 2 AS lng
      FROM read_parquet(${q(`s3://overturemaps-us-west-2/release/${release}/theme=places/type=place/*`)})
     WHERE ((bbox.xmin BETWEEN -125 AND -66.9 AND bbox.ymin BETWEEN 24.4 AND 49.4)
         OR (bbox.xmin BETWEEN -170 AND -129 AND bbox.ymin BETWEEN 51 AND 71.5)
         OR (bbox.xmin BETWEEN -160.5 AND -154.5 AND bbox.ymin BETWEEN 18.8 AND 22.4))
       AND addresses[1].country = 'US' AND coalesce(operating_status, 'open') = 'open'
       AND basic_category IN (${Object.keys(KIND_OF).map(q).join(',')})
       AND names.primary IS NOT NULL AND confidence >= 0.9
  ) TO ${q(file)} (FORMAT parquet)`);
  console.log(`Downloaded in ${Math.round((Date.now() - t0) / 1000)} s.`);
}

// 2. State by state: replace that state's rows in one transaction.
const all = (await c.runAndReadAll(`SELECT state, count(*)::INTEGER AS n FROM read_parquet(${q(file)}) WHERE regexp_matches(state, '^[A-Z]{2}$') GROUP BY 1 ORDER BY 1`)).getRowObjects();
const todo = all.filter(s => (!states.length || states.includes(s.state)) && (!after || s.state > after));
let total = 0;
for (const { state, n } of todo) {
  const rows = (await c.runAndReadAll(`SELECT * FROM read_parquet(${q(file)}) WHERE state = ${q(state)}`))
    .getRowObjects().map(toPlace).filter(Boolean);
  for (let attempt = 1; ; attempt++) {
    const t = await web.connect();
    const quiet = () => {};
    t.on('error', quiet);
    try {
      await t.query('BEGIN');
      await t.query('DELETE FROM restaurants WHERE state = $1', [state]);
      for (let i = 0; i < rows.length; i += 1000) await storePlaces(rows.slice(i, i + 1000), t);
      await t.query('COMMIT');
      t.off('error', quiet);
      t.release();
      break;
    } catch (e) {
      await t.query('ROLLBACK').catch(() => {});
      t.off('error', quiet);
      t.release(true);
      // A dropped connection rolls the state back as a whole: try it again.
      if (attempt >= 3 || !/ECONNRESET|terminat|Connection|timeout/i.test(e.message)) throw e;
      console.log(`${state}: ${e.message}, trying again`);
      await new Promise(ok => setTimeout(ok, 5000 * attempt));
    }
  }
  total += rows.length;
  console.log(`${state}: ${rows.length} of ${n}`);
}
if (!states.length && !after) {
  // States that are no longer in the data at all.
  const keep = all.map(s => s.state);
  const gone = await web.query('DELETE FROM restaurants WHERE NOT (state = ANY($1))', [keep]);
  if (gone.rowCount) console.log(`Removed ${gone.rowCount} places from states no longer listed.`);
}
await web.query('ANALYZE restaurants');
console.log(`Done: ${total} restaurants stored from Overture release ${release}.`);
c.closeSync?.(); inst.closeSync?.();
await web.end();
