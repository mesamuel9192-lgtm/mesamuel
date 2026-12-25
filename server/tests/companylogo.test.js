import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companyDomain, iconLinks, fetchCompanyLogo } from '../src/services/companyLogo.js';

test('company domain comes from the employer\'s own careers site, never a hiring platform or job board', () => {
  assert.equal(companyDomain('https://careers.sweetgreen.com/jobs/123'), 'sweetgreen.com');
  assert.equal(companyDomain('https://jobs.example.co.uk/x'), 'example.co.uk');
  assert.equal(companyDomain('https://boards.greenhouse.io/acme/jobs/1'), null);
  assert.equal(companyDomain('https://acme.wd5.myworkdayjobs.com/en-US/careers'), null);
  assert.equal(companyDomain('https://jooble.org/desc/1'), null);
  assert.equal(companyDomain('https://www.usajobs.gov/job/1'), null);
  assert.equal(companyDomain('not a url', 'https://jobs.lever.co/acme/1', 'https://www.acme.com/careers'), 'acme.com');
  assert.equal(companyDomain(null, undefined), null);
});

test('icon links: apple-touch-icon first, then the largest icon; SVG skipped', () => {
  const html = `<link rel="icon" href="/fav-16.png" sizes="16x16"><link rel="icon" href="/fav-192.png" sizes="192x192">
    <link rel="icon" type="image/svg+xml" href="/logo.svg"><link rel="apple-touch-icon" href="https://cdn.acme.com/touch.png">`;
  assert.deepEqual(iconLinks(html, 'https://acme.com/'), ['https://cdn.acme.com/touch.png', 'https://acme.com/fav-192.png', 'https://acme.com/fav-16.png']);
});

test('fetches the page\'s icon; a platform or missing domain gives no logo', async () => {
  const png = Buffer.alloc(400, 1);
  const seen = [];
  const fetchImpl = async url => {
    seen.push(url);
    if (url === 'https://example.com/') return new Response('<link rel="apple-touch-icon" href="/t.png">', { headers: { 'content-type': 'text/html' } });
    if (url === 'https://example.com/t.png') return new Response(png, { headers: { 'content-type': 'image/png' } });
    return new Response('no', { status: 404 });
  };
  const img = await fetchCompanyLogo('example.com', { fetchImpl });
  assert.equal(img.type, 'image/png');
  assert.deepEqual(seen, ['https://example.com/', 'https://example.com/t.png']);
  assert.equal(await fetchCompanyLogo(null, { fetchImpl }), null);
});
