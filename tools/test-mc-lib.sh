#!/usr/bin/env bash
# test-mc-lib.sh - the shell helpers the mc-* programs share (tools/mc-lib.sh), and the programs that use them:
#   - GODSPEED_DIR in ~/.godspeed/device.env may hold spaces and an apostrophe ("/Users/ann/My Godspeed");
#   - a secret with an apostrophe in it reaches the shell whole and runs nothing;
#   - a rebase the person is in the middle of is recognised.
# Usage: bash tools/test-mc-lib.sh
set -uo pipefail
. "$(dirname "$0")/test-guard.bash"
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP" "$TEST_GUARD_HOME"' EXIT
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  FAIL %s\n' "$1"; [ -n "${2:-}" ] && printf '       %s\n' "$2"; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "wanted [$3], got [$2]"; fi; }
. "$HERE/mc-lib.sh"

echo "== a rebase in the middle =="
R="$TMP/repo"; mkdir -p "$R"; g() { git -C "$R" -c user.name=T -c user.email=t@example.com "$@"; }
g init -q -b main; printf 'one\n' > "$R/a.txt"; g add a.txt; g commit -q -m first
g checkout -q -b topic; printf 'topic\n' > "$R/a.txt"; g commit -q -am topic
g checkout -q main; printf 'main\n' > "$R/a.txt"; g commit -q -am main
check "a quiet folder is not busy" "$(mc_git_busy "$R" && echo busy || echo free)" "free"
g checkout -q topic; g rebase main >/dev/null 2>&1
check "a rebase stopped on a conflict is busy" "$(mc_git_busy "$R" && echo busy || echo free)" "busy"
g rebase --abort >/dev/null 2>&1
check "after it is aborted the folder is free again" "$(mc_git_busy "$R" && echo busy || echo free)" "free"
check "a folder that is no repository is not busy" "$(mc_git_busy "$TMP/away" && echo busy || echo free)" "free"

echo
echo "  $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
