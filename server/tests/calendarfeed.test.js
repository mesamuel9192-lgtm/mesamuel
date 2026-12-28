// Private calendar link (iCal feed) of interviews, for Google Calendar, Outlook and Apple Calendar to subscribe to.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { closeAll, dbAvailable, resetDb, signUp, caregiverWithProfile, publishedJob, app, db } from './helpers.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const pathOf = url => new URL(url).pathname;
const feed = url => request(app).get(pathOf(url)); // a calendar app: no cookies

describe('calendar link', { skip }, () => {
  let cg, emp, other, ivId;
  before(async () => {
    await resetDb();
    cg = await caregiverWithProfile();
    emp = await signUp('employer');
    other = await caregiverWithProfile();
    const job = await publishedJob(emp, { title: 'Evening companion' });
    const a = await cg.post(`/api/jobs/${job.id}/apply`, { coverNote: 'Hello' });
    const iv = await emp.post(`/api/employer/applications/${a.body.application.id}/interviews`, {
      scheduledAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), mode: 'in_person', durationMinutes: 45, locationText: '12 Private Street', details: 'Ring twice',
    });
    assert.equal(iv.status, 201, JSON.stringify(iv.body));
    ivId = iv.body.interview.id;
  });

  test('off until the member makes a link; only a hash is stored', async () => {
    assert.deepEqual((await cg.get('/api/calendar/feed')).body, { enabled: false, createdAt: null });
    const made = await cg.post('/api/calendar/feed');
    assert.equal(made.status, 201);
    assert.match(made.body.url, /\/api\/calendar\/j[A-Za-z0-9_-]{32}\.ics$/);
    assert.match(made.body.webcal, /^webcal:/);
    const token = made.body.url.match(/calendar\/([^.]+)\.ics/)[1];
    const row = await db.jobseeker.one('SELECT calendar_feed_hash FROM users WHERE id=$1', [cg.user.id]);
    assert.notEqual(row.calendar_feed_hash, token);
    assert.equal(row.calendar_feed_hash.length, 64);
    assert.equal((await cg.get('/api/calendar/feed')).body.enabled, true);
  });

  test("the job seeker's feed lists the interview without the address, details or contact", async () => {
    const { url } = (await cg.post('/api/calendar/feed')).body;
    const res = await feed(url);
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/calendar/);
    const ics = res.text;
    assert.match(ics, /BEGIN:VCALENDAR[\s\S]*BEGIN:VEVENT[\s\S]*END:VCALENDAR/);
    assert.match(ics, new RegExp(`UID:interview-${ivId}@skiledjob.com`));
    assert.match(ics, /SUMMARY:In-person interview: Evening companion \(waiting for your answer\)/);
    assert.match(ics, /STATUS:TENTATIVE/);
    assert.doesNotMatch(ics, /Private Street|Ring twice|@example\.com/);
  });

  test('the employer gets their own feed with the same interview; status changes show up', async () => {
    const { url } = (await emp.post('/api/calendar/feed')).body;
    assert.match(url, /calendar\/e/);
    assert.equal((await cg.post(`/api/interviews/${ivId}/respond`, { action: 'accept' })).status, 200);
    const ics = (await feed(url)).text;
    assert.match(ics, /SUMMARY:In-person interview: Evening companion\r\n/);
    assert.match(ics, /STATUS:CONFIRMED/);
    // Someone else's feed does not list it.
    const o = (await other.post('/api/calendar/feed')).body;
    assert.doesNotMatch((await feed(o.url)).text, /BEGIN:VEVENT/);
  });

  test('a new link ends the old one; turning it off ends it; a blocked account ends it', async () => {
    const first = (await cg.post('/api/calendar/feed')).body.url;
    const second = (await cg.post('/api/calendar/feed')).body.url;
    assert.equal((await feed(first)).status, 404);
    assert.equal((await feed(second)).status, 200);
    await db.jobseeker.query("UPDATE users SET status='suspended' WHERE id=$1", [cg.user.id]);
    assert.equal((await feed(second)).status, 404);
    await db.jobseeker.query("UPDATE users SET status='active' WHERE id=$1", [cg.user.id]);
    assert.equal((await cg.del('/api/calendar/feed')).status, 200);
    assert.equal((await feed(second)).status, 404);
    assert.equal((await cg.get('/api/calendar/feed')).body.enabled, false);
  });

  test('made-up or malformed links are refused, and signed-out people cannot make one', async () => {
    assert.equal((await request(app).get('/api/calendar/jAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.ics')).status, 404);
    assert.equal((await request(app).get('/api/calendar/x123.ics')).status, 404);
    assert.ok([401, 403].includes((await request(app).post('/api/calendar/feed')).status));
  });
});
