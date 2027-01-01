import { isIP } from 'node:net';

/**
 * Running behind Cloudflare's proxy ("orange cloud" in front of the hosting provider).
 *
 * Behind the proxy the hosting provider sees Cloudflare's address, not the visitor's. Cloudflare sends the visitor's
 * real address in CF-Connecting-IP (and, with the free "Add visitor location headers" setting, their approximate
 * location in cf-ip* headers). Those headers are believed ONLY when the request itself arrived from one of
 * Cloudflare's published address ranges; from anywhere else a visitor could type them in, so they are ignored.
 *
 * Ranges: https://www.cloudflare.com/ips-v4 and /ips-v6. Cloudflare changes them rarely; update this list if it does.
 */
export const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];

/** An IP address as a BigInt plus its bit length (32 or 128), or null. */
function toBig(ip) {
  const v = isIP(ip);
  if (v === 4) return { n: ip.split('.').reduce((a, p) => (a << 8n) + BigInt(p), 0n), bits: 32 };
  if (v !== 6) return null;
  let [head, tail = null] = ip.split('::');
  const parts = s => (s ? s.split(':') : []);
  let h = parts(head), t = tail == null ? [] : parts(tail);
  // An IPv4 tail (::ffff:1.2.3.4) becomes two groups.
  const v4 = x => { const last = x[x.length - 1]; if (last && last.includes('.')) { const b = toBig(last).n; x.splice(-1, 1, (b >> 16n).toString(16), (b & 0xffffn).toString(16)); } };
  v4(h); v4(t);
  const groups = tail == null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  if (groups.length !== 8) return null;
  return { n: groups.reduce((a, g) => (a << 16n) + BigInt(parseInt(g || '0', 16)), 0n), bits: 128 };
}

const RANGES = CLOUDFLARE_RANGES.map(c => {
  const [ip, len] = c.split('/');
  const b = toBig(ip), shift = BigInt(b.bits - Number(len));
  return { bits: b.bits, shift, net: b.n >> shift };
});

/** True when the address belongs to Cloudflare. */
export function isCloudflareIp(ip) {
  const b = toBig(String(ip || '').replace(/^::ffff:(?=\d+\.)/, ''));
  return !!b && RANGES.some(r => r.bits === b.bits && (b.n >> r.shift) === r.net);
}

/** True when this request reached the server through Cloudflare's proxy (decided from the connecting address only). */
export const viaCloudflare = req => !!req && isCloudflareIp(req.proxyIp ?? req.ip);

/**
 * Middleware: when the request came through Cloudflare, make req.ip the visitor's real address from CF-Connecting-IP,
 * so rate limits, fraud checks, sign-in history and the human check all see the visitor, not Cloudflare.
 * The address Cloudflare connected from is kept in req.proxyIp. Anything else is left exactly as before.
 */
export function cloudflareClientIp(req, _res, next) {
  const seen = req.ip;
  if (isCloudflareIp(seen)) {
    const real = String(req.get('cf-connecting-ip') || '').trim();
    if (isIP(real)) {
      Object.defineProperty(req, 'proxyIp', { value: seen, configurable: true });
      Object.defineProperty(req, 'ip', { value: real, configurable: true, enumerable: true });
    }
  }
  next();
}
