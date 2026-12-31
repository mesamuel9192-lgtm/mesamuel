// Email and alarm templates. The defaults below are the built-in wording; admins (permission templates.manage)
// can change the wording and switch email / pop-up alarm on or off per type in Admin → Templates. Their changes
// are stored in the Website project's settings (key message_templates) and only hold what differs from the default.
//
// Text uses {{name}} placeholders. Only the placeholders listed for a template can be used, and a few are
// required (a verification email without {{code}} would be useless), which the admin route checks on save.
import { getSetting } from './settings.js';
import QRCode from 'qrcode';
import { emailHtml, QR_CID } from './emailHtml.js';

export const TEMPLATE_SETTING = 'message_templates';

/** kind 'email': subject + text. kind 'alarm': in-app notification title + body, plus email / alarm switches. */
export const TEMPLATES = {
  // ---------- Emails ----------
  'email.verify': {
    kind: 'email', group: 'Account emails', label: 'Email verification code',
    vars: { firstName: 'Maria', code: '482913', minutes: '30' }, required: ['code'],
    subject: 'Your SkiledJob verification code', heading: 'Verify your email',
    // The 6-digit code is written in the email; on a line of its own it shows as a large code box (emailHtml.js).
    text: "Hi {{firstName}},\n\nTo confirm your email address, enter this 6-digit code on SkiledJob:\n\n{{code}}\n\nThe code works for {{minutes}} minutes. Never share it with anyone: SkiledJob will never ask you for it. If you didn't ask for this, you can ignore this email.",
  },
  'email.password_reset': {
    kind: 'email', group: 'Account emails', label: 'Password reset code',
    vars: { firstName: 'Maria', code: '482913', minutes: '30' }, required: ['code'],
    subject: 'Reset your SkiledJob password', heading: 'Reset your password',
    // qr: like the verification email, the code is only in a QR code image (just the 6 digits), never written out.
    qr: true,
    text: "Hi {{firstName}},\n\nTo choose a new password, scan this QR code with your phone's camera. It shows a 6-digit code: enter that code on SkiledJob.\n\n{{code}}\n\nThe code works for {{minutes}} minutes. If you didn't ask to reset your password, you can ignore this email. Your password won't change.",
  },
  'email.notification': {
    kind: 'email', group: 'Account emails', label: 'Notification email (the layout of every alarm email)',
    vars: { firstName: 'Maria', title: 'New application for Line cook', body: 'Sam Lee applied (86% match).', link: 'https://skiledjob.com/dashboard#applications' },
    required: ['link'],
    subject: '{{title}}', heading: '{{title}}',
    text: "Hi {{firstName}},\n\n{{body}}\n\n{{link}}\n\nYou're receiving this because you have a SkiledJob account.",
  },
  'email.referral_invite': {
    kind: 'email', group: 'Account emails', label: 'Invite friends: invitation from a member',
    vars: { friendName: 'Maria G.', link: 'https://skiledjob.com/register?ref=AB23CD45' }, required: ['link'],
    subject: '{{friendName}} invited you to SkiledJob', heading: '{{friendName}} invited you',
    text: "Hi,\n\n{{friendName}} invited you to SkiledJob, where you can find local jobs, connect with employers and apply near you.\n\nJoin with their invitation link:\n{{link}}\n\nYou're receiving this one email because {{friendName}} entered your address. We won't email you again unless you create an account.",
  },

  // ---------- Alarms for job seekers ----------
  'application.submitted': {
    kind: 'alarm', group: 'Job seeker alarms', label: 'Easy Apply: application sent (confirmation)',
    vars: { jobTitle: 'Line cook', company: 'Rosa\'s Kitchen', reference: 'SJ-7KQ2M9XD' },
    title: 'Application sent: {{jobTitle}}', body: '{{company}} has your application. Your application number is {{reference}}.', email: true, alarm: false,
  },
  'invitation.new': {
    kind: 'alarm', group: 'Job seeker alarms', label: 'Invited to apply for a job',
    vars: { jobTitle: 'Line cook', message: 'We would love to have you on our team.' },
    title: "You're invited to apply: {{jobTitle}}", body: '{{message}}', email: true, alarm: true,
  },
  'application.status': {
    kind: 'alarm', group: 'Job seeker alarms', label: 'Application status changed',
    vars: { jobTitle: 'Line cook', status: 'was shortlisted' },
    title: 'Your application for {{jobTitle}} {{status}}', body: '', email: true, alarm: false,
  },
  'interview.request': {
    kind: 'alarm', group: 'Job seeker alarms', label: 'Interview request',
    vars: { jobTitle: 'Line cook', when: 'Tue, 05 Jan 2027 15:00:00 GMT', how: ' By video: https://meet.example.com/abc.' },
    title: 'Interview request for {{jobTitle}}', body: 'Proposed for {{when}}.{{how}} Accept or decline from your dashboard.', email: true, alarm: true,
  },
  'interview.update': {
    kind: 'alarm', group: 'Job seeker alarms', label: 'Interview changed by the employer',
    vars: { jobTitle: 'Line cook', what: 'was cancelled' },
    title: 'Your interview for {{jobTitle}} {{what}}', body: '', email: true, alarm: false,
  },
  'job.match': {
    kind: 'alarm', group: 'Job seeker alarms', label: 'New job that matches the profile',
    vars: { jobTitle: 'Line cook', score: '86', miles: '3.2' },
    title: 'New job match: {{jobTitle}}', body: '{{score}}% match, {{miles}} miles away.', email: true, alarm: false,
  },
  'alert.jobs': {
    kind: 'alarm', group: 'Job seeker alarms', label: 'Job alert: new jobs for a saved alert',
    vars: { count: '3', alertName: 'Restaurant jobs near Chicago, IL 60614', titles: 'Line cook · Dishwasher · Host' },
    title: '{{count}} new jobs for your alert: {{alertName}}', body: '{{titles}}', email: true, alarm: true,
  },
  'referral.qualified': {
    kind: 'alarm', group: 'Job seeker alarms', label: 'Invite friends: a friend qualified',
    vars: { friendName: 'Maria G.', reward: ' Your reward is waiting for review.' },
    title: '{{friendName}} is now a qualified referral', body: 'Thank you for inviting them to SkiledJob.{{reward}}', email: true, alarm: false,
  },
  'referral.reward': {
    kind: 'alarm', group: 'Job seeker alarms', label: 'Invite friends: reward approved or declined',
    vars: { result: 'approved', amount: '100 points', note: '' },
    title: 'Your referral reward was {{result}}: {{amount}}', body: '{{note}}', email: true, alarm: false,
  },

  // ---------- Alarms for employers ----------
  'application.new': {
    kind: 'alarm', group: 'Employer alarms', label: 'New application',
    vars: { jobTitle: 'Line cook', applicantName: 'Sam L.', match: ' (86% match)' },
    title: 'New application for {{jobTitle}}', body: '{{applicantName}} applied{{match}}.', email: true, alarm: true,
  },
  'application.withdrawn': {
    kind: 'alarm', group: 'Employer alarms', label: 'An applicant withdrew',
    vars: { jobTitle: 'Line cook' },
    title: 'An applicant withdrew from {{jobTitle}}', body: '', email: false, alarm: false,
  },
  'invitation.accepted': {
    kind: 'alarm', group: 'Employer alarms', label: 'Invitation accepted (the candidate applied)',
    vars: { candidateName: 'Sam L.', jobTitle: 'Line cook' },
    title: '{{candidateName}} accepted your invitation and applied for {{jobTitle}}', body: '', email: true, alarm: true,
  },
  'invitation.declined': {
    kind: 'alarm', group: 'Employer alarms', label: 'Invitation declined',
    vars: { candidateName: 'Sam L.', jobTitle: 'Line cook' },
    title: '{{candidateName}} declined your invitation for {{jobTitle}}', body: '', email: true, alarm: false,
  },
  'interview.response': {
    kind: 'alarm', group: 'Employer alarms', label: 'Candidate answered an interview request',
    vars: { jobTitle: 'Line cook', answer: 'confirmed' },
    title: 'The caregiver {{answer}} the interview for {{jobTitle}}', body: '', email: true, alarm: true,
  },
  'job.approved': {
    kind: 'alarm', group: 'Employer alarms', label: 'Job approved by our team',
    vars: { jobTitle: 'Line cook', note: '' },
    title: 'Your job "{{jobTitle}}" is live', body: '{{note}}', email: true, alarm: false,
  },
  'job.rejected': {
    kind: 'alarm', group: 'Employer alarms', label: 'Job not approved',
    vars: { jobTitle: 'Line cook', note: 'Please add the pay range.' },
    title: 'Your job "{{jobTitle}}" was not approved', body: '{{note}}', email: true, alarm: false,
  },
  'job.expiring': {
    kind: 'alarm', group: 'Employer alarms', label: 'Job closes in 3 days',
    vars: { jobTitle: 'Line cook', deadline: '2027-01-08' },
    title: '"{{jobTitle}}" closes on {{deadline}}', body: 'Extend the deadline if you are still hiring.', email: true, alarm: false,
  },
  'job.expired': {
    kind: 'alarm', group: 'Employer alarms', label: 'Job expired',
    vars: { jobTitle: 'Line cook' },
    title: 'Your job "{{jobTitle}}" has expired', body: 'You can repost it from your dashboard.', email: true, alarm: false,
  },
  'employer.verified': {
    kind: 'alarm', group: 'Employer alarms', label: 'Organization verified',
    vars: { note: '' },
    title: 'Your organization is verified', body: '{{note}}', email: true, alarm: false,
  },
  'employer.not_verified': {
    kind: 'alarm', group: 'Employer alarms', label: 'Organization could not be verified',
    vars: { note: 'The document was not readable.' },
    title: "We couldn't verify your organization", body: '{{note}}', email: true, alarm: false,
  },
  'subscription.paid': {
    kind: 'alarm', group: 'Employer alarms', label: 'Paid plan started',
    vars: {}, title: 'Your paid plan is active', body: '', email: false, alarm: false,
  },
  'subscription.free': {
    kind: 'alarm', group: 'Employer alarms', label: 'Plan changed to Free',
    vars: {}, title: 'Your plan changed to Free', body: '', email: false, alarm: false,
  },
  'alert.candidates': {
    kind: 'alarm', group: 'Employer alarms', label: 'Candidate alert: new candidates for a saved alert',
    vars: { count: '2', alertName: 'Restaurant workers near Chicago, IL 60614', names: 'Maria L. · Sam K.' },
    title: '{{count}} new candidates for your alert: {{alertName}}', body: '{{names}}', email: true, alarm: true,
  },

  // ---------- Alarms for both ----------
  'message.new': {
    kind: 'alarm', group: 'Alarms for both', label: 'New chat message',
    vars: { senderName: 'Sam L.', preview: 'Hi, are you free tomorrow?' },
    title: 'New message from {{senderName}}', body: '{{preview}}', email: true, alarm: false,
  },
  'interview.reminder': {
    kind: 'alarm', group: 'Alarms for both', label: 'Interview tomorrow (reminder)',
    vars: { jobTitle: 'Line cook', when: 'Tue, 05 Jan 2027 15:00:00 GMT' },
    title: 'Reminder: interview for {{jobTitle}}', body: 'Scheduled for {{when}}.', email: true, alarm: true,
  },
  'review.new': {
    kind: 'alarm', group: 'Alarms for both', label: 'New review received',
    vars: { rating: '5' }, title: 'You received a {{rating}}-star review', body: '', email: false, alarm: false,
  },
  reminder: {
    kind: 'alarm', group: 'Alarms for both', label: 'Reminder the person set for themselves',
    vars: { title: 'Call the restaurant back', note: 'Ask about the weekend shift.' },
    title: 'Reminder: {{title}}', body: '{{note}}', email: true, alarm: true,
  },
};

const PLACEHOLDER = /\{\{\s*([a-zA-Z]\w*)\s*\}\}/g;
export const placeholders = s => [...String(s || '').matchAll(PLACEHOLDER)].map(m => m[1]);

/** Fill {{name}} placeholders. Unknown or missing values become empty text. */
export function fill(text, vars = {}) {
  return String(text ?? '').replace(PLACEHOLDER, (_m, k) => (vars[k] == null ? '' : String(vars[k])));
}

/** The admin's changes, merged over the defaults: { key: { ...template } } plus the global alarm sound switch. */
export async function loadTemplates() {
  const saved = (await getSetting(TEMPLATE_SETTING).catch(() => null)) || {};
  const over = saved.templates || {};
  const out = {};
  for (const [k, d] of Object.entries(TEMPLATES)) {
    const o = { ...(over[k] || {}) };
    // Wording saved while this email still carried a QR code ("scan this QR code") would now point at nothing: use the current wording.
    if (!d.qr && /\bQR\b|\bscan\b/i.test(String(o.text || ''))) delete o.text;
    out[k] = { ...d, ...o, key: k, changed: Object.keys(o).length > 0 };
  }
  return { templates: out, sound: saved.sound !== false };
}

/** Render one template with values. Alarm: { title, body, email, alarm }. Email: { subject, text, html }. */
// Where the QR code goes in an email whose code is sent as a QR code only (see 'email.password_reset').
const QR_MARK = '\u2063QR\u2063';
const QR_TEXT = "(The QR code is an image in this email. If you can't see it, turn on images or open the email in another mail app.)";

/**
 * A QR-code email: the code is drawn in a QR image (the 6 digits only, nothing else) and is never written in the
 * subject or text, even when an admin's wording puts {{code}} there. The HTML shows the image (an inline attachment,
 * or a data: URL for a preview in the browser); the plain text says to scan it.
 */
async function renderQr(t, key, vars, { preview = false } = {}) {
  const code = String(vars.code);
  const v = { ...vars, code: QR_MARK };
  const subject = fill(t.subject, v).replaceAll(QR_MARK, '').replace(/[\s:,.-]+$/, '').trim() || TEMPLATES[key].subject;
  const marked = fill(t.text, v).replace(/\n{3,}/g, '\n\n').trim();
  // A paragraph that is only the code becomes the scan line (text) or the image (HTML); the code inside a sentence
  // becomes "the code in the QR code".
  const text = marked.split(/\n{2,}/).map(p => (p.trim() === QR_MARK ? QR_TEXT : p.replaceAll(QR_MARK, 'the code in the QR code'))).join('\n\n');
  if (!marked.split(/\n{2,}/).some(p => p.trim() === QR_MARK)) throw new Error(`${key}: the QR code needs {{code}} on a line of its own`);
  const png = await QRCode.toBuffer(code, { type: 'png', width: 240, margin: 2, errorCorrectionLevel: 'M' });
  const src = preview ? `data:image/png;base64,${png.toString('base64')}` : `cid:${QR_CID}`;
  const html = emailHtml({ heading: fill(TEMPLATES[key].heading || t.subject, vars).trim() || subject, text: marked, code: QR_MARK, qrSrc: src });
  return { subject, text, html, attachments: [{ filename: 'verification-code.png', content: png, contentType: 'image/png', cid: QR_CID }], qrCode: code };
}

export async function render(key, vars, opts = {}) {
  const { templates } = await loadTemplates();
  const t = templates[key];
  if (!t) throw new Error(`Unknown template ${key}`);
  if (t.kind === 'email' && TEMPLATES[key].qr && vars?.code) return renderQr(t, key, vars, opts);
  if (t.kind === 'email') {
    const text = fill(t.text, vars).replace(/\n{3,}/g, '\n\n').trim(), subject = fill(t.subject, vars).trim();
    // The HTML version goes out with the text (see emailHtml.js); its heading is fixed per email, the words are the admin's.
    return { subject, text, html: emailHtml({ heading: fill(TEMPLATES[key].heading || t.subject, vars).trim() || subject, text, code: vars?.code }) };
  }
  const body = fill(t.body, vars).trim();
  return { title: fill(t.title, vars).trim().slice(0, 300), body: body || null, email: t.email !== false, alarm: !!t.alarm };
}

/** Which notification types ring the pop-up alarm (for the site), and whether it plays a sound. */
export async function alarmSettings() {
  const { templates, sound } = await loadTemplates();
  return { types: new Set(Object.values(templates).filter(t => t.kind === 'alarm' && t.alarm).map(t => t.key)), sound };
}
