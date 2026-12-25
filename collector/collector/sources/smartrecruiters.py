"""SmartRecruiters public Posting API (documented: https://developers.smartrecruiters.com/docs/posting-api).

GET https://api.smartrecruiters.com/v1/companies/{companyIdentifier}/postings?limit=100&offset=N lists a company's
published postings (no API key). The list has no description, so each kept posting is read once more from
GET .../postings/{postingId}, which gives the job ad, the original posting page (postingUrl) and the apply page (applyUrl).

Only US postings are asked for (country=us). Remote postings and obvious IT / software jobs are left out before the
second request, so the collector doesn't read pages it would throw away (the full Special Jobs screen runs later, in
main.process). The listing text belongs to the employer: register a company only when its terms allow the reuse, and
every listing links back to the employer's own posting and application page.
"""
from __future__ import annotations

import urllib.parse

from ..models import FetchResult, RawJob
from ..processing.screen import looks_like_it
from .common import SourceError, parse_time

API = "https://api.smartrecruiters.com/v1/companies/{company}/postings"
PAGE = 100
MAX_PAGES = 20                 # 2,000 US postings per company per run at most
DEFAULT_DETAILS = 250          # detail requests per company per run (config "maxDetails" to change)
SECTIONS = ("jobDescription", "qualifications", "additionalInformation", "companyDescription")


def _keep(p: dict) -> bool:
    loc = p.get("location") or {}
    if loc.get("remote"):
        return False                                   # onsite work only
    if (p.get("function") or {}).get("id") == "information_technology" or looks_like_it(p.get("name") or ""):
        return False                                   # non-IT jobs only
    return True


def _description(detail: dict) -> str:
    sections = ((detail.get("jobAd") or {}).get("sections") or {})
    parts = []
    for key in SECTIONS:
        s = sections.get(key) or {}
        if s.get("text"):
            parts.append(f"<h3>{s.get('title') or ''}</h3>\n{s['text']}")
    return "\n".join(parts)


def fetch(source: dict, client) -> FetchResult:
    company = (source.get("identifier") or "").strip()
    if not company:
        raise SourceError("No SmartRecruiters company identifier.")
    cfg = source.get("config") or {}
    budget = int(cfg.get("maxDetails") or DEFAULT_DETAILS)
    base = API.format(company=urllib.parse.quote(company, safe=""))
    jobs, requests, notes, complete = [], 0, [], True
    listed, offset = [], 0
    for _ in range(MAX_PAGES):
        data = client.get_json(f"{base}?limit={PAGE}&offset={offset}&country=us")
        requests += 1
        rows = data.get("content") if isinstance(data, dict) else None
        if not isinstance(rows, list):
            raise SourceError("SmartRecruiters returned an unexpected answer (check the company identifier).")
        listed.extend(rows)
        offset += len(rows)
        total = int(data.get("totalFound") or 0)
        if not rows or offset >= total:
            break
    else:
        complete = False
        notes.append(f"Stopped after {MAX_PAGES} pages of postings.")

    kept = [p for p in listed if p.get("id") and _keep(p)]
    if len(kept) > budget:
        # Postings not read this time must not be treated as closed: the list is marked incomplete.
        complete = False
        notes.append(f"{len(kept) - budget} postings left for the next run (detail limit {budget}).")
        kept = kept[:budget]
    for p in kept:
        try:
            d = client.get_json(f"{base}/{urllib.parse.quote(str(p['id']), safe='')}")
        except Exception as e:  # noqa: BLE001 - one missing posting must not stop the rest
            complete = False
            notes.append(f"Posting {p['id']}: {e}")
            continue
        finally:
            requests += 1
        if d.get("active") is False or (d.get("visibility") and d.get("visibility") != "PUBLIC"):
            continue
        loc = d.get("location") or p.get("location") or {}
        url = d.get("postingUrl") or f"https://jobs.smartrecruiters.com/{urllib.parse.quote(company, safe='')}/{p['id']}"
        employment = (d.get("typeOfEmployment") or p.get("typeOfEmployment") or {}).get("label")
        jobs.append(RawJob(
            external_id=str(p["id"]),
            title=d.get("name") or p.get("name") or "",
            company=((d.get("company") or p.get("company") or {}).get("name") or cfg.get("company") or source["name"]).strip(),
            job_url=url,
            apply_url=d.get("applyUrl") or url,
            description_html=_description(d),
            location_text=loc.get("fullLocation"),
            city=loc.get("city"), state=(loc.get("region") or None), postal_code=loc.get("postalCode"),
            country=(loc.get("country") or "").upper() or None,
            remote=bool(loc.get("remote")),
            posted_at=parse_time(d.get("releasedDate") or p.get("releasedDate")),
            employment_type=employment,
            extra={"refNumber": d.get("refNumber") or p.get("refNumber"), "function": (d.get("function") or {}).get("label"),
                   "experienceLevel": (d.get("experienceLevel") or {}).get("label")},
        ))
    return FetchResult(jobs=jobs, complete=complete, requests=requests, notes=notes)
