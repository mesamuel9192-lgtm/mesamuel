"""Job categories (configurable in Admin → Job collection) and the matching care type for the recommendation engine."""
from __future__ import annotations

import re

# The site's care types (server/src/lib/http.js CARE_CATEGORIES). Listings that are none of these use "other".
CARE_RULES = [
    ("dishwashing", r"dish ?wash|dish ?washer|dishwashing|pot ?washer|dish (?:room|machine)|steward(?:ing)?\b"),
    ("housekeeping", r"housekeep|house ?cleaner|cleaner\b|cleaning (?:technician|associate|specialist)|janitor|custodian|maid\b|room attendant"),
    ("child-care", r"nanny|babysit|child ?care|daycare|day care|preschool|infant|toddler"),
    ("pet-care", r"pet (?:sitter|care)|dog walker|kennel|animal care|groomer"),
    ("tutoring", r"\btutor"),
    ("adult-care", r"direct support professional|\bdsp\b|disabilit|adult day"),
    ("senior-care", r"caregiver|care giver|home health aide|\bhha\b|personal care aide|\bcna\b|nursing assistant|companion|senior care|elder ?care|home care"),
]


def _matches(word: str, text: str) -> int:
    return len(re.findall(r"(?<![a-z0-9])" + re.escape(word.lower()) + r"(?![a-z0-9])", text))


def categorize(title: str, description: str, categories: list[dict], default: str | None = None) -> str | None:
    """The enabled category whose keywords match best: a title hit counts 5, a description hit 1 (at most 3 each).
    default: the source's usual category (its config "category"), which gets a head start of 4.
    A category needs a title hit or to be the source's default, unless its description score is at least 6, so passing
    mentions ("child care benefits", "fraud, waste and abuse") don't decide it."""
    t, d = title.lower(), description[:6000].lower()
    best, best_score = None, 0
    for c in categories:
        if not c.get("enabled", True):
            continue
        is_default = bool(default) and c["slug"] == default
        title_hits = sum(min(_matches(kw, t), 1) for kw in c.get("keywords") or [])
        desc_score = sum(min(_matches(kw, d), 3) for kw in c.get("keywords") or [])
        if not title_hits and not is_default and desc_score < 6:
            continue
        score = (4 if is_default else 0) + 5 * title_hits + desc_score
        if score > best_score or (score == best_score and score and c.get("sort", 100) < best.get("sort", 100)):
            best, best_score = c, score
    return best["slug"] if best and best_score >= 2 else None


def care_category(title: str, description: str, category: str | None) -> str:
    """The care type used by the matching engine and the care/dishwasher pages; 'other' for everything else."""
    t = title.lower()
    for slug, pattern in CARE_RULES:
        if re.search(pattern, t):
            return slug
    if category == "restaurant-food-service" and re.search(r"dish", description[:2000].lower()):
        return "dishwashing"
    return "other"
