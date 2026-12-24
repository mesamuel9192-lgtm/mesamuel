import fs from 'node:fs';
import path from 'node:path';
import { config, SERVER_DIR } from '../config.js';

export const testSms = [];

/**
 * Phone verification.
 * - "twilio": Twilio Verify creates, sends and checks the code. We never see it.
 * - "log" (development) and tests: we create the code ourselves (see verification service) and log it.
 */
export const providerOwnsCodes = () => config.sms.driver === 'twilio' && !config.isTest;

async function twilio(pathname, body) {
  const { twilioSid, twilioToken, twilioVerifySid } = config.sms;
  const res = await fetch(`https://verify.twilio.com/v2/Services/${twilioVerifySid}/${pathname}`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  if (!res.ok) throw new Error(`Twilio Verify ${pathname} failed with ${res.status}`);
  return res.json();
}

export async function startPhoneVerification(phone, code) {
  if (providerOwnsCodes()) { await twilio('Verifications', { To: phone, Channel: 'sms' }); return; }
  if (config.isTest) { testSms.push({ to: phone, code }); return; }
  const line = `--- SMS ${new Date().toISOString()} to ${phone}: Your Care Job Board code is ${code}\n`;
  console.log(line);
  if (config.onVercel) return; // read-only disk: the console (Vercel logs) only
  fs.mkdirSync(path.join(SERVER_DIR, 'logs'), { recursive: true });
  fs.appendFileSync(path.join(SERVER_DIR, 'logs', 'outbox.log'), line);
}

/** Only used with Twilio: returns true when Twilio approves the code. */
export async function checkPhoneWithProvider(phone, code) {
  const r = await twilio('VerificationCheck', { To: phone, Code: code });
  return r.status === 'approved';
}
