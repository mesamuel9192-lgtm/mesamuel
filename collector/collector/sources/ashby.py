"""Ashby public job board API (documented: https://developers.ashbyhq.com/docs/public-job-posting-api).

GET https://api.ashbyhq.com/posting-api/job-board/{job_board_name}?includeCompensation=true lists the open jobs.
"""
from __future__ import annotations

import urllib.parse

from ..models import FetchResult, RawJob
from .common import parse_time, company_of

API = "https://api.ashbyhq.com/posting-api/job-board/{name}?includeCompensation=true"
INTERVAL = {"1 HOUR": "hour", "1 DAY": "day", "1 WEEK": "week", "1 MONTH": "month", "1 YEAR": "year"}


def _salary(job: dict):
    comp = job.get("compensation") or {}
    for c in comp.get("summaryComponents") or []:
        if c.get("compensationType") == "Salary" and c.get("currencyCode") in (None, "USD"):
            return c.get("minValue"), c.get("maxValue"), INTERVAL.get(c.get("interval") or "")
    return None, None, None


def fetch(source: dict, client) -> FetchResult:
    data = client.get_json(API.format(name=urllib.parse.quote(source["identifier"], safe="")))
    jobs = []
    for j in data.get("jobs", []):
        if j.get("isListed") is False or not j.get("jobUrl"):
            continue
        addr = ((j.get("address") or {}).get("postalAddress") or {})
        lo, hi, period = _salary(j)
        jobs.append(RawJob(
            external_id=str(j["id"]),
            title=j.get("title", ""),
            company=company_of(source),
            job_url=j["jobUrl"],
            apply_url=j.get("applyUrl") or j["jobUrl"],
            description_html=j.get("descriptionHtml"),
            description_text=j.get("descriptionPlain"),
            location_text=j.get("location"),
            city=addr.get("addressLocality"), state=addr.get("addressRegion"),
            postal_code=addr.get("postalCode"), country=addr.get("addressCountry"),
            remote=bool(j.get("isRemote")) and (j.get("workplaceType") == "Remote"),
            posted_at=parse_time(j.get("publishedAt")),
            employment_type=j.get("employmentType"),
            salary_min=lo, salary_max=hi, salary_period=period,
            salary_text=(j.get("compensation") or {}).get("compensationTierSummary"),
        ))
    return FetchResult(jobs=jobs, complete=True, requests=1)
