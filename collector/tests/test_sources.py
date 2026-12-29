"""Each source adapter against canned responses (no network)."""
import unittest
from types import SimpleNamespace

from collector.http import PoliteClient
from collector.sources import ashby, authorized_api, greenhouse, lever, rss
from collector.sources.common import SourceError
from tests.helpers import ASHBY, GREENHOUSE, JOOBLE, LEVER, RSS, FakeClient, usajobs_page


def src(kind, identifier, **config):
    return {"id": 1, "name": "Acme", "kind": kind, "identifier": identifier, "config": config}


class Sources(unittest.TestCase):
    def test_greenhouse(self):
        c = FakeClient({"https://boards-api.greenhouse.io/v1/boards/acme/jobs": (200, GREENHOUSE)})
        r = greenhouse.fetch(src("greenhouse", "acme"), c)
        self.assertTrue(r.complete)
        self.assertEqual(len(r.jobs), 4)
        j = r.jobs[0]
        self.assertEqual((j.external_id, j.company, j.apply_url), ("101", "Acme", "https://job-boards.greenhouse.io/acme/jobs/101"))
        self.assertIn("<p>", j.description_html, "escaped HTML is unescaped")
        self.assertEqual(j.posted_at.year, 2026)

    def test_lever_pages_and_salary(self):
        c = FakeClient({"https://api.lever.co/v0/postings/carely": (200, LEVER)})
        r = lever.fetch(src("lever", "carely"), c)
        j = r.jobs[0]
        self.assertEqual((j.salary_min, j.salary_max, j.salary_period), (18, 22, "hour"))
        self.assertEqual(j.apply_url, "https://jobs.lever.co/carely/abc-1/apply")
        self.assertIn("CPR", j.description_html)
        self.assertEqual(len(c.calls), 1, "a short page ends the paging")

    def test_ashby_skips_unlisted(self):
        c = FakeClient({"https://api.ashbyhq.com/posting-api/job-board/acme": (200, ASHBY)})
        r = ashby.fetch(src("ashby", "acme"), c)
        self.assertEqual([j.external_id for j in r.jobs], ["u-1"])
        self.assertEqual((r.jobs[0].salary_min, r.jobs[0].salary_period, r.jobs[0].state), (20, "hour", "Colorado"))

    def test_rss_reads_items_and_title_locations(self):
        c = FakeClient({"https://careers.example.org/feed": (200, RSS)})
        r = rss.fetch(src("rss", "https://careers.example.org/feed"), c)
        self.assertEqual(len(r.jobs), 1, "non-http links are dropped")
        j = r.jobs[0]
        self.assertEqual((j.external_id, j.title, j.location_text), ("job-77", "Housekeeper", "Phoenix, AZ"))
        self.assertEqual(c.calls[0][0], "https://careers.example.org/feed")

    def test_rss_honours_robots(self):
        c = FakeClient({"https://careers.example.org/feed": (200, RSS)}, disallow=("https://careers.example.org/",))
        with self.assertRaises(Exception) as e:
            rss.fetch(src("rss", "https://careers.example.org/feed"), c)
        self.assertIn("robots.txt", str(e.exception))

    def test_rss_rejects_entities(self):
        with self.assertRaises(SourceError):
            rss.parse_feed('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><rss><channel></channel></rss>', src("rss", "x"))


class Jooble(unittest.TestCase):
    def ctx(self, key="secret-key", budget_left=10, reserved=0):
        spent = {"n": 0, "calls": []}

        def spend(api, budget):
            spent["n"] += 1
            spent["calls"].append((api, budget))
            return spent["n"] <= budget_left
        repo = SimpleNamespace(zip_places=lambda zips: {z: {"city": "Chicago", "state": "IL"} for z in zips if z != "00000"}, spend_api=spend,
                               reserved_api=lambda api: reserved)
        return SimpleNamespace(settings=SimpleNamespace(jooble_api_key=key, jooble_daily_budget=90), repo=repo, out_of_time=lambda: False, day=0), spent

    def test_search_and_exact_ids(self):
        c = FakeClient({"https://jooble.org/api/": (200, JOOBLE)})
        ctx, _ = self.ctx()
        r = authorized_api.fetch(src("authorized_api", "jooble", zips=["60614", "00000"]), c, ctx=ctx)
        self.assertFalse(r.complete, "search results never close jobs by absence")
        self.assertEqual([j.external_id for j in r.jobs], ["-1234567890123456789"])
        self.assertEqual(c.calls[0][1]["location"], "Chicago, IL")
        self.assertIn("unknown ZIP 00000", r.notes)

    def test_budget_stops_the_run(self):
        c = FakeClient({"https://jooble.org/api/": (200, JOOBLE)})
        ctx, _ = self.ctx(budget_left=1)
        r = authorized_api.fetch(src("authorized_api", "jooble", zips=["60614", "10001", "90012"]), c, ctx=ctx)
        self.assertEqual(len(c.calls), 1)
        self.assertIn("stopped: daily Jooble budget used", r.notes)

    def test_each_day_continues_the_rotation(self):
        """With 2 ZIPs x 2 keywords and a budget of 3 a day, day 1 starts at the search day 0 did not reach."""
        seen = []
        for day in (0, 1):
            c = FakeClient({"https://jooble.org/api/": (200, JOOBLE)})
            ctx, _ = self.ctx(budget_left=3)
            ctx.day, ctx.settings.jooble_daily_budget = day, 3
            authorized_api.fetch(src("authorized_api", "jooble", zips=["60614", "10001"], keywords=["cook", "driver"]), c, ctx=ctx)
            seen.append([call[1]["keywords"] for call in c.calls])
        self.assertEqual(seen[0], ["cook", "driver", "cook"])
        self.assertEqual(seen[1][0], "driver", "day 1 begins with the 4th search")

    def test_region_source_has_its_own_share(self):
        """'jooble:mountain-west' searches every job near each place, counted against its own share; the main
        source's share is the budget less what the region sources set aside."""
        c = FakeClient({"https://jooble.org/api/": (200, JOOBLE)})
        ctx, spent = self.ctx()
        authorized_api.fetch(src("authorized_api", "jooble:mountain-west", zips=["83702", "59101"], allJobs=True, keywords=["cook"], dailyRequests=18), c, ctx=ctx)
        self.assertEqual([call[1]["keywords"] for call in c.calls], ["", ""], "every job near each place: no keyword")
        self.assertEqual(spent["calls"][0], ("jooble:mountain-west", 18))
        c = FakeClient({"https://jooble.org/api/": (200, JOOBLE)})
        ctx, spent = self.ctx(reserved=18)
        authorized_api.fetch(src("authorized_api", "jooble", zips=["60614"], keywords=["cook"]), c, ctx=ctx)
        self.assertEqual(spent["calls"][0], ("jooble", 72))

    def test_needs_a_key(self):
        ctx, _ = self.ctx(key="")
        with self.assertRaises(SourceError):
            authorized_api.fetch(src("authorized_api", "jooble", zips=["60614"]), FakeClient(), ctx=ctx)


class Usajobs(unittest.TestCase):
    def ctx(self, key="usa-key", email=""):
        return SimpleNamespace(settings=SimpleNamespace(usajobs_api_key=key, usajobs_email=email), out_of_time=lambda: False)

    def test_reads_every_page_of_every_keyword(self):
        def route(url, _):
            page = int(url.split("&Page=")[1].split("&")[0])
            return 200, usajobs_page(page, 2, [page * 10 + 1, page * 10 + 2])
        c = FakeClient({"https://data.usajobs.gov/api/search": route})
        r = authorized_api.fetch(src("authorized_api", "usajobs", keywords=["nursing assistant", "cook"]), c, ctx=self.ctx(email="me@example.com"))
        self.assertTrue(r.complete, "a full keyword search lists every open announcement")
        self.assertEqual(len(c.calls), 4)
        self.assertIn("WhoMayApply=public", c.calls[0][0])
        self.assertEqual(c.last_headers["Authorization-Key"], "usa-key")
        self.assertEqual(c.last_headers["User-Agent"], "me@example.com")
        j = r.jobs[0]
        self.assertEqual(len(r.jobs), 4)
        self.assertEqual((j.city, j.state, j.salary_min, j.salary_period, j.employment_type), ("Sioux Falls", "South Dakota", 40121.0, "year", "Part-time"))
        self.assertEqual(j.job_url, "https://www.usajobs.gov/job/11")
        self.assertEqual(j.expires_at.year, 2027)
        self.assertIn("Take vital signs", j.description_text)
        self.assertIn("2 locations", j.description_text)

    def test_region_source_searches_every_announcement_in_each_place(self):
        c = FakeClient({"https://data.usajobs.gov/api/search": (200, usajobs_page(1, 1, [1, 2]))})
        r = authorized_api.fetch(src("authorized_api", "usajobs:mountain-west", locations=["Idaho", "Montana"]), c, ctx=self.ctx())
        self.assertEqual(len(c.calls), 2)
        self.assertIn("LocationName=Idaho", c.calls[0][0])
        self.assertIn("LocationName=Montana", c.calls[1][0])
        self.assertNotIn("Keyword=", c.calls[0][0])
        self.assertEqual(len(r.jobs), 2)

    def test_page_limit_means_incomplete(self):
        c = FakeClient({"https://data.usajobs.gov/api/search": (200, usajobs_page(1, 99, [1]))})
        r = authorized_api.fetch(src("authorized_api", "usajobs", keywords=["clerk"]), c, ctx=self.ctx())
        self.assertFalse(r.complete)
        self.assertEqual(len(c.calls), authorized_api.USAJOBS_MAX_PAGES)

    def test_needs_key_and_keywords(self):
        with self.assertRaises(SourceError):
            authorized_api.fetch(src("authorized_api", "usajobs", keywords=["cook"]), FakeClient(), ctx=self.ctx(key=""))
        with self.assertRaises(SourceError):
            authorized_api.fetch(src("authorized_api", "usajobs"), FakeClient(), ctx=self.ctx())


class Client(unittest.TestCase):
    def test_retry_after_is_bounded(self):
        self.assertEqual(PoliteClient._retry_after("5", 1), 5.0)
        self.assertEqual(PoliteClient._retry_after("999", 1), 60.0)
        self.assertEqual(PoliteClient._retry_after(None, 3), 8.0)

    def test_only_http(self):
        with self.assertRaises(Exception):
            PoliteClient("t").get("file:///etc/passwd")


if __name__ == "__main__":
    unittest.main()
