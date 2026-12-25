"""Arbeitnow Job Board API (https://www.arbeitnow.com/api/job-board-api), no key.

GET https://www.arbeitnow.com/api/job-board-api?page=N returns {"data": [...], "links": {"next": ...}, "meta": {...}},
a page of listings at a time, newest first. Arbeitnow asks commercial users to agree a fee first, so the source is
seeded switched off. Most listings are in Germany; the collector keeps only onsite US jobs.
Pages are read up to config.maxPages (default 5); the result is complete only when the last page was reached.
"""
from __future__ import annotations

import re

from ..models import FetchResult, RawJob
from .common import SourceError, parse_time

API = "https://www.arbeitnow.com/api/job-board-api?page={page}"
TYPES = {"full time": "FullTime", "vollzeit": "FullTime", "part time": "PartTime", "teilzeit": "PartTime",
         "contract": "Contract", "freelance": "Contract", "internship": "Internship", "praktikum": "Internship",
         "befristeter arbeitsvertrag": "Temporary", "temporary": "Temporary"}


# Arbeitnow is a European board: "Darmstadt, DE" means Germany, not Delaware. A place counts as American only
# when the listing says so.
US_PLACE = re.compile(r"\b(?:USA|U\.S\.A?\.?|United States(?: of America)?)\b|,\s*US\s*$")


def rows(data) -> list[RawJob]:
    if not isinstance(data, dict) or not isinstance(data.get("data"), list):
        raise SourceError("Arbeitnow returned an unexpected response.")
    out = []
    for x in data["data"]:
        url = x.get("url") or ""
        if not x.get("slug") or not url.startswith("https://"):
            continue
        kinds = [TYPES[t.lower()] for t in x.get("job_types") or [] if isinstance(t, str) and t.lower() in TYPES]
        out.append(RawJob(
            external_id=str(x["slug"]),
            title=(x.get("title") or "").strip(),
            company=(x.get("company_name") or "").strip() or "Employer not named",
            job_url=url, apply_url=url,
            description_html=x.get("description"),
            location_text=x.get("location") if US_PLACE.search(x.get("location") or "") else None,
            country=None if US_PLACE.search(x.get("location") or "") else "ZZ",   # ZZ: outside the US (skipped)
            remote=bool(x.get("remote")),
            posted_at=parse_time(x.get("created_at")),
            employment_type=kinds[0] if kinds else None,
            extra={"tags": x.get("tags") or [], "attribution": "Arbeitnow", "location": x.get("location")},
        ))
    return out


def fetch(source: dict, client) -> FetchResult:
    max_pages = max(1, min(20, int((source.get("config") or {}).get("maxPages") or 5)))
    jobs, requests, complete = [], 0, False
    for page in range(1, max_pages + 1):
        data = client.get_json(API.format(page=page))
        requests += 1
        batch = rows(data)
        jobs.extend(batch)
        if not batch or not (data.get("links") or {}).get("next"):
            complete = True
            break
    notes = [] if complete else [f"Read the newest {max_pages} pages only (config maxPages)."]
    return FetchResult(jobs=jobs, complete=complete, requests=requests, notes=notes)
