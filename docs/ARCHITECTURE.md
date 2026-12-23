# Care Job Board: architecture (four Supabase projects)

```
 Care Job Board frontend (site/)  ──►  Central backend API, public port (8000)  ─┐
 Admin frontend (admin-app/)      ──►  Central backend API, admin port (8100)   ─┤
                                                                                 ├─► Job Seeker project  (jobseeker)
                                                                                 ├─► Employer project    (employer)
                                                                                 ├─► Website project     (website)
                                                                                 └─► Admin project       (admin)
```

- The browser never talks to Supabase. It has no Supabase URLs or keys. Only the backend holds credentials, one set per project, in `server/.env`.
- The backend connects to each project's Postgres with its own connection string (`*_DB_URL`). It uses a restricted role, `cjb_backend`, not `postgres` and not the service-role key.
- The service-role key of the Job Seeker and Employer projects is used for one thing only: Supabase Storage, when `STORAGE_DRIVER=supabase`.
- The admin API is mounted **only** on the admin port. The public port has no admin routes at all. In production, expose the admin port only on your VPN.

## 1. What each project owns

| Project | Tables | Why here |
| --- | --- | --- |
| **Job Seeker** | `users` (caregivers: name, contact, password hash, verification, status), `sessions`, `verification_codes`, `caregiver_profiles` (skills, experience, certifications, education, availability, start date, rates, job types), `caregiver_employment`, `caregiver_references`, `locations` (caregiver points), `files` (photos, resumes, documents), `saved_jobs`, `notifications`, `outbox` | Everything about a caregiver |
| **Employer** | `users` (employers), `sessions`, `verification_codes`, `employer_profiles`, `files` (logos, verification documents), `locations` (job points), `jobs`, `job_status_history`, `applications`, `application_status_history`, `invitations`, `saved_caregivers`, `subscriptions`, `interviews`, `conversations`, `conversation_participants`, `messages`, `blocks`, `reviews`, `match_scores`, `notifications`, `outbox` | Employers, their jobs, and everything that hangs off a job: applications, invitations, interviews, and the conversations and reviews between the two sides |
| **Website** | `settings` (recommendation weights, map, invitation limits, job rules, pricing), `care_categories`, `job_categories`, `zip_codes`, `announcements`, `site_content` | Public, non-sensitive configuration and reference data |
| **Admin** | `admin_users`, `admin_sessions`, `admin_permissions`, `accounts` (the account registry), `ip_history`, `ip_intel`, `risk_scores`, `fraud_alerts`, `admin_notes`, `account_actions`, `reports`, `audit_logs`, `security_events`, `vpn_networks`, `security_config` | Staff accounts, monitoring, fraud and security |

### Records that point across projects
There are no foreign keys between projects. Postgres can't enforce them across databases, so the backend checks these links:

| Column | Points to |
| --- | --- |
| `employer.applications.caregiver_id`, `employer.invitations.caregiver_id`, `employer.saved_caregivers.caregiver_id`, `employer.interviews.caregiver_id`, `employer.match_scores.caregiver_id` | `jobseeker.users.id` |
| `jobseeker.saved_jobs.job_id` | `employer.jobs.id` |
| `employer.conversation_participants.user_id`, `employer.messages.sender_id`, `employer.blocks.*`, `employer.reviews.reviewer_id/subject_id` | either user project (the `role` column says which) |
| `admin.accounts.id` | the same UUID as `jobseeker.users.id` or `employer.users.id` (by `role`) |
| `admin.reports.reported_account_id`, `admin.ip_history.account_id`, `admin.fraud_alerts.account_id`, … | `admin.accounts.id` |

## 2. One identity per person

- A person has **one** account, with one stable internal UUID that the backend creates. The UUID is the same in every project that mentions them.
- The login identity (email, password hash, sessions) lives in exactly one project, the one for their role. Nobody gets four logins.
- The backend is the authentication authority:
  - Passwords are hashed with argon2id.
  - Sessions are random tokens. Only the SHA-256 of a token is stored.
  - The session cookie is `httpOnly`, `SameSite=Lax`, and `Secure` in production. Its value is prefixed with the project that holds the session (`js.` or `em.`).
  - Every request reloads the user and their **status** from their own project. A blocked account is refused at once, whatever the browser sends.
- **The account registry** (`admin.accounts`) enforces one account per email and per phone across both user projects. It stores only SHA-256 hashes of the normalised email and phone, never the values. It also mirrors the account's role, status, registration IP, last login, and risk score for monitoring.
- Admins are separate people in `admin.admin_users`. Their sign-in only works on the admin port, from an approved VPN network, with an authenticator code.

## 3. Registration: steps that can be undone

Four databases can't share one transaction, so registration runs as steps. Every step can be repeated safely or undone:

1. **Reserve** the email and phone: insert `admin.accounts` with `state='pending'`. Unique indexes on the hashes stop duplicates across both projects, even when two sign-ups race. If the Admin project can't be reached, nothing has been written, so registration fails cleanly with "try again".
2. **Create** the user and their empty profile in the role's project, in one local transaction. The same transaction adds an `outbox` row asking for the reservation to be activated.
   - If this step fails, the reservation is **released** (`state='released'`).
3. **Activate** the reservation (`state='active'`).
   - If this step fails, the user can still sign in; their own project is the source of truth for their account. The outbox row stays, and the reconciler retries it.
4. **Record** the registration IP in `ip_history`, look up IP intelligence, and compute a risk score. Then send the verification codes and return the account status. If the Admin project can't be reached for this step, the events wait in the outbox.

**Reconciler** (`src/services/sync.js`, runs every minute):
- Delivers outbox rows to the Admin project, with backoff. Each event has its own UUID, so delivering it twice has no effect.
- Pending reservations older than 10 minutes: if the user exists, the reservation is activated; if not, it is released.
- Admin actions stuck in `pending`: it reads the real status from the user's project and finishes the action.

## 4. Blocking and other admin actions

Admin actions are: suspend, ban (block), restore, revoke sessions, require verification again. Each runs in this order:

1. Write `admin.account_actions` (`pending`). If the Admin project is down, the action is refused, so nothing ever happens without an audit record.
2. Apply the action in the user's own project. That is where it is enforced: status change, session revocation, verification reset.
3. Mirror the new status into `admin.accounts`, and mark the action `done`. If this step fails, the reconciler finishes it.

A banned person stays in the registry as `banned`, so the same email or phone can't sign up again in either user project.

## 5. Matching and maps

Every score is computed in the backend from data it reads itself. Scores sent by the browser are never trusted.

- **Jobs for a caregiver:**
  1. Read the caregiver's profile and private point from Job Seeker.
  2. Read published jobs within the radius from Employer, using PostGIS `ST_DWithin` on the jobs' public points.
  3. Read the weights and map settings from Website.
  4. Score the jobs and sort them.
- **Caregivers for a job:**
  1. Read the job and its point from Employer.
  2. Read visible caregivers within the radius from Job Seeker, using PostGIS on their *public* point, the ZIP centre.
  3. Read which caregivers already applied or were invited from Employer.
  4. Read the weights from Website, then score and sort.
- **Privacy:**
  - Maps and every distance shown to others use the ZIP-centre point.
  - A caregiver's precise point is used only for their own distances, and only if they chose to share it.
  - Contact details are never part of search or map responses.

## 6. Fraud monitoring

- **Signals:**
  - IP intelligence: VPN, proxy, Tor, datacenter, approximate location. It comes from a provider (`IPINTEL_DRIVER`: `ipapi_is` or `ipinfo`) and is cached in `admin.ip_intel`.
  - Several accounts sharing one IP.
  - Failed sign-ins.
  - Open reports against the account.
  - Message and invitation bursts.
  - Contact details still unverified after 7 days.
- **Scoring:** weights and thresholds are in `admin.security_config` (`fraud_rules`), and a Super Admin can edit them. Scores run from 0 to 100.
- **Alerts** are opened for people to review. **Nothing is blocked automatically.** A VPN or a shared IP is shown as an indicator, never as proof.

## 7. Security

- Row Level Security is on for every table in every project. `anon` and `authenticated` (Supabase's API roles) have no grants and no policies, so the Supabase REST and GraphQL APIs expose nothing. Only `cjb_backend` has policies.
- Each project has its own `cjb_backend` password. A leaked credential for one project gives no access to the others.
- Database connections use TLS (`DB_SSL=verify` with Supabase's CA certificate in production).
- Every admin action and security-relevant user action is written to `admin.audit_logs` or `admin.security_events`.
- **Retention**, applied by maintenance:
  - expired sessions: 7 days
  - verification codes: 2 days
  - delivered outbox rows: 30 days
  - IP intelligence cache: 30 days
  - `ip_history`: 365 days
  - audit logs and security events: kept
- **Backups:** Supabase daily backups (point-in-time recovery on paid plans), plus your own `pg_dump -Fc` of each project. See `README.md`.
