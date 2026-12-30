// Free introductory period: a message only, set by the Super Admin, shown while it lasts.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, client, adminClient } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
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

describe('Announcements from Admin', { skip }, () => {
  before(() => resetDb());
  test('a published announcement reaches the site for its group; unsafe links are refused; the banner can be hidden', async () => {
    const email = 'super-ann@example.com', password = 'AdminPassword1';
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6') ON CONFLICT DO NOTHING");
    await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('super_admin','Sue','Per',$1,$2)", [email, await hashPassword(password)]);
    const a = adminClient(); a.remember(await a.post('/api/admin/auth/login', { email, password }));
    assert.equal((await a.post('/api/admin/announcements', { title: 'Bad link', link: 'javascript:alert(1)', published: true })).status, 400);
    const made = await a.post('/api/admin/announcements', { title: 'New: Easy Apply', body: 'Apply in one tap.', link: '/search', audience: 'employer', published: true });
    assert.equal(made.status, 201);
    await a.post('/api/admin/announcements', { title: 'Draft', published: false });
    const list = (await client().get('/api/meta')).body.announcements;
    assert.deepEqual(list.map(x => [x.title, x.audience, x.link]), [['New: Easy Apply', 'employer', '/search']], 'only published ones');
    assert.ok(list[0].updated_at, 'edits can show a closed announcement again');
    await set({ enabled: true, free_until: '2099-12-31', notice_days: 30, future_employer_monthly_usd: null, future_plan_note: '' });
    assert.equal((await a.put('/api/admin/settings/intro_offer', { enabled: false, free_until: '2099-12-31', notice_days: 30, future_employer_monthly_usd: null, future_plan_note: '' })).status, 200);
    clearSettingsCache();
    assert.equal((await client().get('/api/meta')).body.introOffer, null, 'banner hidden');
  });
});
