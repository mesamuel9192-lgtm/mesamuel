"""Helpers shared by the source modules."""
from __future__ import annotations

from datetime import datetime, timezone
from email.utils import parsedate_to_datetime


class SourceError(Exception):
    """The source can't be collected right now (missing key, bad configuration, budget used up...)."""


def company_of(source: dict) -> str:
    return ((source.get("config") or {}).get("company") or source["name"]).strip()


def parse_time(value) -> datetime | None:
    """ISO 8601 strings, RFC 822 dates (RSS) or epoch milliseconds; always timezone-aware (UTC if none given)."""
    if value in (None, ""):
        return None
    try:
        if isinstance(value, (int, float)):
            return datetime.fromtimestamp(value / 1000 if value > 10_000_000_000 else value, tz=timezone.utc)
        s = str(value).strip()
        try:
            d = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            d = parsedate_to_datetime(s)
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError, OverflowError):
        return None
