"""Company discovery for Greenhouse and Lever job boards.

Where candidates come from (never guessed at random, never by crawling):
  1. Application links in listings already collected (Jooble, USAJOBS, RSS...) that point at a Greenhouse or Lever
     board: boards.greenhouse.io/<token>, job-boards.greenhouse.io/<token>, ...greenhouse.io/embed/...?for=<token>,
     jobs.lever.co/<site>.
  2. Greenhouse only: the names of employers that already have listings here, turned into a board token
     ("Sweet Green Inc." -> "sweetgreen"). Accepted only when the board's own name matches the employer's name, so a
     token that belongs to another company is never registered. (Lever's public API doesn't return a company name,
     so Lever boards are taken only from real links.)

Each candidate is validated through the public, documented API before anything is collected:
  GET https://boards-api.greenhouse.io/v1/boards/<token>        404 = no such board
  GET https://api.lever.co/v0/postings/<site>?mode=json&limit=1  404 = no such site
Every identifier tried is remembered (company_board_checks) and not tried again for 30 days. A board that exists and
has open jobs joins the registry (companies) and becomes a job source collected on the usual schedule, Special-Jobs
screen on (US, onsite, non-IT, pay up to the cap). Registered companies are re-checked weekly: a board that is gone
is switched off, never deleted.
"""
from __future__ import annotations

import re
import urllib.parse

from .http import FetchError
from .processing.normalize import normalize_company

GH_LINK = re.compile(r"https?://(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io/(?!embed\b)([A-Za-z0-9_-]{2,80})", re.I)
GH_EMBED = re.compile(r"greenhouse\.io/embed/[^?#]*\?(?:[^#]*&)?for=([A-Za-z0-9_-]{2,80})", re.I)
LEVER_LINK = re.compile(r"https?://jobs(?:\.eu)?\.lever\.co/([A-Za-z0-9_-]{2,80})", re.I)
GH_BOARD = "https://boards-api.greenhouse.io/v1/boards/{token}"
GH_JOBS = "https://boards-api.greenhouse.io/v1/boards/{token}/jobs"
LEVER_API = "https://api.lever.co/v0/postings/{site}?mode=json&limit=1"
NOT_BOARDS = {"embed", "jobs", "job_app", "api", "v1", "boards", "search"}
TERMS = {
    "greenhouse": "Public Greenhouse Job Board API (https://developers.greenhouse.io/job-board.html), published by the company for job listings. Found automatically and validated through the API.",
    "lever": "Public Lever Postings API (https://github.com/lever/postings-api), published by the company for job listings. Found automatically and validated through the API.",
}


def from_links(urls) -> list[tuple[str, str]]:
    """(platform, identifier) pairs found in application links, in first-seen order."""
    out, seen = [], set()
    for u in urls:
        for platform, pattern in (("greenhouse", GH_EMBED), ("greenhouse", GH_LINK), ("lever", LEVER_LINK)):
            m = pattern.search(u or "")
            if m and m.group(1).lower() not in NOT_BOARDS:
                key = (platform, m.group(1).lower())
                if key not in seen:
                    seen.add(key)
                    out.append(key)
                break
    return out


def token_for(name: str) -> str | None:
    t = re.sub(r"[^a-z0-9]", "", normalize_company(name or ""))
    return t if 2 <= len(t) <= 60 else None


def same_company(a: str, b: str) -> bool:
    x, y = re.sub(r"[^a-z0-9]", "", normalize_company(a or "")), re.sub(r"[^a-z0-9]", "", normalize_company(b or ""))
    return bool(x) and x == y


def check(client, platform: str, ident: str) -> dict:
    """{'found': bool, 'name': str|None, 'jobs': int|None}. Raises FetchError for anything but a clear answer."""
    q = urllib.parse.quote(ident, safe="")
    try:
        if platform == "greenhouse":
            board = client.get_json(GH_BOARD.format(token=q))
            jobs = client.get_json(GH_JOBS.format(token=q))
            return {"found": True, "name": (board or {}).get("name"), "jobs": len((jobs or {}).get("jobs") or [])}
        rows = client.get_json(LEVER_API.format(site=q))
        return {"found": isinstance(rows, list), "name": None, "jobs": len(rows) if isinstance(rows, list) else None}
    except FetchError as e:
        if getattr(e, "status", None) == 404:
            return {"found": False, "name": None, "jobs": None}
        raise


def discover(ctx, *, budget: int) -> dict:
    repo, client = ctx.repo, ctx.client
    counts = {"checked": 0, "found": 0, "registered": 0, "rechecked": 0, "switched_off": 0, "errors": 0}
    run_id = repo.start_run(None, "discover", "schedule")
    # 1. Re-check registered companies (pending ones first, then the longest unchecked).
    for c in repo.companies_to_check(limit=max(1, budget // 4)):
        if ctx.out_of_time() or budget <= 0:
            break
        for platform, ident in (("greenhouse", c["greenhouse_board_token"]), ("lever", c["lever_site_identifier"])):
            if not ident or budget <= 0:
                continue
            budget -= 1
            counts["rechecked"] += 1
            try:
                r = check(client, platform, ident)
            except FetchError as e:
                counts["errors"] += 1
                repo.company_checked(c["id"], status="error", note=str(e)[:300], jobs=None)
                continue
            if r["found"]:
                repo.company_checked(c["id"], status="valid", note=None, jobs=r["jobs"])
                repo.ensure_company_source(c["id"], platform, ident, c["company_name"], TERMS[platform])
            else:
                repo.company_checked(c["id"], status="not_found", note="The board no longer exists.", jobs=0)
                counts["switched_off"] += repo.switch_off_company(c["id"])
    # 2. New candidates.
    for platform, ident, name, origin in repo.board_candidates(limit=budget):
        if ctx.out_of_time() or budget <= 0:
            break
        budget -= 1
        counts["checked"] += 1
        try:
            r = check(client, platform, ident)
        except FetchError as e:
            counts["errors"] += 1
            repo.log_error(run_id, None, "discover", f"{platform}/{ident}: {e}")
            continue
        ok = r["found"] and (r["jobs"] or 0) > 0
        if ok and origin == "company name" and not same_company(r["name"] or "", name):
            ok = False                                    # the token belongs to a different company
        repo.board_checked(platform, ident, r["found"], r["name"])
        if not ok:
            continue
        counts["found"] += 1
        company = r["name"] or name or ident
        if repo.register_company(platform, ident, company, f"{origin}", r["jobs"], TERMS[platform]):
            counts["registered"] += 1
    repo.finish_run(run_id, "success" if not counts["errors"] else "partial",
                    {"fetched": counts["checked"] + counts["rechecked"], "created": counts["registered"], "closed": counts["switched_off"],
                     "errors": counts["errors"]},
                    f"Checked {counts['checked']} new boards, found {counts['found']}, registered {counts['registered']}; re-checked {counts['rechecked']}.")
    return {"discover": True, **counts}
