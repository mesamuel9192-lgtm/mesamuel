// The job match email: the new job as a card, then the member's other open top matches as cards.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, dbAvailable, resetDb, signUp, caregiverWithProfile, publishedJob, testOutbox } from './helpers.js';
import { matchEmail, payLabel, ago } from '../src/services/matchEmail.js';

const wait = ms => new Promise(r => setTimeout(r, ms));

describe('job match email', { skip: !(await dbAvailable()) && 'no database' }, () => {
  before(resetDb);
  after(closeAll);

  test('pay, time and escaping helpers', () => {
    assert.equal(payLabel({ min: 18, max: 22, unit: 'hour' }), '$18-$22/hr');
    assert.equal(payLabel({ min: 65000, max: 65000, unit: 'year' }), '$65K/yr');
    assert.equal(payLabel({ min: null, max: null }), null, 'no pay is made up');
    assert.equal(ago(new Date(Date.now() - 3 * 3600e3)), '3 hours ago');
    const m = matchEmail({ firstName: '<b>', cards: [{ title: 'A <script>', company: 'X & Y', score: 91, url: 'https://x/job?id=1' }] });
    assert.ok(!m.html.includes('<script>') && m.html.includes('A &lt;script&gt;') && m.html.includes('X &amp; Y'));
    assert.match(m.subject, /91% match/);
  });

  test('a newly published job sends one card email with the other open matches under it', async () => {
    const emp = await signUp('employer');
    const cg = await caregiverWithProfile({}, { email: 'cards@example.com' });
    const older = await publishedJob(emp, { title: 'Morning companion' });
    await wait(300);
    const before = testOutbox.filter(m => m.to === 'cards@example.com').length;
    const fresh = await publishedJob(emp, { title: 'Weekday helper for my mother' });
    await wait(400);
    const mails = testOutbox.filter(m => m.to === 'cards@example.com').slice(before);
    assert.equal(mails.length, 1, 'one email for the new job');
    const m = mails[0];
    assert.match(m.subject, /^New job match: Weekday helper for my mother \(\d+% match\)$/);
    assert.ok(m.html.includes('New match') && m.html.includes('More matches for you'));
    assert.ok(m.html.indexOf('Weekday helper for my mother') < m.html.indexOf('Morning companion'), 'the new job comes first');
    assert.ok(m.html.includes(`/job?id=${fresh.id}`) && m.html.includes(`/job?id=${older.id}`));
    assert.ok(m.html.includes('$22-$26/hr') && m.html.includes('View and apply'));
    assert.match(m.text, /Morning companion/);
    assert.ok(!m.html.includes(cg.email || 'zzz-none'), 'no private details');
  });
});
