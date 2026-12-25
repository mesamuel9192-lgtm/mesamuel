// The employer image proxy: only public https images are served; everything else is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchJobImage } from '../src/services/jobImage.js';

const PUBLIC = 'https://93.184.215.14/logo.png';
const reply = (status, headers = {}, body = new Uint8Array([137, 80, 78, 71])) => ({
  status, ok: status >= 200 && status < 300,
  headers: new Headers(headers),
  body: new Blob([body]).stream(),
});

test('a public https PNG is served', async () => {
  const img = await fetchJobImage(PUBLIC, { fetchImpl: async () => reply(200, { 'content-type': 'image/png' }) });
  assert.equal(img.type, 'image/png');
  assert.equal(img.body.length, 4);
});

test('private addresses, plain http, SVG, non-images and huge files are refused', async () => {
  const ok = async () => reply(200, { 'content-type': 'image/png' });
  for (const url of ['https://127.0.0.1/a.png', 'https://10.0.0.5/a.png', 'https://[::1]/a.png', 'http://93.184.215.14/a.png', 'https://localhost/a.png', 'https://user:pw@93.184.215.14/a.png', 'not a url']) {
    assert.equal(await fetchJobImage(url, { fetchImpl: ok }), null, url);
  }
  assert.equal(await fetchJobImage(PUBLIC, { fetchImpl: async () => reply(200, { 'content-type': 'image/svg+xml' }) }), null);
  assert.equal(await fetchJobImage(PUBLIC, { fetchImpl: async () => reply(200, { 'content-type': 'text/html' }) }), null);
  assert.equal(await fetchJobImage(PUBLIC, { fetchImpl: async () => reply(200, { 'content-type': 'image/png', 'content-length': String(5e6) }) }), null);
  assert.equal(await fetchJobImage(PUBLIC, { fetchImpl: async () => reply(200, { 'content-type': 'image/png' }, new Uint8Array(3.5 * 1024 * 1024)) }), null);
});

test('a redirect to a private address is refused; to a public one is followed', async () => {
  const toPrivate = async url => (url === PUBLIC ? reply(302, { location: 'https://192.168.1.1/x.png' }) : reply(200, { 'content-type': 'image/png' }));
  assert.equal(await fetchJobImage(PUBLIC, { fetchImpl: toPrivate }), null);
  const toPublic = async url => (url === PUBLIC ? reply(301, { location: '/img/b.jpg' }) : reply(200, { 'content-type': 'image/jpeg' }));
  assert.equal((await fetchJobImage(PUBLIC, { fetchImpl: toPublic })).type, 'image/jpeg');
});
