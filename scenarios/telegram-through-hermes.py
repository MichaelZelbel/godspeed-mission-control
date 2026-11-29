"""Replies through the installed assistant's own outgoing hook and Telegram send path, for
scenarios/telegram-language.sh. Two modes.

  <assistant python> telegram-through-hermes.py drive --home <assistant home> --source <assistant source>
      --cases <cases.json> --out <turns.json>
  python3 telegram-through-hermes.py serve --port <n> --table <table.json>

WHAT drive DOES. It is the pattern of third-party/addons/godspeed-charm/test/telegram_driver.py, with
less pretended: Hermes' own plugin manager loads the plugins the install wired into --home (the same
ones, in the same order, a gateway loads); each case's incoming message is written into Hermes' own
session store (SessionDB) the way the gateway writes it before the model runs; the model's draft goes
through Hermes' own invoke_hook("transform_llm_output") and the first replacement wins, as in the turn
finalizer; and what is left goes through Hermes' own TelegramAdapter.send into a stand-in Bot, which is
all that is not the assistant's: no Telegram account, no network. It writes what each case sent.

WHAT serve DOES. A stand-in for the AI the person connected, for a machine with no key (the builder's
copy): an OpenAI-compatible endpoint that translates the few texts the scenario uses from a table.
"""
import argparse
import asyncio
import importlib
import json
import os
import re
import sys
import types


ASCII_ESCAPE = r"\\([\x01-\x7e])"
MARKDOWN_TOKEN = re.compile(
    ASCII_ESCAPE + r"|(?m:^(?:\*\*)?>{1,3})|__|\|\||[*_~\[\]]|[\r\n]|[^\\_*\[\]()~`>#+=|{}.!\r\n-]+"
)
INLINE_CODE = re.compile(r"`((?:" + ASCII_ESCAPE + r"|[^\\`])*)`")
FENCED_CODE = re.compile(r"`{3}[^`\r\n]*\r?\n((?:" + ASCII_ESCAPE + r"|[^\\`])*)`{3}")
LINK_TARGET = re.compile(r"\((?:\\[\x01-\x7e]|[^\\)])*\)")
STYLES = {"*", "_", "__", "~", "||"}


def render_markdown_v2(text):
    from telegram.error import BadRequest

    # Parse the formatter's entities in context so link targets stay out of delivered prose.
    visible = []
    entities = []
    quoted = False
    pos = 0
    while pos < len(text):
        if text[pos] == "`":
            pattern = FENCED_CODE if text.startswith("`" * 3, pos) else INLINE_CODE
            code = pattern.match(text, pos)
            if code is None:
                raise BadRequest("Can't parse entities: unclosed code")
            visible.append(re.sub(ASCII_ESCAPE, r"\1", code[1]))
            pos = code.end()
            continue

        token = MARKDOWN_TOKEN.match(text, pos)
        if token is None:
            raise BadRequest(f"Can't parse entities: unescaped {text[pos]!r}")
        mark = token[0]
        pos = token.end()
        if token[1] is not None:
            visible.append(token[1])
        elif mark.endswith(">"):
            quoted = True
        elif mark == "\n":
            if quoted and not text.startswith(">", pos):
                if entities:
                    raise BadRequest("Can't parse entities: unclosed formatting in a quote")
                quoted = False
            visible.append(mark)
        elif mark == "]":
            if entities[-1:] != ["["]:
                raise BadRequest("Can't parse entities: unmatched link delimiter")
            entities.pop()
            if text.startswith("(", pos):
                target = LINK_TARGET.match(text, pos)
                if target is None:
                    raise BadRequest("Can't parse entities: unclosed link target")
                pos = target.end()
        elif mark in STYLES or mark == "[":
            if entities[-1:] == [mark] and mark != "[":
                entities.pop()
            elif mark == "||" and quoted and not entities and (
                pos == len(text) or (text.startswith("\n", pos) and not text.startswith("\n>", pos))
            ):
                # A final spoiler delimiter marks an expandable quote.
                continue
            else:
                entities.append(mark)
        elif mark != "\r":
            visible.append(mark)
    if entities:
        raise BadRequest(f"Can't parse entities: unclosed {entities[-1]!r}")
    return "".join(visible)


def drive(args):
    os.environ["HERMES_HOME"] = args.home
    if args.source:
        sys.path.insert(0, args.source)
    try:
        import hermes_bootstrap  # noqa: F401
    except ImportError:
        pass
    from hermes_cli.plugins import discover_plugins, invoke_hook, get_plugin_manager
    from hermes_state import SessionDB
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

    class Bot:
        id = 1

        async def send_message(self, **kw):
            text = kw["text"]
            mode = kw.get("parse_mode")
            rendered = render_markdown_v2(text) if mode == "MarkdownV2" else text
            sent.append((rendered, {"text": text, "parse_mode": mode}))
            return types.SimpleNamespace(message_id=len(sent))

    try:
        adapter = adapter_class(PlatformConfig(enabled=True, token="1:scenario"))
    except Exception:
        adapter = object.__new__(adapter_class)
    adapter._bot = Bot()

    discover_plugins()
    loaded = sorted(n for n, p in get_plugin_manager()._plugins.items() if getattr(p, "enabled", True))
    db = SessionDB()
    results = {}
    for case in json.load(open(args.cases, encoding="utf-8")):
        session = case["session"]
        if db.get_session(session) is None:
            db.create_session(session, case.get("source", "telegram"))
        if case.get("user"):
            db.append_message(session, role="user", content=case["user"])
        before = len(sent)
        replacements = invoke_hook("transform_llm_output", response_text=case["draft"], session_id=session,
                                   model="scenario", platform=case.get("platform", "telegram"), turn_id=case["name"])
        text = next((r for r in replacements if isinstance(r, str) and r), case["draft"])
        result = asyncio.run(adapter.send(str(case.get("chat", "31415")), text))
        accepted = sent[before:]
        results[case["name"]] = {"user": case.get("user", ""), "draft": case["draft"], "platform": case.get("platform", "telegram"),
                                 "hook_text": text, "delivered": bool(getattr(result, "success", False)),
                                 "sent": "\n".join(rendered for rendered, _ in accepted),
                                 "wire": [wire for _, wire in accepted]}
    results["_plugins"] = loaded
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(results, f, ensure_ascii=False, indent=1)


def serve(args):
    from http.server import BaseHTTPRequestHandler, HTTPServer
    table = json.load(open(args.table, encoding="utf-8"))

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
            prompt = body["messages"][-1]["content"]
            text = prompt.split("\n\n", 1)[-1]
            answer = table.get(text)
            code = 200 if answer else 500
            data = json.dumps({"choices": [{"message": {"role": "assistant", "content": answer}}]} if answer else {"error": "unknown text"})
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(data.encode("utf-8"))

        def log_message(self, *a):
            pass

    HTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


parser = argparse.ArgumentParser()
sub = parser.add_subparsers(dest="mode", required=True)
d = sub.add_parser("drive")
d.add_argument("--home", required=True)
d.add_argument("--source", default="")
d.add_argument("--cases", required=True)
d.add_argument("--out", required=True)
s = sub.add_parser("serve")
s.add_argument("--port", type=int, required=True)
s.add_argument("--table", required=True)
arguments = parser.parse_args()
drive(arguments) if arguments.mode == "drive" else serve(arguments)
