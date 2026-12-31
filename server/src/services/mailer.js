import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { config, SERVER_DIR } from '../config.js';

let transport;
/** Sent emails are kept in memory in tests so they can be inspected. */
export const testOutbox = [];

/**
 * text is always sent; html (optional) goes with it as the designed version. attachments: inline images the html shows.
 */
export async function sendMail({ to, subject, text, html, attachments }) {
  if (config.isTest) { testOutbox.push({ to, subject, text, html, attachments }); return; }
  if (config.mail.driver === 'smtp') {
    transport ??= nodemailer.createTransport(config.mail.smtpUrl);
    await transport.sendMail({ from: config.mail.from, to, subject, text, ...(html ? { html } : {}), ...(attachments?.length ? { attachments } : {}) });
    return;
  }
  // Development: write to the console and logs/outbox.log instead of sending.
  // On Vercel (read-only disk) only the console (Vercel logs) is left: 6-digit codes are hidden there, so a log reader can't use them.
  if (config.onVercel) { console.log(`\n--- EMAIL ${new Date().toISOString()}\nTo: ${to}\nSubject: ${subject.replace(/\b\d{6}\b/g, '••••••')}\n\n${text.replace(/\b\d{6}\b/g, '••••••')}\n`); return; }
  const entry = `\n--- EMAIL ${new Date().toISOString()}\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`;
  console.log(entry);
  fs.mkdirSync(path.join(SERVER_DIR, 'logs'), { recursive: true });
  fs.appendFileSync(path.join(SERVER_DIR, 'logs', 'outbox.log'), entry);
}
