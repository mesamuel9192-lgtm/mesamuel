import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCloudflareIp, cloudflareClientIp, viaCloudflare } from '../src/lib/cloudflare.js';
import { edgeHeader, edgeLatLng } from '../src/lib/geo.js';

/** A minimal request: Express's req.ip is a getter on the prototype, like here. */
function fakeReq(ip, headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const proto = { get ip() { return ip; }, get(name) { return h[name.toLowerCase()]; } };
  return Object.create(proto);
}
const run = req => { let called = false; cloudflareClientIp(req, {}, () => { called = true; }); assert.ok(called); return req; };

test('Cloudflare address ranges, IPv4 and IPv6', () => {
  for (const ip of ['173.245.48.1', '104.16.0.0', '104.23.255.255', '172.71.2.3', '162.159.1.1', '::ffff:104.16.5.5', '2606:4700::6810:84e5', '2a06:98c7:ffff::1', '2400:cb00:abcd::1'])
    assert.equal(isCloudflareIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '104.15.255.255', '172.72.0.1', '76.76.21.21', '127.0.0.1', '2606:4701::1', '2001:db8::1', 'junk', '', null])
    assert.equal(isCloudflareIp(ip), false, String(ip));
});

test('through Cloudflare: req.ip becomes the visitor from CF-Connecting-IP', () => {
  const req = run(fakeReq('172.70.1.2', { 'CF-Connecting-IP': '203.0.113.9' }));
  assert.equal(req.ip, '203.0.113.9');
  assert.equal(req.proxyIp, '172.70.1.2');
  assert.equal(viaCloudflare(req), true);
  const v6 = run(fakeReq('2606:4700:10::1', { 'cf-connecting-ip': '2001:db8::7' }));
  assert.equal(v6.ip, '2001:db8::7');
});

test('not from Cloudflare: a CF-Connecting-IP header typed in by a visitor is ignored', () => {
  const req = run(fakeReq('198.51.100.4', { 'CF-Connecting-IP': '1.2.3.4' }));
  assert.equal(req.ip, '198.51.100.4');
  assert.equal(viaCloudflare(req), false);
});

test('from Cloudflare with a missing or invalid header: the address stays as seen', () => {
  assert.equal(run(fakeReq('172.70.1.2', {})).ip, '172.70.1.2');
  assert.equal(run(fakeReq('172.70.1.2', { 'CF-Connecting-IP': 'not-an-ip, 1.2.3.4' })).ip, '172.70.1.2');
});

test('location: Cloudflare headers win only through Cloudflare, Vercel otherwise', () => {
  const headers = {
    'x-vercel-ip-country': 'US', 'x-vercel-ip-city': 'Ashburn', 'x-vercel-ip-latitude': '39.0', 'x-vercel-ip-longitude': '-77.5', 'x-vercel-ip-postal-code': '20147',
    'cf-ipcountry': 'US', 'cf-ipcity': 'Salt%20Lake%20City', 'cf-iplatitude': '40.76', 'cf-iplongitude': '-111.89', 'cf-postal-code': '84101', 'cf-region-code': 'UT',
  };
  const through = run(fakeReq('172.70.1.2', { ...headers, 'cf-connecting-ip': '203.0.113.9' }));
  assert.equal(edgeHeader(through, 'city'), 'Salt Lake City');
  assert.equal(edgeHeader(through, 'postal'), '84101');
  assert.equal(edgeHeader(through, 'region'), 'UT');
  assert.deepEqual(edgeLatLng(through), [40.76, -111.89]);

  const direct = run(fakeReq('198.51.100.4', headers)); // faked cf-* headers from a direct visitor
  assert.equal(edgeHeader(direct, 'city'), 'Ashburn');
  assert.equal(edgeHeader(direct, 'postal'), '20147');
  assert.deepEqual(edgeLatLng(direct), [39, -77.5]);
});

test('location through Cloudflare without its location headers: Vercel fallback; unknown country ignored', () => {
  const req = run(fakeReq('172.70.1.2', { 'cf-connecting-ip': '203.0.113.9', 'cf-ipcountry': 'XX', 'x-vercel-ip-country': 'US', 'x-vercel-ip-latitude': '39', 'x-vercel-ip-longitude': '-77' }));
  assert.equal(edgeHeader(req, 'country'), 'US');
  assert.deepEqual(edgeLatLng(req), [39, -77]);
  // Cloudflare location on but no ZIP: do not borrow Vercel's (it would be Cloudflare's server's ZIP).
  const noZip = run(fakeReq('172.70.1.2', { 'cf-connecting-ip': '203.0.113.9', 'cf-iplatitude': '40', 'cf-iplongitude': '-111', 'x-vercel-ip-postal-code': '20147' }));
  assert.equal(edgeHeader(noZip, 'postal'), null);
});
