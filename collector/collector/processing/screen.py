"""Signs that a listing needs a person to look at it before it is shown. Signals only: an admin decides."""
from __future__ import annotations

import re
from urllib.parse import urlsplit

from ..models import NormalizedJob

SCAM = re.compile(r"wire transfer|western union|gift ?cards?|bitcoin|crypto(?:currency)?|send (?:us )?money|processing fee|"
                  r"pay (?:a|the) (?:fee|deposit)|telegram|whatsapp|check cashing|reshipp|mystery shopper|no interview|"
                  r"earn \$\d{3,}[^.]{0,20}(?:day|daily)|work from home and earn", re.I)
WARNING = re.compile(r"\bnever\b|\bnot\b|n.t\b|\bscam|\bfraud|\bbeware\b|\bphishing\b|\bimpersonat", re.I)


def official(url: str) -> bool:
    """Government job boards (USAJOBS and agency sites): .gov / .mil application pages."""
    host = urlsplit(url).netloc.lower().split(":")[0]
    return host.endswith(".gov") or host.endswith(".mil")


def reasons(job: NormalizedJob, *, source_kind: str) -> list[str]:
    out = []
    gov = official(job.application_url)
    if len(job.description) < 80:
        out.append("very short description")
    # Employers often warn applicants about scams ("we will never ask you to wire money"): those sentences don't count.
    sentences = re.split(r"(?<=[.!?])\s+|\n+", f"{job.title}\n{job.description}")
    if any(SCAM.search(s) and not WARNING.search(s) for s in sentences):
        out.append("wording often used in scams")
    hourly = job.pay_max if job.pay_unit == "hour" else (job.pay_max or 0) / 2080 if job.pay_max else None
    # Federal salaries are published by law; specialist pay above $150/hour (e.g. VA physicians) is real there.
    if hourly is not None and ((hourly > 150 and not gov) or hourly < 5):
        out.append("unusual pay")
    if job.pay_min and job.pay_max and job.pay_min > job.pay_max:
        out.append("pay range is reversed")
    if not job.application_url.startswith("https://"):
        out.append("application page is not secure (https)")
    host = urlsplit(job.application_url).netloc.lower()
    if re.search(r"(bit\.ly|tinyurl|t\.co|goo\.gl|forms\.gle|docs\.google)", host):
        out.append("application link goes to a link shortener or form service")
    # Federal announcement titles are often written in capitals ("COOK A04 (FLEX)"); that is not a warning sign there.
    if not gov and sum(c.isupper() for c in job.title) > 0.7 * max(1, sum(c.isalpha() for c in job.title)) and len(job.title) > 12:
        out.append("title in capitals")
    if "$$" in job.title or "!!!" in job.title:
        out.append("title looks like an advert")
    return out


def hold_for_review(job: NormalizedJob, *, moderation: str, source_requires_review: bool) -> bool:
    """moderation: none | suspicious | all (collection_settings)."""
    if source_requires_review or moderation == "all":
        return True
    return moderation == "suspicious" and bool(job.suspicious_reasons)
