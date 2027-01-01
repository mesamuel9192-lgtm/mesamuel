// Pages on Vercel: every file there has the same old date, so pages must carry a newer one, or browsers that already
// have a page are told "not modified" after an update and keep showing the old one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
process.env.VERCEL = '1';
const { client, closeAll, dbAvailable } = await import('./helpers.js');
const skip = await dbAvailable() ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const VERCEL_DATE = 'Sat, 20 Oct 2018 01:46:40 GMT';
for (const page of ['/', '/about', '/search']) {
  test(`${page}: a browser with a copy from before the update gets the new page`, { skip }, async () => {
    const c = client();
    const old = await c.get(page).set('If-Modified-Since', VERCEL_DATE);
    assert.equal(old.status, 200);
    const date = old.headers['last-modified'];
    assert.ok(Date.parse(date) > Date.parse(VERCEL_DATE), date);
    assert.equal((await c.get(page).set('If-Modified-Since', date)).status, 304, 'unchanged since: no download');
  });
}
