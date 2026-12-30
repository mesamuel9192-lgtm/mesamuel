"""Turn a source's listing into the jobs table's shape: clean text, US location, pay, employment type, experience."""
from __future__ import annotations

import hashlib
import html
import re
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from ..models import NormalizedJob, RawJob

STATES = {
    "alabama": "AL", "alaska": "AK", "arizona": "AZ", "arkansas": "AR", "california": "CA", "colorado": "CO", "connecticut": "CT",
    "delaware": "DE", "district of columbia": "DC", "florida": "FL", "georgia": "GA", "hawaii": "HI", "idaho": "ID", "illinois": "IL",
    "indiana": "IN", "iowa": "IA", "kansas": "KS", "kentucky": "KY", "louisiana": "LA", "maine": "ME", "maryland": "MD",
    "massachusetts": "MA", "michigan": "MI", "minnesota": "MN", "mississippi": "MS", "missouri": "MO", "montana": "MT",
    "nebraska": "NE", "nevada": "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
    "north carolina": "NC", "north dakota": "ND", "ohio": "OH", "oklahoma": "OK", "oregon": "OR", "pennsylvania": "PA",
    "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", "tennessee": "TN", "texas": "TX", "utah": "UT",
    "vermont": "VT", "virginia": "VA", "washington": "WA", "west virginia": "WV", "wisconsin": "WI", "wyoming": "WY",
    "puerto rico": "PR",
}
CODES = set(STATES.values())
US_NAMES = {"us", "usa", "u.s.", "u.s.a.", "united states", "united states of america"}
NON_US = re.compile(r"\b(canada|united kingdom|uk|england|london|ireland|germany|france|india|mexico|australia|singapore|netherlands|spain|brazil|philippines|poland|japan|toronto|vancouver|ontario|quebec|berlin|dublin)\b", re.I)


# ---------- Text ----------
class _Text(HTMLParser):
    """HTML to readable text: block tags become line breaks, list items become "• " bullets, scripts and styles are dropped."""
    BLOCK = {"p", "div", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "section", "article", "header", "footer",
             "blockquote", "table", "pre", "dl", "dt", "dd", "hr"}
    SKIP = {"script", "style", "noscript", "iframe", "object", "template", "head", "svg"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.skip = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        elif tag == "li":
            self.out.append("\n• ")
        elif tag == "br":
            self.out.append("\n")
        elif tag in self.BLOCK:
            self.out.append("\n\n")

    def handle_startendtag(self, tag, attrs):
        if tag == "br":
            self.out.append("\n")
        elif tag == "hr":
            self.out.append("\n\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skip = max(0, self.skip - 1)
        elif tag == "li":
            self.out.append("\n")
        elif tag in self.BLOCK:
            self.out.append("\n\n")

    def handle_data(self, data):
        if not self.skip:
            self.out.append(data)


# A real tag (<p>, </div>, <br/>, <li class="x">), not "pay < $20".
TAG = re.compile(r"</?[a-zA-Z][a-zA-Z0-9]*(?:\s[^<>]*)?/?>")
# The same tag written escaped (&lt;p&gt;), as some feeds and APIs send it.
ESCAPED_TAG = re.compile(r"&(?:amp;)*lt;\s*/?[a-zA-Z][a-zA-Z0-9]*(?:\s.*?)?/?\s*&(?:amp;)*gt;", re.S)
ENTITY = re.compile(r"&(?:#\d{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});")


def _parse(value: str) -> str:
    p = _Text()
    p.feed(value)
    p.close()
    return "".join(p.out)


def html_to_text(value: str | None) -> str:
    """Readable plain text from a description in any form: HTML, escaped HTML (&lt;p&gt;), or plain text.
    Keeps paragraph breaks and bullets, decodes entities (&amp; &nbsp; &quot;), drops scripts and styles."""
    if not value:
        return ""
    text = str(value)
    for _ in range(4):                  # escaped twice at most, then parsed
        if TAG.search(text):
            text = _parse(text)         # the parser also decodes entities
        elif ESCAPED_TAG.search(text):
            text = html.unescape(text)  # turn &lt;p&gt; into <p>, then parse on the next pass
        else:
            break
    if ENTITY.search(text):
        text = html.unescape(text)      # plain text with entities ("Food &amp; Beverage")
    text = text.replace("\xa0", " ").replace("\u200b", "").replace("\r\n", "\n").replace("\r", "\n")
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in text.split("\n")]
    lines = ["• " + ln[1:].strip() if ln[:1] in "•●▪◦" and ln[1:2] != " " and len(ln) > 1 else ln for ln in lines]
    text = "\n".join(lines)
    text = re.sub(r"\n{3,}", "\n\n", text)
    for _ in range(2):                                   # no blank lines between bullets of one list
        text = re.sub(r"(?m)^(• [^\n]*)\n\n(?=• )", r"\1\n", text)
    return text.strip()


def clean_title(t: str) -> str:
    t = html.unescape(re.sub(r"<[^>]+>", "", t or "")).strip()
    return re.sub(r"\s+", " ", t)[:200]


def normalize_title(t: str) -> str:
    """For duplicate matching: lowercase words only, without shift/req noise."""
    t = (t or "").lower()
    t = re.sub(r"\((?:[^)]*)\)", " ", t)
    t = re.sub(r"\b(req|job|id)\s*#?\s*\d+\b", " ", t)
    t = re.sub(r"[^a-z0-9]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def normalize_company(c: str) -> str:
    c = re.sub(r"['\u2019`]", "", (c or "").lower())   # Rosa's -> rosas
    c = re.sub(r"\b(inc|llc|ltd|co|corp|corporation|company|the)\b\.?", " ", c)
    return re.sub(r"[^a-z0-9]+", " ", c).strip()


TRACKING = re.compile(r"^(utm_|gh_src|gh_jid$|source$|ref$|lever-|src$|trk)", re.I)


def normalize_url(u: str | None) -> str | None:
    if not u:
        return None
    try:
        p = urlsplit(u.strip())
    except ValueError:
        return None
    if p.scheme not in ("http", "https") or not p.netloc:
        return None
    q = urlencode([(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if not TRACKING.match(k)])
    path = re.sub(r"/+$", "", p.path) or "/"
    return urlunsplit(("https", p.netloc.lower().removeprefix("www."), path, q, ""))


# ---------- Location ----------
def parse_location(raw: RawJob) -> dict:
    """{'city','state','zip','country','remote'}; city/state None when there is no US place."""
    text = " ".join(x for x in [raw.location_text or ""] if x).strip()
    remote = bool(raw.remote) or bool(re.search(r"\bremote\b|\bwork from home\b|\banywhere\b", text, re.I))
    zip_code = (raw.postal_code or "")[:5] if re.match(r"^\d{5}", raw.postal_code or "") else None
    city, state = (raw.city or "").strip() or None, None
    if raw.state:
        s = raw.state.strip()
        state = s.upper() if s.upper() in CODES else STATES.get(s.lower())
    country = (raw.country or "").strip()
    if not state and text:
        first = re.split(r"\s*[;|]\s*|\s+or\s+", text)[0]           # "Oakland, CA; San Jose, CA" -> the first place
        m = None
        for m in re.finditer(r"([A-Za-z][A-Za-z .'\-/]*?),\s*([A-Za-z]{2}|[A-Za-z ]{4,20}?)(?:\s+(\d{5}))?(?:,\s*(?:US|USA|United States))?\s*$", first):
            pass
        if m:
            cand = m.group(2).strip()
            st = cand.upper() if cand.upper() in CODES else STATES.get(cand.lower())
            if st:
                city, state = m.group(1).strip(), st
                city = city.split(",")[-1].strip()                  # "1601 Pearl St, Boulder" -> "Boulder"
                zip_code = zip_code or m.group(3)
        if not state:
            zm = re.search(r"\b([A-Z]{2})\s+(\d{5})\b", first)
            if zm and zm.group(1) in CODES:
                state, zip_code = zm.group(1), zip_code or zm.group(2)
    if city:
        city = re.sub(r"\s+", " ", city.split("/")[0]).strip().title() if city.isupper() or city.islower() else re.sub(r"\s+", " ", city.split("/")[0]).strip()
    is_us = bool(state) or country.lower() in US_NAMES
    if not state and (NON_US.search(text) or (country and country.lower() not in US_NAMES)):
        is_us = False
    return {"city": city if state else None, "state": state, "zip": zip_code, "country": "US" if is_us else (country[:2].upper() or "??"), "remote": remote}


# ---------- Pay ----------
PERIODS = {"hour": "hour", "hr": "hour", "hourly": "hour", "day": "day", "daily": "day", "week": "week", "weekly": "week",
           "month": "month", "monthly": "month", "year": "year", "yr": "year", "annually": "year", "annual": "year", "annum": "year"}
MONEY = re.compile(r"\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)\s*(k)?", re.I)


def parse_salary(text: str | None):
    """'$15 - $18 per hour', '$45,000-$55,000 a year', '$60K' -> (min, max, period) or (None, None, None)."""
    if not text:
        return None, None, None
    vals = []
    for m in MONEY.finditer(text):
        v = float(m.group(1).replace(",", ""))
        if m.group(2):
            v *= 1000
        vals.append(v)
    if not vals:
        return None, None, None
    # The period word after the amount wins ("daily living. Pay: $18 per hour" is hourly); else one anywhere ("Hourly rate: $18").
    unit = re.compile(r"(?:per|an|a|/)\s*(hour|hr|day|week|month|year|yr|annum)\b|\b(hourly|daily|weekly|monthly|annually|annual)\b", re.I)
    pm = unit.search(text, MONEY.search(text).start()) or unit.search(text)
    period = PERIODS.get((pm.group(1) or pm.group(2)).lower()) if pm else ("year" if max(vals) >= 1000 else "hour")
    lo, hi = min(vals[:2]), max(vals[:2])
    return lo, hi, period


def to_hour_or_year(lo, hi, period):
    """The jobs table keeps pay per hour or per year."""
    if lo is None and hi is None:
        return None, None, "hour"
    f = {"hour": (1, "hour"), "day": (1 / 8, "hour"), "week": (1 / 40, "hour"), "month": (12, "year"), "year": (1, "year")}.get(period or "", (1, "hour"))
    conv = lambda v: None if v is None else round(float(v) * f[0], 2)
    return conv(lo), conv(hi), f[1]


# ---------- Employment type and experience ----------
def employment_type(hint: str | None, title: str, text: str) -> str:
    h = (hint or "").lower().replace("-", "").replace("_", "").replace(" ", "")
    if "parttime" in h:
        return "part_time"
    if "contract" in h or "freelance" in h:
        return "contract"
    if any(x in h for x in ("temp", "seasonal", "intern")):
        return "temporary"
    if "fulltime" in h:
        return "full_time"
    blob = f"{title}\n{text[:3000]}".lower()
    if re.search(r"\bpart[- ]time\b", blob):
        return "part_time"
    if re.search(r"\b(contract|contractor|freelance)\b", blob[:300]):
        return "contract"
    if re.search(r"\b(seasonal|temporary|temp)\b", blob):
        return "temporary"
    return "full_time"


def experience(text: str, title: str):
    years = 0.0
    for m in re.finditer(r"(\d{1,2})\s*\+?\s*(?:-\s*\d{1,2}\s*)?(?:years?|yrs?)\b(?:\s+of)?(?:\s+\w+){0,3}\s+experience", text, re.I):
        years = max(years, float(m.group(1)))
    years = min(years, 20.0)
    t = title.lower()
    if re.search(r"\b(senior|sr\.?|lead|principal|manager|director|head of|supervisor)\b", t):
        level = "senior"
    elif re.search(r"\b(entry|junior|jr\.?|trainee|apprentice|intern|assistant|helper|no experience)\b", t) or re.search(r"no (prior )?experience (is )?(required|necessary|needed)", text, re.I):
        level = "entry"
    else:
        level = "entry" if years < 2 else "mid" if years < 5 else "senior"
    return years, level


def content_hash(n: NormalizedJob) -> str:
    key = "|".join(str(x) for x in [n.title, n.company, n.description, n.city, n.state, n.pay_min, n.pay_max, n.pay_unit, n.employment_type, n.application_url, n.expires_at])
    return hashlib.sha256(key.encode()).hexdigest()


def normalize(raw: RawJob, *, max_age_days: int = 60, complete: bool = True, now: datetime | None = None) -> NormalizedJob:
    now = now or datetime.now(timezone.utc)
    title = clean_title(raw.title)
    # Every source goes through the same cleaning; plain-text fields from APIs can still hold HTML.
    text = html_to_text(raw.description_text) or html_to_text(raw.description_html)
    text = text[:20000]
    loc = parse_location(raw)
    lo, hi, period = raw.salary_min, raw.salary_max, raw.salary_period
    if lo is None and hi is None:
        lo, hi, period = parse_salary(raw.salary_text) if raw.salary_text else parse_salary(_pay_sentence(text))
    pay_min, pay_max, unit = to_hour_or_year(lo, hi, period)
    years, level = experience(text, title)
    posted = raw.posted_at if raw.posted_at and raw.posted_at <= now + timedelta(days=1) else None
    # Full-list sources say themselves when a job closes (it leaves the list), so only the source's own expiry date
    # applies. Search-API results get max_age_days from when they were last seen (refreshed on every sighting).
    expires = raw.expires_at or (None if complete else now + timedelta(days=max_age_days))
    n = NormalizedJob(
        external_id=str(raw.external_id)[:300], title=title, company=(raw.company or "").strip()[:200] or "Employer not named",
        description=text, original_job_url=raw.job_url, application_url=raw.apply_url or raw.job_url,
        city=loc["city"], state=loc["state"], zip=loc["zip"], country=loc["country"], remote=loc["remote"],
        posted_at=posted, expires_at=expires, employment_type=employment_type(raw.employment_type, title, text),
        pay_min=pay_min, pay_max=pay_max, pay_unit=unit, experience_years=years, experience_level=level,
    )
    return n


def _pay_sentence(text: str) -> str | None:
    """The first line of a description that talks about pay, if any."""
    for ln in text.splitlines():
        if "$" in ln and re.search(r"pay|wage|salary|compensation|rate|hour|/hr|year", ln, re.I):
            return ln
    return None
