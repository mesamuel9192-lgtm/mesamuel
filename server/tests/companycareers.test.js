// Careers page on the company site: people apply for SkiledJob's own open jobs without a SkiledJob account.
// Applications are kept in the Admin project and only Super Admins read them (Admin → Applications at SkiledJob).
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
process.env.NODE_ENV = 'test';
const { app, closeAll, db, dbAvailable, resetDb, adminClient, signUp, publishedJob, testOutbox } = await import('./helpers.js');
const { hashPassword } = await import('../src/lib/crypto.js');
const { clearSettingsCache } = await import('../src/services/settings.js');
after(() => closeAll());
const dbOk = await dbAvailable();

/** A small but real PDF with one line of text per entry. */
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
const RESUME = pdfOf([
  'Jordan Avery',
  'Senior AI Engineer',
  'jordan.avery@example.com | (415) 555-0199 | linkedin.com/in/jordan-avery',
  'Summary',
  'Python and data platform engineer building LLM applications and metadata driven pipelines.',
]);

async function admin(email, role) {
  const password = 'AdminPassword1';
  await db.admin.query("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3)", [role, email, await hashPassword(password)]);
  const a = adminClient();
  const r = a.remember(await a.post('/api/admin/auth/login', { email, password }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return a;
}
// The start of a real JPEG is enough for the file-type check.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]), Buffer.alloc(200, 1), Buffer.from([0xff, 0xd9])]);
const apply = (fields, file, photo) => {
  const req = request(app).post('/api/company/careers/apply').set('Accept', 'application/json');
  for (const [k, v] of Object.entries(fields)) req.field(k, v);
  if (file) req.attach('resume', file.buf, { filename: file.name, contentType: file.type || 'application/pdf' });
  if (photo) req.attach('photo', photo, { filename: 'me.jpg', contentType: 'image/jpeg' });
  return req;
};

describe('careers: apply on the company site', { skip: dbOk ? false : 'test databases not configured or not reachable' }, () => {
  test('job details, resume autofill, applying, and the Super Admin review', async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    clearSettingsCache?.();
    const company = await signUp('employer', { email: 'jobs@skiledjob.example' });
    const other = await signUp('employer');
    const description = 'About the Role\n\nWe are looking for a Senior AI Engineer.\n\nKey Responsibilities\nBuild LLM-based applications.\nDesign ETL/ELT pipelines.';
    const job = await publishedJob(company, { title: 'Senior AI Engineer', description, workArrangement: 'remote' });
    const elsewhere = await publishedJob(other, { title: 'Not ours' });

    // Before the company account is linked, nothing is open here.
    assert.equal((await request(app).get(`/api/company/jobs/${job.id}`)).status, 404);
    const sup = await admin('super@example.com', 'super_admin');
    const plain = await admin('plain@example.com', 'admin');
    assert.equal((await sup.put('/api/admin/company-jobs', { email: 'jobs@skiledjob.example' })).status, 200);
    clearSettingsCache?.();

    const d = await request(app).get(`/api/company/jobs/${job.id}`);
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.job.title, 'Senior AI Engineer');
    assert.match(d.body.job.description, /Key Responsibilities/);
    assert.doesNotMatch(JSON.stringify(d.body), /jobs@skiledjob\.example/, 'no contact details');
    assert.equal((await request(app).get(`/api/company/jobs/${elsewhere.id}`)).status, 404, "another employer's job is not a company job");
    assert.equal((await request(app).get('/api/company/jobs/not-a-uuid')).status, 404);

    // Autofill reads the resume and saves nothing.
    const read = await request(app).post('/api/company/careers/resume-read').attach('resume', RESUME, { filename: 'cv.pdf', contentType: 'application/pdf' });
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.equal(read.body.readable, true);
    assert.equal(read.body.found.firstName, 'Jordan');
    assert.equal(read.body.found.lastName, 'Avery');
    assert.equal(read.body.found.email, 'jordan.avery@example.com');
    assert.match(read.body.found.phone, /555/);
    assert.equal(read.body.found.linkedinUrl, 'https://linkedin.com/in/jordan-avery');
    const fake = await request(app).post('/api/company/careers/resume-read').attach('resume', Buffer.from('just text, not a pdf'), { filename: 'cv.pdf', contentType: 'application/pdf' });
    assert.equal(fake.status, 400, 'the real file type is checked, not the name');
    assert.equal((await db.admin.one('SELECT count(*)::int AS n FROM company_applications')).n, 0);

    // Checks on the fields.
    const base = { jobId: job.id, firstName: 'Jordan', lastName: 'Avery', email: 'Jordan.Avery@example.com', phone: '+1 (415) 555-0199', linkedinUrl: 'https://www.linkedin.com/in/jordan-avery',
      whyNew: 'I want to build AI data platforms on a small team.', salaryExpectation: '$175,000 a year', currentWork: 'Yes, LLM pipelines at a fintech.', heardFrom: 'linkedin' };
    const cv = { buf: RESUME, name: 'Jordan Avery CV.pdf' };
    const bad = await apply({ ...base, linkedinUrl: 'https://example.com/me', email: 'nope' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.fields.linkedinUrl && bad.body.fields.email, JSON.stringify(bad.body));
    const noAnswers = await apply({ ...base, whyNew: '', salaryExpectation: '', currentWork: '', heardFrom: 'tv' }, cv);
    assert.equal(noAnswers.status, 400);
    assert.ok(['whyNew', 'salaryExpectation', 'currentWork', 'heardFrom'].every(k => noAnswers.body.fields[k]), JSON.stringify(noAnswers.body));
    const noCv = await apply(base);
    assert.equal(noCv.status, 400, 'the resume is required');
    assert.ok(noCv.body.fields.resume);
    assert.equal((await apply({ ...base, jobId: elsewhere.id }, cv)).status, 404, "can't apply to another employer's job here");
    assert.equal((await apply(base, { buf: Buffer.from('MZ not a pdf'), name: 'cv.pdf' })).status, 400);
    const badPhoto = await apply(base, cv, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    assert.equal(badPhoto.status, 400, 'the photo type is read from the bytes');
    assert.ok(badPhoto.body.fields.photo);

    // A real application, with the resume. Super Admins get an email that does not carry the applicant's details.
    testOutbox.length = 0;
    const ok = await apply(base, cv, JPEG);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    // The applicant gets a confirmation email.
    const conf = testOutbox.filter(m => m.to === 'Jordan.Avery@example.com' || m.to === 'jordan.avery@example.com');
    assert.equal(conf.length, 1, JSON.stringify(testOutbox.map(m => m.to)));
    assert.match(conf[0].subject, /received your application: Senior AI Engineer/);
    assert.match(conf[0].text, /Hi Jordan/);
    assert.match(conf[0].html || '', /Application received/);
    const mail = testOutbox.filter(m => m.to === 'super@example.com');
    assert.equal(mail.length, 1);
    assert.match(mail[0].subject, /Senior AI Engineer/);
    assert.doesNotMatch(mail[0].text, /jordan\.avery@example\.com|555/);
    assert.equal(testOutbox.filter(m => m.to === 'plain@example.com').length, 0);

    // Once per job and email; bots that fill the hidden field are ignored without saving.
    const again = await apply({ ...base, email: 'jordan.avery@EXAMPLE.com' }, cv);
    assert.equal(again.status, 409);
    assert.equal((await apply({ ...base, email: 'bot@example.com', website: 'http://spam.example' })).status, 201);
    assert.equal((await db.admin.one('SELECT count(*)::int AS n FROM company_applications')).n, 1);

    // Only Super Admins read applications and open resumes; opening one is recorded in the audit log.
    assert.equal((await plain.get('/api/admin/company-applications')).status, 403);
    const list = await sup.get('/api/admin/company-applications');
    assert.equal(list.status, 200);
    assert.equal(list.body.results.length, 1);
    const a = list.body.results[0];
    assert.equal(a.email, 'jordan.avery@example.com');
    assert.equal(a.job_title, 'Senior AI Engineer');
    assert.equal(a.has_resume, true);
    assert.equal(a.resume_name, 'Jordan Avery CV.pdf');
    assert.equal(a.phone, '+1 (415) 555-0199');
    assert.equal(a.salary_expectation, '$175,000 a year');
    assert.equal(a.heard_from, 'linkedin');
    assert.match(a.why_new, /small team/);
    assert.match(a.current_work, /fintech/);
    // Where it was sent from: a local address in tests, so there is nothing to look up.
    assert.equal(a.ip, '127.0.0.1');
    assert.deepEqual(a.network, { private: true });
    // The photo the applicant added; a Super Admin can replace or remove it (recorded in the audit log).
    assert.equal(a.has_photo, true);
    assert.equal(a.photo_source, 'applicant');
    assert.equal((await plain.get(`/api/admin/company-applications/${a.id}/photo`)).status, 403);
    const ph = await sup.get(`/api/admin/company-applications/${a.id}/photo`);
    assert.equal(ph.status, 200);
    assert.equal(ph.headers['content-type'], 'image/jpeg');
    const upPhoto = await sup.agent.post(`/api/admin/company-applications/${a.id}/photo`).set({ Accept: 'application/json', ...(sup.csrf ? { 'X-CSRF-Token': sup.csrf } : {}) }).attach('file', JPEG, { filename: 'a.jpg', contentType: 'image/jpeg' });
    assert.equal(upPhoto.status, 200, JSON.stringify(upPhoto.body));
    assert.equal((await sup.get('/api/admin/company-applications')).body.results[0].photo_source, 'admin');
    assert.equal((await sup.del(`/api/admin/company-applications/${a.id}/photo`)).status, 200);
    assert.equal((await sup.get('/api/admin/company-applications')).body.results[0].has_photo, false);
    assert.equal((await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='super.company_application_photo'")).n, 2);
    assert.equal((await plain.get(`/api/admin/company-applications/${a.id}/resume`)).status, 403);
    const pdf = await sup.get(`/api/admin/company-applications/${a.id}/resume`).buffer(true).parse((res, cb) => { const c = []; res.on('data', x => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.ok(Buffer.compare(pdf.body, RESUME) === 0, 'the same file comes back');
    assert.equal((await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='super.company_application_resume_viewed'")).n, 1);

    const up = await sup.post(`/api/admin/company-applications/${a.id}`, { status: 'interview' });
    assert.equal(up.status, 200);
    assert.equal((await sup.get('/api/admin/company-applications?status=interview')).body.results.length, 1);
    assert.equal((await sup.post(`/api/admin/company-applications/${a.id}`, { status: 'maybe' })).status, 400);
  });

  test('the Careers page has the job view and the apply script', async () => {
    const page = await request(app).get('/careers').set('Host', 'com.skiledjob.com');
    assert.equal(page.status, 200);
    assert.match(page.text, /id="co-jobview"/);
    assert.match(page.text, /company-careers\.js/);
    assert.doesNotMatch(page.text, /skiledjob\.com\/job\?id=/);
  });
});
