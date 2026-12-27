// Easy Apply: employer screening questions, answer checks, and the copy of what a candidate sent.
//  - Questions belong to a job (Employer project). Answers are checked here, on the server, against the job's
//    current questions: required ones must be answered, yes/no and choices must be one of the allowed values.
//  - An application keeps the question text and answer as they were, the candidate's profile details, and a saved
//    copy of the resume PDF (a new file in the Job Seeker project), so later edits never change what was sent.
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../db.js';
import { badRequest, zReqText } from '../lib/http.js';
import { getFile, putFile, deleteFile } from './storage.js';

export const QUESTION_KINDS = ['text', 'yes_no', 'choice', 'salary', 'availability', 'work_authorization'];
export const MAX_QUESTIONS = 10;

export const zQuestion = z.object({
  question: zReqText(300, 'Write the question.').refine(s => s.length >= 3, 'Write the question.'),
  kind: z.enum(QUESTION_KINDS, { message: 'Choose a type of answer.' }),
  options: z.array(zReqText(80, 'Write the choice.')).max(10, 'Up to 10 choices.').default([]),
  required: z.boolean().default(false),
}).refine(q => q.kind !== 'choice' || new Set(q.options).size >= 2, { message: 'Give at least two different choices.', path: ['options'] })
  .transform(q => ({ ...q, options: q.kind === 'choice' ? [...new Set(q.options)] : [] }));
export const zQuestions = z.array(zQuestion).max(MAX_QUESTIONS, `Up to ${MAX_QUESTIONS} questions.`);

const questionOut = q => ({ id: Number(q.id), question: q.question, kind: q.kind, options: q.options, required: q.required });

export async function jobQuestions(jobId, client = db.employer) {
  const rows = (await client.query('SELECT * FROM job_questions WHERE job_id=$1 ORDER BY position, id', [jobId])).rows;
  return rows.map(questionOut);
}

/** Replace a job's questions (c: Employer-project transaction client). Submitted applications keep their own copy. */
export async function saveQuestions(c, jobId, questions) {
  await c.query('DELETE FROM job_questions WHERE job_id=$1', [jobId]);
  for (const [i, q] of questions.entries()) {
    await c.query('INSERT INTO job_questions (job_id, position, question, kind, options, required) VALUES ($1,$2,$3,$4,$5,$6)',
      [jobId, i, q.question, q.kind, q.options, q.required]);
  }
}

/** The answers as sent by the browser: [{ questionId, answer }]. */
export const zAnswers = z.array(z.object({
  questionId: z.number().int().positive(),
  answer: z.union([z.string().max(1000), z.object({ amount: z.number().positive().max(10_000_000), unit: z.enum(['hour', 'year']) }), z.null()]),
})).max(MAX_QUESTIONS * 2).default([]);

/** Check answers against the job's questions. Returns the copy kept with the application, or throws with per-question errors. */
export function checkAnswers(questions, answers) {
  const given = new Map(answers.map(a => [a.questionId, a.answer]));
  const errors = {}, out = [];
  for (const q of questions) {
    let a = given.get(q.id);
    if (typeof a === 'string') a = a.trim();
    const empty = a == null || a === '';
    if (empty) {
      if (q.required) errors[`q${q.id}`] = 'Answer this question.';
      continue;
    }
    let ok = true;
    if (q.kind === 'yes_no' || q.kind === 'work_authorization') ok = a === 'yes' || a === 'no';
    else if (q.kind === 'choice') ok = typeof a === 'string' && q.options.includes(a);
    else if (q.kind === 'salary') ok = typeof a === 'object' && a.amount > 0;
    else ok = typeof a === 'string' && a.length <= (q.kind === 'availability' ? 300 : 1000);
    if (!ok) { errors[`q${q.id}`] = q.kind === 'salary' ? 'Enter an amount and choose per hour or per year.' : 'Choose one of the answers.'; continue; }
    out.push({ questionId: q.id, question: q.question, kind: q.kind, answer: a });
  }
  if (Object.keys(errors).length) throw badRequest('Please answer the employer\'s questions.', errors);
  return out;
}

/** The candidate's details as they are now (Job Seeker project), kept with the application. No street address. */
export async function profileSnapshot(userId) {
  const js = db.jobseeker;
  const [u, p, jobs] = await Promise.all([
    js.one('SELECT first_name, last_name, email, phone FROM users WHERE id=$1', [userId]),
    js.one(`SELECT p.headline, p.intro, p.experience_years, p.experience_text, p.education, p.skills, p.certifications, p.languages,
                   p.availability, p.available_from, p.employment_types, p.rate_min, p.rate_max, p.resume_url, l.city, l.state, l.zip
              FROM caregiver_profiles p LEFT JOIN locations l ON l.id=p.location_id WHERE p.user_id=$1`, [userId]),
    js.many('SELECT employer_name, role, start_date, end_date, description FROM caregiver_employment WHERE caregiver_id=$1 ORDER BY start_date DESC NULLS LAST LIMIT 20', [userId]),
  ]);
  return {
    firstName: u.first_name, lastName: u.last_name, email: u.email, phone: u.phone,
    city: p?.city || null, state: p?.state || null, zip: p?.zip || null,
    headline: p?.headline || null, intro: p?.intro || null,
    experienceYears: p?.experience_years ?? 0, experienceText: p?.experience_text || null,
    education: p?.education || null, skills: p?.skills || [], certifications: p?.certifications || [], languages: p?.languages || [],
    availability: p?.availability || {}, availableFrom: p?.available_from || null, employmentTypes: p?.employment_types || [],
    rateMin: p?.rate_min ?? null, rateMax: p?.rate_max ?? null,
    employment: jobs.map(e => ({ employerName: e.employer_name, role: e.role, startDate: e.start_date, endDate: e.end_date, description: e.description })),
    resumeUrl: p?.resume_url || null,
  };
}

/** Save a copy of one of the candidate's own resume PDFs for an application. Returns { id, name } of the copy. */
export async function copyResume(userId, fileId) {
  const js = db.jobseeker;
  const f = await js.one("SELECT * FROM files WHERE id=$1 AND owner_id=$2 AND kind='resume'", [fileId, userId]).catch(() => null);
  if (!f) throw badRequest('Choose one of your own resumes.', { resumeFileId: 'Choose one of your resumes.' });
  const data = await getFile('jobseeker', f.storage_key);
  const ext = f.mime === 'application/pdf' ? 'pdf' : (f.original_name.split('.').pop() || 'bin');
  const key = await putFile('jobseeker', data, ext, f.mime);
  try {
    const row = await js.one(
      "INSERT INTO files (owner_id, kind, storage_key, mime, size_bytes, original_name) VALUES ($1,'application',$2,$3,$4,$5) RETURNING id, original_name",
      [userId, key, f.mime, f.size_bytes, f.original_name]);
    return { id: row.id, name: row.original_name };
  } catch (e) {
    await deleteFile('jobseeker', key).catch(() => {});
    throw e;
  }
}

/** Remove a resume copy that ended up unused (the application could not be saved). */
export async function dropResumeCopy(fileId) {
  if (!fileId) return;
  const f = await db.jobseeker.one("DELETE FROM files WHERE id=$1 AND kind='application' RETURNING storage_key", [fileId]).catch(() => null);
  if (f) await deleteFile('jobseeker', f.storage_key).catch(() => {});
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** A short application number to quote, e.g. SJ-7KQ2M9XD (the unique index makes collisions fail loudly). */
export function newReference() {
  let s = '';
  for (const b of crypto.randomBytes(8)) s += ALPHABET[b % ALPHABET.length];
  return `SJ-${s}`;
}
