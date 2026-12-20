"""A brief that fails, or does not arrive, says so (release 2.0.0-beta.44, ticket 17, #1465): the routine's
script (core/routine-scripts/godspeed_routines.py, brief) and the chat's block (assistant-files/
godspeed-context, brief_block). The brief's program is a stand-in here, the clock is the test's own, and
every name and sentence is made up. Run from brief-failures.test.mjs, or: python brief-failures.test.py [-v]"""
import importlib.util
import json
import os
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


# The brief's program, as a stand-in: what it does on its own run and when asked for a kind (--failed).
STAND_IN = """import sys, time
if "--failed" in sys.argv:
    %s
else:
    %s
"""


class Wrapper(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="godspeed-brief-failures-")
        self.addCleanup(shutil.rmtree, self.root, True)
        self.home = os.path.join(self.root, ".hermes")
        os.makedirs(self.home)
        installation(self.root, language="de")
        self.routines = load("godspeed_routines_%d" % id(self), os.path.join(NOTEBOOK, "core", "routine-scripts", "godspeed_routines.py"))
        self.routines.FAILED_THIS_RUN = False

    def config(self, own, failed):
        script = os.path.join(self.root, "stand-in-brief.py")
        with open(script, "w", encoding="utf-8") as f:
            f.write(STAND_IN % (failed, own))
        return {"root": self.root, "home": self.home, "timezone": "Europe/Berlin", "node": sys.executable, "brief": script,
                "brief_words": WORDS, "bin": os.path.join(self.home, "bin"), "tools": self.root, "coach": "", "coach_app": ""}

    def status(self):
        with open(os.path.join(self.home, "godspeed-routines-status.json"), encoding="utf-8") as f:
            return json.load(f)["brief"]

    def test_a_brief_that_exits_1_prints_its_sentence_and_the_run_is_kept_failed(self):
        c = self.config(own="sys.stderr.write('The morning brief cannot read your goals and work.\\n'); sys.exit(1)",
                        failed="sys.exit(1)")
        said = self.routines.brief(c)
        self.assertEqual(said, TABLE["failure.failed"]["de"], "the words table's sentence, in the brief's language")
        self.assertTrue(self.routines.FAILED_THIS_RUN)
        self.assertEqual(self.status()["failed"], said, "Settings, Routines shows the run failed")
        # The same failure again the same day is said once.
        self.assertEqual(self.routines.brief(c), "")

    def test_a_brief_that_runs_out_of_time_prints_the_timeout_sentence(self):
        self.routines.LIMIT = 2
        c = self.config(own="time.sleep(30)", failed="sys.exit(1)")
        started = time.time()
        said = self.routines.brief(c)
        self.assertLess(time.time() - started, 25, "stopped at its limit")
        self.assertEqual(said, TABLE["failure.timeout"]["de"])
        self.assertEqual(self.status()["failed"], said)

    def test_the_sentence_the_program_gives_is_delivered_as_it_is(self):
        mine = "Das Morgenbriefing konnte heute nicht geschrieben werden: ausgedacht."
        c = self.config(own="sys.stdout.write(%r); sys.stderr.write('Model provider failed with HTTP 402\\n'); sys.exit(3)" % (mine + "\n"),
                        failed="sys.exit(1)")
        self.assertEqual(self.routines.brief(c), mine)
        self.assertEqual(self.status()["failed"], mine)

    def test_when_the_program_crashed_it_is_asked_for_the_sentence_of_the_kind(self):
        c = self.config(own="sys.exit(1)", failed="sys.stdout.write('Satz der Art ' + sys.argv[-1] + '\\n'); sys.exit(3)")
        self.assertEqual(self.routines.brief(c), "Satz der Art failed")

    def test_a_brief_written_before_its_run_was_stopped_is_delivered_as_the_brief(self):
        self.routines.LIMIT = 2
        c = self.config(own="time.sleep(30)", failed="sys.stdout.write('Dein ausgedachtes Briefing.\\n'); sys.exit(0)")
        self.assertEqual(self.routines.brief(c), "Dein ausgedachtes Briefing.")
        self.assertFalse(self.routines.FAILED_THIS_RUN)

    def test_a_brief_that_was_written_is_delivered_and_not_kept_failed(self):
        c = self.config(own="sys.stdout.write('Dein ausgedachtes Briefing.\\n')", failed="sys.exit(1)")
        self.assertEqual(self.routines.brief(c), "Dein ausgedachtes Briefing.")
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

    def test_a_failed_brief_is_told_once_and_is_gone_after_it_was_shown(self):
        sentence = TABLE["failure.ai-credit"]["en"].replace("{provider}", "OpenRouter")
        self.save({"text": sentence, "failed": True, "failure": {"kind": "ai-credit"}})
        block = self.context.brief_block(self.root, self.NOW)
        self.assertTrue(block.startswith("[godspeed-brief]"))
        self.assertIn(sentence, block)
        with open(self.file, encoding="utf-8") as f:
            self.assertTrue(json.load(f)["chat_shown_at"], "marked shown")
        self.assertIsNone(self.context.brief_block(self.root, self.NOW + 60), "gone after it was shown")

    def test_the_block_comes_first_in_the_answer_once(self):
        # The hook reads the real clock: today's record, in the installation's zone.
        from datetime import datetime
        from zoneinfo import ZoneInfo
        self.day = datetime.now(ZoneInfo("Europe/Berlin")).date().isoformat()
        sentence = TABLE["failure.failed"]["en"]
        self.save({"text": sentence, "failed": True, "failure": {"kind": "failed"}})
        self.context._mission_control = lambda: self.root
        first = self.context.on_pre_llm_call(platform="telegram", user_message="Hello", session_id="")
        self.assertTrue(first["context"].startswith("[godspeed-brief]"))
        self.assertEqual(first["context"].count(sentence), 1)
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
        self.save({"text": TABLE["failure.failed"]["en"], "failed": True})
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
