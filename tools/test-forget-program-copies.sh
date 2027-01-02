#!/usr/bin/env bash
# A forgotten chat leaves the AI programs on this computer (tools/forget-program-copies).
#
# TWO THINGS MUST NEVER HAPPEN. Something of another conversation is removed or changed, or something of the
# forgotten one is left and the computer says it is done. So every check here looks at both chats of a program:
# the one's words in the bytes of every file, the other one through the collector's own readers and, row by row
# and byte by byte, against what was there before.
#
# THIS PROGRAM DELETES FILES, so it never sees a real home. test-guard.bash gives every test a throwaway one and
# names the folder of them all in GODSPEED_FORGET_ONLY_UNDER, and the program stops when anything it would change
# lies outside (the first check). The databases are made with the programs' own tables (Hermes 0.21, OpenCode 1.18, Codex 0.155).
#
# Usage: bash tools/test-forget-program-copies.sh
set -u
. "$(dirname "$0")/test-guard.bash"
HERE="$(cd "$(dirname "$0")" && pwd)"
PY="${PYTHON:-python3}"; command -v "$PY" >/dev/null 2>&1 || PY=python
export PYTHONDONTWRITEBYTECODE=1 PYTHONUTF8=1
"$PY" - "$HERE" "$TEST_GUARD_HOME" "$PY" <<'PYEOF'
import glob, importlib.machinery, importlib.util, json, os, shutil, socket, sqlite3, subprocess, sys, time
from datetime import datetime, timezone

HERE, BASE = (os.path.realpath(p) for p in sys.argv[1:3])
TOOL = os.path.join(HERE, "forget-program-copies")
PYTHON = sys.argv[3]  # by its name: the Python of the Windows Store looks for its own file under LOCALAPPDATA
loader = importlib.machinery.SourceFileLoader("arc", os.path.join(HERE, "mc-prompt-archive"))
arc = importlib.util.module_from_spec(importlib.util.spec_from_loader("arc", loader))
loader.exec_module(arc)
fails = []


def check(good, what, more=""):
    print("  %s %s" % ("ok  " if good else "FAIL", what))
    if not good:
        fails.append(what)
        if more:
            print("       %s" % more)


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(text if isinstance(text, bytes) else text.encode("utf-8"))


def read(path):
    with open(path, "rb") as fh:
        return fh.read()


def lines(*rows):
    return "".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows)


NOW = time.time()
OLD = NOW - 3 * 86400  # when the chats here happened
HOUR = 3700


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (int(t * 1000) % 1000)


class Place(object):
    """A throwaway computer: a home and a mission control."""
    count = 0

    def __init__(self):
        Place.count += 1
        self.root = os.path.join(BASE, "p%d" % Place.count)
        self.home, self.mc = os.path.join(self.root, "home"), os.path.join(self.root, "mc")
        for d in (self.home, os.path.join(self.mc, "observations"), os.path.join(self.mc, "prompts", "forgotten")):
            os.makedirs(d)
        self.hermes = os.path.join(self.home, ".hermes")

    def env(self, **more):
        out = {k: v for k, v in os.environ.items() if not k.startswith("XDG_")}
        out.update(HOME=self.home, USERPROFILE=self.home, GODSPEED_HOME=self.home, GODSPEED_MACHINE="pc", GODSPEED_HERMES_NO_SYSTEM="1",
                   LOCALAPPDATA=os.path.join(self.home, "local"), GODSPEED_TELEGRAM_TRANSCRIPT=os.path.join(self.home, "none"))
        out.update(more)
        return out

    def ask(self, name, chats=(), rows=(), **more):
        write(os.path.join(self.mc, "prompts", "forgotten", name + ".json"), json.dumps(dict(
            {"version": 1, "id": name, "at": iso(NOW), "by": "pc", "chats": list(chats), "rows": list(rows),
             "days": [iso(OLD)[:10], iso(OLD)[:10]], "tools": [], "machines": ["pc"]}, **more)))

    def run(self, **env):
        got = subprocess.run([PYTHON, TOOL, "--godspeed", self.mc, "--machine", "pc"], env=self.env(**env),
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True)
        self.said = got.stdout
        return got.returncode

    def done(self):
        try:
            return json.loads(read(os.path.join(self.mc, "prompts", "forgotten", "done", "pc.json")).decode())
        except IOError:
            return {"done": [], "waiting": []}

    def why(self, name):
        return "done" if name in self.done()["done"] else ([w["why"] for w in self.done()["waiting"] if w["id"] == name] or [None])[0]

    def turns(self, tool):
        """What the collector reads of a program, as text."""
        def missed(*why):
            raise AssertionError(why)
        was = dict(os.environ)
        os.environ.update(self.env())
        try:
            if tool == "claude-code":
                found = [t for f in sorted(glob.glob(self.home + "/.claude/projects/*/*.jsonl")) for t in arc.human_turns_claude(f)]
            elif tool == "codex":
                files = sorted(f for f in glob.glob(self.home + "/.codex/*sessions/**/*.jsonl*", recursive=True))
                found = [t for f in files for t in arc.human_turns_codex(f, files)]
            elif tool == "hermes":
                found = arc.human_turns_hermes_store(arc.hermes_homes(self.mc), missed)
            else:
                found = arc.human_turns_opencode(arc.opencode_db(), missed)
        finally:
            os.environ.clear()
            os.environ.update(was)
        return [(t["at"], t["text"], tuple(t["answers"])) for t in found]


def left(folder, *words):
    """The files under a folder whose bytes still have one of these words."""
    out = []
    for r, _d, fs in os.walk(folder):
        for f in fs:
            body = (f.encode() + read(os.path.join(r, f))).lower()
            out += ["%s: %s x%d" % (f, w, body.count(w.encode())) for w in words if w.encode() in body]
    return out


def dump(path):
    con = sqlite3.connect(path)
    try:
        return list(con.iterdump())
    finally:
        con.close()


def files(folder):
    """{path: bytes} of all but databases."""
    return {os.path.join(r, f): read(os.path.join(r, f)) for r, _d, fs in os.walk(folder) for f in fs
            if ".db" not in f and ".sqlite" not in f}


# The forgotten chat says "zebra lantern" everywhere, also in its names and tool results. The other says "quiet harbour".
GONE, STAYS = ("zebra", "lantern"), ("quiet harbour",)


# ------------------------------------------------------------------ Claude Code
CUT = '{"display":"half a line","pastedContents":{"1":{"id":1,"contentHash":"cc'
C1, C2, C3 = "11111111-aaaa-4bbb-8ccc-000000000001", "22222222-aaaa-4bbb-8ccc-000000000002", "33333333-aaaa-4bbb-8ccc-000000000003"


def claude_log(sid, words, at, n=2, **more):
    out = []
    for i in range(n):
        out.append(dict({"type": "user", "sessionId": sid, "uuid": "u%d" % i, "promptId": "p%d" % i, "timestamp": iso(at + 60 * i),
                         "message": {"role": "user", "content": "Tell me about the %s, part %d" % (words, i)}}, **more))
        out.append(dict({"type": "assistant", "sessionId": sid, "timestamp": iso(at + 60 * i + 5),
                         "message": {"role": "assistant", "content": [{"type": "text", "text": "The %s is fine %d." % (words, i)}]}}, **more))
    return lines({"type": "file-history-snapshot", "messageId": "m"}, *out)


def claude(p, age=2 * HOUR):
    c = os.path.join(p.home, ".claude")
    for sid, words in ((C1, "zebra lantern"), (C2, "quiet harbour")):
        log = c + "/projects/proj/%s.jsonl" % sid
        write(log, claude_log(sid, words, OLD))
        write(c + "/projects/proj/%s/subagents/agent-a1.jsonl" % sid, lines({"type": "user", "isSidechain": True, "sessionId": sid,
              "timestamp": iso(OLD), "message": {"content": "look up the " + words}}))
        write(c + "/file-history/%s/abc@v1" % sid, words)
        write(c + "/todos/%s-agent-%s.json" % (sid, sid), json.dumps([words]))
        write(c + "/debug/%s.txt" % sid, words)
        write(c + "/tasks/%s/1.json" % sid, words)
        write(c + "/session-env/%s/env" % sid, "x")
        write(c + "/telemetry/1p_failed_events.%s.7.json" % sid, words)
        write(c + "/usage-data/session-meta/%s.json" % sid, words)
        write(c + "/paste-cache/%s.txt" % ("aa" if sid == C1 else "bb"), "pasted " + words)
    write(c + "/projects/proj/memory/MEMORY.md", "a note of the person")
    write(c + "/settings.json", '{"x": "%s"}' % C2)
    write(c + "/paste-cache/dd.txt", "pasted into both")
    row = {"project": "proj", "pastedContents": {"1": {"id": 1, "type": "text", "contentHash": "aa"}, "2": {"id": 2, "contentHash": "dd"}}}
    write(c + "/history.jsonl", CUT + "\n" + lines(dict(row, display="Tell me about the zebra lantern, part 0", timestamp=OLD * 1000, sessionId=C1))
          + CUT + "\n" + lines({"display": "Tell me about the quiet harbour", "timestamp": OLD * 1000, "project": "proj", "sessionId": C2,
                               "pastedContents": {"1": {"id": 1, "contentHash": "bb"}, "2": {"id": 2, "contentHash": "dd"}}})
          + lines({"display": "Tell me about the zebra lantern, part 1", "timestamp": (OLD + 61) * 1000, "project": "proj"}))
    write(c + "/projects/proj/sessions-index.json", json.dumps({"version": 1, "entries": [
        {"sessionId": C1, "firstPrompt": "zebra lantern"}, {"sessionId": C2, "firstPrompt": "quiet harbour, like in %s" % C1}]}))
    for r, _d, fs in os.walk(c):
        for f in fs:
            os.utime(os.path.join(r, f), (NOW - age, NOW - age))
    return c


print("== a forgotten chat leaves the AI programs on this computer ==")

# 1. The guard comes first: everything below deletes files.
p = Place()
claude(p)
p.ask("r1", ["claude-code:" + C1])
before = files(p.home)
rc = p.run(GODSPEED_FORGET_ONLY_UNDER=p.mc)
check(rc == 3 and "outside" in p.said and files(p.home) == before and p.why("r1") is None,
      "started by a test, it stops before it removes anything when the home is outside the test's folder", "rc=%s %s" % (rc, p.said))
other = os.path.join(p.root, "elsewhere")
rc = p.run(GODSPEED_FORGET_ONLY_UNDER=p.root, GODSPEED_OPENCODE_DB=os.path.join(HERE, "opencode.db"))
check(rc == 3 and files(p.home) == before, "one program's folder outside is enough to stop it for all", "rc=%s %s" % (rc, p.said))
check(os.environ.get("GODSPEED_FORGET_ONLY_UNDER") and os.path.realpath(os.environ["GODSPEED_FORGET_ONLY_UNDER"]) == os.path.dirname(BASE),
      "every test of the tools has that guard (test-guard)")

# 2. Claude Code.
was = p.turns("claude-code")
rc = p.run()
c = p.home + "/.claude"
check(rc == 0 and p.why("r1") == "done", "Claude Code: the computer says it is done", p.said)
check(not left(c, *GONE) and not left(c, C1 + ".") and not glob.glob(c + "/**/*%s*" % C1, recursive=True),
      "Claude Code: no word of the chat is in any file, and nothing is named by it", left(c, *GONE))
after = files(p.home)
same = [f for f in before if C1 not in f and "history.jsonl" not in f and "sessions-index" not in f and not f.endswith("aa.txt")]
check(all(after.get(f) == before[f] for f in same) and set(p.turns("claude-code")) == {t for t in was if "harbour" in t[1]} != set(),
      "Claude Code: the other chat, its files and the person's notes are as before", [f for f in same if after.get(f) != before[f]])
left_over = read(c + "/history.jsonl").decode().splitlines()
check(left_over[:2] == [CUT, CUT] and len(left_over) == 3 and sorted(os.listdir(c + "/paste-cache")) == ["bb.txt", "dd.txt"],
      "a line in a shared list that cannot be read is kept, and the pasted text of every line around it is still told apart", left_over)
check([e["sessionId"] for e in json.loads(read(c + "/projects/proj/sessions-index.json").decode())["entries"]] == [C2], "its list of chats lost one entry")
receipt = p.done()
check(sorted(receipt) == ["at", "done", "godspeed", "machine", "version", "waiting"] and receipt["version"] == 1 and receipt["machine"] == "pc"
      and receipt["godspeed"] == json.loads(read(HERE + "/../notebook/package.json").decode())["version"] and receipt["waiting"] == [],
      "the computer's own file says how far it is", receipt)

# 3. Nothing to do costs nothing and changes nothing.
mark, t = (files(p.root), os.stat(p.mc + "/prompts/forgotten/done/pc.json").st_mtime_ns), time.time()
p.run()
took = time.time() - t
check(mark == (files(p.root), os.stat(p.mc + "/prompts/forgotten/done/pc.json").st_mtime_ns) and took < 1.5,
      "a list with finished requests only changes nothing (%.2f s)" % took)
p = Place()
claude(p)
before = files(p.root)
p.run()
check(files(p.root) == before, "without a request nothing is written at all")

# 4. A chat in use is left alone.
log = p.home + "/.claude/projects/proj/%s.jsonl" % C1
os.utime(log, (NOW - 60, NOW - 60))
before = files(p.home + "/.claude")
p.ask("r1", ["claude-code:" + C1])
p.run()
check(p.why("r1") == "in-use" and files(p.home + "/.claude") == before, "a log changed a minute ago is left, and the request waits: in-use", p.said)
first = read(p.mc + "/prompts/forgotten/done/pc.json")
p.run()
check(read(p.mc + "/prompts/forgotten/done/pc.json") == first, "an hour later nothing changed, so its file is the same and makes no commit")
os.utime(log, (NOW - HOUR, NOW - HOUR))
write(p.home + "/.claude/sessions/%d.json" % os.getpid(), json.dumps({"pid": os.getpid(), "sessionId": C1, "name": "zebra"}))
p.run()
check(p.why("r1") == "in-use" and os.path.exists(log), "a chat that is still open in a running Claude Code is in use")
nobody = subprocess.Popen([PYTHON, "-c", ""])
nobody.wait()
write(p.home + "/.claude/sessions/%d.json" % os.getpid(), json.dumps({"pid": nobody.pid, "sessionId": C1, "name": "zebra"}))
p.run()
check(p.why("r1") == "done" and not left(p.home + "/.claude", *GONE), "an hour after its last message it goes", p.said)

# 5. One conversation in several files, and a copy that became another one.
p = Place()
c = claude(p)
fork = [json.loads(l) for l in claude_log(C3, "zebra lantern", OLD, 1, forkedFrom={"sessionId": C1, "messageUuid": "u0"}).splitlines()[1:]]
write(c + "/projects/other/%s.jsonl" % C3, lines(*fork))
os.utime(c + "/projects/other/%s.jsonl" % C3, (NOW - HOUR, NOW - HOUR))
p.ask("r1", ["claude-code:" + C1])
p.run()
check(p.why("r1") == "done" and not left(c, *GONE), "a copy of the chat in a second file goes with it", p.said)
p = Place()
c = claude(p)
for name in ("copy-1", "copy-2"):  # the first file is gone, and both say what they are a copy of
    write(c + "/projects/other/%s.jsonl" % name, claude_log(name, "zebra lantern", OLD + 7, forkedFrom={"sessionId": C1, "messageUuid": "u0"}))
    os.utime(c + "/projects/other/%s.jsonl" % name, (NOW - HOUR, NOW - HOUR))
shutil.rmtree(c + "/projects/proj/" + C1)
os.remove(c + "/projects/proj/%s.jsonl" % C1)
p.ask("r1", ["claude-code:" + C1])
p.run()
check(p.why("r1") == "done" and not left(c, *GONE) and left(c, *STAYS), "also when the first file, the one the request names, is not there any more", left(c, *GONE))
p = Place()
c = claude(p)
own = [json.loads(l) for l in claude_log(C3, "garden fence", OLD + 9000, 1).splitlines()[1:]]
write(c + "/projects/other/%s.jsonl" % C3, lines(*(fork + own)))
os.utime(c + "/projects/other/%s.jsonl" % C3, (NOW - HOUR, NOW - HOUR))
turns = [t for f in glob.glob(c + "/projects/*/*.jsonl") for t in arc.human_turns_claude(f)]
ids = {t["text"]: arc.row_key(t, ())[0] for t in turns}
saved = [{"id": ids[t["text"]], "at": arc.utc19(t["at"]), "tool": "claude-code", "text": t["text"]} for t in turns]
p2 = Place()
shutil.copytree(c, p2.home + "/.claude")
write(p2.mc + "/prompts/archive/pc-2026-01.jsonl", lines(*[r for r in saved if "garden" not in r["text"]]))
write(p2.mc + "/prompts/machine-runs/pc-2026-01.jsonl", "half a line\n" + lines(*[r for r in saved if "garden" in r["text"]]))
p2.ask("r1", ["claude-code:" + C1], [i for t, i in ids.items() if "zebra" in t])
p2.run()
check(p2.why("r1") == "not-supported" and os.path.exists(p2.home + "/.claude/projects/other/%s.jsonl" % C3),
      "a copy with messages that were moved to prompts/machine-runs is another conversation as well", p2.said)
write(p.mc + "/prompts/archive/pc-2026-01.jsonl", lines(*saved))
p.ask("r1", ["claude-code:" + C1], [i for t, i in ids.items() if "zebra" in t])
p.run()
check(p.why("r1") == "not-supported" and os.path.exists(c + "/projects/other/%s.jsonl" % C3) and not os.path.exists(c + "/projects/proj/%s.jsonl" % C1),
      "a copy in which the archive has other messages stays, and because it begins with the chat it is not called done", p.said)

# 6. A request with rows only, and one that names a part of a chat.
p.ask("r2", [], [i for t, i in ids.items() if "harbour" in t], tools=["claude-code"])
p.run()
check(p.why("r2") == "done" and not left(c, *STAYS) and left(c, "garden"), "rows alone find the log they came from, and only that one", p.said)
p = Place()
c = claude(p)
write(p.mc + "/prompts/archive/pc-2026-01.jsonl", lines(*[{"id": ids[t["text"]], "at": arc.utc19(t["at"]), "tool": "claude-code", "text": t["text"]} for t in turns]))
before = files(c)
p.ask("part", [], [ids["Tell me about the zebra lantern, part 0"]])
old = arc.short_id("claude-code", "Tell me about the quiet harbour, part 0")
p.run()
check(p.why("part") == "not-supported" and files(c) == before, "a log with messages nobody asked to forget is not removed for one that was", p.said)
os.remove(p.mc + "/prompts/archive/pc-2026-01.jsonl")
p.ask("words", [], [old, arc.short_id("claude-code", "Tell me about the quiet harbour, part 1")], tools=["claude-code"])
p.run()
check(p.why("words") == "not-supported" and left(c, *STAYS), "an id that is only made of the words (before 2.0.13) is not enough to remove a log")
write(p.mc + "/prompts/archive/pc-2026-01.jsonl", lines({"id": old, "at": arc.utc19(iso(OLD)), "tool": "claude-code", "text": "x"}))
p.ask("words2", [], [old, arc.short_id("claude-code", "Tell me about the quiet harbour, part 1")], tools=["claude-code"])
p.run()
check(p.why("words2") == "not-supported" and left(c, *STAYS), "also when the archive still has it under that id")
p.ask("times", [], [old], times={old: [arc.utc19(iso(OLD))]}, tools=["claude-code"])
p.run()
check(p.why("times") == "done" and not left(c, *STAYS), "with the time of the message it is", p.said)

YES = arc.short_id("claude-code", "yes")
first, second = iso(OLD), iso(OLD + 500)
for what, more, mine, others, why in (
        ("with its time it is the one that was asked for", {"times": {YES: [arc.utc19(first)]}}, False, True, "done"),
        ("without a time both stay, and it waits", {}, True, True, "not-supported"),
        ("one on a day that was not asked for is none of them", {"days": ["2020-01-01", "2020-01-02"]}, True, True, "done")):
    p = Place()
    for sid, at in ((C1, first), (C2, second)):
        write(p.home + "/.claude/projects/proj/%s.jsonl" % sid, lines({"type": "user", "sessionId": sid, "timestamp": at, "message": {"role": "user", "content": "yes"}}))
        os.utime(p.home + "/.claude/projects/proj/%s.jsonl" % sid, (NOW - HOUR, NOW - HOUR))
    write(p.mc + "/prompts/archive/pc-2026-01.jsonl", lines(*[{"id": YES, "at": arc.utc19(at), "tool": "claude-code", "text": "yes"} for at in (first, second)]))
    p.ask("yes", [], [YES], **dict({"tools": ["claude-code"]}, **more))
    p.run()
    there = [os.path.exists(p.home + "/.claude/projects/proj/%s.jsonl" % sid) for sid in (C1, C2)]
    check(there == [mine, others] and p.why("yes") == why, 'two chats that both say "yes" have one id from before 2.0.13: ' + what, [there, p.done()])

# What cannot be done is not searched for anew every hour, and is when something changed.
p = Place()
c = claude(p)
write(p.mc + "/prompts/archive/pc-2026-01.jsonl", lines(*saved))
p.ask("part", [], [ids["Tell me about the zebra lantern, part 0"]])
p.run()
os.remove(p.mc + "/prompts/archive/pc-2026-01.jsonl")
p.run()
same_day = p.why("part")
p.ask("rest", [], [ids["Tell me about the zebra lantern, part 1"]])
p.run()
check(same_day == "not-supported" and p.why("part") == p.why("rest") == "done" and not left(c, *GONE), "a request that waits for another one is looked at again when that one comes", [same_day, p.done()] + left(c, *GONE))

# 7. Ids that are none, lists that are damaged, requests from a later version.
p = Place()
c = claude(p)
write(p.home + "/outside/x.jsonl", "keep me")
before = files(p.home)
for i, bad in enumerate(("claude-code:../../outside/x", "claude-code:memory", "claude-code:", "codex:a/b", "hermes:..", "other:abc", "abc", "claude-code:*")):
    p.ask("bad%d" % i, [bad])
p.ask("later", ["claude-code:" + C1], version=2)
write(p.mc + "/prompts/forgotten/broken.json", '{"version": 1, "id": "broken", "chats": ["claude-code:%s' % C1)
write(p.mc + "/prompts/forgotten/renamed.json", json.dumps({"version": 1, "id": "x", "chats": ["claude-code:" + C1]}))
p.run()
check({k: v for k, v in files(p.home).items() if ".godspeed" not in k} == before
      and {p.why("bad%d" % i) for i in range(8)} == {p.why("later")} == {"not-supported"},
      "an id that is not plain is refused and can never become a path", p.done())
check("broken.json" in p.said and "renamed.json" in p.said and p.why("broken") is None, "a damaged request is named and removes nothing")

p = Place()
c = claude(p)
odd = c + "/projects/proj/%s.jsonl" % C1
write(odd, lines({"kind": "zebra", "message": {"role": "user", "words": "zebra lantern"}}))
os.utime(odd, (NOW - HOUR, NOW - HOUR))
before = files(c)
p.ask("r1", ["claude-code:" + C1])
p.run()
check(p.why("r1") == "not-supported" and files(c) == before, "a log in a form this program does not know is not changed: not-supported", p.said)

# 8. Links are not followed out of the program's folder.
p = Place()
c = claude(p)
target = os.path.join(p.home, "precious")
write(target + "/%s/letter.txt" % C1, "the person's own zebra")
shutil.rmtree(c + "/file-history")
try:
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(target, os.path.join(c, "file-history"))
    else:
        os.symlink(target, c + "/file-history")
    p.ask("r1", ["claude-code:" + C1])
    p.run()
    check(os.path.exists(target + "/%s/letter.txt" % C1) and p.why("r1") in ("done", "not-supported"), "a link out of the folder is not followed", p.said)
except (OSError, AttributeError) as e:
    print("  --   no links on this computer (%s)" % e)

# ------------------------------------------------------------------ Codex
X1, X2, X3, X4 = ("019b0000-0000-7000-8000-00000000000%d" % i for i in range(1, 5))


def codex_log(sid, words, at, source="vscode", **more):
    def said(role, kind, text, t):
        return {"timestamp": iso(t), "type": "response_item", "payload": {"type": "message", "role": role, "content": [{"type": kind, "text": text}]}}
    return lines({"timestamp": iso(at), "type": "session_meta", "payload": dict({"id": sid, "timestamp": iso(at), "source": source, "originator": "Codex"}, **more)},
                 said("user", "input_text", "Tell me about the %s" % words, at + 20), said("assistant", "output_text", "The %s is fine." % words, at + 25))


def packed(path, text):
    """As Codex packs a log it has not touched for a while. None when this Node.js cannot."""
    write(path + ".plain", text)
    made = subprocess.run([os.environ.get("GODSPEED_NODE") or "node", "-e",
                           "const f=require('fs'),z=require('zlib');f.writeFileSync(process.argv[1],z.zstdCompressSync(f.readFileSync(process.argv[1]+'.plain')))", path],
                          stderr=subprocess.DEVNULL)
    os.remove(path + ".plain")
    return made.returncode == 0


def codex(p):
    c = p.home + "/.codex"
    day = time.strftime("%Y/%m/%d", time.gmtime(OLD))
    name = c + "/sessions/" + day + "/rollout-" + time.strftime("%Y-%m-%dT%H-%M-%S", time.gmtime(OLD)) + "-%s.jsonl"
    paste = "\n# Files pasted by the user:\n\n## pasted-text.txt: " + c.replace("\\", "/") + "/attachments/0a0a0a0a-1111-4222-8333-444444444444/pasted-text.txt\n"
    write(name % X1, codex_log(X1, "zebra lantern", OLD) + codex_log(X1, "zebra" + paste, OLD + 60).split("\n", 1)[1])
    write(name % X2, codex_log(X2, "quiet harbour", OLD))
    write(name % X3, codex_log(X3, "zebra stripes", OLD + 90, source={"subagent": {"thread_spawn": {"parent_thread_id": X1}}}))
    fork = codex_log(X4, "zebra lantern", OLD + 200, forked_from_id=X1)
    if not packed(c + "/archived_sessions/rollout-2026-01-01T00-00-00-%s.jsonl.zst" % X4, fork):
        print("  --   this Node.js cannot pack, so the packed log is a plain one here")
        write(c + "/archived_sessions/rollout-2026-01-01T00-00-00-%s.jsonl" % X4, fork)
    for a, words in (("0a0a0a0a-1111-4222-8333-444444444444", "a long zebra text"), ("0b0b0b0b-1111-4222-8333-444444444444", "a long quiet harbour text")):
        write(c + "/attachments/%s/pasted-text.txt" % a, words)
    write(c + "/attachments/pasted-text-attachments.json", json.dumps({"attachmentPaths": ["C:\\a b\\.codex\\attachments\\%s\\pasted-text.txt" % a for a in (
        "0a0a0a0a-1111-4222-8333-444444444444", "0b0b0b0b-1111-4222-8333-444444444444")], "textExcerptsByPath": {
        "C:\\a b\\.codex\\attachments\\0a0a0a0a-1111-4222-8333-444444444444\\pasted-text.txt": "a long zebra"}}))
    write(c + "/history.jsonl", lines({"session_id": X1, "ts": 1, "text": "Tell me about the zebra lantern"}, {"session_id": X2, "ts": 1, "text": "Tell me about the quiet harbour"}))
    write(c + "/session_index.jsonl", lines({"id": X1, "thread_name": "Zebra", "updated_at": "x"}, {"id": X2, "thread_name": "Quiet harbour", "updated_at": "x"}))
    write(c + "/.codex-global-state.json", json.dumps({"electron-persisted-atom-state": {
        "prompt-history": {X1: ["zebra lantern"], X2: ["quiet harbour", "like in %s" % X1]}, "thread-client-id-v1:local%3A" + X1: "c", "drafts": {"local:" + X1: "zebra"}},
        "pinned": [X1, X2], "open": [{"threadId": X1, "t": "zebra"}, {"threadId": X2}], "count": 1.5}, separators=(",", ":")))
    write(c + "/generated_images/%s/a.png" % X1, "zebra")
    write(c + "/shell_snapshots/%s.1.sh" % X1, "zebra")
    write(c + "/memories/notes.md", "the person's")
    con = sqlite3.connect(c + "/state_5.sqlite")
    con.executescript("""PRAGMA journal_mode = WAL; CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, first_user_message TEXT, attached_thread_parent_id TEXT);
      CREATE TABLE thread_dynamic_tools(thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE, name TEXT);
      CREATE TABLE thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY, status TEXT);""")
    con.executemany("INSERT INTO threads VALUES (?, ?, ?, ?, ?)", [(s, name % s, w, "Tell me about the " + w, None) for s, w in (
        (X1, "zebra lantern"), (X2, "quiet harbour"), (X3, "zebra stripes"), (X4, "zebra lantern"))])
    con.execute("UPDATE threads SET attached_thread_parent_id = ? WHERE id = ?", (X1, X2))
    con.executemany("INSERT INTO thread_dynamic_tools VALUES (?, ?)", [(X1, "zebra"), (X2, "harbour")])
    con.execute("INSERT INTO thread_spawn_edges VALUES (?, ?, 'zebra')", (X1, X3))
    con.commit()
    con.close()
    con = sqlite3.connect(c + "/logs_2.sqlite")
    con.executescript("""PRAGMA journal_mode = WAL; CREATE TABLE logs(id INTEGER PRIMARY KEY, thread_id TEXT, feedback_log_body TEXT);""")
    con.executemany("INSERT INTO logs(thread_id, feedback_log_body) VALUES (?, ?)", [(s, "%s %d " % (w, i) * 40) for i in range(60) for s, w in ((X1, "zebra"), (X2, "quiet harbour"), (None, "x"))])
    con.commit()
    con.close()
    con = sqlite3.connect(c + "/.codex-global-state.sqlite")
    con.execute("CREATE TABLE settings(scope TEXT, key TEXT, value TEXT, PRIMARY KEY(scope, key)) WITHOUT ROWID")
    con.executemany("INSERT INTO settings VALUES ('app', ?, ?)", [("thread-descriptions-v1/" + X1, '"zebra"'), ("thread-descriptions-v1/" + X2, '"quiet harbour"'),
                                                                 ("prompt-history", json.dumps({X1: ["zebra"], X2: ["quiet harbour"]}))])
    con.commit()
    con.close()
    os.makedirs(c + "/sqlite")
    con = sqlite3.connect(c + "/sqlite/codex.db")
    con.executescript("""PRAGMA journal_mode = WAL; CREATE TABLE automations(id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL, target_thread_id TEXT);
      CREATE TABLE automation_runs(thread_id TEXT PRIMARY KEY, automation_id TEXT NOT NULL, inbox_summary TEXT);""")
    con.executemany("INSERT INTO automations VALUES (?, 'every day', 'water the plants', ?)", [("water", X1), ("news", None)])
    con.executemany("INSERT INTO automation_runs VALUES (?, 'news', ?)", [(X1, "zebra"), (X2, "quiet harbour")])
    con.commit()
    con.close()
    for f in glob.glob(c + "/*sessions/**/*.jsonl*", recursive=True):
        os.utime(f, (NOW - HOUR, NOW - HOUR))
    return c


p = Place()
c = codex(p)
p.ask("r1", ["codex:" + X1])
write(c + "/thread-writer-locks/%s.lock" % X1, "")
with open(c + "/thread-writer-locks/%s.lock" % X1, "r+b") as lock:
    if os.name == "nt":
        import msvcrt
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
    before = files(p.home + "/.codex/sessions")
    p.run()
    check(p.why("r1") == "in-use" and files(p.home + "/.codex/sessions") == before, "Codex: a chat its app has open is in use", p.said)
was, before = p.turns("codex"), files(c)
p.run()
check(p.why("r1") == "done" and not left(c, *GONE), "Codex: log, packed copy, helper, lists, databases, desktop state and pasted text are without a word of it", [p.said] + left(c, *GONE))
after = files(c)
changed = {os.path.basename(f) for f in before if after.get(f) != before[f] and f in after}
check([t for t in was if "harbour" in t[1]] == p.turns("codex") != [] and changed == {"history.jsonl", "session_index.jsonl", ".codex-global-state.json", "pasted-text-attachments.json"},
      "Codex: the other chat is as before, and only the shared lists changed", changed)
state = json.loads(after[os.path.join(c, ".codex-global-state.json")].decode())
atoms = state["electron-persisted-atom-state"]
check(atoms == {"prompt-history": {X2: ["quiet harbour", "like in %s" % X1]}, "drafts": {}} and state["pinned"] == [X2] and state["open"] == [{"threadId": X2}] and state["count"] == 1.5,
      "Codex: of the app's own state only what belongs to the chat is gone", state)
con = sqlite3.connect(c + "/state_5.sqlite")
check(con.execute("SELECT id, title, attached_thread_parent_id FROM threads").fetchall() == [(X2, "quiet harbour", None)] and
      con.execute("SELECT * FROM thread_dynamic_tools").fetchall() == [(X2, "harbour")] and con.execute("PRAGMA integrity_check").fetchone()[0] == "ok",
      "Codex: the sidebar's database has the other chat only")
con.close()
con = sqlite3.connect(c + "/sqlite/codex.db")
check(con.execute("SELECT id, target_thread_id FROM automations").fetchall() == [("water", X1), ("news", None)] and con.execute("SELECT thread_id FROM automation_runs").fetchall() == [(X2,)],
      "Codex: a schedule stays, also one that writes into the chat, and a run that was the chat goes")
con.close()
write(c + "/.codex-global-state.json", before[os.path.join(c, ".codex-global-state.json")])
p.run()
check(not left(c, *GONE), "Codex: what its open app writes back later is taken out again")

p = Place()
c = codex(p)
state = json.loads(read(c + "/.codex-global-state.json").decode())
state["reminders"] = [{"id": "r-1", "threadId": X1, "text": "water the plants"}]
write(c + "/.codex-global-state.json", json.dumps(state))
write(c + "/ideas.jsonl", lines({"id": 1, "threadId": X1, "text": "an idea"}))
p.ask("r1", ["codex:" + X1])
p.run()
check(p.why("r1") == "not-supported" and json.loads(read(c + "/.codex-global-state.json").decode())["reminders"] == state["reminders"] and b"an idea" in read(c + "/ideas.jsonl")
      and not left(c, *GONE), "Codex: a record with an id of its own, and a list that is not known here, stay, and the rest of the chat goes", [p.said] + left(c, *GONE))

# ------------------------------------------------------------------ Hermes
H1, H2, H3, H4 = "20261201_100000_aaaaaa", "20261201_110000_bbbbbb", "20261201_120000_cccccc", "20261201_130000_dddddd"
HERMES = """PRAGMA journal_mode = WAL;
CREATE TABLE system_prompts(hash TEXT PRIMARY KEY, prompt TEXT);
CREATE TABLE sessions(id TEXT PRIMARY KEY, source TEXT, session_key TEXT, model_config TEXT, system_prompt_hash TEXT, parent_session_id TEXT REFERENCES sessions(id),
  started_at REAL NOT NULL, ended_at REAL, end_reason TEXT, title TEXT);
CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id), role TEXT, content TEXT, tool_name TEXT, tool_calls TEXT, timestamp REAL);
CREATE TABLE state_meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE async_delegations(id TEXT, origin_session TEXT, parent_session_id TEXT, text TEXT);
CREATE TABLE delivery_obligations(obligation_id TEXT, session_key TEXT, content TEXT, created_at REAL);
CREATE VIRTUAL TABLE messages_fts USING fts5(content, tool_name, tool_calls, content='messages', content_rowid='id');
CREATE VIRTUAL TABLE messages_fts_words USING fts5(content, content='messages', content_rowid='id', tokenize='porter');
CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, content, tool_name, tool_calls) VALUES (new.id, new.content, new.tool_name, new.tool_calls);
  INSERT INTO messages_fts_words(rowid, content) VALUES (new.id, new.content); END;
CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content, tool_name, tool_calls) VALUES ('delete', old.id, old.content, old.tool_name, old.tool_calls);
  INSERT INTO messages_fts_words(messages_fts_words, rowid, content) VALUES ('delete', old.id, old.content); END;"""


def hermes(p, home=None, chats=((H1, "zebra lantern", 0), (H2, "quiet harbour", 0)), n=40):
    home = home or p.hermes
    os.makedirs(home + "/logs")
    con = sqlite3.connect(home + "/state.db")
    con.executescript(HERMES)
    con.execute("INSERT INTO system_prompts VALUES ('h0', 'shared'), ('h1', 'zebra prompt')")
    for sid, words, _ in chats:
        con.execute("INSERT INTO sessions VALUES (?, 'telegram', 'tg', '{}', ?, NULL, ?, ?, NULL, ?)", (sid, "h1" if "zebra" in words else "h0", OLD, OLD + 900, words))
    # Messages of both are written in turns and grow, as in a store that is used.
    for i in range(n):
        for k, (sid, words, _) in enumerate(chats):
            for j, role in enumerate(("user", "assistant")):
                con.execute("INSERT INTO messages(session_id, role, content, timestamp) VALUES (?, ?, ?, ?)", (sid, role, "the %s again, number %d. " % (words, i) * (1 + i % 7), OLD + 10 * i + k + 5 * j + .25))
        con.commit()
    con.execute("UPDATE messages SET content = content || ' .' WHERE id % 3 = 0")
    con.execute("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')")
    con.execute("INSERT INTO messages_fts_words(messages_fts_words) VALUES ('rebuild')")
    con.executemany("INSERT INTO async_delegations VALUES (?, ?, ?, ?)", [("a", H1, H1, "zebra"), ("b", H2, H2, "harbour")])
    # Both are chats with one person, so what was sent is filed under the same name. The first was sent when an answer of
    # the other chat is nearer, and has the words of this one.
    con.executemany("INSERT INTO delivery_obligations VALUES (?, 'tg', ?, ?)", [
        ("a", " the zebra lantern again, number 2.\n", OLD + 26.5), ("b", "sent the day before", OLD - 86400), ("c", "sent of the harbour", OLD + 26.5)])
    con.commit()
    con.close()
    for sid, words in ((H1, "zebra lantern"), (H2, "quiet harbour")):
        write(home + "/sessions/%s.json" % sid, words)
        write(home + "/sessions/request_dump_%s_1.json" % sid, words)
        write(home + "/cache/browser-use/workspace/%s/x" % sid, words)
    write(home + "/logs/agent.log", "2026-12-01 10:00:00,1 INFO [%s] a: turn about a zebra\nwith a second line, lantern\n2026-12-01 10:00:01,1 INFO [%s] a: quiet harbour\n" % (H1, H2))
    at = datetime.fromtimestamp(OLD + .25).strftime("%Y-%m-%d %H:%M:%S.%f")
    write(home + "/.hermes_history", "\n# %s\n+the zebra lantern again, number 0.\n\n# %s\n+the quiet harbour again, number 0.\n" % (at, at))
    return home


p = Place()
main, second = hermes(p), hermes(p, p.mc + "/.godspeed/integrated-runtime/hermes")
shutil.copytree(main, main + "/profiles/bot")
shutil.copyfile(main + "/state.db", main + "/state.db.pre-update-1.bak")
was, log = p.turns("hermes"), read(main + "/logs/agent.log")
rows = [l for l in dump(main + "/state.db") if "harbour" in l and "INSERT INTO \"messages\"" in l]
p.ask("r1", ["hermes:" + H1])
p.run()
check(p.why("r1") == "done" and not left(p.root, *GONE), "Hermes: in every home, profile and old copy no word of the chat is left", [p.said] + left(p.root, *GONE))
check([t for t in was if "harbour" in t[1]] == p.turns("hermes") != [] and rows == [l for l in dump(main + "/state.db") if "INSERT INTO \"messages\"" in l],
      "Hermes: the other chat's messages are as before, row by row")
con = sqlite3.connect(main + "/state.db")
con.execute("INSERT INTO messages_fts(messages_fts) VALUES ('integrity-check')")
check(con.execute("SELECT count(*) FROM messages_fts WHERE messages_fts MATCH 'harbour'").fetchone()[0] == 80 and con.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
      and con.execute("SELECT hash FROM system_prompts").fetchall() == [("h0",)] and con.execute("SELECT obligation_id FROM delivery_obligations").fetchall() == [("b",), ("c",)],
      "Hermes: its search still finds the other chat, and the database is whole")
con.close()
now = read(main + "/logs/agent.log")
check(len(now) == len(log) and now.split(b"\n")[2] == log.split(b"\n")[2] and read(main + "/.hermes_history").count(b"# ") == 1,
      "Hermes: its log lost the entries of that chat in place, and the list of what was typed its line")

# A person who begins a new conversation a few minutes later: the answer that was sent there is not of the one before.
p = Place()
home = hermes(p, n=3)
con = sqlite3.connect(home + "/state.db")
con.execute("UPDATE messages SET timestamp = timestamp + 300 WHERE session_id = ?", (H2,))
con.execute("UPDATE sessions SET started_at = started_at + 300 WHERE id = ?", (H2,))
con.execute("INSERT INTO delivery_obligations VALUES ('d', 'tg', 'in other words', ?)", (OLD + 307,))
con.commit()
con.close()
p.ask("r1", ["hermes:" + H1])
p.run()
con = sqlite3.connect(home + "/state.db")
check(p.why("r1") == "done" and ("d",) in con.execute("SELECT obligation_id FROM delivery_obligations").fetchall() and not left(home, *GONE),
      "Hermes: what was sent in the next conversation with the same person stays", p.said)
con.close()

# A database that has no -wal file, as Codex' settings: nothing in it says whether somebody has it open.
p = Place()
home = hermes(p)
con = sqlite3.connect(home + "/state.db")
con.execute("PRAGMA journal_mode = DELETE")
con.close()
con = sqlite3.connect(home + "/state.db")
con.execute("SELECT count(*) FROM messages").fetchone()
p.ask("r1", ["hermes:" + H1])
p.run()
waits = json.loads(read(p.home + "/.godspeed/forget-program-copies.json").decode())["vacuum"]
check(p.why("r1") == "done" and len(waits) == 1 and con.execute("SELECT count(*), max(session_id) FROM messages").fetchone() == (80, H2),
      "a database without a -wal file is not written anew while a program has it open", waits)
con.close()
p.run()
check(not left(home, *GONE) and not glob.glob(home + "/state.db-*") and not json.loads(read(p.home + "/.godspeed/forget-program-copies.json").decode())["vacuum"],
      "and when nobody has, no scrap is left, and no file beside it", left(home, *GONE))

# A database another program has open, one it is writing to, a reset, a summary and a branch.
p = Place()
home = hermes(p)
con = sqlite3.connect(home + "/state.db", timeout=0, isolation_level=None)
con.execute("SELECT count(*) FROM messages").fetchone()
con.execute("BEGIN IMMEDIATE")
con.execute("INSERT INTO state_meta VALUES ('a', 'b')")
p.ask("r1", ["hermes:" + H1])
before = read(home + "/sessions/%s.json" % H2)
p.run()
check(p.why("r1") == "locked" and con.execute("SELECT count(*) FROM messages WHERE session_id = ?", (H1,)).fetchone()[0] == 80, "a database that is being written to waits for the next hour: locked", p.said)
con.execute("COMMIT")
p.run()
check(p.why("r1") == "done" and con.execute("SELECT count(*), max(session_id) FROM messages").fetchone() == (80, H2), "the next hour it goes, while the program goes on using it", p.said)
con.execute("INSERT INTO messages(session_id, role, content, timestamp) VALUES (?, 'user', 'and on it goes', ?)", (H2, NOW))
check(not [w for w in left(home, *GONE) if "-wal" in w], "nothing of it is left in the -wal file", left(home, *GONE))
con.close()
p.run()
check(not left(home, *GONE) and dump(home + "/state.db").count("COMMIT;") == 1, "scraps in half-used pages go as soon as nobody has the database open", left(home, *GONE))

p = Place()
home = hermes(p, chats=((H1, "zebra lantern", 0), (H2, "quiet harbour", 0), (H3, "zebra stripes", 0), (H4, "garden fence", 0)), n=3)
con = sqlite3.connect(home + "/state.db")
con.execute("UPDATE sessions SET end_reason = 'compression' WHERE id = ?", (H1,))
con.execute("UPDATE sessions SET parent_session_id = ? WHERE id = ?", (H1, H3))
con.execute("UPDATE sessions SET end_reason = 'session_reset' WHERE id = ?", (H3,))
con.execute("UPDATE sessions SET parent_session_id = ? WHERE id = ?", (H3, H4))
con.commit()
con.close()
p.ask("r1", ["hermes:" + H1])
p.run()
con = sqlite3.connect(home + "/state.db")
check(p.why("r1") == "done" and not left(home, *GONE) and con.execute("SELECT id, parent_session_id FROM sessions ORDER BY id").fetchall() == [(H2, None), (H4, None)],
      "Hermes: what goes on after a summary is the same chat, a new day is another one", p.said)
con.close()

p = Place()
home = hermes(p, chats=((H1, "garden fence", 0), (H2, "quiet harbour", 0), (H3, "zebra stripes", 0)), n=3)
con = sqlite3.connect(home + "/state.db")
con.executescript("DELETE FROM messages WHERE session_id = '%s'; DELETE FROM sessions WHERE id = '%s'; DELETE FROM delivery_obligations;" % (H1, H1))
con.close()
p.ask("r1", ["hermes:" + H1], sorted({arc.short_id("hermes", text, arc.utc19(at)) for at, text, _a in p.turns("hermes") if "zebra" in text}), tools=["hermes"])
p.run()
con = sqlite3.connect(home + "/state.db")
check(p.why("r1") == "done" and con.execute("SELECT id FROM sessions").fetchall() == [(H2,)],
      "Hermes: when its own delete took the first part and the link to it, the saved rows still say what went on after it", p.said)
con.close()

p = Place()
home = hermes(p, n=3)
os.makedirs(home + "/profiles")
p.ask("r1", ["hermes:" + H1])
got = subprocess.run([PYTHON, "-c", "import os, runpy, sys\nreal = os.listdir\ndef listdir(path='.'):\n    if os.path.basename(str(path)) == 'profiles': raise PermissionError(13, 'no')\n"
                      "    return real(path)\nos.listdir = listdir\nsys.argv = sys.argv[1:]\nrunpy.run_path(sys.argv[0], run_name='__main__')", TOOL, "--godspeed", p.mc, "--machine", "pc"],
                     env=p.env(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True)
check(p.why("r1") == "locked" and left(home, *GONE), "a folder of profiles that cannot be opened can hold the chat, so the request waits", got.stdout)

p = Place()
home = hermes(p)
con = sqlite3.connect(home + "/state.db")
con.executescript("""DELETE FROM messages WHERE session_id = '%s'; DELETE FROM sessions WHERE id = '%s'; DELETE FROM async_delegations WHERE id = 'a';
                     DELETE FROM delivery_obligations WHERE obligation_id = 'a'; DELETE FROM system_prompts WHERE hash = 'h1';""" % (H1, H1))
con.close()
os.remove(home + "/.hermes_history")  # it names no chat, so without the messages nothing says which line is whose
there = bool(left(home, *GONE))
p.ask("r1", ["hermes:" + H1])
p.run()
check(there and p.why("r1") == "done" and not left(home, *GONE), "what the program's own delete left in the file goes as well", left(home, *GONE))

# What a person made in a chat is not the chat. The tables are those of Hermes 0.21 (hermes_cli/kanban_db.py), to the letter.
KANBAN = """PRAGMA journal_mode = WAL;
CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT, assignee TEXT, status TEXT NOT NULL, priority INTEGER DEFAULT 0, created_by
  TEXT, created_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, workspace_kind TEXT NOT NULL DEFAULT 'scratch', workspace_path TEXT,
  branch_name TEXT, project_id TEXT, claim_lock TEXT, claim_expires INTEGER, tenant TEXT, result TEXT, idempotency_key TEXT, consecutive_failures
  INTEGER NOT NULL DEFAULT 0, worker_pid INTEGER, last_failure_error TEXT, max_runtime_seconds INTEGER, last_heartbeat_at INTEGER, current_run_id
  INTEGER, workflow_template_id TEXT, current_step_key TEXT, skills TEXT, model_override TEXT, provider_override TEXT, reasoning_effort TEXT,
  max_retries INTEGER, goal_mode INTEGER NOT NULL DEFAULT 0, goal_max_turns INTEGER, session_id TEXT, block_kind TEXT, block_recurrences INTEGER NOT
  NULL DEFAULT 0);
CREATE TABLE task_links (parent_id TEXT NOT NULL, child_id TEXT NOT NULL, PRIMARY KEY (parent_id, child_id));
CREATE TABLE task_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER
  NOT NULL);
CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, run_id INTEGER, kind TEXT NOT NULL, payload TEXT, created_at
  INTEGER NOT NULL);
CREATE TABLE task_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, profile TEXT, step_key TEXT, status TEXT NOT NULL, claim_lock
  TEXT, claim_expires INTEGER, worker_pid INTEGER, max_runtime_seconds INTEGER, last_heartbeat_at INTEGER, started_at INTEGER NOT NULL, ended_at
  INTEGER, outcome TEXT, summary TEXT, metadata TEXT, error TEXT);
CREATE TABLE task_attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, filename TEXT NOT NULL, stored_path TEXT NOT NULL,
  content_type TEXT, size INTEGER NOT NULL DEFAULT 0, uploaded_by TEXT, created_at INTEGER NOT NULL);
CREATE TABLE kanban_notify_subs (task_id TEXT NOT NULL, platform TEXT NOT NULL, chat_id TEXT NOT NULL, thread_id TEXT NOT NULL DEFAULT '', user_id
  TEXT, user_id_alt TEXT, chat_type TEXT, notifier_profile TEXT, delivery_mode TEXT NOT NULL DEFAULT 'notify', delivery_metadata TEXT, created_at
  INTEGER NOT NULL, last_event_id INTEGER NOT NULL DEFAULT 0, last_ping_event_id INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (task_id, platform, chat_id,
  thread_id));"""


def kanban(path, prefix):
    """Two tasks with all that hangs on them: one made in the chat that is forgotten, one in the other."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    con = sqlite3.connect(path)
    con.executescript(KANBAN)
    for task, sid in ((prefix + "1", H1), (prefix + "2", H2), (prefix + "3", None)):
        con.execute("INSERT INTO tasks(id, title, body, status, created_at, session_id, project_id) VALUES (?, 'paint the fence', 'in green', 'todo', 1, ?, 'p1')", (task, sid))
        con.execute("INSERT INTO task_comments(task_id, author, body, created_at) VALUES (?, 'me', 'buy the paint first', 2)", (task,))
        con.execute("INSERT INTO task_runs(task_id, status, started_at, summary) VALUES (?, 'done', 3, 'bought it')", (task,))
        con.execute("INSERT INTO task_events(task_id, run_id, kind, payload, created_at) VALUES (?, 1, 'created', '{}', 1)", (task,))
        con.execute("INSERT INTO task_attachments(task_id, filename, stored_path, created_at) VALUES (?, 'a.pdf', 'x', 4)", (task,))
        con.execute("INSERT INTO kanban_notify_subs(task_id, platform, chat_id, thread_id, created_at) VALUES (?, 'telegram', 'tg', '4711', 1)", (task,))
    con.execute("INSERT INTO task_links VALUES (?, ?)", (prefix + "1", prefix + "2"))
    con.commit()
    con.close()


p = Place()
home = hermes(p, n=3)
boards = [home + "/kanban.db", home + "/kanban/boards/garden/kanban.db"]
for i, board in enumerate(boards):
    kanban(board, "t_%d" % i)
write(home + "/kanban/attachments/t_01/a.pdf", "the plan of the fence")
write(home + "/sandboxes/docker/%s/fence.txt" % H1, "a file that was made")
before = [dump(board) for board in boards]
p.ask("r1", ["hermes:" + H1])
p.run()
after = [dump(board) for board in boards]
changed = [(a, b) for was, now in zip(before, after) for a, b in zip(was, now) if a != b]
check(p.why("r1") == "done" and not left(home + "/state.db", *GONE) and not left(home, *GONE) and [len(d) for d in before] == [len(d) for d in after]
      and len(changed) == 2 and all(H1 in a and a.replace("'%s'" % H1, "NULL") == b for a, b in changed) and H2 in "".join(after[0]),
      "Hermes: a task made in the chat stays with its comment, event, run, link, file and who is told, and only forgets where it was made", [p.said, changed])
check(os.path.exists(home + "/kanban/attachments/t_01/a.pdf") and os.path.exists(home + "/sandboxes/docker/%s/fence.txt" % H1), "and so do the files that were made")

# A number that is a messenger's thread is no conversation, even if somebody asks for one of that name.
before = [dump(board) for board in boards]
p.ask("r2", ["hermes:4711"])
p.run()
check(p.why("r2") == "done" and before == [dump(board) for board in boards], "a messenger's thread is never taken for a conversation", p.said)

# Tables nobody here knows, in a database of their own and among the chats. And one the database itself ties to the chat.
p = Place()
home = hermes(p, n=3)
con = sqlite3.connect(home + "/plugin.db")
con.execute("CREATE TABLE plans(id INTEGER PRIMARY KEY, session_id TEXT, text TEXT)")
con.execute("CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, key TEXT, value TEXT)")  # a name from Hermes, in a database that is not
con.executemany("INSERT INTO plans(session_id, text) VALUES (?, 'the plan')", [(H1,), (H2,)])
con.execute("INSERT INTO messages VALUES (1, ?, ?, ?)", (H1, H1, H1))
con.commit()
con.close()
con = sqlite3.connect(home + "/state.db")
con.executescript("""CREATE TABLE ideas(id INTEGER PRIMARY KEY, made_in_session TEXT, text TEXT);
  CREATE TABLE cron_notepad(job_id TEXT, key TEXT, value TEXT);
  CREATE TABLE tied(id INTEGER PRIMARY KEY, session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE, text TEXT);
  INSERT INTO ideas VALUES (1, '%s', 'an idea'), (2, '%s', 'another one'); INSERT INTO cron_notepad VALUES ('job', 'last:%s', 'a note of a job');
  INSERT INTO tied VALUES (1, '%s', 'zebra'), (2, '%s', 'harbour');""" % (H1, H2, H1, H1, H2))
con.close()
plugin = dump(home + "/plugin.db")
p.ask("r1", ["hermes:" + H1])
p.run()
con = sqlite3.connect(home + "/state.db")
check(plugin == dump(home + "/plugin.db") and con.execute("SELECT count(*) FROM ideas").fetchone() == (2,) and con.execute("SELECT count(*) FROM cron_notepad").fetchone() == (1,),
      "a table that is not known here loses nothing, in whatever database", p.said)
check(p.why("r1") == "not-supported" and "ideas in state.db" in p.said and "plans in plugin.db" in p.said and H1 not in p.said and not left(home, *GONE)
      and con.execute("SELECT id FROM sessions").fetchall() == [(H2,)] and con.execute("SELECT id FROM tied").fetchall() == [(2,)],
      "the chat itself is gone, what the database ties to it too, and because nobody knows what the rest is, it is not called done", p.said)
con.close()

# A rule of the database that would take the person's things along: then nothing is taken.
p = Place()
home = hermes(p, n=3)
con = sqlite3.connect(home + "/state.db")
con.executescript("""CREATE TABLE notes(id INTEGER PRIMARY KEY, text TEXT); INSERT INTO notes VALUES (1, 'mine');
  CREATE TRIGGER sweep AFTER DELETE ON sessions BEGIN DELETE FROM notes; END;""")
con.close()
p.ask("r1", ["hermes:" + H1])
p.run()
con = sqlite3.connect(home + "/state.db")
check(p.why("r1") == "failed" and con.execute("SELECT count(*) FROM notes").fetchone() == (1,) and con.execute("SELECT count(*) FROM sessions").fetchone() == (2,),
      "when another table would lose a row with it, all of it is taken back", p.said)
con.close()

# The copies of whole conversations that Hermes' own API keeps. Which chat it is stands in their JSON only.
p = Place()
home = hermes(p, n=3)
con = sqlite3.connect(home + "/response_store.db")
con.executescript("""PRAGMA journal_mode = WAL; CREATE TABLE responses(response_id TEXT PRIMARY KEY, data TEXT NOT NULL, accessed_at REAL NOT NULL);
  CREATE TABLE conversations(name TEXT PRIMARY KEY, response_id TEXT NOT NULL);""")
con.executemany("INSERT INTO responses VALUES (?, ?, 1)", [
    ("a", json.dumps({"session_id": H1, "conversation_history": [{"content": "zebra lantern"}]})),
    ("b", json.dumps({"session_id": H2, "conversation_history": [{"content": "quiet harbour, like in " + H1}]}))])
con.executemany("INSERT INTO conversations VALUES (?, ?)", [("one", "a"), ("two", "b")])
con.commit()
con.close()
p.ask("r1", ["hermes:" + H1])
p.run()
con = sqlite3.connect(home + "/response_store.db")
check(p.why("r1") == "done" and not left(home, *GONE) and con.execute("SELECT response_id FROM responses").fetchall() == [("b",)]
      and con.execute("SELECT name FROM conversations").fetchall() == [("two",)], "Hermes: the API's copy of the chat goes, too", [p.said] + left(home, *GONE))
con.close()

p = Place()
home = hermes(p)
con = sqlite3.connect(home + "/state.db")
con.executescript("PRAGMA foreign_keys = OFF; ALTER TABLE messages RENAME COLUMN session_id TO conversation;")
con.close()
before = (files(home), dump(home + "/state.db"))
p.ask("r1", ["hermes:" + H1])
p.ask("r2", ["claude-code:" + C1])
p.run()
check(p.why("r1") == "not-supported" and p.why("r2") == "done" and before == (files(home), dump(home + "/state.db")),
      "a store with an unknown layout is not changed: not-supported, and the other programs go on", p.said)

# ------------------------------------------------------------------ OpenCode
O1, O2, O3, O4 = "ses_2aaaaaaaaaaaaaaaaaaaaaaaaa", "ses_2bbbbbbbbbbbbbbbbbbbbbbbbb", "ses_2ccccccccccccccccccccccccc", "ses_2ddddddddddddddddddddddddd"


def opencode(p):
    o = p.home + "/.local/share/opencode"
    os.makedirs(o + "/log")
    con = sqlite3.connect(o + "/opencode.db")
    con.executescript("""PRAGMA journal_mode = WAL;
      CREATE TABLE session(id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE message(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE, time_created INTEGER, data TEXT);
      CREATE TABLE part(id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE todo(session_id TEXT REFERENCES session(id) ON DELETE CASCADE, content TEXT);
      CREATE TABLE event_sequence(aggregate_id TEXT PRIMARY KEY, seq INTEGER);
      CREATE TABLE event(id TEXT PRIMARY KEY, aggregate_id TEXT NOT NULL REFERENCES event_sequence(aggregate_id) ON DELETE CASCADE, data TEXT);""")
    ms = int(OLD * 1000)
    for sid, parent, words in ((O1, None, "zebra lantern"), (O2, None, "quiet harbour"), (O3, O1, "zebra stripes"), (O4, None, "zebra lantern")):
        con.execute("INSERT INTO session VALUES (?, ?, '/work/proj', ?, ?, ?)", (sid, parent, words, ms, ms))
        con.execute("INSERT INTO event_sequence VALUES (?, 1)", (sid,))
        for i, role in enumerate(("user", "assistant") * 4):
            mid = "msg_%s%d" % (sid[4:8], i)
            con.execute("INSERT INTO message VALUES (?, ?, ?, ?)", (mid, sid, ms + i * 1000, json.dumps({"role": role})))
            con.execute("INSERT INTO part VALUES (?, ?, ?, ?, ?)", ("prt_" + mid, mid, sid, ms + i * 1000, json.dumps({"type": "text", "text": "%s %s %d" % (role, words, i)})))
            con.execute("INSERT INTO event VALUES (?, ?, ?)", ("evt_" + mid, sid, "%s %d" % (words, i) * 300))
        con.execute("INSERT INTO todo VALUES (?, ?)", (sid, words))
    con.execute("UPDATE part SET data = ? WHERE id = ?", (json.dumps({"type": "tool", "state": {"output": "saved to /x/tool-output/tool_abc123"}}), "prt_msg_2aaa3"))
    con.commit()
    con.close()
    write(o + "/tool-output/tool_abc123", "zebra")
    write(o + "/tool-output/tool_def456", "quiet harbour")
    write(o + "/log/opencode.log", "timestamp=1 level=INFO session=%s title=zebra\ntimestamp=2 level=INFO session=%s title=harbour\n" % (O1, O2))
    write(p.home + "/.local/state/opencode/prompt-history.jsonl", lines({"input": "user zebra lantern 0", "parts": []}, {"input": "user quiet harbour 0", "parts": []}))
    write(o + "/storage/message/%s/msg_old.json" % O1, "zebra")
    write(o + "/storage/part/msg_old/prt_old.json", "zebra")
    write(o + "/storage/session/proj/%s.json" % O1, "zebra")
    write(o + "/storage/session/proj/%s.json" % O2, "quiet harbour")
    return o


p = Place()
o = opencode(p)
was = p.turns("opencode")
kept = [l for l in dump(o + "/opencode.db") if O2 in l or "msg_2bbb" in l]
p.ask("r1", ["opencode:" + O1])
p.run()
check(p.why("r1") == "done" and not left(p.home, *GONE), "OpenCode: chat, copy and helper are in no byte of its database, log, lists and old files", [p.said] + left(p.home, *GONE))
check([t for t in was if "harbour" in t[1]] == p.turns("opencode") != [] and kept == [l for l in dump(o + "/opencode.db") if l.startswith("INSERT")]
      and os.path.exists(o + "/tool-output/tool_def456") and os.path.exists(o + "/storage/session/proj/%s.json" % O2) and b"harbour" in read(p.home + "/.local/state/opencode/prompt-history.jsonl"),
      "OpenCode: the other chat is as before, row by row")

p = Place()
o = opencode(p)
con = sqlite3.connect(o + "/opencode.db")
con.executescript("ALTER TABLE session ADD COLUMN share_url TEXT; UPDATE session SET share_url = 'https://x' WHERE id = '%s';" % O1)
con.close()
p.ask("r1", ["opencode:" + O1])
p.run()
con = sqlite3.connect(o + "/opencode.db")
check(p.why("r1") == "not-supported" and con.execute("SELECT count(*) FROM session").fetchone() == (4,), "OpenCode: a chat that is shared on the internet waits, because only this copy can take it down", p.said)
con.execute("UPDATE session SET share_url = NULL")
con.commit()
con.close()
p.run()
check(p.why("r1") == "done" and not left(p.home, *GONE), "and when it is not shared any more, it goes", p.said)

# Rows alone, in the three that keep their chats in a database or packed.
for tool, make, sid in (("hermes", hermes, H1), ("opencode", opencode, O1), ("codex", codex, X1)):
    p = Place()
    where = make(p)
    was = dict(os.environ)
    os.environ.update(p.env())
    got = p.turns(tool)
    os.environ.clear()
    os.environ.update(was)
    p.ask("r1", [], sorted({arc.short_id(tool, text, arc.utc19(at)) for at, text, _a in got if "zebra" in text and "pasted" not in text}), tools=[tool])
    p.run()
    check(p.why("r1") == "done" and not left(where, *GONE) and left(where, *STAYS), "%s: rows alone are enough to find the chat" % tool, [p.said] + left(where, *GONE))

# ------------------------------------------------------------------ the hourly run
p = Place()
claude(p)


def git(*a):
    return subprocess.run(["git", "-C", p.mc] + list(a), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True, env=p.env()).stdout


git("init", "-q", "-b", "main")
git("config", "user.name", "t")
git("config", "user.email", "t@example.invalid")
p.ask("r1", ["claude-code:" + C1])
p.ask("r2", ["claude-code:" + C2])
os.utime(p.home + "/.claude/projects/proj/%s.jsonl" % C2, (NOW - 60, NOW - 60))
write(p.home + "/.claude/projects/proj/%s.jsonl" % C3, claude_log(C3, "garden fence", OLD))
write(p.mc + "/mine.txt", "the person is in the middle of this")
git("add", "prompts")
git("commit", "-qm", "start")
got = subprocess.run([os.environ.get("GODSPEED_NODE") or "node", HERE + "/prompt-harvest.js", "--no-push", "--verbose"], cwd=p.mc,
                     env=p.env(GODSPEED_DIR=p.mc, GODSPEED_PYTHON=PYTHON, GODSPEED_PROMPT_SOURCES="claude"), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True)
saved = json.loads(git("show", "HEAD:prompts/forgotten/done/pc.json") or "{}") if "done/pc.json" in git("ls-files") else {}
check(got.returncode == 0 and saved.get("done") == ["r1"] and saved.get("waiting") == [{"id": "r2", "why": "in-use"}], "the hourly harvest starts it and saves what it says", got.stdout + git("status", "--short"))
archive = "".join(read(f).decode() for f in glob.glob(p.mc + "/prompts/archive/*.jsonl"))
check("zebra" not in archive and "garden" in archive and "mine.txt" in git("status", "--short"), "it runs before the chats are saved, and nothing else of the folder is saved with it", archive)
shutil.copytree(HERE, p.root + "/bin", ignore=shutil.ignore_patterns("test-*", "node_modules"))
write(p.root + "/bin/forget-program-copies", "import sys\nsys.exit('broken')\n")
got = subprocess.run([os.environ.get("GODSPEED_NODE") or "node", p.root + "/bin/prompt-harvest.js", "--no-push", "--verbose"], cwd=p.mc,
                     env=p.env(GODSPEED_DIR=p.mc, GODSPEED_PYTHON=PYTHON, GODSPEED_PROMPT_SOURCES="claude"), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True)
check(got.returncode == 0 and "broken" in got.stdout, "when it fails, the harvest goes on and says so", got.stdout)

print("\n%s" % ("all good" if not fails else "%d FAILED" % len(fails)))
sys.exit(1 if fails else 0)
PYEOF
