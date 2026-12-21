"""The morning sticker comes right above a real morning brief: it is sent just before Hermes delivers the
brief's text, once a day, silently. The sticker plugin, Hermes and Telegram are stand-ins.
Run from morning-sticker.test.mjs, or: python morning-sticker.test.py [-v]"""
import hashlib
import importlib.util
import json
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = os.path.dirname(os.path.abspath(__file__))
NOTEBOOK = os.path.join(HERE, "..")
ROUTINES = os.path.join(NOTEBOOK, "core", "routine-scripts", "godspeed_routines.py")
PROVIDER = os.path.join(NOTEBOOK, "assistant-files", "godspeed-cron-provider.py")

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
# The stand-in brief, with one branch for each run of the routine (godspeed_routines.py brief()): the brief
# without AI (--without-ai), the second try (--again) and the ordinary run.
BRIEF = "import sys\nif '--without-ai' in sys.argv:\n    %s\nelif '--again' in sys.argv:\n    %s\nelse:\n    %s\n"
DECLARED = "---\nname: %s\nbrief-carries: dates, next, going-out\n---\n# A made-up brief recipe\n"
BRIEF_JOB = {"id": "brief-job", "name": "Morning brief", "script": "godspeed-morning-brief.py"}


def digest(text):
    return hashlib.sha256(text.strip().encode("utf-8")).hexdigest()


class Stand(unittest.TestCase):
    """An assistant home with the stand-in sticker plugin, its settings and its .env."""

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
        with open(os.path.join(self.home, ".env"), "w", encoding="utf-8") as f:
            f.write("TELEGRAM_BOT_TOKEN=123:made-up\nTELEGRAM_HOME_CHANNEL=-100200\n")
        with open(os.path.join(self.home, "config.yaml"), "w", encoding="utf-8") as f:
            f.write("plugins:\n  entries:\n    hermes-telegram-stickers:\n      settings:\n        set: bit\n")

    def outcome(self, words):
        with open(self.record + ".outcome", "w", encoding="utf-8") as f:
            f.write(words)

    def sent(self):
        if not os.path.exists(self.record):
            return []
        with open(self.record, encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def skill(self, name, text, folder=None):
        """A skill where Hermes finds it: HERMES_HOME/skills by default, or the mission control's own folder."""
        path = os.path.join(folder or os.path.join(self.home, "skills"), name)
        os.makedirs(path, exist_ok=True)
        with open(os.path.join(path, "SKILL.md"), "w", encoding="utf-8") as f:
            f.write(text)


class Sticker(Stand):
    """godspeed_routines.py: which texts earn the sticker, and that it goes once a day."""

    def setUp(self):
        super().setUp()
        spec = importlib.util.spec_from_file_location("godspeed_routines_%d" % id(self), ROUTINES)
        self.routines = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.routines)
        self.routines.FAILED_THIS_RUN = False

    def config(self, own="sys.stdout.write('Your made-up morning brief.\\n')", failed="sys.exit(1)", again=None):
        """own is the ordinary run, again the second try (the same as own unless a test says otherwise),
        failed the brief built without AI."""
        script = os.path.join(self.root, "stand-in-brief.py")
        with open(script, "w", encoding="utf-8") as f:
            f.write(BRIEF % (failed, again or own, own))
        return {"root": self.root, "home": self.home, "timezone": "Europe/Berlin", "node": sys.executable, "brief": script,
                "brief_words": os.path.join(NOTEBOOK, "core", "brief-words.json"), "bin": os.path.join(self.home, "bin"),
                "tools": self.root, "coach": "", "coach_app": ""}

    def before(self, text, job=BRIEF_JOB, chats=(("4711", None),)):
        """What the cron provider asks for right before Hermes delivers `text`."""
        self.routines.morning_sticker(self.config(), {"job": job, "digest": digest(text), "chats": [list(c) for c in chats]})

    def brief_then_before(self, **kwargs):
        said = self.routines.brief(self.config(**kwargs))
        self.before(said)
        return said

    def test_the_brief_the_routine_printed_brings_a_silent_morning_sticker(self):
        said = self.routines.brief(self.config())
        self.assertEqual(said, "Your made-up morning brief.")
        self.assertEqual(self.sent(), [], "the routine itself sends nothing; the sticker waits for the delivery")
        self.before(said)
        (call,) = self.sent()
        self.assertEqual(call["tag"], "morning")
        self.assertEqual((call["kw"]["platform"], call["kw"]["chat_id"], call["kw"]["thread_id"], call["kw"]["silent"]),
                         ("telegram", "4711", None, True))
        self.assertEqual(call["set"], "bit", "the settings are read from config.yaml the way Hermes reads them")
        self.assertEqual(call["token"], "123:made-up", "the bot token comes from Hermes' .env")

    def test_only_the_very_text_the_routine_marked_today_counts_for_the_briefing_job(self):
        said = self.routines.brief(self.config())
        self.before("A different report.")
        self.assertEqual(self.sent(), [])
        mark = os.path.join(self.home, "godspeed-brief-sticker-intent.json")
        with open(mark, encoding="utf-8") as f:
            kept = json.load(f)
        self.assertEqual(set(kept), {"day", "hash"}, "the mark keeps a hash, never the brief's words")
        with open(mark, "w", encoding="utf-8") as f:
            json.dump(dict(kept, day="2020-01-01"), f)
        self.before(said)
        self.assertEqual(self.sent(), [], "yesterday's mark is not today's brief")

    def test_the_topic_the_brief_goes_to_is_the_stickers_topic(self):
        self.before(self.routines.brief(self.config()), chats=[("-100200", "77")])
        (call,) = self.sent()
        self.assertEqual((call["kw"]["chat_id"], call["kw"]["thread_id"]), ("-100200", "77"))

    def test_a_job_whose_skill_declares_the_brief_brings_it_without_a_mark(self):
        # The way the brief on its owner's server runs: a recipe in the mission control's own skills folder,
        # and a job that runs a script of its own with that skill attached.
        self.skill("morning-brief-hermes", DECLARED % "morning-brief-hermes", os.path.join(self.root, "skills"))
        self.before("Good morning, the made-up recipe brief.",
                    job={"id": "c953", "skill": "morning-brief-hermes", "skills": ["morning-brief-hermes"],
                         "script": "mc-resend-brief.py"})
        (call,) = self.sent()
        self.assertEqual((call["tag"], call["kw"]["chat_id"], call["kw"]["silent"]), ("morning", "4711", True))

    def test_a_job_without_the_declaration_brings_none(self):
        self.skill("weekly-notes", "---\nname: weekly-notes\n---\n# Notes\n")
        self.skill("half-brief", "---\nname: half-brief\nbrief-carries: dates, next\n---\n")
        for job in ({"id": "a", "name": "Morning brief", "skill": "weekly-notes"},
                    {"id": "b", "skills": ["half-brief"]},
                    {"id": "c", "name": "Morning brief", "prompt": "Write my morning brief"},
                    {"id": "d", "skill": "no-such-skill"}):
            self.before("Good morning, a made-up text.", job=job)
        self.assertEqual(self.sent(), [])

    def test_once_a_day_a_second_brief_the_same_day_brings_none(self):
        self.brief_then_before()
        self.brief_then_before()
        self.skill("my-brief", DECLARED % "my-brief")
        self.before("A second made-up brief.", job={"id": "x", "skill": "my-brief"})
        self.assertEqual(len(self.sent()), 1)

    def test_every_chat_the_brief_goes_to_gets_one_and_the_day_is_used_up_once(self):
        self.before(self.routines.brief(self.config()), chats=[("4711", None), ("-100200", "77")])
        self.assertEqual([(c["kw"]["chat_id"], c["kw"]["thread_id"]) for c in self.sent()], [("4711", None), ("-100200", "77")])

    def test_a_failed_sticker_send_is_not_tried_again_and_is_said_once(self):
        self.outcome("failed: timed out")
        errors = []
        self.routines.sys = type("S", (), {"stderr": type("E", (), {"write": staticmethod(errors.append)})(), "executable": sys.executable,
                                           "modules": sys.modules, "argv": sys.argv})
        said = self.brief_then_before()
        self.before(said)
        self.assertEqual(len(self.sent()), 1)
        self.assertEqual(len([e for e in errors if "morning sticker" in e]), 1, "said once per process")
        self.outcome("sent")
        self.brief_then_before()
        self.assertEqual(len(self.sent()), 1, "even a new brief must not retry an uncertain sticker")

    def test_off_and_an_unknown_tag_use_the_day_up_so_nothing_is_tried_again(self):
        for words in ("off: platforms setting", "unknown-tag"):
            self.setUp()
            self.outcome(words)
            self.brief_then_before()
            self.brief_then_before()
            self.assertEqual(len(self.sent()), 1, words)
            with open(os.path.join(self.home, "godspeed-brief-sticker.json"), encoding="utf-8") as f:
                self.assertEqual(json.load(f), {"stickered": self.routines.today(self.config())})

    def test_a_failure_sentence_and_an_empty_run_bring_no_sticker(self):
        self.assertEqual(self.brief_then_before(own="sys.stderr.write('no AI\\n'); sys.exit(1)"), "")
        self.assertEqual(self.brief_then_before(own="sys.exit(0)"), "")
        self.assertEqual(self.sent(), [])

    # Since 20 December 2026 every brief that goes out is a real one, also the brief built without AI.
    def test_a_brief_built_from_the_records_or_without_ai_brings_the_sticker(self):
        said = self.brief_then_before(own="sys.stdout.write('Short brief from the records.\\n')")
        self.assertEqual(said, "Short brief from the records.")
        self.assertEqual(len(self.sent()), 1)
        self.setUp()
        said = self.brief_then_before(own="sys.exit(1)", again="sys.exit(1)", failed="sys.stdout.write('Brief built without AI.\\n')")
        self.assertEqual(said, "Brief built without AI.")
        self.assertEqual(len(self.sent()), 1)

    def test_a_failed_run_after_a_stickered_morning_brings_none_either(self):
        self.brief_then_before()
        self.brief_then_before(own="sys.exit(1)")
        self.assertEqual(len(self.sent()), 1)

    def test_a_brief_written_before_its_run_was_stopped_brings_the_sticker(self):
        self.routines.LIMIT = 2
        self.brief_then_before(own="import time; time.sleep(30)", again="sys.stdout.write('Rescued made-up brief.\\n')")
        self.assertEqual(len(self.sent()), 1)

    def test_a_plugin_that_is_missing_or_raises_never_changes_the_brief(self):
        shutil.rmtree(os.path.join(self.home, "plugins"))
        self.assertEqual(self.brief_then_before(), "Your made-up morning brief.")


class Delivery(Stand):
    """godspeed-cron-provider.py: the sticker is asked for right before Hermes delivers a brief's text."""

    def setUp(self):
        super().setUp()
        self.targets = [{"platform": "telegram", "chat_id": "4711", "thread_id": "77"}]
        scheduler = types.SimpleNamespace(__file__=os.path.join(self.home, "hermes-agent", "cron", "scheduler.py"),
                                          _resolve_delivery_targets=lambda *a, **k: list(self.targets),
                                          _is_cron_silence_response=lambda text: text.strip().upper() in ("[SILENT]", "SILENT"))
        modules = {"cron": types.SimpleNamespace(scheduler=scheduler), "cron.scheduler": scheduler,
                   "cron.scheduler_provider": types.SimpleNamespace(InProcessCronScheduler=object),
                   "agent.secret_scope": types.SimpleNamespace(get_secret=lambda name: "123:made-up" if name == "TELEGRAM_BOT_TOKEN" else None),
                   "hermes_constants": types.SimpleNamespace(get_hermes_home=lambda: self.home)}
        active = patch.dict(sys.modules, modules)
        active.start()
        self.addCleanup(active.stop)
        spec = importlib.util.spec_from_file_location("provider_under_test_%d" % id(self), PROVIDER)
        self.provider = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.provider)
        self.order = []
        self.refusal = None

    def hermes_send(self, job, content, *args, for_failure=False, **kwargs):
        """Hermes' own delivery, which Telegram orders by when it was sent: what had been sent by then is kept."""
        self.order.append(("text", content, [c["tag"] for c in self.sent()]))
        return None

    def deliver(self, job, content, for_failure=False, receipts_only=False, launch=None):
        """One delivery through the wrapper; the routine's process is `launch` (a stand-in by default)."""
        def stand_in(argv, **kw):
            self.order.append(("sticker", argv, json.loads(kw["input"].decode("utf-8")), kw["timeout"]))
            return subprocess.CompletedProcess(argv, 0)
        wrapped = self.provider.wrap_delivery(self.hermes_send, receipts_only=receipts_only)
        with patch.object(self.provider, "record_result", lambda *a: (self.refusal, ["r1"])), \
                patch.object(self.provider, "mark_delivered", lambda *a: None), \
                patch.object(self.provider, "handle_failure", lambda *a: "kept as a failure"), \
                patch.object(self.provider, "_owner_failure", lambda job: True), \
                patch.object(self.provider.subprocess, "run", launch or stand_in):
            return wrapped(job, content, for_failure=for_failure)

    def asked(self):
        return [entry for entry in self.order if entry[0] == "sticker"]

    def test_the_sticker_is_asked_for_right_before_the_text_in_both_lanes(self):
        for receipts_only in (False, True):
            self.order = []
            self.assertIsNone(self.deliver(BRIEF_JOB, "  The complete morning brief.\n", receipts_only=receipts_only))
            self.assertEqual([entry[0] for entry in self.order], ["sticker", "text"], receipts_only)
            _, argv, request, timeout = self.order[0]
            self.assertEqual(argv[1:3], ["-I", os.path.join(self.home, "scripts", "godspeed_routines.py")])
            self.assertEqual(argv[3:], ["--morning-sticker", os.path.join(self.home, "hermes-agent")])
            self.assertEqual(request, {"job": {"id": "brief-job", "name": "Morning brief", "script": "godspeed-morning-brief.py",
                                               "skill": None, "skills": None},
                                       "digest": digest("The complete morning brief."), "chats": [["4711", "77"]]})
            self.assertLessEqual(timeout, 10, "a slow sticker never holds the brief back for long")

    def test_a_skill_job_is_asked_about_and_a_plain_job_is_not(self):
        self.deliver({"id": "c953", "skill": "morning-brief-hermes", "script": "mc-resend-brief.py", "no_agent": True}, "Brief.")
        self.deliver({"id": "j", "script": "godspeed-journal-checkins.py"}, "A journal check-in.")
        self.deliver({"id": "p", "name": "Morning brief", "prompt": "a morning brief"}, "A made-up text.")
        self.assertEqual([entry[2]["job"]["id"] for entry in self.asked()], ["c953"])
        self.assertEqual([entry[0] for entry in self.order], ["sticker", "text", "text", "text"])

    def test_a_failure_an_empty_or_silent_run_and_a_refused_record_ask_for_none(self):
        self.assertEqual(self.deliver(BRIEF_JOB, "Something went wrong.", for_failure=True), "kept as a failure")
        self.deliver(BRIEF_JOB, "Something went wrong.", for_failure=True, receipts_only=True)
        for empty in ("", "   \n", "[SILENT]"):
            self.deliver(BRIEF_JOB, empty)
        self.refusal = "Not delivered: it could not be recorded in the notebook."
        self.assertEqual(self.deliver(BRIEF_JOB, "The complete morning brief."), self.refusal)
        self.assertEqual(self.asked(), [])

    def test_a_brief_that_goes_to_no_telegram_chat_asks_for_none(self):
        self.targets = [{"platform": "discord", "chat_id": "1", "thread_id": None}]
        self.deliver(BRIEF_JOB, "The complete morning brief.")
        self.targets = []
        self.deliver(BRIEF_JOB, "The complete morning brief.")
        self.assertEqual([entry[0] for entry in self.order], ["text", "text"])

    def test_a_sticker_that_fails_or_times_out_still_lets_the_brief_through_and_is_logged_once(self):
        def slow(argv, **kw):
            raise subprocess.TimeoutExpired(argv, kw["timeout"])

        def broken(argv, **kw):
            raise OSError("no such interpreter")
        for launch, words in ((slow, "longer than"), (broken, "no such interpreter")):
            self.order = []
            with self.assertLogs("godspeed_notebook", logging.WARNING) as said:
                self.assertIsNone(self.deliver(BRIEF_JOB, "The complete morning brief.", launch=launch))
            self.assertEqual([entry[:2] for entry in self.order], [("text", "The complete morning brief.")])
            self.assertEqual(len(said.output), 1)
            self.assertIn(words, said.output[0])

    def test_through_the_routine_the_sticker_reaches_telegram_before_the_text(self):
        # The real routine script in its own process, as Hermes installs it into HERMES_HOME/scripts.
        scripts = os.path.join(self.home, "scripts")
        os.makedirs(scripts)
        shutil.copyfile(ROUTINES, os.path.join(scripts, "godspeed_routines.py"))
        with open(os.path.join(scripts, "godspeed-routines.json"), "w", encoding="utf-8") as f:
            json.dump({"root": self.root, "home": self.home, "timezone": "Europe/Berlin", "node": sys.executable}, f)
        os.environ.pop("TELEGRAM_BOT_TOKEN", None)
        self.skill("morning-brief-hermes", DECLARED % "morning-brief-hermes", os.path.join(self.root, "skills"))
        job = {"id": "c953", "skill": "morning-brief-hermes", "skills": ["morning-brief-hermes"], "script": "mc-resend-brief.py"}
        self.assertIsNone(self.deliver(job, "Good morning, the made-up brief.", launch=subprocess.run))
        self.assertIsNone(self.deliver(job, "A second made-up brief the same day.", launch=subprocess.run))
        self.assertEqual(self.order, [("text", "Good morning, the made-up brief.", ["morning"]),
                                      ("text", "A second made-up brief the same day.", ["morning"])])
        (call,) = self.sent()
        self.assertEqual((call["kw"]["chat_id"], call["kw"]["thread_id"], call["kw"]["silent"], call["token"]),
                         ("4711", "77", True, "123:made-up"))
        # A job without the declaration: Hermes delivers its words and no sticker comes.
        os.remove(os.path.join(self.home, "godspeed-brief-sticker.json"))
        self.skill("weekly-notes", "---\nname: weekly-notes\n---\n")
        self.deliver({"id": "w", "skill": "weekly-notes"}, "Made-up weekly notes.", launch=subprocess.run)
        self.assertEqual(len(self.sent()), 1)

    def test_the_receipt_hook_is_gone(self):
        self.assertFalse(hasattr(self.provider, "observe_morning_receipt"))
        self.assertNotIn("--confirmed-morning-sticker", Path(ROUTINES).read_text(encoding="utf-8"))


class Preload(unittest.TestCase):
    def launch(self, boot, cli):
        with tempfile.TemporaryDirectory(prefix="godspeed-preload-") as directory:
            root = Path(directory)
            (root / "hermes_cli").mkdir()
            (root / "hermes_cli" / "__init__.py").touch()
            (root / "hermes_cli" / "main.py").write_text(cli, encoding="utf-8")
            (root / "hermes_bootstrap.py").write_text(boot, encoding="utf-8")
            original = root / "original.py"
            original.write_text("import sys\nprint('original ' + ' '.join(sys.argv[1:]))\n", encoding="utf-8")
            entry = os.path.join(NOTEBOOK, "assistant-files", "preload-cron-provider.py")
            return subprocess.run([sys.executable, "-I", entry, directory, sys.executable,
                                   str(original), "cron", "tick"], capture_output=True, text=True, timeout=30)

    def test_input_reaches_the_original_executable_once_when_the_optional_interpreter_fails(self):
        for boot, cli in (("import missing_boot_dependency", ""), ("", "import missing_cli_dependency")):
            result = self.launch(boot, cli)
            self.assertEqual((result.returncode, result.stdout.strip(), result.stderr), (0, "original cron tick", ""))

    def test_does_not_run_the_original_executable_once_cli_main_has_started(self):
        result = self.launch("", "def main():\n    print('started')\n    raise SystemExit(7)\n")
        self.assertEqual((result.returncode, result.stdout.strip()), (7, "started"))

    def test_does_not_run_the_original_executable_after_bootstrap_has_relaunched(self):
        result = self.launch("class Relaunched(SystemExit):\n    relaunched = True\nraise Relaunched(8)\n", "")
        self.assertEqual((result.returncode, result.stdout), (8, ""))


if __name__ == "__main__":
    unittest.main()
