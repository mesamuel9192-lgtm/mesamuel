// Human check with Cloudflare Turnstile (free) on sign-up, log in (members and Admin) and forgot password.
// Off until a Super Admin enters the keys and switches it on in Admin. When on, those requests must carry a Turnstile
// token that Cloudflare confirms (siteverify) for this site's secret key; each token works once.
// If Cloudflare cannot be reached, the request is refused (and the person is asked to try again).
import { db } from '../db.js';
import { encrypt, decrypt } from '../lib/crypto.js';
import { HttpError, badRequest } from '../lib/http.js';

export const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const A = () => db.admin;
let cache = null;
export function forgetHumanCheck() { cache = null; }

export async function getHumanCheck() {
  if (cache && cache.at > Date.now() - 30_000) return cache.value;
  const row = await A().one('SELECT * FROM human_check_config WHERE id=1').catch(() => null);
  let secret = null; try { secret = row?.secret_key_enc ? decrypt(row.secret_key_enc) : null; } catch { secret = null; }
  const value = { enabled: !!(row?.enabled && row.site_key && secret), switchedOn: !!row?.enabled, siteKey: row?.site_key || null, secret, secretLast4: row?.secret_key_last4 || null, gateSite: !!row?.gate_site, updatedAt: row?.updated_at || null };
  cache = { at: Date.now(), value };
  return value;
}

/** What pages need: whether to show the check, and the public site key. */
export async function humanCheckPublic() {
  const c = await getHumanCheck();
  return c.enabled ? { enabled: true, siteKey: c.siteKey } : { enabled: false };
}

export async function humanCheckForAdmin() {
  const c = await getHumanCheck();
  return { enabled: c.switchedOn, active: c.enabled, siteKey: c.siteKey, secretKeySet: !!c.secret, secretKeyLast4: c.secretLast4, gateSite: c.gateSite, updatedAt: c.updatedAt };
}

export async function saveHumanCheck(b, adminId) {
  const sets = ['enabled=$1', 'site_key=$2', 'updated_at=now()', 'updated_by=$3'];
  const vals = [b.enabled, b.siteKey || null, adminId];
  if (b.gateSite !== undefined) {
    // The column comes with migration admin/015_site_gate.sql; until it is applied, only switching it on is refused.
    const has = await A().one("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'human_check_config' AND column_name = 'gate_site'");
    if (has.n) { vals.push(!!b.gateSite); sets.push(`gate_site=$${vals.length}`); }
    else if (b.gateSite) throw badRequest('Checking every visitor needs a database update first (migration admin/015_site_gate.sql).', { gateSite: 'Needs a database update first.' });
  }
  if (b.secretKey !== undefined) {
    vals.push(b.secretKey ? encrypt(b.secretKey) : null); sets.push(`secret_key_enc=$${vals.length}`);
    vals.push(b.secretKey ? b.secretKey.slice(-4) : null); sets.push(`secret_key_last4=$${vals.length}`);
  }
  await A().query('INSERT INTO human_check_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  await A().query(`UPDATE human_check_config SET ${sets.join(', ')} WHERE id=1`, vals);
  forgetHumanCheck();
}

async function siteverify(secret, token, ip) {
  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set('remoteip', ip);
  let res;
  try { res = await fetch(SITEVERIFY, { method: 'POST', body }); }
  catch { throw new HttpError(503, "We couldn't check that you are human right now. Please try again in a minute."); }
  return res.json().catch(() => ({ success: false, 'error-codes': ['bad-response'] }));
}

/** Check a secret key with Cloudflare: a wrong secret gives invalid-input-secret, a right one only complains about the token. */
export async function testHumanCheckSecret(secret) {
  const r = await siteverify(secret, 'skiledjob-key-test', null);
  const codes = r['error-codes'] || [];
  if (codes.includes('invalid-input-secret') || codes.includes('missing-input-secret')) return false;
  return true;
}

const ASK = 'Please complete the check that you are human (the Cloudflare box above the button).';
/** Require a valid Turnstile token when the human check is on. The token comes in the body as humanToken. */
export async function requireHuman(req) {
  const c = await getHumanCheck();
  if (!c.enabled) return;
  const token = typeof req.body?.humanToken === 'string' ? req.body.humanToken.slice(0, 2048) : '';
  if (!token) throw badRequest(ASK, { humanCheck: ASK });
  const r = await siteverify(c.secret, token, req.ip);
  if (!r.success) throw badRequest('The human check did not pass or has expired. Please try it again.', { humanCheck: 'Please try the check again.' });
}
/** True when Cloudflare confirms this token for the saved secret (the site-wide check uses it). */
export async function humanTokenOk(token, ip) {
  const c = await getHumanCheck();
  if (!c.enabled || !token) return false;
  return !!(await siteverify(c.secret, token, ip)).success;
}
/** As Express middleware. */
export const humanCheck = (req, _res, next) => { requireHuman(req).then(() => next(), next); };
