// Platform settings live in the Website project (recommendation weights, map, invitation limits, jobs, pricing).
import { db } from '../db.js';

const cache = new Map(); // short cache so every request doesn't hit the Website project
const TTL = 10_000;

export async function getSetting(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const row = await db.website.one('SELECT value FROM settings WHERE key=$1', [key]);
  cache.set(key, { value: row?.value ?? null, at: Date.now() });
  return row?.value ?? null;
}

export async function setSetting(key, value, adminId) {
  await db.website.query(
    `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1,$2,$3,now())
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [key, value, adminId],
  );
  cache.delete(key);
}

export const clearSettingsCache = () => cache.clear();
