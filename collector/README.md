# Job collector

Collects **External Job Listings** into the unified `jobs` table in the **Employer** Supabase project, next to the jobs employers post directly. Admins manage it in **Admin → Job collection**.

## Where listings come from

Only sources that allow it:

| Type | What it reads | Identifier |
|---|---|---|
| `greenhouse` | The public Greenhouse Job Board API (`boards-api.greenhouse.io`) | Board name, e.g. `sweetgreen` |
| `lever` | The public Lever Postings API (`api.lever.co/v0/postings`) | Company name, e.g. `pointclickcare` |
| `ashby` | The public Ashby Job Board API | Board name |
| `smartrecruiters` | The public SmartRecruiters Posting API (`api.smartrecruiters.com/v1/companies/{id}/postings`, no key). Reads published US postings 100 at a time (`limit` and `offset`), then each kept posting's detail for the job ad, the original posting page and the apply page. Keeps only Special Jobs: onsite, non-IT, in a job category, pay starting at or below `special_pay_cap` ($25/hour; yearly pay ÷ 2080). Jobs that don't show pay are kept, and the site lists them apart under "Pay not listed". At most 250 detail reads per company per run (config `maxDetails`); if more are left, the run is marked incomplete so nothing is closed by mistake. The listing text belongs to the employer: add a company only when its terms allow the reuse. | Company identifier, e.g. `AcmeFoods` from jobs.smartrecruiters.com/AcmeFoods. In Admin you can enter several, separated by commas; each becomes its own source with its own status and errors. |
| `rss` | An RSS or Atom feed the employer publishes. robots.txt is respected. | Feed URL (https) |
| `authorized_api` | A licensed job-search API: Jooble (needs `JOOBLE_API_KEY`, limited to 90 requests a day) or USAJOBS, the federal government's official job board (needs `USAJOBS_API_KEY`; collects only announcements open to the public, each with its closing date). | `jooble`, `usajobs` |

The collector does not scrape web pages, sign in, get around paywalls or CAPTCHAs, or ignore robots.txt. Every source needs a note saying why collecting from it is permitted. Admins can't enable a source without one.

## What happens on each run

1. **Due sources.** Each source has its own interval. After a failure it waits longer each time (interval × 2^failures, at most 7 days).
2. **Fetch.** One request per second per host. 429 and 5xx answers are retried a few times, following `Retry-After`.
3. **Normalize.** Clean the text, read the location, pay, employment type and experience, and skip remote and non-US listings. SmartRecruiters sources (and any source with config `specialOnly`) also skip IT jobs, jobs outside the job categories and jobs whose pay starts above the cap.
4. **Categorize** into the admin-editable categories, and **extract skills**: required and preferred skills and certifications.
5. **Screen** for warning signs: scam wording, unusual pay, very short descriptions, non-https or shortened links. Whether flagged listings are held for review depends on the moderation setting.
6. **Deduplicate.** A listing is skipped if it has the same URL as one already stored, the same company, title and place, or a very similar description at the same company. Skipped duplicates are listed under Admin → Duplicates.
7. **Save.** New listings are created and changed ones updated. A listing that disappears from a complete board (Greenhouse, Lever, Ashby, SmartRecruiters, a feed) is closed. If a board returns an empty list after it had jobs, nothing is closed.
8. **Verify.** A batch of open listings is re-checked. A listing is closed when its page returns 404 or 410 or says the job is closed. Network errors leave it as it is. A page that still loads is not proof the job is open, so listings also close when the source stops listing them, or after `stale_days` without being seen.

People apply to external listings on the employer's site. The site's "Apply on the company site" link goes through `/api/jobs/{id}/apply-external`. SkiledJob doesn't submit or track these applications, and the database refuses internal applications and invitations for them.

## Running it

```bash
pip install -r collector/requirements.txt
cd collector
python -m collector.main sources                       # list sources and when they run next
python -m collector.main run                           # collect due sources, then verify a batch
python -m collector.main run --source 3 --force        # one source, now
python -m collector.main run --env-file ../server/.env.production
python -m collector.main verify                        # only re-check open listings
python -m collector.main recategorize                  # sort collected listings again after categories change
```

Settings come from the environment or an env file:

- `EMPLOYER_MIGRATION_DB_URL` (or `COLLECTOR_EMPLOYER_DB_URL`)
- `WEBSITE_MIGRATION_DB_URL` (ZIP-code lookups)
- `JOOBLE_API_KEY` (optional)
- `USAJOBS_API_KEY` and `USAJOBS_EMAIL` (optional; USAJOBS asks for the email the key was issued to as the User-Agent)
- `APP_URL` (used in the User-Agent)

## Schedule

`.github/workflows/collector.yml` runs every 3 hours. It can also be started by hand from the Actions tab, with an option to force every source. To use it, add these repository secrets: `EMPLOYER_MIGRATION_DB_URL`, `WEBSITE_MIGRATION_DB_URL` and, optionally, `JOOBLE_API_KEY`, `USAJOBS_API_KEY` and `USAJOBS_EMAIL`. Without them the workflow does nothing and only prints a warning. In the admin, "Run next" puts a source first in line for the next scheduled run.

## Tests

```bash
cd collector
python -m unittest discover -s tests -t .    # the integration tests use the *_DB_URL_TEST databases in ../server/.env
```
