"""A company board with nothing to show waits longer before its next check (main.is_quiet)."""
import unittest
from types import SimpleNamespace

from collector import main


class FakeDb:
    def __init__(self, live):
        self.live = live

    def execute(self, sql, params=()):
        return SimpleNamespace(fetchone=lambda: {"x": 1} if self.live else None)


def ctx(live=False):
    return SimpleNamespace(repo=SimpleNamespace(db=FakeDb(live)))


ZERO = {k: 0 for k in ("fetched", "created", "updated", "unchanged", "duplicates", "skipped", "held", "closed", "errors")}


class QuietBoards(unittest.TestCase):
    def test_board_with_only_skipped_jobs_is_quiet(self):
        self.assertTrue(main.is_quiet(ctx(), {"id": 1, "kind": "greenhouse"}, {**ZERO, "fetched": 6, "skipped": 6}))

    def test_empty_board_is_quiet(self):
        self.assertTrue(main.is_quiet(ctx(), {"id": 1, "kind": "ashby"}, ZERO))

    def test_board_with_kept_or_live_jobs_is_not(self):
        self.assertFalse(main.is_quiet(ctx(), {"id": 1, "kind": "lever"}, {**ZERO, "fetched": 3, "unchanged": 1}))
        self.assertFalse(main.is_quiet(ctx(), {"id": 1, "kind": "lever"}, {**ZERO, "held": 1}))
        self.assertFalse(main.is_quiet(ctx(live=True), {"id": 1, "kind": "greenhouse"}, ZERO))

    def test_search_apis_are_never_quiet(self):
        for kind in ("authorized_api", "rss", "remoteok", "arbeitnow"):
            self.assertFalse(main.is_quiet(ctx(), {"id": 1, "kind": kind}, ZERO))


class Waiting(unittest.TestCase):
    def test_counts_due_sources_unless_collection_is_off(self):
        repo = SimpleNamespace(settings=lambda: {}, sources=lambda due_only: [{"id": 1}, {"id": 2}] if due_only else [])
        self.assertEqual(main.waiting(SimpleNamespace(repo=repo)), 2)
        repo.settings = lambda: {"enabled": False}
        self.assertEqual(main.waiting(SimpleNamespace(repo=repo)), 0, "no endless chain of empty runs")


if __name__ == "__main__":
    unittest.main()
