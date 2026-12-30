"""SkiledJob job collector.

    python -m collector.main run [--source ID] [--force] [--no-verify]   collect from due sources, then verify
    python -m collector.main verify                                     only the availability checks
    python -m collector.main sources                                    list the configured sources

Runs on a schedule (GitHub Actions, .github/workflows/collector.yml). Sources, settings and results live in the
Employer project and are managed in the Admin app (Admin → Job collection).
"""
from __future__ import annotations

import argparse
import re

import psycopg
import sys
import time
from dataclasses import dataclass, field

from . import config as config_mod
from . import discovery
from .database.job_repository import JobRepository
from .database.supabase_client import connect
from .http import FetchError, PoliteClient
from .processing import categorize, extract_skills, normalize, requirements, screen
from .processing.deduplicate import decide
from .processing.verify_jobs import backoff_hours, check_page
from .sources import fetch as fetch_source
from .sources.common import SourceError


# Sources that only ever feed Special Jobs (US, onsite, non-IT, pay up to the cap), whatever their config says.
SPECIAL_ONLY_KINDS = ("smartrecruiters", "remoteok", "arbeitnow")


QUIET_BOARD_HOURS = 168
BOARD_KINDS = ("greenhouse", "lever", "ashby", "smartrecruiters", "workable", "teamtailor", "pinpoint")


def is_quiet(ctx, source: dict, counts: dict) -> bool:
    """A company job board that gave nothing to show in this run and has no live listings."""
    if source["kind"] not in BOARD_KINDS:
        return False
    if any(counts[k] for k in ("created", "updated", "unchanged", "held", "duplicates")):
        return False
    return not ctx.repo.db.execute("SELECT 1 FROM jobs WHERE source_id=%s AND status='published' LIMIT 1", (source["id"],)).fetchone()


def source_pay_cap(source: dict, cfg: dict) -> float:
    """The source's own pay cap ($/hour, config "payCap", 10 to 200), else the global Special Jobs cap."""
    try:
        own = float((source.get("config") or {}).get("payCap"))
        if 10 <= own <= 200:
            return own
    except (TypeError, ValueError):
        pass
    return float(cfg.get("special_pay_cap", 25))


@dataclass
class Context:
    settings: config_mod.Settings
    repo: JobRepository
    client: PoliteClient
    started: float = field(default_factory=time.monotonic)

    def out_of_time(self, grace: float = 0.0) -> bool:
        return time.monotonic() - self.started > self.settings.max_runtime + grace


def process(ctx: Context, source: dict, raw, *, categories, cfg, counts, run_id, seen, complete=True) -> None:
    """One listing: normalize, place, categorize, skills, screen, dedupe, save."""
    job = normalize.normalize(raw, max_age_days=int(cfg.get("max_age_days", 60)), complete=complete)
    if not job.title or not job.external_id:
        counts["skipped"] += 1
        return
    seen.add(job.external_id)
    if job.country != "US" or not job.state:
        counts["skipped"] += 1         # remote-only or outside the US: this board is for local work
        return
    place = ctx.repo.place(job.city, job.state, job.zip)
    # A city that is not in the ZIP list (a neighbourhood, a township): the listing is kept, without a location and
    # held for review, with the city and state as written. An admin picks the ZIP when approving it (then it is on the map).
    no_zip = None if place else f"No ZIP code found for {job.city or 'an unnamed city'}, {job.state}"
    if place:
        job.city, job.state, job.zip = place["city"], place["state"], place["zip"]
    job.category = categorize.categorize(job.title, job.description, categories, (source.get("config") or {}).get("category"))
    job.care_category = categorize.care_category(job.title, job.description, job.category)
    # Special-Jobs-only sources (SmartRecruiters always; others with config "specialOnly"): keep US, onsite, non-IT
    # work paying up to the cap. Jobs without pay are kept and shown apart on the site. A source can set its own cap
    # ("payCap", in $/hour) for skilled work such as technicians and clinic staff.
    if source["kind"] in SPECIAL_ONLY_KINDS or (source.get("config") or {}).get("specialOnly"):
        if screen.outside_special(job, pay_cap=source_pay_cap(source, cfg)) or (
                (source.get("config") or {}).get("skilledOnly") and screen.not_skilled(job.title)):
            counts["skipped"] += 1
            return
    job.skills, job.preferred_skills, job.certifications = extract_skills.extract(job.title, job.description)
    req = requirements.detect(job.title, job.description)
    job.experience_required, job.education_required = req["experience_required"], req["education_required"]
    job.entry_level, job.skilled_trade = req["entry_level"], req["skilled_trade"]
    currency = str((getattr(raw, "extra", None) or {}).get("currency") or "USD").upper()
    job.salary_currency = currency if re.fullmatch(r"[A-Z]{3}", currency) else "USD"
    job.suspicious_reasons = screen.reasons(job, source_kind=source["kind"])
    job.content_hash = normalize.content_hash(job)

    existing = ctx.repo.by_external(source["id"], job.external_id)
    d = decide(job, existing=existing,
               same_url=None if existing else ctx.repo.by_url(job.original_job_url, exclude_source=source["id"]),
               candidates=[] if existing else ctx.repo.candidates(job, exclude_source=source["id"]))
    if d.kind == "update":
        changed = ctx.repo.update(d.job_id, job, place, existing)
        counts["updated" if changed else "unchanged"] += 1
    elif d.kind == "duplicate":
        ctx.repo.record_duplicate(source["id"], job, d.job_id, d.rule, d.similarity)
        counts["duplicates"] += 1
    else:
        held = bool(no_zip) or screen.hold_for_review(job, moderation=cfg.get("moderation", "suspicious"), source_requires_review=source["requires_review"])
        if no_zip:
            job.suspicious_reasons = [no_zip + "; choose the ZIP code when you approve it", *job.suspicious_reasons]
        ctx.repo.create(source["id"], job, place, held=held)
        counts["created"] += 1
        if held:
            counts["held"] += 1


def collect(ctx: Context, source: dict, *, trigger: str) -> dict:
    cfg = ctx.repo.settings()
    categories = ctx.repo.categories()
    counts = {k: 0 for k in ("fetched", "created", "updated", "unchanged", "duplicates", "skipped", "held", "closed", "errors")}
    run_id = ctx.repo.start_run(source["id"], "collect", trigger)
    try:
        result = fetch_source(source, ctx.client, ctx)
    except (FetchError, SourceError) as e:
        counts["errors"] += 1
        ctx.repo.log_error(run_id, source["id"], "fetch", str(e))
        failures = source["consecutive_failures"] + 1
        ctx.repo.source_done(source, ok=False, error=str(e), next_in_hours=backoff_hours(source["interval_hours"], failures))
        ctx.repo.finish_run(run_id, "failed", counts, str(e))
        return {"source": source["name"], "status": "failed", "error": str(e)}
    counts["fetched"] = len(result.jobs)
    seen: set[str] = set()
    stopped = False
    # A fair share per source: a board with thousands of listings saves for at most source_slice seconds, then the run
    # moves on to the other sources and this one carries on first at the next run (before, one large board could use a
    # whole run, run after run, and the sources after it were never collected).
    slice_ends = time.monotonic() + ctx.settings.source_slice
    for raw in result.jobs:
        if time.monotonic() > slice_ends:
            stopped = True
            break
        # A long source (e.g. USAJOBS) must not run past the time budget: stop, keep what was saved, and resume at
        # the next run. A list that was not fully processed never closes anything. A list that is already downloaded
        # gets a short grace period, so a source whose download ends near the limit still saves its jobs (before,
        # such a source saved nothing, run after run).
        if ctx.out_of_time(grace=ctx.settings.process_grace):
            stopped = True
            break
        try:
            process(ctx, source, raw, categories=categories, cfg=cfg, counts=counts, run_id=run_id, seen=seen, complete=result.complete)
        except psycopg.OperationalError:
            # The database closed the connection: open it again and save this listing once more (before, the run
            # stopped here and the sources after it waited for the next run).
            if not ctx.repo.reconnect():
                raise
            try:
                process(ctx, source, raw, categories=categories, cfg=cfg, counts=counts, run_id=run_id, seen=seen, complete=result.complete)
            except Exception as e:
                counts["errors"] += 1
                ctx.repo.log_error(run_id, source["id"], "save", f"{type(e).__name__}: {e}", getattr(raw, "external_id", None))
        except Exception as e:  # one bad listing must not stop the rest
            counts["errors"] += 1
            ctx.repo.log_error(run_id, source["id"], "save", f"{type(e).__name__}: {e}", getattr(raw, "external_id", None))
    # Only a complete, successful list can say which jobs have closed. An empty list from a board that had jobs is
    # treated as suspicious (an outage or a changed board name), not as "everything closed".
    if stopped:
        result.notes.append(f"Stopped for the time budget after {sum(counts[k] for k in ('created', 'updated', 'unchanged', 'duplicates', 'skipped'))} of {len(result.jobs)} listings; the rest are processed at the next run.")
    elif result.complete and (result.jobs or not ctx.repo.db.execute(
            "SELECT 1 FROM jobs WHERE source_id=%s AND status='published' LIMIT 1", (source["id"],)).fetchone()):
        counts["closed"] = ctx.repo.close_missing(source["id"], seen)
    elif result.complete:
        ctx.repo.log_error(run_id, source["id"], "verify", "The source returned no jobs; open listings were kept until the next run.")
    status = "success" if not counts["errors"] and not stopped else "partial"
    # Stopped part-way: due again at once, so the next run starts with it instead of after the sources due before it.
    next_in = 0 if stopped else (result.retry_in_hours if result.retry_in_hours is not None else source["interval_hours"])
    # A company board with nothing to show (no jobs, or none that fit Special Jobs) waits longer before its next check
    # ("quiet_board_hours", default 7 days), so the hourly run spends its time on boards that do have jobs.
    if not stopped and is_quiet(ctx, source, counts):
        next_in = max(next_in, float(cfg.get("quiet_board_hours", QUIET_BOARD_HOURS)))
        result.notes.append(f"Nothing to show from this board; next check in {next_in / 24:g} days.")
    ctx.repo.source_done(source, ok=True, error=None, next_in_hours=next_in)
    ctx.repo.finish_run(run_id, status, counts, "; ".join(result.notes) or None)
    return {"source": source["name"], "status": status, **counts}


def verify(ctx: Context, *, trigger: str) -> dict:
    cfg = ctx.repo.settings()
    counts = {k: 0 for k in ("fetched", "created", "updated", "unchanged", "duplicates", "skipped", "held", "closed", "errors")}
    run_id = ctx.repo.start_run(None, "verify", trigger)
    counts["closed"] += ctx.repo.expire_stale(int(cfg.get("stale_days", 21)))
    for row in ctx.repo.to_check(int(cfg.get("verify_batch", 150))):
        if ctx.out_of_time():
            break
        c = check_page(ctx.client, row["application_url"])
        counts["fetched"] += 1
        ctx.repo.mark_checked(row["id"], c.status, c.note, c.image)
        if c.status == "closed":
            counts["closed"] += 1
        elif c.status == "unknown":
            counts["skipped"] += 1
    ctx.repo.finish_run(run_id, "success", counts, None)
    return {"verify": True, **counts}


def build(env_file: str | None = None, client: PoliteClient | None = None) -> Context:
    s = config_mod.load(env_file)
    opener = lambda: (connect(s.employer_db_url), connect(s.website_db_url, readonly=True))  # noqa: E731
    repo = JobRepository(*opener(), opener=opener)
    return Context(s, repo, client or PoliteClient(s.user_agent, timeout=s.http_timeout, min_interval=s.min_host_interval))


def run(ctx: Context, *, source_id: int | None = None, force: bool = False, do_verify: bool = True) -> list[dict]:
    cfg = ctx.repo.settings()
    if not cfg.get("enabled", True) and not source_id:
        return [{"skipped": "collection is switched off in Admin → Job collection"}]
    requested = bool(cfg.get("run_requested_at"))
    ctx.repo.close_interrupted_runs()
    trigger = "manual" if (force or source_id or requested) else "schedule"
    out = []
    for source in ctx.repo.sources(due_only=not force, source_id=source_id):
        if ctx.out_of_time():
            out.append({"stopped": "time budget"})
            break
        try:
            out.append(collect(ctx, source, trigger=trigger))
        except psycopg.OperationalError as e:
            # Lost outside a listing (starting or finishing the source): reconnect and go on with the next source.
            # Its run is closed as interrupted at the next start (close_interrupted_runs), and it stays due.
            if not ctx.repo.reconnect():
                raise
            out.append({"source": source["name"], "status": "interrupted", "error": f"database connection lost, reconnected: {e}"})
    if requested:
        ctx.repo.clear_run_request()
    if cfg.get("discovery", True) and not ctx.out_of_time():
        try:
            out.append(discovery.discover(ctx, budget=max(0, min(200, int(cfg.get("discovery_checks") or 40)))))
        except Exception as e:  # discovery must never stop collection or verification
            out.append({"discover": False, "error": f"{type(e).__name__}: {e}"})
    # Listings collected before the requirement flags existed get them once.
    if int(cfg.get("requirements_version") or 0) < requirements.VERSION and not ctx.out_of_time():
        out.append({"requirements_backfill": recategorize(ctx)})
        ctx.repo.set_setting("requirements_version", requirements.VERSION)
    if do_verify and not ctx.out_of_time():
        out.append(verify(ctx, trigger=trigger))
    return out


def recategorize(ctx) -> dict:
    """Sort collected listings again after the categories or their keywords change (Admin → Job collection → Categories)."""
    cats = ctx.repo.categories()
    changed, seen = 0, 0
    for j in ctx.repo.listings_for_recategorize():
        seen += 1
        ctx.repo.set_requirements(j["id"], requirements.detect(j["title"], j["description"] or ""))
        cat = categorize.categorize(j["title"], j["description"] or "", cats, j["default_category"])
        care = categorize.care_category(j["title"], j["description"] or "", cat)
        if cat != j["category"] or care != j["care_category"]:
            ctx.repo.set_category(j["id"], cat, care)
            changed += 1
    return {"listings": seen, "changed": changed}


def waiting(ctx: Context) -> int:
    """How many sources are due now (0 while collection is switched off in Admin). The workflow starts the next run
    straight away while this is above 0, so a backlog is worked through instead of waiting for GitHub's schedule."""
    if not ctx.repo.settings().get("enabled", True):
        return 0
    return len(ctx.repo.sources(due_only=True))


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="collector")
    p.add_argument("command", choices=["run", "verify", "sources", "recategorize", "due"])
    p.add_argument("--source", type=int)
    p.add_argument("--force", action="store_true", help="collect every enabled source now, due or not")
    p.add_argument("--no-verify", action="store_true")
    p.add_argument("--env-file")
    a = p.parse_args(argv)
    ctx = build(a.env_file)
    if a.command == "sources":
        for s in ctx.repo.sources(due_only=False, listing=True):
            print(f"{s['id']:>4}  {s['kind']:<15} {s['name']:<30} next {s['next_run_at']:%Y-%m-%d %H:%M}  failures {s['consecutive_failures']}")
        return 0
    if a.command == "due":
        print(waiting(ctx))
        return 0
    if a.command == "recategorize":
        print(recategorize(ctx))
        return 0
    results = verify(ctx, trigger="manual") if a.command == "verify" else run(ctx, source_id=a.source, force=a.force, do_verify=not a.no_verify)
    for r in results if isinstance(results, list) else [results]:
        print(r)
    failed = [r for r in (results if isinstance(results, list) else []) if r.get("status") == "failed"]
    print(f"requests: {ctx.client.requests}")
    return 1 if failed and len(failed) == len([r for r in results if "status" in r]) else 0


if __name__ == "__main__":
    sys.exit(main())
