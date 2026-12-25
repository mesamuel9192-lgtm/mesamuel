"""What a listing says about experience, education and trade skills. A flag is set only when the listing's own
words support it; otherwise it stays None ("the listing does not say"). Nothing here guesses from the job title
alone that a job needs no experience or no degree.

experience_required: none   "no experience required / necessary / needed", "no prior experience"
                     little "entry level", "will train", "training provided", or at most 1 year asked for
                     some   2 or more years asked for
education_required:  none        "no degree / diploma / education required"
                     high_school "high school diploma or GED" asked for, and no college degree is required
                     degree      a college degree is required (preferred does not count)
entry_level: the listing says entry level, or experience_required is none/little.
skilled_trade: the title names a skilled trade (electrician, plumber, HVAC, welder...).
"""
from __future__ import annotations

import re

VERSION = 1     # raise when the rules change: the collector then re-reads every open listing once

NO_EXPERIENCE = re.compile(r"\bno (?:prior |previous |work |related |paid )?experience (?:is |was )?(?:required|necessary|needed)\b|"
                           r"(?:^|[.:;!?]\s*)(?:prior |previous )?experience (?:is )?not (?:required|necessary|needed)\b|"
                           r"\bno experience\??\s*no problem\b", re.I | re.M)
LITTLE_EXPERIENCE = re.compile(r"\bentry[- ]level\b|\bwe will train\b|\bwill train\b|\bpaid training\b|\btraining (?:is )?provided\b|"
                               r"\bon[- ]the[- ]job training\b", re.I)
YEARS = re.compile(r"(\d{1,2})\s*\+?\s*(?:-|to)?\s*(?:\d{1,2}\s*)?(?:years?|yrs?)\b(?:\s+of)?(?:\s+[\w/-]+){0,3}\s+experience", re.I)
NO_DEGREE = re.compile(r"\bno (?:college |university )?(?:degree|diploma|education|high school diploma)s? (?:is |are )?(?:required|necessary|needed)\b|"
                       r"\b(?:degree|diploma)s? (?:is |are )?not required\b", re.I)
HIGH_SCHOOL = re.compile(r"\bhigh school (?:diploma|education|graduate)\b|\bG\.?E\.?D\b|\bHS diploma\b", re.I)
DEGREE = re.compile(r"\b(?:bachelor|associate|master)['’]?s?(?: degree)?\b|\bB\.?[AS]\.?\b(?= degree)|\bcollege degree\b|\buniversity degree\b|\bdegree in\b", re.I)
# Federal announcements: "a specific length of time and experience is not required" (trades) still asks for the
# ability to do the work, so it is not "no experience needed".
NOT_A_WAIVER = re.compile(r"length of (?:time|training) and experience (?:is )?not required|federal experience (?:is )?not required", re.I)
DEGREE_SOFT = re.compile(r"\bor (?:\d{1,2}|one|two|three|four) (?:full )?years?\b|\bpreferred\b|\ba plus\b|\bdesired\b|\bnice to have\b|\bor equivalent (?:work )?experience\b|\bor (?:an )?equivalent combination\b", re.I)
TRADE = re.compile(r"\b(electrician|plumber|plumbing|hvac|hvac[- ]?r|refrigeration|welder|welding|pipefitter|steamfitter|"
                   r"carpenter|millwright|boilermaker|sheet ?metal|lineman|line ?worker|mason|bricklayer|roofer|ironworker|"
                   r"machinist|cnc|tool and die|mechanic|diesel tech|auto(?:motive)? tech|elevator (?:tech|mechanic)|"
                   r"glazier|insulator|drywall|tile setter|cabinet ?maker|journeyman|apprentice)", re.I)


def _sentences(text: str) -> list[str]:
    return [s for s in re.split(r"(?<=[.!?;])\s+|\n+|•", text or "") if s.strip()]


def experience(text: str) -> str | None:
    text = NOT_A_WAIVER.sub(" ", text or "")
    if NO_EXPERIENCE.search(text):
        return "none"
    years = [int(m.group(1)) for m in YEARS.finditer(text or "") if int(m.group(1)) <= 30]
    if years:
        return "little" if min(years) <= 1 else "some"
    if LITTLE_EXPERIENCE.search(text or ""):
        return "little"
    return None


def education(text: str) -> str | None:
    if NO_DEGREE.search(text or ""):
        return "none"
    required_degree = any(DEGREE.search(s) and not DEGREE_SOFT.search(s) and re.search(r"\b(?:required|must|requires?|minimum)\b", s, re.I)
                          for s in _sentences(text))
    if required_degree:
        return "degree"
    if HIGH_SCHOOL.search(text or "") and not any(DEGREE.search(s) and not DEGREE_SOFT.search(s) for s in _sentences(text)):
        return "high_school"
    return None


def detect(title: str, description: str) -> dict:
    text = f"{title}\n{description or ''}"
    exp = experience(text)
    return {
        "experience_required": exp,
        "education_required": education(text),
        "entry_level": exp in ("none", "little") or bool(re.search(r"\bentry[- ]level\b", text, re.I)),
        "skilled_trade": bool(TRADE.search(title or "")),
    }
