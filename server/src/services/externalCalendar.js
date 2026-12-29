// The member's own Google or Outlook calendar, shown (read only) in the SkiledJob calendar.
//
// Free, with no app registration and no password: the member pastes their calendar's private iCal address
// (Google: Settings → the calendar → "Secret address in iCal format"; Outlook: Settings → Calendar → Shared
// calendars → Publish a calendar → ICS link). The address is a secret, so it is stored encrypted, in the member's own
// project (Job Seeker or Employer), and never sent back to the browser in full. Only addresses on the calendar
// providers' own sites are fetched (no other hosts, no redirects elsewhere), with a time and size limit.
// The events are shown only to that member; nothing is saved from them.
import ical from 'node-ical';
import { encrypt, decrypt } from '../lib/crypto.js';

/** Hosts a private calendar address may be on. */
const HOSTS = [/^calendar\.google\.com$/, /^outlook\.(live|office365|office)\.com$/, /^p\d{1,3}-caldav\.icloud\.com$/];
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_DAYS = 100;
const cache = new Map();   // user id → { at, events } (a few minutes, so moving around the calendar is quick)
const CACHE_MS = 5 * 60_000;

export class CalendarError extends Error {}

/** Checks a pasted address and gives it back as https (webcal:// links are the same address). */
export function cleanAddress(raw) {
  let u;
  try { u = new URL(String(raw || '').trim().replace(/^webcals?:\/\//i, 'https://')); } catch { throw new CalendarError('That is not a web address. Paste the private iCal address of your calendar.'); }
  if (u.protocol !== 'https:') throw new CalendarError('The address must start with https:// or webcal://.');
  if (!HOSTS.some(h => h.test(u.hostname.toLowerCase())) || u.username || u.password || (u.port && u.port !== '443')) {
    throw new CalendarError('Use the private iCal address from Google Calendar, Outlook or iCloud. Other addresses are not accepted.');
  }
  return u.toString();
}

/** Downloads the calendar file, following redirects only to the same providers. */
async function download(address, fetchImpl = fetch) {
  let url = address;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { accept: 'text/calendar, text/plain;q=0.8' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = cleanAddress(new URL(res.headers.get('location'), url).toString()); continue; }
    if (res.status === 401 || res.status === 403 || res.status === 404) throw new CalendarError('Your calendar provider refused the address. It may have been reset: copy the private iCal address again.');
    if (!res.ok) throw new CalendarError(`Your calendar provider did not answer (error ${res.status}). Try again later.`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new CalendarError('This calendar is too large to show.');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new CalendarError('This calendar is too large to show.');
    const text = buf.toString('utf8');
    if (!/BEGIN:VCALENDAR/.test(text)) throw new CalendarError('That address did not give a calendar. Copy the private iCal address (it ends in .ics).');
    return text;
  }
  throw new CalendarError('Your calendar provider sent the address on too many times.');
}

/** The events between from and to (each { title, start, end, allDay }), sorted by start. */
export function eventsBetween(text, from, to) {
  const data = ical.sync.parseICS(text);
  const out = [];
  for (const e of Object.values(data)) {
    if (e?.type !== 'VEVENT' || !e.start || e.status === 'CANCELLED') continue;
    let items;
    try { items = ical.expandRecurringEvent(e, { from, to, expandOngoing: true, maxIterations: 5000 }); } catch { continue; }
    for (const x of items) {
      const start = new Date(x.start), end = new Date(x.end || x.start);
      if (Number.isNaN(start.getTime()) || end < from || start > to) continue;
      const day = d => d.toISOString().slice(0, 10);
      out.push({ title: String(x.summary?.val ?? x.summary ?? '').slice(0, 200) || 'Busy', allDay: !!x.isFullDay,
        // An all-day event is a calendar day, not an instant: sent as YYYY-MM-DD so it stays on that day everywhere.
        start: x.isFullDay ? day(start) : start.toISOString(), end: x.isFullDay ? day(end) : end.toISOString() });
      if (out.length >= 2000) break;
    }
  }
  return out.sort((a, b) => String(a.start).localeCompare(String(b.start)));
}

export const sealAddress = address => encrypt(address);
/** "calendar.google.com/…a1b2" — enough for the member to recognise it, without the secret. */
export function addressHint(sealed) {
  try { const u = new URL(decrypt(sealed)); return `${u.hostname}/…${u.pathname.replace(/\.ics$/i, '').slice(-4)}`; } catch { return null; }
}

/** The member's events in the window (at most MAX_DAYS long). */
export async function memberEvents(userId, sealed, from, to, { fetchImpl } = {}) {
  if (to - from > MAX_DAYS * 86400e3) to = new Date(from.getTime() + MAX_DAYS * 86400e3);
  const hit = cache.get(userId);
  let text = hit && Date.now() - hit.at < CACHE_MS && hit.sealed === sealed ? hit.text : null;
  if (!text) {
    text = await download(cleanAddress(decrypt(sealed)), fetchImpl);
    cache.set(userId, { at: Date.now(), text, sealed });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
  }
  return eventsBetween(text, from, to);
}

/** Checks a newly pasted address by downloading it once. */
export async function tryAddress(raw, { fetchImpl } = {}) {
  const address = cleanAddress(raw);
  const text = await download(address, fetchImpl);
  const name = (text.match(/^X-WR-CALNAME:(.*)$/m)?.[1] || '').trim().slice(0, 80) || null;
  return { address, name };
}

export const forget = userId => cache.delete(userId);
