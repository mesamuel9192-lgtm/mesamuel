"""Workable public jobs feed (documented by Workable: https://help.workable.com/hc/en-us/articles/115012771647).

GET https://www.workable.com/api/accounts/{subdomain}?details=true lists a company's published jobs with no token
(Workable answers from apply.workable.com with the same data). Only jobs with a location in the United States are
kept, once each (the feed repeats a job for every location). Each listing links back to the employer's own posting and application page on Workable.
"""
from __future__ import annotations

import urllib.parse

from ..http import MAX_BODY_LARGE
from ..models import FetchResult, RawJob
from .common import company_of, parse_time

API = "https://www.workable.com/api/accounts/{name}?details=true"


def _us_location(j: dict) -> dict | None:
    """The job's first visible US location, or None when it has none."""
    for loc in j.get("locations") or []:
        if not loc.get("hidden") and (loc.get("countryCode") or "").upper() == "US":
            return loc
    if (j.get("country") or "").strip().lower() in ("united states", "united states of america", "us", "usa"):
        return {"city": j.get("city"), "region": j.get("state"), "countryCode": "US"}
    return None


def fetch(source: dict, client) -> FetchResult:
    data = client.get_json(API.format(name=urllib.parse.quote(source["identifier"], safe="")), max_body=MAX_BODY_LARGE)
    jobs, seen = [], set()
    # Workable lists a job once per location (same shortcode and page): one listing per job, at its first US location.
    for j in data.get("jobs") or []:
        url = j.get("url") or j.get("shortlink")
        loc = _us_location(j)
        if not url or not j.get("shortcode") or loc is None or j["shortcode"] in seen:
            continue
        seen.add(j["shortcode"])
        city, state = loc.get("city") or None, loc.get("region") or None
        jobs.append(RawJob(
            external_id=str(j["shortcode"]),
            title=j.get("title") or "",
            company=company_of(source),
            job_url=url,
            apply_url=j.get("application_url") or url,
            description_html=j.get("description"),
            location_text=", ".join(x for x in (city, state) if x) or None,
            city=city, state=state, country="US",
            remote=bool(j.get("telecommuting")),
            posted_at=parse_time(j.get("published_on") or j.get("created_at")),
            employment_type=j.get("employment_type"),
        ))
    return FetchResult(jobs=jobs, complete=True, requests=1)
