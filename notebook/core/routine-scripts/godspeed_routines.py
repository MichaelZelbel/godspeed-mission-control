"""The starting routines' scripts, as Hermes runs them (one small file per routine imports this).

Written into HERMES_HOME/scripts by the Godspeed Mission Control notebook when a reader's first goal
starts the routines (notebook/core/starting-routines.mjs), with godspeed-routines.json beside it,
and rewritten whenever the notebook's paths change. Hermes runs a script with its own Python on
every system, so this works the same on Windows, Linux and a Mac.

Each routine runs the original programs of the mission control, never a copy of them:

  decide      mc-decide, the daily round's morning choice (the next-action recipe). Prints the
              decision's one line for the person, or nothing when there is nothing for them or
              when a morning brief still to come today will open with that line. When no morning
              brief runs today it also lists the steps going out unless the person says stop, and
              marks exactly those as shown (mc-work announce).
  research    mc-research, the nightly research on every adopted goal (the goal-research recipe),
              at 00:15 with a two-hour budget, before the morning choice. It prints nothing: a
              night that fell short leaves its own gap file in the goal's research folder.
  work        mc-work-run, the daily round's work (the work-item recipe). Prints one sentence for
              each finished piece the person will open and one for each step that went out on a
              kind of step they allowed once, or nothing.
  brief       the notebook's own morning briefing (notebook/scripts/morning-brief.mjs, core/briefing.mjs):
              saved in the notebook as "Your morning briefing" and printed, with the Charm Challenge
              line and without a sentence that breaks the person's writing rules; nothing when the
              same briefing went out already (#160, 3 November 2026: it was the starter recipe).
  due         mc-due check and mc-due today. Prints the reminders that need saying today, or
              nothing, and nothing at all on a day a morning brief carries them.
  connection-check  the Daily connection check (notebook/scripts/connection-check.mjs): one harmless call
               to each connection that is set up and, on a server, its local disk; prints only the
               notices it queued (a login, key or credit refused, a quiet phone, a full disk). A
               connection that cannot be reached two mornings in a row is a repair item, not a notice.
  cleanup     the nightly cleanup (notebook/scripts/nightly-cleanup.mjs): files untouched for 30 days
              are removed from a fixed list of places (core/cleanup.mjs). It prints nothing for the
              person; what it freed and the disk before and after go to the error stream.
  now-note    the nightly "now" note (notebook/scripts/now-note.mjs, core/now-note.mjs): one short note of
              what is going on right now, which every chat reads first. It uses no AI, prints nothing, and
              runs even when the day log was skipped.
  mail-count  the Mail counts (notebook/scripts/mail-count.mjs): counts the mails a tracker's mail rule names,
              from their headers only, and adds them to that tracker. It prints nothing, and a mail
              connection that does not answer is left to the daily connection check.
  notices     the notice sender of a mission control not made from the starter (#225): every 15
              minutes it says the oldest queued notice, and never one marked not_sent.
  coach-gate  godspeed-coach gate: the talk brief when a talk is due, else {"wakeAgent": false}.
  coach-prep  mc-coach-prep, every night at 03:00: each coaching talk of the next day is prepared
              with the coach-prep recipe, within two hours. It prints nothing: a talk it could not
              prepare opens from its brief as before, and the run is shown as failed.
  coach-tick  godspeed-coach tick: the one follow-up and the evening habit check, or nothing.
  journal-tick  godspeed-journal tick: the journal's check-ins, evening list and weekly summary that
              the person switched on, when one is due, or nothing (notebook-routines.mjs).
  chat-tidy   the night chat tidy-up, at 01:30: the long chat with the assistant is summarised
              while nobody waits for an answer, by the assistant's own running gateway. It is the
              one routine that runs no program of the mission control's; its rules and reasons
              are in its own block below (chat_tidy). It prints nothing for the person: its log is
              its output and goes to the error stream, and it sends nothing to the chat. Every
              install with a chat app connected has it (notebook-routines.mjs).

The two that run every 15 minutes, coach-tick and journal-tick, also say once what the notebook
needs the person to hear and could not send itself, such as a nightly backup that failed: the
notebook queues it in notices.json in its own state, and each one is said once (notice), one a
run and only when the routine has no line of its own. The notebook writes it with the guidance the
chat reads. A mission control not made from the starter has a third one, notices, that says only notices; a
notice marked not_sent (queued before that routine first started) is never said. Every message a routine sends is recorded in the notebook's conversation_messages, so
the chat can tell what a message was about (core/background-reports.mjs).
On a mission control not made from the starter the journal and the coach leave every notice to notices
(#712): Hermes there keeps wrapping a routine's message with "stop reminder <routine>", and that must
name the routine that really sends it.

Printing nothing is Hermes' silence: nothing is sent and no note is saved. A failure exits non-zero
with one plain sentence, which the notebook's Routines list shows as the last run.

A starting routine that went wrong (the morning choice, the work, the research, the talk preparation)
is not such a failure: its run ends well and prints nothing about it, because the person's chat gets
results and questions they can act on, never a report that something of ours failed (23 December
2026, #1618; from 9 October 2026 it printed its sentence). Its one plain sentence is kept in
godspeed-routines-status.json beside Hermes' own record, from which the Routines list still says that
the run failed (starting-routines.mjs, routineStatus), and it becomes one repair item in the notebook,
which the routine's next good run closes (remember, routine-check.mjs).

A routine that has a promise in work/promises/ (a line ROUTINE: <kind>, which setup writes when it
makes the routine) leaves the person's date in routines/ran/<kind>.txt after every run that ended
well (stamp). That date is the promise's proof. A routine that stopped running is not said in the
brief or in the list of today's reminders (#1666): it is a repair item shown in Settings, Routines
(routine-check.mjs), and only `node tools/promises.js` still lists the promise with its true state.
"""
import argparse
import hashlib
import contextlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
NO_WAKE = '{"wakeAgent": false}'
# Hermes gives a script 9000 seconds (cron.script_timeout_seconds, hermes-config.mjs); the daily
# round's runs stop five minutes before one hour, and the nightly research (8100 seconds) is longer.
LIMIT = 3300


def config():
    with open(os.path.join(HERE, "godspeed-routines.json"), encoding="utf-8") as f:
        return json.load(f)


def today(c):
    """The reader's date, in the installation's time zone."""
    try:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo(c["timezone"])).date().isoformat()
    except Exception:
        pass
    try:
        r = subprocess.run(
            [c["node"], "-e", "process.stdout.write(new Intl.DateTimeFormat('en-CA',{timeZone:process.argv[1]}).format(new Date()))", c["timezone"]],
            capture_output=True, text=True, timeout=60)
        if r.returncode == 0 and re.match(r"^\d{4}-\d{2}-\d{2}$", r.stdout.strip()):
            return r.stdout.strip()
    except Exception:
        pass
    return datetime.now(timezone.utc).date().isoformat()


def environment(c, day):
    env = dict(os.environ)
    key = next((k for k in env if k.upper() == "PATH"), "PATH")
    first = [c["bin"], c["tools"], os.path.dirname(c["node"])]
    if c.get("hermes") and os.path.isabs(c["hermes"]):
        first.append(os.path.dirname(c["hermes"]))
    env[key] = os.pathsep.join(first + [env.get(key, "")])
    env.update({
        "GODSPEED_ROOT": c["root"], "GODSPEED_DIR": c["root"], "GODSPEED_WORKSPACE": c["root"],
        "HERMES_HOME": c["home"], "HERMES_TIMEZONE": c["timezone"], "GODSPEED_TODAY": day,
        "GODSPEED_RUNNER": "hermes", "GODSPEED_SCHEDULED_RUN": "1", "GODSPEED_NODE": c["node"],
        "GODSPEED_COACH_DIR": c["root"], "GODSPEED_COACH_SCRIPT": c["coach"], "GODSPEED_COACH_APP": c["coach_app"],
        "GODSPEED_COACH_GIT_SYNC": "off", "GODSPEED_JOURNAL_GIT_SYNC": "off",
        # Hermes appends a "File-mutation verifier" block to an answer whose write failed; in a
        # routine nobody reads the answer but these programs, and on 9 October 2026 that block was
        # all the person got from the daily round. The run's files are checked by the programs.
        "HERMES_FILE_MUTATION_VERIFIER": "0",
        # Routines start in the same second as each other and the sync: a program a routine starts waits
        # up to a minute for its turn at the notebook's writer lock instead of failing at once (#1717;
        # notebook/core/records/store.mjs, NIGHTLY_LOCK_WAIT_MS).
        "GODSPEED_LOCK_WAIT_MS": "60000",
    })
    return env


def bash():
    """The bash the original programs are written for: Git Bash on Windows, as Hermes itself uses."""
    if os.name != "nt":
        return shutil.which("bash") or ("/bin/bash" if os.path.isfile("/bin/bash") else None)
    try:
        from tools.environments.local import _find_bash  # Hermes' own search, when it can be imported
        return _find_bash()
    except Exception:
        pass
    local = os.environ.get("LOCALAPPDATA", "")
    for candidate in (
        os.environ.get("HERMES_GIT_BASH_PATH", ""),
        os.path.join(local, "hermes", "git", "bin", "bash.exe"),
        os.path.join(local, "hermes", "git", "usr", "bin", "bash.exe"),
        os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "Git", "bin", "bash.exe"),
        os.path.join(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"), "Git", "bin", "bash.exe"),
        os.path.join(local, "Programs", "Git", "bin", "bash.exe"),
    ):
        if candidate and os.path.isfile(candidate):
            return candidate
    found = shutil.which("bash")
    # Never Windows' own bash.exe, which is WSL and fails on Windows paths.
    return found if found and "git" in found.lower() else None


def posix(p):
    return p.replace("\\", "/") if os.name == "nt" else p


def run(args, c, env, timeout=LIMIT):
    return subprocess.run(args, cwd=c["root"], env=env, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=timeout)


def read(p):
    try:
        with open(p, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


# Anything in a line that could be a credential, as notebook/core/runtime.mjs, scrubCredentials, replaces it;
# change both together.
CREDENTIALS = [(re.compile(pattern, re.I | re.A), put) for pattern, put in (
    (r"\b([a-z][a-z0-9+.-]*://)[^\s/@:]+:[^\s/@]*@", r"\1"),  # user:password@ in an address, however short the password
    (r"""[\w.-]*(?:authorization|api[_-]?key|token|secret|password|passwd)[\w.-]*["']?\s*[:=]\s*["']?(?:(?:Bearer|Basic|Token)\s+)?[^\s"',;&}]+""", "credential: ***"),
    (r"\b(?:Bearer|Basic)\s+\S+", "***"),
    (r"\b(?:sk|or|key|tok)[-_][A-Za-z0-9_-]{8,}", "***"),
    (r"\b[A-Za-z0-9_+/=-]{20,}\b", "***"),
)]


def without_credentials(text):
    for pattern, put in CREDENTIALS:
        text = pattern.sub(put, text)
    return text


def last_line(result):
    """The last line a program printed, without credentials: the technical words of a failure, or ""."""
    lines = [l for l in ((result.stderr or "") + "\n" + (result.stdout or "")).splitlines() if l.strip()] if result is not None else []
    return without_credentials(lines[-1].strip())[:300] if lines else ""


def fail(sentence, result=None):
    detail = last_line(result)
    # The sentence first, on a line of its own: it is what Settings > Routines shows.
    sys.stderr.write(sentence + ("\n" + detail if detail else "") + "\n")
    sys.exit(1)


STATUS = "godspeed-routines-status.json"
# Set when this run kept a failure (remember): such a run is not proof that a promise was kept.
FAILED_THIS_RUN = False


def remember(c, kind, failed=None, detail=""):
    """What this run of a starting routine came to, beside Hermes' own record: the Routines list shows a
    run that failed as failed (starting-routines.mjs, routineStatus). A failure, and the first good run
    after one, is then handed to the notebook, which files or closes the routine's repair item from this
    record. The morning brief files its own (scripts/morning-brief.mjs)."""
    global FAILED_THIS_RUN
    if failed:
        FAILED_THIS_RUN = True
    path = os.path.join(c["home"], STATUS)
    try:
        with open(path, encoding="utf-8") as f:
            status = json.load(f)
        if not isinstance(status, dict):
            status = {}
    except Exception:
        status = {}
    previous = status.get(kind)
    if not isinstance(previous, dict):
        previous = {}
    # Old records have no count, but their one retained outcome is still the immediately preceding
    # run. Count it so an upgrade does not overlook the next consecutive failure.
    streak = previous.get("failure_streak")
    if not isinstance(streak, int) or streak < 0:
        streak = 1 if previous.get("failed") else 0
    now = datetime.now(timezone.utc).isoformat()
    status[kind] = {"at": now, "failed": failed, "failure_streak": streak + 1 if failed else 0}
    if failed:
        # When this row of failures began names its one repair item; an old record has only its own time.
        status[kind]["failing_since"] = (previous.get("failing_since") or previous.get("at") or now) if previous.get("failed") else now
        if detail:
            status[kind]["detail"] = detail
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(status, f, indent=1)
        os.replace(tmp, path)
    except OSError:
        pass
    if kind != "brief" and (failed or previous.get("failed")):
        settle_repair(c, kind)


def settle_repair(c, kind):
    """The routine's repair item, filed or closed from the status just recorded (notebook/core/
    routine-check.mjs, settleRoutine). It never fails or delays the routine for long: when the notebook is
    busy or the program fails, the daily connection check does the same from the same status."""
    if not c.get("reports"):
        return
    try:
        r = report_program(c, environment(c, today(c)), ["repair", "--routine", kind], "", 120)
        problem = last_line(r) if r.returncode != 0 else ""
    except Exception as error:
        problem = str(error)[:300]
    if problem:
        sys.stderr.write("the repair item is left to the daily connection check: " + problem + "\n")


SILENT = re.compile(r"^\[?\s*silent\s*\]?$|^no[_ ]reply$", re.I)


def silent(text):
    lines = [l.strip() for l in text.strip().splitlines() if l.strip()]
    return not lines or bool(SILENT.match(text.strip())) or bool(SILENT.match(lines[0])) or bool(SILENT.match(lines[-1]))


# What Hermes itself adds to an answer, which is never the person's line (9 October 2026: the daily
# round's whole message was Hermes' "File-mutation verifier" block). Each pattern removes a whole
# block: the verifier's header and its bullet lines, a repaired tool name Hermes printed, a notice
# that replaced a reply the model never finished, and a network notice.
TRAILERS = [
    re.compile(r"^[ \t]*(?:⚠️?[ \t]*)?File-mutation verifier:.*(?:\n[ \t]+(?:•|-|\*).*)*", re.M),
    re.compile(r"^[ \t]*\U0001f527[ \t]*Auto-repaired tool name:.*$", re.M),
    # These replace an unfinished reply and run to its end.
    re.compile(r"^[ \t]*⚠️?[ \t]*(?:No reply:|\*\*Response Stopped|\*\*No visible answer)[\s\S]*", re.M),
    re.compile(r"^[ \t]*\U0001f501[ \t]*Response dominated by repeated text.*$", re.M),
    re.compile(r"^[ \t]*\[System: [^\]]*\][ \t]*$", re.M),
]


def strip_trailers(text):
    text = str(text or "").replace("\r\n", "\n")
    for pattern in TRAILERS:
        text = pattern.sub("", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def section(markdown, title):
    m = re.search(r"^## " + re.escape(title) + r"[^\n]*\n(.*?)(?=^## |\Z)", markdown, re.M | re.S)
    return m.group(1).strip() if m else ""


NOTHING = re.compile(r"^\W*(?:for you today\W*)?nothing\b", re.I)
# The recipe ends its answer with the card's id ("ship-list-2026-10-09") or the word nothing, which
# are for the programs; the person gets the sentence.
CARD_ID = re.compile(r"\s+(?:\(?(?=[A-Za-z][\w-]*\d)[A-Za-z]\w*(?:-\w+){2,}\)?|nothing)\W*$", re.I)
# The same id in front of the sentence, named or with a colon ("Card: ship-list-2026-12-21 One reply
# ...", which went to the chat like that on 21 December 2026; "ship-list-2026-10-09: 1. bio 2. price").
CARD_LEAD = re.compile(
    r"^\W*(?:(?:ship[- ]?list\s+)?(?:card|id)\s*:\W*(?=[A-Za-z][\w-]*\d)[A-Za-z]\w*(?:-\w+){2,}(?!\w)[\s`'\"*_)\].,:;]*"
    r"|(?=[A-Za-z][\w-]*\d)[A-Za-z]\w*(?:-\w+){2,}\)?\s*:\s*)", re.I)


MARKER = re.compile(r"^\W*for you today\W*", re.I)
# The recipe's own ending: the card's id, or the word nothing after the sentence ("... April? nothing").
# "I changed nothing." is a sentence, not that ending.
ENDING = re.compile(r"(?:\s\(?(?=[A-Za-z][\w-]*\d)[A-Za-z]\w*(?:-\w+){2,}\)?|[.?!:;)]\s+nothing)\W*$", re.I)


def one_line(text):
    return " ".join(str(text or "").split())


def for_you(answer, decision):
    """The decision's one line for the person, or "" when there is nothing for them today.

    It comes from what the round decided, never from what Hermes or the model added after it: the
    answer's own "For you today" paragraph, else its last paragraph when that ends the way the
    recipe asks (the card's id or the word nothing), else the decision's "For you today" section.
    Until 9 October 2026 it was simply the answer's last paragraph, and that was Hermes' verifier
    block in one live run and the model's own "Verified: ..." note in another."""
    record = section(decision, "For you today")
    first = next((l.strip() for l in record.splitlines() if l.strip()), "")
    if first and NOTHING.search(first):
        return ""
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", strip_trailers(answer)) if p.strip()]
    marked = [p for p in paragraphs if MARKER.match(p)]
    if marked:
        line = MARKER.sub("", one_line(marked[-1]), count=1)
    elif paragraphs and ENDING.search(" " + one_line(paragraphs[-1])):
        line = one_line(paragraphs[-1])
    else:
        line = one_line(strip_trailers(record))
    line = CARD_LEAD.sub("", line, count=1).strip()
    if not line or silent(line) or NOTHING.search(line):
        return ""
    return CARD_ID.sub("", line).strip()


def local_day(stamp, c):
    """The reader's date of a time Hermes wrote (ISO, with its offset), or ""."""
    if not stamp:
        return ""
    try:
        when = datetime.fromisoformat(str(stamp).replace("Z", "+00:00"))
        if when.tzinfo is not None:
            try:
                from zoneinfo import ZoneInfo
                when = when.astimezone(ZoneInfo(c["timezone"]))
            except Exception:
                pass
        return when.date().isoformat()
    except Exception:
        return str(stamp)[:10]


# The Morning brief that is the notebook's own briefing (#160, notebook-routines.mjs BRIEF_SCRIPT).
BRIEF_SCRIPT = "godspeed-morning-brief.py"

# WHAT A BRIEF CARRIES IS DECLARED, NEVER GUESSED FROM ITS NAME (20 December 2026). Until then any
# job whose name, skill or prompt said "morning brief" counted as a brief that carries the dates,
# the daily round's line and the steps going out, so a person's own job called "Morning brief"
# silenced the deadline reminders and the daily round's line for a week on a real server while it
# carried none of them. Now a job counts only when one of its skills says so in its SKILL.md
# frontmatter, with all three: brief-carries: dates, next, going-out
BRIEF_CARRIES = re.compile(r"^brief-carries[ \t]*:[ \t]*['\"]?([^'\"\r\n]*)", re.M)
BRIEF_CARRIES_ALL = {"dates", "next", "going-out"}


def skill_folders(c):
    """The folders Hermes reads skills from: HERMES_HOME/skills, the skills.external_dirs of its
    config.yaml, and the mission control's own skills folder, which is what Godspeed wires there."""
    folders = [os.path.join(c["home"], "skills")]
    try:
        with open(os.path.join(c["home"], "config.yaml"), encoding="utf-8") as f:
            text = f.read()
        try:
            import yaml
            dirs = (((yaml.safe_load(text) or {}).get("skills") or {}).get("external_dirs")) or []
        except ImportError:
            block = re.search(r"^skills:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)", text, re.M)
            line = re.search(r"^[ \t]+external_dirs:[ \t]*(.*)$", block.group(1), re.M) if block else None
            listed = line.group(1).strip() if line else ""
            if listed.startswith("["):
                dirs = [d.strip().strip("\"'") for d in listed.strip("[]").split(",")]
            else:
                after = block.group(1)[line.end():] if line else ""
                dirs = re.findall(r"^[ \t]+-[ \t]+['\"]?([^'\"\r\n]+)", after, re.M)
        folders += [os.path.expanduser(str(d)) for d in (dirs if isinstance(dirs, list) else [dirs]) if str(d).strip()]
    except Exception:
        pass
    folders.append(os.path.join(c["root"], "skills"))
    return folders


def skill_file(c, name):
    """The SKILL.md of a skill by its folder's name, as Hermes finds it (a category folder may hold it)."""
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]*$", str(name or "")):
        return None
    for folder in skill_folders(c):
        for candidate in [os.path.join(folder, name, "SKILL.md")] + \
                [os.path.join(folder, d, name, "SKILL.md") for d in (os.listdir(folder) if os.path.isdir(folder) else [])]:
            if os.path.isfile(candidate):
                return candidate
    return None


def carries_brief(c, job):
    """Whether one of this job's skills declares that it carries the dates, the Next line and the steps going out."""
    for name in [job.get("skill")] + list(job.get("skills") or []):
        path = skill_file(c, name)
        text = read(path) if path else ""
        if not text.lstrip("\ufeff").startswith("---"):
            continue
        front = text.lstrip("\ufeff")[3:].split("\n---", 1)[0]
        m = BRIEF_CARRIES.search(front)
        if m and BRIEF_CARRIES_ALL <= {w.strip().lower() for w in m.group(1).split(",")}:
            return True
    return False


def brief_today(c, day):
    """Whether a morning brief that is switched on runs today: (already ran today, still to run
    today). The brief carries the dates and the daily round's line itself (Teach It Once,
    Chapter 25), so the routines here never say the same thing twice in one morning.

    Only a brief whose recipe declares it (carries_brief, the starter recipe's) does that. The
    notebook's own briefing (BRIEF_SCRIPT, since 3 November 2026) does not carry the steps going out
    tonight unless the person says stop, and any other job, whatever its name, is not known to carry
    them, so beside it the daily round and the deadline reminders speak for themselves: a step must
    never go out without its one chance to be stopped."""
    try:
        with open(os.path.join(c["home"], "cron", "jobs.json"), encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return False, False
    jobs = data if isinstance(data, list) else data.get("jobs", []) if isinstance(data, dict) else []
    ran = later = False
    for j in jobs:
        if not isinstance(j, dict) or j.get("enabled") is False or str(j.get("state") or "") in ("paused", "completed"):
            continue
        if j.get("script") == BRIEF_SCRIPT or not carries_brief(c, j):
            continue
        if local_day(j.get("last_run_at"), c) == day:
            ran = True
        elif local_day(j.get("next_run_at"), c) == day:
            later = True
    return ran, later


def went_wrong(c, kind, sentence, result=None):
    """A starting routine that went wrong: the plain sentence and the program's last line are kept as this
    run's failure, for Settings > Routines and the repair item. Returns what the chat gets: nothing."""
    detail = last_line(result)
    if detail:
        sys.stderr.write(detail + "\n")
    remember(c, kind, sentence, detail)
    return ""


def goal_title(c, goal):
    """A goal's own title, from its card, or its id when the card says none."""
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]*$", str(goal or "")):
        return ""
    m = re.search(r"^TITLE:[ \t]*(.+)$", read(os.path.join(c["root"], "goals", goal + ".md")), re.M)
    return m.group(1).strip() if m else goal


def when_words(at, c, day):
    """A GOES OUT time (UTC, YYYY-MM-DDTHH:MM) on the reader's clock, in plain words."""
    try:
        when = datetime.strptime(at, "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc)
    except Exception:
        return at + " UTC"
    try:
        from zoneinfo import ZoneInfo
        when = when.astimezone(ZoneInfo(c["timezone"]))
        zone = ""
    except Exception:
        zone = " UTC"
    date = when.date().isoformat()
    try:
        tomorrow = (datetime.strptime(day, "%Y-%m-%d").date().toordinal() + 1)
    except Exception:
        tomorrow = None
    hm = when.strftime("%H:%M") + zone
    if date == day:
        return "today at " + hm
    if tomorrow is not None and when.date().toordinal() == tomorrow:
        return "tomorrow at " + hm
    return when.strftime("%d %B").lstrip("0") + " at " + hm


def going_out(c, env, day):
    """THE STEPS THAT GO OUT UNLESS THE PERSON SAYS STOP, SHOWN WITHOUT A MORNING BRIEF (18 October
    2026). A step of a kind the person allowed once ("notice") goes out at its time only after a
    morning message showed it, so they could stop it (mc-work announce). Until this change only the
    morning brief showed them, and a mission control without a brief, which is how every first goal
    starts, never sent one: they waited, moved to the next evening, and waited again, silently. When
    no brief runs today, this morning's daily round shows the ones not shown yet and marks exactly
    those as shown. A step it cannot mark is left out of the message."""
    script = os.path.join(c["tools"], "work.js")
    try:
        r = run([c["node"], script, "going-out", "--json", "--godspeed", c["root"]], c, env, timeout=120)
        rows = json.loads((r.stdout or "").strip().splitlines()[-1]) if r.returncode == 0 and (r.stdout or "").strip() else []
    except Exception:
        return ""
    rows = [x for x in rows if isinstance(x, dict) and x.get("status") == "planned" and not x.get("announced") and x.get("id")]
    if not rows:
        return ""
    try:
        marked = run([c["node"], script, "announce"] + [x["id"] for x in rows] + ["--godspeed", c["root"]], c, env, timeout=120)
    except Exception:
        return ""
    missed = set(re.findall(r"^(\S+): .*, not marked$", marked.stdout or "", re.M))
    shown = [x for x in rows if x["id"] not in missed]
    if not shown:
        return ""
    lines = ["Going out unless you say stop:"]
    for x in shown:
        goal = goal_title(c, x.get("goal"))
        lines.append("%s. %s (%s%s)" % (x.get("n"), one_line(x.get("what")), (goal + ", ") if goal else "", when_words(x.get("at", ""), c, day)))
    lines.append('Reply "stop" to keep all of them back, or "stop" and a number for one.')
    return "\n".join(lines)


def decide(c):
    day = today(c)
    env = environment(c, day)
    said = choose(c, day, env)
    # A brief switched on for today shows the steps itself (its "Going out tonight").
    ran, later = brief_today(c, day)
    going = "" if (ran or later) else going_out(c, env, day)
    return "\n\n".join(x for x in (said, going) if x)


def choose(c, day, env):
    shell = bash()
    if not shell:
        return went_wrong(c, "decide", "The daily round needs Git Bash on this computer, and it was not found, so nothing was decided today.")
    rundir = os.path.join(c["root"], "routines", "next-action", day)
    names = [os.path.join(rundir, "answer.txt"), os.path.join(rundir, "answer-moves.txt")]
    stamp = lambda p: os.stat(p).st_mtime_ns if os.path.isfile(p) else None
    before = {p: stamp(p) for p in names}
    try:
        r = run([shell, posix(os.path.join(c["tools"], "mc-decide")), "--godspeed", posix(c["root"]), "--date", day], c, env)
    except subprocess.TimeoutExpired:
        return went_wrong(c, "decide", "This morning's daily round took longer than its hour and was stopped, so nothing was decided today.")
    decision = read(os.path.join(rundir, "decision.md"))
    if not decision.strip() or "did not finish and wrote no record of its own" in decision:
        return went_wrong(c, "decide", "This morning's daily round did not finish, so nothing was decided today.", r)
    remember(c, "decide")
    # Only an answer this run wrote: a day already decided (a catch-up after the computer slept,
    # a second run by hand) was said already, and is never said twice.
    answers = [p for p in names if stamp(p) is not None and stamp(p) != before[p]]
    if not answers:
        return ""
    answers.sort(key=os.path.getmtime)
    line = for_you(read(answers[-1]), decision)
    ran, later = brief_today(c, day)
    # A brief still to come today opens with this line; one that already ran could not have it.
    return "" if later and not ran else line


RESEARCH_MINUTES = 120


def research(c):
    """The nightly goal research: mc-research for every adopted goal that is due, within two hours.
    It only reads pages and writes files, so it never says anything; a night that fell short (a
    goal that did not fit, a check that failed) is a gap file in the goal's own research folder
    and is read by the morning choice."""
    day = today(c)
    env = environment(c, day)
    shell = bash()
    if not shell:
        return went_wrong(c, "research", "The nightly goal research needs Git Bash on this computer, and it was not found, so no goal was researched tonight.")
    try:
        r = run([shell, posix(os.path.join(c["tools"], "mc-research")), "--godspeed", posix(c["root"]), "--date", day,
                 "--budget-minutes", str(RESEARCH_MINUTES)], c, env, timeout=RESEARCH_MINUTES * 60 + 900)
    except subprocess.TimeoutExpired:
        return went_wrong(c, "research", "Tonight's goal research took longer than its time and was stopped.")
    # 2 and 3 mean it never started.
    if r.returncode in (2, 3):
        return went_wrong(c, "research", "The nightly goal research could not start tonight.", r)
    # 1 is a night that fell short on some goals (each says so in its own research folder): shown
    # as failed in the Routines list, with one plain sentence, but nothing is printed to the reader.
    if r.returncode != 0:
        remember(c, "research", "Tonight's goal research did not finish every goal; each one that fell short says so in its research folder.")
        return ""
    remember(c, "research")
    return ""


def register_fields(c, env, item):
    """A work item's fields, from the register (mc-work show), or {}."""
    try:
        r = run([c["node"], os.path.join(c["tools"], "work.js"), "show", item, "--godspeed", c["root"]], c, env, timeout=120)
    except Exception:
        return {}
    fields = {}
    for line in (r.stdout or "").splitlines():
        if line.startswith("## "):
            break
        m = re.match(r"^([A-Z][A-Z ]*[A-Z]):[ \t]*(.*)$", line)
        if m and m.group(1) not in fields:
            fields[m.group(1)] = m.group(2).strip()
    return fields


PREP_MINUTES = 120


def coach_prep(c):
    """The coaching talk preparation: mc-coach-prep prepares each talk of today or tomorrow that has
    no ready preparation, with the coach-prep recipe, within two hours. It only reads and writes
    the talks' own preparation files, so it never says anything; a talk it could not prepare is in
    its summary (routines/coach-prep/<date>/summary.txt) and opens from its brief as before."""
    day = today(c)
    env = environment(c, day)
    shell = bash()
    if not shell:
        return went_wrong(c, "coach-prep", "The coaching talk preparation needs Git Bash on this computer, and it was not found, so no talk was prepared tonight.")
    try:
        r = run([shell, posix(os.path.join(c["tools"], "mc-coach-prep")), "--godspeed", posix(c["root"]), "--date", day,
                 "--budget-minutes", str(PREP_MINUTES)], c, env, timeout=PREP_MINUTES * 60 + 900)
    except subprocess.TimeoutExpired:
        return went_wrong(c, "coach-prep", "Tonight's coaching talk preparation took longer than its time and was stopped.")
    # 2 and 3 mean it never started.
    if r.returncode in (2, 3):
        return went_wrong(c, "coach-prep", "The coaching talk preparation could not start tonight.", r)
    # 1 is a talk that could not be prepared or did not fit the time: shown as failed in the
    # Routines list, with one plain sentence, and nothing is printed to the person.
    if r.returncode != 0:
        remember(c, "coach-prep", "A coaching talk could not be prepared ahead, so it opens from its brief; routines/coach-prep/" + day + "/summary.txt says which.")
        return ""
    remember(c, "coach-prep")
    return ""


def register_what(c, env, item):
    """The WHAT of a work item, from the register (mc-work show), or ""."""
    return short(register_fields(c, env, item).get("WHAT", ""))


def short(what):
    what = " ".join(str(what or "").split())
    return what[:140].rsplit(" ", 1)[0].rstrip(",;:") + "..." if len(what) > 140 else what


def work(c):
    day = today(c)
    env = environment(c, day)
    shell = bash()
    if not shell:
        return went_wrong(c, "work", "The daily round's work needs Git Bash on this computer, and it was not found, so nothing was worked on today.")
    try:
        r = run([shell, posix(os.path.join(c["tools"], "mc-work-run")), "--godspeed", posix(c["root"]), "--date", day, "--budget", "1200"], c, env)
    except subprocess.TimeoutExpired:
        return went_wrong(c, "work", "The daily round's work took longer than its hour and was stopped.")
    # Exit 4 (since 11 October 2026) is a run that went through in which an assistant did not
    # finish an item; that item is kept below like any other that could not be finished. Only
    # 1 to 3 mean the work never started.
    if r.returncode not in (0, 4):
        return went_wrong(c, "work", "The daily round's work could not start today.", r)
    # A piece whose check failed, or that could not be finished, is this run's failure, in one sentence each
    # for Settings > Routines and the repair item. The detail is on the item in the register.
    unfinished = []
    taken = dict(re.findall(r"^\S+ (\S+) taken \([^)\n]*\): (.+)$", r.stdout, re.M))
    for item in dict.fromkeys(re.findall(r"^\S+ (\S+) (?:attempted, not verified|failed:)", r.stdout, re.M)):
        what = short(taken.get(item, "")) or register_what(c, env, item)
        checked = re.search(r"^\S+ " + re.escape(item) + r" attempted, not verified", r.stdout, re.M)
        sentence = "Today's work " + ("did not pass its check" if checked else "could not be finished") + ", so it is not done yet"
        unfinished.append(sentence + (': "' + what + '".' if what else "."))
    remember(c, "work", " ".join(unfinished) if unfinished else None)
    said = []
    for item in re.findall(r"^\S+ (\S+) verified$", r.stdout, re.M):
        lines = [l for l in read(os.path.join(c["root"], "routines", "work", day, item, "answer.txt")).splitlines() if l.startswith("SAY:")]
        url = re.search(re.escape(item) + r" published: (https://\S+)", r.stdout)
        link = (" " + url.group(1)) if url else ""
        # A STEP THAT WENT OUT WITHOUT A YES FOR ITSELF IS ALWAYS SAID (18 October 2026). It went out
        # on a kind of step the person allowed once (a MAY line on the goal card); until this change
        # only a morning brief, the next day, ever said so, and most mission controls have none.
        fields = register_fields(c, env, item)
        if fields.get("MAY") and fields.get("OUTWARD") == "yes":
            what = lines[-1][4:].strip() if lines else short(fields.get("WHAT", ""))
            said.append("Done, as you allowed: " + what + link)
            continue
        if not lines:
            continue
        said.append(lines[-1][4:].strip() + link)
    return "\n".join(said)


DUE_TAGS = ("RUNNING OUT", "SOON", "ON THE WAY", "PLENTY OF TIME", "NOT YET", "AIMING FOR",
            "TARGET TODAY", "WHEN YOU CAN", "DONE", "CALLED OFF", "TICKED OFF", "NEEDS A LOOK")


def due(c):
    day = today(c)
    env = environment(c, day)
    script = os.path.join(c["tools"], "due.js")
    try:
        # It reads the chats first (a good two and a half minutes at most) and then waits for its turn at the
        # notebook's writer lock up to twice; a test keeps this limit above all of that.
        check = run([c["node"], script, "check", "--godspeed", c["root"]], c, env, timeout=900)
        # A brief switched on for today carries the dates in its own section, from the same
        # `mc-due today`; the reminders then say nothing, so no date comes twice in a morning.
        ran, later = brief_today(c, day)
        if ran or later:
            return ""
        closed = [l.strip()[len("closed itself: "):] for l in check.stdout.splitlines() if l.strip().startswith("closed itself: ")]
        r = run([c["node"], script, "today", "--godspeed", c["root"]], c, env, timeout=300)
    except subprocess.TimeoutExpired:
        fail("The deadline reminders took too long and were stopped.")
    if r.returncode != 0:
        fail("The deadline reminders could not read your dates.", r)
    lines = [l.rstrip() for l in r.stdout.splitlines() if l.strip()]
    if not lines or lines[0].startswith(("Nothing needs saying today", "Nothing with a last day yet")):
        lines = []
    said = []
    for line in lines:
        tag = next((t for t in DUE_TAGS if line.startswith(t + " ")), None)
        said.append(tag.capitalize() + ". " + line[len(tag):].strip() if tag else line.strip())
    said += ["Closed by its own check: " + x for x in closed]
    return ("From your deadline reminders:\n" + "\n".join(said)) if said else ""


# The exit status of a day on which not even the brief without AI could be built; it printed nothing
# (scripts/morning-brief.mjs, BRIEF_FAILED).
BRIEF_FAILED = 3
# The second try after a crash or a run that was stopped, and the brief built without AI after that
# (seconds). With LIMIT they stay inside Hermes' 9000 seconds and the two hours the delivery is watched.
BRIEF_RETRY_LIMIT = 1800
BRIEF_WITHOUT_AI_LIMIT = 600
# What Settings, Routines says of a day nothing went out (brief-words.json, failure.timeout and
# failure.failed), in English for a words table that cannot be read. Never sent to the chat.
BRIEF_FALLBACK = {
    "timeout": "This morning's brief could not be written: it took too long and was stopped. Ask me for today's brief to try again.",
    "failed": "This morning's brief could not be written. Ask me for today's brief to try again; if it fails again, look at Settings, Routines.",
}


def brief_words(c, key):
    """One phrase of the brief's words table (notebook/core/brief-words.json) in the brief's language
    (the installation's), else in English; None when the table cannot be read."""
    table = c.get("brief_words") or os.path.join(os.path.dirname(os.path.dirname(c.get("brief") or "")), "core", "brief-words.json")
    try:
        with open(table, encoding="utf-8") as f:
            row = json.load(f).get(key) or {}
    except Exception:
        return None
    language = str((settings_record(c, "installation") or {}).get("language") or "").strip().lower()[:2]
    phrase = row.get(language) or row.get("en")
    return phrase if isinstance(phrase, str) and phrase.strip() else None


def brief(c):
    """The Morning brief routine: the notebook's own briefing, its words printed for Hermes to deliver.

    A BRIEF NEVER BRINGS AN ERROR MESSAGE (20 December 2026). The brief's program writes it again or
    builds it without AI when the AI fails (scripts/morning-brief.mjs). When the program itself crashes
    or runs out of time, it runs once more (--again: a brief that run saved before it was stopped is
    printed), and after that the brief is built without AI (--without-ai). Only when even that cannot be
    built does nothing go out: the run is kept as failed, so Settings, Routines shows it
    (starting-routines.mjs, routineStatus), and the program filed a repair item for Mission Control.
    Every text this prints is a brief, and every brief earns its morning sticker, which the cron
    provider sends right above it (remember_morning_sticker, morning_sticker)."""
    day = today(c)
    env = environment(c, day)
    kind, last = "failed", None
    for limit, again in ((LIMIT, []), (BRIEF_RETRY_LIMIT, ["--again"])):
        try:
            r = run([c["node"], c["brief"], "--routine-status", *again], c, env, timeout=limit)
        except subprocess.TimeoutExpired:
            kind, last = "timeout", None
            continue
        if r.returncode == 0:
            return delivered_brief(c, day, r.stdout)
        if r.returncode == BRIEF_FAILED:
            return brief_failed(c, r, kind)
        kind, last = "failed", r
    log_last_line(last)
    try:
        k = run([c["node"], c["brief"], "--routine-status", "--without-ai", kind], c, env, timeout=BRIEF_WITHOUT_AI_LIMIT)
    except Exception:
        return brief_failed(c, None, kind)
    if k.returncode == 0:
        return delivered_brief(c, day, k.stdout)
    return brief_failed(c, k, kind)


def delivered_brief(c, day, stdout):
    """A run that printed a brief (or nothing, for a brief already delivered today)."""
    text = (stdout or "").strip()
    if text:
        remember_morning_sticker(c, day, text)
    return text


def log_last_line(result):
    """Why, for the run's own log: the program's last line on stderr, never on stdout, which is the person's."""
    lines = [l for l in ((result.stderr if result is not None else "") or "").splitlines() if l.strip()]
    if lines:
        sys.stderr.write(lines[-1].strip()[:300] + "\n")


def brief_failed(c, result, kind="failed"):
    """Nothing could be built today: nothing goes to the chat, and the run is kept as failed with the
    sentence Settings, Routines shows."""
    log_last_line(result)
    sentence = brief_words(c, "failure." + kind) or BRIEF_FALLBACK.get(kind) or BRIEF_FALLBACK["failed"]
    remember(c, "brief", sentence)
    return ""


BRIEF_STICKER = "godspeed-brief-sticker.json"
BRIEF_STICKER_INTENT = "godspeed-brief-sticker-intent.json"
# All of one brief's morning stickers, so that this process ends well inside the 10 seconds the cron provider
# waits for it (godspeed-cron-provider.py, STICKER_SECONDS): the sticker plugin alone would take up to 12.
MORNING_STICKER_SECONDS = 7
STICKERS = "hermes-telegram-stickers"
_sticker_logged = set()


def sticker_note(kind, detail=""):
    """One line on stderr (the run's own log, never the person's) per kind of failure and process."""
    if kind not in _sticker_logged:
        _sticker_logged.add(kind)
        sys.stderr.write("the morning sticker was not sent (%s) %s\n" % (kind, str(detail)[:160]))


def dotenv(c):
    """HERMES_HOME/.env as a dict (plain KEY=VALUE lines); empty when it cannot be read."""
    found = {}
    try:
        with open(os.path.join(c["home"], ".env"), encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, value = line.split("=", 1)
                    key = key.strip()
                    if key.startswith("export "):
                        key = key[7:].strip()
                    found[key] = value.strip().strip("\"'")
    except Exception:
        pass
    return found


def sticker_module(c):
    """The sticker plugin as Hermes installed it (HERMES_HOME/plugins/hermes-telegram-stickers), loaded
    here by its file, because this script runs in a process of its own where Hermes loaded no plugin."""
    import importlib.util
    folder = os.path.join(c["home"], "plugins", STICKERS)
    spec = importlib.util.spec_from_file_location("godspeed_brief_" + STICKERS.replace("-", "_"),
                                                  os.path.join(folder, "__init__.py"),
                                                  submodule_search_locations=[folder])
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def plain_yaml_entry(text):
    """The mapping under plugins.entries.<sticker plugin> of a config.yaml, read line by line with no YAML
    library: indented "key: value" lines only, a value being a scalar or a one-line [a, b] list. What
    Hermes writes and what the notebook writes read back whole; anything fancier is left to PyYAML."""
    path, found = [], {}
    for raw in text.splitlines():
        line = raw.split(" #")[0].rstrip()
        if not line.strip() or line.lstrip().startswith("#") or ":" not in line or line.lstrip().startswith("- "):
            continue
        indent = len(line) - len(line.lstrip())
        key, _, value = line.strip().partition(":")
        key, value = key.strip().strip("\"'"), value.strip()
        while path and path[-1][0] >= indent:
            path.pop()
        where = [k for _, k in path]
        if value == "":
            path.append((indent, key))
        elif where[:3] == ["plugins", "entries", STICKERS] and len(where) == 4:
            if value.startswith("[") and value.endswith("]"):
                found.setdefault(where[3], {})[key] = [v.strip().strip("\"'") for v in value[1:-1].split(",") if v.strip()]
            else:
                found.setdefault(where[3], {})[key] = value.strip("\"'")
    return found


def sticker_config(c):
    """The plugin's settings the way Hermes' ctx.get_config reads them: config.yaml
    plugins.entries.<id>.settings.<key>, then the older .config subtree."""
    with open(os.path.join(c["home"], "config.yaml"), encoding="utf-8") as f:
        text = f.read()
    try:
        import yaml
        entry = (((yaml.safe_load(text) or {}).get("plugins") or {}).get("entries") or {}).get(STICKERS) or {}
    except ImportError:
        entry = plain_yaml_entry(text)
    def get(key, default=""):
        for tree in ("settings", "config"):
            value = (entry.get(tree) or {}).get(key) if isinstance(entry.get(tree), dict) else None
            if value not in (None, ""):
                return value
        return default
    return get


def remember_morning_sticker(c, day, text):
    """Only a full brief may earn a sticker: the hash of the text this run printed, never its words,
    which morning_sticker compares with the text Hermes is about to deliver."""
    temp = None
    try:
        record = {"day": day, "hash": hashlib.sha256(text.encode("utf-8")).hexdigest()}
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=c["home"], delete=False) as f:
            temp = f.name
            json.dump(record, f)
        os.replace(temp, os.path.join(c["home"], BRIEF_STICKER_INTENT))
    except Exception as error:
        sticker_note("intent", error)
    finally:
        if temp and os.path.exists(temp):
            with contextlib.suppress(OSError):
                os.unlink(temp)


def morning_sticker(c, request):
    """Right before Hermes delivers a job's text (godspeed-cron-provider.py, morning_sticker): the morning
    sticker goes to the chats in the request when the text is a morning brief, so that it sits right
    above it. The notebook's own briefing counts only with the very text its routine marked today
    (remember_morning_sticker); any other job only when one of its skills declares that it carries
    the brief (carries_brief), the way the brief that runs on its owner's server does. What it tried,
    for morning_sticker_after, or None when nothing waits for the brief's delivery."""
    day = today(c)
    job = request.get("job") or {}
    if os.path.basename(str(job.get("script") or "")) == BRIEF_SCRIPT:
        try:
            with open(os.path.join(c["home"], BRIEF_STICKER_INTENT), encoding="utf-8") as f:
                mark = json.load(f) or {}
        except (OSError, ValueError):
            return None
        if mark.get("day") != day or mark.get("hash") != request.get("digest"):
            return None
    elif not carries_brief(c, job):
        return None
    return send_morning_sticker(c, day, [tuple(chat) for chat in request.get("chats") or []])


def stickered(c, day):
    try:
        with open(os.path.join(c["home"], BRIEF_STICKER), encoding="utf-8") as f:
            return (json.load(f) or {}).get("stickered") == day
    except Exception:
        return False


def use_up_the_day(c, day):
    """The day's morning sticker is done (HERMES_HOME/godspeed-brief-sticker.json, which outside scripts read too)."""
    path = os.path.join(c["home"], BRIEF_STICKER)
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump({"stickered": day}, f)
    os.replace(path + ".tmp", path)


def sticker_plugin(c):
    """The sticker plugin with this home's bot token and settings, as Hermes would give them to it."""
    env = dict(os.environ)
    for key, value in dotenv(c).items():
        env.setdefault(key, value)
    for key in ("TELEGRAM_BOT_TOKEN", "STICKERS_SET", "STICKERS_TAGS", "STICKERS_PLATFORMS", "STICKERS_CHAT", "STICKERS_API_BASE"):
        if env.get(key):
            os.environ.setdefault(key, env[key])
    plugin = sticker_module(c)
    try:
        plugin.sender.use_config(sticker_config(c))
    except Exception as error:
        sticker_note("settings", error)
    return plugin


def send_morning_sticker(c, day, chats):
    """Silently send the current set's morning sticker to each (chat, topic), once a day. The day is used up
    only once the brief's text went out (morning_sticker_after), or at once when stickers are off or the set
    has no morning sticker. All of them stay within MORNING_STICKER_SECONDS. Returns {"stickers": [[chat,
    message id], ...]} for a sticker that was tried, so a lone one can be taken back, or None when nothing was tried."""
    if not chats or stickered(c, day):
        return None
    sent = []
    started = time.monotonic()
    try:
        plugin = sticker_plugin(c)
        # The plugin says only "sent"; the message ids come from its own Bot API answers.
        call = getattr(plugin.sender, "_call", None)
        if callable(call):
            def kept(token, method, payload, *args, **kwargs):
                answer = call(token, method, payload, *args, **kwargs)
                if method == "sendSticker" and isinstance(answer, dict) and answer.get("ok"):
                    sent.append([str(payload.get("chat_id")), (answer.get("result") or {}).get("message_id")])
                return answer
            plugin.sender._call = kept
        for chat, thread in chats:
            left = MORNING_STICKER_SECONDS - (time.monotonic() - started)
            if left < 1:
                sticker_note("no-time", "after %d seconds" % MORNING_STICKER_SECONDS)
                break
            # The plugin keeps one send within its BUDGET, read at every send.
            plugin.sender.BUDGET = min(getattr(plugin.sender, "BUDGET", left), left)
            outcome = str(plugin.send_tag("morning", platform="telegram", chat_id=chat, thread_id=thread, silent=True))
            if outcome.startswith("off") or outcome == "unknown-tag":
                use_up_the_day(c, day)
                return None
            if outcome != "sent":
                sticker_note(outcome.split(":")[0], outcome)
    except Exception as error:
        sticker_note("raised", error)
    return {"stickers": sent}


def morning_sticker_after(c, request):
    """After Hermes delivered the brief's text, or could not (godspeed-cron-provider.py, morning_sticker_after):
    a brief that reached a chat its sticker went to uses the day up. The stickers in the request are those whose
    chat the text did not reach: each is taken back (Telegram's deleteMessage; a failed delete is only noted), so it
    never stands alone, and when the text reached none of them the day stays open, so the brief's next run brings
    its sticker right above it again."""
    if request.get("delivered"):
        try:
            use_up_the_day(c, today(c))
        except Exception as error:
            sticker_note("day", error)
    try:
        stickers = [s for s in request.get("stickers") or [] if isinstance(s, list) and len(s) == 2 and s[1]]
        if not stickers:
            return
        plugin = sticker_plugin(c)
        for chat, message in stickers:
            answer = plugin.sender._call(os.environ.get("TELEGRAM_BOT_TOKEN", ""), "deleteMessage",
                                         {"chat_id": chat, "message_id": message})
            if not (isinstance(answer, dict) and answer.get("ok")):
                sticker_note("not-taken-back", answer)
    except Exception as error:
        sticker_note("not-taken-back", error)


def brief_delivery(c):
    """Records the delivery status on the saved brief. Hermes sends the brief."""
    try:
        r = run([c["node"], c["brief_delivery"]], c, environment(c, today(c)), timeout=300)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        fail("The brief delivery check could not run.", r)
    return ""


def brief_collect(c):
    """The Brief collection (notebook/scripts/brief-collect.mjs): every source of the morning brief read
    into the list kept on this computer, half an hour before the brief. It says nothing: a source that
    fails is recorded for the brief, and only a failure of the notebook's own files fails the run, in
    a sentence that carries nothing it collected."""
    try:
        r = run([c["node"], c["brief_collect"]], c, environment(c, today(c)), timeout=900)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        fail("The brief collection could not run.", r)
    return ""


def brief_misses(c):
    """The weekly count of missed stories (notebook/scripts/brief-misses.mjs): on Sundays an AI searches
    the week's news in the person's areas on its own, and each story that touched what is at stake and
    never reached a brief has the source that would have caught it added; the next brief tells it. It
    says nothing itself. 36 searches at least 20 seconds apart, and two AI calls of up to ten minutes."""
    try:
        r = run([c["node"], c["brief_misses"], "--add"], c, environment(c, today(c)), timeout=5400)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        fail("The weekly count of missed stories could not run.", r)
    return ""


NOTICES_SAID = "godspeed-notices-said.json"


CLAIM_STALE = 900  # seconds: longer than say() may take, so a claim whose run died can be taken over


def said_ids(said_file):
    try:
        with open(said_file, encoding="utf-8") as f:
            return list((json.load(f) or {}).get("ids", []))
    except Exception:
        return []


def claim(said_file, notice_id):
    """Take the right to say one notice, or None. The two 15-minute routines can run at once; the
    claim (an exclusive file per notice) covers selection through marking, so only one says it."""
    path = "%s.%s.claim" % (said_file, hashlib.sha256(notice_id.encode("utf-8")).hexdigest()[:16])
    for _ in range(2):
        try:
            os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
            return path
        except FileExistsError:
            try:
                if time.time() - os.path.getmtime(path) < CLAIM_STALE:
                    return None
                os.rename(path, "%s.stale-%d" % (path, os.getpid()))
                os.remove("%s.stale-%d" % (path, os.getpid()))
            except OSError:
                return None
    return None


def release(path):
    try:
        os.remove(path)
    except OSError:
        pass


# A report of something that failed on our side is never said in the chat any more (#1618). Versions 2.0.3
# and 2.0.4 queued three kinds of them, and one still waiting at the upgrade must not be said: an ordinary
# outage ("connection-notice-<connection>-other-<day>", connection-check.mjs), the routines that failed or
# missed their time ("connection-notice-routines-<day>-<hash>", routine-check.mjs) and a notebook routine
# that gave up ("routine-gave-up-<receipt>", jobs/scheduler.mjs). A request only the person can fulfil
# ("connection-notice-<connection>-<day>", "connection-notice-evening-...") matches none of them.
RETIRED_NOTICE = re.compile(r"^(connection-notice-[a-z]+-other-|connection-notice-routines-|routine-gave-up-)")
NOT_SENT_RETIRED = "A report of a failure of our own, which Godspeed no longer sends to the chat, so it was kept and not sent."


def retire_old_failures(c):
    """Marks every waiting notice of the retired kinds not_sent, under the lock the notebook's writer takes,
    the way held_ids marks what came before the sender. A queue that cannot be read is left alone."""
    queued = c.get("notices")
    if not queued or not os.path.exists(queued):
        return
    try:
        with notices_lock(queued + ".lock"):
            with open(queued, encoding="utf-8") as f:
                data = json.loads(f.read())
            if not isinstance(data, dict) or not isinstance(data.get("notices"), list):
                return
            at = now_ms()
            said = set(said_ids(os.path.join(c["home"], NOTICES_SAID)))  # what the person got stays as it was
            marked = [dict(n, not_sent={"reason": NOT_SENT_RETIRED, "at": at}) if isinstance(n, dict) and isinstance(n.get("id"), str) and RETIRED_NOTICE.match(n["id"]) and n["id"] not in said and not n.get("not_sent") else n for n in data["notices"]]
            if marked != data["notices"]:
                tmp = "%s.%d.tmp" % (queued, os.getpid())
                with open(tmp, "w", encoding="utf-8") as f:
                    f.write(json.dumps(dict(data, notices=marked), indent=2) + "\n")
                os.replace(tmp, queued)
    except Exception:
        return


def notice(c, only=""):
    """The oldest thing the notebook queued for the person (core/notices.mjs) that this machine has
    not said and no other run is saying, claimed, as (notice, said file, claim); or None. One a run:
    a message is about one thing. Whoever gets it releases the claim (tick).
    only limits it to notices whose id starts with it, so a routine says what it queued and leaves
    the rest to the notice routines; a notice with that prefix and no text raises ValueError, and
    so does an unreadable queue.
    Entries that are not objects with a string id are ignored."""
    queued = c.get("notices")
    if not queued:
        return None
    waiting = []
    before_sender = held_ids(c)
    retire_old_failures(c)
    try:
        with open(queued, encoding="utf-8") as f:
            text = f.read()
        if text.strip():
            waiting = [n for n in json.loads(text).get("notices", []) if isinstance(n, dict) and isinstance(n.get("id"), str) and n["id"].startswith(only) and n["id"] not in before_sender and not n.get("not_sent")]
    except FileNotFoundError:
        return None
    except Exception:
        # Whoever asks for its own notices must hear that the queue is unreadable; the general notice routine just has nothing to say.
        if only:
            raise
        return None
    if only and any(not isinstance(n.get("text"), str) or not n["text"].strip() for n in waiting):
        raise ValueError("a queued notice has no text")
    waiting = [n for n in waiting if isinstance(n.get("text"), str) and n["text"].strip()]
    said_file = os.path.join(c["home"], NOTICES_SAID)
    for n in waiting:
        if not n["id"].startswith(only) or n["id"] in said_ids(said_file):
            continue
        held = claim(said_file, n["id"])
        if not held:
            continue
        if n["id"] in said_ids(said_file):  # said by a run that finished between the look and the claim
            release(held)
            continue
        return n, said_file, held
    return None


@contextlib.contextmanager
def one_at_a_time(path):
    """Holds an operating-system lock on path, waiting for it: it goes with the process that holds
    it, so it can neither be stolen from a live holder nor outlive a dead one."""
    with open(path, "a+b") as f:
        if os.name == "nt":
            import msvcrt
            f.seek(0)
            while True:
                try:
                    msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)
                    break
                except OSError:
                    continue
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if os.name == "nt":
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)


@contextlib.contextmanager
def notices_lock(path, wait=30.0):
    """The lock the notebook's own writer takes on the queued notices (notices.json.lock, made with an
    exclusive create and holding {pid, at, token}), so that a program queueing a notice at the same moment
    waits instead of both writing the list each read. One whose holder is gone, or older than a minute (a
    change here takes milliseconds), is taken over."""
    import uuid
    token = uuid.uuid4().hex
    deadline = time.time() + wait
    while True:
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            break
        except (FileExistsError, PermissionError) as error:
            # PermissionError: Windows answers so for a lock its holder is deleting this very moment.
            if time.time() > deadline:
                if isinstance(error, PermissionError):
                    raise
                raise TimeoutError("The queued notices are still being written")
            try:
                if time.time() - os.path.getmtime(path) > 60:
                    os.unlink(path)
            except OSError:
                pass
            time.sleep(0.03)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(json.dumps({"pid": os.getpid(), "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z", "token": token}))
    try:
        yield
    finally:
        try:
            with open(path, encoding="utf-8") as f:
                mine = json.loads(f.read()).get("token") == token
            if mine:
                os.unlink(path)
        except (OSError, ValueError):
            pass


def mark_said(n, said_file):
    """Adds the notice to what this machine has said, on top of what is there now (the caller holds
    the notices lock, since runs saying different notices all write this one file)."""
    keep = (said_ids(said_file) + [n["id"]])[-200:]
    tmp = "%s.%d.tmp" % (said_file, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"ids": keep}, f)
    os.replace(tmp, said_file)


def report_program(c, env, args, stdin, timeout):
    """One run of the notebook's notebook/scripts/background-report.mjs."""
    return subprocess.run([c["node"], c["reports"]] + args + ["--godspeed", c["root"], "--home", c["home"]], cwd=c["root"], env=env,
                          input=stdin, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)


def reports(c, env, args, stdin, timeout):
    """core/background-reports.mjs through its script (notebook/scripts/background-report.mjs): its
    stdout, or None where no script is configured. A message that could not be recorded does not go
    out: a run that fails says so and the notice stays unsaid."""
    if not c.get("reports"):
        return None
    try:
        r = report_program(c, env, args, stdin, timeout)
    except Exception:
        fail("What was sent to you could not be recorded in your notebook.")
    if r.returncode != 0:
        fail("What was sent to you could not be recorded in your notebook.", r)
    return r.stdout.strip()


def say(c, env, n):
    """The words for a notice: written with the chat's guidance and recorded where the chat reads it
    (its plain text where no script is configured)."""
    return reports(c, env, ["say"], json.dumps(n), 360) or n["text"]


def record(c, env, kind, text):
    """A routine's own words, recorded as printed."""
    reports(c, env, ["record", "--routine", kind], text, 120)


def say_claimed(c, env, found):
    """Says a claimed notice and marks it said, then releases the claim."""
    n, said_file, held = found
    try:
        with one_at_a_time(said_file + ".lock"):  # the notebook has one writer at a time
            words = say(c, env, n)
            mark_said(n, said_file)
    finally:
        release(held)
    return words


def tick(c, env, kind, r):
    """What a 15-minute routine says: its own line when it has one, else the oldest fresh notice,
    else (a program that failed) its failure. Returns (text, already recorded)."""
    own = r.stdout.strip() if r is not None and r.returncode == 0 else ""
    if own:
        return own, False
    # On a mission control not made from the starter Hermes keeps its own cron.wrap_response, so a
    # notice said here would end with "stop reminder <journal or coach>" (#712). The notice sender says
    # them there; held_ids still runs, since whichever reader comes first holds what came before it.
    if c.get("adopted"):
        held_ids(c)
        return "", True
    found = notice(c)
    if found:
        return say_claimed(c, env, found), True
    return "", True


NOTICES_STARTED = "godspeed-notices-started"
NOT_SENT_BEFORE_SENDER = "Queued before Godspeed began sending notices on this machine, so it was kept and not sent."


def now_ms():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def held_ids(c):
    """The ids of every notice queued before the notice sender first started, in a mission control not
    made from the starter (#225); empty in any other. The first call there marks all queued notices
    not_sent and records their ids in the marker file, a permanent set kept apart from the bounded
    said history, and notice() refuses every id in it. That also covers a producer's stale write of the
    whole queue that brings one back unmarked; a notice queued later has a new id. It all happens under
    the lock every delivery path takes, and the marker is published whole, so a run that sees it sees a
    finished hold. A queue that cannot be read raises, so the run fails and says nothing."""
    queued = c.get("notices")
    if not c.get("adopted") or not queued:
        return set()
    marker = os.path.join(c["home"], NOTICES_STARTED)
    said_file = os.path.join(c["home"], NOTICES_SAID)
    with one_at_a_time(said_file + ".lock"):
        if not os.path.exists(marker):
            at = now_ms()
            ids = []
            with notices_lock(queued + ".lock"):
                try:
                    with open(queued, encoding="utf-8") as f:
                        data = json.loads(f.read())
                except FileNotFoundError:
                    data = None
                if data is not None:
                    if not isinstance(data, dict) or not isinstance(data.get("notices"), list):
                        raise ValueError("the queued notices cannot be read")
                    ids = [n["id"] for n in data["notices"] if isinstance(n, dict) and isinstance(n.get("id"), str)]
                    held = [dict(n, not_sent={"reason": NOT_SENT_BEFORE_SENDER, "at": at}) if isinstance(n, dict) and not n.get("not_sent") else n for n in data["notices"]]
                    if held != data["notices"]:
                        tmp = "%s.%d.tmp" % (queued, os.getpid())
                        with open(tmp, "w", encoding="utf-8") as f:
                            f.write(json.dumps(dict(data, notices=held), indent=2) + "\n")
                        os.replace(tmp, queued)
            tmp = "%s.%d.tmp" % (marker, os.getpid())
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump({"at": at, "ids": ids}, f)
            os.replace(tmp, marker)
        try:
            with open(marker, encoding="utf-8") as f:
                return set(json.load(f).get("ids", []))
        except Exception:
            return set()


def notices(c):
    """The notice sender of a mission control not made from the starter (#225): it says the oldest queued
    notice and nothing else."""
    env = environment(c, today(c))
    found = notice(c)
    return (say_claimed(c, env, found), True) if found else ("", True)


def journal_tick(c):
    day = today(c)
    env = environment(c, day)
    env["GODSPEED_JOURNAL_APP"] = c.get("journal_app") or ""
    try:
        r = run([c["node"], c["journal"], "tick", "--godspeed", c["root"]], c, env, timeout=600)
    except subprocess.TimeoutExpired:
        r = None
    text, recorded = tick(c, env, "journal-tick", r)
    if not text and (r is None or r.returncode != 0):
        fail("The journal's check-ins could not run.", r)
    return text, recorded


# ===================================================================== THE NIGHT CHAT TIDY-UP
#
# WHY THIS EXISTS (26 October 2026). The assistant keeps a chat app's chat as one long conversation
# and summarises its older part once it passes its threshold (compression.threshold_tokens). It does
# that BEFORE answering the message that crossed the line, and a summary takes minutes: a real
# message waited 4 min 9 s while 348 messages became 43, and all the person saw was "typing". The
# assistant has no idle-time summarising of its own (idle_compact_after_seconds also runs before the
# next reply) and no compress command.
#
# The gateway refuses an outside summary of a chat app's chat (Hermes 0.22.5: session.compress,
# session.mutate compress and command.dispatch /compress all answer that the gateway owns it). What
# it runs itself is the handler behind the owner's own /compress in the chat app, and a plugin is the
# supported way to run code in the gateway: the godspeed-chat-tidy plugin
# (assistant-files/godspeed-chat-tidy) runs there. This routine leaves its request, one small file naming
# the chat and its stored conversation, in a folder of the assistant's home; the plugin answers it
# there, and the routine then checks in the database that the conversation really got shorter. Only
# that check makes a run "tidied".
# Until 28 December 2026 the request went over a second control channel (python -m tui_gateway.entry)
# whose only work was to leave that same file. Hermes 1.0 refuses such a channel while its gateway
# runs, which is always, so the tidy-up failed every night (issue #1609). The folder needs no channel
# and works with every Hermes the plugin runs in.
#
# RULES IT HOLDS ITSELF TO
#   - It only ever summarises the conversation the gateway's routing table names for the owner's
#     chat: it names that key and session id to the plugin, which refuses anything else, also a
#     route that has moved since; a route that moves during the summary is never called tidied.
#   - It does nothing while the chat is in use: last message less than --idle-minutes ago, an open
#     turn lease on any conversation of its chain (the plugin also refuses while a turn runs).
#   - It does nothing below --min-tokens (the last real prompt size the gateway recorded), because
#     summarising an already short chat only rewrites the summary.
#   - It talks to the assistant only through that request, and opens the database read-only. A
#     refusal or a chat that did not get shorter is logged as such and is not a failed run.
#   - It sends nothing to the chat. Its output is its log, which goes to the error stream so that
#     what the routine prints for the person stays empty: the assistant's silence, so nothing is
#     sent and no note is saved. A run that went wrong says one sentence and exits non-zero.
#
# The assistant's home, the assistant's own Python and the working folder come from this install
# (godspeed-routines.json, written by starting-routines.mjs), never from a path written by hand.
#
# By hand, from the assistant's scripts folder:
#   godspeed-chat-tidy.py --dry-run   find the chat and say what it would do
#   godspeed-chat-tidy.py --force     summarise whatever its size (a chat in use is still left alone)
#
# The routing key of the owner's own chat in a chat app. The app's name is the routing table's, so a
# chat app the gateway routes the same way needs no new code here (today: telegram, a private chat).
# "local" is no chat app: it is the assistant's own terminal and desktop app, which the assistant
# routes the same way, one key per conversation (agent:main:local:dm:local-<id>). Until 27 October
# 2026 it counted, so on a machine where the owner had once talked to the assistant in its terminal
# the routine found two chats beside a Telegram one and refused every night ("found 2"), and with no
# chat app at all it would have summarised a terminal conversation.
CHAT_KEY_LIKE = "agent:main:%:dm:%"
CHAT_KEY = re.compile(r"^agent:main:(?!(?:local|cli|tui|cron|webhook|api_server):)[^:]+:dm:.+$")


def chat_log(line):
    sys.stderr.write(time.strftime("%Y-%m-%d %H:%M:%S UTC ", time.gmtime()) + line + "\n")
    sys.stderr.flush()


def chat_db(c):
    """The assistant's own database, read-only. A path becomes a URI through as_uri(), because a
    Windows path is none as it stands and a space or a hash in it would end the file name."""
    file = os.path.join(c["home"], "state.db")
    if not os.path.isfile(file):
        fail("The assistant keeps no chat on this machine yet.")
    try:
        return sqlite3.connect(Path(file).as_uri() + "?mode=ro", uri=True, timeout=30)
    except sqlite3.Error as error:
        fail("The assistant's chat could not be opened: %s" % error)


def chat_session(c, con):
    """The (session key, stored conversation) the gateway currently routes the owner's chat to, or None while it
    routes none: the routine is made from the moment a chat app is connected, and a chat app
    connected today has nothing routed until the first message. Nothing to tidy up is not a failure. More than
    one chat is: acting then could summarise the wrong conversation, which is the one thing this
    must never do."""
    scope = os.path.join(c["home"], "sessions")
    try:
        rows = [row for row in con.execute(
            "select session_key, entry_json from gateway_routing where scope = ? and session_key like ?",
            (scope, CHAT_KEY_LIKE)).fetchall() if CHAT_KEY.match(row[0] or "")]
    except sqlite3.Error as error:
        fail("The assistant's routing table could not be read: %s" % error)
    if not rows:
        return None
    if len(rows) > 1:
        fail("Expected one chat of the owner's in the assistant's routing table, found %d." % len(rows))
    try:
        entry = json.loads(rows[0][1] or "{}")
    except ValueError:
        entry = {}
    if not entry.get("session_id"):
        fail("The assistant's routing table names no stored conversation for %s." % rows[0][0])
    return rows[0][0], entry["session_id"]


def chat_state(con, session_id):
    """The last prompt size the gateway recorded, when the last message was, and open turn leases."""
    row = con.execute("select model_config from sessions where id = ?", (session_id,)).fetchone()
    if row is None:
        fail("The stored conversation %s was not found." % session_id)
    try:
        anchor = (json.loads(row[0] or "{}").get("_usage_anchor") or {})
    except ValueError:
        anchor = {}
    last = con.execute("select max(timestamp) from messages where session_id = ?", (session_id,)).fetchone()[0]
    # A turn lease is keyed by the lineage root (the first conversation this one continues), so look
    # for one on every conversation in the chain.
    chain, sid = [], session_id
    while sid and sid not in chain and len(chain) < 50:
        chain.append(sid)
        parent = con.execute("select parent_session_id from sessions where id = ?", (sid,)).fetchone()
        sid = parent[0] if parent else None
    marks = ",".join("?" * len(chain))
    leases = con.execute(
        "select count(*) from session_turn_leases where expires_at > ? and conversation_id in (%s)" % marks,
        (time.time(), *chain)).fetchone()[0]
    return anchor.get("prompt_tokens"), last, leases


# The folder in the assistant's home where the godspeed-chat-tidy plugin finds a request (a test holds
# this name and the request's two fields equal to the plugin's).
CHAT_TIDY_REQUESTS = "godspeed-chat-tidy-requests"


def chat_messages(con, session_id):
    """How many messages the assistant still sends with the chat. Hermes 1.0 keeps the summarised ones in
    the table, marked, and adds the summary beside them, so counting every row said "not shorter" after
    a summary that worked (issue #1609). An older Hermes deletes them and has no marks."""
    columns = {row[1] for row in con.execute("pragma table_info(messages)")}
    live = "".join(" and coalesce(%s, %d) = %d" % (name, value, value)
                   for name, value in (("active", 1), ("compacted", 0)) if name in columns)
    return con.execute("select count(*) from messages where session_id = ?" + live, (session_id,)).fetchone()[0]


def chat_route(c):
    """The owner's chat as the routing table has it right now: (session key, session id) or None."""
    con = chat_db(c)
    try:
        return chat_session(c, con)
    finally:
        con.close()


def ask_for_the_summary(c, key, session_id, claim_timeout, answer_timeout):
    """Leaves the request for the plugin in the running gateway and returns its one line. A gateway that
    does not take the request is not running (the plugin looks twice a second); one that takes it and
    never answers is a failed run."""
    folder = os.path.join(c["home"], CHAT_TIDY_REQUESTS)
    name = os.path.join(folder, uuid.uuid4().hex)
    request, claimed, answer = name + ".json", name + ".work", name + ".out"
    try:
        os.makedirs(folder, exist_ok=True)
        with open(request + ".tmp", "w", encoding="utf-8") as handle:
            json.dump({"key": key, "session_id": session_id}, handle)
        os.replace(request + ".tmp", request)
    except OSError as error:
        fail("The chat tidy-up could not leave its request for the assistant: %s" % error)
    try:
        end = time.time() + claim_timeout
        while os.path.exists(request):
            if time.time() > end:
                try:
                    os.remove(request)
                except OSError:
                    continue  # taken just now
                return "refused: the assistant's gateway is not running"
            time.sleep(0.25)
        end = time.time() + answer_timeout
        while not os.path.exists(answer):
            if time.time() > end:
                fail("The assistant took the request for a summary and gave no answer within %d s." % answer_timeout)
            time.sleep(0.25)
        with open(answer, encoding="utf-8") as handle:
            return (handle.read().strip().splitlines() or [""])[0].strip()
    finally:
        for left in (request, request + ".tmp", claimed, answer):
            try:
                os.remove(left)
            except OSError:
                pass


def chat_tidy(c):
    ap = argparse.ArgumentParser(prog="godspeed-chat-tidy",
                                 description="Summarise the long chat with the assistant at night.")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--force", action="store_true", help="ignore --min-tokens")
    ap.add_argument("--min-tokens", type=int, default=60000)
    ap.add_argument("--idle-minutes", type=int, default=30)
    ap.add_argument("--claim-timeout", type=int, default=20)
    ap.add_argument("--compress-timeout", type=int, default=900)
    a = ap.parse_args()

    con = chat_db(c)
    try:
        route = chat_session(c, con)
        state = chat_state(con, route[1]) if route else None
        before = chat_messages(con, route[1]) if route else None
    finally:
        try:
            con.close()
        except sqlite3.Error:
            pass
    if not route:
        chat_log("skip: the assistant routes no chat of the owner's yet")
        return ""
    key, target = route
    tokens, last, leases = state
    idle_min = (time.time() - last) / 60 if last else None
    if idle_min is None:
        chat_log("chat %s: no messages" % target)
    else:
        chat_log("chat %s: last prompt %s tokens, last message %.0f min ago, open leases %d"
                 % (target, tokens if tokens is not None else "unknown", idle_min, leases))
    if leases:
        chat_log("skip: a turn is open")
        return ""
    if idle_min is not None and idle_min < a.idle_minutes:
        chat_log("skip: in use (quiet for less than %d min)" % a.idle_minutes)
        return ""
    if not a.force and tokens is None:
        # The assistant clears the recorded size when it summarises; it comes back with the next reply.
        chat_log("skip: no reply since the last summary")
        return ""
    if not a.force and tokens < a.min_tokens:
        chat_log("skip: below %d tokens" % a.min_tokens)
        return ""
    if a.dry_run:
        chat_log("dry run: would summarise %s (%d messages)" % (target, before))
        return ""

    started = time.time()
    line = ask_for_the_summary(c, key, target, a.claim_timeout, a.compress_timeout)
    if line.startswith("refused:"):
        chat_log("not summarised: %s" % line)
        return ""
    if not line.startswith("ok:"):
        fail("The summary command answered %r." % line[:200])
    if chat_route(c) != (key, target):
        chat_log("route moved during the summary: not tidied")
        return ""
    con = chat_db(c)
    try:
        after = chat_messages(con, target)
    finally:
        con.close()
    if after < before:
        chat_log("tidied in %.0f s: %s; messages %d -> %d" % (time.time() - started, line, before, after))
    else:
        chat_log("not tidied: %s; messages %d -> %d" % (line, before, after))
    return ""


def coach(c, command):
    day = today(c)
    env = environment(c, day)
    try:
        r = run([c["node"], c["coach"], command, "--godspeed", c["root"]], c, env, timeout=600)
    except subprocess.TimeoutExpired:
        r = None
    if command == "gate":
        return r.stdout.strip() if r is not None and r.returncode == 0 and r.stdout.strip() else NO_WAKE
    text, recorded = tick(c, env, "coach-tick", r)
    if not text and (r is None or r.returncode != 0):
        fail("The coach's reminders could not run.", r)
    return text, recorded


# Every other routine's words are recorded as printed (record); the two 15-minute routines record a
# notice themselves, when it is written (tick). These print nothing for the person or feed an agent job.
# "brief" is here too: the brief as sent stays on this computer (brief-sent.mjs), never in a synced message.
NOT_RECORDED = ("research", "coach-gate", "coach-prep", "chat-tidy", "cleanup", "now-note", "mail-count", "brief-collect", "brief-misses", "brief", "brief-delivery")


def connection_check(c, evening=False):
    """The Daily connection check (core/connection-check.mjs): it makes its calls and queues what the
    person must be told as notices. They are said in this same run only when the check succeeded; after a failure they wait
    for the next successful run. evening: the Evening connection check (ticket 17), which checks only
    what tomorrow's morning brief reads."""
    day = today(c)
    env = environment(c, day)
    try:
        held_ids(c)  # the hold must precede the check's own notices, which are not older than the sender
    except Exception:
        fail("The daily connection check could not run.")
    args = [c["node"], c["connection_check"]] + (["--evening"] if evening else [])
    if c.get("hermes"):
        args += ["--hermes", c["hermes"]]
    if c.get("hermes_source"):
        args += ["--hermes-source", c["hermes_source"]]
    try:
        r = run(args, c, env, timeout=900)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        # A failed run's result is not shown to the person, so what was queued stays unsaid for the next run that succeeds.
        fail("The daily connection check could not run.", r)
    # Claim everything queued now before saying any: saying may split a report into new notices, and
    # those wait for the notice routine rather than extending this run.
    waiting = []
    try:
        found = notice(c, only=c["connection_notice_prefix"])
        while found:
            waiting.append(found)
            found = notice(c, only=c["connection_notice_prefix"])
    except Exception:
        for _, _, held in waiting:
            release(held)
        fail("The daily connection check could not run.")
    said = []
    try:
        while waiting:
            said.append(say_claimed(c, env, waiting.pop(0)))
    finally:
        for _, _, held in waiting:
            release(held)
    return "\n\n".join(said), True


def cleanup(c):
    """The nightly cleanup (core/cleanup.mjs): its log is its output."""
    try:
        r = run([c["node"], c["cleanup"]], c, environment(c, today(c)), timeout=900)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        fail("The nightly cleanup could not run.", r)
    sys.stderr.write(r.stderr)

def now_note(c):
    """The "now" note (core/now-note.mjs). It reads the person's chats for their reminders first, up to twenty
    minutes (scripts/now-note.mjs, RECORD_MS), and builds the note from the notebook. Its log is its output."""
    try:
        r = run([c["node"], c["now_note"]], c, environment(c, today(c)), timeout=1800)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        fail("The now note could not be built.", r)
    sys.stderr.write(r.stderr)
    return ""


def mail_count(c):
    """The Mail counts (core/mail-trackers.mjs). Silent whatever happens to the mail connection: only a
    failure of the notebook's own files fails the run, with a sentence that carries no mail data."""
    try:
        r = run([c["node"], c["mail_count"]], c, environment(c, today(c)), timeout=900)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        fail("The mail counts could not be updated.")
    return ""


def workouts(c):
    """The carried Workouts importer owns its key and its normal notification channels."""
    env = environment(c, today(c))
    if c.get("workouts_notebook"):
        env["GODSPEED_WORKOUTS_NOTEBOOK"] = c["workouts_notebook"]
    try:
        r = run([c["node"], c["workouts"], "run", "--scheduled"], c, env, timeout=900)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        fail("Workouts from Hevy could not run.")
    return ""


MEMORY_DAILY_WHY = {
    "too-large": "Remember what you said could not finish: what Godspeed knows did not fit into one request.",
    "model-failed": "Remember what you said could not finish: the AI did not answer.",
    "timed-out": "Remember what you said could not finish: the AI took too long.",
    "unusable-answer": "Remember what you said could not finish: the AI answered in a way that could not be used.",
}


def memory_daily_sentence(r):
    """The program names why every piece failed as a code on its last output line (#1656); only these fixed
    sentences are shown, never its own text."""
    try:
        lines = [l for l in (r.stdout or "").splitlines() if l.strip()]
        return MEMORY_DAILY_WHY[json.loads(lines[-1])["reason"]]
    except Exception:
        return "Remember what you said could not finish."


def memory_daily(c):
    """File dated, evidenced memories from the prompt archive; it never speaks."""
    try:
        # 2100 seconds, the same as RUN_LIMIT_MS in memory-daily.mjs (a test keeps them equal, #1656).
        r = run([c["node"], c["memory_daily"]], c, environment(c, today(c)), timeout=2100)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        fail(memory_daily_sentence(r), None if memory_daily_sentence(r) != "Remember what you said could not finish." else r)
    sys.stderr.write(r.stderr)
    return ""


def day_log(c):
    """Write one note per day from both sides of the prompt archive; it never speaks."""
    try:
        r = run([c["node"], c["day_log"]], c, environment(c, today(c)), timeout=900)
    except subprocess.TimeoutExpired:
        r = None
    if r is None or r.returncode != 0:
        fail("The nightly day log could not finish.", r)
    sys.stderr.write(r.stderr)
    return ""


# Every routine wrapper the notebook writes (routineFiles in starting-routines.mjs) names one of these.
ROUTINES = {"research": research, "decide": decide, "work": work, "due": due, "brief": brief, "coach-prep": coach_prep,
            "coach-gate": lambda c: coach(c, "gate"), "coach-tick": lambda c: coach(c, "tick"),
            "journal-tick": journal_tick, "notices": notices, "chat-tidy": chat_tidy, "connection-check": connection_check,
             "cleanup": cleanup, "now-note": now_note, "mail-count": mail_count, "workouts": workouts, "memory-daily": memory_daily, "day-log": day_log,
             "brief-collect": brief_collect, "brief-misses": brief_misses, "brief-delivery": brief_delivery,
             "connection-evening": lambda c: connection_check(c, evening=True)}


def stamp(c, kind):
    """The proof of a promise kept: the person's date in routines/ran/<kind>.txt, written only for a
    routine some promise names, and never failing the run that writes it."""
    try:
        claim = "ROUTINE: " + kind
        promises = Path(c["root"]) / "work" / "promises"
        if not any(claim in (l.strip() for l in read(str(f)).splitlines()) for f in promises.glob("*.md")):
            return
        path = Path(c["root"]) / "routines" / "ran" / (kind + ".txt")
        text = today(c) + "\n"
        if read(str(path)) == text:
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = str(path) + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        os.replace(tmp, str(path))
    except Exception:
        pass


# The routines that look after this machine alone (its disk, its assistant's own chat) and say nothing;
# they run wherever Hermes runs them (native-scheduler.mjs, MACHINE_ROUTINES).
MACHINE_ROUTINES = ("cleanup", "chat-tidy")


def this_device(c):
    """This machine's name as the notebook knows it: the one it wrote into the config, else the
    server's GODSPEED_DEVICE, else the name the machine gave itself in .godspeed/device.json
    (device-id.mjs). None when none is known; the old shared name "local" names no machine."""
    for named in (c.get("device"), os.environ.get("GODSPEED_DEVICE", "").strip()):
        if isinstance(named, str) and named and named != "local":
            return named
    try:
        with open(os.path.join(c["root"], ".godspeed", "device.json"), encoding="utf-8") as f:
            named = json.load(f).get("id")
        return named if isinstance(named, str) and named and named != "local" else None
    except Exception:
        return None


# The key the notebook records a routine under, where it is not the routine's own kind: the morning
# brief's script runs "brief" and the notebook keeps it as "morning-brief" (native-scheduler.mjs, godspeedJobs).
RECORDED_AS = {"brief": "morning-brief"}


def settings_record(c, name):
    """One of the notebook's settings records, or None when it is missing, unreadable or removed."""
    if not isinstance(name, str) or not re.match(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,180}$", name) or ".." in name:
        return None
    try:
        with open(os.path.join(c["root"], "notebook", "_system", "settings", name + ".json"), encoding="utf-8") as f:
            record = json.load(f)
    except Exception:
        return None
    return record if isinstance(record, dict) and not record.get("removed_at") else None


def elsewhere(c, kind):
    """Whether another machine runs this routine (9 December 2026, #1435). Until then a routine left
    on in the Hermes of a machine the owner had moved the routines away from kept running, beside
    the new machine's own, and every message arrived twice. The notebook there pauses them on its
    next tick (native-scheduler.mjs, pauseForOwner); this is the backstop for a run before that tick,
    or with no notebook running there. It reads the owner from the notebook's own settings record,
    the way the context plugin reads its messages, and the routines that machine runs from its own
    record (routines-on-<machine>, native-scheduler.mjs, routinesOnId): a routine it does not name
    runs here as before, since the new machine may not have made it, and stopped on both machines
    would be worse than twice. It decides nothing it cannot read: no owner, a removed installation
    record, the old shared name "local", no name for this machine or no record of the owner's all
    run as before."""
    if kind in MACHINE_ROUTINES:
        return False
    owner = (settings_record(c, "installation") or {}).get("owner")
    if not isinstance(owner, str) or not owner or owner == "local":
        return False
    device = this_device(c)
    if not device or owner == device:
        return False
    theirs = settings_record(c, "routines-on-" + owner) or {}
    keys = theirs.get("keys") if theirs.get("machine") == owner else None
    return isinstance(keys, list) and RECORDED_AS.get(kind, kind) in keys


def main(kind):
    c = config()
    if elsewhere(c, kind):
        # Quiet, and the talk gate keeps its agent asleep: an empty gate would wake it.
        if kind == "coach-gate":
            sys.stdout.buffer.write((NO_WAKE + "\n").encode("utf-8"))
            sys.stdout.flush()
        return
    out = ROUTINES[kind](c)
    if not FAILED_THIS_RUN:
        stamp(c, kind)
    out, recorded = out if isinstance(out, tuple) else (out, kind in NOT_RECORDED)
    if out:
        if not recorded:
            record(c, environment(c, today(c)), kind, out)
        # UTF-8 whatever the console's code page: a curly quote must not end the run on Windows.
        sys.stdout.buffer.write((out + "\n").encode("utf-8"))
        sys.stdout.flush()


if __name__ == "__main__" and len(sys.argv) == 3 and sys.argv[1] in ("--morning-sticker", "--morning-sticker-after"):
    # Managed store Python has no Hermes package on its cold subprocess path.
    sys.path.insert(0, sys.argv[2])
    asked = json.loads(sys.stdin.buffer.read().decode("utf-8") or "{}")
    if sys.argv[1] == "--morning-sticker":
        tried = morning_sticker(config(), asked)
        if tried is not None:
            sys.stdout.write(json.dumps(tried) + "\n")
    else:
        morning_sticker_after(config(), asked)
