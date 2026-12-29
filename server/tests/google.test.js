// Sign in with Google: Google is faked (its token endpoint), everything else is the real flow.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
// helpers.js first: it switches to the test databases before any app code reads the settings.
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp, testSms, lastCode } from './helpers.js';
import { config } from '../src/config.js';
import { hashPassword, encrypt } from '../src/lib/crypto.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
const saved = { ...config.google }, realFetch = globalThis.fetch;
after(() => { Object.assign(config.google, saved); globalThis.fetch = realFetch; return closeAll(); });

// What the fake Google says about the person for the next sign-in.
let person = null, lastNonce = null, tokenCalls = 0;
const idToken = claims => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
function fakeGoogle() {
  globalThis.fetch = async (url, opts) => {
    if (String(url) !== 'https://oauth2.googleapis.com/token') return realFetch(url, opts);
    tokenCalls++;
    const body = new URLSearchParams(String(opts.body));
    assert.equal(body.get('client_id'), 'test-client.apps.googleusercontent.com');
    assert.ok(body.get('code_verifier'), 'PKCE verifier is sent');
    const claims = { iss: 'https://accounts.google.com', aud: 'test-client.apps.googleusercontent.com', exp: Math.floor(Date.now() / 1000) + 300,
      nonce: lastNonce, sub: '1234567890', email_verified: true, ...person };
    return new Response(JSON.stringify({ id_token: idToken(claims), access_token: 'x' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

/** Start at the given path, then come back from "Google" with the right state. Returns the final redirect. */
async function googleRound(c, startPath, cbPath, { badState = false } = {}) {
  const start = await c.get(startPath);
  assert.equal(start.status, 302, JSON.stringify(start.body));
  const to = new URL(start.headers.location);
  assert.equal(to.origin + to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
  lastNonce = to.searchParams.get('nonce');
  const state = badState ? 'not-the-state' : to.searchParams.get('state');
  return c.get(`${cbPath}?state=${encodeURIComponent(state)}&code=fake-code`);
}
const userRound = (c, q = '', opts) => googleRound(c, `/api/auth/google/start${q}`, '/api/auth/google/callback', opts);
const adminRound = c => googleRound(c, '/api/admin/auth/google/start', '/api/admin/auth/google/callback');

describe('sign in with Google', { skip }, () => {
  before(async () => {
    await resetDb(); fakeGoogle();
    // Admin pages need an approved network (as in the other admin tests).
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6') ON CONFLICT DO NOTHING");
  });
  beforeEach(() => { config.google.clientId = 'test-client.apps.googleusercontent.com'; config.google.clientSecret = 'test-secret'; tokenCalls = 0; });

  test('turned off without keys: no button, start is refused', async () => {
    config.google.clientId = '';
    assert.deepEqual((await client().get('/api/auth/providers')).body, { google: false });
    assert.equal((await client().get('/api/auth/google/start')).status, 404);
    assert.deepEqual((await adminClient().get('/api/admin/auth/providers')).body, { google: false });
  });

  test('an existing member signs in with Google', async () => {
    const seeker = await signUp('caregiver');
    person = { email: seeker.user.email.toUpperCase() };   // Google may use another case
    const c = client();
    const done = await userRound(c, '?next=%2Fdashboard%23saved');
    assert.equal(done.status, 302);
    assert.equal(done.headers.location, '/dashboard#saved');
    const me = await c.get('/api/auth/me');
    assert.equal(me.body.user.id, seeker.user.id);
  });

  test('a wrong state, an unverified Google email or a blocked account is refused', async () => {
    const seeker = await signUp('caregiver');
    person = { email: seeker.user.email };
    let r = await userRound(client(), '', { badState: true });
    assert.match(r.headers.location, /^\/login\?google_error=/);
    assert.equal(tokenCalls, 0, 'Google is not asked when the state is wrong');

    person = { email: seeker.user.email, email_verified: false };
    r = await userRound(client());
    assert.match(decodeURIComponent(r.headers.location), /no verified email/);

    await db.jobseeker.query("UPDATE users SET status='suspended' WHERE id=$1", [seeker.user.id]);
    person = { email: seeker.user.email };
    const c = client();
    r = await userRound(c);
    assert.match(decodeURIComponent(r.headers.location), /not active/);
    assert.equal((await c.get('/api/auth/me')).body.user, null);
  });

  test('no account yet: the sign-up form gets the verified email, and no password or email code is needed', async () => {
    person = { email: 'new.google@example.com', given_name: 'Gina', family_name: 'Grove' };
    const c = client();
    const r = await userRound(c, '?role=caregiver');
    assert.equal(r.headers.location, '/signup?role=caregiver&google=1');
    assert.deepEqual((await c.get('/api/auth/google/pending')).body.google, { email: 'new.google@example.com', firstName: 'Gina', lastName: 'Grove' });

    const body = { role: 'caregiver', firstName: 'Gina', lastName: 'Grove', phone: '3125557701', preferredContact: 'both', acceptedTerms: true, heardFrom: 'search', onboarding: { zip: '60614', careTypes: ['senior-care'] }, google: true };
    // Another email than Google's is refused.
    assert.equal((await c.post('/api/auth/register', { ...body, email: 'someone.else@example.com' })).status, 400);

    let res = c.remember(await c.post('/api/auth/register', { ...body, email: 'new.google@example.com' }));
    if (res.status === 202) {   // phone codes on: only the phone code is left
      assert.equal(res.body.pending.emailVerified, true);
      const sms = testSms.filter(x => x.to === res.body.pending.phone).at(-1);
      res = c.remember(await c.post('/api/auth/register/verify', { kind: 'phone', code: sms.code }));
    }
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.user.emailVerified, true);
    // The Google sign-up is used up.
    assert.equal((await c.get('/api/auth/google/pending')).body.google, null);
    // The account has no password anyone knows.
    assert.equal((await client().post('/api/auth/login', { email: 'new.google@example.com', password: '' })).status, 400);
  });

  test('without a Google sign-up in this browser, google:true is refused and a password is required', async () => {
    const body = { role: 'caregiver', firstName: 'No', lastName: 'Ticket', email: 'noticket@example.com', phone: '3125557702', preferredContact: 'both', acceptedTerms: true, heardFrom: 'search', onboarding: { careTypes: ['senior-care'] } };
    assert.equal((await client().post('/api/auth/register', { ...body, google: true })).status, 410);
    assert.equal((await client().post('/api/auth/register', body)).status, 400);
  });

  test('admins: only existing admin accounts, and the authenticator code is still asked when it is on', async () => {
    const pw = await hashPassword('AdminPassword1');
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('admin','Gee','Admin','gadmin@example.com',$1)", [pw]);

    person = { email: 'nobody.admin@example.com' };
    let r = await adminRound(adminClient());
    assert.match(decodeURIComponent(r.headers.location), /doesn't belong to an admin/);

    person = { email: 'gadmin@example.com' };
    let a = adminClient();
    r = await adminRound(a);
    assert.equal(r.headers.location, '/');                       // two-step verification off for this admin
    assert.equal((await a.get('/api/admin/auth/me')).status, 200);

    await db.admin.query("UPDATE admin_users SET mfa_enabled_at=now(), mfa_secret=$1 WHERE email='gadmin@example.com'", [encrypt('JBSWY3DPEHPK3PXP')]);
    a = adminClient();
    r = await adminRound(a);
    assert.equal(r.headers.location, '/login?step=mfa');
    assert.equal((await a.get('/api/admin/auth/me')).status, 401, 'not signed in until the code is entered');
    const s = a.remember(await a.get('/api/admin/auth/session'));
    assert.equal(s.body.session.mfa, 'required');
    assert.ok(s.body.csrfToken);
    assert.equal((await a.post('/api/admin/auth/mfa', { code: '000000' })).status, 400);
  });
});
