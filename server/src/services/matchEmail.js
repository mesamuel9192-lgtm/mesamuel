// The "new job match" email: the new job as the first card, then the member's other recent top matches that are
// still open, each as a card (employer, title, pay, place, distance, match score, when posted, Apply button).
// Plain-text version too. Everything is escaped; inline styles only (mail clients drop <style>).
// Only facts from the listings themselves are shown: nothing is made up (no pay is shown when a listing has none).
import { config } from '../config.js';
import { db } from '../db.js';
import { JOB_CARD_SQL, jobCard } from './present.js';
import { METERS_PER_MILE } from './geo.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
export const MORE_MATCHES = 5;

const UNIT = { hour: '/hr', hourly: '/hr', year: '/yr', yearly: '/yr', annual: '/yr', week: '/wk', weekly: '/wk', month: '/mo', monthly: '/mo', day: '/day', daily: '/day' };
const money = n => (n >= 1000 ? `$${(n / 1000).toFixed(n % 1000 ? 1 : 0).replace(/\.0$/, '')}K` : `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
/** "$18-$22/hr", "$65K/yr" or the pay as the listing words it. null when the listing gives no pay. */
export function payLabel(pay) {
  if (!pay) return null;
  if (pay.text) return pay.text;
  const lo = pay.min != null ? Number(pay.min) : null, hi = pay.max != null ? Number(pay.max) : null;
  if (lo == null && hi == null) return null;
  const u = UNIT[String(pay.unit || '').toLowerCase()] || '';
  return lo != null && hi != null && lo !== hi ? `${money(lo)}-${money(hi)}${u}` : `${money(hi ?? lo)}${u}`;
}
/** "3 hours ago", "2 days ago". */
export function ago(date, now = Date.now()) {
  if (!date) return null;
  const mins = Math.max(0, Math.round((now - new Date(date).getTime()) / 60000));
  if (mins < 60) return mins <= 1 ? 'Just posted' : `${mins} minutes ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** One card: c = { title, company, pay, place, miles, score, posted, url, isNew }. */
function cardHtml(c) {
  const chip = t => `<span style="display:inline-block;margin:0 6px 6px 0;padding:4px 9px;border-radius:999px;background:#EEF3FC;color:#24406E;font:600 12px/1.2 ${FONT}">${esc(t)}</span>`;
  const chips = [c.pay, c.place, c.miles != null ? `${c.miles} miles away` : null].filter(Boolean).map(chip).join('');
  const initial = esc((c.company || c.title || '?').trim().charAt(0).toUpperCase());
  return `<tr><td style="padding:0 0 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid ${c.isNew ? '#2453D6' : '#E3E8F0'};border-radius:14px">
<tr><td style="padding:16px 18px 6px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td width="40" valign="top" style="padding:0 12px 0 0"><div style="width:40px;height:40px;border-radius:10px;background:#E8EEFB;color:#2453D6;font:800 18px/40px ${FONT};text-align:center">${initial}</div></td>
    <td valign="top">
      ${c.isNew ? `<div style="font:700 11px/1.4 ${FONT};letter-spacing:.06em;text-transform:uppercase;color:#2453D6">New match</div>` : ''}
      <div style="font:600 13px/1.4 ${FONT};color:#4B5563">${esc(c.company || 'Employer')}</div>
      <div style="font:700 17px/1.35 ${FONT};color:#111827;padding:2px 0 8px"><a href="${esc(c.url)}" style="color:#111827;text-decoration:none">${esc(c.title)}</a></div>
    </td>
    <td width="64" valign="top" align="right"><div style="display:inline-block;min-width:54px;padding:8px 6px;border-radius:10px;background:#E7F6EE;color:#0F7A43;font:800 16px/1 ${FONT};text-align:center">${esc(c.score)}%<div style="font:600 10px/1.4 ${FONT};color:#3F8F63;padding-top:3px">match</div></div></td>
  </tr></table>
  <div style="padding:0 0 0 52px">${chips}</div>
</td></tr>
<tr><td style="padding:4px 18px 16px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td style="font:400 12px/1.4 ${FONT};color:#6B7280">${esc(c.posted || '')}</td>
    <td align="right"><a href="${esc(c.url)}" style="display:inline-block;background:#2453D6;color:#ffffff;text-decoration:none;font:700 13px/1 ${FONT};padding:10px 16px;border-radius:999px">View and apply</a></td>
  </tr></table>
</td></tr></table></td></tr>`;
}

/** The whole email. cards[0] is the new job. */
export function matchEmail({ firstName, cards, stopUrl = null }) {
  const first = cards[0];
  const subject = `New job match: ${first.title} (${first.score}% match)`;
  const more = cards.slice(1);
  const settings = `${config.appUrl}/dashboard#settings`;
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#F2F5FA">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F2F5FA"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="padding:0 0 16px;text-align:center;font:800 22px/1 ${FONT};color:#111827">Skiled<span style="color:#F06A1D">Job</span></td></tr>
<tr><td style="background:#0B2A6F;border-radius:16px 16px 0 0;padding:22px 22px 18px">
  <div style="font:700 20px/1.3 ${FONT};color:#ffffff">Hi ${esc(firstName || 'there')}, a new job matches you</div>
  <div style="font:400 14px/1.5 ${FONT};color:#C9D6F2;padding-top:6px">Picked for your skills, your availability and how far you like to travel.${more.length ? ` Below it are your other top matches that are still open.` : ''}</div>
</td></tr>
<tr><td style="background:#E9EEF7;border-radius:0 0 16px 16px;padding:16px 14px 6px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
${cardHtml({ ...first, isNew: true })}
${more.length ? `<tr><td style="padding:6px 4px 10px;font:700 13px/1.4 ${FONT};letter-spacing:.04em;text-transform:uppercase;color:#4B5563">More matches for you</td></tr>${more.map(cardHtml).join('')}` : ''}
<tr><td style="padding:6px 0 14px;text-align:center"><a href="${esc(config.appUrl)}/dashboard" style="font:700 14px/1 ${FONT};color:#2453D6;text-decoration:none">See all your matches on SkiledJob</a></td></tr>
</table></td></tr>
<tr><td style="padding:18px 8px 0;text-align:center;font:400 12px/1.6 ${FONT};color:#8A93A3">You're receiving this because you have a SkiledJob account and job match emails are on.<br>
Match scores are a guide, based on what you and the employer entered. <a href="${esc(settings)}" style="color:#6B7AA0">Email settings</a>${stopUrl ? ` · <a href="${esc(stopUrl)}" style="color:#6B7AA0">Stop these emails</a>` : ''}<br>SkiledJob · Local jobs across the United States</td></tr>
</table></td></tr></table></body></html>`;
  const line = c => `${c.title} - ${c.company || 'Employer'}\n${[`${c.score}% match`, c.pay, c.place, c.miles != null ? `${c.miles} miles away` : null, c.posted].filter(Boolean).join(' · ')}\n${c.url}`;
  const text = `Hi ${firstName || 'there'},\n\nA new job matches you:\n\n${line(first)}${more.length ? `\n\nMore matches for you:\n\n${more.map(line).join('\n\n')}` : ''}\n\nSee all your matches: ${config.appUrl}/dashboard\n\nYou're receiving this because you have a SkiledJob account. Email settings: ${settings}`;
  return { subject, text, html };
}

const card = (row, score, miles, now) => {
  const j = jobCard(row);
  return {
    title: j.title, company: j.employer?.name || null, pay: payLabel(j.pay),
    place: j.location ? `${j.location.city}, ${j.location.state}` : (j.workArrangement === 'remote' ? 'Remote' : null),
    miles: miles != null ? Number(miles).toFixed(1) : null, score: Math.round(score), posted: ago(j.publishedAt, now),
    url: `${config.appUrl}/job?id=${j.id}`,
  };
};

/**
 * Cards for one member: the new job, then up to MORE_MATCHES other open jobs they matched in the last 14 days
 * (score at or above the notify threshold), best first. point = the member's own { lat, lng } for distances.
 */
export async function matchCards({ jobId, caregiverId, score, miles, threshold, point, from }) {
  const em = db.employer, now = Date.now();
  const dist = point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng))
    ? `, ST_Distance(l.geog, ST_SetSRID(ST_MakePoint(${Number(point.lng)},${Number(point.lat)}),4326)::geography) / ${METERS_PER_MILE} AS member_miles` : '';
  const first = await em.one(`SELECT ${JOB_CARD_SQL} ${from} WHERE j.id=$1`, [jobId]).catch(() => null);
  if (!first) return null;
  const rows = await em.many(`SELECT ${JOB_CARD_SQL}, m.score AS m_score${dist} ${from}
      JOIN match_scores m ON m.job_id=j.id
     WHERE m.caregiver_id=$1 AND m.job_id<>$2 AND m.score >= $3 AND m.computed_at > now() - interval '14 days'
       AND j.status='published' AND (j.deadline IS NULL OR j.deadline >= current_date) AND eu.is_ghost IS NOT TRUE
     ORDER BY m.score DESC, j.published_at DESC LIMIT ${MORE_MATCHES}`, [caregiverId, jobId, threshold]).catch(e => { if (!config.isTest) console.error('match email list', e.message); return []; });
  return [card(first, score, miles, now), ...rows.map(r => card(r, r.m_score, r.member_miles, now))];
}
