/**
 * The employer's own image for a collected job (jobs.image_url: the page's og:image, read by the collector), served
 * through this server instead of hot-linked: visitors' browsers never contact the employer's image host, and the
 * site's Content-Security-Policy stays "img-src 'self'".
 *
 * The URL came from someone else's web page, so it is fetched carefully: https only, public addresses only (checked
 * for each redirect), images only (no SVG), at most 3 MB, 6 seconds. Responses are cached by browsers and the CDN.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { isPrivateIp } from '../lib/ip.js';

const TYPES = /^image\/(png|jpe?g|webp|gif|avif)$/i;
const ICON_TYPES = /^image\/(png|jpe?g|webp|gif|avif|x-icon|vnd\.microsoft\.icon)$/i;
const MAX_BYTES = 3 * 1024 * 1024;

export async function publicHost(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return !isPrivateIp(host);
  if (!/\.[a-z]{2,}$/i.test(host) || /(^|\.)(localhost|local|internal)$/i.test(host)) return false;
  const addrs = await dns.lookup(host, { all: true }).catch(() => []);
  return addrs.length > 0 && addrs.every(a => !isPrivateIp(a.address));
}

/** { type, body } or null when the image can't be served. */
export async function fetchJobImage(url, { fetchImpl = fetch, icons = false } = {}) {
  let current = url;
  for (let hop = 0; hop < 3; hop++) {
    if (!(await publicHost(current))) return null;
    const res = await fetchImpl(current, {
      redirect: 'manual', signal: AbortSignal.timeout(6000),
      headers: { 'User-Agent': 'SkiledJob image preview (+https://mesamuel.vercel.app)', Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif' },
    }).catch(() => null);
    if (!res) return null;
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), current).href;
      continue;
    }
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!res.ok || !(icons ? ICON_TYPES : TYPES).test(type)) return null;
    if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) return null;
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) { await reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
    return { type: type.toLowerCase(), body: Buffer.concat(chunks.map(c => Buffer.from(c))) };
  }
  return null;
}
