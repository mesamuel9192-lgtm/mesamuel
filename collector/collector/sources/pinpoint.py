"""Pinpoint public postings feed (documented: https://developers.pinpointhq.com/docs/jobs-json-endpoint).

GET https://{company}.pinpointhq.com/postings.json lists a company's open postings with no key. The feed gives a city
and a state or province but no country, so a posting is kept only when its state or province is a US state.
Each listing links back to the employer's own Pinpoint posting, where people apply.
"""
from __future__ import annotations

import re
import urllib.parse

from ..models import FetchResult, RawJob
from ..processing.normalize import CODES, STATES
from .common import company_of, parse_time

API = "https://{name}.pinpointhq.com/postings.json"
FREQ = {"hour": "hour", "hourly": "hour", "day": "day", "daily": "day", "week": "week", "weekly": "week",
        "month": "month", "monthly": "month", "year": "year", "yearly": "year", "annually": "year", "annual": "year"}


def _state(loc: dict) -> str | None:
    p = (loc.get("province") or "").strip()
    if p.lower() in STATES:
        return STATES[p.lower()]
    if p.upper() in CODES:
        return p.upper()
    m = re.search(r",\s*([A-Z]{2})$", (loc.get("name") or "").strip())
    return m.group(1) if m and m.group(1) in CODES else None


def fetch(source: dict, client) -> FetchResult:
    name = source["identifier"].strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", name):
        raise ValueError("Pinpoint identifier must be the company's pinpointhq.com subdomain")
    data = client.get_json(API.format(name=urllib.parse.quote(name, safe="")))
    jobs = []
    for j in (data.get("data") if isinstance(data, dict) else data) or []:
        loc = j.get("location") or {}
        state = _state(loc)
        if not j.get("url") or not j.get("id") or not state:
            continue
        visible = j.get("compensation_visible") and (j.get("compensation_currency") or "USD").upper() == "USD"
        text = "".join(f"<h3>{h}</h3>{b}" if h else b for h, b in (
            (None, j.get("description") or ""),
            (j.get("key_responsibilities_header"), j.get("key_responsibilities") or ""),
            (j.get("skills_knowledge_expertise_header"), j.get("skills_knowledge_expertise") or ""),
            (j.get("benefits_header"), j.get("benefits") or ""),
        ) if b)
        jobs.append(RawJob(
            external_id=str(j["id"]),
            title=j.get("title") or "",
            company=company_of(source),
            job_url=j["url"],
            apply_url=j["url"],
            description_html=text or None,
            location_text=loc.get("name"),
            city=loc.get("city") or None, state=state, postal_code=loc.get("postal_code") or None, country="US",
            remote=(j.get("workplace_type") == "remote"),
            expires_at=parse_time(j.get("deadline_at")),
            employment_type=j.get("employment_type_text") or j.get("employment_type"),
            salary_min=j.get("compensation_minimum") if visible else None,
            salary_max=j.get("compensation_maximum") if visible else None,
            salary_period=FREQ.get((j.get("compensation_frequency") or "").lower()) if visible else None,
        ))
    return FetchResult(jobs=jobs, complete=True, requests=1)
