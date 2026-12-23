/** Normalise IPv4-mapped IPv6 addresses (::ffff:1.2.3.4 -> 1.2.3.4). Uses Express's req.ip (honours TRUST_PROXY). */
export const clientIp = req => (req?.ip || '').replace(/^::ffff:/, '') || null;

/** Private, loopback and reserved ranges: never sent to an IP intelligence provider. */
export function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip.includes(':')) return /^(::1$|fc|fd|fe80)/i.test(ip);
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
