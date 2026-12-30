"""Teamtailor career site RSS feed (documented: https://support.teamtailor.com/en/articles/11171756-rss-feed-how-to-guide).

GET https://{company}.teamtailor.com/jobs.rss lists a company's published jobs: title, description, publication date,
job page and locations (tt:locations). The feed gives 100 jobs at a time, so it is read in pages (offset, per_page).
Only jobs with a location in the United States are kept, and every listing links back to the employer's own job page.
"""
from __future__ import annotations

import re
import urllib.parse
import xml.etree.ElementTree as ET

from ..models import FetchResult, RawJob
from ..processing.normalize import CODES, STATES
from .common import SourceError, company_of, parse_time

FEED = "https://{name}.teamtailor.com/jobs.rss?per_page={per}&offset={offset}"
TT = "{https://teamtailor.com/locations}"
PER_PAGE = 100
MAX_PAGES = 10      # 1,000 jobs per company per run at most
US = {"united states", "united states of america", "usa", "us"}


def _text(el, tag):
    x = el.find(tag)
    return (x.text or "").strip() if x is not None and x.text else ""


def _us_location(item):
    for loc in item.iter(f"{TT}location"):
        if _text(loc, f"{TT}country").lower() in US:
            return loc
    return None


def parse_items(xml_text: str, source: dict) -> list[tuple[str, RawJob | None]]:
    """(guid, job or None when not in the US) for each item of one page."""
    if "<!ENTITY" in xml_text[:5000] or "<!DOCTYPE" in xml_text[:5000]:
        raise SourceError("The feed declares entities, which are not accepted")
    out = []
    for item in ET.fromstring(xml_text).iter("item"):
        guid, link = _text(item, "guid"), _text(item, "link")
        loc = _us_location(item)
        if not guid or not link or loc is None:
            out.append((guid, None))
            continue
        city = _text(loc, f"{TT}city") or None
        region = _text(loc, f"{TT}region") or _text(loc, f"{TT}state")
        state = STATES.get(region.lower()) or (region.upper() if region.upper() in CODES else None)
        if not state:
            m = re.search(r",\s*([A-Z]{2})\b", _text(loc, f"{TT}address"))
            state = m.group(1) if m and m.group(1) in CODES else None
        out.append((guid, RawJob(
            external_id=guid,
            title=_text(item, "title"),
            company=company_of(source),
            job_url=link,
            apply_url=link,
            description_html=_text(item, "description") or None,
            location_text=_text(loc, f"{TT}address") or ", ".join(x for x in (city, state) if x) or None,
            city=city, state=state, postal_code=_text(loc, f"{TT}zip") or None, country="US",
            remote=_text(item, "remoteStatus").lower() == "fully",
            posted_at=parse_time(_text(item, "pubDate")),
        )))
    return out


def fetch(source: dict, client) -> FetchResult:
    name = source["identifier"].strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,80}", name):
        raise ValueError("Teamtailor identifier must be the company's teamtailor.com subdomain")
    jobs, requests, complete, seen = [], 0, True, set()
    for page in range(MAX_PAGES):
        res = client.get(FEED.format(name=urllib.parse.quote(name, safe=""), per=PER_PAGE, offset=page * PER_PAGE),
                         robots=True, headers={"Accept": "application/rss+xml, application/xml, text/xml"})
        requests += 1
        if res.status >= 400:
            raise SourceError(f"HTTP {res.status} from {name}.teamtailor.com")
        items = parse_items(res.text(), source)
        new = [(g, j) for g, j in items if g and g not in seen]
        seen.update(g for g, _ in new)
        jobs.extend(j for _, j in new if j is not None)
        if len(items) < PER_PAGE or not new:
            break
    else:
        complete = False   # more pages than read this time: jobs not seen must not be treated as closed
    return FetchResult(jobs=jobs, complete=complete, requests=requests)
