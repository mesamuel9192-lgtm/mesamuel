"""Free job feeds whose publishers allow republishing, no key.

onjob: OnJob.io jobs feed (https://onjob.io/for-job-boards/). Its licence: listings are free to crawl, ingest and
republish, on one condition: each listing links to its url on onjob.io and candidates apply there (OnJob.io passes
applications to the recruiter); never take applications on this site. So the job page AND the apply link are the
OnJob.io url. The feed is paginated (follow "next", or the pages[] list) and closed roles drop out of it, so when
every page was read the list is complete. Re-crawl daily.

yubhub: YubHub feeds (https://yubhub.co/api/). Data published under CC BY 4.0, commercial reuse included, credited
as "Data by YubHub (https://yubhub.co)" wherever it appears (the source's config "credit"/"url" puts that on every
card and job page). The apply link is the employer's own page. Each feed (config "feeds", e.g. "country/us",
"category/retail") holds the 100 most recently added jobs and is cached for an hour, so a job missing from it is NOT
closed (complete=False): it expires after collection_settings.stale_days or when its page check says it closed.
"""
from __future__ import annotations

import re
import urllib.parse

from ..models import FetchResult, RawJob
from .common import SourceError, parse_time

ONJOB = "https://onjob.io/feeds/jobs.json"
ONJOB_MAX_PAGES = 40                     # each page is up to 25 MiB; today the whole feed is one page
YUBHUB = "https://feeds.yubhub.co/facet/{path}.json"
FEED_PATH = re.compile(r"^[a-z]+/[a-z0-9-]+$")
UNITS = {"HOUR": "hour", "DAY": "day", "WEEK": "week", "MONTH": "month", "YEAR": "year"}


def _salary(base) -> dict:
    """schema.org baseSalary (MonetaryAmount) -> salary fields; empty when not given or not in US dollars."""
    if not isinstance(base, dict) or (base.get("currency") or "USD").upper() != "USD":
        return {}
    v = base.get("value") if isinstance(base.get("value"), dict) else {}
    unit = UNITS.get(str(v.get("unitText") or "").upper())

    def num(x):
        try:
            n = float(x)
            return n if n > 0 else None
        except (TypeError, ValueError):
            return None
    lo, hi = num(v.get("minValue")), num(v.get("maxValue"))
    if lo is None and hi is None:
        lo = hi = num(v.get("value"))
    return {"salary_min": lo, "salary_max": hi, "salary_period": unit} if unit and (lo or hi) else {}


def onjob_rows(data: dict) -> list[RawJob]:
    out = []
    for x in data.get("jobs") or []:
        url = x.get("url") or ""
        if x.get("countryCode") != "US" or not x.get("id") or not url.startswith("https://onjob.io/"):
            continue                       # US jobs only; the listing must be its onjob.io page (licence condition)
        ld = x.get("jsonLd") if isinstance(x.get("jsonLd"), dict) else {}
        out.append(RawJob(
            external_id=str(x["id"]),
            title=(x.get("title") or "").strip(),
            company=(x.get("company") or "").strip() or "Employer not named",
            job_url=url,
            apply_url=url,                 # applications are accepted only on onjob.io
            description_html=x.get("descriptionHtml"),
            location_text=x.get("location"),
            city=x.get("city"), state=x.get("state"), country="US",
            remote=bool(x.get("remote")),
            posted_at=parse_time(x.get("datePosted")),
            expires_at=parse_time(ld.get("validThrough")),
            employment_type=x.get("employmentType"),
            salary_text=x.get("salary"),
            **_salary(ld.get("baseSalary")),
            extra={"category": x.get("category"), "attribution": "OnJob.io"},
        ))
    return out


def fetch_onjob(source: dict, client, *, ctx) -> FetchResult:
    jobs, requests, notes, seen = {}, 0, [], set()
    url, complete = ONJOB, True
    while url:
        if ctx.out_of_time():
            notes.append("stopped: time budget")
            return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
        if len(seen) >= ONJOB_MAX_PAGES:
            notes.append(f"stopped after {ONJOB_MAX_PAGES} pages")
            complete = False
            break
        seen.add(url)
        data = client.get_json(url)
        requests += 1
        if not isinstance(data, dict) or not isinstance(data.get("jobs"), list):
            raise SourceError("OnJob.io returned an unexpected answer (no jobs list).")
        for row in onjob_rows(data):
            jobs.setdefault(row.external_id, row)
        nxt = data.get("next")
        url = urllib.parse.urljoin(url, nxt) if nxt else None
        if url and (not url.startswith("https://onjob.io/") or url in seen):
            raise SourceError(f"OnJob.io's next page is not a feed page: {url}")
    return FetchResult(jobs=list(jobs.values()), complete=complete, requests=requests, notes=notes)


def yubhub_rows(data: dict) -> list[RawJob]:
    out = []
    for x in data.get("jobs") or []:
        locs = x.get("jobLocation")
        locs = locs if isinstance(locs, list) else [locs] if isinstance(locs, dict) else []
        addr = next((l.get("address") or {} for l in locs if ((l.get("address") or {}).get("addressCountry") or "").upper() in ("US", "USA")), None)
        ident = (x.get("identifier") or {}).get("value") if isinstance(x.get("identifier"), dict) else None
        apply = x.get("x-apply-url") or x.get("url") or ""
        if addr is None or not ident or not apply.startswith("https://"):
            continue                       # US jobs with an https apply page only
        remote = x.get("jobLocationType") == "TELECOMMUTE" or x.get("x-work-arrangement") == "remote"
        out.append(RawJob(
            external_id=str(ident),
            title=(x.get("title") or "").strip(),
            company=((x.get("hiringOrganization") or {}).get("name") or "").strip() or "Employer not named",
            job_url=x.get("url") if str(x.get("url") or "").startswith("https://") else apply,
            apply_url=apply,
            description_html=x.get("description"),
            city=addr.get("addressLocality"), state=addr.get("addressRegion"), postal_code=addr.get("postalCode"), country="US",
            remote=remote,
            posted_at=parse_time(x.get("datePosted")),
            expires_at=parse_time(x.get("validThrough")),
            employment_type=x.get("employmentType") or x.get("x-job-type"),
            salary_text=x.get("x-salary-range"),
            **_salary(x.get("baseSalary")),
            extra={"category": x.get("occupationalCategory"), "workArrangement": x.get("x-work-arrangement"),
                   "attribution": "Data by YubHub (https://yubhub.co)"},
        ))
    return out


def fetch_yubhub(source: dict, client, *, ctx) -> FetchResult:
    feeds = (source.get("config") or {}).get("feeds") or ["country/us"]
    jobs, requests, notes = {}, 0, []
    for path in feeds:
        if not FEED_PATH.match(str(path)):
            notes.append(f"skipped feed '{path}' (expected type/slug, e.g. category/retail)")
            continue
        if ctx.out_of_time():
            notes.append("stopped: time budget")
            break
        try:
            data = client.get_json(YUBHUB.format(path=path))
        except Exception as e:  # noqa: BLE001 - one missing feed must not stop the others
            notes.append(f"feed {path}: {e}")
            continue
        finally:
            requests += 1
        for row in yubhub_rows(data if isinstance(data, dict) else {}):
            jobs.setdefault(row.external_id, row)
    if requests and not jobs and len(notes) == requests:
        raise SourceError("No YubHub feed could be read: " + "; ".join(notes[:3]))
    return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
