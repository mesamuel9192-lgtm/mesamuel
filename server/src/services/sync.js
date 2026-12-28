/**
 * Cross-project delivery to the Admin project.
 *
 * Something that happens in a user project (a registration, a login, an audit entry) often needs a record in the
 * Admin project too. The two can't share a transaction, so:
 *   - emit():    try to write to Admin now; if Admin can't be reached, park the event in the source project's
 *                `outbox` table instead.
 *   - enqueue(): write the event into the outbox inside the caller's own transaction (all-or-nothing with the change).
 *   - flushOutbox(): the reconciler delivers parked events later, with backoff.
 * Every event has a UUID and every Admin write is keyed on it, so delivering an event twice changes nothing.
 */
import crypto from 'node:crypto';
import { db } from '../db.js';
import { background } from '../lib/background.js';

const admin = () => db.admin;

const handlers = {
  async audit(p, eventId) {
    await admin().query(
      `INSERT INTO audit_logs (source_event_id, actor_type, actor_id, action, target_type, target_id, ip, meta, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, coalesce($9::timestamptz, now())) ON CONFLICT (source_event_id) DO NOTHING`,
      [eventId, p.actorType, p.actorId, p.action, p.targetType, p.targetId, p.ip, p.meta || {}, p.at]);
  },
  async security_event(p, eventId) {
    await admin().query(
      `INSERT INTO security_events (source_event_id, account_id, admin_id, kind, ip, meta, created_at)
       VALUES ($1,$2,$3,$4,$5,$6, coalesce($7::timestamptz, now())) ON CONFLICT (source_event_id) DO NOTHING`,
      [eventId, p.accountId ?? null, p.adminId ?? null, p.kind, p.ip, p.meta || {}, p.at]);
  },
  /** A registration or sign-in from an IP. Also updates the registry and queues risk analysis. */
  async ip_seen(p, eventId) {
    const r = await admin().query(
      `INSERT INTO ip_history (source_event_id, account_id, event, ip, user_agent, created_at, country, region, city, lat, lng)
       SELECT $1,$2,$3,$4,$5, coalesce($6::timestamptz, now()), $7, $8, $9, $10, $11 WHERE EXISTS (SELECT 1 FROM accounts WHERE id=$2)
       ON CONFLICT (source_event_id) DO NOTHING`,
      [eventId, p.accountId, p.event, p.ip, p.userAgent, p.at, p.geo?.country ?? null, p.geo?.region ?? null, p.geo?.city ?? null, p.geo?.lat ?? null, p.geo?.lng ?? null]);
    if (p.event === 'login') {
      await admin().query('UPDATE accounts SET last_login_at=greatest(coalesce(last_login_at, $3::timestamptz), $3::timestamptz), last_login_ip=$2, updated_at=now() WHERE id=$1',
        [p.accountId, p.ip, p.at || new Date().toISOString()]);
    }
    if (r.rowCount === 0 && !(await admin().query('SELECT 1 FROM accounts WHERE id=$1', [p.accountId])).rowCount) {
      throw new Error('account not in registry yet'); // retried after the account is activated
    }
    const { analyzeAccount } = await import('./risk.js');
    background(() => analyzeAccount(p.accountId, p.ip), 'risk analysis');
    if (p.geo?.country) {
      const { checkSignInLocations } = await import('./locationFlags.js');
      background(() => checkSignInLocations(p.accountId), 'sign-in location check');
    }
  },
  async account_activate(p) {
    await admin().query("UPDATE accounts SET state='active', activated_at=coalesce(activated_at, now()), updated_at=now() WHERE id=$1 AND state='pending'", [p.accountId]);
  },
  /** The member verified their email and phone again (clears "verification required"). */
  async account_verified(p) {
    await admin().query('UPDATE accounts SET verification_required=false, updated_at=now() WHERE id=$1', [p.accountId]);
  },
  async account_contact(p) {
    await admin().query('UPDATE accounts SET email_hash=$2, phone_hash=$3, updated_at=now() WHERE id=$1', [p.accountId, p.emailHash, p.phoneHash]);
  },
};

export const EVENT_KINDS = Object.keys(handlers);

/** Deliver now; if the Admin project is unavailable, park the event in sourceDb's outbox. */
export async function emit(sourceDb, kind, payload) {
  const eventId = crypto.randomUUID();
  const p = { ...payload, at: payload.at || new Date().toISOString() };
  try {
    await handlers[kind](p, eventId);
  } catch (e) {
    if (!sourceDb) throw e;
    await sourceDb.query('INSERT INTO outbox (event_id, kind, payload, last_error) VALUES ($1,$2,$3,$4)', [eventId, kind, p, String(e.message).slice(0, 300)])
      .catch(err => console.error(`[sync] could not deliver or park ${kind}:`, err.message));
  }
}

/** Add an event to the outbox inside the caller's transaction (client is a pg client from db.X.tx). */
export async function enqueue(client, kind, payload) {
  const eventId = crypto.randomUUID();
  await client.query('INSERT INTO outbox (event_id, kind, payload) VALUES ($1,$2,$3)', [eventId, kind, { ...payload, at: payload.at || new Date().toISOString() }]);
  return eventId;
}

/** Try to deliver one queued event right away (used right after the transaction that queued it). */
export async function deliverNow(sourceDb, eventId) {
  const row = await sourceDb.one('SELECT * FROM outbox WHERE event_id=$1 AND delivered_at IS NULL', [eventId]);
  if (!row) return true;
  try {
    await handlers[row.kind](row.payload, row.event_id);
    await sourceDb.query('UPDATE outbox SET delivered_at=now() WHERE id=$1', [row.id]);
    return true;
  } catch (e) {
    await sourceDb.query('UPDATE outbox SET attempts=attempts+1, last_error=$2 WHERE id=$1', [row.id, String(e.message).slice(0, 300)]).catch(() => {});
    return false;
  }
}

/** Deliver parked events from one user project. Backoff: 1, 2, 4 ... up to 60 minutes. */
export async function flushOutbox(sourceDb, limit = 200) {
  let delivered = 0, failed = 0;
  await sourceDb.tx(async c => {
    const rows = (await c.query(
      'SELECT * FROM outbox WHERE delivered_at IS NULL AND next_attempt_at <= now() ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED', [limit])).rows;
    for (const row of rows) {
      try {
        if (!handlers[row.kind]) throw new Error(`unknown event kind ${row.kind}`);
        await handlers[row.kind](row.payload, row.event_id);
        await c.query('UPDATE outbox SET delivered_at=now(), last_error=NULL WHERE id=$1', [row.id]);
        delivered++;
      } catch (e) {
        await c.query(
          `UPDATE outbox SET attempts=attempts+1, last_error=$2,
             next_attempt_at = now() + make_interval(mins => least(60, power(2, attempts)::int)) WHERE id=$1`,
          [row.id, String(e.message).slice(0, 300)]);
        failed++;
      }
    }
  });
  return { delivered, failed };
}
