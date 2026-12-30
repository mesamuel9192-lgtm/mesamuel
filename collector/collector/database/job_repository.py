"""All database work for the collector (Employer project, plus ZIP lookups in the Website project)."""
from __future__ import annotations

import json
import time

import psycopg


from ..models import NormalizedJob
from ..processing.normalize import normalize_title, normalize_url


ALIASES = {("new york city", "NY"): "New York", ("nyc", "NY"): "New York", ("manhattan", "NY"): "New York",
           ("washington dc", "DC"): "Washington", ("washington d.c.", "DC"): "Washington", ("la", "CA"): "Los Angeles",
           ("sf", "CA"): "San Francisco", ("philly", "PA"): "Philadelphia"}


def _alias(city: str, state: str) -> str:
    return ALIASES.get((city.lower().strip(), state), city)


def _variants(city: str) -> list[str]:
    """St. Louis / Saint Louis / St Louis, Ft. Worth / Fort Worth."""
    out = []
    for short, long in (("st. ", "saint "), ("st ", "saint "), ("ft. ", "fort "), ("mt. ", "mount ")):
        low = city.lower()
        if low.startswith(short):
            out.append(long + city[len(short):])
        if low.startswith(long):
            out.append(short + city[len(long):])
    return out


class JobRepository:
    def __init__(self, employer, website, opener=None):
        self.db = employer
        self.web = website
        self._open = opener   # returns fresh (employer, website) connections; None = no reconnecting
        self._places: dict[tuple, dict | None] = {}
        self.reconnects = 0

    def reconnect(self, tries: int = 5, wait: float = 15.0) -> bool:
        """The database closed the connection (a long run, a restart, a network drop): open both connections again,
        waiting a little longer before each try. False when there is no opener or every try failed."""
        if not self._open:
            return False
        for old in (self.db, self.web):
            try:
                old.close()
            except Exception:
                pass
        for attempt in range(1, tries + 1):
            try:
                self.db, self.web = self._open()
                self.reconnects += 1
                return True
            except psycopg.OperationalError:
                if attempt < tries:
                    time.sleep(wait * attempt)
        return False

    # ---------- settings and sources ----------
    def settings(self) -> dict:
        row = self.db.execute("SELECT value FROM collection_settings WHERE key='collection'").fetchone()
        return (row or {}).get("value") or {}

    def clear_run_request(self) -> None:
        self.db.execute("UPDATE collection_settings SET value = jsonb_set(value, '{run_requested_at}', 'null') WHERE key='collection'")

    def categories(self) -> list[dict]:
        return self.db.execute("SELECT slug, name, keywords, enabled, sort FROM job_categories ORDER BY sort").fetchall()

    def listings_for_recategorize(self) -> list[dict]:
        """Collected listings that are still listed or waiting for review, with their source's usual category."""
        return self.db.execute(
            """SELECT j.id, j.title, j.description, j.category, j.care_category, s.config->>'category' AS default_category
                 FROM jobs j JOIN job_sources s ON s.id = j.source_id
                WHERE j.source_type = 'aggregated' AND j.status IN ('published', 'pending_approval')
                  AND s.kind <> 'xml_feed'""").fetchall()  # the CareJobs.Now feed is imported by the Node backend

    def set_requirements(self, job_id, req: dict) -> None:
        self.db.execute(
            """UPDATE jobs SET experience_required=%(experience_required)s, education_required=%(education_required)s,
                   entry_level=%(entry_level)s, skilled_trade=%(skilled_trade)s WHERE id=%(id)s""", {**req, "id": job_id})

    def set_setting(self, key: str, value) -> None:
        self.db.execute("UPDATE collection_settings SET value = jsonb_set(value, %s, %s::jsonb) WHERE key='collection'",
                        ("{" + key + "}", json.dumps(value)))

    def set_category(self, job_id, category: str | None, care_category: str) -> None:
        self.db.execute("UPDATE jobs SET category=%s, care_category=%s, updated_at=now() WHERE id=%s", (category, care_category, job_id))

    def sources(self, *, due_only: bool, source_id: int | None = None, listing: bool = False) -> list[dict]:
        # The CareJobs.Now feed is imported by the Node backend (careFeed.js); extension sources upload to it (routes/ingest.js).
        where = ["enabled", "kind NOT IN ('xml_feed', 'extension')"]
        params: list = []
        if source_id:
            where.append("id = %s")
            params.append(source_id)
        elif due_only:
            where.append("next_run_at <= now()")
        elif not listing:
            # "Collect all now" still leaves failing sources alone until their backoff ends.
            where.append("(consecutive_failures = 0 OR next_run_at <= now())")
        return self.db.execute(f"SELECT * FROM job_sources WHERE {' AND '.join(where)} ORDER BY next_run_at, id", params).fetchall()

    def source_done(self, source: dict, *, ok: bool, error: str | None, next_in_hours: float) -> None:
        self.db.execute(
            """UPDATE job_sources SET last_run_at=now(), last_success_at = CASE WHEN %s THEN now() ELSE last_success_at END,
                   consecutive_failures = CASE WHEN %s THEN 0 ELSE consecutive_failures + 1 END,
                   last_error = %s, next_run_at = now() + make_interval(secs => %s), updated_at=now()
                 WHERE id=%s""",
            (ok, ok, (error or None) and error[:1000], next_in_hours * 3600, source["id"]))

    # ---------- runs ----------
    def start_run(self, source_id: int | None, kind: str, trigger: str) -> int:
        return self.db.execute("INSERT INTO collection_runs (source_id, kind, trigger) VALUES (%s,%s,%s) RETURNING id",
                               (source_id, kind, trigger)).fetchone()["id"]

    def close_interrupted_runs(self) -> int:
        """Runs still 'running' after 2 hours were cut off (job timeout, lost connection): mark them failed."""
        return len(self.db.execute(
            """UPDATE collection_runs SET status='failed', finished_at=now(),
                   message=coalesce(message || ' ', '') || 'Interrupted before it finished (time limit or lost connection); the source runs again.'
                 WHERE status='running' AND started_at < now() - interval '2 hours' RETURNING id""").fetchall())

    def finish_run(self, run_id: int, status: str, counts: dict, message: str | None) -> None:
        cols = ["fetched", "created", "updated", "unchanged", "duplicates", "skipped", "held", "closed", "errors"]
        sets = ", ".join(f"{c}=%s" for c in cols)
        self.db.execute(f"UPDATE collection_runs SET status=%s, finished_at=now(), message=%s, {sets} WHERE id=%s",
                        [status, (message or None) and message[:2000], *[int(counts.get(c, 0)) for c in cols], run_id])

    def log_error(self, run_id: int | None, source_id: int | None, stage: str, message: str, external_id: str | None = None) -> None:
        self.db.execute("INSERT INTO collection_errors (run_id, source_id, stage, external_identifier, message) VALUES (%s,%s,%s,%s,%s)",
                        (run_id, source_id, stage, external_id, str(message)[:2000]))

    # ---------- company discovery (discovery.py) ----------
    def board_candidates(self, *, limit: int) -> list[tuple[str, str, str | None, str]]:
        """(platform, identifier, company name, where it came from), new identifiers only: links first, then names."""
        from ..discovery import from_links, token_for
        known = set()
        for r in self.db.execute("SELECT lower(greenhouse_board_token) g, lower(lever_site_identifier) l FROM companies").fetchall():
            if r["g"]: known.add(("greenhouse", r["g"]))
            if r["l"]: known.add(("lever", r["l"]))
        for r in self.db.execute("SELECT kind, lower(identifier) i FROM job_sources WHERE kind IN ('greenhouse','lever')").fetchall():
            known.add((r["kind"], r["i"]))
        for r in self.db.execute("SELECT platform, lower(identifier) i FROM company_board_checks WHERE checked_at > now() - interval '30 days'").fetchall():
            known.add((r["platform"], r["i"]))
        out, seen = [], set(known)
        rows = self.db.execute(
            """SELECT j.application_url, j.original_job_url, j.company_name, s.name AS source_name
                 FROM jobs j JOIN job_sources s ON s.id = j.source_id
                WHERE j.source_type='aggregated' AND s.kind NOT IN ('greenhouse','lever')
                  AND (j.application_url ~* '(greenhouse\\.io|lever\\.co)' OR j.original_job_url ~* '(greenhouse\\.io|lever\\.co)')
                ORDER BY j.created_at DESC LIMIT 5000""").fetchall()
        for r in rows:
            for key in from_links([r["application_url"], r["original_job_url"]]):
                if key not in seen:
                    seen.add(key)
                    out.append((key[0], key[1], r["company_name"], f"application link on {r['source_name']}"))
        names = self.db.execute(
            """SELECT j.company_name, count(*) n FROM jobs j JOIN job_sources s ON s.id = j.source_id
                WHERE j.source_type='aggregated' AND j.status='published' AND s.kind NOT IN ('greenhouse','lever','ashby','smartrecruiters','workable','teamtailor','pinpoint')
                  AND j.company_name NOT ILIKE '%%not named%%'
                GROUP BY j.company_name ORDER BY n DESC LIMIT 1000""").fetchall()
        for r in names:
            t = token_for(r["company_name"])
            if t and ("greenhouse", t) not in seen:
                seen.add(("greenhouse", t))
                out.append(("greenhouse", t, r["company_name"], "company name"))
        return out[:limit]

    def board_checked(self, platform: str, ident: str, found: bool, name: str | None) -> None:
        self.db.execute(
            """INSERT INTO company_board_checks (platform, identifier, found, board_name) VALUES (%s, lower(%s), %s, %s)
               ON CONFLICT (platform, identifier) DO UPDATE SET found=EXCLUDED.found, board_name=EXCLUDED.board_name, checked_at=now()""",
            (platform, ident, found, (name or "")[:160] or None))

    def _source_for(self, cur, platform: str, ident: str, company: str, terms: str) -> int:
        row = cur.execute(
            """INSERT INTO job_sources (name, kind, identifier, config, terms_note, enabled, interval_hours)
               VALUES (%s, %s, %s, jsonb_build_object('company', %s::text, 'specialOnly', true, 'discovered', true), %s, true, 24)
               ON CONFLICT (kind, identifier) DO UPDATE SET updated_at=now() RETURNING id""",
            (company[:120] if len(company) >= 2 else ident, platform, ident, company, terms)).fetchone()
        return row["id"]

    def register_company(self, platform: str, ident: str, company: str, origin: str, jobs: int | None, terms: str) -> bool:
        """A validated board joins the registry and becomes a source. False if it was already there."""
        col, src = ("greenhouse_board_token", "greenhouse_source_id") if platform == "greenhouse" else ("lever_site_identifier", "lever_source_id")
        with self.db.transaction():
            with self.db.cursor() as cur:
                if cur.execute(f"SELECT 1 FROM companies WHERE lower({col}) = lower(%s)", (ident,)).fetchone():
                    return False
                sid = self._source_for(cur, platform, ident, company, terms)
                cur.execute(
                    f"""INSERT INTO companies (company_name, {col}, source_type, discovered_from, check_status, open_jobs, last_checked_at, {src})
                        VALUES (%s, %s, 'discovered', %s, 'valid', %s, now(), %s)""",
                    (company[:160], ident, origin[:200], jobs, sid))
        return True

    def companies_to_check(self, *, limit: int) -> list[dict]:
        return self.db.execute(
            """SELECT id, company_name, greenhouse_board_token, lever_site_identifier FROM companies
                WHERE is_active AND (check_status = 'pending' OR last_checked_at IS NULL OR last_checked_at < now() - interval '7 days')
                ORDER BY check_status = 'pending' DESC, last_checked_at NULLS FIRST LIMIT %s""", (limit,)).fetchall()

    def company_checked(self, company_id: int, *, status: str, note: str | None, jobs: int | None) -> None:
        self.db.execute("UPDATE companies SET check_status=%s, check_note=%s, open_jobs=coalesce(%s, open_jobs), last_checked_at=now() WHERE id=%s",
                        (status, note, jobs, company_id))

    def ensure_company_source(self, company_id: int, platform: str, ident: str, company: str, terms: str) -> None:
        """A valid registered company (e.g. added by an admin) is collected as a source."""
        src = "greenhouse_source_id" if platform == "greenhouse" else "lever_source_id"
        with self.db.transaction():
            with self.db.cursor() as cur:
                row = cur.execute(f"SELECT {src} AS sid FROM companies WHERE id=%s", (company_id,)).fetchone()
                if row and row["sid"]:
                    return
                sid = self._source_for(cur, platform, ident, company, terms)
                cur.execute(f"UPDATE companies SET {src}=%s WHERE id=%s", (sid, company_id))

    def switch_off_company(self, company_id: int) -> int:
        """The board is gone: stop collecting it (its listings close at their next check). Never deletes."""
        rows = self.db.execute(
            """UPDATE job_sources SET enabled=false, last_error='The job board no longer exists (company registry check).', updated_at=now()
                WHERE id IN (SELECT greenhouse_source_id FROM companies WHERE id=%s UNION SELECT lever_source_id FROM companies WHERE id=%s)
                  AND enabled RETURNING id""", (company_id, company_id)).fetchall()
        self.db.execute("UPDATE companies SET is_active=false WHERE id=%s", (company_id,))
        return len(rows)

    # ---------- metered APIs ----------
    def reserved_api(self, api: str) -> int:
        """Requests a day set aside for the other enabled sources of the same API ("jooble:mountain-west")."""
        row = self.db.execute(
            """SELECT coalesce(sum(least(greatest(coalesce((config->>'dailyRequests')::int, 20), 0), 1000)), 0)::int AS n
                 FROM job_sources WHERE kind='authorized_api' AND enabled AND identifier LIKE %s""", (api + ":%",)).fetchone()
        return int((row or {}).get("n") or 0)

    def spend_api(self, api: str, budget: int) -> bool:
        """Count one request against today's (UTC) budget; False when it is used up."""
        row = self.db.execute(
            """INSERT INTO collection_api_usage (api, day, requests) VALUES (%s, (now() AT TIME ZONE 'utc')::date, 1)
               ON CONFLICT (api, day) DO UPDATE SET requests = collection_api_usage.requests + 1
                 WHERE collection_api_usage.requests < %s
               RETURNING requests""", (api, budget)).fetchone()
        return row is not None

    # ---------- Apify runs (sources/apify.py) ----------
    def apify_pending(self, source_id: int) -> dict | None:
        """The Apify run this source started and has not imported yet."""
        return self.db.execute("SELECT run_id, dataset_id, started_at FROM apify_runs WHERE source_id=%s", (source_id,)).fetchone()

    def apify_save(self, source_id: int, run_id: str, dataset_id: str | None) -> None:
        self.db.execute(
            """INSERT INTO apify_runs (source_id, run_id, dataset_id) VALUES (%s,%s,%s)
               ON CONFLICT (source_id) DO UPDATE SET run_id=EXCLUDED.run_id, dataset_id=EXCLUDED.dataset_id, started_at=now()""",
            (source_id, run_id, dataset_id))

    def apify_clear(self, source_id: int) -> None:
        self.db.execute("DELETE FROM apify_runs WHERE source_id=%s", (source_id,))

    # ---------- places (Website project) ----------
    def zip_places(self, zips: list[str]) -> dict:
        rows = self.web.execute("SELECT zip, city, state, lat, lng FROM zip_codes WHERE zip = ANY(%s)", (list(zips),)).fetchall()
        return {r["zip"]: r for r in rows}

    def place(self, city: str | None, state: str | None, zip_code: str | None) -> dict | None:
        """The ZIP centre for a listing: its own ZIP if known, else the most central ZIP of its city."""
        key = (city or "").lower(), state, zip_code
        if key in self._places:
            return self._places[key]
        found = None
        if zip_code:
            found = self.web.execute("SELECT zip, city, state, lat, lng FROM zip_codes WHERE zip=%s", (zip_code,)).fetchone()
        for name in ([_alias(city, state)] + _variants(_alias(city, state))) if city and state and not found else []:
            found = self.web.execute(
                """WITH c AS (SELECT zip, city, state, lat, lng FROM zip_codes WHERE lower(city)=lower(%s) AND state=%s),
                        m AS (SELECT avg(lat) AS lat, avg(lng) AS lng FROM c)
                   SELECT c.* FROM c, m ORDER BY (c.lat-m.lat)^2 + (c.lng-m.lng)^2 LIMIT 1""", (name, state)).fetchone()
            if found:
                break
        self._places[key] = found
        return found

    # ---------- jobs ----------
    def by_external(self, source_id: int, external_id: str) -> dict | None:
        return self.db.execute("SELECT id, content_hash, status, verification_status FROM jobs WHERE source_id=%s AND external_identifier=%s",
                               (source_id, external_id)).fetchone()

    def known_external(self, source_id: int, ids: list[str]) -> dict:
        """Which of a search's ids are already saved (as a listing or a duplicate) or were skipped before, so a
        metered API is not asked about them again."""
        saved = {r["external_identifier"] for r in self.db.execute(
            "SELECT external_identifier FROM jobs WHERE source_id=%s AND external_identifier = ANY(%s)", (source_id, ids)).fetchall()}
        dup = {r["external_identifier"] for r in self.db.execute(
            "SELECT external_identifier FROM job_duplicates WHERE source_id=%s AND external_identifier = ANY(%s)", (source_id, ids)).fetchall()}
        skipped = {r["external_identifier"] for r in self.db.execute(
            "SELECT external_identifier FROM collection_skipped WHERE source_id=%s AND external_identifier = ANY(%s)", (source_id, ids)).fetchall()}
        return {"saved": saved, "skipped": skipped | dup}

    def touch_seen(self, source_id: int, ids: list[str]) -> int:
        """Saved listings that the source still shows: seen again, so they don't expire as stale."""
        if not ids:
            return 0
        return self.db.execute(
            """UPDATE jobs SET last_seen_at=now() WHERE source_id=%s AND external_identifier = ANY(%s)
                 AND status IN ('published','pending_approval')""", (source_id, ids)).rowcount

    def skip_external(self, source_id: int, external_id: str, reason: str | None) -> None:
        self.db.execute(
            """INSERT INTO collection_skipped (source_id, external_identifier, reason) VALUES (%s,%s,%s)
               ON CONFLICT (source_id, external_identifier) DO UPDATE SET reason=EXCLUDED.reason, skipped_at=now()""",
            (source_id, external_id, (reason or "")[:200]))

    def by_url(self, url: str, *, exclude_source: int) -> dict | None:
        """Another source's listing with the same original URL (normalized)."""
        n = normalize_url(url)
        if not n:
            return None
        rows = self.db.execute(
            "SELECT id, original_job_url FROM jobs WHERE source_type='aggregated' AND source_id <> %s AND status IN ('published','pending_approval') AND original_job_url IS NOT NULL AND original_job_url ILIKE %s",
            (exclude_source, "%" + n.split("://", 1)[1].split("?")[0].split("/")[-1] + "%")).fetchall()
        return next((r for r in rows if normalize_url(r["original_job_url"]) == n), None)

    def candidates(self, job: NormalizedJob, *, exclude_source: int) -> list[dict]:
        """Open jobs (direct or aggregated) in the same city and state whose normalized title is the same."""
        rows = self.db.execute(
            """SELECT j.id, j.title, j.description, coalesce(j.company_name, ep.org_name) AS company_name
                 FROM jobs j JOIN locations l ON l.id=j.location_id LEFT JOIN employer_profiles ep ON ep.user_id=j.employer_id
                WHERE j.status IN ('published','pending_approval') AND (j.source_id IS NULL OR j.source_id <> %s)
                  AND lower(l.city)=lower(%s) AND l.state=%s
                  AND lower(regexp_replace(j.title, '[^A-Za-z0-9]+', ' ', 'g')) ILIKE %s
                LIMIT 50""",
            (exclude_source, job.city or "", job.state or "", "%" + normalize_title(job.title)[:60] + "%")).fetchall()
        return [r for r in rows if normalize_title(r["title"]) == normalize_title(job.title)]

    def record_duplicate(self, source_id: int, job: NormalizedJob, duplicate_of: str, rule: str, similarity: float | None) -> None:
        self.db.execute(
            """INSERT INTO job_duplicates (source_id, external_identifier, title, original_job_url, duplicate_of, rule, similarity)
               VALUES (%s,%s,%s,%s,%s,%s,%s)
               ON CONFLICT (source_id, external_identifier) DO UPDATE SET duplicate_of=EXCLUDED.duplicate_of, rule=EXCLUDED.rule,
                 similarity=EXCLUDED.similarity, detected_at=now()""",
            (source_id, job.external_id, job.title, job.original_job_url, duplicate_of, rule, similarity))

    def _location(self, cur, place: dict) -> int:
        return cur.execute(
            """INSERT INTO locations (zip, city, state, lat, lng, geog, public_lat, public_lng, public_geog, precision)
               VALUES (%(zip)s, %(city)s, %(state)s, %(lat)s, %(lng)s, ST_SetSRID(ST_MakePoint(%(lng)s, %(lat)s), 4326)::geography,
                       %(lat)s, %(lng)s, ST_SetSRID(ST_MakePoint(%(lng)s, %(lat)s), 4326)::geography, 'zip') RETURNING id""", place).fetchone()["id"]

    def _values(self, job: NormalizedJob) -> dict:
        return {
            "title": job.title, "description": job.description, "care_category": job.care_category, "skills": job.skills,
            "certifications": job.certifications, "experience_years": job.experience_years, "employment_type": job.employment_type,
            "pay_min": job.pay_min, "pay_max": job.pay_max, "pay_unit": job.pay_unit, "company_name": job.company, "category": job.category,
            "preferred_skills": job.preferred_skills, "experience_level": job.experience_level, "country": job.country,
            "application_url": job.application_url, "original_job_url": job.original_job_url, "posted_at": job.posted_at,
            "expires_at": job.expires_at, "content_hash": job.content_hash, "suspicious_reasons": job.suspicious_reasons,
            **self._requirements(job),
        }

    @staticmethod
    def _requirements(job: NormalizedJob) -> dict:
        return {"is_remote": bool(job.remote), "salary_currency": job.salary_currency or "USD", "entry_level": job.entry_level,
                "experience_required": job.experience_required, "education_required": job.education_required,
                "skilled_trade": job.skilled_trade}

    def create(self, source_id: int, job: NormalizedJob, place: dict | None, *, held: bool) -> str:
        # Without a place (no ZIP found for its city) a listing is always held: it gets a location when approved.
        held = held or not place
        v = {**self._values(job), "source_id": source_id, "external_identifier": job.external_id,
             "status": "pending_approval" if held else "published",
             "listed_city": None if place else (job.city or None), "listed_state": None if place else job.state,
             "note": ("Held for review: " + "; ".join(job.suspicious_reasons)) if held and job.suspicious_reasons else ("Held for review" if held else None)}
        with self.db.transaction():
            with self.db.cursor() as cur:
                v["location_id"] = self._location(cur, place) if place else None
                row = cur.execute(
                    """INSERT INTO jobs (title, description, care_category, skills, certifications, experience_years, employment_type,
                         pay_min, pay_max, pay_unit, schedule, status, location_id, published_at, source_type, application_type, source_id,
                         external_identifier, company_name, category, preferred_skills, experience_level, country, application_url,
                         original_job_url, posted_at, expires_at, last_seen_at, last_verified_at, verification_status, content_hash,
                         suspicious_reasons, moderation_note, is_remote, salary_currency, entry_level, experience_required,
                         education_required, skilled_trade, listed_city, listed_state)
                       VALUES (%(title)s, %(description)s, %(care_category)s, %(skills)s, %(certifications)s, %(experience_years)s, %(employment_type)s,
                         %(pay_min)s, %(pay_max)s, %(pay_unit)s, '{}', %(status)s::job_status, %(location_id)s,
                         CASE WHEN %(status)s = 'published' THEN now() END, 'aggregated', 'external', %(source_id)s,
                         %(external_identifier)s, %(company_name)s, %(category)s, %(preferred_skills)s, %(experience_level)s, %(country)s, %(application_url)s,
                         %(original_job_url)s, %(posted_at)s, %(expires_at)s, now(), now(), 'active', %(content_hash)s,
                         %(suspicious_reasons)s, %(note)s, %(is_remote)s, %(salary_currency)s, %(entry_level)s, %(experience_required)s,
                         %(education_required)s, %(skilled_trade)s, %(listed_city)s, %(listed_state)s)
                       RETURNING id""", v).fetchone()
                cur.execute("INSERT INTO job_status_history (job_id, to_status, note) VALUES (%s, %s::job_status, 'collected')", (row["id"], v["status"]))
        return str(row["id"])

    def update(self, job_id: str, job: NormalizedJob, place: dict | None, existing: dict) -> bool:
        """Refresh a listing the source still has. Returns True when its content changed."""
        if existing["content_hash"] == job.content_hash:
            self.db.execute(
                """UPDATE jobs SET last_seen_at=now(), last_verified_at=now(),
                       verification_status = CASE WHEN verification_status IN ('unavailable','expired','unverified') AND status <> 'rejected' THEN 'active' ELSE verification_status END,
                       status = CASE WHEN status='expired' AND verification_status IN ('unavailable','expired') THEN 'published'::job_status ELSE status END,
                       expires_at = greatest(expires_at, %(expires_at)s),
                       is_remote=%(is_remote)s, salary_currency=%(salary_currency)s, entry_level=%(entry_level)s,
                       experience_required=%(experience_required)s, education_required=%(education_required)s, skilled_trade=%(skilled_trade)s
                     WHERE id=%(id)s""", {"expires_at": job.expires_at, "id": job_id, **self._requirements(job)})
            return False
        v = {**self._values(job), "id": job_id}
        with self.db.transaction():
            with self.db.cursor() as cur:
                if place:
                    v["location_id"] = self._location(cur, place)
                    cur.execute("UPDATE jobs SET location_id=%(location_id)s WHERE id=%(id)s", v)
                cur.execute(
                    """UPDATE jobs SET title=%(title)s, description=%(description)s, care_category=%(care_category)s, skills=%(skills)s,
                         certifications=%(certifications)s, experience_years=%(experience_years)s, employment_type=%(employment_type)s,
                         pay_min=%(pay_min)s, pay_max=%(pay_max)s, pay_unit=%(pay_unit)s, company_name=%(company_name)s, category=%(category)s,
                         preferred_skills=%(preferred_skills)s, experience_level=%(experience_level)s, country=%(country)s,
                         application_url=%(application_url)s, original_job_url=%(original_job_url)s, posted_at=coalesce(%(posted_at)s, posted_at),
                         expires_at=%(expires_at)s, content_hash=%(content_hash)s, suspicious_reasons=%(suspicious_reasons)s,
                         last_seen_at=now(), last_verified_at=now(), updated_at=now(),
                         is_remote=%(is_remote)s, salary_currency=%(salary_currency)s, entry_level=%(entry_level)s,
                         experience_required=%(experience_required)s, education_required=%(education_required)s, skilled_trade=%(skilled_trade)s,
                         verification_status = CASE WHEN status <> 'rejected' THEN 'active' ELSE verification_status END,
                         status = CASE WHEN status='expired' THEN 'published'::job_status ELSE status END
                       WHERE id=%(id)s""", v)
        return True

    def close_missing(self, source_id: int, seen_ids: set[str]) -> int:
        """Full-list sources: listings missing from a successful fetch are no longer open."""
        rows = self.db.execute(
            """UPDATE jobs SET status='expired', verification_status='unavailable', verification_note='No longer listed by the source',
                   last_verified_at=now(), updated_at=now()
                 WHERE source_id=%s AND status IN ('published','pending_approval') AND NOT (external_identifier = ANY(%s))
               RETURNING id""", (source_id, list(seen_ids))).fetchall()
        self._history(rows, "no longer listed by the source")
        return len(rows)

    def expire_stale(self, stale_days: int) -> int:
        """Listings not seen for stale_days (search APIs) or past their expiry date."""
        rows = self.db.execute(
            """UPDATE jobs SET status='expired', verification_status='expired', updated_at=now(),
                   verification_note = CASE WHEN expires_at <= now() THEN 'Past its expiry date' ELSE 'Not seen at the source recently' END
                 WHERE source_type='aggregated' AND status IN ('published','pending_approval')
                   AND (expires_at <= now() OR last_seen_at < now() - make_interval(days => %s))
               RETURNING id""", (stale_days,)).fetchall()
        self._history(rows, "expired")
        return len(rows)

    def to_check(self, limit: int) -> list[dict]:
        return self.db.execute(
            """SELECT id, application_url FROM jobs WHERE source_type='aggregated' AND status='published'
                  AND source_id NOT IN (SELECT id FROM job_sources WHERE kind = 'xml_feed')  -- closed by the daily feed itself
                ORDER BY last_verified_at NULLS FIRST LIMIT %s""", (limit,)).fetchall()

    def mark_checked(self, job_id: str, status: str, note: str, image: str | None = None) -> None:
        if status == "closed":
            rows = self.db.execute(
                """UPDATE jobs SET status='expired', verification_status='unavailable', verification_note=%s, last_verified_at=now(), updated_at=now()
                     WHERE id=%s RETURNING id""", (note, job_id)).fetchall()
            self._history(rows, note)
        elif status == "open":
            self.db.execute("UPDATE jobs SET last_verified_at=now(), verification_note=%s, image_url=coalesce(%s, image_url) WHERE id=%s",
                            (note, image, job_id))
        else:
            self.db.execute("UPDATE jobs SET verification_note=%s WHERE id=%s", (note, job_id))

    def _history(self, rows, note: str) -> None:
        for r in rows:
            self.db.execute("INSERT INTO job_status_history (job_id, from_status, to_status, note) VALUES (%s,'published','expired',%s)", (r["id"], note[:300]))

