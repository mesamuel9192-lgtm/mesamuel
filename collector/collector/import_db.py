"""Import a job database file into SkiledJob's job database (the Employer project's jobs table).

    python -m collector.import_db <jobs.db> --companies <companies.csv> [--env-file ../server/.env.production] [--dry-run]

The file is the "US job database" (one SQLite file, jobs.db, and companies.csv): open jobs read from the public
Greenhouse, Lever and Ashby job boards of the companies in companies.csv. Most of that company list comes from the
StoreSignal ATS job boards directory (CC BY 4.0), credited on the site's Terms page.

1. Every company becomes a collector source (its public job board API), checked every INTERVAL_HOURS hours, with
   first runs spread over that time so the scheduled collector is not flooded. A board that is already a source
   keeps its own settings. Greenhouse and Lever boards also join Admin -> Job collection -> Companies.
2. Every open job in the file goes through the same steps as a collected job (collector/main.py process): US place,
   category, the Special Jobs rule of company boards (onsite, non-IT, pay up to the cap), skills, warning signs,
   duplicates. Nothing is closed by the import: a job closes when its board stops listing it at a later collector
   run, or after the "stale days" setting without being seen. Jobs are never invented or changed: the title,
   company, place, text and links are the board's own.
"""
from __future__ import annotations

import argparse
import csv
import random
import re
import sqlite3
import sys
import time

import psycopg
from datetime import datetime, timezone

from .main import build, process
from .models import RawJob
from .processing import categorize, normalize, screen
from .main import SPECIAL_ONLY_KINDS, source_pay_cap

KINDS = ("greenhouse", "lever", "ashby")
INTERVAL_HOURS = 72
ORIGIN = "job database file (StoreSignal ATS job boards directory, CC BY 4.0)"
# Companies keeps only board names its rule allows (migration employer/013: letters, digits, _ and -, 2 to 80);
# a board such as "biobus.org" keeps its source and jobs but gets no Companies entry.
COMPANY_BOARD = re.compile(r"^[A-Za-z0-9_-]{2,80}$")
TERMS = {
    "greenhouse": "Public Greenhouse Job Board API (https://developers.greenhouse.io/job-board.html), published by the company for job listings. Company from the job database file (StoreSignal ATS job boards directory, CC BY 4.0).",
    "lever": "Public Lever Postings API (https://github.com/lever/postings-api), published by the company for job listings. Company from the job database file (StoreSignal ATS job boards directory, CC BY 4.0).",
    "ashby": "Public Ashby Job Board API (https://developers.ashbyhq.com/docs/public-job-posting-api), published by the company for job listings. Company from the job database file (StoreSignal ATS job boards directory, CC BY 4.0).",
}
REMOTE = ("remote", "work from home", "anywhere")


def read_companies(path: str | None) -> dict[tuple[str, str], str]:
    out: dict[tuple[str, str], str] = {}
    if not path:
        return out
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            kind, board = (row.get("service") or "").strip().lower(), (row.get("board") or "").strip()
            if kind in KINDS and board:
                out[(kind, board)] = (row.get("company") or "").strip() or board
    return out


def pick_location(text: str | None) -> str | None:
    """'USA (Remote); San Francisco, California; New York, NY' -> the first US place that is not remote."""
    parts = [p.strip() for p in (text or "").split(";") if p.strip()]
    for p in parts:
        if any(w in p.lower() for w in REMOTE):
            continue
        loc = normalize.parse_location(RawJob(external_id="x", title="x", company="x", job_url="x", location_text=p))
        if loc["state"]:
            return p
    return text


def raw_job(row: sqlite3.Row, company: str) -> RawJob:
    posted = None
    try:
        posted = datetime.strptime(row["posted"], "%Y-%m-%d").replace(tzinfo=timezone.utc) if row["posted"] else None
    except ValueError:
        pass
    return RawJob(external_id=str(row["board_job_id"]), title=row["title"] or "", company=company or row["company"] or "",
                  job_url=row["job_link"], apply_url=row["job_link"], description_text=row["description"],
                  location_text=pick_location(row["location"]), posted_at=posted)


def ensure_source(repo, kind: str, board: str, company: str, has_jobs: bool) -> dict:
    """The board's source (created if new, spread over the first INTERVAL_HOURS hours), and its Companies entry."""
    db = repo.db
    with db.transaction():
        with db.cursor() as cur:
            cur.execute(
                """INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, interval_hours, next_run_at)
                   VALUES (%s, %s, %s, jsonb_build_object('company', %s::text, 'specialOnly', true, 'imported', 'job-database'), %s, true, %s,
                           now() + make_interval(secs => %s))
                   ON CONFLICT (kind, identifier) DO NOTHING""",
                (company[:120] if len(company) >= 2 else board, kind, board, company, TERMS[kind], INTERVAL_HOURS,
                 random.uniform(0, INTERVAL_HOURS * 3600)))
            src = cur.execute("SELECT * FROM job_sources WHERE kind=%s AND identifier=%s", (kind, board)).fetchone()
            if kind in ("greenhouse", "lever") and COMPANY_BOARD.match(board):
                col, sid = ("greenhouse_board_token", "greenhouse_source_id") if kind == "greenhouse" else ("lever_site_identifier", "lever_source_id")
                if not cur.execute(f"SELECT 1 FROM companies WHERE lower({col}) = lower(%s)", (board,)).fetchone():
                    cur.execute(
                        f"""INSERT INTO companies (company_name, {col}, source_type, discovered_from, check_status, last_checked_at, {sid})
                            VALUES (%s, %s, 'discovered', %s, %s, CASE WHEN %s THEN now() END, %s) ON CONFLICT DO NOTHING""",
                        ((company or board)[:160], board, ORIGIN, "valid" if has_jobs else "pending", has_jobs, src["id"]))
    return src


def would_keep(ctx, source, raw, categories, cfg) -> str:
    """Dry run: what process() would do with the job, without writing anything."""
    job = normalize.normalize(raw, max_age_days=int(cfg.get("max_age_days", 60)), complete=False)
    if not job.title or not job.external_id:
        return "no title"
    if job.country != "US" or not job.state:
        return "not a US place"
    job.category = categorize.categorize(job.title, job.description, categories, None)
    job.care_category = categorize.care_category(job.title, job.description, job.category)
    if source["kind"] in SPECIAL_ONLY_KINDS or (source.get("config") or {}).get("specialOnly"):
        if screen.outside_special(job, pay_cap=source_pay_cap(source, cfg)):
            return "outside Special Jobs (remote, IT, no category or pay above the cap)"
    return "kept"


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="collector.import_db")
    p.add_argument("db", help="jobs.db")
    p.add_argument("--companies", help="companies.csv (service,board,company)")
    p.add_argument("--env-file")
    p.add_argument("--dry-run", action="store_true", help="count what would be saved; write nothing")
    p.add_argument("--limit", type=int, help="only the first N boards (for a trial)")
    p.add_argument("--start", type=int, default=1, help="continue from board N (1 = the first); boards before it are left as they are")
    a = p.parse_args(argv)

    lite = sqlite3.connect(f"file:{a.db}?mode=ro", uri=True)
    lite.row_factory = sqlite3.Row
    companies = read_companies(a.companies)
    by_board: dict[tuple[str, str], list] = {}
    for row in lite.execute("SELECT * FROM jobs WHERE is_open = 1 AND service IN ('greenhouse','lever','ashby') ORDER BY service, board, id"):
        by_board.setdefault((row["service"], row["board"]), []).append(row)
    boards = sorted(set(companies) | set(by_board))
    if a.limit:
        boards = boards[: a.limit]
    print(f"{len(boards)} company boards, {sum(len(by_board.get(b, [])) for b in boards)} open jobs in the file")

    ctx = build(a.env_file)
    cfg, categories = ctx.repo.settings(), ctx.repo.categories()

    def import_board(kind, board, company, rows) -> dict:
        """Save one board's jobs; returns its counts. Saving a board twice changes nothing (jobs are matched by id)."""
        counts = {k: 0 for k in total}
        source = ensure_source(ctx.repo, kind, board, company, bool(rows))
        if rows and source["enabled"]:
            counts["fetched"] = len(rows)
            run_id = ctx.repo.start_run(source["id"], "collect", "manual")
            seen: set[str] = set()
            for row in rows:
                try:
                    process(ctx, source, raw_job(row, company), categories=categories, cfg=cfg, counts=counts, run_id=run_id, seen=seen, complete=False)
                except psycopg.OperationalError:
                    raise   # the connection is gone: the whole board is tried again on a new one
                except Exception as e:  # one bad listing must not stop the rest
                    counts["errors"] += 1
                    ctx.repo.log_error(run_id, source["id"], "save", f"{type(e).__name__}: {e}", row["board_job_id"])
            ctx.repo.finish_run(run_id, "success" if not counts["errors"] else "partial", counts,
                                f"Imported from the job database file: {counts['created']} new, {counts['updated']} updated, {counts['duplicates']} duplicates, {counts['skipped']} not for this board")
        return counts

    total = {k: 0 for k in ("fetched", "created", "updated", "unchanged", "duplicates", "skipped", "held", "closed", "errors")}
    why: dict[str, int] = {}
    started = time.monotonic()
    for i, (kind, board) in enumerate(boards, 1):
        if i < a.start:
            continue
        company = companies.get((kind, board)) or (by_board.get((kind, board)) or [{"company": board}])[0]["company"] or board
        rows = by_board.get((kind, board), [])
        if a.dry_run:
            fake = {"id": None, "kind": kind, "config": {"specialOnly": True}, "requires_review": False}
            for row in rows:
                r = would_keep(ctx, fake, raw_job(row, company), categories, cfg)
                why[r] = why.get(r, 0) + 1
        else:
            # A long import outlives database connections: when one drops, reconnect (waiting longer each time) and
            # do the board again. After 5 tries it stops, saying where to continue (--start).
            for attempt in range(1, 6):
                try:
                    counts = import_board(kind, board, company, rows)
                    break
                except psycopg.OperationalError as e:
                    if attempt == 5:
                        print(f"stopped at board {i} ({kind}/{board}): {e}. Continue with --start {i}", flush=True)
                        raise
                    wait = 15 * attempt
                    print(f"  connection lost at board {i}; reconnecting in {wait}s (try {attempt + 1} of 5)", flush=True)
                    time.sleep(wait)
                    ctx = build(a.env_file)
            for k in total:
                total[k] += counts[k]
        if i % 250 == 0 or i == len(boards):
            print(f"  {i}/{len(boards)} boards, {time.monotonic() - started:.0f}s", (why if a.dry_run else {k: v for k, v in total.items() if v}), flush=True)
    print("done", why if a.dry_run else total)
    return 0


if __name__ == "__main__":
    sys.exit(main())
