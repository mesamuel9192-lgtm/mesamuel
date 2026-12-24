"""Public RSS 2.0 and Atom job feeds published for syndication. robots.txt is honoured for the feed address.

Each item becomes a listing: guid (or link) is its id, link the original page. A location comes from a <location>
element (any namespace), the source's config "location", or "(City, ST)" / "- City, ST" at the end of the title.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET

from ..http import FetchError
from ..models import FetchResult, RawJob
from .common import parse_time, company_of, SourceError

ATOM = "{http://www.w3.org/2005/Atom}"
TITLE_LOC = re.compile(r"(?:\(|\s[-–|]\s)([A-Za-z .'-]+,\s*[A-Z]{2})\)?\s*$")


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def _child_text(el, *names) -> str | None:
    for c in el:
        if _local(c.tag) in names and (c.text or "").strip():
            return c.text.strip()
    return None


def parse_feed(xml_text: str, source: dict) -> list[RawJob]:
    if "<!ENTITY" in xml_text[:5000]:
        raise SourceError("Feeds that declare XML entities are not read.")
    root = ET.fromstring(xml_text)
    cfg = source.get("config") or {}
    items = root.findall(".//item") or root.findall(f".//{ATOM}entry")
    jobs = []
    for it in items:
        link = _child_text(it, "link")
        if not link:
            al = it.find(f"{ATOM}link")
            link = al.get("href") if al is not None else None
        if not link or not link.startswith(("http://", "https://")):
            continue
        title = _child_text(it, "title") or ""
        loc = _child_text(it, "location", "joblocation", "city") or cfg.get("location")
        if not loc:
            m = TITLE_LOC.search(title)
            if m:
                loc = m.group(1)
                title = title[: m.start()].strip(" -–|(")
        jobs.append(RawJob(
            external_id=(_child_text(it, "guid", "id") or link)[:300],
            title=title,
            company=_child_text(it, "company", "hiringorganization", "author") or company_of(source),
            job_url=link,
            apply_url=link,
            description_html=_child_text(it, "description", "summary", "content", "encoded"),
            location_text=loc,
            posted_at=parse_time(_child_text(it, "pubdate", "published", "updated", "date")),
            employment_type=_child_text(it, "jobtype", "employmenttype"),
            salary_text=_child_text(it, "salary"),
        ))
    return jobs


def fetch(source: dict, client) -> FetchResult:
    url = source["identifier"]
    res = client.get(url, robots=True, headers={"Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml"})
    if res.status >= 400:
        raise FetchError(f"HTTP {res.status} from the feed", res.status)
    try:
        jobs = parse_feed(res.text(), source)
    except ET.ParseError as e:
        raise SourceError(f"The feed is not valid XML: {e}") from None
    # A feed that lists every open job can close the ones that disappear; config "complete": false turns that off.
    return FetchResult(jobs=jobs, complete=(source.get("config") or {}).get("complete", True) is not False, requests=1)
