/**
 * Job types an account chose (at sign-up or in its profile): care types (CARE_CATEGORIES) and Special Job
 * categories (the Employer project's job_categories). Category slugs are checked against the live list, so a
 * form can never store a category that does not exist or is switched off.
 */
import { z } from 'zod';
import { db } from '../db.js';
import { badRequest, CARE_CATEGORIES } from '../lib/http.js';

const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
export const zCareTypes = z.array(z.enum(CARE_CATEGORIES)).max(CARE_CATEGORIES.length);
export const zJobCategories = z.array(z.string().regex(SLUG, 'Unknown job category.')).max(40);

/** The given category slugs, de-duplicated, after checking each one is a job category that is switched on. */
export async function checkJobCategories(slugs, field = 'jobCategories') {
  const list = [...new Set(slugs || [])];
  if (!list.length) return [];
  const found = new Set((await db.employer.many('SELECT slug FROM job_categories WHERE enabled AND slug = ANY($1)', [list])).map(r => r.slug));
  const bad = list.filter(s => !found.has(s));
  if (bad.length) throw badRequest('Choose job types from the list.', { [field]: `Unknown job type: ${bad.join(', ')}.` });
  return list;
}
