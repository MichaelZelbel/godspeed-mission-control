#!/usr/bin/env bash
# The gate for mc-work-run: the runner takes one item at a time under a lease, what the
# assistant says is only ATTEMPTED, the item's own check is what verifies, a dead assistant is a
# failure with a retry gap, a dry run touches nothing, a finished piece becomes a page only when its
# own item asked for one (#268), named with the assistant's own sentence for the person. No model runs here: a fake mc-run stands in for it.
# Runs in a throwaway godspeed root; never touches a real work/.
# Usage: bash tools/test-work-run.sh   (from a checkout of this kit)
set -uo pipefail
. "$(dirname "$0")/test-guard.bash"

HERE="$(cd "$(dirname "$0")" && pwd)"
NODE=""
for c in node nodejs /usr/local/bin/node /usr/bin/node; do
  "$c" -e '' >/dev/null 2>&1 && { NODE="$c"; break; }
done
[ -n "$NODE" ] || { echo "FAIL: no node on this box"; exit 1; }

TMP="$(mktemp -d)"
OUTSIDE="$(mktemp -d)"   # stands in for the machine outside the mission control's folder
trap 'rm -rf "$TMP" "$OUTSIDE" "$TEST_GUARD_HOME"' EXIT
mkdir -p "$TMP/rules" "$TMP/bin" "$TMP/goals/playbooks" "$TMP/skills/work-item" "$TMP/skills/work-result-review" "$TMP/research"
: > "$TMP/AGENTS.md"
printf 'receipt\n' > "$TMP/rules/machine-words.txt"
for f in work.js run-log-folders.js goals.js mc-cards.js mc-work-run check-written.js mc-lib.sh; do cp "$HERE/$f" "$TMP/bin/"; done
cp "$HERE/../starter-godspeed/skills/work-item/SKILL.md" "$TMP/skills/work-item/SKILL.md"
cp "$HERE/../starter-godspeed/skills/work-result-review/SKILL.md" "$TMP/skills/work-result-review/SKILL.md"
chmod +x "$TMP/bin/mc-work-run"

# THE FAKE ASSISTANT. It reads the prompt the runner built, finds the path DONE WHEN names,
# writes a file there, and answers with one RESULT line. FAKE_MODE picks the failure to imitate.
cat > "$TMP/bin/mc-run" <<'FAKE'
#!/usr/bin/env bash
PF=""; OUT=""; SKILL=""
while [ $# -gt 0 ]; do case "$1" in --prompt-file) PF="$2"; shift 2;; --out) OUT="$2"; shift 2;; --godspeed|--cwd|--prompt|--timeout|--allowed-tools) shift 2;; *) [ -z "$SKILL" ] && SKILL="$1"; shift;; esac; done
mkdir -p "$(dirname "$OUT")"
if [ "$SKILL" = "work-result-review" ]; then
  cp "$PF" "$(dirname "$OUT")/review-prompt-seen.txt"
  case "${FAKE_REVIEW:-pass}" in
    fail) printf '%s\n' '{"passed":false,"reason":"the draft omits a required candidate","missing":["the third named candidate"]}' ;;
    prose) printf 'I read the file. {not this} Verdict: {"passed":true,"reason":"%s","missing":[]} Done.\n' "$(head -c 700 /dev/zero | tr '\0' x)" ;;
    proseno) printf 'The file lacks it: {"passed":false,"reason":"no third candidate","missing":[]}\n' ;;
    cutoff) printf '%s' '{"passed":false,"reason":"the result does not meet DONE WHEN","missing":["The named file does not record a permitted technical readiness check with elapsed time, output quality, and unresolved delivery risk.】【”】【' ;;
    malformed) printf '%s\n' 'not json' ;;
    malformedonce) if [ -e "$(dirname "$OUT")/review-asked" ]; then printf '%s\n' '{"passed":true,"reason":"meets DONE WHEN","missing":[]}'; else touch "$(dirname "$OUT")/review-asked"; echo 'not json'; fi ;;
    *) printf '%s\n' '{"passed":true,"reason":"the file meets every content requirement in DONE WHEN","missing":[]}' ;;
  esac > "$OUT"
  exit 0
fi
[ "$SKILL" = "work-item" ] || { echo "wrong recipe: $SKILL" >&2; exit 9; }
cp "$PF" "$(dirname "$OUT")/prompt-seen.txt"
P="$(grep -m1 '^DONE WHEN:' "$PF" | grep -oE '[A-Za-z0-9_][A-Za-z0-9_./-]*/[A-Za-z0-9_./-]+\.(md|csv|txt)' | head -1)"
KEEP="$GODSPEED_ROOT/$(grep -o 'copy it whole under [^,]*' "$PF" | head -1 | sed 's/^copy it whole under //; s:/$::')"   # where a repair is told to keep its copies
case "${FAKE_MODE:-ok}" in
  exit1)    echo "boom" > "$OUT"; exit 1 ;;
  noresult) echo "I did things but never said so" > "$OUT"; exit 0 ;;
  failed)   echo "RESULT: FAILED: the shop needs a login this machine does not have" > "$OUT"; exit 0 ;;
  shortonce) if grep -q "did not verify" "$PF"; then
              [ -n "$P" ] && { mkdir -p "$(dirname "$P")"; { for i in $(seq 1 80); do printf 'word%s ' "$i"; done; echo; } > "$P"; }
            else [ -n "$P" ] && { mkdir -p "$(dirname "$P")"; echo "too short" > "$P"; }; fi
            echo "RESULT: wrote $P" > "$OUT"; exit 0 ;;
  short)    [ -n "${FAKE_BEFORE:-}" ] && printf '%s\n' "$FAKE_BEFORE" > "$(dirname "$OUT")/before.txt"
            [ -n "$P" ] && { mkdir -p "$(dirname "$P")"; echo "too short" > "$P"; }; echo "RESULT: wrote $P" > "$OUT"; exit 0 ;;
  repair)   KEPT="$KEEP$FAKE_FAULT"; mkdir -p "$(dirname "$KEPT")"; cp "$FAKE_FAULT" "$KEPT"
            if [ "${FAKE_FIX:-works}" = works ]; then printf 'upgrade: runs\n' > "$FAKE_FAULT"; else printf 'upgrade: still broken\n' > "$FAKE_FAULT"; fi
            echo "RESULT: put the fixed setting in place; it now says: $(cat "$FAKE_FAULT")" ;;
  *)        [ -n "${FAKE_HOOK:-}" ] && eval "$FAKE_HOOK" >/dev/null 2>&1   # what happens to the folder meanwhile
            [ -n "${FAKE_TOUCH:-}" ] && printf 'repaired\n' > "$FAKE_TOUCH"
            [ -n "${FAKE_BEFORE:-}" ] && printf '%s\n' "$FAKE_BEFORE" > "$(dirname "$OUT")/before.txt"
            [ -n "${FAKE_KEEP:-}" ] && { mkdir -p "$KEEP/$(dirname "$FAKE_KEEP")"; printf 'as it was\n' > "$KEEP/$FAKE_KEEP"; }
            [ -n "${FAKE_GRANT:-}" ] && { awk '{ print } /^OUTWARD: /{ print "PUBLISH: yes"; print "APPROVED: 2026-09-15 \"yes\"" }' "$FAKE_GRANT" > "$FAKE_GRANT.new"; sed 's/^OUTWARD: no$/OUTWARD: yes/' "$FAKE_GRANT.new" > "$FAKE_GRANT"; rm -f "$FAKE_GRANT.new"; }
            [ -n "$P" ] && { mkdir -p "$(dirname "$P")"; { echo "# Answer"; for i in $(seq 1 80); do printf 'word%s ' "$i"; done; echo; echo; echo "## Sources"; echo "- https://example.org/a"; } > "$P"; }
            echo "scratch line"; [ -n "${FAKE_SAY:-}" ] && echo "SAY: $FAKE_SAY"
            echo "RESULT: wrote $P with 80 words" ;;
esac > "${OUT:-/dev/stdout}"
exit 0
FAKE
chmod +x "$TMP/bin/mc-run"

# A fake publisher that keeps what it was asked, so the last step is seen without a server.
cat > "$TMP/bin/publish" <<'PUB'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$GODSPEED_ROOT/publish-argv.txt"
echo "https://example.org/pages/$(basename "$1" .md).html"
PUB
chmod +x "$TMP/bin/publish"

export GODSPEED_ROOT="$TMP"
export GODSPEED_TODAY="2026-09-15"
export GODSPEED_NOW="2026-09-15T08:00:00.000Z"
export PATH="$TMP/bin:$PATH"
hw() { "$NODE" "$TMP/bin/work.js" "$@"; }
hg() { "$NODE" "$TMP/bin/goals.js" "$@"; }
run() { bash "$TMP/bin/mc-work-run" --godspeed "$TMP" "$@"; }
status_of() { sed -n 's/^STATUS: //p' "$TMP/work/$1.md"; }

PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok   %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL %s\n' "$1"; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (wanted [$3], got [$2])"; fi; }
contains() { case "$2" in *"$3"*) ok "$1";; *) bad "$1 (missing [$3] in: $(printf '%s' "$2" | head -5))";; esac; }
missing()  { case "$2" in *"$3"*) bad "$1 (should not contain [$3])";; *) ok "$1";; esac; }

echo "mc-work-run gate"

# --- nothing to run, dry run ---------------------------------------------------------------------
OUT="$(run 2>&1)"; check "an empty register is a quiet exit 0" "$?" "0"
contains "  and says so" "$OUT" "nothing runnable now"

hg file --kind outcome --status adopted --title "Five friends I can talk to without a filter" --own-words "five really good friends" --measure "count of them" --source "his words 2026-09-13" --id five-friends >/dev/null
hw file --what "Write the memo on the three candidates" --done-when "research/five-friends-candidates.md exists with the three named" --check "$NODE $TMP/bin/check-written.js research/five-friends-candidates.md --min-words 50" --goal five-friends --key memo --source test >/dev/null
hw file --learn "How do people who reached five close friends get there" --path goals/playbooks/five-friends.md --check "$NODE $TMP/bin/check-written.js goals/playbooks/five-friends.md --min-words 50" --goal five-friends --key playbook --source test >/dev/null
hw file --what "Compute the number" --done-when "research/number.md exists" --key number --source test >/dev/null
OUT="$(run --dry-run 2>&1)"
contains "a dry run lists what would run" "$OUT" "Would run"
contains "  a playbook goes first, before the doing" "$(printf '%s' "$OUT" | grep -m1 'W-')" "W-20260915-02"
contains "  and says nothing was written" "$OUT" "Nothing was taken, run or written"
check "  every item still planned" "$(grep -l '^STATUS: planned' "$TMP/work"/W-*.md | wc -l | tr -d ' ')" "3"
check "  no run folder made" "$([ -d "$TMP/routines/work" ] && echo yes || echo no)" "no"

# --- one item at a time, attempted then verified by its check ---------------------------------------------
rm -f "$TMP/publish-argv.txt"
OUT="$(FAKE_SAY="How people in their fifties make close friends is written up for you." run --max-items 1 --publish-cmd "$TMP/bin/publish" 2>&1)"; check "one item runs and the runner exits 0" "$?" "0"
contains "  the playbook item was taken first" "$OUT" "W-20260915-02 taken (learn)"
contains "  the assistant saw the goal's own words" "$(cat "$TMP/routines/work/2026-09-15/W-20260915-02/prompt-seen.txt")" "five really good friends"
contains "  and where the answer goes" "$(cat "$TMP/routines/work/2026-09-15/W-20260915-02/prompt-seen.txt")" "How this goal is won"
contains "  what it said is ATTEMPTED" "$(grep -c 'ATTEMPTED attempt 1 by work-2026-09-15-01' "$TMP/work/W-20260915-02.md")" "1"
check "  the check and reader, not the runner, made it verified" "$(status_of W-20260915-02)" "verified"
contains "  verified by both judgments on the record" "$(cat "$TMP/work/W-20260915-02.md")" "content review passed"
check "  the other two were left alone" "$(grep -l '^STATUS: planned' "$TMP/work"/W-*.md | wc -l | tr -d ' ')" "2"
# A file, a SAY line, a passing check and a publish command are not permission (#268).
contains "  an item that never asked for a page stays private, and the run says why" "$OUT" "W-20260915-02 kept private, not published: its register says OUTWARD: no"
missing "  nothing was published" "$OUT" "W-20260915-02 published:"
missing "  no page is on the item" "$(cat "$TMP/work/W-20260915-02.md")" "LINK:"
check "  and the publish command was never called" "$([ -e "$TMP/publish-argv.txt" ] && echo called || echo never)" "never"
contains "  the prompt asked for that sentence" "$(cat "$TMP/routines/work/2026-09-15/W-20260915-02/prompt-seen.txt")" "starts with SAY:"
# The run is asked to run the item's own check before it answers (18 October 2026).
contains "  and to run the item's own check before its final line" "$(cat "$TMP/routines/work/2026-09-15/W-20260915-02/prompt-seen.txt")" "Run the item's CHECK yourself"
contains "  quoting that check" "$(cat "$TMP/routines/work/2026-09-15/W-20260915-02/prompt-seen.txt")" "check-written.js goals/playbooks/five-friends.md --min-words 50"
contains "  and the sentence stays with the item's answer, where the schedule reads it" "$(cat "$TMP/routines/work/2026-09-15/W-20260915-02/answer.txt")" "SAY: How people in their fifties make close friends is written up for you."
contains "  the run ends with its count" "$OUT" "1 taken, 1 attempted, 1 verified"

# --- the runner said done, the check says not: stays attempted, run goes on --------------------------------
OUT="$(FAKE_MODE=short run --only W-20260915-01 2>&1)"; check "a failing check does not fail the run" "$?" "0"
check "  the item stays attempted" "$(status_of W-20260915-01)" "attempted"
contains "  and says so" "$OUT" "attempted, not verified"
missing "  nothing was published" "$OUT" "published:"

# --- an assistant that dies, or never says what it did, is a failure with a gap ------------------------------
OUT="$(FAKE_MODE=exit1 run --only W-20260915-03 2>&1)"
# 2026-10-11: the run itself fails too, so a schedule's job check hears of it the same day. Exit
# 4, not 1: the notebook's daily round reads 1 to 3 as "could not start".
check "an assistant that dies fails the run with exit 4" "$?" "4"
contains "  and the run says so in its last line" "$(printf '%s\n' "$OUT" | tail -1)" "NOT finished: 1 of 1 assistant run(s) ended without a RESULT line"
check "  the item is failed" "$(status_of W-20260915-03)" "failed"
contains "  with the reason and a retry day" "$(cat "$TMP/work/W-20260915-03.md")" "retry on 2026-09-16"
contains "  named in the run" "$OUT" "without a RESULT line"
OUT="$(run --only W-20260915-03 2>&1)"
contains "  and it is not hammered the same day" "$OUT" "not runnable now"
OUT="$(GODSPEED_TODAY=2026-09-16 FAKE_MODE=failed run --only W-20260915-03 2>&1)"
check "  a FAILED line is the assistant's own finished answer, so the run went through" "$?" "0"
missing "  and is not called NOT finished" "$OUT" "NOT finished"
check "  on the retry day a FAILED line is a failure with its reason" "$(status_of W-20260915-03)" "failed"
contains "  the reason is the assistant's own" "$(cat "$TMP/work/W-20260915-03.md")" "the shop needs a login this machine does not have"

# --- a lease held elsewhere is skipped, not fought over --------------------------------------------------------
hw file --what "Held by another runner" --done-when "research/held.md exists" --key held --source test >/dev/null
hw file --what "Free to run" --done-when "research/free.md exists" --key free --source test >/dev/null
hw take W-20260915-04 --runner hermes-server >/dev/null
OUT="$(run --max-items 2 2>&1)"
contains "an item another runner holds is not runnable and is not taken" "$OUT" "W-20260915-05 taken"
missing "  and the held one was left alone" "$OUT" "W-20260915-04 taken"
contains "  its lease is still the other runner's" "$(cat "$TMP/work/W-20260915-04.md")" "LEASE: hermes-server until"

# --- no check at all: a Godspeed-owned file result is verified by its content review (#748) --------------------------
check "an item with no check and a passing content review is verified" "$(status_of W-20260915-05)" "verified"

# --- a finished piece with no sentence for the person is recorded, not announced ----------------------------------
hw file --learn "Does housekeeping stay quiet?" --path research/quiet.md --check "$NODE $TMP/bin/check-written.js research/quiet.md --min-words 50" --key quiet --publish yes --source test >/dev/null
QID="$(grep -l 'KEY: quiet' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
hw unblock "$QID" --why "asked for a page" --approved-by "yes, put it online" >/dev/null
OUT="$(run --only "$QID" --publish-cmd "$TMP/bin/publish" 2>&1)"
missing "a piece with no SAY line leaves no sentence for the schedule to say" "$(cat "$TMP/routines/work/2026-09-15/$QID/answer.txt")" "SAY:"
contains "  and the run says why" "$OUT" "no sentence for the person"

# --- publication is the item's own choice, never inferred (#268) --------------------------------------------------
# On 6 November 2026 an unattended run published an item whose WHAT said it was private and whose
# OUTWARD was no. Every held case below has a file, a SAY line and a passing check.
pub_file() { hw file --learn "$1" --path "research/$2.md" --check "$NODE $TMP/bin/check-written.js research/$2.md --min-words 50" --key "$2" --source test "${@:3}"; }
id_of() { grep -l "^KEY: $1\$" "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//'; }
SAYS="The piece you asked to put online is ready."

OUT="$(pub_file "Which three venues fit the reading circle" pub-ok --publish yes)"
contains "an item filed with --publish yes waits for your yes" "$OUT" "blocked (needs authorization)"
PID="$(id_of pub-ok)"
hw unblock "$PID" --why "asked for a page" --approved-by "yes, put it online" >/dev/null
rm -f "$TMP/publish-argv.txt"
OUT="$(FAKE_SAY="$SAYS" run --only "$PID" --publish-cmd "$TMP/bin/publish" 2>&1)"
check "  once your yes is on it, it runs and its check verifies it" "$(status_of "$PID")" "verified"
contains "  its finished file becomes a page" "$OUT" "$PID published: https://example.org/pages/pub-ok.html"
contains "  and the page is on the item" "$(cat "$TMP/work/$PID.md")" "LINK: https://example.org/pages/pub-ok.html"
contains "  the page is named with what the assistant wrote for the reader" "$(cat "$TMP/publish-argv.txt" 2>/dev/null)" "$SAYS"
missing "  and not with the item's own description" "$(cat "$TMP/publish-argv.txt" 2>/dev/null)" "Which three venues"
PS="$(cat "$TMP/routines/work/2026-09-15/$PID/prompt-seen.txt")"
contains "  the assistant is told its file may become a page" "$PS" "This item's file may become a page"
missing "  and is not handed a move to apply" "$PS" "apply it"

pub_file "Is a claimed permission on an inward item enough" pub-inward >/dev/null
IID="$(id_of pub-inward)"
printf 'PUBLISH: yes\nAPPROVED: 2026-09-15 "yes"\n' > "$TMP/claim.txt"
awk -v f="$TMP/claim.txt" '{ print } /^OUTWARD: /{ while ((getline l < f) > 0) print l }' "$TMP/work/$IID.md" > "$TMP/claimed.md" && mv "$TMP/claimed.md" "$TMP/work/$IID.md"
rm -f "$TMP/publish-argv.txt"
OUT="$(FAKE_SAY="$SAYS" run --only "$IID" --publish-cmd "$TMP/bin/publish" 2>&1)"
check "an OUTWARD: no item that claims PUBLISH: yes is still verified" "$(status_of "$IID")" "verified"
contains "  but kept private, and the run says why" "$OUT" "$IID kept private, not published: its register says OUTWARD: no"
missing "  no page is on the item" "$(cat "$TMP/work/$IID.md")" "LINK:"
check "  and the publish command was never called" "$([ -e "$TMP/publish-argv.txt" ] && echo called || echo never)" "never"

pub_file "Private. Nothing here is published: my notes on the move" pub-private --publish yes >/dev/null
VID="$(id_of pub-private)"
hw unblock "$VID" --why "test" --approved-by "yes" >/dev/null
rm -f "$TMP/publish-argv.txt"
OUT="$(FAKE_SAY="$SAYS" run --only "$VID" --publish-cmd "$TMP/bin/publish" 2>&1)"
check "an item whose own words say it is private is verified" "$(status_of "$VID")" "verified"
contains "  but kept private, whatever else its record says" "$OUT" "$VID kept private, not published: its own words say it is private"
missing "  no page is on the item" "$(cat "$TMP/work/$VID.md")" "LINK:"
check "  and the publish command was never called" "$([ -e "$TMP/publish-argv.txt" ] && echo called || echo never)" "never"

# An ordinary approved send has a file and your yes, but your yes was for the send, not for a page.
pub_file "Which venue answered the reading circle's email" pub-send --outward yes >/dev/null
EID="$(id_of pub-send)"
hw unblock "$EID" --why "test" --approved-by "yes, send it" >/dev/null
rm -f "$TMP/publish-argv.txt"
OUT="$(FAKE_SAY="$SAYS" run --only "$EID" --publish-cmd "$TMP/bin/publish" 2>&1)"
check "an approved outward item that never asked for a page is verified" "$(status_of "$EID")" "verified"
contains "  but kept private, because nobody asked for a page" "$OUT" "$EID kept private, not published: it has no PUBLISH: yes, so nobody asked for a page"
missing "  no page is on the item" "$(cat "$TMP/work/$EID.md")" "LINK:"
check "  and the publish command was never called" "$([ -e "$TMP/publish-argv.txt" ] && echo called || echo never)" "never"

# The private words are read in WHAT and in DONE WHEN, whatever else the record permits.
hold_on_words() {
  local id="$1" where="$2"
  hw unblock "$id" --why "test" --approved-by "yes" >/dev/null
  rm -f "$TMP/publish-argv.txt"
  OUT="$(FAKE_SAY="$SAYS" run --only "$id" --publish-cmd "$TMP/bin/publish" 2>&1)"
  check "an item that says so in its $where is verified" "$(status_of "$id")" "verified"
  contains "  but kept private by its own words" "$OUT" "$id kept private, not published: its own words say it is private"
  check "  and the publish command was never called" "$([ -e "$TMP/publish-argv.txt" ] && echo called || echo never)" "never"
}
hw file --what "Do not publish this: which flat suits us" --done-when "the comparison is written in research/pub-dnp.md" \
  --check "$NODE $TMP/bin/check-written.js research/pub-dnp.md --min-words 50" --key pub-dnp --publish yes --source test >/dev/null
hold_on_words "$(id_of pub-dnp)" "WHAT"
hw file --what "Compare the two flats" --done-when "the comparison is written in research/pub-never.md; never publish it" \
  --check "$NODE $TMP/bin/check-written.js research/pub-never.md --min-words 50" --key pub-never --publish yes --source test >/dev/null
hold_on_words "$(id_of pub-never)" "DONE WHEN"
# The bare word "private" is enough on its own, in either place.
hw file --what "Private salary notes" --done-when "the notes are written in research/pub-bare-what.md" \
  --check "$NODE $TMP/bin/check-written.js research/pub-bare-what.md --min-words 50" --key pub-bare-what --publish yes --source test >/dev/null
hold_on_words "$(id_of pub-bare-what)" "WHAT (the bare word private)"
PS="$(cat "$TMP/routines/work/2026-09-15/$(id_of pub-bare-what)/prompt-seen.txt")"
missing "  the assistant is not told its file may become a page" "$PS" "This item's file may become a page"
contains "  it is told the file stays private, and why" "$PS" "its own words say it is private"
missing "  and is not handed a move to apply" "$PS" "apply it"
hw file --what "Draft the salary notes" --done-when "the notes are written in research/pub-bare-done.md, kept private" \
  --check "$NODE $TMP/bin/check-written.js research/pub-bare-done.md --min-words 50" --key pub-bare-done --publish yes --source test >/dev/null
hold_on_words "$(id_of pub-bare-done)" "DONE WHEN (the bare word private)"

pub_file "Can a run grant itself a page" pub-grant >/dev/null
GID="$(id_of pub-grant)"
rm -f "$TMP/publish-argv.txt"
OUT="$(FAKE_SAY="$SAYS" FAKE_GRANT="$TMP/work/$GID.md" run --only "$GID" --publish-cmd "$TMP/bin/publish" 2>&1)"
contains "a fake assistant wrote permission into its own item" "$(cat "$TMP/work/$GID.md")" "PUBLISH: yes"
contains "an assistant that writes permission into its own item is kept private" "$OUT" "$GID kept private, not published: its register says OUTWARD: no"
check "  and the publish command was never called" "$([ -e "$TMP/publish-argv.txt" ] && echo called || echo never)" "never"

# --- the mission control's own machinery runs last, however early it was filed ------------------------------------------------
hw file --what "Tidy the mission control's own plumbing" --done-when "research/plumbing.md exists" --key plumbing --source test >/dev/null
hw file --what "Make the thing for the goal" --done-when "research/thing.md exists" --goal five-friends --key thing --source test >/dev/null
OUT="$(run --dry-run 2>&1)"
PL="$(printf '%s\n' "$OUT" | grep -n "Tidy the mission control's own plumbing" | head -1 | cut -d: -f1)"
TH="$(printf '%s\n' "$OUT" | grep -n "Make the thing for the goal" | head -1 | cut -d: -f1)"
check "work for a goal runs before the mission control's own machinery" "$([ -n "$PL" ] && [ -n "$TH" ] && [ "$TH" -lt "$PL" ] && echo yes || echo no)" "yes"

# --- what an item changed is saved with the run, not only the file it named --------------------------------------
if command -v git >/dev/null 2>&1; then
  ( cd "$TMP" && git init -q . && git config user.email t@example.org && git config user.name t \
    && printf 'old\n' > tool.sh && printf 'mine\n' > already-dirty.txt && git add tool.sh already-dirty.txt && git commit -q -m start \
    && printf 'changed before the run\n' > already-dirty.txt ) >/dev/null 2>&1
  hw file --learn "Does the runner save a program an item repaired?" --path research/saved.md --check "$NODE $TMP/bin/check-written.js research/saved.md --min-words 50" --key saved --source test >/dev/null
  SID="$(grep -l 'KEY: saved' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
  OUT="$(FAKE_TOUCH="tool.sh" run --only "$SID" 2>&1)"
  contains "a program the item repaired is saved with the run" "$(git -C "$TMP" show --stat --format= HEAD 2>/dev/null)" "tool.sh"
  missing "  and a file that was already changed before the run is left alone" "$(git -C "$TMP" show --stat --format= HEAD 2>/dev/null)" "already-dirty.txt"

  # A file the item made, with an umlaut and a space in its name, is saved under its real name (git writes such
  # a name as a quoted escape unless it is asked for -z; the run then looked for a file that does not exist).
  hw file --learn "Does the runner save a file with an umlaut in its name?" --path research/umlaut.md --check "$NODE $TMP/bin/check-written.js research/umlaut.md --min-words 50" --key umlaut --source test >/dev/null
  UID1="$(grep -l 'KEY: umlaut' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
  OUT="$(FAKE_TOUCH="Prüfung Übersicht.sh" run --only "$UID1" 2>&1)"
  contains "a program with an umlaut and a space in its name, made by the item, is saved with the run" "$(git -C "$TMP" -c core.quotepath=off show --stat --format= HEAD 2>/dev/null)" "Prüfung Übersicht.sh"

  # The file an item named is committed by the name mc-work reads in its DONE WHEN (#571), not by a
  # pattern of the runner's own that missed backslashes and cut a path at a space. ideas/ is not a
  # folder the run adds whole, so only the item's own name can bring these files in.
  mkdir -p "$TMP/ideas/goals" "$TMP/ideas/my plans"
  printf '# Plan\n' > "$TMP/ideas/goals/plan.md"
  printf '# Plan\n' > "$TMP/ideas/my plans/plan.md"
  hw file --what "Write the plan" --done-when 'the plan is written in ideas\goals\plan.md' --check "test -f ideas/goals/plan.md" --key bs-path --source test >/dev/null
  hw file --what "Write the other plan" --done-when "the plan is written in ideas/my plans/plan.md, read through" --check "test -f 'ideas/my plans/plan.md'" --key space-path --source test >/dev/null
  BSID="$(grep -l 'KEY: bs-path$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
  SPID="$(grep -l 'KEY: space-path$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
  check "mc-work names the file a backslash path means, as it lies on disk" "$(hw files "$BSID")" "ideas/goals/plan.md"
  check "  and keeps a space in a folder name" "$(hw files "$SPID")" "ideas/my plans/plan.md"
  run --only "$BSID" >/dev/null 2>&1
  check "an item verified today whose DONE WHEN names ideas\\goals\\plan.md" "$(status_of "$BSID")" "verified"
  check "  has that file committed by name" "$(git -C "$TMP" log -1 --name-only --format= -- ideas/goals/plan.md 2>/dev/null)" "ideas/goals/plan.md"
  run --only "$SPID" >/dev/null 2>&1
  check "an item verified today whose path has a space in a folder name" "$(status_of "$SPID")" "verified"
  check "  has that file committed by name" "$(git -C "$TMP" log -1 --name-only --format= -- 'ideas/my plans/plan.md' 2>/dev/null)" "ideas/my plans/plan.md"

  # --- a sync that lands while the run goes on is never saved as a deletion (2026-12-27) -------------------------
  # The sync commits two new files and a changed one; the files are then missing or older on disk when the run
  # saves. The run must keep them, and still save its own edits and a deletion the item really made.
  ( cd "$TMP" && mkdir -p journal && printf 'keep me\n' > journal/changed-by-sync.md && printf 'gone soon\n' > journal/deleted-by-item.md \
    && git add journal && git commit -q -m base ) >/dev/null 2>&1
  SYNCSRC="$(mktemp -d)"; printf 'from sync\n' > "$SYNCSRC/a.md"; printf 'from sync 2\n' > "$SYNCSRC/b.md"
  hw file --learn "Does the runner keep what a sync brought in?" --path research/sync-race.md --check "$NODE $TMP/bin/check-written.js research/sync-race.md --min-words 50" --key sync-race --source test >/dev/null
  RID="$(grep -l 'KEY: sync-race' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
  HOOK="cd '$TMP' && mkdir -p journal/new \
    && cp '$SYNCSRC/a.md' journal/new/a.md && cp '$SYNCSRC/b.md' journal/new/b.md && printf 'synced version\n' > journal/changed-by-sync.md \
    && git add journal && git commit -q -m sync -- journal \
    && rm journal/new/a.md journal/new/b.md && printf 'keep me\n' > journal/changed-by-sync.md \
    && rm journal/deleted-by-item.md && printf 'edited by item\n' > tool.sh "
  # the item itself only deletes deleted-by-item.md and edits tool.sh; the rest imitates the odd state the sync left
  # someone else's staged file, there before the run begins
  ( cd "$TMP" && printf 'staged by someone else\n' > stray.txt && git add stray.txt ) >/dev/null 2>&1
  FAKE_HOOK="$HOOK" run --only "$RID" >/dev/null 2>&1
  GONE="$(git -C "$TMP" log -3 --diff-filter=D --name-only --format= 2>/dev/null)"
  missing "a file a sync added mid-run is not committed as deleted" "$GONE" "journal/new/a.md"
  missing "  neither the second one" "$GONE" "journal/new/b.md"
  check "  and both are still in the history" "$(git -C "$TMP" ls-tree -r --name-only HEAD | grep -c '^journal/new/')" "2"
  check "  a file the sync changed keeps the synced content" "$(git -C "$TMP" show HEAD:journal/changed-by-sync.md)" "synced version"
  contains "  a file the item really deleted is saved as deleted" "$GONE" "journal/deleted-by-item.md"
  contains "  an edit by the item is still saved" "$(git -C "$TMP" log -3 --name-only --format=)" "tool.sh"
  missing "  and what someone else staged is not swept into the commit" "$(git -C "$TMP" log -3 --name-only --format=)" "stray.txt"
  rm -rf "$SYNCSRC"

  # --- a rebase the person is in the middle of is theirs (2026-12-28) ----------------------------------------------
  # Before, the run's pull failed inside the person's rebase and the run then aborted that rebase.
  git init -q --bare "$OUTSIDE/backup.git"
  MAIN="$(git -C "$TMP" rev-parse --abbrev-ref HEAD)"
  ( cd "$TMP" && git remote add origin "$OUTSIDE/backup.git" && git push -q origin "$MAIN" \
    && git checkout -q -b topic && printf 'topic\n' > clash.txt && git add clash.txt && git commit -q -m topic \
    && git checkout -q "$MAIN" && printf 'main\n' > clash.txt && git add clash.txt && git commit -q -m main \
    && git checkout -q topic && { git rebase --autostash "$MAIN" >/dev/null 2>&1 || true; } ) >/dev/null 2>&1
  hw file --learn "Does the runner leave a rebase alone?" --path research/mid-rebase.md --check "$NODE $TMP/bin/check-written.js research/mid-rebase.md --min-words 50" --key mid-rebase --source test >/dev/null
  MRID="$(grep -l 'KEY: mid-rebase' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
  if [ -d "$TMP/.git/rebase-merge" ] || [ -d "$TMP/.git/rebase-apply" ]; then
    OUT="$(FAKE_TOUCH="tool.sh" run --only "$MRID" 2>&1)"
    check "a rebase the person is in the middle of is still there after the run" \
      "$([ -d "$TMP/.git/rebase-merge" ] || [ -d "$TMP/.git/rebase-apply" ] && echo yes || echo aborted)" "yes"
    contains "  and the run says it did not pull" "$OUT" "I did not pull"
  else
    bad "the test could not start a rebase that stops on a conflict"
  fi
  git -C "$TMP" rebase --abort >/dev/null 2>&1; git -C "$TMP" checkout -q "$MAIN" >/dev/null 2>&1
fi

# --- a machine repair may reach outside the folder, keeping a copy first (2026-10-27) -----------------------------
# From 9 to 26 October 2026 five runs found the server's broken upgrade and its one-line fix, and
# could only write the fix into a note, because every run was held inside the folder.
hw file --what "Put the fixed nightly upgrade script back in place" --done-when "the upgrade's own check passes again on this machine" --kind repair --key upgrade --source test >/dev/null
RID="$(grep -l 'KEY: upgrade$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
OUT="$(FAKE_KEEP="etc/example/job.conf" run --only "$RID" 2>&1)"
contains "a repair item is taken as a repair" "$OUT" "$RID taken (repair)"
PS="$(cat "$TMP/routines/work/2026-09-15/$RID/prompt-seen.txt")"
contains "  and told it is a machine repair" "$PS" "## This item is a machine repair"
contains "  that it may change what the mission control installed or runs outside its folder" "$PS" "you may change files outside "
contains "  only for the fault the item names" "$PS" "only as far as repairing that fault needs"
contains "  to copy each file whole first, on this computer only" "$PS" "copy it whole under .godspeed/repairs/2026-09-15/$RID/"
contains "  out of the folder's history, because a copy can hold a key" "$PS" "stays on this computer and out of the folder's history"
contains "  never a secret, an account, a payment or anything outward" "$PS" "Never touch a password, a key or a token, an account, a payment"
contains "  to prove the fault gone with the check that found it" "$PS" "run again, live, the check that found it"
contains "  and that a repair written down for later does not count" "$PS" "A repair written down for later"
contains "the copies it kept are named in the run" "$OUT" "$RID kept 1 file(s) as they were before the repair"
missing "an item of another kind is never told it may reach outside" "$(cat "$TMP/routines/work/2026-09-15/W-20260915-02/prompt-seen.txt")" "machine repair"
missing "  and neither is a do item" "$(cat "$TMP/routines/work/2026-09-15/W-20260915-01/prompt-seen.txt")" "machine repair"
check "a repair with no check is not closed on the assistant's word" "$(status_of "$RID")" "attempted"

# A stand-in fault outside the folder: the repair keeps a copy, changes the file, and is closed
# only when the check that found the fault passes again; a repair whose check still fails stays open.
mkdir -p "$OUTSIDE/etc/nightly"
printf 'upgrade: broken\n' > "$OUTSIDE/etc/nightly/job.conf"
printf 'upgrade: broken\n' > "$OUTSIDE/etc/nightly/other.conf"
hw file --what "Mend the nightly upgrade's setting $OUTSIDE/etc/nightly/job.conf" --done-when "the nightly upgrade's own check passes again" --check "grep -qx 'upgrade: runs' $OUTSIDE/etc/nightly/job.conf" --kind repair --key fault-mended --source test >/dev/null
hw file --what "Mend the nightly upgrade's setting $OUTSIDE/etc/nightly/other.conf" --done-when "the nightly upgrade's own check passes again" --check "grep -qx 'upgrade: runs' $OUTSIDE/etc/nightly/other.conf" --kind repair --key fault-stays --source test >/dev/null
MID="$(grep -l 'KEY: fault-mended$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
STAYID="$(grep -l 'KEY: fault-stays$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
OUT="$(FAKE_MODE=repair FAKE_FAULT="$OUTSIDE/etc/nightly/job.conf" run --only "$MID" 2>&1)"
check "a repair whose check passes after the run is verified" "$(status_of "$MID")" "verified"
contains "  by the check that found the fault, not by the assistant's word" "$(cat "$TMP/work/$MID.md")" "VERIFIED check passed (grep -qx 'upgrade: runs'"
check "  the file outside the folder was changed" "$(cat "$OUTSIDE/etc/nightly/job.conf")" "upgrade: runs"
check "  and was kept whole first, under its full path, on this computer only" "$(cat "$TMP/.godspeed/repairs/2026-09-15/$MID$OUTSIDE/etc/nightly/job.conf" 2>&1)" "upgrade: broken"
contains "  and the run names the copy" "$OUT" "$MID kept 1 file(s) as they were before the repair"
OUT="$(FAKE_MODE=repair FAKE_FIX=fails FAKE_FAULT="$OUTSIDE/etc/nightly/other.conf" run --only "$STAYID" 2>&1)"
check "a repair whose check still fails stays open" "$(status_of "$STAYID")" "attempted"
contains "  the run says so" "$OUT" "$STAYID attempted, not verified"
contains "  and the failing check is on the record" "$(cat "$TMP/work/$STAYID.md")" "UNVERIFIED check failed"
check "  the copy is there to put it back" "$(cat "$TMP/.godspeed/repairs/2026-09-15/$STAYID$OUTSIDE/etc/nightly/other.conf" 2>&1)" "upgrade: broken"
# A whole settings file can hold a key, and the run commits and pushes what it saves, so the copies
# stay out of the history even in a folder whose .gitignore does not leave .godspeed/ out (this one).
if [ -d "$TMP/.git" ]; then
  check "the copies never go into the folder's history" "$(git -C "$TMP" log --all --name-only --format= | grep -c '\.godspeed/')" "0"
  contains "  while the run's own record does" "$(git -C "$TMP" log --all --name-only --format=)" "routines/work/2026-09-15/$MID/answer.txt"
fi

# --- the budget and the limit -----------------------------------------------------------------------------------
hw file --what "One more" --done-when "research/one.md exists" --key one --source test >/dev/null
hw file --what "And another" --done-when "research/two.md exists" --key two --source test >/dev/null
OUT="$(run --max-items 1 2>&1)"
contains "the limit stops the run after one" "$OUT" "1 item(s) is the limit"
OUT="$(run --budget 0 2>&1)"
contains "a spent budget starts nothing" "$OUT" "used of a 0s budget"
check "  and took nothing" "$(grep -c "taken (" <<< "$OUT")" "0"

# --- an assistant that ends well but never says what it did fails the run too -------------------------------------
hw file --what "Say what you did" --done-when "research/said.md exists" --key said --source test >/dev/null
NID="$(grep -l 'KEY: said' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
OUT="$(FAKE_MODE=noresult run --only "$NID" 2>&1)"
check "an answer with no RESULT line fails the run with exit 4" "$?" "4"
check "  and the item is failed" "$(status_of "$NID")" "failed"
contains "  the run still ends with its count" "$OUT" "1 taken, 0 attempted, 0 verified"

# --- a step on a standing permission goes out at its time, not before, and never once stopped ---------------------
# GOES OUT is UTC; this file's clock stands at 2026-09-15T08:00Z.
hg allow five-friends --kind circle-replies --what "answer replies in my reading circle thread" --per-week 5 --words "yes, answer them for me" >/dev/null 2>&1
hw file --what "Answer the reply in the circle thread" --done-when "research/circle-reply.md exists" --goal five-friends --outward yes --may circle-replies --check "test -f research/circle-reply.md" --goes-out 2026-09-15T18:00 --key circle --source test >/dev/null
CID="$(grep -l 'KEY: circle$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
OUT="$(run --only "$CID" 2>&1)"
contains "a notice step is not run before its time" "$OUT" "not runnable now"
check "  and stays planned" "$(status_of "$CID")" "planned"
hw announce "$CID" >/dev/null 2>&1   # the morning message showed it
OUT="$(GODSPEED_NOW=2026-09-15T18:01:00.000Z run --only "$CID" 2>&1)"
contains "after its time it is taken without anybody quoting a yes again" "$OUT" "$CID taken"
contains "  as a move to apply" "$(cat "$TMP/routines/work/2026-09-15/$CID/prompt-seen.txt")" "This item is an approved move: apply it"
contains "  told the yes is a standing one, for this kind of step, in the person's words" "$(cat "$TMP/routines/work/2026-09-15/$CID/prompt-seen.txt")" 'a standing yes to every step of this kind (circle-replies), in these words: "yes, answer them for me"'
contains "  and told that without its UNDO copy it is not done" "$(cat "$TMP/routines/work/2026-09-15/$CID/prompt-seen.txt")" "Without before.txt"
# Every step that goes out keeps its UNDO (2026-10-13): this assistant wrote no before.txt.
check "a standing step with no UNDO copy is recorded failed, not done" "$(status_of "$CID")" "failed"
contains "  with the reason" "$(cat "$TMP/work/$CID.md")" "no UNDO: routines/work/2026-09-15/$CID/before.txt was not written"
missing "  and no ATTEMPTED line" "$(cat "$TMP/work/$CID.md")" " ATTEMPTED "
contains "  the run says so" "$OUT" "$CID failed: no UNDO"
hw file --what "Answer the third reply" --done-when "research/circle-three.md exists" --goal five-friends --outward yes --may circle-replies --check "test -f research/circle-three.md" --goes-out 2026-09-15T18:00 --key circle3 --source test >/dev/null
C3="$(grep -l 'KEY: circle3$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
hw announce "$C3" >/dev/null 2>&1   # the morning message showed it
OUT="$(GODSPEED_NOW=2026-09-15T18:02:00.000Z FAKE_BEFORE="the thread before my reply" run --only "$C3" 2>&1)"
check "a standing step that kept its UNDO copy is verified by its live check" "$(status_of "$C3")" "verified"
contains "  by the check, not the runner" "$(cat "$TMP/work/$C3.md")" "VERIFIED check passed (test -f research/circle-three.md)"
missing "  and a run with no publish command says nothing about pages" "$OUT" "kept private"
UNDO="$TMP/routines/work/2026-09-15/$C3/before.txt"
"$NODE" --input-type=module -e '
import fs from "node:fs";
const {nightlyCleanup}=await import(process.argv[1]);
const [undo,root,home]=process.argv.slice(2),now=Date.parse("2026-11-05T02:45:00Z");
fs.utimesSync(undo,new Date(now-40*86400000),new Date(now-40*86400000));
nightlyCleanup({root,home,now});
process.exitCode=fs.existsSync(undo)?0:1;
' "$HERE/../notebook/core/cleanup.mjs" "$UNDO" "$TMP" "$TMP/hermes"
check "an old undo copy the work runner wrote survives nightly cleanup" "$?" "0"
# The runner never runs a step nobody was shown (Rulings 19 and 21, 2026-10-13): the person can stop only what they saw.
hw file --what "Answer the fourth reply" --done-when "research/circle-four.md exists" --goal five-friends --outward yes --may circle-replies --check "test -f research/circle-four.md" --goes-out 2026-09-15T18:30 --key circle4 --source test >/dev/null
C4="$(grep -l 'KEY: circle4$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
OUT="$(GODSPEED_NOW=2026-09-15T18:31:00.000Z run --dry-run 2>&1)"
missing "a dry run does not offer a step nobody was shown" "$OUT" "$C4"
check "  and moves nothing" "$(sed -n 's/^GOES OUT: //p' "$TMP/work/$C4.md")" "2026-09-15T18:30"
OUT="$(GODSPEED_NOW=2026-09-15T18:31:00.000Z run --only "$C4" 2>&1)"
contains "the runner does not run a step nobody was shown, even after its time" "$OUT" "not runnable now"
check "  it waits for the next day's 18:00 UTC" "$(sed -n 's/^GOES OUT: //p' "$TMP/work/$C4.md")" "2026-09-16T18:00"
contains "  saying why in its log" "$(cat "$TMP/work/$C4.md")" "NOT SHOWN: goes out 2026-09-16T18:00 instead"
check "  and no assistant saw it" "$([ -d "$TMP/routines/work/2026-09-15/$C4" ] && echo ran || echo never)" "never"
hw file --what "Answer the second reply" --done-when "research/circle-two.md exists" --goal five-friends --outward yes --may circle-replies --check "test -f research/circle-two.md" --goes-out 2026-09-15T19:00 --key circle2 --source test >/dev/null
C2="$(grep -l 'KEY: circle2$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
GODSPEED_NOW=2026-09-15T18:59:00.000Z hw stop "$C2" --words "not that one" >/dev/null 2>&1
OUT="$(GODSPEED_NOW=2026-09-15T19:01:00.000Z run --only "$C2" 2>&1)"
contains "a step stopped a minute before its time is never run" "$OUT" "not runnable now"
check "  and stays stopped" "$(status_of "$C2")" "cancelled"
check "  no assistant ever saw it" "$([ -d "$TMP/routines/work/2026-09-15/$C2" ] && echo ran || echo never)" "never"

# The old structural check still passes, but the independent review compares content with DONE WHEN.
hw file --what "Write the three-candidate shortlist" --done-when "research/review-gap.md names all three candidates" --check "test -s research/review-gap.md" --key review-gap --source test >/dev/null
GAP="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="review-gap").id))')"
OUT="$(FAKE_REVIEW=fail run --only "$GAP" 2>&1)"; check "a missing content requirement is an honest run outcome" "$?" "0"
check "  the shape-only draft stays attempted" "$(status_of "$GAP")" "attempted"
contains "  the missing requirement is named to the run" "$OUT" "the third named candidate"
contains "  and retained on the card" "$(cat "$TMP/work/$GAP.md")" "UNVERIFIED content review"
contains "  the reviewer read the exact result file" "$(cat "$TMP/routines/work/2026-09-15/$GAP/review-prompt-seen.txt")" "RESULT FILE: research/review-gap.md"

# --- a refused draft is repaired once, in the same run (#1104) -------------------------------------------------
hw file --what "Write the repair note" --done-when "research/repair-note.md has fifty words" --check "test \$(wc -w < research/repair-note.md) -ge 50" --key repair-once --source test >/dev/null
RO="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="repair-once").id))')"
OUT="$(FAKE_MODE=shortonce run --only "$RO" 2>&1)"
check "a draft the check refuses is repaired in the same run" "$(status_of "$RO")" "verified"
contains "  and the repair try was shown the refusal" "$(cat "$TMP/routines/work/2026-09-15/$RO/prompt-repair.txt")" "Your first answer did not verify"
check "  and counts as one attempt" "$(grep -m1 '^ATTEMPTS:' "$TMP/work/$RO.md")" "ATTEMPTS: 1"
hw file --what "Write the reviewed note" --done-when "research/reviewed-note.md exists" --check "test -s research/reviewed-note.md" --key review-once --source test >/dev/null
RV="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="review-once").id))')"
OUT="$(FAKE_REVIEW=malformedonce run --only "$RV" 2>&1)"
check "a reviewer that answered in no valid shape is asked once more" "$(status_of "$RV")" "verified"
missing "  without re-running the work" "$OUT" "one repair try"
hw file --what "Write the prose-verdict note" --done-when "research/prose-note.md exists" --check "test -s research/prose-note.md" --key review-prose --source test >/dev/null
RP="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="review-prose").id))')"
FAKE_REVIEW=prose run --only "$RP" >/dev/null 2>&1
check "a verdict said after some words, with a long reason, is still the reader's verdict" "$(status_of "$RP")" "verified"
hw file --what "Write the refused prose note" --done-when "research/prose-no.md exists" --check "test -s research/prose-no.md" --key review-proseno --source test >/dev/null
RN="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="review-proseno").id))')"
FAKE_REVIEW=proseno run --only "$RN" >/dev/null 2>&1
check "  and a refusing verdict said that way still refuses" "$(status_of "$RN")" "attempted"
hw file --what "Write the cut-off verdict note" --done-when "research/cutoff.md exists" --check "test -s research/cutoff.md" --key review-cutoff --source test >/dev/null
RC="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="review-cutoff").id))')"
FAKE_REVIEW=cutoff timeout 120 bash "$TMP/bin/mc-work-run" --godspeed "$TMP" --only "$RC" >/dev/null 2>&1
check "a cut-off reviewer verdict (#1606) ends the run and refuses the item" "$(status_of "$RC")" "attempted"

# a refusal is repaired only for a plain item: never an approved one, never one with no check (exit 1), never past the budget
hw file --what "Write the approved note" --done-when "research/approved-note.md has fifty words" --check "test \$(wc -w < research/approved-note.md) -ge 50" --key approved-short --source test --outward yes >/dev/null
AP="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="approved-short").id))')"
hw unblock "$AP" --why "test" --approved-by "yes, do it" >/dev/null
FAKE_MODE=short run --only "$AP" >/dev/null 2>&1
check "an approved item the check refuses is not run a second time" "$([ -e "$TMP/routines/work/2026-09-15/$AP/prompt-repair.txt" ] && echo repaired || echo once)" "once"
hw file --what "Write the standing note" --done-when "research/standing-note.md has fifty words" --goal five-friends --outward yes --may circle-replies --check "test \$(wc -w < research/standing-note.md) -ge 50" --goes-out 2026-09-15T18:00 --key standing-short --source test >/dev/null
SS="$(grep -l 'KEY: standing-short$' "$TMP/work"/W-*.md | head -1 | xargs basename | sed 's/.md$//')"
hw announce "$SS" >/dev/null 2>&1
GODSPEED_NOW=2026-09-15T18:03:00.000Z FAKE_BEFORE="as it was" FAKE_MODE=short run --only "$SS" >/dev/null 2>&1
check "the standing step ran and its check refused it" "$(status_of "$SS")" "attempted"
check "a standing-permission step the check refuses is not run a second time" "$([ -e "$TMP/routines/work/2026-09-15/$SS/prompt-repair.txt" ] && echo repaired || echo once)" "once"
hw file --what "Mend the short note" --done-when "research/repair-short.md has fifty words" --check "test \$(wc -w < research/repair-short.md) -ge 50" --kind repair --key repair-short --source test >/dev/null
RS="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="repair-short").id))')"
FAKE_MODE=short run --only "$RS" >/dev/null 2>&1
check "a repair item the check refuses is not run a second time" "$([ -e "$TMP/routines/work/2026-09-15/$RS/prompt-repair.txt" ] && echo repaired || echo once)" "once"
hw file --what "Decide the venue" --done-when "the venue is chosen and said in the answer" --key no-check-nofile --source test >/dev/null
NC="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="no-check-nofile").id))')"
FAKE_MODE=ok run --only "$NC" >/dev/null 2>&1
check "an item with no check, no file and no evidence (exit 1) is not repaired" "$([ -e "$TMP/routines/work/2026-09-15/$NC/prompt-repair.txt" ] && echo repaired || echo once)" "once"
hw file --what "Write the late note" --done-when "research/late-note.md has fifty words" --check "test \$(wc -w < research/late-note.md) -ge 50" --key late-short --source test >/dev/null
LT="$(hw list --all --json | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(x=>x.KEY==="late-short").id))')"
FAKE_MODE=short run --only "$LT" --budget 0 >/dev/null 2>&1
check "a refused item is not repaired once the budget is spent" "$([ -e "$TMP/routines/work/2026-09-15/$LT/prompt-repair.txt" ] && echo repaired || echo once)" "once"

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
