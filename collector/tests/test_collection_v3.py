"""Remote OK, Arbeitnow, requirement flags and company discovery (no network: canned API shapes)."""
import unittest

from collector import discovery
from collector.http import FetchError
from collector.processing import normalize, requirements
from collector.sources import arbeitnow, remoteok
from collector.sources.common import SourceError
from tests.helpers import FakeClient

REMOTEOK = [
    {"last_updated": 1798210822, "legal": "API Terms of Service: Please link back ... to the URL on Remote OK"},
    {"slug": "remote-support-acme-1", "id": "1139518", "epoch": 1798128022, "date": "2026-12-24T16:00:22+00:00", "company": "Acme",
     "position": "Customer Support Rep", "tags": ["support"], "description": "<p>Help customers.</p>", "location": "US Only",
     "apply_url": "https://acme.example/apply", "salary_min": 0, "salary_max": 0, "url": "https://remoteok.com/remote-jobs/remote-support-acme-1"},
    {"id": "2", "position": "No page", "company": "X", "url": ""},
]


def arbeit_page(n, last):
    return {"data": [{"slug": f"job-{n}", "company_name": "Muster GmbH", "title": "Koch", "description": "<p>Kochen</p>", "remote": False,
                      "url": f"https://www.arbeitnow.com/jobs/job-{n}", "tags": [], "job_types": ["Vollzeit"], "location": "Darmstadt, DE",
                      "created_at": 1798216272},
                     {"slug": f"us-{n}", "company_name": "Acme", "title": "Dishwasher", "description": "<p>Wash dishes.</p>", "remote": False,
                      "url": f"https://www.arbeitnow.com/jobs/us-{n}", "tags": [], "job_types": ["Part Time"], "location": "Austin, TX, USA",
                      "created_at": 1798216272}],
            "links": {"next": None if last else f"https://www.arbeitnow.com/api/job-board-api?page={n + 1}"}}


class RemoteOK(unittest.TestCase):
    def test_rows_skip_the_terms_notice_and_keep_the_link_back(self):
        jobs = remoteok.rows(REMOTEOK)
        self.assertEqual(len(jobs), 1)
        j = jobs[0]
        self.assertEqual(j.job_url, "https://remoteok.com/remote-jobs/remote-support-acme-1", "the original URL is the Remote OK page")
        self.assertEqual(j.apply_url, "https://acme.example/apply")
        self.assertTrue(j.remote)
        self.assertIsNone(j.salary_min, "0 means no salary given")

    def test_feed_is_not_a_full_list(self):
        r = remoteok.fetch({}, FakeClient({"https://remoteok.com/api": (200, REMOTEOK)}))
        self.assertFalse(r.complete, "missing listings are not closed from a recent-only feed")

    def test_unexpected_shape(self):
        with self.assertRaises(SourceError):
            remoteok.rows({"error": "x"})


class Arbeitnow(unittest.TestCase):
    def test_pages_until_the_last(self):
        c = FakeClient({"https://www.arbeitnow.com/api/job-board-api?page=1": (200, arbeit_page(1, False)),
                        "https://www.arbeitnow.com/api/job-board-api?page=2": (200, arbeit_page(2, True))})
        r = arbeitnow.fetch({"config": {"maxPages": 5}}, c)
        self.assertEqual((len(r.jobs), r.complete, r.requests), (4, True, 2))

    def test_page_limit_means_incomplete(self):
        c = FakeClient({"https://www.arbeitnow.com/api/job-board-api?page=1": (200, arbeit_page(1, False))})
        r = arbeitnow.fetch({"config": {"maxPages": 1}}, c)
        self.assertFalse(r.complete)
        self.assertTrue(r.notes)

    def test_german_country_code_is_not_a_us_state(self):
        jobs = [normalize.normalize(j) for j in arbeitnow.rows(arbeit_page(1, True))]
        self.assertEqual([(j.country, j.state) for j in jobs], [("ZZ", None), ("US", "TX")], "Darmstadt, DE is Germany, not Delaware")
        self.assertEqual(jobs[1].employment_type, "part_time")


class Requirements(unittest.TestCase):
    def test_only_what_the_listing_says(self):
        self.assertEqual(requirements.detect("Cook", "Prepare food for dinner service."),
                         {"experience_required": None, "education_required": None, "entry_level": False, "skilled_trade": False})

    def test_no_experience_and_high_school(self):
        r = requirements.detect("Dishwasher", "No experience required. High school diploma or GED.")
        self.assertEqual((r["experience_required"], r["education_required"], r["entry_level"]), ("none", "high_school", True))

    def test_years_and_degree(self):
        r = requirements.detect("Electrician", "5+ years of electrical experience. A bachelor's degree is required.")
        self.assertEqual((r["experience_required"], r["education_required"], r["skilled_trade"], r["entry_level"]), ("some", "degree", True, False))

    def test_preferred_degree_is_not_required(self):
        self.assertIsNone(requirements.detect("Clerk", "Bachelor's degree preferred.")["education_required"])

    def test_no_degree(self):
        self.assertEqual(requirements.detect("Warehouse Worker", "No degree required.")["education_required"], "none")

    def test_federal_wording(self):
        self.assertIsNone(requirements.detect("Laborer", "Although a specific length of time and experience is not required, you must show the ability to do the work.")["experience_required"])
        for t in ("EXPERIENCE: A specific length of training and experience is not required, but you must show the ability.",
                  "Qualifications: Federal experience is not required. Experience may be paid or unpaid."):
            self.assertIsNone(requirements.detect("Electrician Leader", t)["experience_required"], t)
        self.assertEqual(requirements.detect("Clerk", "Duties listed below. Experience is not required.")["experience_required"], "none")
        self.assertEqual(requirements.detect("Recreation Aid", "A qualified candidate must possess the following: No experience is required.")["experience_required"], "none")
        self.assertIsNone(requirements.detect("Specialist", "You must have a master's degree or 2 full years of graduate education.")["education_required"],
                          "a degree OR years of something else is not a degree requirement")

    def test_contract_type(self):
        self.assertEqual(normalize.employment_type("Contract", "Plumber", ""), "contract")


class Discovery(unittest.TestCase):
    def test_links(self):
        got = discovery.from_links([
            "https://boards.greenhouse.io/acmefoods/jobs/123", "https://job-boards.greenhouse.io/acmefoods/jobs/9",
            "https://boards.greenhouse.io/embed/job_app?for=bettercafe&token=1", "https://jobs.lever.co/rosas/abc-123",
            "https://www.indeed.com/viewjob?jk=1", None])
        self.assertEqual(got, [("greenhouse", "acmefoods"), ("greenhouse", "bettercafe"), ("lever", "rosas")])

    def test_names(self):
        self.assertEqual(discovery.token_for("Sweetgreen, Inc."), "sweetgreen")
        self.assertTrue(discovery.same_company(" sweetgreen", "Sweetgreen Inc"))
        self.assertFalse(discovery.same_company("Delta Dental", "Delta Air Lines"))

    def test_check(self):
        c = FakeClient({"https://boards-api.greenhouse.io/v1/boards/acme/jobs": (200, {"jobs": [{"id": 1}, {"id": 2}]}),
                        "https://boards-api.greenhouse.io/v1/boards/acme": (200, {"name": "Acme"}),
                        "https://boards-api.greenhouse.io/v1/boards/gone": (404, {"status": 404}),
                        "https://api.lever.co/v0/postings/rosas": (200, [{"id": "x"}]),
                        "https://api.lever.co/v0/postings/down": (503, "busy")})
        self.assertEqual(discovery.check(c, "greenhouse", "acme"), {"found": True, "name": "Acme", "jobs": 2})
        self.assertFalse(discovery.check(c, "greenhouse", "gone")["found"])
        self.assertTrue(discovery.check(c, "lever", "rosas")["found"])
        with self.assertRaises(FetchError):
            discovery.check(c, "lever", "down")      # not a clear "no": tried again later, never registered or switched off


if __name__ == "__main__":
    unittest.main()
