"""Workable, Teamtailor and Pinpoint public job feeds (no network)."""
import unittest

from collector.processing.normalize import normalize
from collector.sources import pinpoint, teamtailor, workable
from tests.helpers import FakeClient

SRC = {"id": 1, "name": "Acme Care", "identifier": "acme", "config": {}}


def wk_job(code, title, city, region, country="United States", cc="US", hidden=False):
    return {"title": title, "shortcode": code, "employment_type": "Full-time", "telecommuting": False,
            "url": f"https://apply.workable.com/j/{code}", "application_url": f"https://apply.workable.com/j/{code}/apply",
            "published_on": "2026-12-20", "country": country, "city": city, "state": region,
            "locations": [{"country": country, "countryCode": cc, "city": city, "region": region, "hidden": hidden}],
            "description": "<p>Help residents with daily living. Pay: $18 - $21 per hour.</p>"}


class Workable(unittest.TestCase):
    def test_us_jobs_once_each_with_the_employers_links(self):
        feed = {"name": "Acme", "jobs": [
            wk_job("AAA1", "Caregiver", "Chicago", "Illinois"),
            wk_job("AAA1", "Caregiver", "Evanston", "Illinois"),          # same job, second location
            wk_job("BBB2", "Cook", "Toronto", "Ontario", "Canada", "CA"),  # not in the US
            wk_job("CCC3", "Driver", "Austin", "Texas", hidden=True),      # hidden location, but country says US
        ]}
        c = FakeClient({"https://www.workable.com/api/accounts/acme?details=true": (200, feed)})
        r = workable.fetch(SRC, c)
        self.assertTrue(r.complete)
        self.assertEqual([j.external_id for j in r.jobs], ["AAA1", "CCC3"])
        j = r.jobs[0]
        self.assertEqual((j.city, j.state, j.country), ("Chicago", "Illinois", "US"))
        self.assertEqual(j.job_url, "https://apply.workable.com/j/AAA1")
        self.assertEqual(j.apply_url, "https://apply.workable.com/j/AAA1/apply")
        n = normalize(j)
        self.assertEqual((n.pay_min, n.pay_max, n.pay_unit), (18.0, 21.0, "hour"))
        self.assertEqual(n.state, "IL")


TT_ITEM = """<item><title>{title}</title><description>&lt;p&gt;Serve guests.&lt;/p&gt;</description>
<pubDate>Sun, 20 Dec 2026 10:00:00 +0000</pubDate><link>https://acme.teamtailor.com/jobs/{n}-job</link>
<remoteStatus>none</remoteStatus><guid>g-{n}</guid><tt:locations><tt:location><tt:name/>
<tt:address>{address}</tt:address><tt:zip>{zip}</tt:zip><tt:city>{city}</tt:city><tt:country>{country}</tt:country>
</tt:location></tt:locations></item>"""


def tt_feed(items):
    return ('<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel>'
            + "".join(TT_ITEM.format(**i) for i in items) + "</channel></rss>")


class Teamtailor(unittest.TestCase):
    def test_reads_pages_and_keeps_us_jobs(self):
        page1 = [dict(title=f"Server {n}", n=n, address="12 Main St, Denver, CO 80202", zip="80202", city="Denver",
                      country="United States") for n in range(100)]
        page2 = [dict(title="Host", n=100, address="Oslo", zip="", city="Oslo", country="Norway")]

        def route(url, _):
            return 200, tt_feed(page1 if "offset=0" in url else page2 if "offset=100" in url else [])
        c = FakeClient({"https://acme.teamtailor.com/jobs.rss": route})
        r = teamtailor.fetch(SRC, c)
        self.assertTrue(r.complete)
        self.assertEqual(r.requests, 2, "the second page is short, so reading stops")
        self.assertEqual(len(r.jobs), 100, "the Norway job is left out")
        j = r.jobs[0]
        self.assertEqual((j.city, j.state, j.postal_code, j.country), ("Denver", "CO", "80202", "US"))
        self.assertEqual(j.job_url, "https://acme.teamtailor.com/jobs/0-job")

    def test_entities_are_refused_and_bad_names_rejected(self):
        bad = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><rss><channel></channel></rss>'
        with self.assertRaises(Exception):
            teamtailor.fetch(SRC, FakeClient({"https://acme.teamtailor.com/": (200, bad)}))
        with self.assertRaises(ValueError):
            teamtailor.fetch({**SRC, "identifier": "evil.com/x"}, FakeClient())


def pp_post(i, province, name, comp=False):
    return {"id": str(i), "title": f"Inspector {i}", "url": f"https://acme.pinpointhq.com/en/postings/{i}",
            "description": "<p>Inspect roads.</p>", "benefits_header": "Benefits", "benefits": "<ul><li>401(k)</li></ul>",
            "employment_type_text": "Full Time", "workplace_type": "onsite", "deadline_at": None,
            "compensation_visible": comp, "compensation_minimum": 25, "compensation_maximum": 30,
            "compensation_currency": "USD", "compensation_frequency": "hourly",
            "location": {"city": name.split(",")[0], "name": name, "postal_code": "", "province": province}}


class Pinpoint(unittest.TestCase):
    def test_us_states_only_and_pay_only_when_shown(self):
        feed = {"data": [pp_post(1, "Ohio", "Cincinnati, OH", comp=True), pp_post(2, "Ontario", "Toronto, ON"),
                         pp_post(3, "", "Charleston, WV"), pp_post(4, "Ohio", "Dayton, OH")]}
        r = pinpoint.fetch(SRC, FakeClient({"https://acme.pinpointhq.com/postings.json": (200, feed)}))
        self.assertEqual([j.external_id for j in r.jobs], ["1", "3", "4"])
        a, b, c = r.jobs
        self.assertEqual((a.state, a.salary_min, a.salary_max, a.salary_period), ("OH", 25, 30, "hour"))
        self.assertEqual(b.state, "WV", "state from the location name when the province is empty")
        self.assertIsNone(c.salary_min, "pay the employer hides is not shown")
        self.assertIn("Benefits", a.description_html)
        self.assertEqual(a.apply_url, "https://acme.pinpointhq.com/en/postings/1")

    def test_identifier_must_be_a_subdomain(self):
        with self.assertRaises(ValueError):
            pinpoint.fetch({**SRC, "identifier": "acme.evil.com/"}, FakeClient())


if __name__ == "__main__":
    unittest.main()
