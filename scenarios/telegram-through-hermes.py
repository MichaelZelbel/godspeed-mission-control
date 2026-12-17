"""Replies through the installed assistant's own outgoing hook and Telegram send path, for
scenarios/telegram-language.sh and scenarios/telegram-stickers.sh. Two modes.

  <assistant python> telegram-through-hermes.py drive --home <assistant home> --source <assistant source>
      --cases <cases.json> --out <turns.json> [--sticker-set <set.json>]
  python3 telegram-through-hermes.py serve --port <n> --table <table.json>

WHAT drive DOES. It is the pattern of third-party/addons/godspeed-charm/test/telegram_driver.py, with
less pretended: Hermes' own plugin manager loads the plugins the install wired into --home (the same
ones, in the same order, a gateway loads); each case's incoming message is written into Hermes' own
session store the way the gateway writes it before the model runs; the model's draft goes
through Hermes' own invoke_hook("transform_llm_output") and the first replacement wins, as in the turn
finalizer; and what is left goes through Hermes' own TelegramAdapter.send into a stand-in Bot, which is
all that is not the assistant's: no Telegram account, no network. It writes what each case sent.

WITH --sticker-set (telegram-stickers.sh) the driver also stands in for the Telegram Bot API, on
127.0.0.1 inside this process: getStickerSet answers with the sticker set the file names, sendSticker
is recorded. The sticker plugin finds the bot's token (TELEGRAM_BOT_TOKEN) and the Bot API address
(its legacy setting STICKERS_API_BASE) in the process environment, as it does in a gateway that
holds them there, and the chat being answered in the HERMES_SESSION_* variables the gateway sets.
Every sticker and every text the bot was asked to send is kept in order, as the case's "events".
A case may set "bus_first": true, which first runs the reply steps the way godspeed-charm and
godspeed-coach do (the bus slot voice_transform) before the hook runs them again, as Hermes does
with the original reply: still one sticker.

WHAT serve DOES. A stand-in for the AI the person connected, for a machine with no key (the builder's
copy): an OpenAI-compatible endpoint that translates the few texts the scenario uses from a table.
"""
import argparse
import asyncio
from copy import deepcopy
from decimal import Decimal
import importlib
import json
import os
import sys
import types
from pathlib import Path


def open_session_store():
    """Hermes' own session store, the way the running Hermes offers it. Hermes 0.23 and 1.0 both carry the
    storage interface (persistence_assembly): use it, so nothing here depends on the hermes_state stand-in
    1.0 warns about and removes later. A Hermes older than that interface has only hermes_state.SessionDB,
    the one remaining use, taken only when persistence_assembly cannot be imported."""
    try:
        from persistence_assembly import open_persistence, profile_scope
        from persistence.conversation.messages import NewMessage
        from persistence.conversation.sessions import NewSession
    except ImportError:
        from hermes_state import SessionDB
        return SessionDB()
    handle = open_persistence(profile_scope())

    class Store:
        def get_session(self, session_id):
            return handle.sessions.get(session_id)

        def create_session(self, session_id, source):
            return handle.sessions.create(NewSession(session_id=session_id, source=source))

        def append_message(self, session_id, role, content):
            return handle.messages.append(session_id, NewMessage(role=role, content=content))

    return Store()


def start_bot_api(set_file, events):
    """The Telegram Bot API as far as the sticker plugin uses it, on 127.0.0.1. Returns (server, base
    address, token, the set's name). Every call it answers is appended to `events` in order."""
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    spec = json.loads(Path(set_file).read_text(encoding="utf-8"))
    token = "4242:scenario-bot-token"
    by_emoji = {emoji: tag for tag, emoji in spec["stickers"].items()}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("content-length") or 0)
            try:
                body = json.loads(self.rfile.read(length) or b"{}")
            except ValueError:
                body = {}
            parts = self.path.strip("/").split("/")
            if len(parts) != 2 or parts[0] != "bot" + token:
                return self.answer(401, {"ok": False, "error_code": 401, "description": "Unauthorized"})
            method = parts[1]
            if method == "getStickerSet":
                events.append({"kind": "getStickerSet", "name": body.get("name")})
                if body.get("name") != spec["set"]:
                    return self.answer(400, {"ok": False, "error_code": 400,
                                             "description": "Bad Request: STICKERSET_INVALID"})
                return self.answer(200, {"ok": True, "result": {"name": spec["set"], "stickers": [
                    {"emoji": emoji, "file_id": "FILE-" + tag} for tag, emoji in spec["stickers"].items()]}})
            if method == "sendSticker":
                file_id = str(body.get("sticker", ""))
                tag = file_id[len("FILE-"):] if file_id.startswith("FILE-") else None
                events.append({"kind": "sticker", "chat_id": body.get("chat_id"), "tag": tag,
                               "emoji": spec["stickers"].get(tag), "set": spec["set"]})
                if tag not in spec["stickers"]:
                    return self.answer(400, {"ok": False, "error_code": 400,
                                             "description": "Bad Request: wrong file identifier"})
                return self.answer(200, {"ok": True, "result": {"message_id": len(events)}})
            return self.answer(404, {"ok": False, "error_code": 404, "description": "Not Found"})

        def answer(self, status, body):
            data = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *a):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, "http://127.0.0.1:%d" % server.server_address[1], token, spec["set"]


def drive(args):
    with open(args.cases, encoding="utf-8") as f:
        cases = json.load(f, parse_float=Decimal)
    for case in cases:
        if case["name"] != "cron":
            continue
        chat = case.get("chat")
        # The scheduled fixture models a private chat, whose ID is a Telegram UserId.
        if (type(chat) not in (int, Decimal) or not 0 < chat < 2**40
                or (isinstance(chat, Decimal) and chat != chat.to_integral_value())):
            raise SystemExit("the scheduled case needs a valid numeric private chat ID")
        case["chat"] = int(chat)

    os.environ["HERMES_HOME"] = args.home
    if args.source:
        sys.path.insert(0, args.source)
    try:
        import hermes_bootstrap  # noqa: F401
    except ImportError:
        pass
    from hermes_cli.plugins import discover_plugins, invoke_hook, get_plugin_manager
    from gateway.config import PlatformConfig
    adapter_class = None
    for name in ("plugins.platforms.telegram.adapter", "gateway.platforms.telegram"):
        try:
            adapter_class = importlib.import_module(name).TelegramAdapter
            break
        except ImportError:
            continue
    if adapter_class is None:
        raise SystemExit("this assistant has no Telegram adapter to send through")

    sent = []
    events = []  # in order: what the bot stand-in was asked for (stickers) and the texts it was sent

    class Bot:
        id = 1

        async def send_message(self, **kw):
            sent.append(deepcopy(kw))
            events.append({"kind": "text", "chat_id": kw.get("chat_id"), "text": str(kw.get("text", ""))})
            return types.SimpleNamespace(message_id=len(sent))

    try:
        adapter = adapter_class(PlatformConfig(enabled=True, token="1:scenario"))
    except Exception:
        adapter = object.__new__(adapter_class)
    adapter._bot = Bot()

    bot_api = None
    if args.sticker_set:
        bot_api = start_bot_api(args.sticker_set, events)
        os.environ["TELEGRAM_BOT_TOKEN"] = bot_api[2]
        os.environ["STICKERS_API_BASE"] = bot_api[1]

    discover_plugins()
    loaded = sorted(n for n, p in get_plugin_manager()._plugins.items() if getattr(p, "enabled", True))
    db = open_session_store()
    results = {}
    for case in cases:
        chat = case.get("chat", "31415")
        session = case["session"]
        if db.get_session(session) is None:
            db.create_session(session, case.get("source", "telegram"))
        if case.get("user"):
            db.append_message(session, role="user", content=case["user"])
        before = len(sent)
        first_event = len(events)
        if bot_api:
            # What the gateway tells a plugin about the chat being answered. Set in the environment,
            # which Hermes reads where no session context is bound (a hook runs on its own thread).
            os.environ["HERMES_SESSION_PLATFORM"] = case.get("platform", "telegram")
            os.environ["HERMES_SESSION_CHAT_ID"] = str(chat)
            os.environ.pop("HERMES_SESSION_THREAD_ID", None)
        if case.get("bus_first"):
            bus = sys.modules.get("godspeed_progress_output_v1")
            voice = getattr(bus, "voice_transform", None)
            if not callable(voice):
                raise SystemExit("case %s: godspeed-reply did not take the bus slot voice_transform" % case["name"])
            voice(response_text=case["draft"], session_id=session, platform=case.get("platform", "telegram"),
                  model="scenario", turn_id=case["name"])
        replacements = invoke_hook("transform_llm_output", response_text=case["draft"], session_id=session,
                                   model="scenario", platform=case.get("platform", "telegram"), turn_id=case["name"])
        text = next((r for r in replacements if isinstance(r, str) and r), case["draft"])
        result = asyncio.run(adapter.send(str(chat), text))
        requests = sent[before:]
        results[case["name"]] = {"user": case.get("user", ""), "draft": case["draft"], "platform": case.get("platform", "telegram"),
                                 "hook_text": text, "delivered": bool(getattr(result, "success", False)),
                                 "sent": "\n".join(str(request.get("text", "")) for request in requests),
                                 "events": events[first_event:],
                                 "requests": [{"request": request, "parse_mode": request.get("parse_mode")}
                                              for request in requests]}
    results["_plugins"] = loaded
    if bot_api:
        bot_api[0].shutdown()
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=1, allow_nan=False, default=telegram_api_data)


def telegram_api_data(value):
    from telegram import TelegramObject

    if isinstance(value, TelegramObject):
        return value.to_dict()
    raise TypeError(f"cannot record Telegram request value of type {type(value).__name__}")


def serve(args):
    from http.server import BaseHTTPRequestHandler, HTTPServer
    config = json.load(sys.stdin) if args.cases else None
    if config:
        cases = json.loads(Path(args.cases).read_text(encoding="utf-8"))
        table = {
            # "held" is what the model is shown when the draft holds something back from it (a sticker tag
            # is held as {{1}}); a case with no "translation" is one nothing is asked about.
            case.get("held", case["draft"]): (case["name"], case["translation"], case.get("target") or ("German" if case["name"] == "chat-de" else "English"))
            for case in cases if case.get("source") != "cron" and "translation" in case
        }
    else:
        table = {text: ("", answer) for text, answer in json.loads(Path(args.table).read_text(encoding="utf-8")).items()}

    def log(entry):
        if config:
            with open(args.match_log, "a", encoding="utf-8") as file:
                file.write(entry + "\n")

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
                prompt = body["messages"][-1]["content"]
                instruction, separator, text = prompt.partition("\n\n")
                match = table.get(text if separator else prompt)
                if config and (self.path != "/v1/chat/completions"
                               or self.headers.get("Authorization") != "Bearer " + config["key"]
                               or body.get("model") != config["model"]
                               or not separator or not match
                               or instruction not in (f"Translate this text into {match[2]}:",
                                                      f"Translate this {'English' if match[2] == 'German' else 'German'} text into {match[2]}:")):
                    match = None
            except (KeyError, TypeError, ValueError, IndexError, AttributeError):
                match = None
            if not config:
                response = {"choices": [{"message": {"role": "assistant", "content": match[1]}}]} if match else {"error": "unknown text"}
                self.send_json(200 if match else 500, response)
                return
            if match:
                name, answer, _ = match
                log("completion translate-" + name)
                self.send_json(200, {"id": "chatcmpl-scenario", "created": 1, "object": "chat.completion",
                                     "model": body.get("model"),
                                     "choices": [{"index": 0, "finish_reason": "stop",
                                                  "message": {"role": "assistant", "content": answer}}]})
            else:
                log("unmatched")
                self.send_json(422, {"error": {"message": "No matching scenario AI request"}})

        def send_json(self, status, body):
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(body).encode("utf-8"))

        def log_message(self, *a):
            pass

    with HTTPServer(("127.0.0.1", args.port or 0), Handler) as server:
        if config:
            Path(args.ready).write_text(str(server.server_port), encoding="utf-8")
        server.serve_forever()


parser = argparse.ArgumentParser()
sub = parser.add_subparsers(dest="mode", required=True)
d = sub.add_parser("drive")
d.add_argument("--home", required=True)
d.add_argument("--source", default="")
d.add_argument("--cases", required=True)
d.add_argument("--out", required=True)
d.add_argument("--sticker-set", default="")
s = sub.add_parser("serve")
s.add_argument("--port", type=int)
inputs = s.add_mutually_exclusive_group(required=True)
inputs.add_argument("--table")
inputs.add_argument("--cases")
s.add_argument("--ready")
s.add_argument("--match-log")
arguments = parser.parse_args()
if arguments.mode == "serve":
    if arguments.table and arguments.port is None:
        s.error("--table needs --port")
    if arguments.cases and not (arguments.ready and arguments.match_log):
        s.error("--cases needs --ready and --match-log")
drive(arguments) if arguments.mode == "drive" else serve(arguments)
