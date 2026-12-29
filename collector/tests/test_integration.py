"""The collector against the test databases (server/.env: EMPLOYER_DB_URL_TEST, WEBSITE_DB_URL_TEST).

Sources are faked (no network): create, update, duplicate detection, closing, moderation, failure backoff, verification.
Skipped when the test databases aren't reachable.
"""
import os
import unittest
from pathlib import Path
from unittest import mock

from collector import discovery
from collector import main as m
from collector.models import FetchResult, RawJob
from tests.helpers import FakeClient

ENV = Path(__file__).resolve().parents[2] / "server" / ".env"


def make_ctx(client=None):
    os.environ["COLLECTOR_TEST"] = "1"
    return m.build(str(ENV), client=client or FakeClient())


try:
    CTX = make_ctx()
    CTX.repo.db.execute("SELECT 1 FROM job_sources LIMIT 1")
    SKIP = None
except Exception as e:  # noqa: BLE001
    CTX, SKIP = None, f"test databases not reachable: {e}"

DESC = "Wash dishes, pots and pans during dinner service at our busy Lincoln Park restaurant. Pay $17 to $19 per hour."


def raw(i, **kw):
    base = dict(external_id=str(i), title="Dishwasher", company="Rosa's Diner", job_url=f"https://jobs.example.com/rosas/{i}",
                description_text=DESC, location_text="Chicago, IL")
    base.update(kw)
    return RawJob(**base)


@unittest.skipIf(SKIP, SKIP)
class Collector(unittest.TestCase):
    def setUp(self):
        db = CTX.repo.db
        db.execute("DELETE FROM jobs WHERE source_type='aggregated'")
        db.execute("DELETE FROM job_sources WHERE identifier LIKE 'test-%'")
        db.execute("DELETE FROM collection_runs")
        db.execute("UPDATE collection_settings SET value = value || '{\"moderation\":\"suspicious\",\"enabled\":true}' WHERE key='collection'")
        self.src = db.execute(
            "INSERT INTO job_sources (name, kind, identifier, terms_note, config) VALUES ('Rosa''s Diner','greenhouse','test-rosas','test','{}') RETURNING *").fetchone()
        self.other = db.execute(
            "INSERT INTO job_sources (name, kind, identifier, terms_note, config) VALUES ('Feed','rss','test-https://feed.example/jobs','test','{}') RETURNING *").fetchone()

    def collect(self, source, jobs, complete=True, error=None):
        def fake(src, client, ctx):
            if error:
                raise error
            return FetchResult(jobs=jobs, complete=complete)
        with mock.patch.object(m, "fetch_source", fake):
            fresh = CTX.repo.db.execute("SELECT * FROM job_sources WHERE id=%s", (source["id"],)).fetchone()
            return m.collect(CTX, fresh, trigger="manual")

    def job(self, ext, source=None):
        return CTX.repo.db.execute(
            "SELECT j.*, l.city, l.state, l.zip FROM jobs j JOIN locations l ON l.id=j.location_id WHERE source_id=%s AND external_identifier=%s",
            ((source or self.src)["id"], ext)).fetchone()

    def test_create_then_update_then_close(self):
        r = self.collect(self.src, [raw(1), raw(2, title="Line Cook", description_text="Grill and saute. 2 years of cooking experience.")])
        self.assertEqual((r["created"], r["status"]), (2, "success"))
        j = self.job("1")
        self.assertEqual((j["source_type"], j["application_type"], j["status"], j["care_category"], j["category"]),
                         ("aggregated", "external", "published", "dishwashing", "restaurant-food-service"))
        self.assertEqual((j["city"], j["state"]), ("Chicago", "IL"))
        self.assertEqual((float(j["pay_min"]), float(j["pay_max"]), j["pay_unit"]), (17.0, 19.0, "hour"))
        self.assertIn("Dishwashing", j["skills"])
        self.assertEqual(j["company_name"], "Rosa's Diner")

        r = self.collect(self.src, [raw(1), raw(2, title="Line Cook", description_text="Grill and saute. 3 years of cooking experience.")])
        self.assertEqual((r["created"], r["unchanged"], r["updated"]), (0, 1, 1), "same listing is updated, never duplicated")
        self.assertEqual(float(self.job("2")["experience_years"]), 3.0)

        r = self.collect(self.src, [raw(1)])
        self.assertEqual(r["closed"], 1)
        gone = self.job("2")
        self.assertEqual((gone["status"], gone["verification_status"]), ("expired", "unavailable"))

        r = self.collect(self.src, [raw(1), raw(2, title="Line Cook", description_text="Grill and saute. 3 years of cooking experience.")])
        self.assertEqual(self.job("2")["status"], "published", "a listing that comes back is reopened")

    def test_duplicates_across_sources(self):
        self.collect(self.src, [raw(1)])
        r = self.collect(self.other, [raw("feed-1", job_url="https://jobs.example.com/rosas/1?utm_source=feed")], complete=False)
        self.assertEqual(r["duplicates"], 1, "same original URL")
        r = self.collect(self.other, [raw("feed-2", job_url="https://elsewhere.example/9", company="Rosa's Diner LLC")], complete=False)
        self.assertEqual(r["duplicates"], 1, "same company, title and city")
        rows = CTX.repo.db.execute("SELECT rule FROM job_duplicates WHERE source_id=%s ORDER BY id", (self.other["id"],)).fetchall()
        self.assertEqual([x["rule"] for x in rows], ["same_url", "same_company_title_location"])
        n = CTX.repo.db.execute("SELECT count(*) AS n FROM jobs WHERE source_type='aggregated'").fetchone()["n"]
        self.assertEqual(n, 1)

    def test_smartrecruiters_keeps_only_special_jobs(self):
        sr = CTX.repo.db.execute(
            "INSERT INTO job_sources (name, kind, identifier, terms_note, config) VALUES ('Acme Foods','smartrecruiters','test-acme','test','{}') RETURNING *").fetchone()
        r = self.collect(sr, [
            raw("sr-1"),  # dishwasher, $17-19/hr: kept
            raw("sr-2", title="Prep Cook", description_text="Prep vegetables and sauces for dinner service in our kitchen. Weekend shifts."),  # no pay: kept
            raw("sr-3", title="Kitchen Manager", description_text="Run the kitchen team at our restaurant. Pay $70,000 - $80,000 a year."),  # pay above the cap
            raw("sr-4", title="Software Engineer, Kitchen Systems", description_text="Build restaurant ordering software. Pay $20 per hour."),  # IT
            raw("sr-5", remote=True),  # remote
        ])
        self.assertEqual((r["created"], r["skipped"]), (2, 3))
        self.assertIsNone(self.job("sr-2", sr)["pay_min"], "jobs without pay are kept (listed apart on the site)")
        self.assertIsNotNone(self.job("sr-1", sr))

    def test_time_budget_stops_inside_a_source_without_closing(self):
        self.collect(self.src, [raw("tb-1"), raw("tb-2", title="Prep Cook")])
        old = CTX.started
        try:
            CTX.started = old - CTX.settings.max_runtime - CTX.settings.process_grace - 1   # past the grace from the first listing on
            r = self.collect(self.src, [raw("tb-3", title="Line Cook")], complete=True)
        finally:
            CTX.started = old
        self.assertEqual((r["status"], r["created"], r["closed"]), ("partial", 0, 0), "nothing is closed from a list that was not processed")
        self.assertEqual(self.job("tb-1")["status"], "published")
        nxt = CTX.repo.db.execute("SELECT next_run_at - now() AS d FROM job_sources WHERE id=%s", (self.src["id"],)).fetchone()["d"]
        self.assertLessEqual(nxt.total_seconds(), 1, "it is first in the next run")

    def test_one_source_gets_a_fair_share_of_a_run(self):
        # A large board saves for at most source_slice seconds, then the run moves on; it carries on first next time.
        import dataclasses
        old = CTX.settings
        try:
            CTX.settings = dataclasses.replace(old, source_slice=0)
            r = self.collect(self.src, [raw("fs-1"), raw("fs-2", title="Prep Cook")], complete=True)
        finally:
            CTX.settings = old
        self.assertEqual((r["status"], r["created"], r["closed"]), ("partial", 0, 0))
        nxt = CTX.repo.db.execute("SELECT next_run_at - now() AS d FROM job_sources WHERE id=%s", (self.src["id"],)).fetchone()["d"]
        self.assertLessEqual(nxt.total_seconds(), 1, "it is first in the next run")
        r = self.collect(self.src, [raw("fs-1"), raw("fs-2", title="Prep Cook")], complete=True)
        self.assertEqual((r["status"], r["created"]), ("success", 2), "with its share, the same list is saved")

    def test_a_lost_database_connection_is_opened_again(self):
        # The database closes the connection part-way through a list: the collector reconnects and saves it all.
        real = m.process
        calls = {"n": 0}

        def drop_once(ctx, *a, **kw):
            calls["n"] += 1
            if calls["n"] == 2:
                ctx.repo.db.close()
            return real(ctx, *a, **kw)
        before = CTX.repo.reconnects
        m.process = drop_once
        try:
            r = self.collect(self.src, [raw("rc-1"), raw("rc-2", title="Prep Cook"), raw("rc-3", title="Line Cook")], complete=True)
        finally:
            m.process = real
        self.assertEqual(CTX.repo.reconnects, before + 1)
        self.assertEqual((r["status"], r["created"], r["errors"]), ("success", 3, 0))
        self.assertFalse(CTX.repo.db.closed)

    def test_a_downloaded_list_is_saved_in_the_grace_period(self):
        # The download ended just after the time budget: the listings are still saved (before, none were, every run).
        old = CTX.started
        try:
            CTX.started = old - CTX.settings.max_runtime - 1
            r = self.collect(self.src, [raw("gr-1"), raw("gr-2", title="Prep Cook")], complete=True)
            self.assertTrue(CTX.out_of_time(), "no new source is started after the budget")
        finally:
            CTX.started = old
        self.assertEqual((r["status"], r["created"]), ("success", 2))

    def test_interrupted_runs_are_closed(self):
        rid = CTX.repo.db.execute("INSERT INTO collection_runs (source_id, kind, trigger, started_at) VALUES (%s,'collect','schedule', now() - interval '3 hours') RETURNING id", (self.src["id"],)).fetchone()["id"]
        CTX.repo.close_interrupted_runs()
        self.assertEqual(CTX.repo.db.execute("SELECT status FROM collection_runs WHERE id=%s", (rid,)).fetchone()["status"], "failed")

    def test_requirement_flags_are_saved(self):
        self.collect(self.src, [raw("rq-1", description_text=DESC + " No experience required. High school diploma or GED."),
                                raw("rq-2", title="Electrician", description_text=DESC + " 3+ years of electrical experience.")])
        a, b = self.job("rq-1"), self.job("rq-2")
        self.assertEqual((a["experience_required"], a["education_required"], a["entry_level"], a["skilled_trade"]), ("none", "high_school", True, False))
        self.assertEqual((b["experience_required"], b["education_required"], b["entry_level"], b["skilled_trade"]), ("some", None, False, True))

    def test_remoteok_keeps_only_onsite_us_jobs(self):
        ro = CTX.repo.db.execute(
            "INSERT INTO job_sources (name, kind, identifier, terms_note, config) VALUES ('Remote OK test','remoteok','test-remoteok','test','{}') RETURNING *").fetchone()
        r = self.collect(ro, [raw("ro-1", remote=True, location_text="US Only"), raw("ro-2", remote=True, location_text="Chicago, IL")], complete=False)
        self.assertEqual((r["created"], r["skipped"]), (0, 2), "every Remote OK listing is remote: none are kept under the onsite rule")

    def test_discovery_registers_validated_boards(self):
        db = CTX.repo.db
        for sql in ("DELETE FROM companies", "DELETE FROM company_board_checks"):     # the test database only
            db.execute(sql)
        self.collect(self.other, [raw("d-1", job_url="https://boards.greenhouse.io/test-acme/jobs/1"),
                                  raw("d-2", job_url="https://jobs.lever.co/test-gone/xyz", title="Prep Cook")], complete=False)
        fake = FakeClient({"https://boards-api.greenhouse.io/v1/boards/test-acme/jobs": (200, {"jobs": [{"id": 1}]}),
                           "https://boards-api.greenhouse.io/v1/boards/test-acme": (200, {"name": "Acme Foods"}),
                           "https://api.lever.co/v0/postings/test-gone": (404, {"ok": False})})
        old, CTX.client = CTX.client, fake
        try:
            r = discovery.discover(CTX, budget=2)
        finally:
            CTX.client = old
        self.assertEqual((r["checked"], r["registered"]), (2, 1))
        c = db.execute("SELECT * FROM companies WHERE greenhouse_board_token='test-acme'").fetchone()
        self.assertEqual((c["company_name"], c["source_type"], c["check_status"], c["open_jobs"]), ("Acme Foods", "discovered", "valid", 1))
        s = db.execute("SELECT * FROM job_sources WHERE id=%s", (c["greenhouse_source_id"],)).fetchone()
        self.assertEqual((s["kind"], s["identifier"], s["enabled"], s["config"]["specialOnly"]), ("greenhouse", "test-acme", True, True))
        self.assertFalse(db.execute("SELECT found FROM company_board_checks WHERE identifier='test-gone'").fetchone()["found"])
        # The board disappears: the weekly re-check switches it off (never deletes).
        db.execute("UPDATE companies SET last_checked_at = now() - interval '8 days' WHERE id=%s", (c["id"],))
        fake = FakeClient({"https://boards-api.greenhouse.io/v1/boards/test-acme": (404, {})})
        old, CTX.client = CTX.client, fake
        try:
            discovery.discover(CTX, budget=4)
        finally:
            CTX.client = old
        self.assertFalse(db.execute("SELECT enabled FROM job_sources WHERE id=%s", (s["id"],)).fetchone()["enabled"])
        self.assertEqual(db.execute("SELECT check_status FROM companies WHERE id=%s", (c["id"],)).fetchone()["check_status"], "not_found")

    def test_skips_remote_and_foreign(self):
        r = self.collect(self.src, [raw(1, location_text="Remote"), raw(2, location_text="Toronto, ON"), raw(3, location_text="Nowhere Town, ZZ")])
        self.assertEqual((r["created"], r["skipped"]), (0, 3))

    def test_city_without_zip_is_held_without_a_location(self):
        r = self.collect(self.src, [raw(1, location_text="Flatiron, NY")])
        self.assertEqual((r["created"], r["held"], r["errors"]), (1, 1, 0))
        j = CTX.repo.db.execute("SELECT * FROM jobs WHERE source_id=%s AND external_identifier='1'", (self.src["id"],)).fetchone()
        self.assertEqual(j["status"], "pending_approval")
        self.assertIsNone(j["location_id"])
        self.assertEqual((j["listed_city"], j["listed_state"]), ("Flatiron", "NY"))
        self.assertTrue(any("No ZIP code found for Flatiron, NY" in x for x in j["suspicious_reasons"]))
        self.assertEqual(CTX.repo.db.execute("SELECT count(*) AS n FROM collection_errors WHERE stage='geocode'").fetchone()["n"], 0)

    def test_suspicious_listings_are_held(self):
        r = self.collect(self.src, [raw(1, description_text="Earn $500 daily! Pay the processing fee with gift cards to start working today, no interview.")])
        self.assertEqual(r["held"], 1)
        j = self.job("1")
        self.assertEqual(j["status"], "pending_approval")
        self.assertIn("wording often used in scams", j["suspicious_reasons"])

    def test_failure_backs_off_and_keeps_jobs(self):
        self.collect(self.src, [raw(1)])
        r = self.collect(self.src, [], error=m.FetchError("HTTP 503 from boards"))
        self.assertEqual(r["status"], "failed")
        s = CTX.repo.db.execute("SELECT consecutive_failures, next_run_at > now() + interval '40 hours' AS later, last_error FROM job_sources WHERE id=%s", (self.src["id"],)).fetchone()
        self.assertEqual((s["consecutive_failures"], s["later"]), (1, True))
        self.assertEqual(self.job("1")["status"], "published", "a failed fetch closes nothing")
        r = self.collect(self.src, [])
        self.assertEqual(self.job("1")["status"], "published", "an empty list from a board that had jobs closes nothing")
        errors = CTX.repo.db.execute("SELECT stage FROM collection_errors WHERE source_id=%s", (self.src["id"],)).fetchall()
        self.assertTrue({"fetch", "verify"} <= {e["stage"] for e in errors})

    def test_search_results_expire_when_stale(self):
        self.collect(self.other, [raw("s1", job_url="https://feed.example/s1")], complete=False)
        CTX.repo.db.execute("UPDATE jobs SET last_seen_at = now() - interval '30 days' WHERE external_identifier='s1'")
        r = m.verify(CTX, trigger="manual")
        self.assertGreaterEqual(r["closed"], 1)
        self.assertEqual(self.job("s1", self.other)["verification_status"], "expired")

    def test_verification_checks_application_pages(self):
        self.collect(self.src, [raw(1), raw(2, title="Prep Cook", description_text="Prep vegetables and sauces for the line before every dinner service, and keep the walk-in cooler organized.")])
        client = FakeClient({"https://jobs.example.com/rosas/1": (404, "gone"), "https://jobs.example.com/rosas/2": (200, '<head><meta property="og:image" content="/img/rosas-kitchen.jpg"></head><button>Apply</button>')})
        ctx = m.Context(CTX.settings, CTX.repo, client)
        m.verify(ctx, trigger="manual")
        self.assertEqual(self.job("1")["verification_status"], "unavailable")
        two = self.job("2")
        self.assertEqual((two["status"], two["verification_status"]), ("published", "active"))
        self.assertIsNotNone(two["last_verified_at"])
        self.assertEqual(two["image_url"], "https://jobs.example.com/img/rosas-kitchen.jpg", "the page's own preview image is kept")


if __name__ == "__main__":
    unittest.main()
