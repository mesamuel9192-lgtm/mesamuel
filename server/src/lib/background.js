import { waitUntil } from '@vercel/functions';

/**
 * Run work after the response without making the caller wait or fail.
 * On a long-running server this is plain fire-and-forget. On Vercel a function can be frozen as soon as the
 * response is sent, so the work is registered with waitUntil, which keeps the function alive until it settles.
 * `task` is a function (started on the next tick, after the current request's own work) or a promise.
 */
export function background(task, label = 'background task') {
  const p = (typeof task === 'function' ? new Promise(r => setImmediate(r)).then(task) : Promise.resolve(task))
    .catch(e => { if (process.env.NODE_ENV !== 'test') console.error(`${label} failed:`, e?.message || e); });
  try { waitUntil(p); } catch { /* not on Vercel */ }
  return p;
}
