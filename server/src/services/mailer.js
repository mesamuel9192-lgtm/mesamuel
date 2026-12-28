import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { config, SERVER_DIR } from '../config.js';

let transport;
/** Sent emails are kept in memory in tests so they can be inspected. */
export const testOutbox = [];

/**
 * text is always sent; html (optional) goes with it as the designed version. attachments: inline images the html
 * shows (e.g. the QR code of a verification email). qrCode: what that QR code holds; never sent, only kept in the
 * test outbox and the local development log so the code can be read there.
 */
export async function sendMail({ to, subject, text, html, attachments, qrCode }) {
  if (config.isTest) { testOutbox.push({ to, subject, text, html, attachments, qrCode }); return; }
  if (config.mail.driver === 'smtp') {
    transport ??= nodemailer.createTransport(config.mail.smtpUrl);
    await transport.sendMail({ from: config.mail.from, to, subject, text, ...(html ? { html } : {}), ...(attachments?.length ? { attachments } : {}) });
    return;
  }
  // Development: write to the console and logs/outbox.log instead of sending.
  if (config.onVercel) { console.log(`\n--- EMAIL ${new Date().toISOString()}\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`); return; } // read-only disk: the console (Vercel logs) only, never the QR code's number
  const entry = `\n--- EMAIL ${new Date().toISOString()}\nTo: ${to}\nSubject: ${subject}\n\n${text}\n${qrCode ? `[development only] The QR code holds: ${qrCode}\n` : ''}`;
  console.log(entry);
  fs.mkdirSync(path.join(SERVER_DIR, 'logs'), { recursive: true });
  fs.appendFileSync(path.join(SERVER_DIR, 'logs', 'outbox.log'), entry);
}
