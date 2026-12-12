#!/usr/bin/env bash
# PROVING SCENARIO OF THE DISK KEEPER (8 December 2026; first written for 2.0.0-beta.19): a disk filled
# with week-old leftovers is freed by Godspeed itself, the owner gets no deadline, and a disk that stays
# full after everything that can go went gets one plain notice a week instead.
#
# What it proves, on the Docker server install (the /server line of the stage, as the docker-server job
# runs it):
#   86%    week-old junk in the temporary folder and in a folder an add-on declared it can make again
#          (its disk-keeper.json, written to .godspeed/rebuildable/scenario-addon.json) brings the
#          disk to 86%, and a deadline as earlier versions opened it ("Make room on your server") stands open
#   clean  the cleanup routine, run by hand: the disk is back under 80%; the junk went; what is less than
#          a week old, in use by a running program, the system's own, outside the declared folder or
#          younger than the add-on's rule stayed; and of the 40-day-old files the request dump, session
#          transcript and routine output went while a note, both chats, a backup and the file of a
#          session sessions.json still lists stayed
#   calm   the daily connection check, run by hand: it says nothing, opens no deadline about the disk,
#          and the old deadline is closed
#   88%    three new files (scenario-big-1 to 3, nothing Godspeed may remove) bring it to 88%: the check
#          says one message that names the biggest of them and the one decision (a bigger disk), and
#          opens no deadline
#   again  a second run says nothing and opens nothing (at most once a week)
#
# THE DISK IS A SMALL FILE SYSTEM, NOT A STUB: the server is stopped, its data volume is copied onto an
# ext4 image about twice the size of what it holds, the image is mounted over the volume's folder on the
# host, and the server is started again. Every reading is the file system's own. The routines run with
# TMPDIR on that small disk (TMPDIR is how any program is given its temporary folder), because the
# container's own /tmp is not on it. Junk is written inside the server as its own user and dated 8 days
# back. The machine needs sudo, Docker and a loop device; without them this FAILs, it never skips.
#
# No AI is connected: nothing in this scenario talks to a model.
#
#   bash scenarios/disk-filling.sh candidate/2.0.0-beta.40
#   bash scenarios/disk-filling.sh --check <folder>
#
# What it keeps for its checking part:
#   df-86.txt / df-clean.txt / df-88.txt   what the file system said (used and size, in bytes)
#   due-before.json, due-<label>.json      the deadlines before, and after each run: calm, full, again
#   old-deadline.txt                        the slug of the deadline made the earlier versions' way
#   <label>-said / -log / -exit             what each run said, said to the log, and how it ended
#   planted.txt, after-clean.txt            "<label> present|gone" for each planted file, before and after
#   biggest.txt                             the folder of the biggest of the three new files
SCENARIO=disk-filling
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "$0")/scenario-lib.sh"
scenario_arguments "$@"

HOME_IN=/opt/data
WORKSPACE_IN=/opt/data/godspeed
KIT_IN=/opt/godspeed/kit
TMP_IN=$HOME_IN/scenario-tmp
ADDON_IN=$HOME_IN/scenario-addon
CHECK_ROUTINE='Daily connection check'
CHECK_ROUTINE_KEY=connection-check
CHECK_SCRIPT=godspeed-connection-check.py
CLEAN_PATTERN='clean'

dx() { sudo docker exec -u hermes -e HOME="$HOME_IN" -e TMPDIR="$TMP_IN" godspeed "$@"; }
# shellcheck disable=SC2329
container_is_healthy() { [ "$(sudo docker inspect -f '{{.State.Health.Status}}' godspeed 2>/dev/null)" = healthy ]; }

# Every planted file: <label>|<path>|<days old>|go or stay. The junk entries are filled up to 86% later.
PLANTED=(
  "temp-junk-1|$TMP_IN/pr1135.scenario/checkout/blob|8|go"
  "temp-junk-2|$TMP_IN/querino-gate.scenario/blob|8|go"
  "temp-junk-3|$TMP_IN/tmp.scenario|8|go"
  "addon-junk-1|$ADDON_IN/work/wt-1/blob|8|go"
  "addon-junk-2|$ADDON_IN/work/wt-2/blob|8|go"
  "temp-young|$TMP_IN/scenario-young/file|2|stay"
  "temp-busy|$TMP_IN/scenario-busy/sub/file|8|stay"
  "temp-system|$TMP_IN/systemd-private-scenario/file|8|stay"
  "addon-young|$ADDON_IN/work/wt-young/file|3|stay"
  "addon-outside|$ADDON_IN/keep/old.bin|8|stay"
  "request-dump|$HOME_IN/sessions/request_dump_scenario-old.json|40|go"
  "session-transcript|$HOME_IN/sessions/session_scenario-old.json|40|go"
  "routine-output|$HOME_IN/cron/output/scenario-job/2026-01-01_02-45-00.md|40|go"
  "routine-output-newest|$HOME_IN/cron/output/scenario-job/2026-01-02_02-45-00.md|40|stay"
  "note|$WORKSPACE_IN/notebook/Notes/scenario-old-note.md|40|stay"
  "archived-chat|$WORKSPACE_IN/notebook/Chats/Archive/scenario-old-chat.md|40|stay"
  "unarchived-chat|$WORKSPACE_IN/notebook/Chats/scenario-open-chat.md|40|stay"
  "backup|$HOME_IN/backups/scenario-old-backup.tar.gz|40|stay"
  "listed-session-file|$HOME_IN/sessions/session_scenario-listed.json|40|stay"
)
JUNK_LABELS=" temp-junk-1 temp-junk-2 temp-junk-3 addon-junk-1 addon-junk-2 "
LISTED_SESSION='
import json, os, sys
path = sys.argv[1]
try:
    data = json.load(open(path, encoding="utf-8"))
except Exception:
    data = {}
data["agent:main:scenario:listed"] = {"session_id": "scenario-listed", "session_key": "agent:main:scenario:listed"}
json.dump(data, open(path, "w", encoding="utf-8"), indent=2)
'
DECLARATION='{"format":1,"addon":"scenario-addon","rebuildable":[{"path":"'$ADDON_IN'/work/*","older_than_days":5,"what":"the scenario add-on'"'"'s work copies"}]}'

# A small file system over the data volume, as the header says.
small_disk_over_the_volume() {
  local volume baseline size image mnt owner
  volume=$(sudo docker inspect -f '{{range .Mounts}}{{if eq .Destination "/opt/data"}}{{.Source}}{{end}}{{end}}' godspeed)
  [ -n "$volume" ] && sudo test -d "$volume" || fail "the server's data volume ($HOME_IN) has no folder on this machine to put a small disk over"
  VOLUME=$volume
  baseline=$(sudo du -sxB1 "$volume" | cut -f1)
  size=$(( baseline * 2 ))
  [ "$size" -ge $(( baseline + 800 * 1048576 )) ] || size=$(( baseline + 800 * 1048576 ))
  size=$(( (size / 1048576 + 1) * 1048576 ))
  [ "$size" -le $((12 * 1073741824)) ] ||
    fail "the server's data already holds $((baseline / 1048576)) MB, so a small disk for it would need $((size / 1048576)) MB, more than this machine is asked for"
  image=${GODSPEED_SCENARIO_WORK:-${RUNNER_TEMP:-/tmp}}/disk-filling.img
  mnt=$(mktemp -d)
  say "A $((size / 1048576)) MB disk over $volume (the data holds $((baseline / 1048576)) MB)"
  sudo docker stop godspeed >/dev/null || fail "the server would not stop to get a small disk"
  owner=$(sudo stat -c '%u:%g' "$volume")
  rm -f "$image"
  truncate -s "$size" "$image" &&
    sudo mkfs.ext4 -q -F -m 0 "$image" &&
    sudo mount -o loop "$image" "$mnt" &&
    sudo cp -a "$volume/." "$mnt/" &&
    sudo chown "$owner" "$mnt" &&
    sudo umount "$mnt" &&
    sudo mount -o loop "$image" "$volume" ||
    fail "a small file system could not be made and mounted over the server's data (sudo, mkfs.ext4 and a loop device are needed)"
  rmdir "$mnt"
  sudo docker start godspeed >/dev/null || fail "the server would not start again on its small disk"
  wait_for 300 "the server to be healthy on its small disk" container_is_healthy ||
    fail "the server is not healthy on its small disk"
}

disk_bytes() { # <used|size>
  df -B1 --output="$1" "$VOLUME" | tail -n 1 | tr -d ' '
}
keep_reading() { # <label>
  sync
  printf 'used=%s size=%s\n' "$(disk_bytes used)" "$(disk_bytes size)" >"$EVIDENCE/df-$1.txt"
  say "The disk reads: $(cat "$EVIDENCE/df-$1.txt") ($1)"
}
# Bytes still to add for the disk to read <percent>%.
bytes_to() { # <percent>
  local add
  add=$(( $(disk_bytes size) * $1 / 100 - $(disk_bytes used) ))
  [ "$add" -ge 30000000 ] || fail "the data on the small disk leaves no room to make it read $1%"
  printf '%s\n' "$add"
}

plant_everything() {
  local entry label path days kind add each python
  dx mkdir -p "$TMP_IN" "$WORKSPACE_IN/.godspeed/rebuildable" || fail "the temporary folder and the add-on's declaration folder could not be made in the server"
  printf '%s\n' "$DECLARATION" | dx sh -c "cat > '$WORKSPACE_IN/.godspeed/rebuildable/scenario-addon.json'" ||
    fail "the scenario add-on's declaration could not be written"
  add=$(bytes_to 86)
  each=$(( add / 5 ))
  for entry in "${PLANTED[@]}"; do
    IFS='|' read -r label path days kind <<<"$entry"
    if [[ $JUNK_LABELS == *" $label "* ]]; then
      dx sh -c "mkdir -p \"\$(dirname '$path')\" && { fallocate -l $each '$path' 2>/dev/null || head -c $each /dev/zero >'$path'; }" ||
        fail "the junk $label could not be written in the server ($path)"
    else
      dx sh -c "mkdir -p \"\$(dirname '$path')\" && printf 'scenario: a planted file\n' >'$path'" ||
        fail "the file $label could not be made in the server ($path)"
    fi
  done
  python=$(dx cat "$HOME_IN/scripts/godspeed-routines.json" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).hermes_python||""))}catch{}})')
  dx "$python" -c "$LISTED_SESSION" "$HOME_IN/sessions/sessions.json" ||
    fail "the session the server's sessions.json is to list could not be written"
  # The dates last, deepest first, so writing a file does not make its folder new again.
  for entry in "${PLANTED[@]}"; do
    IFS='|' read -r label path days kind <<<"$entry"
    dx sh -c "p='$path'; while [ \"\$p\" != '$HOME_IN' ] && [ \"\$p\" != '$WORKSPACE_IN' ] && [ \"\$p\" != '$TMP_IN' ] && [ \"\$p\" != '$ADDON_IN' ] && [ \"\$p\" != '/' ]; do touch -h -d '$days days ago' \"\$p\"; p=\$(dirname \"\$p\"); done" ||
      fail "the file $label could not be dated $days days back"
  done
  # A running program works in one of them, the way a build works in its checkout.
  sudo docker exec -d -u hermes -w "$TMP_IN/scenario-busy/sub" godspeed sleep 3600 ||
    fail "no program could be started in the server to work in a temporary folder"
  sleep 2
  record_files planted.txt
  grep -q ' gone$' "$EVIDENCE/planted.txt" && fail "a planted file was gone before the cleanup routine ran: $(grep ' gone$' "$EVIDENCE/planted.txt" | head -n 1)"
}
record_files() { # <file in the evidence>
  local entry label path days kind
  : >"$EVIDENCE/$1"
  for entry in "${PLANTED[@]}"; do
    IFS='|' read -r label path days kind <<<"$entry"
    if dx test -e "$path"; then printf '%s present\n' "$label" >>"$EVIDENCE/$1"; else printf '%s gone\n' "$label" >>"$EVIDENCE/$1"; fi
  done
}

# A deadline about the disk, made the way 2.0.0-beta.39 and earlier made it.
old_deadline() {
  local day slug
  day=$(dx date -u +%F)
  slug=connection-disk-$day
  dx env GODSPEED_WORKSPACE="$WORKSPACE_IN" node "$KIT_IN/tools/due.js" add "$slug" --title 'Make room on your server' \
    --target "$day" --to "$(dx date -u -d '+3 days' +%F)" --done-when 'The daily check finds the disk below 80% full; it closes this itself.' \
    --cost 'Until then your notebook, your backups and your assistant will stop.' --self-check file-newer \
    --self-check-arg .godspeed/connection-check/disk.worked --addon connection-check --addon-key "disk:$day" --godspeed "$WORKSPACE_IN" >&2 ||
    fail "a deadline about the disk could not be made the way earlier versions made it"
  printf '%s\n' "$slug" >"$EVIDENCE/old-deadline.txt"
}

# The three new files nothing may remove, filling the disk to 88%.
fill_with_new() {
  local add n weight
  add=$(bytes_to 88)
  for n in 1 2 3; do
    case $n in 1) weight=50 ;; 2) weight=30 ;; *) weight=20 ;; esac
    sudo mkdir -p "$VOLUME/scenario-big-$n"
    sudo fallocate -l $(( add * weight / 100 )) "$VOLUME/scenario-big-$n/blob" || fail "the disk could not be filled to 88%"
  done
  printf 'scenario-big-1\n' >"$EVIDENCE/biggest.txt"
  keep_reading 88
}

# A routine's script of the server, run by hand the way the routine runs it, with the assistant's Python.
run_in_the_server() { # <script> <name for the evidence>
  local python code
  python=$(dx cat "$HOME_IN/scripts/godspeed-routines.json" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).hermes_python||""))}catch{}})')
  [ -n "$python" ] || fail "the server's routines name no Python of the assistant's own, so no routine could be run by hand"
  dx test -f "$HOME_IN/scripts/$1" || fail "the server has no routine script $1 in $HOME_IN/scripts"
  say "Running $1 ($2)"
  dx sh -c "cd '$HOME_IN/scripts' && '$python' '$HOME_IN/scripts/$1'" >"$EVIDENCE/$2-said" 2>"$EVIDENCE/$2-log"
  code=$?
  printf '%s\n' "$code" >"$EVIDENCE/$2-exit"
  sed 's/^/  | /' "$EVIDENCE/$2-log" >&2
}
deadlines_now() { # <label>
  dx env GODSPEED_WORKSPACE="$WORKSPACE_IN" node "$KIT_IN/notebook/bin/personal-command.mjs" due state --json >"$EVIDENCE/due-$1.json" ||
    fail "the server's deadlines could not be read ($1)"
}

# The installed records are copied out once, so the shared reader can use the same job envelope on
# this Docker install as it uses on a local one. Older installs that did not remember a notebook
# routine still take the reader's name-and-product-script fallback.
installed_routines() {
  INSTALLED_JOBS=$EVIDENCE/installed-jobs.json
  INSTALLED_ROUTINES=$EVIDENCE/notebook-routines.json
  dx cat "$HOME_IN/cron/jobs.json" >"$INSTALLED_JOBS" || return 1
  if dx test -f "$WORKSPACE_IN/.godspeed/notebook-routines.json"; then
    dx cat "$WORKSPACE_IN/.godspeed/notebook-routines.json" >"$INSTALLED_ROUTINES" || return 1
  else
    printf '{"jobs":[]}\n' >"$INSTALLED_ROUTINES"
  fi
}

routine_script() { # <notebook key|-> <routine name or pattern> <product script|->
  installed_routine_script "$INSTALLED_JOBS" "$INSTALLED_ROUTINES" "$1" "$2" "$3"
}

# The cleanup job has no product script contract yet; its visible fixture-limit is specifically
# that its name is the available identity. It still uses the one jobs decoder above.
cleanup_script() {
  routine_script - "$CLEAN_PATTERN" -
}

act() {
  fresh_evidence
  need_node
  command -v sudo >/dev/null 2>&1 || fail "this machine has no sudo, which the server line, the small disk and Docker need"
  say "The server line, from the stage's own address: $STAGE_REF"
  curl -fsSL "$RAW/$STAGE_REF/docker/server/install.sh" |
    sudo env GODSPEED_STAGE_REF="$STAGE_REF" GODSPEED_STAGE_RAW="$RAW" GODSPEED_HOST=localhost GODSPEED_PUBLISH_ADDRESS="$(server_publish_address)" bash >&2 ||
    fail "the server line for $STAGE_REF failed before this scenario could do anything (its words are in the step log)"
  wait_for 300 "the server to be healthy" container_is_healthy || fail "the server is not healthy after its install"
  dx test -f "$KIT_IN/notebook/bin/personal-command.mjs" || fail "the server image carries no notebook ($KIT_IN/notebook/bin/personal-command.mjs), so it has no connection check"
  installed_routines || fail "the server's installed routine records could not be read"
  local check_script clean_script
  check_script=$(routine_script "$CHECK_ROUTINE_KEY" "$CHECK_ROUTINE" "$CHECK_SCRIPT")
  [ -n "$check_script" ] || fail "the server has no installed routine named \"$CHECK_ROUTINE\" with a script"
  dx test -f "$HOME_IN/scripts/$check_script" || fail "the installed $CHECK_ROUTINE script is not in $HOME_IN/scripts ($check_script)"
  clean_script=$(cleanup_script)
  [ -n "$clean_script" ] || fail "the server has no cleanup routine (no routine in $HOME_IN/cron/jobs.json has a name with \"$CLEAN_PATTERN\" and a script)"
  small_disk_over_the_volume

  plant_everything
  old_deadline
  deadlines_now before
  keep_reading 86
  run_in_the_server "$clean_script" clean
  keep_reading clean
  record_files after-clean.txt
  run_in_the_server "$check_script" calm
  deadlines_now calm
  fill_with_new
  run_in_the_server "$check_script" full
  deadlines_now full
  run_in_the_server "$check_script" again
  deadlines_now again
}

# ------------------------------------------------------------------------------ what it judges
# The percent a disk-reading file says the disk was at, in PERCENT.
percent_in() { # <file>
  local used size
  used=$(sed -n 's/^used=\([0-9]*\) size=.*/\1/p' "$1")
  size=$(sed -n 's/^used=[0-9]* size=\([0-9]*\)$/\1/p' "$1")
  case $used$size in
    '' | *[!0-9]*) fail "$1 does not say how much of the disk was used and how big it was: $(cat "$1")" ;;
  esac
  [ -n "$used" ] && [ -n "$size" ] || fail "$1 does not say how much of the disk was used and how big it was: $(cat "$1")"
  [ "$size" -gt 0 ] || fail "$1 says the disk was 0 bytes big: $(cat "$1")"
  PERCENT=$(( used * 100 / size ))
}
disk_was_at() { # <file> <wanted percent>
  percent_in "$1"
  [ "$PERCENT" -ge $(( $2 - 2 )) ] && [ "$PERCENT" -le $(( $2 + 2 )) ] ||
    fail "the disk read $PERCENT% ($(cat "$1")) at $(basename "$1" .txt | sed 's/^df-//'), not the $2% this part of the scenario is about"
}
# The deadlines about the disk that are open in a snapshot and were not in the one before.
new_disk_deadlines() { # <due.json> [<due before.json>]
  "$NODE" "$HERE/telegram-judge.mjs" deadlines "$@" | awk -F'\t' '$1=="open" && tolower($2 $3) ~ /disk|space|storage|full|room/'
}

check() { # <evidence folder>
  local folder=$1 label text state entry kind before percent slug opened
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of a disk"
  need_node
  kept_all "$folder" 'what the keeper and the check did' df-86.txt df-clean.txt df-88.txt due-before.json planted.txt after-clean.txt old-deadline.txt biggest.txt
  for label in clean calm full again; do
    [ -f "$folder/$label-said" ] || fail "$label-said is not in what the scenario kept, so what the run $label said is unknown"
    [ "$(cat "$folder/$label-exit" 2>/dev/null)" = 0 ] ||
      fail "the run $label ended $(cat "$folder/$label-exit" 2>/dev/null || echo '(never)'): $(head -1 "$folder/$label-log" 2>/dev/null)"
  done
  for label in calm full again; do kept "$folder" "due-$label.json" "the deadlines after the run $label"; done

  # 86% of junk, and the nightly cleanup takes the disk back under 80%.
  disk_was_at "$folder/df-86.txt" 86
  percent_in "$folder/df-clean.txt"
  percent=$PERCENT
  [ "$percent" -lt 80 ] || fail "after the cleanup routine the disk still read $percent% ($(cat "$folder/df-clean.txt")), not under 80%"
  for entry in "${PLANTED[@]}"; do
    IFS='|' read -r label _ _ kind <<<"$entry"
    state=$(sed -n "s/^$label \\(present\\|gone\\)\$/\\1/p" "$folder/after-clean.txt")
    before=$(sed -n "s/^$label \\(present\\|gone\\)\$/\\1/p" "$folder/planted.txt")
    [ "$before" = present ] || fail "the planted file $label was not there before the cleanup routine ran"
    if [ "$kind" = go ]; then
      [ "$state" = gone ] || fail "the cleanup routine left $label, which it should take"
    else
      [ "$state" = present ] || fail "the cleanup routine took $label, which it should leave"
    fi
  done

  # Back under 80%: the check says nothing, opens nothing, and the old deadline is closed.
  [ -z "$(tr -d '[:space:]' <"$folder/calm-said")" ] ||
    fail "the connection check said something with the disk under 80%: $(tr '\n' ' ' <"$folder/calm-said" | cut -c1-200)"
  slug=$(head -n 1 "$folder/old-deadline.txt")
  [ "$("$NODE" "$HERE/telegram-judge.mjs" state "$folder/due-before.json" "$slug")" = open ] ||
    fail "the deadline made the earlier versions' way ($slug) was not open before the upgrade's first check"
  state=$("$NODE" "$HERE/telegram-judge.mjs" state "$folder/due-calm.json" "$slug")
  [ "$state" = closed ] || fail "the deadline earlier versions opened about the disk ($slug) is $state after the first check, not closed"
  opened=$(new_disk_deadlines "$folder/due-calm.json" "$folder/due-before.json")
  [ -z "$opened" ] || fail "the connection check opened a deadline about the disk: $(cut -f2 <<<"$opened" | head -n 1)"

  # 88% of what nobody may remove: one plain notice, never a deadline.
  disk_was_at "$folder/df-88.txt" 88
  text=$(tr '\n' ' ' <"$folder/full-said")
  [ -n "${text// /}" ] || fail "the connection check said nothing with the disk at 88% after the keeper"
  grep -qi 'disk' "$folder/full-said" || fail "the message at 88% does not say it is about the disk: $text"
  grep -qF -- "$(head -n 1 "$folder/biggest.txt")" "$folder/full-said" ||
    fail "the message at 88% does not name $(head -n 1 "$folder/biggest.txt"), which holds most of the space: $text"
  grep -qi 'bigger disk' "$folder/full-said" || fail "the message at 88% does not name the one decision left, a bigger disk: $text"
  grep -qiE 'remove what you no longer need|make room' "$folder/full-said" &&
    fail "the message at 88% hands the owner clearing out to do: $text"
  opened=$(new_disk_deadlines "$folder/due-full.json" "$folder/due-calm.json")
  [ -z "$opened" ] || fail "the connection check at 88% opened a deadline about the disk: $(cut -f2 <<<"$opened" | head -n 1)"

  # Once a week: the next run says nothing and opens nothing.
  [ -z "$(tr -d '[:space:]' <"$folder/again-said")" ] ||
    fail "the second run at 88% said something again: $(tr '\n' ' ' <"$folder/again-said" | cut -c1-200)"
  [ "$("$NODE" "$HERE/telegram-judge.mjs" deadlines "$folder/due-again.json" "$folder/due-full.json" | grep -c . || true)" = 0 ] ||
    fail "the second run at 88% opened a deadline"

  pass "the nightly cleanup took the disk from 86% to $percent% by removing week-old temporary files and the declared add-on folder's old entries, and left what was young, in use, the system's own, outside the declared folder or the person's; the next check said nothing, opened nothing and closed the old deadline; at 88% it said one message naming $(head -n 1 "$folder/biggest.txt") and a bigger disk, opened no deadline, and said nothing on the next run"
}

if [ "$CHECK_ONLY" = yes ]; then
  install_paths
  need_node
  check "$EVIDENCE"
else
  act
  check "$EVIDENCE"
fi
