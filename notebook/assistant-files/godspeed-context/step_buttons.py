"""A waiting step's question in Telegram, with Yes and No buttons under it.

The buttons themselves (owner check, tokens, one claim per message, the tap) are Godspeed's shared
Yes/No buttons, notebook/assistant-files/godspeed-buttons/buttons.py. This file is the waiting step's
use of them: tokens live in .godspeed/step-buttons/ under the prefix gss1:, and a tap runs
`godspeed-step press <step> yes|no`, which answers that one step and no other.

Why a folder: the process that asks often has no Telegram client (the notebook runs `hermes cron
tick` itself), and the buttons can only be sent from the gateway. So when a Telegram step opens, the
notebook leaves {id, text, expires_at} in .godspeed/step-questions/<id>.json
(notebook/core/waiting-steps.mjs). The gateway sends that question once, as one message with its
buttons, and only while the step still waits; then it tells the notebook the question went out
(`godspeed-step sent`), which is what makes the step answerable.

The same watcher also looks at .godspeed/brief-options/ (core/brief-options.mjs): once the morning brief went
out, it sends the options of that brief as one short message with a reply keyboard, one button per option,
whose tap is the owner's own message "N: <first words>" that the reply add-on matches (godspeed-reply/
brief_options.py). That is a keyboard of replies, not the Yes/No buttons below, and needs no token.
"""
import asyncio
import importlib.util
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
SHARED = "godspeed_buttons_v1"
# Installed next to this plugin by the notebook's wire-assistant, and next to it in assistant-files too.
_SHARED_PLACES = (os.path.join(HERE, "..", "godspeed-buttons"),)


def _shared():
    if SHARED not in sys.modules:
        file = next(f for f in (os.path.join(d, "buttons.py") for d in _SHARED_PLACES) if os.path.isfile(f))
        spec = importlib.util.spec_from_file_location(SHARED, file)
        module = importlib.util.module_from_spec(spec)
        sys.modules[SHARED] = module
        try:
            spec.loader.exec_module(module)
        except BaseException:
            del sys.modules[SHARED]
            raise
    return sys.modules[SHARED]


buttons = _shared()
PREFIX = "gss1:"
FOLDER = "step-buttons"
CALLBACK = "waiting-step"
QUEUE = "step-questions"
REMINDERS = "step-reminders"
EVERY = 1            # seconds between looks at the hand-off folder
SENT_WITHIN = 60     # seconds to wait for the scheduled send before keeping the file for the next look
STEP_ID = re.compile(r"^step-[0-9a-f-]{36}$")
GENERIC = {"en": "A question is waiting for your answer."}
WORDS = {
    "en": {"buttonYes": "Yes", "buttonNo": "No",
           "noOpenQuestion": "This question has already been answered. Nothing changed.",
           "buttonFailed": "That did not go through. Try again in a moment."},
}


OPTIONS = "brief-options"
OPTIONS_WITHIN = 2 * 3600   # seconds after the options were saved that their keyboard may still go out
OPTIONS_RETRY = 60          # seconds to wait before sending a keyboard that failed again
DAY_FILE = re.compile(r"^\d{4}-\d{2}-\d{2}\.json$")
BUTTON_MAX = 40


def moment(value):
    """An ISO time as epoch seconds; None when it is none. A time without a zone is the computer's own."""
    try:
        when = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return when.timestamp() if when.tzinfo else when.astimezone().timestamp()
    except (ValueError, TypeError):
        return None


def hermes_home():
    return os.environ.get("HERMES_HOME") or os.path.dirname(os.path.dirname(HERE))


def brief_went_out(since, home=None):
    """Whether Hermes' own record of the brief job (cron/jobs.json) shows a run that ended well at or after `since`."""
    try:
        with open(os.path.join(home or hermes_home(), "cron", "jobs.json"), encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return False
    jobs = data if isinstance(data, list) else data.get("jobs", []) if isinstance(data, dict) else []
    for job in jobs:
        if not isinstance(job, dict):
            continue
        names = [job.get("skill") or ""] + list(job.get("skills") or [])
        if job.get("script") != "godspeed-morning-brief.py" and "morning-brief" not in names:
            continue
        ran = moment(job.get("last_run_at"))
        if job.get("last_status") == "ok" and ran is not None and ran >= since:
            return True
    return False


def button_text(option):
    """The text of an option's button: what the notebook saved, else "N: first words", at most 40 characters."""
    saved = option.get("button")
    if isinstance(saved, str) and saved.strip():
        return saved[:BUTTON_MAX]
    head = "%d: " % option["n"]
    out = ""
    for word in str(option.get("text") or "").split():
        nxt = (out + " " + word) if out else word
        if len(head + nxt) > BUTTON_MAX:
            break
        out = nxt
    return head + out


def expiry(item):
    """When the notebook says a hand-off stops being worth posting (epoch seconds); None if it names no time."""
    try:
        when = datetime.fromisoformat(item["expires_at"].replace("Z", "+00:00"))
        return (when if when.tzinfo else when.replace(tzinfo=timezone.utc)).timestamp()
    except (KeyError, ValueError, TypeError, AttributeError):
        return None


class StepButtons(buttons.YesNoButtons):
    def __init__(self, root, command):
        # root(): the mission control folder; command(): the godspeed-step command as a list, or None.
        super().__init__(root, {CALLBACK: self.answer}, prefix=PREFIX, folder=FOLDER)
        self.command = command
        self._local = threading.local()
        self._watching = False
        self._optioned, self._optioned_retry = set(), {}

    @staticmethod
    def delay():
        # A step's message is the question itself and follows no reply.
        return 0

    def texts(self):
        # The shared library takes a message's text from here; `post` sets this step's own question
        # for the thread that calls `offer`.
        question = getattr(self._local, "question", None)
        return {lang: {**words, "question": question or GENERIC[lang]} for lang, words in WORDS.items()}

    def post(self, step_id, text):
        owner = self.owner()
        if not owner:
            return False
        self._local.question = text
        self._local.sending = None
        try:
            if not self.offer(CALLBACK, {"step": step_id}, {"ownerId": owner, "chatId": owner}, "en"):
                return False
            # offer only schedules the send; the question counts as posted once the send itself succeeded.
            return self._local.sending.result(SENT_WITHIN) is True
        except Exception:
            return False
        finally:
            self._local.question = None
            self._local.sending = None

    async def unsent(self, app, chat, words):
        # A step's question is in no reply, and a typed answer counts only once its card went out:
        # the hand-off stays, and the next look sends the card again.
        pass

    def deliver(self, app, loop, route, tokens, words):
        sending = super().deliver(app, loop, route, tokens, words)
        self._local.sending = sending
        return sending

    def post_waiting(self):
        """Posts the buttons for every question the notebook handed over; a file stays until it is posted."""
        root = self.root()
        folders = [(os.path.join(root, ".godspeed", QUEUE), "sent"),
                   (os.path.join(root, ".godspeed", REMINDERS), "reminded")] if root else []
        files = []
        for folder, verb in folders:
            if not os.path.isdir(folder):
                continue
            for name in os.listdir(folder):
                file = os.path.join(folder, name)
                try:
                    files.append((os.path.getmtime(file), file, verb))
                except OSError:
                    continue
        for _, file, verb in sorted(files):
            try:
                with open(file, encoding="utf-8") as f:
                    item = json.load(f)
                if not (isinstance(item, dict) and STEP_ID.match(str(item.get("id"))) and isinstance(item.get("text"), str)
                        and item["text"] and expiry(item) is not None):
                    os.remove(file)
                elif expiry(item) < time.time():
                    os.remove(file)
                else:
                    waiting = self.waiting(item["id"])
                    if waiting is False:
                        os.remove(file)
                    elif waiting and self.post(item["id"], item["text"]):
                        # The file goes even if the notebook cannot be told: an unanswerable step is
                        # better than its question asked twice.
                        self.sent(item["id"], verb)
                        os.remove(file)
            except Exception:
                continue

    def post_options(self, now=None):
        """Sends the newest brief's options as one message with a reply keyboard: once, only after Hermes' record of
        the brief job shows it went out well since the options were saved, and at most two hours after that. The
        next brief's keyboard replaces the last one on the phone. True when a keyboard went out."""
        root, owner = self.root(), self.owner()
        folder = os.path.join(root, ".godspeed", OPTIONS) if root else None
        if not owner or not folder or not os.path.isdir(folder):
            return False
        names = sorted(n for n in os.listdir(folder) if DAY_FILE.match(n))
        if not names:
            return False
        file = os.path.join(folder, names[-1])
        try:
            with open(file, encoding="utf-8") as f:
                brief = json.load(f)
            options = [o for o in brief["options"] if isinstance(o, dict) and isinstance(o.get("n"), int)]
            created = moment(brief.get("created_at"))
        except (OSError, ValueError, KeyError, TypeError):
            return False
        key = (names[-1], brief.get("created_at"))
        now = time.time() if now is None else now
        if brief.get("sent_at") or created is None or not options or key in self._optioned:
            return False
        if now > created + OPTIONS_WITHIN or now < self._optioned_retry.get(key, 0) or not brief_went_out(created):
            return False
        client = self.client()
        if not client:
            return False
        app, loop = client
        try:
            from telegram import KeyboardButton, ReplyKeyboardMarkup
            markup = ReplyKeyboardMarkup([[KeyboardButton(button_text(o))] for o in options],
                                         one_time_keyboard=True, resize_keyboard=True)
            hint = brief.get("hint") if isinstance(brief.get("hint"), str) and brief.get("hint").strip() else "1-%d" % len(options)
            sending = asyncio.run_coroutine_threadsafe(
                app.bot.send_message(chat_id=int(owner), text=hint, reply_markup=markup), loop)
            sending.result(SENT_WITHIN)
        except Exception:
            self._optioned_retry[key] = now + OPTIONS_RETRY
            return False
        # It went out: never twice, even if the note of it cannot be written.
        self._optioned.add(key)
        try:
            with open(file, encoding="utf-8") as f:
                latest = json.load(f)
            if latest.get("created_at") == brief.get("created_at"):
                latest["sent_at"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
                self.save(file, latest)
        except Exception:
            pass
        return True

    def run(self, *args):
        command = self.command()
        if not command:
            return None
        return subprocess.run(command[:2] + list(args) + command[2:], capture_output=True, text=True, encoding="utf-8",
                              errors="replace", stdin=subprocess.DEVNULL, timeout=25)

    def waiting(self, step_id):
        """True while the step waits for its answer, False once it does not, None when the notebook cannot say."""
        try:
            run = self.run("get", step_id)
            if run is None or run.returncode != 0:
                return None
            return json.loads(run.stdout).get("status") == "waiting"
        except Exception:
            return None

    def sent(self, step_id, verb="sent"):
        try:
            run = self.run(verb, step_id)
            failed = run is None or run.returncode != 0
        except Exception:
            failed = True
        if failed:
            logging.getLogger(__name__).warning("Step %s: its question went out, but the notebook was not told; "
                                                "a yes or no to it changes nothing.", step_id)
        return not failed

    def factory(self, native, adapter):
        super().factory(native, adapter)
        if not self._watching:
            self._watching = True
            asyncio.get_running_loop().create_task(self.watch())

    async def watch(self):
        while self.active:
            await asyncio.sleep(EVERY)
            try:
                await asyncio.to_thread(self.post_waiting)
            except Exception:
                pass
            try:
                await asyncio.to_thread(self.post_options)
            except Exception:
                pass

    def answer(self, token):
        """The command's reply to a press: what happened, or why nothing did (exit 2)."""
        run = self.run("press", token["step"], token["answer"])
        if run is None:
            raise RuntimeError("No godspeed-step command")
        if run.returncode not in (0, 2):
            raise RuntimeError("godspeed-step press failed")
        reply = json.loads(run.stdout).get("reply")
        if not isinstance(reply, str) or not reply:
            raise RuntimeError("godspeed-step press gave no reply")
        return reply

    async def failed(self, context, message, words, language):
        """The press did not go through: the question stays, with its buttons, and says so."""
        notice = WORDS[language if language in WORDS else "en"]["buttonFailed"]
        text = (getattr(message, "text", None) or GENERIC["en"]).removesuffix("\n\n" + notice)
        await self.edit(context, message, text + "\n\n" + notice, reply_markup=getattr(message, "reply_markup", None))
