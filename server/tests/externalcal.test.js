// The member's own Google / Outlook calendar in the SkiledJob calendar: only provider addresses, stored encrypted,
// events read back for the window asked, recurring events expanded, nothing for other members.
// The calendar provider is replaced by a stand-in here: nothing is downloaded.
import { test, describe, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, signUp } from './helpers.js';
import { cleanAddress, eventsBetween } from '../src/services/externalCalendar.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Work', 'BEGIN:VTIMEZONE', 'TZID:America/Chicago', 'END:VTIMEZONE',
  'BEGIN:VEVENT', 'UID:a@x', 'DTSTART;TZID=America/Chicago:20270105T090000', 'DTEND;TZID=America/Chicago:20270105T100000', 'SUMMARY:Team meeting', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:b@x', 'DTSTART;VALUE=DATE:20270110', 'DTEND;VALUE=DATE:20270111', 'SUMMARY:Holiday', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:c@x', 'DTSTART:20270104T150000Z', 'DTEND:20270104T153000Z', 'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:Weekly call', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:d@x', 'DTSTART:20270106T150000Z', 'DTEND:20270106T160000Z', 'STATUS:CANCELLED', 'SUMMARY:Cancelled thing', 'END:VEVENT',
  'END:VCALENDAR', ''].join('\r\n');

test('only private addresses from calendar providers are accepted', () => {
  assert.equal(cleanAddress('webcal://calendar.google.com/calendar/ical/x/private-abc/basic.ics'), 'https://calendar.google.com/calendar/ical/x/private-abc/basic.ics');
  assert.ok(cleanAddress('https://outlook.office365.com/owa/calendar/a/b/calendar.ics'));
  for (const bad of ['http://calendar.google.com/x.ics', 'https://evil.example.com/calendar.ics', 'https://calendar.google.com.evil.com/x.ics',
    'https://127.0.0.1/x.ics', 'https://user:pw@calendar.google.com/x.ics', 'https://calendar.google.com:8443/x.ics', 'not a link', 'file:///etc/passwd']) {
    assert.throws(() => cleanAddress(bad), undefined, bad);
  }
});

test('events in the window: time zones, all-day days, repeats; cancelled ones left out', () => {
  const ev = eventsBetween(ICS, new Date('2027-01-01T00:00:00Z'), new Date('2027-01-31T00:00:00Z'));
  assert.deepEqual(ev.map(e => e.title), ['Weekly call', 'Team meeting', 'Holiday', 'Weekly call', 'Weekly call']);
  assert.equal(ev.find(e => e.title === 'Team meeting').start, '2027-01-05T15:00:00.000Z', '9:00 in Chicago');
  assert.deepEqual(ev.find(e => e.title === 'Holiday'), { title: 'Holiday', allDay: true, start: '2027-01-10', end: '2027-01-11' });
  assert.equal(eventsBetween(ICS, new Date('2027-01-12T00:00:00Z'), new Date('2027-01-31T00:00:00Z')).length, 1, 'only the last weekly call');
});

describe('connecting a calendar', { skip }, () => {
  let realFetch, asked;
  before(async () => {
    await resetDb();
    realFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      asked.push(String(url));
      assert.equal(opts.redirect, 'manual');
      if (String(url).includes('/gone/')) return new Response('nope', { status: 404 });
      if (String(url).includes('/elsewhere/')) return new Response('', { status: 302, headers: { location: 'https://evil.example.com/x.ics' } });
      if (String(url).includes('/notcal/')) return new Response('<html>hi</html>', { status: 200 });
      return new Response(ICS, { status: 200, headers: { 'content-type': 'text/calendar' } });
    };
  });
  after(() => { globalThis.fetch = realFetch; });

  test('connect, read events, stay private, remove', async () => {
    asked = [];
    const emp = await signUp('employer');
    const other = await signUp('caregiver');
    assert.deepEqual((await emp.get('/api/calendar/external')).body, { connected: false });

    for (const [address, why] of [['https://evil.example.com/a.ics', 'other host'], ['https://calendar.google.com/calendar/ical/gone/basic.ics', 'refused by provider'],
      ['https://calendar.google.com/calendar/ical/elsewhere/basic.ics', 'redirect elsewhere'], ['https://calendar.google.com/calendar/ical/notcal/basic.ics', 'not a calendar']]) {
      const r = await emp.put('/api/calendar/external', { address });
      assert.equal(r.status, 400, why);
    }
    assert.ok(!asked.some(u => u.includes('evil')), 'never fetched another host');

    const address = 'https://calendar.google.com/calendar/ical/me%40example.com/private-abc123/basic.ics';
    const put = await emp.put('/api/calendar/external', { address });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const row = await db.employer.one('SELECT external_calendar_enc, external_calendar_name FROM users WHERE id=$1', [emp.user.id]);
    assert.ok(row.external_calendar_enc && !row.external_calendar_enc.includes('private-abc123'), 'stored encrypted');
    assert.equal(row.external_calendar_name, 'Work');

    const got = (await emp.get('/api/calendar/external?' + new URLSearchParams({ from: '2027-01-01T00:00:00Z', to: '2027-01-31T00:00:00Z' }))).body;
    assert.equal(got.connected, true);
    assert.ok(!JSON.stringify(got).includes('private-abc123'), 'the secret address is never sent back');
    assert.equal(got.events.length, 5);
    assert.deepEqual((await other.get('/api/calendar/external')).body, { connected: false }, 'other members do not see it');
    assert.ok(await db.admin.one("SELECT 1 FROM audit_logs WHERE action='calendar.external_connected' AND target_id=$1", [emp.user.id]));

    assert.equal((await emp.del('/api/calendar/external')).status, 200);
    assert.deepEqual((await emp.get('/api/calendar/external')).body, { connected: false });
  });
});
