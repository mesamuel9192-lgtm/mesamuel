"""SmartRecruiters Posting API adapter and the Special Jobs screen (no network)."""
import unittest

from collector.models import NormalizedJob
from collector.processing.normalize import normalize
from collector.processing.screen import looks_like_it, outside_special
from collector.sources import smartrecruiters
from tests.helpers import FakeClient

BASE = "https://api.smartrecruiters.com/v1/companies/AcmeFoods/postings"


def posting(i, name, *, remote=False, function="food_services", city="Chicago", region="IL"):
    return {"id": str(i), "name": name, "refNumber": f"R{i}", "company": {"identifier": "AcmeFoods", "name": "Acme Foods"},
            "releasedDate": "2026-12-20T10:00:00.000Z", "function": {"id": function, "label": function},
            "typeOfEmployment": {"id": "permanent", "label": "Part-time"},
            "location": {"city": city, "region": region, "country": "us", "postalCode": "60614", "remote": remote,
                         "fullLocation": f"{city}, {region}, United States"}}


def detail(p, text="Wash dishes and keep the kitchen clean. Pay: $17.50 - $19.00 per hour."):
    return {**p, "active": True, "visibility": "PUBLIC",
            "postingUrl": f"https://jobs.smartrecruiters.com/AcmeFoods/{p['id']}-job",
            "applyUrl": f"https://jobs.smartrecruiters.com/AcmeFoods/{p['id']}-job?oga=true",
            "jobAd": {"sections": {"jobDescription": {"title": "Job Description", "text": f"<p>{text}</p>"},
                                   "companyDescription": {"title": "Company", "text": "<p>We cook.</p>"}}}}


PAGE1 = [posting(1, "Dishwasher"), posting(2, "Senior Software Engineer", function="engineering"),
         posting(3, "Line Cook", remote=True)]
PAGE2 = [posting(4, "Warehouse Associate"), posting(5, "IT Support Specialist", function="information_technology")]


def routes(details=None):
    by_id = {p["id"]: p for p in PAGE1 + PAGE2}

    def lister(url, _):
        offset = int(url.split("offset=")[1].split("&")[0])
        assert "country=us" in url and "limit=100" in url
        rows = PAGE1 if offset == 0 else PAGE2 if offset == 3 else []
        return 200, {"offset": offset, "limit": 100, "totalFound": 5, "content": rows}

    def one(url, _):
        pid = url.rsplit("/", 1)[1]
        return (details or {}).get(pid) or (200, detail(by_id[pid]))
    return {BASE + "?": lister, BASE + "/": one}


class SmartRecruiters(unittest.TestCase):
    def test_pages_with_limit_and_offset_and_reads_kept_postings(self):
        c = FakeClient(routes())
        r = smartrecruiters.fetch({"id": 1, "name": "Acme", "identifier": "AcmeFoods", "config": {}}, c)
        self.assertTrue(r.complete)
        self.assertEqual([j.external_id for j in r.jobs], ["1", "4"], "remote and IT postings are left out")
        listed = [u for u, _ in c.calls if "?" in u]
        self.assertEqual(len(listed), 2, "two pages: offset 0, then offset 3")
        self.assertEqual(r.requests, 4)
        j = r.jobs[0]
        self.assertEqual(j.job_url, "https://jobs.smartrecruiters.com/AcmeFoods/1-job")
        self.assertEqual(j.apply_url, "https://jobs.smartrecruiters.com/AcmeFoods/1-job?oga=true")
        self.assertEqual((j.company, j.city, j.state, j.country, j.employment_type), ("Acme Foods", "Chicago", "IL", "US", "Part-time"))
        n = normalize(j)
        self.assertEqual((n.pay_min, n.pay_max, n.pay_unit), (17.5, 19.0, "hour"), "pay comes from the job ad text")
        self.assertEqual(n.original_job_url, "https://jobs.smartrecruiters.com/AcmeFoods/1-job")

    def test_detail_limit_marks_the_list_incomplete(self):
        r = smartrecruiters.fetch({"id": 1, "name": "Acme", "identifier": "AcmeFoods", "config": {"maxDetails": 1}}, FakeClient(routes()))
        self.assertFalse(r.complete, "postings not read this run must not be closed")
        self.assertEqual(len(r.jobs), 1)
        self.assertTrue(any("next run" in x for x in r.notes))

    def test_closed_or_private_postings_are_skipped(self):
        hidden = {"1": (200, {**detail(PAGE1[0]), "active": False}), "4": (200, {**detail(PAGE2[0]), "visibility": "INTERNAL"})}
        r = smartrecruiters.fetch({"id": 1, "name": "Acme", "identifier": "AcmeFoods", "config": {}}, FakeClient(routes(hidden)))
        self.assertEqual(r.jobs, [])

    def test_bad_identifier_is_an_error(self):
        c = FakeClient({BASE + "?": (200, {"message": "not found"})})
        with self.assertRaises(Exception):
            smartrecruiters.fetch({"id": 1, "name": "Acme", "identifier": "AcmeFoods", "config": {}}, c)


def nj(**kw):
    base = dict(external_id="1", title="Dishwasher", company="A", description="x" * 100, original_job_url="https://a",
                application_url="https://a", city="Chicago", state="IL", zip="60614", country="US", remote=False,
                posted_at=None, expires_at=None, employment_type="part_time", pay_min=None, pay_max=None, pay_unit="hour",
                experience_years=0, experience_level=None, category="restaurant-food-service")
    base.update(kw)
    return NormalizedJob(**base)


class SpecialScreen(unittest.TestCase):
    def test_rules(self):
        self.assertIsNone(outside_special(nj()), "no pay listed: kept (shown apart)")
        self.assertIsNone(outside_special(nj(pay_min=18, pay_max=22)))
        self.assertIsNone(outside_special(nj(pay_min=None, pay_max=25)))
        self.assertEqual(outside_special(nj(pay_min=26, pay_max=30)), "pay starts above $25/hour")
        self.assertEqual(outside_special(nj(pay_min=62000, pay_unit="year")), "pay starts above $25/hour")
        self.assertIsNone(outside_special(nj(pay_min=40000, pay_unit="year")))
        self.assertEqual(outside_special(nj(remote=True)), "remote")
        self.assertEqual(outside_special(nj(country="CA", state=None)), "outside the US")
        self.assertEqual(outside_special(nj(category=None)), "no matching job category")
        self.assertEqual(outside_special(nj(title="Software Engineer, Warehouse Robotics", category="warehouse-distribution")), "IT job")

    def test_it_titles(self):
        for t in ["Senior Software Engineer", "Data Analyst", "IT Support Specialist", "DevOps Engineer", "Help Desk Technician", "Java Developer"]:
            self.assertTrue(looks_like_it(t), t)
        for t in ["Dishwasher", "Warehouse Associate", "Delivery Driver", "Housekeeper", "Maintenance Technician", "Cashier", "Security Officer"]:
            self.assertFalse(looks_like_it(t), t)


if __name__ == "__main__":
    unittest.main()
