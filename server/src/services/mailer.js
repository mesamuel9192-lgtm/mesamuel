import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { config, SERVER_DIR } from '../config.js';

let transport;
/** Sent emails are kept in memory in tests so they can be inspected. */
export const testOutbox = [];

/** text is always sent; html (optional) goes with it as the designed version. */
export async function sendMail({ to, subject, text, html }) {
  if (config.isTest) { testOutbox.push({ to, subject, text, html }); return; }
  if (config.mail.driver === 'smtp') {
    transport ??= nodemailer.createTransport(config.mail.smtpUrl);
    await transport.sendMail({ from: config.mail.from, to, subject, text, ...(html ? { html } : {}) });
    return;
  }
  // Development: write to the console and logs/outbox.log instead of sending.
  const entry = `\n--- EMAIL ${new Date().toISOString()}\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`;
  console.log(entry);
  if (config.onVercel) return; // read-only disk: the console (Vercel logs) only
  fs.mkdirSync(path.join(SERVER_DIR, 'logs'), { recursive: true });
  fs.appendFileSync(path.join(SERVER_DIR, 'logs', 'outbox.log'), entry);
}
