#!/usr/bin/env bash
# test-due.sh - the gate for due.js: a reminder is a page in the notebook, done is a moment on its
# timeline, and every reader works out "open" from those moments. Case 1 is the incident this model
# was built against: a post approved and published in a working session, the memory recording it
# that day, and the deadline still saying open, so the morning brief kept handing the finished work
# back for five mornings.
#
# Runs inside a throwaway mission control. Needs node only.
# Usage: bash tools/test-due.sh
set -uo pipefail
. "$(dirname "$0")/test-guard.bash"
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP" "$TEST_GUARD_HOME"' EXIT
G="$TMP/godspeed"
mkdir -p "$G/due" "$G/world/events" "$G/rules"
: > "$G/AGENTS.md"
d() { GODSPEED_ROOT="$G" node "$HERE/due.js" --godspeed "$G" "$@"; }

# A REMINDER IS A PAGE IN THE NOTEBOOK NOW, AND ITS CLOSING A MOMENT (#90, 30 October 2026). Every
# case below says exactly what it always said; where one used to read due/<slug>.md or a file in
# world/events/, it reads the page under notebook/Deadlines/ or the timeline instead. Seeding by
# writing an old file is kept on purpose: ticket 02's converter takes it in on the next run, which
# is how a computer still on an older version is never lost, so these are its tests as well.
#
# The page of one reminder, found by its identity and not by its name, because a rename renames the
# file.
page() { grep -rl "^id: due-$2\$" "$1/notebook/Deadlines" 2>/dev/null | head -1; }
pg() { local f; f="$(page "$1" "$2")"; if [ -n "$f" ]; then cat "$f"; fi; }
# Every closing and drop this mission control holds.
moments() { cat "$1"/notebook/Timeline/*.md 2>/dev/null; }
# The windows of a page, written the way the STRIP lines they came from read, so every case below
# keeps the words it had.
strips() { pg "$1" "$2" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
 const v=x=>String(x).trim().replace(/^["\x27]|["\x27]$/g,"");
 const out=[];let w=null,inW=false;
 for(const l of s.split("\n")){
  if(/^windows:/.test(l)){inW=true;continue;}
  if(!inW)continue;
  if(/^[a-z_]+:/.test(l))break;
  const m=l.match(/^\s*-\s*start:\s*(.*)$/);
  if(m){if(w)out.push(w);w={start:v(m[1])};continue;}
  const k=l.match(/^\s+([a-z_]+):\s*(.*)$/);
  if(k&&w)w[k[1]]=v(k[2]);
 }
 if(w)out.push(w);
 process.stdout.write(out.map(w=>["STRIP:",w.start,w.deadline||"-"]
  .concat(w.target?["target",w.target]:[],w.moved?["moved",w.moved]:[]).join(" ")).join("\n"));
});'; }
# One line of a page's frontmatter, changed the way a person changes it in their editor.
setline() { local f; f="$(page "$1" "$2")"; node -e '
const fs=require("fs"),[file,key,value]=process.argv.slice(1);
const out=fs.readFileSync(file,"utf8").split("\n").map(l=>new RegExp("^"+key+":").test(l)?key+": "+value:l);
fs.writeFileSync(file,out.join("\n"));' "$f" "$3" "$4"; }
# Everything this mission control holds about reminders, gone: a reminder is a record, so clearing
# due/ no longer clears it.
wipe() { rm -rf "$1/notebook" "$1/archives" "$1/.godspeed/due-copy.json"; rm -f "$1"/due/*.md "$1"/world/events/*.md; }

PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  FAIL %s\n' "$1"; }
check()    { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (wanted [$3], got [$2])"; fi; }
contains() { case "$2" in *"$3"*) ok "$1";; *) bad "$1 (missing [$3] in: $(printf '%s' "$2" | head -3))";; esac; }
missing()  { case "$2" in *"$3"*) bad "$1 (should not contain [$3])";; *) ok "$1";; esac; }

echo "due.js gate"

# --- the incident --------------------------------------------------------------------------
for s in post-approve post-publish; do
cat > "$G/due/$s.md" <<PLAN
# Say yes to the post ($s)

TITLE: Say yes to the post ($s)
DONE-WHEN: You have said yes, or what to change
COST-IF-MISSED: The launch slips.
SELF-CHECK: none
REPEATS: no

## Windows

STRIP: 2026-09-23 2026-09-30 open

## Log

- 2026-09-16 created
PLAN
done
cat > "$G/world/events/2026-09-23-published-the-post.md" <<'FACT'
---
date: 2026-09-23
participants: [me]
source: my own words, 2026-09-23
---

I published the post.
FACT
BEFORE="$(GODSPEED_TODAY=2026-09-28 d today)"
contains "incident: with only the life fact, the brief still carries the approval" "$BEFORE" "post-approve"
cat > "$G/world/events/2026-09-23-post-approved-and-published.md" <<'FACT'
---
date: 2026-09-23
participants: [me]
closes: [due/post-approve, due/post-publish]
evidence: I said "please publish that" in the working session
---

Approved and published.
FACT
AFTER="$(GODSPEED_TODAY=2026-09-28 d today)"
missing "incident: once an event closes them, the brief carries neither" "$AFTER" "Say yes to the post"
missing "incident: nor does the full list" "$(GODSPEED_TODAY=2026-09-28 d)" "RUNNING OUT"
contains "incident: state names the event" "$(GODSPEED_TODAY=2026-09-28 d state)" "CLOSED   post-publish  (world/events/2026-09-23-post-approved-and-published.md)"

# --- an expiry deadline's state carries the key identity the expiry reader owns ------------------------
wipe "$G"
mkdir -p "$G/secrets"
printf 'other-key  2026-11-20  https://example.invalid/keys  # Another made-up key.\nai-key  2026-11-10  https://example.invalid/keys  # The key your AI thinks with.\n' > "$G/secrets/expires.txt"
EXPIRY_STATE="$(GODSPEED_TODAY=2026-10-23 d state --json)"
expiry_arg() { printf '%s' "$1" | node -e '
let text="";process.stdin.on("data",part=>text+=part).on("end",()=>{
 const row=JSON.parse(text).find(row=>row.slug===process.argv[1]);
 process.stdout.write(row ? String(row.selfCheckArg) : "");
});' "$2"; }
check "expiry state binds other-key to its own self check" "$(expiry_arg "$EXPIRY_STATE" key-other-key)" "other-key"
check "expiry state binds ai-key to its own self check" "$(expiry_arg "$EXPIRY_STATE" key-ai-key)" "ai-key"
rm -f "$G/secrets/expires.txt"
rmdir "$G/secrets" 2>/dev/null || :

# --- no evidence, no closing -----------------------------------------------------------------
wipe "$G"
d add chore --title "CHORE" --from 2026-01-01 --to 2026-01-10 --done-when x --cost y >/dev/null
printf -- '---\ndate: 2026-01-05\nparticipants: [me]\ncloses: [due/chore]\n---\n\nSurely done.\n' > "$G/world/events/2026-01-05-guess.md"
contains "an event without evidence closes nothing" "$(GODSPEED_TODAY=2026-01-06 d)" "CHORE"
contains "and check names it" "$(GODSPEED_TODAY=2026-01-06 d check)" "closes nothing"

# --- done and drop write events, and the file keeps only the window ------------------------------
GODSPEED_TODAY=2026-01-07 d done chore --evidence "the receipt is in my mail" >/dev/null
EV="$(moments "$G")"
contains "done writes a moment that names which window it closes" "$EV" "deadline_id: due-chore"
contains "  and the window" "$EV" "obligation_window: 2026-01-01"
contains "  as a closing and not a drop" "$EV" "obligation_kind: closes"
contains "and the evidence" "$EV" "evidence: you said so; the receipt is in my mail"
check "the page carries no state word" "$(strips "$G" chore)" "STRIP: 2026-01-01 2026-01-10"
contains "and the list shows it done" "$(GODSPEED_TODAY=2026-01-08 d)" "DONE      CHORE"
missing "and the brief does not carry it" "$(GODSPEED_TODAY=2026-01-08 d today)" "CHORE"
d add monthly --title "MONTHLY" --from 2026-01-01 --to 2026-01-28 --repeats monthly --done-when x --cost y >/dev/null
GODSPEED_TODAY=2026-02-10 d drop monthly >/dev/null
[ -n "$(page "$G" monthly)" ] && ok "drop refuses without --yes" || bad "drop refuses without --yes"
GODSPEED_TODAY=2026-02-10 d drop monthly --yes >/dev/null
[ -n "$(page "$G" monthly)" ] && ok "drop deletes nothing" || bad "drop deletes nothing"
contains "a dropped one is listed as called off" "$(GODSPEED_TODAY=2026-05-10 d)" "CALLED OFF     MONTHLY"
missing "and never comes back to the brief" "$(GODSPEED_TODAY=2026-05-10 d today)" "MONTHLY"

# --- the old form moves itself -------------------------------------------------------------------
wipe "$G"
cat > "$G/due/old.md" <<'PLAN'
# OLD

TITLE: OLD
DONE-WHEN: x
COST-IF-MISSED: y
SELF-CHECK: none
REPEATS: no

## Windows

STRIP: 2026-01-01 2026-01-10 done 2026-01-04

## Log

- 2026-01-01 created
- 2026-01-04 you said it was done
PLAN
contains "an old done word is honoured" "$(GODSPEED_TODAY=2026-01-05 d)" "DONE      OLD"
contains "and turned into a closing on its true date" "$(moments "$G")" "due/old.md log, 2026-01-04: you said it was done"
check "then the word goes" "$(strips "$G" old)" "STRIP: 2026-01-01 2026-01-10"
GODSPEED_TODAY=2026-01-06 d >/dev/null
check "moving twice makes one closing" "$(grep -rl 'deadline_id: due-old' "$G/notebook/Timeline" 2>/dev/null | wc -l | tr -d ' ')" "1"

# ==========================================================================================# THREE DATES: the day you can start, the day you would like it done (a target, soft) and the day
# it starts costing you (a deadline, hard). At least one of the last two.
# =================================================================================================
fresh() { wipe "$G"; }
said() { GODSPEED_TODAY="$1" d today; }
fresh

# --- still no date, not eligible -----------------------------------------------------------------
contains "neither a target nor a deadline is refused" "$(d add wish --title W --done-when x)" "No date, not eligible"
[ -n "$(page "$G" wish)" ] && bad "and leaves nothing behind" || ok "and leaves nothing behind"
contains "a start alone is no day either" "$(d add half --title H --from 2026-01-01 --done-when x --cost y)" "No date, not eligible"
contains "a target after the deadline is refused" "$(d add up --title U --from 2026-01-01 --target 2026-03-01 --to 2026-02-01 --done-when x --cost y)" "A target sits on or before the deadline"
contains "a deadline still says what it costs" "$(d add nc --title N --target 2026-02-01 --to 2026-03-01 --done-when x)" "what it costs you if it slips"

# --- a target only: quiet, one mention, one question, then about weekly ------------------------------
OUT="$(GODSPEED_TODAY=2026-04-20 d add present --title "PRESENT" --target 2026-05-10 --done-when "the present is bought")"
contains "a target alone is enough, and no cost is asked for" "$OUT" "Nothing is said about it before that day"
contains "the start is today and there is no deadline" "$(strips "$G" present)" "STRIP: 2026-04-20 - target 2026-05-10"
contains "the list says when" "$(GODSPEED_TODAY=2026-05-01 d)" "AIMING FOR     PRESENT: you would like it done by 2026-05-10, in 9 days."
missing "the brief says nothing before the day" "$(said 2026-04-21; said 2026-05-09)" "PRESENT"
contains "on the day it is said once" "$(said 2026-05-10)" "TARGET TODAY   PRESENT: today, 2026-05-10, is the day you would like it done."
OUT="$(said 2026-05-11)"
contains "the next morning it asks once" "$OUT" "PRESENT: you aimed for 2026-05-10. A new date, or as soon as you can?"
missing "the brief gets the question in plain words, no commands" "$OUT" "mc-due target"
contains "the full list shows the two answers under it" "$(GODSPEED_TODAY=2026-05-11 d)" "mc-due target present YYYY-MM-DD    as soon as you can:  mc-due target present asap"
contains "asking again that morning gives the same page" "$(said 2026-05-11)" "A new date, or as soon as you can?"
missing "no answer: quiet the next day" "$(said 2026-05-12)" "PRESENT"
missing "and six days after the question" "$(said 2026-05-17)" "PRESENT"
OUT="$(said 2026-05-18)"
contains "a week later, the gentle line" "$OUT" "WHEN YOU CAN   PRESENT: still open, as soon as you can. You aimed for 2026-05-10."
missing "which does not ask again" "$OUT" "A new date"
contains "it never becomes a deadline, a year on" "$(GODSPEED_TODAY=2027-05-10 d)" "WHEN YOU CAN   PRESENT"
contains "state names the day aimed for" "$(GODSPEED_TODAY=2026-05-18 d state --json)" '"targetDay":"2026-05-10"'
contains "as soon as you can is taken as the answer" "$(GODSPEED_TODAY=2026-05-19 d target present asap)" "Kept present open, as soon as you can"
contains "and written into the log" "$(pg "$G" present)" "you said as soon as you can, after aiming for 2026-05-10"
missing "and changes nothing else: still quiet" "$(said 2026-05-20)" "PRESENT"
contains "still weekly" "$(said 2026-05-25)" "PRESENT: still open"

# --- a day far behind you is said at once: usually the wrong year -----------------------------------
fresh
OUT="$(GODSPEED_TODAY=2026-09-30 d add taxes --title T --target 2024-12-20 --to 2025-01-31 --done-when x --cost y)"
contains "a deadline long past is still taken, and said out loud" "$OUT" "Careful: the last day, 2025-01-31, was 607 days ago."
contains "and the target too" "$OUT" "Careful: the day you would like it done, 2024-12-20, was 649 days ago."
contains "the same name twice says how to change the one there is" "$(GODSPEED_TODAY=2026-09-30 d add taxes --title T --to 2027-01-31 --done-when x --cost y)" "edit the STRIP line in due/taxes.md"
missing "a target a few days back is normal and not warned about" "$(GODSPEED_TODAY=2026-09-30 d add fence2 --title F --target 2026-09-21 --done-when x)" "Careful"

# --- a name with a history is not reused ------------------------------------------------------------
GODSPEED_TODAY=2026-09-30 d add oldtax --title T --to 2027-01-31 --done-when x --cost y >/dev/null
GODSPEED_TODAY=2026-09-30 d drop oldtax --yes >/dev/null
# The page itself taken away (in an editor, say): the closing it left behind is what refuses the
# name, because a new thing under it would be born called off.
rm -f "$(page "$G" oldtax)"
contains "a name a drop or a closing already names is refused" "$(GODSPEED_TODAY=2026-09-30 d add oldtax --title T --to 2027-01-31 --done-when x --cost y)" "was used before"

# --- a new date is the new target ------------------------------------------------------------------
fresh
GODSPEED_TODAY=2026-04-01 d add fence --title "FENCE" --target 2026-05-01 --done-when painted >/dev/null
said 2026-05-01 >/dev/null; said 2026-05-02 >/dev/null
contains "a new day before the start is refused" "$(GODSPEED_TODAY=2026-05-02 d target fence 2026-03-01)" "before the day you can start"
contains "a guessed flag gets the one right form back" "$(GODSPEED_TODAY=2026-05-02 d target fence --to 2026-06-15)" "mc-due target fence 2027-03-14"
contains "a new date becomes the target" "$(GODSPEED_TODAY=2026-05-02 d target fence 2026-06-15)" "you would like it done by 2026-06-15"
contains "kept beside the old one" "$(strips "$G" fence)" "STRIP: 2026-04-01 - target 2026-05-01 moved 2026-06-15"
missing "quiet again until then" "$(said 2026-05-09; said 2026-06-14)" "FENCE"
contains "one mention on the new day" "$(said 2026-06-15)" "FENCE: today, 2026-06-15"
contains "and the question again if it passes too" "$(said 2026-06-16)" "you aimed for 2026-06-15. A new date"
GODSPEED_TODAY=2026-06-20 d done fence >/dev/null
contains "done closes a target like anything else" "$(moments "$G")" "done (window 2026-04-01, aiming for 2026-06-15)"

# --- a pause is not a target (9 December 2026) -----------------------------------------------------
# The notebook's snooze ran `target` until then: a deadline was said through the pause, and a
# repeating one without a target got that target in every later window. A pause is two words on the
# window it pauses, and nothing else changes.
fresh
GODSPEED_TODAY=2026-12-01 d add rent --title "RENT" --to 2026-12-05 --done-when paid --cost "a fee" --repeats weekly >/dev/null
contains "a pause until a day that is already here is refused" "$(GODSPEED_TODAY=2026-12-02 d snooze rent 2026-12-02)" "not after today"
# A repeating one is paused within this window only, so a day past its last day is refused, saying
# when the next one opens (review of #1442).
OUT="$(GODSPEED_TODAY=2026-12-02 d snooze rent 2026-12-09)"; RC=$?
contains "a pause past a repeating window's last day is refused, naming the day the next opens" "$OUT" "its next window opens on 2026-12-08, so pause it until 2026-12-05 at most"
check "  and fails" "$RC" "1"
check "  and writes nothing" "$(pg "$G" rent | grep -c '^ *- snoozed$')" "0"
contains "a pause until a day" "$(GODSPEED_TODAY=2026-12-02 d snooze rent 2026-12-04)" "Paused rent until 2026-12-04"
missing "the brief says nothing about it during the pause" "$(said 2026-12-03)" "RENT"
missing "nor the full list" "$(GODSPEED_TODAY=2026-12-03 d)" "RENT"
contains "from that day on it is said as before" "$(said 2026-12-04)" "RENT: 2 days left"
GODSPEED_TODAY=2026-12-20 d >/dev/null
check "no window got a target" "$(strips "$G" rent)" "STRIP: 2026-12-01 2026-12-05
STRIP: 2026-12-08 2026-12-12
STRIP: 2026-12-15 2026-12-19
STRIP: 2026-12-22 2026-12-26"
check "and the pause is on the one window it paused" "$(pg "$G" rent | grep -c '^ *- snoozed$')" "1"
GODSPEED_TODAY=2026-12-01 d add backup --title "BACKUP" --to 2026-12-20 --done-when "backed up" --cost "lost" --self-check connection-ok --self-check-arg telegram >/dev/null
contains "the check says what it waits for" "$(GODSPEED_TODAY=2026-12-02 d check backup)" "not yet: BACKUP"
GODSPEED_TODAY=2026-12-02 d snooze backup 2026-12-06 >/dev/null
missing "and nothing about it during the pause" "$(GODSPEED_TODAY=2026-12-03 d check)" "BACKUP"
contains "until its day" "$(GODSPEED_TODAY=2026-12-06 d check backup)" "not yet: BACKUP"
# The self check still runs during a pause: what was done meanwhile closes the day it is seen, not
# only after the pause (review of #1442).
GODSPEED_TODAY=2026-12-06 d snooze backup 2026-12-12 >/dev/null
mkdir -p "$G/.godspeed"; printf '{"at":"x","day":"2026-12-08","connections":{"telegram":{"set_up":true,"ok":true}}}' > "$G/.godspeed/connection-check.json"
contains "a thing done during the pause closes itself during it" "$(GODSPEED_TODAY=2026-12-08 d check)" "closed itself: BACKUP"
rm -f "$G/.godspeed/connection-check.json"

# --- a target and a deadline: the deadline rules, plus the target day ------------------------------
fresh
d add tax  --title "TAX"  --from 2026-10-01 --target 2027-01-31 --to 2027-02-28 --done-when filed --cost "a fee" >/dev/null
d add twin --title "TWIN" --from 2026-10-01                     --to 2027-02-28 --done-when filed --cost "a fee" >/dev/null
step() { GODSPEED_TODAY="$2" d | grep -- "$1:" | cut -c1-15; }
for day in 2026-10-01 2026-12-15 2027-01-31 2027-02-20 2027-03-05; do
  check "on $day the step is the deadline's, target or not" "$(step TAX $day)" "$(step TWIN $day)"
done
contains "before the target it names both" "$(GODSPEED_TODAY=2026-12-15 d)" "You would like it done by 2027-01-31."
said 2027-01-28 >/dev/null
OUT="$(said 2027-01-31)"
contains "the target day is said though the step would wait" "$OUT" "TAX: today is the day you aimed for (2027-01-31). 29 days left, and the last one is 2027-02-28."
missing "while the same deadline without a target waits" "$OUT" "TWIN"
contains "after the target it says so and names the deadline" "$(GODSPEED_TODAY=2027-02-01 d)" "TAX: past the day you aimed for (2027-01-31). 28 days left, and the last one is 2027-02-28."
missing "and never asks for a new date" "$(GODSPEED_TODAY=2027-02-01 d; said 2027-02-10)" "A new date"

# --- a deadline only: exactly as before, and an old file is kept, never changed ----------------------
fresh
printf '# OLDFORM\n\nTITLE: OLDFORM\nDONE-WHEN: x\nCOST-IF-MISSED: y\nSELF-CHECK: none\nSELF-CHECK-ARG: \nREPEATS: no\nLINK: \nSOURCE: you\n\n## Windows\n\nSTRIP: 2026-01-01 2026-02-01\n\n## Log\n\n- 2026-01-01 created, window 2026-01-01 to 2026-02-01\n' > "$G/due/oldform.md"
BEFORE="$(cat "$G/due/oldform.md")"
for day in 2026-01-05 2026-01-20 2026-02-03; do GODSPEED_TODAY=$day d >/dev/null; GODSPEED_TODAY=$day d check >/dev/null; GODSPEED_TODAY=$day d state --json >/dev/null; done
# Once it is a page, and only once the check says the page says what the file said, the file is
# moved out of the owner's way - byte for byte as it was, and never deleted.
check "the old window file is byte for byte what it was, in the archive" "$(cat "$G"/archives/*-due-moved-to-the-notebook/due/oldform.md 2>/dev/null)" "$BEFORE"
[ -f "$G/due/oldform.md" ] && bad "and is out of the owner's way" || ok "and is out of the owner's way"
contains "and read the way it always was" "$(GODSPEED_TODAY=2026-01-20 d)" "ON THE WAY     OLDFORM: 13 days left, and the last one is 2026-02-01."
missing "with no target words" "$(GODSPEED_TODAY=2026-01-20 d; GODSPEED_TODAY=2026-01-20 d state --json)" "target"

# --- past its last day: twice more, three days apart, then quiet until you answer ---------------------
fresh
d add late --title "LATE" --from 2026-01-01 --to 2026-01-10 --done-when x --cost y >/dev/null
contains "the day after the last day it is said" "$(said 2026-01-11)" "LATE: the last day was yesterday, 2026-01-10."
missing "the next morning it is quiet" "$(said 2026-01-12)" "LATE"
contains "three days later it is said once more" "$(said 2026-01-14)" "LATE"
missing "and after that it waits for your word" "$(said 2026-01-20)" "LATE"
contains "while the full list still shows it open" "$(GODSPEED_TODAY=2026-01-20 d)" "LATE: the last day was 2026-01-10"
# How long ago is counted in days of the calendar: the 10th was ten days before the 20th and two
# before the 12th. Until 13 December 2026 it said one day too few ("the last day was 2026-11-28,
# 14 days ago" on 13 December), and a check of the morning brief refused the line for it.
contains "ten days after the last day it says ten days ago" "$(GODSPEED_TODAY=2026-01-20 d)" "LATE: the last day was 2026-01-10, 10 days ago."
contains "two days after, two days ago" "$(GODSPEED_TODAY=2026-01-12 d)" "LATE: the last day was 2026-01-10, 2 days ago."

# --- ranking in the morning's three places -------------------------------------------------------
fresh
for n in 1 2 3; do d add "dl$n" --title "DL$n" --from 2026-01-01 --to 2026-01-10 --done-when x --cost y >/dev/null; done
d add waits --title "WAITS" --from 2026-01-01 --target 2026-01-05 --done-when x >/dev/null
missing "three running-out deadlines come before a passed target" "$(said 2026-01-09)" "WAITS"
GODSPEED_TODAY=2026-01-09 d done dl3 >/dev/null
OUT="$(said 2026-01-10)"
contains "with a place free, it gets the place" "$OUT" "WAITS: you aimed for 2026-01-05"
check "and it comes last" "$(printf '%s\n' "$OUT" | grep -v '^ ' | tail -1 | grep -c WAITS)" "1"
fresh
for n in 1 2 3; do d add "gr$n" --title "GR$n" --from 2026-01-01 --to 2027-01-01 --done-when x --cost y >/dev/null; done
d add waits2 --title "WAITS2" --from 2025-12-01 --target 2025-12-20 --done-when x >/dev/null
missing "a passed target comes after even a quiet deadline's first mention" "$(said 2026-01-02)" "WAITS2"

# --- repeating: the target keeps its place in every window -----------------------------------------
fresh
d add sheet --title "SHEET" --from 2026-01-01 --target 2026-01-20 --to 2026-01-31 --repeats monthly --done-when x --cost y >/dev/null
GODSPEED_TODAY=2026-03-15 d >/dev/null
contains "February keeps the target's place" "$(strips "$G" sheet)" "STRIP: 2026-02-01 2026-02-28 target 2026-02-20"
contains "and March too" "$(strips "$G" sheet)" "STRIP: 2026-03-01 2026-03-31 target 2026-03-20"
GODSPEED_TODAY=2026-01-05 d add bins --title "BINS" --target 2026-01-09 --repeats weekly --done-when x >/dev/null
GODSPEED_TODAY=2026-01-10 d >/dev/null
contains "a repeating target grows its next window once the target passed" "$(strips "$G" bins)" "STRIP: 2026-01-12 - target 2026-01-16"
contains "the passed one stays as soon as you can until then" "$(GODSPEED_TODAY=2026-01-10 d)" "WHEN YOU CAN   BINS"

# --- a file I cannot read needs a look, and is never done (2026-10-09) -------------------------------
# A live run: the assistant wrote a deadline by hand with lines of its own (KIND:, TARGET-DATE:) and
# no STRIP line, and the list said DONE and the notebook said closed.
U="$TMP/unreadable"; mkdir -p "$U/due" "$U/rules"; : > "$U/AGENTS.md"
cat > "$U/due/present.md" <<'HAND'
ID: present
KIND: target (not costly deadline)
TITLE: Birthday present for Priya, bought and wrapped
TARGET-DATE: 2026-10-08
SELF-CHECK: none
FINISHED-WHEN: "Bought and wrapped"
HAND
printf 'TITLE: Garbled\nSTRIP: soon later\n' > "$U/due/garbled.md"
: > "$U/due/empty.md"
printf 'TITLE: Fine\nDONE-WHEN: x\nCOST-IF-MISSED: y\nSELF-CHECK: none\n\n## Windows\n\nSTRIP: 2026-10-01 2026-12-31\n' > "$U/due/fine.md"
printf 'TITLE: Spaces\nSTRIP: 2026-10-01 2026-12-31\n' > "$U/due/With Spaces.md"
BEFORE="$(cat "$U/due/present.md")"
u() { GODSPEED_TODAY=2026-10-09 GODSPEED_ROOT="$U" node "$HERE/due.js" --godspeed "$U" "$@"; }
out="$(u)"
missing "a hand-written file with no STRIP line is never DONE" "$out" "DONE"
contains "  it needs a look, by its file name" "$out" "NEEDS A LOOK   due/present.md (Birthday present for Priya, bought and wrapped): it has no STRIP line"
contains "  and the list says how to fix it" "$out" "mc-due add present --title"
contains "a STRIP line without dates needs a look too" "$out" "due/garbled.md (Garbled): its STRIP line does not hold dates I can read"
contains "an empty file needs a look" "$out" "due/empty.md: it is empty"
contains "a file whose name cannot be used is not hidden" "$out" "due/With Spaces.md: its file name is not one I can use"
contains "the readable one reads as before" "$out" "Fine: 84 days left"
out="$(u today)"
contains "the morning's list says it too" "$out" "NEEDS A LOOK   due/present.md"
out="$(u state)"
contains "its state is needs-a-look, not closed" "$out" "NEEDS-A-LOOK present"
missing "  and nothing reads as closed" "$out" "CLOSED"
json="$(u state --json)"
contains "the notebook's rows carry the state" "$json" '"state":"needs-a-look"'
contains "  and the reason" "$json" '"problem":"it has no STRIP line, so I cannot tell its dates"'
out="$(u check)"; rc=$?
contains "the check names each file" "$out" "due/present.md needs a look"
check "  and says only files need a look (3)" "$rc" "3"
out="$(u done present)"; rc=$?
contains "saying done on it changes nothing" "$out" "needs a look"
check "  and fails" "$rc" "1"
check "the hand-written file is never rewritten" "$(cat "$U/due/present.md")" "$BEFORE"
u drop present --yes >/dev/null
out="$(u)"
contains "called off, it is quiet" "$out" "CALLED OFF"
missing "  and no longer needs a look" "$out" "due/present.md (Birthday"
check "  and the file is still not rewritten" "$(cat "$U/due/present.md")" "$BEFORE"

# --- which mission control, without --godspeed (9 October 2026) ----------------------------------
# A live run: on a computer whose ~/.godspeed/device.env named one mission control, the chat of another
# (Hermes stands in its own folder; the notebook sets GODSPEED_ROOT, GODSPEED_DIR and GODSPEED_WORKSPACE
# to it) typed `mc-due list` and got the first one's deadlines, because device.env was read first.
# --- add-on deadlines --------------------------------------------------------------------------
# An add-on (a documents add-on reading letters) makes a deadline through the notebook, which runs
# `add --addon --addon-key`. It is a normal deadline the reminders read. The add-on's key makes it
# once, and a deadline the person changed or closed is never changed by the add-on again.
echo "add-on deadlines"
A="$TMP/addon"
mkdir -p "$A/due" "$A/world/events" "$A/rules"
: > "$A/AGENTS.md"
ad() { GODSPEED_TODAY=2026-10-23 GODSPEED_ROOT="$A" node "$HERE/due.js" --godspeed "$A" "$@"; }
mk() { ad add "$1" --title "$2" --to "$3" --done-when "Paid" --cost "A reminder fee" --link "http://127.0.0.1:8000/documents/7/details" --addon an-addon --addon-key "$4"; }
out="$(mk pay-the-invented-water-bill "Pay the invented water bill" 2026-11-20 "a1b2c3#1")"; rc=$?
check "an add-on deadline is made" "$rc" "0"
B=pay-the-invented-water-bill
contains "  it names the add-on" "$(pg "$A" $B)" "addon: an-addon"
contains "  and the add-on's key" "$(pg "$A" $B)" "addon_key: a1b2c3#1"
contains "  and what the add-on wrote" "$(pg "$A" $B)" "addon_state: "
contains "  and where it came from" "$(pg "$A" $B)" "source: an-addon, 2026-10-23"
contains "  and is an ordinary window to the last day" "$(strips "$A" $B)" "STRIP: 2026-10-23 2026-11-20"
contains "  which the reminders read like any other" "$(GODSPEED_TODAY=2026-11-18 ad today)" "Pay the invented water bill"
out="$(mk another-name "Pay it again" 2026-12-01 "a1b2c3#1")"; rc=$?
check "the same key again makes no second deadline" "$(ls "$A/notebook/Deadlines" | grep -c '\.md$')" "1"
check "  and is not an error" "$rc" "0"
contains "  it says which one it kept" "$out" "Kept pay-the-invented-water-bill"
check "  and the first one is as it was" "$(strips "$A" $B)" "STRIP: 2026-10-23 2026-11-20"
mk other-addons-key "Another add-on's deadline" 2026-11-30 "a1b2c3#2" >/dev/null
out="$(ad add third --title "Same key, other add-on" --to 2026-11-30 --done-when d --cost c --addon other-addon --addon-key "a1b2c3#1")"
check "another add-on's same key is another deadline" "$( [ -n "$(page "$A" third)" ] && echo made)" "made"
out="$(ad add bad-key --title "Bad" --to 2026-11-30 --done-when d --cost c --addon an-addon --addon-key "two words")"; rc=$?
check "a key with a space is refused" "$rc" "1"
check "  and nothing is made" "$( [ -n "$(page "$A" bad-key)" ] && echo made || echo none)" "none"
out="$(ad add bad-name --title "Bad" --to 2026-11-30 --done-when d --cost c --addon "An Addon" --addon-key k1)"; rc=$?
check "an add-on name that is not plain is refused" "$rc" "1"
out="$(ad addon-update pay-the-invented-water-bill --addon an-addon --to 2026-11-25)"; rc=$?
check "the add-on moves its untouched deadline" "$rc" "0"
check "  to the new last day" "$(strips "$A" $B)" "STRIP: 2026-10-23 2026-11-25"
contains "  and says so in its log" "$(pg "$A" $B)" "moved by an-addon"
out="$(ad addon-update pay-the-invented-water-bill --addon an-addon --title "Pay the invented water bill of 40 EUR")"; rc=$?
check "the add-on renames its untouched deadline" "$(pg "$A" $B | grep '^title:')" "title: Pay the invented water bill of 40 EUR"
out="$(ad addon-update pay-the-invented-water-bill --addon other-addon --to 2026-11-28)"; rc=$?
check "another add-on cannot change it" "$rc" "1"
check "  and it stays" "$(strips "$A" $B)" "STRIP: 2026-10-23 2026-11-25"
# Another reader writes the same page in its own shape (the morning brief's own SAID lines): that
# is not the person changing it.
printf -- '- 2026-10-24 SAID brief\n' >> "$(page "$A" $B)"
out="$(ad addon-update pay-the-invented-water-bill --addon an-addon --to 2026-11-26)"; rc=$?
check "another reader's own layout and log lines are no change by the person" "$rc" "0"
st() { ad state --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s).find(x=>x.slug===process.argv[1]);process.stdout.write(String(JSON.stringify(r&&r.addon)))})' "$1"; }
contains "state names the add-on, its key and that nobody touched it" "$(st pay-the-invented-water-bill)" '"name":"an-addon","key":"a1b2c3#1","touched":false'
# The person changes it: by hand, by a target, by closing or dropping it. From then on it is theirs.
# The last day of a page, moved by hand in an editor.
bump() { local f; f="$(page "$1" "$2")"; node -e '
const fs=require("fs"),file=process.argv[1];
fs.writeFileSync(file,fs.readFileSync(file,"utf8").replace("deadline: 2026-12-10","deadline: 2026-12-12"));' "$f"; }
touchcase() {
  local slug="$1" what="$2"; shift 2
  mk "$slug" "Invented deadline $slug" 2026-12-10 "k-$slug" >/dev/null
  local before; "$@" >/dev/null; before="$(pg "$A" "$slug")"
  out="$(ad addon-update "$slug" --addon an-addon --to 2026-12-20)"; rc=$?
  check "$what: the add-on's update is refused" "$rc" "4"
  contains "  in words" "$out" "Left as it is"
  check "  and the page is as the person left it" "$(pg "$A" "$slug")" "$before"
  contains "  state says it was touched" "$(st "$slug")" '"touched":true'
}
touchcase by-hand "the person changed the last day by hand" bump "$A" by-hand
touchcase new-title "the person renamed it by hand" setline "$A" new-title title "My own words"
touchcase target "the person set a day to aim for" ad target target 2026-12-01
touchcase closed "the person closed it" ad done closed --evidence "paid it"
touchcase dropped "the person dropped it" ad drop dropped --yes
out="$(ad addon-update no-such-thing --addon an-addon --to 2026-12-20)"; rc=$?
check "an update of a deadline that is not there fails" "$rc" "1"
mk closeme "Close me" 2026-12-10 "k-closeme" >/dev/null
out="$(ad addon-close closeme --addon other-addon)"; rc=$?
check "another add-on cannot close it" "$rc" "1"
out="$(ad addon-close closeme --addon an-addon)"; rc=$?
check "the add-on closes its untouched deadline" "$rc" "0"
contains "  and the state says it was called off" "$(ad state --json)" '"slug":"closeme"'
out="$(ad addon-close closeme --addon an-addon)"; rc=$?
check "a second close leaves it as it is" "$rc" "4"
out="$(ad addon-close by-hand --addon an-addon)"; rc=$?
check "a deadline the person changed is not closed" "$rc" "4"
out="$(ad addon-close no-such-thing --addon an-addon)"; rc=$?
check "a close of a deadline that is not there fails" "$rc" "1"

# `mc-due add` would have filed the reader's reminder there too. The order is now mc-goals' order.
echo "which mission control"
P() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
H="$TMP/home"; DEC="$TMP/decoy"; W="$TMP/reader"; OUT="$TMP/nowhere"
mkdir -p "$H/.godspeed" "$DEC/due" "$DEC/rules" "$W/due" "$W/rules" "$W/notes/deep" "$TMP/not-one" "$OUT"
: > "$W/AGENTS.md"
printf 'TITLE: DECOY deadline of another mission control\nDONE-WHEN: never\nCOST-IF-MISSED: none\nSELF-CHECK: none\n\n## Windows\n\nSTRIP: 2026-10-01 2026-12-01\n' > "$DEC/due/decoy-thing.md"
printf 'TITLE: Reader own deadline\nDONE-WHEN: done\nCOST-IF-MISSED: a fee\nSELF-CHECK: none\n\n## Windows\n\nSTRIP: 2026-10-01 2026-12-01\n' > "$W/due/reader-thing.md"
printf 'GODSPEED_DIR=%s\n' "$(P "$DEC")" > "$H/.godspeed/device.env"
# No --godspeed, no inherited GODSPEED_*: only what each case sets.
w() { (cd "$1" && shift && env -u GODSPEED_ROOT -u GODSPEED_DIR -u GODSPEED_WORKSPACE HOME="$H" USERPROFILE="$(P "$H")" GODSPEED_TODAY=2026-10-09 "$@"); }
WP="$(P "$W")"
out="$(w "$W" GODSPEED_ROOT="$WP" GODSPEED_DIR="$WP" GODSPEED_WORKSPACE="$WP" node "$HERE/due.js" list)"
contains "the chat of a mission control lists its own deadlines" "$out" "Reader own deadline"
missing "  not those of the one device.env names" "$out" "DECOY"
w "$W" GODSPEED_ROOT="$WP" GODSPEED_DIR="$WP" GODSPEED_WORKSPACE="$WP" node "$HERE/due.js" add priya --title "Present for Priya" --target 2026-10-20 --done-when "bought" >/dev/null
check "  and mc-due add files the new one there" "$( [ -n "$(page "$W" priya)" ] && echo here)" "here"
check "  and never in the other one" "$( [ -n "$(page "$DEC" priya)" ] && echo there || echo absent)" "absent"
out="$(w "$W/notes/deep" node "$HERE/due.js" list)"
contains "standing inside a mission control with no environment: that one, not device.env" "$out" "Reader own deadline"
out="$(w "$DEC" GODSPEED_ROOT="$WP" node "$HERE/due.js" list)"
contains "the mission control the assistant was started in comes before the folder it stands in" "$out" "Reader own deadline"
out="$(w "$W" GODSPEED_ROOT="$(P "$TMP/not-one")" node "$HERE/due.js" list)"
contains "a GODSPEED_ROOT that is no mission control is passed over" "$out" "Reader own deadline"
out="$(w "$OUT" GODSPEED_WORKSPACE="$WP" node "$HERE/due.js" list)"
contains "GODSPEED_WORKSPACE alone names the assistant's mission control too" "$out" "Reader own deadline"
out="$(w "$OUT" GODSPEED_DIR="$WP" node "$HERE/due.js" list)"
contains "outside any mission control, GODSPEED_DIR comes before device.env" "$out" "Reader own deadline"
out="$(w "$OUT" node "$HERE/due.js" list)"
contains "with nothing else to go on, a scheduled job still finds device.env's" "$out" "DECOY"
out="$(w "$W" GODSPEED_ROOT="$WP" node "$HERE/due.js" --godspeed "$(P "$DEC")" list)"
contains "--godspeed beats everything" "$out" "DECOY"
out="$(w "$W" node "$HERE/due.js" help)"; rc=$?
contains "mc-due help prints how to use it (the notebook's due recipe points there)" "$out" "mc-due --godspeed PATH"
check "  and is not an unknown command" "$rc" "0"
rm -f "$H/.godspeed/device.env"
out="$(w "$OUT" node "$HERE/due.js" list)"; rc=$?
contains "nowhere to look: it says so" "$out" "I could not find your mission control folder"
check "  and fails" "$rc" "1"
out="$(w "$W" sh "$HERE/mc-due" today)"
contains "the mc-due launcher, run inside a mission control, reads it" "$out" "Reader own deadline"

# --- two more ways to close itself: a key replaced, a connection working (#240) -----------------------
SC="$TMP/selfcheck"; mkdir -p "$SC/.godspeed" "$SC/rules" "$SC/due"; : > "$SC/AGENTS.md"
s() { GODSPEED_ROOT="$SC" node "$HERE/due.js" --godspeed "$SC" "$@"; }
SECRET="godspeed_0123456789abcdefSECRETVALUE"
keys() { printf '[{"id":"%s","name":"Backup key","hash":"%s","is_active":true}]' "$1" "$2" > "$SC/.godspeed/api-keys.json"; }
out="$(s add renew-key --title "Renew the backup key" --from 2026-10-01 --to 2026-10-20 --done-when "new key" --cost "backups stop" --self-check secret-changed 2>&1)"
contains "secret-changed needs the key's name" "$out" "needs --self-check-arg"
out="$(s add renew-key --title "Renew the backup key" --from 2026-10-01 --to 2026-10-20 --done-when "new key" --cost "backups stop" --self-check secret-changed --self-check-arg "Backup key" 2>&1)"
contains "secret-changed is accepted and says what closes it" "$out" "the key called Backup key is replaced"
out="$(GODSPEED_TODAY=2026-10-05 s check renew-key)"; contains "no such key in the store: not yet, with why" "$out" "has no key called Backup key"
keys k1 aaaa1111
out="$(GODSPEED_TODAY=2026-10-06 s check renew-key)"; contains "first look only remembers" "$out" "0 closed"
out="$(GODSPEED_TODAY=2026-10-07 s check renew-key)"; contains "unchanged key stays open" "$out" "has not been replaced yet"
contains "  and still open" "$(GODSPEED_TODAY=2026-10-07 s state)" "OPEN"
keys k2 bbbb2222
out="$(GODSPEED_TODAY=2026-10-08 s check renew-key)"; contains "a replaced key closes it" "$out" "closed itself: Renew the backup key"
contains "  and state says closed" "$(GODSPEED_TODAY=2026-10-08 s state)" "CLOSED   renew-key"
LEAK="$( { cat "$SC"/notebook/Deadlines/*.md "$SC"/notebook/Timeline/*.md 2>/dev/null; GODSPEED_TODAY=2026-10-08 s state; } | grep -c -e "$SECRET" -e aaaa1111 -e bbbb2222 )"
check "no key value or stored hash is in a page, a moment or the output" "$LEAK" "0"

out="$(s add reconnect --title "Reconnect Telegram" --from 2026-10-10 --to 2026-10-30 --done-when "works" --cost "no messages" --self-check connection-ok --self-check-arg Slack 2>&1)"
contains "connection-ok refuses a name the check does not list" "$out" "must name a connection"
# A hand-written or older reminder naming a connection the check does not list is skipped, said once
# with its file, and not counted as a problem, so the other reminders and whatever runs the check go on (#418).
SK="$TMP/selfcheck-skip"; mkdir -p "$SK/.godspeed" "$SK/rules" "$SK/due"; : > "$SK/AGENTS.md"
oldc() { printf 'TITLE: %s\nDONE-WHEN: works\nCOST-IF-MISSED: none\nSELF-CHECK: connection-ok\nSELF-CHECK-ARG: %s\nREPEATS: no\n\n## Windows\n\nSTRIP: 2026-10-10 2026-10-30\n' "$2" "$3" > "$SK/due/$1.md"; }
oldc reconnect-slack "Reconnect Slack" Slack
oldc reconnect-tg "Reconnect Telegram too" telegram
printf '{"at":"x","day":"2026-10-13","connections":{"telegram":{"set_up":true,"ok":true}}}' > "$SK/.godspeed/connection-check.json"
out="$(GODSPEED_TODAY=2026-10-13 GODSPEED_ROOT="$SK" node "$HERE/due.js" --godspeed "$SK" check)"; rc=$?
check "an unknown connection's self check does not fail the check" "$rc" "0"
check "  it is said once, naming the file" "$(printf '%s\n' "$out" | grep -c 'due/reconnect-slack.md: self check skipped: ')" "1"
contains "  and names the connection" "$out" '"Slack" is not one of'
contains "  and the other reminder still closes itself" "$out" "closed itself: Reconnect Telegram too"
# The list says what the check does for it: no promise that it closes itself, and the unknown name (#428).
oldc reconnect-frob "Reconnect the frobnicator" frobnicator
oldc reconnect-tg-later "Reconnect Telegram later" telegram
out="$(GODSPEED_TODAY=2026-10-13 GODSPEED_ROOT="$SK" node "$HERE/due.js" --godspeed "$SK")"
check "  the list does not promise an unknown connection closes itself" "$(printf '%s\n' "$out" | grep -c 'finds frobnicator working')" "0"
contains "  the list says it stays open until you close it" "$out" "stays open until you close it:  mc-due done reconnect-frob"
contains "  and names the connection the daily check does not know" "$out" '"frobnicator" is not a connection the daily connection check knows'
contains "  a known connection still closes itself in the list" "$out" "closes itself when the daily connection check finds Telegram working"
out="$(GODSPEED_TODAY=2026-10-13 GODSPEED_ROOT="$SK" node "$HERE/due.js" --godspeed "$SK" check reconnect-frob)"
contains "  and check says the same: it stays open until you close it" "$out" "It stays open until you close it"
check "  check promises no closing either" "$(printf '%s\n' "$out" | grep -c 'closed itself')" "0"
s add reconnect --title "Reconnect Telegram" --from 2026-10-10 --to 2026-10-30 --done-when "works" --cost "no messages" --self-check connection-ok --self-check-arg telegram >/dev/null
rec() { printf '{"at":"x","day":"%s","connections":{"telegram":%s}}' "$1" "$2" > "$SC/.godspeed/connection-check.json"; }
out="$(GODSPEED_TODAY=2026-10-12 s check reconnect)"; contains "no record yet: not yet, with why" "$out" "has not looked at Telegram yet"
rec 2026-10-12 '{"set_up":true,"ok":false,"kind":"sign-in","failing_since":"2026-10-12","told":true}'
out="$(GODSPEED_TODAY=2026-10-12 s check reconnect)"; contains "a failing record: not yet" "$out" "not working"
rec 2026-10-09 '{"set_up":true,"ok":true}'
out="$(GODSPEED_TODAY=2026-10-12 s check reconnect)"; contains "a working record from before the window: not yet" "$out" "before this window opened"
s add reconnect-opening --title "Reconnect on opening day" --from 2026-10-10 --to 2026-10-30 --done-when "works" --cost "no messages" --self-check connection-ok --self-check-arg telegram >/dev/null
rec 2026-10-10 '{"set_up":true,"ok":true}'
out="$(GODSPEED_TODAY=2026-10-12 s check reconnect-opening)"; contains "a working record from the day the window opens closes it" "$out" "closed itself: Reconnect on opening day"
rec 2026-10-13 '{"set_up":true,"ok":true}'
out="$(GODSPEED_TODAY=2026-10-13 s check reconnect)"; contains "a working record from inside the window closes it" "$out" "closed itself: Reconnect Telegram"
s add reconnect-mailbox --title "Reconnect the mailbox" --from 2026-10-10 --to 2026-10-30 --done-when "works" --cost "no mail" --self-check connection-ok --self-check-arg agentmail >/dev/null
s add reconnect-phone --title "Reconnect phone health" --from 2026-10-10 --to 2026-10-30 --done-when "works" --cost "no health data" --self-check connection-ok --self-check-arg "the phone's health data" >/dev/null
printf '{"day":"2026-10-13","connections":{"agentmail":{"set_up":true,"ok":true},"phone":{"set_up":true,"ok":true}}}' > "$SC/.godspeed/connection-check.json"
out="$(GODSPEED_TODAY=2026-10-13 s check reconnect-mailbox)"; contains "the own mailbox connection closes from its daily check" "$out" "closed itself: Reconnect the mailbox"
out="$(GODSPEED_TODAY=2026-10-13 s check reconnect-phone)"; contains "the phone health connection closes from its daily check" "$out" "closed itself: Reconnect phone health"
# The mission control's own mailbox, the phone's health data and the server's disk are connections of the daily check too: each, by its id and by
# its name, is accepted, waits for a working record dated inside the window, and closes on one.
recx() { printf '{"at":"x","day":"%s","connections":{"%s":%s}}' "$1" "$2" "$3" > "$SC/.godspeed/connection-check.json"; }
for pair in "agentmail|your mission control's own mailbox" "phone|the phone's health data" "disk|your server's disk"; do
  cid="${pair%%|*}"; clabel="${pair#*|}"
  for kind in id name; do
    if [ "$kind" = id ]; then how="$cid"; else how="$clabel"; fi
    slug="reconnect-$cid-$kind"
    rm -f "$SC/.godspeed/connection-check.json"
    s add "$slug" --title "Reconnect $cid ($how)" --from 2026-10-10 --to 2026-10-30 --done-when "works" --cost "nothing arrives" --self-check connection-ok --self-check-arg "$how" >/dev/null
    out="$(GODSPEED_TODAY=2026-10-12 s check "$slug")"; contains "$cid by '$how': no record yet is not yet, with why" "$out" "has not looked at $clabel yet"
    recx 2026-10-12 "$cid" '{"set_up":true,"ok":false,"kind":"other"}'
    out="$(GODSPEED_TODAY=2026-10-12 s check "$slug")"; contains "$cid by '$how': a failing record is not yet" "$out" "not working"
    recx 2026-10-13 "$cid" '{"set_up":true,"ok":true}'
    out="$(GODSPEED_TODAY=2026-10-13 s check "$slug")"; contains "$cid by '$how': a working record inside the window closes it" "$out" "closed itself: Reconnect $cid ($how)"
  done
done

# --- what your chats say about them (1 January 2027) ------------------------------------------------
# Nothing is called open unless the chats were read for it (notebook/core/reminder-record.mjs, whose own tests read
# made-up chats with a stand-in AI). Here is the program around it: an AI that is connected and does not answer.
CH="$TMP/chats"; mkdir -p "$CH/.godspeed" "$CH/prompts/archive"; printf 'test\n' > "$CH/AGENTS.md"
c() { GODSPEED_TODAY="$DAY" GODSPEED_NOW="${DAY}T08:00:00Z" GODSPEED_ROOT="$CH" node "$HERE/due.js" --godspeed "$CH" "$@" 2>&1; }
DAY=2026-10-12
c add fence --title "Paint the garden fence" --from 2026-10-01 --to 2026-10-13 --done-when "painted" --cost "it rots" >/dev/null
plain="$(c list)"
printf '{"id":"a1","at":"2026-10-11T19:00:00","machine":"desk","tool":"chat","project":"home","text":"Both coats are on the slats.","answer":"Lovely."}\n' > "$CH/prompts/archive/desk-2026-10.jsonl"
check "without an AI the list is what it always was" "$(c list)" "$plain"
printf '{"url":"http://127.0.0.1:9/v1/chat/completions","key":"made-up-key","model":"made-up-model"}' > "$CH/.godspeed/provider.json"
out="$(GODSPEED_RECORD_MS=60000 c check)"; rc=$?
check "an AI that does not answer never stops the check" "$rc" "0"
contains "  and the list says the chats were not read" "$(c list)" "I could not check your chats, so this may already be done."
contains "  and so does today" "$(c today)" "Paint the garden fence: the last day is 2026-10-13. I could not check your chats, so this may already be done."
check "  and nothing was closed, and the state has a question mark" "$(c state | grep -c '^OPEN? .*fence')" "1"
rm "$CH/.godspeed/provider.json"
# Putting back, and one round of a thing that repeats.
DAY=2026-10-12; c done fence --evidence "painted" >/dev/null
contains "reopen takes the last closing back" "$(c reopen fence)" "Put back fence"
check "  and it is open again" "$(c state | grep -c '^OPEN .*fence')" "1"
contains "  with nothing left to take back it says so" "$(c reopen fence)" "Nothing to put back: fence"
DAY=2026-08-03; c add cards --title "Hand in the crossword cards" --from 2026-08-01 --to 2026-08-28 --repeats monthly --done-when "handed in" --cost "no prize" >/dev/null
DAY=2026-10-02; c check >/dev/null
contains "done --window closes the round that starts on that day" "$(c done cards --window 2026-09-01 --evidence "the September cards")" "Hand in the crossword cards"
check "  and only that one: the others are still open" "$(c state | grep -c '^OPEN .*cards')" "1"
c done cards --window 2026-07-01 >/dev/null; check "a round it does not have is refused" "$?" "1"
contains "reopen --window takes that one back" "$(c reopen cards --window 2026-09-01)" "Put back cards (2026-09-01"

# --- the deadlines text the kit ships, kept in step with the one inside due.js ----------------------
# Until 30 October 2026 this text was a README the kit put in the old folder, and due.js brought an
# unchanged older copy of it in a person's own mission control up to date. It writes nothing there
# at all now (a reminder is a page in the notebook, and in folder mode a rewritten tracked file
# would be an uncommitted change nobody asked for), and the words themselves have moved into the
# notebook's due recipe. What is left to hold is that the text inside the program and the text the
# recipe ships are the one text.
KIT="$(cd "$HERE/.." && pwd)"
DEADLINES_TEXT="$KIT/notebook/recipes/due/reference/due-room.md"
EMBED="$(node -e '
const s = require("fs").readFileSync(process.argv[1], "utf8");
const m = s.match(/^const README = (".*");$/m); process.stdout.write(m ? JSON.parse(m[1]) : "");' "$HERE/due.js")"
check "the README inside due.js is the due recipe's deadlines text, byte for byte" \
  "$EMBED" "$(tr -d '\r' < "$DEADLINES_TEXT")"
# Both shipped copies of the recipe carry it, so a reader gets the same words whichever put it there.
check "and the reusable recipe ships the same text" \
  "$(tr -d '\r' < "$KIT/notebook/reusable-recipes/due/reference/due-room.md")" "$(tr -d '\r' < "$DEADLINES_TEXT")"
echo
echo "due.js: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
