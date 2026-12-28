"""Greenhouse Job Board API (public, documented for this use: https://developers.greenhouse.io/job-board.html).

GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs?content=true returns every open job on the board.
"""
from __future__ import annotations

import html
import urllib.parse

from ..http import MAX_BODY_LARGE
from ..models import FetchResult, RawJob
from .common import parse_time, company_of

API = "https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true"


def fetch(source: dict, client) -> FetchResult:
    token = source["identifier"]
    data = client.get_json(API.format(token=urllib.parse.quote(token, safe="")), max_body=MAX_BODY_LARGE)
    jobs = []
    for j in data.get("jobs", []):
        url = j.get("absolute_url")
        if not url:
            continue
        jobs.append(RawJob(
            external_id=str(j["id"]),
            title=j.get("title", ""),
            company=company_of(source),
            job_url=url,
            apply_url=url,                                  # the Greenhouse posting page holds the application form
            # Greenhouse returns the description as escaped HTML.
            description_html=html.unescape(j.get("content") or ""),
            location_text=(j.get("location") or {}).get("name"),
            posted_at=parse_time(j.get("first_published") or j.get("updated_at")),
            extra={"updated_at": j.get("updated_at"), "metadata": j.get("metadata")},
        ))
    return FetchResult(jobs=jobs, complete=True, requests=1)
