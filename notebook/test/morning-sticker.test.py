"""The morning "morning" sticker (notebook/assistant-files/godspeed-cron-provider.py): sent silently, once per
day's brief, before Hermes delivers the brief to Telegram. The routine's wrapper script marks a brief it
printed (morning-brief-routine.test.mjs); this holds the delivery's side, with stand-ins for Hermes' scheduler
and for the hermes-telegram-stickers plugin. Everything here is made up."""
import importlib.util
import json
import os
import sys
import tempfile
import time
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PROVIDER = os.path.join(HERE, "..", "assistant-files", "godspeed-cron-provider.py")
SCRIPT = "godspeed-morning-brief.py"
OWNER = "31415"


def stand_ins():
    for name in ("cron", "cron.scheduler_provider", "cron.scheduler", "gateway", "gateway.platforms",
                 "gateway.platforms.base", "cron.scheduler_delivery"):
        sys.modules[name] = types.ModuleType(name)
    sys.modules["cron"].scheduler = sys.modules["cron.scheduler"]
    sys.modules["cron.scheduler_provider"].InProcessCronScheduler = type("Built", (), {})
    scheduler = sys.modules["cron.scheduler"]
    scheduler._normalize_deliver_value = lambda d: d
    scheduler._delivery_lane_value = lambda job, *, for_failure=False: job["lane"]
    scheduler._resolve_delivery_targets = lambda job, *, for_failure=False: job.get("targets", [])
    return scheduler


class Stickers(types.ModuleType):
    NAME = "hermes-telegram-stickers"

    def __init__(self, order, outcome="sent"):
        super().__init__("stickers_stand_in")
        self.order, self.outcome, self.calls = order, outcome, []
        self.strip_tags = lambda text: text

    def send_tag(self, tag, **kw):
        self.calls.append((tag, kw))
        self.order.append("sticker")
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


class MorningSticker(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.home = os.path.join(self.dir.name, "home")
        plugin = os.path.join(self.home, "plugins", "godspeed_notebook")
        os.makedirs(plugin)
        self.mark = os.path.join(self.home, "godspeed-brief-sticker.json")
        scheduler = stand_ins()
        self.order = []
        # Hermes' own delivery, which the notebook's wrapper goes around.
        scheduler._deliver_result = lambda job, content, adapters=None, loop=None, *, for_failure=False: self.order.append("brief")
        with open(PROVIDER, encoding="utf-8") as source, open(os.path.join(plugin, "__init__.py"), "w", encoding="utf-8") as out:
            out.write(source.read())
        spec = importlib.util.spec_from_file_location("godspeed_notebook", os.path.join(plugin, "__init__.py"))
        self.provider = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.provider)
        # What the notebook's own scripts do is not under test here.
        self.provider.record_result = lambda job, content, for_failure=False: (None, [])
        self.provider.mark_delivered = lambda job, content, receipts, for_failure=False: None
        self.deliver = self.provider.wrap_delivery(scheduler._deliver_result)
        self.job = {"id": "j1", "name": "Morning brief", "script": SCRIPT, "deliver": "telegram", "lane": "telegram",
                    "targets": [{"platform": "telegram", "chat_id": OWNER, "thread_id": None}]}

    def mark_pending(self, day="2026-12-17", at=None):
        with open(self.mark, "w", encoding="utf-8") as f:
            json.dump({"pending": True, "day": day, "at": time.time() if at is None else at}, f)

    def stickers(self, outcome="sent"):
        module = Stickers(self.order, outcome)
        sys.modules["stickers_stand_in"] = module
        self.addCleanup(sys.modules.pop, "stickers_stand_in", None)
        return module

    def test_the_morning_sticker_goes_silently_before_the_brief_once_a_day(self):
        stickers = self.stickers()
        self.mark_pending()
        self.assertIsNone(self.deliver(self.job, "Good morning."))
        self.assertEqual(self.order, ["sticker", "brief"])
        self.assertEqual(stickers.calls, [("morning", {"platform": "telegram", "chat_id": OWNER, "thread_id": None, "silent": True})])
        self.assertIsNone(self.deliver(self.job, "Good morning."))
        self.assertEqual(self.order, ["sticker", "brief", "brief"], "the same brief delivered again brings no second sticker")
        with open(self.mark, encoding="utf-8") as f:
            kept = json.load(f)
        self.assertEqual((kept.get("pending"), kept.get("stickered")), (False, "2026-12-17"))

    def test_a_brief_the_routine_did_not_mark_brings_none(self):
        stickers = self.stickers()
        self.assertIsNone(self.deliver(self.job, "This morning's brief could not be written."))
        self.assertEqual((self.order, stickers.calls), (["brief"], []))

    def test_a_stale_mark_brings_none(self):
        stickers = self.stickers()
        self.mark_pending(at=time.time() - 7 * 3600)
        self.deliver(self.job, "Good morning.")
        self.assertEqual((self.order, stickers.calls), (["brief"], []))

    def test_only_the_morning_brief_routine_and_never_a_failure_note(self):
        stickers = self.stickers()
        self.mark_pending()
        self.deliver(dict(self.job, script="other.py"), "Something else.")
        self.deliver(self.job, "A failure note.", for_failure=True)
        self.assertEqual(stickers.calls, [])

    def test_a_brief_for_the_notebook_alone_brings_none_and_keeps_the_mark(self):
        stickers = self.stickers()
        self.mark_pending()
        self.deliver(dict(self.job, deliver="local", lane="local", targets=[]), "Good morning.")
        self.assertEqual(stickers.calls, [])
        with open(self.mark, encoding="utf-8") as f:
            self.assertTrue(json.load(f)["pending"])

    def test_no_sticker_plugin_or_a_plugin_that_is_off_or_failing_leaves_the_brief_as_it_was(self):
        self.mark_pending()
        self.assertIsNone(self.deliver(self.job, "Good morning."))
        self.assertEqual(self.order, ["brief"])
        for outcome in ("off: platforms setting", "failed: boom", "no-token", RuntimeError("boom")):
            with self.subTest(outcome=repr(outcome)):
                self.order.clear()
                self.stickers(outcome)
                self.mark_pending()
                self.assertIsNone(self.deliver(self.job, "Good morning."))
                self.assertEqual(self.order, ["sticker", "brief"])

    def test_a_delivery_that_fails_is_still_reported_as_it_was(self):
        self.stickers()
        self.mark_pending()
        sys.modules["cron.scheduler"]._deliver_result = lambda *a, **k: "Telegram refused it."
        deliver = self.provider.wrap_delivery(sys.modules["cron.scheduler"]._deliver_result)
        self.assertEqual(deliver(self.job, "Good morning."), "Telegram refused it.")


if __name__ == "__main__":
    unittest.main()
