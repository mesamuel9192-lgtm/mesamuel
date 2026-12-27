// Referral leaderboard: only people who opt in are listed; held or rejected referrals do not count.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, signUp } from './helpers.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

describe('Referral leaderboard', { skip }, () => {
  before(() => resetDb());
  test('opt-in listing, places and counting rules', async () => {
    const [ana, ben, cid] = [await signUp('caregiver', { first: 'Ana', last: 'Lopez' }), await signUp('caregiver', { first: 'Ben', last: 'Ng' }), await signUp('caregiver', { first: 'Cid', last: 'Ray' })];
    const friends = []; for (let i = 0; i < 4; i++) friends.push(await signUp('caregiver'));
    for (const c of [ana, ben, cid]) await c.get('/api/caregiver/referrals');   // makes their codes
    const add = (who, friend, status = 'ok') => db.jobseeker.query("INSERT INTO referrals (referrer_id, referred_id, code, qualified_at, review_status) VALUES ($1,$2,'ABCDEFGH',now(),$3)", [who.user.id, friend.user.id, status]);
    await add(ana, friends[0]); await add(ana, friends[1]); await add(ben, friends[2]); await add(ben, friends[3], 'flagged');
    let b = (await ana.get('/api/caregiver/referrals/leaderboard')).body;
    assert.equal(b.top.length, 0, 'nobody opted in');
    assert.equal(b.me.qualified, 2);
    assert.equal((await ana.put('/api/caregiver/referrals/leaderboard', { show: true })).status, 200);
    await ben.put('/api/caregiver/referrals/leaderboard', { show: true });
    b = (await cid.get('/api/caregiver/referrals/leaderboard')).body;
    assert.deepEqual(b.top.map(x => [x.place, x.name, x.qualified]), [[1, 'Ana L.', 2], [2, 'Ben N.', 1]], 'the flagged referral does not count');
    assert.equal(b.top.some(x => x.you), false);
    b = (await ben.get('/api/caregiver/referrals/leaderboard')).body;
    assert.equal(b.me.place, 2);
    await ana.put('/api/caregiver/referrals/leaderboard', { show: false });
    assert.deepEqual((await cid.get('/api/caregiver/referrals/leaderboard')).body.top.map(x => x.name), ['Ben N.']);
  });
});
