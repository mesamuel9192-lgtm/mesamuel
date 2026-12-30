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
| `remoteok` | The public Remote OK API (`remoteok.com/api`, no key, one list of recent listings). Its terms: a followed link back to the Remote OK job page and "Remote OK" named as the source (the job page does both); don't use their logo. Every listing is remote, so under this site's onsite-only rule almost all are skipped. The feed shows recent listings only, so missing ones are not closed; they expire when unseen. | `remoteok` |
| `arbeitnow` | The public Arbeitnow Job Board API (`arbeitnow.com/api/job-board-api?page=N`, no key). Arbeitnow asks commercial users to agree a fee first, so the source is seeded **off**. Mostly German listings: a place counts as American only when the listing says so ("Darmstadt, DE" is Germany, not Delaware). Reads up to config `maxPages` pages (default 5). | `arbeitnow` |
| `rss` | An RSS or Atom feed the employer publishes. robots.txt is respected. | Feed URL (https) |
| `authorized_api` | A licensed job-search API: Jooble (needs `JOOBLE_API_KEY`, limited to 90 requests a day) or USAJOBS, the federal government's official job board (needs `USAJOBS_API_KEY`; collects only announcements open to the public, each with its closing date). | `jooble`, `usajobs` |
| `authorized_api` | **Apify: ATS Jobs Scraper** (`sources/apify.py`, needs `APIFY_API_TOKEN`). Runs StoreSignal's Actor on Apify, which reads the official public job feeds of 12 hiring systems (Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Recruitee, Personio, Teamtailor, BambooHR, Breezy HR, Pinpoint, Rippling) for the companies listed in config `companies` and/or every board in its directory (`searchAllBoards`), filtered by title `keywords`. Paid per job (about $1 per 1,000): every run starts with config `maxJobs` and `maxChargeUsd` limits. A full scan can take 30 to 40 minutes, so a run still going is remembered in `apify_runs` and imported by a later collection run (after `checkAgainMinutes`), never started twice. The seeded source searches the 8 systems the free sources don't cover and starts switched off. | `apify` |

The collector does not scrape web pages, sign in, get around paywalls or CAPTCHAs, or ignore robots.txt. Every source needs a note saying why collecting from it is permitted. Admins can't enable a source without one.

## What happens on each run

1. **Due sources.** Each source has its own interval. After a failure it waits longer each time (interval × 2^failures, at most 7 days).
2. **Fetch.** One request per second per host. 429 and 5xx answers are retried a few times, following `Retry-After`.
3. **Normalize.** Clean the text, read the location, pay, employment type (full time, part time, temporary, contract) and experience, and skip remote and non-US listings. SmartRecruiters, Remote OK and Arbeitnow sources (and any source with config `specialOnly`, including every discovered company) also skip IT jobs, jobs outside the job categories and jobs whose pay starts above the cap.
   **Requirements** (`processing/requirements.py`): `experience_required` (none / little / some), `education_required` (none / high_school / degree), `entry_level` and `skilled_trade` are set only when the listing's own words say so; otherwise they stay empty ("not stated"), and search filters never count "not stated" as "none". Federal wording such as "a specific length of time and experience is not required" is not read as "no experience needed".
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
python -m collector.import_db jobs.db --companies companies.csv --dry-run   # a job database file: count first
python -m collector.import_db jobs.db --companies companies.csv --env-file ../server/.env.production
```

`collector.import_db` reads a job database file (SQLite `jobs.db` of public Greenhouse, Lever and Ashby board jobs, with
`companies.csv`). Each company becomes a source read every 3 days (first runs spread over 3 days); Greenhouse and Lever
boards also join Companies. Its open jobs go through the usual steps (place, Special Jobs rule, warning signs,
duplicates); nothing is closed by the import. The company list is credited on the Terms page (StoreSignal ATS job
boards directory, CC BY 4.0). These sources are summed up on the Overview tab instead of being listed under Sources.

Settings come from the environment or an env file:

- `EMPLOYER_MIGRATION_DB_URL` (or `COLLECTOR_EMPLOYER_DB_URL`)
- `WEBSITE_MIGRATION_DB_URL` (ZIP-code lookups)
- `JOOBLE_API_KEY` (optional)
- `USAJOBS_API_KEY` and `USAJOBS_EMAIL` (optional; USAJOBS asks for the email the key was issued to as the User-Agent)
- `APIFY_API_TOKEN` (optional; the Apify source)
- `APP_URL` (used in the User-Agent)

## Schedule

`.github/workflows/collector.yml` runs every hour. It can also be started by hand from the Actions tab, with an option to force every source. To use it, add these repository secrets: `EMPLOYER_MIGRATION_DB_URL`, `WEBSITE_MIGRATION_DB_URL` and, optionally, `JOOBLE_API_KEY`, `USAJOBS_API_KEY`, `USAJOBS_EMAIL` and `APIFY_API_TOKEN`. Without them the workflow does nothing and only prints a warning. In the admin, "Run next" puts a source first in line for the next scheduled run.

## Tests

```bash
cd collector
python -m unittest discover -s tests -t .    # the integration tests use the *_DB_URL_TEST databases in ../server/.env
```


## Company discovery (Greenhouse and Lever)

After collecting, each run (`collector/discovery.py`, setting `discovery`, up to `discovery_checks` board checks a run):

1. **Candidates** come from application links in listings already collected (boards.greenhouse.io/<token>, job-boards.greenhouse.io/<token>, greenhouse embed `?for=<token>`, jobs.lever.co/<site>), and, for Greenhouse only, from employer names that already have listings here. A name-based token is accepted only when the board's own name matches the employer's name. Nothing is guessed at random or crawled.
2. **Validation** through the public APIs: `boards-api.greenhouse.io/v1/boards/<token>` and `api.lever.co/v0/postings/<site>?mode=json&limit=1`. A 404 means no board; any other failure is retried at a later run and never counts as "no board". Every identifier tried is remembered in `company_board_checks` for 30 days.
3. A board that exists and has open jobs joins `companies` and becomes a source (Special-Jobs screen on), collected on the usual schedule.
4. **Re-checks:** registered companies are checked again weekly; a board that is gone is switched off (sources disabled), never deleted.

Admins can add or remove companies in Admin → Job collection → Companies. A new company's board is checked through the same public API right away.
