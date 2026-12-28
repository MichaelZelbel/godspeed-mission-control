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

echo "== GODSPEED_DIR keeps the spaces inside the path =="
printf 'GODSPEED_DIR="%s/My Godspeed"\r\nOTHER=x\r\n' "$TMP" > "$TMP/dev1.env"
check "spaces inside, quotes and carriage return around" "$(mc_env_value "$TMP/dev1.env" GODSPEED_DIR)" "$TMP/My Godspeed"
printf "export GODSPEED_DIR='%s/Ann's Godspeed'  \n" "$TMP" > "$TMP/dev2.env"
check "an apostrophe inside, an export in front, spaces at the end" "$(mc_env_value "$TMP/dev2.env" GODSPEED_DIR)" "$TMP/Ann's Godspeed"
printf 'GODSPEED_DIR=/old\nGODSPEED_DIR=/new\n' > "$TMP/dev3.env"
check "the last line that sets it wins" "$(mc_env_value "$TMP/dev3.env" GODSPEED_DIR)" "/new"

# End to end: a program started from elsewhere finds a mission control whose folder has a space in its name.
G="$TMP/My Godspeed"; mkdir -p "$G/rules" "$TMP/home/.godspeed" "$TMP/away"
printf 'GODSPEED_DIR=%s\n' "$G" > "$TMP/home/.godspeed/device.env"
OUT="$(cd "$TMP/away" && HOME="$TMP/home" timeout 120 bash "$HERE/mc-work-run" --dry-run 2>&1)"
case "$OUT" in *"could not find your mission control"*) bad "mc-work-run did not find a folder with a space in its name" "$OUT";;
  *) ok "mc-work-run finds a mission control whose folder has a space in its name";; esac
# None of the five programs strips the spaces any more.
LEFT="$(grep -l "tr -d '\"'\"'\"' '" "$HERE"/mc-coach-prep "$HERE"/mc-decide "$HERE"/mc-research "$HERE"/mc-run "$HERE"/mc-work-run 2>/dev/null)"
check "no program deletes spaces from the value any more" "$LEFT" ""

echo "== a secret with an apostrophe =="
mkdir -p "$TMP/mc/secrets" "$TMP/fakebin" "$TMP/home2/.godspeed"
: > "$TMP/mc/secrets/mc-secrets.env.age"; : > "$TMP/home2/.godspeed/age-key.txt"
printf 'GODSPEED_DIR=%s\n' "$TMP/mc" > "$TMP/home2/.godspeed/device.env"
cat > "$TMP/fakebin/age" <<'AGE'
#!/bin/sh
printf '%s\n' "MENERIO_API_KEY=ab'cd\"; touch $TEST_MARK; echo '" "PLAIN_ONE=simple value" "not a line"
AGE
chmod +x "$TMP/fakebin/age"
export TEST_MARK="$TMP/ran-something"
EXPORTS="$(HOME="$TMP/home2" PATH="$TMP/fakebin:$PATH" sh "$HERE/mc-notebook-env" 2>&1)"
GOT="$(unset MENERIO_API_KEY PLAIN_ONE; eval "$EXPORTS" 2>&1; printf '%s|%s' "${MENERIO_API_KEY:-}" "${PLAIN_ONE:-}")"
check "mc-notebook-env gives the value back whole" "$GOT" "ab'cd\"; touch $TMP/ran-something; echo '|simple value"
check "  and nothing inside the value ran" "$([ -e "$TMP/ran-something" ] && echo ran || echo quiet)" "quiet"
# mc-notebook-sync reads the same store. The copy to the notebook is switched off here, so nothing is sent; look at what it says.
OUT="$(HOME="$TMP/home2" PATH="$TMP/fakebin:$PATH" sh "$HERE/mc-notebook-sync" --verbose 2>&1)"
case "$OUT" in *"no notebook is connected"*) bad "mc-notebook-sync did not read a key that holds an apostrophe" "$OUT";; *) ok "mc-notebook-sync reads a key that holds an apostrophe";; esac
check "  and nothing inside the value ran there either" "$([ -e "$TMP/ran-something" ] && echo ran || echo quiet)" "quiet"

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
