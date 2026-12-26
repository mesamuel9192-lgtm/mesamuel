// Unit tests for fraud scoring and IP intelligence parsing. No database or network needed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
const { scoreRisk, DEFAULT_RULES, SIGNALS } = await import('../src/services/risk.js');
const { PARSERS } = await import('../src/services/ipintel.js');
const { isPrivateIp } = await import('../src/lib/ip.js');

describe('risk score', () => {
  test('no signals: score 0, low', () => {
    assert.deepEqual(scoreRisk({}), { score: 0, level: 'low', fired: [] });
  });

  test('a VPN alone is not enough to raise an alert', () => {
    const r = scoreRisk({ intel: { is_vpn: true } });
    assert.equal(r.score, DEFAULT_RULES.weights.vpn);
    assert.equal(r.level, 'low');
    assert.deepEqual(r.fired, ['vpn']);
  });

  test('a shared address alone is not enough to raise an alert', () => {
    assert.equal(scoreRisk({ sharedIpAccounts: 10 }).level, 'low');
  });

  test('count signals fire only at their minimums', () => {
    const min = DEFAULT_RULES;
    assert.deepEqual(scoreRisk({ failedLogins24h: min.failed_logins_min - 1 }).fired, []);
    assert.deepEqual(scoreRisk({ failedLogins24h: min.failed_logins_min }).fired, ['failed_logins']);
    assert.deepEqual(scoreRisk({ openReports: min.reports_min, messages24h: min.message_burst_min }).fired, ['reports', 'message_burst']);
  });

  test('several signals together reach medium, then high', () => {
    const medium = scoreRisk({ intel: { is_proxy: true }, sharedIpAccounts: 5 });
    assert.equal(medium.score, 40);
    assert.equal(medium.level, 'medium');
    const high = scoreRisk({ intel: { is_tor: true }, openReports: 3, sharedIpAccounts: 6 });
    assert.equal(high.score, 75);
    assert.equal(high.level, 'high');
  });

  test('the score is capped at 100', () => {
    const facts = { intel: { is_vpn: true, is_proxy: true, is_tor: true, is_datacenter: true }, sharedIpAccounts: 99, failedLogins24h: 99, openReports: 99, messages24h: 999, invitations24h: 999, unverifiedOld: true };
    const r = scoreRisk(facts);
    assert.equal(r.score, 100);
    assert.deepEqual(r.fired, SIGNALS);
  });

  test('Super Admin rules change weights and thresholds', () => {
    const rules = { ...DEFAULT_RULES, weights: { ...DEFAULT_RULES.weights, vpn: 50 }, thresholds: { alert: 30, high: 50 } };
    assert.equal(scoreRisk({ intel: { is_vpn: true } }, rules).level, 'high');
    const off = { ...DEFAULT_RULES, weights: { ...DEFAULT_RULES.weights, vpn: 0 } };
    assert.equal(scoreRisk({ intel: { is_vpn: true } }, off).score, 0);
  });
});

describe('IP intelligence', () => {
  test('ipapi.is responses are normalised', () => {
    const v = PARSERS.ipapi_is({ is_vpn: true, is_proxy: false, is_tor: false, is_datacenter: true, location: { country_code: 'US', state: 'Illinois', city: 'Chicago' } });
    assert.deepEqual(v, { is_vpn: true, is_proxy: false, is_tor: false, is_datacenter: true, country: 'US', region: 'Illinois', city: 'Chicago', lat: null, lng: null });
    const w = PARSERS.ipapi_is({ is_vpn: false, location: { country_code: 'US', latitude: 41.88, longitude: -87.63 } });
    assert.equal(w.lat, 41.88); assert.equal(w.lng, -87.63);
    assert.deepEqual([PARSERS.ipinfo({ loc: '39.74,-104.99' }).lat, PARSERS.ipinfo({ loc: '39.74,-104.99' }).lng], [39.74, -104.99]);
    assert.equal(PARSERS.ipinfo({ loc: '999,5' }).lat, null, 'impossible points are dropped');
  });

  test('ipapi.is without a key (location only) reports the flags as unknown, not "no"', () => {
    const v = PARSERS.ipapi_is({ ip: '8.8.8.8', city: 'Mountain View', region: 'California', country: 'United States', lat: 37.38, lon: -122.08 });
    assert.deepEqual(v, { is_vpn: null, is_proxy: null, is_tor: null, is_datacenter: null, country: 'United States', region: 'California', city: 'Mountain View', lat: 37.38, lng: -122.08 });
  });

  test('proxycheck.io answers are normalised (VPN, hosting, plain)', () => {
    const vpn = PARSERS.proxycheck({ status: 'ok', '185.1.2.3': { proxy: 'yes', type: 'VPN', isocode: 'NL', region: 'North Holland', city: 'Amsterdam', latitude: 52.37, longitude: 4.89 } });
    assert.deepEqual(vpn, { is_vpn: true, is_proxy: false, is_tor: false, is_datacenter: false, country: 'NL', region: 'North Holland', city: 'Amsterdam', lat: 52.37, lng: 4.89 });
    const host = PARSERS.proxycheck({ proxy: 'no', type: 'Hosting', isocode: 'US' });
    assert.equal(host.is_datacenter, true); assert.equal(host.is_vpn, false);
    const home = PARSERS.proxycheck({ proxy: 'no', type: 'Residential', isocode: 'US' });
    assert.deepEqual([home.is_vpn, home.is_proxy, home.is_tor, home.is_datacenter], [false, false, false, false]);
    assert.throws(() => PARSERS.proxycheck({ status: 'denied', message: 'limit reached' }), /refused/);
  });

  test('ipinfo without privacy data reports "unknown", not "no"', () => {
    const v = PARSERS.ipinfo({ country: 'US', region: 'Illinois', city: 'Chicago' });
    assert.equal(v.is_vpn, null);
    assert.equal(v.is_proxy, null);
    const p = PARSERS.ipinfo({ country: 'DE', privacy: { vpn: true, proxy: false, tor: false, hosting: true } });
    assert.equal(p.is_vpn, true);
    assert.equal(p.is_datacenter, true);
  });

  test('private and reserved addresses are never sent to a provider', () => {
    for (const ip of ['10.1.2.3', '127.0.0.1', '172.16.83.18', '192.168.0.4', '198.18.5.86', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', null]) {
      assert.equal(isPrivateIp(ip), true, String(ip));
    }
    for (const ip of ['8.8.8.8', '203.0.113.7', '2001:4860:4860::8888']) assert.equal(isPrivateIp(ip), false, ip);
  });
});
