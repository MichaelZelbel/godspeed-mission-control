"""Today's brief in Telegram, answered by the notebook and not by the model.

WHY (9 November 2026, #336): asked "today's brief" in Telegram, the model wrote a briefing of its own
instead of the one the notebook saved, although its recipe says to show `godspeed-brief`'s text word
for word. A message that only asks for today's brief, in any of the 13 brief languages, is now answered here,
before the gateway hands it to the model (Hermes' pre_gateway_dispatch hook): with the briefing saved
today, word for word, or with one sentence that none is saved. Nothing is written: `godspeed-brief
--saved` only reads. Anything else, a message from anyone but the one owner, or a read that fails,
goes to the model as before. The sentence that none is saved is the brief's own, in the brief's
language (`godspeed-brief --none-today`, brief-words.json chat.none-today; ticket 17, #1465): until
then language.py chose it, which knows only English and German, so a Japanese asker got English. When
that cannot be read, the language of the message decides, from the one decision every Telegram reply
uses (language.py, #505): "Briefing" alone tells none, so the person's recent messages decide. When
today's brief could not be written, --none-today says nothing and the message goes to the model, which
writes the brief again: the failure sentence asks the person to ask for it.
"""
import asyncio
import importlib.util
import json
import os
import re
import subprocess
import unicodedata

_spec = importlib.util.spec_from_file_location("godspeed_reply_language",
                                               os.path.join(os.path.dirname(os.path.abspath(__file__)), "language.py"))
_language = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_language)

READ_SECONDS = 20

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "brief-requests.json"), encoding="utf-8") as _source:
    _requests = json.load(_source)


def _fold(text):
    """One plain form for a message and the asks: composed characters, no accents on Latin letters
    (the combining marks U+0300 to U+036F, which no Devanagari, Japanese, Korean or Arabic letter
    decomposes into), no Arabic vowel marks or stretching, one letter for every alef (the same as
    briefing.mjs)."""
    text = unicodedata.normalize("NFD", text)
    text = re.sub("[\u0300-\u036f]", "", text)
    text = unicodedata.normalize("NFC", text)
    text = "".join(c for c in text if not ("\u064b" <= c <= "\u065f" or c == "\u0640"))
    return re.sub("[\u0622\u0623\u0625]", "\u0627", text)


ASKS = {language: {_fold(ask) for ask in asks} for language, asks in _requests["asks"].items()}
# Folded like the message, so a frame may be written with its accents or without.
FRAMES = {language: [_fold(frame) for frame in frames] for language, frames in _requests["frames"].items()}
NONE_TODAY = {"en": "No morning briefing is saved for today.",
              "de": "Für heute ist kein Morgenbriefing gespeichert."}


def asks_for_brief(text):
    """Whether the message asks only for today's brief, in any of the 13 brief languages."""
    if not isinstance(text, str) or len(text) > 80:
        return False
    plain = _fold(text.lower().replace("’", "'"))
    # Letters, digits and the marks that belong to letters (Hindi vowel signs); everything else is a space.
    plain = "".join(c if (c.isalnum() or c in "_'" or c.isspace() or unicodedata.category(c).startswith("M")) else " " for c in plain)
    plain = re.sub(r"\s+", " ", plain).strip()
    for language, asks in ASKS.items():
        candidates = {plain}
        for frame in FRAMES[language]:
            candidates |= {re.sub(frame, "", c).strip() for c in list(candidates)}
        if candidates & set(asks):
            return True
    return False


def saved_brief(home, run=subprocess.run):
    """Today's saved briefing ("" when none is saved), or None when it could not be read."""
    command = _language.tool_command(os.path.join(home or "", "bin", "godspeed-brief"))
    if not home or not command:
        return None
    try:
        done = run([command, "--saved"], capture_output=True, text=True, encoding="utf-8", errors="replace",
                   timeout=READ_SECONDS)
    except Exception:
        return None
    if done.returncode != 0:
        return None
    return (done.stdout or "").strip()


def none_today(home, run=subprocess.run):
    """The brief's own sentence that none is saved today, "" when today's brief could not be written (the
    model writes it again), or None when it could not be read."""
    command = _language.tool_command(os.path.join(home or "", "bin", "godspeed-brief"))
    if not home or not command:
        return None
    try:
        done = run([command, "--none-today"], capture_output=True, text=True, encoding="utf-8", errors="replace",
                   timeout=READ_SECONDS)
    except Exception:
        return None
    if done.returncode != 0:
        return None
    return (done.stdout or "").strip()


def owner():
    raw = os.environ.get("TELEGRAM_ALLOWED_USERS", "").strip()
    return raw if re.fullmatch(r"[1-9][0-9]*", raw) else None


def answer(event, home, run=subprocess.run):
    """The words to send for this message, or None to leave it to the model."""
    source = getattr(event, "source", None)
    platform = getattr(getattr(source, "platform", None), "value", getattr(source, "platform", None))
    if str(platform) != "telegram" or getattr(source, "chat_type", "dm") not in ("dm", "private"):
        return None
    who = owner()
    if not who or str(getattr(source, "user_id", "")) != who or str(getattr(source, "chat_id", "")) != who:
        return None
    asked = getattr(event, "text", None)
    if not asks_for_brief(asked):
        return None
    text = saved_brief(home, run)
    if text is None:
        return None
    if text:
        return text
    said = none_today(home, run)
    if said == "":
        return None
    if said:
        return said
    earlier = _language.person_messages(home, "telegram", who)
    return NONE_TODAY[_language.message_language(asked, earlier, _language.person_language())]


def make_hook(home_of):
    async def on_dispatch(event=None, gateway=None, **_):
        try:
            # Reading the brief starts a program: not on the gateway's event loop, or the chat stands still.
            text = await asyncio.to_thread(answer, event, home_of())
            if not text:
                return None
            adapter = None
            for platform, candidate in (getattr(gateway, "adapters", None) or {}).items():
                if getattr(platform, "value", platform) == "telegram":
                    adapter = candidate
            if adapter is None:
                return None
            result = await adapter.send(str(event.source.chat_id), text)
            if getattr(result, "success", True) is False:
                return None
            return {"action": "skip", "reason": "godspeed: today's brief answered from the notebook"}
        except Exception:
            return None
    return on_dispatch
