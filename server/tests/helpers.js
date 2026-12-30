// Shared setup for integration tests. They run against the four *_DB_URL_TEST databases
// (one per project), never against development or production projects.
process.env.NODE_ENV = 'test';
const { db, closeAll, pingAll } = await import('../src/db.js');
const { PROJECTS, config } = await import('../src/config.js');
const { migrate } = await import('../scripts/migrate.js');
const { createApp, createAdminApp } = await import('../src/app.js');
const { testOutbox } = await import('../src/services/mailer.js');
const { testSms } = await import('../src/services/sms.js');
const { clearSettingsCache } = await import('../src/services/settings.js');
const { forgetNetworkMode } = await import('../src/middleware/auth.js');
const request = (await import('supertest')).default;

// Never run against anything but the *_test databases: a test file that loaded app code before this file would
// otherwise get the development settings, and resetDb would empty the development databases.
for (const p of PROJECTS) {
  const name = (() => { try { return new URL(config.projects[p].dbUrl).pathname.slice(1); } catch { return ''; } })();
  if (!config.isTest || !/_test$/.test(name)) {
    throw new Error(`Tests must use the test databases (${p} points at "${name || 'unknown'}"). Import ./helpers.js before any ../src module.`);
  }
}

export { db, closeAll, testOutbox, testSms };

/** True when all four test databases are configured and reachable. Integration tests skip themselves otherwise. */
export async function dbAvailable() {
  if (PROJECTS.some(p => !config.projects[p].dbUrl)) return false;
  const r = await pingAll();
  return PROJECTS.every(p => r[p] === true);
}

// A few real ZIP centres: four in Chicago's North Side, one in Evanston, one far away (Beverly Hills).
const ZIPS = [
  ['60614', 'Chicago', 'IL', 41.9227, -87.6533],
  ['60657', 'Chicago', 'IL', 41.9399, -87.6528],
  ['60610', 'Chicago', 'IL', 41.9033, -87.6336],
  ['60640', 'Chicago', 'IL', 41.9719, -87.6624],
  ['60201', 'Evanston', 'IL', 42.0464, -87.6943],
  ['90210', 'Beverly Hills', 'CA', 34.0901, -118.4065],
];
// Seeded configuration that stays between tests.
const KEEP = ['schema_migrations', 'settings', 'security_config', 'care_categories', 'job_categories', 'collection_settings', 'spatial_ref_sys'];

/** Let fire-and-forget work (risk analysis, emails) from the previous test finish before wiping tables. */
const settle = () => new Promise(r => setTimeout(r, 50));

let resetGen = 0;
export async function resetDb() {
  resetGen++;
  await migrate({ quiet: true });
  await settle();
  for (const p of PROJECTS) {
    const tables = (await db[p].many('SELECT tablename FROM pg_tables WHERE schemaname=$1 AND NOT (tablename = ANY($2))', ['public', KEEP])).map(r => r.tablename);
    if (tables.length) await db[p].query(`TRUNCATE ${tables.map(t => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  }
  await db.website.query(`UPDATE settings SET value = CASE key
      WHEN 'match_weights_jobs' THEN '{"distance":35,"skills":25,"experience":15,"availability":15,"certifications":10,"pay":0}'::jsonb
      WHEN 'match_weights_caregivers' THEN '{"distance":30,"skills":25,"experience":15,"availability":15,"certifications":10,"pay":5}'::jsonb
      WHEN 'invitation_limits' THEN '{"free":2,"paid":50,"window_days":15,"expires_after_days":14}'::jsonb
      WHEN 'jobs' THEN '{"require_approval":false,"default_days_open":60,"new_match_notify_threshold":70}'::jsonb
      ELSE value END`);
  await db.website.query("DELETE FROM settings WHERE key IN ('message_templates', 'job_ad_templates', 'referral_program')");
  await db.admin.query("DELETE FROM security_config WHERE key='admin_network'");
  forgetNetworkMode();
  clearSettingsCache();
  for (const [zip, city, state, lat, lng] of ZIPS) {
    await db.website.query('INSERT INTO zip_codes (zip, city, state, lat, lng) VALUES ($1,$2,$3,$4,$5)', [zip, city, state, lat, lng]);
  }
  testOutbox.length = 0;
  testSms.length = 0;
}

/** The SkiledJob site + member API, and the separate admin app, exactly as server.js runs them. */
export const app = createApp();
export const adminApp = createAdminApp();

/** A browser-like client: keeps cookies and sends the CSRF token. */
export function client(target = app) {
  const agent = request.agent(target);
  const c = { agent, csrf: null, user: null };
  const send = (method, url, body) => {
    let r = agent[method](url).set('Accept', 'application/json');
    if (c.csrf) r = r.set('X-CSRF-Token', c.csrf);
    return body === undefined ? r : r.send(body);
  };
  c.get = url => send('get', url);
  // Job seekers must answer "Are you actively looking?" at sign-up; tests that don't set it answer No.
  c.post = (url, body = {}) => send('post', url, url === '/api/auth/register' && body.role === 'caregiver' && !('activelyLooking' in body) ? { ...body, activelyLooking: false } : body);
  c.put = (url, body = {}) => send('put', url, body);
  c.patch = (url, body = {}) => send('patch', url, body);
  c.del = url => send('delete', url);
  c.remember = res => { if (res.body?.csrfToken) c.csrf = res.body.csrfToken; if (res.body?.user) c.user = res.body.user; return res; };
  return c;
}
export const adminClient = () => client(adminApp);

let phoneSeq = 3125550000;
/** Register through the API, then verify email and phone with the codes that were "sent". */
/**
 * Sign-up as the site does it: POST /register (codes sent, no account yet), then both codes. Returns the final
 * response (201 with the user) or the first error. c must be a client() so the sign-up cookie is kept.
 */
export async function register(c, body) {
  const start = c.remember(await c.post('/api/auth/register', body));
  if (start.status !== 202) return start;
  const mail = testOutbox.filter(m => m.to === body.email).at(-1);
  const sms = testSms.filter(x => x.to === start.body.pending.phone).at(-1);
  const e = c.remember(await c.post('/api/auth/register/verify', { kind: 'email', code: lastCode(mail) }));
  if (e.status !== 200 || !start.body.pending.phoneRequired) return e;
  return c.remember(await c.post('/api/auth/register/verify', { kind: 'phone', code: sms.code }));
}

/** verify: false gives an account that still has to verify (as accounts made before verification-first sign-up). */
export async function signUp(role, { zip = '60614', verify = true, first = 'Test', last = 'User', email } = {}) {
  const c = client();
  const n = phoneSeq++;
  const res = await register(c, {
    role, firstName: first, lastName: last, email: email || `${role}${n}@example.com`, phone: String(n),
    password: 'Password123', preferredContact: 'both', acceptedTerms: true, heardFrom: 'search', bestTimeToContact: 'Evenings', onboarding: { zip, careTypes: role === 'employer' ? ['senior-care'] : ['child-care', 'senior-care', 'adult-care', 'pet-care', 'housekeeping', 'tutoring', 'dishwashing'] },
  });
  if (res.status !== 201) throw new Error('register failed: ' + JSON.stringify(res.body));
  if (!verify) {
    await db[role === 'employer' ? 'employer' : 'jobseeker'].query('UPDATE users SET email_verified_at=NULL, phone_verified_at=NULL WHERE id=$1', [c.user.id]);
    c.user = { ...c.user, emailVerified: false, phoneVerified: false };
  }
  return c;
}
/** A signed-in member, for what only members can see (job search, job pages, caregiver search and profiles).
 *  Signed up on first use, and again after each database reset. */
export function member(role = 'employer') {
  let c = null, gen = -1;
  const ready = async () => { if (!c || gen !== resetGen) { c = await signUp(role); gen = resetGen; } return c; };
  return { get: async url => (await ready()).get(url) };
}

// A code from an email: the QR code's number (verification emails never write it), else the 6 digits in the text.
export const lastCode = m => (typeof m === "string" ? m : m.qrCode || m.text).match(/\b(\d{6})\b/)[1];

export async function caregiverWithProfile(profile = {}, opts = {}) {
  const c = await signUp('caregiver', opts);
  const res = await c.put('/api/caregiver/profile', {
    headline: 'Experienced caregiver', careCategories: ['senior-care'], experienceYears: 5,
    skills: ['Companionship', 'Meal prep'], certifications: ['CPR'],
    availability: { tz: 'America/New_York', days: { mon: [{ from: '07:00', to: '12:00' }], wed: [{ from: '06:00', to: '11:30' }] } }, availableFrom: '2026-01-01', rateMin: 20,
    zip: opts.zip || '60614', ...profile,
  });
  if (res.status !== 200) throw new Error('profile failed: ' + JSON.stringify(res.body));
  return c;
}

export async function publishedJob(employer, overrides = {}) {
  const res = await employer.post('/api/employer/jobs', {
    title: 'Companion for my father', description: 'Weekday mornings, light meal prep.', careCategory: 'senior-care',
    skills: ['Companionship', 'Meal prep'], certifications: ['CPR'], experienceYears: 2, employmentType: 'part_time',
    payMin: 22, payMax: 26, payUnit: 'hour', schedule: { mon: ['morning'], wed: ['morning'] }, startDate: '2027-02-01',
    zip: '60657', ...overrides,
  });
  if (res.status !== 201) throw new Error('job create failed: ' + JSON.stringify(res.body));
  const pub = await employer.post(`/api/employer/jobs/${res.body.job.id}/status`, { status: 'published' });
  if (pub.status !== 200) throw new Error('publish failed: ' + JSON.stringify(pub.body));
  return pub.body.job;
}
