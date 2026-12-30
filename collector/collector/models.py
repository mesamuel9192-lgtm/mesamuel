"""The shapes passed between sources, processing and the database."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime


@dataclass
class RawJob:
    """A listing as a source gave it, before normalization."""
    external_id: str
    title: str
    company: str
    job_url: str                         # the original job page
    apply_url: str | None = None         # the original application page (defaults to job_url)
    description_html: str | None = None
    description_text: str | None = None
    location_text: str | None = None     # e.g. "Boulder, CO" or "1601 Pearl St, Boulder, CO 80302"
    city: str | None = None
    state: str | None = None
    postal_code: str | None = None
    country: str | None = None
    remote: bool | None = None
    posted_at: datetime | None = None
    expires_at: datetime | None = None
    employment_type: str | None = None   # source wording: "FullTime", "Part-time", "Contract"...
    salary_min: float | None = None
    salary_max: float | None = None
    salary_period: str | None = None     # hour, day, week, month, year
    salary_text: str | None = None
    extra: dict = field(default_factory=dict)


@dataclass
class FetchResult:
    jobs: list[RawJob]
    complete: bool          # True: the source's full list of open jobs (missing ones have closed)
    requests: int = 0
    notes: list[str] = field(default_factory=list)
    retry_in_hours: float | None = None   # come back sooner than the source's interval (an Apify run still running)


@dataclass
class NormalizedJob:
    external_id: str
    title: str
    company: str
    description: str
    original_job_url: str
    application_url: str
    city: str | None
    state: str | None
    zip: str | None
    country: str
    remote: bool
    posted_at: datetime | None
    expires_at: datetime | None
    employment_type: str
    pay_min: float | None
    pay_max: float | None
    pay_unit: str
    experience_years: float
    experience_level: str | None
    category: str | None = None
    care_category: str = "other"
    skills: list[str] = field(default_factory=list)
    preferred_skills: list[str] = field(default_factory=list)
    certifications: list[str] = field(default_factory=list)
    suspicious_reasons: list[str] = field(default_factory=list)
    content_hash: str = ""
    salary_currency: str = "USD"
    # What the listing itself says (processing/requirements.py); None = it does not say.
    experience_required: str | None = None
    education_required: str | None = None
    entry_level: bool = False
    skilled_trade: bool = False
