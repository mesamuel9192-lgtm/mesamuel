import { userDb } from '../db.js';
import { config } from '../config.js';
import { sendMail } from './mailer.js';
import { background } from '../lib/background.js';

/**
 * Create an in-app notification in the member's own project, and optionally email it.
 * role: 'caregiver' | 'employer' (which project holds the member).
 * Emails go only to verified addresses of active accounts, and never contain private details of the other person.
 */
export async function notify(role, userId, { type, title, body = null, link = null, email = false }) {
  const u = userDb(role);
  const n = await u.one('INSERT INTO notifications (user_id, type, title, body, link) VALUES ($1,$2,$3,$4,$5) RETURNING id', [userId, type, title, body, link]);
  if (email) {
    // After the current request: a mail failure must not undo the action.
    background(async () => {
      try {
        const to = await u.one('SELECT email, email_verified_at, status FROM users WHERE id=$1', [userId]);
        if (!to?.email_verified_at || to.status !== 'active') return;
        await sendMail({
          to: to.email,
          subject: title,
          text: `${title}\n\n${body ?? ''}\n\n${link ? config.appUrl + '/' + link.replace(/^\//, '') : config.appUrl}\n\nYou're receiving this because you have a Care Job Board account.`,
        });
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
