"""The morning sticker (release 2.0.0-beta.45.3): the morning brief routine's script
(core/routine-scripts/godspeed_routines.py, send_morning_sticker) sends the "morning" sticker itself, just
before it prints a real brief, so it comes whichever way Hermes runs the routine: the gateway's ticker or the
notebook's own `hermes cron tick`. The sticker plugin is a stand-in that records what it was asked, the
brief's program is a stand-in, every name is made up. Run from morning-sticker.test.mjs, or:
python morning-sticker.test.py [-v]"""
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
NOTEBOOK = os.path.join(HERE, "..")

# The plugin as the routine loads it: its sender takes a config reader, send_tag answers in outcome words.
PLUGIN = """NAME = "hermes-telegram-stickers"
import json, os
class sender:
    reader = None
    @staticmethod
    def use_config(get):
        sender.reader = get
def send_tag(tag, **kw):
    home = os.environ["PLUGIN_RECORD"]
    with open(home, "a", encoding="utf-8") as f:
        f.write(json.dumps({"tag": tag, "kw": kw, "set": sender.reader("set", "default") if sender.reader else None,
                            "token": os.environ.get("TELEGRAM_BOT_TOKEN")}) + "\\n")
    with open(home + ".outcome", encoding="utf-8") as f:
        return f.read().strip()
"""
BRIEF = "import sys\nif '--failed' in sys.argv:\n    %s\nelse:\n    %s\n"


class Sticker(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="godspeed-morning-sticker-")
        self.addCleanup(shutil.rmtree, self.root, True)
        self.home = os.path.join(self.root, ".hermes")
        folder = os.path.join(self.home, "plugins", "hermes-telegram-stickers")
        os.makedirs(folder)
        os.makedirs(os.path.join(self.home, "cron"))
        with open(os.path.join(folder, "__init__.py"), "w", encoding="utf-8") as f:
            f.write(PLUGIN)
        self.record = os.path.join(self.root, "record.jsonl")
        self.outcome("sent")
        os.environ["PLUGIN_RECORD"] = self.record
        self.addCleanup(os.environ.pop, "PLUGIN_RECORD", None)
        self.addCleanup(os.environ.pop, "TELEGRAM_BOT_TOKEN", None)
        self.jobs("telegram:4711")
        with open(os.path.join(self.home, ".env"), "w", encoding="utf-8") as f:
            f.write("TELEGRAM_BOT_TOKEN=123:made-up\nTELEGRAM_HOME_CHANNEL=-100200\n")
        with open(os.path.join(self.home, "config.yaml"), "w", encoding="utf-8") as f:
            f.write("plugins:\n  entries:\n    hermes-telegram-stickers:\n      settings:\n        set: bit\n")
        spec = importlib.util.spec_from_file_location("godspeed_routines_%d" % id(self),
                                                      os.path.join(NOTEBOOK, "core", "routine-scripts", "godspeed_routines.py"))
        self.routines = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.routines)
        self.routines.FAILED_THIS_RUN = False

    def outcome(self, words):
        with open(self.record + ".outcome", "w", encoding="utf-8") as f:
            f.write(words)

    def jobs(self, deliver):
        with open(os.path.join(self.home, "cron", "jobs.json"), "w", encoding="utf-8") as f:
            json.dump({"jobs": [{"name": "other", "script": "x.py", "deliver": "local"},
                                {"name": "Morning brief", "script": "godspeed-morning-brief.py", "deliver": deliver}]}, f)

    def config(self, own="sys.stdout.write('Your made-up morning brief.\\n')", failed="sys.exit(1)"):
        script = os.path.join(self.root, "stand-in-brief.py")
        with open(script, "w", encoding="utf-8") as f:
            f.write(BRIEF % (failed, own))
        return {"root": self.root, "home": self.home, "timezone": "Europe/Berlin", "node": sys.executable, "brief": script,
                "brief_words": os.path.join(NOTEBOOK, "core", "brief-words.json"), "bin": os.path.join(self.home, "bin"),
                "tools": self.root, "coach": "", "coach_app": ""}

    def sent(self):
        if not os.path.exists(self.record):
            return []
        with open(self.record, encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def test_a_printed_brief_brings_the_morning_sticker_silently_to_its_chat_with_the_chosen_set(self):
        said = self.routines.brief(self.config())
        self.assertEqual(said, "Your made-up morning brief.")
        (call,) = self.sent()
        self.assertEqual(call["tag"], "morning")
        self.assertEqual((call["kw"]["platform"], call["kw"]["chat_id"], call["kw"]["thread_id"], call["kw"]["silent"]),
                         ("telegram", "4711", None, True))
        self.assertEqual(call["set"], "bit", "the settings are read from config.yaml the way Hermes reads them")
        self.assertEqual(call["token"], "123:made-up", "the bot token comes from Hermes' .env")

    def test_the_sticker_is_never_a_tag_in_the_words_that_are_kept_and_delivered(self):
        said = self.routines.brief(self.config())
        self.assertNotIn("[[sticker", said)
        self.assertEqual(said, "Your made-up morning brief.")

    def test_the_home_channel_and_its_topic_are_used_when_the_job_says_telegram(self):
        self.jobs("telegram")
        with open(os.path.join(self.home, ".env"), "a", encoding="utf-8") as f:
            f.write("TELEGRAM_HOME_CHANNEL_THREAD_ID=77\n")
        self.routines.brief(self.config())
        (call,) = self.sent()
        self.assertEqual((call["kw"]["chat_id"], call["kw"]["thread_id"]), ("-100200", "77"))

    def test_a_job_that_goes_elsewhere_than_telegram_brings_no_sticker(self):
        self.jobs("local")
        self.routines.brief(self.config())
        self.assertEqual(self.sent(), [])

    def test_once_a_day_a_second_brief_the_same_day_brings_none(self):
        self.routines.brief(self.config())
        self.routines.brief(self.config())
        self.assertEqual(len(self.sent()), 1)

    def test_a_failed_send_does_not_use_up_the_day_and_is_logged_once(self):
        self.outcome("failed: timed out")
        errors = []
        self.routines.sys = type("S", (), {"stderr": type("E", (), {"write": staticmethod(errors.append)})(), "executable": sys.executable,
                                           "modules": sys.modules, "argv": sys.argv})
        self.routines.brief(self.config())
        self.routines.brief(self.config())
        self.assertEqual(len(self.sent()), 2, "it tried again at the second run")
        self.assertEqual(len([e for e in errors if "morning sticker" in e]), 1, "said once per process")
        self.outcome("sent")
        self.routines.brief(self.config())
        self.routines.brief(self.config())
        self.assertEqual(len(self.sent()), 3, "and the day is used up by the one that went")

    def test_off_and_an_unknown_tag_use_the_day_up_so_nothing_is_tried_again(self):
        for words in ("off: platforms setting", "unknown-tag"):
            self.setUp()
            self.outcome(words)
            self.routines.brief(self.config())
            self.routines.brief(self.config())
            self.assertEqual(len(self.sent()), 1, words)

    def test_a_failure_sentence_and_a_silent_run_bring_no_sticker(self):
        self.routines.brief(self.config(own="sys.stderr.write('no AI\\n'); sys.exit(1)"))
        self.routines.brief(self.config(own="sys.exit(0)"))
        self.assertEqual(self.sent(), [])

    def test_a_checked_fallback_is_delivered_without_using_the_morning_sticker(self):
        said = self.routines.brief(self.config(own="sys.stdout.write('Short checked fallback.\\n'); sys.exit(4)"))
        self.assertEqual(said, "Short checked fallback.")
        self.assertEqual(self.sent(), [])
        self.routines.brief(self.config())
        self.assertEqual(len(self.sent()), 1)

    def test_recovering_a_checked_fallback_after_an_error_does_not_send_the_sticker(self):
        said = self.routines.brief(self.config(own="sys.exit(1)", failed="sys.stdout.write('Recovered fallback.\\n'); sys.exit(4)"))
        self.assertEqual(said, "Recovered fallback.")
        self.assertEqual(self.sent(), [])

    def test_a_failed_run_after_a_stickered_morning_brings_none_either(self):
        # An earlier mark must never put a sticker in front of a later failure sentence.
        self.routines.brief(self.config())
        self.routines.brief(self.config(own="sys.exit(1)"))
        self.assertEqual(len(self.sent()), 1)

    def test_a_brief_written_before_its_run_was_stopped_brings_the_sticker(self):
        self.routines.LIMIT = 2
        self.routines.brief(self.config(own="import time; time.sleep(30)", failed="sys.stdout.write('Rescued made-up brief.\\n')"))
        self.assertEqual(len(self.sent()), 1)

    def test_a_plugin_that_is_missing_or_raises_never_changes_the_brief(self):
        shutil.rmtree(os.path.join(self.home, "plugins"))
        self.assertEqual(self.routines.brief(self.config()), "Your made-up morning brief.")


if __name__ == "__main__":
    unittest.main()
