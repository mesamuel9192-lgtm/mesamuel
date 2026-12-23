// DEVELOPMENT ONLY: creates sample caregivers (Job Seeker project), employers and jobs (Employer project)
// around Chicago so the maps, search and recommendations have something to show. Accounts are created through
// the same registration saga as real ones (registry in the Admin project), and every row is marked is_sample=true.
// Remove them with: npm run seed -- --remove
// Sample accounts all use the password: SamplePass123
import crypto from 'node:crypto';
import { db, closeAll } from '../src/db.js';
import { config } from '../src/config.js';
import { hashPassword } from '../src/lib/crypto.js';
import { createLocation } from '../src/services/geo.js';
import { createAccount } from '../src/services/accounts.js';

if (config.isProd) { console.error('Refusing to add sample data in production.'); process.exit(1); }
const js = db.jobseeker, em = db.employer;

if (process.argv.includes('--remove')) {
  const cg = (await js.many('SELECT id FROM users WHERE is_sample')).map(r => r.id);
  await em.tx(async c => {
    // Rows in the Employer project that point at sample caregivers (no cross-project foreign keys).
    for (const t of ['applications', 'invitations', 'saved_caregivers', 'interviews']) await c.query(`DELETE FROM ${t} WHERE caregiver_id = ANY($1)`, [cg]);
    await c.query('DELETE FROM messages WHERE sender_id = ANY($1)', [cg]);
    await c.query('DELETE FROM conversation_participants WHERE user_id = ANY($1)', [cg]);
    await c.query('DELETE FROM reviews WHERE reviewer_id = ANY($1) OR subject_id = ANY($1)', [cg]);
    await c.query('DELETE FROM blocks WHERE blocker_id = ANY($1) OR blocked_id = ANY($1)', [cg]);
    await c.query('DELETE FROM jobs WHERE is_sample');
    await c.query('DELETE FROM users WHERE is_sample');
  });
  const r1 = await js.query('DELETE FROM users WHERE is_sample');
  const r2 = await db.admin.query('DELETE FROM accounts WHERE is_sample');
  console.log(`Removed ${r1.rowCount} sample caregivers, their employer-side records, and ${r2.rowCount} registry entries.`);
  await closeAll();
  process.exit(0);
}

if ((await db.website.one('SELECT count(*)::int AS n FROM zip_codes')).n === 0) {
  console.error('Load ZIP codes first: npm run zips'); process.exit(1);
}
if (await js.one('SELECT 1 FROM users WHERE is_sample LIMIT 1') || await em.one('SELECT 1 FROM users WHERE is_sample LIMIT 1')) {
  console.log('Sample data already exists. Run with --remove first to recreate it.'); await closeAll(); process.exit(0);
}

const pw = await hashPassword('SamplePass123');
const wk = (days, slots) => Object.fromEntries(days.map(d => [d, slots]));
const inDays = n => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
let phone = 3125550100;

const CAREGIVERS = [
  ['Maya', 'Rivera', '60614', ['child-care'], 8, ['Infant care', 'Meal prep', 'Homework help', 'Potty training'], ['CPR', 'First aid'], wk(['mon', 'tue', 'wed', 'thu', 'fri'], ['morning', 'afternoon']), 24, 30, ['full_time', 'part_time'], 'Warm, organized nanny with 8 years of experience', 0],
  ['Ellen', 'Park', '60657', ['senior-care', 'adult-care'], 12, ['Companionship', 'Meal prep', 'Medication reminders', 'Mobility assistance', 'Dementia care'], ['CNA', 'CPR'], wk(['mon', 'wed', 'fri', 'sat'], ['morning', 'afternoon', 'evening']), 22, 28, ['part_time', 'full_time'], 'Certified nursing assistant who loves working with seniors', 7],
  ['Marcus', 'Thompson', '60640', ['tutoring'], 6, ['Math', 'Science', 'Test preparation', 'Homework help'], ['Teaching license'], wk(['mon', 'tue', 'wed', 'thu'], ['afternoon', 'evening']), 30, 45, ['part_time', 'occasional'], 'Former middle school teacher, math and science tutor', 0],
  ['Joan', 'Walsh', '60618', ['housekeeping'], 15, ['Deep cleaning', 'Laundry', 'Organizing', 'Move-out cleaning'], [], wk(['tue', 'thu', 'sat'], ['morning', 'afternoon']), 21, 26, ['part_time', 'occasional'], 'Detail-oriented housekeeper, 15 years in Chicago homes', 3],
  ['Priya', 'Shah', '60647', ['pet-care'], 4, ['Dog walking', 'Cat care', 'Medication for pets', 'Overnight pet sitting'], ['Pet first aid'], wk(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], ['morning', 'evening']), 18, 25, ['occasional', 'part_time'], 'Reliable dog walker and pet sitter', 0],
  ['Amina', 'Hassan', '60622', ['child-care'], 5, ['Babysitting', 'Homework help', 'Meal prep', 'Driving'], ['CPR'], wk(['fri', 'sat', 'sun'], ['afternoon', 'evening']), 20, 24, ['occasional', 'part_time'], 'Fun, responsible babysitter for evenings and weekends', 14],
  ['Daniel', 'Ortiz', '60610', ['senior-care'], 3, ['Companionship', 'Transportation', 'Errands'], ['CPR'], wk(['mon', 'tue', 'wed', 'thu', 'fri'], ['morning', 'afternoon']), 19, 23, ['full_time'], 'Patient companion caregiver with a car', 0],
  ['Grace', 'Kim', '60201', ['child-care', 'tutoring'], 10, ['Infant care', 'Homework help', 'Reading', 'Bilingual (Korean)'], ['CPR', 'First aid', 'Early childhood education'], wk(['mon', 'tue', 'wed', 'thu', 'fri'], ['morning', 'afternoon', 'evening']), 27, 35, ['full_time', 'live_in'], 'Experienced bilingual nanny and early-years educator', 21],
  ['Luis', 'Fernandez', '60302', ['adult-care'], 7, ['Personal care', 'Mobility assistance', 'Life skills support', 'Transportation'], ['HHA', 'CPR'], wk(['mon', 'tue', 'wed', 'thu', 'fri'], ['morning', 'afternoon']), 23, 29, ['full_time', 'part_time'], 'Home health aide supporting adults with disabilities', 0],
  ['Hannah', 'Becker', '60625', ['pet-care', 'housekeeping'], 2, ['Dog walking', 'Laundry', 'Errands'], [], wk(['sat', 'sun'], ['morning', 'afternoon']), 17, 20, ['occasional'], 'Weekend dog walker and helper', 0],
];

const EMPLOYERS = [
  ['Sarah', 'Nguyen', '60614', 'family', null, 'Busy family of four in Lincoln Park.'],
  ['Robert', 'Hale', '60657', 'family', null, 'Looking for help for my mother at home.'],
  ['Tanya', 'Brooks', '60610', 'agency', 'Lakeshore Home Care', 'Licensed home care agency serving the North Side.'],
];

const JOBS = [
  [0, 'Full-time nanny for two kids', 'child-care', '60614', ['Infant care', 'Meal prep', 'Potty training'], ['CPR'], 3, 'full_time', 25, 30, wk(['mon', 'tue', 'wed', 'thu', 'fri'], ['morning', 'afternoon']), 14],
  [0, 'Weekend evening babysitter', 'child-care', '60614', ['Babysitting'], ['CPR'], 1, 'occasional', 20, 24, wk(['fri', 'sat'], ['evening']), 7],
  [1, 'Companion caregiver for my mother', 'senior-care', '60657', ['Companionship', 'Meal prep', 'Medication reminders'], [], 2, 'part_time', 22, 26, wk(['mon', 'wed', 'fri'], ['morning', 'afternoon']), 10],
  [2, 'Certified home health aide', 'adult-care', '60610', ['Personal care', 'Mobility assistance'], ['HHA', 'CPR'], 2, 'full_time', 24, 28, wk(['mon', 'tue', 'wed', 'thu', 'fri'], ['morning', 'afternoon']), 21],
  [2, 'Dementia care specialist', 'senior-care', '60640', ['Dementia care', 'Companionship', 'Mobility assistance'], ['CNA'], 3, 'full_time', 26, 32, wk(['mon', 'tue', 'wed', 'thu', 'fri'], ['morning', 'afternoon']), 30],
  [0, 'Dog walker for midday walks', 'pet-care', '60614', ['Dog walking'], [], 0, 'part_time', 18, 22, wk(['mon', 'tue', 'wed', 'thu', 'fri'], ['afternoon']), 3],
  [1, 'Biweekly house cleaning', 'housekeeping', '60657', ['Deep cleaning', 'Laundry'], [], 1, 'occasional', 22, 25, wk(['thu'], ['morning']), 5],
  [2, 'Math tutor for high schooler', 'tutoring', '60618', ['Math', 'Test preparation'], [], 2, 'part_time', 35, 45, wk(['tue', 'thu'], ['evening']), 7],
];

const email = (first, last) => `${first}.${last}@sample.careboard.test`.toLowerCase();
const register = (role, first, last, createProfile) => {
  const id = crypto.randomUUID();
  const mail = email(first, last), tel = '+1' + phone++;
  return createAccount({ id, role, email: mail, phone: tel, ip: null, userAgent: 'seed-dev', isSample: true }, async c => {
    await c.query(
      `INSERT INTO users (id, first_name, last_name, email, phone, password_hash, email_verified_at, phone_verified_at, is_sample)
       VALUES ($1,$2,$3,$4,$5,$6, now(), now(), true)`, [id, first, last, mail, tel, pw]);
    await createProfile(c, id);
  }).then(() => id);
};

const cgIds = [];
for (const [first, last, zip, cats, exp, skills, certs, avail, rmin, rmax, types, headline, startIn] of CAREGIVERS) {
  cgIds.push(await register('caregiver', first, last, async (c, id) => c.query(
    `INSERT INTO caregiver_profiles (user_id, headline, intro, experience_years, care_categories, skills, certifications, languages,
       availability, available_from, hours_per_week, employment_types, rate_min, rate_max, has_transportation, location_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [id, headline, `SAMPLE PROFILE for development. ${headline}.`, exp, cats, skills, certs, ['English'], JSON.stringify(avail),
      inDays(startIn), 30, types, rmin, rmax, exp > 4, await createLocation(c, { zip })])));
}
const empIds = [];
for (const [first, last, zip, type, org, desc] of EMPLOYERS) {
  empIds.push(await register('employer', first, last, async (c, id) => c.query(
    `INSERT INTO employer_profiles (user_id, org_name, contact_person, description, org_type, location_id, verification_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [id, org, `${first} ${last}`, `SAMPLE EMPLOYER for development. ${desc}`, type, await createLocation(c, { zip }), org ? 'verified' : 'unverified'])));
}
await em.tx(async c => {
  for (const [emp, title, cat, zip, skills, certs, exp, type, pmin, pmax, sched, startIn] of JOBS) {
    const j = (await c.query(
      `INSERT INTO jobs (employer_id, title, description, care_category, skills, certifications, experience_years, employment_type,
         pay_min, pay_max, schedule, start_date, deadline, status, published_at, location_id, is_sample)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'published', now(),$14, true) RETURNING id`,
      [empIds[emp], title, `SAMPLE JOB for development. ${title}.`, cat, skills, certs, exp, type, pmin, pmax, JSON.stringify(sched),
        inDays(startIn), inDays(45), await createLocation(c, { zip })])).rows[0];
    await c.query("INSERT INTO job_status_history (job_id, to_status, note) VALUES ($1,'published','sample data')", [j.id]);
  }
});
console.log(`Created ${cgIds.length} sample caregivers, ${empIds.length} sample employers and ${JOBS.length} sample jobs.`);
console.log('Sign in as any of them with password SamplePass123, e.g. maya.rivera@sample.careboard.test (caregiver) or sarah.nguyen@sample.careboard.test (employer).');
await closeAll();
