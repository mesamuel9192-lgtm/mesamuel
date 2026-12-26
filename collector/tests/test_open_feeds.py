"""OnJob.io and YubHub feeds against canned responses (no network)."""
import unittest
from types import SimpleNamespace

from collector.sources import authorized_api
from collector.sources.common import SourceError
from tests.helpers import FakeClient


def src(identifier, **config):
    return {"id": 9, "name": identifier, "kind": "authorized_api", "identifier": identifier, "config": config}


CTX = SimpleNamespace(out_of_time=lambda: False)


def onjob_job(i, country="US", url=None, **kw):
    return {"id": f"oj-{i}", "title": "Warehouse Associate", "company": "Acme", "url": url or f"https://onjob.io/job/warehouse-{i}",
            "applyUrl": "https://elsewhere.example/apply", "location": "Dayton, Ohio, United States", "city": "Dayton", "state": "Ohio",
            "country": "United States", "countryCode": country, "remote": False, "employmentType": "Full Time", "category": "Other",
            "salary": "$18–$20", "salaryMin": 18, "salaryMax": 20, "currency": "USD", "datePosted": "2026-12-20T10:00:00Z",
            "descriptionHtml": "<p>Pick and pack orders in our Dayton warehouse.</p>",
            "jsonLd": {"validThrough": "2027-01-20T00:00:00Z",
                       "baseSalary": {"@type": "MonetaryAmount", "currency": "USD", "value": {"minValue": 18, "maxValue": 20, "unitText": "HOUR"}}},
            **kw}


def yub_job(i, country="US", remote=False, apply="https://jobs.example.com/apply/1"):
    j = {"@type": "JobPosting", "identifier": {"name": "YubHub", "value": f"job_{i}"}, "title": "Cook", "description": "<p>Prep and cook.</p>",
         "url": apply, "x-apply-url": apply, "hiringOrganization": {"name": "Diner Co"}, "x-work-arrangement": "remote" if remote else "onsite",
         "x-salary-range": "$17 - $19", "datePosted": "2026-12-22T00:00:00Z", "validThrough": "2027-02-01T00:00:00Z",
         "jobLocation": {"@type": "Place", "address": {"addressLocality": "Austin", "addressRegion": "TX", "addressCountry": country}},
         "employmentType": "FULL_TIME", "occupationalCategory": "Hospitality",
         "baseSalary": {"currency": "USD", "value": {"minValue": 17, "maxValue": 19, "unitText": "HOUR"}}}
    if remote:
        j["jobLocationType"] = "TELECOMMUTE"
    return j


class OnJob(unittest.TestCase):
    def test_us_jobs_link_and_apply_on_onjob(self):
        feed = {"page": 1, "next": None, "jobs": [onjob_job(1), onjob_job(2, country="IN"), onjob_job(3, url="https://evil.example/x")]}
        c = FakeClient({"https://onjob.io/feeds/jobs.json": (200, feed)})
        r = authorized_api.fetch(src("onjob"), c, ctx=CTX)
        self.assertTrue(r.complete, "every page read: a job missing from the feed has closed")
        self.assertEqual([j.external_id for j in r.jobs], ["oj-1"], "US only, and only onjob.io listing pages")
        j = r.jobs[0]
        self.assertEqual(j.apply_url, "https://onjob.io/job/warehouse-1", "applications go to the OnJob.io page, not the feed's applyUrl")
        self.assertEqual((j.salary_min, j.salary_max, j.salary_period, j.country), (18, 20, "hour", "US"))
        self.assertEqual(j.expires_at.year, 2027)

    def test_follows_next_pages(self):
        c = FakeClient({"https://onjob.io/feeds/jobs/2.json": (200, {"next": None, "jobs": [onjob_job(2)]}),
                        "https://onjob.io/feeds/jobs.json": (200, {"next": "/feeds/jobs/2.json", "jobs": [onjob_job(1)]})})
        r = authorized_api.fetch(src("onjob"), c, ctx=CTX)
        self.assertEqual(sorted(j.external_id for j in r.jobs), ["oj-1", "oj-2"])
        self.assertEqual(r.requests, 2)

    def test_next_page_off_site_is_refused(self):
        c = FakeClient({"https://onjob.io/feeds/jobs.json": (200, {"next": "https://other.example/feed.json", "jobs": []})})
        with self.assertRaises(SourceError):
            authorized_api.fetch(src("onjob"), c, ctx=CTX)

    def test_time_budget_marks_incomplete(self):
        c = FakeClient({"https://onjob.io/feeds/jobs.json": (200, {"next": None, "jobs": [onjob_job(1)]})})
        r = authorized_api.fetch(src("onjob"), c, ctx=SimpleNamespace(out_of_time=lambda: True))
        self.assertFalse(r.complete)


class YubHub(unittest.TestCase):
    def test_reads_configured_feeds_us_only(self):
        c = FakeClient({
            "https://feeds.yubhub.co/facet/category/hospitality.json": (200, {"jobs": [yub_job(1), yub_job(2, country="GB"), yub_job(3, remote=True)]}),
            "https://feeds.yubhub.co/facet/country/us.json": (200, {"jobs": [yub_job(1), yub_job(4, apply="http://insecure.example/a")]}),
        })
        r = authorized_api.fetch(src("yubhub", feeds=["category/hospitality", "country/us", "../etc"]), c, ctx=CTX)
        self.assertFalse(r.complete, "a feed holds the newest 100 only: missing jobs are not closed")
        self.assertEqual(sorted(j.external_id for j in r.jobs), ["job_1", "job_3"], "US, https, each job once")
        j = next(j for j in r.jobs if j.external_id == "job_1")
        self.assertEqual((j.city, j.state, j.salary_min, j.salary_period, j.remote), ("Austin", "TX", 17, "hour", False))
        self.assertEqual(j.apply_url, "https://jobs.example.com/apply/1", "apply on the employer's own page")
        self.assertTrue(next(j for j in r.jobs if j.external_id == "job_3").remote)
        self.assertTrue(any("../etc" in n for n in r.notes), "odd feed paths are not requested")
        self.assertEqual(r.requests, 2)

    def test_one_failing_feed_does_not_stop_the_rest(self):
        c = FakeClient({"https://feeds.yubhub.co/facet/category/retail.json": (200, {"jobs": [yub_job(5)]})})
        r = authorized_api.fetch(src("yubhub", feeds=["category/missing", "category/retail"]), c, ctx=CTX)
        self.assertEqual([j.external_id for j in r.jobs], ["job_5"])

    def test_all_feeds_failing_is_an_error(self):
        with self.assertRaises(SourceError):
            authorized_api.fetch(src("yubhub", feeds=["category/missing"]), FakeClient({}), ctx=CTX)


if __name__ == "__main__":
    unittest.main()
