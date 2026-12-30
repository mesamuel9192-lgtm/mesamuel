/**
 * Admin → Lead Discovery: the overview numbers of the separate Lead Discovery app (its GET /api/leads/stats),
 * for Super Admins only. Only totals and counts are passed on: no names, profiles or email addresses ever reach
 * SkiledJob, because GitHub's terms do not allow GitHub data to be used by job boards or for recruiting email.
 * The Lead Discovery API key stays on the server (LEAD_DISCOVERY_URL, LEAD_DISCOVERY_API_KEY).
 * LEAD_DISCOVERY_APP_URL ("Market") is only the address the "Open Market" button opens: Lead Discovery keeps its own sign-in.
 */
import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../lib/http.js';
import { requireSuperAdmin } from '../middleware/auth.js';
import { config } from '../config.js';

const r = Router();
r.use(requireSuperAdmin);

const label = v => { const s = String(v || 'unclassified').replace(/[_-]+/g, ' ').trim().slice(0, 60); return s.charAt(0).toUpperCase() + s.slice(1); };
const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const TOTALS = ['profilesDiscovered', 'profilesChecked', 'usProfiles', 'publicEmails', 'optedIn', 'awaitingConfirmation', 'unsubscribed', 'verifiedEmails', 'mailable', 'suppressed', 'bounces'];

/** Only a plain http(s) address is passed to the page as a link. */
const appUrl = () => { try { const u = new URL(config.leadDiscovery.appUrl); return /^https?:$/.test(u.protocol) ? u.origin + u.pathname.replace(/\/+$/, '') : null; } catch { return null; } };

r.get('/stats', async (req, res) => {
  const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }), req.query);
  const { url, apiKey } = config.leadDiscovery;
  if (!url || !apiKey) return res.json({ appUrl: appUrl(), configured: false });
  let s;
  try {
    const g = await fetch(`${url}/api/leads/stats?days=${days}`, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (g.status === 401 || g.status === 403) return res.json({ appUrl: appUrl(), configured: true, error: 'Lead Discovery refused the API key. Create a new key there and update LEAD_DISCOVERY_API_KEY.' });
    if (!g.ok) return res.json({ appUrl: appUrl(), configured: true, error: `Lead Discovery answered ${g.status}.` });
    s = await g.json();
  } catch {
    return res.json({ appUrl: appUrl(), configured: true, error: 'Lead Discovery did not answer. Check that it is running and that LEAD_DISCOVERY_URL is right.' });
  }
  const t = s.totals || {};
  res.json({
    appUrl: appUrl(),
    configured: true,
    days,
    totals: Object.fromEntries(TOTALS.map(k => [k, n(t[k])])),
    failedRequests: (s.apiUsage || []).reduce((a, u) => a + n(u.failures), 0),
    daily: (s.daily || []).map(d => ({ day: String(d.day).slice(0, 10), checked: n(d.checked), saved: n(d.saved), emails: n(d.emails) })),
    byProfession: (s.byProfession || []).slice(0, 10).map(x => ({ label: label(x.profession), count: n(x.count) })),
    byState: (s.byState || []).slice(0, 10).map(x => ({ label: String(x.state || '').slice(0, 20), count: n(x.count) })),
  });
});

export default r;
