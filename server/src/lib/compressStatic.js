// Compressed pages, styles and scripts (brotli, or gzip for older browsers) for the site's own files.
// Used when the server runs on its own (local and other hosts). On Vercel its network already compresses every
// response, so this is not used there. Each file is compressed once and kept in memory until it changes.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const TEXT = /\.(html|css|js|mjs|svg|json|txt|xml|webmanifest)$/i;
const MAX_BYTES = 2 * 1024 * 1024;   // larger files are sent as they are

export function compressedStatic(root, setHeaders = () => {}) {
  const base = path.resolve(root);
  const cache = new Map();             // file + encoding -> { mtimeMs, size, body, etag }
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const accept = String(req.headers['accept-encoding'] || '');
    const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    if (!enc) return next();
    let rel;
    try { rel = decodeURIComponent(req.path); } catch { return next(); }
    if (rel.split('/').some(part => part.startsWith('.'))) return next();     // no hidden files, no "..", as express.static
    if (rel.endsWith('/')) rel += 'index.html';
    let file = path.resolve(base, '.' + rel);
    if (file !== base && !file.startsWith(base + path.sep)) return next();
    if (!path.extname(file)) file += '.html';                                  // clean addresses: /about -> about.html
    if (!TEXT.test(file)) return next();
    let stat;
    try { stat = fs.statSync(file); } catch { return next(); }
    if (!stat.isFile() || stat.size > MAX_BYTES) return next();
    const key = file + '|' + enc;
    let hit = cache.get(key);
    if (!hit || hit.mtimeMs !== stat.mtimeMs || hit.size !== stat.size) {
      const raw = fs.readFileSync(file);
      const body = enc === 'br'
        ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
        : zlib.gzipSync(raw, { level: 9 });
      hit = { mtimeMs: stat.mtimeMs, size: stat.size, body, etag: `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}-${enc}"` };
      cache.set(key, hit);
    }
    res.type(path.extname(file));
    res.set({ 'Content-Encoding': enc, Vary: 'Accept-Encoding', ETag: hit.etag, 'Last-Modified': stat.mtime.toUTCString() });
    setHeaders(res, file);
    if (req.headers['if-none-match'] === hit.etag) return res.status(304).end();
    res.set('Content-Length', String(hit.body.length));
    return req.method === 'HEAD' ? res.end() : res.end(hit.body);
  };
}
