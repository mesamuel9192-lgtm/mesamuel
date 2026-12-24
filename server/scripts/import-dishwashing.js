// Import dishwashing jobs from other job sites (Jooble and/or Adzuna) for ZIP codes, now.
// Usage: npm run import-dishwashing -- 60614 10001
//        npm run import-dishwashing -- --metros        about 40 big US cities (one Jooble request each)
// Needs JOOBLE_API_KEY (free at https://jooble.org/api/about) or ADZUNA_APP_ID and ADZUNA_APP_KEY in server/.env.
// The site also does this by itself: when someone searches an area, and every day for areas people looked at.
// Jooble allows 100 requests a day: this site stops at 90, so a big run can end early; run it again tomorrow.
import { refreshArea, externalConfigured } from '../src/services/externalJobs.js';
import { closeAll } from '../src/db.js';

const METROS = ['10001', '90012', '60614', '77002', '85004', '19103', '78205', '92101', '75201', '95113', '78701', '32202',
  '76102', '43215', '28202', '94103', '46204', '98101', '80202', '20001', '37203', '73102', '79901', '02108', '97204', '89101',
  '48226', '38103', '40202', '21202', '53202', '87102', '85701', '93721', '95814', '64105', '30303', '33130', '55401', '70112'];
const args = process.argv.slice(2);
const zips = args.includes('--metros') ? METROS : args.filter(z => /^\d{5}$/.test(z));
if (!externalConfigured()) { console.error('Set JOOBLE_API_KEY (free at https://jooble.org/api/about) or ADZUNA_APP_ID and ADZUNA_APP_KEY in server/.env first.'); process.exit(1); }
if (!zips.length) { console.error('Give one or more 5-digit ZIP codes, or --metros, e.g. npm run import-dishwashing -- 60614'); process.exit(1); }
let total = 0;
for (const zip of zips) {
  const r = await refreshArea(zip, { force: true });
  total += r.found || 0;
  console.log(zip, Object.entries(r.bySource || {}).map(([s, x]) => `${s}: ${x.fetched ? `${x.found} listings` : `not fetched (${x.reason}${x.error ? ': ' + x.error : ''})`}`).join('; '));
  if (Object.values(r.bySource || {}).some(x => /budget|limit/i.test(x.error || ''))) { console.log('Daily request limit reached; run again tomorrow.'); break; }
}
console.log(`Done: ${total} listings stored or refreshed.`);
await closeAll();
