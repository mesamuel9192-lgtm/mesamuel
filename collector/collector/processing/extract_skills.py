"""Skills and certifications named in a listing, split into required and preferred.

A fixed vocabulary keeps the names the same as the ones job seekers pick in their profiles, so the matching engine can
compare them. Text under a heading such as "Preferred", "Nice to have" or "Bonus" counts as preferred.
"""
from __future__ import annotations

import re

SKILLS = {
    "Dishwashing": r"dish ?wash|dishwashing|dish machine|dish room",
    "Food prep": r"food prep|prep cook|food preparation",
    "Cooking": r"\bcooking\b|line cook|\bgrill\b|saut[eé]",
    "Kitchen sanitation": r"sanitation|sanitiz|food safety|health code",
    "Barista": r"\bbarista|espresso",
    "Cash handling": r"cash handling|handle cash|cash register|\bpos\b|point of sale",
    "Customer service": r"customer service|guest service|hospitality|customer experience",
    "Cleaning": r"\bcleaning\b|janitorial|custodial|housekeeping",
    "Laundry": r"\blaundry\b",
    "Meal prep": r"meal prep|meal preparation|prepare meals",
    "Companionship": r"companionship|companion care",
    "Personal care": r"personal care|bathing|toileting|grooming|activities of daily living|\badls?\b",
    "Medication reminders": r"medication (?:reminders|administration|management)",
    "Dementia care": r"dementia|alzheimer",
    "Patient care": r"patient care|vital signs",
    "Childcare": r"child ?care|childcare|infant care|babysitting",
    "Pet care": r"pet care|dog walking",
    "Tutoring": r"tutoring|homework help",
    "Inventory": r"\binventory\b|stock(?:ing)?\b",
    "Forklift": r"forklift|pallet jack|reach truck",
    "Shipping and receiving": r"shipping and receiving|receiving|loading and unloading",
    "Heavy lifting": r"lift(?:ing)? (?:up to )?\d{2,3}\s*(?:lbs?|pounds)",
    "Driving": r"valid driver'?s licen[cs]e|clean driving record|reliable transportation and a valid",
    "Spanish": r"\bspanish\b|bilingual",
    "Scheduling": r"\bscheduling\b|calendar management",
    "Data entry": r"data entry",
    "Microsoft Office": r"microsoft office|ms office|microsoft excel|\bexcel\b(?! (?:in|at))|word processing",
    "Phone skills": r"answer(?:ing)? phones|phone etiquette|multi-line phone",
    "Retail sales": r"retail|sales floor|merchandis",
    "Power tools": r"power tools|hand tools",
    "Electrical": r"\belectrical\b",
    "Plumbing": r"\bplumbing\b",
    "HVAC": r"\bhvac\b",
    "Carpentry": r"carpentry|framing",
    "Welding": r"\bweld",
    "Machine operation": r"machine operat|cnc",
    "Quality inspection": r"quality (?:control|inspection|assurance)",
    "Teamwork": r"team ?work|team player|work well with others",
    "Time management": r"time management|punctual|reliable attendance",
}
CERTIFICATIONS = {
    "CPR": r"\bcpr\b",
    "First Aid": r"first aid",
    "Food Handler": r"food handler",
    "ServSafe": r"servsafe",
    "CNA": r"\bcna\b|certified nursing assistant",
    "HHA": r"\bhha\b|home health aide certif",
    "CDL": r"\bcdl\b|commercial driver",
    "Forklift certification": r"forklift certif",
    "OSHA 10": r"osha ?10|osha ?30",
}
PREFERRED_HEAD = re.compile(r"^\W*(preferred|nice to have|bonus|pluses|a plus|desired|ideally|extra credit)\b.*$", re.I)
ANY_HEAD = re.compile(r"^\W*(requirements?|qualifications?|what you.ll need|who you are|responsibilities|about|benefits|what we offer|perks|the role|you have|must have|minimum)\b.{0,40}$", re.I)


def _split(text: str):
    required, preferred, mode = [], [], "required"
    for line in text.splitlines():
        if PREFERRED_HEAD.match(line.strip()) and len(line) < 80:
            mode = "preferred"
            continue
        if ANY_HEAD.match(line.strip()):
            mode = "required"
        # "...is a plus" / "preferred" on the same line
        target = preferred if mode == "preferred" or re.search(r"\b(preferred|a plus|is a bonus|nice to have)\b", line, re.I) else required
        target.append(line)
    return "\n".join(required), "\n".join(preferred)


def _find(vocab: dict, text: str) -> list[str]:
    return [name for name, pat in vocab.items() if re.search(pat, text, re.I)]


def extract(title: str, text: str):
    """(required skills, preferred skills, certifications)."""
    req_text, pref_text = _split(text)
    req = _find(SKILLS, f"{title}\n{req_text}")
    pref = [s for s in _find(SKILLS, pref_text) if s not in req]
    certs = _find(CERTIFICATIONS, text)
    return req[:20], pref[:15], certs[:10]
