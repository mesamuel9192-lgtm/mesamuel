/**
 * Account risk scoring (0-100) for admin review.
 * Signals come from all three data projects; weights and thresholds live in admin.security_config ('fraud_rules')
 * and can be changed by a Super Admin. Scores only raise alerts for people to review: nothing is blocked automatically,
 * and no single indicator (a VPN, a shared IP) is treated as proof of anything.
 */
import { config } from '../config.js';
import { db, userDb } from '../db.js';
import { lookupIp } from './ipintel.js';

export const SIGNALS = ['vpn', 'proxy', 'tor', 'datacenter', 'shared_ip', 'failed_logins', 'reports', 'message_burst', 'invitation_burst', 'unverified_old'];

export const DEFAULT_RULES = {
  weights: { vpn: 10, proxy: 20, tor: 30, datacenter: 10, shared_ip: 20, failed_logins: 15, reports: 25, message_burst: 15, invitation_burst: 15, unverified_old: 5 },
  thresholds: { alert: 40, high: 70 },
  shared_ip_min_accounts: 4, failed_logins_min: 5, reports_min: 2, message_burst_min: 60, invitation_burst_min: 20,
  // Sign-in location alerts (services/locationFlags.js): sign-ins away from the member's own state before an alert,
  // different states/countries in 30 days, and different cities in 7 days.
  location_mismatch_min: 1, location_states_30d: 3, location_cities_7d: 4,
};

/** Pure: which signals fire for these facts, and the resulting score. */
export function scoreRisk(facts, rules = DEFAULT_RULES) {
  const r = { ...DEFAULT_RULES, ...rules, weights: { ...DEFAULT_RULES.weights, ...(rules.weights || {}) } };
  const fired = {
    vpn: !!facts.intel?.is_vpn,
    proxy: !!facts.intel?.is_proxy,
    tor: !!facts.intel?.is_tor,
    datacenter: !!facts.intel?.is_datacenter,
    shared_ip: (facts.sharedIpAccounts || 0) >= r.shared_ip_min_accounts,
    failed_logins: (facts.failedLogins24h || 0) >= r.failed_logins_min,
    reports: (facts.openReports || 0) >= r.reports_min,
    message_burst: (facts.messages24h || 0) >= r.message_burst_min,
    invitation_burst: (facts.invitations24h || 0) >= r.invitation_burst_min,
    unverified_old: !!facts.unverifiedOld,
  };
  const score = Math.min(100, SIGNALS.reduce((s, k) => s + (fired[k] ? Number(r.weights[k]) || 0 : 0), 0));
  const level = score >= r.thresholds.high ? 'high' : score >= r.thresholds.alert ? 'medium' : 'low';
  return { score, level, fired: SIGNALS.filter(k => fired[k]) };
}

export async function getFraudRules() {
  const row = await db.admin.one("SELECT value FROM security_config WHERE key='fraud_rules'");
  // Rules saved before a setting existed get its default.
  const v = row?.value || {};
  return { ...DEFAULT_RULES, ...v, weights: { ...DEFAULT_RULES.weights, ...(v.weights || {}) }, thresholds: { ...DEFAULT_RULES.thresholds, ...(v.thresholds || {}) } };
}

/** Gather facts about one account from every project, score it, store it, and open an alert if needed. */
export async function analyzeAccount(accountId, ip = null) {
  const acc = await db.admin.one('SELECT * FROM accounts WHERE id=$1', [accountId]);
  if (!acc || acc.state === 'released') return null;
  const theIp = ip || acc.last_login_ip || acc.registration_ip;
  const rules = await getFraudRules();
  const em = db.employer;
  const [intel, shared, failed, reports, msgs, invites, user] = await Promise.all([
    lookupIp(theIp).catch(() => null),
    theIp ? db.admin.one("SELECT count(DISTINCT account_id)::int AS n FROM ip_history WHERE ip=$1 AND created_at > now() - interval '7 days'", [theIp]) : null,
    db.admin.one("SELECT count(*)::int AS n FROM security_events WHERE account_id=$1 AND kind IN ('login_failed','account_locked') AND created_at > now() - interval '24 hours'", [accountId]),
    db.admin.one("SELECT count(*)::int AS n FROM reports WHERE reported_account_id=$1 AND status IN ('open','reviewing')", [accountId]),
    em.one("SELECT count(*)::int AS n FROM messages WHERE sender_id=$1 AND created_at > now() - interval '24 hours'", [accountId]).catch(() => null),
    acc.role === 'employer' ? em.one("SELECT count(*)::int AS n FROM invitations WHERE employer_id=$1 AND created_at > now() - interval '24 hours'", [accountId]).catch(() => null) : null,
    userDb(acc.role).one('SELECT created_at, email_verified_at, phone_verified_at FROM users WHERE id=$1', [accountId]).catch(() => null),
  ]);
  const facts = {
    intel,
    sharedIpAccounts: shared?.n || 0,
    failedLogins24h: failed?.n || 0,
    openReports: reports?.n || 0,
    messages24h: msgs?.n || 0,
    invitations24h: invites?.n || 0,
    unverifiedOld: !!user && (!user.email_verified_at || (config.phoneCodes && !user.phone_verified_at)) && Date.now() - new Date(user.created_at) > 7 * 86_400_000,
  };
  const result = scoreRisk(facts, rules);
  const signals = {
    fired: result.fired, ip: theIp, sharedIpAccounts: facts.sharedIpAccounts, failedLogins24h: facts.failedLogins24h,
    openReports: facts.openReports, messages24h: facts.messages24h, invitations24h: facts.invitations24h,
    intel: intel ? { vpn: intel.is_vpn, proxy: intel.is_proxy, tor: intel.is_tor, datacenter: intel.is_datacenter, country: intel.country, city: intel.city } : null,
  };
  await db.admin.tx(async c => {
    await c.query('UPDATE accounts SET risk_score=$2, risk_updated_at=now() WHERE id=$1', [accountId, result.score]);
    await c.query('INSERT INTO risk_scores (account_id, score, signals) VALUES ($1,$2,$3)', [accountId, result.score, signals]);
    if (result.level !== 'low') {
      await c.query(
        `INSERT INTO fraud_alerts (account_id, kind, severity, details) VALUES ($1,'risk_score',$2,$3)
         ON CONFLICT (account_id, kind) WHERE status IN ('open','acknowledged')
         DO UPDATE SET severity=EXCLUDED.severity, details=EXCLUDED.details, updated_at=now()`,
        [accountId, result.level, { score: result.score, ...signals }]);
    }
  });
  return { ...result, signals };
}
