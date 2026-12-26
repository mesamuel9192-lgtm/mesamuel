import { userDb } from '../db.js';
import { config } from '../config.js';
import { sendMail } from './mailer.js';
import { background } from '../lib/background.js';
import { render } from './templates.js';

/**
 * Create an in-app notification in the member's own project, and optionally email it.
 * role: 'caregiver' | 'employer' (which project holds the member).
 * tpl + vars: the template (services/templates.js) that gives the wording; its admin switch decides whether an email
 * goes out at all. email: false lets the caller hold back the email for this one event (for example a second chat
 * message while the first is still unread).
 * Emails go only to verified addresses of active accounts, and never contain private details of the other person.
 */
export async function notify(role, userId, { tpl, vars = {}, link = null, email = true }) {
  const u = userDb(role);
  const t = await render(tpl, vars);
  const n = await u.one('INSERT INTO notifications (user_id, type, title, body, link) VALUES ($1,$2,$3,$4,$5) RETURNING id', [userId, tpl, t.title, t.body, link]);
  if (email && t.email) {
    // After the current request: a mail failure must not undo the action.
    background(async () => {
      try {
        const to = await u.one('SELECT email, email_verified_at, status, first_name FROM users WHERE id=$1', [userId]);
        if (!to?.email_verified_at || to.status !== 'active') return;
        const url = link ? config.appUrl + '/' + link.replace(/^\//, '') : config.appUrl;
        const mail = await render('email.notification', { firstName: to.first_name, title: t.title, body: t.body || '', link: url });
        await sendMail({ to: to.email, subject: mail.subject || t.title, text: mail.text, html: mail.html });
        await u.query('UPDATE notifications SET emailed_at = now() WHERE id=$1', [n.id]);
      } catch (e) {
        if (!config.isTest) console.error('notification email failed', e.message);
      }
    });
  }
  return n.id;
}

/** Notify without failing the caller (used after the main change is already saved). */
export const notifySafe = (role, userId, n) => notify(role, userId, n).catch(e => { if (!config.isTest) console.error('notify failed', e.message); });
