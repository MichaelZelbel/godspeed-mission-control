#!/bin/bash
# =============================================================================
# The disk keeper for the server around Godspeed Mission Control's container (8 December 2026).
#
# The one-line server install (docker/server/install.sh) runs Godspeed in Docker, and Godspeed's own
# keeper (notebook/core/disk-keeper.mjs) runs inside the container, so it reaches only what is in
# there. This one keeps the same rules for the server itself. The install puts it in
# /opt/godspeed-mission-control/.godspeed/ and runs it as root once a day (godspeed-disk-keeper.timer,
# or a line in /etc/cron.d where the server has no systemd). In this order:
#
#   1. The server's temporary folders, /tmp and /var/tmp: an entry that nothing in it was read, written
#      to or changed in for 7 days (30 days in /var/tmp) goes, unless a running program has it or anything in it open, it is the system's own (systemd, X,
#      tmux, ssh, Kerberos), it is a link, it is or holds a socket, a pipe, a device or another file
#      system, or a folder in it cannot be read. Root removes a tree another account owns as that
#      account (setpriv), so it never walks a tree someone else could change while it goes; a tree
#      root owns but others may change stays.
#   2. Godspeed's own leftovers: the images of earlier Godspeed versions that no container uses and
#      that the install does not name (each update leaves one of several GB). Never while an install
#      is running.
#   3. Only while a disk is still 80% full or more: Docker's build cache older than a week and its
#      images without a name. Never a volume, a container or an image with a name.
#
# Then it leaves what it saw in the container (.godspeed/host-disk.json in the mission control), so
# the daily connection check in there counts this server's disk and what was freed here. Only that
# check ever tells the owner anything: once a week at most, while a disk stays 85% full.
#
#   sudo bash /opt/godspeed-mission-control/.godspeed/disk-keeper.sh
#
# For its test (docker/server/test.sh) and nothing else: GODSPEED_HOST_ROOT (a folder that stands for
# the server's /, for the temporary folders and the places it measures), GODSPEED_PROC (the /proc it
# reads), GODSPEED_DISK_PERCENT (a reading), GODSPEED_KEEPER_UID (the account it takes itself for) and
# GODSPEED_NOW (the clock, in seconds: a file's change time cannot be set, so a test moves the clock).
# Under a test (GODSPEED_TEST_RUN_DIR or NODE_TEST_CONTEXT set) it sweeps only temporary folders the
# test made and marked with .godspeed-test-temp and asks only a stand-in for Docker inside the test's
# folder; given any other folder, no folder at all, or another Docker, it stops before it does anything.
# =============================================================================
set -uo pipefail

DIR="${GODSPEED_DIR:-/opt/godspeed-mission-control}"
PROJECT=godspeed-mission-control
SERVICE=godspeed
WORKSPACE=/opt/data/full-candidate/workspace      # the mission control, inside the container
IMAGES=ghcr.io/michaelzelbel/godspeed-mission-control
HOST="${GODSPEED_HOST_ROOT:-}"
HOST="${HOST%/}"
TEMP_FOLDERS=("$HOST/tmp" "$HOST/var/tmp")
PROC="${GODSPEED_PROC:-/proc}"
ME="${GODSPEED_KEEPER_UID:-$(id -u)}"
TEMP_DAYS=7
VAR_TMP_DAYS=30
KEEP_BELOW=80
TELL_AT=85
TEST_MARK=.godspeed-test-temp
STATE="$DIR/.godspeed"
RUNS="$STATE/disk-keeper-runs"     # one line per run: when (seconds) and the bytes it freed
LOG="$DIR/disk-keeper.log"
NOW="$(date +%s)"
[ -z "$HOST" ] || NOW="${GODSPEED_NOW:-$NOW}"   # the test's clock counts only with its stand-in for /
CUTOFF=$((NOW - TEMP_DAYS * 86400))   # set again for each folder in sweep_temp

FREED=0
LINES=()
declare -A KEPT=()

say() { printf '%s\n' "$*"; }
note() { LINES+=("$*"); }
keep() { KEPT[$1]=$(( ${KEPT[$1]:-0} + 1 )); }
under_test() { [ -n "${GODSPEED_TEST_RUN_DIR:-}${NODE_TEST_CONTEXT:-}" ]; }
compose() { docker compose -p "$PROJECT" --project-directory "$DIR" -f "$DIR/compose.yaml" --env-file "$DIR/.env" "$@"; }

# Bytes in the words the container's keeper uses (sizeWords in disk-keeper.mjs).
words() {
  awk -v b="${1:-0}" 'BEGIN { split("bytes KB MB GB TB", u, " "); i = 1
    while (b >= 1024 && i < 5) { b /= 1024; i++ }
    if (i >= 3 && b < 10) printf "%.1f %s\n", b, u[i]; else printf "%d %s\n", b + 0.5, u[i] }'
}

# The bytes of the files in a tree, links not followed, other file systems not entered.
# (Byte counts are printed with %.0f: some awks print a large number given to %d as 2147483647.)
tally() { find "$1" -xdev ! -type d -printf '%s\n' 2>/dev/null | awk '{ s += $1 } END { printf "%.0f\n", s }'; }

docker_root() { docker info -f '{{.DockerRootDir}}' 2>/dev/null; }

# How full the server's disks are, in whole percent: the fullest of the one holding /, the temporary
# folders' and Docker's. Nothing when none can be read.
disk_percent() {
  if [ -n "${GODSPEED_DISK_PERCENT:-}" ]; then printf '%s\n' "$GODSPEED_DISK_PERCENT"; return; fi
  local root; root="$(docker_root)"
  df -P "$HOST/" "${TEMP_FOLDERS[@]}" ${root:+"$root"} 2>/dev/null \
    | awk 'NR > 1 && $3 + $4 > 0 { p = int($3 * 100 / ($3 + $4) + 0.5); if (p > m) m = p; seen = 1 } END { if (seen) print m + 0 }'
}

# Free bytes on the disk that holds Docker's data, for what a Docker step gave back.
free_bytes() { df -PB1 "$(docker_root || true)" "$HOST/" 2>/dev/null | awk 'NR == 2 { print $4 + 0 }'; }

# --- 1. The temporary folders --------------------------------------------------------

# Every path a running program has open: its working folder, its program, its open files and its
# mapped libraries. Status 1 when /proc cannot be read, and then nothing that could be in use goes.
open_paths() {
  local pids=("$PROC"/[0-9]*)
  [ -d "${pids[0]}" ] || return 1
  find "${pids[@]/%//cwd}" "${pids[@]/%//exe}" "${pids[@]/%//fd}" -maxdepth 1 -type l -printf '%l\n' 2>/dev/null
  cat "${pids[@]/%//maps}" 2>/dev/null | awk '{ i = index($0, " /"); if (i) print substr($0, i + 1) }'
  return 0
}

# Whether a running program has the entry or anything in it open.
# The entry goes in through the environment: awk -v would read a backslash in its name as an escape.
in_use() { ENTRY="$1" awk 'BEGIN { e = ENVIRON["ENTRY"] } { sub(/ \(deleted\)$/, "") } $0 == e || index($0, e "/") == 1 { found = 1; exit } END { exit !found }' "$OPEN"; }

# What an entry holds, the way the container's keeper reads it (inspect in disk-keeper.mjs): live (a
# socket, a pipe or a device, or another file system), recent (anything read, written to or changed
# inside the folder's days (a folder's access time is left out: this walk sets it): the newest of its access, modification and change time),
# unreadable (a folder find could not read), or old; "old shared" when a folder in it is not root's
# or others may write to it.
inspect() { # <entry> <device of its temporary folder>
  local out rc
  out="$(find "$1" -xdev -printf '%D %y %U %m %A@ %T@ %C@\n' 2>/dev/null)"; rc=$?
  printf '%s\n' "$out" | awk -v dev="$2" -v cutoff="$CUTOFF" -v rc="$rc" '
    NF < 7 { next }
    $1 != dev || $2 ~ /^[spbcD]$/ { live = 1 }
    $6 >= cutoff || $7 >= cutoff || ($2 != "d" && $5 >= cutoff) { recent = 1 }
    $2 == "d" && ($3 != 0 || substr($4, length($4) - 1, 1) ~ /[2367]/ || substr($4, length($4), 1) ~ /[2367]/) { shared = 1 }
    END { if (live) print "live"; else if (recent) print "recent"; else if (rc != 0) print "unreadable"; else if (shared) print "old shared"; else print "old" }'
}

# Whether the permission bits (stat's %a) let the group or others write.
others_write() { local m="$1"; [[ "${m: -2:1}" =~ [2367] || "${m: -1}" =~ [2367] ]]; }

# Whether every folder above an entry is root's own and closed to others, or root's own and sticky
# (like /tmp, where only an entry's owner may move it). Otherwise another account could swap a
# folder on the way for a link while the entry goes.
root_only_above() {
  local p="$1" uid mode
  while [ "$p" != / ]; do
    p="$(dirname "$p")"
    read -r uid mode < <(stat -c '%u %a' -- "$p" 2>/dev/null) || return 1
    [ "$uid" = 0 ] || return 1
    case "$mode" in [13]???|[57]???) ;; *) others_write "$mode" && return 1 ;; esac
  done
  return 0
}

# Runs a command as the account that owns what it removes: it can then only ever remove that
# account's own files.
as_owner() { # <uid> <gid> <command...>
  command -v setpriv >/dev/null 2>&1 || return 127
  setpriv --reuid="$1" --regid="$2" --clear-groups -- "${@:3}"
}

remove_entry() { # <entry> <device>
  local entry="$1" dev="$2" uid gid mode edev state before left rc
  if [ -L "$entry" ] || { [ ! -f "$entry" ] && [ ! -d "$entry" ]; }; then keep 'not a plain file or folder'; return; fi
  read -r uid gid mode edev < <(stat -c '%u %g %a %d' -- "$entry" 2>/dev/null) || { keep 'not readable'; return; }
  [ "$edev" = "$dev" ] || { keep 'on another file system'; return; }
  if [ "$ME" != 0 ] && [ "$uid" != "$ME" ]; then keep "another user's"; return; fi
  if [ "$OPEN_KNOWN" != yes ] || in_use "$entry"; then keep 'in use'; return; fi
  state="$(inspect "$entry" "$dev")"
  case "$state" in
    live) keep 'in use'; return ;;
    recent) keep 'written recently'; return ;;
    unreadable) keep 'not readable'; return ;;
  esac
  before="$(tally "$entry")"
  if [ "$ME" = 0 ] && { [ "$state" = 'old shared' ] || [ "$uid" != 0 ] || others_write "$mode" || ! root_only_above "$entry"; }; then
    [ "$uid" != 0 ] || { keep 'others can change it'; return; }
    as_owner "$uid" "$gid" rm -rf --one-file-system -- "$entry" 2>/dev/null; rc=$?
  else
    rm -rf --one-file-system -- "$entry" 2>/dev/null; rc=$?
  fi
  if [ -e "$entry" ] || [ -L "$entry" ]; then
    left="$(tally "$entry")"
    if [ "$rc" = 0 ]; then keep 'partly removed'; else keep 'not removable by its owner'; fi
  else
    left=0; TEMP_ENTRIES=$((TEMP_ENTRIES + 1))
  fi
  [ "$before" -gt "$left" ] && TEMP_BYTES=$((TEMP_BYTES + before - left))
}

# The folders this run sweeps (FOLDERS): each a real folder, once, never the server's / and never one
# that holds Godspeed's own folder. CANDIDATES are all of them before that last refusal: the test guard
# asks its mark of every one, the way the container's keeper does.
FOLDERS=()
CANDIDATES=()
temp_folders() {
  local folder real seen=" "
  FOLDERS=() CANDIDATES=()
  for folder in "${TEMP_FOLDERS[@]}"; do
    real="$(readlink -f -- "$folder" 2>/dev/null)" && [ -d "$real" ] || continue
    case "$seen" in *" $real "*) continue ;; esac
    seen="$seen$real "
    CANDIDATES+=("$real")
    [ "$real" != / ] || continue
    case "$DIR/" in "$real"/*) note "$real was left alone: it holds Godspeed's own folder"; continue ;; esac
    FOLDERS+=("$real")
  done
}

sweep_temp() {
  local folder dev entry name
  TEMP_BYTES=0 TEMP_ENTRIES=0
  OPEN="$(mktemp "$STATE/open-paths.XXXXXX")" || { note "temporary files: left alone, the list of open files could not be kept"; return; }
  if open_paths > "$OPEN"; then OPEN_KNOWN=yes; else OPEN_KNOWN=no; fi
  for folder in "${FOLDERS[@]}"; do
    dev="$(stat -c %d -- "$folder")" || continue
    case "$folder" in */var/tmp) CUTOFF=$((NOW - VAR_TMP_DAYS * 86400)) ;; *) CUTOFF=$((NOW - TEMP_DAYS * 86400)) ;; esac
    while IFS= read -r -d '' entry; do
      name="${entry##*/}"
      [ "$name" != "$TEST_MARK" ] || continue
      case "$name" in
        systemd-private-*|snap-private-tmp|.*-unix|tmux-*|ssh-*|.X[0-9]*-lock|krb5cc*) keep "the system's own"; continue ;;
      esac
      remove_entry "$entry" "$dev"
    done < <(find "$folder" -mindepth 1 -maxdepth 1 -print0 2>/dev/null)
  done
  rm -f "$OPEN"
  local kept="" why
  for why in "${!KEPT[@]}"; do kept="${kept:+$kept, }${KEPT[$why]} $why"; done
  note "the server's temporary files: freed $(words "$TEMP_BYTES") in $TEMP_ENTRIES entr$([ "$TEMP_ENTRIES" = 1 ] && echo y || echo ies)${kept:+; kept $kept}"
  FREED=$((FREED + TEMP_BYTES))
}

# --- 2 and 3. Docker ------------------------------------------------------------------

# A Docker step and what the disk gained from it.
docker_step() { # <what> <command...>
  local what="$1" before after out gained=0; shift
  before="$(free_bytes)"; out="$("$@" 2>&1 | tail -1)"; after="$(free_bytes)"
  [ -n "$before" ] && [ -n "$after" ] && [ "$after" -gt "$before" ] && gained=$((after - before))
  FREED=$((FREED + gained))
  note "$what: freed $(words "$gained")${out:+ ($out)}"
}

# The images of earlier Godspeed versions that no container uses and the install does not name. Says
# what it did in its last line.
old_images() {
  if [ -f "$DIR/compose.yaml.before" ]; then echo "left alone while an install runs"; return; fi
  local keep_ids id ref
  keep_ids="$( { docker ps -aq 2>/dev/null | xargs -r docker inspect -f '{{.Image}}' 2>/dev/null
                 sed -n 's/^GODSPEED_SERVER_IMAGE=//p; s/^GODSPEED_IMAGE=//p' "$DIR/.env" 2>/dev/null \
                   | xargs -r -n1 docker image inspect -f '{{.Id}}' 2>/dev/null; } | sort -u)"
  # Nothing is known to be in use: then nothing is known to be old either.
  [ -n "$keep_ids" ] || { echo "left alone: the version that runs could not be read"; return; }
  docker image ls --no-trunc --format '{{.ID}} {{.Repository}}:{{.Tag}} {{.Repository}}@{{.Digest}}' "$IMAGES" 2>/dev/null \
    | awk '{ print $1, ($2 ~ /:<none>$/ ? $3 : $2) }' | {
        n=0
        while read -r id ref; do
          grep -qxF -- "$id" <<<"$keep_ids" && continue
          docker image rm -- "$ref" >/dev/null 2>&1 && n=$((n + 1))
        done
        echo "$n removed"
      }
}

docker_steps() {
  if ! command -v docker >/dev/null 2>&1; then note "Docker: not on this server"; return; fi
  docker_step "earlier Godspeed versions no container uses" old_images
  local level; level="$(disk_percent)"
  if [ -z "$level" ]; then note "the disk could not be measured, so Docker's cache and images were left alone"; return; fi
  [ "$level" -ge "$KEEP_BELOW" ] || return 0
  docker_step "Docker's build cache older than a week" docker builder prune -f --filter until=168h
  docker_step "Docker's images without a name" docker image prune -f
}

# --- What it tells the container -------------------------------------------------------

json_string() { local s="${1//\\/\\\\}"; s="${s//\"/\\\"}"; printf '"%s"' "$(printf '%s' "$s" | tr -d '\000-\037')"; }

# Docker's own sizes (docker system df), in bytes: "Images" or "Build Cache".
docker_size() {
  docker system df --format '{{.Type}}|{{.Size}}' 2>/dev/null | awk -F'|' -v t="$1" '$1 == t {
    n = $2 + 0; u = $2; sub(/^[0-9.]+/, "", u)
    m = (u == "kB" || u == "KB") ? 1e3 : u == "MB" ? 1e6 : u == "GB" ? 1e9 : u == "TB" ? 1e12 : 1
    printf "%.0f\n", n * m }'
}

# What holds the space on the server, largest first, as JSON: measured only when the owner may be told.
places_json() {
  local folder name bytes out=()
  add() { [ -n "$2" ] && [ "$2" -gt 0 ] && out+=("$2 $1"); }
  local temp=0
  for folder in "${FOLDERS[@]}"; do temp=$((temp + $(tally "$folder"))); done
  add "the server's temporary files that are in use or less than a week old" "$temp"
  if command -v docker >/dev/null 2>&1; then
    add "the programs Docker keeps on this server" "$(docker_size Images)"
    add "Docker's build cache" "$(docker_size 'Build Cache')"
  fi
  [ -d "$HOST/var/log" ] && add "the server's logs" "$(tally "$HOST/var/log")"
  [ -d "$HOST/root" ] && add "the files of the server's administrator account" "$(tally "$HOST/root")"
  for folder in "$HOST"/home/*; do
    [ -d "$folder" ] && [ ! -L "$folder" ] || continue
    name="${folder##*/}"; add "the files of the account $name" "$(tally "$folder")"
  done
  printf '%s\n' "${out[@]}" | sort -rn | head -5 | while read -r bytes name; do
    [ -n "$bytes" ] && printf '{"what":%s,"bytes":%s}\n' "$(json_string "$name")" "$bytes"
  done | paste -sd, -
}

tell_container() { # <percent or empty> <bytes freed this week>
  local places=""
  [ -n "$1" ] && [ "$1" -ge "$TELL_AT" ] && places="$(places_json)"
  TOLD_FILE="$(mktemp "$STATE/host-disk.XXXXXX")" || return 1
  printf '{"format":1,"at":"%s","percent":%s,"freed_week":%s,"places":[%s]}\n' \
    "$(date -u -d "@$NOW" +%Y-%m-%dT%H:%M:%SZ)" "${1:-null}" "$2" "$places" > "$TOLD_FILE"
  # Written by the container's own account into its own folder, so nothing in it belongs to root.
  compose exec -T --user hermes "$SERVICE" sh -c 'mkdir -p "$1" && cat > "$1/host-disk.json.new" && mv -f "$1/host-disk.json.new" "$1/host-disk.json"' \
    _ "$WORKSPACE/.godspeed" < "$TOLD_FILE" >/dev/null 2>&1
  local rc=$?
  rm -f "$TOLD_FILE"
  return $rc
}

# --- The run ---------------------------------------------------------------------------

main() {
  mkdir -p "$STATE" || { say "The disk keeper cannot write in $STATE."; exit 1; }
  temp_folders
  # Under a test: at least one temporary folder, every one of them made and marked by the test, and
  # no Docker but a stand-in inside the test's own folder. Anything else stops the run here.
  if under_test; then
    local folder unmarked=() docker_at run_dir
    for folder in "${CANDIDATES[@]}"; do [ -f "$folder/$TEST_MARK" ] || unmarked+=("$folder"); done
    if [ "${#FOLDERS[@]}" -eq 0 ] || [ "${#unmarked[@]}" -gt 0 ]; then
      say "Under a test the disk keeper sweeps only temporary folders the test made and marked with $TEST_MARK, and it was given ${unmarked[*]:-no temporary folder at all}, so nothing was swept."
      exit 3
    fi
    docker_at="$(command -v docker 2>/dev/null)" && docker_at="$(readlink -f -- "$docker_at")"
    run_dir="$(readlink -f -- "${GODSPEED_TEST_RUN_DIR:-/nonexistent}" 2>/dev/null)"
    if [ -n "$docker_at" ]; then
      case "$docker_at" in "${run_dir:-/nonexistent}"/*) ;; *)
        say "Under a test the disk keeper asks only a stand-in for Docker inside the test's own folder, and docker here is $docker_at, so nothing was done."
        exit 3 ;;
      esac
    fi
  fi
  # One run at a time, and nothing of its own left behind when it stops early.
  if command -v flock >/dev/null 2>&1; then exec 9>"$STATE/disk-keeper.lock"; flock -n 9 || exit 0; fi
  trap 'rm -f -- "${OPEN:-}" "${TOLD_FILE:-}"' EXIT

  local before after week
  before="$(disk_percent)"
  sweep_temp
  docker_steps
  after="$(disk_percent)"

  printf '%s %s\n' "$NOW" "$FREED" >> "$RUNS"
  tail -n 60 "$RUNS" > "$RUNS.new" 2>/dev/null && mv -f "$RUNS.new" "$RUNS"
  week="$(awk -v since=$((NOW - 7 * 86400)) '$1 >= since { s += $2 } END { printf "%.0f\n", s }' "$RUNS")"
  tell_container "$after" "$week" || note "the container could not be told (is Godspeed running?)"

  {
    say "$(date -u -d "@$NOW" +%Y-%m-%dT%H:%M:%SZ) disk keeper"
    for line in "${LINES[@]}"; do say "  $line"; done
    say "  disk: ${before:-unknown}% full before, ${after:-unknown}% after; freed $(words "$FREED") in all"
  } | tee -a "$LOG"
  tail -n 2000 "$LOG" > "$LOG.new" 2>/dev/null && mv -f "$LOG.new" "$LOG"
}

[ "${GODSPEED_DISK_KEEPER_LIB:-}" = 1 ] || main "$@"
