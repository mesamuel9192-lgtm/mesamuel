"""Bandana through the agent-data API: budgeted calls, no repeat calls for known postings, only importable postings."""
import unittest
from types import SimpleNamespace

from collector.sources import authorized_api, bandana
from tests.helpers import FakeClient

BASE = "https://api.agent-data.dev/bandana-com/v1"
AREA = {"name": "Chicago, IL", "north": 42.05, "south": 41.70, "east": -87.52, "west": -87.90, "zoom": 10}
SEARCH = {"page": 1, "jobs": [
    {"uuid": "a1", "role": {"name": "Cashier"}, "sponsored": False},
    {"uuid": "b2", "role": {"name": "Barista"}},
    {"uuid": "s9", "role": {"name": "Ad"}, "isSponsoredSlot": True},
    {"uuid": "c3", "role": {"name": "Stocker"}},
    {"uuid": "d4", "role": {"name": "Dishwasher"}},
    {"uuid": "a1", "role": {"name": "Cashier"}},
]}


def posting(uuid, **over):
    d = {"uuid": uuid, "appLink": f"https://jobs.example.com/apply/{uuid}", "expired": False,
         "role": {"name": "Cashier", "jobType": "Part-time", "description": "<p>Ring up sales and help guests.</p>"},
         "company": {"name": "Corner Market"}, "payQuantity": 17, "maxPayQuantity": 19, "payUnit": "Hourly",
         "location": {"city": "Chicago", "state": "IL", "zipcode": "60614", "country": "US", "lat": 41.92, "long": -87.65}}
    d.update(over)
    return d


def src(**cfg):
    return {"id": 7, "kind": "authorized_api", "identifier": "bandana", "name": "Bandana", "config": {"areas": [AREA], **cfg}}


class Repo:
    def __init__(self, saved=(), skipped=(), budget_left=100):
        self.saved, self.skipped_ids, self.left = set(saved), set(skipped), budget_left
        self.touched, self.skips, self.spent = [], [], 0

    def spend_api(self, api, budget):
        assert api == "bandana"
        self.spent += 1
        return self.spent <= min(budget, self.left)

    def known_external(self, source_id, ids):
        return {"saved": {i for i in ids if i in self.saved}, "skipped": {i for i in ids if i in self.skipped_ids}}

    def touch_seen(self, source_id, ids):
        self.touched += ids

    def skip_external(self, source_id, ext, reason):
        self.skips.append((ext, reason))


def ctx(repo, key="agent-key", budget=30, day=0):
    return SimpleNamespace(settings=SimpleNamespace(agent_data_api_key=key, bandana_daily_budget=budget), repo=repo,
                           out_of_time=lambda: False, day=day)


def client(details=None):
    details = details or {}

    def detail(url, _):
        u = url.rsplit("/", 1)[1]
        return (404, {"error": "not found"}) if u not in details else (200, details[u])
    # The detail prefix must come first: "/jobs/" would otherwise also match the search route.
    return FakeClient({f"{BASE}/jobs/": detail, f"{BASE}/jobs?": (200, SEARCH)})


class Bandana(unittest.TestCase):
    def test_imports_new_postings_with_their_own_application_link(self):
        repo = Repo()
        c = client({"a1": posting("a1"), "b2": posting("b2"), "c3": posting("c3"), "d4": posting("d4")})
        r = authorized_api.fetch(src(), c, ctx=ctx(repo))
        self.assertFalse(r.complete, "search results never close jobs by absence")
        self.assertEqual([j.external_id for j in r.jobs], ["a1", "b2", "c3", "d4"], "sponsored and repeated results are left out")
        j = r.jobs[0]
        self.assertEqual(j.apply_url, "https://jobs.example.com/apply/a1")
        self.assertEqual(j.job_url, j.apply_url)
        self.assertEqual((j.city, j.state, j.postal_code, j.country), ("Chicago", "IL", "60614", "United States"))
        self.assertEqual((j.salary_min, j.salary_max, j.salary_period), (17, 19, "hour"))
        self.assertIn("Ring up sales", j.description_text)
        self.assertNotIn("<p>", j.description_text)
        self.assertIsNone(j.posted_at, "no posting date is invented")
        self.assertEqual(c.last_headers.get("Authorization"), "Bearer agent-key")
        self.assertEqual(repo.spent, 5)
        self.assertIn("zoom=10", c.calls[0][0])
        self.assertIn("north=42.05", c.calls[0][0])

    def test_known_postings_cost_nothing(self):
        repo = Repo(saved={"a1", "b2"}, skipped={"c3"})
        c = client({"d4": posting("d4")})
        r = authorized_api.fetch(src(), c, ctx=ctx(repo))
        self.assertEqual([j.external_id for j in r.jobs], ["d4"])
        self.assertEqual(repo.touched, ["a1", "b2"], "saved listings are marked as seen again")
        self.assertEqual(len(c.calls), 2, "one search and one detail call")

    def test_postings_that_cannot_be_imported_are_remembered(self):
        repo = Repo()
        c = client({"a1": posting("a1", appLink=None), "b2": posting("b2", expired=True),
                    "c3": posting("c3", location={"city": "Toronto", "state": "ON", "country": "CA"})})
        r = authorized_api.fetch(src(), c, ctx=ctx(repo))
        self.assertEqual(r.jobs, [])
        self.assertEqual(dict(repo.skips), {"a1": "no application link", "b2": "expired", "c3": "not a US location", "d4": "not found"})

    def test_daily_budget_stops_before_any_extra_call(self):
        repo = Repo(budget_left=3)
        c = client({u: posting(u) for u in ("a1", "b2", "c3", "d4")})
        r = authorized_api.fetch(src(), c, ctx=ctx(repo))
        self.assertEqual(len(c.calls), 3)
        self.assertEqual([j.external_id for j in r.jobs], ["a1", "b2"])
        self.assertTrue(any("budget used" in n for n in r.notes))

    def test_no_budget_left_means_no_calls(self):
        repo = Repo(budget_left=0)
        c = client()
        r = authorized_api.fetch(src(), c, ctx=ctx(repo))
        self.assertEqual(c.calls, [])
        self.assertEqual(r.jobs, [])

    def test_areas_take_turns_by_day(self):
        areas = [dict(AREA, name=n, north=40 + i) for i, n in enumerate("ABC")]
        names = []
        for day in (0, 1, 2, 3):
            c = client()
            authorized_api.fetch(src(areas=areas), c, ctx=ctx(Repo(saved={"a1", "b2", "c3", "d4"}), day=day))
            names.append(c.calls[0][0].split("north=")[1].split("&")[0])
        self.assertEqual(names, ["40", "41", "42", "40"])

    def test_waits_quietly_without_a_key(self):
        c = client()
        r = authorized_api.fetch(src(), c, ctx=ctx(Repo(), key=""))
        self.assertEqual(c.calls, [])
        self.assertIn("waiting for the AGENT_DATA_API_KEY secret", r.notes)

    def test_summary_is_short(self):
        long = "This is one sentence about the job. " * 60
        s = bandana.summary(long)
        self.assertLessEqual(len(s), bandana.SUMMARY_CHARS)
        self.assertTrue(s.endswith("."))


if __name__ == "__main__":
    unittest.main()
