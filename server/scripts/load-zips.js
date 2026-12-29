// Loads US ZIP code centre points into the Website project (zip_codes).
// Source: GeoNames postal code data (https://download.geonames.org/export/zip/), licensed CC BY 4.0.
// Usage: npm run zips            (or: npm run zips -- path/to/US.zip to use a file you downloaded)
import fs from 'node:fs';
import AdmZip from 'adm-zip';
import pg from 'pg';
import { config } from '../src/config.js';
import { sslFor } from '../src/db.js';

// A setup task: uses the owner connection (WEBSITE_MIGRATION_DB_URL, or WEBSITE_DB_URL if that is not set).
const ownerUrl = config.projects.website.migrationUrl;
if (!ownerUrl) { console.error('Set WEBSITE_MIGRATION_DB_URL (or WEBSITE_DB_URL) first.'); process.exit(1); }
const pool = new pg.Pool({ connectionString: ownerUrl, ssl: sslFor(ownerUrl), max: 1 });

// GeoNames keeps the US territories in their own files (US.zip has no 006xx-009xx ZIPs). In those files the
// admin1 column is a municipio or district code, so the territory's own code (PR, VI, GU, AS, MP) is the state.
const BASE = 'https://download.geonames.org/export/zip/';
const TERRITORIES = ['PR', 'VI', 'GU', 'AS', 'MP'];

async function download(name) {
  console.log('Downloading', BASE + name);
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`Download of ${name} failed with ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// Columns: country, postal code, place name, admin1 name, admin1 code, admin2..., lat, lng, accuracy
function parseRows(text, territory) {
  const rows = [];
  for (const line of text.split('\n')) {
    const c = line.split('\t');
    if (c.length < 11 || !/^\d{5}$/.test(c[1])) continue;
    const lat = Number(c[9]), lng = Number(c[10]);
    const state = territory || c[4];
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !/^[A-Z]{2}$/.test(state)) continue;
    rows.push([c[1], c[2], state, lat, lng]);
  }
  return rows;
}

const local = process.argv[2];
const rows = parseRows(new AdmZip(local ? fs.readFileSync(local) : await download('US.zip')).readAsText('US.txt'));
for (const t of TERRITORIES) rows.push(...parseRows(new AdmZip(await download(`${t}.zip`)).readAsText(`${t}.txt`), t));
console.log(`Loading ${rows.length} ZIP codes...`);
const client = await pool.connect();
try {
  await client.query('BEGIN');
  for (let i = 0; i < rows.length; i += 2000) {
    const chunk = rows.slice(i, i + 2000);
    await client.query(
      `INSERT INTO zip_codes (zip, city, state, lat, lng)
       SELECT z, c, s, la, ln
         FROM unnest($1::text[], $2::text[], $3::text[], $4::float8[], $5::float8[]) AS t(z, c, s, la, ln)
       ON CONFLICT (zip) DO UPDATE SET city=EXCLUDED.city, state=EXCLUDED.state, lat=EXCLUDED.lat, lng=EXCLUDED.lng`,
      [chunk.map(r => r[0]), chunk.map(r => r[1]), chunk.map(r => r[2]), chunk.map(r => r[3]), chunk.map(r => r[4])],
    );
  }
  await client.query('COMMIT');
} catch (e) {
  await client.query('ROLLBACK');
  throw e;
} finally {
  client.release();
}
console.log('Done. ZIP data © GeoNames, CC BY 4.0.');
await pool.end();
