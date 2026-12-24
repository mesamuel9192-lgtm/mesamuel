"""Licensed job-search APIs. Each needs its own key (from the environment, never stored in the database).

jooble: Jooble REST API (https://jooble.org/api/about), key issued to this site. 100 requests a day per key, so every
request is counted in collection_api_usage and the run stops at the daily budget. Search results are a sample, not a
company's full list, so a listing missing from one search is NOT treated as closed (complete=False); it expires when
it hasn't been seen for collection_settings.stale_days instead.
"""
from __future__ import annotations

import re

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


def fetch(source: dict, client, *, ctx) -> FetchResult:
    name = source["identifier"]
    if name != "jooble":
        raise SourceError(f"No client for the API '{name}'.")
    key = ctx.settings.jooble_api_key
    if not key:
        raise SourceError("JOOBLE_API_KEY is not set for the collector.")
    cfg = source.get("config") or {}
    zips = cfg.get("zips") or []
    keywords = cfg.get("keywords") or ["dishwasher"]
    if not zips:
        raise SourceError("The Jooble source has no ZIP codes to search around.")
    places = ctx.repo.zip_places(zips)
    jobs, requests, notes = {}, 0, []
    for z in zips:
        place = places.get(z)
        if not place:
            notes.append(f"unknown ZIP {z}")
            continue
        for kw in keywords:
            if ctx.out_of_time():
                notes.append("stopped: time budget")
                return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
            if not ctx.repo.spend_api("jooble", ctx.settings.jooble_daily_budget):
                notes.append("stopped: daily Jooble budget used")
                return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
            data = client.post_json(JOOBLE.format(key=key), {
                "keywords": kw, "location": f"{place['city']}, {place['state']}", "radius": "80", "page": "1", "ResultOnPage": "100",
            }, redact=key)
            requests += 1
            for row in jooble_rows(data):
                jobs.setdefault(row.external_id, row)
    return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
