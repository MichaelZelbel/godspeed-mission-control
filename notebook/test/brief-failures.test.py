"""Every way a brief can fail still delivers a real brief and never an error sentence (20 December 2026; it
said so since release 2.0.0-beta.44, ticket 17, #1465): the routine's script (core/routine-scripts/
godspeed_routines.py, brief) and the chat's block (assistant-files/godspeed-context, brief_block). The brief's
program is a stand-in here, the clock is the test's own, and every name and sentence is made up. Run from
brief-failures.test.mjs, or: python brief-failures.test.py [-v]"""
import importlib.util
import json
import os
import re
import shutil
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
NOTEBOOK = os.path.join(HERE, "..")
WORDS = os.path.join(NOTEBOOK, "core", "brief-words.json")


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


with open(WORDS, encoding="utf-8") as f:
    TABLE = json.load(f)


def installation(root, **fields):
    folder = os.path.join(root, "notebook", "_system", "settings")
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, "installation.json"), "w", encoding="utf-8") as f:
        json.dump({"id": "installation", "timezone": "Europe/Berlin", **fields}, f)


# The brief's program, as a stand-in: its own run, its second try (--again) and the brief without AI
# (--without-ai <kind>). Each run is written down, so a test sees which ones came.
STAND_IN = """import sys, time
with open(sys.argv[0] + ".runs", "a", encoding="utf-8") as f:
    f.write(" ".join(sys.argv[1:]) + "\\n")
if "--without-ai" in sys.argv:
    %s
elif "--again" in sys.argv:
    %s
else:
    %s
"""
ERROR_WORDS = ("could not be written", "nicht geschrieben werden", "checks", "refused", "repair item")


class Wrapper(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="godspeed-brief-failures-")
        self.addCleanup(shutil.rmtree, self.root, True)
        self.home = os.path.join(self.root, ".hermes")
        os.makedirs(self.home)
        installation(self.root, language="de")
        self.routines = load("godspeed_routines_%d" % id(self), os.path.join(NOTEBOOK, "core", "routine-scripts", "godspeed_routines.py"))
        self.routines.FAILED_THIS_RUN = False
        self.stickered = []
        self.routines.remember_morning_sticker = lambda c, day, text: self.stickered.append(text)

    def config(self, own, without_ai="sys.exit(3)", again=None):
        self.script = os.path.join(self.root, "stand-in-brief.py")
        with open(self.script, "w", encoding="utf-8") as f:
            f.write(STAND_IN % (without_ai, again or own, own))
        return {"root": self.root, "home": self.home, "timezone": "Europe/Berlin", "node": sys.executable, "brief": self.script,
                "brief_words": WORDS, "bin": os.path.join(self.home, "bin"), "tools": self.root, "coach": "", "coach_app": ""}

    def runs(self):
        with open(self.script + ".runs", encoding="utf-8") as f:
            return [line.split() for line in f.read().splitlines()]

    def status(self):
        with open(os.path.join(self.home, "godspeed-routines-status.json"), encoding="utf-8") as f:
            return json.load(f)["brief"]

    def assertNoError(self, said):
        for words in ERROR_WORDS:
            self.assertNotIn(words, said.lower())
        # Every failure sentence of the words table, in every language, by its start (as no-error-sentence.mjs
        # does): a brief that opens with one and then carries on is refused as surely as one that is only that.
        for key, row in TABLE.items():
            if key.startswith("failure."):
                for phrase in row.values():
                    prefix = re.split(r"[{:]", phrase)[0].strip()
                    if len(prefix) > 12:
                        self.assertNotIn(prefix, said, key)

    def test_a_crash_is_tried_once_more_and_then_built_without_ai(self):
        c = self.config(own="sys.stderr.write('Made-up crash.\\n'); sys.exit(1)",
                        without_ai="sys.stdout.write('Dein Briefing ohne KI, ' + sys.argv[-1] + '.\\n')")
        said = self.routines.brief(c)
        self.assertEqual(said, "Dein Briefing ohne KI, failed.")
        self.assertNoError(said)
        self.assertEqual([run[1:] for run in self.runs()], [[], ["--again"], ["--without-ai", "failed"]])
        self.assertEqual(self.stickered, [said], "a brief without AI earns the morning sticker")
        self.assertFalse(self.routines.FAILED_THIS_RUN)

    def test_a_run_that_ran_out_of_time_twice_is_built_without_ai_for_that_kind(self):
        self.routines.LIMIT = 2
        self.routines.BRIEF_RETRY_LIMIT = 2
        c = self.config(own="time.sleep(30)", without_ai="sys.stdout.write('Briefing, ' + sys.argv[-1] + '.\\n')")
        started = time.time()
        said = self.routines.brief(c)
        self.assertLess(time.time() - started, 25, "each try stopped at its limit")
        self.assertEqual(said, "Briefing, timeout.")
        self.assertEqual(self.stickered, [said])

    def test_the_second_try_delivers_a_brief_the_first_one_saved(self):
        c = self.config(own="sys.exit(1)", again="sys.stdout.write('Dein ausgedachtes Briefing.\\n')")
        self.assertEqual(self.routines.brief(c), "Dein ausgedachtes Briefing.")
        self.assertEqual(len(self.runs()), 2, "no brief without AI after a second try that worked")
        self.assertFalse(self.routines.FAILED_THIS_RUN)

    def test_when_nothing_can_be_built_nothing_goes_out_and_settings_shows_it(self):
        c = self.config(own="sys.stderr.write('Nothing to build from.\\n'); sys.exit(3)")
        self.assertEqual(self.routines.brief(c), "", "the chat gets nothing")
        self.assertTrue(self.routines.FAILED_THIS_RUN)
        self.assertEqual(self.status()["failed"], TABLE["failure.failed"]["de"], "Settings, Routines shows the run failed")
        self.assertEqual(self.stickered, [])
        self.assertEqual(len(self.runs()), 1, "the program already tried everything it could")
        # Not even the brief without AI: nothing either.
        c = self.config(own="sys.exit(1)", without_ai="sys.exit(3)")
        self.assertEqual(self.routines.brief(c), "")
        self.assertEqual(self.stickered, [])

    def test_a_run_out_of_time_whose_second_try_builds_nothing_shows_the_timeout_in_settings(self):
        self.routines.LIMIT = 2
        c = self.config(own="time.sleep(30)", again="sys.exit(3)")
        self.assertEqual(self.routines.brief(c), "")
        self.assertEqual(self.status()["failed"], TABLE["failure.timeout"]["de"], "the cause that came first")

    def test_a_brief_that_was_written_is_delivered_and_not_kept_failed(self):
        c = self.config(own="sys.stdout.write('Dein ausgedachtes Briefing.\\n')")
        self.assertEqual(self.routines.brief(c), "Dein ausgedachtes Briefing.")
        self.assertEqual(self.stickered, ["Dein ausgedachtes Briefing."])
        self.assertFalse(self.routines.FAILED_THIS_RUN)

    def test_a_brief_already_delivered_today_is_not_sent_again(self):
        c = self.config(own="sys.exit(0)")
        self.assertEqual(self.routines.brief(c), "")
        self.assertEqual(self.stickered, [])
        self.assertFalse(self.routines.FAILED_THIS_RUN)


class ChatBlock(unittest.TestCase):
    NOW = 1765430400.0  # 2025-12-11 06:20 in Berlin

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="godspeed-brief-block-")
        self.addCleanup(shutil.rmtree, self.root, True)
        installation(self.root)
        self.context = load("godspeed_context_%d" % id(self), os.path.join(NOTEBOOK, "assistant-files", "godspeed-context", "__init__.py"))
        self.day = time.strftime("%Y-%m-%d", time.gmtime(self.NOW + 3600))

    def save(self, record):
        folder = os.path.join(self.root, "assistant-state", "briefs")
        os.makedirs(folder, exist_ok=True)
        self.file = os.path.join(folder, self.day + ".json")
        with open(self.file, "w", encoding="utf-8") as f:
            json.dump({"day": self.day, "created_at": "2025-12-11T04:16:00Z", "delivery": "notebook", **record}, f)

    def test_a_day_on_which_nothing_could_be_built_is_never_told_in_the_chat(self):
        sentence = TABLE["failure.ai-credit"]["en"].replace("{provider}", "OpenRouter")
        self.save({"text": sentence, "failed": True, "failure": {"kind": "ai-credit"}})
        self.assertIsNone(self.context.brief_block(self.root, self.NOW))
        with open(self.file, encoding="utf-8") as f:
            self.assertNotIn("chat_shown_at", json.load(f))

    def test_the_block_comes_first_in_the_answer_once(self):
        # The hook reads the real clock: today's record, in the installation's zone.
        from datetime import datetime
        from zoneinfo import ZoneInfo
        self.day = datetime.now(ZoneInfo("Europe/Berlin")).date().isoformat()
        notice = TABLE["failure.delivery-unconfirmed"]["en"]
        self.save({"text": "Your made-up brief.", "not_delivered": notice})
        self.context._mission_control = lambda: self.root
        first = self.context.on_pre_llm_call(platform="telegram", user_message="Hello", session_id="")
        self.assertTrue(first["context"].startswith("[godspeed-brief]"))
        self.assertEqual(first["context"].count(notice), 1)
        second = self.context.on_pre_llm_call(platform="telegram", user_message="Hello again", session_id="")
        self.assertTrue(second is None or "[godspeed-brief]" not in second["context"])

    def test_a_brief_that_did_not_arrive_is_told_until_a_resend_went_out(self):
        notice = TABLE["failure.delivery-unconfirmed"]["en"]
        self.save({"text": "Your made-up brief.", "not_delivered": notice, "resends": [{"at": "2025-12-11T04:27:00Z", "ok": True}]})
        self.assertIsNone(self.context.brief_block(self.root, self.NOW), "a resend went out")
        self.save({"text": "Your made-up brief.", "not_delivered": notice, "resends": [{"at": "2025-12-11T04:27:00Z", "ok": False}]})
        block = self.context.brief_block(self.root, self.NOW)
        self.assertIn(notice, block)
        self.assertNotIn("Your made-up brief.", block, "the block says it did not arrive, it does not resend the brief")
        self.assertIsNone(self.context.brief_block(self.root, self.NOW), "told once")

    def test_a_brief_that_arrived_gives_no_block(self):
        self.save({"text": "Your made-up brief."})
        self.assertIsNone(self.context.brief_block(self.root, self.NOW))

    def test_a_record_that_cannot_be_marked_gives_no_block(self):
        self.save({"text": "Your made-up brief.", "not_delivered": TABLE["failure.delivery-unconfirmed"]["en"]})
        real = self.context.os.replace
        def refuse(*_):
            raise OSError("read-only, made up")
        self.context.os.replace = refuse
        try:
            self.assertIsNone(self.context.brief_block(self.root, self.NOW))
        finally:
            self.context.os.replace = real
        self.assertIsNotNone(self.context.brief_block(self.root, self.NOW), "told on the next answer instead")


if __name__ == "__main__":
    unittest.main()
