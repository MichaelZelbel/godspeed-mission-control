"""The shared Yes/No buttons (notebook/assistant-files/godspeed-buttons/buttons.py), driven the way
Hermes would: stand-ins for the telegram SDK and the bot, real token files on a throwaway folder."""
import asyncio
import importlib.util
import os
import re
import sys
import tempfile
import threading
import types
import unittest
from unittest import mock

try:  # Hermes' own Python has the real SDK: then a press is read the way the gateway reads it.
    from telegram import Update as SdkUpdate
except ImportError:
    SdkUpdate = None

OWNER, BOT = 31415, 1112
HERE = os.path.dirname(os.path.abspath(__file__))


def load(name, *parts):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, *parts))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


buttons = load("buttons", "..", "assistant-files", "godspeed-buttons", "buttons.py")
# The stand-in Telegram whose press scenarios/server-telegram.mjs queues.
fake_telegram = load("fake_telegram", "..", "..", "docker", "test", "fake-telegram.py")

WORDS = {"en": {"question": "Go ahead?", "buttonYes": "Yes", "buttonNo": "No",
                "noOpenQuestion": "Nothing is open.", "buttonFailed": "That did not go through."}}


class Button:
    def __init__(self, text, callback_data=None):
        self.text, self.callback_data = text, callback_data


class Markup:
    def __init__(self, rows):
        self.inline_keyboard = rows


telegram = types.ModuleType("telegram")
telegram.InlineKeyboardButton, telegram.InlineKeyboardMarkup = Button, Markup
sys.modules["telegram"] = telegram


class Bot:
    id = BOT

    def __init__(self):
        self.sent, self.edits = [], []

    async def send_message(self, **kw):
        self.sent.append(kw)
        return types.SimpleNamespace(message_id=100 + len(self.sent))

    async def edit_message_text(self, **kw):
        self.edits.append(kw)

    async def answer_callback_query(self, *args, **kw):
        pass


def tap(buttons_, bot, data, message_id, user=OWNER, handler=None):
    message = types.SimpleNamespace(chat=types.SimpleNamespace(id=OWNER, type="private"), message_id=message_id,
                                    text=WORDS["en"]["question"], from_user=types.SimpleNamespace(id=BOT),
                                    reply_markup=None)

    async def answer():
        pass
    query = types.SimpleNamespace(from_user=types.SimpleNamespace(id=user), message=message, data=data, answer=answer)
    asyncio.run((handler or buttons_.callback)(types.SimpleNamespace(callback_query=query), types.SimpleNamespace(bot=bot)))


class SharedButtons(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        os.environ["TELEGRAM_ALLOWED_USERS"] = str(OWNER)
        os.environ["GODSPEED_CHARM_BUTTON_DELAY"] = "0"
        self.heard = []
        self.buttons = buttons.YesNoButtons(
            lambda: self.dir.name,
            {"one": lambda t: self.heard.append(("one", t["answer"], t["step"])) or "one done",
             "two": lambda t: self.heard.append(("two", t["answer"], t["step"])) or "two done"},
            texts=lambda: WORDS, prefix="gsb1:", folder="buttons")
        self.bot = Bot()

    def tearDown(self):
        self.dir.cleanup()

    def ask(self, callback_id, step):
        route = {"ownerId": str(OWNER), "chatId": str(OWNER)}
        tokens = self.buttons.issue(callback_id, {"step": step}, route, BOT, "en")
        self.assertIsNotNone(tokens)
        message_id = 100 + len(self.bot.sent) + 1
        self.bot.sent.append({})
        self.buttons.bind(tokens, message_id)
        return tokens, message_id

    def data(self, tokens, answer):
        return self.buttons.prefix + tokens[answer]

    def test_one_press_answers_once_and_a_second_press_is_refused(self):
        tokens, message = self.ask("one", "s1")
        tap(self.buttons, self.bot, self.data(tokens, "yes"), message)
        tap(self.buttons, self.bot, self.data(tokens, "yes"), message)
        tap(self.buttons, self.bot, self.data(tokens, "no"), message)
        self.assertEqual(self.heard, [("one", "yes", "s1")])
        self.assertEqual([e["text"] for e in self.bot.edits],
                         ["one done", WORDS["en"]["noOpenQuestion"], WORDS["en"]["noOpenQuestion"]])

    def test_a_stale_or_unknown_token_is_refused(self):
        tap(self.buttons, self.bot, self.buttons.prefix + "a" * 32, 101)
        self.assertEqual(self.heard, [])
        self.assertEqual([e["text"] for e in self.bot.edits], [WORDS["en"]["noOpenQuestion"]])

    def test_a_token_pressed_on_another_message_changes_nothing(self):
        tokens, message = self.ask("one", "s1")
        tap(self.buttons, self.bot, self.data(tokens, "yes"), message + 7)
        self.assertEqual((self.heard, self.bot.edits), ([], []))

    def test_the_answer_reaches_the_callback_for_its_id_only(self):
        first, first_message = self.ask("one", "s1")
        second, second_message = self.ask("two", "s2")
        tap(self.buttons, self.bot, self.data(second, "no"), second_message)
        self.assertEqual(self.heard, [("two", "no", "s2")])
        tap(self.buttons, self.bot, self.data(first, "yes"), first_message)
        self.assertEqual(self.heard, [("two", "no", "s2"), ("one", "yes", "s1")])

    def test_two_callers_keep_their_own_prefix_and_tokens(self):
        other_heard = []
        other = buttons.YesNoButtons(lambda: self.dir.name, {"one": lambda t: other_heard.append(t["answer"]) or "other"},
                                     texts=lambda: WORDS, prefix="gsx1:", folder="other-buttons")
        mine, mine_message = self.ask("one", "s1")
        route = {"ownerId": str(OWNER), "chatId": str(OWNER)}
        theirs = other.issue("one", {"step": "t1"}, route, BOT, "en")
        other.bind(theirs, 300)
        self.assertNotEqual(self.buttons.data.pattern, other.data.pattern)
        self.assertIsNone(self.buttons.data.match(other.prefix + theirs["yes"]))
        handlers = []

        class Native:
            def add_handler(self, handler):
                handlers.append(handler)

        class Handler:
            def __init__(self, callback, pattern):
                self.callback, self.pattern = callback, pattern
        ext = types.ModuleType("telegram.ext")
        ext.CallbackQueryHandler = Handler
        sys.modules["telegram.ext"] = ext
        self.addCleanup(sys.modules.pop, "telegram.ext", None)

        async def register():
            self.buttons.factory(Native(), None)
            other.factory(Native(), None)
        asyncio.run(register())
        data = other.prefix + theirs["yes"]
        selected = next(h for h in handlers if re.match(h.pattern, data))
        self.assertEqual(selected.callback.__self__, other)
        tap(other, self.bot, data, 300, handler=selected.callback)
        self.assertEqual((self.heard, other_heard), ([], ["yes"]))
        tap(self.buttons, self.bot, self.data(mine, "no"), mine_message)
        self.assertEqual(self.heard, [("one", "no", "s1")])

    def test_a_token_for_an_id_nobody_registered_runs_nothing(self):
        tokens, message = self.ask("one", "s1")
        del self.buttons.callbacks["one"]
        tap(self.buttons, self.bot, self.data(tokens, "yes"), message)
        self.assertEqual(self.heard, [])

    def test_nobody_but_the_owner_can_press(self):
        tokens, message = self.ask("one", "s1")
        tap(self.buttons, self.bot, self.data(tokens, "yes"), message, user=OWNER + 1)
        self.assertEqual((self.heard, self.bot.edits), ([], []))
        tap(self.buttons, self.bot, self.data(tokens, "yes"), message)
        self.assertEqual(self.heard, [("one", "yes", "s1")])

    def test_a_callback_that_fails_gives_the_press_back(self):
        tokens, message = self.ask("one", "s1")
        calls = []

        def broken(token):
            calls.append(token["answer"])
            if len(calls) == 1:
                raise RuntimeError("nothing happened")
            return "worked"
        self.buttons.callbacks["one"] = broken
        tap(self.buttons, self.bot, self.data(tokens, "yes"), message)
        tap(self.buttons, self.bot, self.data(tokens, "yes"), message)
        self.assertEqual(calls, ["yes", "yes"])
        self.assertIn(WORDS["en"]["buttonFailed"], self.bot.edits[0]["text"])
        self.assertEqual(self.bot.edits[1]["text"], "worked")

    def stops(self, press):
        """The gates `press` logged it stopped at."""
        with self.assertLogs("godspeed-buttons", "DEBUG") as logged:
            buttons.log.debug("pressed")
            press()
        return [line.split(" stopped at ", 1)[1] for line in logged.output if " stopped at " in line]

    def test_each_stop_after_the_gates_names_itself(self):
        def unreadable():
            tokens, message = self.ask("one", "s1")
            with open(os.path.join(self.buttons.folder(), tokens["yes"] + ".json"), "w") as f:
                f.write("{")
            tap(self.buttons, self.bot, self.data(tokens, "yes"), message)

        def unwritable_claim():
            tokens, message = self.ask("one", "s1")

            def claim(token):
                raise OSError("read-only")
            self.buttons.claim = claim
            tap(self.buttons, self.bot, self.data(tokens, "yes"), message)
            del self.buttons.claim

        answered, answered_message = self.ask("one", "s1")
        tap(self.buttons, self.bot, self.data(answered, "yes"), answered_message)

        def failing_callback():
            tokens, message = self.ask("two", "s2")

            def broken(token):
                raise RuntimeError("nothing happened")
            self.buttons.callbacks["two"] = broken
            tap(self.buttons, self.bot, self.data(tokens, "yes"), message)

        def closed():
            tokens, message = self.ask("one", "s1")
            self.buttons.close()
            tap(self.buttons, self.bot, self.data(tokens, "yes"), message)
        cases = [
            ("a press without its message", lambda: asyncio.run(self.buttons.callback(
                types.SimpleNamespace(callback_query=None), types.SimpleNamespace(bot=self.bot)))),
            ("token (none kept here)", lambda: tap(self.buttons, self.bot, self.buttons.prefix + "a" * 32, 101)),
            ("token (unreadable)", unreadable),
            ("claim (could not be written)", unwritable_claim),
            ("claim (answered already)",
             lambda: tap(self.buttons, self.bot, self.data(answered, "no"), answered_message)),
            ("callback two (failed)", failing_callback),
            ("closed", closed),
        ]
        for gate, press in cases:
            with self.subTest(gate=gate):
                self.assertEqual(self.stops(press), [gate])
        self.assertEqual(self.heard, [("one", "yes", "s1")])


def driver_press(data, text):
    """The update the scenarios' stand-in Telegram queues when server-telegram.mjs presses `data`."""
    fake = fake_telegram.Fake("1:a", {"users": {str(OWNER): {"first_name": "Scenario owner"}}})
    fake.handle("sendMessage", {"chat_id": OWNER, "text": text,
                                "reply_markup": {"inline_keyboard": [[{"text": "Yes", "callback_data": data}]]}})
    fake.later({"from": OWNER, "press": data})
    return fake.updates[-1], fake.sent[-1]["message_id"], fake_telegram.BOT["id"]


def telegram_press(data, text):
    """The update Telegram itself sends for a press in the owner's private chat (Bot API, CallbackQuery)."""
    message_id = 120
    return {"update_id": 900, "callback_query": {
        "id": "4382bfdwdsb323b2d9", "chat_instance": "-7843297923742", "data": data,
        "from": {"id": OWNER, "is_bot": False, "first_name": "Ann", "language_code": "en"},
        "message": {"message_id": message_id, "date": 1794400000, "text": text,
                    "from": {"id": BOT, "is_bot": True, "first_name": "Godspeed", "username": "godspeed_bot"},
                    "chat": {"id": OWNER, "type": "private", "first_name": "Ann"},
                    "reply_markup": {"inline_keyboard": [[{"text": "Yes", "callback_data": data}]]}}}}, message_id, BOT


def as_objects(value):
    """A Bot API dict read with python-telegram-bot's attribute names, for a Python without the SDK."""
    if isinstance(value, dict):
        return types.SimpleNamespace(**{("from_user" if key == "from" else key): as_objects(item)
                                        for key, item in value.items()})
    return value


class PressShapes(unittest.TestCase):
    """The press the scenarios send and the press Telegram sends, through every gate of callback()."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        os.environ["TELEGRAM_ALLOWED_USERS"] = str(OWNER)
        self.heard = []
        self.buttons = buttons.YesNoButtons(lambda: self.dir.name,
                                            {"step": lambda t: self.heard.append(t["answer"]) or "Approved."},
                                            texts=lambda: WORDS, prefix="gss1:", folder="step-buttons")

    def press(self, shape, change=lambda update: None):
        """Makes a step's tokens, presses Yes in `shape` after `change`, and gives the gate it stopped at."""
        route = {"ownerId": str(OWNER), "chatId": str(OWNER)}
        update, message_id, bot_id = shape("gss1:" + "0" * 32, WORDS["en"]["question"])
        tokens = self.buttons.issue("step", {"step": "gym"}, route, bot_id, "en")
        self.buttons.bind(tokens, message_id)
        update["callback_query"]["data"] = self.buttons.prefix + tokens["yes"]
        change(update)
        bot = Bot()
        bot.id = bot_id
        parsed = SdkUpdate.de_json(update, bot) if SdkUpdate else as_objects(update)
        with self.assertLogs("godspeed-buttons", "DEBUG") as logged:
            buttons.log.debug("pressed")
            asyncio.run(self.buttons.callback(parsed, types.SimpleNamespace(bot=bot)))
        return [line.split(" stopped at ", 1)[1] for line in logged.output if " stopped at " in line]

    def test_both_shapes_carry_what_the_sdk_needs_to_read_a_press(self):
        for shape in (driver_press, telegram_press):
            with self.subTest(shape=shape.__name__):
                query = shape("gss1:" + "0" * 32, "Q?")[0]["callback_query"]
                self.assertTrue({"id", "from", "chat_instance", "data", "message"} <= set(query))
                self.assertTrue({"message_id", "date", "chat"} <= set(query["message"]))
                self.assertEqual(query["message"]["chat"]["type"], "private")

    def test_the_owners_press_answers_its_step_in_both_shapes(self):
        for shape in (driver_press, telegram_press):
            with self.subTest(shape=shape.__name__):
                self.heard.clear()
                self.assertEqual(self.press(shape), [])
                self.assertEqual(self.heard, ["yes"])

    def test_each_gate_stops_a_press_and_names_itself(self):
        def message(update):
            return update["callback_query"]["message"]

        def allowed_users(update):
            os.environ["TELEGRAM_ALLOWED_USERS"] = "%d,%d" % (OWNER, OWNER + 1)
        gates = {
            "allowed users": allowed_users,
            "owner": lambda u: u["callback_query"]["from"].update(id=OWNER + 1),
            "private chat": lambda u: message(u)["chat"].update(type="group", title="Family"),
            "forward_origin": lambda u: message(u).update(forward_origin={
                "type": "user", "date": 1794400000, "sender_user": {"id": 7, "is_bot": False, "first_name": "Bo"}}),
            "bot message": lambda u: message(u)["from"].update(id=7, is_bot=False),
            "prefix": lambda u: u["callback_query"].update(data="gsx1:" + "0" * 32),
            "token binding (messageId)": lambda u: message(u).update(message_id=message(u)["message_id"] + 1),
        }
        for shape in (driver_press, telegram_press):
            for gate, change in gates.items():
                with self.subTest(shape=shape.__name__, gate=gate):
                    os.environ["TELEGRAM_ALLOWED_USERS"] = str(OWNER)
                    stopped = self.press(shape, change)
                    self.assertEqual(len(stopped), 1, stopped)
                    self.assertTrue(stopped[0].startswith(gate), stopped)
                    self.assertEqual(self.heard, [])

    def test_the_handler_says_which_handler_group_it_joined(self):
        class Native:
            def add_handler(self, handler):
                pass
        ext = types.ModuleType("telegram.ext")
        ext.CallbackQueryHandler = lambda callback, pattern: None
        sys.modules["telegram.ext"] = ext
        self.addCleanup(sys.modules.pop, "telegram.ext", None)

        async def register():
            self.buttons.factory(Native(), None)
        with self.assertLogs("godspeed-buttons", "INFO") as logged:
            asyncio.run(register())
        self.assertIn("(gss1:): press handler registered in handler group 0", logged.output[0])


class App:
    """python-telegram-bot's Application as far as the buttons use it. PTB sets `running` in start()
    and clears it in stop(); Hermes starts an app only once its connection worked."""

    def __init__(self):
        self.bot, self.handlers, self.running = Bot(), [], False

    def add_handler(self, handler):
        self.handlers.append(handler)


class Handler:
    def __init__(self, callback, pattern):
        self.callback, self.pattern = callback, pattern


class Adapter:
    """Hermes' Telegram adapter: one object per bot, handed to the factory with each app it builds."""


class Reconnect(unittest.TestCase):
    """A gateway that starts before Telegram can be reached: Hermes builds a new app for every
    connection attempt, hands each one to the plugins, and starts only the one that connected."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        os.environ["TELEGRAM_ALLOWED_USERS"] = str(OWNER)
        os.environ["GODSPEED_CHARM_BUTTON_DELAY"] = "0"
        self.heard = []
        self.buttons = buttons.YesNoButtons(lambda: self.dir.name,
                                            {"one": lambda t: self.heard.append(t["answer"]) or "one done"},
                                            texts=lambda: WORDS, prefix="gsr1:", folder="reconnect-buttons")
        ext = types.ModuleType("telegram.ext")
        ext.CallbackQueryHandler = Handler
        sys.modules["telegram.ext"] = ext
        self.addCleanup(sys.modules.pop, "telegram.ext", None)
        self.loop = asyncio.new_event_loop()
        threading.Thread(target=self.loop.run_forever, daemon=True).start()
        self.addCleanup(self.loop.call_soon_threadsafe, self.loop.stop)

    def hand(self, adapter, connected=True):
        """The gateway hands a new app to the plugins on its own loop, then starts it if it connected."""
        app = App()

        async def wire():
            self.buttons.factory(app, adapter)
        asyncio.run_coroutine_threadsafe(wire(), self.loop).result(5)
        app.running = connected
        return app

    def offer(self):
        """Offers a question; gives the app that sent it, the Yes button's data and its message id."""
        sending = []
        deliver = self.buttons.deliver
        with mock.patch.object(self.buttons, "deliver", lambda *a: sending.append(deliver(*a)) or sending[-1]):
            self.assertTrue(self.buttons.offer("one", {}, {"ownerId": str(OWNER), "chatId": str(OWNER)}, "en"))
        self.assertTrue(sending[0].result(5))
        app = self.buttons.client()[0]
        yes = app.bot.sent[-1]["reply_markup"].inline_keyboard[0][0].callback_data
        return app, yes, 100 + len(app.bot.sent)

    def press(self, app, data, message_id):
        """A press as the gateway runs it: through the handler the factory added to `app`."""
        handler = next(h for h in app.handlers if re.match(h.pattern, data))
        tap(self.buttons, app.bot, data, message_id, handler=handler.callback)

    def test_after_two_failed_attempts_the_working_app_sends_and_answers(self):
        adapter = Adapter()
        failed = [self.hand(adapter, connected=False), self.hand(adapter, connected=False)]
        working = self.hand(adapter)
        client = self.buttons.client()
        self.assertIsNotNone(client, "no app answered after two failed attempts and a working one")
        self.assertIs(client[0], working)
        app, yes, message_id = self.offer()
        self.assertIs(app, working)
        self.press(working, yes, message_id)
        self.assertEqual(self.heard, ["yes"])
        self.assertEqual(working.bot.edits[-1]["text"], "one done")
        self.assertEqual([a.bot.sent for a in failed], [[], []])

    def test_a_button_sent_before_a_reconnect_is_answered_after_it(self):
        # Hermes' reconnect watcher builds a new adapter once a connection is lost or never came up.
        lost = Adapter()
        first = self.hand(lost)
        _, yes, message_id = self.offer()
        first.running = False  # disconnect() stops the app
        retry = Adapter()
        self.hand(retry, connected=False)
        second = self.hand(retry)
        self.assertIs(self.buttons.client()[0], second)
        self.press(second, yes, message_id)
        self.assertEqual(self.heard, ["yes"])
        app, _, _ = self.offer()
        self.assertIs(app, second)

    def test_two_bots_running_at_once_get_no_guess(self):
        adapters = [Adapter(), Adapter()]
        for adapter in adapters:
            self.hand(adapter)
        with self.assertLogs("godspeed-buttons", "WARNING") as logged:
            self.assertIsNone(self.buttons.client())
            self.assertFalse(self.buttons.offer("one", {}, {"ownerId": str(OWNER), "chatId": str(OWNER)}, "en"))
        self.assertEqual(len(logged.output), 1, logged.output)
        self.assertIn("2 Telegram apps are running", logged.output[0])

    def test_why_no_button_can_go_is_logged_once_per_change_or_minute(self):
        now = [1000.0]
        clock = types.SimpleNamespace(monotonic=lambda: now[0], time=buttons.time.time)

        def reasons(*steps):
            with mock.patch.object(buttons, "time", clock), self.assertLogs("godspeed-buttons", "DEBUG") as logged:
                buttons.log.debug("asked")
                for step in steps:
                    step()
                    self.buttons.client()
            return [line.split("no button can be sent: ", 1)[1] for line in logged.output if "no button can be sent: " in line]

        def wait(seconds):
            return lambda: now.__setitem__(0, now[0] + seconds)
        nothing = lambda: None
        self.assertEqual(reasons(nothing, nothing, wait(30), wait(31)),
                         ["no Telegram app was handed over yet", "no Telegram app was handed over yet"])
        adapter = Adapter()
        self.assertEqual(reasons(lambda: self.hand(adapter, connected=False), nothing),
                         ["no Telegram app is running (1 handed over)"])
        self.assertEqual(reasons(lambda: self.hand(adapter)), [])
        self.loop.call_soon_threadsafe(self.loop.stop)
        for _ in range(100):
            if not self.loop.is_running():
                break
            threading.Event().wait(0.02)
        self.assertEqual(reasons(nothing, nothing), ["the Telegram loop is not running"])


class StickerPlugin(types.ModuleType):
    """A stand-in for the hermes-telegram-stickers plugin as Hermes loads it: found by its NAME and a callable strip_tags."""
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


class StickerBeforeTheQuestion(unittest.TestCase):
    """Telegram: the current set's "copy" sticker, silently, before a yes/no question; one per ten minutes per chat."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        os.environ["TELEGRAM_ALLOWED_USERS"] = str(OWNER)
        buttons._stickered.clear()
        buttons._sticker_noted.clear()
        self.order = []
        self.buttons = buttons.YesNoButtons(lambda: self.dir.name, {"one": lambda t: "done"}, texts=lambda: WORDS,
                                            prefix="gsq1:", folder="question-buttons")
        self.bot = Bot()
        send = self.bot.send_message

        async def send_message(**kw):
            self.order.append("question")
            return await send(**kw)
        self.bot.send_message = send_message
        self.app = types.SimpleNamespace(bot=self.bot, running=True)
        self.route = {"ownerId": str(OWNER), "chatId": str(OWNER), "sessionId": "s-1", "threadId": ""}
        self.words = WORDS["en"]

    def install(self, outcome="sent"):
        module = StickerPlugin(self.order, outcome)
        sys.modules["stickers_stand_in"] = module
        self.addCleanup(sys.modules.pop, "stickers_stand_in", None)
        return module

    def ask(self):
        tokens = self.buttons.issue("one", {}, self.route, BOT, "en")
        self.assertIsNotNone(tokens)
        self.assertTrue(asyncio.run(self.buttons.send(self.app, self.route, tokens, self.words, 0)))

    def test_the_copy_sticker_goes_silently_before_the_question(self):
        stickers = self.install()
        self.ask()
        self.assertEqual(self.order, ["sticker", "question"])
        self.assertEqual(stickers.calls, [("copy", {"platform": "telegram", "session_id": "s-1", "chat_id": str(OWNER),
                                                    "thread_id": None, "silent": True})])
        self.assertEqual(self.bot.sent[0]["text"], WORDS["en"]["question"])
        self.assertEqual(self.bot.sent[0]["chat_id"], OWNER)

    def test_a_second_question_within_ten_minutes_brings_no_second_sticker(self):
        stickers = self.install()
        now = [1000.0]
        clock = types.SimpleNamespace(monotonic=lambda: now[0], time=buttons.time.time, sleep=buttons.time.sleep)
        with mock.patch.object(buttons, "time", clock):
            self.ask()
            now[0] += 599
            self.ask()
            self.assertEqual(self.order, ["sticker", "question", "question"])
            now[0] += 2
            self.ask()
        self.assertEqual(self.order, ["sticker", "question", "question", "sticker", "question"])
        self.assertEqual(len(stickers.calls), 2)

    def test_another_chat_has_its_own_ten_minutes(self):
        stickers = self.install()
        self.ask()
        self.route = dict(self.route, chatId=str(OWNER + 1))
        self.ask()
        self.assertEqual([c[1]["chat_id"] for c in stickers.calls], [str(OWNER), str(OWNER + 1)])

    def test_no_sticker_module_means_the_question_alone(self):
        self.ask()
        self.assertEqual(self.order, ["question"])

    def test_a_module_that_is_not_the_sticker_plugin_is_not_used(self):
        impostor = types.ModuleType("impostor")
        impostor.NAME, impostor.send_tag = "hermes-telegram-stickers", lambda *a, **k: self.order.append("sticker")
        sys.modules["impostor"] = impostor  # no strip_tags
        self.addCleanup(sys.modules.pop, "impostor", None)
        self.ask()
        self.assertEqual(self.order, ["question"])

    def test_stickers_off_in_the_plugin_means_the_question_alone_and_no_wait(self):
        stickers = self.install("off: platforms setting")
        self.ask()
        self.ask()
        self.assertEqual(self.order, ["sticker", "question", "sticker", "question"],
                         "an off plugin is asked each time (the owner may switch it on) and costs nothing")
        self.assertEqual(len(stickers.calls), 2)
        self.assertEqual(buttons._stickered, {})

    def test_a_failed_sticker_never_changes_the_question_and_is_logged_once(self):
        for outcome in (RuntimeError("boom"), "failed: boom", "refused: Forbidden", "no-token", "unknown-chat"):
            with self.subTest(outcome=repr(outcome)):
                buttons._stickered.clear()
                buttons._sticker_noted.clear()
                self.order.clear()
                self.bot.sent.clear()
                self.install(outcome)
                with self.assertLogs("godspeed-buttons", "WARNING") as logged:
                    self.ask()
                    buttons._stickered.clear()
                    self.ask()
                self.assertEqual(self.order, ["sticker", "question", "sticker", "question"])
                self.assertEqual([m["text"] for m in self.bot.sent], [WORDS["en"]["question"]] * 2)
                self.assertTrue(all("reply_markup" in m for m in self.bot.sent))
                self.assertEqual(len(logged.output), 1, logged.output)

    def test_after_a_failure_the_next_question_waits_a_minute_before_asking_again(self):
        stickers = self.install("failed: boom")
        now = [1000.0]
        clock = types.SimpleNamespace(monotonic=lambda: now[0], time=buttons.time.time, sleep=buttons.time.sleep)
        with mock.patch.object(buttons, "time", clock), self.assertLogs("godspeed-buttons", "WARNING"):
            self.ask()
            now[0] += 30
            self.ask()
            self.assertEqual(len(stickers.calls), 1)
            now[0] += 31
            self.ask()
        self.assertEqual(len(stickers.calls), 2)


if __name__ == "__main__":
    unittest.main()
