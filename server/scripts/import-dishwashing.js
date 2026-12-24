// Import dishwashing jobs from other job sites (Adzuna API) for one or more ZIP codes, now.
// Usage: npm run import-dishwashing -- 60614 10001
// Needs ADZUNA_APP_ID and ADZUNA_APP_KEY in server/.env (free at https://developer.adzuna.com).
// The site also does this by itself: when someone searches an area, and every day for areas people looked at.
import { refreshArea, externalConfigured } from '../src/services/externalJobs.js';
import { closeAll } from '../src/db.js';

const zips = process.argv.slice(2).filter(z => /^\d{5}$/.test(z));
if (!externalConfigured()) { console.error('Set ADZUNA_APP_ID and ADZUNA_APP_KEY in server/.env first (free at https://developer.adzuna.com).'); process.exit(1); }
if (!zips.length) { console.error('Give one or more 5-digit ZIP codes, e.g. npm run import-dishwashing -- 60614'); process.exit(1); }
for (const zip of zips) {
  const r = await refreshArea(zip, { force: true });
  console.log(zip, r.fetched ? `${r.found} dishwashing listings stored` : `not fetched (${r.reason}${r.error ? ': ' + r.error : ''})`);
}
await closeAll();
