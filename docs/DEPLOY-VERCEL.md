# Deploying on Vercel

The repository deploys to Vercel as **two Vercel projects** from the same GitHub repo:

| Vercel project | `SERVE` | Domain (example) | Serves |
|---|---|---|---|
| `care-site` | `site` | `example.com`, `www.example.com` | public pages, photos, member API, background jobs (Vercel Cron) |
| `care-admin` | `admin` | `admin.example.com` | admin pages and admin API, only from approved networks |

`vercel.json` and `api/index.js` handle the rest. Every request goes to one function, which runs the same Express app as `npm start`.

The databases are the four Supabase projects. Vercel can't reach the PostgreSQL on your computer, so set Supabase up first.

## Before you start

- **Vercel plan.** The free Hobby plan is for personal, non-commercial use, and it runs cron jobs only once a day. A job board that takes payments needs the **Pro** plan. With Pro, change the schedule in `vercel.json` to `*/5 * * * *`, so background jobs run every 5 minutes as they do locally.
- **Uploads are limited to 4 MB**, because Vercel refuses request bodies over 4.5 MB.

## 1. Set up Supabase, email and SMS

Follow [DEPLOY.md](DEPLOY.md) steps 2 to 4:

1. Create the four Supabase projects.
2. Fill in `server/.env.production`. It already exists, and it has the generated keys and passwords.
3. Run `migrate`, `setup-backend-role` and `zips` with `ENV_FILE=.env.production`.
4. Get the SMTP and Twilio values.

Skip step 3.4 in DEPLOY.md, where you write the runtime URLs by hand. The next step builds them for you.

In each of the Job Seeker and Employer Supabase projects, create a **private** Storage bucket named `private-files`.

## 2. Make the settings lists for Vercel

```powershell
cd server
npm run vercel-env
```

This writes two files:
- `server/.env.vercel-site`
- `server/.env.vercel-admin`

If anything is still empty in `.env.production`, the script lists it. Both files hold secrets, and git ignores them.

The runtime database URLs in these files:
- use the restricted `cjb_backend` role, not the owner account
- go through Supabase's transaction pooler (port 6543), which suits serverless functions

The owner URLs and backend passwords stay on your computer.

## 3. Create the public-site project

1. In Vercel, choose **Add New → Project**. Import the GitHub repository `mesamuel`, or open your existing project and update its settings.
2. Set these:
   - **Root Directory:** leave it as the repository root (`./`).
   - **Framework Preset:** Other.
   - **Build and Output Settings:** leave them alone. `vercel.json` sets them.
3. Open **Environment Variables**. Copy all of `server/.env.vercel-site` and paste it into the first Key field. Vercel splits it into separate variables. Apply them to **Production**.
4. Choose **Deploy**.

## 4. Create the admin project

1. Choose **Add New → Project** again and import the **same** repository. Name it, for example, `care-admin`.
2. Use the same settings as step 3, but paste `server/.env.vercel-admin` instead.
3. Choose **Deploy**.

The cron job in `vercel.json` belongs to the site project. In the admin project the same path answers 404, so the jobs never run twice.

## 5. Connect the domains

1. In **care-site → Settings → Domains**, add `example.com` and `www.example.com`.
2. In **care-admin → Settings → Domains**, add `admin.example.com`.
3. At your registrar, add the DNS records that Vercel shows.

If you change the domains later, update `APP_URL` and `ADMIN_APP_URL` in **both** projects, then redeploy.

## 6. Check it works

- `https://example.com/healthz` should show `ok`.
- `https://example.com/api/health` should show all four projects `up`.
- `https://admin.example.com` should show your address in the "approved network" message.

Then follow [DEPLOY.md](DEPLOY.md) step 8 to approve your VPN's address and create your Super Admin. On Vercel, `TRUST_PROXY=1` is correct: Vercel replaces `X-Forwarded-For` with the real visitor address, so visitors can't fake it.

## If you see an error

- **The page says "This site is not configured yet"** (HTTP 503). A setting is missing or unsafe. Open **Vercel → the project → Logs**. The line starting `[startup]` lists exactly what to fix. Fix it under Settings → Environment Variables, then choose **Redeploy**.
- **`FUNCTION_INVOCATION_FAILED`.** Open the same logs and look for the red error line. A common cause is a database URL that Vercel can't reach, such as `127.0.0.1` or a wrong password.

## Local development

Nothing changes on your computer. `npm start` in `server/` still uses `server/.env` and the local databases, and `npm test` still runs the tests.
