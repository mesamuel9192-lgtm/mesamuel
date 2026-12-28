// Reads the text of a job seeker's own resume PDF and picks out what it clearly says, so the profile form can offer it.
// Nothing is guessed: a field is returned only when the resume holds it in a recognisable form, and nothing is saved here.
// The person checks every suggestion and saves the profile themselves.
import { extractText, getDocumentProxy } from 'unpdf';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const MONTH_RE = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const POINT = `(?:${MONTH_RE}\\s+\\d{4}|\\d{1,2}\\/\\d{4}|\\d{4})`;
const NOW = '(?:present|current|now|today)';
const RANGE = new RegExp(`(${POINT})\\s*(?:-|–|—|to)\\s*(${POINT}|${NOW})`, 'i');

// Section headings as they usually appear on their own line.
const HEADINGS = {
  summary: /^(?:professional\s+)?(?:summary|profile|objective|about me|career objective|professional profile)$/i,
  experience: /^(?:(?:professional|work|relevant|employment)\s+)?(?:experience|history|employment)(?:\s+history)?$|^work history$|^employment$/i,
  education: /^education(?:\s+(?:and|&)\s+training)?$|^academic background$/i,
  skills: /^(?:(?:key|core|relevant|technical)\s+)?(?:skills|competencies|strengths)(?:\s+(?:and|&)\s+\w+)?$/i,
  certifications: /^(?:certifications?|licenses?|licenses?\s+(?:and|&)\s+certifications?|certifications?\s+(?:and|&)\s+licenses?|credentials)$/i,
  languages: /^languages?(?:\s+spoken)?$/i,
  references: /^references?(?:\s+available.*)?$/i,
};

const clean = s => s.replace(/\s+/g, ' ').trim();
const BULLET = /^[•·▪●◦\-*–]\s*/;

/** The plain text of a PDF (all pages), or '' when it holds no text (for example a scanned image). */
export async function pdfText(buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: true });
  return String(text || '');
}

function sectionsOf(lines) {
  const out = { top: [] };
  let cur = 'top';
  for (const raw of lines) {
    const l = clean(raw);
    if (!l) continue;
    const bare = l.replace(/[:\s]+$/, '');
    const key = bare.length <= 40 && Object.keys(HEADINGS).find(k => HEADINGS[k].test(bare));
    if (key) { cur = key; out[cur] = out[cur] || []; continue; }
    (out[cur] = out[cur] || []).push(l);
  }
  return out;
}

function toMonth(p, end) {
  if (!p) return null;
  if (new RegExp(`^${NOW}$`, 'i').test(p)) return 'now';
  let m = p.match(/^(\d{1,2})\/(\d{4})$/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return { y: +m[2], m: +m[1] };
  m = p.match(/^([a-z]+)\.?\s+(\d{4})$/i);
  if (m) {
    const mo = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo) return { y: +m[2], m: mo };
  }
  m = p.match(/^(\d{4})$/);
  if (m) return { y: +m[1], m: end ? 12 : 1, yearOnly: true };
  return null;
}
const ymd = x => `${x.y}-${String(x.m).padStart(2, '0')}-01`;

/** Lists under a heading: one per line, or separated by commas, semicolons, bullets or pipes. */
function listOf(lines, max, maxLen = 60) {
  const items = [];
  for (const l of lines || []) {
    for (const part of l.replace(BULLET, '').split(/\s*[,;|•·▪●]\s*/)) {
      const t = clean(part.replace(BULLET, '')).replace(/\.$/, '');
      if (t.length >= 2 && t.length <= maxLen && !items.some(x => x.toLowerCase() === t.toLowerCase())) items.push(t);
    }
  }
  return items.slice(0, max);
}

/** Jobs with a date range in the experience section. A row is kept only when both a role and an employer are clear. */
function employmentOf(lines, today) {
  const rows = [];
  if (!lines) return rows;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(RANGE);
    if (!m) continue;
    const start = toMonth(m[1], false), end = toMonth(m[2], true);
    if (!start || !end) continue;
    let rest = clean(lines[i].replace(m[0], '').replace(/[()|,–—-]+\s*$/, '').replace(/^\s*[|,–—-]+/, ''));
    let usedPrev = 0;
    if (!rest && i > 0 && !RANGE.test(lines[i - 1])) { rest = lines[i - 1]; usedPrev = 1; }
    let parts = rest.split(/\s+(?:at|@)\s+|\s*[|–—]\s*|\s+-\s+|,\s+/).map(clean).filter(Boolean);
    // "Role" on one line and "Employer, City" (with the dates) on the next.
    if (parts.length === 1 && i > usedPrev && !RANGE.test(lines[i - 1 - usedPrev]) && !BULLET.test(lines[i - 1 - usedPrev]) && lines[i - 1 - usedPrev].length <= 80) {
      parts = [lines[i - 1 - usedPrev], parts[0]];
    }
    if (parts.length < 2 || parts[0].length > 120 || parts[1].length > 120) continue;
    const desc = [];
    for (let k = i + 1; k < lines.length && desc.join(' ').length < 900; k++) {
      // The next job starts here. A plain line just above its dates is that job's title, not part of this description.
      if (RANGE.test(lines[k])) { if (desc.length && !BULLET.test(lines[k - 1])) desc.pop(); break; }
      desc.push(lines[k].replace(BULLET, ''));
    }
    const endD = end === 'now' ? null : end;
    if (endD && (endD.y < start.y || (endD.y === start.y && endD.m < start.m))) continue;
    rows.push({
      role: parts[0], employerName: parts[1],
      startDate: ymd(start), endDate: endD ? ymd(endD) : null,
      description: desc.length ? clean(desc.join(' ')).slice(0, 1000) : null,
      _months: [start.y * 12 + start.m - 1, (endD ? endD.y * 12 + endD.m - 1 : today.getFullYear() * 12 + today.getMonth())],
    });
    if (rows.length >= 20) break;
  }
  return rows;
}

/** Whole years covered by the jobs, counting overlapping months once. */
function yearsOf(rows) {
  const spans = rows.map(r => r._months).sort((a, b) => a[0] - b[0]);
  let total = 0, cur = null;
  for (const [a, b] of spans) {
    if (!cur || a > cur[1]) { if (cur) total += cur[1] - cur[0] + 1; cur = [a, b]; } else cur[1] = Math.max(cur[1], b);
  }
  if (cur) total += cur[1] - cur[0] + 1;
  return Math.floor(total / 12);
}

/** What the resume text clearly holds. Every field is optional; missing means "not found", never "none". */
export function readResume(text, today = new Date()) {
  const lines = String(text || '').split(/\r?\n/);
  const s = sectionsOf(lines);
  const all = clean(lines.join(' '));
  const found = {};

  const email = all.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (email) found.email = email[0];
  const phone = all.match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/);
  if (phone) found.phone = clean(phone[0]);
  // The name: the first line, when it looks like 2 to 4 capitalised words.
  const first = (s.top || [])[0];
  if (first && /^[A-Z][a-zA-Z'’.-]+(?:\s+[A-Z][a-zA-Z'’.-]+){1,3}$/.test(first) && !/@|\d/.test(first)) found.name = first;
  // A short title line under the name (e.g. "Certified Nursing Assistant").
  const second = (s.top || [])[1];
  if (found.name && second && second.length <= 80 && !/@|\d{3}|https?:|www\./i.test(second) && /^[A-Za-z]/.test(second)) found.headline = second;

  if (s.summary?.length) found.intro = clean(s.summary.join(' ')).slice(0, 2000);
  if (s.experience?.length) found.experienceText = s.experience.map(l => l.replace(BULLET, '• ')).join('\n').slice(0, 4000);
  if (s.education?.length) found.education = s.education.join('\n').slice(0, 1000);
  const skills = listOf(s.skills, 40); if (skills.length) found.skills = skills;
  const certs = listOf(s.certifications, 20, 80); if (certs.length) found.certifications = certs;
  const langs = listOf(s.languages, 10, 30).map(x => x.replace(/\s*\(.*\)$/, '').replace(/\s*[-–:].*$/, '')).filter(Boolean); if (langs.length) found.languages = langs;

  const rows = employmentOf(s.experience, today);
  if (rows.length) {
    found.experienceYears = yearsOf(rows);
    found.employment = rows.map(({ _months, ...r }) => r);
  }
  return found;
}
