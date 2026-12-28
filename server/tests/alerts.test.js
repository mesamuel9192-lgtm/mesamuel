// Admin-editable email and alarm templates, job ad templates, and the alerts and reminders members create.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from 'otplib';
import { db, closeAll, dbAvailable, resetDb, client, adminClient, signUp, caregiverWithProfile, publishedJob, testOutbox, lastCode } from './helpers.js';
import { hashPassword } from '../src/lib/crypto.js';
import { runAlerts } from '../src/services/alerts.js';
import { clearSettingsCache } from '../src/services/settings.js';

const ok = await dbAvailable();
const skip = ok ? false : 'test databases not configured or not reachable';
after(() => closeAll());
const wait = ms => new Promise(r => setTimeout(r, ms));

async function signInAdmin(email, { role = 'admin', permissions = [] } = {}) {
  const password = 'AdminPassword1';
  const { id } = await db.admin.one("INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ($1,'Ada','Admin',$2,$3) RETURNING id", [role, email, await hashPassword(password)]);
  for (const p of permissions) await db.admin.query('INSERT INTO admin_permissions (admin_id, permission) VALUES ($1,$2)', [id, p]);
  const a = adminClient();
  const step1 = a.remember(await a.post('/api/admin/auth/login', { email, password }));
  assert.equal(step1.status, 200, JSON.stringify(step1.body));
  assert.equal(step1.body.mfa, 'off', 'two-step verification is off until the admin turns it on');
  return a;
}
/** Check every alert now (on the live site an alert is checked at most every 5 minutes). */
const checkNow = () => runAlerts({ minGapMin: 0 });

describe('templates, alerts and reminders', { skip }, () => {
  let editor, outsider;
  before(async () => {
    await resetDb();
    await db.admin.query("INSERT INTO vpn_networks (cidr, label) VALUES ('127.0.0.1/32','local'),('::1/128','local6')");
    editor = await signInAdmin('tpl@example.com', { permissions: ['templates.manage'] });
    outsider = await signInAdmin('mod@example.com', { permissions: ['jobs.moderate'] });
  });

  test('only admins with the templates permission can see or change templates', async () => {
    assert.equal((await outsider.get('/api/admin/templates')).status, 403);
    assert.equal((await outsider.put('/api/admin/templates/invitation.new', { title: 'x' })).status, 403);
    const r = await editor.get('/api/admin/templates');
    assert.equal(r.status, 200);
    const keys = r.body.results.map(t => t.key);
    for (const k of ['email.verify', 'email.password_reset', 'email.notification', 'invitation.new', 'application.new', 'reminder', 'alert.jobs', 'alert.candidates']) assert.ok(keys.includes(k), k);
  });

  test('an edited verification email is what new members receive; {{code}} cannot be removed; reset restores it', async () => {
    const bad = await editor.put('/api/admin/templates/email.verify', { text: 'Welcome! No code here.' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.fields.text, /\{\{code\}\}/);
    assert.equal((await editor.put('/api/admin/templates/email.verify', { text: 'Hello {{nickname}} {{code}}' })).status, 400, 'unknown fields are refused');

    // The code is sent as a QR code only, so {{code}} must stand on a line of its own (where the QR code goes).
    const inline = await editor.put('/api/admin/templates/email.verify', { text: 'Hi {{firstName}}, welcome to SkiledJob. Your code is {{code}}.' });
    assert.equal(inline.status, 400);
    assert.match(inline.body.fields.text, /line of its own/);
    const saved = await editor.put('/api/admin/templates/email.verify', { subject: 'Your SkiledJob code: {{code}}', text: 'Hi {{firstName}}, welcome to SkiledJob. Scan this with your phone:\n\n{{code}}' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.template.changed, true);
    clearSettingsCache();
    for (const role of ['caregiver', 'employer']) {
      const c = client();
      const email = `nia.${role}@example.com`;
      const reg = c.remember(await c.post('/api/auth/register', { role, firstName: 'Nia', lastName: 'Test', email, phone: role === 'caregiver' ? '3125551201' : '3125551202', password: 'Password123', preferredContact: 'email', acceptedTerms: true, heardFrom: 'search', onboarding: { careTypes: ['child-care'] } }));
      assert.equal(reg.status, 202, JSON.stringify(reg.body));
      const mail = testOutbox.filter(m => m.to === email).at(-1);
      assert.equal(mail.subject, 'Your SkiledJob code', 'the code is taken out of the subject');
      assert.match(mail.text, /^Hi Nia, welcome to SkiledJob\. Scan this with your phone:\n\n\(The QR code is an image/);
      assert.match(mail.qrCode, /^\d{6}$/);
      for (const part of [mail.subject, mail.text, mail.html]) assert.ok(!part.includes(mail.qrCode), 'the code is never written in the email');
      assert.match(mail.html, /<img src="cid:skiledjob-code-qr"/);
      assert.equal(mail.attachments[0].cid, 'skiledjob-code-qr');
      assert.equal(mail.attachments[0].contentType, 'image/png');
      assert.equal((await c.post('/api/auth/register/verify', { kind: 'email', code: lastCode(mail) })).status, 200, 'the code in the edited email works');
    }
    const audit = await db.admin.one("SELECT count(*)::int AS n FROM audit_logs WHERE action='template.update'");
    assert.ok(audit.n >= 1, 'template changes are in the audit log');

    const reset = await editor.del('/api/admin/templates/email.verify');
    assert.equal(reset.body.template.changed, false);
    clearSettingsCache();
    const c = await signUp('caregiver', { verify: false });
    assert.equal(testOutbox.filter(m => m.to === c.user.email).at(-1).subject, 'Your SkiledJob verification code');
  });

  test('alarm templates change the notification text, and switch the pop-up alarm and the email on or off', async () => {
    const emp = await signUp('employer');
    const seeker = await caregiverWithProfile({ zip: '60614' });
    const job = await publishedJob(emp);
    await editor.put('/api/admin/templates/application.new', { title: 'Someone applied to {{jobTitle}}!', body: '{{applicantName}} wants this job.', email: false });
    await editor.put('/api/admin/templates/message.new', { alarm: true });
    await editor.put('/api/admin/templates-sound', { sound: false });
    clearSettingsCache();
    const before = testOutbox.length;
    assert.equal((await seeker.post(`/api/jobs/${job.id}/apply`, { coverNote: 'Hello' })).status, 201);
    await wait(100);
    const n = (await emp.get('/api/notifications')).body;
    const app = n.results.find(x => x.type === 'application.new');
    assert.equal(app.title, `Someone applied to ${job.title}!`);
    assert.match(app.body, /wants this job\.$/);
    assert.equal(app.alarm, true);
    assert.equal(n.sound, false);
    assert.ok(!testOutbox.slice(before).some(m => m.to === emp.user.email && m.subject.includes('applied')), 'email switched off');
    assert.equal(n.results.find(x => x.type === 'message.new'), undefined);
    await editor.put('/api/admin/templates-sound', { sound: true });
    await editor.del('/api/admin/templates/application.new');
    await editor.del('/api/admin/templates/message.new');
  });

  test('job ad templates: admins create them, employers can use the active ones, job seekers cannot', async () => {
    const t = await editor.post('/api/admin/job-ad-templates', {
      name: 'Line cook', kind: 'special', jobCategory: 'restaurant-food-service', title: 'Line cook, evening shift', employmentType: 'part_time',
      description: 'Prepare dishes during dinner service.', skills: ['Food prep'], payMin: 16, payMax: 19, payUnit: 'hour',
    });
    assert.equal(t.status, 201, JSON.stringify(t.body));
    assert.equal((await editor.post('/api/admin/job-ad-templates', { name: 'x', kind: 'special', title: 'x', description: 'x' })).status, 400, 'a Special job needs a category');
    const hidden = await editor.post('/api/admin/job-ad-templates', { name: 'Old nanny', kind: 'care', careCategory: 'child-care', title: 'Nanny', description: 'Old.', active: false });
    assert.equal(hidden.status, 201);
    assert.equal((await outsider.get('/api/admin/job-ad-templates')).status, 403);

    const emp = await signUp('employer');
    const list = (await emp.get('/api/job-ad-templates')).body.results;
    assert.deepEqual(list.map(x => x.name), ['Line cook'], 'inactive templates are not offered');
    assert.equal(list[0].title, 'Line cook, evening shift');
    assert.equal((await (await signUp('caregiver')).get('/api/job-ad-templates')).status, 403);
    assert.equal((await client().get('/api/job-ad-templates')).status, 403);
    assert.equal((await editor.del(`/api/admin/job-ad-templates/${hidden.body.template.id}`)).status, 200);
  });

  test('job alerts: a job seeker is alarmed about new jobs that match, once, and only their own alerts', async () => {
    const seeker = await signUp('caregiver');
    const other = await signUp('caregiver');
    const emp = await signUp('employer');
    assert.equal((await seeker.post('/api/caregiver/job-alerts', { section: 'special', jobCategory: 'not-a-type', zip: '60614' })).status, 400);
    const a = await seeker.post('/api/caregiver/job-alerts', { section: 'special', jobCategory: 'restaurant-food-service', zip: '60614', radius: 10 });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.match(a.body.alert.place, /Chicago/);
    assert.match(a.body.alert.link, /^\/search\?type=jobs&zip=60614&radius=10&special=1&jobCategory=restaurant-food-service$/);
    assert.equal((await emp.get('/api/caregiver/job-alerts')).status, 403, 'employers have candidate alerts instead');
    assert.equal((await other.del(`/api/caregiver/job-alerts/${a.body.alert.id}`)).status, 404, 'not someone else\'s alert');

    await publishedJob(emp, { title: 'Line cook', careCategory: 'other', jobCategory: 'restaurant-food-service', zip: '60614' });
    await publishedJob(emp, { title: 'Far away cook', careCategory: 'other', jobCategory: 'restaurant-food-service', zip: '90210' });
    await publishedJob(emp, { title: 'Warehouse picker', careCategory: 'other', jobCategory: 'warehouse-distribution', zip: '60614' });
    await checkNow();
    const n = (await seeker.get('/api/notifications')).body.results.filter(x => x.type === 'alert.jobs');
    assert.equal(n.length, 1);
    assert.match(n[0].title, /^1 new jobs for your alert/);
    assert.equal(n[0].body, 'Line cook');
    assert.equal(n[0].alarm, true);

    await checkNow();
    assert.equal((await seeker.get('/api/notifications')).body.results.filter(x => x.type === 'alert.jobs').length, 1, 'the same jobs never alert twice');
    assert.equal((await other.get('/api/notifications')).body.results.filter(x => x.type === 'alert.jobs').length, 0);

    assert.equal((await seeker.patch(`/api/caregiver/job-alerts/${a.body.alert.id}`, { active: false })).body.alert.active, false);
    assert.equal((await seeker.del(`/api/caregiver/job-alerts/${a.body.alert.id}`)).status, 200);
  });

  test('alert frequency: daily alerts wait a day and then send everything new at once; the email link stops emails', async () => {
    const seeker = await signUp('caregiver');
    const emp = await signUp('employer');
    const a = (await seeker.post('/api/caregiver/job-alerts', { section: 'special', jobCategory: 'retail-grocery', zip: '60614', radius: 10, frequency: 'daily' })).body.alert;
    assert.equal(a.frequency, 'daily');
    await publishedJob(emp, { title: 'Cashier', careCategory: 'other', jobCategory: 'retail-grocery', zip: '60614' });
    await checkNow();
    const mine = async () => (await seeker.get('/api/notifications')).body.results.filter(x => x.type === 'alert.jobs');
    assert.equal((await mine()).length, 0, 'not yet: checked once a day');
    await publishedJob(emp, { title: 'Stock clerk', careCategory: 'other', jobCategory: 'retail-grocery', zip: '60614' });
    await db.jobseeker.query("UPDATE job_alerts SET last_checked_at = now() - interval '25 hours' WHERE id=$1", [a.id]);
    testOutbox.length = 0;
    await checkNow();
    const n = await mine();
    assert.equal(n.length, 1, 'one message for the day');
    assert.match(n[0].title, /^2 new jobs/);
    await wait(150);
    const mail = testOutbox.find(m => /new jobs for your alert/.test(m.subject));
    assert.ok(mail, 'emailed');
    const token = /alerts-stop\?k=job&t=([0-9a-f]{32})/.exec(mail.text)?.[1];
    assert.ok(token, 'the email has a stop link');
    assert.equal((await client().post('/api/alerts/stop', { kind: 'job', token: 'f'.repeat(32) })).status, 404);
    const stop = await client().post('/api/alerts/stop', { kind: 'job', token });
    assert.equal(stop.status, 200, JSON.stringify(stop.body));
    assert.equal((await seeker.get('/api/caregiver/job-alerts')).body.results.find(x => x.id === a.id).email, false);
    assert.equal((await seeker.patch(`/api/caregiver/job-alerts/${a.id}`, { frequency: 'weekly' })).body.alert.frequency, 'weekly');
  });

  test('candidate alerts: an employer is alarmed when a matching candidate joins nearby', async () => {
    const emp = await signUp('employer');
    assert.equal((await (await signUp('caregiver', { zip: '90210' })).post('/api/employer/candidate-alerts', { zip: '60614' })).status, 403);
    const a = await emp.post('/api/employer/candidate-alerts', { careCategory: 'senior-care', zip: '60614', radius: 10 });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    await caregiverWithProfile({ careCategories: ['senior-care'], zip: '60614' }, { first: 'Rosa', last: 'Diaz' });
    await caregiverWithProfile({ careCategories: ['child-care'], zip: '60614' });
    await checkNow();
    const n = (await emp.get('/api/notifications')).body.results.filter(x => x.type === 'alert.candidates');
    assert.equal(n.length, 1);
    assert.match(n[0].title, /^1 new candidates/);
    assert.equal(n[0].body, 'Rosa D.');
  });

  test('reminders ring at their time, for both kinds of members, and only for their owner', async () => {
    const seeker = await signUp('caregiver');
    const emp = await signUp('employer');
    assert.equal((await seeker.post('/api/reminders', { title: 'Too late', remindAt: new Date(Date.now() - 3600_000).toISOString() })).status, 400);
    for (const c of [seeker, emp]) {
      const r = await c.post('/api/reminders', { title: 'Call the restaurant back', note: 'Ask about Saturday.', remindAt: new Date(Date.now() + 3600_000).toISOString(), link: '/dashboard#messages' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal((await c.get('/api/notifications')).body.results.filter(x => x.type === 'reminder').length, 0, 'not before its time');
      assert.equal((await (await signUp(c === seeker ? 'caregiver' : 'employer')).del(`/api/reminders/${r.body.reminder.id}`)).status, 404, 'not someone else\'s reminder');
      await (c === seeker ? db.jobseeker : db.employer).query("UPDATE reminders SET remind_at = now() - interval '1 minute' WHERE id=$1", [r.body.reminder.id]);
      const n = (await c.get('/api/notifications')).body.results.filter(x => x.type === 'reminder');
      assert.equal(n.length, 1, 'delivered on the next poll');
      assert.equal(n[0].title, 'Reminder: Call the restaurant back');
      assert.equal(n[0].link, '/dashboard#messages');
      assert.equal(n[0].alarm, true);
      await checkNow();
      assert.equal((await c.get('/api/notifications')).body.results.filter(x => x.type === 'reminder').length, 1, 'never twice');
      assert.ok((await c.get('/api/reminders')).body.results[0].sentAt);
    }
  });
});
