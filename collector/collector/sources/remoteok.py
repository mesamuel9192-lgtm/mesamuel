"""Remote OK public API (https://remoteok.com/api), no key.

GET https://remoteok.com/api returns one JSON array: the first element is Remote OK's legal notice, the rest are the
current listings (no pagination). Its terms: link back to the Remote OK job page with a followed link and name
Remote OK as the source (the job page does both: the listing's original URL is the Remote OK page), and don't use
the Remote OK logo. Every Remote OK listing is remote, so with this site's onsite-only rule most are skipped.
The feed shows recent listings only, so a listing missing from it is NOT treated as closed (complete=False); it
expires after collection_settings.stale_days without being seen, or when its page check says it closed.
"""
from __future__ import annotations

from ..models import FetchResult, RawJob
from .common import SourceError, parse_time

API = "https://remoteok.com/api"


def rows(data) -> list[RawJob]:
    if not isinstance(data, list):
        raise SourceError("Remote OK returned an unexpected response (not a list).")
    out = []
    for x in data:
        if not isinstance(x, dict) or "legal" in x or not x.get("id"):
            continue                          # the first element is the terms notice
        page = x.get("url") or ""
        if not page.startswith("https://"):
            continue
        lo, hi = x.get("salary_min") or None, x.get("salary_max") or None   # 0 means "not given"
        out.append(RawJob(
            external_id=str(x["id"]),
            title=(x.get("position") or "").strip(),
            company=(x.get("company") or "").strip() or "Employer not named",
            job_url=page,                     # the Remote OK page: the followed link back their terms ask for
            apply_url=x.get("apply_url") if str(x.get("apply_url") or "").startswith("https://") else page,
            description_html=x.get("description"),
            location_text=x.get("location"),
            remote=True,
            posted_at=parse_time(x.get("date") or x.get("epoch")),
            salary_min=lo, salary_max=hi, salary_period="year" if (lo or hi) else None,
            extra={"tags": x.get("tags") or [], "attribution": "Remote OK"},
        ))
    return out


def fetch(source: dict, client) -> FetchResult:
    return FetchResult(jobs=rows(client.get_json(API)), complete=False, requests=1)
