"""Is an external listing still open?

A page that still loads is not proof: many sites keep closed postings online. A listing counts as open only while its
source still lists it:
  * Full-list sources (Greenhouse, Lever, Ashby, complete RSS feeds): a job missing from a successful fetch is closed.
  * Search APIs (Jooble): results are samples, so a job not seen for `stale_days` expires instead.
  * Any listing past its expiry date or older than `max_age_days` expires.
On top of that, the application page is checked (robots.txt permitting): 404/410, or wording such as "no longer
accepting applications", marks it unavailable. A failed check (timeout, 5xx) changes nothing and is tried again later.
"""
from __future__ import annotations

import html
import re
from urllib.parse import urljoin
from dataclasses import dataclass

from ..http import FetchError, NotAllowed

CLOSED_WORDS = re.compile(
    r"no longer (?:accepting applications|available|open|active|posted)|position has been filled|job (?:is )?(?:closed|expired)|"
    r"this (?:job|position|posting|listing) (?:has )?(?:expired|closed|been removed)|job not found|posting is closed|"
    r"we couldn.t find (?:that|this) job|page not found", re.I)


@dataclass
class Check:
    status: str          # open | closed | unknown
    note: str
    image: str | None = None   # the image the page publishes for link previews (og:image), if any


_META = re.compile(r"<meta\b[^>]*>", re.I)
_LINK = re.compile(r"<link\b[^>]*>", re.I)
_ATTR = re.compile(r"""([a-zA-Z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""")
_SKIP_IMAGE = re.compile(r"(pixel|spacer|blank|1x1|transparent)\.(gif|png)|\.svg(\?|$)", re.I)


def page_image(text: str, base_url: str) -> str | None:
    """The page's own preview image: og:image (or og:image:secure_url / twitter:image / link rel=image_src).
    Only https images; tracking pixels and SVGs are ignored."""
    head = text[:300_000]
    found = {}
    for tag in _META.findall(head):
        a = {m.group(1).lower(): html.unescape(m.group(2) or m.group(3) or m.group(4) or "") for m in _ATTR.finditer(tag)}
        key = (a.get("property") or a.get("name") or "").lower()
        if key in ("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src") and a.get("content"):
            found.setdefault(key, a["content"].strip())
    for tag in _LINK.findall(head):
        a = {m.group(1).lower(): html.unescape(m.group(2) or m.group(3) or m.group(4) or "") for m in _ATTR.finditer(tag)}
        if (a.get("rel") or "").lower() == "image_src" and a.get("href"):
            found.setdefault("image_src", a["href"].strip())
    for key in ("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src", "image_src"):
        url = found.get(key)
        if not url:
            continue
        url = urljoin(base_url, url)
        if url.startswith("https://") and len(url) <= 1000 and not _SKIP_IMAGE.search(url):
            return url
    return None


def check_page(client, url: str) -> Check:
    try:
        res = client.get(url, robots=True)
    except NotAllowed:
        return Check("unknown", "robots.txt does not allow checking the page")
    except FetchError as e:
        return Check("unknown", f"check failed: {e}")
    if res.status in (404, 410):
        return Check("closed", f"application page returns {res.status}")
    if res.status >= 400:
        return Check("unknown", f"application page returns {res.status}")
    if CLOSED_WORDS.search(res.text()[:200_000]):
        return Check("closed", "application page says the job is closed")
    return Check("open", "application page is up", page_image(res.text(), getattr(res, "url", None) or url))


def backoff_hours(interval_hours: int, failures: int) -> float:
    """After repeated failures wait longer: the interval doubled per failure, at most a week."""
    if failures <= 0:
        return float(interval_hours)
    return float(min(interval_hours * (2 ** failures), 168))
