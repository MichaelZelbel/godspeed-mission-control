"""The morning sticker follows the matching receipt for a full brief.
The sticker plugin and writer are stand-ins. Run from morning-sticker.test.mjs, or:
python morning-sticker.test.py [-v]"""
import hashlib
import importlib.util
import json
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

    def test_brief_chat_uses_the_active_managed_job_in_its_workspace(self):
        job = {"name": "Morning brief", "script": "godspeed-morning-brief.py", "workdir": self.root}
        with open(os.path.join(self.home, "cron", "jobs.json"), "w", encoding="utf-8") as f:
            json.dump({"jobs": [dict(job, workdir=self.home, deliver="telegram:2222"),
                                dict(job, enabled=False, deliver="telegram:3333"),
                                dict(job, enabled=True, deliver="telegram:4444:55")]}, f)
        self.assertEqual(self.routines.brief_chat({"root": self.root, "home": self.home}, {}), ("4444", "55"))

    def config(self, own="sys.stdout.write('Your made-up morning brief.\\n')", failed="sys.exit(1)", again=None):
        """own is the ordinary run, again the second try (the same as own unless a test says otherwise),
        failed the brief built without AI."""
        script = os.path.join(self.root, "stand-in-brief.py")
        with open(script, "w", encoding="utf-8") as f:
            f.write(BRIEF % (failed, again or own, own))
        return {"root": self.root, "home": self.home, "timezone": "Europe/Berlin", "node": sys.executable, "brief": script,
                "brief_words": os.path.join(NOTEBOOK, "core", "brief-words.json"), "bin": os.path.join(self.home, "bin"),
                "tools": self.root, "coach": "", "coach_app": ""}

    def sent(self):
        if not os.path.exists(self.record):
            return []
        with open(self.record, encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def confirm(self, said, chat="4711"):
        self.routines.confirmed_morning_sticker(self.config(), chat, hashlib.sha256(said.encode()).hexdigest())

    def confirmed_brief(self, **kwargs):
        said = self.routines.brief(self.config(**kwargs))
        self.confirm(said)
        return said

    def test_only_the_matching_receipt_brings_a_silent_morning_sticker(self):
        said = self.routines.brief(self.config())
        self.assertEqual(said, "Your made-up morning brief.")
        self.confirm(said, "4712")
        self.confirm("A different report.")
        self.assertEqual(self.sent(), [])
        self.confirm(said)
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
        self.confirm(self.routines.brief(self.config()), "-100200")
        (call,) = self.sent()
        self.assertEqual((call["kw"]["chat_id"], call["kw"]["thread_id"]), ("-100200", "77"))

    def test_a_job_that_goes_elsewhere_than_telegram_brings_no_sticker(self):
        self.jobs("local")
        self.confirmed_brief()
        self.assertEqual(self.sent(), [])

    def test_once_a_day_a_second_brief_the_same_day_brings_none(self):
        self.confirmed_brief()
        self.confirmed_brief()
        self.assertEqual(len(self.sent()), 1)

    def test_a_failed_sticker_send_is_not_replayed_for_the_same_receipt(self):
        self.outcome("failed: timed out")
        errors = []
        self.routines.sys = type("S", (), {"stderr": type("E", (), {"write": staticmethod(errors.append)})(), "executable": sys.executable,
                                           "modules": sys.modules, "argv": sys.argv})
        said = self.confirmed_brief()
        self.confirm(said)
        self.assertEqual(len(self.sent()), 1)
        self.assertEqual(len([e for e in errors if "morning sticker" in e]), 1, "said once per process")
        self.outcome("sent")
        self.confirmed_brief()
        self.confirmed_brief()
        self.assertEqual(len(self.sent()), 1, "even a new confirmed brief must not retry an uncertain sticker")

    def test_off_and_an_unknown_tag_use_the_day_up_so_nothing_is_tried_again(self):
        for words in ("off: platforms setting", "unknown-tag"):
            self.setUp()
            self.outcome(words)
            self.confirmed_brief()
            self.confirmed_brief()
            self.assertEqual(len(self.sent()), 1, words)

    def test_a_failure_sentence_and_a_silent_run_bring_no_sticker(self):
        self.confirmed_brief(own="sys.stderr.write('no AI\\n'); sys.exit(1)")
        self.confirmed_brief(own="sys.exit(0)")
        self.assertEqual(self.sent(), [])

    # Since 20 December 2026 every brief that goes out is a real one, also the brief built from the records
    # without AI: it brings the sticker after its text like any other, once a day.
    def test_a_brief_built_from_the_records_brings_the_sticker_once_its_text_was_confirmed(self):
        said = self.routines.brief(self.config(own="sys.stdout.write('Short brief from the records.\\n')"))
        self.assertEqual(said, "Short brief from the records.")
        self.assertEqual(self.sent(), [], "nothing before Telegram confirmed the text")
        self.confirm(said)
        self.assertEqual(len(self.sent()), 1)
        self.confirmed_brief()
        self.assertEqual(len(self.sent()), 1, "once a day")

    def test_a_brief_built_without_ai_after_an_error_brings_the_sticker_after_its_text(self):
        # The ordinary run and its second try both fail, so the text is the one built without AI.
        said = self.routines.brief(self.config(own="sys.exit(1)", again="sys.exit(1)",
                                               failed="sys.stdout.write('Brief built without AI.\\n')"))
        self.assertEqual(said, "Brief built without AI.")
        self.assertEqual(self.sent(), [], "nothing before Telegram confirmed the text")
        self.confirm(said)
        self.assertEqual(len(self.sent()), 1)

    def test_a_failed_run_after_a_stickered_morning_brings_none_either(self):
        # An earlier mark must never put a sticker in front of a later failure sentence.
        self.confirmed_brief()
        self.confirmed_brief(own="sys.exit(1)")
        self.assertEqual(len(self.sent()), 1)

    def test_a_brief_written_before_its_run_was_stopped_brings_the_sticker(self):
        self.routines.LIMIT = 2
        self.confirmed_brief(own="import time; time.sleep(30)", again="sys.stdout.write('Rescued made-up brief.\\n')")
        self.assertEqual(len(self.sent()), 1)

    def test_a_plugin_that_is_missing_or_raises_never_changes_the_brief(self):
        shutil.rmtree(os.path.join(self.home, "plugins"))
        self.assertEqual(self.confirmed_brief(), "Your made-up morning brief.")


class Receipt(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="godspeed-receipt-")
        self.addCleanup(temporary.cleanup)
        self.home = temporary.name
        os.makedirs(os.path.join(self.home, "logs"))
        scheduler = types.SimpleNamespace(__file__=os.path.join(self.home,"cron","scheduler.py"),
                                          _resolve_delivery_targets=lambda *a, **k: self.targets)
        cron = types.SimpleNamespace(scheduler=scheduler)
        modules = {"cron": cron, "cron.scheduler_provider": types.SimpleNamespace(InProcessCronScheduler=object),
                   "agent.secret_scope": types.SimpleNamespace(get_secret=lambda name: None),
                   "hermes_constants": types.SimpleNamespace(get_hermes_home=lambda: self.home)}
        active = patch.dict(sys.modules, modules)
        active.start()
        self.addCleanup(active.stop)
        spec = importlib.util.spec_from_file_location("provider_under_test", os.path.join(NOTEBOOK, "assistant-files", "godspeed-cron-provider.py"))
        self.provider = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.provider)
        self.job = {"script": "godspeed-morning-brief.py", "id": "test-day", "name": "Morning brief"}
        self.text = "The complete morning brief."
        self.targets = [{"platform": "telegram", "chat_id": "4711", "thread_id": "77"}]

    def observe(self, result, text=None):
        original = lambda *a: None
        record = self.provider.observe_morning_receipt(original)
        deliver = self.provider.wrap_delivery(
            lambda *a, **k: record("telegram", "4711", self.text if text is None else text, result), receipts_only=True)
        with patch.dict(os.environ, {}, clear=True), patch.object(self.provider.subprocess, "Popen") as launch:
            deliver(self.job, self.text)
            return launch.call_args.args[0] if launch.called else None

    def test_exact_intent_uses_original_words_and_complete_receipt(self):
        launch = self.observe({"success": True, "message_id": "17"})
        self.assertEqual(launch[-2:], ["4711", hashlib.sha256(self.text.encode()).hexdigest()])

    def test_receipt_must_confirm_the_exact_brief_with_or_without_the_stock_envelope(self):
        complete = {"success": True, "message_id": "17"}
        wrapped = ('Cronjob Response: Morning brief\n(job_id: test-day)\n-------------\n\n'
                   + self.text + '\n\nTo stop or manage this job, send me a new message '
                   '(e.g. "stop reminder Morning brief").')
        self.assertIsNotNone(self.observe(complete, wrapped))
        for wrong in ("An unrelated report.", self.text[:-8], wrapped.replace("test-day", "other-day"),
                      wrapped.replace("complete", "broken")):
            self.assertIsNone(self.observe(complete, wrong))

    def test_hermes_own_record_keeps_its_answer_and_never_sees_a_sticker_error(self):
        seen = []
        record = self.provider.observe_morning_receipt(lambda *a, **k: seen.append((a, k)) or "kept")
        complete = {"success": True, "message_id": "17"}
        # Called by keyword, with a parameter a later Hermes might add, and with a result the check cannot read.
        with patch.object(self.provider.subprocess, "Popen") as launch:
            self.assertEqual(record("telegram", chat_id="4711", text=self.text, send_result=complete, extra=1), "kept")
            self.assertEqual(record("telegram", "4711"), "kept")
            launch.side_effect = OSError("no process")
            token = self.provider._brief_delivery.set({"4711": (hashlib.sha256(self.text.encode()).hexdigest(),)})
            try:
                self.assertEqual(record("telegram", "4711", self.text, complete), "kept")
            finally:
                self.provider._brief_delivery.reset(token)
        self.assertEqual(len(seen), 3)
        self.assertEqual(seen[0][1]["extra"], 1)

    def test_two_topics_in_one_chat_cannot_authorize_one_destination(self):
        self.targets.append({"platform": "telegram", "chat_id": "4711", "thread_id": "88"})
        self.assertIsNone(self.observe({"success": True, "message_id": "17"}))

    def test_no_sticker_until_telegram_confirms_the_whole_brief(self):
        for result in ({"success": True}, {"success": True, "message_id": "0"},
                       {"success": False, "message_id": "17", "delivery": "partial"},
                       {"success": True, "message_id": "17", "raw_response": {"partial_overflow": True}},
                       {"success": True, "message_id": "17", "raw_response": {"delivery_uncertain": True}},
                       {"success": True, "message_id": "17", "raw_response": {"ambiguous": True}},
                       {"error": "Lost acknowledgment", "delivery": "uncertain"}):
            self.assertIsNone(self.observe(result), result)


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
