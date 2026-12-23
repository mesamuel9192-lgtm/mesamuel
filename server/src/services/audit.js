import { userDb } from '../db.js';
import { clientIp } from '../lib/ip.js';
import { emit } from './sync.js';

/** Who is acting: a staff member (admin app), a member (public app), or the system. */
function actor(req) {
  if (req?.admin) return { actorType: 'admin', actorId: req.admin.id, source: null };
  if (req?.user) return { actorType: req.user.role, actorId: req.user.id, source: userDb(req.user.role) };
  return { actorType: 'system', actorId: null, source: null };
}

/**
 * Record who did what in the Admin project's audit log. Never put passwords, codes or tokens in meta.
 * Staff actions must be logged, so a failure is an error. A member's action is never lost:
 * if the Admin project is unavailable it waits in their project's outbox.
 */
export function audit(req, action, targetType = null, targetId = null, meta = {}) {
  const a = actor(req);
  return emit(a.source, 'audit', {
    actorType: a.actorType, actorId: a.actorId, action, targetType,
    targetId: targetId == null ? null : String(targetId), ip: clientIp(req), meta,
  });
}

/** Security-relevant events: failed logins, lockouts, blocked admin IPs, MFA failures. */
export function securityEvent(req, kind, { accountId = null, adminId = null, role = null, meta = {} } = {}) {
  return emit(role ? userDb(role) : null, 'security_event', { accountId, adminId, kind, ip: clientIp(req), meta })
    .catch(e => console.error('[audit] security event lost:', kind, e.message));
}
