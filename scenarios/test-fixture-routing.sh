#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
scenario_dir=$PWD/scenarios
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# The workflow alone decides whether a job gets the paid key or the stand-in: no scenario script reads
# the event that started the run, the free-model wrapper and its variable are gone, and a script asked for
# the stand-in sees no key, address or model, whatever else the job's environment holds.
fail_if_found() { # <what is wrong> <command that lists it>
  local found
  found=$("${@:2}" 2>/dev/null || true)
  if [[ -n $found ]]; then printf '%s:\n%s\n' "$1" "$found" >&2; exit 1; fi
}
fail_if_found 'a scenario script picks the stand-in by the event' grep -ln 'GITHUB_EVENT_NAME.*pull_request' $(ls scenarios/*.sh | grep -v 'scenarios/test-')
[[ ! -e scenarios/free-first.sh ]]
fail_if_found 'the free-model attempt is still mentioned' grep -rIl -e 'GODSPEED_SCENARIO_AI_FREE_MODEL' -e 'free-first' .github/workflows scenarios --exclude=test-fixture-routing.sh --exclude=test-paid-ai-routing.mjs
for journey in update-keeps-everything briefing-breaks-a-rule brief-asked-in-chat talk-prep-honest telegram-language telegram-stickers plain-yes what-was-that first-day no-question-he-cannot-judge day-becomes-facts; do
  grep -q 'fixture_ai_requested' "scenarios/$journey.sh" || { echo "$journey cannot ask for the stand-in" >&2; exit 1; }
  grep -q 'fixture_ai_clear_inputs' "scenarios/$journey.sh" || { echo "$journey keeps a key when the stand-in is asked for" >&2; exit 1; }
done
GODSPEED_SCENARIO_AI_FIXTURE=1 GODSPEED_SCENARIO_AI_KEY=fake-live-key GODSPEED_SCENARIO_AI_MODEL=fake-paid-model GODSPEED_SCENARIO_AI_URL=https://example.invalid \
  bash -c '. scenarios/fixture-ai.sh; fixture_ai_requested; fixture_ai_clear_inputs; [[ ! -v GODSPEED_SCENARIO_AI_KEY && ! -v GODSPEED_SCENARIO_AI_MODEL && ! -v GODSPEED_SCENARIO_AI_URL && -z $AI_URL && -z $AI_MODEL ]]'
# without the flag the inputs stay (a candidate's job gets the key and no stand-in)
GODSPEED_SCENARIO_AI_KEY=k bash -c '. scenarios/fixture-ai.sh; ! fixture_ai_requested; fixture_ai_clear_inputs; [[ $GODSPEED_SCENARIO_AI_KEY == k ]]'

cp scenarios/{scenario-lib.sh,fixture-ai.sh,update-keeps-everything-release.sh,server-fixture-ai.sh} "$tmp/"
cd "$tmp"
export GODSPEED_SCENARIO_AI_KEY=fake-live-key GODSPEED_SCENARIO_AI_MODEL=fake-paid-model
export GODSPEED_SCENARIO_AI_URL=https://example.invalid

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

check_fixture_handoff() (
  SCENARIO=update-keeps-everything
  GITHUB_STEP_SUMMARY= GODSPEED_SCENARIO_RESULTS=
  . "$scenario_dir/scenario-lib.sh"
  . "$scenario_dir/fixture-ai.sh"
  . "$scenario_dir/update-keeps-everything-release.sh"
  EVIDENCE=$tmp/$1-handoff
  mkdir "$EVIDENCE"
  NODE=$(command -v node)
  trap 'update_cleanup "$?"' EXIT
  if [[ $1 == python ]]; then
    fixture_ai_start "$HERE/telegram-language-cases.json"
  else
    fixture_ai_start
  fi
  local port
  port=$(cat "$EVIDENCE/.fixture-port")
  [[ $port =~ ^[0-9]+$ && $FIXTURE_AI_URL == "http://127.0.0.1:$port/v1" ]]
)

check_fixture_start() {
  local runtime=$1 case_name=$2 expected_status=$3 expected_output=$4 status=0 output
  local evidence=$runtime-$case_name
  local stopped_receipt=$evidence/worker-stopped
  mkdir "$evidence"
  output=$(GITHUB_STEP_SUMMARY= GODSPEED_SCENARIO_RESULTS= SCENARIO_INTERACTION= \
    bash -euo pipefail -s -- "$evidence" "$runtime" "$case_name" "$stopped_receipt" <<'STARTUP'
SCENARIO=update-keeps-everything
. ./scenario-lib.sh
. ./fixture-ai.sh
. ./update-keeps-everything-release.sh
EVIDENCE=$1
case_name=$3
stopped_receipt=$4
NODE=fixture_node
elapsed=0
trap 'status=$?; if [[ $BASHPID == $$ ]]; then printf "after %s seconds\n" "$elapsed"; update_cleanup "$status"; fi' EXIT

started_fifo=$EVIDENCE/worker-started
idle_fifo=$EVIDENCE/worker-idle
mkfifo "$started_fifo" "$idle_fifo"
exec {started_fd}<>"$started_fifo"
exec {idle_fd}<>"$idle_fifo"

fixture_worker() {
  trap 'touch "$stopped_receipt"; exit 143' TERM
  printf '%s\n' "$BASHPID" >&"$started_fd"
  read -r -t 10 -u "$idle_fd" || exit 42
  exit 42
}

fixture_node() {
  if [[ $1 == "$HERE/fixture-ai.mjs" ]]; then
    fixture_worker
  fi
  node "$@"
}

python3() { fixture_worker; }

# Advance virtual time only after the recorded child can handle TERM.
sleep() {
  local marker=$EVIDENCE/.fixture-port worker_pid
  if [[ $elapsed == 0 ]]; then
    read -r -t 5 -u "$started_fd" worker_pid && [[ $worker_pid == "$FIXTURE_AI_PID" ]] || exit 42
  fi
  elapsed=$((elapsed + $1))
  case "$case_name:$elapsed" in
    early:5 | last-interval:10) printf '49152' >"$marker" ;;
    empty:10) : >"$marker" ;;
    stopped:10)
      printf '49152' >"$marker"
      fixture_ai_stop
      [[ -f $stopped_receipt ]] || exit 42 ;;
  esac
}

if [[ $2 == python ]]; then
  fixture_ai_start translation-cases.json
else
  fixture_ai_start
fi
printf '%s\n' "$FIXTURE_AI_URL"
STARTUP
  ) || status=$?
  if [[ $status != "$expected_status" || $output != "$expected_output" ]]; then
    printf 'Fixture startup (%s) exited %s: %s\n' "$evidence" "$status" "$output" >&2
    return 1
  fi
  if [[ ! -f $stopped_receipt ]]; then
    printf 'Fixture startup (%s) worker exited without handling TERM\n' "$evidence" >&2
    return 1
  fi
}

for runtime in node python; do
  check_fixture_handoff "$runtime"
  check_fixture_start "$runtime" early 0 $'http://127.0.0.1:49152/v1\nafter 5 seconds'
  check_fixture_start "$runtime" last-interval 0 $'http://127.0.0.1:49152/v1\nafter 10 seconds'
  for case_name in absent empty stopped; do
    check_fixture_start "$runtime" "$case_name" 1 $'FAIL update-keeps-everything: the fixture AI did not start\nafter 10 seconds'
  done
done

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
echo 'PASS fixture routing, Docker credential isolation, startup and update cleanup'
