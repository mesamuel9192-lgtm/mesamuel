// The company page: its own address (com.skiledjob.com) and /company on the main site.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
process.env.NODE_ENV = 'test';
const { app, closeAll } = await import('./helpers.js');
after(() => closeAll());
const HOST = 'com.skiledjob.com';

describe('company page', () => {
  test('the company address shows the company page', async () => {
    const res = await request(app).get('/').set('Host', HOST);
    assert.equal(res.status, 200);
    assert.match(res.text, /<title>Our company \| SkiledJob<\/title>/);
    assert.match(res.text, /rel="canonical" href="https:\/\/com\.skiledjob\.com\/"/);
  });

  test('other pages on the company address move to the main site, keeping the query', async () => {
    const res = await request(app).get('/jobs?x=1').set('Host', HOST);
    assert.equal(res.status, 301);
    assert.match(res.headers.location, /\/jobs\?x=1$/);
    assert.doesNotMatch(res.headers.location, /com\.skiledjob/);
  });

  test('styles, photos and the API still work on the company address', async () => {
    assert.equal((await request(app).get('/styles.css').set('Host', HOST)).status, 200);
    assert.equal((await request(app).get('/images/cat-office.jpg').set('Host', HOST)).status, 200);
    assert.notEqual((await request(app).get('/api/auth/me').set('Host', HOST)).status, 301);
  });

  test('the main site has the company page at /company, and its home page is unchanged', async () => {
    assert.match((await request(app).get('/company')).text, /Our company \| SkiledJob/);
    assert.doesNotMatch((await request(app).get('/')).text, /Our company \| SkiledJob<\/title>/);
  });
});
