import unittest
from datetime import UTC, datetime

from cadence import due


class CadenceTests(unittest.TestCase):
    def test_automatic_triggers_share_the_last_release_across_midnight(self):
        now = datetime(2026, 12, 27, 0, 6, tzinfo=UTC)
        for event in ("schedule", "repository_dispatch"):
            with self.subTest(event=event):
                self.assertFalse(due(event, "2026-12-26T23:46:01Z", now))
                self.assertTrue(due(event, "2026-12-26T23:46:00Z", now))

    def test_operator_and_main_push_can_publish_immediately(self):
        now = datetime(2026, 12, 27, 0, 6, tzinfo=UTC)
        for event in ("workflow_dispatch", "push"):
            with self.subTest(event=event):
                self.assertTrue(due(event, "2026-12-27T00:05:59Z", now))

    def test_rejects_unexpected_trigger_or_invalid_automatic_timestamp(self):
        now = datetime(2026, 12, 27, 0, 6, tzinfo=UTC)
        with self.assertRaises(ValueError):
            due("pull_request", "2026-12-26T00:00:00Z", now)
        for stamp in ("bad", "2026-12-27T00:07:00Z"):
            with self.subTest(stamp=stamp), self.assertRaises(ValueError):
                due("repository_dispatch", stamp, now)
