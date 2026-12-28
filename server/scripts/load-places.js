// Loads US populated places (cities, towns, townships, neighbourhoods) into the Website project (geo_places).
// Source: the GeoNames gazetteer (https://download.geonames.org/export/dump/US.zip), licensed CC BY 4.0.
// Only populated places are kept; historical, abandoned and destroyed places are left out.
// Usage: npm run places            (or: npm run places -- path/to/US.zip to use a file you downloaded)
import fs from 'node:fs';
import AdmZip from 'adm-zip';
import pg from 'pg';
import { config } from '../src/config.js';
import { sslFor } from '../src/db.js';

// A setup task: uses the owner connection (WEBSITE_MIGRATION_DB_URL, or WEBSITE_DB_URL if that is not set).
const ownerUrl = config.projects.website.migrationUrl;
if (!ownerUrl) { console.error('Set WEBSITE_MIGRATION_DB_URL (or WEBSITE_DB_URL) first.'); process.exit(1); }
const pool = new pg.Pool({ connectionString: ownerUrl, ssl: sslFor(ownerUrl), max: 1 });

const URL_ = 'https://download.geonames.org/export/dump/US.zip';
const SKIP = new Set(['PPLH', 'PPLQ', 'PPLW', 'PPLCH']); // historical, abandoned, destroyed

async function getBuffer() {
  const local = process.argv[2];
  if (local) return fs.readFileSync(local);
  console.log('Downloading', URL_, '(about 70 MB)');
  const res = await fetch(URL_);
  if (!res.ok) throw new Error(`Download failed with ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const text = new AdmZip(await getBuffer()).readAsText('US.txt');
// Columns: id, name, ascii name, alternate names, lat, lng, feature class, feature code, country, cc2, admin1 (state), ..., population
const rows = [];
for (const line of text.split('\n')) {
  const c = line.split('\t');
  if (c.length < 15 || c[6] !== 'P' || SKIP.has(c[7]) || !/^[A-Z]{2}$/.test(c[10])) continue;
  const lat = Number(c[4]), lng = Number(c[5]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !c[1]) continue;
  rows.push([Number(c[0]), c[1].slice(0, 200), (c[2] || c[1]).slice(0, 200), c[10], c[7] || 'PPL', Math.max(0, Math.min(2e9, Number(c[14]) || 0)), lat, lng]);
}
console.log(`Loading ${rows.length} places...`);
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query('TRUNCATE geo_places');
  for (let i = 0; i < rows.length; i += 5000) {
    const ch = rows.slice(i, i + 5000);
    await client.query(
      `INSERT INTO geo_places (id, name, ascii_name, state, feature, population, lat, lng)
       SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[], $7::float8[], $8::float8[])
       ON CONFLICT (id) DO NOTHING`,
      [0, 1, 2, 3, 4, 5, 6, 7].map(k => ch.map(r => r[k])),
    );
  }
  await client.query('COMMIT');
} catch (e) {
  await client.query('ROLLBACK');
  throw e;
} finally {
  client.release();
}
console.log('Done. Place data © GeoNames, CC BY 4.0.');
await pool.end();
