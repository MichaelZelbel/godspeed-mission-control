#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Use the real wrapper with disposable commands at the same paths the workflow uses.
mkdir "$tmp/scenarios"
cp scenarios/free-first.sh "$tmp/scenarios/"
cp scenarios/{fixture-ai.sh,update-keeps-everything-release.sh,server-fixture-ai.sh} "$tmp/"
cd "$tmp"
export GODSPEED_SCENARIO_AI_KEY=fake-live-key GODSPEED_SCENARIO_AI_MODEL=fake-paid-model
export GODSPEED_SCENARIO_AI_URL=https://example.invalid GODSPEED_SCENARIO_AI_FREE_MODEL=fake-free-model
for journey in update-keeps-everything briefing-breaks-a-rule brief-asked-in-chat talk-prep-honest telegram-language plain-yes what-was-that first-day; do
  cat >"scenarios/$journey.sh" <<'STUB'
echo ran >>calls
if [[ ${GODSPEED_SCENARIO_AI_FIXTURE:-} == 1 && ! -v GODSPEED_SCENARIO_AI_KEY &&
      ! -v GODSPEED_SCENARIO_AI_MODEL && ! -v GODSPEED_SCENARIO_AI_URL &&
      ! -v GODSPEED_SCENARIO_AI_FREE_MODEL ]]; then
  echo "FAIL ${0##*/}: deliberate fixture failure"
  exit 19
fi
exit 42
STUB
  : >calls
  status=0
  GITHUB_EVENT_NAME=pull_request bash scenarios/free-first.sh bash "scenarios/$journey.sh" >verdict || status=$?
  [[ $status == 19 && $(cat calls) == ran && $(cat verdict) == "FAIL $journey.sh: deliberate fixture failure" ]]
done
status=0
GODSPEED_SCENARIO_AI_FIXTURE=1 GITHUB_EVENT_NAME=schedule bash scenarios/free-first.sh bash scenarios/first-day.sh >verdict || status=$?
[[ $status == 19 ]]

# Observe the Docker inspect and credential handoff on both calls to the real recreation helper.
status=0
(
  . ./server-fixture-ai.sh
  SERVER_FIXTURE_DIR=$tmp
  SERVER_FIXTURE_CONFIG=synthetic-key
  SERVER_FIXTURE_COMPOSE=(-f isolated.yaml)
  EVIDENCE=$tmp
  HERE=$tmp
  SCENARIO=first-day
  generation=0
  fail() { echo "$*" >&2; exit 19; }
  server_compose() {
    [[ $* == *'-f isolated.yaml'* ]] || exit 42
    generation=$((generation + 1))
    printf 'recreate %s\n' "$generation" >>docker-calls
  }
  server_healthy() { :; }
  server_container() { echo "container-$generation"; }
  wait_for() { :; }
  sudo() {
    case "$2 $3" in
      'inspect -f')
        echo "inspect $5" >>docker-calls
        if [[ $generation == 2 ]]; then echo 'bridge public'; else echo 'none none'; fi ;;
      'exec -i')
        [[ $(cat) == synthetic-key ]] || exit 42
        echo "credentials $4" >>docker-calls ;;
      *) : ;;
    esac
  }
  server_fixture_recreate
  server_fixture_recreate -f telegram.yaml
) 2>docker-error || status=$?
[[ $status == 19 ]]
[[ $(cat docker-calls) == $'recreate 1\ninspect container-1\ncredentials container-1\nrecreate 2\ninspect container-2' ]]
grep -Fxq 'the Docker AI fixture server has a network outside loopback' docker-error
for expected in 0 19; do
  status=0
  timeout 5 bash -s -- "$expected" <<'CLEANUP' | cat >/dev/null || status=$?
    . ./fixture-ai.sh
    . ./update-keeps-everything-release.sh
    trap 'update_cleanup "$?"' EXIT
    sleep 20 &
    FIXTURE_AI_PID=$!
    sleep 20 &
    RELEASES_PID=$!
    printf "%s %s\n" "$FIXTURE_AI_PID" "$RELEASES_PID" > cleanup-pids
    exit "$1"
CLEANUP
  [[ $status == "$expected" ]]
  read -r fixture_pid release_pid <cleanup-pids
  if kill -0 "$fixture_pid" 2>/dev/null || kill -0 "$release_pid" 2>/dev/null; then exit 1; fi
done
echo 'PASS fixture routing, Docker credential isolation and update cleanup'
