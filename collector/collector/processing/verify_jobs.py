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

import re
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
    return Check("open", "application page is up")


def backoff_hours(interval_hours: int, failures: int) -> float:
    """After repeated failures wait longer: the interval doubled per failure, at most a week."""
    if failures <= 0:
        return float(interval_hours)
    return float(min(interval_hours * (2 ** failures), 168))
