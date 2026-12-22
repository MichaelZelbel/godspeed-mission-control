"""Godspeed Mission Control: this Hermes' routines fire without its gateway.

Installed by the Godspeed Mission Control notebook (notebook/scripts/wire-assistant.mjs) as the
Hermes cron provider plugin `godspeed_notebook` (HERMES_HOME/plugins/godspeed_notebook/__init__.py),
and chosen in config.yaml with `cron.provider: godspeed_notebook`.

Hermes fires routines from a ticker that runs inside its gateway, so without a gateway its cronjob
tool tells the model that a routine "will NOT fire until the gateway is started" and to tell the
person so. Under Godspeed the notebook runs `hermes cron tick` itself every minute, so that sentence
is false, and on 9 October 2026 the assistant repeated it to a reader over its own manual.

Hermes asks the active cron provider whether jobs can fire without the gateway, and any provider
but the built-in one can (hermes_cli/cron.py, _builtin_gateway_liveness). This provider IS the
built-in ticker under its own name: where a gateway runs (a server with Telegram) it ticks exactly
as before, and `hermes cron tick` never asks a provider at all. If a Hermes cannot load it, Hermes
falls back to its built-in ticker and nothing else changes.

Reports (4 November 2026, #198): a routine made in Settings (`--skill ... --deliver`) delivers what
its agent wrote, and Hermes does not put that into the chat's history. register() wraps Hermes'
delivery of a skill job's result so the notebook first records the words Hermes will send (media tags out, redacted; without its header and footer)
(notebook/scripts/background-report.mjs record), where the chat reads them. A composite lane is recorded for all its destinations at once or not at all. A result that could not be recorded is not delivered: the run says why in its delivery
error, like the routines that print their own words. Once Hermes has delivered any result, the notebook is told the words (background-report.mjs delivered, with the receipts of the records written for it), and the waiting steps that record names become answerable; when that mark cannot be written the delivery still counts as delivered (Hermes records it so, and nothing sends it again) and Hermes' log says why. The wiring writes report.json beside this file.

A failed run (11 November 2026, #385): Hermes' failure note (a job name, a Python error, a command) once
reached the owner's Telegram word for word, and a one-time follow-up was then marked done without ever
having run. A failure bound for the owner's chats is no longer delivered: the notebook keeps it in its
failure log (background-report.mjs failed), and the owner hears at most one plain sentence about it. A
one-time follow-up that failed is scheduled again, as a new one-time job, up to three times; after that
it is left for repair with a notification in the notebook. follow-ups.json beside this file links each
of those jobs to the follow-up it continues; when it cannot be written, the follow-up is left for repair
at once rather than retried without a count.
"""

from hashlib import sha256
import inspect
import json
import logging
import os
import re
import subprocess
import sys
import threading
from datetime import datetime, timedelta, timezone

from cron.scheduler_provider import InProcessCronScheduler as _BuiltIn

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.dirname(os.path.dirname(HERE))
_log = logging.getLogger("godspeed_notebook")


def _destinations(job, for_failure=False):
    """Where the notebook's chat reads this job's report: "telegram" and/or "notebook", once each.
    Hermes decides where the job goes; each comma-separated part of its lane is put to Hermes' own
    resolvers on its own, so a composite lane (telegram,local) is recorded for every destination.
    A Telegram target is the owner's Telegram chat, and a local part is the notebook."""
    from cron import scheduler
    lane = scheduler._normalize_deliver_value(scheduler._delivery_lane_value(job, for_failure=for_failure))
    found = []
    for part in lane.split(","):
        probe = dict(job, deliver=part.strip(), failure_deliver=part.strip())
        if scheduler._normalize_deliver_value(part.strip()) == "local":
            destination = "notebook"
        elif any(str(t.get("platform")).lower() == "telegram" for t in scheduler._resolve_delivery_targets(probe, for_failure=for_failure)):
            destination = "telegram"
        else:
            continue
        if destination not in found:
            found.append(destination)
    return found


MEDIA_ONLY = "(Sent a file, without a message.)"

# Hermes puts this one complete line, and a blank line, above a scheduled result when its primary AI
# was unavailable (hermes_cli/fallback_config.py, pre_agent_fallback_notice; cron/scheduler.py puts it
# first; same wording in v1.0.0 and v1.0.8). It never opens what the person reads (#1619). The same
# sentence is matched in notebook/core/starting-routines.mjs (FALLBACK_LINE), for a routine whose result
# stays on the computer, which Hermes saves and never hands to this wrapper. Change both together.
FALLBACK_LINE = re.compile(r"\A\u26a0\ufe0f Provider fallback: [^\r\n]+ unavailable; using [^\r\n]+ for this response\.(?:\r?\n(?:\r?\n)?|\Z)")


def strip_fallback_line(content):
    """The result without Hermes' leading provider-fallback line and the blank line after it; anything
    else, also a result that has the sentence further down, comes back as it is."""
    if not isinstance(content, str):
        return content
    return FALLBACK_LINE.sub("", content, count=1)


def _sent_words(content):
    """The words Hermes will send, as it makes them: media tags taken out, then redacted. Hermes'
    header and footer are not part of the message the chat should know."""
    from gateway.platforms.base import BasePlatformAdapter
    from cron.scheduler_delivery import _redact_cron_payload
    _, cleaned = BasePlatformAdapter.extract_media(content)
    return _redact_cron_payload((cleaned or "").strip(), "delivery content")


def record_result(job, content, for_failure=False):
    """(refusal, receipts): why the result must not go out, or None; and the ids of the delivery
    records written for it, which `delivered` hands back once Hermes has delivered."""
    if not (job.get("skill") or job.get("skills")) or not isinstance(content, str) or not content.strip():
        return None, []
    try:
        destinations = _destinations(job, for_failure)
        if not destinations:
            return None, []
        words = _sent_words(content) or MEDIA_ONLY
        with open(os.path.join(HERE, "report.json"), encoding="utf-8") as f:
            wiring = json.load(f)
        r = subprocess.run([wiring["node"], wiring["script"], "record", "--godspeed", wiring["root"], "--home", HOME,
                            "--routine", str(job.get("name") or job.get("id")), "--delivery", ",".join(destinations), "--receipts"],
                           input=words, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        if r.returncode != 0:
            return "Not delivered: it could not be recorded in the notebook. " + r.stderr.strip()[:300], []
        return None, r.stdout.strip().split(",")
    except Exception as error:
        return "Not delivered: it could not be recorded in the notebook. %s" % error, []


def mark_delivered(job, content, receipts, for_failure=False):
    """Hermes delivered these words: the waiting steps their delivery record names become answerable.
    None when that is done or nothing needed it, else why it is not (the words did go out)."""
    try:
        if not isinstance(content, str) or not content.strip() or not _destinations(job, for_failure):
            return None
        words = _sent_words(content) or MEDIA_ONLY
        with open(os.path.join(HERE, "report.json"), encoding="utf-8") as f:
            wiring = json.load(f)
        r = subprocess.run([wiring["node"], wiring["script"], "delivered", "--godspeed", wiring["root"], "--home", HOME,
                            "--receipts", ",".join(receipts)],
                           input=words, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        return None if r.returncode == 0 else r.stderr.strip()[:300] or "the notebook refused it"
    except Exception as error:
        return str(error)


RETRY_DELAYS = (3600, 21600, 86400)
FOLLOW_UPS = os.path.join(HERE, "follow-ups.json")
FOLLOW_UP_DAYS = 7
_follow_ups_lock = threading.Lock()
# What a retry copies from the job it continues, when this Hermes' create_job takes it.
RETRY_FIELDS = ("prompt", "name", "deliver", "origin", "skill", "skills", "model", "provider", "base_url", "script",
                "context_from", "enabled_toolsets", "workdir", "no_agent", "failure_deliver", "reasoning_effort",
                "interpreter", "timezone")


def _one_time(job):
    schedule, repeat = job.get("schedule"), job.get("repeat")
    return (isinstance(schedule, dict) and schedule.get("kind") == "once") or (isinstance(repeat, dict) and repeat.get("times") == 1)


def _read_follow_ups():
    try:
        with open(FOLLOW_UPS, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _take_follow_up(job_id):
    """{origin, attempt}: the follow-up this job continues and how many runs of it failed before."""
    with _follow_ups_lock:
        follow_ups = _read_follow_ups()
        entry = follow_ups.pop(job_id, None)
        if entry is not None:
            try:
                _write_follow_ups(follow_ups)
            except OSError:
                pass  # the entry stays until pruned; this job id never fails again
    if isinstance(entry, dict) and entry.get("origin") and isinstance(entry.get("attempt"), int):
        return {"origin": entry["origin"], "attempt": entry["attempt"]}
    return {"origin": job_id, "attempt": 0}


def _write_follow_ups(follow_ups):
    oldest = (datetime.now(timezone.utc) - timedelta(days=FOLLOW_UP_DAYS)).isoformat()
    kept = {k: v for k, v in follow_ups.items() if isinstance(v, dict) and str(v.get("at", "")) >= oldest}
    temporary = FOLLOW_UPS + ".tmp"
    with open(temporary, "w", encoding="utf-8") as f:
        json.dump(kept, f)
    os.replace(temporary, FOLLOW_UPS)


def _links_kept():
    """Whether follow-ups.json can be written. A retry it cannot link would count its failures from
    the start again, so it would never stop being scheduled."""
    with _follow_ups_lock:
        try:
            _write_follow_ups(_read_follow_ups())
            return True
        except OSError:
            return False


def _link_retry(retry_id, origin, attempt):
    with _follow_ups_lock:
        follow_ups = _read_follow_ups()
        follow_ups[retry_id] = {"origin": origin, "attempt": attempt, "at": datetime.now(timezone.utc).isoformat()}
        _write_follow_ups(follow_ups)


def _schedule_retry(job, delay):
    """The id of a new one-time job doing the failed job's work `delay` seconds from now. An ISO
    time is what Hermes reads as one run; an interval such as "30m" would repeat."""
    from cron.jobs import create_job
    accepted = inspect.signature(create_job).parameters
    fields = {k: job.get(k) for k in RETRY_FIELDS if k in accepted and job.get(k) is not None}
    if fields.get("skills"):
        fields.pop("skill", None)
    at = (datetime.now(timezone.utc) + timedelta(seconds=delay)).replace(microsecond=0)
    fields.update(schedule=at.isoformat(), repeat=1)
    return create_job(**fields)["id"], at.isoformat()


def _owner_failure(job):
    """Whether a failure of this job would reach the owner's chats. When that cannot be told, it is
    treated as if it would: the raw note must not reach them."""
    try:
        return bool(_destinations(job, True))
    except Exception:
        return True


def handle_failure(job, content):
    """The failure goes to the notebook's failure log instead of the owner, and a one-time follow-up
    is scheduled again until its retries are used up. None, or why the notebook could not keep it."""
    job_id = str(job.get("id") or "")
    follow_up = _take_follow_up(job_id)
    attempt = follow_up["attempt"] + 1
    one_time = _one_time(job)
    retry_at = retry_error = None
    given_up = False
    if one_time:
        if attempt > len(RETRY_DELAYS):
            given_up = True
        elif not _links_kept():
            given_up, retry_error = True, "the follow-up's retries could not be kept in %s" % FOLLOW_UPS
        else:
            try:
                retry_id, retry_at = _schedule_retry(job, RETRY_DELAYS[attempt - 1])
            except Exception as error:
                given_up, retry_error = True, str(error)[:300]
            else:
                try:
                    _link_retry(retry_id, follow_up["origin"], attempt)
                except Exception as error:
                    retry_error = "the retry is scheduled, but could not be linked to its follow-up: %s" % str(error)[:300]
    report = {"job": {"id": job_id, "name": job.get("name"), "prompt": job.get("prompt")}, "origin": follow_up["origin"],
              "attempt": attempt, "one_time": one_time, "retry_at": retry_at, "given_up": given_up,
              "retry_error": retry_error, "note": content if isinstance(content, str) else str(content)}
    try:
        with open(os.path.join(HERE, "report.json"), encoding="utf-8") as f:
            wiring = json.load(f)
        r = subprocess.run([wiring["node"], wiring["script"], "failed", "--godspeed", wiring["root"], "--home", HOME],
                           input=json.dumps(report), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        if r.returncode != 0:
            return "Not delivered: the failure could not be kept in the notebook. " + r.stderr.strip()[:300]
        return None
    except Exception as error:
        return "Not delivered: the failure could not be kept in the notebook. %s" % error


# The notebook's own briefing job (godspeed_routines.py, BRIEF_SCRIPT).
BRIEF_SCRIPT = "godspeed-morning-brief.py"
STICKER_SECONDS = 10


def _silent(content):
    """Hermes' own word for a run with nothing to say ([SILENT] and its variants)."""
    from cron import scheduler
    check = getattr(scheduler, "_is_cron_silence_response", None)
    if callable(check):
        return bool(check(content))
    return content.strip().upper().startswith("[SILENT]")


def _routine(flag, request):
    """One short run of the routine script Godspeed installed (HERMES_HOME/scripts/godspeed_routines.py) with
    `request` on its input and this home's bot token: what it printed. It never takes longer than STICKER_SECONDS."""
    from agent.secret_scope import get_secret
    from cron import scheduler
    from hermes_constants import get_hermes_home
    home = str(get_hermes_home())
    env = {**os.environ, "HERMES_HOME": home}
    env.pop("TELEGRAM_BOT_TOKEN", None)
    if token := get_secret("TELEGRAM_BOT_TOKEN"):
        env["TELEGRAM_BOT_TOKEN"] = token
    # The Hermes source folder: a managed store Python has no Hermes package on its own path.
    source = os.path.dirname(os.path.dirname(os.path.abspath(scheduler.__file__)))
    os.makedirs(os.path.join(home, "logs"), exist_ok=True)
    with open(os.path.join(home, "logs", "godspeed-morning-sticker.log"), "ab") as log:
        return subprocess.run([sys.executable, "-I", os.path.join(home, "scripts", "godspeed_routines.py"), flag, source],
                              input=json.dumps(request).encode("utf-8"), env=env, stdout=subprocess.PIPE, stderr=log,
                              timeout=STICKER_SECONDS, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout


def _handed_to_gateway(job, args, kwargs):
    """Whether Hermes' restart-safe worker only hands this send to the gateway's delivery queue
    (cron/scheduler_delivery.py, _deliver_result): the gateway's own delivery of it comes through this
    wrapper again, and the sticker goes with that one, right before the text."""
    external = os.environ.get("_HERMES_CRON_EXTERNAL_WORKER", "")
    adapters = kwargs.get("adapters", args[0] if args else None)
    return bool(external) and adapters is None and external == str(job.get("execution_id") or "")


def morning_sticker(job, content, for_failure, args=(), kwargs=None):
    """THE MORNING STICKER COMES RIGHT ABOVE THE BRIEF (21 December 2026). It is sent, silently, just
    before Hermes delivers a morning brief's text, to the same Telegram chats, so that it is the
    message right above the brief, as #1565 meant it (from #1597 to #1613 it came after the brief,
    once Telegram had confirmed it, and its owner saw it below his brief and called that the wrong
    place). A brief is the notebook's briefing job, whose routine marks the text it printed as a real
    brief, or a job whose skill declares that it carries the brief (brief-carries: dates, next,
    going-out); godspeed_routines.py decides that, and that the sticker comes once a day. A failure,
    an empty or [SILENT] run gets none. A sticker that fails or takes longer than STICKER_SECONDS is
    said once in Hermes' log and never holds the brief back; after a timeout nothing is known about the job,
    so the day is left as it was.
    What morning_sticker_after needs once the text went out or did not: {"stickers": [[chat, message id], ...],
    "chats": [[chat, topic], ...]} when a sticker was tried, else None."""
    try:
        if for_failure or not isinstance(content, str) or not content.strip() or _silent(content):
            return None
        if os.path.basename(str(job.get("script") or "")) != BRIEF_SCRIPT and not (job.get("skill") or job.get("skills")):
            return None
        if _handed_to_gateway(job, args, kwargs or {}):
            return None
        from cron import scheduler
        chats = []
        for target in scheduler._resolve_delivery_targets(job, for_failure=False):
            if str(getattr(target["platform"], "value", target["platform"])).lower() != "telegram":
                continue
            chat = [str(target["chat_id"]), str(target["thread_id"]) if target.get("thread_id") not in (None, "") else None]
            if chat not in chats:
                chats.append(chat)
        if not chats:
            return None
        said = _routine("--morning-sticker", {"job": {k: job.get(k) for k in ("id", "name", "script", "skill", "skills")},
                                              "digest": sha256(content.strip().encode("utf-8")).hexdigest(), "chats": chats})
        tried = json.loads(said.decode("utf-8")) if (said or b"").strip() else None
        return dict(tried, chats=chats) if isinstance(tried, dict) else None
    except subprocess.TimeoutExpired:
        _log.warning("The morning sticker took longer than %d seconds, so the brief did not wait for it.", STICKER_SECONDS)
        return None
    except Exception as error:
        _log.warning("The morning sticker could not be sent, so the brief went without it: %s", error)
        return None


RAISED = object()  # Hermes' delivery raised instead of answering


def _text_missed(job, outcome, chat):
    """Whether Hermes' delivery says the brief's text did not reach this Telegram chat. Hermes answers with one
    error for all of a job's targets (cron/scheduler_delivery.py, _deliver_result): a second target that failed,
    a home channel whose platform is not loaded or a dropped attachment come back as an error too, while the
    text did reach the chat the sticker went to. The text missed the chat when the delivery raised, when Hermes
    marked that the text reached no target at all (last_delivery_reached_none, which _deliver_result sets on
    the job), or when the error names the chat in Hermes' words for a text that did not go there ("delivery to
    telegram:<chat> failed", "relay delivery to ... failed", "delivery error: ... (target telegram:<chat>)")."""
    if outcome is RAISED:
        return True
    if not outcome:
        return False
    if not isinstance(outcome, str) or job.get("last_delivery_reached_none"):
        return True
    where = r"telegram:%s(?::[^\s;)]+)?" % re.escape(str(chat))
    return bool(re.search(r"delivery to %s failed|delivery error: (?:(?!delivery (?:error|warning): ).)*?\(target %s\)"
                          % (where, where), outcome, re.IGNORECASE | re.DOTALL))


def morning_sticker_after(job, tried, outcome):
    """Once Hermes delivered the text, or could not: when it reached a chat a sticker went to, the day's sticker is
    used up; a sticker whose chat it did not reach is taken back, so it never stands alone; and when it reached
    none of them the day is left open, so the brief's next run comes with its sticker right above it again."""
    try:
        reached = [chat for chat, _ in tried.get("chats") or [] if not _text_missed(job, outcome, chat)]
        alone = [sticker for sticker in tried.get("stickers") or [] if _text_missed(job, outcome, sticker[0])]
        _routine("--morning-sticker-after", {"delivered": bool(reached), "stickers": alone})
    except Exception as error:
        _log.warning("The morning sticker could not be settled after the brief: %s", error)


def deliver_with_sticker(deliver, job, content, args, kwargs, for_failure):
    tried = morning_sticker(job, content, for_failure, args, kwargs)
    outcome = RAISED
    try:
        outcome = deliver(job, content, *args, for_failure=for_failure, **kwargs)
        return outcome
    finally:
        if tried is not None:
            morning_sticker_after(job, tried, outcome)


def wrap_delivery(deliver, receipts_only=False):
    def deliver_recorded(job, content, *args, for_failure=False, **kwargs):
        if not for_failure:
            # Before anything is recorded or sent, so the recorded and the delivered words are one text.
            content = strip_fallback_line(content)
        if receipts_only:
            return deliver_with_sticker(deliver, job, content, args, kwargs, for_failure)
        if for_failure and _owner_failure(job):
            return handle_failure(job, content)
        refused, receipts = record_result(job, content, for_failure)
        if refused:
            return refused
        failed = deliver_with_sticker(deliver, job, content, args, kwargs, for_failure)
        if failed:
            return failed
        unmarked = mark_delivered(job, content, receipts, for_failure)
        if unmarked:
            # The words went out, so Hermes records a delivery: a failure here made the Brief delivery
            # check send them a second time (19 December 2026). The mark is said in Hermes' own log.
            _log.warning("Delivered %s, but a question in it could not be marked as answerable in the notebook. %s",
                         job.get("name") or job.get("id"), unmarked)
        return None
    deliver_recorded.godspeed_wrapped = True
    return deliver_recorded


class GodspeedNotebookScheduler(_BuiltIn):
    """Hermes' built-in CronScheduler; the Godspeed notebook ticks it between gateway runs."""

    @property
    def name(self) -> str:
        return "godspeed_notebook"


# GODSPEED_CRON_RECEIPTS_ONLY comes from preload-cron-provider.py, the notebook's own `hermes cron tick`
# and `cron run`. Without it this plugin was never loaded before those commands delivered: Hermes 1.0.0
# keeps cron providers out of its general plugin import (hermes_cli/plugins_manifest.py,
# _detect_kind_from_source), a tick never resolves the provider (cron/scheduler_tick.py), and `cron run`
# asks for it only after the run (tools/cronjob_tools.py, _action_run). Receipts only keeps those
# commands' delivery exactly as it was and adds the morning sticker right above a brief; the gateway,
# which loads the provider at start, keeps the whole wrapper.
def register(ctx):
    ctx.register_cron_scheduler(GodspeedNotebookScheduler())
    from cron import scheduler
    if not getattr(scheduler._deliver_result, "godspeed_wrapped", False):
        scheduler._deliver_result = wrap_delivery(scheduler._deliver_result, os.environ.get("GODSPEED_CRON_RECEIPTS_ONLY") == "1")
