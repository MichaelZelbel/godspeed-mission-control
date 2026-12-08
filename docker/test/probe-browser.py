#!/usr/bin/env python3
# For docker/test.sh only: can the assistant read web pages with its own browser, in this
# image, as the account it runs as? It goes through the same door a model's tool call does
# (model_tools: the tool list a Telegram chat is offered, then handle_function_call), so no
# AI model and no key are needed. Run as hermes with Hermes' Python:
#
#   probe-browser.py <public address> <words that page must show>
#
# Prints one line per promise, in test.sh's own PASS / FAIL form:
#   offered  the chat is offered browser_exec, Hermes 1.0's one browser tool
#   local    a page served inside the container comes back word for word
#   public   the public page opens and its text holds the words
import http.server
import json
import secrets
import sys
import threading
import time

sys.path.insert(0, "/opt/hermes")
import model_tools  # noqa: E402

PUBLIC_URL, PUBLIC_WORDS = sys.argv[1], sys.argv[2]
TASK = "godspeed-browse-probe"


def say(ok, what, detail=""):
    detail = " | ".join(line.strip() for line in str(detail).splitlines() if line.strip())[:600]
    print(("PASS  " if ok else "FAIL  ") + what + (f" ({detail})" if detail else ""), flush=True)


def call(name, args):
    raw = model_tools.handle_function_call(name, args, task_id=TASK)
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return {"success": False, "error": str(raw)[:400]}


READ_PAGE_CODE = """
import json
new_tab({url!r})
wait_for_load()
body = js('document.body ? document.body.innerText : ""')
print('GODSPEED-PAGE ' + json.dumps({{'title': js('document.title'), 'text': body}}))
"""


def read_page(url):
    """browser_exec opens the page and prints its title and text: (title, text, note)."""
    t0 = time.time()
    res = call("browser_exec", {"code": READ_PAGE_CODE.format(url=url), "timeout_s": 120})
    out = str(res.get("output", ""))
    marker = [line for line in out.splitlines() if line.startswith("GODSPEED-PAGE ")]
    if not res.get("success") or not marker:
        return "", "", f"browser_exec: {res.get('error') or out[-300:] or res}"
    shown = json.loads(marker[-1][len("GODSPEED-PAGE "):])
    return shown.get("title") or "", shown.get("text") or "", f"{time.time() - t0:.1f}s"


offered = {d["function"]["name"] for d in model_tools.get_tool_definitions(
    enabled_toolsets=["hermes-telegram"], quiet_mode=True)}
want = {"browser_exec"}
say(want <= offered, "the assistant is offered its own browser tools",
    "offered: " + (", ".join(sorted(n for n in offered if n.startswith("browser_"))) or "no browser tool"))

token = "godspeed-" + secrets.token_hex(6)
page = (f"<!doctype html><title>Godspeed browse check</title>"
        f"<p>The assistant read this page: {token}</p>").encode()


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(page)))
        self.end_headers()
        self.wfile.write(page)

    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    title, text, note = read_page(f"http://127.0.0.1:{server.server_address[1]}/")
    # Hermes 1.0 puts a marker emoji in front of the title of the page it drives ("🐴 GitHub - ..."), so the title is found in it, not equal to it.
    say(token in text and "Godspeed browse check" in title,
        "the assistant's browser reads a page word for word", note if token in text else f"{note}; got: {text[:200]!r}")

    title, text, note = read_page(PUBLIC_URL)
    found = PUBLIC_WORDS.lower() in f"{title}\n{text}".lower()
    say(found, f"the assistant's browser reads a public page, {PUBLIC_URL}",
        f"{note}, title {title[:60]!r}" if found else f"{note}; title {title!r}, text: {text[:300]!r}")
finally:
    server.shutdown()
    try:
        from browser.session_lifecycle import cleanup_browser
        cleanup_browser(TASK)
    except Exception:
        pass
