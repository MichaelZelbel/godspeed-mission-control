"""The "now" note in the chat (ticket #1648): the godspeed-context plugin's now_block says when the note is given
to a chat and when it is not, and on_pre_llm_call leaves a scheduled run alone. Every name and line is made up.
Run: python now-note-plugin.test.py [-v]"""
import importlib.util
import json
import os
import shutil
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.join(HERE, "..", "assistant-files", "godspeed-context", "__init__.py")


def load(name):
    spec = importlib.util.spec_from_file_location(name, PLUGIN)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def stamp(seconds):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(seconds))


class NowBlock(unittest.TestCase):
    NOW = 1765000000.0

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="godspeed-now-block-")
        self.addCleanup(shutil.rmtree, self.root, True)
        self.plugin = load("godspeed_context_now_%d" % id(self))

    def note(self, text, built):
        folder = os.path.join(self.root, "notebook", "_system", "now_note")
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "current.json"), "w", encoding="utf-8") as f:
            json.dump({"id": "current", "type": "now_note", "text": text, "built_at": stamp(built), "day": "2025-12-06"}, f)

    def calendar(self, text, built):
        folder = os.path.join(self.root, ".godspeed")
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "now-calendar.json"), "w", encoding="utf-8") as f:
            json.dump({"text": text, "built_at": stamp(built), "day": "2025-12-06"}, f)

    def test_no_note_gives_nothing(self):
        self.assertIsNone(self.plugin.now_block(self.root, "chat-1", self.NOW))

    def test_the_first_turn_gets_the_note_and_the_calendar_part(self):
        self.note("Now, as of 2025-12-06.\nOpen and past their last day: Fictional lease reply (last day 2025-12-01)", self.NOW - 3600)
        self.calendar("Calendar, next 7 days: 2025-12-07 10:00 Fictional dentist visit", self.NOW - 3600)
        block = self.plugin.now_block(self.root, "chat-1", self.NOW)
        self.assertTrue(block.startswith("[godspeed-now] Now, as of 2025-12-06."))
        self.assertIn("Fictional lease reply", block)
        self.assertIn("Fictional dentist visit", block)
        self.assertNotIn("older than a day", block)

    def test_the_second_turn_of_the_same_chat_gets_nothing(self):
        self.note("Now, as of 2025-12-06.\nFictional line", self.NOW - 3600)
        self.assertIsNotNone(self.plugin.now_block(self.root, "chat-1", self.NOW))
        self.assertIsNone(self.plugin.now_block(self.root, "chat-1", self.NOW + 60))
        self.assertIsNone(self.plugin.now_block(self.root, "chat-1", self.NOW + 2 * 3600))

    def test_another_chat_gets_it_on_its_own_first_turn(self):
        self.note("Now, as of 2025-12-06.\nFictional line", self.NOW - 3600)
        self.assertIsNotNone(self.plugin.now_block(self.root, "chat-1", self.NOW))
        self.assertIsNotNone(self.plugin.now_block(self.root, "chat-2", self.NOW + 60))

    def test_the_first_turn_after_a_rebuild_gets_the_new_note(self):
        self.note("Now, as of 2025-12-06.\nFictional first line", self.NOW - 3600)
        self.assertIsNotNone(self.plugin.now_block(self.root, "chat-1", self.NOW))
        self.assertIsNone(self.plugin.now_block(self.root, "chat-1", self.NOW + 600))
        self.note("Now, as of 2025-12-07.\nFictional second line", self.NOW + 900)
        block = self.plugin.now_block(self.root, "chat-1", self.NOW + 1200)
        self.assertIn("Fictional second line", block)
        self.assertIsNone(self.plugin.now_block(self.root, "chat-1", self.NOW + 1300))

    def test_a_gap_of_three_hours_gives_it_again(self):
        self.note("Now, as of 2025-12-06.\nFictional line", self.NOW - 3600)
        self.assertIsNotNone(self.plugin.now_block(self.root, "chat-1", self.NOW))
        self.assertIsNone(self.plugin.now_block(self.root, "chat-1", self.NOW + 2.9 * 3600))
        # The gap is counted from the turn before, so 2.9 hours after that is still no gap...
        self.assertIsNone(self.plugin.now_block(self.root, "chat-1", self.NOW + 5.8 * 3600))
        # ...and 3 hours of silence is one.
        self.assertIsNotNone(self.plugin.now_block(self.root, "chat-1", self.NOW + 5.8 * 3600 + 3 * 3600))

    def test_a_note_older_than_36_hours_says_so_and_its_calendar_part_is_left_out(self):
        self.note("Now, as of 2025-12-04.\nFictional old line", self.NOW - 40 * 3600)
        self.calendar("Calendar, next 7 days: Fictional stale entry", self.NOW - 40 * 3600)
        block = self.plugin.now_block(self.root, "chat-1", self.NOW)
        self.assertIn("This note is older than a day", block)
        self.assertIn("Fictional old line", block)
        self.assertNotIn("Fictional stale entry", block)

    def test_a_broken_or_removed_note_gives_nothing(self):
        folder = os.path.join(self.root, "notebook", "_system", "now_note")
        os.makedirs(folder)
        path = os.path.join(folder, "current.json")
        with open(path, "w", encoding="utf-8") as f:
            f.write("{ not json")
        self.assertIsNone(self.plugin.now_block(self.root, "chat-1", self.NOW))
        self.note("Now, as of 2025-12-06.\nFictional line", self.NOW - 100)
        with open(path, encoding="utf-8") as f:
            record = json.load(f)
        record["removed_at"] = stamp(self.NOW - 50)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(record, f)
        self.assertIsNone(self.plugin.now_block(self.root, "chat-2", self.NOW))

    def test_the_text_is_capped(self):
        self.note("Now, as of 2025-12-06.\n" + "Fictional long line number x\n" * 200, self.NOW - 100)
        block = self.plugin.now_block(self.root, "chat-1", self.NOW)
        self.assertLessEqual(len(block), self.plugin.NOW_MAX_CHARS + 40)
        self.assertTrue(block.endswith("x"))

    def test_the_map_of_sessions_stays_at_200(self):
        self.note("Now, as of 2025-12-06.\nFictional line", self.NOW - 100)
        for i in range(260):
            self.plugin.now_block(self.root, "chat-%d" % i, self.NOW + i)
        self.assertEqual(len(self.plugin._now_seen), 200)
        # The oldest ones were forgotten, so they are given the note again; a recent one is not.
        self.assertIsNotNone(self.plugin.now_block(self.root, "chat-0", self.NOW + 300))
        self.assertIsNone(self.plugin.now_block(self.root, "chat-259", self.NOW + 301))


class OnPreLlmCall(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="godspeed-now-hook-")
        self.addCleanup(shutil.rmtree, self.root, True)
        self.plugin = load("godspeed_context_hook_%d" % id(self))
        self.plugin._mission_control = lambda: self.root
        folder = os.path.join(self.root, "notebook", "_system", "now_note")
        os.makedirs(folder)
        with open(os.path.join(folder, "current.json"), "w", encoding="utf-8") as f:
            json.dump({"text": "Now, as of 2025-12-06.\nFictional line", "built_at": stamp(time.time() - 600)}, f)

    def test_a_chat_turn_carries_the_note_once(self):
        first = self.plugin.on_pre_llm_call(session_id="s1", platform="telegram", user_message="hello")
        self.assertIn("[godspeed-now] Now, as of 2025-12-06.", first["context"])
        self.assertIsNone(self.plugin.on_pre_llm_call(session_id="s1", platform="telegram", user_message="and again"))

    def test_a_scheduled_run_never_gets_it(self):
        self.assertIsNone(self.plugin.on_pre_llm_call(session_id="s2", platform="cron", user_message="run"))
        self.assertEqual(len(self.plugin._now_seen), 0)


if __name__ == "__main__":
    unittest.main()
