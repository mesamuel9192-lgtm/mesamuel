"""Lever Postings API (public, documented: https://github.com/lever/postings-api).

GET https://api.lever.co/v0/postings/{site}?mode=json&skip=N&limit=100 lists a company's published postings.
"""
from __future__ import annotations

import urllib.parse

from ..models import FetchResult, RawJob
from .common import parse_time, company_of

API = "https://api.lever.co/v0/postings/{site}?mode=json&skip={skip}&limit={limit}"
PAGE = 100
MAX_PAGES = 30


def fetch(source: dict, client) -> FetchResult:
    site = urllib.parse.quote(source["identifier"], safe="")
    jobs, requests = [], 0
    for page in range(MAX_PAGES):
        rows = client.get_json(API.format(site=site, skip=page * PAGE, limit=PAGE))
        requests += 1
        if not isinstance(rows, list):
            break
        for p in rows:
            cats = p.get("categories") or {}
            sal = p.get("salaryRange") or {}
            parts = [p.get("descriptionPlain") or ""]
            for lst in p.get("lists") or []:
                parts.append(f"\n{lst.get('text', '')}\n{lst.get('content', '')}")
            parts.append(p.get("additionalPlain") or "")
            hosted = p.get("hostedUrl")
            if not hosted:
                continue
            jobs.append(RawJob(
                external_id=str(p["id"]),
                title=p.get("text", ""),
                company=company_of(source),
                job_url=hosted,
                apply_url=p.get("applyUrl") or hosted,
                description_html="\n".join(parts),
                location_text=cats.get("location"),
                remote=(p.get("workplaceType") == "remote") or None,
                posted_at=parse_time(p.get("createdAt")),
                employment_type=cats.get("commitment"),
                salary_min=sal.get("min"), salary_max=sal.get("max"),
                salary_period={"per-hour-wage": "hour", "per-year-salary": "year", "per-month-salary": "month", "per-week-salary": "week", "per-day-wage": "day"}.get(sal.get("interval") or ""),
                extra={"team": cats.get("team"), "currency": sal.get("currency")},
            ))
        if len(rows) < PAGE:
            break
    return FetchResult(jobs=jobs, complete=True, requests=requests)
