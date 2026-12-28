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


# ---------- Special Jobs screen: US, onsite, non-IT, pay up to the cap ----------
IT_TITLE = re.compile(r"\b(software|developer|programmer|devops|sre|cloud|data (?:engineer|scientist|analyst)|machine learning|"
                      r"\bml\b|\bai\b|artificial intelligence|cyber ?security|information security|network engineer|systems? engineer|"
                      r"systems? administrator|sysadmin|full[ -]?stack|front[ -]?end|back[ -]?end|web developer|it support|it specialist|"
                      r"help ?desk|\bit\b(?= (?:technician|manager|analyst|administrator|director))|database|architect|qa engineer|"
                      r"product manager|scrum|salesforce|sap |erp |\.net|java|python|kubernetes|firmware|embedded)\b", re.I)


def looks_like_it(title: str) -> bool:
    """Software, data and IT job titles: not Special Jobs (onsite, non-IT work)."""
    return bool(IT_TITLE.search(title or ""))


# Titles that are not hands-on or front-line work: engineering, research, internships and senior leadership.
# Used for sources set to "skilledOnly" (big employers whose boards list every kind of job).
NOT_SKILLED_TITLE = re.compile(r"\b(engineer(?:ing)?|scientist|research(?:er)?|intern(?:ship)?|co-?op|director|vice president|vp|"
                               r"head of|principal|program manager|sr\.? manager|senior manager|supply (?:chain )?manager|feature owner|technical project manager|product designer|"
                               r"architect|counsel|attorney|lawyer|physician|surgeon|executive|chief|president)\b", re.I)


def not_skilled(title: str) -> bool:
    """Engineering, research, intern and senior leadership titles: not what SkiledJob lists from big employers."""
    return bool(NOT_SKILLED_TITLE.search(title or ""))


def outside_special(job: NormalizedJob, *, pay_cap: float = 25.0) -> str | None:
    """Why a listing is not a Special Job (None if it is). Jobs that don't show their pay are kept: the site lists
    them apart as "Pay not listed"."""
    if job.country != "US" or not job.state:
        return "outside the US"
    if job.remote:
        return "remote"
    if looks_like_it(job.title):
        return "IT job"
    if not job.category:
        return "no matching job category"
    low = job.pay_min if job.pay_min is not None else job.pay_max
    if low is not None:
        hourly = low / 2080 if job.pay_unit == "year" else low
        if hourly > pay_cap:
            return f"pay starts above ${pay_cap:g}/hour"
    return None
