#!/usr/bin/env python3
# The Telegram setup's own test (docker/rootfs/usr/local/bin/godspeed-telegram-setup),
# with no Docker, no Telegram, no ChatGPT and no GitHub: run by CI before the image test,
# and by hand on any computer with Python 3:
#
#   python3 docker/test/test-telegram-setup.py
#
# A stand-in Telegram (fake-telegram.py) plays the reader; stand-ins for hermes, gh and
# the installer print what the real ones print and record how they were called. Walks
# the happy path, then every road back from a snag: a stranger who writes first, a
# code that runs out, a wrong repository address, an installer that stops. Prints
# PASS or FAIL per check and exits 1 when any check failed.
import importlib.machinery
import importlib.util
import concurrent.futures
from contextlib import redirect_stdout
from io import BytesIO, StringIO, TextIOWrapper
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from unittest.mock import patch

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
PROGRAM = os.path.join(ROOT, "docker", "rootfs", "usr", "local", "bin", "godspeed-telegram-setup")
ENDPOINT_VECTORS = os.path.join(ROOT, "notebook", "test", "telegram-api-endpoints.json")
TOKEN = "123456789:TESTtoken_never-logged"
FAILS = 0


def load(name, path):
    spec = importlib.util.spec_from_loader(name, importlib.machinery.SourceFileLoader(name, path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


fake_telegram = load("fake_telegram", os.path.join(HERE, "fake-telegram.py"))


def check(what, ok):
    global FAILS
    print("%s  %s" % ("PASS" if ok else "FAIL", what))
    if not ok:
        FAILS += 1


def fwd(p):
    return p.replace("\\", "/")


# (9 December 2026) A Docker server with no owner named makes its own start code; the plain-flow
# scenarios below start from a state that already holds this one, so they can send "/start <code>".
DOCKER_CODE = "dockerStartCode0123456789"
CLAIM = "/start " + DOCKER_CODE


FAKE_HERMES = r'''
import json, os, sys, time
d = os.environ["FAKE_DIR"]; a = sys.argv[1:]
open(os.path.join(d, "hermes-calls"), "a").write(" ".join(a) + "\n")
mark = os.path.join(d, "chatgpt-signed-in")
if a[:2] == ["auth", "list"]:
    if os.path.exists(mark): print("openai-codex (1 credential)")
    sys.exit(0)
state_f = os.path.join(d, "hermes-state.json")
st = json.load(open(state_f)) if os.path.exists(state_f) else {"keys": {}}
def save(): json.dump(st, open(state_f, "w"))
if a[:3] == ["config", "set", "model.provider"]:
    st["provider"] = a[3]; save(); sys.exit(0)
if a[:3] == ["config", "set", "model.max_tokens"]:
    st["max_tokens"] = a[3]; save(); sys.exit(0)
if a[:3] == ["config", "set", "model.default"]:
    st["model"] = a[3]; save(); sys.exit(0)
if a[:2] == ["auth", "remove"]:
    st["keys"].pop(a[2], None); save(); sys.exit(0)
if a[:2] == ["auth", "add"] and "api-key" in a:
    # What hermes_cli/auth_commands.py does: --api-key, or else it asks, and with no
    # terminal the answer is read from standard input.
    key = a[a.index("--api-key") + 1] if "--api-key" in a else sys.stdin.readline().strip()
    st["keys"][a[2]] = key; save(); print("Added %s credential" % a[2]); sys.exit(0)
if a[:2] == ["chat", "--oneshot"]:
    # The proof question: ChatGPT answers only on the models the plan may use, a key only when good.
    p = st.get("provider")
    st.setdefault("proof_max_tokens", []).append(st.get("max_tokens")); save()
    if p == "openai-codex":
        ok = os.path.exists(mark) and st.get("model") in os.environ.get("FAKE_CODEX_OK", "gpt-5.6-terra").split(",")
    else:
        ok = "bad" not in st["keys"].get(p, "bad")
    if ok: print("ready"); sys.exit(0)
    print("Provider said: HTTP 400: {\"detail\":\"The '%s' model is not supported\"}" % st.get("model")); sys.exit(1)
if a[:2] == ["auth", "add"]:
    # What hermes_cli/auth_codex.py prints, colours included.
    print("To continue, follow these steps:\n")
    print("  1. Open this URL in your browser:")
    print("     \033[94mhttps://auth.openai.com/codex/device\033[0m\n")
    print("  2. Enter this code:")
    print("     \033[94mABCD-12345\033[0m\n")
    print("Waiting for sign-in... (press Ctrl+C to cancel)", flush=True)
    first = os.path.join(d, "chatgpt-failed-once")
    if os.environ.get("FAKE_HERMES_FAIL_FIRST") and not os.path.exists(first):
        open(first, "w").close(); time.sleep(1); print("Login failed: the code expired"); sys.exit(1)
    time.sleep(1.5); open(mark, "w").close(); print('Added openai-codex OAuth credential #1'); sys.exit(0)
if a[:1] == ["send"]:
    open(os.path.join(d, "hermes-sent"), "a").write(sys.stdin.read()); sys.exit(0)
sys.exit(0)
'''

FAKE_GH = r'''
import os, sys, time
d = os.environ["FAKE_DIR"]; a = sys.argv[1:]
open(os.path.join(d, "gh-calls"), "a").write(" ".join(a) + "\n")
mark = os.path.join(d, "github-signed-in")
if a[:2] == ["auth", "status"]: sys.exit(0 if os.path.exists(mark) else 1)
if a[:2] == ["auth", "login"] and "--skip-ssh-key" in a:
    sys.stderr.write("unknown flag: --skip-ssh-key\n\nUsage:  gh auth login [flags]\n"); sys.exit(1)
if a[:2] == ["auth", "login"]:
    sys.stderr.write("! First copy your one-time code: 1A2B-3C4D\n")
    sys.stderr.write("Open this URL to continue in your web browser: https://github.com/login/device\n")
    sys.stderr.flush(); time.sleep(1.5); open(mark, "w").close(); sys.exit(0)
if a[:2] == ["api", "user"]: print("anna"); sys.exit(0)
if a[:2] == ["repo", "view"]:
    have = [r for r in os.environ.get("FAKE_GH_REPOS", "").split(",") if r]
    sys.exit(0 if a[2] in have else 1)
sys.exit(0)
'''

FAKE_SETUP = r'''
import json, os, subprocess, sys, time
d = os.environ["FAKE_DIR"]
keys = ["KB_TELEGRAM_SKIP", "KB_SIGNIN_SKIP", "KB_MORNING_BRIEF", "KB_OBSERVED_STATE", "GODSPEED_INSTALL_COUNT", "GODSPEED_REPO", "KB_REPO_NAME",
        "GODSPEED_TELEGRAM_TOKEN", "GODSPEED_TELEGRAM_OWNER",
        "KB_BRIEF_HOUR", "KB_BRIEF_ZONE", "KB_BRIEF_LANGUAGE", "KB_BRIEF_AREA", "KB_BRIEF_STAKE"]
runs = os.path.join(d, "setup-runs.json")
seen = json.load(open(runs)) if os.path.exists(runs) else []
seen.append({k: os.environ.get(k) for k in keys}); json.dump(seen, open(runs, "w"))
print("\n== \033[1mInstalling your assistant\033[0m", flush=True); time.sleep(1)
print("   ok: installed", flush=True)
print("\n== Your folder", flush=True); time.sleep(2)
if os.environ.get("FAKE_SETUP_FAIL_FIRST") and len(seen) == 1:
    print("\n== Giving your mission control a checked private GitHub home")
    print("\033[1;31m[stop]\033[0m the private GitHub repository was not created or checked.", file=sys.stderr)
    sys.exit(1)
g = os.environ["GODSPEED"]
origin = os.environ.get("GODSPEED_REPO") or "https://github.com/anna/%s.git" % os.environ.get("KB_REPO_NAME", "godspeed")
subprocess.run(["git", "init", "-q", g], check=True)
subprocess.run(["git", "-C", g, "remote", "add", "origin", origin], check=True)
print("   ok: done")
'''

# notebook/scripts/brief-setup.mjs --send-now, as the hand-over starts it: what it was given.
FAKE_BRIEF_SEND = r'''
import json, os, sys
d = os.environ["FAKE_DIR"]
runs = os.path.join(d, "brief-sends.json")
seen = json.load(open(runs)) if os.path.exists(runs) else []
seen.append({"argv": sys.argv[1:], "hermes_home": os.environ.get("HERMES_HOME")}); json.dump(seen, open(runs, "w"))
print("Your first brief is being written now and arrives in a few minutes.")
'''

FAKE_FINISH = r'''
import json, os, sys, time
d = os.environ["FAKE_DIR"]
if sys.argv[1:] == ["connect"]:
    # What the notebook's connect prints: the first round's state, or the refusal Settings shows.
    runs = os.path.join(d, "connect-runs.json")
    seen = json.load(open(runs)) if os.path.exists(runs) else []
    seen.append({"input": json.loads(sys.stdin.read() or "{}"), "token": os.environ.get("GODSPEED_TELEGRAM_TOKEN")})
    json.dump(seen, open(runs, "w"))
    if os.environ.get("FAKE_CONNECT_FAIL_FIRST") and len(seen) == 1:
        print("This repository is publicly readable. Choose a private repository for your knowledge", file=sys.stderr); sys.exit(1)
    print(json.dumps({"state": "synced"})); sys.exit(0)
runs = os.path.join(d, "finish-runs.json")
seen = json.load(open(runs)) if os.path.exists(runs) else []
run = {"input": json.loads(sys.stdin.read() or "{}"), "token": os.environ.get("GODSPEED_TELEGRAM_TOKEN"),
       "code": os.environ.get("GODSPEED_TELEGRAM_START_CODE"), "started": time.time(),
       "start_ns": time.monotonic_ns()}
# The real one takes about a minute on a small server: six `hermes cron create`, each a start of Hermes.
time.sleep(float(os.environ.get("FAKE_FINISH_SECONDS") or 0))
run["end_ns"] = time.monotonic_ns()
run["ended"] = time.time()
seen.append(run)
json.dump(seen, open(runs, "w"))
if os.environ.get("FAKE_FINISH_FAIL_FIRST") and len(seen) == 1:
    print("The notebook folder is busy right now", file=sys.stderr); sys.exit(1)
print("Filed the goal and the clock")
'''


def captured_text(stream):
    if isinstance(stream, bytes):
        return stream.decode(errors="replace")
    return stream or ""


def print_preview(text):
    encoding = sys.stdout.encoding
    print(text.encode(encoding, errors="backslashreplace").decode(encoding) if encoding else text)


OBSERVER_FAILURE = 2

# Rejected endpoints replace the fake server's address, so intercept before urllib routes the request.
BLOCK_HTTP = rf"""
import os
import sys

attempts = sys.argv.pop()
program = sys.argv.pop()
if not getattr(sys.flags, "safe_path", False):
    sys.path[0] = os.path.dirname(os.path.realpath(program))

import runpy
import urllib.request

def block_request(*args, **kwargs):
    try:
        with open(attempts, "a", encoding="ascii") as record:
            record.write("request\n")
    except OSError as exc:
        print(f"Could not record a Bot API attempt: {{exc}}", file=sys.stderr)
        raise SystemExit({OBSERVER_FAILURE}) from exc
    raise OSError("HTTP is blocked in the endpoint refusal check")

urllib.request.urlopen = block_request
runpy.run_path(program, run_name="__main__")
"""


def scenario_run(name, scenario, extra_env=None, env_file=None, timeout=120, prepare=None, state=None,
                 hermes_config=None, block_http=False, scratch=None, seed_code=True):
    print("== %s" % name)
    tmp = tempfile.mkdtemp(prefix="tg-setup-", dir=scratch)
    attempts = Path(tmp) / "blocked-http"
    observer_error = None
    if block_http:
        try:
            attempts.write_text("", encoding="ascii")
        except OSError as exc:
            return {"rc": "not started", "subprocess_secs": 0.0, "stdout": "", "stderr": "",
                    "log": "", "blocked_http": None,
                    "observer_error": f"Could not create the Bot API attempt record: {exc}"}
    home, fakes = os.path.join(tmp, "home"), os.path.join(tmp, "fake")
    os.makedirs(home)
    os.makedirs(fakes)
    for fname, body in (("hermes.py", FAKE_HERMES), ("gh.py", FAKE_GH), ("setup.py", FAKE_SETUP), ("finish.py", FAKE_FINISH),
                        ("brief-send.py", FAKE_BRIEF_SEND)):
        with open(os.path.join(fakes, fname), "w") as f:
            f.write(body)
    if env_file is not None or hermes_config is not None:
        os.makedirs(os.path.join(home, ".hermes"))
    if env_file is not None:
        with open(os.path.join(home, ".hermes", ".env"), "w") as f:
            f.write(env_file)
    if hermes_config is not None:
        with open(os.path.join(home, ".hermes", "config.yaml"), "w") as f:
            f.write(hermes_config)
    if seed_code and not (extra_env or {}).keys() & {"GODSPEED_TELEGRAM_OWNER", "GODSPEED_TG_FLOW"} \
            and not (state or {}).get("start_code"):
        state = dict(state or {}, start_code=DOCKER_CODE)
    if state is not None:
        # A setup that stopped part way, with what an earlier version had kept by then.
        os.makedirs(os.path.join(home, ".godspeed"))
        with open(os.path.join(home, ".godspeed", "telegram-setup.json"), "w") as f:
            json.dump(state, f)
    fk = fake_telegram.Fake(TOKEN, scenario)
    srv = fake_telegram.serve(fk)
    py = shlex.quote(fwd(sys.executable))
    env = dict(os.environ, HOME=home, GODSPEED_TELEGRAM_TOKEN=TOKEN,
               GODSPEED_TELEGRAM_API="http://127.0.0.1:%d" % srv.server_address[1],
               GODSPEED_TG_HERMES="%s %s" % (py, shlex.quote(fwd(os.path.join(fakes, "hermes.py")))),
               GODSPEED_TG_GH="%s %s" % (py, shlex.quote(fwd(os.path.join(fakes, "gh.py")))),
               GODSPEED_TG_SETUP="%s %s" % (py, shlex.quote(fwd(os.path.join(fakes, "setup.py")))),
               GODSPEED_TG_FINISH="%s %s" % (py, shlex.quote(fwd(os.path.join(fakes, "finish.py")))),
               GODSPEED_TG_BRIEF_SEND="%s %s --send-now" % (py, shlex.quote(fwd(os.path.join(fakes, "brief-send.py")))),
               GODSPEED_WORKSPACE=os.path.join(tmp, "workspace"),
               HERMES_HOME=os.path.join(home, ".hermes"), GODSPEED=os.path.join(home, "godspeed"),
               FAKE_DIR=fakes, TZ="Europe/Berlin")
    os.makedirs(os.path.join(tmp, "workspace"))
    if prepare:
        prepare(os.path.join(tmp, "workspace"))
    env.pop("GODSPEED_TELEGRAM_OWNER", None)
    env.pop("GODSPEED_TELEGRAM_START_CODE", None)
    env.pop("GODSPEED_TG_FLOW", None)
    env.pop("KB_SIGNIN_SKIP", None)
    env.pop("GODSPEED_TG_BROWSER_TZ", None)
    env.pop("GODSPEED_TG_NOTEBOOK_URL", None)
    env.update(extra_env or {})
    env["GODSPEED_TG_LOG"] = os.path.join(home, "logs", "godspeed-telegram-setup.log")
    argv = [sys.executable, "-c", BLOCK_HTTP, PROGRAM, str(attempts)] if block_http else [sys.executable, PROGRAM]
    t0 = time.time()
    try:
        subprocess_start = time.monotonic()
        try:
            try:
                p = subprocess.run(argv, env=env, capture_output=True, encoding="utf-8", errors="replace",
                                   timeout=timeout)
            finally:
                subprocess_secs = time.monotonic() - subprocess_start
        except subprocess.TimeoutExpired as e:
            rc, stdout, stderr = "timeout", captured_text(e.stdout), captured_text(e.stderr)
        else:
            rc, stdout, stderr = p.returncode, p.stdout, p.stderr
    finally:
        srv.shutdown()
    out = stdout + stderr

    def read(*parts):
        try:
            with open(os.path.join(*parts), encoding="utf-8") as f:
                return f.read()
        except OSError:
            return ""
    blocked_http = 0
    if block_http:
        if rc == OBSERVER_FAILURE:
            blocked_http, observer_error = None, "Could not record a Bot API attempt"
        else:
            try:
                blocked_http = len(attempts.read_bytes().splitlines())
            except OSError as exc:
                blocked_http, observer_error = None, f"Could not read the Bot API attempt record: {exc}"

    r = {"rc": rc, "out": out, "secs": time.time() - t0, "fake": fk, "home": home, "fakes": fakes, "ended": time.time(),
         "subprocess_secs": subprocess_secs, "stdout": stdout, "stderr": stderr,
         "to": lambda uid: [m["text"] for m in fk.sent if m["chat_id"] == uid],
         "env": read(home, ".hermes", ".env"),
         "state": json.loads(read(home, ".godspeed", "telegram-setup.json") or "{}"),
         "log": read(env["GODSPEED_TG_LOG"]),
         "blocked_http": blocked_http, "observer_error": observer_error,
         "runs": json.loads(read(fakes, "setup-runs.json") or "[]"),
         "hermes": read(fakes, "hermes-calls"), "gh": read(fakes, "gh-calls"),
         "hermes_sent": read(fakes, "hermes-sent"), "env_extra": env,
         "hstate": json.loads(read(fakes, "hermes-state.json") or "{}"),
         "finish": json.loads(read(fakes, "finish-runs.json") or "[]"),
         "connect": json.loads(read(fakes, "connect-runs.json") or "[]"),
         "brief_sends": json.loads(read(fakes, "brief-sends.json") or "[]"),
         "workspace": os.path.join(tmp, "workspace")}
    if rc != 0:
        print_preview(out[-3000:])
    return r


def have_zones():
    try:
        from zoneinfo import available_timezones
        return bool(available_timezones())
    except Exception:
        return False


def any_has(texts, *needles):
    return any(all(n in t for n in needles) for t in texts)


USERS = {"111": {"first_name": "Anna", "username": "anna"}, "999": {"first_name": "Eve", "username": "eve"}}


def test_codes():
    print("== reading the sign-in codes the way the real tools print them")
    m = load("tg_setup", PROGRAM)
    hermes = ("To continue, follow these steps:\n\n  1. Open this URL in your browser:\n"
              "     \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\n\n  2. Enter this code:\n"
              "     \x1b[94mABCD-12345\x1b[0m\n\nWaiting for sign-in...")
    check("Hermes' ChatGPT code and address", m.find_device_code(hermes) == ("https://auth.openai.com/codex/device", "ABCD-12345"))
    check("Hermes' code without a dash", m.find_device_code(hermes.replace("ABCD-12345", "Q7RT9XW2")) ==
          ("https://auth.openai.com/codex/device", "Q7RT9XW2"))
    check("nothing is sent before the code is printed", m.find_device_code(hermes.split("  2.")[0]) is None)
    gh_old = ("! First copy your one-time code: 1A2B-3C4D\n"
              "Open this URL to continue in your web browser: https://github.com/login/device\n")
    check("gh's code and address, no terminal", m.find_device_code(gh_old) == ("https://github.com/login/device", "1A2B-3C4D"))
    gh_new = ("\n! One-time code (3E7F-F915) copied to clipboard\n"
              "Open this URL to continue in your web browser: https://github.com/login/device\n")
    check("gh's code where it has a clipboard", m.find_device_code(gh_new) == ("https://github.com/login/device", "3E7F-F915"))
    check("a repository address in any usual shape",
          [m.normalise_repo(x, "anna") for x in ("https://github.com/anna/godspeed", "github.com/anna/godspeed.git",
           "git@github.com:anna/godspeed.git", "anna/godspeed", "godspeed", "not an address!")]
          == ["anna/godspeed"] * 5 + [None])
    check("a country or a German city with no zone of its own",
          [m.find_zone(x) for x in ("Germany", "München", "Düsseldorf", "UK")] ==
          ["Europe/Berlin", "Europe/Berlin", "Europe/Berlin", "Europe/London"])
    if have_zones():
        check("a city is its zone, in any case, with spaces",
              [m.find_zone(x) for x in ("london", "New York", "Asia/Tokyo", "sao paulo", "Krefeld")] ==
              ["Europe/London", "America/New_York", "Asia/Tokyo", "America/Sao_Paulo", None])
        # The same cases the notebook's findZone and the installer's brief_find_zone are tested with,
        # from the one table of city and country words (notebook/core/zone-words.json).
        cases = json.load(open(os.path.join(HERE, "..", "..", "notebook", "test", "fixtures", "zone-cases.json"), encoding="utf-8"))
        table = json.load(open(os.path.join(HERE, "..", "..", "notebook", "core", "zone-words.json"), encoding="utf-8"))
        wrong = {w: m.find_zone(w) for w, z in cases["found"].items() if m.find_zone(w) != z}
        check("the shared cases (Mumbai, Osaka, Rio de Janeiro, Brasilia, Zurich ...) find their zones, accents or none", not wrong)
        check("a country with several zones, and a small town, are not found",
              all(m.find_zone(w) is None for w in cases["notFound"]))
        check("every word of the table is found, typed with spaces",
              all(m.find_zone(k.replace("_", " ")) == z for k, z in table.items()))
        check("the setup chat reads the same table as the notebook", m.ZONE_WORDS == table)
    else:
        print("NOTE  no time zone database on this computer (pip install tzdata), so city names are not checked here")


ENDPOINT_REFUSAL = "requires HTTPS or a loopback"


def check_endpoint_refusal(endpoint, result):
    blocked = result["blocked_http"]
    requests = "unavailable" if blocked is None else blocked + len(result["fake"].requests)
    checks = (
        ("setup exits with code 1", result["rc"] == 1),
        ("setup makes no Bot API requests", requests == 0),
        ("setup logs the endpoint refusal", ENDPOINT_REFUSAL in result["log"]),
    )
    for label, passed in checks:
        check(f"{label}: {endpoint}", passed)
    if not all(passed for _, passed in checks):
        print(f"  status={result['rc']!r} elapsed={result['subprocess_secs']:.3f}s requests={requests}")
        if result["observer_error"]:
            print_preview(result["observer_error"])
        print_preview(f"  stdout={result['stdout'][-3000:]!r}\n  stderr={result['stderr'][-3000:]!r}")


def run_endpoint_refusal(endpoint, *, scratch=None):
    return scenario_run("an unsafe Telegram endpoint", {"users": USERS, "start": []},
                        extra_env={"GODSPEED_TELEGRAM_API": endpoint}, block_http=True, scratch=scratch)


def test_telegram_api_endpoint():
    print("== validating the token-bearing Telegram endpoint")
    m = load("tg_setup_endpoint", PROGRAM)
    with open(ENDPOINT_VECTORS, encoding="utf-8") as f:
        vectors = json.load(f)
    for case in vectors["accepted"]:
        check("a safe Telegram endpoint keeps its path prefix: %s" % case["input"],
              m.telegram_api(case["input"]) == case["output"])
    rejected = vectors["rejected"] + [
        "%s://%s:8081/telegram/" % (scheme, host)
        for scheme in vectors["ambiguous_numeric_ipv4"]["schemes"]
        for host in vectors["ambiguous_numeric_ipv4"]["hosts"]
    ]
    for endpoint in rejected:
        try:
            m.telegram_api(endpoint)
            parser_rejected = False
        except ValueError:
            parser_rejected = True
        check("an unsafe Telegram endpoint is rejected: %s" % endpoint, parser_rejected)
        check_endpoint_refusal(endpoint, run_endpoint_refusal(endpoint))


def test_endpoint_launch_delay():
    endpoint = "http://example.test/proxy"
    run = subprocess.run

    def run_after_delay(argv, *, timeout, **kwargs):
        delay = 6
        if timeout <= delay:
            raise subprocess.TimeoutExpired(argv, timeout)
        return run(argv, timeout=timeout - delay, **kwargs)

    with tempfile.TemporaryDirectory() as scratch:
        inherited_log = Path(scratch) / "inherited.log"
        with patch.object(subprocess, "run", side_effect=run_after_delay), \
                patch.dict(os.environ, GODSPEED_TG_LOG=str(inherited_log)):
            result = run_endpoint_refusal(endpoint, scratch=scratch)
        check_endpoint_refusal(endpoint, result)
        check("the refusal log stays inside the scenario", not inherited_log.exists())


def test_endpoint_attempt_record_creation():
    first, second = "http://example.test/proxy", "ftp://127.0.0.1"
    output = StringIO()
    mkdtemp = tempfile.mkdtemp
    vectors = {"accepted": [], "rejected": [first, second],
               "ambiguous_numeric_ipv4": {"schemes": [], "hosts": []}}
    with tempfile.TemporaryDirectory() as scratch:
        # A file in place of the first fixture directory blocks every write beneath it.
        unusable = Path(scratch) / "unusable-fixture"
        unusable.touch()
        with redirect_stdout(output), patch.dict(globals(), FAILS=0), \
                patch.object(json, "load", return_value=vectors), \
                patch.object(tempfile, "mkdtemp", side_effect=[str(unusable), mkdtemp(dir=scratch)]), \
                patch.object(subprocess, "run", wraps=subprocess.run) as run:
            test_telegram_api_endpoint()
            failures = FAILS
    printed = output.getvalue()
    check("attempt record creation failure skips that child and the next endpoint still passes",
          run.call_count == 1 and failures == 3
          and f"FAIL  setup exits with code 1: {first}" in printed
          and f"FAIL  setup makes no Bot API requests: {first}" in printed
          and f"FAIL  setup logs the endpoint refusal: {first}" in printed
          and "status='not started' elapsed=0.000s requests=unavailable" in printed
          and "Could not create the Bot API attempt record:" in printed
          and "unusable-fixture" in printed
          and f"PASS  setup exits with code 1: {second}" in printed
          and f"PASS  setup makes no Bot API requests: {second}" in printed
          and f"PASS  setup logs the endpoint refusal: {second}" in printed)


def test_endpoint_request_attempt():
    endpoint = "http://example.test/proxy"
    read_bytes = Path.read_bytes

    def unreadable_record(path):
        contents = read_bytes(path)
        if path.name == "blocked-http" and contents:
            raise OSError("injected attempt record read failure")
        return contents

    with tempfile.TemporaryDirectory() as scratch:
        program = Path(scratch) / "setup.py"
        program.write_text(f'''
import builtins
import http.client
import os
from pathlib import Path
import runpy
from unittest.mock import patch

def no_network(*args, **kwargs):
    raise AssertionError("request escaped the refusal observer")

http.client.HTTPConnection.connect = no_network
http.client.HTTPSConnection.connect = no_network

open_file = builtins.open

def fail_attempt_append(file, mode="r", *args, **kwargs):
    if mode == "a" and Path(file).name == "blocked-http":
        raise OSError("injected attempt record write failure: café")
    return open_file(file, mode, *args, **kwargs)

setup = runpy.run_path({PROGRAM!r})
setup["log"]({ENDPOINT_REFUSAL!r})
print("completed child stdout marker")
tg = setup["tg"]
tg.__globals__["API"] = "https://example.test/other-destination"
tg.__globals__["TOKEN"] = "123:synthetic"
opener = fail_attempt_append if os.environ.get("TEST_FAIL_ATTEMPT_APPEND") else open_file
with patch.object(builtins, "open", opener):
    try:
        tg("getMe")
    except setup["TelegramError"]:
        pass
raise SystemExit(1)
''', encoding="utf-8")
        for fault, status, count, diagnostic in (
            ("none", 1, "1", ""),
            ("write", OBSERVER_FAILURE, "unavailable", "injected attempt record write failure: caf\ufffd"),
            ("read", 1, "unavailable", "injected attempt record read failure"),
        ):
            output = StringIO()
            with redirect_stdout(output), patch.dict(globals(), PROGRAM=str(program), FAILS=0), \
                    patch.dict(os.environ, TEST_FAIL_ATTEMPT_APPEND="1" if fault == "write" else "",
                               PYTHONIOENCODING="latin-1"), \
                    patch.object(Path, "read_bytes", unreadable_record if fault == "read" else read_bytes):
                result = run_endpoint_refusal(endpoint, scratch=scratch)
                check_endpoint_refusal(endpoint, result)
                failures = FAILS
            printed = output.getvalue()
            check(f"the refusal check rejects a production Bot API attempt (record fault: {fault})",
                  failures == (2 if fault == "write" else 1)
                  and result["rc"] == status and not result["fake"].requests
                  and f"PASS  setup logs the endpoint refusal: {endpoint}" in printed
                  and f"FAIL  setup makes no Bot API requests: {endpoint}" in printed
                  and f"requests={count}\n" in printed)
            if fault == "write":
                stdout_line = next((line for line in printed.splitlines() if line.startswith("  stdout=")), "")
                stderr_line = next((line for line in printed.splitlines() if line.startswith("  stderr=")), "")
                marker = "completed child stdout marker"
                check("completed endpoint diagnostics attribute stdout and stderr separately",
                      marker in stdout_line and diagnostic not in stdout_line
                      and diagnostic in stderr_line and marker not in stderr_line)
            if fault == "read":
                check("the endpoint verdict reports the attempt record read error", diagnostic in printed)


def test_endpoint_subprocess_diagnostics():
    endpoint = "http://example.test/proxy"
    now = 0

    def shutdown():
        nonlocal now
        now += 9

    def completed_without_log(argv, **kwargs):
        nonlocal now
        now += 6
        return subprocess.CompletedProcess(argv, 1, stdout=ENDPOINT_REFUSAL, stderr="")

    def write_refusal(env):
        log = Path(env["GODSPEED_TG_LOG"])
        log.parent.mkdir()
        log.write_text(ENDPOINT_REFUSAL, encoding="utf-8")

    def timeout_after_refusal(argv, *, env, timeout, **kwargs):
        nonlocal now
        now += 6
        write_refusal(env)
        raise subprocess.TimeoutExpired(argv, timeout, output=ENDPOINT_REFUSAL.encode(), stderr=b"partial stderr: \xff")

    def completed_with_refusal(argv, *, env, **kwargs):
        write_refusal(env)
        return completed_without_log(argv)

    def observe(run, *, listener_arrival=False):
        nonlocal now
        now = 0
        with tempfile.TemporaryDirectory() as scratch, \
                TextIOWrapper(BytesIO(), encoding="ascii") as output, redirect_stdout(output), \
                patch.object(fake_telegram, "serve") as serve, patch.object(time, "monotonic", lambda: now), \
                patch.object(subprocess, "run", side_effect=run), patch.dict(globals(), FAILS=0):
            serve.return_value.server_address = ("127.0.0.1", 1)
            serve.return_value.shutdown.side_effect = shutdown
            result = run_endpoint_refusal(endpoint, scratch=scratch)
            if listener_arrival:
                result["fake"].request("getMe", True, {})
            check_endpoint_refusal(endpoint, result)
            output.flush()
            return result, FAILS, output.buffer.getvalue().decode("ascii")

    _, failures, printed = observe(completed_without_log)
    check("an exit with refusal stdout but no log fails only the endpoint log check",
          failures == 1
          and f"PASS  setup exits with code 1: {endpoint}" in printed
          and f"PASS  setup makes no Bot API requests: {endpoint}" in printed
          and f"FAIL  setup logs the endpoint refusal: {endpoint}" in printed)
    check("completed endpoint timing excludes teardown",
          now == 15 and "status=1 elapsed=6.000s requests=0" in printed)

    result, failures, printed = observe(completed_with_refusal, listener_arrival=True)
    check("a listener arrival alone fails only the endpoint request check",
          result["blocked_http"] == 0 and failures == 1
          and f"PASS  setup exits with code 1: {endpoint}" in printed
          and f"FAIL  setup makes no Bot API requests: {endpoint}" in printed
          and f"PASS  setup logs the endpoint refusal: {endpoint}" in printed
          and "requests=1\n" in printed)

    result, failures, printed = observe(timeout_after_refusal)
    check("a timeout after refusal fails only the endpoint exit check",
          failures == 1
          and f"FAIL  setup exits with code 1: {endpoint}" in printed
          and f"PASS  setup makes no Bot API requests: {endpoint}" in printed
          and f"PASS  setup logs the endpoint refusal: {endpoint}" in printed)
    check("endpoint timeout diagnostics retain status, timing, requests, stdout and stderr",
          now == 15 and "status='timeout' elapsed=6.000s requests=0" in printed
          and f"stdout={ENDPOINT_REFUSAL!r}" in printed
          and "partial stderr: \\ufffd\n" in printed
          and "stderr='partial stderr: \\ufffd'" in printed
          and result["stderr"] == "partial stderr: \ufffd")


def test_happy():
    r = scenario_run("the happy path: Start, two codes, three answers, set up", {
        "users": USERS,
        "start": [{"from": 111, "text": CLAIM}, {"from": 999, "text": "hi, is this yours?"}],
        "rules": [
            {"when": "Step 1 of 3: connect an AI", "do": [{"from": 111, "press": "openai-codex"}]},
            {"when": "already have a Mission Control", "do": [{"from": 111, "press": "repo:fresh"}]},
            {"when": "morning brief", "do": [{"from": 111, "press": "brief:yes"}]},
            {"when": "At what time should your brief come", "do": [{"from": 111, "press": "hour:08:00"}]},
            {"when": "Which city do you live in", "do": [{"from": 111, "text": "Tokyo" if have_zones() else "UK"}]},
            {"when": "Which language should your brief be written in", "do": [{"from": 111, "press": "lang:ja"}]},
            {"when": "Which field should your brief bring you the news of", "do": [{"from": 111, "text": "electric   cars"}]},
            {"when": "What is at stake for you in", "do": [{"from": 111, "text": "I build charging parks"}]},
            {"when": "one line about the world", "do": [{"from": 111, "press": "world:yes"}]},
            {"when": "Setting everything up now", "do": [{"from": 111, "text": "are you there?"}]},
        ]})
    to_anna, to_eve = r["to"](111), r["to"](999)
    check("it finishes, exit 0", r["rc"] == 0)
    check("the first writer owns the bot", r["state"].get("owner_id") == 111 and r["state"].get("chat_id") == 111)
    check("the welcome greets them by name, and says what connecting an AI means",
          any_has(to_anna, "Hi Anna", "Three short steps", "1. Connect me to an AI, such as ChatGPT or Claude",
                  "2. Connect GitHub") and not any_has(to_anna, "brain"))
    check("a stranger is told it is taken, and nothing else", to_eve == ["This assistant belongs to someone else."])
    check("the ChatGPT address and code arrive", any_has(to_anna, "https://auth.openai.com/codex/device", "<code>ABCD-12345</code>"))
    check("the AI question offers ChatGPT, OpenRouter, Claude, OpenAI, Gemini and the rest",
          any([button["callback"] for button in m["buttons"]] == ["openai-codex", "openrouter", "anthropic", "openai-api", "gemini", "more"]
              and "I need an AI service to do my thinking" in m["text"] for m in r["fake"].sent))
    check("the city question has no button for the server's own clock, and names the hour they chose",
          any("Which city do you live in" in m["text"] and "comes at 08:00" in m["text"] and m["buttons"] == []
              for m in r["fake"].sent))
    # THE NEW BRIEF'S QUESTIONS (#1467): after "Yes please", the hour, the city, the language, the
    # field and its stake, then the world line, in that order, and nothing secret.
    def first_at(text):
        return next((i for i, m in enumerate(r["fake"].sent) if text in m["text"]), -1)
    order = [first_at(t) for t in ("Would you like a morning brief", "At what time should your brief come",
                                   "Which city do you live in", "Which language should your brief be written in",
                                   "Which field should your brief bring you the news of", "What is at stake for you in",
                                   "one line about the world")]
    check("after Yes please: the hour, the city, the language, the field and its stake, then the world line",
          -1 not in order and order == sorted(order))
    hours = next((m["buttons"] for m in r["fake"].sent if "At what time should your brief come" in m["text"]), [])
    check("the hour is four buttons and another time",
          [b["label"] for b in hours] == ["06:00", "07:00", "08:00", "09:00", "Another time"])
    langs = next((m["buttons"] for m in r["fake"].sent if "Which language should your brief" in m["text"]), [])
    check("the 13 languages are buttons, each by its own name",
          len(langs) == 13 and langs[0]["label"] == "English" and "日本語" in [b["label"] for b in langs]
          and "العربية" in [b["label"] for b in langs])
    check("no message in Telegram asks for a password or a calendar's secret address",
          not any(w in m["text"].lower() for m in r["fake"].sent for w in ("password", "secret address", "ical")))
    check("while the AI answers its test question, Telegram shows it typing",
          len([a for a in r["fake"].actions if a["chat_id"] == 111 and a["action"] == "typing"]) >= 1)
    check("ChatGPT: a model the plan refuses is passed over, the one that answers is kept",
          r["hstate"].get("provider") == "openai-codex" and r["hstate"].get("model") == "gpt-5.6-terra"
          and r["hermes"].count("chat --oneshot") >= 2)
    check("the brain counts as connected only after it answered a test question",
          any_has(to_anna, "ChatGPT is connected, and I answered a first test question"))
    check("the GitHub address and code arrive", any_has(to_anna, "https://github.com/login/device", "<code>1A2B-3C4D</code>"))
    check("GitHub is confirmed with the account", any_has(to_anna, "GitHub is connected as anna"))
    check("git is set up to push after the sign-in", "auth setup-git" in r["gh"])
    run = r["runs"][0] if r["runs"] else {}
    check("the brief's answers go to the installer: hour, zone, language, field and stake",
          run.get("KB_BRIEF_HOUR") == "08:00" and run.get("KB_BRIEF_LANGUAGE") == "ja"
          and run.get("KB_BRIEF_ZONE") == ("Asia/Tokyo" if have_zones() else "Europe/London")
          and run.get("KB_BRIEF_AREA") == "electric cars" and run.get("KB_BRIEF_STAKE") == "I build charging parks")
    check("the first brief is started once, after Telegram is the assistant's",
          len(r["brief_sends"]) == 1 and "--send-now" in r["brief_sends"][0]["argv"]
          and r["brief_sends"][0]["hermes_home"] and "TELEGRAM_BOT_TOKEN=%s" % TOKEN in r["env"])
    check("the last message says when the brief comes, and where Gmail and a calendar are added, outside the chat",
          "every day at 08:00" in r["hermes_sent"] and "connect my Gmail" in r["hermes_sent"]
          and "docker compose exec godspeed godspeed-setup" in r["hermes_sent"])
    check("the installer ran once, with the answers and no token",
          len(r["runs"]) == 1 and run.get("KB_MORNING_BRIEF") == "yes" and run.get("GODSPEED_INSTALL_COUNT") is None
          and run.get("KB_OBSERVED_STATE") == "yes"
          and run.get("KB_REPO_NAME") == "godspeed" and run.get("KB_TELEGRAM_SKIP") == "1"
          and run.get("KB_SIGNIN_SKIP") == "1"
          and not run.get("GODSPEED_REPO") and not run.get("GODSPEED_TELEGRAM_TOKEN"))
    check("progress is shown while it works", any("Working on: Your folder" in e for e in r["fake"].edits))
    check("a message during the install gets an answer", any_has(to_anna, "Still working on"))
    check("the bot goes to Hermes: token, owner, home chat",
          "TELEGRAM_BOT_TOKEN=%s" % TOKEN in r["env"] and "TELEGRAM_ALLOWED_USERS=111" in r["env"]
          and "TELEGRAM_HOME_CHANNEL=111" in r["env"])
    check("the gateway is restarted to take it", "gateway restart" in r["hermes"])
    zone, city = ("Asia/Tokyo", "Tokyo") if have_zones() else ("Europe/London", "London")
    check("the city they typed becomes Hermes' clock, before the restart",
          "Got it: %s time." % city in to_anna
          and 0 <= r["hermes"].find("config set timezone %s" % zone) < r["hermes"].find("gateway restart"))
    check("the first message goes the brief's road (hermes send), with something to try that needs no folder",
          "this is its chat" in r["hermes_sent"] and "what can you do for me?" in r["hermes_sent"]
          and "folder" not in r["hermes_sent"])
    check("the last message carries the address for another computer",
          any_has(to_anna, "GodspeedSetup.exe", "<code>https://github.com/anna/godspeed.git</code>", "--repo https://github.com/anna/godspeed.git"))
    check("it does not send them to set up a browser on their computer",
          not any_has(to_anna, "connect my computer", "connection code", "use a browser on your computer"))
    check("setup is marked done", r["state"].get("done") is True)
    check("the token is in no log", TOKEN not in r["log"] and TOKEN not in r["out"])
    sent_before = len(r["fake"].sent)
    # A restart after it is done: nothing is sent, nothing is asked.
    again = subprocess.run([sys.executable, PROGRAM], env=r["env_extra"], capture_output=True, text=True, timeout=30)
    check("started again once done, it does nothing", again.returncode == 0 and len(r["fake"].sent) == sent_before)


def test_docker_start_link():
    print("== a Docker server with no owner named: only the start link makes an owner")
    def talk(*texts):
        return [{"from": 111, "text": t} for t in texts]
    # 1. No code: a private message, even one waiting from before the start, is not claimed.
    r = scenario_run("no owner named: a message without the code, a backlog message, then the link's code", {
        "users": USERS,
        "start": [{"from": 999, "text": "hi, first!"}, {"from": 999, "text": "/start"},
                  {"from": 999, "text": "/start wrongcode"}, {"from": 111, "text": "/start " + DOCKER_CODE}],
        "rules": [{"when": "Step 1 of 3: connect an AI", "do": [{"from": 111, "press": "openai-codex"}]},
                  {"when": "already have a Mission Control", "do": [{"from": 111, "press": "repo:fresh"}]},
                  {"when": "morning brief", "do": [{"from": 111, "press": "brief:no"}]}]},
        timeout=60, seed_code=False, state={"start_code": DOCKER_CODE})
    check("the stranger's messages, the backlog among them, do not make an owner",
          r["state"].get("owner_id") == 111 and not any_has(r["to"](999), "Hi Eve", "Three short steps"))
    code = r["state"].get("start_code", "")
    check("the code kept in the state is the one the link carries", code == DOCKER_CODE)
    check("the log carries the link with the bot's username and that code, and no token",
          "https://t.me/test_godspeed_bot?start=%s" % code in r["log"] and TOKEN not in r["log"])
    check("the claim worked only with the code in the link's message", r["state"].get("owner_id") == 111)
    check("the setup was handed on to the owner and finished", r["rc"] == 0 and r["state"].get("done") is True)
    r0 = scenario_run("no owner named: a first start makes the code", {"users": USERS, "start": []}, timeout=6, seed_code=False)
    made = r0["state"].get("start_code", "")
    check("a start code is made once and kept in the state", len(made) >= 16 and "?start=%s" % made in r0["log"])
    # 2. Without any right message nobody becomes the owner (the setup keeps waiting).
    r = scenario_run("no owner named: nobody sends the code", {
        "users": USERS, "start": [{"from": 111, "text": "/start"}, {"from": 111, "text": "hello"}]},
        timeout=8, seed_code=False)
    check("with no code sent, nobody is the owner", not r["state"].get("owner_id") and r["rc"] == "timeout")
    check("a non-owner is told where the server's start link is, not about a setup page",
          any_has(r["to"](111), "docker compose logs godspeed | grep t.me", "/start followed by the code")
          and not any_has(r["to"](111), "setup page"))
    # 3. A restart keeps the same code.
    r2 = scenario_run("no owner named: restarted", {"users": USERS, "start": []}, timeout=6,
                      seed_code=False, state={"start_code": "keptCode0123456789abcd"})
    check("a restart prints the same link", "?start=keptCode0123456789abcd" in r2["log"])
    # 4. An owner named still claims as before, with no code.
    r = scenario_run("an owner named claims without a code", {
        "users": USERS, "start": [{"from": 999, "text": "/start"}, {"from": 111, "text": "hi"}],
        "rules": [{"when": "Step 1 of 3: connect an AI", "do": [{"from": 111, "press": "openai-codex"}]},
                  {"when": "already have a Mission Control", "do": [{"from": 111, "press": "repo:fresh"}]},
                  {"when": "morning brief", "do": [{"from": 111, "press": "brief:no"}]}]},
        extra_env={"GODSPEED_TELEGRAM_OWNER": "@Anna"}, timeout=60)
    check("the named owner takes it with any message, and no start link is made",
          r["state"].get("owner_id") == 111 and "start_code" not in r["state"] and "t.me/" not in r["log"])


def test_snags():
    r = scenario_run("every road back: an owner named, a code that ran out, a wrong address, a stop", {
        "users": USERS,
        "start": [{"from": 999, "text": "/start"}, {"from": 111, "text": "/start"}],
        "rules": [
            {"when": "Step 1 of 3: connect an AI", "do": [{"from": 111, "press": "openai-codex"}]},
            {"when": "That code ran out", "do": [{"from": 111, "press": "retry"}]},
            {"when": "already have a Mission Control", "do": [{"from": 111, "press": "repo:have"}]},
            {"when": "Send me its address", "do": [{"from": 111, "text": "github.com/anna/nope"}]},
            {"when": "I cannot open", "do": [{"from": 111, "text": "https://github.com/anna/mission"}]},
            {"when": "morning brief", "do": [{"from": 111, "text": "whatever"}, {"from": 111, "press": "brief:no"}]},
            {"when": "Setup stopped at", "do": [{"from": 111, "press": "setup:retry"}]},
        ]}, extra_env={"GODSPEED_TELEGRAM_OWNER": "@Anna", "FAKE_HERMES_FAIL_FIRST": "1",
                       "FAKE_SETUP_FAIL_FIRST": "1", "FAKE_GH_REPOS": "anna/mission"})
    to_anna, to_eve = r["to"](111), r["to"](999)
    check("it finishes, exit 0", r["rc"] == 0)
    check("the named owner takes it though a stranger wrote first",
          r["state"].get("owner_id") == 111 and to_eve == ["This assistant belongs to someone else."])
    check("a code that ran out offers a new one, and the new one works",
          r["hermes"].count("auth add openai-codex") == 2 and any_has(to_anna, "ChatGPT is connected, and I answered"))
    check("a wrong address is said, and asked again", any_has(to_anna, "I cannot open github.com/anna/nope"))
    check("typing instead of tapping gets a nudge", "Tap one of the buttons above, please." in to_anna)
    check("a stop says where and why", any_has(to_anna, "Setup stopped at", "private GitHub home",
                                               "the private GitHub repository was not created"))
    runs = r["runs"]
    check("Try again runs the installer again, with the same answers",
          len(runs) == 2 and runs[1].get("GODSPEED_REPO") == "https://github.com/anna/mission.git"
          and runs[1].get("KB_MORNING_BRIEF") == "no" and runs[1].get("GODSPEED_INSTALL_COUNT") is None
          and not runs[1].get("KB_REPO_NAME"))
    check("the last message carries the address they gave", any_has(to_anna, "https://github.com/anna/mission.git"))
    check("no brief, no question about the clock", not any_has(to_anna, "Which city do you live in") and "timezone" not in r["hermes"])
    check("after Not now: no hour, language, field or stake question, none of their answers, and no first brief",
          not any_has(to_anna, "At what time should your brief come", "Which language should your brief",
                      "Which field should your brief", "What is at stake for you")
          and all(run.get(k) is None for run in runs for k in ("KB_BRIEF_HOUR", "KB_BRIEF_ZONE", "KB_BRIEF_LANGUAGE",
                                                               "KB_BRIEF_AREA", "KB_BRIEF_STAKE"))
          and not r["brief_sends"])
    check("no brief, no question about the world line, and it is off",
          not any_has(to_anna, "one line about the world") and runs[1].get("KB_OBSERVED_STATE") == "no")
    check("setup is marked done", r["state"].get("done") is True)


def test_found_repo():
    r = scenario_run("a repository called godspeed is already on their GitHub", {
        "users": USERS,
        "start": [{"from": 111, "text": CLAIM}],
        "rules": [
            {"when": "Step 1 of 3: connect an AI", "do": [{"from": 111, "press": "more"}]},
            {"when": "^Which one[?]$", "do": [{"from": 111, "press": "deepseek"}]},
            {"when": "Send me your DeepSeek API key", "do": [{"from": 111, "text": "sk-deepseek-good-0123456789"}]},
            {"when": "Is that your", "do": [{"from": 111, "press": "found:no"}]},
            {"when": "morning brief", "do": [{"from": 111, "press": "brief:yes"}]},
            {"when": "At what time should your brief come", "do": [{"from": 111, "press": "hour:other"}]},
            {"when": "Type the time", "do": [{"from": 111, "text": "half past six"}]},
            {"when": "Write the time like", "do": [{"from": 111, "text": "6.45"}]},
            {"when": "Which city do you live in", "do": [{"from": 111, "text": "Krefeld"}]},
            {"when": "do not know the time zone of Krefeld", "do": [{"from": 111, "text": "Düsseldorf"}]},
            {"when": "Which language should your brief be written in", "do": [{"from": 111, "press": "lang:de"}]},
            {"when": "Which field should your brief bring you the news of", "do": [{"from": 111, "press": "area:skip"}]},
            {"when": "one line about the world", "do": [{"from": 111, "press": "world:no"}]},
        ]}, extra_env={"FAKE_GH_REPOS": "anna/godspeed,anna/godspeed-mission-control"})
    check("it asks whether that one is theirs", any_has(r["to"](111), "anna/godspeed</b> on your GitHub"))
    check("starting fresh picks a name that is free",
          r["runs"] and r["runs"][-1].get("KB_REPO_NAME") == "godspeed-2")
    check("another provider from the longer list, by key, and the key message deleted",
          r["hstate"].get("provider") == "deepseek" and len(r["fake"].deleted) == 1
          and any_has(r["to"](111), "DeepSeek is connected"))
    run = r["runs"][-1] if r["runs"] else {}
    check("another time is typed, a time it cannot read is asked again, and the field is skipped",
          run.get("KB_BRIEF_HOUR") == "06:45" and run.get("KB_BRIEF_LANGUAGE") == "de"
          and run.get("KB_BRIEF_AREA") == "" and run.get("KB_BRIEF_STAKE") == ""
          and not any_has(r["to"](111), "What is at stake for you"))
    check("a town the zone database does not know is said, and the nearest big city is taken",
          any_has(r["to"](111), "I do not know the time zone of Krefeld")
          and any(m["buttons"] == [] for m in r["fake"].sent if "time zone of Krefeld" in m["text"])
          and "config set timezone Europe/Berlin" in r["hermes"])


def test_key_provider():
    good, bad = "sk-or-good-0123456789abcdef", "sk-or-bad-0123456789abcdef"
    r = scenario_run("OpenRouter by key: a short answer, a key that fails, a key that works", {
        "users": USERS,
        "start": [{"from": 111, "text": CLAIM}],
        "rules": [
            {"when": "Step 1 of 3: connect an AI", "do": [{"from": 111, "press": "openrouter"}]},
            {"when": "Send me your OpenRouter API key", "do": [{"from": 111, "text": "short"}]},
            {"when": "does not look like an API key", "do": [{"from": 111, "text": bad}]},
            {"when": "did not answer with that key", "do": [{"from": 111, "text": good}]},
            {"when": "already have a Mission Control", "do": [{"from": 111, "press": "repo:fresh"}]},
            {"when": "morning brief", "do": [{"from": 111, "press": "brief:no"}]},
        ]})
    to_anna = r["to"](111)
    check("it finishes, exit 0", r["rc"] == 0)
    check("no ChatGPT sign-in is started for another provider", "auth add openai-codex" not in r["hermes"])
    check("something that is not a key is said", any_has(to_anna, "That does not look like an API key"))
    check("a key that fails is said, with what the provider answered",
          any_has(to_anna, "OpenRouter did not answer with that key", "Provider said"))
    check("the key that works is kept, with Hermes' default model for OpenRouter",
          r["hstate"].get("provider") == "openrouter" and r["hstate"].get("keys", {}).get("openrouter") == good
          and r["hstate"].get("model") == "z-ai/glm-5.2")
    budgets = r["hstate"].get("proof_max_tokens", [])
    check("every proof question asks for a small output budget, and the budget is lifted afterwards",
          len(budgets) == 2 and all(b and 0 < int(b) <= 1024 for b in budgets) and r["hstate"].get("max_tokens") == "0")
    check("every message with a key is deleted from the chat", len(r["fake"].deleted) == 3)
    check("no key is in the log, the output or any message the bot sent",
          all(k not in r["log"] and k not in r["out"] and not any_has(to_anna, k) for k in (good, bad)))
    check("and no key is on a command line, where the process list shows it",
          all(k not in r["hermes"] for k in (good, bad)))
    check("the installer's own ChatGPT sign-in is skipped", r["runs"] and r["runs"][-1].get("KB_SIGNIN_SKIP") == "1")


def test_scenario_key_model():
    model = "anthropic/claude-haiku-5.5"
    r = scenario_run("the scenario's configured model is installed before its key is checked", {
        "users": USERS,
        "start": [{"from": 111, "text": CLAIM}],
        "rules": [
            {"when": "Step 1 of 3: connect an AI", "do": [{"from": 111, "press": "openrouter"}]},
            {"when": "Send me your OpenRouter API key", "do": [{"from": 111, "text": "sk-or-good-0123456789abcdef"}]},
            {"when": "already have a Mission Control", "do": [{"from": 111, "press": "repo:fresh"}]},
            {"when": "morning brief", "do": [{"from": 111, "press": "brief:no"}]},
        ]}, extra_env={"GODSPEED_TG_MODEL": model})
    check("the scenario model, rather than the provider default, is installed before the key check",
          r["rc"] == 0 and r["hstate"].get("provider") == "openrouter" and r["hstate"].get("model") == model)


def test_model_write_failures():
    for setting in ("model.provider", "model.default"):
        m = load("tg_setup_model_write_%s" % setting.rsplit(".", 1)[1], PROGRAM)
        proofs = []

        def fake_run(command, **_):
            args = command[len(m.HERMES):]
            if args[:3] == ["config", "set", setting]:
                return 1, "refused"
            return 0, ""

        def stale_provider_proof():
            proofs.append(True)
            return True, ""

        m.run = fake_run
        m.proof = stale_provider_proof
        result = m.check_key("openrouter", "sk-or-good-0123456789abcdef", "anthropic/claude-haiku-5.5")
        check("a failed %s write stops before a stale provider can prove the key" % setting,
              result == (False, "the assistant model settings could not be stored") and not proofs)


def test_chatgpt_model_write_failure():
    m = load("tg_setup_chatgpt_model_write", PROGRAM)
    proofs = []

    class Chat:
        def working(self, action):
            return action()

        def ask(self, *_):
            return "brain:other"

    m.chatgpt_done = lambda: True
    m.codex_models = lambda: ["gpt-5.6-terra"]
    m.use_model = lambda *_: False

    def stale_provider_proof():
        proofs.append(True)
        return True, ""

    m.proof = stale_provider_proof
    check("a failed ChatGPT model write cannot prove a stale configuration",
          m.brain_chatgpt(Chat()) is False and not proofs)


CODE = "fictionalStartCode0123456789abcd"
ONE_CLICK = {"GODSPEED_TG_FLOW": "notebook", "GODSPEED_TELEGRAM_START_CODE": CODE}
NOTEBOOK = "https://203-0-113-7.sslip.io/dashboard"
AI_ASK = "<b>Connect an AI.</b> I need an AI service to do my thinking"
FIRST_ASK = "One more question: is this your first Godspeed Mission Control?"
SETTING_UP = "Thanks! I am setting everything up now. This takes a minute or two, and I write to you as soon as I am ready."
INVITE = ("In about ten minutes I will write to you here so you can tell me a little about yourself and what you "
          "want help with. No rush, answer whenever you like. Or start right now: send me the word context.")
NO_CONTEXT_QUESTIONS = ("Which city", "Tell me a little about yourself", "Last question", "your briefing", "your goal")


def test_key_message_deleted_or_not():
    print("== the message that holds a key: said as it is")
    m = load("tg_setup_key_delete", PROGRAM)
    key = "sk-or-fictional-key-0123456789"

    class Chat:
        def __init__(self, deleted):
            self.deleted, self.said = deleted, []

        def ask(self, prompt, buttons, free_text=False):
            return key

        def delete_last_text(self):
            return self.deleted

        def send(self, text, buttons=None):
            self.said.append(text)

        def working(self, fn, *args):
            return True, ""

    for name, ask_for_key in (("the AI", lambda c: m.brain_key(c, "openrouter")), ("the backup AI", lambda c: m.backup_key(c, "openrouter"))):
        with patch.object(m, "check_key", lambda *a, **k: (True, "")), patch.object(m, "backup_try", lambda *a, **k: (True, "")):
            gone, kept = Chat(True), Chat(False)
            ask_for_key(gone)
            ask_for_key(kept)
        check("%s: a message that was deleted is said to be deleted" % name, gone.said[0].startswith("Thanks, I deleted your message."))
        check("%s: a message that could not be deleted is not called deleted, and the reader is asked to delete it" % name,
              "I deleted" not in kept.said[0] and "could not delete your message" in kept.said[0] and "please delete it yourself" in kept.said[0])
    # The chat's own method says False when Telegram refused, and when there was nothing to delete.
    c = m.Chat({"chat_id": 1})
    check("nothing to delete is False", c.delete_last_text() is False)
    c.last_text_id = 7
    with patch.object(m, "tg", side_effect=m.TelegramError("refused", 400)):
        check("a refused deletion is False and forgets the message", c.delete_last_text() is False and c.last_text_id is None)
    c.last_text_id = 8
    with patch.object(m, "tg", return_value=True):
        check("an accepted deletion is True", c.delete_last_text() is True)


def test_one_click_names():
    print("== the browser's time zone")
    m = load("tg_setup_names", PROGRAM)
    check("only a city's zone from the browser is used, never UTC or something made up",
          [m.browser_zone(x) for x in ("Europe/Vienna", "America/Argentina/Buenos_Aires", "UTC", "Etc/GMT+1", "",
                                       "Europe/Nowhere" if have_zones() else "Moon/Base", "../../etc")] ==
          ["Europe/Vienna", "America/Argentina/Buenos_Aires", None, None, None, None, None])


def gh_untouched(r):
    return r["gh"] == "" and not any_has(r["to"](111), "github.com/login/device")


def typing_between(r, start, end):
    return [a for a in r["fake"].actions if a["chat_id"] == 111 and a["action"] == "typing" and start <= a["t"] <= end]


def test_one_click_happy():
    r = scenario_run("the one-click server: the link's code, an AI, first or not, and that is all", {
        "users": USERS,
        "start": [{"from": 999, "text": "/start"}, {"from": 999, "text": "/start guessed"},
                  {"from": 111, "text": "/start " + CODE}],
        "rules": [
            {"when": "Hi Anna", "do": [{"from": 999, "text": "/start " + CODE}]},
            {"when": AI_ASK, "do": [{"from": 111, "press": "openai-codex"}]},
            {"when": FIRST_ASK, "do": [{"from": 111, "press": "have:no"}]},
            # Writing while it sets up: answered once, however often.
            {"when": "setting everything up now", "do": [{"from": 111, "text": "are you there?", "after": 1},
                                                         {"from": 111, "text": "hello??", "after": 2}]},
        ]}, extra_env=dict(ONE_CLICK, GODSPEED_REVISION=REVISION, GODSPEED_TG_BROWSER_TZ="Europe/Vienna",
                           GODSPEED_TG_NOTEBOOK_URL=NOTEBOOK, FAKE_FINISH_SECONDS="9"),
        prepare=backed_up)
    to_anna, to_eve = r["to"](111), r["to"](999)
    check("it finishes, exit 0", r["rc"] == 0)
    check("only the link's code takes the bot", r["state"].get("owner_id") == 111 and r["state"].get("bot_id") == 42)
    check("before that, a Start without the code is told to send the message the setup page shows",
          sum("send me the message shown on your Godspeed setup page. It starts with /start" in t for t in to_eve) == 1)
    check("the code works once: after the owner, the same link is refused",
          to_eve[-1:] == ["This assistant belongs to someone else."])
    welcome = next((t for t in to_anna if "Hi Anna" in t), "")
    check("the welcome says: the technical part now, about five minutes, getting to know you afterwards",
          "First the technical part, about five minutes: you connect me to an AI, such as ChatGPT or Claude." in welcome
          and "Getting to know you comes afterwards, in a short chat of its own, whenever you like." in welcome
          and "From now on I answer only you." in welcome and "Step" not in welcome and "GitHub" not in welcome)
    check("the AI question has no step number left over", any_has(to_anna, AI_ASK) and not any_has(to_anna, " of 2", " of 3"))
    check("no city, nothing about them and no goal is asked here",
          not any(any_has(to_anna, q) for q in NO_CONTEXT_QUESTIONS))
    check("a first Mission Control never signs in to GitHub, and nothing asks it", gh_untouched(r) and r["connect"] == [])
    first_q = next((m for m in r["fake"].sent if FIRST_ASK in m["text"]), {})
    check("the one question after the AI is one tap: first, or bring in the one on GitHub",
          [button["label"] for button in first_q.get("buttons", [])] == ["Yes, it is my first", "No, bring in the one I have on GitHub"])
    at = next((i for i, t in enumerate(to_anna) if FIRST_ASK in t), -2)
    check("right after the last answer it says it is setting everything up", to_anna[at + 1:at + 2] == [SETTING_UP])
    fin = r["finish"]
    check("the browser's time zone is filed silently, with their name for the later chat, and no key",
          len(fin) == 1 and fin[0]["input"] == {"timezone": "Europe/Vienna", "timezone_from": "browser", "joined": False,
                                                "owner_name": "Anna"}
          and fin[0]["token"] is None and fin[0]["code"] is None)
    run = fin[0] if fin else {"started": 0, "ended": 0}
    check("Telegram shows it typing all through the minute that takes",
          len(typing_between(r, run["started"], run["ended"])) >= 2)
    check("a message written meanwhile is answered once",
          sum(t == "Still working on it. This can take a few minutes; I write to you when I am done." for t in to_anna) == 1)
    check("the bot goes to Hermes, and Hermes' clock is the browser's",
          "TELEGRAM_BOT_TOKEN=%s" % TOKEN in r["env"] and "TELEGRAM_ALLOWED_USERS=111" in r["env"]
          and "config set timezone Europe/Vienna" in r["hermes"])
    check("the gateway is left to the container's supervisor", "gateway" not in r["hermes"])
    last = r["hermes_sent"]
    check("the last message names both places, the notebook's address and how to sign in there",
          "Your Godspeed Mission Control is ready. You can reach me in two places" in last
          and "1. Here in Telegram, from anywhere." in last and NOTEBOOK in last
          and "Sign in with the username and password you chose when you set up this server" in last)
    check("and that it writes in about ten minutes to get to know them, or now with the word context, and no folder",
          INVITE in last and "folder" not in last.lower())
    check("setup is marked done", r["state"].get("done") is True)
    check("neither the key nor the start code is in any log",
          all(x not in r["log"] and x not in r["out"] for x in (TOKEN, CODE)))
    # The promoted version: the release marked Latest and beta's install-godspeed.sh, never the
    # build commit (GODSPEED_REVISION) whose own installers/ folder still held the previous product.
    check("another computer is sent to the promoted installers, not the build commit",
          any_has(to_anna, "releases/latest/download/GodspeedSetup.exe",
                  "/beta/install-godspeed.sh",
                  "--repo https://github.com/anna/notebook.git")
          and not any_has(to_anna, REVISION)
          and not any_has(to_anna, "Same folder"))


REVISION = "0123456789abcdef0123456789abcdef01234567"


def backed_up(workspace):
    """The notebook's folder already has its backup on GitHub."""
    subprocess.run(["git", "init", "-q", workspace], check=True)
    subprocess.run(["git", "-C", workspace, "remote", "add", "origin", "https://github.com/anna/notebook.git"], check=True)


def check_retry_typing(r):
    fake, attempts = r["fake"], r["finish"]
    stop = next((m for m in fake.sent
                 if m["chat_id"] == 111 and "I could not finish the setup" in m["text"]), None)
    tap = next((p for p in fake.callback_presses
                if stop and p["chat_id"] == 111 and p["message_id"] == stop["message_id"]), None)
    typing = [a["monotonic_ns"] for a in fake.actions if a["chat_id"] == 111 and a["action"] == "typing"]
    events = [(t, "typing") for t in typing]
    for n, attempt in enumerate(attempts, 1):
        events.extend([(attempt["start_ns"], "filing %d starts" % n),
                       (attempt["end_ns"], "filing %d ends" % n)])
    if stop:
        events.append((stop["monotonic_ns"], "stop message"))
    if tap:
        events.append((tap["monotonic_ns"], "Try again tapped"))
    if events:
        first = min(t for t, _ in events)
        print("  Bot API and filing order (seconds): " + ", ".join(
            "%.3f %s" % ((t - first) / 1e9, label) for t, label in sorted(events)))

    ordered = (stop and tap and len(attempts) == 2
               and attempts[0]["end_ns"] < stop["monotonic_ns"] < tap["monotonic_ns"] < attempts[1]["start_ns"])
    check("the stopped attempt, stop message, Retry tap and second attempt are observed in order", ordered)
    if not ordered:
        return
    paused = any(stop["monotonic_ns"] <= t < tap["monotonic_ns"] for t in typing)
    # Retry can start typing before the filing subprocess starts. Typing after filing
    # ends could instead belong to the handover, which has its own typing indicator.
    retried = any(tap["monotonic_ns"] <= t <= attempts[1]["end_ns"] for t in typing)
    check("no typing while it waits for the person to tap Try again", not paused)
    check("typing resumes while it retries filing the answers", retried)

    # Keep the previous window for diagnosis only, so a scheduling race is visible in the log.
    legacy_pause = bool(typing_between(r, stop["t"] + 1, attempts[1]["started"] - 0.5))
    legacy_retry = bool(typing_between(r, attempts[1]["started"] - 1.5, r["ended"]))
    if (legacy_pause, legacy_retry) != (paused, retried):
        print("  Old observation window disagrees (pause typing: %s, retry typing: %s)" %
              (legacy_pause, legacy_retry))


def test_one_click_snags():
    r = scenario_run("the one-click server: Start without the link, a key, no time zone from the browser, a stop", {
        "users": USERS,
        "start": [{"from": 111, "text": "/start"}],
        "rules": [
            {"when": "send me the message shown on your Godspeed setup page", "do": [{"from": 111, "text": "/start " + CODE}]},
            {"when": AI_ASK, "do": [{"from": 111, "press": "openrouter"}]},
            {"when": "Send me your OpenRouter API key", "do": [{"from": 111, "text": "sk-or-good-0123456789abcdef"}]},
            {"when": FIRST_ASK, "do": [{"from": 111, "text": "Yes, it is my first"}]},
            # The person takes ten seconds to tap Try again; nothing is "typing" while it waits for them.
            {"when": "I could not finish the setup", "do": [{"from": 111, "press": "finish:retry", "after": 10}]},
        ]}, extra_env=dict(ONE_CLICK, FAKE_FINISH_FAIL_FIRST="1"), timeout=180)
    to_anna = r["to"](111)
    check("it finishes, exit 0", r["rc"] == 0)
    check("Start without the link gets the hint, and the message from the page then works", r["state"].get("owner_id") == 111)
    fin = r["finish"]
    check("with no time zone from the browser none is filed or asked; the later chat asks the city",
          len(fin) == 2 and fin[1]["input"]["timezone"] is None and fin[1]["input"]["timezone_from"] is None
          and not any_has(to_anna, "Which city") and "timezone" not in r["hermes"])
    check("a stop is said with its reason, and Try again files the answers",
          any_has(to_anna, "I could not finish the setup", "The notebook folder is busy right now")
          and len(fin) == 2 and fin[0]["input"] == fin[1]["input"])
    check_retry_typing(r)
    check("a restart of the filing does not thank them twice",
          sum(t.startswith("Thanks! I am setting everything up now") for t in to_anna) == 1)
    check("without the server's address, the last message says where it is in words, and still invites them",
          "In your notebook, in your web browser, at the same address where you set up this server" in r["hermes_sent"]
          and INVITE in r["hermes_sent"] and "folder" not in r["hermes_sent"].lower())
    check("setup is marked done", r["state"].get("done") is True)


def test_one_click_existing():
    r = scenario_run("the one-click server: a Mission Control already on GitHub is brought in", {
        "users": USERS,
        "start": [{"from": 111, "text": "/start " + CODE}],
        "rules": [
            {"when": AI_ASK, "do": [{"from": 111, "press": "openai-codex"}]},
            {"when": FIRST_ASK, "do": [{"from": 111, "press": "have:yes"}]},
            {"when": "Send me its address", "do": [{"from": 111, "text": "github.com/anna/nope"}]},
            {"when": "I cannot open", "do": [{"from": 111, "text": "https://github.com/anna/mission"}]},
            {"when": "I could not connect", "do": [{"from": 111, "press": "join:retry"}]},
        ]}, extra_env=dict(ONE_CLICK, FAKE_GH_REPOS="anna/mission", FAKE_CONNECT_FAIL_FIRST="1",
                           GODSPEED_TG_BROWSER_TZ="Europe/London", GODSPEED_TG_NOTEBOOK_URL=NOTEBOOK), prepare=backed_up)
    to_anna = r["to"](111)
    first = next((i for i, t in enumerate(to_anna) if FIRST_ASK in t), -1)
    check("it finishes, exit 0", r["rc"] == 0)
    check("only bringing one in signs in to GitHub, after that answer, and git is set up",
          0 < first < next((i for i, t in enumerate(to_anna) if "github.com/login/device" in t), -1)
          and any_has(to_anna[first:], "To bring in your Mission Control, I sign in to GitHub with you")
          and any_has(to_anna, "GitHub is connected as anna") and "auth login" in r["gh"] and "auth setup-git" in r["gh"]
          and not any_has(to_anna, "No GitHub account yet"))
    check("an address it cannot open is said, and asked again", any_has(to_anna, "I cannot open github.com/anna/nope"))
    check("a refusal is said with its reason, and Try again connects",
          any_has(to_anna, "I could not connect <b>anna/mission</b>", "publicly readable")
          and [c["input"] for c in r["connect"]] == [{"repository": "https://github.com/anna/mission.git"}] * 2
          and all(c["token"] is None for c in r["connect"]))
    check("one plain sentence says it is connected and knows them already",
          any_has(to_anna, "Your Mission Control from GitHub is connected and its pages are here. It knows you already."))
    check("nothing about them is asked", not any(any_has(to_anna, q) for q in NO_CONTEXT_QUESTIONS))
    fin = r["finish"]
    check("the browser's clock goes to the notebook, marked as brought in",
          len(fin) == 1 and fin[0]["input"] == {"timezone": "Europe/London", "timezone_from": "browser", "joined": True,
                                                "owner_name": "Anna"})
    check("its last message has no invitation to tell it about themselves, since it knows them",
          NOTEBOOK in r["hermes_sent"] and "Try it now: open your notebook and ask me something." in r["hermes_sent"]
          and "ten minutes" not in r["hermes_sent"] and "context" not in r["hermes_sent"])
    check("it does not offer to install itself on the computer that already has it",
          not any_has(to_anna, "Want me on your computer too"))
    check("setup is marked done", r["state"].get("done") is True and r["state"].get("existing") == "anna/mission")


def test_one_click_old_state():
    # What the version before the split had kept when it stopped: the city given in the chat, what
    # they said about themselves and their goal, the filing not done yet.
    old = {"bot_id": 42, "owner_id": 111, "chat_id": 111, "owner_name": "Anna", "offset": 1, "brain": "openai-codex",
           "brain_ok": True, "login": "anna", "existing": "", "tz": "Europe/London", "briefing": "what-my-ai-knew.md",
           "goal": "Bake on Sundays."}
    r = scenario_run("the one-click server: restarted with the answers an earlier version had asked", {
        "users": USERS, "start": [], "rules": []}, extra_env=dict(ONE_CLICK, GODSPEED_TG_BROWSER_TZ="Europe/Vienna"), state=old)
    to_anna = r["to"](111)
    check("it picks up where it was, asks nothing more, and finishes",
          r["rc"] == 0 and r["state"].get("done") is True and to_anna[:1] == ["I restarted, and I am picking up where we were."]
          and not any(any_has(to_anna, q) for q in NO_CONTEXT_QUESTIONS) and not any_has(to_anna, FIRST_ASK))
    check("what they had answered is all filed, their own city over the browser's",
          r["finish"] and r["finish"][0]["input"] == {"timezone": "Europe/London", "timezone_from": "answer", "joined": False,
                                                      "owner_name": "Anna", "goal": "Bake on Sundays.",
                                                      "about": "what-my-ai-knew.md"}
          and "config set timezone Europe/London" in r["hermes"])
    old = {"bot_id": 42, "owner_id": 111, "chat_id": 111, "owner_name": "Anna", "offset": 1,
           "brain": "openrouter", "brain_ok": True, "login": "anna"}
    r = scenario_run("the one-click server: restarted right after an earlier version's GitHub sign-in", {
        "users": USERS, "start": [],
        "rules": [{"when": FIRST_ASK, "do": [{"from": 111, "press": "have:no"}]}]},
        extra_env=ONE_CLICK, state=old)
    check("it asks the one question, never signs in again, and finishes",
          r["rc"] == 0 and r["state"].get("done") is True and gh_untouched(r) and len(r["finish"]) == 1
          and INVITE in r["hermes_sent"])


def links_for(env):
    """WINDOWS_EXE and ONE_LINER the program computes for a given environment (offline)."""
    keys = ("GODSPEED_TG_FLOW", "GODSPEED_REVISION", "GODSPEED_INSTALLER_REF")
    old = {k: os.environ.get(k) for k in keys}
    try:
        for k in keys:
            os.environ.pop(k, None)
        os.environ.update({k: v for k, v in env.items() if v is not None})
        m = load("tg_links_%d" % time.time_ns(), PROGRAM)
        return m.WINDOWS_EXE, m.ONE_LINER
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


# The Windows link: the release marked Latest, which only a promotion moves.
LATEST_EXE = ("https://github.com/MichaelZelbel/godspeed-mission-control"
              "/releases/latest/download/GodspeedSetup.exe")


def test_one_click_links():
    print("== the install links for another computer name the promoted version, not the build commit")
    build = REVISION  # the image's GODSPEED_REVISION, the commit it was built from
    # Default: the public stage, beta, which holds the version the maintainer promoted.
    exe, sh = links_for({"GODSPEED_TG_FLOW": "notebook", "GODSPEED_REVISION": build})
    check("notebook default: the release marked Latest and beta's install-godspeed.sh",
          exe == LATEST_EXE and sh.endswith("/beta/install-godspeed.sh")
          and build not in exe and build not in sh)
    # A deployment may pin a release tag or a known-good commit; the build commit stays unused.
    exe, sh = links_for({"GODSPEED_TG_FLOW": "notebook", "GODSPEED_REVISION": build, "GODSPEED_INSTALLER_REF": "v2.6.0"})
    check("a pinned installer ref is honoured for the one-liner, and the Windows link stays Latest",
          sh.endswith("/v2.6.0/install-godspeed.sh") and exe == LATEST_EXE
          and build not in exe and build not in sh)
    # A ref that tries to climb out of the repository is refused and falls back to beta.
    exe, sh = links_for({"GODSPEED_TG_FLOW": "notebook", "GODSPEED_INSTALLER_REF": "../../etc/passwd"})
    check("a ref that tries to climb out is refused and falls back to beta",
          sh.endswith("/beta/install-godspeed.sh") and exe == LATEST_EXE
          and ".." not in exe and ".." not in sh)
    # The plain terminal flow hands out the same promoted pair.
    exe, sh = links_for({})
    check("the plain (non-notebook) flow: the release asset and beta",
          exe == LATEST_EXE and sh.endswith("/beta/install-godspeed.sh"))


# --- The backup AI chat (GODSPEED_TG_FLOW=backup), after /backupai on the one-click server ---------
# A stand-in for notebook/scripts/backup-ai.mjs: the main AI and the backup in a file, a check that
# fails for a key with "bad" in it (and for ChatGPT models other than FAKE_CODEX_OK), and a record of
# every call with its words, so a key on a command line would show.
FAKE_BACKUP = r'''
import json, os, sys
d = os.environ["FAKE_DIR"]; a = sys.argv[1:]
f = os.path.join(d, "backup-state.json")
st = json.load(open(f)) if os.path.exists(f) else {"main": {"provider": "openai-codex", "model": "gpt-plan"}, "backup": None}
text = sys.stdin.read()
open(os.path.join(d, "backup-calls"), "a").write(" ".join(a) + "\n")
def save(): json.dump(st, open(f, "w"))
def out(v): print("(node:1) ExperimentalWarning: noise before the answer", file=sys.stderr); print(json.dumps(v))
if a == ["show"]:
    b = st["backup"]
    out({"main": st["main"], "configured": bool(b), "backup": b and {k: b[k] for k in ("provider", "model")}}); sys.exit(0)
if a == ["check"]:
    e = json.loads(text) if text.strip() else st["backup"]
    if e["provider"] == "openai-codex":
        ok = os.path.exists(os.path.join(d, "chatgpt-signed-in")) and e["model"] in os.environ.get("FAKE_CODEX_OK", "gpt-5.6-terra").split(",")
    else:
        ok = "bad" not in e.get("api_key", "bad")
    out({"ok": True} if ok else {"ok": False, "error": "The AI account needs to be signed in again, or its key was refused."}); sys.exit(0 if ok else 1)
if a == ["set"]:
    st["backup"] = json.loads(text); save(); out({"configured": True, "backup": {"provider": st["backup"]["provider"]}}); sys.exit(0)
if a == ["remove"]:
    st["backup"] = None; save(); out({"removed": True, "configured": False}); sys.exit(0)
sys.exit(2)
'''
BACKUP_ASK = "Which one do you want as your backup?"


def backup_run(name, rules, backup_state=None, extra=None, timeout=90):
    def prepare(workspace):
        fakes = os.path.join(os.path.dirname(workspace), "fake")
        with open(os.path.join(fakes, "backup.py"), "w") as f:
            f.write(FAKE_BACKUP)
        if backup_state is not None:
            with open(os.path.join(fakes, "backup-state.json"), "w") as f:
                json.dump(backup_state, f)
    py = shlex.quote(fwd(sys.executable))
    env = {"GODSPEED_TG_FLOW": "backup", "GODSPEED_TG_REQUEST": "fictional0request",
           "GODSPEED_TG_OWNER_ID": "111", "GODSPEED_TG_CHAT_ID": "111", "GODSPEED_TG_OWNER_NAME": "Anna",
           # The fake lives in the run's own folder, which only FAKE_DIR names.
           "GODSPEED_TG_BACKUP": "%s -c %s" % (py, shlex.quote(
               "import os,runpy,sys;sys.argv=['backup.py']+sys.argv[1:];"
               "runpy.run_path(os.path.join(os.environ['FAKE_DIR'],'backup.py'),run_name='__main__')"))}
    env.update(extra or {})
    # The reader's /backupai is still unread when the chat starts: the gateway had it.
    r = scenario_run(name, {"users": USERS, "start": [{"from": 111, "text": "/backupai"}], "rules": rules},
                     extra_env=env, prepare=prepare, timeout=timeout)
    r["backup_calls"] = open(os.path.join(r["fakes"], "backup-calls")).read() if os.path.exists(os.path.join(r["fakes"], "backup-calls")) else ""
    try:
        r["backup_state"] = json.load(open(os.path.join(r["fakes"], "backup-state.json")))
    except (OSError, ValueError):
        r["backup_state"] = {}
    return r


def test_backup_key():
    good, bad = "sk-or-backup-good-0123456789", "sk-or-backup-bad-0123456789"
    r = backup_run("/backupai: the main setup's own choices, a backup by key, tried before it is saved, the main AI untouched", [
        {"when": BACKUP_ASK, "do": [{"from": 111, "press": "openai-codex"}]},
        {"when": "That is the service your main AI uses already", "do": [{"from": 111, "press": "openrouter"}]},
        {"when": "Send me your OpenRouter API key", "do": [{"from": 111, "text": bad}]},
        {"when": "did not answer with that key", "do": [{"from": 111, "text": good}]},
    ], extra={"GODSPEED_TG_MODEL": "anthropic/claude-haiku-5.5"})
    to_anna = r["to"](111)
    check("it finishes and says the chat is done for this request", r["rc"] == 0 and r["state"].get("done") is True
          and r["state"].get("request") == "fictional0request")
    check("it explains what a backup is, naming the main AI", any_has(to_anna, "<b>Backup AI.</b>", "your main AI, ChatGPT, fails"))
    asked = next((m for m in r["fake"].sent if BACKUP_ASK in m["text"]), {"buttons": []})
    main_setup = load("tg_setup_backup_list", PROGRAM)
    check("it offers exactly the main setup's choices, with their labels, and Not now",
          [button["callback"] for button in asked["buttons"]] == [s for s, _ in main_setup.TOP_BRAINS] + ["more", "backup:none"]
          and [button["label"] for button in asked["buttons"]] == [l for _, l in main_setup.TOP_BRAINS] + ["Another provider", "Not now"])
    check("the main AI's own service is answered in plain words, and asked again",
          any_has(to_anna, "That is the service your main AI uses already. A backup steps in when the main AI fails"))
    check("the /backupai the gateway had read is not taken for an answer", not any_has(to_anna, "Tap one of the buttons"))
    check("a key that does not answer is said and not saved; the one that answers is saved with OpenRouter's default model",
          any_has(to_anna, "OpenRouter did not answer with that key")
          and r["backup_state"].get("backup") == {"provider": "openrouter", "model": "z-ai/glm-5.2", "api_key": good})
    check("both messages with a key are deleted from the chat", len(r["fake"].deleted) == 2)
    check("no key is in the log, the output, any message or on a command line",
          all(k not in r["log"] and k not in r["out"] and not any_has(to_anna, k) and k not in r["backup_calls"] for k in (good, bad)))
    check("the main AI is not touched", "config set model" not in r["hermes"] and "auth add" not in r["hermes"])
    check("it says the backup works, and that the chat is back to normal",
          any_has(to_anna, "OpenRouter is your backup AI now", "only when ChatGPT fails") and to_anna[-1] == "Back to normal: write to me as usual.")


def test_backup_chatgpt_and_remove():
    r = backup_run("/backupai: a ChatGPT plan as the backup, signed in by code, the first model that answers",
                   [{"when": BACKUP_ASK, "do": [{"from": 111, "press": "openai-codex"}]}],
                   backup_state={"main": {"provider": "openrouter", "model": "z-ai/glm-5.2"}, "backup": None})
    to_anna = r["to"](111)
    check("the sign-in code reaches the chat and the plan's model that answers is saved",
          r["rc"] == 0 and any_has(to_anna, "ABCD-12345") and r["backup_state"].get("backup") == {"provider": "openai-codex", "model": "gpt-5.6-terra"})
    check("it is a sign-in only: ChatGPT does not become the main AI", "config set model" not in r["hermes"])
    have = {"main": {"provider": "openai-codex", "model": "gpt-plan"}, "backup": {"provider": "anthropic", "model": "claude-fictional"}}
    r = backup_run("/backupai with a backup already: remove it", [{"when": "Your backup AI now is Claude", "do": [{"from": 111, "press": "backup:remove"}]}],
                   backup_state=have)
    check("removing it is said and done", r["rc"] == 0 and r["backup_state"].get("backup") is None
          and any_has(r["to"](111), "you have no backup AI now"))
    r = backup_run("/backupai with a backup already: keep it", [{"when": "Your backup AI now is Claude", "do": [{"from": 111, "press": "backup:keep"}]}],
                   backup_state=have)
    check("keeping it changes nothing", r["rc"] == 0 and r["backup_state"].get("backup") == have["backup"]
          and "set" not in r["backup_calls"].split() and any_has(r["to"](111), "Nothing changed: Claude stays your backup AI."))


def test_backup_time_up():
    r = backup_run("/backupai and then no answer: the bot goes back to the assistant", [],
                   extra={"GODSPEED_TG_BACKUP_MINUTES": "0.05"}, timeout=60)
    to_anna = r["to"](111)
    check("it hands the chat back on its own, nothing changed", r["rc"] == 0 and r["state"].get("done") is True
          and any_has(to_anna, "I am handing the chat back now; nothing changed.") and r["backup_state"].get("backup") is None)
    r = scenario_run("a backup chat started without its owner hands the bot back at once", {"users": USERS, "start": []},
                     extra_env={"GODSPEED_TG_FLOW": "backup", "GODSPEED_TG_REQUEST": "x", "GODSPEED_TG_BACKUP": "true"}, timeout=30)
    check("nothing is asked and it is done", r["rc"] == 0 and r["state"].get("done") is True and not r["fake"].sent)


def test_nothing_to_do():
    r = scenario_run("a token Telegram refuses", {"users": USERS, "start": []},
                     extra_env={"GODSPEED_TELEGRAM_TOKEN": "123:wrong"}, timeout=30)
    check("it stops at once and says why in the log", r["rc"] == 0 and "does not accept" in r["log"])
    check("and the wrong token is in no log", "123:wrong" not in r["log"])
    r = scenario_run("the terminal setup connected Telegram already", {"users": USERS, "start": [{"from": 111, "text": "hi"}]},
                     env_file="TELEGRAM_BOT_TOKEN=999:other\nTELEGRAM_ALLOWED_USERS=5\n", timeout=30)
    check("it stays out of the gateway's way", r["rc"] == 0 and r["fake"].calls.get("getUpdates", 0) == 0
          and "stays out of its way" in r["log"])


def test_fake_api_evidence():
    token = "123:record-token"
    fk = fake_telegram.Fake(token, {"users": USERS})
    srv = fake_telegram.serve(fk)
    api = "http://127.0.0.1:%d" % srv.server_address[1]
    try:
        def call(path, body):
            req = urllib.request.Request(api + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
            return urllib.request.urlopen(req).read()
        call("/bot%s/sendMessage" % token, {"chat_id": 111, "text": "private setup key", "reply_markup": {"inline_keyboard": [[{"text": "No", "callback_data": "no"}, {"text": "Yes", "callback_data": "yes"}]]}})
        with fk.cv:
            fk.act({"from": 111, "press": "yes"})
        call("/bot%s/getUpdates" % token, {"offset": 1})
        try:
            call("/botwrong/getMe", {})
        except urllib.error.HTTPError as error:
            check("the fake API refuses a wrong token", error.code == 401)
        record = json.dumps({"requests": fk.requests, "sent": fk.sent})
        check("the fake API records ordered authorized and refused requests without token or text",
              [r["method"] for r in fk.requests] == ["sendMessage", "getUpdates", "getMe"]
              and [r["authorized"] for r in fk.requests] == [True, True, False]
              and token not in record and "private setup key" not in json.dumps(fk.requests))
        check("the fake API keeps callback updates and each message button's label with its callback",
              fk.updates and fk.sent[0]["buttons"] == [{"label": "No", "callback": "no"}, {"label": "Yes", "callback": "yes"}])
        call("/bot%s/sendMessage" % token, {"chat_id": 111, "text": "pick one", "reply_markup": {"keyboard": [[{"text": "1: first"}], ["2: second"]], "one_time_keyboard": True}})
        check("the fake API keeps a reply keyboard's button texts, and only on the message that carried one",
              fk.sent[1]["keyboard"] == [["1: first"], ["2: second"]] and "keyboard" not in fk.sent[0])
    finally:
        srv.shutdown()


def test_fake_api_record_is_atomic():
    token = "123:atomic-record-token"
    with tempfile.TemporaryDirectory() as d:
        record = os.path.join(d, "record.json")
        fk = fake_telegram.Fake(token, {"users": USERS}, record)
        fk.save()
        srv = fake_telegram.serve(fk)
        api = "http://127.0.0.1:%d" % srv.server_address[1]
        try:
            def call():
                req = urllib.request.Request(api + "/bot%s/getMe" % token, data=b"{}", headers={"Content-Type": "application/json"})
                return urllib.request.urlopen(req).read()
            with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
                futures = [pool.submit(call) for _ in range(80)]
                while any(not future.done() for future in futures):
                    with open(record, encoding="utf-8") as f:
                        json.load(f)
                for future in futures:
                    future.result()
            with open(record, encoding="utf-8") as f:
                saved = json.load(f)
            check("the fake API atomically publishes every concurrent request", len(saved["requests"]) == 80)
        finally:
            srv.shutdown()


def test_fake_api_refuses_sends():
    token = "123:refuse-token"
    with tempfile.TemporaryDirectory() as d:
        refuse = os.path.join(d, "refuse.json")
        fk = fake_telegram.Fake(token, {"users": USERS}, None, refuse)
        srv = fake_telegram.serve(fk)
        api = "http://127.0.0.1:%d" % srv.server_address[1]
        try:
            def send(chat, text):
                req = urllib.request.Request(api + "/bot%s/sendMessage" % token,
                                             data=json.dumps({"chat_id": chat, "text": text}).encode(),
                                             headers={"Content-Type": "application/json"})
                try:
                    with urllib.request.urlopen(req) as r:
                        return r.status, json.loads(r.read())
                except urllib.error.HTTPError as error:
                    return error.code, json.loads(error.read())
            check("with no refuse file every send is delivered", send(111, "one")[0] == 200)
            with open(refuse, "w", encoding="utf-8") as f:
                json.dump({"method": "sendMessage", "chat": 111, "times": 2, "code": 403,
                           "description": "Forbidden: bot was blocked by the user"}, f)
            code, body = send(111, "two")
            check("the first send to the owner is refused with the file's error",
                  code == 403 and body == {"ok": False, "error_code": 403, "description": "Forbidden: bot was blocked by the user"})
            check("a send to another chat is delivered while the owner's are refused", send(222, "other")[0] == 200)
            check("the second send to the owner is refused", send(111, "three")[0] == 403)
            code, body = send(111, "four")
            check("the third send to the owner is delivered", code == 200 and body["ok"] is True)
            check("a refused send is not kept as sent, and is kept as refused",
                  [m["text"] for m in fk.sent] == ["one", "other", "four"]
                  and [r["text"] for r in fk.refused] == ["two", "three"] and all(r["code"] == 403 for r in fk.refused))
            marked = [r for r in fk.requests if r.get("refused")]
            check("the request log marks the two refused sends and no other", len(marked) == 2 and all(r["code"] == 403 for r in marked))
            fk.save()
            with open(refuse, "w", encoding="utf-8") as f:
                json.dump({"method": "sendMessage", "chat": 111, "times": 1, "code": 403, "description": "Forbidden"}, f)
            os.utime(refuse, (time.time() + 5, time.time() + 5))
            check("writing the file again starts the count again", send(111, "five")[0] == 403 and send(111, "six")[0] == 200)
            os.unlink(refuse)
            check("without the file the owner's sends are delivered again", send(111, "seven")[0] == 200)
        finally:
            srv.shutdown()
    plain = fake_telegram.Fake(token, {"users": USERS})
    plain.request("sendMessage", True, {"chat_id": 111, "text": "x"})
    check("a stand-in started without --refuse refuses nothing and keeps no refused list",
          plain.refusal("sendMessage", {"chat_id": 111, "text": "x"}) is None and plain.refused == [])


if __name__ == "__main__":
    test_codes()
    test_telegram_api_endpoint()
    test_endpoint_launch_delay()
    test_endpoint_attempt_record_creation()
    test_endpoint_request_attempt()
    test_endpoint_subprocess_diagnostics()
    test_happy()
    test_docker_start_link()
    test_snags()
    test_found_repo()
    test_key_provider()
    test_scenario_key_model()
    test_model_write_failures()
    test_chatgpt_model_write_failure()
    test_one_click_names()
    test_one_click_happy()
    test_one_click_snags()
    test_one_click_existing()
    test_one_click_old_state()
    test_one_click_links()
    test_backup_key()
    test_key_message_deleted_or_not()
    test_backup_chatgpt_and_remove()
    test_backup_time_up()
    test_nothing_to_do()
    test_fake_api_evidence()
    test_fake_api_record_is_atomic()
    test_fake_api_refuses_sends()
    print()
    if FAILS:
        print("%d FAILED" % FAILS)
        sys.exit(1)
    print("ALL PASS")
