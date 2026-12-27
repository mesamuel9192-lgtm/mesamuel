// Free introductory period: a message only, set by the Super Admin, shown while it lasts.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client } from './helpers.js';
import { clearSettingsCache } from '../src/services/settings.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());
const set = async v => { await db.website.query("INSERT INTO settings (key, value) VALUES ('intro_offer', $1) ON CONFLICT (key) DO UPDATE SET value=$1", [v]); clearSettingsCache(); };

describe('Free introductory period', { skip }, () => {
  before(() => resetDb());
  test('shown while on and not over; hidden when off or past', async () => {
    const base = { enabled: true, free_until: '2099-12-31', notice_days: 30, future_employer_monthly_usd: null, future_plan_note: 'Posting stays free.' };
    await set(base);
    let m = (await client().get('/api/meta')).body.introOffer;
    assert.deepEqual(m, { freeUntil: '2099-12-31', noticeDays: 30, futureEmployerMonthlyUsd: null, futurePlanNote: 'Posting stays free.' });
    await set({ ...base, free_until: '2000-01-01' });
    assert.equal((await client().get('/api/meta')).body.introOffer, null, 'over');
    await set({ ...base, enabled: false });
    assert.equal((await client().get('/api/meta')).body.introOffer, null, 'switched off');
  });
});
