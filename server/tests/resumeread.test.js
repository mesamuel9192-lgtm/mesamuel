// Resume auto-fill: the job seeker's own resume PDF is read and what it clearly says is offered for the profile.
// Nothing is guessed and nothing is saved by reading.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeAll, dbAvailable, resetDb, signUp } from './helpers.js';
import { readResume } from '../src/services/resumeRead.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());

/** A small but real PDF with one line of text per entry (Helvetica, top to bottom). */
function pdfOf(lines) {
  const esc = s => s.replace(/[\\()]/g, m => '\\' + m);
  const content = 'BT /F1 11 Tf 14 TL 50 760 Td\n' + lines.map(l => `(${esc(l)}) Tj T*`).join('\n') + '\nET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const RESUME = [
  'Maria Lopez',
  'Certified Nursing Assistant',
  'maria.lopez@example.com | (312) 555-0142 | Chicago, IL',
  'Summary',
  'Caring CNA with experience in memory care and home health.',
  'Experience',
  'Caregiver, Sunrise Senior Living, Chicago IL   Jan 2021 - Present',
  '- Helped 12 residents with daily living',
  '- Kept care notes',
  'Home Health Aide',
  'Bright Home Care   03/2018 - 12/2020',
  '- Visited clients at home',
  'Education',
  'Harold Washington College, CNA Program, 2018',
  'Skills',
  'Memory care, Medication reminders, Meal preparation',
  'Certifications',
  'CNA (Illinois)',
  'CPR and First Aid',
  'Languages',
  'English, Spanish (fluent)',
];

describe('resume reading (text)', () => {
  const today = new Date(2026, 11, 1);
  const f = readResume(RESUME.join('\n'), today);

  test('contact details, name and title come from the top', () => {
    assert.equal(f.name, 'Maria Lopez');
    assert.equal(f.headline, 'Certified Nursing Assistant');
    assert.equal(f.email, 'maria.lopez@example.com');
    assert.equal(f.phone, '(312) 555-0142');
  });

  test('sections become profile fields', () => {
    assert.match(f.intro, /memory care and home health/);
    assert.deepEqual(f.skills, ['Memory care', 'Medication reminders', 'Meal preparation']);
    assert.deepEqual(f.certifications, ['CNA (Illinois)', 'CPR and First Aid']);
    assert.deepEqual(f.languages, ['English', 'Spanish']);
    assert.match(f.education, /Harold Washington College/);
    assert.match(f.experienceText, /Sunrise Senior Living/);
  });

  test('jobs with dates become work history, and years are counted from them', () => {
    assert.deepEqual(f.employment.map(e => [e.role, e.employerName, e.startDate, e.endDate]), [
      ['Caregiver', 'Sunrise Senior Living', '2021-01-01', null],
      ['Home Health Aide', 'Bright Home Care', '2018-03-01', '2020-12-01'],
    ]);
    assert.match(f.employment[0].description, /Helped 12 residents.*Kept care notes/);
    assert.doesNotMatch(f.employment[0].description, /Home Health Aide/);
    // Mar 2018 – Dec 2020 (34 months) + Jan 2021 – Dec 2026 (72 months) = 8 whole years
    assert.equal(f.experienceYears, 8);
  });

  test('nothing is invented when the resume does not say it', () => {
    const g = readResume('Just some words without any sections or contact details at all, written as one long line.');
    assert.deepEqual(g, {});
    // A job line without a clear employer is left out rather than guessed.
    const h = readResume('Experience\nVolunteer 2019 - 2020');
    assert.equal(h.employment, undefined);
    assert.equal(h.experienceYears, undefined);
  });
});

describe('resume reading (API)', { skip }, () => {
  let seeker, other, emp, fileId;
  before(async () => {
    await resetDb();
    seeker = await signUp('caregiver');
    other = await signUp('caregiver');
    emp = await signUp('employer');
    const up = await seeker.agent.post('/api/caregiver/documents?kind=resume').set('X-CSRF-Token', seeker.csrf).set('Accept', 'application/json')
      .attach('file', pdfOf(RESUME), 'Maria CV.pdf');
    assert.equal(up.status, 201, JSON.stringify(up.body));
    fileId = up.body.document.id;
  });

  test('the owner gets the suggestions from their PDF, and the profile is unchanged', async () => {
    const before = (await seeker.get('/api/caregiver/profile')).body.profile;
    const res = await seeker.post(`/api/caregiver/documents/${fileId}/read`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.readable, true);
    assert.equal(res.body.found.email, 'maria.lopez@example.com');
    assert.equal(res.body.found.employment.length, 2);
    assert.deepEqual(res.body.found.skills, ['Memory care', 'Medication reminders', 'Meal preparation']);
    const after = (await seeker.get('/api/caregiver/profile')).body.profile;
    assert.deepEqual(after.skills, before.skills);
    assert.deepEqual(after.employment, before.employment);
  });

  test('another job seeker or an employer cannot read it', async () => {
    assert.equal((await other.post(`/api/caregiver/documents/${fileId}/read`)).status, 404);
    assert.equal((await emp.post(`/api/caregiver/documents/${fileId}/read`)).status, 403);
  });

  test('a PDF without text says so instead of guessing', async () => {
    const up = await seeker.agent.post('/api/caregiver/documents?kind=resume').set('X-CSRF-Token', seeker.csrf).set('Accept', 'application/json')
      .attach('file', pdfOf([]), 'scan.pdf');
    const res = await seeker.post(`/api/caregiver/documents/${up.body.document.id}/read`);
    assert.equal(res.status, 200);
    assert.equal(res.body.readable, false);
    assert.deepEqual(res.body.found, {});
  });
});
