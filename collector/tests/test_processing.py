"""Normalization, categorization, skills, screening, duplicate detection and availability checks (no network, no database)."""
import unittest
from datetime import datetime, timezone

from collector.models import RawJob
from collector.processing import categorize, extract_skills, normalize, screen
from collector.processing.deduplicate import decide, similarity
from collector.processing.verify_jobs import backoff_hours, check_page
from tests.helpers import FakeClient

CATS = [
    {"slug": "restaurant-food-service", "keywords": ["dishwasher", "line cook", "cook", "kitchen", "barista", "coffee"], "enabled": True, "sort": 10},
    {"slug": "cleaning-housekeeping", "keywords": ["housekeeper", "cleaner", "janitor"], "enabled": True, "sort": 20},
    {"slug": "warehouse-logistics", "keywords": ["warehouse", "forklift", "picker", "inventory", "shipping"], "enabled": True, "sort": 40},
    {"slug": "transportation", "keywords": ["driver"], "enabled": False, "sort": 60},
]


def raw(**kw):
    base = dict(external_id="1", title="Dishwasher", company="Acme", job_url="https://x.example/1")
    base.update(kw)
    return RawJob(**base)


class Normalize(unittest.TestCase):
    def test_html_to_text_keeps_structure(self):
        t = normalize.html_to_text("<p>Hello&nbsp;there</p><ul><li>One</li><li>Two</li></ul><script>x()</script>")
        self.assertIn("Hello there", t)
        self.assertIn("• One", t)
        self.assertNotIn("x()", t)

    def test_locations(self):
        p = normalize.parse_location
        self.assertEqual(p(raw(location_text="Chicago, IL"))["state"], "IL")
        loc = p(raw(location_text="1601 Pearl St, Boulder, CO 80302"))
        self.assertEqual((loc["city"], loc["state"], loc["zip"]), ("Boulder", "CO", "80302"))
        self.assertEqual(p(raw(location_text="Austin, Texas"))["state"], "TX")
        self.assertEqual(p(raw(location_text="Oakland, CA; San Jose, CA"))["city"], "Oakland")
        self.assertIsNone(p(raw(location_text="Remote Position"))["state"])
        self.assertTrue(p(raw(location_text="Remote Position"))["remote"])
        self.assertNotEqual(p(raw(location_text="London, UK"))["country"], "US")
        self.assertNotEqual(p(raw(location_text="Toronto, ON"))["country"], "US")
        self.assertEqual(p(raw(city="Denver", state="Colorado", country="United States"))["state"], "CO")

    def test_salary(self):
        self.assertEqual(normalize.parse_salary("$17 - $19 per hour"), (17.0, 19.0, "hour"))
        self.assertEqual(normalize.parse_salary("$45,000-$55,000 a year"), (45000.0, 55000.0, "year"))
        self.assertEqual(normalize.parse_salary("Up to $60K annually")[1:], (60000.0, "year"))
        self.assertEqual(normalize.to_hour_or_year(800, 1000, "week"), (20.0, 25.0, "hour"))
        self.assertEqual(normalize.to_hour_or_year(4000, None, "month"), (48000.0, None, "year"))

    def test_employment_type_and_experience(self):
        self.assertEqual(normalize.employment_type("Part-time", "Cook", ""), "part_time")
        self.assertEqual(normalize.employment_type("FullTime", "Cook", ""), "full_time")
        self.assertEqual(normalize.employment_type(None, "Seasonal Cook", ""), "temporary")
        self.assertEqual(normalize.experience("Requires 3+ years of cooking experience.", "Cook"), (3.0, "mid"))
        self.assertEqual(normalize.experience("No experience required.", "Dishwasher")[1], "entry")
        self.assertEqual(normalize.experience("", "Kitchen Manager")[1], "senior")

    def test_normalize_expiry_depends_on_source(self):
        now = datetime(2026, 12, 20, tzinfo=timezone.utc)
        old = datetime(2024, 1, 1, tzinfo=timezone.utc)
        full = normalize.normalize(raw(location_text="Chicago, IL", posted_at=old), complete=True, now=now)
        self.assertIsNone(full.expires_at, "a full-list source closes jobs itself")
        search = normalize.normalize(raw(location_text="Chicago, IL", posted_at=old), complete=False, max_age_days=30, now=now)
        self.assertEqual((search.expires_at - now).days, 30)

    def test_urls_and_titles(self):
        self.assertEqual(normalize.normalize_url("https://www.Example.com/jobs/1/?utm_source=x&id=5#top"), "https://example.com/jobs/1?id=5")
        self.assertEqual(normalize.normalize_title("Dishwasher (Nights) - Req #123"), "dishwasher")


class DescriptionCleaning(unittest.TestCase):
    """Every source's description becomes readable plain text, whatever form the source sends."""
    def test_escaped_and_double_escaped_html(self):
        self.assertEqual(normalize.html_to_text("&lt;p&gt;Escaped &lt;strong&gt;bold&lt;/strong&gt;&lt;/p&gt;&lt;br&gt;Two"), "Escaped bold\n\nTwo")
        self.assertEqual(normalize.html_to_text("&amp;lt;p&amp;gt;Double&amp;lt;/p&amp;gt;"), "Double")
        self.assertEqual(normalize.html_to_text("<p>&lt;script&gt;alert(1)&lt;/script&gt;Text</p>"), "Text")

    def test_plain_text_is_kept(self):
        self.assertEqual(normalize.html_to_text("Pay < $20 & tips.\n\nSecond   paragraph."), "Pay < $20 & tips.\n\nSecond paragraph.")
        self.assertEqual(normalize.html_to_text("Food &amp; Beverage"), "Food & Beverage")

    def test_lists_and_breaks(self):
        self.assertEqual(normalize.html_to_text("<p>Intro</p><ul><li>A</li>\n\n<li>B</li></ul><p>End</p>"), "Intro\n\n• A\n• B\n\nEnd")
        self.assertEqual(normalize.html_to_text("One<br>Two<br/>Three"), "One\nTwo\nThree")

    def test_html_in_a_plain_text_field_is_cleaned(self):
        # Some APIs (Jooble, USAJOBS) send HTML in the "plain text" field.
        raw = RawJob(external_id="1", title="Cook", company="A", job_url="https://a.example/1", location_text="Chicago, IL",
                     description_text="<p>Cook &amp; prep.</p><ul><li>Grill</li><li>Fry</li></ul>")
        self.assertEqual(normalize.normalize(raw).description, "Cook & prep.\n\n• Grill\n• Fry")

    def test_every_source_adapter_output_is_clean(self):
        from tests.helpers import ASHBY, GREENHOUSE, LEVER, RSS, FakeClient
        from collector.sources import ashby, greenhouse, lever, rss
        from tests.test_smartrecruiters import routes
        from collector.sources import smartrecruiters
        src = lambda kind, ident: {"id": 1, "name": "Acme", "kind": kind, "identifier": ident, "config": {}}
        runs = [
            greenhouse.fetch(src("greenhouse", "acme"), FakeClient({"https://boards-api.greenhouse.io/v1/boards/acme/jobs": (200, GREENHOUSE)})),
            lever.fetch(src("lever", "carely"), FakeClient({"https://api.lever.co/v0/postings/carely": (200, LEVER)})),
            ashby.fetch(src("ashby", "acme"), FakeClient({"https://api.ashbyhq.com/posting-api/job-board/acme": (200, ASHBY)})),
            rss.fetch(src("rss", "https://feed.example/jobs.rss"), FakeClient({"https://feed.example": (200, RSS)})),
            smartrecruiters.fetch(src("smartrecruiters", "AcmeFoods"), FakeClient(routes())),
        ]
        import re
        for r in runs:
            for j in r.jobs:
                d = normalize.normalize(j).description
                self.assertFalse(re.search(r"</?[a-zA-Z][a-zA-Z0-9]*(\s[^<>]*)?/?>", d), d[:200])
                self.assertNotIn("&lt;", d)
                self.assertNotIn("&amp;", d)


class PageImage(unittest.TestCase):
    def test_reads_the_preview_image(self):
        from collector.processing.verify_jobs import page_image
        self.assertEqual(page_image('<meta property="og:image" content="/img/a.jpg">', "https://jobs.example.com/x/y"), "https://jobs.example.com/img/a.jpg")
        self.assertEqual(page_image("<meta content='https://cdn.example/b.png' name='twitter:image'>", "https://a.example"), "https://cdn.example/b.png")
        self.assertEqual(page_image('<meta property="og:image" content="https://cdn.example/a&amp;b.jpg">', "https://a.example"), "https://cdn.example/a&b.jpg")

    def test_ignores_unsafe_or_useless_images(self):
        from collector.processing.verify_jobs import page_image
        self.assertIsNone(page_image('<meta property="og:image" content="http://insecure.example/a.jpg">', "https://a.example"))
        self.assertIsNone(page_image('<meta property="og:image" content="https://cdn.example/logo.svg">', "https://a.example"))
        self.assertIsNone(page_image('<meta property="og:image" content="https://cdn.example/pixel.gif">', "https://a.example"))
        self.assertIsNone(page_image("<p>No preview image</p>", "https://a.example"))


class Categorize(unittest.TestCase):
    def test_title_beats_description(self):
        self.assertEqual(categorize.categorize("Dishwasher", "Keep the kitchen clean; some inventory work.", CATS), "restaurant-food-service")
        self.assertEqual(categorize.categorize("Warehouse Associate", "Forklift, shipping and receiving.", CATS), "warehouse-logistics")

    def test_disabled_and_unknown(self):
        self.assertIsNone(categorize.categorize("Driver", "Drive the van.", CATS))
        self.assertIsNone(categorize.categorize("Accountant", "Ledgers.", CATS))

    def test_source_default_breaks_weak_matches(self):
        self.assertEqual(categorize.categorize("General Manager", "Inventory and shipping for our coffee shops.", CATS, "restaurant-food-service"), "restaurant-food-service")

    def test_care_category(self):
        self.assertEqual(categorize.care_category("Dishwasher / Porter", "", None), "dishwashing")
        self.assertEqual(categorize.care_category("Home Health Aide", "", None), "senior-care")
        self.assertEqual(categorize.care_category("Housekeeper", "", None), "housekeeping")
        self.assertEqual(categorize.care_category("Line Cook", "", "restaurant-food-service"), "other")

    def test_passing_mentions_do_not_decide(self):
        cats = CATS + [{"slug": "waste-recycling", "keywords": ["waste", "recycling"], "enabled": True, "sort": 160}]
        desc = "Report fraud, waste and abuse. Benefits include child care. Join our pharmacy team serving veterans."
        self.assertIsNone(categorize.categorize("Pharmacist", desc, cats))
        self.assertEqual(categorize.categorize("Zero Waste Operator", desc, cats), "waste-recycling")
        many = "Warehouse shifts: forklift, shipping, receiving, inventory counts, warehouse safety, forklift checks."
        self.assertEqual(categorize.categorize("Associate", many, cats), "warehouse-logistics", "a strong description still decides")


class Skills(unittest.TestCase):
    def test_required_and_preferred(self):
        text = "Wash dishes and keep the kitchen sanitized.\nRequirements\n• Food handler card\n• Lift up to 50 lbs\nPreferred\n• Spanish\n• Forklift experience"
        req, pref, certs = extract_skills.extract("Dishwasher", text)
        self.assertIn("Dishwashing", req)
        self.assertIn("Heavy lifting", req)
        self.assertIn("Spanish", pref)
        self.assertIn("Forklift", pref)
        self.assertNotIn("Spanish", req)
        self.assertIn("Food Handler", certs)

    def test_no_false_friends(self):
        req, _, _ = extract_skills.extract("Manager", "An excellent team, driving results every day.")
        self.assertNotIn("Microsoft Office", req)
        self.assertNotIn("Driving", req)


class Screen(unittest.TestCase):
    def job(self, **kw):
        j = normalize.normalize(raw(location_text="Chicago, IL", description_text="A normal job washing dishes in a busy restaurant kitchen, nights and weekends, with a friendly team.", apply_url="https://x.example/apply"))
        for k, v in kw.items():
            setattr(j, k, v)
        return j

    def test_flags(self):
        self.assertEqual(screen.reasons(self.job(), source_kind="greenhouse"), [])
        self.assertIn("wording often used in scams", screen.reasons(self.job(description="Earn fast! Pay the processing fee by gift card to start. " * 3), source_kind="rss"))
        self.assertIn("unusual pay", screen.reasons(self.job(pay_max=400.0, pay_unit="hour"), source_kind="rss"))
        self.assertIn("application link goes to a link shortener or form service", screen.reasons(self.job(application_url="https://bit.ly/abc"), source_kind="rss"))

    def test_government_boards(self):
        gov = dict(application_url="https://www.usajobs.gov/job/1")
        self.assertEqual(screen.reasons(self.job(title="COOK A04 (FLEX) CAMP SMITH", pay_max=390000.0, pay_unit="year", **gov), source_kind="authorized_api"), [])
        self.assertIn("title in capitals", screen.reasons(self.job(title="COOK A04 (FLEX) CAMP SMITH"), source_kind="rss"))
        self.assertIn("unusual pay", screen.reasons(self.job(pay_max=2.0, pay_unit="hour", **gov), source_kind="authorized_api"))

    def test_scam_warnings_are_not_scams(self):
        warn = "We will never ask you to pay a fee, send money by wire transfer or buy gift cards. Beware of scams. " * 2
        self.assertNotIn("wording often used in scams", screen.reasons(self.job(description=warn), source_kind="greenhouse"))

    def test_hold_rules(self):
        flagged = self.job(suspicious_reasons=["unusual pay"])
        clean = self.job()
        self.assertTrue(screen.hold_for_review(flagged, moderation="suspicious", source_requires_review=False))
        self.assertFalse(screen.hold_for_review(clean, moderation="suspicious", source_requires_review=False))
        self.assertTrue(screen.hold_for_review(clean, moderation="all", source_requires_review=False))
        self.assertTrue(screen.hold_for_review(clean, moderation="none", source_requires_review=True))
        self.assertFalse(screen.hold_for_review(flagged, moderation="none", source_requires_review=False))


class Dedupe(unittest.TestCase):
    def job(self, **kw):
        j = normalize.normalize(raw(location_text="Chicago, IL", description_text="Wash dishes, pots and pans during dinner service at our busy Lincoln Park restaurant.", **kw))
        return j

    def test_rules(self):
        j = self.job(company="Rosa's Diner")
        self.assertEqual(decide(j, existing={"id": "e1"}, same_url=None, candidates=[]).kind, "update")
        d = decide(j, existing=None, same_url={"id": "u1"}, candidates=[])
        self.assertEqual((d.kind, d.rule), ("duplicate", "same_url"))
        same = {"id": "c1", "title": "Dishwasher", "company_name": "Rosa's Diner LLC", "description": j.description}
        d = decide(j, existing=None, same_url=None, candidates=[same])
        self.assertEqual((d.kind, d.rule), ("duplicate", "same_company_title_location"))
        other_company = {"id": "c2", "title": "Dishwasher", "company_name": "Blue Plate", "description": "Totally different restaurant with its own wording for the job ad here."}
        self.assertEqual(decide(j, existing=None, same_url=None, candidates=[other_company]).kind, "new")
        near = {"id": "c3", "title": "Dishwasher", "company_name": "Rosas Diner Chicago", "description": j.description}
        d = decide(j, existing=None, same_url=None, candidates=[near])
        self.assertEqual((d.kind, d.rule), ("duplicate", "similar_description"))

    def test_two_openings_same_company_are_kept(self):
        j = self.job(company="Rosa's Diner")
        diff = {"id": "c4", "title": "Dishwasher", "company_name": "Rosa's Diner", "description": "Morning shift at the airport location: unload deliveries, prep vegetables, mop floors before opening."}
        self.assertEqual(decide(j, existing=None, same_url=None, candidates=[diff]).kind, "new")

    def test_similarity(self):
        self.assertEqual(similarity("a b c d e f", "a b c d e f"), 1.0)
        self.assertLess(similarity("one two three four five six", "seven eight nine ten eleven twelve"), 0.1)


class Verify(unittest.TestCase):
    def test_page_checks(self):
        c = FakeClient({
            "https://a.example/gone": (404, "nope"),
            "https://a.example/closed": (200, "<h1>Sorry, this job is no longer accepting applications</h1>"),
            "https://a.example/open": (200, "<h1>Dishwasher</h1><button>Apply</button>"),
            "https://a.example/error": (503, "busy"),
        }, disallow=("https://a.example/private",))
        self.assertEqual(check_page(c, "https://a.example/gone").status, "closed")
        self.assertEqual(check_page(c, "https://a.example/closed").status, "closed")
        self.assertEqual(check_page(c, "https://a.example/open").status, "open")
        self.assertEqual(check_page(c, "https://a.example/error").status, "unknown")
        self.assertEqual(check_page(c, "https://a.example/private").status, "unknown")
        self.assertEqual(check_page(c, "https://b.example/unreachable").status, "unknown")

    def test_backoff_grows_and_caps(self):
        self.assertEqual(backoff_hours(24, 0), 24)
        self.assertEqual(backoff_hours(24, 1), 48)
        self.assertEqual(backoff_hours(24, 2), 96)
        self.assertEqual(backoff_hours(24, 6), 168)


if __name__ == "__main__":
    unittest.main()


class SourcePayCapTest(unittest.TestCase):
    def test_own_cap_or_global(self):
        from collector.main import source_pay_cap
        self.assertEqual(source_pay_cap({"config": {"payCap": 60}}, {"special_pay_cap": 25}), 60.0)
        self.assertEqual(source_pay_cap({"config": {}}, {"special_pay_cap": 25}), 25.0)
        self.assertEqual(source_pay_cap({"config": {"payCap": 5000}}, {"special_pay_cap": 25}), 25.0)  # out of range: ignored
        self.assertEqual(source_pay_cap({"config": {"payCap": "x"}}, {}), 25.0)


class NotSkilledTitleTest(unittest.TestCase):
    def test_titles(self):
        from collector.processing.screen import not_skilled
        for t in ["Manufacturing Engineer II", "AME Intern - Powertrain", "Staff Technical Program Manager", "Director of Operations",
                  "Research Scientist"]:
            self.assertTrue(not_skilled(t), t)
        for t in ["Sr. Technician, Drive Unit Prototype Builds", "Service Advisor", "Machinist", "Welder II", "Registered Nurse",
                  "Certified Medical Assistant", "Staff Accountant", "Licensed Plumber", "Automotive Technician", "Financial Analyst",
                  "Sr. Staff Paralegal Litigation"]:
            self.assertFalse(not_skilled(t), t)
