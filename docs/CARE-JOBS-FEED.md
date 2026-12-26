# Care Jobs feed (CareJobs.Now)

Care Jobs on SkiledJob shows two kinds of jobs. Some are posted directly by employers on SkiledJob. Others come from the free CareJobs.Now XML feed: `https://carejobs.now/feeds/standard.xml`.

This page explains how the feed import works and how to set it up.

## What is imported

The feed holds about 209,000 healthcare jobs. Only jobs whose **title** names one of these eight care job types are imported:

- Caregiver
- Home Health Aide
- CNA
- Personal Care Assistant
- Direct Support Professional
- Nursing Assistant
- Housekeeper
- Companion Caregiver

That came to about 20,000 jobs when this was built (26 Dec 2026). The feed has no housekeeper jobs. The Housekeeper filter therefore also shows housekeeping jobs that employers post directly on SkiledJob.

Some titles are left out even when they name a care job type. These are titles that also name a manager, coordinator, instructor, recruiter, scheduler or administrator, or a nurse (RN, LPN or LVN), or a therapist or physician.

Nothing is invented:

| Field | Rule |
|---|---|
| Company | Must be in the listing. A job without one is skipped. |
| City and state | Must be in the listing. The job is placed at the most central ZIP code of that city. A city that is not in the ZIP list is skipped (about 2,000 jobs). |
| Pay | Saved word for word, for example `$14–$16/hr` or `$900/week`. Hourly and yearly figures also go into the pay filters. Weekly and monthly pay is never converted to hourly. |
| Job type | Taken from the feed (full-time, part-time, per diem and so on). When the feed gives none, the site shows "Hours not stated". |
| Description | The listing's own text, shown as plain text. |
| Apply link | The exact URL from the feed, including its tracking tags. "View and apply on CareJobs.Now" opens it. |

## Feed rules

These rules are from https://carejobs.now/job-feed and https://carejobs.now/partners/job-boards:

- The feed is free, with no account or key.
- Each listing links to the URL the feed gives. This is done, and it is a followed link.
- Pay is shown as the feed states it, naming CareJobs.Now as the source with a link. Cards and job pages show "Pay as listed on CareJobs.Now".
- Read the whole file about once a day. A daily cron runs at 10:30 UTC; the file is rebuilt each morning, US time. When the file has not changed (same ETag), nothing is downloaded.
- Read it with a streaming reader. The file is about 1 GB.
- A complete file ends with `</source>`. If a copy stops short, keep the jobs you had. A short copy never closes any jobs.
- A reference number that is missing from a complete file means the job has closed. It is marked expired and shown no more. If the job comes back to the feed, it reopens.
- The file is for this site only. It is never sold or passed on.

Two more safety checks apply:

- If a complete file suddenly lists less than half of the open care jobs, nothing is closed, and the run is marked "partial".
- Jobs past the feed's `expirationdate` are closed.

## How it runs

| Part | File |
|---|---|
| Import (streaming read, saves 500 jobs per batch) | `server/src/services/careFeed.js` |
| Daily run | `vercel.json` cron `/api/cron/carejobs` → `api/index.js` (needs `CRON_SECRET`) |
| "Fetch Care Jobs Now" button | Admin → Job collection → Overview. It calls `POST /api/admin/collector/carejobs/fetch`. |
| Status for the admin page | `GET /api/admin/collector/carejobs` |
| Filters on the site | `/api/jobs/nearby?care=1&careJobType=cna&state=OH&city=Dayton`, `/api/geo/states`, `/api/geo/cities`, `/api/care-job-types` |
| Tests | `server/tests/carejobs.test.js` |

Security:

- Only signed-in admins with the "collector.manage" permission can use the button and its status call. They must also be on an approved network with MFA, as for every admin call.
- Each press is written to the audit log.
- Only one fetch runs at a time: a database lock plus a "running" row.
- The cron route only answers the `Bearer CRON_SECRET` header that Vercel Cron sends.
- No keys are needed, and none are in the browser. All database access stays on the server.

The Python collector skips this source (`kind = 'xml_feed'`). It also skips these jobs in its page checks and in category re-sorting.

The Vercel function time limit is raised from 60 to 300 seconds. That is the free Hobby plan's limit with Fluid compute, which the project uses. The fetch stops itself at 270 seconds. A local test run against the real file took 12–15 seconds.

## Database changes

Two migrations:

- `server/migrations/employer/018_carejobs_feed.sql` (Employer project). It:
  - adds the `xml_feed` source kind and the CareJobs.Now source row;
  - adds `jobs.care_job_type`;
  - adds the stated pay columns: `salary_text`, `salary_period`, `salary_min`, `salary_max`;
  - adds indexes.
- `server/migrations/website/010_zip_city_index.sql` (Website project). It adds an index for city and state look-ups in `zip_codes`.

Storage: about 20,000 jobs with full descriptions add roughly 30–60 MB to the Employer project (28 MB before).

## Setting it up on the live site

1. Apply the migrations from `server/`:

   ```
   ENV_FILE=.env.production npm run migrate
   ```

2. Push to `main`. Vercel deploys both projects. The new cron appears under the site project's Settings → Cron Jobs.
3. In the admin app, go to Job collection → Overview → **Fetch Care Jobs Now**. The first fetch saves about 20,000 jobs. The panel refreshes until the fetch finishes.
4. Check the site: Care Jobs → pick a state and a city, or a care job type.

To turn the feed off, go to Admin → Job collection → Sources → CareJobs.Now → Edit → Off. Listings already saved stay until they close.
