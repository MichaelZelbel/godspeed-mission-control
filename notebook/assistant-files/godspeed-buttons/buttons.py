"""Godspeed's shared Yes/No buttons on Hermes' own Telegram client. No polling, no second bot.

One owner (TELEGRAM_ALLOWED_USERS holds exactly one id), a private chat, the bot's own message, and
an opaque token behind each button, kept under the workspace in .godspeed/<folder>/<token>.json.
A token binds the callback it belongs to (`id`), the fields its caller gave (the conversation, when
the question was asked, the language ...), when it was made and the answer its button gives. A tap
runs the callback registered for the token's id, and for that id only; the message then says what
the callback returned, and the buttons go. Both buttons of one message share one claim, so a message
is answered at most once. A tap by anyone but the owner, on a message that is not the bot's own, or
on an answered message changes nothing. Every press that stops short of its callback writes one
line naming the gate it stopped at to the `godspeed-buttons` log, and so to the gateway's log.

A caller builds `YesNoButtons(root, callbacks, texts, prefix=..., folder=...)`, hands `factory` to
`register_telegram_handler`, and calls `offer(id, fields, route, language)` once its message is
known to go out. Every caller names its own `prefix` (ending in ":", unique among callers, as
Hermes gives a press to the first handler that matches) and its own `folder`; there is no default. `texts()` gives {language: {question, buttonYes, buttonNo, noOpenQuestion,
buttonFailed}}; `callbacks` maps an id to `fn(token) -> reply text`, token["answer"] being yes or no.
Questions go out through the one Telegram app the gateway runs now, also after it had to retry its
connection; with two bots running at once nothing is sent, and the log says why.
"""
import asyncio
import json
import logging
import os
import re
import secrets
import sys
import threading
import time

HEX = re.compile(r"^[a-f0-9]{32}$")
RETENTION = 30 * 86400  # seconds; habit-button tokens are kept as long
MAX_TOKENS = 4096
log = logging.getLogger("godspeed-buttons")

# THE "COPY" STICKER (2.0.0-beta.45.3). A question that waits for the owner's yes or no is preceded, in
# Telegram, by the current set's "copy" sticker, sent silently so the phone buzzes once, for the
# question. The hermes-telegram-stickers plugin does the sending (its public send_tag); it is found
# in the modules Hermes loaded, as godspeed-charm finds it. At most one sticker per chat in ten minutes,
# so a run of questions brings one. A sticker that cannot go (the plugin absent or off, Telegram not
# reachable) is logged once and the question goes out as it always did.
STICKERS = "hermes-telegram-stickers"
STICKER_TAG = "copy"
STICKER_EVERY = 600    # seconds between two stickers to one chat
STICKER_RETRY = 60     # seconds before a sticker that failed is tried again for that chat
_stickered = {}        # chat -> the time (monotonic) before which no sticker goes there
_sticker_noted = set()  # the kinds of failure already logged
_sticker_lock = threading.Lock()


def sticker_plugin():
    """The sticker plugin's own module, when Hermes loaded it in this process; None when it did not."""
    for module in list(sys.modules.values()):
        try:
            if (getattr(module, "NAME", None) == STICKERS and callable(getattr(module, "strip_tags", None))
                    and callable(getattr(module, "send_tag", None))):
                return module
        except Exception:
            continue  # a module whose attributes cannot be read is not the sticker plugin
    return None


def send_sticker(route):
    """The "copy" sticker for a question going to `route`'s chat, unless one went there lately. Never
    raises and never says anything to the owner. It may take as long as the plugin's own budget."""
    plugin = sticker_plugin()
    chat = str(route.get("chatId") or "")
    if not plugin or not chat:
        return
    now = time.monotonic()
    with _sticker_lock:
        if now < _stickered.get(chat, 0):
            return
        _stickered[chat] = now + STICKER_EVERY  # held while it is sent, so two questions at once bring one
    try:
        outcome = plugin.send_tag(STICKER_TAG, platform="telegram", session_id=str(route.get("sessionId") or ""),
                                  chat_id=chat, thread_id=route.get("threadId") or None, silent=True)
    except Exception as error:
        outcome = "raised: %s" % error
    outcome = str(outcome)
    if outcome == "sent":
        return
    with _sticker_lock:
        if outcome.startswith("off") or outcome == "unknown-tag":
            _stickered.pop(chat, None)  # the owner chose none: nothing to wait for
        else:
            _stickered[chat] = time.monotonic() + STICKER_RETRY
            kind = outcome.split(":", 1)[0]
            if kind not in _sticker_noted:
                _sticker_noted.add(kind)
                log.warning("godspeed-buttons: the %s sticker was not sent (%s)", STICKER_TAG, outcome[:160])


class YesNoButtons:
    def __init__(self, root, callbacks, texts=None, *, prefix, folder, default_id=None):
        # root(): the mission control folder. default_id: the callback of a token kept without an id.
        self.root, self.callbacks = root, callbacks
        if texts:  # a subclass may define texts() itself
            self.texts = texts
        self.prefix, self.folder_name, self.default_id = prefix, folder, default_id
        self.data = re.compile("^" + re.escape(prefix) + "([a-f0-9]{32})$")
        self.clients = {}
        self.silent = None  # (why no button can be sent, when that was last logged)
        self.active = True

    # ---- who may tap, and where the question goes -------------------------------------------
    @staticmethod
    def owner():
        # An open gateway or several allowed users cannot establish one owner.
        raw = os.environ.get("TELEGRAM_ALLOWED_USERS", "").strip()
        return raw if re.fullmatch(r"[1-9][0-9]*", raw) else None

    def route(self, session_id):
        """The owner's private chat this session answers, from Hermes' own record of the turn."""
        try:
            from gateway.session_context import get_session_env
            route = {key: str(get_session_env("HERMES_SESSION_" + field, "") or "")
                     for key, field in (("platform", "PLATFORM"), ("chatId", "CHAT_ID"),
                                        ("chatType", "CHAT_TYPE"), ("userId", "USER_ID"),
                                        ("sessionId", "ID"), ("replyTo", "MESSAGE_ID"),
                                        ("threadId", "THREAD_ID"))}
            owner = self.owner()
            if not owner or route["platform"] != "telegram" or route["chatType"] not in ("dm", "private"):
                return None
            if route["chatId"] != owner or route["userId"] != owner or route["sessionId"] != session_id:
                return None
            route["ownerId"] = owner
            route["chatType"] = "private"  # Hermes calls Telegram's private chat "dm".
            return route
        except (ImportError, AttributeError):
            return None

    def factory(self, native, adapter):
        from telegram.ext import CallbackQueryHandler
        loop = asyncio.get_running_loop()
        # Hermes builds a new app for every connection attempt and hands each one here with the same
        # adapter (one adapter per bot), so a retry replaces the attempt it retries.
        self.clients[id(adapter) if adapter is not None else id(native)] = (native, loop)
        # Scoped to this caller's own buttons, so Hermes' and the other plugins' buttons keep working.
        native.add_handler(CallbackQueryHandler(self.callback, pattern="^" + re.escape(self.prefix)))
        log.info("godspeed-buttons (%s): press handler registered in handler group 0 (the default)", self.prefix)

    def client(self):
        """The one Telegram app the gateway uses now, and its loop; None, with one line in the log
        saying why, when there is no such app. Only a running app counts: Hermes starts an app once
        its connection worked and stops it when it disconnects, so a failed attempt and an app a
        reconnect replaced (the gateway then builds a new adapter) never count."""
        handed = list(self.clients.values())
        # python-telegram-bot's Application always says whether it runs; a stand-in that does not say counts.
        live = [(app, loop) for app, loop in handed if not loop.is_closed() and getattr(app, "running", True)]
        if not handed:
            reason = "no Telegram app was handed over yet"
        elif not live:
            reason = "no Telegram app is running (%d handed over)" % len(handed)
        elif len(live) > 1:
            reason = "%d Telegram apps are running at once, and the buttons never guess which bot" % len(live)
        elif not live[0][1].is_running():
            reason = "the Telegram loop is not running"
        else:
            self.silent = None
            return live[0]
        self.unsendable(reason)
        return None

    def unsendable(self, reason):
        """One line per change of reason, and while the reason stays, at most one a minute."""
        now = time.monotonic()
        if self.silent and self.silent[0] == reason and now - self.silent[1] < 60:
            return
        self.silent = (reason, now)
        log.warning("godspeed-buttons (%s): no button can be sent: %s", self.prefix, reason)

    # ---- the tokens --------------------------------------------------------------------------
    def folder(self):
        root = self.root()
        if not root:
            raise RuntimeError("No mission control folder for the button tokens")
        folder = os.path.join(root, ".godspeed", self.folder_name)
        os.makedirs(folder, mode=0o700, exist_ok=True)
        return folder

    @staticmethod
    def save(file, value):
        temporary = file + ".tmp-" + secrets.token_hex(4)
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            json.dump(value, out)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, file)

    @staticmethod
    def gc(folder, now):
        count = 0
        for name in os.listdir(folder):
            file = os.path.join(folder, name)
            try:
                if now - os.path.getmtime(file) > RETENTION:
                    os.remove(file)
                elif name.endswith(".json"):
                    count += 1
            except OSError:
                continue
        if count >= MAX_TOKENS:
            raise RuntimeError("Too many buttons waiting")

    def issue(self, callback_id, fields, route, bot_id, language):
        """Two tokens, Yes and No, sharing one claim. None when they cannot be kept."""
        try:
            folder, now = self.folder(), time.time()
            self.gc(folder, now)
            group = secrets.token_hex(16)
            tokens = {"group": group, "yes": secrets.token_hex(16), "no": secrets.token_hex(16)}
            for answer in ("yes", "no"):
                self.save(os.path.join(folder, tokens[answer] + ".json"), {
                    **fields, "version": 1, "key": tokens[answer], "group": group, "answer": answer,
                    "id": callback_id, "created": int(now * 1000), "language": language,
                    "ownerId": route["ownerId"], "chatId": route["chatId"], "botId": str(bot_id),
                    "messageId": None,
                })
            return tokens
        except Exception:
            return None

    def load(self, key):
        """("ok", token), ("missing", None) when no such token was ever kept here (or it is past
        its 30 days), or ("error", None) when it is there but cannot be read or trusted: then the
        question may well be open, and the tap must not say that nothing is."""
        try:
            with open(os.path.join(self.folder(), key + ".json"), encoding="utf-8") as f:
                token = json.load(f)
        except FileNotFoundError:
            return "missing", None
        except Exception:
            return "error", None
        if isinstance(token, dict):
            token.setdefault("id", self.default_id)
        ok = (isinstance(token, dict) and token.get("version") == 1 and token.get("key") == key
              and HEX.match(str(token.get("group") or "")) and token.get("answer") in ("yes", "no")
              and token.get("id") in self.callbacks and isinstance(token.get("language"), str))
        return ("ok", token) if ok else ("error", None)

    def bind(self, tokens, message_id):
        folder = self.folder()
        for answer in ("yes", "no"):
            file = os.path.join(folder, tokens[answer] + ".json")
            with open(file, encoding="utf-8") as f:
                token = json.load(f)
            token["messageId"] = str(message_id)
            self.save(file, token)

    def discard(self, tokens):
        folder = self.folder()
        for answer in ("yes", "no"):
            try:
                os.remove(os.path.join(folder, tokens[answer] + ".json"))
            except OSError:
                pass

    def claim(self, token):
        """True for the first tap on either button of a message, False for every later one."""
        file = os.path.join(self.folder(), token["group"] + ".used")
        try:
            fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            return False
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            json.dump({"key": token["key"], "answer": token["answer"], "at": int(time.time() * 1000)}, out)
            out.flush()
            os.fsync(out.fileno())
        return True

    def release(self, token):
        try:
            os.remove(os.path.join(self.folder(), token["group"] + ".used"))
        except OSError:
            pass

    # ---- sending -----------------------------------------------------------------------------
    @staticmethod
    def delay():
        # The question belongs after the reply. Hermes sends the reply once the transform is done,
        # so the question waits a moment; the variable exists for the tests (and keeps its
        # name from the first caller, Charm).
        try:
            return max(0.0, float(os.environ.get("GODSPEED_CHARM_BUTTON_DELAY") or 2))
        except ValueError:
            return 2.0

    def markup(self, tokens, words):
        from telegram import InlineKeyboardButton, InlineKeyboardMarkup
        return InlineKeyboardMarkup([[InlineKeyboardButton(words["buttonYes"], callback_data=self.prefix + tokens["yes"]),
                                      InlineKeyboardButton(words["buttonNo"], callback_data=self.prefix + tokens["no"])]])

    def offer(self, callback_id, fields, route, language):
        """Last of all, once the message the question belongs to is known to go out: the two tokens
        and the question's message, scheduled on the bot's own loop. False when it cannot be arranged."""
        client, words = self.client(), self.texts()
        if not client or not words or language not in words or callback_id not in self.callbacks:
            return False
        app, loop = client
        try:
            bot_id = app.bot.id
        except Exception:
            return False
        tokens = self.issue(callback_id, fields, route, bot_id, language)
        if not tokens:
            return False
        if self.deliver(app, loop, route, tokens, words[language]) is None:
            self.discard(tokens)
            return False
        return True

    def deliver(self, app, loop, route, tokens, words):
        """Schedules the question's message on the bot's own loop; never waits for it."""
        try:
            return asyncio.run_coroutine_threadsafe(self.send(app, route, tokens, words, self.delay()), loop)
        except Exception:
            return None

    async def send(self, app, route, tokens, words, delay):
        chat = None
        try:
            chat = int(route["chatId"])
            if delay:
                await asyncio.sleep(delay)
            try:
                await asyncio.to_thread(send_sticker, route)
            except Exception:
                pass
            kwargs = {"chat_id": chat, "text": words["question"], "reply_markup": self.markup(tokens, words)}
            if route.get("replyTo"):
                kwargs["reply_to_message_id"] = int(route["replyTo"])
            if route.get("threadId"):
                kwargs["message_thread_id"] = int(route["threadId"])
            message = await app.bot.send_message(**kwargs)
        except (Exception, asyncio.CancelledError) as error:
            try:
                self.discard(tokens)
            except Exception:
                pass
            if chat is not None:
                await self.unsent(app, chat, words)
            if isinstance(error, asyncio.CancelledError):
                raise
            return False
        try:
            await asyncio.to_thread(self.bind, tokens, message.message_id)
        except Exception:
            # A button that is not bound to its message would fail every tap: take it away.
            try:
                await app.bot.edit_message_reply_markup(chat_id=chat, message_id=message.message_id, reply_markup=None)
            except Exception:
                pass
        return True

    async def unsent(self, app, chat, words):
        """The message with buttons did not go out (the keyboard, the route, Telegram, a shutdown during
        the wait). The question was taken out of the reply, so it must still arrive: plain words are
        enough, since a typed yes or no answers it everywhere."""
        try:
            await app.bot.send_message(chat_id=chat, text=words["question"])
        except Exception:
            pass

    # ---- a tap ---------------------------------------------------------------------------------
    async def edit(self, context, message, text, reply_markup=None):
        try:
            await context.bot.edit_message_text(chat_id=message.chat.id, message_id=message.message_id,
                                                text=str(text)[:4096], reply_markup=reply_markup)
        except Exception:
            pass

    async def failed(self, context, message, words, language):
        """The tap did not go through: the question stays, with its buttons, and says so."""
        if words:
            await self.edit(context, message, words[language]["question"] + "\n\n" + words[language]["buttonFailed"],
                            reply_markup=getattr(message, "reply_markup", None))

    def refused(self, query, message, owner, bot_id):
        """The gate a press fails, or None. Anyone but the owner, in any chat but theirs, on any message
        but this bot's, gets nothing at all."""
        if not owner:
            return "allowed users (TELEGRAM_ALLOWED_USERS is not exactly one id)"
        if str(query.from_user.id) != owner:
            return "owner"
        if str(message.chat.id) != owner or message.chat.type != "private":
            return "private chat"
        if getattr(message, "forward_origin", None):
            return "forward_origin"
        if str(getattr(message.from_user, "id", "")) != str(bot_id):
            return "bot message (from_user.id == bot.id)"
        if not self.data.match(str(query.data or "")):
            return "prefix " + self.prefix
        return None

    def stopped(self, gate):
        log.warning("godspeed-buttons (%s): a press stopped at %s", self.prefix, gate)

    async def callback(self, update, context):
        query = update.callback_query
        message = query.message if query else None
        if not query or not message:
            return self.stopped("a press without its message")
        if not self.active:
            return self.stopped("closed")
        owner = self.owner()
        gate = self.refused(query, message, owner, context.bot.id)
        if gate:
            return self.stopped(gate)
        chat_id = str(message.chat.id)
        match = self.data.match(str(query.data))
        try:
            await query.answer()  # Stops the spinner; says nothing about what happens next.
        except Exception:
            pass
        words = await asyncio.to_thread(self.texts)
        # The message's own text says its language when the token cannot.
        shown = next((lang for lang, w in (words or {}).items() if w["question"] == getattr(message, "text", None)), "en")
        found, token = await asyncio.to_thread(self.load, match.group(1))
        if found == "missing":
            # A button whose token was never kept here, or is past its 30 days, answers nothing.
            self.stopped("token (none kept here)")
            if words:
                await self.edit(context, message, words[shown]["noOpenQuestion"])
            return
        if found != "ok":
            self.stopped("token (unreadable)")
            await self.failed(context, message, words, shown)
            return
        bound = {"ownerId": owner, "chatId": chat_id, "botId": str(context.bot.id), "messageId": str(message.message_id)}
        unbound = [field for field, value in bound.items() if token.get(field) != value]
        if unbound:
            return self.stopped("token binding (" + ", ".join(unbound) + ")")
        language = token["language"] if words and token["language"] in words else shown
        try:
            claimed = await asyncio.to_thread(self.claim, token)
        except Exception:
            self.stopped("claim (could not be written)")
            await self.failed(context, message, words, language)
            return
        if not claimed:
            # This message was answered already: the command is not run again, so nothing is written.
            self.stopped("claim (answered already)")
            if words:
                await self.edit(context, message, words[language]["noOpenQuestion"])
            return
        try:
            reply = await asyncio.to_thread(self.callbacks[token["id"]], token)
        except Exception:
            # Nothing is known to have changed: give the tap back, so a second one can try.
            self.stopped("callback " + str(token["id"]) + " (failed)")
            try:
                await asyncio.to_thread(self.release, token)
            except Exception:
                pass
            await self.failed(context, message, words, language)
            return
        await self.edit(context, message, reply)

    def close(self):
        self.active = False
        self.clients.clear()
