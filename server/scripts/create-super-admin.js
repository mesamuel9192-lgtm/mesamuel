// Creates the first Super Admin in the Admin project, and adds an approved network for admin sign-in.
// Super Admins can't be created from the website. Run this on a trusted machine.
// Usage: npm run create-super-admin -- --email you@example.com --first Ana --last Lee --network 203.0.113.7/32
// The password is asked for interactively, so it never ends up in your shell history.
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { db, closeAll } from '../src/db.js';
import { hashPassword } from '../src/lib/crypto.js';
import { zPassword, zEmail } from '../src/lib/http.js';

const arg = name => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : undefined; };
const email = zEmail.safeParse(arg('email') || '');
if (!email.success) { console.error('Give an email: --email you@example.com'); process.exit(1); }
const first = arg('first') || 'Super', last = arg('last') || 'Admin';
const network = arg('network');

const rl = readline.createInterface({ input: stdin, output: stdout });
const password = process.env.SUPER_ADMIN_PASSWORD || await rl.question('Password (10+ characters, letters and a number): ');
rl.close();
const ok = zPassword.safeParse(password);
if (!ok.success) { console.error(ok.error.issues[0].message); process.exit(1); }

const A = db.admin;
if (await A.one('SELECT 1 FROM admin_users WHERE email=$1', [email.data])) { console.error('That email already has an admin account.'); process.exit(1); }
const { id } = await A.one(
  "INSERT INTO admin_users (role, first_name, last_name, email, password_hash) VALUES ('super_admin',$1,$2,$3,$4) RETURNING id",
  [first, last, email.data, await hashPassword(password)],
);
await A.query("INSERT INTO audit_logs (actor_type, actor_id, action, target_type, target_id) VALUES ('system', NULL, 'cli.super_admin_create', 'admin', $1)", [id]);
console.log('Super Admin created:', email.data);
if (network) {
  await A.query('INSERT INTO vpn_networks (cidr, label, created_by) VALUES ($1::cidr, $2, $3) ON CONFLICT (cidr) DO NOTHING', [network, 'Added with create-super-admin', id]);
  console.log('Approved admin network:', network);
}
console.log('Open the admin app (ADMIN_APP_URL, default http://localhost:8100) from that network.');
console.log('You will set up an authenticator app on first sign-in.');
await closeAll();
