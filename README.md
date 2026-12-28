# SkiledJob

This repository has three parts:

- **SkiledJob site** (`site/`): the public site for caregivers and employers.
- **Admin app** (`admin-app/`): a separate frontend for Admins and Super Admins.
- **Central backend** (`server/`): Node.js + Express. It serves both frontends: the site on port 8000, and the admin app on port 8100, which only approved networks can reach.

All data lives in **four separate Supabase projects**:

| Project | Holds |
| --- | --- |
| **Job Seeker** | caregiver accounts and profiles, availability, skills, resumes and documents |
| **Employer** | employer accounts and profiles, jobs, applications, invitations, interviews, messages, subscriptions |
| **Website** | settings, care and job categories, ZIP codes, pricing, map and recommendation settings, announcements |
| **Admin** | staff accounts and permissions, the account registry, IP history, risk scores, fraud alerts, notes, audit logs, approved VPN networks |

The browser never connects to Supabase. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains:

- who owns which data
- how one person keeps one identity across projects
- how registration recovers from partial failures
- how admin blocks are enforced
- how matching and fraud monitoring work

## 1. Requirements

- Node.js 20 or newer
- Four Supabase projects (the free plan is fine for development)

## 2. Create the four Supabase projects

In the Supabase dashboard, create four projects, for example `careboard-jobseeker`, `careboard-employer`, `careboard-website` and `careboard-admin`. Use a different, strong database password for each, and keep them in a password manager.

For **each** project:

1. Turn on the extensions: open **Database → Extensions**, then enable **postgis** and **citext**. They install into the `extensions` schema; keep that default.
2. Get the owner connection string: open **Connect → Session pooler**. It looks like `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`.
3. Job Seeker and Employer only, if you will use Supabase Storage for uploads:
   1. Open **Storage**, then create a bucket named `private-files`. Leave **Public** off.
   2. Copy the project URL and the `service_role` key from **Project Settings → API**. These stay on the server only.

## 3. Connect the backend

```bash
cd server
npm install
copy .env.example .env
```

Open `server/.env` in your editor and fill it in yourself. Don't paste these values into chat, tickets or code.

- `<PROJECT>_MIGRATION_DB_URL`: each project's owner connection string from step 2.
- `<PROJECT>_BACKEND_PASSWORD`: four new random passwords, one per project, 24 or more characters each. Generate one with `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`.
- `MFA_ENCRYPTION_KEY`: see the comment in the file.

Then create the tables, policies and restricted role in all four projects:

```bash
npm run migrate                 # tables + Row Level Security in each project, each with its own migrations
npm run setup-backend-role      # lets the restricted role cjb_backend sign in, with each project's own password
```

Next, set each `<PROJECT>_DB_URL` to the **same** pooler address as the migration URL, with two changes:

- the user is `cjb_backend.<ref>` (or `cjb_backend` for a direct connection)
- the password is that project's `<PROJECT>_BACKEND_PASSWORD`

The server then runs as `cjb_backend`, with RLS applied and no owner rights. Keep `*_MIGRATION_DB_URL` only where you run migrations.

Finally:

```bash
npm run zips                    # loads US ZIP codes into the Website project (GeoNames, CC BY 4.0)
npm run places                  # loads US cities, towns and neighbourhoods: default ZIP for listings (GeoNames, CC BY 4.0)
npm run create-super-admin -- --email you@example.com --first Ana --last Lee --network 127.0.0.1/32
npm run seed                    # optional: sample data around Chicago (development only)
```

All sample accounts use the password `SamplePass123`. They are created through the real registration process, marked `is_sample`, and left out of analytics. To delete them, run `npm run seed -- --remove`. The seed script refuses to run in production.

**Local alternative (no Supabase).** `docker compose up -d` starts one PostGIS server with four databases (`cjb_jobseeker`, `cjb_employer`, `cjb_website`, `cjb_admin`) plus a test database for each. Point the `*_DB_URL` values at them, for example `postgres://careboard:careboard_dev_password@127.0.0.1:5432/cjb_jobseeker`. Docker on Windows needs WSL 2.

## 4. Start

```bash
cd server
npm start           # or: npm run dev  (restarts when files change)
```

The server checks all four projects before it starts, and stops with a clear message if one is missing or not migrated.

- Site: http://localhost:8000
- API docs (Swagger): http://localhost:8000/api-docs
- Health of each project: http://localhost:8000/api/health
- Admin app: http://localhost:8100. It only opens from an approved network.

In development, email and SMS codes are not sent. They are printed in the server console and saved to `server/logs/outbox.log`.

## 5. Opening it over your VPN or another address

The server listens on every network interface. For example, on the Astrill VPN adapter the site is at `http://198.18.5.86:8000` and the admin app at `http://198.18.5.86:8100`.

**Caregivers and employers** can use the site from any address.

**Admins** can only use the admin app from approved networks, and every page and request is checked. The approved address is the one the server sees:

- If you browse to `localhost`, the server sees `127.0.0.1` (or `::1`).
- If you browse to `198.18.5.86`, the server sees `198.18.5.86`.

Add the address with `--network` when you create the Super Admin, or later under **Admin → Approved networks**, which also shows "Your current address". The VPN adapter address can change. If it does, add the new address before removing the old one; the server refuses a removal that would lock you out.

**In production**, the server sees your VPN's public exit address, so approve that one. Also:

- serve the admin app on its own hostname, reachable only through the VPN
- set `TRUST_PROXY` if a load balancer sits in front

## 6. Fraud monitoring

Signals come from IP history, reports, failed sign-ins, message and invitation bursts, and verification status. They are weighed by the rules on **Admin → Fraud rules**.

To check addresses for VPNs, proxies, Tor and hosting providers, set `IPINTEL_DRIVER` to `ipapi_is` or `ipinfo` and add `IPINTEL_API_KEY`. Private addresses are never sent to the provider. Results are cached in the Admin project.

The score is a 0–100 signal for a person to review. Alerts are opened when the score crosses the rules' threshold. **Nothing is blocked automatically.**

When an admin blocks, suspends or restores an account:

1. The action is applied in the member's own project, where it is enforced on every request.
2. It is recorded in the Admin project.

## 7. Tests

```bash
cd server
npm test
```

The unit tests need nothing else. They cover ranking, risk scoring and IP-intelligence parsing.

The integration tests need four **disposable** databases: set `JOBSEEKER_DB_URL_TEST`, `EMPLOYER_DB_URL_TEST`, `WEBSITE_DB_URL_TEST` and `ADMIN_DB_URL_TEST`. Use the local Docker test databases, or four separate scratch Supabase projects, **never production**. The tests wipe these databases.

The integration tests cover:

- registration across projects, one identity per person, and release of failed reservations
- verification, access control, privacy and maps
- applications shown on both dashboards, and interviews
- invitation limits, including concurrent requests
- messaging, blocking and reports
- the admin app: VPN allowlist, MFA, permissions, account actions enforced in each project, investigation
- outbox delivery without duplicates, and maintenance jobs

Without the four test URLs, the integration tests are skipped.

## 8. Production checklist

To put the site on your own domain, follow [docs/DEPLOY-VERCEL.md](docs/DEPLOY-VERCEL.md) for Vercel (`vercel.json`, two Vercel projects: `SERVE=site` and `SERVE=admin`), or [docs/DEPLOY.md](docs/DEPLOY.md) for Render (`render.yaml`). Both use the four Supabase projects.

- **Runtime settings:**
  - `NODE_ENV=production`
  - HTTPS in front (cookies are `Secure` in production)
  - `APP_URL` and `ADMIN_APP_URL` set to their real addresses
- **Database connections:**
  - `DB_SSL=verify`, with each project's CA certificate in `DB_SSL_CA_FILE` (from Project Settings → Database → SSL Configuration)
  - the runtime `*_DB_URL` values use `cjb_backend`, never `postgres`
  - remove the `*_MIGRATION_DB_URL` values from the running server's environment
- **Secrets:**
  - keep `.env` in a secret manager, never in git
  - rotate a project's `cjb_backend` password with `npm run setup-backend-role -- <project>`
- **MFA key:** use a strong, unique `MFA_ENCRYPTION_KEY`. If it is lost, every admin must set up two-step verification again.
- **Email and SMS:**
  - email: `MAIL_DRIVER=smtp` and `SMTP_URL`
  - SMS: `SMS_DRIVER=twilio` with Twilio Verify
- **Uploads:** `STORAGE_DRIVER=supabase`, with a private bucket in the Job Seeker and Employer projects.
- **Backups:**
  - turn on Supabase backups (point-in-time recovery on paid plans) for all four projects
  - also take your own `pg_dump -Fc` of each project, and test restores
- **Admin network:** approve only your VPN's public exit addresses.
- **Rate limits:** the built-in rate limiter keeps counts in memory. With more than one server instance, switch to a shared store (Redis).

## Where things are

| Path | What it is |
| --- | --- |
| `site/` | Public pages. `site/js/api.js` holds the shared helpers, and each page has its own script. |
| `admin-app/` | The separate admin frontend: `login.html`, `index.html`, `js/admin.js`. It reuses `site/js/api.js` and `site/styles.css`. |
| `server/src/db.js` | One database client per Supabase project: `db.jobseeker`, `db.employer`, `db.website`, `db.admin`. |
| `server/src/services/accounts.js` | Account registry, the registration saga, contact changes, admin actions |
| `server/src/services/sync.js` | Outbox: delivery of events from the user projects to the Admin project |
| `server/src/services/risk.js`, `ipintel.js` | Fraud scoring and IP intelligence |
| `server/src/routes/` | API endpoints (`admin.js` runs only on the admin port) |
| `server/migrations/<project>/` | Each project's schema. `rls.sql` holds the Row Level Security setup for all four. |
| `server/scripts/` | Migrate, backend role setup, ZIP codes, sample data, first Super Admin |
| `server/openapi.yaml` | API documentation |
| `server/tests/` | Tests |
| `docs/ARCHITECTURE.md` | Design: data ownership, identity, cross-project consistency, security |
