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

A case may instead be a "kind": "question" or "kind": "brief" (2.0.0-beta.45.3, tickets 02 and 03 of the stickers):
  question  a waiting step's yes/no question as the install sends it: the installed godspeed-context's StepButtons
            (through godspeed-buttons) posts it on a stand-in Telegram app, so the "copy" sticker, if one is due,
            and the question with its Yes and No buttons are kept in order as the case's events. Two such
            cases in a row are two questions in one chat within ten minutes.
  brief     a morning brief as Hermes delivers it with NO gateway: the routine script the product installed
            (the installed godspeed_routines.py, run by the scenario's own scenario-morning-brief.py, its brief program a stand-in that prints "brief" and keeps
            it) is the script of a job made with `hermes cron create`, and `hermes cron run` then `hermes cron tick`
            (the notebook's own per-minute command) run it and deliver its words to the stand-in Telegram, whose
            Bot is routed there by the install's sitecustomize.py (--assistant-files). "kept" is the text the stand-in
            program kept, which the delivered text must equal. The job goes to the chat in "chat".
A "kind": "checked-brief" runs the notebook's real brief writer, and a "kind": "skill-brief" a job whose skill
declares that it carries the brief (skill_brief_case), each in a fresh assistant home with the install's cron
provider, whose morning sticker comes right before the brief's text.

WHAT serve DOES. A stand-in for the AI the person connected, for a machine with no key (the builder's
copy): an OpenAI-compatible endpoint that translates the few texts the scenario uses from a table.
"""
import argparse
import asyncio
from copy import deepcopy
from decimal import Decimal
import importlib
import importlib.util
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


def start_bot_api(set_file, events, reject_text=False, reject_sticker=False):
    """The Telegram Bot API as far as the sticker plugin uses it, on 127.0.0.1. Returns (server, base
    address, token, the set's name). Every call it answers is appended to `events` in order. With
    reject_text it refuses every text, with reject_sticker every sticker ("refused", "sticker-refused")."""
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    spec = json.loads(Path(set_file).read_text(encoding="utf-8"))
    token = "4242:scenario-bot-token"
    by_emoji = {emoji: tag for tag, emoji in spec["stickers"].items()}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("content-length") or 0)
            raw = self.rfile.read(length) or b"{}"
            try:
                body = json.loads(raw)
            except ValueError:
                from urllib.parse import parse_qsl
                body = dict(parse_qsl(raw.decode("utf-8", "replace")))
            parts = self.path.strip("/").split("/")
            if len(parts) != 2 or parts[0] != "bot" + token:
                return self.answer(401, {"ok": False, "error_code": 401, "description": "Unauthorized"})
            method = parts[1]
            if method == "getMe":
                return self.answer(200, {"ok": True, "result": {"id": 4242, "is_bot": True, "first_name": "Scenario",
                                                                 "username": "scenario_bot"}})
            if method == "sendMessage":
                if reject_text:
                    events.append({"kind": "refused", "chat_id": body.get("chat_id")})
                    return self.answer(403, {"ok": False, "error_code": 403, "description": "Forbidden: fixture refusal"})
                events.append({"kind": "text", "chat_id": body.get("chat_id"), "text": str(body.get("text", ""))})
                chat = str(body.get("chat_id", "0"))
                return self.answer(200, {"ok": True, "result": {
                    "message_id": len(events), "date": 0, "chat": {"id": int(chat) if chat.lstrip("-").isdigit() else 0,
                                                                    "type": "private"},
                    "text": str(body.get("text", ""))}})
            if method == "getStickerSet":
                events.append({"kind": "getStickerSet", "name": body.get("name")})
                if body.get("name") != spec["set"]:
                    return self.answer(400, {"ok": False, "error_code": 400,
                                             "description": "Bad Request: STICKERSET_INVALID"})
                return self.answer(200, {"ok": True, "result": {"name": spec["set"], "stickers": [
                    {"emoji": emoji, "file_id": "FILE-" + tag} for tag, emoji in spec["stickers"].items()]}})
            if method == "sendSticker" and reject_sticker:
                events.append({"kind": "sticker-refused", "chat_id": body.get("chat_id")})
                return self.answer(403, {"ok": False, "error_code": 403, "description": "Forbidden: fixture refusal"})
            if method == "sendSticker":
                file_id = str(body.get("sticker", ""))
                tag = file_id[len("FILE-"):] if file_id.startswith("FILE-") else None
                events.append({"kind": "sticker", "chat_id": body.get("chat_id"), "tag": tag,
                               "emoji": spec["stickers"].get(tag), "set": spec["set"],
                               "silent": bool(body.get("disable_notification")), "message_id": len(events) + 1})
                if tag not in spec["stickers"]:
                    return self.answer(400, {"ok": False, "error_code": 400,
                                             "description": "Bad Request: wrong file identifier"})
                return self.answer(200, {"ok": True, "result": {"message_id": len(events)}})
            if method == "deleteMessage":
                events.append({"kind": "deleted", "chat_id": body.get("chat_id"), "message_id": body.get("message_id")})
                return self.answer(200, {"ok": True, "result": True})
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


def question_case(case, args, events):
    """A waiting step's question, through the installed plugins: StepButtons posts it on a stand-in
    Telegram app whose bot records what it is sent next to the stickers. True when it was posted."""
    import tempfile
    import threading
    chat = str(case.get("chat", "31415"))
    os.environ["TELEGRAM_ALLOWED_USERS"] = chat
    spec = importlib.util.spec_from_file_location(
        "scenario_step_buttons", os.path.join(args.home, "plugins", "godspeed-context", "step_buttons.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    class Bot:
        id = 7

        async def send_message(self, **kw):
            markup = kw.get("reply_markup")
            rows = getattr(markup, "inline_keyboard", None) or []
            events.append({"kind": "text", "chat_id": str(kw.get("chat_id")), "text": str(kw.get("text", "")),
                           "buttons": [button.text for row in rows for button in row]})
            return types.SimpleNamespace(message_id=len(events))

        async def edit_message_reply_markup(self, **kw):
            pass

    native = types.SimpleNamespace(bot=Bot(), running=True, add_handler=lambda handler: None)
    loop = asyncio.new_event_loop()
    threading.Thread(target=loop.run_forever, daemon=True).start()
    folder = tempfile.mkdtemp(prefix="scenario-steps-", dir=args.home)
    steps = module.StepButtons(lambda: folder, lambda: None)

    async def register():
        steps.factory(native, None)
    asyncio.run_coroutine_threadsafe(register(), loop).result(30)
    try:
        return steps.post("step-" + str(__import__("uuid").uuid4()), case["text"])
    finally:
        pass  # the loop is a daemon thread's: StepButtons' own watcher runs on it until this process ends


def scrub(text):
    """Text for the log and the public evidence folder: nothing that looks like a key, a token or a password."""
    import re
    text = re.sub(r"\d{6,}:[A-Za-z0-9_-]{20,}", "<bot token>", str(text))
    text = re.sub(r"\b(sk|pk|ghp|gho|xox[a-z])-?[A-Za-z0-9_-]{16,}", "<key>", text)
    return re.sub(r"(?i)((?:api[_-]?key|token|secret|password|authorization)[\"']?\s*[:=]\s*[\"']?)[^\s\"',}]+", r"\1<hidden>", text)


def explain_failure(args, job, words, done):
    """Why a brief run failed, from what Hermes itself kept: the command's own output, the job's last status, error and
    delivery error in cron/jobs.json, and the tail of the newest output file of the job in cron/output. Written to
    the driver's log (the scenario's evidence), scrubbed. Returns it as one text."""
    lines = ["`hermes %s` ended with %s" % (" ".join(words), done.returncode if done is not None else "no result")]
    if done is not None:
        for name, value in (("its output", done.stdout), ("its error output", done.stderr)):
            if (value or "").strip():
                lines.append("%s: %s" % (name, value.strip()[-1500:]))
    try:
        with open(os.path.join(args.home, "cron", "jobs.json"), encoding="utf-8") as f:
            data = json.load(f)
        for entry in (data.get("jobs") if isinstance(data, dict) else data) or []:
            if entry.get("id") == job:
                for key, value in entry.items():
                    if key.startswith("last_") or "error" in key or key in ("execution_success", "state", "enabled"):
                        lines.append("job %s: %s" % (key, json.dumps(value, default=str)[:600]))
    except Exception as error:
        lines.append("cron/jobs.json could not be read (%s)" % error)
    scripts = os.path.join(args.home, "scripts")
    for name, label in (("scenario-brief-ran.json", "the brief program the run resolved"),
                        ("godspeed-routines.json", "the installed routines config's own brief program")):
        try:
            with open(os.path.join(scripts, name), encoding="utf-8") as f:
                data = json.load(f)
            lines.append("%s: %s" % (label, json.dumps({k: data.get(k) for k in ("brief", "node")})))
        except Exception:
            lines.append("%s: not readable (%s)" % (label, name))
    folder = os.path.join(args.home, "cron", "output", str(job))
    try:
        newest = sorted((os.path.join(folder, n) for n in os.listdir(folder)), key=os.path.getmtime)[-1]
        with open(newest, encoding="utf-8", errors="replace") as f:
            lines.append("the job's newest output file (%s): %s" % (os.path.basename(newest), f.read()[-2000:]))
    except Exception:
        lines.append("the job left no output file in cron/output/%s" % job)
    text = scrub("\n".join(lines))
    sys.stderr.write("--- why the brief run failed ---\n%s\n--- end ---\n" % text)
    return text


def hermes_cli(args, *words, preload=False):
    """One `hermes` command, run as its own process the way Hermes' own launcher starts it (hermes_cli/_launchers.py,
    runtime_command): the assistant's bare store Python in isolated mode, the source folder first on the path, and
    `import hermes_bootstrap` before the entry point. The bootstrap is what selects the dependency generation (the
    venv `hermes pm install` made, hermes_bootstrap -> pm.environments.activate_dependencies), so python-telegram-bot
    installed there is seen exactly as Hermes sees it; a bare `python -c "import telegram"` does not see it. The
    install's sitecustomize.py (every Bot's address is the stand-in Bot API, as on a server) is loaded after the
    bootstrap and before anything imports telegram. No gateway runs: this is the way the notebook runs
    `hermes cron tick` itself every minute."""
    import subprocess
    code = (
        "import importlib.util, os, runpy, sys\n"
        "os.environ.pop('PYTHONPATH', None)\n"
        "sys.path.insert(0, %r)\n"
        "try:\n"
        "    import hermes_bootstrap\n"
        "except ImportError:\n"
        "    pass\n"
        "site_file = os.path.join(%r, 'sitecustomize.py')\n"
        "if %r and os.path.isfile(site_file):\n"
        "    spec = importlib.util.spec_from_file_location('godspeed_sitecustomize', site_file)\n"
        "    spec.loader.exec_module(importlib.util.module_from_spec(spec))\n"
        "if %r:\n"
        "    entry = os.path.join(%r, 'preload-cron-provider.py')\n"
        "    sys.argv = [entry, %r, %r, *sys.argv[1:]]\n"
        "    runpy.run_path(entry, run_name='__main__')\n"
        "else:\n"
        "    runpy.run_module('hermes_cli.main', run_name='__main__', alter_sys=True)\n"
    ) % (args.source, args.assistant_files, args.assistant_files, preload, args.assistant_files, args.source,
         args.hermes if preload else "")
    env = dict(os.environ, HERMES_HOME=args.home, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
    env.pop("HERMES_SESSION_PLATFORM", None)
    return subprocess.run([sys.executable, "-I", "-c", code, *words], env=env, capture_output=True, text=True,
                          timeout=300, cwd=args.home)


SCENARIO_BRIEF = "scenario-morning-brief.py"
SCENARIO_BRIEF_SCRIPT = '# Written by the scenario (telegram-through-hermes.py), not by the notebook: the installed morning brief routine\n# (godspeed_routines.py, brief) run with the scenario\'s own brief program. The notebook that runs on this machine\n# writes godspeed-routines.json and godspeed-morning-brief.py again whenever its folders change, so neither can carry\n# the scenario\'s program; this file and its json are names the notebook does not know.\nimport json\nimport os\nimport sys\n\nHERE = os.path.dirname(os.path.abspath(__file__))\nsys.path.insert(0, HERE)\nimport godspeed_routines as routines\n\nwith open(os.path.join(HERE, "scenario-brief-program.json"), encoding="utf-8") as f:\n    PROGRAM = json.load(f)\ninstalled = routines.config\n\n\ndef config():\n    c = installed()\n    c["brief"] = PROGRAM["brief"]\n    with open(os.path.join(HERE, "scenario-brief-ran.json"), "w", encoding="utf-8") as f:\n        json.dump({"brief": c["brief"], "node": c.get("node")}, f)\n    return c\n\n\nroutines.config = config\nroutines.main("brief")\n'


def brief_case(case, args, bot_api):
    """A morning brief as Hermes delivers it with no gateway: the INSTALLED routine script
    (HERMES_HOME/scripts/godspeed-morning-brief.py, which the scenario's shell installed with the product's own
    routineFiles) is the job's script, and `hermes cron run` then `hermes cron tick` run it and deliver what it
    prints to the stand-in Telegram. The brief's own program is a stand-in that prints the case's brief and
    keeps it as the notebook would keep it. Returns (the text kept, the job's id)."""
    chat = str(case.get("chat", "31415"))
    scripts = os.path.join(args.home, "scripts")
    entry = os.path.join(args.home, "brief-stand-in.js")
    kept = os.path.join(args.home, "brief-kept.txt")
    with open(os.path.join(args.home, ".env"), "a", encoding="utf-8") as f:
        f.write("TELEGRAM_BOT_TOKEN=%s\nSTICKERS_API_BASE=%s\n" % (bot_api[2], bot_api[1]))
    with open(entry, "w", encoding="utf-8") as f:
        f.write("const fs=require('fs');const text=%s;fs.writeFileSync(%s,text);process.stdout.write(text+'\\n');\n"
                % (json.dumps(case["brief"]), json.dumps(kept)))
    # The routine runs through a script and a json of the scenario's own (see SCENARIO_BRIEF_SCRIPT): the notebook
    # running on this machine rewrites godspeed-routines.json and the installed brief script, which once put its real
    # brief program, and the fixture AI's "did not answer", in place of the stand-in between this write and the run.
    with open(os.path.join(scripts, SCENARIO_BRIEF), "w", encoding="utf-8") as f:
        f.write(SCENARIO_BRIEF_SCRIPT)
    with open(os.path.join(scripts, "scenario-brief-program.json"), "w", encoding="utf-8") as f:
        json.dump({"brief": entry}, f)
    ran = os.path.join(scripts, "scenario-brief-ran.json")
    if os.path.exists(ran):
        os.remove(ran)
    jobs_file = os.path.join(args.home, "cron", "jobs.json")

    def job_id():
        try:
            with open(jobs_file, encoding="utf-8") as f:
                data = json.load(f)
            jobs = data.get("jobs") if isinstance(data, dict) else data
            return next(j["id"] for j in jobs if os.path.basename(str(j.get("script") or "")) == SCENARIO_BRIEF)
        except Exception:
            return None

    if not job_id():
        made = hermes_cli(args, "cron", "create", "0 7 * * *", "--no-agent", "--name", "Scenario morning brief",
                          "--script", SCENARIO_BRIEF, "--deliver", "telegram:" + chat,
                          "--failure-deliver", "local", "--workdir", args.home)
        if made.returncode != 0 or not job_id():
            explain_failure(args, None, ("cron", "create"), made)
            raise SystemExit("case %s: Hermes did not take the brief job (%s)" % (case["name"], scrub((made.stderr or made.stdout)[-300:])))
    job = job_id()
    if os.path.exists(kept):
        os.remove(kept)
    if case.get("new_day"):  # the routine's once-a-day memory, as if this were another morning
        try:
            os.remove(os.path.join(args.home, "godspeed-brief-sticker.json"))
        except OSError:
            pass
    for words in (("cron", "run", job), ("cron", "tick")):
        done = hermes_cli(args, *words)
        if done.returncode != 0:
            why = explain_failure(args, job, words, done)
            raise SystemExit("case %s: `hermes %s` failed: %s" % (case["name"], " ".join(words), why.replace("\n", " | ")[-600:]))
    try:
        with open(ran, encoding="utf-8") as f:
            resolved = json.load(f).get("brief")
    except (OSError, ValueError):
        resolved = None
    if resolved != entry:
        why = explain_failure(args, job, ("cron", "run", "+ tick"), None)
        raise SystemExit("case %s: the routine did not run the scenario's brief program (it resolved %s) | %s"
                         % (case["name"], scrub(resolved), why.replace("\n", " | ")[-600:]))
    try:
        with open(kept, encoding="utf-8") as f:
            return f.read(), job
    except OSError:
        explain_failure(args, job, ("cron", "run", "+ tick"), None)  # the routine's program never ran
        return None, job


def sandbox_assistant(args, temporary, bot_api, chat):
    """A fresh workspace and assistant home in `temporary` with the install's sticker plugin and cron provider,
    whose Telegram and stickers go to the stand-in Bot API. Returns (workspace, assistant home)."""
    import shutil
    root = Path(temporary) / "workspace"
    home = Path(temporary) / "assistant"
    root.mkdir()
    home.mkdir()
    plugin = Path("plugins") / "hermes-telegram-stickers"
    shutil.copytree(Path(args.home) / plugin, home / plugin, ignore=shutil.ignore_patterns("__pycache__"))
    provider = home / "plugins/godspeed_notebook"
    provider.mkdir()
    shutil.copyfile(Path(args.assistant_files) / "godspeed-cron-provider.py", provider / "__init__.py")
    # A managed Hermes needs its selected Python and Telegram dependencies. Give the fixture
    # its own install metadata and reuse the already-installed package generation read-only.
    for facts in Path(args.home).glob("installs/*/facts.json"):
        target = home / "installs" / facts.parent.name
        target.mkdir(parents=True)
        shutil.copyfile(facts, target / "facts.json")
        (target / "environments").symlink_to(facts.parent / "environments", target_is_directory=True)
    (home / ".env").write_text("TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_HOME_CHANNEL=%s\nSTICKERS_API_BASE=%s\n"
                               % (bot_api[2], chat, bot_api[1]), encoding="utf-8")
    (home / "config.yaml").write_text("_config_version: 12\nplugins:\n  enabled: [hermes-telegram-stickers, godspeed_notebook]\n"
                                     "platforms:\n  telegram:\n    enabled: true\n    extra:\n"
                                     "      base_url: %s/bot\n      base_file_url: %s/file/bot\n"
                                     "cron:\n  provider: godspeed_notebook\n  wrap_response: false\n" % (bot_api[1], bot_api[1]), encoding="utf-8")
    return root, home


def checked_brief_case(case, args, bot_api, events):
    """Use the real notebook writer with just its inputs, model and Telegram stood in for."""
    import subprocess
    import tempfile
    import time

    with tempfile.TemporaryDirectory(prefix="checked-brief-") as temporary:
        chat = str(case.get("chat", "31415"))
        root, home = sandbox_assistant(args, temporary, bot_api, chat)
        configuration = json.loads((Path(args.home) / "scripts/godspeed-routines.json").read_text(encoding="utf-8"))
        fixture = Path(__file__).with_name("telegram-brief-fixture.mjs")
        settings = root / "fixture.json"
        fixture_run = subprocess.Popen([configuration["node"], str(fixture), str(root), str(home), case["mode"]],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        before = {key: os.environ.get(key) for key in ("GODSPEED_NOW", "HERMES_DISABLE_LAZY_INSTALLS")}
        try:
            end = time.monotonic() + 30
            while not settings.is_file() and fixture_run.poll() is None and time.monotonic() < end:
                time.sleep(0.1)
            if not settings.is_file():
                raise RuntimeError("The synthetic morning could not start")
            clock = json.loads(settings.read_text(encoding="utf-8"))
            os.environ.update(GODSPEED_NOW=clock["at"], HERMES_DISABLE_LAZY_INSTALLS="1")
            sandbox = types.SimpleNamespace(**{**vars(args), "home": str(home)})

            def cron(*words, permit_refusal=False):
                run = hermes_cli(sandbox, "cron", *words, preload=words[0] in ("run", "tick"))
                if run.returncode and not permit_refusal:
                    raise RuntimeError(explain_failure(sandbox, None, ("cron", *words), run))

            cron("create", "30 9 * * *", "--no-agent", "--name", "Morning brief", "--script", "godspeed-morning-brief.py",
                 "--deliver", "telegram:" + chat, "--failure-deliver", "local", "--workdir", str(root))
            jobs = json.loads((home / "cron/jobs.json").read_text(encoding="utf-8"))
            jobs = jobs.get("jobs", []) if isinstance(jobs, dict) else jobs
            if len(jobs) != 1:
                raise RuntimeError("The synthetic installation must have exactly one scheduled brief")
            job = jobs[0]["id"]
            refused = case.get("reject_text") is True
            first = len(events)
            # Every brief that goes out, the brief built from the records too (20 December 2026), has its sticker
            # sent right before its text, in the same run: nothing comes after the run to wait for.
            cron("run", job, permit_refusal=refused)
            cron("tick")
            again = len(events)
            cron("run", job)
            cron("tick")
            record = json.loads((root / "assistant-state/briefs" / (clock["day"] + ".json")).read_text(encoding="utf-8"))
            check_file = root / "checks.jsonl"
            if not check_file.is_file():
                raise RuntimeError("The scheduled brief never reached its verifier; saved outcome: " + record["text"].splitlines()[0])
            checks = check_file.read_text(encoding="utf-8").splitlines()
            return {"kept": record["text"], "fallback": record.get("fallback") is True,
                    "events": events[first:again], "repeat": events[again:], "checks": list(map(json.loads, checks))}
        finally:
            for key, value in before.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            fixture_run.terminate()
            _, stderr = fixture_run.communicate(timeout=10)
            if stderr:
                sys.stderr.write(stderr)


# The job's script for a case of kind skill-brief: it prints the run's words, or fails on "exit:1".
CASE_BRIEF_SCRIPT = ("import pathlib, sys\n"
                     "words = pathlib.Path(__file__).with_name('case-brief-run.txt').read_text(encoding='utf-8')\n"
                     "if words.startswith('exit:'):\n"
                     "    sys.stderr.write('A made-up failure of the brief job.\\n')\n"
                     "    sys.exit(1)\n"
                     "sys.stdout.write(words)\n")


def skill_brief_case(case, args, bot_api, events):
    """A brief from a job whose skill says it carries the brief (brief-carries: dates, next, going-out), the way the
    brief on its owner's server runs: here a no-agent job with that skill attached, whose script prints each of the
    case's "runs" in turn ("exit:1" makes the run fail), in a fresh assistant home with the install's provider and
    sticker plugin, run with `hermes cron run` and `hermes cron tick` through the notebook's preload. "declares" says
    whether the skill declares it. Each run keeps what the stand-in Telegram was sent, in order."""
    import shutil
    import tempfile

    with tempfile.TemporaryDirectory(prefix="skill-brief-") as temporary:
        chat = str(case.get("chat", "31415"))
        root, home = sandbox_assistant(args, temporary, bot_api, chat)
        scripts = home / "scripts"
        scripts.mkdir()
        # The routine the provider asks about the sticker, as the product installs it, with this home's folders.
        shutil.copyfile(Path(args.home) / "scripts/godspeed_routines.py", scripts / "godspeed_routines.py")
        configuration = json.loads((Path(args.home) / "scripts/godspeed-routines.json").read_text(encoding="utf-8"))
        configuration.update(root=str(root), home=str(home))
        (scripts / "godspeed-routines.json").write_text(json.dumps(configuration), encoding="utf-8")
        (scripts / "case-brief.py").write_text(CASE_BRIEF_SCRIPT, encoding="utf-8")
        skill = home / "skills" / "case-brief"
        skill.mkdir(parents=True)
        (skill / "SKILL.md").write_text("---\nname: case-brief\ndescription: A made-up brief recipe.\n%s---\n# A made-up brief\n"
                                        % ("brief-carries: dates, next, going-out\n" if case.get("declares") else ""), encoding="utf-8")
        sandbox = types.SimpleNamespace(**{**vars(args), "home": str(home)})

        def cron(*words, permit_refusal=False):
            run = hermes_cli(sandbox, "cron", *words, preload=words[0] in ("run", "tick"))
            if run.returncode and not permit_refusal:
                raise RuntimeError(explain_failure(sandbox, None, ("cron", *words), run))

        cron("create", "30 9 * * *", "--no-agent", "--name", "Morning brief (recipe)", "--script", "case-brief.py",
             "--skill", "case-brief", "--deliver", "telegram:" + chat, "--workdir", str(root))
        jobs = json.loads((home / "cron/jobs.json").read_text(encoding="utf-8"))
        jobs = jobs.get("jobs", []) if isinstance(jobs, dict) else jobs
        if len(jobs) != 1 or "case-brief" not in (jobs[0].get("skills") or [jobs[0].get("skill")]):
            raise RuntimeError("Hermes did not keep the one brief job with its skill: %s" % json.dumps(jobs)[:300])
        runs = []
        for words in case["runs"]:
            (scripts / "case-brief-run.txt").write_text(words, encoding="utf-8")
            first = len(events)
            cron("run", jobs[0]["id"], permit_refusal=words.startswith("exit:"))
            cron("tick")
            runs.append({"run": words, "events": [e for e in events[first:] if e["kind"] != "getStickerSet"]})
        return {"kind": "skill-brief", "declares": bool(case.get("declares")), "runs": runs,
                "delivered": any(e["kind"] == "text" for run in runs for e in run["events"])}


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
        os.environ["GODSPEED_TELEGRAM_API"] = bot_api[1]  # a Hermes run as its own process sends through this stand-in

    discover_plugins()
    loaded = sorted(n for n, p in get_plugin_manager()._plugins.items() if getattr(p, "enabled", True))
    db = open_session_store()
    results = {}
    for case in cases:
        if case.get("kind") in ("question", "brief", "checked-brief", "skill-brief"):
            first_event = len(events)
            if not bot_api:
                raise SystemExit("case %s needs --sticker-set" % case["name"])
            os.environ["HERMES_SESSION_PLATFORM"] = ""  # no chat is being answered: a question or a delivery
            os.environ["HERMES_SESSION_CHAT_ID"] = ""
            os.environ.pop("HERMES_SESSION_THREAD_ID", None)
            if case["kind"] == "question":
                outcome = question_case(case, args, events)
                results[case["name"]] = {"kind": "question", "text": case["text"], "delivered": bool(outcome),
                                         "events": events[first_event:]}
            elif case["kind"] == "skill-brief":
                refusing = start_bot_api(args.sticker_set, events, reject_sticker=True) if case.get("reject_sticker") else None
                try:
                    results[case["name"]] = skill_brief_case(case, args, refusing or bot_api, events)
                finally:
                    if refusing:
                        refusing[0].shutdown()
            elif case["kind"] == "checked-brief":
                rejected_bot = start_bot_api(args.sticker_set, events, reject_text=True) if case.get("reject_text") else None
                try:
                    results[case["name"]] = checked_brief_case(case, args, rejected_bot or bot_api, events)
                finally:
                    if rejected_bot:
                        rejected_bot[0].shutdown()
            else:
                kept, job = brief_case(case, args, bot_api)
                got = events[first_event:]
                results[case["name"]] = {"kind": "brief", "brief": case["brief"], "kept": kept, "job": job,
                                         "delivered": any(e["kind"] == "text" for e in got), "events": got,
                                         "sent": "\n".join(e["text"] for e in got if e["kind"] == "text")}
            continue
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
d.add_argument("--hermes", default="", help="the installed Hermes executable for the cron launcher's fallback")
d.add_argument("--cases", required=True)
d.add_argument("--out", required=True)
d.add_argument("--sticker-set", default="")
d.add_argument("--assistant-files", default="", help="the install's notebook/assistant-files folder, whose sitecustomize.py routes a Bot to the stand-in Bot API (a case of kind brief)")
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
