// Easy Apply: the whole path from a new account to an interview answer, with questions, saved copies and access rules.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, closeAll, dbAvailable, resetDb, signUp, caregiverWithProfile, publishedJob, testOutbox } from './helpers.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const uploadResume = c => c.agent.post('/api/caregiver/documents?kind=resume').set('X-CSRF-Token', c.csrf).set('Accept', 'application/json').attach('file', PDF, 'Maria CV.pdf');
const QUESTIONS = [
  { question: 'Are you allowed to work in the US?', kind: 'work_authorization', required: true },
  { question: 'Which shift do you prefer?', kind: 'choice', options: ['Morning', 'Evening'], required: true },
  { question: 'Expected pay', kind: 'salary' },
  { question: 'Anything else?', kind: 'text' },
];

describe('Easy Apply', { skip }, () => {
  let emp, seeker, job, resumeId;
  before(async () => {
    await resetDb();
    emp = await signUp('employer', { first: 'Rosa', last: 'Diaz' });
    job = await publishedJob(emp, { questions: QUESTIONS });
    seeker = await caregiverWithProfile({}, { first: 'Maria', last: 'Gomez' });
    const up = await uploadResume(seeker);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    resumeId = up.body.document.id;
  });

  test('employers set questions and the Easy Apply switch; job seekers see them on the job', async () => {
    const own = (await emp.get(`/api/employer/jobs/${job.id}`)).body.job;
    assert.equal(own.easyApply, true);
    assert.deepEqual(own.questions.map(q => q.kind), ['work_authorization', 'choice', 'salary', 'text']);
    const seen = (await seeker.get(`/api/jobs/${job.id}`)).body.job;
    assert.equal(seen.easyApply, true);
    assert.equal(seen.questions.length, 4);
    // A choice question needs two choices.
    const bad = await emp.post('/api/employer/jobs', { title: 'Cook', description: 'Line cook', careCategory: 'senior-care', employmentType: 'part_time', zip: '60657', questions: [{ question: 'Pick one', kind: 'choice', options: ['A'] }] });
    assert.equal(bad.status, 400);
  });

  test('answers are checked on the server: required, allowed values', async () => {
    const [auth, shift] = (await seeker.get(`/api/jobs/${job.id}`)).body.job.questions;
    const missing = await seeker.post(`/api/jobs/${job.id}/apply`, { answers: [{ questionId: shift.id, answer: 'Morning' }] });
    assert.equal(missing.status, 400);
    assert.ok(missing.body.fields[`q${auth.id}`]);
    const wrong = await seeker.post(`/api/jobs/${job.id}/apply`, { answers: [{ questionId: auth.id, answer: 'yes' }, { questionId: shift.id, answer: 'Night' }] });
    assert.equal(wrong.status, 400);
    assert.ok(wrong.body.fields[`q${shift.id}`]);
    const notMine = await seeker.post(`/api/jobs/${job.id}/apply`, { answers: [{ questionId: auth.id, answer: 'yes' }, { questionId: shift.id, answer: 'Evening' }], resumeFileId: '00000000-0000-4000-8000-000000000000' });
    assert.equal(notMine.status, 400, 'only your own resume');
  });

  test('the full path: apply, employer reviews, status, interview, answer', async () => {
    const qs = (await seeker.get(`/api/jobs/${job.id}`)).body.job.questions;
    testOutbox.length = 0;
    const res = await seeker.post(`/api/jobs/${job.id}/apply`, {
      coverNote: 'I would love this job.', resumeFileId: resumeId,
      answers: [{ questionId: qs[0].id, answer: 'yes' }, { questionId: qs[1].id, answer: 'Evening' }, { questionId: qs[2].id, answer: { amount: 21, unit: 'hour' } }],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const appId = res.body.application.id;
    assert.match(res.body.application.reference, /^SJ-[A-Z0-9]{8}$/);
    assert.equal((await seeker.post(`/api/jobs/${job.id}/apply`, { answers: [{ questionId: qs[0].id, answer: 'yes' }, { questionId: qs[1].id, answer: 'Evening' }] })).status, 409, 'no duplicates');

    // Both sides are told.
    assert.ok(await db.employer.one("SELECT 1 FROM notifications WHERE user_id=$1 AND type='application.new'", [emp.user.id]));
    assert.ok(await db.jobseeker.one("SELECT 1 FROM notifications WHERE user_id=$1 AND type='application.submitted' AND body LIKE '%' || $2 || '%'", [seeker.user.id, res.body.application.reference]));

    // A later profile change doesn't change what was sent.
    await seeker.put('/api/caregiver/profile', { headline: 'Changed later' });
    const mine = (await seeker.get(`/api/caregiver/applications/${appId}`)).body.application;
    assert.equal(mine.answers.length, 3);
    assert.equal(mine.answers[1].answer, 'Evening');
    assert.equal(mine.resume.name, 'Maria CV.pdf');
    assert.notEqual(mine.details.headline, 'Changed later');

    // Employer: details, answers, resume copy, notes; opening marks it as reviewing.
    const det = (await emp.get(`/api/employer/applications/${appId}`)).body.application;
    assert.equal(det.status, 'under_review');
    assert.equal(det.details.firstName, 'Maria');
    assert.equal(det.details.zip, undefined, 'approximate place only');
    assert.equal(det.details.city, 'Chicago');
    assert.ok(det.details.distanceMiles > 0);
    assert.deepEqual(det.answers[2].answer, { amount: 21, unit: 'hour' });
    const cv = await emp.get(det.resume.url);
    assert.equal(cv.status, 200);
    assert.ok(Buffer.from(cv.body).toString('latin1').startsWith('%PDF'));
    // Deleting the profile resume keeps the copy the employer received.
    await seeker.del(`/api/files/jobseeker/${resumeId}`);
    assert.equal((await emp.get(det.resume.url)).status, 200);
    // Another employer can't see the application or its resume.
    const other = await signUp('employer');
    assert.equal((await other.get(`/api/employer/applications/${appId}`)).status, 404);
    assert.equal((await other.get(det.resume.url)).status, 404);
    const copyId = (await db.employer.one('SELECT resume_file_id FROM applications WHERE id=$1', [appId])).resume_file_id;
    assert.equal((await other.get(`/api/files/jobseeker/${copyId}`)).status, 403);
    assert.equal((await emp.get(`/api/files/jobseeker/${copyId}`)).status, 200);

    const note = await emp.post(`/api/employer/applications/${appId}/notes`, { body: 'Strong evening availability.' });
    assert.equal(note.status, 201);
    assert.equal((await emp.get(`/api/employer/applications/${appId}`)).body.application.notes[0].body, 'Strong evening availability.');
    assert.equal((await other.post(`/api/employer/applications/${appId}/notes`, { body: 'x' })).status, 404);
    assert.equal(JSON.stringify((await seeker.get(`/api/caregiver/applications/${appId}`)).body).includes('Strong evening'), false, 'notes are private');

    // Status change → the candidate is told; history kept.
    assert.equal((await emp.post(`/api/employer/applications/${appId}/status`, { status: 'shortlisted' })).status, 200);
    assert.ok(await db.jobseeker.one("SELECT 1 FROM notifications WHERE user_id=$1 AND type='application.status' AND title LIKE '%shortlisted%'", [seeker.user.id]));

    // Interview invitation with a meeting link; the candidate accepts.
    const when = new Date(Date.now() + 3 * 86_400_000).toISOString();
    assert.equal((await emp.post(`/api/employer/applications/${appId}/interviews`, { scheduledAt: when, mode: 'video', meetingLink: 'http://insecure.example.com' })).status, 400);
    const iv = await emp.post(`/api/employer/applications/${appId}/interviews`, { scheduledAt: when, mode: 'video', meetingLink: 'https://meet.example.com/abc', details: 'Bring your ID.' });
    assert.equal(iv.status, 201, JSON.stringify(iv.body));
    assert.equal(iv.body.interview.meetingLink, 'https://meet.example.com/abc');
    const n = await db.jobseeker.one("SELECT body FROM notifications WHERE user_id=$1 AND type='interview.request'", [seeker.user.id]);
    assert.match(n.body, /meet\.example\.com\/abc/);
    assert.equal((await seeker.post(`/api/interviews/${iv.body.interview.id}/respond`, { action: 'accept' })).status, 200);
    assert.ok(await db.employer.one("SELECT 1 FROM notifications WHERE user_id=$1 AND type='interview.response'", [emp.user.id]));
    const end = (await seeker.get(`/api/caregiver/applications/${appId}`)).body.application;
    assert.equal(end.status, 'interview_scheduled');
    assert.deepEqual(end.history.map(h => h.to), ['submitted', 'under_review', 'shortlisted', 'interview_requested', 'interview_scheduled']);
    // Hired
    assert.equal((await emp.post(`/api/employer/applications/${appId}/status`, { status: 'accepted' })).status, 200);
  });

  test('Easy Apply off: no applying here; the job says to message the employer', async () => {
    const j2 = await publishedJob(emp, { title: 'Weekend helper', easyApply: false });
    const seen = (await seeker.get(`/api/jobs/${j2.id}`)).body.job;
    assert.equal(seen.easyApply, false);
    const r = await seeker.post(`/api/jobs/${j2.id}/apply`, {});
    assert.equal(r.status, 400);
    assert.match(r.body.error, /message/i);
  });
});
