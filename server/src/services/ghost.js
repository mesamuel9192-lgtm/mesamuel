/**
 * Ghost accounts: employer accounts run by Super Admins to find fraud.
 *  - A ghost cannot sign in and gets no email. It and its jobs never appear in search, on the map, in lists, counts
 *    or on employer pages (OPEN_JOB leaves them out; the public employer page too).
 *  - A ghost's job is visible only to members a Super Admin invited to it (or who already applied), and never to a
 *    member it is hidden from.
 *  - When a member reports a ghost (or its job or message), the ghost is hidden from them at once, their open
 *    invitations from it are closed, and they are marked safe in the Admin project.
 *  - What members do with a ghost is kept in Admin (ghost_events): indicators for a person to review, not proof.
 */
import { db } from '../db.js';

const em = () => db.employer;

export async function isGhost(userId) {
  if (!userId || !/^[0-9a-f-]{36}$/i.test(String(userId))) return false;
  return !!(await em().one('SELECT 1 FROM users WHERE id=$1 AND is_ghost', [userId]).catch(() => null));
}

/** Ghost ids hidden from this member. */
export async function hiddenGhostIds(viewerId) {
  if (!viewerId) return new Set();
  const rows = await em().many('SELECT ghost_id FROM ghost_hidden WHERE viewer_id=$1', [viewerId]).catch(() => []);
  return new Set(rows.map(r => r.ghost_id));
}

/** May this member see this job? Jobs of ordinary employers: yes. A ghost's job: only when invited to it (or already
 *  applied), and not hidden from them. row: a job row with employer_id and emp_ghost (JOB_CARD_SQL). */
export async function ghostJobVisible(row, viewerId) {
  if (!row?.emp_ghost) return true;
  if (!viewerId || viewerId === row.employer_id) return viewerId === row.employer_id;
  const r = await em().one(
    `SELECT NOT EXISTS (SELECT 1 FROM ghost_hidden WHERE ghost_id=$1 AND viewer_id=$3)
        AND (EXISTS (SELECT 1 FROM invitations WHERE job_id=$2 AND caregiver_id=$3)
             OR EXISTS (SELECT 1 FROM applications WHERE job_id=$2 AND caregiver_id=$3)) AS ok`, [row.employer_id, row.id, viewerId]);
  return !!r?.ok;
}

export async function recordGhostEvent({ ghostId, accountId = null, kind, jobId = null, adminId = null, detail = {} }) {
  await db.admin.query('INSERT INTO ghost_events (ghost_id, account_id, kind, job_id, admin_id, detail) VALUES ($1,$2,$3,$4,$5,$6)',
    [ghostId, accountId, kind, jobId, adminId, JSON.stringify(detail)]).catch(e => console.error('[ghost] event not recorded', e.message));
}

/** Hide a ghost from a member: their open invitations from it close, and it no longer appears anywhere for them. */
export async function hideGhostFrom(ghostId, viewerId, reason, adminId = null) {
  await em().tx(async c => {
    await c.query('INSERT INTO ghost_hidden (ghost_id, viewer_id, reason) VALUES ($1,$2,$3) ON CONFLICT (ghost_id, viewer_id) DO NOTHING', [ghostId, viewerId, reason]);
    await c.query("UPDATE invitations SET status='expired', responded_at=coalesce(responded_at, now()) WHERE employer_id=$1 AND caregiver_id=$2 AND status IN ('sent','viewed')", [ghostId, viewerId]);
  });
  await recordGhostEvent({ ghostId, accountId: viewerId, kind: 'hidden', adminId, detail: { reason } });
}

/** A member reported a ghost (or its job or message): hide it from them and mark them safe. */
export async function ghostReported({ ghostId, reporterId, targetType, targetId, reason }) {
  await recordGhostEvent({ ghostId, accountId: reporterId, kind: 'reported', jobId: targetType === 'job' ? targetId : null, detail: { targetType, reason } });
  await hideGhostFrom(ghostId, reporterId, 'reported');
  await db.admin.query(
    "UPDATE accounts SET trust_status='safe', trust_reason=coalesce(trust_reason, 'Reported a ghost account instead of engaging with it'), trust_at=coalesce(trust_at, now()), updated_at=now() WHERE id=$1",
    [reporterId]).catch(e => console.error('[ghost] safe mark not saved', e.message));
}

// ---------- Ghost job seekers (Job Seeker project) ----------
// Seen only by the employers a Super Admin chose (ghost_viewers), each of whom sees it near their own ZIP; never by
// anyone else, and no longer by an employer who reported it or was taken off the list.
const js = () => db.jobseeker;

export async function isSeekerGhost(userId) {
  if (!userId || !/^[0-9a-f-]{36}$/i.test(String(userId))) return false;
  return !!(await js().one('SELECT 1 FROM users WHERE id=$1 AND is_ghost', [userId]).catch(() => null));
}

/** Where a ghost job seeker seems to be for this employer ({ location_id }), or null when they may not see it. */
export async function seekerGhostView(ghostId, viewerId) {
  if (!viewerId) return null;
  return js().one('SELECT location_id FROM ghost_viewers WHERE ghost_id=$1 AND viewer_id=$2 AND hidden_at IS NULL', [ghostId, viewerId]).catch(() => null);
}

/** Ghost job seekers this employer may no longer see (reported, or taken off the list). */
export async function hiddenSeekerGhostIds(viewerId) {
  if (!viewerId) return new Set();
  const rows = await js().many('SELECT ghost_id FROM ghost_viewers WHERE viewer_id=$1 AND hidden_at IS NOT NULL', [viewerId]).catch(() => []);
  return new Set(rows.map(r => r.ghost_id));
}

export async function hideSeekerGhostFrom(ghostId, viewerId, reason, adminId = null) {
  await js().query(
    `INSERT INTO ghost_viewers (ghost_id, viewer_id, hidden_at, hidden_reason) VALUES ($1,$2, now(), $3)
     ON CONFLICT (ghost_id, viewer_id) DO UPDATE SET hidden_at=coalesce(ghost_viewers.hidden_at, now()), hidden_reason=EXCLUDED.hidden_reason`, [ghostId, viewerId, reason]);
  await recordGhostEvent({ ghostId, accountId: viewerId, kind: reason === 'reported' ? 'hidden' : 'unshown', adminId, detail: { reason } });
}

/** An employer reported a ghost job seeker (or its message): hide it from them and mark them safe. */
export async function seekerGhostReported({ ghostId, reporterId, targetType, reason }) {
  await recordGhostEvent({ ghostId, accountId: reporterId, kind: 'reported', detail: { targetType, reason } });
  await hideSeekerGhostFrom(ghostId, reporterId, 'reported');
  await db.admin.query(
    "UPDATE accounts SET trust_status='safe', trust_reason=coalesce(trust_reason, 'Reported a ghost account instead of engaging with it'), trust_at=coalesce(trust_at, now()), updated_at=now() WHERE id=$1",
    [reporterId]).catch(e => console.error('[ghost] safe mark not saved', e.message));
}
