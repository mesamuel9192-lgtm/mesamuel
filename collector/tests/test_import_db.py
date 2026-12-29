"""Importing a job database file (collector/import_db.py) against the test databases. No network."""
import csv
import io
import os
import sqlite3
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

from collector import import_db
from tests.test_integration import CTX, ENV, SKIP

SCHEMA = """CREATE TABLE jobs (id INTEGER PRIMARY KEY, service TEXT NOT NULL, board TEXT NOT NULL, board_job_id TEXT NOT NULL,
  title TEXT, company TEXT, location TEXT, posted TEXT, job_link TEXT, description TEXT, first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL, is_open INTEGER NOT NULL DEFAULT 1, UNIQUE (service, board, board_job_id))"""
DESC = "Wash dishes, pots and pans during dinner service at our busy restaurant. Pay $17 to $19 per hour. Part-time."
BOARD, ASHBY = "imptest-rosas", "imptest-quiet"


@unittest.skipIf(SKIP, SKIP)
class ImportDb(unittest.TestCase):
    def setUp(self):
        self.cleanup()
        self.dir = tempfile.mkdtemp()
        self.db = str(Path(self.dir) / "jobs.db")
        lite = sqlite3.connect(self.db)
        lite.execute(SCHEMA)
        rows = [
            ("greenhouse", BOARD, "1", "Dishwasher", BOARD, "Chicago, IL", "2026-12-20", "https://job-boards.greenhouse.io/imptest-rosas/jobs/1", DESC, 1),
            ("greenhouse", BOARD, "2", "Line Cook", BOARD, "USA (Remote); Evanston, IL; Chicago, IL", "2026-12-21", "https://job-boards.greenhouse.io/imptest-rosas/jobs/2",
             "Grill and saute on the line at our Evanston kitchen. Pay $18 to $21 per hour. Full-time.", 1),
            ("greenhouse", BOARD, "3", "Senior Software Engineer", BOARD, "New York, NY", "2026-12-22", "https://job-boards.greenhouse.io/imptest-rosas/jobs/3",
             "Build our ordering platform in Python and React. $180,000 to $220,000 a year.", 1),
            ("greenhouse", BOARD, "4", "Host", BOARD, "Chicago, IL", "2026-11-01", "https://job-boards.greenhouse.io/imptest-rosas/jobs/4", DESC, 0),
        ]
        lite.executemany("INSERT INTO jobs (service, board, board_job_id, title, company, location, posted, job_link, description, is_open, first_seen, last_seen) "
                         "VALUES (?,?,?,?,?,?,?,?,?,?,'2026-12-28','2026-12-28')", rows)
        lite.commit()
        lite.close()
        self.csv = str(Path(self.dir) / "companies.csv")
        with open(self.csv, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["service", "board", "company"])
            w.writerow(["greenhouse", BOARD, "Rosa's Diner"])
            w.writerow(["ashby", ASHBY, "Quiet Co"])

    def tearDown(self):
        self.cleanup()

    def cleanup(self):
        db = CTX.repo.db
        ids = [r["id"] for r in db.execute("SELECT id FROM job_sources WHERE identifier IN (%s, %s)", (BOARD, ASHBY)).fetchall()]
        if ids:
            db.execute("DELETE FROM job_duplicates WHERE source_id = ANY(%s)", (ids,))
            db.execute("DELETE FROM jobs WHERE source_id = ANY(%s)", (ids,))
            db.execute("DELETE FROM companies WHERE greenhouse_source_id = ANY(%s)", (ids,))
            db.execute("DELETE FROM collection_errors WHERE source_id = ANY(%s)", (ids,))
            db.execute("DELETE FROM collection_runs WHERE source_id = ANY(%s)", (ids,))
            db.execute("DELETE FROM job_sources WHERE id = ANY(%s)", (ids,))

    def run_import(self, *extra):
        os.environ["COLLECTOR_TEST"] = "1"
        out = io.StringIO()
        with redirect_stdout(out):
            import_db.main([self.db, "--companies", self.csv, "--env-file", str(ENV), *extra])
        return out.getvalue()

    def test_start_skips_the_boards_before_it(self):
        self.run_import("--start", "2")   # boards in order: ashby/imptest-quiet, then greenhouse/imptest-rosas
        db = CTX.repo.db
        self.assertFalse(db.execute("SELECT 1 FROM job_sources WHERE kind='ashby' AND identifier=%s", (ASHBY,)).fetchone())
        self.assertTrue(db.execute("SELECT 1 FROM job_sources WHERE kind='greenhouse' AND identifier=%s", (BOARD,)).fetchone())

    def test_dry_run_writes_nothing(self):
        out = self.run_import("--dry-run")
        self.assertIn("2 company boards, 3 open jobs", out)
        self.assertIn("'kept': 2", out)
        self.assertFalse(CTX.repo.db.execute("SELECT 1 FROM job_sources WHERE identifier=%s", (BOARD,)).fetchone())

    def test_import_registers_boards_and_saves_special_jobs_once(self):
        self.run_import()
        db = CTX.repo.db
        src = db.execute("SELECT * FROM job_sources WHERE kind='greenhouse' AND identifier=%s", (BOARD,)).fetchone()
        self.assertEqual(src["config"].get("imported"), "job-database")
        self.assertTrue(src["config"].get("specialOnly"))
        self.assertEqual(src["interval_hours"], import_db.INTERVAL_HOURS)
        self.assertIn("CC BY 4.0", src["terms_note"])
        quiet = db.execute("SELECT enabled FROM job_sources WHERE kind='ashby' AND identifier=%s", (ASHBY,)).fetchone()
        self.assertTrue(quiet and quiet["enabled"], "a company with no jobs in the file is still collected later")
        co = db.execute("SELECT company_name, check_status, source_type FROM companies WHERE greenhouse_board_token=%s", (BOARD,)).fetchone()
        self.assertEqual((co["company_name"], co["check_status"], co["source_type"]), ("Rosa's Diner", "valid", "discovered"))

        jobs = db.execute("SELECT title, company_name, original_job_url, application_url FROM jobs WHERE source_id=%s ORDER BY title", (src["id"],)).fetchall()
        self.assertEqual([j["title"] for j in jobs], ["Dishwasher", "Line Cook"], "the IT job is outside Special Jobs; the closed one is not imported")
        self.assertTrue(all(j["company_name"] == "Rosa's Diner" for j in jobs), "the company's name, not its board name")
        self.assertEqual(jobs[0]["original_job_url"], "https://job-boards.greenhouse.io/imptest-rosas/jobs/1", "the original link is kept")
        cook = db.execute("SELECT l.city, l.state FROM jobs j JOIN locations l ON l.id=j.location_id WHERE j.source_id=%s AND j.title='Line Cook'", (src["id"],)).fetchone()
        self.assertEqual((cook["city"], cook["state"]), ("Evanston", "IL"), "the first US place that is not remote")

        self.run_import("--start", "2")   # continue from board 2: the earlier board is left alone, nothing doubled
        self.assertEqual(db.execute("SELECT count(*) AS n FROM jobs WHERE source_id=%s", (src["id"],)).fetchone()["n"], 2)

        self.run_import()   # again: nothing new, nothing doubled
        self.assertEqual(db.execute("SELECT count(*) AS n FROM jobs WHERE source_id=%s", (src["id"],)).fetchone()["n"], 2)
        self.assertEqual(db.execute("SELECT count(*) AS n FROM job_sources WHERE identifier=%s", (BOARD,)).fetchone()["n"], 1)


class CompanyBoardRule(unittest.TestCase):
    def test_only_names_the_companies_table_allows(self):
        for ok in ("acme", "acme-foods", "Acme_2"):
            self.assertTrue(import_db.COMPANY_BOARD.match(ok), ok)
        for bad in ("biobus.org", "a", "has space", "x" * 81):
            self.assertFalse(import_db.COMPANY_BOARD.match(bad), bad)


if __name__ == "__main__":
    unittest.main()
