"""Bandana (bandana.com) hourly jobs, read through the agent-data API (https://agent-data.dev/catalog/bandana-com).

Permission: Bandana's administrator approved SkiledJob showing Bandana jobs and recommended this API (December 2026).
Each listing credits Bandana (job_sources.config "credit"/"url") and its Apply button goes to the posting's own
application link (appLink); a posting without an https application link is not imported.

Cost: agent-data's free plan has 1,000 calls every 30 days and every 2xx response is one call (each search page and
each posting). So every request is counted in collection_api_usage against a daily budget (BANDANA_DAILY_BUDGET,
default 30: at most 900 in any 30 days) and the run stops when it is used up, before any paid call could happen.

How a run works:
  1. One map search per area (config "areas", rotated by day so every area gets its turn). A search result has no
     link, description or dates, so it is never imported by itself.
  2. Postings already saved are only marked as seen again (no call). Postings skipped before (no application link,
     expired) are not asked about again.
  3. New postings: one detail call each, while the budget lasts. Sponsored slots are left out (they can sit outside
     the area and repeat across pages).
Search results are a sample with no stable order, so a listing missing from one search is NOT closed (complete=False);
it expires after collection_settings.stale_days without being seen, and the availability check re-reads its page.
Only the posting's short summary (or the opening of its description) is kept, never the full description.
"""
from __future__ import annotations

import re
import urllib.parse
from datetime import date

from ..http import FetchError
from ..models import FetchResult, RawJob
from .common import parse_time, SourceError

BASE = "https://api.agent-data.dev/bandana-com/v1"
SUMMARY_CHARS = 600
PAY_UNIT = {"hourly": "hour", "hour": "hour", "daily": "day", "day": "day", "weekly": "week", "week": "week",
            "monthly": "month", "month": "month", "yearly": "year", "year": "year", "annually": "year", "annual": "year", "salary": "year"}
TAGS = re.compile(r"<[^>]+>")


def _num(v):
    try:
        n = float(str(v).replace(",", "").replace("$", ""))
        return n if n > 0 else None
    except (TypeError, ValueError):
        return None


def summary(text: str | None) -> str:
    """The posting's own words, cut to a short summary at a sentence or word boundary."""
    s = re.sub(r"\s+", " ", TAGS.sub(" ", text or "")).strip()
    if len(s) <= SUMMARY_CHARS:
        return s
    cut = s[:SUMMARY_CHARS]
    end = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
    return (cut[:end + 1] if end > SUMMARY_CHARS // 2 else cut[:cut.rfind(" ")] + " ...").strip()


def search_uuids(data: dict) -> list[str]:
    out = []
    for x in data.get("jobs") or []:
        u = str(x.get("uuid") or "").strip()
        if u and not x.get("sponsored") and not x.get("isSponsoredSlot") and u not in out:
            out.append(u)
    return out


def posting_row(d: dict) -> tuple[RawJob | None, str | None]:
    """A RawJob from a posting record, or (None, reason) when it can't be imported."""
    ext = str(d.get("uuid") or "").strip()
    if not ext:
        return None, "no id"
    if d.get("expired"):
        return None, "expired"
    link = str(d.get("appLink") or "").strip()
    if not link.startswith("https://"):
        return None, "no application link"
    role, company, loc = d.get("role") or {}, d.get("company") or {}, d.get("location") or {}
    title = (role.get("name") or "").strip()
    name = (company.get("name") or "").strip()
    if not title or not name:
        return None, "no title or company"
    unit = PAY_UNIT.get(str(d.get("payUnit") or "").strip().lower())
    lo, hi = _num(d.get("payQuantity")), _num(d.get("maxPayQuantity"))
    if lo and hi and hi < lo:
        lo, hi = hi, lo
    text = summary(d.get("summarization") or role.get("description"))
    if text:
        text += "\n\nRead the full listing on the employer's application page."
    country = str(loc.get("country") or "").strip()
    city, state = (loc.get("city") or "").strip() or None, (loc.get("state") or "").strip() or None
    if not state or country.upper() not in ("US", "USA", "UNITED STATES", ""):
        return None, "not a US location"       # this board lists local US work
    remote = d.get("remote")
    if remote is None and d.get("workplaceType"):
        remote = "remote" in str(d.get("workplaceType")).lower()
    return RawJob(
        external_id=ext,
        title=title,
        company=name,
        job_url=link,
        apply_url=link,
        description_text=text or None,
        location_text=", ".join(p for p in (city, state) if p) or None,
        city=city,
        state=state,
        postal_code=(str(loc.get("zipcode") or "").strip()[:5] or None),
        country="United States",
        remote=remote,
        posted_at=None,                     # the API gives no posting date
        expires_at=parse_time(d.get("expirationDate")),
        employment_type=(role.get("jobType") or "").strip() or None,
        salary_min=lo,
        salary_max=hi,
        salary_period=unit if (lo or hi) else None,
        extra={"lat": loc.get("lat"), "lng": loc.get("long"), "bandana_job_source": (d.get("jobSource") or {}).get("name")},
    ), None


def fetch(source: dict, client, *, ctx) -> FetchResult:
    key = ctx.settings.agent_data_api_key
    if not key:   # not an error: the source waits until the key is added as a repository secret
        return FetchResult(jobs=[], complete=False, requests=0, notes=["waiting for the AGENT_DATA_API_KEY secret"])
    cfg = source.get("config") or {}
    areas = [a for a in cfg.get("areas") or [] if all(k in a for k in ("north", "south", "east", "west"))]
    if not areas:
        raise SourceError("The Bandana source has no search areas.")
    budget = max(0, int(ctx.settings.bandana_daily_budget))
    per_run = max(1, int(cfg.get("areasPerRun") or 1))
    headers = {"Authorization": f"Bearer {key}"}
    jobs: dict[str, RawJob] = {}
    requests, notes = 0, []

    def call(url):
        nonlocal requests
        if not ctx.repo.spend_api("bandana", budget):
            return None
        requests += 1
        return client.get_json(url, headers=headers)

    day = getattr(ctx, "day", None)
    day = date.today().toordinal() if day is None else day
    start = (day * per_run) % len(areas)
    todo = (areas[start:] + areas[:start])[:per_run]
    found: list[str] = []
    for a in todo:
        if ctx.out_of_time():
            notes.append("stopped: time budget")
            break
        q = {k: a[k] for k in ("north", "south", "east", "west")}
        q["zoom"] = int(a.get("zoom") or 10)
        q["page"] = 1
        if cfg.get("keyword"):
            q["keyword"] = cfg["keyword"]
        data = call(f"{BASE}/jobs?{urllib.parse.urlencode(q)}")
        if data is None:
            notes.append("stopped: daily Bandana call budget used")
            break
        new = [u for u in search_uuids(data) if u not in found]
        found += new
        notes.append(f"{a.get('name') or 'area'}: {len(new)} postings")
    if not found:
        return FetchResult(jobs=[], complete=False, requests=requests, notes=notes)

    known = ctx.repo.known_external(source["id"], found)
    ctx.repo.touch_seen(source["id"], [u for u in found if u in known["saved"]])
    fresh = [u for u in found if u not in known["saved"] and u not in known["skipped"]]
    skipped = 0
    for i, u in enumerate(fresh):
        if ctx.out_of_time():
            notes.append("stopped: time budget")
            break
        try:
            d = call(f"{BASE}/jobs/{urllib.parse.quote(u, safe='')}")
        except FetchError as e:
            if e.status == 404:             # not found, expired or removed
                ctx.repo.skip_external(source["id"], u, "not found")
                skipped += 1
                continue
            raise
        if d is None:
            notes.append(f"stopped: daily Bandana call budget used; {len(fresh) - i} new postings wait for the next run")
            break
        row, why = posting_row(d)
        if row:
            jobs[row.external_id] = row
        else:
            ctx.repo.skip_external(source["id"], u, why)
            skipped += 1
    if skipped:
        notes.append(f"{skipped} postings not imported (no application link, expired or incomplete)")
    return FetchResult(jobs=list(jobs.values()), complete=False, requests=requests, notes=notes)
