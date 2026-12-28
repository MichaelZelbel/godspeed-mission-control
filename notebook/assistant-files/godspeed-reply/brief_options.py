"""A number or a button for one of the morning brief's options, answered from Godspeed's own record.

WHY (2.0.0-beta.44, #1455): the brief ends its main items with numbered options, and a typed "2" reached
the chat AI as a bare number that the AI, which had not seen the brief, could not act on. Handing the AI
the brief would put what the brief quotes (mail from strangers) into its conversation as if the owner had
written it. So the message is matched here, before the AI, by `godspeed-brief-option match`, which
records the answer (brief_answers) and gives back one sentence in Godspeed's words: "I choose option 2 of
this morning's brief: <the option>." The gateway hands the AI that sentence instead (Hermes'
pre_gateway_dispatch hook, action "rewrite"). The brief itself, and anything a collected item said,
never goes with it.

Only the one owner in the private chat is ever matched. A message that is not an answer, the command
failing or taking longer than 10 seconds, all leave the message exactly as written, and nothing is
recorded.
"""
import asyncio
import importlib.util
import json
import os
import re
import subprocess

# The one decision about language and about starting a command file (language.py), loaded by path.
_spec = importlib.util.spec_from_file_location("godspeed_reply_language",
                                               os.path.join(os.path.dirname(os.path.abspath(__file__)), "language.py"))
_language = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_language)

MATCH_SECONDS = 10


def owner():
    raw = os.environ.get("TELEGRAM_ALLOWED_USERS", "").strip()
    return raw if re.fullmatch(r"[1-9][0-9]*", raw) else None


def own_message(event):
    """The message's words when it is the owner's own, in their private Telegram chat; otherwise None."""
    source = getattr(event, "source", None)
    platform = getattr(getattr(source, "platform", None), "value", getattr(source, "platform", None))
    if str(platform) != "telegram" or getattr(source, "chat_type", "dm") not in ("dm", "private"):
        return None
    who = owner()
    if not who or str(getattr(source, "user_id", "")) != who or str(getattr(source, "chat_id", "")) != who:
        return None
    text = getattr(event, "text", None)
    return text if isinstance(text, str) and text.strip() else None


def chosen(text, home, run=subprocess.run):
    """Godspeed's words for the owner's choice, or None when the message is no answer or the command failed."""
    command = _language.tool_command(os.path.join(home or "", "bin", "godspeed-brief-option"))
    if not home or not command:
        return None
    try:
        done = run([command, "match"], input=text, capture_output=True, text=True, encoding="utf-8", errors="replace",
                   timeout=MATCH_SECONDS)
        if done.returncode != 0:
            return None
        report = json.loads(done.stdout)
    except Exception:
        return None
    words = report.get("words") if isinstance(report, dict) and report.get("matched") is True else None
    return words if isinstance(words, str) and words.strip() else None


def answer(event, home, run=subprocess.run):
    text = own_message(event)
    return chosen(text, home, run) if text else None


def make_hook(home_of, run=subprocess.run):
    async def on_dispatch(event=None, gateway=None, **_):
        try:
            words = await asyncio.to_thread(answer, event, home_of(), run)
            if not words:
                return None
            return {"action": "rewrite", "text": words}
        except Exception:
            return None
    return on_dispatch
