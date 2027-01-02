#!/usr/bin/env bash
# A chat the person asked to forget leaves the archive and never comes back (2.0.14, #1777).
#
# The collector's side and the plain Git route of prompt-harvest.js. The notebook's own sync, its readers and
# its search are in notebook/test/forgotten-chats.test.mjs, and made-up archives, lists, merges and runs that
# are cut off are in test-forget-chat-property.js.
#
# This program removes saved chats, so nothing here may reach a real home or a real mission control:
# test-guard.bash, and every run below names its own home and its own folder.
#
# Usage: bash tools/test-forget-chat.sh
set -u
. "$(dirname "$0")/test-guard.bash"
HERE="$(cd "$(dirname "$0")" && pwd)"
PY="${PYTHON:-python3}"; command -v "$PY" >/dev/null 2>&1 || PY=python
PASS=0; FAIL=0
ok()  { echo "  ok   $1"; PASS=$((PASS+1)); }
bad() { echo "  FAIL $1"; FAIL=$((FAIL+1)); [ -n "${2:-}" ] && echo "       $2"; }
W="$(mktemp -d)/forget-test"; mkdir -p "$W"
command -v cygpath >/dev/null 2>&1 && W="$(cygpath -m "$W")"
trap '[ -n "${KEEP:-}" ] || rm -rf "$(dirname "$W")" "$TEST_GUARD_HOME"; [ -z "${KEEP:-}" ] || echo "kept $W"' EXIT
export GODSPEED_HERMES_NO_SYSTEM=1 GODSPEED_HERMES_HOME="$W/none" GODSPEED_OPENCODE_DB="$W/none/opencode.db" GODSPEED_TELEGRAM_TRANSCRIPT="$W/none/t.jsonl"
export GODSPEED_PROMPT_SOURCES=claude,codex,hermes,opencode GODSPEED_PROMPT_SINCE=2026-01-01T00:00:00Z GODSPEED_MACHINE=testbox GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=T GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=T GIT_COMMITTER_EMAIL=t@example.com PYTHONDONTWRITEBYTECODE=1

# A world: a home with its AI programs' logs, and a mission control.
world() { rm -rf "$W/$1"; mkdir -p "$W/$1/home/.claude/projects/proj" "$W/$1/home/.codex/sessions/2026/12" "$W/$1/home/.godspeed" "$W/$1/mc/prompts/archive" "$W/$1/mc/observations"; H="$W/$1/home"; M="$W/$1/mc"; }
arc() { ( export HOME="$H" USERPROFILE="$H" GODSPEED_HOME="$H"; "$PY" "$HERE/mc-prompt-archive" --godspeed "$M" "$@" ) 2>&1; }
rows() { cat "$M"/prompts/archive/*.jsonl 2>/dev/null; }
# say <session> <time> <words> [answer] [more fields]: one exchange in a Claude Code chat.
say() { node -e '
  const [file, id, at, text, answer, more] = process.argv.slice(1), same = { sessionId: id, ...JSON.parse(more || "{}") };
  let out = JSON.stringify({ type: "user", timestamp: at, promptId: at, message: { content: text }, ...same }) + "\n";
  if (answer) out += JSON.stringify({ type: "assistant", timestamp: at.replace(/\.\d+Z/, ".900Z"), message: { content: [{ type: "text", text: answer }] }, ...same }) + "\n";
  require("fs").appendFileSync(file, out)' "$H/.claude/projects/proj/$1.jsonl" "$1" "$2" "$3" "${4:-}" "${5:-}"; }
# forget <json>: writes a request the way the notebook does.
forget() { node -e 'const f = require(process.argv[1]); console.log(f.writeForgotten(process.argv[2], JSON.parse(process.argv[3])).id)' "$HERE/forgotten-chats.cjs" "$M" "$1"; }
# field <name> <words>: a field of the row that holds these words.
OURS=""
field() { node -e 'const rows = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); const r = rows.find((r) => JSON.stringify(r).includes(process.argv[2])); console.log(r ? String(r[process.argv[1]]) : "no such row")' "$1" "$2" < <(rows); }
same() { [ "$1" = "$2" ]; }

echo "== every row says which chat it is from"
world names
say aaaa-1 2026-12-01T08:00:00.101Z "plan the garden wall" "Forty stones will do."
say aaaa-1 2026-12-01T08:05:00.102Z "and the gate" "Oak, two metres."
# /branch: a new file with the history in it, and every copied line says where it is from.
node -e '
  const fs = require("fs"), [dir] = process.argv.slice(1);
  const was = fs.readFileSync(dir + "/aaaa-1.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  fs.writeFileSync(dir + "/bbbb-2.jsonl", was.map((l) => JSON.stringify({ ...l, sessionId: "bbbb-2", forkedFrom: { sessionId: "aaaa-1", messageUuid: "x" } })).join("\n") + "\n");
  // resumed into a new file by an older version: the same history, and nothing says so
  fs.writeFileSync(dir + "/0000-3.jsonl", was.slice(0, 2).map((l) => JSON.stringify({ ...l, sessionId: "0000-3" })).join("\n") + "\n");
  const x = (o) => JSON.stringify(o) + "\n", at = (s) => "2026-12-02T09:00:" + s + ".500Z", said = (s, role, text) => x({ timestamp: at(s), type: "response_item", payload: { type: "message", role, content: [{ type: "input_text", text }] } });
  const codex = dir + "/../../../.codex/sessions/2026/12/rollout-";
  fs.writeFileSync(codex + "2026-12-02-cccc-4.jsonl", x({ timestamp: at("00"), type: "session_meta", payload: { id: "cccc-4", source: "cli" } }) + said("01", "user", "codex paints the fence") + said("02", "assistant", "Painted it green."));
  fs.writeFileSync(codex + "2026-12-03-dddd-5.jsonl", x({ timestamp: "2026-12-03T09:00:00.000Z", type: "session_meta", payload: { id: "dddd-5", forked_from_id: "cccc-4", source: "cli" } })
    + x({ timestamp: "2026-12-03T09:00:00.100Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "codex paints the fence" }] } })
    + x({ timestamp: "2026-12-03T09:10:00.100Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "codex adds a second coat" }] } }));
' "$H/.claude/projects/proj"
say bbbb-2 2026-12-01T09:00:00.103Z "in the branch, a lower wall" "Thirty stones."
say 0000-3 2026-12-01T10:00:00.104Z "in the resumed one, a hedge" "Yew."
say eeee-6 2026-12-01T10:00:00.105Z "another chat about soup" "Leek."
"$PY" - "$W/names" <<'PY'
import json, os, sqlite3, sys
d = sys.argv[1]
os.makedirs(d + "/hermes")
c = sqlite3.connect(d + "/hermes/state.db")
c.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, title TEXT, parent_session_id TEXT, end_reason TEXT)")
c.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
c.executemany("INSERT INTO sessions VALUES (?,?,?,?,?)", [
    ("day1", "telegram", "", None, "compression"), ("day1-more", "telegram", "", "day1", "session_reset"), ("day2", "telegram", "", "day1-more", None)])
t = 1796500000.25
for n, (s, who, text) in enumerate([("day1", "user", "telegram about the boat"), ("day1", "assistant", "It floats."), ("day1-more", "user", "telegram about the sail"),
                                    ("day2", "user", "telegram on the next day")]):
    c.execute("INSERT INTO messages(session_id, role, content, timestamp) VALUES (?,?,?,?)", (s, who, text, t + n * 60))
c.commit()
c = sqlite3.connect(d + "/opencode.db")
c.executescript("CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT); CREATE TABLE message (id TEXT, session_id TEXT, time_created INT, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, time_created INT, data TEXT);")
c.execute("INSERT INTO session VALUES ('ses_9', NULL, '/x/garden')")
c.execute("INSERT INTO message VALUES ('m1', 'ses_9', 1796500000000, ?)", (json.dumps({"role": "user"}),))
c.execute("INSERT INTO part VALUES ('p1', 'm1', 1, ?)", (json.dumps({"type": "text", "text": "opencode about the shed"}),))
c.commit()
PY
NAMES() { ( export GODSPEED_HERMES_HOME="$W/names/hermes" GODSPEED_OPENCODE_DB="$W/names/opencode.db"; arc "$@" ); }
NAMES archive > "$W/names.out"
{ same "$(field chat "garden wall")" claude-code:aaaa-1 && same "$(field chat "lower wall")" claude-code:aaaa-1 && same "$(field chat "a hedge")" claude-code:aaaa-1; } || [ "$(field chat "garden wall")" = claude-code:0000-3 ] \
  && same "$(field chat "garden wall")" "$(field chat "lower wall")" && same "$(field chat "garden wall")" "$(field chat "a hedge")" \
  && ok "1 a Claude Code chat, its branch and its resumed copy are one chat" || bad "1 the copies are chats of their own" "$(rows) $(cat "$W/names.out")"
same "$(field chat "about soup")" claude-code:eeee-6 && ok "1b and another chat is not" || bad "1b chats were mixed up" "$(rows)"
same "$(field chat "paints the fence")" codex:cccc-4 && same "$(field chat "second coat")" codex:cccc-4 && ok "1c a copied Codex chat is the one it was copied from" || bad "1c Codex" "$(rows)"
same "$(field chat "the boat")" hermes:day1 && same "$(field chat "the sail")" hermes:day1 && same "$(field chat "next day")" hermes:day2 \
  && ok "1d a Hermes chat that went on after a summary is one, and the next day is another" || bad "1d Hermes" "$(rows)"
same "$(field chat "the shed")" opencode:ses_9 && ok "1e an OpenCode chat has its session" || bad "1e OpenCode" "$(rows)"
# An archive from before: no row says it, and one chat's log is gone.
WITH="$(rows | sort)"
for f in "$M"/prompts/archive/*.jsonl; do sed -i.bak 's/, "chat": "[^"]*"//' "$f"; rm "$f.bak"; done
echo '{"id": "0123456789abcdef", "at": "2026-11-30T10:00:00", "machine": "testbox", "tool": "claude-code", "project": "proj", "text": "its log is gone"}' >> "$M/prompts/archive/testbox-2026-11.jsonl"
rows | grep -q '"chat"' && bad "2 the fixture still names chats"
rm -f "$H/.godspeed/prompt-archive-read.json"; NAMES archive > /dev/null
[ "$(rows | grep -c '"chat"')" = "$(echo "$WITH" | wc -l | tr -d ' ')" ] && same "$(field chat "its log is gone")" undefined && same "$(field chat "the sail")" hermes:day1 \
  && ok "2 rows from before get it where the log is still there, and only there" || bad "2 older rows" "$(rows)"
B="$(rows)"; NAMES archive > /dev/null; NAMES backfill > /dev/null
same "$B" "$(rows)" && ok "2b once: the next runs change nothing" || bad "2b the next run changed something" "$(diff <(echo "$B") <(rows))"


# Another computer has the chat this one was resumed from, and called it after its own file.
world twonames
say mmmm-2 2026-12-01T08:00:00.101Z "plan the garden wall" "Forty stones will do."
say mmmm-2 2026-12-01T09:00:00.101Z "and now a hedge" "Yew."
say yyyy-8 2026-12-01T09:30:00.100Z "about soup" "Leek."; say yyyy-8 2026-12-01T10:00:00.100Z "yes" "Soup it is."
say xxxx-9 2026-12-01T09:40:00.100Z "about bread" "Rye."; say xxxx-9 2026-12-01T10:00:00.700Z "yes" "Bread it is."
arc archive > /dev/null
same "$(field chat "about soup")" claude-code:yyyy-8 && same "$(field chat "about bread")" claude-code:xxxx-9 && ok "2c the same word in two chats within one second makes them no copies" || bad "2c two chats became one" "$(rows)"
WALL="$(rows | grep "garden wall")"
for other in aaaa-1 zzzz-3; do
  printf '%s\n' "$WALL" "$(echo "$WALL" | sed 's/"id": "[^"]*"/"id": "00000000000000aa"/; s/08:00:00/08:30:00/; s/garden wall/garden path/')" | sed "s/mmmm-2/$other/" > "$M/prompts/archive/otherbox-2026-12.jsonl"
  echo '{"id": "00000000000000bb", "at": "2026-12-01T08:31:00", "machine": "otherbox", "tool": "claude-code", "project": "p", "text": "a strange row", "chat": ["claude-code:aaaa-1"]}' >> "$M/prompts/archive/otherbox-2026-12.jsonl"
  rm -f "$H/.godspeed/prompt-archive-read.json"; arc archive > "$W/two.out"; B="$(rows)"; arc archive > /dev/null
  NAME="$(field chat "garden path")"
  same "$NAME" "$(printf '%s\n' "claude-code:$other" "$OURS" claude-code:mmmm-2 | grep . | sort | head -1)" && same "$(field chat "now a hedge")" "$NAME" && [ "$(rows | grep "garden wall" | grep -c "\"$NAME\"")" = 2 ] && same "$B" "$(rows)" \
    && ok "2d one chat that two computers called differently gets one name in the files of both ($other)" || bad "2d two names ($other)" "$(rows) $(cat "$W/two.out")"
  OURS="$NAME"
done
same "$(field chat "about soup")$(field chat "about bread")" claude-code:yyyy-8claude-code:xxxx-9 && rows | grep -q '"chat": \["claude-code:aaaa-1"\]' && ok "2e other chats keep theirs, and a row with a strange chat stops nothing" || bad "2e" "$(rows)"
forget "{\"chats\":[\"$NAME\"]}" > /dev/null; arc archive > /dev/null
! rows | grep -q "garden\|hedge" && rows | grep -q soup && rows | grep -q bread && ok "2f and forgetting it takes the rows of both" || bad "2f a part of it stayed" "$(rows)"

echo "== a forgotten chat goes and stays away"
world one
say keep-1 2026-12-01T08:00:00.100Z "the harbour plan" "Three piers."
say gone-1 2026-12-01T08:01:00.100Z "my zebrafinch is ill" "Call the vet about the zebrafinch."
say keep-1 2026-12-01T08:02:00.100Z "yes" "Done with the piers."
say gone-1 2026-12-01T08:03:00.100Z "yes" "I wrote to the zebrafinch vet."
say keep-1 2026-12-01T08:04:00.100Z "and a fourth pier" "Four it is."
arc archive > /dev/null
# A line no program can read, and rows a program said, stay as they are too.
printf 'this line is damaged\n' >> "$M/prompts/archive/testbox-2026-12.jsonl"
mkdir -p "$M/prompts/machine-runs"
printf '%s\n' '{"id": "aaaaaaaaaaaaaaaa", "at": "2026-12-01T07:00:00", "text": "a job said this"}' '{"id":"bbbbbbbbbbbbbbbb","at":"2026-12-01T07:30:00","chat":"claude-code:gone-1","text":"a job in the zebrafinch chat"}' > "$M/prompts/machine-runs/testbox.jsonl"
WANT="$(rows | grep -v zebrafinch | grep -v "gone-1")"; WANTRUNS="$(head -1 "$M/prompts/machine-runs/testbox.jsonl")"
arc search zebrafinch | grep -q "ill" || bad "3 the fixture cannot be searched"
forget '{"chats":["claude-code:gone-1"]}' > /dev/null
R="$(cat "$M"/prompts/forgotten/*.json)"
echo "$R" | grep -q zebrafinch && bad "3 the request holds words of the chat" "$R" || ok "3 the request names the chat and holds none of its words"
BEFORE="$(rows)"
arc search zebrafinch | grep -q "nothing you have typed" && arc stats | grep -q "^archived prompts *3 " && same "$BEFORE" "$(rows)" \
  && ok "4 search and stats leave it out at once, before its lines are gone" || bad "4 a reader still shows it" "$(arc search zebrafinch) $(arc stats)"
GONE_OK=1
for run in 1 2 3; do arc archive > "$W/run$run.out"; same "$WANT" "$(rows)" || GONE_OK=0; done
[ "$GONE_OK" = 1 ] && ok "5 after one, two and three harvests no line of it is there, and every other line is what it was, byte for byte" || bad "5 harvests" "$(diff <(echo "$WANT") <(rows))"
grep -q "removed 3 saved messages of chats you asked to forget" "$W/run1.out" && ! grep -q "  removed" "$W/run2.out" && ok "5b the run says so, once" || bad "5b what the run said" "$(cat "$W/run1.out")"
same "$WANTRUNS" "$(cat "$M/prompts/machine-runs/testbox.jsonl")" && ok "5c out of machine-runs as well" || bad "5c machine-runs" "$(cat "$M/prompts/machine-runs/testbox.jsonl")"
say gone-1 2026-12-02T08:03:00.100Z "the zebrafinch again" "Poor zebrafinch."
say keep-1 2026-12-02T08:04:00.100Z "and a fifth pier" "Five."
arc archive > /dev/null
! rows | grep -q "zebrafinch\|gone-1" && rows | grep -q "fifth pier" && ok "6 what is said in it later is not saved either, and the other chat goes on" || bad "6 it came back when it went on" "$(rows)"
WANT="$(rows)"
rm -f "$H/.godspeed/prompt-archive-read.json"; arc archive > /dev/null; A="$(rows)"
arc backfill > /dev/null; A="$A$(rows)"
printf 'Umbrella Consolidated\n' > "$H/.godspeed/redact.txt"; arc rescrub > /dev/null; A="$A$(rows)"; rm "$H/.godspeed/redact.txt"
same "$A" "$WANT$WANT$WANT" && ok "7 nor after every log is read again, after backfill or after rescrub" || bad "7 it came back, or a line changed" "$A"
# What an older version on another computer, or a merge, brings back.
echo "$BEFORE" | grep zebrafinch | sed 's/, "chat": "[^"]*"//' >> "$M/prompts/archive/otherbox-2026-12.jsonl"
echo "half a zebrafinch" > "$M/prompts/archive/testbox-2026-12.jsonl.tmp"
arc archive > /dev/null
! grep -rqi zebrafinch "$M/prompts" && same "$WANT" "$(rows)" && ok "8 lines that are brought back are gone after the next run, and so is what a run that was cut off left behind" || bad "8 they stayed" "$(grep -ri zebrafinch "$M/prompts")"
[ -f "$M/prompts/archive/otherbox-2026-12.jsonl" ] && ok "8b a file nothing is left of stays, empty" || bad "8b the file was deleted"
echo "$BEFORE" | grep zebrafinch >> "$M/prompts/archive/otherbox-2026-12.jsonl"
( export GODSPEED_PROMPT_ARCHIVE=off; arc archive ) > /dev/null
! rows | grep -q zebrafinch && ok "9 the list is obeyed on a computer that saves no chats" || bad "9 switched off, it did not clean"
arc sources > "$W/sources.out"; [ $? = 0 ] && ! grep -q LOST "$W/sources.out" && ok "9b and sources does not take it for a loss" || bad "9b sources" "$(cat "$W/sources.out")"

echo "== a fork or a continuation of it under another name"
say gone-2 2026-12-03T08:00:00.100Z "my zebrafinch sings" "Lovely."
node -e '
  const fs = require("fs"), dir = process.argv[1], lines = fs.readFileSync(dir + "/gone-1.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  fs.writeFileSync(dir + "/gone-7.jsonl", lines.map((l) => JSON.stringify({ ...l, sessionId: "gone-7", forkedFrom: { sessionId: "gone-5", messageUuid: "x" } })).join("\n") + "\n")' "$H/.claude/projects/proj"
rm "$H/.claude/projects/proj/gone-1.jsonl"
say gone-7 2026-12-03T09:00:00.100Z "the branch of the branch, about the zebrafinch cage" "Bigger."
arc archive > /dev/null
! rows | grep -q "cage\|is ill" && ok "10 a copy of it that goes on is the same chat, though the log it was copied from is gone" || bad "10 the copy came in" "$(rows)"
rows | grep -q "zebrafinch sings" && ok "10b and another chat about the same thing is not" || bad "10b another chat was lost" "$(rows)"

echo "== rows from before 2.0.13, whose id does not hold their time"
world old
say other-1 2026-12-01T08:00:00.100Z "yes" "The other chat agrees."
say later-1 2026-12-05T08:00:00.100Z "yes" "And so does a later one."
OLD="$(node -e 'console.log(require("crypto").createHash("sha256").update("claude-code|yes").digest("hex").slice(0,16))')"
OLDQ="$(node -e 'console.log(require("crypto").createHash("sha256").update("claude-code|tell me about the zebrafinch").digest("hex").slice(0,16))')"
say gone-1 2026-12-01T09:00:00.100Z "tell me about the zebrafinch" "It is small."
say gone-1 2026-12-01T09:01:00.100Z "yes" "Then a zebrafinch it is."
printf '%s\n' "{\"id\": \"$OLDQ\", \"at\": \"2026-12-01T09:00:00\", \"machine\": \"testbox\", \"tool\": \"claude-code\", \"project\": \"proj\", \"text\": \"tell me about the zebrafinch\", \"answer\": \"It is small.\"}" \
  "{\"id\": \"$OLD\", \"at\": \"2026-12-01T09:01:00\", \"machine\": \"testbox\", \"tool\": \"claude-code\", \"project\": \"proj\", \"text\": \"yes\", \"answer\": \"Then a zebrafinch it is.\"}" \
  > "$M/prompts/archive/testbox-2026-12.jsonl"
printf '%s\n' "{\"id\": \"$OLD\", \"at\": \"2026-11-02T10:00:00\", \"machine\": \"otherbox\", \"tool\": \"claude-code\", \"project\": \"proj\", \"text\": \"yes\", \"answer\": \"Said on the other computer.\"}" > "$M/prompts/archive/otherbox-2026-11.jsonl"
node -e '
  const f = require(process.argv[1]), fs = require("fs"), rows = fs.readFileSync(process.argv[2] + "/prompts/archive/testbox-2026-12.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
  f.writeForgotten(process.argv[2], { rows })' "$HERE/forgotten-chats.cjs" "$M"
for run in 1 2 3; do arc archive > /dev/null; done
! rows | grep -q zebrafinch && ok "11 such a row, and only its id is on the list, does not come back under an id of today's kind" || bad "11 it came back" "$(rows)"
[ "$(rows | grep -c '"text": "yes"')" = 3 ] && rows | grep -q "other chat agrees" && rows | grep -q "a later one" && rows | grep -q "on the other computer" \
  && ok "11b and the same word in other chats, which has the same id, is kept" || bad "11b another chat lost its yes" "$(rows)"
# The same request without the times, as somebody could write it by hand.
world byhand
say gone-1 2026-12-01T09:01:00.100Z "yes" "Then a zebrafinch it is."
say other-1 2026-12-03T08:00:00.100Z "yes" "The other chat agrees."
mkdir -p "$M/prompts/forgotten"; printf '{"version":1,"id":"x","at":"2026-12-02T00:00:00Z","by":"b","chats":[],"rows":["%s"],"days":["2026-12-01","2026-12-01"],"tools":[],"machines":[]}' "$OLD" > "$M/prompts/forgotten/x.json"
arc archive > /dev/null; arc archive > /dev/null
! rows | grep -q zebrafinch && rows | grep -q "other chat agrees" && ok "11c a request without times goes by its days" || bad "11c" "$(rows)"

echo "== a damaged request"
world damaged
say gone-1 2026-12-01T09:00:00.100Z "about the zebrafinch" "Small."
say keep-1 2026-12-01T10:00:00.100Z "about the piers" "Long."
arc archive > /dev/null; forget '{"chats":["claude-code:gone-1"]}' > /dev/null
mkdir -p "$M/prompts/forgotten/done"
printf '{"version":1,"id":"bad","chats":["claude-code:keep-1"],"rows":' > "$M/prompts/forgotten/bad.json"
printf '{"version":1,"id":"odd","chats":"claude-code:keep-1","rows":[]}' > "$M/prompts/forgotten/odd.json"
printf '{"version":2,"id":"new","chats":["claude-code:keep-1"],"rows":[]}' > "$M/prompts/forgotten/new.json"
printf '{"version":1,"chats":["claude-code:keep-1"],"rows":[]}' > "$M/prompts/forgotten/done/testbox.json"
arc archive > "$W/damaged.out"
! rows | grep -q zebrafinch && rows | grep -q "about the piers" && ok "12 forgets nothing, and the other requests still count" || bad "12 damaged" "$(rows)"
grep -q "NOT FORGOTTEN: .*bad.json.*new.json.*odd.json" "$W/damaged.out" && ok "12b and each of them is named" || bad "12b not reported" "$(cat "$W/damaged.out")"

echo "== two computers, through Git alone (commit, pull with rebase, push)"
git init -q --bare -b main "$W/origin.git"
harvest() { ( export HOME="$H" USERPROFILE="$H" GODSPEED_HOME="$H" GODSPEED_DIR="$M"; cd "$M" && node "$HERE/prompt-harvest.js" --verbose "$@" ) 2>&1; }
on() { H="$W/$1/home"; M="$W/$1/mc"; }
world a
git -C "$M" init -q -b main; cp "$HERE/../starter-godspeed/.gitattributes" "$M/.gitattributes"; printf 'prompts/archive/.harvest.lock\n' > "$M/.gitignore"
say keep-1 2026-12-01T08:00:00.100Z "the harbour plan" "Three piers."
say gone-1 2026-12-01T08:01:00.100Z "my zebrafinch is ill" "Call the vet about the zebrafinch."
say keep-1 2026-12-01T08:02:00.100Z "and a fourth pier" "Four it is."
git -C "$M" add -A; git -C "$M" commit -q -m start; git -C "$M" remote add origin "$W/origin.git"; git -C "$M" push -q origin main
harvest > "$W/a1.out"
world b; rm -rf "$M"; git clone -q "$W/origin.git" "$M"
# The second computer carries the same machine name, as a cloned one does, so both write the same file.
say keep-2 2026-12-01T08:01:30.100Z "a boat for the harbour" "A small one."
say gone-9 2026-12-01T08:03:00.100Z "the weather" "Rain."
harvest --no-push > "$W/b1.out"
# Meanwhile the first one forgets, and also adds.
on a; say keep-1 2026-12-01T08:05:00.100Z "and a fifth" "Five."
forget '{"chats":["claude-code:gone-1"]}' > /dev/null; harvest > "$W/a2.out"
git -C "$M" show origin/main:prompts/archive/testbox-2026-12.jsonl | grep -q zebrafinch && bad "13 the fixture: the first computer did not send it" "$(cat "$W/a2.out")"
# The second one has lines of it that were not committed, as an older version or a merge leaves them.
on b; echo "$BEFORE" | grep "is ill" >> "$M/prompts/archive/testbox-2026-12.jsonl"
# What its reminders were told in that chat is on this computer only (notebook/core/reminder-record.mjs).
mkdir "$M/.godspeed"; LEDGER="$M/.godspeed/reminder-record.json"
node -e '
  const row = (words, text) => { const r = text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.text.includes(words)); return { ex: r.id, at: Date.parse(r.at + "Z"), quote: r.text }; };
  const text = require("fs").readFileSync(0, "utf8"), one = (words) => ({ items: [row(words, text)], look: null });
  require("fs").writeFileSync(process.argv[1], JSON.stringify({ version: 2, began: "", ai: true, next: 1, blocks: [], reminders: { vet: one("is ill"), pier: one("fourth pier") } }))' "$LEDGER" < <(rows)
grep -q zebrafinch "$LEDGER" || bad "13 the fixture: no words of it at the reminders"
harvest > "$W/b2.out"
! grep -q zebrafinch "$LEDGER" && grep -q "fourth pier" "$LEDGER" && ok "13f the hourly run takes its words out of what only that computer has" || bad "13f" "$(cat "$LEDGER" "$W/b2.out")"
rm -rf "$M/.godspeed"
on a; harvest > "$W/a3.out"; on b; harvest > "$W/b3.out"
A="$(cat "$W/a/mc/prompts/archive/"*.jsonl)"; B="$(cat "$W/b/mc/prompts/archive/"*.jsonl)"
same "$A" "$B" && ok "13 both end with the same archive" || bad "13 they differ" "$(diff <(echo "$A") <(echo "$B")) $(cat "$W/b2.out" "$W/a3.out" "$W/b3.out")"
! echo "$A$B" | grep -q "zebrafinch\|<<<<\|>>>>" && ok "13b without the chat and without a conflict" || bad "13b it is there, or a conflict is" "$A"
same "$(echo "$A" | node -e 'console.log(require("fs").readFileSync(0,"utf8").trim().split("\n").map((l) => JSON.parse(l).text).join("|"))')" "the harbour plan|a boat for the harbour|and a fourth pier|the weather|and a fifth" \
  && ok "13c every other row of both is there once, in the order of its time" || bad "13c rows" "$A"
[ -z "$(git -C "$W/a/mc" status --porcelain)$(git -C "$W/b/mc" status --porcelain)" ] && same "$A" "$(git -C "$W/origin.git" show main:prompts/archive/testbox-2026-12.jsonl)" \
  && ok "13d and both folders are saved, and the repository holds the same" || bad "13d not level" "$(git -C "$W/a/mc" status --short) $(git -C "$W/b/mc" status --short) $(cat "$W/b3.out")"
[ -f "$W/b/mc/prompts/forgotten/$(ls "$W/a/mc/prompts/forgotten" | head -1)" ] && ok "13e the request travelled with it" || bad "13e no request on the second computer"
# The push is refused, because the other computer pushed a moment before: with a request, and with rows of the chat it names.
on a; say gone-2 2026-12-02T08:00:00.100Z "a second zebrafinch" "Two now."; harvest > /dev/null; on b; harvest > /dev/null
on a; forget '{"chats":["claude-code:gone-2"]}' > /dev/null; say keep-1 2026-12-02T09:00:00.100Z "sixth" "Six."; harvest --no-push > /dev/null
on b; say keep-2 2026-12-02T09:30:00.100Z "a bigger boat" "Ten metres."
printf '#!/bin/sh\n[ -f "%s" ] && exit 0\ntouch "%s"\ngit -C "%s" push -q origin main\nexit 1\n' "$W/hooked" "$W/hooked" "$W/a/mc" > "$M/.git/hooks/pre-push"; chmod +x "$M/.git/hooks/pre-push"
harvest > "$W/b4.out"
! git -C "$W/origin.git" show main:prompts/archive/testbox-2026-12.jsonl | grep -q "zebrafinch" && git -C "$W/origin.git" show main:prompts/archive/testbox-2026-12.jsonl | grep -q "bigger boat" && [ -f "$W/hooked" ] \
  && ok "14 a request that arrives between the run's own commit and its push is carried out before it is sent" || bad "14" "$(cat "$W/b4.out") $(git -C "$W/origin.git" show main:prompts/archive/testbox-2026-12.jsonl)"
! git -C "$W/a/mc" stash list | grep -q . && ! git -C "$W/b/mc" stash list | grep -q . && ok "14b and no stash is left behind" || bad "14b a stash is left"

# The everyday case: the chat is on the second computer, which has a name and a file of its own, and it goes on
# there while the first one takes it out of that same file.
world c; rm -rf "$M"; git clone -q "$W/origin.git" "$M"; export GODSPEED_MACHINE=laptop
say gone-3 2026-12-04T08:00:00.100Z "a third zebrafinch" "Three now."; say keep-3 2026-12-04T08:10:00.100Z "the lighthouse" "White."
harvest > /dev/null; export GODSPEED_MACHINE=testbox
on a; harvest > /dev/null; rows | grep -q "third zebrafinch" || bad "15 the fixture: it did not reach the first computer"
forget '{"chats":["claude-code:gone-3"]}' > /dev/null; harvest > "$W/a5.out"
on c; export GODSPEED_MACHINE=laptop; say gone-3 2026-12-04T09:00:00.100Z "the zebrafinch goes on" "It does."; say keep-3 2026-12-04T09:10:00.100Z "and its lamp" "Bright."
harvest --no-push > /dev/null; say keep-3 2026-12-04T09:20:00.100Z "and its stairs" "Two hundred."; harvest > "$W/c2.out"; export GODSPEED_MACHINE=testbox; on a; harvest > "$W/a6.out"; on c
same "$(cat "$W/a/mc/prompts/archive/"*.jsonl)" "$(rows)" && ! rows | grep -q zebrafinch && rows | grep -q "its lamp" && rows | grep -q "its stairs" && rows | grep -q "lighthouse" \
  && ok "15 a chat that goes on at another computer while it is forgotten at this one: both end equal and without it" || bad "15" "$(cat "$W/c2.out" "$W/a6.out") $(rows)"

# A harvester without the program beside it (an installation half updated) still harvests.
mkdir -p "$W/bin"; cp "$HERE/prompt-harvest.js" "$HERE/unattended-git.cjs" "$HERE/mc-prompt-archive" "$HERE/prompt-machine-openers.json" "$W/bin/"
on a; say keep-1 2026-12-03T09:00:00.100Z "seventh" "Seven."
( export HOME="$H" USERPROFILE="$H" GODSPEED_HOME="$H" GODSPEED_DIR="$M"; cd "$M" && node "$W/bin/prompt-harvest.js" --verbose ) > "$W/bare.out" 2>&1
git -C "$W/origin.git" show main:prompts/archive/testbox-2026-12.jsonl | grep -q seventh && ok "16 without forgotten-chats.cjs beside it, it still saves and sends" || bad "16" "$(cat "$W/bare.out")"

echo ""
echo "$PASS ok, $FAIL failed"
[ "$FAIL" -eq 0 ]
