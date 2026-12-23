import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

/**
 * Private file storage. Files are never public: they are served through GET /api/files/:project/:id,
 * which checks who is asking.
 *  - local:    a folder outside the public site directory (development)
 *  - supabase: a private bucket in the project that owns the file (Job Seeker or Employer), reached with
 *              that project's service-role key from the backend only. Create the bucket as private.
 */
function supabase(project) {
  const p = config.projects[project];
  if (!p?.supabaseUrl || !p.serviceRoleKey) throw new Error(`Supabase Storage is not configured for ${project}`);
  const base = `${p.supabaseUrl.replace(/\/$/, '')}/storage/v1/object/${encodeURIComponent(config.storage.bucket)}`;
  const headers = { Authorization: `Bearer ${p.serviceRoleKey}`, apikey: p.serviceRoleKey };
  return { base, headers };
}

export async function putFile(project, buffer, ext, mime) {
  const key = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${ext}`;
  if (config.storage.driver === 'supabase') {
    const s = supabase(project);
    const res = await fetch(`${s.base}/${key}`, { method: 'POST', headers: { ...s.headers, 'Content-Type': mime, 'x-upsert': 'false' }, body: buffer });
    if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
  } else {
    const full = path.join(config.storage.dir, project, key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, buffer, { mode: 0o600 });
  }
  return key;
}

export async function getFile(project, key) {
  if (config.storage.driver === 'supabase') {
    const s = supabase(project);
    const res = await fetch(`${s.base}/${key}`, { headers: s.headers });
    if (!res.ok) throw new Error(`Storage download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
  const root = path.join(config.storage.dir, project);
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new Error('bad storage key');
  return fs.readFile(full);
}

export async function deleteFile(project, key) {
  if (config.storage.driver === 'supabase') {
    const s = supabase(project);
    await fetch(`${s.base}/${key}`, { method: 'DELETE', headers: s.headers });
    return;
  }
  await fs.rm(path.resolve(config.storage.dir, project, key), { force: true });
}
