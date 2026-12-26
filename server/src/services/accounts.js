/**
 * The account registry (admin.accounts) and everything that has to stay consistent across projects:
 * registration, contact changes, and admin actions on member accounts. See docs/ARCHITECTURE.md §3–4.
 */
import { db, userDb } from '../db.js';
import { sha256 } from '../lib/crypto.js';
import { conflict, notFound, HttpError } from '../lib/http.js';
import { enqueue, deliverNow, emit } from './sync.js';

export const emailHash = e => sha256('email:' + String(e).trim().toLowerCase());
export const phoneHash = p => (p ? sha256('phone:' + p) : null);

const unavailable = () => new HttpError(503, "We couldn't complete that right now. Please try again in a minute.");
const DUP = {
  email: 'An account with this email already exists. Try logging in.',
  phone: 'This phone number is already used by another account.',
};
function duplicateError(e) {
  const where = `${e.constraint || ''} ${e.detail || ''} ${e.message || ''}`;
  const fields = {};
  if (/email/i.test(where)) fields.email = DUP.email;
  if (/phone/i.test(where)) fields.phone = DUP.phone;
  return conflict('An account already uses these details.', Object.keys(fields).length ? fields : undefined);
}

/** Which of these details are already taken (Postgres reports only the first unique violation). */
export async function takenFields(email, phone, exceptId = null) {
  const rows = await db.admin.many(
    "SELECT email_hash = $1 AS e, phone_hash = $2 AS p FROM accounts WHERE state <> 'released' AND (email_hash = $1 OR phone_hash = $2) AND ($3::uuid IS NULL OR id <> $3)",
    [email ? emailHash(email) : null, phone ? phoneHash(phone) : null, exceptId]).catch(() => []);
  const fields = {};
  if (rows.some(r => r.e)) fields.email = DUP.email;
  if (rows.some(r => r.p)) fields.phone = DUP.phone;
  return Object.keys(fields).length ? conflict('An account already uses these details.', fields) : null;
}

// ---------------------------------------------------------------- Registration
/**
 * Create a member account:
 *  1. reserve the email and phone in the registry (unique across both user projects),
 *  2. create the user in their own project (createLocal runs inside that project's transaction),
 *  3. activate the reservation (retried by the reconciler if the Admin project is briefly unavailable),
 *  4. record the registration IP (parked in the outbox if needed).
 */
export async function createAccount({ id, role, email, phone, ip, userAgent, geo = {}, isSample = false }, createLocal) {
  try {
    await db.admin.query(
      'INSERT INTO accounts (id, role, email_hash, phone_hash, registration_ip, is_sample) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, role, emailHash(email), phoneHash(phone), ip, isSample]);
  } catch (e) {
    if (e.code === '23505') throw (await takenFields(email, phone)) || duplicateError(e);
    console.error('[accounts] registry unavailable during registration:', e.message);
    throw unavailable();
  }
  const project = userDb(role);
  let activation;
  try {
    activation = await project.tx(async c => {
      await createLocal(c);
      return enqueue(c, 'account_activate', { accountId: id });
    });
  } catch (e) {
    // Undo the reservation. If even that fails, the reconciler releases stale reservations.
    await db.admin.query("UPDATE accounts SET state='released', updated_at=now() WHERE id=$1 AND state='pending'", [id]).catch(() => {});
    if (e.code === '23505') throw duplicateError(e);
    throw e;
  }
  await deliverNow(project, activation);
  await emit(project, 'ip_seen', { accountId: id, event: 'register', ip, userAgent, geo });
}

/** Reservations still pending after 10 minutes: activate them if the user exists, release them otherwise. */
export async function reconcilePendingAccounts() {
  const rows = await db.admin.many("SELECT id, role FROM accounts WHERE state='pending' AND created_at < now() - interval '10 minutes' LIMIT 200");
  let activated = 0, released = 0;
  for (const r of rows) {
    const exists = await userDb(r.role).one('SELECT 1 FROM users WHERE id=$1', [r.id]).catch(() => undefined);
    if (exists === undefined) continue; // user project unreachable: try next time
    if (exists) { await db.admin.query("UPDATE accounts SET state='active', activated_at=now(), updated_at=now() WHERE id=$1 AND state='pending'", [r.id]); activated++; }
    else { await db.admin.query("UPDATE accounts SET state='released', updated_at=now() WHERE id=$1 AND state='pending'", [r.id]); released++; }
  }
  return { activated, released };
}

// ---------------------------------------------------------------- Contact changes
/**
 * Change a member's email and/or phone. The registry is updated first (so a duplicate is caught across both
 * projects), then the user's own project via applyLocal(). If that fails, the registry is put back.
 */
export async function changeContact(user, { email, phone }, applyLocal) {
  const before = await db.admin.one('SELECT email_hash, phone_hash FROM accounts WHERE id=$1', [user.id]).catch(() => { throw unavailable(); });
  if (!before) throw unavailable();
  const next = { email_hash: email ? emailHash(email) : before.email_hash, phone_hash: phone ? phoneHash(phone) : before.phone_hash };
  try {
    await db.admin.query('UPDATE accounts SET email_hash=$2, phone_hash=$3, updated_at=now() WHERE id=$1', [user.id, next.email_hash, next.phone_hash]);
  } catch (e) {
    if (e.code === '23505') throw (await takenFields(email, phone, user.id)) || duplicateError(e);
    throw unavailable();
  }
  try {
    await applyLocal();
  } catch (e) {
    await emit(userDb(user.role), 'account_contact', { accountId: user.id, emailHash: before.email_hash, phoneHash: before.phone_hash });
    if (e.code === '23505') throw duplicateError(e);
    throw e;
  }
}

// ---------------------------------------------------------------- Admin actions
export const ACCOUNT_ACTIONS = ['suspend', 'ban', 'restore', 'revoke_sessions', 'require_verification'];
const STATUS_AFTER = { suspend: 'suspended', ban: 'banned', restore: 'active' };

/** Apply an action in the user's own project, where it is enforced on every request. */
async function applyInUserProject(acc, action, reason) {
  const u = userDb(acc.role);
  await u.tx(async c => {
    if (STATUS_AFTER[action]) {
      await c.query(
        `UPDATE users SET status=$2, status_reason=$3, updated_at=now()
           ${action === 'restore' ? ', failed_logins=0, locked_until=NULL' : ''} WHERE id=$1`,
        [acc.id, STATUS_AFTER[action], action === 'restore' ? null : reason]);
    }
    if (['suspend', 'ban', 'revoke_sessions'].includes(action)) {
      await c.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [acc.id]);
    }
    // A restricted employer's open jobs are hidden.
    if (acc.role === 'employer' && ['suspend', 'ban'].includes(action)) {
      await c.query("UPDATE jobs SET status='paused', updated_at=now() WHERE employer_id=$1 AND status='published'", [acc.id]);
    }
    if (action === 'require_verification') {
      await c.query('UPDATE users SET email_verified_at=NULL, phone_verified_at=NULL, updated_at=now() WHERE id=$1', [acc.id]);
    }
  });
}

async function finishAction(accountId, actionId, action, reason) {
  await db.admin.tx(async c => {
    if (STATUS_AFTER[action]) {
      await c.query('UPDATE accounts SET status=$2, status_reason=$3, updated_at=now() WHERE id=$1', [accountId, STATUS_AFTER[action], action === 'restore' ? null : reason]);
    }
    if (action === 'require_verification') await c.query('UPDATE accounts SET verification_required=true, updated_at=now() WHERE id=$1', [accountId]);
    await c.query("UPDATE account_actions SET result='done', completed_at=now() WHERE id=$1", [actionId]);
  });
}

/**
 * Suspend, ban, restore, revoke sessions or require verification.
 * 1. the action is recorded (pending) — no record, no action;
 * 2. it is applied in the user's project (enforcement);
 * 3. the registry mirror is updated and the action marked done (finished by the reconciler if this step fails).
 */
export async function performAccountAction(adminId, accountId, action, reason) {
  const acc = await db.admin.one("SELECT id, role, status FROM accounts WHERE id=$1 AND state='active'", [accountId]).catch(() => null);
  if (!acc) throw notFound('Account not found.');
  const act = await db.admin.one('INSERT INTO account_actions (account_id, admin_id, action, reason) VALUES ($1,$2,$3,$4) RETURNING id', [acc.id, adminId, action, reason]);
  try {
    await applyInUserProject(acc, action, reason);
  } catch (e) {
    await db.admin.query("UPDATE account_actions SET result='failed', error=$2, completed_at=now() WHERE id=$1", [act.id, String(e.message).slice(0, 300)]).catch(() => {});
    console.error('[accounts] action failed in user project:', e.message);
    throw new HttpError(502, "The account's project couldn't be updated, so nothing was changed. Please try again.");
  }
  await finishAction(acc.id, act.id, action, reason).catch(e => console.error('[accounts] action applied; registry update deferred:', e.message));
  return { actionId: act.id, role: acc.role };
}

// ---------------------------------------------------------------- Deleting a member account
/**
 * Delete a member's account and personal data in every project. A transaction can't span four databases, so the
 * steps are safe to repeat and run in this order:
 *  1. the deletion is recorded (account_actions) and the registry marks the account 'deleting';
 *  2. the user's own project: banned and signed out at once, so the account can't be used while the rest runs;
 *  3. their data in the other projects: applications, invitations, interviews, saved items, reviews, blocks and the
 *     conversations they took part in (Employer project), saved jobs that point at an employer's jobs (Job Seeker
 *     project), and their user id on site traffic (Website project, kept without it);
 *  4. the user row in their own project (its own tables go with it: profile, sessions, jobs, notifications...);
 *  5. the registry keeps the account as 'deleted' with no email or phone, so the audit log and admin actions still
 *     point at it, and the email can be used for a new account.
 * If a step fails, the account stays 'deleting' (it can't be used) and pressing Delete again finishes the job.
 */
export async function deleteMemberAccount(adminId, accountId, reason) {
  const acc = await db.admin.one("SELECT id, role, state FROM accounts WHERE id=$1 AND state IN ('active','deleting')", [accountId]).catch(() => { throw unavailable(); });
  if (!acc) throw notFound('Account not found.');
  const act = await db.admin.one("INSERT INTO account_actions (account_id, admin_id, action, reason) VALUES ($1,$2,'delete',$3) RETURNING id", [acc.id, adminId, reason]);
  await db.admin.query("UPDATE accounts SET state='deleting', updated_at=now() WHERE id=$1", [acc.id]);
  const own = userDb(acc.role);
  try {
    await own.query("UPDATE users SET status='banned', status_reason='Account being deleted', updated_at=now() WHERE id=$1", [acc.id]);
    await own.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [acc.id]);
    await db.employer.tx(async c => {
      const conv = (await c.query('SELECT conversation_id FROM conversation_participants WHERE user_id=$1', [acc.id])).rows.map(r => r.conversation_id);
      if (conv.length) await c.query('DELETE FROM conversations WHERE id = ANY($1::uuid[])', [conv]);
      await c.query('DELETE FROM blocks WHERE blocker_id=$1 OR blocked_id=$1', [acc.id]);
      await c.query('DELETE FROM reviews WHERE reviewer_id=$1 OR subject_id=$1', [acc.id]);
      if (acc.role === 'caregiver') {
        for (const t of ['applications', 'invitations', 'interviews', 'match_scores', 'saved_caregivers']) await c.query(`DELETE FROM ${t} WHERE caregiver_id=$1`, [acc.id]);
      }
    });
    if (acc.role === 'employer') {
      const jobs = (await db.employer.many('SELECT id FROM jobs WHERE employer_id=$1', [acc.id])).map(r => r.id);
      if (jobs.length) await db.jobseeker.query('DELETE FROM saved_jobs WHERE job_id = ANY($1::uuid[])', [jobs]);
    }
    await db.website.query('UPDATE site_events SET user_id=NULL WHERE user_id=$1', [acc.id]);
    await own.tx(async c => {
      await c.query("DELETE FROM outbox WHERE delivered_at IS NULL AND payload->>'accountId' = $1", [acc.id]);
      await c.query('DELETE FROM users WHERE id=$1', [acc.id]);
    });
  } catch (e) {
    await db.admin.query("UPDATE account_actions SET result='failed', error=$2, completed_at=now() WHERE id=$1", [act.id, String(e.message).slice(0, 300)]).catch(() => {});
    console.error('[accounts] delete did not finish:', e.message);
    throw new HttpError(502, 'The account could not be deleted everywhere yet. It is blocked from use; press Delete again to finish.');
  }
  await db.admin.tx(async c => {
    await c.query(`UPDATE accounts SET state='deleted', deleted_at=now(), email_hash='deleted:' || id::text, phone_hash=NULL,
                     status='banned', status_reason='Deleted by an administrator', updated_at=now() WHERE id=$1`, [acc.id]);
    await c.query("UPDATE account_actions SET result='done', completed_at=now() WHERE id=$1", [act.id]);
  });
  return { actionId: act.id, role: acc.role };
}

/** Actions left pending (the server stopped mid-way, or the registry update failed): finish or fail them. */
export async function reconcileActions() {
  const rows = await db.admin.many(
    `SELECT x.id, x.account_id, x.action, x.reason, x.created_at, a.role FROM account_actions x JOIN accounts a ON a.id=x.account_id
      WHERE x.result='pending' AND x.action <> 'delete' AND x.created_at < now() - interval '2 minutes' ORDER BY x.id LIMIT 100`);
  let finished = 0, failed = 0;
  for (const r of rows) {
    const u = await userDb(r.role).one(
      `SELECT status, email_verified_at, phone_verified_at,
              (SELECT count(*)::int FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND created_at < $2) AS live_sessions
         FROM users WHERE id=$1`, [r.account_id, r.created_at]).catch(() => undefined);
    if (u === undefined) continue;
    const applied = !u ? false
      : STATUS_AFTER[r.action] ? u.status === STATUS_AFTER[r.action]
        : r.action === 'require_verification' ? !u.email_verified_at && !u.phone_verified_at
          : u.live_sessions === 0;
    if (applied) { await finishAction(r.account_id, r.id, r.action, r.reason); finished++; }
    else { await db.admin.query("UPDATE account_actions SET result='failed', error='Not applied in the user project', completed_at=now() WHERE id=$1", [r.id]); failed++; }
  }
  return { finished, failed };
}
