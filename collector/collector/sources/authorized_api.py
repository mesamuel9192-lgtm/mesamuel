"""Licensed job-search APIs. Each needs its own key (from the environment, never stored in the database).

jooble: Jooble REST API (https://jooble.org/api/about), key issued to this site. 100 requests a day per key, so every
request is counted in collection_api_usage and the run stops at the daily budget. Search results are a sample, not a
company's full list, so a listing missing from one search is NOT treated as closed (complete=False); it expires when
it hasn't been seen for collection_settings.stale_days instead.

usajobs: the USAJOBS Search API (https://developer.usajobs.gov), the US federal government's official job board.
Public data; the key (USAJOBS_API_KEY) is free. A keyword search returns every open announcement that matches, so
when every page of every keyword was read the result is complete (announcements missing from it have closed), and
each announcement carries its own closing date. Only announcements open to the public are collected.

apify: company career-site jobs through the Apify "ATS Jobs Scraper" Actor (sources/apify.py), key APIFY_API_TOKEN.
"""
from __future__ import annotations

from datetime import date

import re
import urllib.parse

from ..http import MAX_BODY_LARGE
from ..models import FetchResult, RawJob
from .common import parse_time, SourceError

JOOBLE = "https://jooble.org/api/{key}"
JOOBLE_ID = re.compile(r"/(?:jdp|away)/(-?\d+)")


def jooble_rows(data: dict) -> list[RawJob]:
    out = []
    for x in data.get("jobs") or []:
        link = x.get("link") or ""
        m = JOOBLE_ID.search(link)
        # The numeric id loses precision in JSON; the one in the link is exact.
        ext = m.group(1) if m else str(x.get("id") or "")
        if not ext or not link.startswith("https://"):
            continue
        out.append(RawJob(
            external_id=ext,
            title=x.get("title") or "",
            company=(x.get("company") or "").strip() or "Employer not named",
            job_url=link,
            apply_url=link,
            description_html=x.get("snippet"),
            location_text=x.get("location"),
            posted_at=parse_time(x.get("updated")),
            employment_type=x.get("type"),
            salary_text=x.get("salary"),
            extra={"source_site": x.get("source")},
        ))
    return out


USAJOBS = "https://data.usajobs.gov/api/search"
USAJOBS_PAGE = 250                      # the API allows 500; a page of a whole state, with its descriptions, can pass 8 MB
USAJOBS_MAX_PAGES = 12                  # per keyword, so one broad keyword cannot take the whole run
USAJOBS_SCHEDULE = {"1": "Full-time", "2": "Part-time", "3": "Shift work", "4": "Intermittent", "5": "Job sharing", "6": "Multiple schedules"}
USAJOBS_PAY = {"PA": "year", "PH": "hour", "PD": "day", "PW": "week", "BW": "week", "PM": "month",
               "PER YEAR": "year", "PER HOUR": "hour", "PER DAY": "day", "PER WEEK": "week", "BI-WEEKLY": "week", "PER MONTH": "month"}


def _num(v):
    try:
        n = float(str(v).replace(",", ""))
        return n if n > 0 else None
    except (TypeError, ValueError):
        return None


def usajobs_rows(data: dict) -> list[RawJob]:
    out = []
    for item in (data.get("SearchResult") or {}).get("SearchResultItems") or []:
        d = item.get("MatchedObjectDescriptor") or {}
        ext = str(d.get("PositionID") or item.get("MatchedObjectId") or "").strip()
        url = (d.get("PositionURI") or "").replace(":443/", "/")
        if not ext or not url.startswith("https://"):
            continue
        apply = next((u for u in d.get("ApplyURI") or [] if str(u).startswith("https://")), url).replace(":443/", "/")
        details = (d.get("UserArea") or {}).get("Details") or {}
        locs = [l for l in d.get("PositionLocation") or [] if l.get("CountryCode") in ("United States", "US", "USA")]
        loc = locs[0] if locs else (d.get("PositionLocation") or [{}])[0]
        city = (loc.get("CityName") or "").split(",")[0].strip() or None
        pay = (d.get("PositionRemuneration") or [{}])[0]
        period = USAJOBS_PAY.get(str(pay.get("RateIntervalCode") or "").upper()) or USAJOBS_PAY.get(str(pay.get("Description") or "").upper())
        sched = (d.get("PositionSchedule") or [{}])[0]
        duties = details.get("MajorDuties") or []
        parts = [details.get("JobSummary") or "", "Duties:\n" + "\n".join(f"- {x}" for x in duties) if duties else "",
                 "Qualifications:\n" + (d.get("QualificationSummary") or "") if d.get("QualificationSummary") else ""]
        if len(locs) > 1:
            parts.append(f"This announcement has {len(locs)} locations: " + "; ".join(l.get("LocationName") or "" for l in locs[:12]) + ("; ..." if len(locs) > 12 else ""))
        dept, org = (d.get("DepartmentName") or "").strip(), (d.get("OrganizationName") or "").strip()
        out.append(RawJob(
            external_id=ext,
            title=d.get("PositionTitle") or "",
            company=org or dept or "US federal government",
            job_url=url,
            apply_url=apply,
            description_text="\n\n".join(p.strip() for p in parts if p and p.strip()),
            location_text=loc.get("LocationName"),
            city=city,
            state=loc.get("CountrySubDivisionCode"),
            country="United States" if locs else (loc.get("CountryCode") or None),
            remote=bool(details.get("RemoteIndicator")) or None,
            posted_at=parse_time(d.get("PublicationStartDate")),
            expires_at=parse_time(d.get("ApplicationCloseDate")),
            employment_type=(sched.get("Name") or "").strip() or USAJOBS_SCHEDULE.get(str(sched.get("Code") or "")),
            salary_min=_num(pay.get("MinimumRange")),
            salary_max=_num(pay.get("MaximumRange")),
            salary_period=period,
            extra={"department": dept, "job_series": [c.get("Code") for c in d.get("JobCategory") or []],
                   "lat": loc.get("Latitude"), "lng": loc.get("Longitude")},
        ))
    return out


def fetch_usajobs(source: dict, client, *, ctx) -> FetchResult:
    key = ctx.settings.usajobs_api_key
    if not key:
        raise SourceError("USAJOBS_API_KEY is not set for the collector.")
    cfg = source.get("config") or {}
    # Search by keywords (anywhere, or in one place), or every public announcement in each of a list of places
    # (a region source such as "usajobs:mountain-west" with "locations": ["Idaho", "Montana", ...]).
    locations = cfg.get("locations") or [cfg.get("location")]
    keywords = cfg.get("keywords") or ([""] if cfg.get("locations") else [])
    if not keywords:
        raise SourceError("The USAJOBS source has no search keywords.")
    headers = {"Host": "data.usajobs.gov", "Authorization-Key": key}
    if ctx.settings.usajobs_email:
        headers["User-Agent"] = ctx.settings.usajobs_email
    jobs, requests, notes, complete = {}, 0, [], True
    for loc, kw in [(l, k) for l in locations for k in keywords]:
        page = 1
        while True:
            if ctx.out_of_time():
                notes.append("stopped: time budget")
                return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
            q = {"WhoMayApply": "public", "ResultsPerPage": USAJOBS_PAGE, "Page": page}
            if kw:
                q["Keyword"] = kw
            if loc:
                q["LocationName"] = loc
            data = client.get_json(USAJOBS + "?" + urllib.parse.urlencode(q), headers=headers, max_body=MAX_BODY_LARGE)
            requests += 1
            for row in usajobs_rows(data):
                jobs.setdefault(row.external_id, row)
            pages = int(((data.get("SearchResult") or {}).get("UserArea") or {}).get("NumberOfPages") or 1)
            if page >= pages:
                break
            if page >= USAJOBS_MAX_PAGES:
                notes.append(f"'{kw or loc}': read {page} of {pages} pages")
                complete = False
                break
            page += 1
    return FetchResult(jobs=list(jobs.values()), complete=complete, requests=requests, notes=notes)


APIS = ("jooble", "usajobs", "onjob", "yubhub", "bandana", "apify")


def fetch(source: dict, client, *, ctx) -> FetchResult:
    # "jooble:mountain-west" is a second Jooble source (other places); it uses the same key and daily budget.
    name = source["identifier"].split(":")[0]
    if name == "usajobs":
        return fetch_usajobs(source, client, ctx=ctx)
    if name == "apify":
        from . import apify   # company career-site jobs through the Apify ATS Jobs Scraper Actor
        return apify.fetch(source, client, ctx=ctx)
    if name == "bandana":
        from . import bandana   # Bandana jobs through agent-data, with Bandana's approval
        return bandana.fetch(source, client, ctx=ctx)
    if name in ("onjob", "yubhub"):
        from . import open_feeds   # free feeds whose publishers allow republishing (no key)
        return (open_feeds.fetch_onjob if name == "onjob" else open_feeds.fetch_yubhub)(source, client, ctx=ctx)
    if name != "jooble":
        raise SourceError(f"No client for the API '{name}'.")
    key = ctx.settings.jooble_api_key
    if not key:
        raise SourceError("JOOBLE_API_KEY is not set for the collector.")
    cfg = source.get("config") or {}
    zips = cfg.get("zips") or []
    # "allJobs": every job near each place, one request per place (no keyword).
    keywords = [""] if cfg.get("allJobs") else (cfg.get("keywords") or ["dishwasher"])
    if not zips:
        raise SourceError("The Jooble source has no ZIP codes to search around.")
    places = ctx.repo.zip_places(zips)
    jobs, requests, notes = {}, 0, []
    # Jooble allows a fixed number of requests a day for the key. A second Jooble source ("jooble:mountain-west") has
    # its own share ("dailyRequests"), taken from the main source's, so the total never goes over the budget and the
    # main source (which always uses its whole share) cannot leave the second one with nothing.
    if ":" in source["identifier"]:
        counter, budget = source["identifier"], min(int(cfg.get("dailyRequests") or 20), ctx.settings.jooble_daily_budget // 2)
    else:
        counter, budget = "jooble", max(0, ctx.settings.jooble_daily_budget - ctx.repo.reserved_api("jooble"))
    for z in zips:
        if z not in places:
            notes.append(f"unknown ZIP {z}")
    # Every (ZIP, keyword) search is one request and the daily budget is small, so each day starts where the last
    # day's budget ran out: over a few days every city is searched for every keyword, instead of the first cities only.
    pairs = [(z, kw) for z in zips if z in places for kw in keywords]
    day = getattr(ctx, "day", None)
    day = date.today().toordinal() if day is None else day
    start = (day * max(1, budget)) % len(pairs) if pairs else 0
    for z, kw in pairs[start:] + pairs[:start]:
        place = places[z]
        if ctx.out_of_time():
            notes.append("stopped: time budget")
            return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
        if not ctx.repo.spend_api(counter, budget):
            notes.append("stopped: daily Jooble budget used")
            return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
        data = client.post_json(JOOBLE.format(key=key), {
            "keywords": kw, "location": f"{place['city']}, {place['state']}", "radius": "80", "page": "1", "ResultOnPage": "100",
        }, redact=key)
        requests += 1
        for row in jooble_rows(data):
            jobs.setdefault(row.external_id, row)
    return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
