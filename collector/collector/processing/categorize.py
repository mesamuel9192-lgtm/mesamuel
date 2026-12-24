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
    default: the source's usual category (its config "category"), which gets a head start of 4."""
    t, d = title.lower(), description[:6000].lower()
    best, best_score = None, 0
    for c in categories:
        if not c.get("enabled", True):
            continue
        score = 4 if default and c["slug"] == default else 0
        for kw in c.get("keywords") or []:
            score += 5 * min(_matches(kw, t), 1) + min(_matches(kw, d), 3)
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
