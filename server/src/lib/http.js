import { z } from 'zod';

/** An error that is safe to show the user. Anything else becomes a generic 500. */
export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export const badRequest = (msg, fields) => new HttpError(400, msg, fields ? { fields } : {});
export const unauthorized = (msg = 'Please log in to continue.') => new HttpError(401, msg);
export const forbidden = (msg = "You don't have access to this.") => new HttpError(403, msg);
export const notFound = (msg = 'Not found.') => new HttpError(404, msg);
export const conflict = (msg, fields) => new HttpError(409, msg, fields ? { fields } : {});
export const tooMany = msg => new HttpError(429, msg);

/** Validate data with a zod schema. Throws a 400 listing each invalid field. */
export function parse(schema, data) {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const fields = {};
  for (const issue of r.error.issues) {
    const key = issue.path.join('.') || '_';
    fields[key] ??= issue.message;
  }
  throw badRequest('Please check the highlighted fields.', fields);
}

/** Pagination from ?page=&pageSize= */
export function paging(q, maxSize = 50) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const pageSize = Math.min(maxSize, Math.max(1, parseInt(q.pageSize, 10) || 20));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

// ---------- Shared field schemas ----------
export const zText = (max = 200) => z.string().trim().max(max, `Keep this under ${max} characters.`);
export const zReqText = (max = 200, msg = 'This field is required.') => zText(max).min(1, msg);
export const zZip = z.string().trim().regex(/^\d{5}$/, 'Enter a 5-digit ZIP code.');
export const zEmail = z.string().trim().toLowerCase().max(254).email('Enter an email address, like name@example.com.');
export const zPassword = z.string()
  .min(10, 'Use at least 10 characters.')
  .max(200, 'Use at most 200 characters.')
  .refine(p => /[A-Za-z]/.test(p) && /\d/.test(p), 'Use letters and at least one number.');
/** US phone numbers, normalised to E.164 (+1XXXXXXXXXX). */
export const zPhone = z.string().trim().transform((v, ctx) => {
  const d = v.replace(/[^\d+]/g, '');
  const digits = d.replace(/\D/g, '');
  let e164 = null;
  if (/^\+1\d{10}$/.test(d)) e164 = d;
  else if (/^\d{10}$/.test(digits)) e164 = '+1' + digits;
  else if (/^1\d{10}$/.test(digits)) e164 = '+' + digits;
  if (!e164) { ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit US phone number.' }); return z.NEVER; }
  return e164;
});
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD.');
export const zTags = (max = 30) => z.array(zReqText(60)).max(max).transform(a => [...new Set(a.map(s => s.trim()))]);

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const SLOTS = ['morning', 'afternoon', 'evening', 'overnight'];
/** Weekly availability / schedule grid: { mon: ['morning','afternoon'], ... } */
export const zWeekGrid = z.partialRecord(z.enum(DAYS), z.array(z.enum(SLOTS)).max(4))
  .transform(g => Object.fromEntries(Object.entries(g).filter(([, v]) => v.length).map(([k, v]) => [k, [...new Set(v)]])));

export const CARE_CATEGORIES = ['child-care', 'senior-care', 'adult-care', 'pet-care', 'housekeeping', 'tutoring'];
export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'occasional', 'live_in', 'temporary'];
