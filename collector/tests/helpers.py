"""Test doubles: an HTTP client that serves canned responses and records what was asked."""
from __future__ import annotations

import json

from collector.http import FetchError, NotAllowed, Response


class FakeClient:
    def __init__(self, routes: dict | None = None, disallow: tuple = ()):
        self.routes = routes or {}     # url prefix -> (status, body) or callable(url, payload) -> (status, body)
        self.disallow = disallow
        self.calls: list[tuple] = []
        self.requests = 0

    def _match(self, url: str, payload=None):
        for prefix, v in self.routes.items():
            if url.startswith(prefix):
                return v(url, payload) if callable(v) else v
        raise FetchError(f"no route for {url}")

    def _resp(self, url, payload=None, robots=False):
        self.calls.append((url, payload))
        self.requests += 1
        if robots and any(url.startswith(d) for d in self.disallow):
            raise NotAllowed("robots.txt does not allow " + url)
        status, body = self._match(url, payload)
        if isinstance(body, (dict, list)):
            body = json.dumps(body)
        return Response(status, url, body.encode() if isinstance(body, str) else body, {"content-type": "text/html; charset=utf-8"})

    def get(self, url, *, robots=True, headers=None):
        return self._resp(url, robots=robots)

    def get_json(self, url, *, robots=False, headers=None, max_body=None):
        self.last_headers = headers or {}
        r = self._resp(url, robots=robots)
        if r.status >= 400:
            raise FetchError(f"HTTP {r.status}", r.status)
        return r.json()

    def post_json(self, url, payload, *, robots=False, redact=None, headers=None):
        self.last_headers = headers or {}
        r = self._resp(url, payload, robots=robots)
        if r.status >= 400:
            raise FetchError(f"HTTP {r.status}", r.status)
        return r.json()


GREENHOUSE = {"jobs": [
    {"id": 101, "title": "Dishwasher", "absolute_url": "https://job-boards.greenhouse.io/acme/jobs/101",
     "location": {"name": "Chicago, IL"}, "first_published": "2026-12-01T10:00:00-05:00", "updated_at": "2026-12-10T10:00:00-05:00",
     "content": "&lt;p&gt;Keep dishes clean during dinner service. Pay: $17 - $19 per hour. Part-time.&lt;/p&gt;&lt;h3&gt;Requirements&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Food handler card&lt;/li&gt;&lt;li&gt;Able to lift 50 lbs&lt;/li&gt;&lt;/ul&gt;&lt;h3&gt;Preferred&lt;/h3&gt;&lt;ul&gt;&lt;li&gt;Spanish&lt;/li&gt;&lt;/ul&gt;"},
    {"id": 102, "title": "Line Cook", "absolute_url": "https://job-boards.greenhouse.io/acme/jobs/102",
     "location": {"name": "1601 Pearl St, Boulder, CO 80302"}, "content": "&lt;p&gt;Grill and saute on the line. 2+ years of kitchen experience.&lt;/p&gt;"},
    {"id": 103, "title": "Software Engineer", "absolute_url": "https://job-boards.greenhouse.io/acme/jobs/103",
     "location": {"name": "Remote"}, "content": "&lt;p&gt;Build things.&lt;/p&gt;"},
    {"id": 104, "title": "Barista", "absolute_url": "https://job-boards.greenhouse.io/acme/jobs/104",
     "location": {"name": "London, UK"}, "content": "&lt;p&gt;Coffee.&lt;/p&gt;"},
]}

LEVER = [
    {"id": "abc-1", "text": "Home Care Aide", "hostedUrl": "https://jobs.lever.co/carely/abc-1", "applyUrl": "https://jobs.lever.co/carely/abc-1/apply",
     "categories": {"location": "Austin, TX", "commitment": "Part-time"}, "createdAt": 1764500000000,
     "descriptionPlain": "Help seniors at home with meals and companionship.", "lists": [{"text": "Requirements", "content": "<li>CPR and First Aid</li><li>Valid driver's license</li>"}],
     "salaryRange": {"min": 18, "max": 22, "currency": "USD", "interval": "per-hour-wage"}},
]

ASHBY = {"jobs": [
    {"id": "u-1", "title": "Warehouse Associate", "jobUrl": "https://jobs.ashbyhq.com/acme/u-1", "applyUrl": "https://jobs.ashbyhq.com/acme/u-1/application",
     "isListed": True, "isRemote": False, "employmentType": "FullTime", "publishedAt": "2026-12-05T00:00:00Z", "location": "Denver",
     "address": {"postalAddress": {"addressLocality": "Denver", "addressRegion": "Colorado", "addressCountry": "United States"}},
     "descriptionPlain": "Pick and pack orders. Forklift experience a plus. Must lift 50 lbs.",
     "compensation": {"summaryComponents": [{"compensationType": "Salary", "interval": "1 HOUR", "minValue": 20, "maxValue": 23, "currencyCode": "USD"}]}},
    {"id": "u-2", "title": "Hidden", "jobUrl": "https://jobs.ashbyhq.com/acme/u-2", "isListed": False},
]}

RSS = """<?xml version="1.0"?><rss version="2.0"><channel><title>Jobs</title>
<item><title>Housekeeper (Phoenix, AZ)</title><link>https://careers.example.org/jobs/77</link><guid>job-77</guid>
<description>&lt;p&gt;Clean guest rooms. $16/hour.&lt;/p&gt;</description><pubDate>Mon, 14 Dec 2026 09:00:00 GMT</pubDate></item>
<item><title>Bad link</title><link>javascript:alert(1)</link></item>
</channel></rss>"""

JOOBLE = {"totalCount": 2, "jobs": [
    {"title": "Dishwasher", "location": "Chicago, IL", "snippet": "&nbsp;...wash dishes...", "salary": "$16 - $18 per hour",
     "type": "Full-time", "link": "https://jooble.org/jdp/-1234567890123456789", "company": "Rosa's", "updated": "2026-12-12T00:00:00.0000000", "id": -1234567890123456800},
    {"title": "No link", "link": "", "company": "X"},
]}


def usajobs_page(page, pages, ids):
    """A USAJOBS search result page (the shape of data.usajobs.gov/api/search)."""
    return {"SearchResult": {"SearchResultCountAll": len(ids), "UserArea": {"NumberOfPages": str(pages)}, "SearchResultItems": [
        {"MatchedObjectId": i, "MatchedObjectDescriptor": {
            "PositionID": f"VA-{i}", "PositionTitle": "NURSING ASSISTANT", "PositionURI": f"https://www.usajobs.gov:443/job/{i}",
            "ApplyURI": [f"https://www.usajobs.gov:443/job/{i}"], "OrganizationName": "Veterans Health Administration", "DepartmentName": "Department of Veterans Affairs",
            "PositionLocation": [{"LocationName": "Sioux Falls, South Dakota", "CountryCode": "United States", "CountrySubDivisionCode": "South Dakota", "CityName": "Sioux Falls, South Dakota"},
                                 {"LocationName": "Fargo, North Dakota", "CountryCode": "United States", "CountrySubDivisionCode": "North Dakota", "CityName": "Fargo, North Dakota"}],
            "PositionSchedule": [{"Name": "", "Code": "2"}], "PositionRemuneration": [{"MinimumRange": "40121", "MaximumRange": "58612", "RateIntervalCode": "PA"}],
            "PublicationStartDate": "2026-11-04T00:00:00.0000", "ApplicationCloseDate": "2027-02-04T23:59:59.9970",
            "QualificationSummary": "One year of patient care experience.",
            "UserArea": {"Details": {"JobSummary": "Nursing assistants give hands-on care to veterans.", "MajorDuties": ["Take vital signs", "Help with meals"]}}}}
        for i in ids]}}
