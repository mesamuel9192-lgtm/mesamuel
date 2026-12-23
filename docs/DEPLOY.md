# Putting Care Job Board on your own domain

This guide takes the project from `localhost` to your own web address. `example.com` stands for your domain below: replace it everywhere with the one you buy.

When you finish:

| Address | What it is | Who can open it |
| --- | --- | --- |
| `https://example.com` (and `www.example.com`) | The Care Job Board site | Everyone |
| `https://admin.example.com` | The admin app | Only your approved VPN address |

Where it runs:

- **Render** runs the backend as two services from your GitHub repository: `care-site` and `care-admin`.
- **Supabase** holds the data in four projects: Job Seeker, Employer, Website and Admin.
- **Your domain registrar** points the addresses at Render. Render provides the HTTPS certificates for free.

Your computer is not needed once the site is live.

**Costs, roughly.**

- **Domain:** $10–40 a year.
- **Render:** the free plan works, but each service sleeps after 15 minutes without visitors, so the next visit takes 30–60 seconds. The Starter plan ($7 a month per service) stays on.
- **Supabase:** the free plan allows **2** active projects per account, and this app needs **4**. Use the Pro plan, or two free accounts with two projects each.

Keep every password, key and connection string out of chat, email and Git. They go only into your password manager, `server/.env.production` on your computer, and Render's settings.

---

## 1. Buy the domain

Buy it from any registrar, for example Cloudflare, Namecheap or Porkbun. You don't need to change any settings yet.

## 2. Create the four Supabase projects

Follow **README → "2. Create the four Supabase projects"**. That covers creating four projects, turning on `postgis` and `citext`, copying each **Session pooler** connection string, and creating a private `private-files` bucket in Job Seeker and Employer.

Pick the same region for all four, and remember it: you will use the matching region on Render.

## 3. Set up the databases from your computer

Your local `server/.env` keeps pointing at the databases on this computer. For the live site, make a second settings file:

1. Copy the example file:

   ```powershell
   cd server
   copy .env.example .env.production
   ```

2. Open `server/.env.production` and fill in:
   - `NODE_ENV=development`. Keep this for these setup commands only. Render uses `production`.
   - the four `<PROJECT>_MIGRATION_DB_URL` values: the Session pooler strings from step 2
   - the four `<PROJECT>_BACKEND_PASSWORD` values: new random passwords. Generate each with:

     ```powershell
     node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
     ```

   - `DB_SSL=require`

   Git ignores `.env.production`, so it will not be uploaded.

3. Run the setup against Supabase. `ENV_FILE` tells the scripts to use the new file:

   ```powershell
   $env:ENV_FILE = ".env.production"
   npm run migrate
   npm run setup-backend-role
   npm run zips
   Remove-Item Env:ENV_FILE
   ```

   `npm run migrate` creates the tables and security rules in all four projects. The second command lets the restricted `cjb_backend` role sign in. `npm run zips` loads the ZIP codes.

4. Write down the four **runtime** connection strings for Render. Each one is that project's Session pooler string with two changes:
   - the user becomes `cjb_backend.<ref>`
   - the password becomes that project's `<PROJECT>_BACKEND_PASSWORD`

   Example: `postgresql://cjb_backend.abcd1234:<password>@aws-0-us-west-1.pooler.supabase.com:5432/postgres`

The accounts you made on this computer stay in the local databases. The live site starts empty, and your admin account is created again in step 8.

## 4. Get email and SMS working

On the live site, codes are really sent, so the server will not start without these.

- **Email (SMTP).** Use any provider with SMTP, for example Brevo, SendGrid, Mailgun, or Amazon SES. Verify your domain with the provider, so that mail from `no-reply@example.com` doesn't land in spam. You get an `SMTP_URL` like `smtps://user:password@smtp.provider.com:465`.
- **SMS (Twilio Verify).** Create a Twilio account, then create a **Verify** service. You get three values: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_VERIFY_SERVICE_SID`.

## 5. Put the code on GitHub

Create an empty **private** repository on GitHub, then from the project folder (the one containing `site`, `server` and `render.yaml`):

```powershell
git init
git add .
git status          # check: no .env, .env.production or .env.old-backup in the list
git commit -m "Care Job Board"
git branch -M main
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

## 6. Create the services on Render

1. Sign in at render.com with GitHub.
2. Choose **New → Blueprint**, then pick your repository. Render reads `render.yaml` and proposes two services, `care-site` and `care-admin`.
3. Render asks for every value marked `sync: false`. Fill in both services:

   | Setting | Value |
   | --- | --- |
   | `APP_URL` | `https://example.com` |
   | `ADMIN_APP_URL` | `https://admin.example.com` |
   | `JOBSEEKER_DB_URL`, `EMPLOYER_DB_URL`, `WEBSITE_DB_URL`, `ADMIN_DB_URL` | the four runtime strings from step 3.4 (`cjb_backend`, never `postgres`) |
   | `JOBSEEKER_SUPABASE_URL`, `EMPLOYER_SUPABASE_URL` | each project's URL (Project Settings → API) |
   | `JOBSEEKER_SERVICE_ROLE_KEY`, `EMPLOYER_SERVICE_ROLE_KEY` | each project's `service_role` key |
   | `MFA_ENCRYPTION_KEY` | a new key from `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. **Use the same value in both services**, and keep a copy in your password manager. If it is lost, every admin must set up two-step verification again. |
   | `SMTP_URL`, `MAIL_FROM` | from step 4, for example `Care Job Board <no-reply@example.com>` |
   | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID` | from step 4 |
   | `IPINTEL_API_KEY` | leave empty, unless you turn on IP checks (README → Fraud monitoring) |

   **Never** put the `*_MIGRATION_DB_URL` (owner) strings on Render.

4. Choose **Apply**. Both services build and start. Each gets a temporary address, such as `care-site.onrender.com`, which you can use to check the site before the domain is connected.

If a service stops at startup, its **Logs** tab says which setting is missing or wrong.

## 7. Connect your domain

1. In Render, open **care-site → Settings → Custom Domains** and add `example.com` and `www.example.com`.
2. Open **care-admin → Settings → Custom Domains** and add `admin.example.com`.
3. Render shows a DNS record for each address. At your registrar, open the DNS settings and add exactly those records. They are usually an `A` or `ALIAS` record for `example.com`, and `CNAME` records for `www` and `admin`.
   - If your DNS is on Cloudflare, set these records to **DNS only** (grey cloud). Otherwise the proxy step below changes.
4. Wait until Render shows each domain as **Verified** and the certificate as issued. This usually takes minutes, and at most a few hours.

Then open `https://example.com`. The site is live.

## 8. Open the admin app and check the proxy setting

1. **Find your public address.** Connect to your VPN and open `https://admin.example.com`. You should see:

   > Admin access is only available from an approved network. Your address, as this server sees it: **x.x.x.x**.

   That address is your VPN's **public exit address**. It is not `198.18.1.51`, which only exists inside your computer.

2. **Check that the address is right.** Compare it with what a site like `ifconfig.me` shows on the same connection.
   - **They match:** `TRUST_PROXY=1` is right. Go to the next step.
   - **They don't match** (the server shows an address belonging to Render or Cloudflare): raise `TRUST_PROXY` by one on **both** services (Environment tab, then Save, which restarts them), and check again. Use the smallest number at which the addresses match. A number that is too high lets visitors fake their address.

3. **Create your Super Admin and approve that address**, from your computer:

   ```powershell
   cd server
   $env:ENV_FILE = ".env.production"
   npm run create-super-admin -- --email you@example.com --network x.x.x.x/32
   Remove-Item Env:ENV_FILE
   ```

   It asks for a password. Use a new one, not the one you used locally.

4. Reload `https://admin.example.com`, sign in, and set up your authenticator app.

**If your VPN's exit address changes,** add the new one under **Admin → Approved networks** before you disconnect from the old one. Some VPNs offer a dedicated (static) IP, which avoids this.

## 9. After launch

- **Stronger database encryption check (recommended).**
  1. Download the Supabase CA certificate (Project Settings → Database → SSL Configuration).
  2. Save it as `server/certs/supabase-ca.crt` and commit it. It is public, not a secret.
  3. Set `DB_SSL=verify` and `DB_SSL_CA_FILE=certs/supabase-ca.crt` on both services.
- **Backups.** Turn on Supabase backups for all four projects (README → Production checklist).
- **Updates.** Every `git push` to `main` redeploys both services automatically.
- **Your local copy still works as before.** `npm start` in `server` uses `server/.env` and the databases on this computer.
