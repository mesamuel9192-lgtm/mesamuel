"""Company career-site jobs through Apify: the "ATS Jobs Scraper" Actor by StoreSignal
(https://apify.com/storesignal/ats-jobs-scraper).

What it reads: the official public job-board APIs and feeds of 12 applicant tracking systems (Greenhouse, Lever,
Ashby, Workable, SmartRecruiters, Recruitee, Personio, Teamtailor, BambooHR, Breezy HR, Pinpoint, Rippling), the
feeds these systems publish so companies' jobs can appear on other job sites. No login, browser or proxy. Each
listing links to the employer's own posting and application page. The Actor's board directory is open data
(github.com/storesignalhq/ats-job-boards, CC BY 4.0).

Key: APIFY_API_TOKEN, from the environment (never stored in the database), sent as a Bearer header.

Cost: the Actor charges per job written to its dataset ($0.001 a job when this was written) and $0.30 per run that
scans more than 500 of its bundled boards. Every run is started with a spending limit (config "maxChargeUsd",
default $2) and a job limit (config "maxJobs"), so a run can never cost more than that. Apify stops the run at the
limit and keeps what it found.

How a run works (a full scan can take 30 to 40 minutes, longer than one collector run may wait):
  1. No Apify run waiting: start one with the source's input, then wait for it for up to config "waitMinutes"
     (default 10) within the collector's time budget.
  2. Finished: read its dataset, page by page, and import the jobs.
  3. Still running: remember the run (table apify_runs) and come back for it at the next collector run, after
     config "checkAgainMinutes" (default 30), instead of after the source's interval. Nothing is started twice.
Jobs from keyword searches are a sample, not every company's full list, so missing ones are NOT closed (complete=False)
unless config "complete" is true; they expire after collection_settings.stale_days without being seen.

Config (job_sources.config), each optional except that companies or searchAllBoards is needed:
  companies          board URLs or ats:slug pairs, e.g. "https://boards.greenhouse.io/acme", "lever:acme"
  searchAllBoards    also search every board in the Actor's directory (31,000+ companies)
  boardSystems       limit the directory to these systems, e.g. ["greenhouse", "lever", "ashby"]
  maxBoards          read only the first N directory boards (500 or fewer: no flat fee)
  keywords           job title keywords (any of them), e.g. ["caregiver", "cook"]
  excludeKeywords    drop jobs whose title has any of these
  locations          location keywords (any of them), e.g. ["CA", "Texas"]
  postedWithinDays   only jobs posted in the last N days (drops BambooHR, Pinpoint and Rippling jobs, which have no date)
  maxJobsPerCompany  at most this many jobs per company
  maxJobs            at most this many jobs per run (default 2000)
  maxChargeUsd       spending limit per run in US dollars (default 2)
  includeDescription job descriptions (default true)
  actor              another Actor with the same input and output (default storesignal~ats-jobs-scraper)
"""
from __future__ import annotations

import re
import time
import urllib.parse

from ..http import FetchError
from ..models import FetchResult, RawJob
from .common import parse_time, SourceError

API = "https://api.apify.com/v2"
ACTOR = "storesignal~ats-jobs-scraper"
ACTOR_ID = re.compile(r"^[A-Za-z0-9_.-]{1,60}[~/][A-Za-z0-9_.-]{1,80}$")
PAGE = 1000                      # dataset items per request
POLL_SECONDS = 60                # Apify holds a status request open until the run finishes, up to 60 s
SYSTEMS = ("greenhouse", "lever", "ashby", "workable", "smartrecruiters", "recruitee", "personio", "teamtailor",
           "bamboohr", "breezy", "pinpoint", "rippling")
RUNNING = ("READY", "RUNNING")
# A run that ended early (spending limit, time limit, aborted) still has the jobs it wrote: import them.
FINISHED = ("SUCCEEDED", "ABORTED", "TIMED-OUT", "TIMING-OUT", "ABORTING")
PERIODS = {"hour": "hour", "day": "day", "week": "week", "month": "month", "year": "year", "annual": "year", "annum": "year"}
US = {"us", "usa", "u.s.", "u.s.a.", "united states", "united states of america"}
STATE = re.compile(r",\s*([A-Z]{2})\b")


def build_input(cfg: dict) -> dict:
    """The Actor input from the source's config."""
    companies = [str(c).strip() for c in cfg.get("companies") or [] if str(c).strip()]
    every = bool(cfg.get("searchAllBoards"))
    if not companies and not every:
        raise SourceError("The Apify source needs companies (board URLs or ats:slug) or searchAllBoards.")
    data = {
        "companies": companies,
        "searchAllBoards": every,
        "includeDescription": cfg.get("includeDescription", True) is not False,
        "includeDescriptionHtml": False,
    }
    systems = [s for s in cfg.get("boardSystems") or [] if s in SYSTEMS]
    if systems:
        data["boardSystems"] = systems
    for key, name in (("keywords", "titleKeywords"), ("excludeKeywords", "excludeTitleKeywords"), ("locations", "locationKeywords")):
        words = [str(w).strip() for w in cfg.get(key) or [] if str(w).strip()]
        if words:
            data[name] = words
    for key in ("maxBoards", "postedWithinDays", "maxJobsPerCompany"):
        if cfg.get(key):
            data[key] = int(cfg[key])
    return data


def _place(row: dict) -> tuple[str | None, bool]:
    """The first listed place that reads as a US city and state (the job's own place), else the main location."""
    places = [p for p in [row.get("location"), *(row.get("locations") or [])] if isinstance(p, str) and p.strip()]
    for p in places:
        clean = re.sub(r"\([^)]*\)", "", p).strip(" ,-")
        if not re.search(r"\bremote\b", clean, re.I) and STATE.search(clean + " "):
            return clean, True
    return (re.sub(r"\([^)]*\)", "", places[0]).strip(" ,-") if places else None), False


def _remote(row: dict) -> bool | None:
    """workplaceType says it exactly (some systems flag hybrid jobs as remote); "remote" only when it is missing."""
    wt = (row.get("workplaceType") or "").lower()
    if wt:
        return wt == "remote"
    return row.get("remote")


def _period(interval) -> str | None:
    s = str(interval or "").lower()
    return next((v for k, v in PERIODS.items() if k in s), None)


def _num(v):
    try:
        n = float(v)
        return n if n > 0 else None
    except (TypeError, ValueError):
        return None


def rows_to_jobs(items: list) -> list[RawJob]:
    out: dict[str, RawJob] = {}
    for row in items:
        if not isinstance(row, dict):
            continue
        url, job_id = row.get("url") or "", str(row.get("jobId") or "").strip()
        if not job_id or not row.get("title") or not url.startswith("https://"):
            continue
        ats, slug = (row.get("ats") or "").strip().lower(), (row.get("company") or "").strip()
        country = (row.get("country") or "").strip()
        place, us_place = _place(row)
        if country and country.lower() not in US and not us_place:
            continue                       # outside the US (the site lists US jobs only)
        salary = row.get("salary") if isinstance(row.get("salary"), dict) else {}
        usd = (salary.get("currency") or "USD").upper() == "USD"
        apply = row.get("applyUrl") if str(row.get("applyUrl") or "").startswith("https://") else url
        ext = f"{ats}:{slug}:{job_id}"[:300]
        out.setdefault(ext, RawJob(
            external_id=ext,
            title=row["title"],
            company=(row.get("companyName") or "").strip() or slug.replace("-", " ").replace("_", " ").title() or "Employer not named",
            job_url=url,
            apply_url=apply,
            description_html=row.get("descriptionHtml") or None,
            description_text=row.get("descriptionText") or None,
            location_text=place,
            country="US" if (us_place or country.lower() in US) else country or None,
            remote=_remote(row),
            posted_at=parse_time(row.get("postedAt") or row.get("updatedAt")),
            employment_type=row.get("employmentType"),
            salary_min=_num(salary.get("min")) if usd else None,
            salary_max=_num(salary.get("max")) if usd else None,
            salary_period=_period(salary.get("interval")) if usd else None,
            salary_text=salary.get("text") if usd else None,
            extra={"ats": ats, "board": slug, "department": row.get("department"), "via": "apify"},
        ))
    return list(out.values())


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _actor(cfg: dict) -> str:
    actor = (cfg.get("actor") or ACTOR).strip().replace("/", "~")
    if not ACTOR_ID.match(actor):
        raise SourceError("config actor must look like user~actor-name.")
    return actor


def start_run(client, token: str, cfg: dict) -> dict:
    q = {
        "maxItems": int(cfg.get("maxJobs") or 2000),                     # pay-per-result limit
        "maxTotalChargeUsd": float(cfg.get("maxChargeUsd") or 2),       # pay-per-event spending limit
        "timeout": int(cfg.get("runTimeoutMinutes") or 90) * 60,
    }
    url = f"{API}/acts/{_actor(cfg)}/runs?{urllib.parse.urlencode(q)}"
    data = client.post_json(url, build_input(cfg), headers=_headers(token))
    run = data.get("data") or {}
    if not run.get("id"):
        raise FetchError("Apify did not return a run id.")
    return run


def run_status(client, token: str, run_id: str, wait: int = 0) -> dict:
    url = f"{API}/actor-runs/{urllib.parse.quote(run_id, safe='')}" + (f"?waitForFinish={wait}" if wait else "")
    return client.get_json(url, headers=_headers(token)).get("data") or {}


def dataset_items(client, token: str, dataset_id: str, *, ctx, limit: int) -> tuple[list, bool, int]:
    """All items (up to limit), whether every page was read, and the number of requests."""
    items, offset, requests = [], 0, 0
    while offset < limit:
        if ctx.out_of_time():
            return items, False, requests
        q = urllib.parse.urlencode({"clean": "true", "format": "json", "offset": offset, "limit": min(PAGE, limit - offset)})
        page = client.get_json(f"{API}/datasets/{urllib.parse.quote(dataset_id, safe='')}/items?{q}", headers=_headers(token))
        requests += 1
        if not isinstance(page, list) or not page:
            break
        items += page
        offset += len(page)
        if len(page) < PAGE:
            break
    return items, True, requests


def fetch(source: dict, client, *, ctx) -> FetchResult:
    token = getattr(ctx.settings, "apify_api_token", "")
    if not token:
        raise SourceError("APIFY_API_TOKEN is not set for the collector.")
    cfg = source.get("config") or {}
    requests, notes = 0, []
    pending = ctx.repo.apify_pending(source["id"])
    if pending:
        run = run_status(client, token, pending["run_id"])
        requests += 1
    else:
        run = start_run(client, token, cfg)
        requests += 1
        ctx.repo.apify_save(source["id"], run["id"], run.get("defaultDatasetId"))
        notes.append(f"Apify run {run['id']} started")
    # Wait for the run while this collector run has time, a minute per request.
    waited, wait_for = 0.0, float(cfg.get("waitMinutes") or 10) * 60
    started = time.monotonic()
    while run.get("status") in RUNNING and waited < wait_for and not ctx.out_of_time():
        run = run_status(client, token, run["id"], wait=POLL_SECONDS)
        requests += 1
        waited = time.monotonic() - started
    status = run.get("status")
    if status in RUNNING:
        notes.append(f"Apify run {run['id']} is still running; its jobs are imported at a later run")
        return FetchResult(jobs=[], complete=False, requests=requests, notes=notes,
                           retry_in_hours=float(cfg.get("checkAgainMinutes") or 30) / 60)
    ctx.repo.apify_clear(source["id"])
    if status not in FINISHED:
        raise FetchError(f"Apify run {run.get('id')} ended with status {status}: {run.get('statusMessage') or 'no message'}")
    dataset = run.get("defaultDatasetId") or (pending or {}).get("dataset_id")
    if not dataset:
        raise FetchError("The Apify run has no dataset.")
    items, all_read, n = dataset_items(client, token, dataset, ctx=ctx, limit=int(cfg.get("maxJobs") or 2000))
    requests += n
    jobs = rows_to_jobs(items)
    usage = run.get("usageTotalUsd")
    notes.append(f"Apify run {run['id']}: {status.lower()}, {len(items)} jobs returned, {len(jobs)} in the US"
                 + (f", cost ${float(usage):.2f}" if usage is not None else ""))
    if run.get("statusMessage") and status != "SUCCEEDED":
        notes.append(str(run["statusMessage"])[:300])
    complete = bool(cfg.get("complete")) and status == "SUCCEEDED" and all_read
    return FetchResult(jobs=jobs, complete=complete, requests=requests, notes=notes)
