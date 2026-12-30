"""Apify ATS Jobs Scraper: input from config, spending limits, runs picked up later, US jobs only."""
import unittest
from types import SimpleNamespace

from collector.sources import apify, authorized_api
from collector.sources.common import SourceError
from tests.helpers import FakeClient

API = "https://api.apify.com/v2"


def row(job_id="j1", **over):
    d = {"ats": "workable", "company": "acme-care", "companyName": None, "jobId": job_id, "title": "Caregiver",
         "location": "Austin, TX", "locations": ["Austin, TX"], "country": "US", "remote": False, "workplaceType": "onsite",
         "employmentType": "Part-time", "postedAt": "2026-12-20T10:00:00Z", "url": f"https://apply.workable.com/acme-care/j/{job_id}/",
         "applyUrl": f"https://apply.workable.com/acme-care/j/{job_id}/apply/", "salary": {"min": 16, "max": 19, "currency": "USD", "interval": "1 HOUR", "text": "$16-$19/hr"},
         "descriptionText": "Help clients with daily living.", "descriptionHtml": None}
    d.update(over)
    return d


class Repo:
    def __init__(self, pending=None):
        self.pending, self.saved, self.cleared = pending, [], 0

    def apify_pending(self, source_id):
        return self.pending

    def apify_save(self, source_id, run_id, dataset_id):
        self.saved.append((run_id, dataset_id))
        self.pending = {"run_id": run_id, "dataset_id": dataset_id}

    def apify_clear(self, source_id):
        self.cleared += 1
        self.pending = None


def src(**cfg):
    return {"id": 9, "kind": "authorized_api", "identifier": "apify", "name": "Apify",
            "config": {"searchAllBoards": True, "keywords": ["caregiver"], "waitMinutes": 1, **cfg}}


def ctx(repo, token="apify-token", out=False):
    return SimpleNamespace(settings=SimpleNamespace(apify_api_token=token), repo=repo, out_of_time=lambda: out)


def run(status, rid="r1", ds="d1", **extra):
    return (200, {"data": {"id": rid, "status": status, "defaultDatasetId": ds, **extra}})


class InputTest(unittest.TestCase):
    def test_config_becomes_actor_input(self):
        data = apify.build_input({"companies": ["lever:acme", " "], "keywords": ["cook"], "excludeKeywords": ["chef de cuisine"],
                                  "locations": ["TX"], "boardSystems": ["workable", "nope"], "maxBoards": 400, "maxJobsPerCompany": 20})
        self.assertEqual(data["companies"], ["lever:acme"])
        self.assertEqual(data["titleKeywords"], ["cook"])
        self.assertEqual(data["excludeTitleKeywords"], ["chef de cuisine"])
        self.assertEqual(data["locationKeywords"], ["TX"])
        self.assertEqual(data["boardSystems"], ["workable"])
        self.assertEqual((data["maxBoards"], data["maxJobsPerCompany"]), (400, 20))
        self.assertFalse(data["searchAllBoards"])

    def test_needs_companies_or_all_boards(self):
        with self.assertRaises(SourceError):
            apify.build_input({"keywords": ["cook"]})


class RowsTest(unittest.TestCase):
    def test_maps_a_job(self):
        [j] = apify.rows_to_jobs([row()])
        self.assertEqual(j.external_id, "workable:acme-care:j1")
        self.assertEqual(j.company, "Acme Care")
        self.assertEqual(j.location_text, "Austin, TX")
        self.assertEqual(j.country, "US")
        self.assertEqual((j.salary_min, j.salary_max, j.salary_period), (16, 19, "hour"))
        self.assertTrue(j.apply_url.endswith("/apply/"))
        self.assertFalse(j.remote)

    def test_picks_the_us_place_and_reads_workplace_type(self):
        [j] = apify.rows_to_jobs([row(location="Remote (Canada)", locations=["Remote (Canada)", "Miami, FL (HQ)"], country=None,
                                      remote=True, workplaceType="hybrid")])
        self.assertEqual(j.location_text, "Miami, FL")
        self.assertFalse(j.remote)        # hybrid is not remote, whatever the "remote" flag says

    def test_skips_jobs_outside_the_us_bad_links_and_repeats(self):
        jobs = apify.rows_to_jobs([row("a", location="Berlin", locations=["Berlin"], country="DE"),
                                   row("b", url="http://insecure.example.com/job"),
                                   row("c"), row("c"), "not a job"])
        self.assertEqual([j.external_id for j in jobs], ["workable:acme-care:c"])

    def test_no_pay_in_other_currencies(self):
        [j] = apify.rows_to_jobs([row(salary={"min": 30000, "max": 35000, "currency": "EUR", "interval": "1 YEAR"})])
        self.assertIsNone(j.salary_min)


class FetchTest(unittest.TestCase):
    def test_needs_the_token(self):
        with self.assertRaises(SourceError):
            apify.fetch(src(), FakeClient(), ctx=ctx(Repo(), token=""))

    def test_starts_a_capped_run_waits_and_imports(self):
        repo = Repo()
        client = FakeClient({
            f"{API}/acts/storesignal~ats-jobs-scraper/runs": run("RUNNING"),
            f"{API}/actor-runs/r1": run("SUCCEEDED", usageTotalUsd=0.42),
            f"{API}/datasets/d1/items": (200, [row("a"), row("b")]),
        })
        res = authorized_api.fetch(src(maxJobs=500, maxChargeUsd=1.5), client, ctx=ctx(repo))
        start_url, payload = client.calls[0]
        self.assertIn("maxItems=500", start_url)
        self.assertIn("maxTotalChargeUsd=1.5", start_url)
        self.assertEqual(payload["titleKeywords"], ["caregiver"])
        self.assertTrue(payload["searchAllBoards"])
        self.assertEqual(client.last_headers.get("Authorization"), "Bearer apify-token")
        self.assertNotIn("apify-token", " ".join(u for u, _ in client.calls))    # never in a URL (or a log)
        self.assertEqual(len(res.jobs), 2)
        self.assertFalse(res.complete)
        self.assertEqual(repo.saved, [("r1", "d1")])
        self.assertEqual(repo.cleared, 1)
        self.assertIn("cost $0.42", "; ".join(res.notes))

    def test_a_run_still_going_is_kept_for_later(self):
        repo = Repo()
        client = FakeClient({f"{API}/acts/": run("RUNNING"), f"{API}/actor-runs/r1": run("RUNNING")})
        res = apify.fetch(src(checkAgainMinutes=20), client, ctx=ctx(repo, out=True))
        self.assertEqual(res.jobs, [])
        self.assertAlmostEqual(res.retry_in_hours, 20 / 60)
        self.assertIsNotNone(repo.pending)
        self.assertEqual(repo.cleared, 0)

    def test_picks_up_the_waiting_run_instead_of_starting_another(self):
        repo = Repo(pending={"run_id": "r7", "dataset_id": "d7"})
        client = FakeClient({
            f"{API}/actor-runs/r7": run("ABORTED", rid="r7", ds="d7", statusMessage="Spending limit reached"),
            f"{API}/datasets/d7/items": (200, [row("x")]),
        })
        res = apify.fetch(src(complete=True), client, ctx=ctx(repo))
        self.assertFalse(any("/acts/" in u for u, _ in client.calls))
        self.assertEqual(len(res.jobs), 1)
        self.assertFalse(res.complete)            # an aborted run is never a full list
        self.assertIn("Spending limit reached", "; ".join(res.notes))
        self.assertIsNone(repo.pending)

    def test_a_failed_run_is_an_error_and_is_forgotten(self):
        repo = Repo(pending={"run_id": "r2", "dataset_id": "d2"})
        client = FakeClient({f"{API}/actor-runs/r2": run("FAILED", rid="r2")})
        with self.assertRaises(Exception):
            apify.fetch(src(), client, ctx=ctx(repo))
        self.assertIsNone(repo.pending)

    def test_reads_the_dataset_page_by_page(self):
        pages = {0: [row(f"p{i}") for i in range(apify.PAGE)], apify.PAGE: [row("last")]}

        def items(url, _payload):
            off = int(url.split("offset=")[1].split("&")[0])
            return 200, pages.get(off, [])

        client = FakeClient({f"{API}/datasets/d1/items": items})
        got, all_read, n = apify.dataset_items(client, "t", "d1", ctx=ctx(Repo()), limit=5000)
        self.assertEqual((len(got), all_read, n), (apify.PAGE + 1, True, 2))


if __name__ == "__main__":
    unittest.main()
