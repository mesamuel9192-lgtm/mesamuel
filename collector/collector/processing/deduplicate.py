"""Duplicate detection. Rules, in order:

1. Same source and external id            -> the same listing: update it (never a new one).
2. Same original job URL (normalized)     -> duplicate of that job ("same_url").
3. Same company, title and city/state     -> duplicate, unless both descriptions exist and differ a lot ("same_company_title_location").
4. Same title and city/state, a similar company name, and near-identical descriptions -> duplicate ("similar_description").
Otherwise it is new. Duplicates are recorded (job_duplicates) and not shown twice.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from .normalize import normalize_company, normalize_title, normalize_url

SAME_LISTING_MIN = 0.35     # rule 3: descriptions this different (Jaccard below) are separate openings
NEAR_IDENTICAL = 0.85       # rule 4


@dataclass
class Decision:
    kind: str                 # new | update | duplicate
    job_id: str | None = None
    rule: str | None = None
    similarity: float | None = None


def shingles(text: str, k: int = 5) -> set:
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    if len(words) < k:
        return {" ".join(words)} if words else set()
    return {" ".join(words[i:i + k]) for i in range(len(words) - k + 1)}


def similarity(a: str, b: str) -> float:
    sa, sb = shingles(a), shingles(b)
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / len(sa | sb)


def token_overlap(a: str, b: str) -> float:
    ta, tb = set(a.split()), set(b.split())
    return len(ta & tb) / len(ta | tb) if ta and tb else 0.0


def decide(job, *, existing: dict | None, same_url: dict | None, candidates: list[dict]) -> Decision:
    """existing: this source's row for the external id. same_url: another job with the same URL.
    candidates: other aggregated/direct jobs in the same city/state with the same normalized title."""
    if existing:
        return Decision("update", existing["id"])
    if same_url:
        return Decision("duplicate", same_url["id"], "same_url", 1.0)
    title, company = normalize_title(job.title), normalize_company(job.company)
    for c in candidates:
        if normalize_title(c["title"]) != title:
            continue
        sim = similarity(job.description, c.get("description") or "")
        if normalize_company(c.get("company_name") or c.get("company") or "") == company:
            if not job.description or not c.get("description") or sim >= SAME_LISTING_MIN:
                return Decision("duplicate", c["id"], "same_company_title_location", round(sim, 3))
        elif token_overlap(normalize_company(c.get("company_name") or ""), company) >= 0.5 and sim >= NEAR_IDENTICAL:
            return Decision("duplicate", c["id"], "similar_description", round(sim, 3))
    return Decision("new")


__all__ = ["Decision", "decide", "similarity", "normalize_url"]
