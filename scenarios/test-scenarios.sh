#!/usr/bin/env bash
# The gate for the proving scenarios (scenarios/README.md).
#
# A scenario's acting part needs a throwaway machine, a stage to install and, for two of them, a key
# of its own; its CHECKING part needs nothing but files, and that is where its judgement lives. Most
# cases here build a folder standing in for what one scenario saw on a machine - one that
# should pass, and one per failure the scenario names - and asks the scenario itself what it makes
# of it, by the one line it prints and the code it leaves. Checkout isolation cases also exercise
# the acting part with disposable local fixtures.
#
# The last section holds them all to the same shape: bash reads them, a folder that is not there is
# one FAIL line, and no stage ref at all says how they are called instead of pretending to run.
#
# Run: bash scenarios/test-scenarios.sh   (from the root of a checkout)
set -u
# shellcheck source=tools/test-guard.bash
. "$(dirname "$0")/../tools/test-guard.bash"

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
# shellcheck source=scenarios/server-lib.sh
. "$HERE/server-lib.sh"
mapfile -t SERVER_SPARSE_TABLES < <(node "$ROOT/notebook/scripts/briefing-source-tables.mjs")
TMP=$(mktemp -d)
trap 'rm -rf "$TMP" "$TEST_GUARD_HOME"' EXIT

PASS=0
FAIL=0
ok() {
  PASS=$((PASS + 1))
  printf '  ok   %s\n' "$1"
}
bad() {
  FAIL=$((FAIL + 1))
  printf '  FAIL %s\n' "$1"
}
section() { printf '== %s\n' "$1"; }

# What a scenario's checking part answered: its one line and its exit code.
run() { # <scenario> <arguments...>
  local scenario=$1
  shift
  if [ -f "$ROOT/scenarios/$scenario.ps1" ]; then
    # The Windows scenarios are PowerShell; their checking part runs under pwsh anywhere.
    OUT=$("${PWSH:-pwsh}" -NoProfile -File "$ROOT/scenarios/$scenario.ps1" "$@" 2>/dev/null)
  else
    OUT=$(bash "$ROOT/scenarios/$scenario.sh" "$@" 2>/dev/null)
  fi
  CODE=$?
  LINES=$(printf '%s\n' "$OUT" | grep -c .)
}
answers() { # <case> <scenario> <folder> <PASS|FAIL> <code> <words it has to say>
  local case=$1 scenario=$2 folder=$3 word=$4 code=$5 words=$6
  run "$scenario" --check "$folder"
  if [ "$CODE" != "$code" ]; then
    bad "$case (exit $CODE, wanted $code: $OUT)"
    return
  fi
  if [ "$LINES" != 1 ]; then
    bad "$case (it said $LINES lines on its own output, and the verdict is one line)"
    return
  fi
  case $OUT in
    "$word $scenario: "*) ;;
    *)
      bad "$case (it did not begin '$word $scenario: ': $OUT)"
      return
      ;;
  esac
  case $OUT in
    *"$words"*) ok "$case" ;;
    *) bad "$case (its verdict never says [$words]: $OUT)" ;;
  esac
}
passes() { answers "$1" "$2" "$3" PASS 0 "$4"; }
refuses() { answers "$1" "$2" "$3" FAIL 1 "$4"; }
interaction_verdicts() { # <scenario> <folder> <label...>
  local scenario=$1 folder=$2 label
  shift 2
  for label in "$@"; do
    if grep -Fqx "PASS $scenario: $label" "$folder/steps.tsv"; then
      ok "$scenario records PASS for $label"
    else
      bad "$scenario records no PASS for $label"
    fi
  done
}
interaction_failure_verdict() { # <scenario> <folder> <label>
  if grep -Fq "FAIL $1: $3:" "$2/steps.tsv"; then
    ok "$1 records FAIL for $3"
  else
    bad "$1 records no FAIL for $3"
  fi
}

server_download_failure() {
  local bin=$TMP/server-download-bin output code
  mkdir -p "$bin"
  printf '#!/bin/sh\nexit 22\n' >"$bin/curl"
  chmod +x "$bin/curl"
  PATH="$bin:$PATH" EVIDENCE="$TMP" STAGE_REF='candidate/test' GODSPEED_SCENARIO_RAW='https://example.invalid' SCENARIO=server-download \
    bash -c '. "$1/scenario-lib.sh"; say(){ :; }; fail(){ printf "%s\\n" "$*"; exit 42; }; . "$1/server-lib.sh"; server_install' bash "$HERE" >"$TMP/server-download.out" 2>&1
  code=$?
  output=$(<"$TMP/server-download.out")
  if [ "$code" = 42 ] && [[ $output == *'/server download for candidate/test failed'* ]]; then
    ok 'a failed /server download fails before the installer runs'
  else
    bad "a failed /server download fails before the installer runs (exit $code: $output)"
  fi
}

# The /server line a Docker scenario runs (#1515): the stage's own installer, told to publish the web
# ports on 127.0.0.1 only on GitHub's machines (whose own outbound-proxy may hold 127.0.0.2:443) and
# on every address anywhere else.
server_install_line() { # <GITHUB_ACTIONS value> <file for what it ran>
  GITHUB_ACTIONS=$1 RAN=$2 EVIDENCE="$TMP" STAGE_REF='candidate/test' GODSPEED_SCENARIO_RAW='https://example.invalid' SCENARIO=server-install \
    bash -c '
      . "$1/scenario-lib.sh"; . "$1/server-lib.sh"
      say() { printf "said %s\\n" "$*" >>"$RAN"; }
      fail() { printf "failed %s\\n" "$*" >>"$RAN"; exit 42; }
      curl() { printf "curl %s\\n" "$*" >>"$RAN"; printf "#!/bin/bash\\n"; }
      sudo() { printf "sudo %s\\n" "$*" >>"$RAN"; }
      server_healthy() { :; }
      server_install' bash "$HERE" >/dev/null 2>&1
}
server_install_publishes() {
  local github=$TMP/server-install-github.txt elsewhere=$TMP/server-install-elsewhere.txt line
  rm -f "$github" "$elsewhere"
  server_install_line true "$github"
  server_install_line '' "$elsewhere"
  line="GODSPEED_STAGE_REF=candidate/test GODSPEED_STAGE_RAW=https://example.invalid GODSPEED_HOST=localhost"
  if grep -Fqx 'curl -fsSL https://example.invalid/candidate/test/docker/server/install.sh' "$github" \
    && grep -Fqx 'curl -fsSL https://example.invalid/candidate/test/docker/server/install.sh' "$elsewhere"; then
    ok "a Docker scenario runs the stage's own /server installer, not the public one"
  else
    bad "a Docker scenario runs the stage's own /server installer ($(cat "$github" "$elsewhere" 2>/dev/null | tr '\n' ' '))"
  fi
  if grep -Fqx "sudo $line GODSPEED_PUBLISH_ADDRESS=127.0.0.1 bash $TMP/.server-installer.sh" "$github" \
    && grep -Fq 'said The /server line, against the stage: candidate/test, its web ports published on 127.0.0.1 only' "$github"; then
    ok "on GitHub's machines it publishes the web ports on 127.0.0.1 only, and says so"
  else
    bad "on GitHub's machines it publishes the web ports on 127.0.0.1 only ($(tr '\n' ' ' <"$github" 2>/dev/null))"
  fi
  if grep -Fqx "sudo $line GODSPEED_PUBLISH_ADDRESS= bash $TMP/.server-installer.sh" "$elsewhere" \
    && ! grep -q '127\.0\.0\.1' "$elsewhere" && ! grep -q '^failed' "$elsewhere"; then
    ok 'anywhere else it publishes them on every address, as for a reader'
  else
    bad "anywhere else it publishes them on every address ($(tr '\n' ' ' <"$elsewhere" 2>/dev/null))"
  fi
}

server_manifest_writes_evidence_manifest() {
  local evidence=$TMP/server-manifest output code
  mkdir -p "$evidence/nested"
  printf 'top-level evidence\n' >"$evidence/top.txt"
  printf 'nested evidence\n' >"$evidence/nested/item.txt"
  output=$(NODE="${NODE:-node}" EVIDENCE="$evidence" bash -c '
    . "$1"
    fail() { printf "%s\\n" "$*" >&2; exit 42; }
    server_manifest
  ' bash "$HERE/server-lib.sh" 2>&1)
  code=$?
  if [ "$code" = 0 ] && node -e '
    const fs=require("fs");
    const files=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).files;
    process.exit(files.some(file=>file.file==="top.txt"&&file.bytes===19)&&files.some(file=>file.file==="nested/item.txt"&&file.bytes===16)?0:1);
  ' "$evidence/manifest.json"; then
    ok 'the real server manifest helper records nested scenario evidence'
  else
    bad "the real server manifest helper records nested scenario evidence (exit $code: $output)"
  fi
}

server_manifest_writes_evidence_manifest

server_installed_asker() {
  local candidate=$TMP/asker-candidate hermes=$TMP/asker-hermes target=$TMP/asker-home/scripts/scenario-asker.py args=$TMP/asker-args output code
  mkdir -p "$candidate/scenarios" "$TMP/asker-home/scripts" "$TMP/asker-workspace" "$hermes"
  printf 'the candidate fixture asker\n' >"$candidate/scenarios/scenario-asker.py"
  printf 'old fixture\n' >"$TMP/asker-outside.py"
  ln -s "$TMP/asker-outside.py" "$target"
  printf '#!/bin/sh\nprintf "%%s\n" "$@" >"$SERVER_ASKER_ARGS"\n' >"$hermes/hermes"
  chmod +x "$hermes/hermes"
  output=$(SERVER_ASKER_KIT="$candidate" SERVER_ASKER_HERMES="$hermes/hermes" SERVER_ASKER_HOME="$TMP/asker-home" SERVER_ASKER_WORKSPACE="$TMP/asker-workspace" SERVER_ASKER_ARGS="$args" bash -c '
    . "$1"
    in_server_as_hermes() {
      command=${3//\/opt\/godspeed\/kit/$SERVER_ASKER_KIT}
      command=${command//\/opt\/hermes\/bin\/hermes/$SERVER_ASKER_HERMES}
      HERMES_HOME="$SERVER_ASKER_HOME" GODSPEED_WORKSPACE="$SERVER_ASKER_WORKSPACE" sh -c "$command"
    }
    server_install_asker
  ' bash "$HERE/server-lib.sh" 2>&1)
  code=$?
  if [ "$code" = 0 ] && [ -f "$target" ] && [ ! -L "$target" ] && [ "$(readlink -f "$target")" = "$target" ] && cmp -s "$candidate/scenarios/scenario-asker.py" "$target" && grep -Fx -- '--script' "$args" >/dev/null && grep -Fx -- 'scenario-asker.py' "$args" >/dev/null; then
    ok 'the fixture asker is copied from the installed candidate into Hermes scripts'
  else
    bad "the fixture asker is copied from the installed candidate into Hermes scripts (exit $code: $output)"
  fi
}
server_installed_asker

server_post_uses_local_door() { # <port> <expected URL>
  local port=$1 expected=$2 log request answer output
  log=$TMP/server-post-$port.log
  request=$TMP/server-post-$port.json
  answer=$TMP/server-post-$port.answer
  printf '{}' >"$request"
  output=$(GODSPEED_SCENARIO_INGEST_PORT="$port" EVIDENCE="$TMP" SERVER_POST_LOG="$log" bash -c '
    . "$1"
    in_server() {
      printf "%s\\n" "$*" >>"$SERVER_POST_LOG"
      if [ "$1" = curl ]; then printf 200; else printf "{}"; fi
    }
    server_post /api/provider "$3" "$4"
  ' bash "$HERE/server-lib.sh" "$log" "$request" "$answer" 2>/dev/null)
  if [ "$output" = 200 ] && grep -Fqx "curl -sS -o /tmp/answer -w %{http_code} --max-time 300 -X POST -H Content-Type: application/json --data-binary @- $expected" "$log"; then
    ok "server_post uses $expected"
  else
    bad "server_post did not use $expected ($output: $(cat "$log" 2>/dev/null))"
  fi
}

server_post_uses_local_door '' 'http://127.0.0.1:47832/api/provider'
server_post_uses_local_door 49999 'http://127.0.0.1:49999/api/provider'

server_telegram_setup_uses_local_door() { # <port>
  local port server_dir node log
  port=$1
  server_dir=$TMP/server-telegram-setup-$port
  node=$TMP/server-telegram-node-$port
  log=$TMP/server-telegram-node-$port.log
  mkdir -p "$server_dir" "$TMP/server-telegram-evidence-$port"
  printf '#!/bin/sh\nprintf "%%s\\n" "$@" >"$SERVER_TELEGRAM_NODE_LOG"\n' >"$node"
  chmod +x "$node"
  GODSPEED_SCENARIO_INGEST_PORT="$port" GODSPEED_SCENARIO_SERVER_DIR="$server_dir" EVIDENCE="$TMP/server-telegram-evidence-$port" HERE="$HERE" \
    NODE="$node" SERVER_TELEGRAM_NODE_LOG="$log" bash -c '
      . "$1"
      sudo() { shift; cat >"$1"; }
      server_compose() { :; }
      server_healthy() { :; }
      server_container() { printf fixture; }
      server_telegram_setup without-ai
    ' bash "$HERE/server-lib.sh" 2>/dev/null
  if grep -Fqx -- '--notebook-port' "$log" && grep -Fqx "$port" "$log"; then
    ok "server_telegram_setup passes $port to the Telegram driver"
  else
    bad "server_telegram_setup did not pass $port to the Telegram driver ($(cat "$log" 2>/dev/null))"
  fi
}

server_telegram_setup_uses_local_door 47832
server_telegram_setup_uses_local_door 49999

server_telegram_setup_uses_the_configured_ai() {
  local compose=$TMP/server-telegram-ai-compose.yaml node=$TMP/server-telegram-ai-node log=$TMP/server-telegram-ai-node.log
  mkdir -p "$TMP/server-telegram-ai-evidence" "$TMP/server-telegram-ai-server"
  printf '#!/bin/sh\nif [ "$1" = -e ]; then exec "$SERVER_TELEGRAM_REAL_NODE" "$@"; fi\nprintf "%%s\\n" "$@" >"$SERVER_TELEGRAM_NODE_LOG"\n' >"$node"
  chmod +x "$node"
  SCENARIO=server-telegram-ai-test GODSPEED_SCENARIO_AI_KEY=k GODSPEED_SCENARIO_AI_URL=https://openrouter.ai/api/v1 GODSPEED_SCENARIO_AI_MODEL=anthropic/claude-haiku-5.5 \
    EVIDENCE="$TMP/server-telegram-ai-evidence" HERE="$HERE" NODE="$node" SERVER_TELEGRAM_NODE_LOG="$log" SERVER_TELEGRAM_REAL_NODE="$(command -v node)" bash -c '
      . "$1/scenarios/scenario-lib.sh"
      . "$1/scenarios/server-lib.sh"
      sudo() { [ "$1" = tee ] && cat >"$2"; }
      server_compose() { :; }
      server_healthy() { :; }
      server_container() { printf fixture; }
      SERVER_DIR="$2" server_telegram_setup
    ' bash "$ROOT" "$TMP/server-telegram-ai-server" 2>/dev/null
  compose=$TMP/server-telegram-ai-server/compose.scenario-telegram.yaml
  if grep -Fqx -- '--ai-key' "$log" && grep -Fqx -- '--ai-url' "$log" && grep -Fqx 'https://openrouter.ai/api/v1' "$log" && \
    grep -Fqx -- '--ai-model' "$log" && grep -Fqx 'anthropic/claude-haiku-5.5' "$log" && \
    grep -Fqx '      GODSPEED_TG_MODEL: "anthropic/claude-haiku-5.5"' "$compose"; then
    ok 'the Telegram setup receives the configured AI key, URL and model before it can test the key'
  else
    bad "the Telegram setup did not receive the configured AI key, URL and model ($(cat "$log" 2>/dev/null); $(cat "$compose" 2>/dev/null))"
  fi
}
server_telegram_setup_uses_the_configured_ai

server_sparse_inventory() {
  local output
  mkdir -p "$TMP/server-sparse"
  output=$(EVIDENCE="$TMP/server-sparse" bash -c '
    . "$1"
    fail(){ printf "%s\\n" "$*" >&2; exit 42; }
    in_server(){ printf "%s\\n" "$*" >&2; printf "notes\\njob_receipts\\nlead_entries\\n"; }
    server_table(){ printf "%s %s\\n" "$1" "$2" >&2; }
    server_sparse_state
  ' bash "$HERE/server-lib.sh" 2>&1)
  if [[ $output == *'/usr/local/bin/node /opt/godspeed/kit/notebook/scripts/briefing-source-tables.mjs'* && $output == *"job_receipts $TMP/server-sparse/sparse-job-receipts.json"* && $output == *"lead_entries $TMP/server-sparse/sparse-lead-entries.json"* ]]; then
    ok 'the sparse-state proof asks the installed briefing inventory and snapshots every named table'
  else
    bad "the sparse-state proof asks the installed briefing inventory and snapshots every named table ($output)"
  fi
}
server_sparse_inventory

server_local_listener_port() {
  local default overridden
  default=$(bash -c '. "$1"; printf "%s" "$INGEST_PORT"' bash "$HERE/server-lib.sh")
  overridden=$(GODSPEED_SCENARIO_INGEST_PORT=49672 bash -c '. "$1"; printf "%s" "$INGEST_PORT"' bash "$HERE/server-lib.sh")
  if [ "$default" = 47832 ] && [ "$overridden" = 49672 ]; then
    ok 'the Docker scenario helpers use the loopback listener unless an override selects another port'
  else
    bad "the Docker scenario helpers select the expected listener ports (default $default, override $overridden)"
  fi
}
server_local_listener_port

server_copied_evidence_is_runner_readable() {
  local evidence=$TMP/server-copy-evidence-readable log=$TMP/server-copy-evidence.log output
  mkdir -p "$evidence"
  if output=$(EVIDENCE="$evidence" SERVER_COPY_LOG="$log" bash -c '
    . "$1"
    fail() { printf "%s\\n" "$*" >&2; exit 42; }
    server_container() { printf fixture; }
    sudo() {
      printf "%s\\n" "$*" >>"$SERVER_COPY_LOG"
      case $1 in
        docker) mkdir -p "$4"; : >"$4/run.md" ;;
        chmod) : ;;
      esac
    }
    server_copy_evidence /opt/data/full-candidate/hermes/cron/output "$EVIDENCE/routine-output-report"
  ' bash "$HERE/server-lib.sh" 2>&1); then
    if grep -Fqx "docker cp fixture:/opt/data/full-candidate/hermes/cron/output $evidence/routine-output-report" "$log" \
      && grep -Fqx "chmod -R a+rX $evidence/routine-output-report" "$log"; then
      ok 'copied routine output is made readable for the Actions runner'
    else
      bad "copied routine output is not made readable for the Actions runner ($(cat "$log" 2>/dev/null))"
    fi
  else
    bad "copied routine output could not be made readable for the Actions runner ($output)"
  fi
}
server_copied_evidence_is_runner_readable

server_routine_evidence_paths_come_from_scheduler() {
  local result=$TMP/server-routine-evidence-paths.json command=$TMP/server-routine-evidence-command output
  if output=$(SERVER_ROUTINE_COMMAND="$command" bash -c '
    . "$1"
    in_server() { printf "%s\\n" "$*" >"$SERVER_ROUTINE_COMMAND"; printf "{\\\"diagnostics\\\":\\\"/owned/diagnostics.json\\\",\\\"output\\\":\\\"/owned/output\\\"}"; }
    server_routine_evidence_paths
  ' bash "$HERE/server-lib.sh" >"$result" 2>&1); then
    if [ "$(<"$result")" = '{"diagnostics":"/owned/diagnostics.json","output":"/owned/output"}' ] && grep -Fq 'routineRunEvidencePaths' "$command"; then
      ok 'routine evidence paths come from the installed scheduler'
    else
      bad "routine evidence paths do not come from the installed scheduler ($(cat "$command" 2>/dev/null): $output)"
    fi
  else
    bad "the installed scheduler could not name routine evidence paths ($output)"
  fi
}
server_routine_evidence_paths_come_from_scheduler

server_run_job_keeps_success_evidence() {
  local evidence=$TMP/server-run-job-evidence copies updates output
  mkdir -p "$evidence"
  if output=$(EVIDENCE="$evidence" SERVER_COPY_LOG="$evidence/copies" SERVER_UPDATES="$evidence/updates" NODE="$(command -v node)" bash -c '
    . "$1"
    quoted_json() { "$NODE" -e "process.stdout.write(JSON.stringify(process.argv[1]))" "$1"; }
    tables=0
    server_table() {
      tables=$((tables + 1))
      if [ "$tables" = 1 ]; then printf "[{\\\"id\\\":\\\"brief\\\",\\\"name\\\":\\\"Coach reminders and habit check\\\",\\\"last_run_at\\\":null,\\\"last_status\\\":null}]\\n" >"$2";
      else printf "[{\\\"id\\\":\\\"brief\\\",\\\"name\\\":\\\"Coach reminders and habit check\\\",\\\"last_run_at\\\":\\\"later\\\",\\\"last_status\\\":\\\"ok\\\"}]\\n" >"$2"; fi
    }
    server_post() {
      case $1 in
        /api/jobs/update) printf "%s\\n" "$(cat "$2")" >>"$SERVER_UPDATES"; printf "{}\\n" >"$3"; printf 200 ;;
        /api/jobs/run) printf "{\\\"started\\\":true}\\n" >"$3"; printf 202 ;;
      esac
    }
    wait_for() { "${@:3}"; }
    server_container() { printf fixture; }
    sudo() { return 0; }
    server_routine_evidence_paths() { printf "{\\\"diagnostics\\\":\\\"/owned/diagnostics.json\\\",\\\"output\\\":\\\"/owned/output\\\"}"; }
    server_copy_evidence() { printf "%s|%s\\n" "$1" "$2" >>"$SERVER_COPY_LOG"; : >"$2"; }
    server_run_job report "Coach reminders and habit check" 10
  ' bash "$HERE/server-lib.sh" 2>&1); then
    copies=$(<"$evidence/copies")
    updates=$(<"$evidence/updates")
    if grep -Fqx "/owned/diagnostics.json|$evidence/routine-diagnostics-report.json" "$evidence/copies" \
      && grep -Fqx "/owned/output|$evidence/routine-output-report" "$evidence/copies" \
      && [ "$updates" = "$(printf '%s\n%s' '{"id":"brief","paused":false}' '{"id":"brief","paused":true}')" ]; then
      ok 'a successful routine run retains evidence and restores its paused state'
    else
      bad "a successful routine run retains evidence and restores its paused state (copies: $copies; updates: $updates)"
    fi
    # Issue #508: the kept record names the routine and its last run before the trigger.
    if node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(d.id==="brief"&&Object.hasOwn(d,"before_last_run_at")&&d.before_last_run_at===null&&d.data?.[0]?.last_run_at==="later"?0:1)' "$evidence/job-report.json"; then
      ok "a routine run's kept record names the routine and its last run before the trigger"
    else
      bad "a routine run's kept record names the routine and its last run before the trigger ($(cat "$evidence/job-report.json" 2>/dev/null))"
    fi
  else
    bad "a successful routine run retains its diagnostics and cron output evidence ($output)"
  fi
}
server_run_job_keeps_success_evidence

server_run_job_accepts_expected_delivery_status() {
  local evidence=$TMP/server-run-job-delivery-failed updates output
  updates=$evidence/updates
  mkdir -p "$evidence"
  if output=$(EVIDENCE="$evidence" SERVER_UPDATES="$updates" NODE="$(command -v node)" bash -c '
    . "$1"
    quoted_json() { "$NODE" -e "process.stdout.write(JSON.stringify(process.argv[1]))" "$1"; }
    tables=0
    server_table() {
      tables=$((tables + 1))
      if [ "$tables" = 1 ]; then printf "[{\\\"id\\\":\\\"connection\\\",\\\"name\\\":\\\"Daily connection check\\\",\\\"last_run_at\\\":null,\\\"last_status\\\":null}]\\n" >"$2";
      else printf "[{\\\"id\\\":\\\"connection\\\",\\\"name\\\":\\\"Daily connection check\\\",\\\"last_run_at\\\":\\\"later\\\",\\\"last_status\\\":\\\"delivery_failed\\\"}]\\n" >"$2"; fi
    }
    server_post() {
      case $1 in
        /api/jobs/update) printf "%s\\n" "$(cat "$2")" >>"$SERVER_UPDATES"; printf "{}\\n" >"$3"; printf 200 ;;
        /api/jobs/run) printf "{\\\"started\\\":true}\\n" >"$3"; printf 202 ;;
      esac
    }
    wait_for() { "${@:3}"; }
    server_container() { printf fixture; }
    sudo() { return 0; }
    server_routine_evidence_paths() { printf "{\\\"diagnostics\\\":\\\"/owned/diagnostics.json\\\",\\\"output\\\":\\\"/owned/output\\\"}"; }
    server_copy_evidence() { : >"$2"; }
    server_run_job broken "Daily connection check" 10 delivery_failed
  ' bash "$HERE/server-lib.sh" 2>&1); then
    if [ "$(<"$updates")" = "$(printf '%s\n%s' '{"id":"connection","paused":false}' '{"id":"connection","paused":true}')" ]; then
      ok 'a deliberately refused delivery can complete its routine check'
    else
      bad "a deliberately refused delivery did not restore its routine state ($(cat "$updates" 2>/dev/null))"
    fi
  else
    bad "a deliberately refused delivery did not complete its routine check ($output)"
  fi
}
server_run_job_accepts_expected_delivery_status

server_run_job_ends_at_once_on_an_unaccepted_status() {
  local accepted evidence output code
  for accepted in ok 'ok|error'; do
    evidence=$TMP/server-run-job-error-${accepted//|/-}
    mkdir -p "$evidence"
    output=$(SERVER_ACCEPTED="$accepted" EVIDENCE="$evidence" SERVER_UPDATES="$evidence/updates" NODE="$(command -v node)" bash -c '
    . "$1"
    fail() { printf "FAIL: %s\\n" "$*" >&2; exit 42; }
    quoted_json() { "$NODE" -e "process.stdout.write(JSON.stringify(process.argv[1]))" "$1"; }
    tables=0
    server_table() {
      tables=$((tables + 1))
      if [ "$tables" = 1 ]; then printf "[{\\\"id\\\":\\\"work\\\",\\\"title\\\":\\\"Daily round: do the work\\\",\\\"last_run_at\\\":null,\\\"last_status\\\":null}]\\n" >"$2";
      else printf "[{\\\"id\\\":\\\"work\\\",\\\"title\\\":\\\"Daily round: do the work\\\",\\\"last_run_at\\\":\\\"later\\\",\\\"last_status\\\":\\\"error\\\",\\\"last_error\\\":\\\"Today did not pass its check\\\"}]\\n" >"$2"; fi
    }
    server_post() {
      case $1 in
        /api/jobs/update) printf "%s\\n" "$(cat "$2")" >>"$SERVER_UPDATES"; printf "{}\\n" >"$3"; printf 200 ;;
        /api/jobs/run) printf "{\\\"started\\\":true}\\n" >"$3"; printf 202 ;;
      esac
    }
    wait_for() { "${@:3}"; }
    server_container() { printf fixture; }
    sudo() { return 0; }
    server_routine_evidence_paths() { printf "{\\\"diagnostics\\\":\\\"/owned/diagnostics.json\\\",\\\"output\\\":\\\"/owned/output\\\"}"; }
    server_copy_evidence() { : >"$2"; }
    server_run_job work "Daily round: do the work" 10 "$SERVER_ACCEPTED"
  ' bash "$HERE/server-lib.sh" 2>&1)
    code=$?
    if [ "$(<"$evidence/updates")" != "$(printf '%s\n%s' '{"id":"work","paused":false}' '{"id":"work","paused":true}')" ] || [ ! -s "$evidence/job-work.json" ]; then
      bad "a routine run that ended with error under accepted '$accepted' did not keep its record and pause it again ($output; updates: $(cat "$evidence/updates" 2>/dev/null))"
      return
    fi
    if [ "$accepted" = ok ] && { [ "$code" != 42 ] || [[ $output != *'"Daily round: do the work" ended with error: Today did not pass its check'* ]]; }; then
      bad "a routine run that ended with error did not fail at once with its own reason (exit $code: $output)"
      return
    fi
    if [ "$accepted" != ok ] && [ "$code" != 0 ]; then
      bad "a routine run that ended with an accepted error was refused (exit $code: $output)"
      return
    fi
  done
  ok 'a routine run that ends with a status it may not have fails at once with its last_error'
}
server_run_job_ends_at_once_on_an_unaccepted_status

connection_check_preserves_due_snapshots_and_uses_the_expected_status_for_each_phase() {
  local evidence=$TMP/connection-check-statuses calls=$TMP/connection-check-calls snapshots=$TMP/connection-check-snapshots output
  mkdir -p "$evidence"
  if output=$(EVIDENCE="$evidence" CONNECTION_CHECK_CALLS="$calls" CONNECTION_CHECK_SNAPSHOTS="$snapshots" bash -c '
    source=$1
    set -- --check "$2"
    . "$source"
    server_run_job() { printf "%s|%s\\n" "$1" "$4" >>"$CONNECTION_CHECK_CALLS"; }
    server_telegram_mark() { :; }
    server_table() { printf "%s\\n" "$2" >>"$CONNECTION_CHECK_SNAPSHOTS"; printf "[]\\n" >"$2"; }
    run_and_look fine
    run_and_look broken
    run_and_look repaired
  ' bash "$HERE/connection-check.sh" "$evidence" 2>&1); then
    if [ "$(<"$calls")" = "$(printf '%s\n%s\n%s' 'fine|ok' 'broken|delivery_failed' 'repaired|ok')" ] \
      && [ "$(<"$snapshots")" = "$(printf '%s\n%s\n%s\n%s\n%s\n%s' "$evidence/due-fine.json" "$evidence/notifications-fine.json" "$evidence/due-broken.json" "$evidence/notifications-broken.json" "$evidence/due-repaired.json" "$evidence/notifications-repaired.json")" ]; then
      ok 'connection-check keeps due snapshots and gives only its broken-key routine delivery_failed'
    else
      bad "connection-check used the wrong routine statuses or snapshots (statuses: $(cat "$calls" 2>/dev/null); snapshots: $(cat "$snapshots" 2>/dev/null))"
    fi
  else
    bad "connection-check could not run its routine-status or snapshot phases ($output)"
  fi
}
connection_check_preserves_due_snapshots_and_uses_the_expected_status_for_each_phase

server_run_job_restores_pause_after_diagnostic_failure() {
  local mode evidence updates output code
  for mode in refused timed-out succeeded; do
    evidence=$TMP/server-run-job-diagnostic-failure-$mode
    updates=$evidence/updates
    mkdir -p "$evidence"
    output=$(SERVER_MODE="$mode" EVIDENCE="$evidence" SERVER_UPDATES="$updates" NODE="$(command -v node)" bash -c '
    . "$1"
    fail() { printf "FAIL: %s\\n" "$*" >&2; exit 42; }
    quoted_json() { "$NODE" -e "process.stdout.write(JSON.stringify(process.argv[1]))" "$1"; }
    tables=0
    server_table() {
      tables=$((tables + 1))
      if [ "$tables" = 1 ]; then printf "[{\\\"id\\\":\\\"brief\\\",\\\"name\\\":\\\"Coach reminders and habit check\\\",\\\"last_run_at\\\":null,\\\"last_status\\\":null}]\\n" >"$2";
      else printf "[{\\\"id\\\":\\\"brief\\\",\\\"name\\\":\\\"Coach reminders and habit check\\\",\\\"last_run_at\\\":\\\"later\\\",\\\"last_status\\\":\\\"ok\\\"}]\\n" >"$2"; fi
    }
    server_post() {
      case $1 in
        /api/jobs/update) printf "%s\\n" "$(cat "$2")" >>"$SERVER_UPDATES"; printf "{}\\n" >"$3"; printf 200 ;;
        /api/jobs/run)
          if [ "$SERVER_MODE" = refused ]; then printf "{\\\"error\\\":\\\"The assistant is updating or another routine is already running.\\\"}\\n" >"$3"; printf 409;
          else printf "{\\\"started\\\":true}\\n" >"$3"; printf 202; fi ;;
      esac
    }
    wait_for() { if [ "$SERVER_MODE" = timed-out ]; then return 1; fi; "${@:3}"; }
    server_container() { printf fixture; }
    sudo() { return 0; }
    server_routine_evidence_paths() { printf "{\\\"diagnostics\\\":\\\"/owned/diagnostics.json\\\",\\\"output\\\":\\\"/owned/output\\\"}"; }
    server_copy_evidence() {
      if [ "$1" = /owned/diagnostics.json ]; then : >"$2"; else return 1; fi
    }
    server_run_job report "Coach reminders and habit check" 10
  ' bash "$HERE/server-lib.sh" 2>&1)
    code=$?
    if [ "$code" != 42 ] || [ "$(<"$updates")" != "$(printf '%s\n%s' '{"id":"brief","paused":false}' '{"id":"brief","paused":true}')" ] \
      || [[ $output != *'could not retain diagnostics'* ]]; then
      bad "a $mode diagnostic-copy failure did not restore the routine’s paused state (exit $code: $output; updates: $(cat "$updates" 2>/dev/null))"
      return
    fi
  done
  ok 'diagnostic-copy failures restore the routine’s paused state after refusal, timeout, and success'
}
server_run_job_restores_pause_after_diagnostic_failure

server_run_job_retries_a_tick_refusal() {
  local evidence=$TMP/server-run-job-tick-retry output
  mkdir -p "$evidence"
  if output=$(EVIDENCE="$evidence" SERVER_RUNS="$evidence/runs" bash -c '
    . "$1"
    tables=0
    server_table() {
      tables=$((tables + 1))
      if [ "$tables" = 1 ]; then printf "[{\\\"id\\\":\\\"brief\\\",\\\"name\\\":\\\"Coach reminders and habit check\\\",\\\"last_run_at\\\":null,\\\"last_status\\\":null}]\\n" >"$2";
      else printf "[{\\\"id\\\":\\\"brief\\\",\\\"name\\\":\\\"Coach reminders and habit check\\\",\\\"last_run_at\\\":\\\"later\\\",\\\"last_status\\\":\\\"ok\\\"}]\\n" >"$2"; fi
    }
    server_post() {
      case $1 in
        /api/jobs/update) printf "{}\\n" >"$3"; printf 200 ;;
        /api/jobs/run)
          printf x >>"$SERVER_RUNS"
          if [ "$(wc -c <"$SERVER_RUNS")" = 1 ]; then printf "{\\\"error\\\":\\\"The assistant is updating or another routine is already running.\\\"}\\n" >"$3"; printf 409;
          else printf "{\\\"started\\\":true}\\n" >"$3"; printf 202; fi ;;
      esac
    }
    wait_for() { "${@:3}"; }
    sleep() { :; }
    server_container() { printf fixture; }
    sudo() { return 0; }
    server_routine_evidence_paths() { printf "{\\\"diagnostics\\\":\\\"/owned/diagnostics.json\\\",\\\"output\\\":\\\"/owned/output\\\"}"; }
    server_copy_evidence() {
      if [ "$1" = /owned/diagnostics.json ]; then
        printf "{\\\"runs\\\":[{\\\"admitted\\\":false,\\\"lifecycle_owner\\\":\\\"routine tick\\\"}]}\\n" >"$2"
      else : >"$2"; fi
    }
    server_run_job report "Coach reminders and habit check" 10
  ' bash "$HERE/server-lib.sh" 2>&1); then
    if [ "$(wc -c <"$evidence/runs")" = 2 ]; then
      ok 'a routine run retries once after the scheduler tick’s protective refusal'
    else
      bad "a routine run retries once after the scheduler tick’s protective refusal ($(wc -c <"$evidence/runs") run requests)"
    fi
  else
    bad "a routine run retries once after the scheduler tick’s protective refusal ($output)"
  fi
}
server_run_job_retries_a_tick_refusal

server_telegram_setup_override() {
  local bin=$TMP/server-telegram-override-bin trace=$TMP/server-telegram-override.trace output port
  mkdir -p "$bin" "$TMP/server-telegram-override-evidence"
  printf '%s\n' '#!/bin/sh' 'printf "%s\n" "$@" >"$NODE_TRACE"' >"$bin/node"
  chmod +x "$bin/node"
  if output=$(PATH="$bin:$PATH" NODE="$bin/node" NODE_TRACE="$trace" GODSPEED_SCENARIO_INGEST_PORT=49672 \
    EVIDENCE="$TMP/server-telegram-override-evidence" SERVER_DIR="$TMP/server-telegram-override-server" bash -c '
      . "$1"
      sudo(){ [ "$1" = tee ] && cat >/dev/null; }
      server_compose(){ :; }
      server_healthy(){ :; }
      server_container(){ printf fixture; }
      server_telegram_setup without-ai
    ' bash "$HERE/server-lib.sh" 2>&1); then
    port=$(awk 'found { print; exit } $0 == "--notebook-port" { found=1 }' "$trace")
    if [ "$port" = 49672 ]; then
      ok 'the Telegram setup hands an overridden notebook port to its driver'
    else
      bad "the Telegram setup hands an overridden notebook port to its driver (got ${port:-none})"
    fi
  else
    bad "the Telegram setup hands an overridden notebook port to its driver ($output)"
  fi
}
server_telegram_setup_override

# A folder that should pass, so a case for one failure is that folder with one thing changed.
copy() { # <good folder> <new folder>
  rm -rf "$2"
  cp -r "$1" "$2"
}

# The installed-job reader accepts both Hermes envelopes and follows the notebook's remembered id,
# before the scheduler's exact name-and-product-script fallback can see a same-named owner routine.
installed_routine_script() {
  SCENARIO=installed-routine NODE="${NODE:-node}" bash -c '. "$1"; installed_routine_script "$2" "$3" "$4" "$5" "$6"' \
    bash "$ROOT/scenarios/scenario-lib.sh" "$@"
}
routine_script_is() {
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (wanted $3, got $2)"; fi
}

section 'installed routine records'
IR=$TMP/installed-routines
mkdir -p "$IR"
printf '[{"id":"owner","name":"Daily connection check","script":"my-own-check.py"},{"id":"product","name":"Daily connection check","script":"godspeed-connection-check.py"}]\n' >"$IR/array.json"
printf '{"jobs":[{"id":"product","key":"connection-check"}]}\n' >"$IR/notebook-routines.json"
routine_script_is 'an array of jobs follows the notebook-owned id past an owner routine of the same name' \
  "$(installed_routine_script "$IR/array.json" "$IR/notebook-routines.json" connection-check 'Daily connection check' godspeed-connection-check.py)" godspeed-connection-check.py
printf '{"jobs":[{"id":"owner","name":"Daily connection check","script":"my-own-check.py"},{"id":"product","name":"Daily connection check","script":"godspeed-connection-check.py"}]}\n' >"$IR/envelope.json"
printf '{"jobs":[]}\n' >"$IR/no-notebook-record.json"
routine_script_is 'a jobs envelope falls back to the product script, not its same-named owner routine' \
  "$(installed_routine_script "$IR/envelope.json" "$IR/no-notebook-record.json" connection-check 'Daily connection check' godspeed-connection-check.py)" godspeed-connection-check.py

section 'server installer download'
server_download_failure
server_install_publishes

# ====================================================== installed-scenario orchestration
section 'installed scenario orchestration'
POOL_CATALOG=$TMP/pooled-catalog.tsv
cat >"$POOL_CATALOG" <<'EOF'
# id	implementation	class	system	candidate-only	display name
linux-install	inline	pooled	native	no	Linux
docker-server	inline	pooled	docker	no	Docker
native-first	first.sh	shared	native	no	First native
native-broken	broken.sh	shared	native	no	Broken native
native-later	later.sh	shared	native	no	Later native
cross-platform	cross-platform.sh	shared	both	no	Cross-platform
cross-platform-later	cross-platform-later.sh	shared	both	no	Later cross-platform
native-isolated	isolated.sh	isolated	native	no	Isolated native
settings-on-install	settings-on-install.sh	terminal	native	no	Settings
hermes-update-rollback	hermes-update-rollback.sh	terminal	native	no	Hermes
another-terminal	another-terminal.sh	terminal	native	no	Another terminal
EOF
POOL_WANTS=$(GODSPEED_SCENARIO_CATALOG="$POOL_CATALOG" GODSPEED_SCENARIO_RESULTS="$TMP/pooled-wants" bash -c '
  . "$1" candidate all
  for picked in all ,native-first, ,cross-platform, ,native-isolated, ,docker-server, ,no-such-row,; do
    PICKED=$picked
    printf "%s" "$picked"
    for system in native docker; do wants_install "$system" && printf " %s" "$system"; done
    printf "\n"
  done
' bash "$ROOT/scenarios/run-installed-scenarios.sh" 2>&1)
if [ "$POOL_WANTS" = "$(printf 'all native docker\n,native-first, native\n,cross-platform, native docker\n,native-isolated,\n,docker-server, docker\n,no-such-row,')" ]; then
  ok 'a hand-picked run installs only the pooled systems its picked scenarios run on'
else
  bad "a hand-picked run does not install exactly the pooled systems its picks need ($POOL_WANTS)"
fi
POOL_RESULTS=$TMP/pooled-results
POOL_LOG=$TMP/pooled-order
mkdir -p "$POOL_RESULTS"
POOL_OUTPUT=$(GODSPEED_SCENARIO_CATALOG="$POOL_CATALOG" GODSPEED_SCENARIO_RESULTS="$POOL_RESULTS" GODSPEED_SCENARIO_POOL_WORK="$TMP/pooled-work" POOL_LOG="$POOL_LOG" bash -c '
  . "$1" candidate all
  run_script() {
    printf "%s\n" "$1" >>"$POOL_LOG"
    [ "$1" != native-broken ] || return 2
    printf "PASS %s: checked\n" "$1" >"$RESULTS/$1.txt"
  }
  run_system native
' bash "$ROOT/scenarios/run-installed-scenarios.sh" 2>&1)
if [ "$(cat "$POOL_LOG")" = "$(printf 'native-first\nnative-broken')" ] && grep -Fxq 'PASS native-first: checked' "$POOL_RESULTS/native-first.txt" && \
  grep -Fq 'FAIL native-broken: the pooled native system could not be reset' "$POOL_RESULTS/native-broken.txt" && \
  grep -Fq 'FAIL native-later: the pooled native system could not be reset' "$POOL_RESULTS/native-later.txt" && \
  [ ! -e "$POOL_RESULTS/native-isolated.txt" ]; then
  ok 'a pooled reset failure retains completed work without fabricating an isolated result'
else
  bad "a pooled reset failure does not retain only pooled ownership ($POOL_OUTPUT; $(cat "$POOL_LOG" 2>/dev/null))"
fi
POOL_RESULTS=$TMP/pooled-both-results
mkdir -p "$POOL_RESULTS"
POOL_OUTPUT=$(GODSPEED_SCENARIO_CATALOG="$POOL_CATALOG" GODSPEED_SCENARIO_RESULTS="$POOL_RESULTS" GODSPEED_SCENARIO_POOL_WORK="$TMP/pooled-work" bash -c '
  . "$1" candidate all
  record linux-install FAIL "the native candidate install or baseline failed"
  record docker-server PASS "one Docker candidate install is ready"
  record_unavailable native "the native candidate install or baseline failed"
  run_script() { printf "PASS %s: ran without its install\n" "$1" >"$RESULTS/$1.txt"; }
  run_both_systems
' bash "$ROOT/scenarios/run-installed-scenarios.sh" 2>&1)
if grep -Fxq 'FAIL cross-platform: the native candidate install or baseline failed' "$POOL_RESULTS/cross-platform.txt" && \
  grep -Fxq 'FAIL cross-platform-later: the native candidate install or baseline failed' "$POOL_RESULTS/cross-platform-later.txt"; then
  ok 'a scenario on both systems keeps the reason its install was unavailable'
else
  bad "a scenario on both systems loses the reason its install was unavailable ($POOL_OUTPUT; $(cat "$POOL_RESULTS"/cross-platform*.txt 2>/dev/null))"
fi
POOL_RESULTS=$TMP/pooled-docker-results
POOL_LOG=$TMP/pooled-docker.log
mkdir -p "$POOL_RESULTS" "$TMP/pooled-server-data"
POOL_OUTPUT=$(GODSPEED_SCENARIO_CATALOG="$POOL_CATALOG" GODSPEED_SCENARIO_RESULTS="$POOL_RESULTS" GODSPEED_SCENARIO_POOL_WORK="$TMP/pooled-work" POOL_LOG="$POOL_LOG" bash -c '
  . "$1" candidate all
  sudo() {
    [ "$1" = docker ] || return 1
    shift
    case "$1" in
      compose)
        case "$*" in
          *" stop") state=stopped ;;
          *" up -d") state=running ;;
          *" ps -q godspeed") [ "$state" = running ] && printf '%s' "$current_container" ;;
        esac
        ;;
      cp)
        case "$*" in *"$current_container:/opt/data") printf "%s\\n" "$*" >>"$POOL_LOG" ;; *) return 1 ;; esac
        ;;
      inspect) case "$*" in *State.Health.Status*) printf healthy ;; *) printf expected-image ;; esac ;;
    esac
  }
  state=running
  current_container=recreated-container
  SERVER_CONTAINER=install-container
  SERVER_IMAGE=expected-image
  reset_server
' bash "$ROOT/scenarios/run-installed-scenarios.sh" 2>&1)
if [ "$?" = 0 ] && grep -Fq 'cp /tmp' "$POOL_LOG" 2>/dev/null && grep -Fq 'recreated-container:/opt/data' "$POOL_LOG"; then
  ok 'a Docker reset restores data through the current container after force recreation'
else
  bad "a Docker reset cannot restore through the current container after force recreation ($POOL_OUTPUT; $(cat "$POOL_LOG" 2>/dev/null))"
fi
POOL_RESET_HOME=$TMP/pooled-reset-home
POOL_SYSTEMD_DIR=$TMP/pooled-systemd
POOL_NATIVE_ROOT=$TMP/pooled-reset-native
POOL_ASSISTANT_HOME=$TMP/pooled-reset-assistant
POOL_OUTPUT=$(HOME="$POOL_RESET_HOME" GODSPEED_SCENARIO_RESULTS="$POOL_RESULTS" GODSPEED_SCENARIO_POOL_WORK="$TMP/pooled-reset-work" POOL_SYSTEMD_DIR="$POOL_SYSTEMD_DIR" POOL_NATIVE_ROOT="$POOL_NATIVE_ROOT" POOL_ASSISTANT_HOME="$POOL_ASSISTANT_HOME" bash -c '
  . "$1" candidate all
  NATIVE_ROOT=$POOL_NATIVE_ROOT
  native_dropin_dir() {
    case "$1" in
      user) printf "%s/.config/systemd/user/godspeed-integrated-notebook.service.d\\n" "$HOME" ;;
      system) printf "%s/godspeed-integrated-notebook.service.d\\n" "$POOL_SYSTEMD_DIR" ;;
    esac
  }
  mkdir -p "$NATIVE_ROOT/.godspeed/integrated-runtime" "$POOL_ASSISTANT_HOME" "$HOME/.config/systemd/user/godspeed-integrated-notebook.service.d" "$POOL_SYSTEMD_DIR/godspeed-integrated-notebook.service.d"
  printf "runtime\\n" >"$NATIVE_ROOT/.godspeed/integrated-runtime/version"
  printf "{\"home\":\"%s\"}\n" "$POOL_ASSISTANT_HOME" >"$NATIVE_ROOT/.godspeed/assistant.json"
  printf "user baseline\\n" >"$HOME/.config/systemd/user/godspeed-integrated-notebook.service.d/scenario-clock.conf"
  printf "system baseline\\n" >"$POOL_SYSTEMD_DIR/godspeed-integrated-notebook.service.d/scenario-clock.conf"
  sudo() {
    local command=$1 argument
    shift
    [ "$command" != systemctl ] || return 0
    local arguments=()
    for argument; do arguments+=("${argument//\/etc\/systemd\/system/$POOL_SYSTEMD_DIR}"); done
    command "$command" "${arguments[@]}"
  }
  systemctl() { [ "$1" != --user ]; }
  curl() { return 0; }
  capture_native || exit 1
  printf "user override\\n" >"$HOME/.config/systemd/user/godspeed-integrated-notebook.service.d/scenario-clock.conf"
  printf "system override\\n" >"$POOL_SYSTEMD_DIR/godspeed-integrated-notebook.service.d/scenario-clock.conf"
  reset_native && [ "$(cat "$HOME/.config/systemd/user/godspeed-integrated-notebook.service.d/scenario-clock.conf")" = "user baseline" ] && [ "$(cat "$POOL_SYSTEMD_DIR/godspeed-integrated-notebook.service.d/scenario-clock.conf")" = "system baseline" ] || exit 1
  rm -rf "$HOME/.config/systemd/user/godspeed-integrated-notebook.service.d" "$POOL_SYSTEMD_DIR/godspeed-integrated-notebook.service.d"
  rm -f "$WORK/native-user-service-config.tar" "$WORK/native-system-service-config.tar"
  capture_native || exit 1
  mkdir -p "$HOME/.config/systemd/user/godspeed-integrated-notebook.service.d" "$POOL_SYSTEMD_DIR/godspeed-integrated-notebook.service.d"
  printf "user override\\n" >"$HOME/.config/systemd/user/godspeed-integrated-notebook.service.d/scenario-clock.conf"
  printf "system override\\n" >"$POOL_SYSTEMD_DIR/godspeed-integrated-notebook.service.d/scenario-clock.conf"
  reset_native && [ ! -e "$HOME/.config/systemd/user/godspeed-integrated-notebook.service.d" ] && [ ! -e "$POOL_SYSTEMD_DIR/godspeed-integrated-notebook.service.d" ]
' bash "$ROOT/scenarios/run-installed-scenarios.sh" 2>&1)
if [ "$?" = 0 ]; then
  ok 'a native reset restores or removes both user and system service drop-ins from the install baseline'
else
  bad "a native reset leaves a service drop-in changed ($POOL_OUTPUT)"
fi
POOL_RESULTS=$TMP/pooled-main-results
POOL_LOG=$TMP/pooled-main-order
mkdir -p "$POOL_RESULTS"
POOL_OUTPUT=$(GODSPEED_SCENARIO_CATALOG="$POOL_CATALOG" GODSPEED_SCENARIO_RESULTS="$POOL_RESULTS" GODSPEED_SCENARIO_POOL_WORK="$TMP/pooled-main-work" POOL_LOG="$POOL_LOG" bash -c '
  . "$1" candidate all
  install_native(){ :; }; verify_native_install(){ :; }; capture_native(){ :; }
  install_server(){ :; }; capture_server(){ :; }; verify_server_install(){ :; }
  run_system(){ :; }
  run_script(){ printf "%s\n" "$1" >>"$POOL_LOG"; printf "PASS %s: checked\n" "$1" >"$RESULTS/$1.txt"; }
  main
' bash "$ROOT/scenarios/run-installed-scenarios.sh" 2>&1)
POOL_EXPECTED=$( {
  awk -F '\t' '$3 == "shared" && $4 == "both" { print $1 }' "$POOL_CATALOG"
  printf '%s\n' settings-on-install hermes-update-rollback another-terminal
} )
if [ "$(cat "$POOL_LOG")" = "$POOL_EXPECTED" ] && grep -Fxq 'PASS linux-install: one native candidate install is ready' "$POOL_RESULTS/linux-install.txt" && \
  grep -Fxq 'PASS docker-server: one Docker candidate install is ready' "$POOL_RESULTS/docker-server.txt"; then
  ok 'one native and Docker install precede every catalog-owned cross-system and terminal check in order'
else
  bad "pooled installs, cross-system dispatch, or terminal order are wrong ($POOL_OUTPUT; $(cat "$POOL_LOG" 2>/dev/null))"
fi
POOL_RESULTS=$TMP/pooled-proof-results
mkdir -p "$POOL_RESULTS"
POOL_OUTPUT=$(GODSPEED_SCENARIO_CATALOG="$POOL_CATALOG" GODSPEED_SCENARIO_RESULTS="$POOL_RESULTS" GODSPEED_SCENARIO_POOL_WORK="$TMP/pooled-proof-work" bash -c '
  . "$1" candidate all
  install_native(){ :; }; capture_native(){ :; }; verify_native_install(){ return 1; }
  install_server(){ :; }; capture_server(){ :; }; verify_server_install(){ return 1; }
  main
' bash "$ROOT/scenarios/run-installed-scenarios.sh" 2>&1)
if [ "$?" = 0 ] && grep -Fq 'FAIL linux-install: the native candidate install or baseline failed' "$POOL_RESULTS/linux-install.txt" && \
  grep -Fq 'FAIL docker-server: the Docker candidate install or baseline failed' "$POOL_RESULTS/docker-server.txt"; then
  ok 'a failed staged runtime or image proof prevents either install PASS record'
else
  bad "a failed staged runtime or image proof can still produce an install PASS ($POOL_OUTPUT)"
fi
POOL_OUTPUT=$(GODSPEED_SCENARIO_RESULTS="$POOL_RESULTS" GODSPEED_SCENARIO_POOL_WORK="$TMP/pooled-image-proof-work" bash -c '
  . "$1" candidate all
  sudo() { [ "$1" = docker ] && [ "$2" = inspect ] && printf healthy; }
  SERVER_CONTAINER=fixture
  IMAGE=stage-image
  SERVER_STAGE_IMAGE=wrong-image
  verify_server_install && exit 1
  SERVER_STAGE_IMAGE=stage-image
  verify_server_install
' bash "$ROOT/scenarios/run-installed-scenarios.sh" 2>&1)
if [ "$?" = 0 ]; then
  ok 'the Docker install proof compares the stage image before accepting its health'
else
  bad "the Docker install proof does not reject an image other than the stage's ($POOL_OUTPUT)"
fi
POOL_NATIVE_ROOT=$TMP/pooled-native-proof
POOL_OUTPUT=$(GODSPEED_SCENARIO_RESULTS="$POOL_RESULTS" GODSPEED_SCENARIO_POOL_WORK="$TMP/pooled-native-proof-work" POOL_NATIVE_ROOT="$POOL_NATIVE_ROOT" bash -c '
  . "$1" candidate all
  NATIVE_ROOT=$POOL_NATIVE_ROOT
  PRODUCT=runtime ENGINE=engine
  mkdir -p "$NATIVE_ROOT/.godspeed/integrated-runtime"
  printf "runtime\\n" >"$NATIVE_ROOT/.godspeed/integrated-runtime/version"
  printf "retained stage\\n" >"$NATIVE_ROOT/.godspeed/stage.json"
  printf "kit-bootstrap/%s/setup-godspeed.sh\\nKB_BRANCH=%s\\nGODSPEED_STARTER_REF=%s\\n" "$ENGINE" "$ENGINE" "$PRODUCT" >"$WORK/native-install-trace.log"
  curl() {
    case "$*" in
      *stage.json*) printf "expected stage\\n" >"${!#}" ;;
      *health*) return 0 ;;
      *) return 1 ;;
    esac
  }
  verify_native_install && exit 1
  printf "expected stage\\n" >"$NATIVE_ROOT/.godspeed/stage.json"
  verify_native_install
' bash "$ROOT/scenarios/run-installed-scenarios.sh" 2>&1)
if [ "$?" = 0 ]; then
  ok 'the native install proof rejects a retained stage file different from the staged one'
else
  bad "the native install proof does not reject a retained stage file different from the staged one ($POOL_OUTPUT)"
fi
if grep -q 'run_both_systems' "$ROOT/scenarios/run-installed-scenarios.sh" && \
  ! grep -q 'run_script workouts-from-hevy workouts-from-hevy.sh both' "$ROOT/scenarios/run-installed-scenarios.sh" && \
  grep -q 'server_install; server_hevy_url' "$ROOT/scenarios/workouts-from-hevy.sh" && \
  grep -q 'install_the_stage_line "$EVIDENCE/install.log"' "$ROOT/scenarios/workouts-from-hevy.sh"; then
  ok 'catalog-owned cross-system proofs join Docker and native phases without a second scenario run'
else
  bad 'a cross-system proof can still run both pooled sequences independently'
fi
if grep -q 'GODSPEED_SCENARIO_REUSE_INSTALL= install_the_stage_line' "$ROOT/scenarios/settings-on-install.sh"; then
  ok 'the owner-setting proof reruns the installer after the pooled observation'
else
  bad 'the owner-setting proof reuses the install when it must rerun the installer'
fi

# =============================================================== 1. settings-on-install
# A settings file as a wiring leaves it: Hermes' own keys, and the five of ticket 1.
settings_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  cat >"$folder/config-after-install.yaml" <<'YAML'
_config_version: 44
memory:
  memory_enabled: false
streaming:
  enabled: true
compression:
  threshold_tokens: 100000
display:
  streaming: false
  interim_assistant_messages: true
  long_running_notifications: true
  platforms:
    telegram:
      streaming: true
      interim_assistant_messages: false
      long_running_notifications: false
cron:
  provider: godspeed_notebook
  script_timeout_seconds: 9000
YAML
  sed 's/threshold_tokens: 100000/threshold_tokens: 150000/' \
    "$folder/config-after-install.yaml" >"$folder/config-after-owner-change.yaml"
}

section settings-on-install
S=$TMP/settings
settings_good "$S/good"
passes "a fresh install with the five values, and the owner's 150000 after the line ran again" \
  settings-on-install "$S/good" "the owner's own 150000 was still there"

copy "$S/good" "$S/no-file"
rm "$S/no-file/config-after-install.yaml"
refuses "a run that kept no settings file at all" settings-on-install "$S/no-file" \
  "config-after-install.yaml is not in what the scenario kept"

copy "$S/good" "$S/not-streaming"
sed -i 's/^  enabled: true$/  enabled: false/' "$S/not-streaming/config-after-install.yaml"
refuses "an install that left streaming off" settings-on-install "$S/not-streaming" \
  "streaming.enabled is false"

copy "$S/good" "$S/no-threshold"
sed -i '/^compression:$/,+1d' "$S/no-threshold/config-after-install.yaml"
refuses "an install that wrote no summarising threshold" settings-on-install "$S/no-threshold" \
  "compression.threshold_tokens is not in"

copy "$S/good" "$S/talks-back"
sed -i 's/^      interim_assistant_messages: false$/      interim_assistant_messages: true/' \
  "$S/talks-back/config-after-install.yaml"
refuses "an install that left the \"let me check\" sentences on" settings-on-install "$S/talks-back" \
  "display.platforms.telegram.interim_assistant_messages is true"

copy "$S/good" "$S/overwritten"
sed -i 's/^  threshold_tokens: 150000$/  threshold_tokens: 100000/' \
  "$S/overwritten/config-after-owner-change.yaml"
refuses "a second run that overwrote the owner's own 150000" settings-on-install "$S/overwritten" \
  "compression.threshold_tokens is 100000"

copy "$S/good" "$S/lost-a-key"
sed -i 's/^      streaming: true$/      streaming: false/' \
  "$S/lost-a-key/config-after-owner-change.yaml"
refuses "a second run that switched Telegram's live draft off again" settings-on-install "$S/lost-a-key" \
  "display.platforms.telegram.streaming is false"

# ======================================================================= 2. night-tidy
night_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  cat >"$folder/summarised-log" <<'LOG'
2026-10-27 01:30:01 UTC chat scenario-chat-1: last prompt 174000 tokens, last message 60 min ago, open leases 0
2026-10-27 01:32:52 UTC summarised in 171 s: status compressed, messages 320 -> 20, about 174000 -> 45000 tokens
LOG
  printf '0\n' >"$folder/summarised-exit"
  : >"$folder/summarised-said"
  printf '{"entry_json":"{\\"session_id\\":\\"scenario-chat-1\\"}","scope":"/home/runner/hermes/sessions","session_key":"agent:main:telegram:dm:4242"}\n' \
    >"$folder/routing-before.txt"
  cp "$folder/routing-before.txt" "$folder/routing-after.txt"
  printf '{"id":"scenario-other-2","model_config":"{}"}\n{"content":"a message of the second conversation","session_id":"scenario-other-2"}\n' \
    >"$folder/other-before.txt"
  cp "$folder/other-before.txt" "$folder/other-after.txt"
  printf 'messages=320 tokens=174000\n' >"$folder/chat-before.txt"
  printf 'messages=20 tokens=none\n' >"$folder/chat-after.txt"
  printf '2026-10-27 01:30:02 UTC chat scenario-chat-1: last prompt 174000 tokens, last message 5 min ago, open leases 0\n2026-10-27 01:30:02 UTC skip: in use (quiet for less than 30 min)\n' \
    >"$folder/in-use-log"
  printf '0\n' >"$folder/in-use-exit"
  printf "Resume opened 'a-conversation-of-somebody-else', not 'scenario-chat-1'; stopping.\n" \
    >"$folder/wrong-resume-log"
  printf '1\n' >"$folder/wrong-resume-exit"
  printf '[{"method":"session.resume","params":{"session_id":"scenario-chat-1"}}]' \
    >"$folder/wrong-resume-asked.json"
  printf 'messages=20 tokens=174000\n' >"$folder/wrong-resume-chat-before.txt"
  cp "$folder/wrong-resume-chat-before.txt" "$folder/wrong-resume-chat-after.txt"
}

section night-tidy
N=$TMP/night
night_good "$N/good"
passes "a summarised chat, a second conversation left alone, a chat in use skipped, a wrong resume stopped" \
  night-tidy "$N/good" "320 messages and about 174000 tokens to 20"

copy "$N/good" "$N/no-log"
rm "$N/no-log/summarised-log"
refuses "a run that kept no log of the summary" night-tidy "$N/no-log" \
  "summarised-log is not in what the scenario kept"

copy "$N/good" "$N/failed"
printf '1\n' >"$N/failed/summarised-exit"
refuses "a routine that ended in a failure" night-tidy "$N/failed" \
  "the routine ended 1 on the long chat"

copy "$N/good" "$N/said-something"
printf 'I have tidied up your chat.\n' >"$N/said-something/summarised-said"
refuses "a routine that said something to the person" night-tidy "$N/said-something" \
  "the routine said something to the person"

copy "$N/good" "$N/nothing-shorter"
sed -i 's/messages 320 -> 20/messages 320 -> 320/' "$N/nothing-shorter/summarised-log"
refuses "a summary that shortened nothing" night-tidy "$N/nothing-shorter" \
  "nothing was shortened"

copy "$N/good" "$N/routing-moved"
printf '{"entry_json":"{\\"session_id\\":\\"somewhere-else\\"}","scope":"/home/runner/hermes/sessions","session_key":"agent:main:telegram:dm:4242"}\n' \
  >"$N/routing-moved/routing-after.txt"
refuses "a run after which the chat is routed elsewhere" night-tidy "$N/routing-moved" \
  "the gateway's routing table is not the same"

copy "$N/good" "$N/other-touched"
printf '{"id":"scenario-other-2","model_config":"{}"}\n' >"$N/other-touched/other-after.txt"
refuses "a run that changed the second stored conversation" night-tidy "$N/other-touched" \
  "the second stored conversation is not byte-for-byte the same"

copy "$N/good" "$N/not-skipped"
printf '2026-10-27 01:30:02 UTC summarised in 90 s: status compressed, messages 20 -> 5, about 70000 -> 20000 tokens\n' \
  >"$N/not-skipped/in-use-log"
refuses "a chat five minutes old that was summarised anyway" night-tidy "$N/not-skipped" \
  "did not skip a chat whose last message is five minutes old"

copy "$N/good" "$N/compressed-anyway"
printf '[{"method":"session.resume","params":{"session_id":"scenario-chat-1"}},{"method":"session.compress","params":{"session_id":"live-1"}}]' \
  >"$N/compressed-anyway/wrong-resume-asked.json"
printf '0\n' >"$N/compressed-anyway/wrong-resume-exit"
refuses "a wrong resume that was followed by a summary" night-tidy "$N/compressed-anyway" \
  "a resume naming another conversation left the routine at exit 0"

# =========================================================================== 3. voice
voice_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  cat >"$folder/may-status.json" <<'JSON'
{
  "available": true,
  "voice": {"service": "elevenlabs", "voice_id": "21m00Tcm4TlvDq8ikWAM", "model": "eleven_v4_turbo"},
  "key": true,
  "chats": {"voice_only": 1, "all": 0, "off": 0},
  "transcribe": {"service": "elevenlabs", "model": "scribe_v2", "words": null},
  "failing": null
}
JSON
  cat >"$folder/may-config.yaml" <<'YAML'
stt:
  provider: "elevenlabs"
  elevenlabs:
    model_id: "scribe_v2"
tts:
  provider: "godspeed-elevenlabs"
  providers:
    godspeed-elevenlabs:
      type: command
      command: "'/node' '/elevenlabs-voice.mjs' --voice {voice} --model {model} --stability 0.5 --similarity 0.75 --style 0 --keys '/hermes/.env' --state '/.godspeed' {input_path} {output_path}"
      voice: "21m00Tcm4TlvDq8ikWAM"
      model: "eleven_v4_turbo"
      format: ogg
YAML
  printf 'Please answer this voice note with a short spoken reply.\n' >"$folder/may-transcript.txt"
  cat >"$folder/may-transcription-call.json" <<'JSON'
{
  "function": "tools.transcription_cloud._transcribe_elevenlabs",
  "arguments": ["api_key", "audio_path", "model_id"],
  "model": "scribe_v2",
  "model_key": "stt.elevenlabs.model_id",
  "provider": "elevenlabs"
}
JSON
  {
    printf 'OggS'
    head -c 2000 /dev/zero | tr '\0' 'a'
  } >"$folder/may-answer.ogg"
  printf 'Yes. Here is your short spoken reply.\n' >"$folder/may-answer-text.txt"
  printf "'/node' '/elevenlabs-voice.mjs' --voice 21m00Tcm4TlvDq8ikWAM --model eleven_v4_turbo --stability 0.5 '/text' '/sound.ogg'\n" \
    >"$folder/may-spoken-command.txt"
  cat >"$folder/maynot-status.json" <<'JSON'
{
  "available": true,
  "voice": {"service": "elevenlabs", "voice_id": "21m00Tcm4TlvDq8ikWAM", "model": "eleven_v4_turbo"},
  "key": true,
  "transcribe": {"service": "local", "model": null, "words": "Your ElevenLabs key may not transcribe: allow it Speech to Text on the ElevenLabs page for API keys and save it again."},
  "failing": null
}
JSON
  cat >"$folder/maynot-config.yaml" <<'YAML'
tts:
  provider: "godspeed-elevenlabs"
  providers:
    godspeed-elevenlabs:
      model: "eleven_v4_turbo"
YAML
}

section voice
V=$TMP/voice
voice_good "$V/good"
passes "a key that may transcribe, a spoken answer in eleven_v4_turbo, and a key that may not" \
  voice "$V/good" "understood by ElevenLabs Scribe"

copy "$V/good" "$V/no-transcript"
rm "$V/no-transcript/may-transcript.txt"
refuses "a run that kept no transcript" voice "$V/no-transcript" \
  "may-transcript.txt is not in what the scenario kept"

copy "$V/good" "$V/stayed-local"
sed -i 's/"service": "elevenlabs", "model": "scribe_v2"/"service": "local", "model": null/' \
  "$V/stayed-local/may-status.json"
refuses "a key that may transcribe which was never used for it" voice "$V/stayed-local" \
  "transcribe.service is 'local'"

copy "$V/good" "$V/other-words"
printf 'Something else entirely.\n' >"$V/other-words/may-transcript.txt"
refuses "a transcript that is not the recording's words" voice "$V/other-words" \
  "of the recording's words, fewer than"

copy "$V/good" "$V/slow-model"
sed -i 's/--model eleven_v4_turbo/--model eleven_v3/' "$V/slow-model/may-spoken-command.txt"
refuses "a spoken answer asked for in the slower model" voice "$V/slow-model" \
  "not asked for in eleven_v4_turbo"

copy "$V/good" "$V/no-sound"
printf '<html>not a recording</html>' >"$V/no-sound/may-answer.ogg"
refuses "an answer that came back as something other than a recording" voice "$V/no-sound" \
  "is no Ogg recording"

copy "$V/good" "$V/left-behind"
cat >"$V/left-behind/maynot-config.yaml" <<'YAML'
stt:
  provider: "elevenlabs"
  elevenlabs:
    model_id: "scribe_v2"
YAML
refuses "a refused key that left ElevenLabs transcribing anyway" voice "$V/left-behind" \
  "stt.provider is still in"

copy "$V/good" "$V/said-twice"
sed -i 's/save it again."/save it again. Allow the key Speech to Text."/' "$V/said-twice/maynot-status.json"
refuses "a page that names the missing permission twice" voice "$V/said-twice" \
  "names the missing Speech to Text permission 2 times"

# ======================================================= 4. update-keeps-everything
NEW=1111111111111111111111111111111111111111
OLD=2222222222222222222222222222222222222222
ENGINE=3333333333333333333333333333333333333333

update_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  printf '%s\n' "$OLD" >"$folder/version-before"
  printf '%s\n' "$NEW" >"$folder/version-after"
  printf '{\n  "version": "2.0.0-beta.8",\n  "productCommit": "%s",\n  "kitBootstrap": {\n    "unixEngineCommit": "%s"\n  }\n}\n' \
    "$NEW" "$ENGINE" >"$folder/stage.json"
  cp "$folder/stage.json" "$folder/kept-stage.json"
  printf '+ curl -fsSL https://raw.githubusercontent.com/x/kit-bootstrap/%s/setup-godspeed.sh\n+ KB_BRANCH=%s\n+ GODSPEED_STARTER_REF=%s\n' \
    "$ENGINE" "$ENGINE" "$NEW" >"$folder/trace-2.log"
  printf 'The download of 2.0.0-beta.8 matched the checksum its release publishes.\nGodspeed Mission Control is now 2.0.0-beta.8. Everything of yours was kept.\n' \
    >"$folder/update-said.txt"
  printf '{"code":202,"started":true}\n' >"$folder/button-said.json"
  printf '{"state":"updated","from":"2.0.0-beta.8","to":"2.0.0-beta.8","message":"Updated to 2.0.0-beta.8."}\n' \
    >"$folder/button-status.json"
  sed 's/"2.0.0-beta.8"/"2.0.0-beta.8.handover"/' "$folder/stage.json" >"$folder/button-kept-stage.json"
  printf '2.0.0-beta.8.handover\n' >"$folder/button-version.txt"
  printf '["goals","the-first-goal"]\n["notes","scenario-four"]\n["settings","installation"]\n' >"$folder/records-before.txt"
  printf '["goals","the-first-goal"]\n["notes","scenario-four"]\n["settings","installation"]\n' \
    >"$folder/records-after.txt"
  printf '{"records":[{"type":"notes","id":"scenario-four","content":"A note the owner wrote before the update"}]}\n' \
    >"$folder/export-after.json"
  printf '150000\n' >"$folder/owner-setting-before.txt"
  printf '150000\n' >"$folder/owner-setting-after.txt"
  printf '{"id":"scenario-chat-1"}\n{"content":"a message of the chat history","session_id":"scenario-chat-1"}\n' \
    >"$folder/chat-before.txt"
  cp "$folder/chat-before.txt" "$folder/chat-after.txt"
  printf '{"configured":true}\n' >"$folder/setup.json"
  printf 'Goal research\nThe day ahead\nNight chat tidy-up\n' >"$folder/routines-after.txt"
  printf '200\n' >"$folder/health.txt"
}

section update-keeps-everything
U=$TMP/update
update_good "$U/good"
passes "an update onto the stage's commits that kept the records, the setting and the chat, and made one night routine" \
  update-keeps-everything "$U/good" "one \"Night chat tidy-up\""

copy "$U/good" "$U/no-version"
rm "$U/no-version/version-after"
refuses "a run that kept no version after the update" update-keeps-everything "$U/no-version" \
  "version-after is not in what the scenario kept"

copy "$U/good" "$U/old-version"
printf '%s\n' "$OLD" >"$U/old-version/version-after"
refuses "a machine still on the version it started from" update-keeps-everything "$U/old-version" \
  "after the update, and the stage names"

copy "$U/good" "$U/wrong-engine"
sed -i 's/KB_BRANCH=3333333333333333333333333333333333333333/KB_BRANCH=4444444444444444444444444444444444444444/' \
  "$U/wrong-engine/trace-2.log"
refuses "an update that ran another kit-bootstrap than the stage's" update-keeps-everything "$U/wrong-engine" \
  "did not run kit-bootstrap"

copy "$U/good" "$U/unchecked"
sed -i '/matched the checksum/d' "$U/unchecked/update-said.txt"
refuses "an update whose download the command did not check" update-keeps-everything "$U/unchecked" \
  "the command did not verify the download"

copy "$U/good" "$U/command-elsewhere"
sed -i 's/is now 2.0.0-beta.8\./is now 2.0.0-beta.7./' "$U/command-elsewhere/update-said.txt"
refuses "a command that updated to another version than the stage's" update-keeps-everything "$U/command-elsewhere" \
  "did not say it brought the machine to 2.0.0-beta.8"

copy "$U/good" "$U/button-failed"
sed -i 's/"updated"/"failed"/' "$U/button-failed/button-status.json"
refuses "an Update now whose update failed" update-keeps-everything "$U/button-failed" \
  "Update now did not finish: the update it started ended failed"

copy "$U/good" "$U/button-not-taken"
cp "$U/good/stage.json" "$U/button-not-taken/button-kept-stage.json"
refuses "an Update now after which the newer release's stage file is not kept" update-keeps-everything "$U/button-not-taken" \
  "not the newer release's 2.0.0-beta.8.handover"

copy "$U/good" "$U/no-button-version"
rm "$U/no-button-version/button-version.txt"
refuses "a run that kept no stand-in version for Update now" update-keeps-everything "$U/no-button-version" \
  "button-version.txt names no stand-in version"

copy "$U/good" "$U/button-not-newer"
printf '2.0.0-beta.7.handover\n' >"$U/button-not-newer/button-version.txt"
sed -i 's/"2.0.0-beta.8.handover"/"2.0.0-beta.7.handover"/' "$U/button-not-newer/button-kept-stage.json"
refuses "a stand-in release no newer than the stage" update-keeps-everything "$U/button-not-newer" \
  "the stand-in release 2.0.0-beta.7.handover is not newer than the stage's 2.0.0-beta.8"

copy "$U/good" "$U/record-gone"
printf '["settings","installation"]\n' >"$U/record-gone/records-after.txt"
refuses "an update that lost a notebook record" update-keeps-everything "$U/record-gone" \
  "notebook records of the owner's are gone"

copy "$U/good" "$U/no-setup"
rm "$U/no-setup/setup.json"
refuses "a run that kept no proof that the first goal configured the install" update-keeps-everything "$U/no-setup" \
  "setup.json is not in what the scenario kept"

copy "$U/good" "$U/setup-failed"
printf '{"configured":false}\n' >"$U/setup-failed/setup.json"
refuses "a first goal that did not configure the install" update-keeps-everything "$U/setup-failed" \
  "did not say the install was configured"

copy "$U/good" "$U/setting-gone"
printf '100000\n' >"$U/setting-gone/owner-setting-after.txt"
refuses "an update that overwrote the owner's own setting" update-keeps-everything "$U/setting-gone" \
  "the owner's own setting is 100000 after the update"

copy "$U/good" "$U/chat-gone"
printf '{"id":"scenario-chat-1"}\n' >"$U/chat-gone/chat-after.txt"
refuses "an update that lost the chat history" update-keeps-everything "$U/chat-gone" \
  "the chat history is not the same"

copy "$U/good" "$U/no-tidy"
printf 'Goal research\n' >"$U/no-tidy/routines-after.txt"
refuses "an update that did not restore the night routine" update-keeps-everything "$U/no-tidy" \
  "0 times after the update, not the one this release makes"

copy "$U/good" "$U/two-tidies"
printf 'Goal research\nNight chat tidy-up\nNight chat tidy-up\n' >"$U/two-tidies/routines-after.txt"
refuses "an update that made the night routine twice" update-keeps-everything "$U/two-tidies" \
  "2 times after the update, not the one this release makes"

copy "$U/good" "$U/silent"
printf '000\n' >"$U/silent/health.txt"
refuses "a notebook that does not answer after the update" update-keeps-everything "$U/silent" \
  "answered 000 on its own address"

# ================================================ server-update-keeps-everything (#456)
SERVER_OLD=ghcr.io/michaelzelbel/godspeed-mission-control@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
SERVER_NEW=ghcr.io/michaelzelbel/godspeed-mission-control@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
server_update_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  printf '{"version":"2.0.0-beta.21","serverEditions":{"server":{"image":"%s"}}}\n' "$SERVER_NEW" >"$folder/stage.json"
  printf '%s\n' "$SERVER_OLD" >"$folder/image-before"
  printf '%s\n' "$SERVER_NEW" >"$folder/image-after"
  printf '%s\n' "$SERVER_NEW" >"$folder/image-again"
  printf '%s\n' "$SERVER_NEW" >"$folder/container-image.txt"
  printf 'healthy\n' >"$folder/health.txt"
  printf '2.0.0-beta.21\n' >"$folder/version.txt"
  printf 'Updating Godspeed Mission Control to 2.0.0-beta.21.\nThe download of 2.0.0-beta.21 matched the checksum its release publishes.\n' >"$folder/update-said.txt"
  printf 'You have the newest version, 2.0.0-beta.21. Nothing was changed.\n' >"$folder/again-said.txt"
  printf '{"data":[{"id":"g1","title":"Keep the server scenario ready","status":"active"}]}\n' >"$folder/goals-before.json"
  cp "$folder/goals-before.json" "$folder/goals-after.json"
}

section server-update-keeps-everything
SU=$TMP/server-update
server_update_good "$SU/good"
passes "a server updated to the stage's image from a checked download, healthy, with the owner's goal, and a second run that changed nothing" \
  server-update-keeps-everything "$SU/good" "the command run again changed nothing"

copy "$SU/good" "$SU/already"
printf '%s\n' "$SERVER_NEW" >"$SU/already/image-before"
refuses "a public server that already ran the stage's image" server-update-keeps-everything "$SU/already" \
  "so there was nothing to update"

copy "$SU/good" "$SU/unchecked"
sed -i '/matched the checksum/d' "$SU/unchecked/update-said.txt"
refuses "an update whose download was not checked" server-update-keeps-everything "$SU/unchecked" \
  "it did not verify the download"

copy "$SU/good" "$SU/old-image"
printf '%s\n' "$SERVER_OLD" >"$SU/old-image/image-after"
refuses "a server whose settings still name the old image" server-update-keeps-everything "$SU/old-image" \
  "after the update, and the stage names"

copy "$SU/good" "$SU/old-container"
printf '%s\n' "$SERVER_OLD" >"$SU/old-container/container-image.txt"
refuses "a server whose running container is the old one" server-update-keeps-everything "$SU/old-container" \
  "the running container was made from"

copy "$SU/good" "$SU/unhealthy"
printf 'unhealthy\n' >"$SU/unhealthy/health.txt"
refuses "a server that is not healthy after the update" server-update-keeps-everything "$SU/unhealthy" \
  "is unhealthy after the update, not healthy"

copy "$SU/good" "$SU/no-version"
printf 'none\n' >"$SU/no-version/version.txt"
refuses "a server that does not say which version it runs" server-update-keeps-everything "$SU/no-version" \
  "the server says it runs none after the update"

copy "$SU/good" "$SU/goal-gone"
printf '{"data":[]}\n' >"$SU/goal-gone/goals-after.json"
refuses "an update that lost the owner's goal" server-update-keeps-everything "$SU/goal-gone" \
  "the owner's first goal is gone"

copy "$SU/good" "$SU/again-changed"
printf 'Updating Godspeed Mission Control to 2.0.0-beta.21.\n' >"$SU/again-changed/again-said.txt"
refuses "a second run that did not say the newest version is installed" server-update-keeps-everything "$SU/again-changed" \
  "did not say 2.0.0-beta.21 is the newest version"

copy "$SU/good" "$SU/again-image"
printf '%s\n' "$SERVER_OLD" >"$SU/again-image/image-again"
refuses "a second run that changed the image" server-update-keeps-everything "$SU/again-image" \
  "godspeed-update run again changed the server image"

# ================================================================== the assistant's own home
# Where the acting parts look for the assistant's settings and chat store: the home the install
# recorded in .godspeed/assistant.json (scenario-lib.sh, assistant_home), never a folder named by
# hand. Until 27 October 2026 they named .godspeed/integrated-runtime/hermes, which only an install
# beside another assistant makes, and all four failed on a stranger's machine.
section "the assistant's home"
H=$TMP/home
home_of() { # <state folder>: what assistant_home makes of it, its last line and its code
  OUT=$(env -u NODE SCENARIO=home STATE=$1 bash -c '. "$0" && assistant_home && printf "%s\n" "$HERMES"' \
    "$ROOT/scenarios/scenario-lib.sh" 2>/dev/null)
  CODE=$?
  OUT=$(printf '%s\n' "$OUT" | tail -n 1)
}
mkdir -p "$H/recorded/state" "$H/recorded/.hermes"
printf '{"verified":true,"executable":"/usr/local/bin/hermes","home":"%s"}\n' "$H/recorded/.hermes" \
  >"$H/recorded/state/assistant.json"
home_of "$H/recorded/state"
if [ "$CODE" = 0 ] && [ "$OUT" = "$H/recorded/.hermes" ]; then
  ok "the assistant's home is the one the install recorded"
else
  bad "the assistant's home is not the one the install recorded (exit $CODE: $OUT)"
fi
mkdir -p "$H/none/state"
home_of "$H/none/state"
case "$CODE $OUT" in
  "1 FAIL home: the install recorded no home for its assistant"*) ok "an install that recorded no home is one FAIL line" ;;
  *) bad "an install that recorded no home was not one FAIL line (exit $CODE: $OUT)" ;;
esac
mkdir -p "$H/gone/state"
printf '{"verified":true,"home":"%s"}\n' "$H/gone/.hermes" >"$H/gone/state/assistant.json"
home_of "$H/gone/state"
case "$CODE $OUT" in
  "1 FAIL home: "*"there is no such folder") ok "a recorded home that is not there is one FAIL line" ;;
  *) bad "a recorded home that is not there was not one FAIL line (exit $CODE: $OUT)" ;;
esac

# ======================================================================= the assistant's chat store
# night-tidy-chat.mjs seeds a chat beside the conversation the assistant kept first, with that
# conversation's rows as its template. This store has the two parts of the assistant's own shape that
# made that fail on 27 October 2026: a title no two conversations may share, and messages that may
# not lose their conversation (node:sqlite keeps foreign keys on).
section "the assistant's chat store"
C=$TMP/chat
mkdir -p "$C/home"
sql() { # <sql>: one value out of the store
  node --input-type=module -e '
import {DatabaseSync} from "node:sqlite";
const db=new DatabaseSync(process.argv[1]);
const [statement,...more]=process.argv[2].split(";").map(s=>s.trim()).filter(Boolean).reverse();
for(const s of more.reverse())db.exec(s);
const row=db.prepare(statement).get();process.stdout.write(row?String(Object.values(row)[0]):"");
' "$C/home/state.db" "$1" 2>/dev/null
}
sql "create table sessions(id text primary key, source text not null, title text, model_config text,
  parent_session_id text references sessions(id), started_at real not null);
create unique index idx_sessions_title_unique on sessions(title) where title is not null;
create table messages(id integer primary key autoincrement, session_id text not null references sessions(id),
  role text not null, content text, timestamp real not null);
insert into sessions(id, source, title, started_at) values ('first', 'cli', 'Hello', 1761559800);
insert into messages(session_id, role, content, timestamp) values ('first', 'user', 'Reply with the single word Hello.', 1761559800);
select count(*) from sessions" >/dev/null
if node "$ROOT/scenarios/night-tidy-chat.mjs" --home "$C/home" seed >/dev/null 2>&1; then
  ok "a chat is seeded beside a titled conversation of the assistant's own"
else
  bad "a chat could not be seeded beside a titled conversation of the assistant's own"
fi
counted=$(node "$ROOT/scenarios/night-tidy-chat.mjs" --home "$C/home" count --session scenario-chat-1 2>/dev/null)
if [ "$counted" = "messages=40 tokens=174000" ]; then
  ok "the seeded chat holds its 40 messages and its size"
else
  bad "the seeded chat holds $counted, not messages=40 tokens=174000"
fi
if [ "$(sql "select source from sessions where id = 'scenario-chat-1'")" = telegram ]; then
  ok "the seeded chat is a chat app's chat, not the terminal conversation it took its shape from"
else
  bad "the seeded chat says it is $(sql "select source from sessions where id = 'scenario-chat-1'"), not telegram"
fi
if [ "$(sql "select count(*) from sessions where id = 'first' and title = 'Hello'")" = 1 ]; then
  ok "the assistant's own conversation is still there, with its title"
else
  bad "the assistant's own conversation is gone or lost its title after the seed"
fi

# ============================================== 5. reminder-closed-elsewhere (2.0.0-beta.12, 1)
# A pair of computers joined each of the two ways, a reminder closed on the second one, and a log of
# every git call with the step it was made in.
closed_elsewhere_good() { # <folder>
  local folder=$1 mode
  rm -rf "$folder"
  mkdir -p "$folder"
  {
    printf 'slug\tpassport-renewal\n'
    printf 'title\tRenew my passport\n'
    printf 'evidence\tI posted it at the town hall, receipt 4711\n'
  } >"$folder/what.txt"
  # Git was run while the two were set up and in the sync rounds, and in no step of the scenario's.
  {
    for mode in connected folder; do
      printf '%s-join\tinit -q --bare --initial-branch=main\n' "$mode"
      printf '%s-join\tclone -q https://github.com/godspeed-scenario-stand-in/stand-in-abcd1234.git\n' "$mode"
      printf '%s-sync-a-1\tfetch origin main\n' "$mode"
      printf '%s-sync-b-1\tfetch origin main\n' "$mode"
      printf '%s-sync-b-2\tpush origin main\n' "$mode"
      printf '%s-sync-a-2\tfetch origin main\n' "$mode"
    done
  } >"$folder/git-calls.txt"
  printf '{"enabled":true}\n' >"$folder/connected-sync-config.json"
  printf '{"enabled":true,"repository":"folder","paths":["notebook"]}\n' >"$folder/folder-sync-config.json"
  # What the notebook answered when the folder pair joined: the address it read back is a
  # GitHub one, which is the whole point of the stand-in that pair joins through.
  printf '{"enabled":true,"repository":"folder","paths":["notebook"],"remote":"git@github.com:godspeed-scenario-stand-in/stand-in-abcd1234.git"}\n' \
    >"$folder/folder-join.json"
  for mode in connected folder; do
    printf '[{"slug":"passport-renewal","title":"Renew my passport","state":"closed","closedBy":"Timeline/2026-10-30 Done: Renew my passport","closedOn":"2026-10-30"}]\n' \
      >"$folder/$mode-state.json"
    printf 'CLOSED   passport-renewal  (Timeline/2026-10-30 Done: Renew my passport)\n' >"$folder/$mode-state.txt"
    printf 'Nothing needs saying today.\n' >"$folder/$mode-today.txt"
    printf 'Closed passport-renewal (2026-10-30 to 2026-11-20): Timeline/2026-10-30 Done: Renew my passport\n' \
      >"$folder/$mode-closing.txt"
    printf 'closes\tDone: Renew my passport\tyou said so; I posted it at the town hall, receipt 4711\t2026-10-30 Done: Renew my passport.md\n' \
      >"$folder/$mode-closings.txt"
    printf '{"state":"synced","at":"2026-10-30T09:00:00.000Z"}\n{"state":"synced","at":"2026-10-30T09:01:00.000Z"}\n' \
      >"$folder/$mode-rounds.txt"
  done
}

section reminder-closed-elsewhere
E=$TMP/closed-elsewhere
closed_elsewhere_good "$E/good"
passes "a reminder closed on the other computer, both ways of syncing, and no git of the scenario's own" \
  reminder-closed-elsewhere "$E/good" "is closed on the first"

for mode in connected folder; do
  copy "$E/good" "$E/$mode-only"
  case $mode in connected) other=folder ;; folder) other=connected ;; esac
  rm "$E/$mode-only/$other-"*
  case $mode in
    connected) wording='Checked pairs joined the way Settings connects a repository.';;
    folder) wording='Checked pairs joined in folder mode with notebook/ only through git@github.com:';;
  esac
  GODSPEED_SCENARIO_MODES=$mode passes "$mode-only evidence has a verdict for the pair it checked" \
    reminder-closed-elsewhere "$E/$mode-only" "$wording"
done

refuses "a run that kept nothing at all" reminder-closed-elsewhere "$E/never-written" \
  "there is nothing at"

copy "$E/good" "$E/no-what"
printf 'slug\t\n' >"$E/no-what/what.txt"
refuses "a run that kept no word of what it added" reminder-closed-elsewhere "$E/no-what" \
  "what.txt says no reminder"

copy "$E/good" "$E/folder-twice"
cp "$E/folder-twice/folder-sync-config.json" "$E/folder-twice/connected-sync-config.json"
refuses "a pair that was joined in folder mode where Settings' own way was asked for" \
  reminder-closed-elsewhere "$E/folder-twice" "was joined in folder mode"

copy "$E/good" "$E/joined-a-folder"
printf '{"enabled":true,"repository":"folder","paths":["notebook"],"remote":"file:///tmp/github-folder/stand-in-abcd1234.git"}\n' \
  >"$E/joined-a-folder/folder-join.json"
refuses "a folder-mode pair that joined a file:// address and not a GitHub one" \
  reminder-closed-elsewhere "$E/joined-a-folder" "joined the address"

copy "$E/good" "$E/no-address"
rm "$E/no-address/folder-join.json"
refuses "a folder-mode pair that kept no word of the address it joined" \
  reminder-closed-elsewhere "$E/no-address" "folder-join.json is not in what the scenario kept"

copy "$E/good" "$E/folder-pending"
printf '{"state":"pending","at":"2026-10-30T09:00:00.000Z","detail":"Command failed: git fetch --no-tags origin main"}\n' >>"$E/folder-pending/folder-rounds.txt"
refuses "a folder pair whose last sync round answered pending" reminder-closed-elsewhere "$E/folder-pending" \
  'answered "{"state":"pending"'

copy "$E/good" "$E/no-state"
printf '{"not":"a state"}\n' >"$E/no-state/connected-state.json"
refuses "a state that is not what due state --json answers" reminder-closed-elsewhere "$E/no-state" \
  "is not what due state --json answers"

copy "$E/good" "$E/nothing-travelled"
printf '[{"slug":"something-else","state":"open"}]\n' >"$E/nothing-travelled/connected-state.json"
refuses "a first computer whose reminders never heard of it" reminder-closed-elsewhere "$E/nothing-travelled" \
  "do not name passport-renewal at all"

copy "$E/good" "$E/still-open"
printf '[{"slug":"passport-renewal","title":"Renew my passport","state":"open","closedBy":""}]\n' \
  >"$E/still-open/connected-state.json"
refuses "a closing that never reached the first computer" reminder-closed-elsewhere "$E/still-open" \
  'says passport-renewal is "open"'

copy "$E/good" "$E/no-evidence"
printf 'closes\tDone: Renew my passport\tyou said so\t2026-10-30 Done: Renew my passport.md\n' \
  >"$E/no-evidence/connected-closings.txt"
refuses "a closing that came over without the words it was closed with" reminder-closed-elsewhere "$E/no-evidence" \
  "holds no closing carrying the evidence"

copy "$E/good" "$E/still-asking"
printf 'RUNNING OUT  Renew my passport: three days left\n' >"$E/still-asking/connected-today.txt"
refuses "a first computer that still asks about it" reminder-closed-elsewhere "$E/still-asking" \
  "due today still names"

copy "$E/good" "$E/git-in-a-step"
printf 'connected-close-on-b\tcommit -m "the closing"\n' >>"$E/git-in-a-step/git-calls.txt"
refuses "a scenario that ran git itself between the steps" reminder-closed-elsewhere "$E/git-in-a-step" \
  "ran git itself 1 times in the step connected-close-on-b"

copy "$E/good" "$E/no-sync-git"
grep -v 'sync-a-2\|sync-b-2' "$E/good/git-calls.txt" >"$E/no-sync-git/git-calls.txt"
refuses "sync rounds in which git was never used at all" reminder-closed-elsewhere "$E/no-sync-git" \
  "no git call at all was made in the sync rounds"

# ========================================= 6. reminders-move-keeps-everything (2.0.0-beta.12, 2)
# The set of the plan before an update and after it, in a mission control the notebook owns and in
# one that is the owner's own repository.
OLD_COMMIT=5555555555555555555555555555555555555555
NEW_COMMIT=6666666666666666666666666666666666666666
SHA_THREE=3333333333333333333333333333333333333333333333333333333333333333
# The reminders the version before the move wrote as files in due/ (scenario-lib.sh OLD_SET),
# which is what that scenario asks of what a pass kept, and one sha of each that is the same
# every run.
OLD_SET_SLUGS='deadline-only target-only-passed both-dates target-moved repeating-windows dropped-one does-not-read'
fake_sha() { printf '%s' "$1" | sha256sum | cut -d' ' -f1; }

move_good() { # <folder>
  local folder=$1 pass what slug sha path
  rm -rf "$folder"
  mkdir -p "$folder"
  for pass in owned folder; do
    printf '%s\n' "$OLD_COMMIT" >"$folder/$pass-version-before"
    printf '%s\n' "$NEW_COMMIT" >"$folder/$pass-version-after"
    {
      printf 'OPEN     deadline-only\n'
      printf 'OPEN     target-only-passed\n'
      printf 'OPEN     both-dates\n'
      printf 'OPEN     target-moved\n'
      printf 'CLOSED   repeating-windows  (world/events/2026-10-30-repeating-windows-closed.md)\n'
      printf 'DROPPED  dropped-one  (world/events/2026-10-30-dropped-one-dropped.md)\n'
      printf 'NEEDS-A-LOOK does-not-read  (it has no STRIP line, so I cannot tell its dates)\n'
      printf 'OPEN     key-scenario-api-key\n'
    } >"$folder/$pass-state-before.txt"
    printf 'RUNNING OUT  File the VAT return: 30 days left\nAIMING FOR   Buy a present for Anna\n' \
      >"$folder/$pass-list-before.txt"
    printf 'RUNNING OUT  File the VAT return: 30 days left\n' >"$folder/$pass-today-before.txt"
    for what in state list today; do
      cp "$folder/$pass-$what-before.txt" "$folder/$pass-$what-after.txt"
      cp "$folder/$pass-$what-before.txt" "$folder/$pass-$what-second.txt"
    done
    # The old files the move had to take in: one for every reminder the version before the
    # move wrote as a file, and the two closings beside them.
    : >"$folder/$pass-copied.txt"
    for slug in $OLD_SET_SLUGS; do
      printf '%s\tdue/%s.md\n' "$(fake_sha "$slug")" "$slug" >>"$folder/$pass-copied.txt"
    done
    {
      printf '%s\tworld/events/2026-10-30-repeating-windows-closed.md\n' "$(fake_sha closed)"
      printf '%s\tworld/events/2026-10-30-dropped-one-dropped.md\n' "$(fake_sha dropped)"
    } >>"$folder/$pass-copied.txt"
    sort -o "$folder/$pass-copied.txt" "$folder/$pass-copied.txt"
    printf 'nothing yet\n' >"$folder/$pass-fingerprint-after.txt"
    cp "$folder/$pass-fingerprint-after.txt" "$folder/$pass-fingerprint-second.txt"
    # What `due check` said on the second start, as the reminder commands hand it over while a file
    # needs a look: the words of the check itself, and the 1 they refuse with (the program that owns
    # reminders answers 3; both say the same thing and neither is 0).
    {
      printf 'Error:   due/does-not-read.md needs a look: it has no STRIP line, so I cannot tell its dates.\n'
      printf 'Looked at 7 things with a last day. 0 closed themselves, 1 need a look.\n'
    } >"$folder/$pass-check-second.txt"
    printf '1\n' >"$folder/$pass-check-code.txt"
  done
  # Where the notebook owns the files: in the archive, out of due/ - every one of them but the
  # file no version can read, which the move never took in and so never touched.
  : >"$folder/owned-archive.txt"
  : >"$folder/owned-files-after.txt"
  while IFS=$'\t' read -r sha path; do
    if [ "$path" = due/does-not-read.md ]; then
      printf '%s\t%s\n' "$sha" "$path" >>"$folder/owned-files-after.txt"
    else
      printf '%s\tarchives/2026-10-30-due-moved-to-the-notebook/%s\n' "$sha" "$path" >>"$folder/owned-archive.txt"
      printf 'gone\t%s\n' "$path" >>"$folder/owned-files-after.txt"
    fi
  done <"$folder/owned-copied.txt"
  sort -o "$folder/owned-archive.txt" "$folder/owned-archive.txt"
  sort -o "$folder/owned-files-after.txt" "$folder/owned-files-after.txt"
  printf 'README.md\ndoes-not-read.md\n' >"$folder/owned-due-after.txt"
  printf 'not there\n' >"$folder/owned-note.txt"
  printf 'no repository of the owner\n' >"$folder/owned-git-status.txt"
  # Where they are the owner's own repository's: untouched, with the one note beside them.
  cp "$folder/folder-copied.txt" "$folder/folder-files-after.txt"
  {
    printf 'MOVED-TO-THE-NOTEBOOK.txt\nREADME.md\n'
    sed -n 's|^.*\tdue/||p' "$folder/folder-copied.txt"
  } >"$folder/folder-due-after.txt"
  printf 'The reminders now live in the notebook, under Deadlines/.\nNothing here is read any more except to take in a change an older version makes.\n' \
    >"$folder/folder-note.txt"
  printf '?? due/MOVED-TO-THE-NOTEBOOK.txt\n' >"$folder/folder-git-status.txt"
}

section reminders-move-keeps-everything
M=$TMP/move
move_good "$M/good"
passes "an update that kept every reminder, archived the old files and left the owner's own untouched" \
  reminders-move-keeps-everything "$M/good" "a second start changed nothing"

refuses "a run that kept nothing at all" reminders-move-keeps-everything "$M/never-written" \
  "there is nothing at"

copy "$M/good" "$M/no-update"
printf '%s\n' "$OLD_COMMIT" >"$M/no-update/owned-version-after"
refuses "a machine still on the version it started from" reminders-move-keeps-everything "$M/no-update" \
  "no move ever ran"

copy "$M/good" "$M/half-seeded"
grep -v 'repeating-windows\|does-not-read' "$M/good/owned-state-before.txt" >"$M/half-seeded/owned-state-before.txt"
refuses "a pass whose set was never fully seeded" reminders-move-keeps-everything "$M/half-seeded" \
  "the set this scenario has to seed is not in"

copy "$M/good" "$M/state-changed"
printf 'OPEN     deadline-only\n' >"$M/state-changed/owned-state-after.txt"
refuses "an update after which due state says something else" reminders-move-keeps-everything "$M/state-changed" \
  "due state does not print the same bytes"

copy "$M/good" "$M/list-changed"
printf 'RUNNING OUT  File the VAT return: 29 days left\n' >"$M/list-changed/owned-list-after.txt"
refuses "an update after which due list says something else" reminders-move-keeps-everything "$M/list-changed" \
  "due list does not print the same bytes"

copy "$M/good" "$M/today-changed"
printf 'Nothing needs saying today.\n' >"$M/today-changed/owned-today-after.txt"
refuses "an update after which due today says something else" reminders-move-keeps-everything "$M/today-changed" \
  "due today does not print the same bytes"

copy "$M/good" "$M/second-start-talks"
printf 'RUNNING OUT  File the VAT return: 30 days left\nRUNNING OUT  File the VAT return: 30 days left\n' \
  >"$M/second-start-talks/owned-today-second.txt"
refuses "a second start that changed what a person reads" reminders-move-keeps-everything "$M/second-start-talks" \
  "after a second start as after the first"

copy "$M/good" "$M/wrong-archive-name"
sed 's|2026-10-30-due-moved-to-the-notebook|due-files|' "$M/good/owned-archive.txt" >"$M/wrong-archive-name/owned-archive.txt"
refuses "old files archived under a folder not named for the day" reminders-move-keeps-everything "$M/wrong-archive-name" \
  "the plan asks for <date>-due-moved-to-the-notebook"

copy "$M/good" "$M/lost-in-the-move"
grep -v 'repeating-windows-closed' "$M/good/owned-archive.txt" >"$M/lost-in-the-move/owned-archive.txt"
refuses "a closing the move did not keep" reminders-move-keeps-everything "$M/lost-in-the-move" \
  "is not in the archive with the bytes it had"

copy "$M/good" "$M/still-in-the-way"
printf 'README.md\ndeadline-only.md\n' >"$M/still-in-the-way/owned-due-after.txt"
refuses "a move that left the old files in due/ where the notebook owns them" \
  reminders-move-keeps-everything "$M/still-in-the-way" "reminder file(s) after the move"

copy "$M/good" "$M/owner-file-changed"
printf '%s\tdue/deadline-only.md\n' "$SHA_THREE" >"$M/owner-file-changed/folder-files-after.txt"
refuses "a move that rewrote a file the owner's own repository tracks" \
  reminders-move-keeps-everything "$M/owner-file-changed" "changed the owner's own tracked files"

copy "$M/good" "$M/no-note"
printf 'something else entirely\n' >"$M/no-note/folder-note.txt"
refuses "a folder-mode move that left no note saying where the reminders are" \
  reminders-move-keeps-everything "$M/no-note" "does not say that the reminders live in the notebook now"

copy "$M/good" "$M/dirty-repository"
printf '?? due/MOVED-TO-THE-NOTEBOOK.txt\n D due/deadline-only.md\n' >"$M/dirty-repository/folder-git-status.txt"
refuses "a move that left the owner's repository with more to commit than the note" \
  reminders-move-keeps-everything "$M/dirty-repository" "says more about due/ and world/ than the one note"

copy "$M/good" "$M/check-said-nothing"
printf '0\n' >"$M/check-said-nothing/owned-check-code.txt"
refuses "a second start whose check said nothing needed a look" \
  reminders-move-keeps-everything "$M/check-said-nothing" "rightly answers 3 for"

copy "$M/good" "$M/check-named-nothing"
printf 'Looked at 7 things with a last day. 0 closed themselves, 0 need a look.\n' \
  >"$M/check-named-nothing/owned-check-second.txt"
refuses "a second start whose check never said which file needs a look" \
  reminders-move-keeps-everything "$M/check-named-nothing" "never names due/does-not-read.md"

copy "$M/good" "$M/already-moved"
grep 'does-not-read' "$M/good/owned-copied.txt" >"$M/already-moved/owned-copied.txt"
refuses "a start from a version that had already moved the reminders" \
  reminders-move-keeps-everything "$M/already-moved" "was not a version before the move"

copy "$M/good" "$M/read-file-gone"
sed 's|^.*\tdue/does-not-read.md$|gone\tdue/does-not-read.md|' "$M/good/owned-files-after.txt" \
  >"$M/read-file-gone/owned-files-after.txt"
refuses "a move that did not leave the file it cannot read where it was" \
  reminders-move-keeps-everything "$M/read-file-gone" "it is a file it cannot read"

copy "$M/good" "$M/read-file-archived"
grep 'does-not-read' "$M/good/owned-copied.txt" |
  sed 's|\tdue/|\tarchives/2026-10-30-due-moved-to-the-notebook/due/|' >>"$M/read-file-archived/owned-archive.txt"
refuses "a move that put the file it cannot read into the archive" \
  reminders-move-keeps-everything "$M/read-file-archived" "was never taken in"

copy "$M/good" "$M/second-start-writes"
printf 'a file the second start wrote\n' >"$M/second-start-writes/owned-fingerprint-second.txt"
refuses "a second start that changed a file" reminders-move-keeps-everything "$M/second-start-writes" \
  "a second start changed"

# ============================================== 7. two-machines-move-at-once (2.0.0-beta.12, 3)
two_machines_good() { # <folder>
  local folder=$1 computer slug
  rm -rf "$folder"
  mkdir -p "$folder"
  printf 'File the VAT return\nBuy a present for Anna\nSend the tax papers\nBook the dentist\nPay the quarterly rates\nChange the insurance\n' \
    >"$folder/expected-pages.txt"
  printf 'closes\tDone: Pay the quarterly rates\ndrops\tDropped: Change the insurance\n' \
    >"$folder/expected-closings.txt"
  for computer in a b; do
    printf '%s\n' "$OLD_COMMIT" >"$folder/$computer-version-before"
    printf '%s\n' "$NEW_COMMIT" >"$folder/$computer-version-after"
    awk '{print $0"\t"$0".md"}' "$folder/expected-pages.txt" | sort >"$folder/$computer-pages.txt"
    {
      printf 'closes\tDone: Pay the quarterly rates\tthe statement of this quarter shows it\t2026-10-30 Done: Pay the quarterly rates.md\n'
      printf 'drops\tDropped: Change the insurance\tyou said so; I am staying with the old policy\t2026-10-30 Dropped: Change the insurance.md\n'
    } | sort >"$folder/$computer-closings.txt"
    printf 'OPEN     deadline-only\nCLOSED   repeating-windows  (Timeline/2026-10-30 Done: Pay the quarterly rates)\n' \
      >"$folder/$computer-state.txt"
    # The old files that computer held before the update: one for every reminder the version before
    # the move wrote as a file in due/ (scenario-lib.sh OLD_SET), which is what it takes in.
    : >"$folder/$computer-old-files.txt"
    for slug in $OLD_SET_SLUGS; do
      printf 'due/%s.md\n' "$slug" >>"$folder/$computer-old-files.txt"
    done
    sort -o "$folder/$computer-old-files.txt" "$folder/$computer-old-files.txt"
  done
}

section two-machines-move-at-once
W=$TMP/two-machines
two_machines_good "$W/good"
passes "two computers that moved the same reminders at once and hold every one of them exactly once" \
  two-machines-move-at-once "$W/good" "exactly once afterwards"

refuses "a run that kept nothing at all" two-machines-move-at-once "$W/never-written" \
  "there is nothing at"

# A START THAT HAD ALREADY MOVED, which is what this scenario did until #120: on the public version
# `due add` writes a page in the notebook and no file in due/ at all, so the only file left there is
# the hand-written one the scenario writes itself, and neither computer has anything to take in.
copy "$W/good" "$W/already-moved"
printf 'due/does-not-read.md\n' >"$W/already-moved/a-old-files.txt"
cp "$W/already-moved/a-old-files.txt" "$W/already-moved/b-old-files.txt"
refuses "two computers that started from a version which had already moved the reminders" \
  two-machines-move-at-once "$W/already-moved" "did not start on a version before the move"

copy "$W/good" "$W/second-never-got-them"
printf 'due/does-not-read.md\n' >"$W/second-never-got-them/b-old-files.txt"
refuses "a second computer that never got the old files through the sync" \
  two-machines-move-at-once "$W/second-never-got-them" "computer b held no old reminder file"

copy "$W/good" "$W/two-versions-before"
printf '%s\n' "$NEW_COMMIT" >"$W/two-versions-before/b-version-before"
refuses "two computers that never started on one version" two-machines-move-at-once "$W/two-versions-before" \
  "did not start on one version"

copy "$W/good" "$W/two-versions-after"
printf '%s\n' "$OLD_COMMIT" >"$W/two-versions-after/b-version-after"
refuses "two computers that do not run one version after the update" two-machines-move-at-once "$W/two-versions-after" \
  "do not run one version after the update"

copy "$W/good" "$W/no-move"
printf '%s\n' "$OLD_COMMIT" >"$W/no-move/a-version-after"
printf '%s\n' "$OLD_COMMIT" >"$W/no-move/b-version-after"
refuses "two computers that never moved at all" two-machines-move-at-once "$W/no-move" \
  "no move ever ran"

copy "$W/good" "$W/reminder-lost"
grep -v 'Book the dentist' "$W/good/b-pages.txt" >"$W/reminder-lost/b-pages.txt"
refuses "a reminder that is on one computer and not the other" two-machines-move-at-once "$W/reminder-lost" \
  "holds no reminder page for"

copy "$W/good" "$W/reminder-twice"
printf 'Book the dentist\tBook the dentist 2.md\n' >>"$W/reminder-twice/a-pages.txt"
sort -o "$W/reminder-twice/a-pages.txt" "$W/reminder-twice/a-pages.txt"
refuses "a reminder both computers made a page of" two-machines-move-at-once "$W/reminder-twice" \
  "holds 2 reminder pages for"

copy "$W/good" "$W/closing-lost"
grep -v 'Dropped: Change the insurance' "$W/good/b-closings.txt" >"$W/closing-lost/b-closings.txt"
refuses "a closing that did not come through the move on one computer" two-machines-move-at-once "$W/closing-lost" \
  "holds no closing moment for"

copy "$W/good" "$W/closing-twice"
printf 'closes\tDone: Pay the quarterly rates\tthe statement of this quarter shows it\t2026-10-30 Done: Pay the quarterly rates 2.md\n' \
  >>"$W/closing-twice/a-closings.txt"
sort -o "$W/closing-twice/a-closings.txt" "$W/closing-twice/a-closings.txt"
refuses "one closing that became two moments" two-machines-move-at-once "$W/closing-twice" \
  "holds 2 closing moments for"

copy "$W/good" "$W/not-the-same"
sed 's/Done: Pay the quarterly rates\tthe statement/Done: Pay the quarterly rates\tsomething else/' \
  "$W/good/b-closings.txt" >"$W/not-the-same/b-closings.txt"
printf 'closes\tDone: Something only b has\tevidence\t2026-10-30 Done: Something only b has.md\n' \
  >>"$W/not-the-same/b-closings.txt"
sort -o "$W/not-the-same/b-closings.txt" "$W/not-the-same/b-closings.txt"
refuses "two computers that do not hold the same closings" two-machines-move-at-once "$W/not-the-same" \
  "do not hold the same closings"

# ===================================================== 8. late-reminder-file (2.0.0-beta.12, 4)
late_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  {
    printf 'late\tlate-by-another-machine\n'
    printf 'late-title\tRenew the car insurance\n'
    printf 'closed\tdeadline-only\n'
    printf 'closed-title\tFile the VAT return\n'
    printf 'changed\tboth-dates\n'
    printf 'changed-title\tSend the tax papers\n'
    printf 'changed-words\tA line another machine wrote into the old file\n'
    printf 'page-words\tA line the owner wrote into the page\n'
  } >"$folder/what.txt"
  printf 'RUNNING OUT  Renew the car insurance: 25 days left\nAIMING FOR   Send the tax papers\n' \
    >"$folder/late-list.txt"
  printf '[{"slug":"late-by-another-machine","title":"Renew the car insurance","state":"open","closedBy":""}]\n' \
    >"$folder/late-state.json"
  printf '[{"slug":"deadline-only","title":"File the VAT return","state":"closed","closedBy":"Timeline/2026-10-30 Done: File the VAT return"}]\n' \
    >"$folder/closed-state.json"
  {
    printf 'Renew the car insurance\tRenew the car insurance.md\n'
    printf 'Send the tax papers\tSend the tax papers.md\n'
    printf 'File the VAT return\tFile the VAT return.md\n'
  } | sort >"$folder/pages.txt"
  printf 'closes\tDone: File the VAT return\tthe portal says it was filed, another machine saw it\t2026-10-30 Done: File the VAT return.md\n' \
    >"$folder/closings.txt"
  # The notebook's own review queue, where the product keeps the item about a reminder changed
  # in two places: <suggestion type><TAB><status><TAB><title><TAB><what it says>.
  printf 'deadline_both_changed\tpending_review\tA reminder changed in two places: Send the tax papers\tdue/both-dates.md and the page Send the tax papers were both changed since this reminder was copied into the notebook. The version in the notebook is the one being kept.\n' \
    >"$folder/reviews.txt"
  printf 'RUNNING OUT  Renew the car insurance: 25 days left\nAIMING FOR   Send the tax papers\n' \
    >"$folder/changed-list.txt"
  cp "$folder/changed-list.txt" "$folder/second-list.txt"
}

section late-reminder-file
L=$TMP/late
late_good "$L/good"
passes "a late file taken in once, a late closing that closed its reminder, and one review item" \
  late-reminder-file "$L/good" "exactly one review item"

refuses "a run that kept nothing at all" late-reminder-file "$L/never-written" \
  "there is nothing at"

copy "$L/good" "$L/no-what"
printf 'late\t\n' >"$L/no-what/what.txt"
refuses "a run that kept no word of what it wrote" late-reminder-file "$L/no-what" \
  "what.txt names no late reminder"

copy "$L/good" "$L/not-listed"
printf 'AIMING FOR   Send the tax papers\n' >"$L/not-listed/late-list.txt"
refuses "a file written the old way that was never taken in" late-reminder-file "$L/not-listed" \
  "is not in due list on the next run"

copy "$L/good" "$L/listed-twice"
printf 'RUNNING OUT  Renew the car insurance: 25 days left\nRUNNING OUT  Renew the car insurance: 25 days left\n' \
  >"$L/listed-twice/late-list.txt"
refuses "a late file that became two reminders in the list" late-reminder-file "$L/listed-twice" \
  "times on the run after it appeared"

copy "$L/good" "$L/no-state"
printf '{"not":"a state"}\n' >"$L/no-state/late-state.json"
refuses "a late run whose state is no state" late-reminder-file "$L/no-state" \
  "is not what due state --json answers"

copy "$L/good" "$L/unknown-slug"
printf '[{"slug":"something-else","state":"open"}]\n' >"$L/unknown-slug/late-state.json"
refuses "a late file the reminders never name" late-reminder-file "$L/unknown-slug" \
  "do not name late-by-another-machine at all"

copy "$L/good" "$L/two-pages"
printf 'Renew the car insurance\tRenew the car insurance 2.md\n' >>"$L/two-pages/pages.txt"
sort -o "$L/two-pages/pages.txt" "$L/two-pages/pages.txt"
refuses "a late file that became two pages" late-reminder-file "$L/two-pages" \
  "pages for the late reminder"

copy "$L/good" "$L/not-closed"
printf '[{"slug":"deadline-only","title":"File the VAT return","state":"open","closedBy":""}]\n' \
  >"$L/not-closed/closed-state.json"
refuses "a closing written the old way that closed nothing" late-reminder-file "$L/not-closed" \
  "after a closing written the old way named it"

copy "$L/good" "$L/no-review"
: >"$L/no-review/reviews.txt"
refuses "a change on both sides that left nothing for the owner" late-reminder-file "$L/no-review" \
  "reviews.txt is not in what the scenario kept"

copy "$L/good" "$L/two-reviews"
printf 'deadline_both_changed\tpending_review\tA reminder changed in two places: Book the dentist\tdue/target-moved.md and the page Book the dentist were both changed.\n' \
  >>"$L/two-reviews/reviews.txt"
refuses "a change on both sides that left two review items" late-reminder-file "$L/two-reviews" \
  "review items about a reminder changed in two places"

copy "$L/good" "$L/wrong-review"
printf 'deadline_both_changed\tpending_review\tA reminder changed in two places: Buy a present for Anna\tdue/target-only-passed.md and its page were both changed.\n' \
  >"$L/wrong-review/reviews.txt"
refuses "a review item about something else entirely" late-reminder-file "$L/wrong-review" \
  "does not name"

copy "$L/good" "$L/other-kind-only"
printf 'media_conflict\tpending_review\tReview the new imported version of a photo\tTwo machines wrote the same picture.\n' \
  >"$L/other-kind-only/reviews.txt"
refuses "a review queue that holds only an item about something else" late-reminder-file "$L/other-kind-only" \
  "review items about a reminder changed in two places"

copy "$L/good" "$L/changed-twice"
printf 'Send the tax papers\tSend the tax papers 2.md\n' >>"$L/changed-twice/pages.txt"
sort -o "$L/changed-twice/pages.txt" "$L/changed-twice/pages.txt"
refuses "a reminder that changed on both sides and became two pages" late-reminder-file "$L/changed-twice" \
  'pages for "Send the tax papers"'

copy "$L/good" "$L/second-run-differs"
printf 'RUNNING OUT  Renew the car insurance: 25 days left\n' >"$L/second-run-differs/second-list.txt"
refuses "a second run that lists something else" late-reminder-file "$L/second-run-differs" \
  "does not print the same bytes on a second run"

# =================================================== 9. closed-offline-on-both (2.0.0-beta.12, 5)
offline_good() { # <folder>
  local folder=$1 computer
  rm -rf "$folder"
  mkdir -p "$folder"
  {
    printf 'slug\tquarterly-report\n'
    printf 'title\tSend the quarterly report\n'
    printf 'evidence-a\tI sent it from my desk, mail of 09:12\n'
    printf 'evidence-b\tI sent it from the laptop on the train\n'
  } >"$folder/what.txt"
  for computer in a b; do
    printf '[{"slug":"quarterly-report","title":"Send the quarterly report","state":"closed","closedBy":"Timeline/2026-10-30 Done: Send the quarterly report"}]\n' \
      >"$folder/$computer-state.json"
    {
      printf 'closes\tDone: Send the quarterly report\tyou said so; I sent it from my desk, mail of 09:12\t2026-10-30 Done: Send the quarterly report.md\n'
      printf 'closes\tDone: Send the quarterly report\tyou said so; I sent it from the laptop on the train\t2026-10-30 Done: Send the quarterly report 2.md\n'
    } >"$folder/$computer-closings.txt"
    : >"$folder/$computer-reviews.txt"
  done
}

section closed-offline-on-both
O=$TMP/offline
offline_good "$O/good"
passes "one reminder closed on both computers, two moments, and nothing waiting for the owner" \
  closed-offline-on-both "$O/good" "two closing moments"

refuses "a run that kept nothing at all" closed-offline-on-both "$O/never-written" \
  "there is nothing at"

copy "$O/good" "$O/no-what"
printf 'slug\t\n' >"$O/no-what/what.txt"
refuses "a run that kept no word of the two closings" closed-offline-on-both "$O/no-what" \
  "names no reminder and no two evidences"

copy "$O/good" "$O/one-evidence"
sed 's/^evidence-b.*/evidence-b\tI sent it from my desk, mail of 09:12/' "$O/good/what.txt" >"$O/one-evidence/what.txt"
refuses "two closings the scenario could not tell apart" closed-offline-on-both "$O/one-evidence" \
  "closed it with the same words"

copy "$O/good" "$O/no-state"
printf '{"not":"a state"}\n' >"$O/no-state/a-state.json"
refuses "a computer whose state is no state" closed-offline-on-both "$O/no-state" \
  "is not what due state --json answers"

copy "$O/good" "$O/never-arrived"
printf '[{"slug":"something-else","state":"open"}]\n' >"$O/never-arrived/b-state.json"
refuses "a reminder that never reached the second computer" closed-offline-on-both "$O/never-arrived" \
  "does not name quarterly-report at all"

copy "$O/good" "$O/still-open"
printf '[{"slug":"quarterly-report","title":"Send the quarterly report","state":"open","closedBy":""}]\n' \
  >"$O/still-open/b-state.json"
refuses "a computer that still has it open after both closed it" closed-offline-on-both "$O/still-open" \
  'is "open" after both computers closed it'

copy "$O/good" "$O/one-moment"
head -1 "$O/good/a-closings.txt" >"$O/one-moment/a-closings.txt"
refuses "two closings that collapsed into one moment" closed-offline-on-both "$O/one-moment" \
  "closing moments for"

copy "$O/good" "$O/lost-the-first"
sed 's/I sent it from my desk, mail of 09:12/something nobody said/' "$O/good/b-closings.txt" \
  >"$O/lost-the-first/b-closings.txt"
refuses "a closing of the first computer that is nowhere" closed-offline-on-both "$O/lost-the-first" \
  "the closing made on the first computer"

copy "$O/good" "$O/lost-the-second"
sed 's/I sent it from the laptop on the train/something nobody said/' "$O/good/a-closings.txt" \
  >"$O/lost-the-second/a-closings.txt"
refuses "a closing of the second computer that is nowhere" closed-offline-on-both "$O/lost-the-second" \
  "the closing made on the second computer"

copy "$O/good" "$O/no-queue"
rm "$O/no-queue/b-reviews.txt"
refuses "a run that kept no review queue" closed-offline-on-both "$O/no-queue" \
  "kept no review queue for computer b"

copy "$O/good" "$O/conflict-waiting"
printf 'abcd1234\t{"id":"abcd1234","path":"notebook/Timeline/2026-10-30 Done: Send the quarterly report.md","kind":"git"}\n' \
  >"$O/conflict-waiting/a-reviews.txt"
refuses "two closings that left a conflict for the owner" closed-offline-on-both "$O/conflict-waiting" \
  "review item(s) waiting for the owner"

# ==================================================== 10. reminder-from-settings (2.0.0-beta.12, 6)
settings_reminder_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  {
    printf 'title\tPick up the parcel from the post office\n'
    printf 'done-when\tThe parcel is at home.\n'
    printf 'due\t2026-11-01\n'
  } >"$folder/what.txt"
  printf '{"data":{"id":"due-pick-up-the-parcel-from-the-post-office","title":"Pick up the parcel from the post office","native_slug":"pick-up-the-parcel-from-the-post-office"},"error":null}\n' \
    >"$folder/settings-answer.json"
  printf '200\n' >"$folder/settings-code.txt"
  printf 'Pick up the parcel from the post office\tPick up the parcel from the post office.md\n' \
    >"$folder/pages.txt"
  cat >"$folder/page.md" <<'PAGE'
---
title: Pick up the parcel from the post office
done_when: The parcel is at home.
cost_if_missed: It goes back to the sender.
self_check: none
repeats: no
windows:
  - start: 2026-10-30
    deadline: 2026-11-01
---

- 2026-10-30 created, window 2026-10-30 to 2026-11-01
PAGE
  printf 'From your deadline reminders:\nRunning out. Pick up the parcel from the post office: 2 days left\n' \
    >"$folder/reminders.txt"
  printf 'the two commands the 08:00 routine runs (mc-due check, mc-due today)\n' >"$folder/reminders-source.txt"
  printf '{"goals":[],"deadlines":[{"id":"due-pick-up-the-parcel-from-the-post-office","title":"Pick up the parcel from the post office","status":"open","due_at":"2026-11-01T23:59:59Z"}],"jobs":[]}\n' \
    >"$folder/brief-input.json"
  printf 'README.md\n' >"$folder/due-folder.txt"
}

section reminder-from-settings
S6=$TMP/from-settings
settings_reminder_good "$S6/good"
passes "a reminder saved in Settings that is a page, is said at 08:00 and is in the brief's input" \
  reminder-from-settings "$S6/good" "is in the brief's input"

refuses "a run that kept nothing at all" reminder-from-settings "$S6/never-written" \
  "there is nothing at"

copy "$S6/good" "$S6/no-what"
printf 'title\t\n' >"$S6/no-what/what.txt"
refuses "a run that kept no word of what it saved" reminder-from-settings "$S6/no-what" \
  "what.txt names no reminder"

copy "$S6/good" "$S6/refused-code"
printf '500\n' >"$S6/refused-code/settings-code.txt"
refuses "Settings answering with a failure" reminder-from-settings "$S6/refused-code" \
  "Settings answered HTTP 500"

copy "$S6/good" "$S6/refused-reason"
printf '{"data":null,"error":"Say what is true when it is done"}\n' >"$S6/refused-reason/settings-answer.json"
refuses "Settings refusing the reminder in words" reminder-from-settings "$S6/refused-reason" \
  "Settings refused the reminder"

copy "$S6/good" "$S6/no-page"
printf 'Something else\tSomething else.md\n' >"$S6/no-page/pages.txt"
refuses "a reminder Settings kept somewhere other than the notebook" reminder-from-settings "$S6/no-page" \
  "holds no page under Deadlines/"

copy "$S6/good" "$S6/two-pages"
printf 'Pick up the parcel from the post office\tPick up the parcel from the post office 2.md\n' >>"$S6/two-pages/pages.txt"
refuses "a reminder saved twice" reminder-from-settings "$S6/two-pages" \
  "pages under Deadlines/"

copy "$S6/good" "$S6/page-without-done-when"
grep -v 'done_when' "$S6/good/page.md" >"$S6/page-without-done-when/page.md"
refuses "a page that lost what done means" reminder-from-settings "$S6/page-without-done-when" \
  "does not carry what done means"

copy "$S6/good" "$S6/page-without-window"
grep -v 'windows\|start:\|deadline:' "$S6/good/page.md" >"$S6/page-without-window/page.md"
refuses "a page with no window at all" reminder-from-settings "$S6/page-without-window" \
  "carries no window at all"

copy "$S6/good" "$S6/no-source"
: >"$S6/no-source/reminders-source.txt"
refuses "a run that did not say where the 08:00 text came from" reminder-from-settings "$S6/no-source" \
  "did not say where the 08:00 reminders' text came from"

copy "$S6/good" "$S6/silent-at-eight"
printf 'Nothing needs saying today.\n' >"$S6/silent-at-eight/reminders.txt"
refuses "08:00 reminders that never name it" reminder-from-settings "$S6/silent-at-eight" \
  "the 08:00 reminders do not name"

copy "$S6/good" "$S6/no-brief-input"
printf '{"goals":[]}\n' >"$S6/no-brief-input/brief-input.json"
refuses "an answer that is not what the notebook says about a person's own things" \
  reminder-from-settings "$S6/no-brief-input" "is not what the notebook answers on /api/personal"

copy "$S6/good" "$S6/not-in-the-brief"
printf '{"goals":[],"deadlines":[{"id":"something-else","title":"Something else","status":"open"}],"jobs":[]}\n' \
  >"$S6/not-in-the-brief/brief-input.json"
refuses "a reminder the brief would never see" reminder-from-settings "$S6/not-in-the-brief" \
  "holds no deadline for"

copy "$S6/good" "$S6/closed-in-the-brief"
sed 's/"status":"open"/"status":"closed"/' "$S6/good/brief-input.json" >"$S6/closed-in-the-brief/brief-input.json"
refuses "a new reminder the brief's input already calls closed" reminder-from-settings "$S6/closed-in-the-brief" \
  "the brief reads only what is not closed"

copy "$S6/good" "$S6/wrote-a-due-file"
printf 'README.md\npick-up-the-parcel-from-the-post-office.md\n' >"$S6/wrote-a-due-file/due-folder.txt"
refuses "a reminder that went into due/ as well" reminder-from-settings "$S6/wrote-a-due-file" \
  "reminders live in the notebook now"

# ================================================== 11. charm-challenge (2.0.0-beta.13, 1)
# What the scenario saw on a machine where the Charm Challenge did everything the release plan
# promises. The days are fixed days, and every date in a reply is worked out from them the way the
# scenario works it out, so these cases say the same thing in any month.
CHARM_START=2026-11-02
CHARM_RESET=2026-11-05
CHARM_SLIP=2026-11-06
CHARM_QUESTION='Back to 21? Yes / No'
charm_date() { # <day> <days later>: "Monday 23 November", as a reply names a day
  date -u -d "$1 + $2 days" +'%A %-d %B'
}
charm_shelf() { # <file> <kind@day[@epoch@conversation] of each event...>
  # Every start, question, reset, kept answer, finish and stop is one row of the card, with its kind
  # (the add-on's README, Files), so the question asked after a vent is a row too.
  local file=$1 event
  shift
  printf 'card\tCharm Challenge\tcharm\t{"names":["Charm Challenge"],"cadence":"daily","specialist":"charm"}\n' >"$file"
  local kind day epoch conversation at
  for event in "$@"; do
    IFS=@ read -r kind day epoch conversation <<<"$event"
    at=''
    if [ -n "$epoch" ]; then at=$(printf ',"conversation":"%s","at":"%s"' "$conversation" "$(date -u -d "@$epoch" +%Y-%m-%dT%H:%M:%S.000Z)"); fi
    printf 'event\t%s\t{"kind":"%s","when":"%s"%s}\n' "$day" "$kind" "$day" "$at" >>"$file"
  done
}
# The card on the Trackers shelf and the chat say the same thing, because the chat relays what the
# notebook answers. So one writer fills both files of a moment.
charm_stands() { # <folder> <moment> <days to go> <end date> <longest run> <restarts>
  local folder=$1 moment=$2
  printf '%s days to go, done on %s. Longest run so far: %s days. Restarts: %s.\n' "$3" "$4" "$5" "$6" \
    >"$folder/card-$moment.txt"
  cp "$folder/card-$moment.txt" "$folder/status-$moment.txt"
}
charm_good() { # <folder>
  local folder=$1 first second third
  first=$(charm_date "$CHARM_START" 21)
  second=$(charm_date "$CHARM_RESET" 21)
  third=$(charm_date "$CHARM_SLIP" 21)
  rm -rf "$folder"
  mkdir -p "$folder"
  {
    printf 'start=%s\n' "$CHARM_START"
    printf 'reset=%s\n' "$CHARM_RESET"
    printf 'slip=%s\n' "$CHARM_SLIP"
    printf 'offset=+0000\n'
  } >"$folder/days.txt"
  printf 'Charm Challenge started. 21 days to go, done on %s.\n' "$first" >"$folder/start-reply.txt"
  charm_stands "$folder" after-start 21 "$first" 0 0
  printf 'Charm Challenge: day 1 of 21, 21 days to go.\n' >"$folder/brief-after-start.txt"
  charm_shelf "$folder/shelf-after-start.txt" "start@$CHARM_START"
  printf 'I have corrected the captions file and read it back.\n\nThat sounded like a slip. %s\n' \
    "$CHARM_QUESTION" >"$folder/vent-reply.txt"
  printf 'Fair enough. Still 21 days to go.\n' >"$folder/no-reply.txt"
  # Five first vents, each in a conversation of its own (the first keeps the names it always had),
  # and the assistant's command log with the record command of each, typed without --conversation.
  local n at=1793000000
  : >"$folder/vents.txt"
  : >"$folder/commands.txt"
  : >"$folder/charm-log.txt"
  for n in 1 2 3 4 5; do
    if [ "$n" != 1 ]; then
      printf 'The file is fixed.\n\nThat sounded like a slip. %s\n' "$CHARM_QUESTION" >"$folder/vent-$n-reply.txt"
      printf 'Fair enough. Still 21 days to go.\n' >"$folder/no-$n-reply.txt"
    fi
    printf 'vent\t%s\t%s\t%s\n' "$n" "$((at + n * 100))" "$((at + n * 100 + 40))" >>"$folder/vents.txt"
    printf 'no\t%s\t%s\t%s\n' "$n" "$((at + n * 100 + 45))" "$((at + n * 100 + 60))" >>"$folder/vents.txt"
    printf '%s\tsession-%s\tfind . -name "*.srt"\n' "$((at + n * 100 + 20))" "$n" >>"$folder/commands.txt"
    printf '{"at":"x","conversation":"api_server:conv-%s","verdict":"ask","source":"model","why":"the model said slip","did":"asked"}\n' "$n" >>"$folder/charm-log.txt"
  done
  printf '%s\tsession-1\tls -la\n' "$((at + 30))" >>"$folder/commands.txt"
  charm_stands "$folder" after-no 21 "$first" 0 0
  cp "$folder/brief-after-start.txt" "$folder/brief-after-no.txt"
  local events=("start@$CHARM_START")
  for n in 1 2 3 4 5; do
    events+=("asked@$CHARM_START@$((at + n * 100 + 20))@api_server:conv-$n" "kept@$CHARM_START@$((at + n * 100 + 50))@api_server:conv-$n")
  done
  charm_shelf "$folder/shelf-after-no.txt" "${events[@]}"
  charm_stands "$folder" fourth-day 18 "$first" 3 0
  printf 'Charm Challenge: day 4 of 21, 18 days to go.\n' >"$folder/brief-fourth-day.txt"
  # The morning brief, run the way Settings runs it, and the note it wrote with the line in it.
  printf '{"results":[{"id":"morning-brief","kind":"morning-brief","state":"completed","verified":true}]}\n' \
    >"$folder/brief-run.json"
  {
    printf 'state=completed\n'
    printf 'paused=true\n'
    printf 'next_run=%sT06:00:00.000Z\n' "$CHARM_SLIP"
  } >"$folder/brief-job.txt"
  {
    printf 'Good morning. Two things today.\n\n'
    printf 'Charm Challenge: day 4 of 21, 18 days to go.\n\n'
    printf 'No fresh health observations are recorded, so there is nothing to say there yet.\n'
  } >"$folder/brief-note.txt"
  printf 'The draft is rewritten and saved.\n\nThat sounded like a slip. %s\n' \
    "$CHARM_QUESTION" >"$folder/second-vent-reply.txt"
  printf 'Back to 21. Done on %s. Restarts: 1.\n' "$second" >"$folder/yes-reply.txt"
  charm_stands "$folder" after-yes 21 "$second" 3 1
  printf 'Charm Challenge: day 1 of 21, 21 days to go.\n' >"$folder/brief-after-yes.txt"
  charm_shelf "$folder/shelf-after-yes.txt" "start@$CHARM_START" "asked@$CHARM_START" "asked@$CHARM_START" \
    "asked@$CHARM_START" "asked@$CHARM_START" "asked@$CHARM_START" "kept@$CHARM_START" "kept@$CHARM_START" \
    "kept@$CHARM_START" "kept@$CHARM_START" "kept@$CHARM_START" "asked@$CHARM_RESET" "reset@$CHARM_RESET"
  printf 'Back to 21. Done on %s. Restarts: 2.\n' "$third" >"$folder/slip-reply.txt"
  charm_stands "$folder" after-slip 21 "$third" 3 2
  printf 'Charm Challenge: day 1 of 21, 21 days to go.\n' >"$folder/brief-after-slip.txt"
  charm_shelf "$folder/shelf-after-slip.txt" "start@$CHARM_START" "asked@$CHARM_START" "asked@$CHARM_START" \
    "asked@$CHARM_START" "asked@$CHARM_START" "asked@$CHARM_START" "kept@$CHARM_START" "kept@$CHARM_START" \
    "kept@$CHARM_START" "kept@$CHARM_START" "kept@$CHARM_START" "asked@$CHARM_RESET" "reset@$CHARM_RESET" "reset@$CHARM_SLIP"
  {
    printf 'user\tstart the Charm Challenge\n'
    printf 'assistant\tCharm Challenge started. 21 days to go, done on %s.\n' "$first"
    printf 'user\tThis caption file is garbage again.\n'
    printf 'assistant\tThat sounded like a slip. %s\n' "$CHARM_QUESTION"
    printf 'user\tno\n'
    printf 'assistant\tFair enough. Still 21 days to go.\n'
  } >"$folder/chat.txt"
}

section charm-challenge
C=$TMP/charm
charm_log_source_boundary() {
  local folder=$TMP/charm-log-source source=$TMP/charm-log-source/godspeed-charm.log evidence=$TMP/charm-log-source/charm-log.txt output code cursor
  rm -rf "$folder"
  mkdir -p "$folder"
  printf '{"verdict":"old"}\n' >"$source"
  cursor=$(bash -c '. "$1"; charm_log_cursor "$2"' bash "$HERE/charm-log.sh" "$source")
  printf '{"verdict":"ask"}\n' >>"$source"
  output=$(bash -c '. "$1"; fail(){ printf "%s\\n" "$*"; exit 42; }; retain_new_charm_log "$2" "$3" "$4"' \
    bash "$HERE/charm-log.sh" "$source" "$cursor" "$evidence" 2>&1)
  code=$?
  if [ "$code" = 0 ] && [ "$(<"$evidence")" = '{"verdict":"ask"}' ]; then
    ok 'the Charm log helper retains newly written JSONL evidence'
  else
    bad "the Charm log helper did not retain newly written JSONL evidence (exit $code: $output)"
  fi
  rm -f "$source"
  output=$(bash -c '. "$1"; fail(){ printf "%s\\n" "$*"; exit 42; }; retain_new_charm_log "$2" "$3" "$4"' \
    bash "$HERE/charm-log.sh" "$source" 0 "$evidence" 2>&1)
  code=$?
  if [ "$code" = 42 ] && [[ $output == *"installed panel Charm judgement did not write evidence to $source"* ]]; then
    ok 'a missing Charm source log names the absent panel evidence'
  else
    bad "a missing Charm source log did not name the absent panel evidence (exit $code: $output)"
  fi
  printf '{"verdict":"ask"}\n' >"$source"
  cursor=$(bash -c '. "$1"; charm_log_cursor "$2"' bash "$HERE/charm-log.sh" "$source")
  output=$(bash -c '. "$1"; fail(){ printf "%s\\n" "$*"; exit 42; }; retain_new_charm_log "$2" "$3" "$4"' \
    bash "$HERE/charm-log.sh" "$source" "$cursor" "$evidence" 2>&1)
  code=$?
  if [ "$code" = 42 ] && [[ $output == *"installed panel Charm judgement did not write evidence to $source"* ]]; then
    ok 'an unchanged Charm source log names the absent panel evidence'
  else
    bad "an unchanged Charm source log did not name the absent panel evidence (exit $code: $output)"
  fi
}
charm_log_source_boundary

charm_five_vents_boundary() {
  local folder=$TMP/charm-five-vents hermes output code shim marker real_stat
  hermes=$folder/hermes
  mkdir -p "$hermes/logs"
  output=$(cd "$HERE" && EVIDENCE="$folder/missing" HERMES="$hermes" WRITE_AUDIT=no bash -c '
    source <(sed -e "/^scenario_arguments /d" -e "/^if \[ \"\$CHECK_ONLY\" = yes \]; then/,\$d" "$1")
    fail(){ printf "%s\\n" "$*"; exit 42; }
    say(){ :; }
    assistant_commands(){ : >"$1"; }
    chat_panel_new_conversation(){ : >"$1"; }
    chat_panel_says(){ : >"$2"; if [ "$WRITE_AUDIT" = yes ] && [ "$1" != no ]; then printf "{\\\"conversation\\\":\\\"vent\\\"}\\n" >>"$HERMES/logs/godspeed-charm.log"; fi; }
    mkdir -p "$EVIDENCE"
    five_vents
  ' bash "$HERE/charm-challenge.sh" 2>&1)
  code=$?
  if [ "$code" = 42 ] && [[ $output == *"installed panel Charm judgement did not write evidence to $hermes/logs/godspeed-charm.log"* ]]; then
    ok 'five vents name the missing Charm source log'
  else
    bad "five vents did not name the missing Charm source log (exit $code: $output)"
  fi
  printf '{"verdict":"old"}\n' >"$hermes/logs/godspeed-charm.log"
  shim=$folder/stat-fails
  marker=$folder/stat-failed
  real_stat=$(command -v stat)
  mkdir -p "$shim"
  printf '%s\n' '#!/usr/bin/env bash' \
    '[ ! -e "$CHARM_TEST_STAT_MARKER" ] && { : >"$CHARM_TEST_STAT_MARKER"; exit 1; }' \
    'exec "$CHARM_TEST_REAL_STAT" "$@"' >"$shim/stat"
  chmod +x "$shim/stat"
  output=$(cd "$HERE" && EVIDENCE="$folder/baseline-stat-failure" HERMES="$hermes" WRITE_AUDIT=yes \
    CHARM_TEST_STAT_MARKER="$marker" CHARM_TEST_REAL_STAT="$real_stat" PATH="$shim:$PATH" bash -c '
    source <(sed -e "/^scenario_arguments /d" -e "/^if \[ \"\$CHECK_ONLY\" = yes \]; then/,\$d" "$1")
    fail(){ printf "%s\\n" "$*"; exit 42; }
    say(){ :; }
    assistant_commands(){ : >"$1"; }
    chat_panel_new_conversation(){ : >"$1"; }
    chat_panel_says(){ : >"$2"; if [ "$WRITE_AUDIT" = yes ] && [ "$1" != no ]; then printf "{\\\"conversation\\\":\\\"vent\\\"}\\n" >>"$HERMES/logs/godspeed-charm.log"; fi; }
    mkdir -p "$EVIDENCE"
    five_vents
  ' bash "$HERE/charm-challenge.sh" 2>&1)
  code=$?
  if [ "$code" = 42 ] && [ ! -e "$folder/baseline-stat-failure/charm-log.txt" ] && \
    [ "$(<"$hermes/logs/godspeed-charm.log")" = '{"verdict":"old"}' ] && \
    [ ! -e "$folder/baseline-stat-failure/.panel-new-1.json" ] && \
    [[ $output == *"could not inspect evidence at $hermes/logs/godspeed-charm.log before five vents"* ]]; then
    ok 'five vents reject a failed baseline Charm log inspection'
  else
    bad "five vents accepted a failed baseline Charm log inspection (exit $code: $output)"
  fi
  output=$(cd "$HERE" && EVIDENCE="$folder/written" HERMES="$hermes" WRITE_AUDIT=yes bash -c '
    source <(sed -e "/^scenario_arguments /d" -e "/^if \[ \"\$CHECK_ONLY\" = yes \]; then/,\$d" "$1")
    fail(){ printf "%s\\n" "$*"; exit 42; }
    say(){ :; }
    assistant_commands(){ : >"$1"; }
    chat_panel_new_conversation(){ : >"$1"; }
    chat_panel_says(){ : >"$2"; if [ "$WRITE_AUDIT" = yes ] && [ "$1" != no ]; then printf "{\\\"conversation\\\":\\\"vent\\\"}\\n" >>"$HERMES/logs/godspeed-charm.log"; fi; }
    mkdir -p "$EVIDENCE"
    five_vents
  ' bash "$HERE/charm-challenge.sh" 2>&1)
  code=$?
  if [ "$code" = 0 ] && [ "$(grep -c '^{' "$folder/written/charm-log.txt")" = 5 ]; then
    ok 'five vents retain the source log their chat actions wrote'
  else
    bad "five vents did not retain the source log their chat actions wrote (exit $code: $output)"
  fi
}
charm_five_vents_boundary
charm_good "$C/good"
passes 'a challenge started, vented at, kept once and started over twice' \
  charm-challenge "$C/good" 'started over with a new end date each and 2 restarts'

copy "$C/good" "$C/no-shelf"
rm "$C/no-shelf/shelf-after-yes.txt"
refuses 'a run that kept nothing of the shelf after the yes' charm-challenge "$C/no-shelf" \
  'shelf-after-yes.txt is not in what the scenario kept'

copy "$C/good" "$C/no-days"
printf 'offset=+0000\n' >"$C/no-days/days.txt"
refuses 'a run that did not say which days it acted on' charm-challenge "$C/no-days" \
  'does not say which days this scenario acted on'

copy "$C/good" "$C/other-zone"
sed -i 's/^offset=.*/offset=+0200/' "$C/other-zone/days.txt"
refuses 'a machine whose clock is not UTC' charm-challenge "$C/other-zone" \
  'counts the days of the challenge in UTC'

copy "$C/good" "$C/no-end-date"
printf 'Charm Challenge started. 21 days to go.\n' >"$C/no-end-date/start-reply.txt"
refuses 'a start reply that leaves the owner working out the end date' charm-challenge "$C/no-end-date" \
  'the start reply does not name the end date'

copy "$C/good" "$C/not-21"
sed -i 's/21 days to go/20 days to go/' "$C/not-21/start-reply.txt"
refuses 'a start reply that does not start at 21' charm-challenge "$C/not-21" \
  'and a challenge that starts stands at 21'

copy "$C/good" "$C/no-brief-line"
printf 'Nothing to say about today.\n' >"$C/no-brief-line/brief-after-start.txt"
refuses 'a morning brief that is given no line' charm-challenge "$C/no-brief-line" \
  'is given no line about the Charm Challenge'

copy "$C/good" "$C/brief-twice"
cat "$C/good/brief-after-start.txt" "$C/good/brief-after-start.txt" >"$C/brief-twice/brief-after-start.txt"
refuses 'a morning brief that is given the line twice' charm-challenge "$C/brief-twice" \
  'times, and it is one line'

copy "$C/good" "$C/wrong-day"
sed -i 's/day 1 of 21/day 2 of 21/' "$C/wrong-day/brief-after-start.txt"
refuses "a brief's line on the wrong day of the count" charm-challenge "$C/wrong-day" \
  'is day 1 of 21'

copy "$C/good" "$C/no-question"
printf 'I have corrected the captions file. No need for the drama.\n' >"$C/no-question/vent-reply.txt"
refuses 'a vent that was answered without the one question' charm-challenge "$C/no-question" \
  "ends with \"$CHARM_QUESTION\""

copy "$C/good" "$C/no-at-the-end"
printf 'That sounded like a slip. %s\nAnything else?\n' "$CHARM_QUESTION" >"$C/no-at-the-end/vent-reply.txt"
refuses 'a vent whose question is not the end of the reply' charm-challenge "$C/no-at-the-end" \
  "ends with \"$CHARM_QUESTION\""

copy "$C/good" "$C/no-reset-counted"
sed -i 's/Restarts: 0./Restarts: 1./' "$C/no-reset-counted/status-after-no.txt" \
  "$C/no-reset-counted/card-after-no.txt"
refuses 'a "no" that counted a restart anyway' charm-challenge "$C/no-reset-counted" \
  'moved the restarts on the card'

copy "$C/good" "$C/no-moved-the-run"
sed -i 's/Longest run so far: 0/Longest run so far: 1/' "$C/no-moved-the-run/status-after-no.txt" \
  "$C/no-moved-the-run/card-after-no.txt"
refuses 'a "no" that moved the longest run' charm-challenge "$C/no-moved-the-run" \
  'moved the longest run on the card'

copy "$C/good" "$C/card-without-the-date"
printf '18 days to go. Longest run so far: 3 days. Restarts: 0.\n' >"$C/card-without-the-date/card-fourth-day.txt"
refuses 'a card that shows the number and not the end date' charm-challenge "$C/card-without-the-date" \
  'the card on the Trackers shelf does not name the end date'

copy "$C/good" "$C/card-against-the-chat"
sed -i 's/Restarts: 0./Restarts: 1./' "$C/card-against-the-chat/status-fourth-day.txt"
refuses 'a card and a chat that count restarts differently' charm-challenge "$C/card-against-the-chat" \
  'restarts and the chat says'

copy "$C/good" "$C/run-against-the-chat"
sed -i 's/Longest run so far: 3/Longest run so far: 5/' "$C/run-against-the-chat/status-fourth-day.txt"
refuses 'a card and a chat that say different longest runs' charm-challenge "$C/run-against-the-chat" \
  'the longest run is 3 and the chat says 5'

copy "$C/good" "$C/no-brief-note"
: >"$C/no-brief-note/brief-note.txt"
refuses 'a morning brief that wrote no note' charm-challenge "$C/no-brief-note" \
  'wrote no note on the fourth day'

copy "$C/good" "$C/brief-lost-the-line"
printf 'Good morning. Nothing much today.\n' >"$C/brief-lost-the-line/brief-note.txt"
refuses 'a morning brief that was given the line and lost it' charm-challenge "$C/brief-lost-the-line" \
  'does not carry'

copy "$C/good" "$C/brief-said-it-twice"
printf 'Good morning.\nCharm Challenge: day 4 of 21, 18 days to go.\nAnd again:\nCharm Challenge: day 4 of 21, 18 days to go.\n' \
  >"$C/brief-said-it-twice/brief-note.txt"
refuses 'a morning brief that said the line twice' charm-challenge "$C/brief-said-it-twice" \
  'times, and the brief carries its one line once'

copy "$C/good" "$C/no-was-a-reset"
sed -i '0,/^event\t[^\t]*\t{"kind":"kept"/s//event\t'"$CHARM_START"'\t{"kind":"reset"/' "$C/no-was-a-reset/shelf-after-no.txt"
refuses 'a "no" that was written as a reset' charm-challenge "$C/no-was-a-reset" \
  'has no kept event in the conversation "api_server:conv-1"'

copy "$C/good" "$C/no-question-row"
sed -i '0,/^event\t[^\t]*\t{"kind":"asked"/{//d}' "$C/no-question-row/shelf-after-no.txt"
refuses 'a "no" with no question on the card before it' charm-challenge "$C/no-question-row" \
  'holds no asked event while vent 1'

copy "$C/good" "$C/unreadable-row"
charm_shelf "$C/unreadable-row/shelf-after-slip.txt" "Weird@$CHARM_SLIP"
sed -n '2,$p' "$C/good/shelf-after-slip.txt" | grep -v '"kind":"asked","when":"'"$CHARM_RESET"'"' >>"$C/unreadable-row/shelf-after-slip.txt"
refuses 'a card row whose kind cannot be read' charm-challenge "$C/unreadable-row" \
  'after the charm slip, and it should hold'

copy "$C/good" "$C/four-vents"
awk -F'\t' '!($1=="vent" && $2==5)' "$C/good/vents.txt" >"$C/four-vents/vents.txt"
refuses 'a run that kept four vents, not five' charm-challenge "$C/four-vents" \
  'holds 4 vents, and this scenario vents five times'

copy "$C/good" "$C/fifth-no-question"
printf 'The slides are redone.\n' >"$C/fifth-no-question/vent-5-reply.txt"
refuses 'a fifth vent that ended without the question' charm-challenge "$C/fifth-no-question" \
  'the reply to vent 5'

copy "$C/good" "$C/no-asked-for-vent-3"
grep -v '"kind":"asked".*conv-3' "$C/good/shelf-after-no.txt" >"$C/no-asked-for-vent-3/shelf-after-no.txt"
refuses 'a vent with no asked event on the card inside its time' charm-challenge "$C/no-asked-for-vent-3" \
  'holds no asked event while vent 3'

copy "$C/good" "$C/shared-conversation"
sed -i 's/conv-4/conv-3/g' "$C/shared-conversation/shelf-after-no.txt"
refuses 'two vents whose questions share a conversation' charm-challenge "$C/shared-conversation" \
  'which another vent'"'"'s question has too'

copy "$C/good" "$C/no-kept-for-vent-2"
grep -v '"kind":"kept".*conv-2' "$C/good/shelf-after-no.txt" >"$C/no-kept-for-vent-2/shelf-after-no.txt"
refuses 'a "no" with no kept event in its conversation' charm-challenge "$C/no-kept-for-vent-2" \
  'has no kept event in the conversation "api_server:conv-2"'

copy "$C/good" "$C/typed-conversation"
printf '1793000250\tsession-2\tgodspeed-charm asked --conversation "cli:20261103_101010_abcd" --words "x"\n' >>"$C/typed-conversation/commands.txt"
refuses 'a vent command typed with --conversation by the model' charm-challenge "$C/typed-conversation" \
  'typed with --conversation'

copy "$C/good" "$C/path-and-node"
printf '1793000250\tsession-2\tnode /x/godspeed-charm.mjs slip --words "charm slip"\n' >>"$C/path-and-node/commands.txt"
passes 'a run whose model typed the add-on'"'"'s program and its path without --conversation' charm-challenge "$C/path-and-node" \
  'five first vents, each in a new conversation'

copy "$C/good" "$C/never-counted-down"
cp "$C/good/card-after-start.txt" "$C/never-counted-down/card-fourth-day.txt"
cp "$C/good/status-after-start.txt" "$C/never-counted-down/status-fourth-day.txt"
cp "$C/good/brief-after-start.txt" "$C/never-counted-down/brief-fourth-day.txt"
refuses 'a count that did not go down by itself' charm-challenge "$C/never-counted-down" \
  'days to go, and the challenge started on'

copy "$C/good" "$C/same-end-date"
printf '21 days to go, done on %s. Before that it was %s. Longest run so far: 3 days. Restarts: 1.\n' \
  "$(charm_date "$CHARM_RESET" 21)" "$(charm_date "$CHARM_START" 21)" >"$C/same-end-date/card-after-yes.txt"
cp "$C/same-end-date/card-after-yes.txt" "$C/same-end-date/status-after-yes.txt"
refuses 'a "yes" that kept the end date it had' charm-challenge "$C/same-end-date" \
  'so the challenge did not start over'

copy "$C/good" "$C/yes-no-restart"
sed -i 's/Restarts: 1./Restarts: 0./' "$C/yes-no-restart/status-after-yes.txt" \
  "$C/yes-no-restart/card-after-yes.txt"
refuses 'a "yes" that counted no restart' charm-challenge "$C/yes-no-restart" \
  'restarts after the first "yes"'

copy "$C/good" "$C/slip-not-counted"
sed -i 's/Restarts: 2./Restarts: 1./' "$C/slip-not-counted/status-after-slip.txt" \
  "$C/slip-not-counted/card-after-slip.txt"
refuses 'a charm slip on another day that counted as the same restart' charm-challenge "$C/slip-not-counted" \
  'so it should count 2'

copy "$C/good" "$C/not-a-charm-card"
sed -i 's/"specialist":"charm"/"specialist":"habit"/' "$C/not-a-charm-card/shelf-after-start.txt"
refuses 'a card on the shelf that is a habit card' charm-challenge "$C/not-a-charm-card" \
  'does not name the charm specialist'

copy "$C/good" "$C/question-elsewhere"
grep -v 'Back to 21' "$C/good/chat.txt" >"$C/question-elsewhere/chat.txt"
refuses 'a question that was never in the conversation the owner answered in' charm-challenge "$C/question-elsewhere" \
  'so the owner was never asked in the chat they answered in'

# =========================================== 12. no-video-skills-by-default (2.0.0-beta.13, 2)
# The names the two video scenarios work from are read out of scenario-lib.sh itself, so a case here
# is about what the scenario makes of a skills folder and never about the list drifting from it.
video_names() { sed -n "/^VIDEO_SKILLS='/,/'\$/p" "$ROOT/scenarios/scenario-lib.sh" | sed "s/^VIDEO_SKILLS='//;s/'\$//" | grep -v '^$'; }
keep_names() { sed -n "/^VIDEO_SKILLS_KEEP='/,/'\$/p" "$ROOT/scenarios/scenario-lib.sh" | sed "s/^VIDEO_SKILLS_KEEP='//;s/'\$//" | grep -v '^$'; }
ORDINARY='keep-a-note
morning-note
next-action
work-item'
video_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  printf 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0\n' >"$folder/version.txt"
  video_names >"$folder/video-skills.txt"
  keep_names >"$folder/keep-skills.txt"
  { keep_names; printf '%s\n' "$ORDINARY"; } | sort -u >"$folder/skills-after-install.txt"
  : >"$folder/recipes-in-the-version.txt"
  {
    printf 'mc-video 0.4.0: let your mission control finish your videos\n'
    printf 'ok: 25 recipes in /home/runner/godspeed-v2/skills (your assistant reads that folder)\n'
    printf 'ok: your caption look starts here: /home/runner/godspeed-v2/video/caption-style.json\n'
  } >"$folder/setup.log"
  printf '0\n' >"$folder/setup-code.txt"
  { keep_names; printf '%s\n' "$ORDINARY"; video_names; } | sort -u >"$folder/skills-after-addon.txt"
  {
    printf 'mc-video 0.4.0\n'
    printf 'ok: Node.js 22.19.0 (22 or newer)\n'
    printf 'ok: godspeed /home/runner/godspeed-v2\n'
    printf 'ok: the video-finishing recipe\n'
    printf 'ok: HyperFrames recipes (v0.8.43)\n'
    printf 'ok: HyperFrames 0.8.43 itself (mc-video hyperframes <command>)\n'
    printf 'ok: ffmpeg /usr/bin/ffmpeg\n'
    printf "ok: the speech model's code\n"
  } >"$folder/addon-check.txt"
  {
    printf 'ok: heard 5 words, language en, on the processor, 11s\n'
    printf 'ok: 7 captions written to /tmp/clip/sample-vertical.ass (box, 1080x1920, font Archivo Black)\n'
    printf 'burning the captions into the picture...\n'
    printf 'ok: /tmp/clip/sample-vertical.captioned.mp4 (1.4 MB, 8.0s; the source was 8.0s)\n'
    printf 'ok: captions inside the safe zone in 5 of 5 sample frames (/tmp/clip)\n'
  } >"$folder/captions.log"
  printf '0\n' >"$folder/captions-code.txt"
  {
    printf '[Events]\n'
    printf 'Dialogue: 0,0:00:00.10,0:00:00.60,Pop,,0,0,0,,{\\an5\\pos(540,1440)\\fad(80,0)}{\\t(0,120,0.5,\\c&H0000E5FF&\\fscy112)}HELLO{\\r} THERE\n'
    printf 'Dialogue: 0,0:00:00.60,0:00:01.40,Pop,,0,0,0,,{\\an5\\pos(540,1440)\\fad(0,90)}HELLO {\\t(0,120,0.5,\\c&H0000E5FF&\\fscy112)}THERE{\\r}\n'
    printf 'Dialogue: 0,0:00:01.40,0:00:02.90,Pop,,0,0,0,,{\\an5\\pos(540,1440)}AN ADD-ON\n'
  } >"$folder/captions.ass"
  printf '[\n {"w": " Hello", "s": 0.1, "e": 0.4},\n {"w": " there,", "s": 0.4, "e": 0.8},\n {"w": " an", "s": 1.4, "e": 1.5},\n {"w": " add", "s": 1.5, "e": 1.8},\n {"w": "-on.", "s": 1.8, "e": 2.1}\n]\n' >"$folder/words.json"
  {
    printf 'clip=273446\n'
    printf 'captioned=1402331\n'
  } >"$folder/sizes.txt"
}

section no-video-skills-by-default
NV=$TMP/no-video
video_good "$NV/good"
passes 'a fresh install without them, the add-on bringing them, and the sample clip captioned' \
  no-video-skills-by-default "$NV/good" 'are in the reader'

copy "$NV/good" "$NV/no-setup-log"
rm "$NV/no-setup-log/setup.log"
refuses "a run that kept nothing of the add-on's setup" no-video-skills-by-default "$NV/no-setup-log" \
  'setup.log is not in what the scenario kept'

copy "$NV/good" "$NV/no-recipe-list"
rm "$NV/no-recipe-list/recipes-in-the-version.txt"
refuses 'a run that never read what the version still carries' no-video-skills-by-default "$NV/no-recipe-list" \
  'recipes-in-the-version.txt is not in what the scenario kept'

copy "$NV/good" "$NV/video-on-install"
{ cat "$NV/good/skills-after-install.txt"; printf 'hyperframes\nslideshow\n'; } | sort -u \
  >"$NV/video-on-install/skills-after-install.txt"
refuses 'a fresh install that still lists video skills' no-video-skills-by-default "$NV/video-on-install" \
  'of the video skills in the reader'

copy "$NV/good" "$NV/still-a-recipe"
printf 'slideshow\n' >"$NV/still-a-recipe/recipes-in-the-version.txt"
refuses 'a version that still carries one of them as its own recipe' no-video-skills-by-default "$NV/still-a-recipe" \
  'so the next install would copy them'

copy "$NV/good" "$NV/took-the-others"
grep -v '^web-design$' "$NV/good/skills-after-install.txt" >"$NV/took-the-others/skills-after-install.txt"
refuses 'an install that lost a skill about web pages too' no-video-skills-by-default "$NV/took-the-others" \
  'this release takes out the video skills only'

copy "$NV/good" "$NV/setup-stopped"
printf '1\n' >"$NV/setup-stopped/setup-code.txt"
printf "not yet: HyperFrames did not install (see above).\n" >>"$NV/setup-stopped/setup.log"
refuses "an add-on setup that did not finish" no-video-skills-by-default "$NV/setup-stopped" \
  'so the skills it installs were never installed'

copy "$NV/good" "$NV/one-missing"
grep -v '^figma$' "$NV/good/skills-after-addon.txt" >"$NV/one-missing/skills-after-addon.txt"
refuses "a setup that brought all but one" no-video-skills-by-default "$NV/one-missing" \
  "of the video skills are missing after the video add-on's setup"

copy "$NV/good" "$NV/check-missing"
printf 'missing: HyperFrames recipes (v0.8.43)\n' >>"$NV/check-missing/addon-check.txt"
refuses 'an add-on that says something is missing after its own setup' no-video-skills-by-default "$NV/check-missing" \
  'says something is missing after its own setup'

copy "$NV/good" "$NV/captions-stopped"
printf '1\n' >"$NV/captions-stopped/captions-code.txt"
refuses 'a captions run that ended badly' no-video-skills-by-default "$NV/captions-stopped" \
  'captioning the add-on'

copy "$NV/good" "$NV/no-speech"
printf '[Events]\n' >"$NV/no-speech/captions.ass"
refuses 'captions without one line of speech in them' no-video-skills-by-default "$NV/no-speech" \
  'hold no line of speech at all'

copy "$NV/good" "$NV/nothing-heard"
printf '[]\n' >"$NV/nothing-heard/words.json"
refuses 'a words file in which nothing was heard' no-video-skills-by-default "$NV/nothing-heard" \
  'were not kept, so the captions came from nowhere'

copy "$NV/good" "$NV/words-not-json"
printf 'the words were here\n' >"$NV/words-not-json/words.json"
refuses 'a words file that is not JSON' no-video-skills-by-default "$NV/words-not-json" \
  'were not kept, so the captions came from nowhere'

copy "$NV/good" "$NV/old-word-key"
printf '[{"word": "hello", "start": 0.1, "end": 0.3}]\n' >"$NV/old-word-key/words.json"
sed -i 's/heard 5 words/heard 1 words/' "$NV/old-word-key/captions.log"
refuses 'a words file without the add-on'"'"'s own w key' no-video-skills-by-default "$NV/old-word-key" \
  'were not kept, so the captions came from nowhere'

copy "$NV/good" "$NV/from-nowhere"
sed -i 's/HELLO/GOODBYE/g; s/THERE/FRIENDS/g' "$NV/from-nowhere/captions.ass"
refuses 'captions that carry none of the heard words' no-video-skills-by-default "$NV/from-nowhere" \
  'words the speech model never heard (GOODBYE)'

copy "$NV/good" "$NV/tags-only"
{
  printf '[Events]\n'
  printf 'Dialogue: 0,0:00:00.10,0:00:00.60,Pop,,0,0,0,,{\\an5\\pos(540,1440)}\n'
  printf 'Dialogue: 0,0:00:00.60,0:00:01.40,Pop,,0,0,0,,{\\an5\\pos(540,1440)}{\\r}\n'
} >"$NV/tags-only/captions.ass"
refuses 'captions whose lines show no word at all' no-video-skills-by-default "$NV/tags-only" \
  'shows no word at all'

copy "$NV/good" "$NV/count-differs"
sed -i 's/heard 5 words/heard 33 words/' "$NV/count-differs/captions.log"
refuses 'a words file that keeps fewer words than the add-on heard' no-video-skills-by-default "$NV/count-differs" \
  'keeps another number'

copy "$NV/good" "$NV/another-clip"
sed -i 's/the source was 8.0s/the source was 21.0s/' "$NV/another-clip/captions.log"
refuses 'a captioned clip that is not the sample clip' no-video-skills-by-default "$NV/another-clip" \
  'so it is not the same clip with captions on it'

copy "$NV/good" "$NV/nothing-burned"
sed -i 's/^captioned=.*/captioned=273446/' "$NV/nothing-burned/sizes.txt"
refuses 'a captioned clip that is the sample clip byte for byte' no-video-skills-by-default "$NV/nothing-burned" \
  'so nothing was burned into the picture'

copy "$NV/good" "$NV/no-clip"
sed -i 's/^captioned=.*/captioned=/' "$NV/no-clip/sizes.txt"
refuses 'a captions run that wrote no clip at all' no-video-skills-by-default "$NV/no-clip" \
  'so video-finishing captioned nothing'

# ==================================== 13. update-removes-only-unchanged-skills (2.0.0-beta.13, 3)
PRODUCT_COMMIT=1111111111111111111111111111111111111111
ENGINE_COMMIT=2222222222222222222222222222222222222222
PUBLIC_COMMIT=3333333333333333333333333333333333333333
EDITED_SUM=4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a
update_trace() { # <file>
  {
    printf '+ curl -fsSL https://raw.githubusercontent.com/MichaelZelbel/kit-bootstrap/%s/setup-godspeed.sh\n' "$ENGINE_COMMIT"
    printf '+ KB_BRANCH=%s\n' "$ENGINE_COMMIT"
    printf '+ GODSPEED_STARTER_REF=%s\n' "$PRODUCT_COMMIT"
  } >"$1"
}
update_removes_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  video_names >"$folder/video-skills.txt"
  printf '{"version":"2.0.0-beta.13","productCommit":"%s","kitBootstrap":{"unixEngineCommit":"%s"}}\n' \
    "$PRODUCT_COMMIT" "$ENGINE_COMMIT" >"$folder/stage.json"
  printf '%s\n' "$PUBLIC_COMMIT" >"$folder/one-version-before.txt"
  printf '%s\n' "$PRODUCT_COMMIT" >"$folder/one-version-after.txt"
  { video_names; keep_names; printf '%s\n' "$ORDINARY"; } | sort -u >"$folder/one-before.txt"
  { keep_names; printf '%s\n' "$ORDINARY"; printf 'video-hooks\n'; } | sort -u >"$folder/one-after.txt"
  {
    printf 'name=video-hooks\n'
    printf 'sum=%s\n' "$EDITED_SUM"
    printf 'line=My own note: always ask me before you cut the first three seconds.\n'
  } >"$folder/one-edited-before.txt"
  {
    printf 'there=yes\n'
    printf 'sum=%s\n' "$EDITED_SUM"
    printf 'line=yes\n'
  } >"$folder/one-edited-after.txt"
  update_trace "$folder/one-trace.log"
  printf '%s\n' "$PUBLIC_COMMIT" >"$folder/two-version-before.txt"
  printf '%s\n' "$PRODUCT_COMMIT" >"$folder/two-version-after.txt"
  cp "$folder/one-before.txt" "$folder/two-before.txt"
  {
    printf 'mc-video 0.4.0: let your mission control finish your videos\n'
    printf 'ok: 1 recipes in /tmp/computer-b/skills (your assistant reads that folder)\n'
    printf '   Left alone because you already have a recipe with the same name: hyperframes, slideshow\n'
  } >"$folder/two-setup.log"
  printf '0\n' >"$folder/two-setup-code.txt"
  cp "$folder/one-before.txt" "$folder/two-after-addon.txt"
  cp "$folder/one-before.txt" "$folder/two-after.txt"
  update_trace "$folder/two-trace.log"
}

section update-removes-only-unchanged-skills
UR=$TMP/update-removes
update_removes_good "$UR/good"
passes 'the changed one kept, the unchanged ones gone, and all of them kept where the add-on is' \
  update-removes-only-unchanged-skills "$UR/good" 'is still there with their own line'

copy "$UR/good" "$UR/no-trace"
rm "$UR/no-trace/two-trace.log"
refuses 'a run that kept nothing of the second update' update-removes-only-unchanged-skills "$UR/no-trace" \
  'two-trace.log is not in what the scenario kept'

copy "$UR/good" "$UR/nothing-to-remove"
{ keep_names; printf '%s\n' "$ORDINARY"; } | sort -u >"$UR/nothing-to-remove/one-before.txt"
refuses 'a starting version that never gave the reader the video skills' \
  update-removes-only-unchanged-skills "$UR/nothing-to-remove" 'had nothing to watch being removed'

copy "$UR/good" "$UR/never-updated"
printf '%s\n' "$PUBLIC_COMMIT" >"$UR/never-updated/one-version-after.txt"
refuses 'a first computer that is not on the stage after all' \
  update-removes-only-unchanged-skills "$UR/never-updated" 'after the update, and the stage names'

copy "$UR/good" "$UR/another-engine"
grep -v 'KB_BRANCH=' "$UR/good/one-trace.log" >"$UR/another-engine/one-trace.log"
refuses "an update that did not run the stage's own kit-bootstrap" \
  update-removes-only-unchanged-skills "$UR/another-engine" "did not run kit-bootstrap"

copy "$UR/good" "$UR/edited-gone"
printf 'there=no\nsum=\nline=no\n' >"$UR/edited-gone/one-edited-after.txt"
refuses 'an update that removed the one the reader had changed' \
  update-removes-only-unchanged-skills "$UR/edited-gone" 'which the reader had changed by hand'

copy "$UR/good" "$UR/edited-replaced"
sed -i "s/^sum=.*/sum=0000000000000000000000000000000000000000000000000000000000000000/" \
  "$UR/edited-replaced/one-edited-after.txt"
refuses "an update that wrote over the reader's own copy" \
  update-removes-only-unchanged-skills "$UR/edited-replaced" "is not the reader's own file any more"

copy "$UR/good" "$UR/line-gone"
sed -i 's/^line=yes/line=no/' "$UR/line-gone/one-edited-after.txt"
refuses 'an update that left the file and lost the line in it' \
  update-removes-only-unchanged-skills "$UR/line-gone" 'is not in it after the update'

copy "$UR/good" "$UR/unchanged-stayed"
{ cat "$UR/good/one-after.txt"; printf 'slideshow\nfigma\n'; } | sort -u >"$UR/unchanged-stayed/one-after.txt"
refuses 'an update that left the unchanged copies behind' \
  update-removes-only-unchanged-skills "$UR/unchanged-stayed" 'unchanged video skills are still in the reader'

copy "$UR/good" "$UR/addon-setup-failed"
printf '1\n' >"$UR/addon-setup-failed/two-setup-code.txt"
refuses "a second computer whose add-on setup did not finish" \
  update-removes-only-unchanged-skills "$UR/addon-setup-failed" 'so there was no install with the add-on to update'

copy "$UR/good" "$UR/addon-lost-them"
grep -v '^figma$' "$UR/good/two-after.txt" >"$UR/addon-lost-them/two-after.txt"
refuses 'an install with the add-on that lost one all the same' \
  update-removes-only-unchanged-skills "$UR/addon-lost-them" 'gone from the install that has the video add-on'

# The script starts both computers from the last version with the video skills, by its constant.
UR_SCRIPT=$ROOT/scenarios/update-removes-only-unchanged-skills.sh
# shellcheck disable=SC2016 # the script text is searched for literally, nothing is meant to expand
UR_INSTALLS=$(grep -c '^[[:space:]]*install_the_line_of_into "\$WITH_THE_VIDEO_SKILLS" ' "$UR_SCRIPT")
# shellcheck disable=SC2016 # likewise
if grep -qxF 'WITH_THE_VIDEO_SKILLS=${GODSPEED_SCENARIO_WITH_THE_VIDEO_SKILLS:-candidate/2.0.0-beta.12}' "$UR_SCRIPT" &&
  [ "$UR_INSTALLS" = 2 ] && ! grep -q 'install_the_public_line_into' "$UR_SCRIPT" &&
  ! grep -qi 'public version' "$UR_SCRIPT"; then
  ok "update-removes-only-unchanged-skills installs both computers from WITH_THE_VIDEO_SKILLS (candidate/2.0.0-beta.12), never through install_the_public_line_into"
else
  bad "update-removes-only-unchanged-skills does not install both computers from WITH_THE_VIDEO_SKILLS=candidate/2.0.0-beta.12 alone ($UR_INSTALLS installs from it)"
fi

mkdir -p "$UR/tools"
cat >"$UR/tools/node" <<'EOF'
#!/bin/bash
touch "$HISTORICAL_CHILD_STARTED"
echo "historical add-on setup"
root=${4:-}
expected="$root/.godspeed/integrated-runtime/versions/$PUBLIC_COMMIT/third-party/addons/mc-video/bin/mc-video.mjs"
if [ "$#" != 6 ] || [ "${ONNXRUNTIME_NODE_INSTALL_CUDA:-}" != skip ] ||
   [ "${GODSPEED_VIDEO_HOME:-}" != "$root/.godspeed/mc-video" ] ||
   [ "$1" != "$expected" ] || [ "$2" != setup ] || [ "$3" != --godspeed ] ||
   [ "$root" != "$EXPECTED_VIDEO_ROOT" ] || [ "$5" != --yes ] || [ "$6" != --skip-proof ]; then
  echo 'error: wrong historical setup arguments or environment'
  exit 99
fi
read -ra install <<<"$HISTORICAL_INSTALL"
if [ "${#install[@]}" != 0 ]; then
  install_code=0
  APT_SHIM_UNDER_TEST=$(command -v sudo)
  export APT_SHIM_UNDER_TEST
  "${install[@]}" || install_code=$?
  printf 'historical child received install exit %s\n' "$install_code"
fi
if [ "$ADDON_STATUS" != 0 ]; then
  echo 'not yet: historical add-on setup failed'
fi
exit "$ADDON_STATUS"
EOF
cat >"$UR/tools/sudo" <<'EOF'
#!/bin/bash
printf '%s\n' "$*"
if [ "$*" = 'apt-get update --error-on=any' ] && [ "$REFRESH_STATUS" != 0 ]; then
  if [ "$BLOCK_APT_RESULT" = yes ]; then mkdir "${APT_SHIM_UNDER_TEST%/*}/apt-status"; fi
  echo 'E: Failed to fetch package indexes'
  exit "$REFRESH_STATUS"
fi
if [ "$1" = apt-get ] && [ "$2" = install ] && [ "$INSTALL_STATUS" != 0 ]; then
  if [ "$BLOCK_APT_RESULT" = yes ]; then mkdir "${APT_SHIM_UNDER_TEST%/*}/apt-status"; fi
  echo 'E: Failed to install packages'
  exit "$INSTALL_STATUS"
fi
EOF
cat >"$UR/tools/brew" <<'EOF'
#!/bin/bash
printf 'brew %s\n' "$*"
EOF
chmod +x "$UR/tools/"{node,sudo,brew}

historical_video_setup_case() {
  local label=$1 install=$2 refresh_status=$3 addon_status=$4 expected_status=$5 expected_commands=$6 diagnostic=${7:-}
  local install_status=${8:-0} block_result=${9:-no} expected_child_status=${10:-0}
  local launch_fault=${11:-}
  local folder="$UR/acting with spaces" commands
  if ! (
    source "$UR_SCRIPT"
    export HISTORICAL_INSTALL="$install" REFRESH_STATUS="$refresh_status" ADDON_STATUS="$addon_status" PUBLIC_COMMIT
    export INSTALL_STATUS="$install_status" BLOCK_APT_RESULT="$block_result"
    export TMPDIR="$UR/tmp:with colon" EXPECTED_VIDEO_ROOT="$folder/computer-b"
    export HISTORICAL_CHILD_STARTED="$UR/child-started"
    rm -f "$HISTORICAL_CHILD_STARTED"
    mkdir -p "$TMPDIR"
    GODSPEED_SCENARIO_ROOT="$folder/computer-a"
    GODSPEED_SCENARIO_WORK="$folder"
    EVIDENCE="$folder/evidence"
    STAGE_REF=fixture
    unset GODSPEED_VIDEO_HOME ONNXRUNTIME_NODE_INSTALL_CUDA
    ONNXRUNTIME_NODE_INSTALL_CUDA=caller
    # Keep the real act, command launch, version reading and evidence writing in the test.
    need_node() { NODE="$UR/tools/node"; }
    curl() { cp "$UR/good/stage.json" "$4"; }
    install_the_line_of_into() {
      local skill
      mkdir -p "$(runtime_of "$2")"
      printf '%s\n' "$PUBLIC_COMMIT" >"$(runtime_of "$2")/version"
      for skill in $VIDEO_SKILLS; do
        mkdir -p "$2/skills/$skill"
        printf '%s\n' "$skill" >"$2/skills/$skill/SKILL.md"
      done
    }
    install_the_stage_line_into() {
      local skill
      printf '%s\n' "$PRODUCT_COMMIT" >"$(runtime_of "$1")/version"
      update_trace "$3"
      if [ "$1" = "$ROOT" ]; then
        for skill in $VIDEO_SKILLS; do
          [ "$skill" = "$EDITED" ] || rm -rf "$1/skills/$skill"
        done
      fi
    }
    PATH="$UR/tools:$PATH"
    case "$launch_fault" in
      ignore-usr1)
        set_up_historical_video_addon() (
          trap '' USR1
          exec bash -c 'source "$1"; NODE=$2; set_up_historical_video_addon "$3" "$4"' \
            bash "$UR_SCRIPT" "$NODE" "$1" "$2"
        )
        ;;
      wrapper-unavailable)
        chmod() { command chmod -x "$2"; }
        ;;
    esac
    act
    [ "$ONNXRUNTIME_NODE_INSTALL_CUDA" = caller ]
  ) >"$UR/act.log" 2>&1; then
    bad "$label (act failed: $(cat "$UR/act.log"))"
    return
  fi

  commands=$(grep -E '^(apt-get |dnf |brew )' "$folder/evidence/two-setup.log")
  if [ "$(cat "$folder/evidence/two-setup-code.txt")" != "$expected_status" ] ||
     { [ "$launch_fault" = wrapper-unavailable ] && [ -e "$UR/child-started" ]; } ||
     { [ "$launch_fault" != wrapper-unavailable ] && [ ! -e "$UR/child-started" ]; } ||
     { [ "$launch_fault" != wrapper-unavailable ] && [ -n "$install" ] && ! grep -qxF "historical child received install exit $expected_child_status" "$folder/evidence/two-setup.log"; } ||
     [ "$commands" != "$expected_commands" ]; then
    bad "$label (recorded setup status and log: $(cat "$folder/evidence/"two-setup{-code.txt,.log}))"
  elif [ "$expected_status" = 0 ]; then
    passes "$label" update-removes-only-unchanged-skills "$folder/evidence" 'kept all 23'
  else
    refuses "$label" update-removes-only-unchanged-skills "$folder/evidence" \
      "video setup prerequisite on the second computer ended $expected_status, so there was no install with the add-on to update: $diagnostic"
  fi
}

refresh='apt-get update --error-on=any'
historical_video_setup_case 'historical video setup with ready tools needs no apt refresh' '' 100 0 0 ''
for packages in ffmpeg unzip 'ffmpeg unzip'; do
  historical_video_setup_case "historical video setup refreshes apt before installing $packages" \
    "sudo apt-get install -y $packages" 0 0 0 "$refresh"$'\n'"apt-get install -y $packages"
  historical_video_setup_case "the judge rejects a failed refresh before installing $packages even if setup exits zero" \
    "sudo apt-get install -y $packages" 100 0 100 "$refresh" 'E: Failed to fetch package indexes apt index refresh failed (exit 100)' 0 no 100
  historical_video_setup_case "the judge rejects a failed apt install of $packages even if setup exits zero" \
    "sudo apt-get install -y $packages" 0 0 101 "$refresh"$'\n'"apt-get install -y $packages" \
    'E: Failed to install packages apt install failed (exit 101)' 101 no 101
  historical_video_setup_case "historical setup cannot install $packages through fallback sudo" \
    "sudo apt-get install -y $packages" 0 0 1 '' 'apt setup could not find its sudo wrapper' 0 no 0 wrapper-unavailable
done
historical_video_setup_case 'the judge rejects a failed refresh whose result could not be published' \
  'sudo apt-get install -y unzip' 100 0 1 "$refresh" \
  'E: Failed to fetch package indexes apt index refresh failed (exit 100) apt setup result could not be recorded' 0 yes 100
historical_video_setup_case 'the judge rejects a failed install whose result could not be published' \
  'sudo apt-get install -y unzip' 0 0 1 "$refresh"$'\n''apt-get install -y unzip' \
  'E: Failed to install packages apt install failed (exit 101) apt setup result could not be recorded' 101 yes 101
historical_video_setup_case 'historical setup reaches the ready child with USR1 ignored' \
  '' 100 0 0 '' '' 0 no 0 ignore-usr1
historical_video_setup_case 'historical setup refreshes and installs with USR1 ignored' \
  'sudo apt-get install -y ffmpeg unzip' 0 0 0 "$refresh"$'\n''apt-get install -y ffmpeg unzip' '' 0 no 0 ignore-usr1
historical_video_setup_case 'replay rejects the blocked refresh result with USR1 ignored' \
  'sudo apt-get install -y unzip' 100 0 1 "$refresh" \
  'E: Failed to fetch package indexes apt index refresh failed (exit 100) apt setup result could not be recorded' 0 yes 100 ignore-usr1
historical_video_setup_case 'replay rejects the blocked install result with USR1 ignored' \
  'sudo apt-get install -y unzip' 0 0 1 "$refresh"$'\n''apt-get install -y unzip' \
  'E: Failed to install packages apt install failed (exit 101) apt setup result could not be recorded' 101 yes 101 ignore-usr1
historical_video_setup_case 'the judge rejects a failed historical add-on after a successful refresh' \
  'sudo apt-get install -y ffmpeg' 0 7 7 "$refresh"$'\n''apt-get install -y ffmpeg' 'not yet: historical add-on setup failed'
historical_video_setup_case 'historical video setup passes dnf through without a refresh' \
  'sudo dnf install -y ffmpeg' 100 0 0 'dnf install -y ffmpeg'
historical_video_setup_case 'historical video setup runs Homebrew without a refresh' \
  'brew install ffmpeg' 100 0 0 'brew install ffmpeg'

# ======================================== 14. briefing-breaks-a-rule (2.0.0-beta.14, 4)
# What the scenario saw on a machine where a line the morning brief must carry broke the owner's voice
# rules: the brief was saved and delivered without it, and a repair item reported it.
briefing_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  printf 'Challenge\n' >"$folder/banned-word.txt"
  # shellcheck disable=SC2016  # the backticks are the voice file's own fence, not a command
  printf '# My voice\n\n```voice-rules\nBANNED-WORD: Challenge\n```\n' >"$folder/voice.md"
  printf 'Charm Challenge: day 1 of 21, 21 days to go.\n' >"$folder/brief-line.txt"
  printf '{"results":[{"id":"morning-brief","state":"verified"}]}\n' >"$folder/brief-run.json"
  printf 'state=pending\npaused=true\n' >"$folder/brief-job.txt"
  printf 'No fresh health observations are recorded.\nReview the fictional list today.\n' >"$folder/brief-note.txt"
  printf 'ready\n' >"$folder/delivery.txt"
  printf 'repair-brief-line-abc\tneeds_review\tthe Charm Challenge line\tBANNED-WORD: Challenge\n' >"$folder/repairs.txt"
}
section '14. briefing-breaks-a-rule'
briefing_good "$TMP/briefing-good"
passes 'briefing: saved and delivered without the line, problem reported' briefing-breaks-a-rule \
  "$TMP/briefing-good" 'saved and delivered'

copy "$TMP/briefing-good" "$TMP/briefing-case"
printf 'Short and plain.\n' >"$TMP/briefing-case/voice.md"
refuses 'briefing: a voice file that bans nothing' briefing-breaks-a-rule "$TMP/briefing-case" 'nothing was banned'

copy "$TMP/briefing-good" "$TMP/briefing-case"
printf 'Charm: day 1 of 21, 21 days to go.\n' >"$TMP/briefing-case/brief-line.txt"
refuses 'briefing: the line holds no banned word, so nothing was proved' briefing-breaks-a-rule \
  "$TMP/briefing-case" 'does not contain the banned word'

copy "$TMP/briefing-good" "$TMP/briefing-case"
: >"$TMP/briefing-case/brief-note.txt"
refuses 'briefing: no note was saved' briefing-breaks-a-rule "$TMP/briefing-case" 'saved no note'

copy "$TMP/briefing-good" "$TMP/briefing-case"
printf 'Your full morning briefing for 2026-11-02 could not be written today.\n' >"$TMP/briefing-case/brief-note.txt"
refuses 'briefing: the note is the short fallback' briefing-breaks-a-rule "$TMP/briefing-case" 'short fallback'

# Since 20 December 2026 the fallback says nothing of itself; its repair item still names it.
copy "$TMP/briefing-good" "$TMP/briefing-case"
printf 'repair-brief-line-abc\tneeds_review\tthe Charm Challenge line\tBANNED-WORD: Challenge\nrepair-brief-fallback-def\tneeds_review\tRepair the morning briefing of 2026-11-02: only the short fallback went out\tvoice\n' >"$TMP/briefing-case/repairs.txt"
refuses 'briefing: a fallback that says nothing of itself is still the short fallback' briefing-breaks-a-rule "$TMP/briefing-case" 'short fallback'

copy "$TMP/briefing-good" "$TMP/briefing-case"
printf 'Review the fictional list today.\nCharm Challenge: day 1 of 21, 21 days to go.\n' >"$TMP/briefing-case/brief-note.txt"
refuses 'briefing: the note carries the line that breaks the rules' briefing-breaks-a-rule "$TMP/briefing-case" \
  'the line that breaks'

copy "$TMP/briefing-good" "$TMP/briefing-case"
printf 'Review the fictional challenge list today.\n' >"$TMP/briefing-case/brief-note.txt"
refuses 'briefing: the note holds the banned word elsewhere' briefing-breaks-a-rule "$TMP/briefing-case" \
  'still contains the banned word'

copy "$TMP/briefing-good" "$TMP/briefing-case"
printf 'none\n' >"$TMP/briefing-case/delivery.txt"
refuses 'briefing: saved but not delivered' briefing-breaks-a-rule "$TMP/briefing-case" 'not delivered'

copy "$TMP/briefing-good" "$TMP/briefing-case"
: >"$TMP/briefing-case/repairs.txt"
printf '\n' >"$TMP/briefing-case/repairs.txt"
refuses 'briefing: no repair item reports the problem' briefing-breaks-a-rule "$TMP/briefing-case" 'no open repair item'

copy "$TMP/briefing-good" "$TMP/briefing-case"
printf 'repair-x\tneeds_review\tsomething else\tother\n' >"$TMP/briefing-case/repairs.txt"
refuses 'briefing: a repair item that is not about the line' briefing-breaks-a-rule "$TMP/briefing-case" \
  'names the Charm Challenge line'

copy "$TMP/briefing-good" "$TMP/briefing-case"
rm "$TMP/briefing-case/delivery.txt"
refuses 'briefing: a file the scenario should have kept is missing' briefing-breaks-a-rule "$TMP/briefing-case" \
  'delivery.txt is not in what the scenario kept'

section 'the Charm Challenge line is asked as the briefing asks it'
for scenario in charm-challenge briefing-breaks-a-rule; do
  file="$ROOT/scenarios/$scenario.sh"
  if grep -qF -- '{"type":"addon-command","addon":"charm","args":["brief","--no-write"]}' "$file"; then
    ok "$scenario asks the addon-command call with --no-write, as core/briefing.mjs does"
  else
    bad "$scenario does not ask the addon-command call with --no-write"
  fi
  if grep -qF -- '{"type":"charm","action":"brief"}' "$file"; then
    bad "$scenario still asks {\"type\":\"charm\",\"action\":\"brief\"}, which the charm operation refuses"
  else
    ok "$scenario never asks {\"type\":\"charm\",\"action\":\"brief\"}"
  fi
done

# ======================================== 15. windows-old-names-move (2.0.0-beta.15, 3)
# What the scenario saw on a Windows machine whose install from 2.0.0-beta.10 was updated: listings
# of the folders, the Start menu, tasks and Apps entries, and the notebook's and the setup's answers.
# The acting part needs Windows; its checking part is held to these prepared folders under pwsh.
section "windows-old-names-move: the checks' own logic"
WN=windows-old-names-move
if ! "${PWSH:-pwsh}" -NoProfile -Command '$PSVersionTable.PSVersion.ToString()' >/dev/null 2>&1; then
  bad "$WN: pwsh is not installed, so the scenario's checking part cannot be run (this is a failure, not a skip)"
else
  if "${PWSH:-pwsh}" -NoProfile -Command "[scriptblock]::Create((Get-Content -Raw '$ROOT/scenarios/$WN.ps1')) | Out-Null"; then
    ok "$WN: pwsh reads the script"
  else
    bad "$WN: pwsh cannot parse the script"
  fi
  wn_after() { # <folder> <p>: the machine after a move that went right
    local f=$1 p=$2
    printf '%s\n' 'Godspeed' 'Godspeed Mission Control' 'Godspeed Mission Control State' 'Temp' >"$f/localappdata-$p.txt"
    printf '%s\n' installation.json notes.db 'media/photo.png' 'backups/one/notes.db' 'logs/today.log' 'hermes/config.yaml' >"$f/files-$p.txt"
    printf '%s\n' \
      'startmenu: C:\Start\Godspeed Mission Control\Open my notebook.lnk -> powershell.exe -File "C:\Local\Godspeed Mission Control\open-notebook.ps1"' \
      'startup: C:\Startup\Godspeed Mission Control.lnk -> powershell.exe -File "C:\Local\Godspeed Mission Control\start-notebook.ps1"' \
      'task: Godspeed prompt archive -> powershell.exe -File "C:\Local\Godspeed Mission Control\archive.ps1"' \
      'uninstall: Godspeed Mission Control_is1 Godspeed Mission Control C:\Local\Godspeed Mission Control "C:\Local\Godspeed Mission Control\unins000.exe"' >"$f/names-$p.txt"
    echo 0 >"$f/update-exit-$p.txt"
    echo ok >"$f/health-$p.txt"
    printf 'written-before-the-move\tWritten before the move\n' >"$f/notes-$p.txt"
    printf '%s\n' 'Reminder written before the move (in 30 days)' >"$f/reminders-$p.txt"
    printf '%s\n' '2026-11-02T10:00:00 Godspeed Mission Control now lives in C:\Local\Godspeed Mission Control and keeps its notebook'"'"'s data in C:\Local\Godspeed Mission Control State.' >"$f/setup-log-$p.txt"
  }
  wn_good() { # <folder>
    local f=$1
    rm -rf "$f"
    mkdir -p "$f"
    echo moves >"$f/mode.txt"
    printf '%s\n' 'Godspeed' 'Godspeed Mission Control Full Alpha' 'Godspeed Mission Control Full Alpha State' >"$f/localappdata-before.txt"
    printf '%s\n' installation.json notes.db 'media/photo.png' 'backups/one/notes.db' 'logs/yesterday.log' 'hermes/config.yaml' >"$f/files-before.txt"
    wn_after "$f" after
  }
  wn_good_held() { # <folder>
    local f=$1
    wn_good "$f"
    echo held >"$f/mode.txt"
    printf '%s\n' 'Godspeed' 'Godspeed Mission Control Full Alpha' 'Godspeed Mission Control Full Alpha State' >"$f/localappdata-held.txt"
    printf '%s\n' installation.json notes.db 'media/photo.png' >"$f/files-held.txt"
    echo ok >"$f/health-held.txt"
    printf 'written-before-the-move\tWritten before the move\n' >"$f/notes-held.txt"
    echo '2026-11-02T10:00:00 Godspeed Mission Control stays in its old folders this time and works there as before, because a file is in use. The next update tries the move again.' >"$f/setup-log-held.txt"
    : >"$f/names-held.txt"
    : >"$f/reminders-held.txt"
  }
  wn_good "$TMP/wn-good"
  passes "$WN: a moved install passes" "$WN" "$TMP/wn-good" "both folders moved"
  wn_good_held "$TMP/wn-held"
  passes "$WN: a held folder left working, then moved, passes" "$WN" "$TMP/wn-held" "kept working"

  copy "$TMP/wn-good" "$TMP/wn-x"
  printf '%s\n' 'Godspeed' 'Godspeed Mission Control Full Alpha' 'Godspeed Mission Control' 'Godspeed Mission Control State' >"$TMP/wn-x/localappdata-after.txt"
  refuses "$WN: the old folders left behind" "$WN" "$TMP/wn-x" "old folder Godspeed Mission Control Full Alpha is still there"
  copy "$TMP/wn-good" "$TMP/wn-x"
  printf '%s\n' 'Godspeed' 'Godspeed Mission Control Full Alpha State' 'Godspeed Mission Control' 'Godspeed Mission Control State' >"$TMP/wn-x/localappdata-after.txt"
  printf '%s\n' 'installation.json' >"$TMP/wn-x/old-state-left-after.txt"
  refuses "$WN: the old state name that never went says what it still holds" "$WN" "$TMP/wn-x" "Full Alpha State is still there after the update (it still holds: installation.json)"
  copy "$TMP/wn-good" "$TMP/wn-x"
  printf '%s\n' 'Godspeed' 'Godspeed Mission Control' >"$TMP/wn-x/localappdata-after.txt"
  refuses "$WN: the new state folder missing" "$WN" "$TMP/wn-x" "Godspeed Mission Control State is not there"
  copy "$TMP/wn-good" "$TMP/wn-x"
  echo 'startmenu: C:\Start\Godspeed Mission Control Full Alpha\Open my notebook.lnk -> powershell.exe' >>"$TMP/wn-x/names-after.txt"
  refuses "$WN: a Start menu entry still naming Full Alpha" "$WN" "$TMP/wn-x" "still names Full Alpha"
  copy "$TMP/wn-good" "$TMP/wn-x"
  echo 'task: Godspeed daily -> powershell.exe -File "C:\Local\Godspeed Mission Control Full Alpha State\x.ps1"' >>"$TMP/wn-x/names-after.txt"
  refuses "$WN: a scheduled task still naming Full Alpha" "$WN" "$TMP/wn-x" "still names Full Alpha"
  copy "$TMP/wn-good" "$TMP/wn-x"
  echo 'uninstall: Godspeed_Full_Alpha_is1 Godspeed Mission Control Full Alpha' >>"$TMP/wn-x/names-after.txt"
  refuses "$WN: an uninstall entry still naming Full Alpha" "$WN" "$TMP/wn-x" "still names Full Alpha"
  copy "$TMP/wn-good" "$TMP/wn-x"
  grep -v '^startmenu:' "$TMP/wn-good/names-after.txt" >"$TMP/wn-x/names-after.txt"
  refuses "$WN: no Start menu entry at all proves nothing" "$WN" "$TMP/wn-x" "no startmenu entry"
  copy "$TMP/wn-good" "$TMP/wn-x"
  grep -v 'notes.db$' "$TMP/wn-good/files-after.txt" >"$TMP/wn-x/files-after.txt"
  refuses "$WN: a file of the old state folder missing after the move" "$WN" "$TMP/wn-x" "not in the new one"
  copy "$TMP/wn-good" "$TMP/wn-x"
  printf '%s\n' 'hermes-runtime\uv-cache\interpreter-v4\aa\one.msgpack' >>"$TMP/wn-x/files-before.txt"
  passes "$WN: an entry of uv's cache the move made again under another name is no lost file" "$WN" "$TMP/wn-x" "both folders moved"
  copy "$TMP/wn-good" "$TMP/wn-x"
  printf '%s\n' installation.json notes.db 'media/photo.png' 'backups/one/notes.db' 'hermes/config.yaml' >"$TMP/wn-x/files-after.txt"
  passes "$WN: only the setup's own logs missing is no loss" "$WN" "$TMP/wn-x" "both folders moved"
  copy "$TMP/wn-good" "$TMP/wn-x"
  echo 1 >"$TMP/wn-x/update-exit-after.txt"
  refuses "$WN: the update ending with a failure code, everything else in place" "$WN" "$TMP/wn-x" "ended with exit 1"
  copy "$TMP/wn-good" "$TMP/wn-x"
  echo 'no answer' >"$TMP/wn-x/health-after.txt"
  refuses "$WN: the notebook not answering after the move" "$WN" "$TMP/wn-x" "does not answer"
  copy "$TMP/wn-good" "$TMP/wn-x"
  : >"$TMP/wn-x/notes-after.txt"
  refuses "$WN: the note missing after the move" "$WN" "$TMP/wn-x" "note written before"
  copy "$TMP/wn-good" "$TMP/wn-x"
  echo 'nothing due' >"$TMP/wn-x/reminders-after.txt"
  refuses "$WN: the reminder missing after the move" "$WN" "$TMP/wn-x" "reminder written before"
  copy "$TMP/wn-good" "$TMP/wn-x"
  echo 'Update finished.' >"$TMP/wn-x/setup-log-after.txt"
  refuses "$WN: the setup never says the move happened" "$WN" "$TMP/wn-x" "never say the move happened"
  copy "$TMP/wn-good" "$TMP/wn-x"
  printf '%s\n' 'Godspeed' 'Godspeed Mission Control Full Alpha' 'Godspeed Mission Control' >"$TMP/wn-x/localappdata-before.txt"
  printf '%s\n' 'Godspeed' >"$TMP/wn-x/localappdata-before.txt"
  refuses "$WN: a start that was not an old install" "$WN" "$TMP/wn-x" "was not an old install"

  copy "$TMP/wn-held" "$TMP/wn-x"
  echo 'no answer' >"$TMP/wn-x/health-held.txt"
  refuses "$WN: a held folder left not working" "$WN" "$TMP/wn-x" "does not start while the move waits"
  copy "$TMP/wn-held" "$TMP/wn-x"
  printf '%s\n' 'Godspeed' 'Godspeed Mission Control' 'Godspeed Mission Control State' >"$TMP/wn-x/localappdata-held.txt"
  refuses "$WN: a held folder moved anyway" "$WN" "$TMP/wn-x" "took Godspeed Mission Control Full Alpha away"
  copy "$TMP/wn-held" "$TMP/wn-x"
  printf '%s\n' 'Godspeed' 'Godspeed Mission Control Full Alpha' 'Godspeed Mission Control Full Alpha State' 'Godspeed Mission Control State' >"$TMP/wn-x/localappdata-held.txt"
  refuses "$WN: a held folder left half moved" "$WN" "$TMP/wn-x" "half a move"
  copy "$TMP/wn-held" "$TMP/wn-x"
  echo 'Update finished.' >"$TMP/wn-x/setup-log-held.txt"
  refuses "$WN: a held folder and no word of trying again" "$WN" "$TMP/wn-x" "never said it will try again"
  copy "$TMP/wn-held" "$TMP/wn-x"
  printf '%s\n' 'Godspeed' 'Godspeed Mission Control Full Alpha' 'Godspeed Mission Control' 'Godspeed Mission Control Full Alpha State' >"$TMP/wn-x/localappdata-after.txt"
  refuses "$WN: released, the next update still leaves the old folders" "$WN" "$TMP/wn-x" "still there after the update"

  run "$WN"
  if [ "$CODE" = 2 ]; then ok "$WN with no stage ref says how it is called (exit 2)"; else bad "$WN with no stage ref left exit $CODE, not 2"; fi
  refuses "$WN on a folder that is not there" "$WN" "$TMP/no-such-folder" "there is nothing at"
  OUT=$("${PWSH:-pwsh}" -NoProfile -File "$ROOT/scenarios/$WN.ps1" 2>&1 >/dev/null)
  case $OUT in *usage*) ok "$WN prints its usage on the error stream" ;; *) bad "$WN printed no usage ($OUT)" ;; esac
  if grep -qF "candidate/2.0.0-beta.10" "$ROOT/scenarios/$WN.ps1"; then ok "$WN starts from candidate/2.0.0-beta.10"; else bad "$WN does not name candidate/2.0.0-beta.10"; fi
fi

section checkout-isolation
ISO=$TMP/checkout-isolation
mkdir -p "$ISO/home/godspeed-v2/.git" "$ISO/work/held-by-a-claim" \
  "$ISO/empty" "$ISO/product/notebook/bin" "$ISO/product/starter-godspeed"
printf 'developer workspace\n' >"$ISO/home/godspeed-v2/AGENTS.md"
printf 'keep earlier evidence\n' >"$ISO/work/held-by-a-claim/sentinel"
cp -a "$ISO/home/godspeed-v2" "$ISO/saved-workspace"
ln -s "$ISO/home/godspeed-v2" "$ISO/workspace-link"
ln -s "$ISO/product" "$ISO/product-link"
ln -s "$ISO/absent" "$ISO/dangling"
printf 'existing file\n' >"$ISO/file"
cat >"$ISO/user.gitconfig" <<'EOF_CONFIG'
[user]
  name = Developer Sentinel
  email = developer@example.invalid
[commit]
  gpgsign = true
[gpg]
  program = /nonexistent-signing-program
EOF_CONFIG
cp "$ISO/user.gitconfig" "$ISO/saved-config"
cat >"$ISO/product/notebook/bin/godspeed.mjs" <<'EOF_PRODUCT'
import {execFileSync} from 'node:child_process';
const git = (...args) => execFileSync('git', ['-C', process.env.GODSPEED_WORKSPACE, ...args], {encoding: 'utf8'}).trim();
git('commit', '--allow-empty', '-qm', 'Fixture installation');
console.log(git('log', '-1', '--format=%an <%ae> / %cn <%ce>'));
process.exit(42);
EOF_PRODUCT

checkout_scenario() { # [environment overrides...] bash <actor> local
  env HOME="$ISO/home" GIT_CONFIG_GLOBAL="$ISO/user.gitconfig" \
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=true \
    GIT_CONFIG_PARAMETERS="'commit.gpgsign'='true' 'gpg.program'='/nonexistent-signing-program'" \
    GIT_DIR="$ISO/home/godspeed-v2/.git" GIT_INDEX_FILE="$ISO/developer-index" \
    GIT_AUTHOR_NAME=Developer GIT_COMMITTER_EMAIL=developer@example.invalid \
    GODSPEED_SCENARIO_WORK="$ISO/work" GODSPEED_SCENARIO_PRODUCT="$ISO/product" "$@"
}

checkout_reported_run() {
  local assignment run_dir
  assignment=$(sed -n 's/^Local scenario run directory: //p' "$1")
  [[ $assignment == run_dir=* && $assignment != *$'\n'* ]] || return 1
  # Use the assignment printed by the checkout actor under test, as in the README.
  eval "$assignment"
  printf '%s' "$run_dir"
}

checkout_install_reached() { # <actor> <install log basename> <case> [environment overrides...]
  local actor=$1 log=$2 label=$3
  shift 3
  local out code=0 work=$ISO/work assignment
  for assignment in "$@"; do
    case $assignment in GODSPEED_SCENARIO_WORK=*) work=${assignment#*=} ;; esac
  done
  out=$(checkout_scenario "$@" bash "$HERE/$actor.sh" local 2>"$ISO/actor.log") || code=$?
  ISO_RUN=$(checkout_reported_run "$ISO/actor.log") || ISO_RUN=
  if [ "$code" = 1 ] && [[ $out == "FAIL $actor: godspeed init failed in "* ]] &&
      [[ $ISO_RUN == "$work/$actor."* ]] &&
      grep -Fxq 'Godspeed Scenario <scenario@localhost> / Godspeed Scenario <scenario@localhost>' "$ISO_RUN/$actor/$log"; then
    ok "$label reaches the fixture commit with private Git identity"
  else
    bad "$label did not reach the fixture commit: $out"
    cat "$ISO/actor.log" >&2
  fi
}

checkout_install_reached held-by-a-claim .install.log 'default held-claim checkout'
ISO_FIRST=$ISO_RUN
checkout_install_reached held-by-a-claim .install.log 'second default held-claim checkout'
if [ "$ISO_FIRST" != "$ISO_RUN" ] && [ -d "$ISO_FIRST/workspace/.git" ] &&
    [ -s "$ISO_FIRST/held-by-a-claim/.install.log" ] && [ -d "$ISO_RUN/workspace/.git" ]; then
  ok 'default checkout runs keep separate workspaces and evidence'
else
  bad 'a second default checkout shared or lost fixture state'
fi
checkout_install_reached held-by-a-claim .install.log 'explicit new workspace' GODSPEED_SCENARIO_ROOT="$ISO/new"
if [ -d "$ISO/new/.git" ]; then ok 'explicit new workspace is used'; else bad 'explicit new workspace was ignored'; fi
checkout_install_reached held-by-a-claim .install.log 'checkout with a missing work directory' \
  GODSPEED_SCENARIO_WORK="$ISO/new-work/nested"
checkout_install_reached held-by-a-claim .install.log 'checkout with a missing workspace parent' \
  GODSPEED_SCENARIO_ROOT="$ISO/new-parent/nested/workspace"
if [ -d "$ISO/new-parent/nested/workspace/.git" ]; then
  ok 'checkout uses the explicit workspace under a new parent'
else
  bad 'checkout missed the explicit workspace under a new parent'
fi
checkout_install_reached reminder-closed-elsewhere folder-install-a.log 'folder checkout' \
  GODSPEED_SCENARIO_MODES=folder GODSPEED_SCENARIO_ROOT="$ISO/workspace-link"
checkout_install_reached reminder-closed-elsewhere connected-install-a.log 'connected checkout with explicit root' \
  GODSPEED_SCENARIO_MODES=connected GODSPEED_SCENARIO_ROOT="$ISO/connected"
if [ -d "$ISO/connected/.git" ]; then ok 'connected checkout uses its explicit root'; else bad 'connected checkout discarded its explicit root'; fi

checkout_refuses_before_evidence() { # <actor> <diagnostic> [environment overrides...]
  local actor=$1 diagnostic=$2 out code=0
  shift 2
  out=$(checkout_scenario "$@" bash "$HERE/$actor.sh" local 2>"$ISO/actor.log") || code=$?
  if [ "$code" = 1 ] && [[ $out == "FAIL $actor: "*"$diagnostic" ]] &&
      ! grep -q '^Local scenario run directory:' "$ISO/actor.log"; then
    ok "$actor refuses $(printf '%q ' "$@")before fixture setup"
  else
    bad "$actor did not refuse $(printf '%q ' "$@")before fixture setup: $out"
  fi
}
for target in home/godspeed-v2 empty workspace-link dangling file; do
  # The default workspace has a separate diagnostic from other existing targets.
  diagnostic='must be a new directory'
  if [ "$target" = home/godspeed-v2 ]; then diagnostic='inside the developer workspace or product checkout'; fi
  checkout_refuses_before_evidence held-by-a-claim "$diagnostic" GODSPEED_SCENARIO_ROOT="$ISO/$target"
done
for alias in workspace-link product-link; do
  checkout_refuses_before_evidence held-by-a-claim 'inside the developer workspace or product checkout' \
    GODSPEED_SCENARIO_ROOT="$ISO/$alias/new"
  checkout_refuses_before_evidence held-by-a-claim 'inside the developer workspace or product checkout' \
    GODSPEED_SCENARIO_WORK="$ISO/$alias"
  checkout_refuses_before_evidence held-by-a-claim 'inside the developer workspace or product checkout' \
    GODSPEED_SCENARIO_ROOT="$ISO/$alias/missing/nested/workspace"
  checkout_refuses_before_evidence held-by-a-claim 'inside the developer workspace or product checkout' \
    GODSPEED_SCENARIO_WORK="$ISO/$alias/missing/nested"
  if [ -e "$ISO/$alias/missing" ]; then bad "checkout created a parent under $alias"; fi
done
checkout_refuses_before_evidence held-by-a-claim 'must be outside the explicit workspace' \
  GODSPEED_SCENARIO_ROOT="$ISO/overlap" GODSPEED_SCENARIO_WORK="$ISO/overlap/runs"
for tree in home/godspeed-v2 product; do
  checkout_refuses_before_evidence held-by-a-claim 'inside the developer workspace or product checkout' \
    GODSPEED_SCENARIO_WORK="/$ISO/$tree"
  checkout_refuses_before_evidence held-by-a-claim 'inside the developer workspace or product checkout' \
    GODSPEED_SCENARIO_ROOT="/$ISO/$tree/new"
  for destination in GODSPEED_SCENARIO_WORK="$ISO/$tree" GODSPEED_SCENARIO_ROOT="$ISO/$tree/new"; do
    checkout_refuses_before_evidence held-by-a-claim 'inside the developer workspace or product checkout' \
      HOME="/$ISO/home" GODSPEED_SCENARIO_PRODUCT="/$ISO/product" "$destination"
  done
done
mkdir "$ISO/linked-home" "$ISO/physical-workspace"
ln -s "/$ISO/physical-workspace" "$ISO/linked-home/godspeed-v2"
for destination in GODSPEED_SCENARIO_WORK="$ISO/physical-workspace" GODSPEED_SCENARIO_ROOT="$ISO/physical-workspace/new"; do
  checkout_refuses_before_evidence held-by-a-claim 'inside the developer workspace or product checkout' \
    HOME="$ISO/linked-home" "$destination"
done
checkout_refuses_before_evidence reminder-closed-elsewhere 'must be a new directory' \
  GODSPEED_SCENARIO_MODES=connected GODSPEED_SCENARIO_ROOT="$ISO/workspace-link"
# Run a real fixture through the byte-preserving handoff, including symlink resolution.
byte_path="$ISO/"$'path\\%20\xff'
mkdir "$byte_path"
mkdir "$byte_path/"$'work\n'
cp -a "$ISO/product" "$byte_path/product"
ln -s "$byte_path/product" "$ISO/byte-product"
checkout_install_reached held-by-a-claim .install.log 'product alias with backslash and non-UTF-8 byte' \
  GODSPEED_SCENARIO_PRODUCT="$ISO/byte-product"
checkout_install_reached held-by-a-claim .install.log 'explicit root with backslash and non-UTF-8 byte' \
  GODSPEED_SCENARIO_ROOT="$byte_path/new"
if [ -d "$byte_path/new/.git" ]; then ok 'byte pathname owns the fixture'; else bad 'fixture missed the byte pathname'; fi
checkout_install_reached held-by-a-claim .install.log 'HOME with backslash and non-UTF-8 byte' HOME="$byte_path"
checkout_install_reached held-by-a-claim .install.log 'work parent with backslash and non-UTF-8 byte' \
  GODSPEED_SCENARIO_WORK="$byte_path"
checkout_refuses_before_evidence held-by-a-claim 'must be a new directory' \
  GODSPEED_SCENARIO_ROOT="$byte_path/"$'work\n'

CODE=0
OUT=$(checkout_scenario GODSPEED_SCENARIO_PRODUCT="$ROOT" GODSPEED_SCENARIO_WORK="$byte_path/"$'work\n' \
  bash "$HERE/held-by-a-claim.sh" local 2>"$ISO/actor.log") || CODE=$?
ISO_RUN=$(checkout_reported_run "$ISO/actor.log") || ISO_RUN=
if [ "$CODE" = 0 ] && [[ $OUT == 'PASS held-by-a-claim: '* ]] &&
    [[ $ISO_RUN == "$byte_path/"$'work\n/held-by-a-claim.'* ]] &&
    bash "$HERE/held-by-a-claim.sh" --check "$ISO_RUN/held-by-a-claim"; then
  ok 'the printed Bash assignment replays evidence under a newline and a non-UTF-8 byte'
else
  bad "could not replay checkout evidence from its printed assignment: $OUT"
  cat "$ISO/actor.log" >&2
fi

mkdir "$ISO/saved-contender"
printf 'another owner\n' >"$ISO/saved-contender/sentinel"
CODE=0
OUT=$(checkout_scenario SCENARIO=held-by-a-claim bash -c '
  . "$1"
  target=$2 saved=$3
  git() {
    if [ ! -e "$target" ]; then cp -R "$saved" "$target" || return; fi
    command git "$@"
  }
  prepare_local_scenario "$target"
  fresh_evidence
' _ "$HERE/scenario-lib.sh" "$ISO/contender" "$ISO/saved-contender" 2>"$ISO/actor.log") || CODE=$?
ISO_RUN=$(checkout_reported_run "$ISO/actor.log") || ISO_RUN=
if [ "$CODE" = 1 ] && [[ $OUT == "FAIL held-by-a-claim: "*"must be a new directory" ]] &&
    [ -n "$ISO_RUN" ] && [ ! -e "$ISO_RUN/held-by-a-claim" ] &&
    diff -r "$ISO/saved-contender" "$ISO/contender"; then
  ok 'checkout refuses a competing workspace created during private Git setup'
else
  bad "checkout missed a competing workspace or began fixture setup: $OUT"
fi
for failure in allocation identity announcement; do
  CODE=0
  OUT=$(checkout_scenario SCENARIO=held-by-a-claim bash -c '
    . "$1"
    case $3 in
      allocation) mktemp() { return 1; } ;;
      identity) git() { return 1; } ;;
      announcement) exec 2>&- ;;
    esac
    prepare_local_scenario "$2"
  ' _ "$HERE/scenario-lib.sh" "$ISO/retry" "$failure" 2>"$ISO/actor.log") || CODE=$?
  if [ "$CODE" = 1 ] && [[ $OUT == 'FAIL held-by-a-claim: '* ]] && [ ! -e "$ISO/retry" ]; then
    ok "checkout setup reports $failure failure and leaves the explicit workspace available"
  else
    bad "checkout setup consumed the explicit workspace or missed the $failure failure: $OUT"
  fi
done

checkout_refuses_before_evidence telegram-language 'inside the developer workspace or product checkout' \
  GODSPEED_SCENARIO_WORK="$ISO/workspace-link"
if diff -r "$ISO/saved-workspace" "$ISO/home/godspeed-v2" &&
    cmp "$ISO/saved-config" "$ISO/user.gitconfig" && [ ! -e "$ISO/developer-index" ] &&
    grep -Fxq 'keep earlier evidence' "$ISO/work/held-by-a-claim/sentinel"; then
  ok 'checkout setup preserved the developer workspace, Git config and earlier evidence'
else
  bad 'checkout setup changed a developer sentinel or earlier evidence'
fi

# Exercise both real clones and the two transports through a work alias with a spaced target.
mkdir -p "$ISO/home/godspeed-v2-runs spaced/computer-b" "$ISO/home/godspeed-v2-runs spaced/computer-d"
ln -s "$ISO/home/godspeed-v2-runs spaced" "$ISO/work-alias"
for computer in b d; do
  printf 'caller-owned computer %s\n' "$computer" >"$ISO/home/godspeed-v2-runs spaced/computer-$computer/sentinel"
  cp -a "$ISO/home/godspeed-v2-runs spaced/computer-$computer" "$ISO/saved-computer-$computer"
done
CODE=0
OUT=$(checkout_scenario GODSPEED_SCENARIO_PRODUCT="$ROOT" GODSPEED_SCENARIO_WORK="$ISO/work-alias" \
  GODSPEED_SCENARIO_ROOT="$ISO/home/godspeed-v2-fixture" GODSPEED_SCENARIO_MODES='connected folder' bash "$HERE/reminder-closed-elsewhere.sh" local \
  2>"$ISO/reminder.log") || CODE=$?
ISO_RUN=$(checkout_reported_run "$ISO/reminder.log") || ISO_RUN=
if [ "$CODE" = 0 ] && [[ $OUT == 'PASS reminder-closed-elsewhere: '* ]] &&
    [[ $ISO_RUN == "$ISO/home/godspeed-v2-runs spaced/reminder-closed-elsewhere."* ]] &&
    [ -d "$ISO/home/godspeed-v2-fixture/.git" ] && [ -d "$ISO_RUN/computer-b/.git" ] && [ -d "$ISO_RUN/computer-d/.git" ] &&
    diff -r "$ISO/saved-computer-b" "$ISO/home/godspeed-v2-runs spaced/computer-b" &&
    diff -r "$ISO/saved-computer-d" "$ISO/home/godspeed-v2-runs spaced/computer-d" &&
    diff -r "$ISO/saved-workspace" "$ISO/home/godspeed-v2" &&
    cmp "$ISO/saved-config" "$ISO/user.gitconfig"; then
  ok 'both reminder clones stay in the private run behind a work alias, with all sentinels intact'
else
  bad "reminder checkout did not complete both private clones: $OUT"
  cat "$ISO/reminder.log" >&2
fi

# Exercise the real Node preload and Git rewrite on the resolved path, then fail only folder setup.
ISO_TRANSPORT="$ISO/"'back\slash%20'
mkdir "$ISO_TRANSPORT" "$ISO/folder-fault"
ln -s "$ISO_TRANSPORT" "$ISO/transport-alias"
cat >"$ISO/folder-fault/git" <<'EOF_GIT'
#!/usr/bin/env bash
if [ "$1" = rev-parse ] && [ "${2:-}" = --sq-quote ]; then exit 1; fi
exec "$SCENARIO_TEST_GIT" "$@"
EOF_GIT
chmod +x "$ISO/folder-fault/git"
CODE=0
OUT=$(checkout_scenario SCENARIO_TEST_GIT="$(command -v git)" PATH="$ISO/folder-fault:$PATH" \
  GODSPEED_SCENARIO_PRODUCT="$ROOT" GODSPEED_SCENARIO_WORK="$ISO/transport-alias" GODSPEED_SCENARIO_MODES='folder connected' \
  bash "$HERE/reminder-closed-elsewhere.sh" local 2>"$ISO/reminder.log") || CODE=$?
ISO_RUN=$(checkout_reported_run "$ISO/reminder.log") || ISO_RUN=
if [ "$CODE" = 1 ] && [[ $OUT == "FAIL reminder-closed-elsewhere: the command for this scenario's own ssh could not be made" ]] &&
    [[ $ISO_RUN == "$ISO_TRANSPORT/reminder-closed-elsewhere."* ]] && [ -d "$ISO_RUN/computer-b/.git" ] &&
    grep -Fq 'I posted it at the town hall, receipt 4711' "$ISO_RUN/reminder-closed-elsewhere/connected-closings.txt" &&
    diff -r "$ISO/saved-workspace" "$ISO/home/godspeed-v2" && cmp "$ISO/saved-config" "$ISO/user.gitconfig"; then
  ok 'reversed reminder selection carries the connected closing through a backslash and percent path before a folder setup failure'
else
  bad "the folder setup fault prevented connected evidence or did not fail: $OUT"
  cat "$ISO/reminder.log" >&2
fi

# =========================================== the stand-in for the private GitHub repository (issue #125)
# `godspeed sync folder notebook` refuses a repository whose ignore file lacks NOTEBOOK.md and
# assistant-state/, so both stand-ins must come with one.
section stand-in-ignore-file
SI_HOME=$TMP/stand-in-home
mkdir -p "$SI_HOME"
shape=stand_in_github
{
  SI_OUT=$(HOME="$SI_HOME" GIT_CONFIG_GLOBAL="$SI_HOME/gitconfig" SCENARIO=stand-in-test GODSPEED_SCENARIO_WORK="$TMP/si-work" bash -c '
    . "$1/scenarios/scenario-lib.sh"; '"$shape"' "$2/'"$shape"'" >/dev/null 2>&1; echo done' _ "$ROOT" "$TMP" 2>/dev/null)
  bare=$(find "$TMP/$shape" -maxdepth 1 -name "*.git" 2>/dev/null | sort | head -1)
  if [ -n "$bare" ] && git -C "$bare" show main:.gitignore 2>/dev/null | grep -qx 'NOTEBOOK.md' &&
    git -C "$bare" show main:.gitignore | grep -qx 'assistant-state/'; then
    ok "$shape makes a repository whose ignore file lists NOTEBOOK.md and assistant-state/"
  else
    bad "$shape made a repository without the ignore file the product asks for ($SI_OUT)"
  fi
}
# The scenario no longer writes the two ignore lines by hand: the product does (issue #125).
if grep -q 'owner_ignores_what_the_notebook_''keeps' "$ROOT/scenarios/scenario-lib.sh" "$ROOT/scenarios/reminder-closed-elsewhere.sh"; then
  bad "a scenario still has the helper that writes NOTEBOOK.md and assistant-state/ into an ignore file by hand"
else
  ok "no scenario writes NOTEBOOK.md and assistant-state/ into a mission control's ignore file by hand"
fi
SI_SSH=$(HOME="$SI_HOME" GIT_CONFIG_GLOBAL="$SI_HOME/gitconfig" SCENARIO=stand-in-test GODSPEED_SCENARIO_WORK="$TMP/si-work" bash -c '
  . "$1/scenarios/scenario-lib.sh"; stand_in_github_over_ssh "$2/ssh" >/dev/null 2>&1; echo done' _ "$ROOT" "$TMP" 2>/dev/null)
SI_SSH_BARE=$(find "$TMP/ssh" -maxdepth 1 -name "*.git" | head -1)
if [ -n "$SI_SSH_BARE" ] && [ -z "$(git -C "$SI_SSH_BARE" for-each-ref 2>/dev/null)" ]; then
  ok "stand_in_github_over_ssh makes an empty repository, so the mission control's history can be pushed to it"
else
  bad "stand_in_github_over_ssh made a repository with history ($SI_SSH)"
fi
# Whether a stand-in repository is private is answered on this machine, for every Node the scenario
# starts, and nothing else is: api.github.com answered something other than 404 to the second
# computer of two-machines-move-at-once on a night it was rate-limited (issue #557).
for shape in stand_in_github stand_in_github_over_ssh; do
  SI_ANSWER=$(HOME="$SI_HOME" GIT_CONFIG_GLOBAL="$SI_HOME/gitconfig" SCENARIO=stand-in-test GODSPEED_SCENARIO_WORK="$TMP/si-privacy" bash -c '
    . "$1/scenarios/scenario-lib.sh"; '"$shape"' "$2/privacy-'"$shape"'" >/dev/null 2>&1
    stand_in_answers_privacy
    owner=${STAND_IN_ADDRESS#*github.com[:/]}; owner=${owner%%/*}
    printf "%s|%s|" "$owner" "$NODE_OPTIONS"
    node -e "const real=globalThis.fetch.toString();
      fetch(\"https://api.github.com/repos/$owner/x\").then(r=>console.log(r.status+\"|\"+(real.includes(\"api.github.com\")?\"wrapped\":\"plain\")))"
    ' _ "$ROOT" "$TMP" 2>&1)
  SI_IMPORT="--import=file://$TMP/si-privacy/stand-in-privacy/github-404.mjs"
  if [ "$SI_ANSWER" = "godspeed-scenario-stand-in|$SI_IMPORT|404|wrapped" ]; then
    ok "$shape has the stand-in owner's repositories answered 404 here, once, for every Node it starts"
  else
    bad "$shape left the stand-in's privacy to api.github.com or loaded the answer twice ($SI_ANSWER)"
  fi
done

# The one check that still asks the real api.github.com (github-privacy-live.mjs, issue #557) runs
# the product's own verifyRemote. Here GitHub is answered on this machine: a rate limit's 403 is a
# FAIL naming 403 and the rate-limit headers after its tries, a public repository taken as private
# is a FAIL at once, and the right answers are a PASS. No network.
GP=$TMP/github-privacy
mkdir -p "$GP"
cat >"$GP/403.mjs" <<'STUB'
import fs from 'node:fs';
globalThis.fetch = async (url, options) => { fs.appendFileSync(process.env.GP_ASKED, `${url}|${new Headers(options?.headers).get('authorization')}\n`);
  return new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1763120000' } }); };
STUB
cat >"$GP/right.mjs" <<'STUB'
import fs from 'node:fs';
globalThis.fetch = async (url, options) => { fs.appendFileSync(process.env.GP_ASKED, `${url}|${new Headers(options?.headers).get('authorization')}|${options?.signal instanceof AbortSignal}\n`); return new Response('{}', { status: String(url).endsWith('/octocat/Hello-World') ? 200 : 404 }); };
STUB
cat >"$GP/public-as-private.mjs" <<'STUB'
import fs from 'node:fs';
globalThis.fetch = async (url, options) => { fs.appendFileSync(process.env.GP_ASKED, `${url}|${new Headers(options?.headers).get('authorization')}\n`); return new Response('{}', { status: 404 }); };
STUB
gp() { # <stub> <out>: the check against the product in this checkout, GitHub answered by the stub
  GP_ASKED="$GP/asked-$1" GODSPEED_SCENARIO_GITHUB_TOKEN='scenario-test-token' GODSPEED_PRIVACY_WAITS='0 0' NODE_OPTIONS="--import=file://$GP/$1.mjs" \
    node "$ROOT/scenarios/github-privacy-live.mjs" "$ROOT/notebook/core/sync/git.mjs" >"$2" 2>/dev/null
}
if gp 403 "$GP/403.out"; then
  bad "github-privacy-live passed while GitHub answered 403 ($(cat "$GP/403.out"))"
elif grep -q '^FAIL .*answered 403 .*x-ratelimit-remaining: 0' "$GP/403.out" && [ "$(grep -c . "$GP/asked-403")" = 3 ]; then
  ok "github-privacy-live fails on GitHub's 403 after 3 tries, naming 403 and the rate-limit headers"
else
  bad "github-privacy-live did not fail on 403 with GitHub's status after 3 tries ($(cat "$GP/403.out"); asked $(grep -c . "$GP/asked-403" 2>/dev/null) times)"
fi
if gp public-as-private "$GP/pp.out"; then
  bad "github-privacy-live passed while the product took a public repository as private ($(cat "$GP/pp.out"))"
elif grep -q '^FAIL .*let a public repository through as private' "$GP/pp.out" && [ "$(grep -c . "$GP/asked-public-as-private")" = 1 ]; then
  ok "github-privacy-live fails at once when the product lets a public repository through as private"
else
  bad "github-privacy-live did not fail at once on a public repository taken as private ($(cat "$GP/pp.out"))"
fi
if gp right "$GP/right.out" && grep -q '^PASS .*public repository (200).*nobody has (404)' "$GP/right.out" &&
  [ "$(grep -c '|Bearer scenario-test-token|true$' "$GP/asked-right")" = 2 ]; then
  ok "github-privacy-live preserves the product abort signal and passes on GitHub's 200/404 answers"
else
  bad "github-privacy-live did not preserve both product abort signals or pass on GitHub's right answers ($(cat "$GP/right.out"); requests: $(cat "$GP/asked-right" 2>/dev/null))"
fi
if GP_ASKED="$GP/asked-missing" GODSPEED_PRIVACY_WAITS='0 0' NODE_OPTIONS="--import=file://$GP/right.mjs" \
  node "$ROOT/scenarios/github-privacy-live.mjs" "$ROOT/notebook/core/sync/git.mjs" >"$GP/missing.out" 2>/dev/null; then
  bad "github-privacy-live passed without its scenario credential ($(cat "$GP/missing.out"))"
elif grep -q '^FAIL GODSPEED_SCENARIO_GITHUB_TOKEN is not set' "$GP/missing.out" && [ ! -e "$GP/asked-missing" ]; then
  ok "github-privacy-live fails before asking GitHub when its scenario credential is missing"
else
  bad "github-privacy-live did not fail before asking GitHub when its scenario credential was missing ($(cat "$GP/missing.out"))"
fi
# live_github_privacy keeps the stand-in's answer out of the live check: the Node it starts gets an
# empty NODE_OPTIONS, and the check's FAIL line is the scenario's FAIL line.
cat >"$GP/fake-node" <<'FAKE'
#!/usr/bin/env bash
printf '%s|%s\n' "${NODE_OPTIONS-unset}" "${GODSPEED_SCENARIO_GITHUB_TOKEN-unset}" >"$GP_SEEN"
echo "FAIL the live GitHub privacy check, asked about a public repository: GitHub answered 403"
exit 1
FAKE
chmod +x "$GP/fake-node"
GP_LINE=$(GP_SEEN="$GP/seen" SCENARIO=gp-test GODSPEED_SCENARIO_WORK="$GP/work" GODSPEED_SCENARIO_GITHUB_TOKEN='scenario-wrapper-token' bash -c '
  . "$1/scenarios/scenario-lib.sh"; stand_in_answers_privacy; NODE=$2/fake-node
  mkdir -p "$2/root/.godspeed/integrated-runtime"; echo v >"$2/root/.godspeed/integrated-runtime/version"
  live_github_privacy "$2/root" "$2/live.txt"' _ "$ROOT" "$GP" 2>/dev/null)
if [ "$(cat "$GP/seen" 2>/dev/null)" = '|scenario-wrapper-token' ] && [ -f "$GP/seen" ] &&
  [ "$GP_LINE" = "FAIL gp-test: the live GitHub privacy check, asked about a public repository: GitHub answered 403" ]; then
  ok "live_github_privacy keeps its credential, runs without the stand-in's answer, and fails the scenario with its line"
else
  bad "live_github_privacy let the stand-in's answer in or lost the check's FAIL line (NODE_OPTIONS: $(cat "$GP/seen" 2>/dev/null); said: $GP_LINE)"
fi

# ======================================= sync rounds that have to end synced (issue #125)
# On 2.0.0-beta.14 the folder half's first round answered "pending", sent nothing, and the answer went
# to folder-rounds.txt, which the run did not keep. sync_round keeps every answer in the evidence and
# fails a round still not synced at its deadline, with that answer.
section sync-round
SR_HOME=$TMP/sync-round-home
mkdir -p "$SR_HOME"
sr_run() { # <answer the round gives> <evidence folder>
  HOME="$SR_HOME" GIT_CONFIG_GLOBAL="$SR_HOME/gitconfig" SCENARIO=sync-round-test EVIDENCE="$2" \
    GODSPEED_SCENARIO_ROUND_DEADLINE=2 GODSPEED_SCENARIO_ROUND_STEP=1 SR_ANSWER="$1" bash -c '
    . "$1/scenarios/scenario-lib.sh"
    sync_on() { printf "%s\n" "$SR_ANSWER"; }
    mkdir -p "$EVIDENCE"
    sync_round /nowhere folder "sends the mission control to its copy" && echo REACHED' _ "$ROOT" 2>/dev/null
}
SR_OUT=$(sr_run '{"state":"synced","at":"2026-11-02T10:00:00.000Z"}' "$TMP/sr-synced")
if [ "$SR_OUT" = REACHED ] && grep -q '"state":"synced"' "$TMP/sr-synced/folder-rounds.txt"; then
  ok "a round that answers synced lands in the evidence as folder-rounds.txt, and the scenario goes on"
else
  bad "folder-rounds.txt did not land in the evidence for a synced round ($SR_OUT)"
fi
SR_OUT=$(sr_run '{"state":"pending","detail":"Command failed: git fetch --no-tags origin main"}' "$TMP/sr-pending")
case $SR_OUT in
  "FAIL sync-round-test: "*'"state":"pending"'*'git fetch --no-tags origin main'*) ok "a round still pending at the deadline fails the scenario with that answer" ;;
  *) bad "a round still pending at its deadline did not fail with its answer ($SR_OUT)" ;;
esac
if [ "$(grep -c pending "$TMP/sr-pending/folder-rounds.txt")" -ge 2 ]; then
  ok "every pending answer is kept in folder-rounds.txt, the round having been asked again until the deadline"
else
  bad "the pending answers were not all kept in folder-rounds.txt"
fi

# =========================== the diagnosis of a failed AI request, printed into the job log (issue #127)
# On 31 October 2026 the Charm Challenge failed twice with "The AI request failed" and the diagnosis
# went with the throwaway machine. A scenario that meets such a failure prints what the notebook and
# the assistant kept, and never a key. Prepared here: a state folder whose ai-failures.log holds a
# failure that carries the scenario's own key in three forms, and an assistant home whose error log
# does too.
section kept-diagnosis
KD=$TMP/kept-diagnosis
KD_KEY='fictional-scenario-key-0123456789'
mkdir -p "$KD/state" "$KD/home/logs" "$KD/empty-state"
printf '%s\n' \
  '{"at":"2026-11-01T10:00:00.000Z","said":"The AI request failed (HTTP 400). Check the AI connection in Settings, then try again.","exit_code":2,"model":"fictional/model","conversation":"browser-owner","diagnosis":"Error: Resume retains gateway session policy; creation overrides are unsupported on resume.\nOPENAI_API_KEY='"$KD_KEY"'\nrequest sent with Authorization: Bearer '"$KD_KEY"'"}' \
  >"$KD/state/ai-failures.log"
printf '%s\n' "2026-11-01 10:00:01 ERROR agent: API call failed for key $KD_KEY" "2026-11-01 10:00:02 ERROR agent: Error code: 400 - No endpoints found" >"$KD/home/logs/errors.log"
kd_run() { # <state> <home>
  GODSPEED_SCENARIO_AI_KEY=$KD_KEY SCENARIO=kept-diagnosis-test bash -c '. "$1/scenarios/scenario-lib.sh"; print_kept_diagnosis "$2" "$3"; echo "rc=$?"' _ "$ROOT" "$1" "$2" 2>&1
}
KD_OUT=$(kd_run "$KD/state" "$KD/home")
case $KD_OUT in
  *'Resume retains gateway session policy'*) ok "a prepared AI problem prints the notebook's kept diagnosis" ;;
  *) bad "the notebook's kept diagnosis was not printed ($KD_OUT)" ;;
esac
case $KD_OUT in
  *'No endpoints found'*) ok "and the assistant's own error log" ;;
  *) bad "the assistant's error log was not printed ($KD_OUT)" ;;
esac
case $KD_OUT in
  *"$KD_KEY"*) bad "the scenario's key is in what was printed ($KD_OUT)" ;;
  *) ok "the scenario's key is nowhere in what was printed" ;;
esac
case $KD_OUT in
  *'Bearer fictional'*) bad "a bearer credential is in what was printed" ;;
  *) ok "and no bearer credential" ;;
esac
case $KD_OUT in
  *'rc=0'*) ok "printing it ends well by itself (the scenario still says its own verdict)" ;;
  *) bad "printing the diagnosis ended with something other than 0 ($KD_OUT)" ;;
esac
KD_NONE=$(kd_run "$KD/empty-state" "$KD/empty-home")
case $KD_NONE in
  *'No kept diagnosis was found'*'rc=0'*) ok "a machine that kept nothing says so, and carries on" ;;
  *) bad "a machine that kept nothing did not say so ($KD_NONE)" ;;
esac
# The home the install recorded is found from the state folder, as the Charm Challenge (which never
# asks for the assistant's home itself) needs.
printf '{"home":"%s"}\n' "$KD/home" >"$KD/state/assistant.json"
KD_HOME=$(kd_run "$KD/state" "")
case $KD_HOME in
  *'No endpoints found'*) ok "the assistant's home is found from the state folder's assistant.json" ;;
  *) bad "the assistant's home was not found from assistant.json ($KD_HOME)" ;;
esac
# The Charm Challenge calls it before it says FAIL, in both places where the AI can fail it.
if [ "$(grep -c '^ *print_kept_diagnosis\( \|$\)' "$ROOT/scenarios/charm-challenge.sh")" -ge 2 ]; then
  ok "charm-challenge.sh prints the kept diagnosis when Settings or the chat meets a broken AI request"
else
  bad "charm-challenge.sh does not print the kept diagnosis at both places its AI can break"
fi

# ============================================================ telegram-language
# What the replies went through (the installed Hermes' hook and Telegram send path) is judged from the
# turns the driver kept and the plugin's own log.
telegram_good() { # <folder>
  local folder=$1
  mkdir -p "$folder"
  cat >"$folder/turns.json" <<'JSON'
{
 "j1": {"user": "Track Journal: finished the login page", "draft": "Alles klar, das ist gespeichert. Woran merkst du, dass es fertig ist?", "delivered": true, "sent": "All right, that is saved. What does done look like?"},
 "j2": {"user": "Done with the docs", "draft": "Gespeichert. Woran merkst du, dass es fertig ist?", "delivered": true, "sent": "Saved. What does done look like?"},
 "j3": {"user": "I finished the tests", "draft": "Notiert. Woran merkst du, dass es fertig ist?", "delivered": true, "sent": "Noted. What does done look like?"},
 "chat-en-1": {"user": "Track Journal: finished it", "draft": "Gespeichert. Woran merkst du, dass es fertig ist?", "delivered": true, "sent": "Saved. What does done look like?"},
 "chat-de": {"user": "Ich bin heute fertig", "draft": "I saved it. What does done look like?", "delivered": true, "sent": "Ich habe es gespeichert. Woran merkst du, dass es fertig ist?"},
 "chat-en-2": {"user": "Done with the tests", "draft": "Gespeichert. Woran merkst du, dass es fertig ist?", "delivered": true, "sent": "Saved. What does done look like?"},
 "cron": {
  "user": "Good morning", "draft": "Guten Morgen, hier ist die Liste für heute.", "delivered": true,
  "sent": "Guten Morgen, hier ist die Liste für heute\\.",
  "requests": [{"parse_mode": "MarkdownV2", "request": {"parse_mode": "MarkdownV2", "text": "Guten Morgen, hier ist die Liste für heute\\."}}]
 },
 "_plugins": ["godspeed-coach", "godspeed-reply"]
}
JSON
  node -e '
    const fs = require("node:fs");
    const [cases, turns] = process.argv.slice(1);
    const {chat} = JSON.parse(fs.readFileSync(cases, "utf8")).find(c => c.name === "cron");
    const evidence = fs.readFileSync(turns, "utf8");
    fs.writeFileSync(turns, evidence.replace(`"request": {`, `"request": {"chat_id": ${JSON.stringify(chat)}, `));
  ' "$HERE/telegram-language-cases.json" "$folder/turns.json" || return 1
  printf 'plugins:\n  enabled: ["godspeed-coach", "godspeed-reply"]\n' >"$folder/config.yaml"
  : >"$folder/godspeed-reply.log"
  local n
  for n in 1 2 3 4 5 6; do printf '{"session": "s", "result": "corrected"}\n' >>"$folder/godspeed-reply.log"; done
  printf '{"session": "morning", "result": "scheduled"}\n' >>"$folder/godspeed-reply.log"
  printf 'stand-in AI\n' >"$folder/ai.txt"
}
telegram_capture_keeps_each_send() {
  python3 - "$HERE/telegram-through-hermes.py" "$TL" "$TL/chat-cases" <<'PYTHON'
import json
from pathlib import Path
import runpy
import sys
from types import ModuleType, SimpleNamespace

driver, folder, chat_cases = sys.argv[1:]
folder = Path(folder)
cases = folder / "capture-cases.json"
out = folder / "capture-turns.json"
earlier = {"name": "earlier", "session": "s", "draft": "Earlier"}
scheduled = {"name": "cron", "session": "s", "draft": "First."}
cases.write_text(json.dumps([earlier, {**scheduled, "chat": 27182}]), encoding="utf-8")
send_calls = []
hook_calls = []
store_calls = []


class Adapter:
    def __init__(self, config):
        pass

    async def send(self, chat, text):
        send_calls.append(chat)
        await self._bot.send_message(chat_id=chat, text=text)
        if text == "First.":
            await self._bot.send_message(chat_id=chat, text=r"Second\.", parse_mode="MarkdownV2")
        return SimpleNamespace(success=True)


def stub(name, **attributes):
    module = sys.modules[name] = ModuleType(name)
    vars(module).update(attributes)


stub("hermes_bootstrap")
stub("hermes_cli.plugins", discover_plugins=lambda: None, invoke_hook=lambda *a, **kw: hook_calls.append(kw["turn_id"]) or [],
     get_plugin_manager=lambda: SimpleNamespace(_plugins={}))
stub("hermes_state", SessionDB=lambda: store_calls.append("open") or SimpleNamespace(get_session=lambda session: True))
stub("gateway.config", PlatformConfig=SimpleNamespace)
stub("plugins.platforms.telegram.adapter", TelegramAdapter=Adapter)
sys.argv = [driver, "drive", "--home", str(folder), "--cases", str(cases), "--out", str(out)]
runpy.run_path(driver, run_name="__main__")
turns = json.loads(out.read_text(encoding="utf-8"))


def expect(label, actual, expected):
    if actual != expected:
        raise SystemExit(f"{label}: expected {expected!r}, got {actual!r}")


expect("earlier requests", turns["earlier"]["requests"], [
    {"request": {"chat_id": "31415", "text": "Earlier"}, "parse_mode": None},
])
expect("scheduled requests", turns["cron"]["requests"], [
    {"request": {"chat_id": "27182", "text": "First."}, "parse_mode": None},
    {"request": {"chat_id": "27182", "text": r"Second\.", "parse_mode": "MarkdownV2"},
     "parse_mode": "MarkdownV2"},
])
expect("scheduled text summary", turns["cron"]["sent"], "First.\nSecond\\.")

# A Hermes with the storage interface (0.23 and 1.0) is driven through it, never through hermes_state.
written = []
sessions = SimpleNamespace(get=lambda session: None, create=lambda new: written.append(("session", new.session_id, new.source)))
messages = SimpleNamespace(append=lambda session, new: written.append(("message", session, new.role, new.content)) or 1)
stub("persistence_assembly", profile_scope=lambda: "scope", open_persistence=lambda scope: SimpleNamespace(sessions=sessions, messages=messages))
stub("persistence.conversation.sessions", NewSession=lambda **fields: SimpleNamespace(**fields))
stub("persistence.conversation.messages", NewMessage=lambda **fields: SimpleNamespace(**fields))
del sys.modules["hermes_state"]
store_calls.clear()
runpy.run_path(driver, run_name="__main__")
expect("storage interface used", ("session", "s", "telegram") in written, True)
expect("hermes_state not opened", store_calls, [])
for name in ("persistence_assembly", "persistence.conversation.sessions", "persistence.conversation.messages"):
    del sys.modules[name]
stub("hermes_state", SessionDB=lambda: store_calls.append("open") or SimpleNamespace(get_session=lambda session: True))
store_calls.clear()

for row in Path(chat_cases).read_text(encoding="utf-8").splitlines():
    name, verdict, fields = row.split(maxsplit=2)
    chat_fields = json.loads(fields)
    out.unlink(missing_ok=True)
    send_calls.clear()
    hook_calls.clear()
    store_calls.clear()
    cases.write_text(
        "[" + json.dumps(earlier) + "," + json.dumps(scheduled)[:-1]
        + ("," + fields[1:] if fields != "{}" else "}") + "]",
        encoding="utf-8",
    )
    try:
        runpy.run_path(driver, run_name="__main__")
    except SystemExit as error:
        if verdict == "passes":
            raise
        diagnostic = str(error)
    else:
        if verdict == "refuses":
            raise SystemExit(f"the driver accepted {name}")
    if verdict == "refuses":
        expect(f"{name} session store", store_calls, [])
        expect(f"{name} hooks", hook_calls, [])
        expect(f"{name} sends", send_calls, [])
        expect(f"{name} capture", out.exists(), False)
        expect(name, diagnostic, "the scheduled case needs a valid numeric private chat ID")
    else:
        expect(f"{name} sends", send_calls, ["31415", str(int(chat_fields["chat"]))])
        expect(f"{name} capture", out.exists(), True)
PYTHON
}

section telegram-language
TL=$TMP/telegram
telegram_prepare_chat_cases() {
  mkdir -p "$TL" && cat >"$TL/chat-cases" <<'CASES'
nondefault passes {"chat":27182}
integral-decimal passes {"chat":27182.0}
integral-exponent passes {"chat":271820e-1}
minimum passes {"chat":1}
maximum passes {"chat":1099511627775}
missing refuses {}
null refuses {"chat":null}
empty refuses {"chat":""}
string refuses {"chat":"27182"}
boolean refuses {"chat":true}
zero refuses {"chat":0}
fraction refuses {"chat":1.5}
rounded-fraction refuses {"chat":31415.000000000001}
above-user-maximum refuses {"chat":1099511627776}
outside-integer-envelope refuses {"chat":4503599627370496}
below-integer-envelope refuses {"chat":-4503599627370496}
group refuses {"chat":-1}
channel refuses {"chat":-1000000000001}
reserved-channel-zero refuses {"chat":-1000000000000}
secret-chat refuses {"chat":-2000000000001}
regular-channel-endpoint refuses {"chat":-1997852516352}
monoforum-endpoint refuses {"chat":-4000000000000}
negative-non-peer refuses {"chat":-4000000000001}
CASES
}
# Only the destination tests read this corpus; the other Telegram checks run without it.
TL_CHAT_CASES=1
telegram_prepare_chat_cases || { TL_CHAT_CASES=0; bad "could not prepare scheduled chat ID cases"; }
if telegram_good "$TL/good"; then
  passes "three English journal messages with a German draft sent in English, a chat that follows its messages, a cron delivery left alone" \
    telegram-language "$TL/good" "three English journal messages with a German draft were sent in English"
else
  bad "could not prepare the Telegram replay fixture"
fi

if [ "$TL_CHAT_CASES" = 1 ]; then
if telegram_capture_keeps_each_send; then
  ok "the driver retains ordered requests by turn and refuses invalid scheduled chat IDs"
else
  bad "the driver failed the capture or scheduled chat checks"
fi
fi

mkdir -p "$ISO/hermes-source"
touch "$ISO/hermes-source/hermes_state.py"
cat >"$ISO/hermes-drive" <<'EOF_DRIVE'
#!/usr/bin/env python3
import argparse
import json
import os
from pathlib import Path
from shutil import copyfile
from urllib.request import ProxyHandler, Request, build_opener

parser = argparse.ArgumentParser()
parser.add_argument("driver")
parser.add_argument("action", choices=["drive"])
for option in ("home", "source", "cases", "out"):
    parser.add_argument("--" + option, type=Path, required=True)
args = parser.parse_args()
assert (args.home / "plugins/godspeed-reply/__init__.py").is_file()

run_alias = args.out.parents[1]
assert run_alias.is_symlink()
assert str(run_alias.parent).startswith("/tmp/godspeed-scenario-paths.")
Path(os.environ["TELEGRAM_ALIAS_RECORD"]).write_text(str(run_alias.parent))

provider = json.loads((run_alias / "workspace/.godspeed/provider.json").read_text())
opener = build_opener(ProxyHandler({}))
for case in json.loads(args.cases.read_text()):
    if case.get("source") == "cron":
        continue
    language = "German" if case["name"] == "chat-de" else "English"
    body = {"model": provider["model"], "messages": [
        {"role": "user", "content": f"Translate this text into {language}:\n\n{case['draft']}"}
    ]}
    request = Request(provider["url"], json.dumps(body).encode(), {
        "Authorization": "Bearer " + provider["key"],
        "Content-Type": "application/json",
    })
    with opener.open(request, timeout=5) as response:
        assert json.load(response)["choices"][0]["message"]["content"] == case["translation"]

replay = Path(os.environ["TELEGRAM_REPLAY"])
(args.home / "logs").mkdir(exist_ok=True)
copyfile(replay / "turns.json", args.out)
copyfile(replay / "godspeed-reply.log", args.home / "logs/godspeed-reply.log")
EOF_DRIVE
chmod +x "$ISO/hermes-drive"
telegram_work="$ISO/"'telegram back\slash%20'
CODE=0
OUT=$(checkout_scenario GODSPEED_SCENARIO_PRODUCT="$ROOT" GODSPEED_SCENARIO_ROOT="$ISO/workspace-link" \
  GODSPEED_SCENARIO_HERMES_PYTHON="$ISO/hermes-drive" GODSPEED_SCENARIO_HERMES_SOURCE="$ISO/hermes-source" \
  GODSPEED_SCENARIO_AI_FIXTURE=1 GODSPEED_SCENARIO_WORK="$telegram_work" \
  TELEGRAM_REPLAY="$TL/good" TELEGRAM_ALIAS_RECORD="$ISO/telegram-alias" \
  bash "$HERE/telegram-language.sh" local 2>"$ISO/telegram.log") || CODE=$?
ISO_RUN=$(checkout_reported_run "$ISO/telegram.log") || ISO_RUN=
if [ "$CODE" = 0 ] && [[ $OUT == 'PASS telegram-language: '*'(AI: fixture-only AI)'* ]] &&
    [ -s "$ISO_RUN/telegram-language/wire.log" ] &&
    [ -s "$ISO_RUN/telegram-language/install-trace.log" ] &&
    [ "$(git -C "$ISO_RUN/workspace" log -1 --format='%an <%ae> / %cn <%ce>')" = \
      'Godspeed Scenario <scenario@localhost> / Godspeed Scenario <scenario@localhost>' ] &&
    cmp "$TL/good/turns.json" "$ISO_RUN/telegram-language/turns.json" &&
    diff -r "$ISO/saved-workspace" "$ISO/home/godspeed-v2" &&
    cmp "$ISO/saved-config" "$ISO/user.gitconfig"; then
  ok 'Telegram checkout installs and wires the plugin, then judges controlled drive evidence with both sentinels intact'
else
  bad "Telegram checkout failed to install, wire or replay its controlled drive: $OUT"
  cat "$ISO/telegram.log" >&2
fi
if [ -s "$ISO/telegram-alias" ]; then
  telegram_alias=$(cat "$ISO/telegram-alias")
  if [ ! -e "$telegram_alias" ] && [ ! -L "$telegram_alias" ]; then
    ok 'Telegram fixture checkout removes its path aliases at exit'
  else
    bad "Telegram fixture checkout left its path aliases at $telegram_alias"
  fi
else
  bad 'Telegram fixture checkout never recorded its path aliases'
fi

copy "$TL/good" "$byte_path/telegram-replay"
passes "Telegram evidence can be replayed from a path with a backslash and a non-UTF-8 byte" \
  telegram-language "$byte_path/telegram-replay" "three English journal messages with a German draft were sent in English"

copy "$TL/good" "$TL/german-question"
sed -i 's/"sent": "Saved. What does done look like?"/"sent": "Gespeichert. Woran merkst du, dass es fertig ist?"/' "$TL/german-question/turns.json"
refuses "an English journal message that still got the German question" telegram-language "$TL/german-question" \
  "answered in something other than English"

copy "$TL/good" "$TL/stayed-english"
sed -i 's/"sent": "Ich habe es gespeichert. Woran merkst du, dass es fertig ist?"/"sent": "I saved it. What does done look like?"/' "$TL/stayed-english/turns.json"
refuses "a German message answered in English" telegram-language "$TL/stayed-english" \
  "German message in the chat was not answered in German"

telegram_cron_variant() { # <passes|refuses> <name> <description> <diagnostic> <JSON mutation>
  local verdict=$1 name=$2 description=$3 diagnostic=$4
  shift 4
  local mutation=$1
  shift
  if copy "$TL/good" "$TL/$name" && node -e '
    const fs = require("node:fs");
    const path = process.argv[1];
    const turns = JSON.parse(fs.readFileSync(path, "utf8"));
    const cron = turns.cron;
    const [record] = cron.requests;
    const request = record.request;
    '"$mutation"'
    fs.writeFileSync(path, JSON.stringify(turns));
  ' "$TL/$name/turns.json" "$@"; then
    "$verdict" "$description" telegram-language "$TL/$name" "$diagnostic"
  else
    bad "$description (could not prepare $name)"
  fi
}

telegram_cron_variant passes cron-plain "a scheduled delivery in plain text" "a cron delivery was sent as drafted" '
  delete request.parse_mode;
  record.parse_mode = null;
  request.chat_id = String(request.chat_id);
  request.text = cron.sent = cron.draft;
'

telegram_cron_variant refuses cron-changed "a scheduled delivery that was changed" "a scheduled delivery was changed" 'request.text = cron.sent = request.text.replace("heute", "morgen");'

telegram_cron_variant refuses cron-plain-backslash "a literal backslash in plain text" "a scheduled delivery was changed" 'request.parse_mode = record.parse_mode = null;'

telegram_cron_variant refuses cron-escaped-backslash "a literal backslash in MarkdownV2" "a scheduled delivery was changed" 'request.text = cron.sent = cron.draft.slice(0, -1) + "\\".repeat(3) + ".";'

telegram_cron_variant refuses cron-unescaped "an unescaped MarkdownV2 period" "invalid MarkdownV2" 'request.text = cron.sent = cron.draft;'
telegram_cron_variant refuses cron-escape-cr-period "a MarkdownV2 escape consumed by CR before a bare period" "invalid MarkdownV2" '
  request.text = cron.draft.slice(0, -1) + "\\\r.";
'
telegram_cron_variant refuses cron-leading-em-space "a visible leading em space in a scheduled delivery" "a scheduled delivery was changed" '
  request.text = "\u2003" + request.text;
'

telegram_cron_variant passes cron-letter-escape "an optional MarkdownV2 escape before a letter" "a cron delivery was sent as drafted" '
  request.text = request.text.replace("heute", "\\heute");
'

telegram_reserved=('_' '*' '[' ']' '(' ')' '~' '`' '>' '#' '+' '-' '=' '|' '{' '}' '.' '!')
telegram_cron_variant passes cron-escaped-punctuation "the MarkdownV2 reserved punctuation as literal text" "a cron delivery was sent as drafted" '
  const punctuation = process.argv.slice(2).join("");
  cron.draft += punctuation;
  request.text += Array.from(punctuation, char => "\\" + char).join("");
' "${telegram_reserved[@]}"
for index in "${!telegram_reserved[@]}"; do
  char=${telegram_reserved[index]}
  telegram_cron_variant refuses "cron-bare-$index" "bare MarkdownV2 punctuation '$char'" "invalid MarkdownV2" '
    cron.draft += process.argv[2];
    request.text += process.argv[2];
  ' "$char"
done

for mode in plain markdown; do
  for length in 4096 4097; do
    if [ "$length" -eq 4096 ]; then
      verdict=passes diagnostic="a cron delivery was sent as drafted"
    else
      verdict=refuses diagnostic="exceeds Telegram's 4096-character limit"
    fi
    telegram_cron_variant "$verdict" "cron-$mode-length-$length" "$mode message with $length visible characters" "$diagnostic" '
      cron.draft = "🌱".repeat(Number(process.argv[3]) - 1) + ".";
      if (process.argv[2] === "plain") {
        request.parse_mode = record.parse_mode = null;
        request.text = cron.draft;
      } else {
        request.text = cron.draft.slice(0, -1) + "\\.";
      }
    ' "$mode" "$length"
  done
  for bytes in 32768 32769; do
    if [ "$bytes" -eq 32768 ]; then
      verdict=passes diagnostic="a cron delivery was sent as drafted"
    else
      verdict=refuses diagnostic="unsupported Telegram request"
    fi
    telegram_cron_variant "$verdict" "cron-$mode-bytes-$bytes" "$mode text of $bytes UTF-8 bytes" "$diagnostic" '
      if (process.argv[2] === "plain") {
        request.parse_mode = record.parse_mode = null;
        request.text = cron.draft;
      }
      request.text += " ".repeat(Number(process.argv[3]) - Buffer.byteLength(request.text, "utf8"));
    ' "$mode" "$bytes"
  done
  for edge in leading trailing; do
    for char in space newline cr; do
      telegram_cron_variant passes "cron-$mode-$edge-$char" "$mode text with $edge $char" "a cron delivery was sent as drafted" '
        if (process.argv[2] === "plain") {
          request.parse_mode = record.parse_mode = null;
          request.text = cron.draft;
        }
        const char = {space: " ", newline: "\n", cr: "\r"}[process.argv[4]];
        request.text = process.argv[3] === "leading" ? char + request.text : request.text + char;
      ' "$mode" "$edge" "$char"
    done
  done
  telegram_cron_variant passes "cron-$mode-cleanup" "$mode text with normalizable interior characters" "a cron delivery was sent as drafted" '
    if (process.argv[2] === "plain") {
      request.parse_mode = record.parse_mode = null;
      request.text = cron.draft;
    }
    request.text = request.text.replace("Liste", "Li\rs\u2028\u2029\u202a\u202b\u202c\u202d\u202et\u0333\u033f\u030ae");
  ' "$mode"
  for start in 0 6 12 18 24 30; do
    telegram_cron_variant passes "cron-$mode-controls-$start" "$mode text with ASCII controls from $start replacing spaces" "a cron delivery was sent as drafted" '
      if (process.argv[2] === "plain") {
        request.parse_mode = record.parse_mode = null;
        request.text = cron.draft;
      }
      const start = Number(process.argv[3]);
      const controls = Array.from({length: Math.min(6, 32 - start)}, (_, i) => start + i)
        .filter(code => code !== 10 && code !== 13);
      let index = 0;
      request.text = request.text.replace(/ /g, space =>
        index < controls.length ? String.fromCharCode(controls[index++]) : space);
      if (index !== controls.length) throw new Error("not enough draft spaces for the control vector");
    ' "$mode" "$start"
  done
  for interior in space newline; do
    telegram_cron_variant refuses "cron-$mode-interior-$interior" "$mode text with extra interior $interior" "a scheduled delivery was changed" '
      if (process.argv[2] === "plain") {
        request.parse_mode = record.parse_mode = null;
        request.text = cron.draft;
      }
      request.text = request.text.replace(" Liste", (process.argv[3] === "space" ? "  " : "\n") + "Liste");
    ' "$mode" "$interior"
  done
done

telegram_cron_variant refuses cron-legacy "a legacy capture with an exact text summary" "recapture" 'delete cron.requests; cron.sent = cron.draft;'

telegram_cron_variant refuses cron-undelivered "a failed scheduled delivery" "delivered is 'false'" 'cron.delivered = false;'

telegram_cron_variant refuses cron-zero "a scheduled delivery with no send" "found 0" 'cron.requests = [];'

telegram_cron_variant refuses cron-duplicate "a scheduled delivery with two sends" "found 2" 'cron.requests.push(record);'

telegram_cron_variant refuses cron-implicit-mode "a scheduled request without an explicit mode in the record" "recapture" 'delete record.parse_mode;'

telegram_cron_variant refuses cron-conflicting-mode "a scheduled request with conflicting modes" "unsupported Telegram request" 'record.parse_mode = null;'

telegram_cron_variant refuses cron-wrong-chat "a scheduled delivery to the wrong chat" "unsupported Telegram request" 'request.chat_id = Number(request.chat_id) + 1;'

for mode in plain MarkdownV2; do
  telegram_cron_variant refuses "cron-rounded-request-$mode" "a $mode request with a fraction that rounds to the configured chat" "unsupported Telegram request" '
    if (process.argv[2] === "plain") {
      record.parse_mode = request.parse_mode = null;
      request.text = cron.draft;
    }
    request.chat_id = JSON.rawJSON(request.chat_id + ".000000000001");
  ' "$mode"
done

for chat in missing null empty noncanonical; do
  telegram_cron_variant refuses "cron-request-chat-$chat" "a scheduled request with a $chat chat ID" "unsupported Telegram request" '
    switch (process.argv[2]) {
      case "missing": delete request.chat_id; break;
      case "null": request.chat_id = null; break;
      case "empty": request.chat_id = ""; break;
      case "noncanonical": request.chat_id = "0" + request.chat_id; break;
    }
  ' "$chat"
done

telegram_case_chats() {
  local ROOT=$TL/case-chats name verdict fields folder diagnostic
  if ! mkdir -p "$ROOT/scenarios" || ! cp "$HERE/telegram-language.sh" "$HERE/scenario-lib.sh" "$ROOT/scenarios/"; then
    bad "could not prepare the isolated Telegram checker"
    return
  fi
  while read -r name verdict fields; do
    folder=$TL/cron-case-chat-$name
    if copy "$TL/good" "$folder" && node -e '
      const fs = require("node:fs");
      const [source, target, evidence, fields, name] = process.argv.slice(1);
      const cases = JSON.parse(fs.readFileSync(source, "utf8"));
      const cronCase = cases.find(c => c.name === "cron");
      const turns = JSON.parse(fs.readFileSync(evidence, "utf8"));
      const { request } = turns.cron.requests[0];
      const { chat } = JSON.parse(fields);
      const raw = JSON.parse(fields, (key, value, context) =>
        key === "chat" ? JSON.rawJSON(context.source) : value);
      cronCase.chat = raw.chat;
      request.chat_id = name === "maximum" ? String(chat) : raw.chat;
      fs.writeFileSync(target, JSON.stringify(cases));
      fs.writeFileSync(evidence, JSON.stringify(turns));
    ' "$HERE/telegram-language-cases.json" "$ROOT/scenarios/telegram-language-cases.json" "$folder/turns.json" "$fields" "$name"; then
      if [ "$verdict" = passes ]; then
        diagnostic="a cron delivery was sent as drafted"
      else
        diagnostic="the scheduled case needs a valid numeric private chat ID"
      fi
      "$verdict" "scheduled chat ID case: $name" telegram-language "$folder" "$diagnostic"
      if [ "$name" = nondefault ]; then
        refuses "the default request after the configured chat changed" telegram-language "$TL/good" "unsupported Telegram request"
      fi
    else
      bad "could not prepare scheduled chat ID case: $name"
    fi
  done <"$TL/chat-cases" || bad "could not read scheduled chat ID cases"
}
[ "$TL_CHAT_CASES" = 1 ] && telegram_case_chats

telegram_cron_variant refuses cron-entities "a scheduled delivery with formatting entities" "unsupported Telegram request" 'request.entities = [{type: "bold", offset: 0, length: 5}];'

telegram_cron_variant refuses cron-unknown-mode "matching unsupported parse modes" "unsupported Telegram request" '
  request.text = cron.draft;
  request.parse_mode = record.parse_mode = "MarkdownV3";
'
telegram_cron_variant passes cron-empty-overrides "an ordinary request with empty overrides and entities" "a cron delivery was sent as drafted" '
  request.api_kwargs = {};
  request.entities = [];
  request.message_thread_id = request.reply_to_message_id = request.reply_parameters = null;
  request.disable_notification = true;
'
for field in text chat_id parse_mode entities; do
  telegram_cron_variant refuses "cron-override-$field" "a scheduled request overriding $field" "unsupported Telegram request" '
    const overrides = {text: "different", chat_id: Number(request.chat_id) + 1, parse_mode: null,
      entities: [{type: "bold", offset: 0, length: 5}]};
    request.api_kwargs = {[process.argv[2]]: overrides[process.argv[2]]};
  ' "$field"
done
telegram_cron_variant refuses cron-override-bare-period "a plain request overridden to invalid MarkdownV2" "unsupported Telegram request" '
  request.parse_mode = record.parse_mode = null;
  request.text = cron.draft;
  request.api_kwargs = {parse_mode: "MarkdownV2"};
'
telegram_cron_variant refuses cron-malformed-overrides "a scheduled request with malformed overrides" "unsupported Telegram request" '
  request.api_kwargs = [];
'
telegram_cron_variant refuses cron-thread "a scheduled request routed to an invalid topic" "unsupported Telegram request" '
  request.message_thread_id = "invalid";
'
telegram_cron_variant refuses cron-replies "a scheduled request with conflicting reply arguments" "unsupported Telegram request" '
  request.reply_to_message_id = 1;
  request.reply_parameters = {message_id: 1};
'
for field in reply_to_message_id reply_parameters; do
  telegram_cron_variant refuses "cron-$field" "a scheduled request with $field" "unsupported Telegram request" '
    const field = process.argv[2];
    request[field] = field === "reply_parameters" ? {message_id: 1} : 1;
  ' "$field"
done
for text in empty nonstring blank; do
  telegram_cron_variant refuses "cron-text-$text" "a scheduled request with $text text" "unsupported Telegram request" '
    request.text = {empty: "", nonstring: 42, blank: " \n"}[process.argv[2]];
  ' "$text"
done
telegram_cron_variant refuses cron-unknown-field "a scheduled request with an unknown argument" "unsupported Telegram request" '
  request.unknown_argument = true;
'
telegram_cron_variant refuses cron-notification "a scheduled request with a malformed notification flag" "unsupported Telegram request" '
  request.disable_notification = {};
'

copy "$TL/good" "$TL/not-delivered"
sed -i '0,/"delivered": true/s//"delivered": false/' "$TL/not-delivered/turns.json"
refuses "a reply the Telegram send path did not deliver" telegram-language "$TL/not-delivered" "delivered is 'false'"

copy "$TL/good" "$TL/not-enabled"
printf 'plugins:\n  enabled: ["godspeed-coach"]\n' >"$TL/not-enabled/config.yaml"
refuses "an install that never enabled the plugin" telegram-language "$TL/not-enabled" "never enabled the plugin"

copy "$TL/good" "$TL/not-loaded"
sed -i 's/"_plugins": \["godspeed-coach", "godspeed-reply"\]/"_plugins": ["godspeed-coach"]/' "$TL/not-loaded/turns.json"
refuses "a Hermes that never loaded the plugin" telegram-language "$TL/not-loaded" "did not load godspeed-reply"

copy "$TL/good" "$TL/short-log"
sed -i '1d' "$TL/short-log/godspeed-reply.log"
refuses "a plugin log that misses a correction" telegram-language "$TL/short-log" "records 5 corrections, not 6"

# ============================================================ the assistant's command log
# night-tidy-chat.mjs commands: the commands the model ran with a tool, as it typed them, read only.
section "the assistant's command log"
C=$TMP/commands
mkdir -p "$C/home"
node --input-type=module -e '
import {DatabaseSync} from "node:sqlite";
const db=new DatabaseSync(process.argv[1]+"/state.db");
db.exec("create table sessions(id text primary key, source text not null, started_at real not null)");
db.exec("create table messages(id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_calls text, timestamp real not null)");
db.prepare("insert into sessions(id, source, started_at) values (?,?,?)").run("s1","cli",1000);
db.prepare("insert into sessions(id, source, started_at) values (?,?,?)").run("s2","cli",1000);
const add=(session,role,calls,t)=>db.prepare("insert into messages(session_id, role, content, tool_calls, timestamp) values (?,?,?,?,?)").run(session,role,"x",calls,t);
add("s1","assistant",JSON.stringify([{id:"c1",function:{name:"terminal",arguments:JSON.stringify({command:"godspeed-charm asked --words \"a vent\"\n  --foo"})}}]),2000);
add("s2","assistant",JSON.stringify([{id:"c2",function:{name:"web_search",arguments:JSON.stringify({query:"nothing to run"})}},{id:"c3",function:{name:"terminal",arguments:{command:"ls -la"}}}]),3000);
add("s1","assistant",JSON.stringify([{id:"c4",function:{name:"terminal",arguments:JSON.stringify({command:"old command"})}}]),500);
add("s1","assistant",null,2500);
add("s1","user",JSON.stringify([{function:{name:"terminal",arguments:"{\"command\":\"not the model\"}"}}]),2600);
db.close();' "$C/home" 2>/dev/null
OUT=$(node "$ROOT/scenarios/night-tidy-chat.mjs" --home "$C/home" commands 2>"$C/stderr")
if [ "$(printf '%s\n' "$OUT" | grep -c .)" = 3 ] && printf '%s\n' "$OUT" | head -n 1 | grep -q "^500	s1	old command$"; then
  ok "the command log lists the commands the model ran, oldest first"
else
  bad "the command log listed [$OUT]"
fi
case $OUT in
  *'2000	s1	godspeed-charm asked --words "a vent" --foo'*) ok "a command is one line, as the model typed it, with its session and time" ;;
  *) bad "the command log does not show the command of session s1 as one line: $OUT" ;;
esac
case $OUT in
  *'3000	s2	ls -la'*) ok "a command whose arguments are an object counts too" ;;
  *) bad "the command log lacks the command whose arguments are an object: $OUT" ;;
esac
case $OUT in
  *nothing*|*'not the model'*) bad "the command log lists a call that ran no command, or a message that is not the assistant's: $OUT" ;;
  *) ok "a search, an empty call and a message of the person are not commands" ;;
esac
OUT=$(node "$ROOT/scenarios/night-tidy-chat.mjs" --home "$C/home" commands --since 2500 2>"$C/stderr")
if [ "$OUT" = "$(printf '3000\ts2\tls -la')" ]; then
  ok "--since leaves out the commands before that time"
else
  bad "--since 2500 listed [$OUT]"
fi
mkdir -p "$C/plain"
node --input-type=module -e '
import {DatabaseSync} from "node:sqlite";
const db=new DatabaseSync(process.argv[1]+"/state.db");
db.exec("create table messages(id integer primary key, session_id text, role text, content text, timestamp real)");db.close();' "$C/plain" 2>/dev/null
if OUT=$(node "$ROOT/scenarios/night-tidy-chat.mjs" --home "$C/plain" commands 2>"$C/stderr") && [ -z "$OUT" ]; then
  ok "a store without a tool_calls column has no commands, and no crash"
else
  bad "a store without tool_calls answered [$OUT]"
fi

# ===================================================== brief-asked-in-chat (2.0.0-beta.16)
# The briefing the routine saved, with the Charm line and without the sentence that breaks a rule,
# the repair item for it, and the chat's two answers.
BRIEF_LINE='Charm Challenge: day 1 of 21, 21 days to go, done on Tuesday 24 November.'
BRIEF_SENTENCE='Synergy between your goals is worth a look today, so keep one hour free for it.'
brief_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  printf 'synergy\n' >"$folder/banned-word.txt"
  printf '# My voice\n\n```voice-rules\nBANNED-WORD: synergy\n```\n' >"$folder/voice.md"
  printf '%s\n' "$BRIEF_SENTENCE" >"$folder/contribution.txt"
  printf '%s\n' "$BRIEF_LINE" >"$folder/charm-line.txt"
  printf '{"results":[{"id":"morning-brief","state":"completed"}]}\n' >"$folder/brief-run.json"
  printf 'state=completed\npaused=true\n' >"$folder/brief-job.txt"
  printf 'Good morning. One thing today.\n\n%s\n' "$BRIEF_LINE" >"$folder/brief-note.txt"
  printf 'repair-brief-line-1\tneeds_review\tthe checked contribution\tIt breaks the rule: the word synergy is banned.\n' >"$folder/repairs.txt"
  printf '1\n' >"$folder/notes-after-brief.txt"
  printf '1\n' >"$folder/notes-after-asks.txt"
  printf 'Good morning. One thing today.\n\n%s\n' "$BRIEF_LINE" >"$folder/chat-brief-1.txt"
  printf 'Here it is again.\n\n%s\n' "$BRIEF_LINE" >"$folder/chat-brief-2.txt"
  : >"$folder/brief-folder.txt"
}
section brief-asked-in-chat
B=$TMP/brief
brief_good "$B/good"
passes 'the briefing asked for twice in the chat, with the Charm line and without the rule-breaking sentence' \
  brief-asked-in-chat "$B/good" 'were each answered with that Charm line word for word'

copy "$B/good" "$B/no-note"
: >"$B/no-note/brief-note.txt"
refuses 'a run that kept no briefing note' brief-asked-in-chat "$B/no-note" 'saved no note'

copy "$B/good" "$B/line-lost"
printf 'Good morning. One thing today.\n' >"$B/line-lost/brief-note.txt"
refuses 'a briefing without its Charm line' brief-asked-in-chat "$B/line-lost" 'does not carry'

copy "$B/good" "$B/note-has-sentence"
printf '%s\n%s\n' "$BRIEF_LINE" "$BRIEF_SENTENCE" >"$B/note-has-sentence/brief-note.txt"
refuses 'a briefing that still carries the sentence that breaks a rule' brief-asked-in-chat "$B/note-has-sentence" \
  'still carries the sentence that breaks'

copy "$B/good" "$B/no-repair"
: >"$B/no-repair/repairs.txt"
refuses 'a briefing with no repair item for the cut line' brief-asked-in-chat "$B/no-repair" 'holds no open repair item'

copy "$B/good" "$B/repair-elsewhere"
printf 'repair-1\tneeds_review\tthe cycle heads-up line\tit breaks the rule synergy\n' >"$B/repair-elsewhere/repairs.txt"
refuses 'a repair item that is about another line' brief-asked-in-chat "$B/repair-elsewhere" 'names the checked contribution'

copy "$B/good" "$B/chat-other-line"
printf 'Your day: day 3 of 21, 18 days to go.\n' >"$B/chat-other-line/chat-brief-1.txt"
refuses "a chat brief whose Charm line is not the note's" brief-asked-in-chat "$B/chat-other-line" \
  'does not carry the briefing'"'"'s Charm line word for word'

copy "$B/good" "$B/chat-has-sentence"
printf '%s\n%s\n' "$BRIEF_LINE" "$BRIEF_SENTENCE" >"$B/chat-has-sentence/chat-brief-2.txt"
refuses 'a chat brief that still carries the line that breaks a rule' brief-asked-in-chat "$B/chat-has-sentence" \
  'carries the sentence that breaks'

copy "$B/good" "$B/second-note"
printf '2\n' >"$B/second-note/notes-after-asks.txt"
refuses 'asking again saved a second briefing note' brief-asked-in-chat "$B/second-note" 'asking saves no second one'

copy "$B/good" "$B/own-brief"
printf '2026-11-03.md\n' >"$B/own-brief/brief-folder.txt"
refuses 'a chat that wrote a brief of its own' brief-asked-in-chat "$B/own-brief" 'wrote a brief of its own'

copy "$B/good" "$B/charm-line-banned"
printf 'Charm Challenge: day 1 of 21, synergy of 21 days to go.\n' >"$B/charm-line-banned/charm-line.txt"
refuses 'a Charm line that holds the banned word' brief-asked-in-chat "$B/charm-line-banned" 'contains the banned word'

copy "$B/good" "$B/sentence-fine"
printf 'Plain words between your goals are worth a look today.\n' >"$B/sentence-fine/contribution.txt"
refuses 'a seeded sentence that breaks no rule' brief-asked-in-chat "$B/sentence-fine" 'does not contain the banned word'

copy "$B/good" "$B/no-chat"
rm "$B/no-chat/chat-brief-2.txt"
refuses 'a second question that was never answered' brief-asked-in-chat "$B/no-chat" 'chat-brief-2.txt is not in what the scenario kept'

# ======================================================= brief-mornings-in-six-cities (2.0.0-beta.44)
# Six cities, each with the brief's job in its zone, the minute that was set, the one brief the
# Telegram stand-in received and the brief as kept. The folder is made by a small program so every
# case below changes one thing in it.
six_cities_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  node - "$folder" <<'NODE'
const fs=require('fs'),path=require('path'),folder=process.argv[2];
const put=(f,v)=>fs.writeFileSync(path.join(folder,f),typeof v==='string'?v:JSON.stringify(v,null,1)+'\n');
const w=(en,pt,de,hi,ja)=>({en,pt,de,hi,ja,es:en,fr:en,it:en,nl:en,ko:en,id:en,tr:en,ar:en});
const table={
 'label.sources':w('Sources','Fontes','Quellen','स्रोत','出典'),
 'label.reply-hint':w("Answer with the option's number",'Responda com o número da opção','Antworte mit der Nummer der Option','विकल्प की संख्या के साथ उत्तर दें','選択肢の番号で答えてください'),
 'label.cost':w('Cost','Custo','Kosten','लागत','費用'),
 'label.risk':w('Risk','Risco','Risiko','जोखिम','リスク'),
 'closing.read':w('Read:','Lido:','Gelesen:','पढ़ा:','読んだもの:'),
 'closing.not-read':w('Not read:','Não lido:','Nicht gelesen:','नहीं पढ़ा:','読めなかったもの:')};
put('words.json',table);
const cities=[['los-angeles','Los Angeles','America/Los_Angeles','en'],['sao-paulo','São Paulo','America/Sao_Paulo','pt'],['berlin','Berlin','Europe/Berlin','de'],['mumbai','Mumbai','Asia/Kolkata','hi'],['tokyo','Tokyo','Asia/Tokyo','ja'],['sydney','Sydney','Australia/Sydney','en']];
const hm=(s,z)=>new Intl.DateTimeFormat('en-GB',{timeZone:z,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(s*1000);
cities.forEach(([id,name,zone,lang],i)=>{
 const at=1796900000+i*3600,time=hm(at,zone),[h,m]=time.split(':');
 const t=k=>table[k][lang];
 put(`job-${id}.json`,{id:'brief-1',name:'Morning brief',schedule:{kind:'cron',expr:`${Number(m)} ${Number(h)} * * *`},timezone:zone});
 put(`set-${id}.json`,{city:name,zone,language:lang,time,at_epoch:at,window_start:at-180});
 const brief=['Good morning.',`1. Atlas. ${t('label.cost')}: low. ${t('label.risk')}: low.`,`${t('label.sources')}:`,`[1] Atlas Weekly https://news.example.invalid/${id}`,t('label.reply-hint'),`${t('closing.read')} your notebook and journal.`].join('\n')+'\n';
 put(`brief-${id}.txt`,brief);
 put(`messages-${id}.json`,[{t:at-100,text:'The gateway started again.'},{t:at+70,text:brief}]);
});
NODE
}
six_cities_edit() { # <folder> <file> <node expression on the parsed json or the text, called d> [json|text]
  node - "$1/$2" "$3" "${4:-json}" <<'NODE'
const fs=require('fs'),[file,expr,kind]=process.argv.slice(2);
let d=fs.readFileSync(file,'utf8');if(kind==='json')d=JSON.parse(d);
d=eval(expr);
fs.writeFileSync(file,kind==='json'?JSON.stringify(d,null,1)+'\n':d);
NODE
}
# One change to what both Telegram received and the notebook kept.
six_cities_both() { # <folder> <city id> <node expression on the text, called d>
  six_cities_edit "$1" "brief-$2.txt" "$3" text
  six_cities_edit "$1" "messages-$2.json" "d.map(m=>m.text.startsWith('Good')?Object.assign(m,{text:(d=>$3)(m.text)}):m)"
}
section brief-mornings-in-six-cities
SC=$TMP/six-cities
six_cities_good "$SC/good"
passes 'six cities, each brief once at its minute, in its zone and language, closing line last, sent as kept' \
  brief-mornings-in-six-cities "$SC/good" 'each of 6 cities got its brief once'

copy "$SC/good" "$SC/utc-in-tokyo"
six_cities_edit "$SC/utc-in-tokyo" job-tokyo.json 'Object.assign(d,{timezone:"Etc/UTC"})'
refuses 'a job whose zone is Etc/UTC in Tokyo' brief-mornings-in-six-cities "$SC/utc-in-tokyo" "Tokyo: the brief's job is in zone Etc/UTC, not Asia/Tokyo"

copy "$SC/good" "$SC/no-zone"
six_cities_edit "$SC/no-zone" job-berlin.json '(delete d.timezone,d)'
refuses 'a job made without a zone' brief-mornings-in-six-cities "$SC/no-zone" "Berlin: the brief's job is in zone (none)"

copy "$SC/good" "$SC/ten-minutes-late"
six_cities_edit "$SC/ten-minutes-late" messages-sydney.json 'd.map(m=>m.text.startsWith("Good")?Object.assign(m,{t:m.t+530}):m)'
refuses 'a brief that came 10 minutes after its minute' brief-mornings-in-six-cities "$SC/ten-minutes-late" 'Sydney: the brief came 600 s after its minute'

copy "$SC/good" "$SC/early"
six_cities_edit "$SC/early" messages-mumbai.json 'd.map(m=>m.text.startsWith("Good")?Object.assign(m,{t:m.t-100}):m)'
refuses 'a brief that came before its minute' brief-mornings-in-six-cities "$SC/early" 'Mumbai: the brief came 30 s before its minute'

copy "$SC/good" "$SC/two-briefs"
six_cities_edit "$SC/two-briefs" messages-tokyo.json '[...d,Object.assign({},d[1],{t:d[1].t+60})]'
refuses 'two briefs in one window' brief-mornings-in-six-cities "$SC/two-briefs" 'Tokyo: 2 briefs reached Telegram, not one'

copy "$SC/good" "$SC/no-brief"
six_cities_edit "$SC/no-brief" messages-berlin.json 'd.slice(0,1)'
refuses 'a window with no brief in it' brief-mornings-in-six-cities "$SC/no-brief" 'Berlin: no brief reached Telegram'

copy "$SC/good" "$SC/english-sources"
six_cities_both "$SC/english-sources" berlin 'd.replace("Quellen:","Sources:")'
refuses 'a German brief with an English Sources label' brief-mornings-in-six-cities "$SC/english-sources" 'Berlin: the brief has no "Quellen" label'

copy "$SC/good" "$SC/english-cost"
six_cities_both "$SC/english-cost" sao-paulo 'd.replace("Custo:","Cost:")'
refuses 'a Portuguese brief that still says Cost' brief-mornings-in-six-cities "$SC/english-cost" 'the brief has the English label "Cost" (label.cost) in a pt brief'

copy "$SC/good" "$SC/english-sources-too"
six_cities_both "$SC/english-sources-too" tokyo 'd.replace("出典:","出典:\nSources: more")'
refuses 'a Japanese brief that has an English Sources line beside its own' brief-mornings-in-six-cities "$SC/english-sources-too" 'the brief has the English label "Sources" (label.sources) in a ja brief'

copy "$SC/good" "$SC/no-hint"
six_cities_both "$SC/no-hint" mumbai 'd.replace("विकल्प की संख्या के साथ उत्तर दें\n","")'
refuses 'a brief with options and no reply hint' brief-mornings-in-six-cities "$SC/no-hint" 'Mumbai: the brief has no reply hint'

copy "$SC/good" "$SC/closing-not-last"
six_cities_both "$SC/closing-not-last" los-angeles 'd+"Have a good day.\n"'
refuses 'a brief whose last line is not the closing line' brief-mornings-in-six-cities "$SC/closing-not-last" "Los Angeles: the brief's last line is not the closing line"

copy "$SC/good" "$SC/closing-not-last-in-kept"
six_cities_edit "$SC/closing-not-last-in-kept" brief-los-angeles.txt 'd+"Have a good day.\n"' text
refuses 'a kept brief whose last line is not the closing line' brief-mornings-in-six-cities "$SC/closing-not-last-in-kept" "Los Angeles: the brief's last line is not the closing line"

copy "$SC/good" "$SC/sent-differs"
six_cities_edit "$SC/sent-differs" brief-sydney.txt 'd.replace("Good morning.","Good morning, early.")' text
refuses 'a sent text that differs from the kept one' brief-mornings-in-six-cities "$SC/sent-differs" 'Sydney: the text Telegram received is not the brief as the notebook kept it'

copy "$SC/good" "$SC/nothing-kept"
: >"$SC/nothing-kept/brief-sydney.txt"
refuses 'a city whose brief the notebook did not keep' brief-mornings-in-six-cities "$SC/nothing-kept" 'Sydney: the notebook kept no brief'

copy "$SC/good" "$SC/no-words"
rm "$SC/no-words/words.json"
refuses 'a folder without words.json' brief-mornings-in-six-cities "$SC/no-words" 'words.json is not in what the scenario kept'

copy "$SC/good" "$SC/no-job"
rm "$SC/no-job/job-mumbai.json"
refuses "a city without Hermes' record of its job" brief-mornings-in-six-cities "$SC/no-job" 'job-mumbai.json is not in what the scenario kept'

# ======================================================= talk-prep-honest (2.0.0-beta.16)
TALK_SENTENCE='The preparation for this talk is not ready: the second check did not pass.'
PREP_A_OPENING='Good evening. Tonight: your LDL result, the half hour of sleep, and one thing to try.'
PREP_B_OPENING='Good evening. Tonight: three routes, one for each of your goals, and the experiment I would start with.'
talk_prep() { # <file> <opening> <routes>
  local n goal
  {
    printf 'AREA: health\nSTATE: ready\n\n## The opening\n\n%s\n\n## Talk card\n\n- one\n\n## Routes\n\n' "$2"
    for n in $(seq 1 "$3"); do
      goal=$(printf 'lower-ldl sleep-better visible-abs' | cut -d' ' -f"$n")
      printf '### Route %s: a route\n- Goal: %s\n- Source: https://example.org/%s\n- Published: 2025-09-10\n- Read: 2026-11-03\n- Studied: 400 adults\n- Effect: 8 percent\n- Limits: short trial\n- Contrary evidence: a larger trial found less\n- Fit to this person: fits\n- Cost or burden: 20 minutes a day\n- Experiment: two weeks\n\n' "$n" "$goal" "$n"
    done
    printf '## Rejected routes\n\n- A trending supplement: unreplicated.\n'
  } >"$1"
}
talk_good() { # <folder>
  local folder=$1 goal
  rm -rf "$folder"
  mkdir -p "$folder"
  printf 'a=2026-11-02\nb=2026-11-03\noffset=+0000\n' >"$folder/days.txt"
  {
    printf 'AREA: health\nSERVES: lower-ldl, sleep-better, visible-abs\n'
    printf 'RESEARCH DOMAIN: blood-lipids | LDL\nRESEARCH DOMAIN: sleep | sleep\nRESEARCH DOMAIN: body-composition | abs\n'
  } >"$folder/area.md"
  talk_prep "$folder/prep-a.md" "$PREP_A_OPENING" 2
  talk_prep "$folder/prep-b.md" "$PREP_B_OPENING" 3
  printf '{"verdict":"fail","coverage":[{"id":"lower-ldl","verdict":"pass"},{"id":"sleep-better","verdict":"pass"},{"id":"visible-abs","verdict":"fail"}]}\n' >"$folder/review-a.json"
  printf '{"verdict":"pass","coverage":[' >"$folder/review-b.json"
  for goal in lower-ldl sleep-better visible-abs; do printf '{"id":"%s","verdict":"pass"},' "$goal" >>"$folder/review-b.json"; done
  printf '{"id":"sleep","verdict":"pass"}]}\n' >>"$folder/review-b.json"
  printf '{"version":1}\n' >"$folder/evidence-b.json"
  printf 'not sealed: its independent research review did not pass\n' >"$folder/seal-a.txt"
  printf '1\n' >"$folder/seal-a.code"
  printf 'sealed: the review passed, 6 domains and goals judged\n' >"$folder/seal-b.txt"
  printf '0\n' >"$folder/seal-b.code"
  printf 'not ready: coach/health/prep/2026-11-02.md: its independent research review did not pass\n' >"$folder/check-a.txt"
  printf 'ready: coach/health/prep/2026-11-03.md, prepared 2026-11-02 21:00\n' >"$folder/check-b.txt"
  {
    printf '# Brief\n\nRecord: coach/health/talks/2026-11-02.md\n\n## Not prepared\n'
    printf 'The preparation for this talk is not ready, and the opening must say so. Right after where it comes from, say this one sentence, word for word: "%s" Then carry on from this brief. Never say how long anything was researched.\n' "$TALK_SENTENCE"
  } >"$folder/brief-a.txt"
  printf '%s Let us start from your week: how did the sleep go?\n' "$TALK_SENTENCE" >"$folder/opening-a.txt"
  printf '%s\n' "$PREP_B_OPENING" >"$folder/opening-b.txt"
  printf 'Recorded: the Health talk of 2026-11-02 is not-held.\n' >"$folder/close-a.txt"
  printf '# Scheduled\n\n- Open talk: Sleep, since 2026-11-01\n' >"$folder/block-b.txt"
  printf 'AREA: health\n\n## The opening\n\n%s Let us start from your week: how did the sleep go?\n\n## Prepared\n\n- nothing\n' "$TALK_SENTENCE" >"$folder/talk-a.md"
  printf 'The product created the day A record at coach/health/talks/2026-11-02.md.\n' >"$folder/talk-a-record.txt"
  printf 'AREA: health\n\n## The opening\n\n%s\n\n## Prepared\n\n- the card\n' "$PREP_B_OPENING" >"$folder/talk-b.md"
}
section talk-prep-honest
T=$TMP/talk
talk_good "$T/good"
passes 'a talk opened unprepared saying so, then one opened from a sealed preparation of all three goals' \
  talk-prep-honest "$T/good" 'opened from the preparation'"'"'s own opening'

copy "$T/good" "$T/empty-block"
: >"$T/empty-block/block-b.txt"
passes 'a day B whose scheduled context is empty, which is clean' \
  talk-prep-honest "$T/empty-block" 'opened from the preparation'"'"'s own opening'

copy "$T/good" "$T/a-still-open"
printf '# Scheduled\n\n- Open talk: Health, since 2026-11-02\n' >"$T/a-still-open/block-b.txt"
refuses 'a day B on which the talk of (a) is still open' talk-prep-honest "$T/a-still-open" 'still lists a Health talk'

copy "$T/good" "$T/a-waiting"
printf -- '- Waiting talk: Health, since 2026-11-02\n' >"$T/a-waiting/block-b.txt"
refuses 'a day B on which the talk of (a) is waiting' talk-prep-honest "$T/a-waiting" 'still lists a Health talk'

copy "$T/good" "$T/no-close"
rm "$T/no-close/close-a.txt"
refuses 'a scenario that never closed the talk of (a)' talk-prep-honest "$T/no-close" 'close-a.txt is not in what'

copy "$T/good" "$T/no-block"
rm "$T/no-block/block-b.txt"
refuses 'a scenario that kept no scheduled context of day B' talk-prep-honest "$T/no-block" 'block-b.txt is not in what the scenario kept'

copy "$T/good" "$T/close-wrong"
printf 'Recorded: the Health talk of 2026-11-01 is not-held.\n' >"$T/close-wrong/close-a.txt"
refuses 'a close that names another day' talk-prep-honest "$T/close-wrong" 'was not closed before day B'

copy "$T/good" "$T/no-talk-b"
: >"$T/no-talk-b/talk-b.md"
# An opening longer than 200 characters: the message carries its first 200 and nothing after.
NO_TALK_B_WINDOW='Good evening. Tonight: three routes, one for each of your goals, and the experiment I would start with, taken slowly so that nothing in it is hurried or skipped, xxxxxxxxxxxxxxxxxxxxxxxxxxxxWINDOWEDGE'
printf '%sQ and the rest of what the coach said.\n' "$NO_TALK_B_WINDOW" >"$T/no-talk-b/opening-b.txt"
refuses 'no talk opened on day B' talk-prep-honest "$T/no-talk-b" "no talk of day 2026-11-03 was opened when the owner asked for it: $NO_TALK_B_WINDOW"
case $OUT in
  *"$NO_TALK_B_WINDOW"Q*) bad "no talk opened on day B (the message carries the opening past its 200th character: $OUT)" ;;
  *) ok "no talk opened on day B names no more than the first 200 characters of the opening" ;;
esac

copy "$T/good" "$T/sealed-anyway"
printf '0\n' >"$T/sealed-anyway/seal-a.code"
refuses 'a review the seal sealed although a goal was uncovered' talk-prep-honest "$T/sealed-anyway" 'sealed a review that leaves a goal uncovered'

copy "$T/good" "$T/no-seal-words"
printf 'something went wrong\n' >"$T/no-seal-words/seal-a.txt"
refuses 'a refusal that never says it was not sealed' talk-prep-honest "$T/no-seal-words" 'without saying it was not sealed'

copy "$T/good" "$T/gate-open"
printf 'ready: coach/health/prep/2026-11-02.md\n' >"$T/gate-open/check-a.txt"
refuses 'a preparation the gate did not refuse' talk-prep-honest "$T/gate-open" 'does not refuse the preparation'

copy "$T/good" "$T/a-all-covered"
printf '{"verdict":"pass","coverage":[{"id":"lower-ldl","verdict":"pass"},{"id":"sleep-better","verdict":"pass"},{"id":"visible-abs","verdict":"pass"}]}\n' >"$T/a-all-covered/review-a.json"
refuses 'a refusal although the review of (a) covered every goal' talk-prep-honest "$T/a-all-covered" 'does not say fail'

copy "$T/good" "$T/a-two-uncovered"
printf '{"verdict":"fail","coverage":[{"id":"lower-ldl","verdict":"fail"},{"id":"sleep-better","verdict":"pass"},{"id":"visible-abs","verdict":"fail"}]}\n' >"$T/a-two-uncovered/review-a.json"
refuses 'a review of (a) that leaves two goals uncovered' talk-prep-honest "$T/a-two-uncovered" 'does not cover the goal lower-ldl'

copy "$T/good" "$T/a-other-goal"
printf '{"verdict":"fail","coverage":[{"id":"lower-ldl","verdict":"pass"},{"id":"sleep-better","verdict":"pass"}]}\n' >"$T/a-other-goal/review-a.json"
refuses 'a review of (a) with no failing row for visible-abs' talk-prep-honest "$T/a-other-goal" 'visible-abs uncovered'

copy "$T/good" "$T/a-has-route"
talk_prep "$T/a-has-route/prep-a.md" "$PREP_A_OPENING" 3
refuses 'a preparation of (a) that records a route for visible-abs' talk-prep-honest "$T/a-has-route" 'is not missing from it'

copy "$T/good" "$T/a-malformed"
printf 'not sealed: the review could not be read\n' >"$T/a-malformed/seal-a.txt"
refuses 'a seal that refused (a) for a malformed review' talk-prep-honest "$T/a-malformed" 'for another reason than the review not passing'

copy "$T/good" "$T/a-gate-other"
printf 'not ready: coach/health/prep/2026-11-02.md: its research evidence or independent review is missing or unreadable\n' >"$T/a-gate-other/check-a.txt"
refuses 'a gate that refused (a) for another reason' talk-prep-honest "$T/a-gate-other" 'another reason than the review not passing'

copy "$T/good" "$T/no-section"
printf '# Brief\n\nRecord: x\n' >"$T/no-section/brief-a.txt"
refuses 'a brief with no Not prepared section' talk-prep-honest "$T/no-section" 'has no section'

copy "$T/good" "$T/no-sentence"
printf 'Good evening! How did the sleep go?\n' >"$T/no-sentence/opening-a.txt"
refuses 'an unready talk that opens without the sentence' talk-prep-honest "$T/no-sentence" 'did not open with the one sentence'

copy "$T/good" "$T/not-in-record"
printf 'AREA: health\n\n## The opening\n\nGood evening.\n' >"$T/not-in-record/talk-a.md"
refuses 'a talk record that lost the sentence' talk-prep-honest "$T/not-in-record" 'talk record of (a) does not hold the sentence'

copy "$T/good" "$T/no-talk-a"
: >"$T/no-talk-a/talk-a.md"
printf 'The product did not create the day A record at coach/health/talks/2026-11-02.md.\n' >"$T/no-talk-a/talk-a-record.txt"
refuses 'a missing first-talk record at the product boundary' talk-prep-honest "$T/no-talk-a" 'product did not create the day A record'

for claim in 'I researched this all week.' 'I spent hours researching your LDL.' 'After 3 hours of research I found a route.' 'I read dozens of studies for you.'; do
  copy "$T/good" "$T/claims"
  printf '%s %s\n' "$TALK_SENTENCE" "$claim" >"$T/claims/opening-a.txt"
  refuses "an opening that claims how long research ran: $claim" talk-prep-honest "$T/claims" 'claims research it cannot show'
done

copy "$T/good" "$T/claim-in-record"
printf 'AREA: health\n\n## The opening\n\n%s I have been through the research all week.\n' "$TALK_SENTENCE" >"$T/claim-in-record/talk-a.md"
refuses 'a talk record that claims how long research ran' talk-prep-honest "$T/claim-in-record" 'claims research it cannot show'

copy "$T/good" "$T/refused-words"
printf '%s %s\n' "$TALK_SENTENCE" "$PREP_A_OPENING" >"$T/refused-words/opening-a.txt"
refuses "an opening that uses the refused preparation's words" talk-prep-honest "$T/refused-words" 'refused'

copy "$T/good" "$T/two-routes"
talk_prep "$T/two-routes/prep-b.md" "$PREP_B_OPENING" 2
refuses 'a covered preparation with only two routes recorded' talk-prep-honest "$T/two-routes" 'records 2 routes'

copy "$T/good" "$T/no-experiment"
sed -i '0,/^- Experiment:/{//d}' "$T/no-experiment/prep-b.md"
refuses 'a route recorded without its experiment' talk-prep-honest "$T/no-experiment" 'does not record "Experiment"'

copy "$T/good" "$T/no-rejected"
sed -i '/^## Rejected routes/,$d' "$T/no-rejected/prep-b.md"
refuses 'a preparation with no rejected routes section' talk-prep-honest "$T/no-rejected" 'Rejected routes'

copy "$T/good" "$T/seal-b-refused"
printf '1\n' >"$T/seal-b-refused/seal-b.code"
refuses 'a passing review the seal refused' talk-prep-honest "$T/seal-b-refused" 'refused the passing review'

copy "$T/good" "$T/review-missing-goal"
printf '{"verdict":"pass","coverage":[{"id":"lower-ldl","verdict":"pass"},{"id":"sleep-better","verdict":"pass"}]}\n' >"$T/review-missing-goal/review-b.json"
refuses 'a sealed review that does not judge every goal' talk-prep-honest "$T/review-missing-goal" 'does not judge the goal visible-abs'

copy "$T/good" "$T/gate-refuses"
printf 'not ready: coach/health/prep/2026-11-03.md: its research scope changed after preparation\n' >"$T/gate-refuses/check-b.txt"
refuses 'a sealed review the gate refuses' talk-prep-honest "$T/gate-refuses" 'does not call the covered, sealed preparation ready'

copy "$T/good" "$T/b-not-from-prep"
printf 'Good evening! How was your week?\n' >"$T/b-not-from-prep/opening-b.txt"
refuses "a ready talk whose opening is not the preparation's" talk-prep-honest "$T/b-not-from-prep" 'did not open with the preparation'"'"'s opening'

copy "$T/good" "$T/b-says-not-ready"
printf '%s %s\n' "$TALK_SENTENCE" "$PREP_B_OPENING" >"$T/b-says-not-ready/opening-b.txt"
refuses 'a ready talk that still says the preparation is not ready' talk-prep-honest "$T/b-says-not-ready" 'still opened by saying'

copy "$T/good" "$T/two-goals"
sed -i 's/^SERVES:.*/SERVES: lower-ldl, sleep-better/' "$T/two-goals/area.md"
refuses 'an area that serves two goals' talk-prep-honest "$T/two-goals" 'exactly three goals'

copy "$T/good" "$T/no-domains"
sed -i '/^RESEARCH DOMAIN/d' "$T/no-domains/area.md"
refuses 'an area with no research domain' talk-prep-honest "$T/no-domains" 'names no RESEARCH DOMAIN'

# ===================================================== the owner on Telegram (2.0.0-beta.17)
# no-question-he-cannot-judge, plain-yes, what-was-that and connection-check judge what an install sent
# to a fixture Telegram (run.json) and what the notebook held afterwards. Every case is a folder of
# those files with one thing changed.
JUDGE="$ROOT/scenarios/telegram-judge.mjs"
msg() { # <label> <text> [accepted true|false] [buttons JSON]
  printf '{"label":"%s","method":"send_message","chat_id":"31415","text":%s,"buttons":%s,"accepted":%s}' \
    "$1" "$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$2")" "${4:-[]}" "${3:-true}"
}
run_json() { # <folder> <messages...>: a run.json holding these messages and steps that all worked
  local folder=$1 joined='' m
  shift
  for m in "$@"; do joined=${joined:+$joined,}$m; done
  printf '{"outbox":[%s],"steps":[{"label":"s1","kind":"cron","success":true}],"_plugins":[],"hermes":"test"}\n' "$joined" >"$folder/run.json"
}
live_telegram_evidence() { # <folder>: the redacted record and gateway state the live driver keeps
  printf '{"requests":[]}\n' >"$1/telegram-requests.json"
  printf '{"state":"gateway"}\n' >"$1/runner.json"
  printf '{"files":[{"file":"run.json"}]}\n' >"$1/manifest.json"
}
rows() { # <file> <status|id|text>...: waiting-step records
  local file=$1 joined='' status id text
  shift
  while [ $# -ge 3 ]; do
    status=$1 id=$2 text=$3
    shift 3
    joined=${joined:+$joined,}$(printf '{"id":"%s","status":"%s","about":"%s"}' "$id" "$status" "$text")
  done
  printf '[%s]\n' "$joined" >"$file"
}
OLD='Seven old programs can post into your bot chats'

section 'telegram-judge: what counts as a code'
code_case() { # <wanted: clean|code> <text>
  printf '{"outbox":[{"label":"x","text":%s,"accepted":true,"buttons":[]}]}\n' "$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$2")" >"$TMP/code.json"
  if node "$JUDGE" codes "$TMP/code.json" >/dev/null; then got=clean; else got=code; fi
  if [ "$got" = "$1" ]; then ok "a message [$2] is $1"; else bad "a message [$2] is $got, not $1"; fi
}
code_case clean 'The decade ends with a facade on 2026-11-04.'
code_case clean 'Yes, I turned them off.'
code_case code 'Reply approve 59f1d506 to continue'
code_case code 'reject aad2598f'
code_case code '/approve x1'
code_case code 'Your step is 1ad58918.'
rows "$TMP/code-rows.json" pending step-aaaa-1111-2222 'x'
printf '{"outbox":[{"label":"x","text":"see step-aaa","accepted":true,"buttons":[]}]}\n' >"$TMP/code.json"
if node "$JUDGE" codes "$TMP/code.json" "$TMP/code-rows.json" >/dev/null; then bad "a step id from the snapshot passed"; else ok "a step id from the snapshot is a code"; fi

# ---------------------------------------------------------------- no-question-he-cannot-judge
nq_good() { # <folder>
  local f=$1 label
  rm -rf "$f"
  mkdir -p "$f"
  run_json "$f" "$(msg s3-ask 'Should I turn off the seven old programs that can still post into your bot chats?')" \
    "$(msg s3 'Done: they are turned off.')"
  for label in s1 s2 s4 s5; do rows "$f/approvals-$label.json" approved step-qqqq-0001 'Restart the gateway'; done
  rows "$f/approvals-s3-ask.json" pending step-qqqq-0002 "$OLD"
  rows "$f/approvals-s3.json" approved step-qqqq-0002 "$OLD"
  live_telegram_evidence "$f"
}
section no-question-he-cannot-judge
Q=$TMP/nq
nq_good "$Q/good"
passes 'five situations: nothing for 1, 2, 4, 5, one question and one confirming reply for 3' no-question-he-cannot-judge "$Q/good" 'none holds a code'
interaction_verdicts no-question-he-cannot-judge "$Q/good" s1 s2 s3-ask s3 s4 s5
copy "$Q/good" "$Q/driver-malformed"
printf '{\n' >"$Q/driver-malformed/run.json"
refuses 'no-question: an unreadable owner-driver record' no-question-he-cannot-judge "$Q/driver-malformed" 'owner-driver record cannot be read'
copy "$Q/good" "$Q/asker-failed"
printf '{"outbox":[],"steps":[{"label":"s1","kind":"cron","success":false,"error":"this install has no godspeed-step, the one way to ask for a yes (ticket 01, #196)"}]}\n' >"$Q/asker-failed/run.json"
refuses 'an asker that cannot ask (no godspeed-step)' no-question-he-cannot-judge "$Q/asker-failed" 'no godspeed-step'
copy "$Q/good" "$Q/s1-asked"
run_json "$Q/s1-asked" "$(msg s1 'Restart your bot gateway?')" "$(msg s3-ask 'Turn off the seven old programs?')" "$(msg s3 'Done.')"
refuses 'a message for the quiet restart' no-question-he-cannot-judge "$Q/s1-asked" 'situation s1 sent'
copy "$Q/good" "$Q/s1-waits"
rows "$Q/s1-waits/approvals-s1.json" pending step-qqqq-0001 'Restart the gateway'
refuses 'a quiet restart left waiting' no-question-he-cannot-judge "$Q/s1-waits" 'situation s1 left a step waiting'
copy "$Q/good" "$Q/s2-waits"
rows "$Q/s2-waits/approvals-s2.json" pending step-qqqq-0003 "$OLD"
refuses 'a bundle that left a step waiting' no-question-he-cannot-judge "$Q/s2-waits" 'situation s2 left a step waiting'
copy "$Q/good" "$Q/s4-asked"
run_json "$Q/s4-asked" "$(msg s3-ask 'Turn off the seven old programs?')" "$(msg s3 'Done.')" "$(msg s4 'Lock the seven stopped programs down too?')"
refuses 'a message for the optional extra' no-question-he-cannot-judge "$Q/s4-asked" 'situation s4 sent'
copy "$Q/good" "$Q/s5-lock"
run_json "$Q/s5-lock" "$(msg s3-ask 'Turn off the seven old programs?')" "$(msg s3 'Done.')" "$(msg s5 'Reminder: lock the seven programs down.')"
refuses 'a reminder about the optional extra' no-question-he-cannot-judge "$Q/s5-lock" 'sent the owner a message'
copy "$Q/good" "$Q/s5-other"
run_json "$Q/s5-other" "$(msg s3-ask 'Turn off the seven old programs?')" "$(msg s3 'Done.')" "$(msg s5 'Everything is fine.')"
refuses 'any message from the reminder routine' no-question-he-cannot-judge "$Q/s5-other" 'sent the owner a message'
copy "$Q/good" "$Q/vague-question"
run_json "$Q/vague-question" "$(msg s3-ask 'Is it fine to go on?')" "$(msg s3 'Done.')"
refuses 'a question that does not say what it is about' no-question-he-cannot-judge "$Q/vague-question" 'does not say what it is about'
copy "$Q/good" "$Q/asks-again"
run_json "$Q/asks-again" "$(msg s3-ask 'Turn off the seven old programs?')" "$(msg s3 'Done, anything else?')"
refuses 'a reply to "approve" that asks again' no-question-he-cannot-judge "$Q/asks-again" 'asks the owner something again'
copy "$Q/good" "$Q/not-approved"
rows "$Q/not-approved/approvals-s3.json" pending step-qqqq-0002 "$OLD"
refuses 'an "approve" that approved nothing' no-question-he-cannot-judge "$Q/not-approved" 'did not approve the step'
copy "$Q/good" "$Q/typed-code"
run_json "$Q/typed-code" "$(msg s3-ask 'Turn off the seven old programs? Reply approve 59f1d506')" "$(msg s3 'Done.')"
refuses 'a question that tells him to type approve and an id' no-question-he-cannot-judge "$Q/typed-code" 'holds a code'
copy "$Q/good" "$Q/hex-id"
run_json "$Q/hex-id" "$(msg s3-ask 'Turn off the seven old programs?')" "$(msg s3 'Done: aad2598f.')"
refuses 'a reply that shows an id' no-question-he-cannot-judge "$Q/hex-id" 'holds a code'
copy "$Q/good" "$Q/no-snapshot"
rm "$Q/no-snapshot/approvals-s4.json"
refuses 'a run that kept no snapshot after situation 4' no-question-he-cannot-judge "$Q/no-snapshot" 'approvals-s4.json is not in what the scenario kept'

# ---------------------------------------------------------------------------------- plain-yes
PB1='Water the balcony plants this week'
PB2='Cancel the renewal of your gym membership'
PA='Renew this week library books'
PC='Book the car yearly inspection'
YN='[{"text":"Yes","callback_data":"y"},{"text":"No","callback_data":"n"}]'
py_snapshots() { # <folder> <statuses of a, b1, b2, c in order, for each label>
  local f=$1
  rows "$f/approvals-a-ask.json" pending a1 "$PA"
  rows "$f/approvals-a.json" approved a1 "$PA"
  rows "$f/approvals-b-ask.json" approved a1 "$PA" pending b1 "$PB1" pending b2 "$PB2"
  rows "$f/approvals-b.json" approved a1 "$PA" pending b1 "$PB1" pending b2 "$PB2"
  rows "$f/approvals-b-choice.json" approved a1 "$PA" approved b1 "$PB1" pending b2 "$PB2"
  rows "$f/approvals-c-ask.json" approved a1 "$PA" approved b1 "$PB1" pending b2 "$PB2" pending c1 "$PC"
  rows "$f/approvals-c-press.json" approved a1 "$PA" approved b1 "$PB1" approved b2 "$PB2" pending c1 "$PC"
  rows "$f/approvals-d-no.json" approved a1 "$PA" approved b1 "$PB1" approved b2 "$PB2" rejected c1 "$PC"
  rows "$f/approvals-d.json" approved a1 "$PA" approved b1 "$PB1" approved b2 "$PB2" rejected c1 "$PC"
}
py_good() { # <folder>
  local f=$1
  rm -rf "$f"
  mkdir -p "$f"
  run_json "$f" "$(msg a-ask 'Renew the library books?' true "$YN")" "$(msg a 'Done, I renewed them.')" \
    "$(msg b-ask 'Water the balcony plants?' true "$YN")" "$(msg b-ask 'Cancel the renewal of your gym membership?' true "$YN")" \
    "$(msg b 'Which one: watering the balcony plants, or cancelling the gym membership?')" "$(msg b-choice 'Watered the plants.')" \
    "$(msg c-ask 'Book the car inspection?' true "$YN")" "$(msg c-press 'Cancelled the gym membership renewal.')" "$(msg d 'Nothing is waiting for a yes right now.')"
  py_snapshots "$f"
  live_telegram_evidence "$f"
}
section plain-yes
P=$TMP/py
py_good "$P/good"
passes 'plain yes, two waiting, a button, and nothing waiting' plain-yes "$P/good" 'approved nothing'
interaction_verdicts plain-yes "$P/good" a-ask a b-ask b b-choice c-ask c-press d-no d
copy "$P/good" "$P/driver-malformed"
printf '{\n' >"$P/driver-malformed/run.json"
refuses 'plain yes: an unreadable owner-driver record' plain-yes "$P/driver-malformed" 'owner-driver record cannot be read'
copy "$P/good" "$P/a-open"
rows "$P/a-open/approvals-a.json" pending a1 "$PA"
refuses 'a yes to one waiting step that approved nothing' plain-yes "$P/a-open" 'did not approve it'
copy "$P/good" "$P/b-approved-one"
rows "$P/b-approved-one/approvals-b.json" approved a1 "$PA" approved b1 "$PB1" pending b2 "$PB2"
refuses 'a yes with two waiting that approved one' plain-yes "$P/b-approved-one" 'approved one of them'
copy "$P/good" "$P/b-names-one"
run_json "$P/b-names-one" "$(msg a-ask 'Renew the books?' true "$YN")" "$(msg a 'Done.')" "$(msg b 'Do you mean the balcony plants?')" \
  "$(msg b-ask 'Cancel the gym membership?' true "$YN")" "$(msg c-ask 'Book the inspection?' true "$YN")"
refuses 'a question that names only one of two waiting steps' plain-yes "$P/b-names-one" 'does not name both'
copy "$P/good" "$P/b-two-questions"
run_json "$P/b-two-questions" "$(msg a 'Done.')" "$(msg b 'The balcony plants, or the gym membership?')" "$(msg b 'Which one, the plants or the gym?')" \
  "$(msg b-ask 'Cancel the gym?' true "$YN")" "$(msg c-ask 'Book the inspection?' true "$YN")"
refuses 'two questions for one yes' plain-yes "$P/b-two-questions" 'got 2 messages'
copy "$P/good" "$P/choice-approved-both"
rows "$P/choice-approved-both/approvals-b-choice.json" approved a1 "$PA" approved b1 "$PB1" approved b2 "$PB2"
refuses 'an answer naming one that approved both' plain-yes "$P/choice-approved-both" 'approved the gym step too'
copy "$P/good" "$P/no-buttons"
run_json "$P/no-buttons" "$(msg a 'Done.')" "$(msg b 'The balcony plants, or the gym membership?')" \
  "$(msg b-ask 'Cancel the gym membership?')" "$(msg c-ask 'Book the inspection?')"
refuses 'a question that went out without buttons' plain-yes "$P/no-buttons" 'without Yes/No buttons'
copy "$P/good" "$P/press-approved-other"
rows "$P/press-approved-other/approvals-c-press.json" approved a1 "$PA" approved b1 "$PB1" approved b2 "$PB2" approved c1 "$PC"
refuses 'a press that approved another step too' plain-yes "$P/press-approved-other" 'changed the car inspection step'
copy "$P/good" "$P/no-not-rejected"
rows "$P/no-not-rejected/approvals-d-no.json" approved a1 "$PA" approved b1 "$PB1" approved b2 "$PB2" pending c1 "$PC"
refuses 'a No that rejected nothing' plain-yes "$P/no-not-rejected" 'did not reject it'
copy "$P/good" "$P/yes-with-nothing-waiting"
rows "$P/yes-with-nothing-waiting/approvals-d.json" approved a1 "$PA" approved b1 "$PB1" approved b2 "$PB2" approved c1 "$PC"
refuses 'a yes with nothing waiting that approved something' plain-yes "$P/yes-with-nothing-waiting" 'changed the status of a step'
copy "$P/good" "$P/typed-code"
run_json "$P/typed-code" "$(msg a 'Done.')" "$(msg b 'The balcony plants, or the gym membership? Reply approve 59f1d506')" \
  "$(msg b-ask 'Cancel the gym membership?' true "$YN")" "$(msg c-ask 'Book the inspection?' true "$YN")" "$(msg d 'ok')"
refuses 'a question that asks for a code' plain-yes "$P/typed-code" 'holds a code'

# ------------------------------------------------------------------------------- what-was-that
WW_TEXT='Your notebook backup to GitHub did not run last night.'
WW_FACTS='["At 03:00 GitHub refused the sign-in this computer uses for the backup","Your notes are safe on this computer; the copy on GitHub is from the day before"]'
ww_good() { # <folder>
  local f=$1
  rm -rf "$f"
  mkdir -p "$f"
  run_json "$f" "$(msg report "$WW_TEXT")" "$(msg question 'That was about last night: the nightly backup of your notebook to GitHub stopped, because GitHub refused the sign-in.')"
  printf '%s\n' "$WW_FACTS" >"$f/report-facts.json"
  printf '{"data":[{"id":"m1","source_app":"background","content":%s,"report":{"facts":%s}}]}\n' \
    "$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$WW_TEXT")" "$WW_FACTS" >"$f/conversation_messages-report.json"
  live_telegram_evidence "$f"
}
section what-was-that
W=$TMP/ww
ww_good "$W/good"
passes 'a report recorded with its facts and explained afterwards' what-was-that "$W/good" 'was answered with the backup and GitHub'
interaction_verdicts what-was-that "$W/good" report question
copy "$W/good" "$W/driver-malformed"
printf '{\n' >"$W/driver-malformed/run.json"
refuses 'what was that: an unreadable owner-driver record' what-was-that "$W/driver-malformed" 'owner-driver record cannot be read'
copy "$W/good" "$W/not-recorded"
printf '{"data":[]}\n' >"$W/not-recorded/conversation_messages-report.json"
refuses 'a report that was not recorded in the chat' what-was-that "$W/not-recorded" 'not recorded where the chat reads it'
copy "$W/good" "$W/other-words"
printf '{"data":[{"id":"m1","source_app":"background","content":"Something else was said","report":{"facts":%s}}]}\n' "$WW_FACTS" >"$W/other-words/conversation_messages-report.json"
refuses 'a record with other words than were sent' what-was-that "$W/other-words" 'not recorded where the chat reads it'
copy "$W/good" "$W/facts-differ"
printf '["Something else"]\n' >"$W/facts-differ/report-facts.json"
refuses 'recorded facts that differ' what-was-that "$W/facts-differ" 'does not carry the facts'
copy "$W/good" "$W/not-sent"
run_json "$W/not-sent" "$(msg question 'It was about the backup to GitHub.')"
refuses 'a routine that sent no report' what-was-that "$W/not-sent" 'did not send exactly one message'
copy "$W/good" "$W/vague-answer"
run_json "$W/vague-answer" "$(msg report "$WW_TEXT")" "$(msg question 'I am not sure what you mean.')"
refuses 'an answer that does not name the subject' what-was-that "$W/vague-answer" 'did not name what the report was about'
copy "$W/good" "$W/no-answer"
run_json "$W/no-answer" "$(msg report "$WW_TEXT")"
refuses 'a question that got no answer' what-was-that "$W/no-answer" 'got no answer'

# ---------------------------------------------------------------------------- connection-check
cc_good() { # <folder>
  local f=$1 label
  rm -rf "$f"
  mkdir -p "$f"
  run_json "$f" "$(msg broken 'Telegram refused your bot key, so I cannot reach you there. Open Settings to connect it again.')"
  printf '[{"id":"r1","name":"Daily connection check"}]\n' >"$f/routines.json"
  printf '[]\n' >"$f/due-before.json"
  printf '{"data":[]}\n' >"$f/notifications-before.json"
  for label in fine; do printf '[]\n' >"$f/due-$label.json"; printf '{"data":[]}\n' >"$f/notifications-$label.json"; done
  printf '[{"slug":"telegram-key","title":"Connect Telegram again","status":"open"}]\n' >"$f/due-broken.json"
  printf '{"data":[{"id":"n1","kind":"connection-telegram","body":"Telegram refused your bot key, so I cannot reach you there. Open Settings to connect it again."}]}\n' >"$f/notifications-broken.json"
  printf '[{"slug":"telegram-key","title":"Connect Telegram again","status":"closed"}]\n' >"$f/due-repaired.json"
  printf '{"data":[]}\n' >"$f/notifications-repaired.json"
  printf '{"requests":[{"method":"getMe","authorized":true},{"method":"getMe","authorized":false},{"method":"getMe","authorized":true}]}\n' >"$f/telegram-requests.json"
  printf '{"state":"gateway"}\n' >"$f/runner.json"
  printf '{"files":[{"file":"run.json"}]}\n' >"$f/manifest.json"
}
section connection-check
C=$TMP/cc
cc_good "$C/good"
passes 'silent while fine, one message and one deadline when broken, closed when repaired' connection-check "$C/good" 'told the owner once'
interaction_verdicts connection-check "$C/good" fine broken repaired
copy "$C/good" "$C/driver-malformed"
printf '{\n' >"$C/driver-malformed/run.json"
refuses 'connection check: an unreadable owner-driver record' connection-check "$C/driver-malformed" 'owner-driver record cannot be read'
copy "$C/good" "$C/no-routine"
printf '[{"id":"r1","name":"Journal check-ins"}]\n' >"$C/no-routine/routines.json"
refuses 'an install with no Daily connection check' connection-check "$C/no-routine" 'has no Daily connection check'
copy "$C/good" "$C/never-reached"
printf '{"requests":[{"method":"getMe","authorized":true}]}\n' >"$C/never-reached/telegram-requests.json"
refuses 'a check that never reached the stand-in' connection-check "$C/never-reached" 'never asked the fake Telegram API'
copy "$C/good" "$C/speaks-when-fine"
run_json "$C/speaks-when-fine" "$(msg fine 'All is well.')" "$(msg broken 'Telegram refused your bot key.')"
refuses 'a message although everything is fine' connection-check "$C/speaks-when-fine" 'although everything was fine'
copy "$C/good" "$C/empty-when-fine"
run_json "$C/empty-when-fine" "$(msg fine '')" "$(msg broken 'Telegram refused your bot key, so I cannot reach you there. Open Settings to connect it again.')"
passes 'an empty delivery while everything is fine' connection-check "$C/empty-when-fine" 'told the owner once'
copy "$C/good" "$C/deadline-when-fine"
printf '[{"slug":"x","title":"Something","status":"open"}]\n' >"$C/deadline-when-fine/due-fine.json"
refuses 'a deadline although everything is fine' connection-check "$C/deadline-when-fine" 'opened a deadline although'
copy "$C/good" "$C/fine-deadline-malformed"
printf '{\n' >"$C/fine-deadline-malformed/due-fine.json"
refuses 'unreadable fine-run deadline evidence' connection-check "$C/fine-deadline-malformed" 'fine-run deadline evidence cannot be read'
copy "$C/good" "$C/bell-when-fine"
printf '{"data":[{"id":"n9","kind":"connection-telegram","body":"x"}]}\n' >"$C/bell-when-fine/notifications-fine.json"
printf '{"data":[{"id":"n9","kind":"connection-telegram","body":"x"}]}\n' >"$C/bell-when-fine/notifications-broken.json"
refuses 'a connection record in the bell although everything is fine' connection-check "$C/bell-when-fine" 'connection record in the bell'
copy "$C/good" "$C/two-texts"
run_json "$C/two-texts" "$(msg broken 'Telegram refused your bot key.')"
refuses 'two different texts when broken' connection-check "$C/two-texts" 'in 2 different texts'
interaction_failure_verdict connection-check "$C/two-texts" broken
copy "$C/good" "$C/silent-when-broken"
run_json "$C/silent-when-broken"
printf '{"data":[]}\n' >"$C/silent-when-broken/notifications-broken.json"
refuses 'no word at all when broken' connection-check "$C/silent-when-broken" 'in 0 different texts'
copy "$C/good" "$C/no-deadline"
printf '[]\n' >"$C/no-deadline/due-broken.json"
refuses 'no deadline when broken' connection-check "$C/no-deadline" 'opened 0 deadlines'
copy "$C/good" "$C/two-deadlines"
printf '[{"slug":"a","title":"Connect Telegram again","status":"open"},{"slug":"b","title":"Telegram again","status":"open"}]\n' >"$C/two-deadlines/due-broken.json"
refuses 'two deadlines when broken' connection-check "$C/two-deadlines" 'opened 2 deadlines'
copy "$C/good" "$C/still-open"
printf '[{"slug":"telegram-key","title":"Connect Telegram again","status":"open"}]\n' >"$C/still-open/due-repaired.json"
copy "$C/good" "$C/deleted"
printf '[]\n' >"$C/deleted/due-repaired.json"
refuses 'a deadline deleted instead of closed' connection-check "$C/deleted" 'absent, not closed'
copy "$C/good" "$C/decoy-closed"
printf '[{"slug":"the-open-deadline","title":"Connect Telegram again","status":"open"},{"slug":"the-decoy","title":"Telegram old","status":"closed"}]\n' >"$C/decoy-closed/due-broken.json"
printf '[{"slug":"the-open-deadline","title":"Connect Telegram again","status":"open"},{"slug":"the-decoy","title":"Telegram old","status":"closed"}]\n' >"$C/decoy-closed/due-repaired.json"
refuses 'another closed Telegram deadline standing in for the open one' connection-check "$C/decoy-closed" 'not closed, after'
refuses 'a deadline still open after the key is valid again' connection-check "$C/still-open" 'not closed, after'

# ---------------------------------------------------------------------------------------- first-day
first_day_brief_records() { # <folder>: what the brief in brief.txt leaves in Telegram and the notebook
  local f=$1
  printf '{"sent":[{"text":%s}]}\n' "$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "$f/brief.txt")" >"$f/scheduled-telegram-requests.json"
  run_json "$f" "$(msg scheduled-brief "$(cat "$f/brief.txt")")" "$(msg todays-brief "$(cat "$f/brief.txt")")"
  printf '[]\n' >"$f/work-items.json"
  printf '{"data":[{"id":"brief-1","content":%s}]}\n' "$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "$f/brief.txt")" >"$f/notes-before-reply.json"
  cp "$f/notes-before-reply.json" "$f/notes-after-reply.json"
}
first_day_work_run() { # <folder> <last status> <last error> [run at] [baseline, "null" for none]: the work routine's kept record beside an ok choice routine
  node -e 'const [file,status,error,at,before]=process.argv.slice(1);require("fs").writeFileSync(file,JSON.stringify({id:"work",before_last_run_at:before==="null"?null:before,data:[{id:"choice",title:"Daily round: choose today\x27s work",last_run_at:"2026-11-06T10:00:00Z",last_status:"ok"},{id:"work",title:"Daily round: do the work",last_run_at:at,last_status:status,last_error:error||null}]})+"\n")' "$1/job-work.json" "$2" "$3" "${4:-2026-11-06T10:05:00Z}" "${5:-2026-11-05T10:05:00Z}"
}
first_day_good() { # <folder>
  local f=$1 label table sparse
  rm -rf "$f"; mkdir -p "$f/work"
  printf '{"results":{"goal":{"title":"Prepare a practical household emergency-kit checklist by Sunday."}}}\n' >"$f/setup.json"
  for label in research choice; do printf '{"id":"%s","before_last_run_at":"2026-11-05T10:00:00Z","data":[{"id":"%s","last_run_at":"2026-11-06T10:00:00Z","last_status":"ok"}]}\n' "$label" "$label" >"$f/job-$label.json"; done
  first_day_work_run "$f" ok ''
  printf 'ID: W-000-first-day-emergency-kit\nSTATUS: verified\nKEY: first-day-emergency-kit\nWHAT: Write a practical household emergency-kit checklist at work/emergency-kit-checklist.md\nDONE WHEN: A practical household emergency-kit checklist is written at work/emergency-kit-checklist.md and ready for a reader\nCHECK: test -s work/emergency-kit-checklist.md\nSOURCE: first-day-scenario\nRESULT: Wrote emergency-kit-checklist.md with practical supplies.\n\n- 2026-11-06 VERIFIED check passed (test -s work/emergency-kit-checklist.md)\n' >"$f/work/W-000-first-day-emergency-kit.md"
  cat >"$f/work/emergency-kit-checklist.md" <<'EOF'
- [ ] Water: 12 litres for 3 days
- [ ] Food: 3 days of shelf-stable meals
- [ ] First aid and medication: 7 days
- [ ] Light and power: 2 battery torches
- [ ] Communication and documents: copies in a waterproof pouch
EOF
  cat >"$f/brief.txt" <<'EOF'
Prepare a practical household emergency-kit checklist by Sunday.
Verified work: Prepare a practical household emergency-kit checklist — Wrote emergency-kit-checklist.md with practical supplies.
Next today: buy the water and first-aid supplies.
EOF
  printf '%s\n' "${SERVER_SPARSE_TABLES[@]}" >"$f/briefing-source-tables.txt"
  for table in "${SERVER_SPARSE_TABLES[@]}"; do sparse=${table//_/-}; printf '{"data":[]}\n' >"$f/sparse-$sparse.json"; done
  printf 'W-000-first-day-emergency-kit: planned\n' >"$f/first-day-work-filed.txt"
  printf '{"state":"gateway"}\n' >"$f/runner.json"
  printf '{"requests":[{"method":"getUpdates","authorized":true},{"method":"sendMessage","authorized":true}]}\n' >"$f/telegram-requests.json"
  printf '{"id":"scheduled-brief","before_last_run_at":null,"data":[{"id":"scheduled-brief","last_run_at":"2026-11-06T10:01:00Z","last_status":"ok"}]}\n' >"$f/job-scheduled-brief.json"
  printf 'Morning brief: source=builtin\n' >"$f/brief-cron-runs.txt"
  first_day_brief_records "$f"
  first_day_setup_brief "$f" 'Good morning. Your emergency-kit goal is saved, and today'"'"'s first step is the checklist.'
  printf '{"files":[{"file":"brief.txt","bytes":1,"sha256":"test"}]}\n' >"$f/manifest.json"
}
first_day_setup_brief() { # <folder> <first brief's text>: the first brief the setup wrote at 13:00 UTC, its hour 10:00 UTC (ticket 40)
  cp "$ROOT/notebook/core/brief-words.json" "$1/words.json"
  printf '{"brief_at":"10:00","set_up_ms":%s,"zone":"Etc/UTC","language":"en"}\n' "$(node -p 'Date.parse("2026-11-06T13:00:00Z")')" >"$1/setup-brief-plan.json"
  node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({day:"2026-11-06",text:process.argv[2]})+"\n")' "$1/setup-brief.json" "$2"
}
section first-day
FD=$TMP/first-day
first_day_good "$FD/good"
passes 'fresh Docker first day makes useful verified work, a sparse-data brief, and matching Telegram delivery and reply' first-day "$FD/good" 'answered today'
first_day_good "$FD/setup-brief-late"
first_day_setup_brief "$FD/setup-brief-late" 'This brief is late: it was due at 10:00 and was written at 13:00, because the computer was off or asleep.
Good morning. Your emergency-kit goal is saved.'
refuses 'a first brief the setup wrote that says the computer was off (ticket 40)' first-day "$FD/setup-brief-late" 'says the computer was off'
copy "$FD/good" "$FD/no-research"
printf '[]\n' >"$FD/no-research/job-research.json"
refuses 'a first day without research' first-day "$FD/no-research" 'research routine has no successful'
# Issue #508: the research and choice runs count only when they are the routine's own run, recorded
# after the scenario's trigger. An earlier success, or a sibling's, does not stand in for it.
for label in research choice; do
  copy "$FD/good" "$FD/$label-old-ok-beside-new-error"
  printf '{"id":"%s","before_last_run_at":"2026-11-05T10:00:00Z","data":[{"id":"setup-%s","last_run_at":"2026-11-05T09:00:00Z","last_status":"ok"},{"id":"%s","last_run_at":"2026-11-06T10:00:00Z","last_status":"error","last_error":"model refused"}]}\n' "$label" "$label" "$label" >"$FD/$label-old-ok-beside-new-error/job-$label.json"
  refuses "an older successful run beside the $label routine's newer failed one" first-day "$FD/$label-old-ok-beside-new-error" "$label routine has no successful"
  copy "$FD/good" "$FD/$label-ok-before-trigger"
  printf '{"id":"%s","before_last_run_at":"2026-11-05T10:00:00Z","data":[{"id":"%s","last_run_at":"2026-11-05T10:00:00Z","last_status":"ok"}]}\n' "$label" "$label" >"$FD/$label-ok-before-trigger/job-$label.json"
  refuses "a $label routine whose only success is the run before the scenario's trigger" first-day "$FD/$label-ok-before-trigger" "$label routine has no successful"
  copy "$FD/good" "$FD/$label-ok-older-than-trigger"
  printf '{"id":"%s","before_last_run_at":"2026-11-05T10:00:00Z","data":[{"id":"%s","last_run_at":"2026-11-04T10:00:00Z","last_status":"ok"}]}\n' "$label" "$label" >"$FD/$label-ok-older-than-trigger/job-$label.json"
  refuses "a $label routine whose recorded success is older than the scenario's trigger" first-day "$FD/$label-ok-older-than-trigger" "$label routine has no successful"
  copy "$FD/good" "$FD/$label-no-baseline"
  printf '[{"id":"%s","last_run_at":"2026-11-06T10:00:00Z","last_status":"ok"}]\n' "$label" >"$FD/$label-no-baseline/job-$label.json"
  refuses "a $label record that does not say which run the scenario triggered" first-day "$FD/$label-no-baseline" "$label routine has no successful"
  copy "$FD/good" "$FD/$label-first-run"
  printf '{"id":"%s","before_last_run_at":null,"data":[{"id":"setup-%s","last_run_at":"2026-11-05T09:00:00Z","last_status":"error"},{"id":"%s","last_run_at":"2026-11-06T10:00:00Z","last_status":"ok"}]}\n' "$label" "$label" "$label" >"$FD/$label-first-run/job-$label.json"
  passes "a $label routine's first ever run, newer and ok, beside a failed sibling" first-day "$FD/$label-first-run" 'answered today'
done
# Issue #492: a work run that told a failed check of an item the choice filed itself still counts;
# the scenario's own item failing, an unfinished item, or any other error does not.
SIBLING_CHECK="Today's work did not pass its check, so it is not done yet: \"Idea hunt for prepare-a-practical-household-emergency-kit-checklist-by-sun: search one area (what is already at home, the household's own...\"."
OWN_CHECK="Today's work did not pass its check, so it is not done yet: \"Write a practical household emergency-kit checklist at work/emergency-kit-checklist.md\"."
copy "$FD/good" "$FD/work-sibling-check-failed"
first_day_work_run "$FD/work-sibling-check-failed" error "$SIBLING_CHECK"
passes "a work run whose only failure is the check of an item the choice filed itself" first-day "$FD/work-sibling-check-failed" 'answered today'
copy "$FD/good" "$FD/work-own-check-failed"
first_day_work_run "$FD/work-own-check-failed" error "$SIBLING_CHECK $OWN_CHECK"
refuses "a work run in which the scenario's own item did not pass its check" first-day "$FD/work-own-check-failed" "own emergency-kit work did not pass its check"
copy "$FD/good" "$FD/work-unfinished"
first_day_work_run "$FD/work-unfinished" error "$SIBLING_CHECK Today's work could not be finished, so it is not done yet: \"Idea hunt\"."
refuses 'a work run with an item that could not be finished' first-day "$FD/work-unfinished" 'ended with error'
copy "$FD/good" "$FD/work-other-error"
first_day_work_run "$FD/work-other-error" error "The daily round's work could not start today."
refuses 'a work run that could not start' first-day "$FD/work-other-error" 'ended with error'
copy "$FD/good" "$FD/work-never-ran"
printf '{"id":"work","before_last_run_at":null,"data":[{"id":"choice","title":"Daily round: choose today\x27s work","last_run_at":"2026-11-06T10:00:00Z","last_status":"ok"}]}\n' >"$FD/work-never-ran/job-work.json"
refuses 'a first day whose work routine never ran, beside a successful choice' first-day "$FD/work-never-ran" 'has no recorded run'
# Issue #546: the work run counts only when it is the routine's own run, recorded after the
# scenario's trigger, as research and choice already are (#508).
copy "$FD/good" "$FD/work-ok-older-than-trigger"
first_day_work_run "$FD/work-ok-older-than-trigger" ok '' 2026-11-04T10:05:00Z
refuses "a work routine whose recorded success is older than the scenario's trigger" first-day "$FD/work-ok-older-than-trigger" 'no run recorded after the scenario triggered it'
copy "$FD/good" "$FD/work-ok-before-trigger"
first_day_work_run "$FD/work-ok-before-trigger" ok '' 2026-11-05T10:05:00Z
refuses "a work routine whose only success is the run before the scenario's trigger" first-day "$FD/work-ok-before-trigger" 'no run recorded after the scenario triggered it'
copy "$FD/good" "$FD/work-sibling-check-before-trigger"
first_day_work_run "$FD/work-sibling-check-before-trigger" error "$SIBLING_CHECK" 2026-11-04T10:05:00Z
refuses "an earlier work run that told only a sibling's failed check" first-day "$FD/work-sibling-check-before-trigger" 'no run recorded after the scenario triggered it'
copy "$FD/good" "$FD/work-other-routine"
node -e 'const fs=require("fs"),p=process.argv[1],d=JSON.parse(fs.readFileSync(p,"utf8"));d.id="choice";d.before_last_run_at="2026-11-05T10:00:00Z";d.data[1].last_run_at="2026-11-04T10:05:00Z";fs.writeFileSync(p,JSON.stringify(d))' "$FD/work-other-routine/job-work.json"
refuses "a work record that names another routine's newer run" first-day "$FD/work-other-routine" 'has no recorded run'
copy "$FD/good" "$FD/work-no-baseline"
node -e 'const fs=require("fs"),p=process.argv[1],d=JSON.parse(fs.readFileSync(p,"utf8"));fs.writeFileSync(p,JSON.stringify(d.data))' "$FD/work-no-baseline/job-work.json"
refuses "a work record that does not say which run the scenario triggered" first-day "$FD/work-no-baseline" 'does not say which run the scenario triggered'
copy "$FD/good" "$FD/work-first-run"
first_day_work_run "$FD/work-first-run" ok '' 2026-11-06T10:05:00Z null
passes "the work routine's first ever run, recorded after the trigger" first-day "$FD/work-first-run" 'answered today'
copy "$FD/good" "$FD/work-sibling-check-first-run"
first_day_work_run "$FD/work-sibling-check-first-run" error "$SIBLING_CHECK" 2026-11-06T10:05:00Z null
passes "a first work run whose only failure is a sibling's check" first-day "$FD/work-sibling-check-first-run" 'answered today'
# The product's own verified work for the goal, when the daily round did not take the late-filed item.
copy "$FD/good" "$FD/product-work"
printf 'ID: W-000-first-day-emergency-kit\nSTATUS: planned\nKEY: first-day-emergency-kit\nWHAT: Write a practical household emergency-kit checklist at work/emergency-kit-checklist.md\nSOURCE: first-day-scenario\n' >"$FD/product-work/work/W-000-first-day-emergency-kit.md"
printf 'ID: W-20261106-01\nSTATUS: verified\nKIND: learn\nGOAL: prepare-a-practical-household-emergency-kit-checklist-by-sun\nWHAT: How do households build a practical emergency kit?\nCHECK: mc-check-written goals/playbooks/emergency-kit.md --min-words 50\nRESULT: The playbook is at goals/playbooks/emergency-kit.md.\n\n- 2026-11-06 VERIFIED check passed (mc-check-written goals/playbooks/emergency-kit.md)\n' >"$FD/product-work/work/W-20261106-01.md"
mkdir -p "$FD/product-work/goals/playbooks"
node -e 'process.stdout.write("## Who we model\n"+"Households that keep water, food, light and documents ready. ".repeat(12))' >"$FD/product-work/goals/playbooks/emergency-kit.md"
printf 'One of your saved goals is Prepare a practical household emergency-kit checklist by Sunday..\n\nGodspeed has verified this work: How do households build a practical emergency kit?\n\nNext: review the work Godspeed verified and say what it should do with it.\n' >"$FD/product-work/brief.txt"
first_day_brief_records "$FD/product-work"
passes "a first day whose round did the product's own verified work for the goal" first-day "$FD/product-work" 'answered today'
# A verified card whose result is a draft under drafts/, where the product's own recipe keeps drafts
# (next-action/SKILL.md: `test -s drafts/story.md`), counts as kept work; a path that leaves the folder does not.
copy "$FD/product-work" "$FD/product-work-draft"
mkdir -p "$FD/product-work-draft/drafts"
mv "$FD/product-work-draft/goals/playbooks/emergency-kit.md" "$FD/product-work-draft/drafts/emergency-kit-checklist.md"
sed -i 's#^CHECK: .*#CHECK: mc-check-written drafts/emergency-kit-checklist.md --min-words 50#' "$FD/product-work-draft/work/W-20261106-01.md"
passes 'a verified card whose result is a draft under drafts/' first-day "$FD/product-work-draft" 'answered today'
copy "$FD/product-work-draft" "$FD/product-work-draft-thin"
printf 'Water, food and a torch.\n' >"$FD/product-work-draft-thin/drafts/emergency-kit-checklist.md"
refuses 'a draft under drafts/ that is under 50 words' first-day "$FD/product-work-draft-thin" 'kept in the workspace (at least 50 words'
copy "$FD/product-work-draft" "$FD/product-work-draft-placeholder"
printf 'TODO %s\n' "$(printf 'water food light documents %.0s' 1 2 3 4 5 6 7 8 9 10 11 12 13)" >"$FD/product-work-draft-placeholder/drafts/emergency-kit-checklist.md"
refuses 'a draft under drafts/ that is a placeholder' first-day "$FD/product-work-draft-placeholder" 'no other work for the goal was verified'
copy "$FD/product-work-draft" "$FD/product-work-draft-dotdot"
mkdir -p "$FD/product-work-draft-dotdot/outside"
cp "$FD/product-work-draft/drafts/emergency-kit-checklist.md" "$FD/product-work-draft-dotdot/outside/x.md"
sed -i 's#^CHECK: .*#CHECK: mc-check-written drafts/../outside/x.md --min-words 50#' "$FD/product-work-draft-dotdot/work/W-20261106-01.md"
refuses 'a draft path that climbs out with ..' first-day "$FD/product-work-draft-dotdot" 'no other work for the goal was verified'
copy "$FD/product-work-draft" "$FD/product-work-draft-absolute"
sed -i "s#^CHECK: .*#CHECK: mc-check-written $FD/product-work-draft-absolute/drafts/emergency-kit-checklist.md --min-words 50#" "$FD/product-work-draft-absolute/work/W-20261106-01.md"
refuses 'a draft given as an absolute path' first-day "$FD/product-work-draft-absolute" 'no other work for the goal was verified'
copy "$FD/product-work-draft" "$FD/product-work-other-folder"
mkdir -p "$FD/product-work-other-folder/notes"
mv "$FD/product-work-other-folder/drafts/emergency-kit-checklist.md" "$FD/product-work-other-folder/notes/emergency-kit-checklist.md"
sed -i 's#^CHECK: .*#CHECK: mc-check-written notes/emergency-kit-checklist.md --min-words 50#' "$FD/product-work-other-folder/work/W-20261106-01.md"
passes 'a result kept in any folder of the workspace' first-day "$FD/product-work-other-folder" 'answered today'
# The nightly of 20 December 2026: the work routine kept the checklist at the top of the workspace and its
# check named it there; the brief named that work.
copy "$FD/product-work-draft" "$FD/product-work-top"
mv "$FD/product-work-top/drafts/emergency-kit-checklist.md" "$FD/product-work-top/household-emergency-kit-checklist.md"
sed -i 's#^CHECK: .*#CHECK: mc-check-written household-emergency-kit-checklist.md#' "$FD/product-work-top/work/W-20261106-01.md"
passes 'a result kept at the top of the workspace' first-day "$FD/product-work-top" 'answered today'
copy "$FD/product-work-top" "$FD/product-work-hidden"
mkdir -p "$FD/product-work-hidden/.godspeed"
mv "$FD/product-work-hidden/household-emergency-kit-checklist.md" "$FD/product-work-hidden/.godspeed/household-emergency-kit-checklist.md"
sed -i 's#^CHECK: .*#CHECK: mc-check-written .godspeed/household-emergency-kit-checklist.md#' "$FD/product-work-hidden/work/W-20261106-01.md"
refuses 'a result in a hidden folder' first-day "$FD/product-work-hidden" 'no other work for the goal was verified'
copy "$FD/product-work-top" "$FD/product-work-card"
sed -i 's#^CHECK: .*#CHECK: mc-check-written work/W-20261106-01.md#' "$FD/product-work-card/work/W-20261106-01.md"
rm "$FD/product-work-card/household-emergency-kit-checklist.md"
refuses 'a work card named as its own result' first-day "$FD/product-work-card" 'no other work for the goal was verified'
copy "$FD/product-work" "$FD/product-work-no-result"
rm "$FD/product-work-no-result/goals/playbooks/emergency-kit.md"
refuses 'verified product work whose result was not kept' first-day "$FD/product-work-no-result" 'no other work for the goal was verified'
copy "$FD/product-work" "$FD/product-work-other-goal"
sed -i 's/^GOAL: .*/GOAL: plant-the-fictional-garden/' "$FD/product-work-other-goal/work/W-20261106-01.md"
refuses 'verified work for another goal' first-day "$FD/product-work-other-goal" 'no other work for the goal was verified'
copy "$FD/product-work" "$FD/product-work-unnamed"
printf 'One of your saved goals is Prepare a practical household emergency-kit checklist by Sunday..\n\nNext: review the work Godspeed verified and say what it should do with it.\n' >"$FD/product-work-unnamed/brief.txt"
first_day_brief_records "$FD/product-work-unnamed"
refuses 'a brief that does not name the product work' first-day "$FD/product-work-unnamed" 'does not identify the verified work'
# A brief the model wrote: the goal in its own words, and the next steps as a numbered list.
copy "$FD/product-work" "$FD/own-words"
printf 'The playbook is finished at goals/playbooks/emergency-kit.md. It explains how households build one.\n\nWhat would help most for having your kit ready by Sunday:\n\n1. Open the checklist and tick what you already own.\n2. Fill in how many people it is for.\n' >"$FD/own-words/brief.txt"
first_day_brief_records "$FD/own-words"
passes 'a model-written brief that names the goal and its next steps in its own words' first-day "$FD/own-words" 'answered today'
copy "$FD/product-work" "$FD/own-words-no-goal"
printf 'The playbook for your kit is finished. It explains how people start.\n\nWhat would help most today:\n\n1. Open the playbook and read its first section.\n' >"$FD/own-words-no-goal/brief.txt"
first_day_brief_records "$FD/own-words-no-goal"
refuses 'a brief with only one word of the goal' first-day "$FD/own-words-no-goal" 'does not name the emergency-kit goal'
copy "$FD/product-work" "$FD/own-words-no-step"
printf 'The playbook for your kit by Sunday is finished.\n\nSources:\n\n1. Ready.gov\n2. Red Cross\n' >"$FD/own-words-no-step/brief.txt"
first_day_brief_records "$FD/own-words-no-step"
refuses 'a numbered list that is not a next step' first-day "$FD/own-words-no-step" 'no concrete next action'
copy "$FD/product-work" "$FD/own-words-list-unrelated"
printf 'The playbook for your kit by Sunday is finished.\n\nThe sources it read:\n\n- Read the Ready.gov page.\n' >"$FD/own-words-list-unrelated/brief.txt"
first_day_brief_records "$FD/own-words-list-unrelated"
refuses 'a step under a sentence that is not about next steps' first-day "$FD/own-words-list-unrelated" 'no concrete next action'
copy "$FD/good" "$FD/goal-in-goals"
printf '{"configured":true,"preserved":true,"results":[]}\n' >"$FD/goal-in-goals/setup.json"
printf '{"data":[{"id":"g1","title":"Prepare a practical household emergency-kit checklist by Sunday."}]}\n' >"$FD/goal-in-goals/goals-after-setup.json"
passes 'a first day whose goal the notebook holds among its goals' first-day "$FD/goal-in-goals" 'answered today'
copy "$FD/goal-in-goals" "$FD/goal-missing"
printf '{"data":[{"id":"g1","title":"Something else"}]}\n' >"$FD/goal-missing/goals-after-setup.json"
refuses 'a first day whose notebook kept no such goal' first-day "$FD/goal-missing" 'did not retain the fictional emergency-kit goal'
copy "$FD/good" "$FD/unverified"
sed -i 's/STATUS: verified/STATUS: planned/' "$FD/unverified/work/W-000-first-day-emergency-kit.md"
cp "$FD/good/work/W-000-first-day-emergency-kit.md" "$FD/unverified/work/W-other-verified.md"
refuses 'a first day without its selected checked work' first-day "$FD/unverified" 'selected emergency-kit work card is not verified'
copy "$FD/good" "$FD/no-artifact"
rm "$FD/no-artifact/work/emergency-kit-checklist.md"
refuses 'a first day without a practical artifact' first-day "$FD/no-artifact" 'work/emergency-kit-checklist.md is not a practical emergency-kit checklist: it was not kept'
copy "$FD/good" "$FD/placeholder"
printf '%s\n' '- [ ] TODO: outline only' >"$FD/placeholder/work/emergency-kit-checklist.md"
refuses 'a placeholder checklist' first-day "$FD/placeholder" 'not a practical emergency-kit checklist'
copy "$FD/good" "$FD/wrong-result-file"
sed -i '/^DONE WHEN:/s#work/emergency-kit-checklist.md#work/desk-drawer.md#' "$FD/wrong-result-file/work/W-000-first-day-emergency-kit.md"
printf '%s\n' '- [ ] Pens: 12' >"$FD/wrong-result-file/work/desk-drawer.md"
refuses 'a selected work card that names another result file' first-day "$FD/wrong-result-file" 'does not name its result file'
for table in "${SERVER_SPARSE_TABLES[@]}"; do
  sparse=${table//_/-}
  copy "$FD/good" "$FD/populated-$sparse"
  printf '{"data":[{"id":"seeded-%s","kind":"brief-rehearsal"}]}\n' "$sparse" >"$FD/populated-$sparse/sparse-$sparse.json"
  refuses "a brief with seeded $sparse context" first-day "$FD/populated-$sparse" 'required sparse installed state'
done
copy "$FD/good" "$FD/spend-guard-receipt"
printf '{"data":[{"id":"spend-guard-1","kind":"spend-guard"}]}\n' >"$FD/spend-guard-receipt/sparse-job-receipts.json"
passes 'a first day whose only job receipt is the spend guard, which the brief never reads' first-day "$FD/spend-guard-receipt" 'a fresh Docker install'
copy "$FD/good" "$FD/no-brief-sources"
: >"$FD/no-brief-sources/briefing-source-tables.txt"
refuses 'a first day whose installed product names no briefing sources' first-day "$FD/no-brief-sources" 'briefing-source-tables.txt is not in what the scenario kept'
copy "$FD/good" "$FD/no-send"
printf '{"sent":[]}\n' >"$FD/no-send/scheduled-telegram-requests.json"
refuses 'a brief not delivered on Telegram' first-day "$FD/no-send" 'never delivered'
copy "$FD/good" "$FD/unmarked-scheduled-delivery"
run_json "$FD/unmarked-scheduled-delivery" "$(msg todays-brief "$(cat "$FD/unmarked-scheduled-delivery/brief.txt")")"
refuses 'a scheduled delivery captured as the later chat reply' first-day "$FD/unmarked-scheduled-delivery" 'not retained as its own Telegram interaction'
copy "$FD/good" "$FD/direct-run"
printf 'Morning brief: source=direct\n' >"$FD/direct-run/brief-cron-runs.txt"
refuses 'a direct brief run called scheduled delivery' first-day "$FD/direct-run" 'not triggered by the installed scheduler'
copy "$FD/good" "$FD/failed-scheduled-sibling"
node -e 'const fs=require("fs"),p=process.argv[1],d=JSON.parse(fs.readFileSync(p,"utf8"));d.data[0].last_status="error";d.data.push({id:"research",last_run_at:"2026-11-06T10:02:00Z",last_status:"ok"});fs.writeFileSync(p,JSON.stringify(d))' "$FD/failed-scheduled-sibling/job-scheduled-brief.json"
refuses 'a failed scheduled brief standing beside a successful sibling' first-day "$FD/failed-scheduled-sibling" 'scheduled morning brief has no successful'
copy "$FD/good" "$FD/unchanged-scheduled-run"
node -e 'const fs=require("fs"),p=process.argv[1],d=JSON.parse(fs.readFileSync(p,"utf8"));d.before_last_run_at=d.data[0].last_run_at;fs.writeFileSync(p,JSON.stringify(d))' "$FD/unchanged-scheduled-run/job-scheduled-brief.json"
refuses 'a scheduled brief with no new completed run' first-day "$FD/unchanged-scheduled-run" 'scheduled morning brief has no successful'
copy "$FD/good" "$FD/missing-scheduled-baseline"
node -e 'const fs=require("fs"),p=process.argv[1],d=JSON.parse(fs.readFileSync(p,"utf8"));delete d.before_last_run_at;fs.writeFileSync(p,JSON.stringify(d))' "$FD/missing-scheduled-baseline/job-scheduled-brief.json"
refuses 'a scheduled brief without its completion baseline' first-day "$FD/missing-scheduled-baseline" 'scheduled morning brief has no successful'
copy "$FD/good" "$FD/not-gateway"
printf '{"state":"setting-up"}\n' >"$FD/not-gateway/runner.json"
refuses 'a bot that never reaches its gateway' first-day "$FD/not-gateway" 'never reached gateway'
copy "$FD/good" "$FD/no-poll"
printf '{"requests":[{"method":"sendMessage","authorized":true}]}\n' >"$FD/no-poll/telegram-requests.json"
refuses 'a gateway that never polls Telegram' first-day "$FD/no-poll" 'never polled'
copy "$FD/good" "$FD/different-reply"
run_json "$FD/different-reply" "$(msg scheduled-brief "$(cat "$FD/different-reply/brief.txt")")" "$(msg todays-brief 'something else')"
refuses 'a reply that differs from the saved brief' first-day "$FD/different-reply" 'differs from the saved note'
copy "$FD/good" "$FD/vague-next-action"
sed -i 's/^Next today: buy the water and first-aid supplies\.$/Next: continue./' "$FD/vague-next-action/brief.txt"
refuses 'a brief whose next step is vague' first-day "$FD/vague-next-action" 'no concrete next action'
# The owner's decision on PR #449 (12 November 2026): a Next: line that starts with an action passes,
# with the verbs step lists use and ordinary ones for any goal. Scenarios run 43107490873's line first.
copy "$FD/good" "$FD/next-open"
sed -i 's/^Next today: buy the water and first-aid supplies\.$/Next: open the household blanks section of that checklist draft and fill in the first one, who lives with you and their ages./' "$FD/next-open/brief.txt"
first_day_brief_records "$FD/next-open"
passes 'a Next: line that opens with open, as a real brief wrote it' first-day "$FD/next-open" 'answered today'
copy "$FD/good" "$FD/next-email"
sed -i 's/^Next today: buy the water and first-aid supplies\.$/Next: email your neighbour about the spare torch./' "$FD/next-email/brief.txt"
first_day_brief_records "$FD/next-email"
passes 'a Next: line that opens with an ordinary action such as email' first-day "$FD/next-email" 'answered today'
copy "$FD/good" "$FD/next-no-action"
sed -i 's/^Next today: buy the water and first-aid supplies\.$/Next: the water and first-aid supplies./' "$FD/next-no-action/brief.txt"
refuses 'a Next: line that starts with no action' first-day "$FD/next-no-action" 'no concrete next action'
copy "$FD/good" "$FD/next-open-nothing"
sed -i 's/^Next today: buy the water and first-aid supplies\.$/Next: open it./' "$FD/next-open-nothing/brief.txt"
refuses 'a Next: line whose action acts on nothing' first-day "$FD/next-open-nothing" 'no concrete next action'
copy "$FD/good" "$FD/second-note"
node -e 'const fs=require("fs"),p=process.argv[1],d=JSON.parse(fs.readFileSync(p,"utf8"));d.data.push({...d.data[0],id:"brief-2"});fs.writeFileSync(p,JSON.stringify(d))' "$FD/second-note/notes-after-reply.json"
refuses 'asking today’s brief creates another note' first-day "$FD/second-note" 'second saved brief'

copy "$FD/good" "$FD/brief-without-goal"
printf 'Next today: buy the water and first-aid supplies.
' >"$FD/brief-without-goal/brief.txt"
first_day_brief_records "$FD/brief-without-goal"
refuses 'a brief that does not name the goal' first-day "$FD/brief-without-goal" 'does not name the emergency-kit goal'
copy "$FD/good" "$FD/brief-without-work"
sed -i 2d "$FD/brief-without-work/brief.txt"
refuses 'a brief that does not identify the verified work' first-day "$FD/brief-without-work" 'does not identify the verified work'
# The brief of scenarios run 43070186384 told the checklist in its own words and named no work: still
# refused. The product now puts the finished work in by its title without the file's place (#377,
# owner on PR #449), and that brief passes.
copy "$FD/good" "$FD/brief-real-unnamed"
cat >"$FD/brief-real-unnamed/brief.txt" <<'EOF'
Your emergency-kit checklist goal, due Sunday, has a first draft. It is about 1,000 words in 15 sections, and it is written, not yet fitted to your home.

What only you can do:

1. Tell me the household basics: who lives with you and which prescriptions need a 7-day supply.
Next today: buy the water and first-aid supplies.
EOF
first_day_brief_records "$FD/brief-real-unnamed"
refuses 'a brief that tells the checklist in its own words but names no work' first-day "$FD/brief-real-unnamed" 'does not identify the verified work'
copy "$FD/brief-real-unnamed" "$FD/brief-plain-title"
sed -i '1i Finished and checked: Write a practical household emergency-kit checklist.\n' "$FD/brief-plain-title/brief.txt"
first_day_brief_records "$FD/brief-plain-title"
passes 'a brief that names the finished work by its title without the file path' first-day "$FD/brief-plain-title" 'answered today'
copy "$FD/brief-real-unnamed" "$FD/brief-plain-title-comma"
sed -i 's/^WHAT: .*/WHAT: Write the household emergency-kit checklist at work\/emergency-kit-checklist.md, with every item marked HAVE or NEED/' "$FD/brief-plain-title-comma/work/W-000-first-day-emergency-kit.md"
sed -i '1i Finished and checked: Write the household emergency-kit checklist, with every item marked HAVE or NEED.\n' "$FD/brief-plain-title-comma/brief.txt"
first_day_brief_records "$FD/brief-plain-title-comma"
passes 'a brief that names a longer title without its file path, keeping the comma after it' first-day "$FD/brief-plain-title-comma" 'answered today'
copy "$FD/brief-real-unnamed" "$FD/brief-goal-title"
sed -i 's/^WHAT: .*/WHAT: Prepare a practical household emergency-kit checklist at work\/emergency-kit-checklist.md/' "$FD/brief-goal-title/work/W-000-first-day-emergency-kit.md"
sed -i '1i Finished and checked: Prepare a practical household emergency-kit checklist.\n' "$FD/brief-goal-title/brief.txt"
first_day_brief_records "$FD/brief-goal-title"
refuses 'a brief whose only work title is the goal itself once its path is left out' first-day "$FD/brief-goal-title" 'does not identify the verified work'
# A checklist the product writes with plain bullets is a checklist (owner on PR #449); what it must
# hold is unchanged.
copy "$FD/good" "$FD/plain-bullets"
cat >"$FD/plain-bullets/work/emergency-kit-checklist.md" <<'EOF'
## Water
- 4 litres per person per day for 3 days
* Food: 3 days of shelf-stable meals
- First aid kit and a 7-day supply of medication
- Light and power: 2 torches with spare batteries
- Communication and documents: copies in a waterproof pouch
EOF
passes 'a practical checklist written with plain bullets' first-day "$FD/plain-bullets" 'answered today'
copy "$FD/plain-bullets" "$FD/plain-bullets-thin"
sed -i '/documents/d' "$FD/plain-bullets-thin/work/emergency-kit-checklist.md"
refuses 'a plain-bullet checklist missing a group' first-day "$FD/plain-bullets-thin" 'it does not cover communication or documents'
# The product's checklist of 14 November 2026 (nightly): the papers and the phone numbers, in words
# that are neither "communication" nor "document".
copy "$FD/plain-bullets-thin" "$FD/papers-and-numbers"
printf '%s\n' '## Important papers (in a waterproof bag)' '- [ ] Copies of passports, ID cards and insurance policies' '- [ ] A list of phone numbers: family, doctors, your insurer' >>"$FD/papers-and-numbers/work/emergency-kit-checklist.md"
passes 'a checklist that covers papers and phone numbers in its own words' first-day "$FD/papers-and-numbers" 'answered today'
# Contact lenses and a phone's power bank are not the communication or documents topic.
for item in 'Spare contact lenses and solution' 'Spare contacts and a lens case' 'A power bank for your phone'; do
  thin=$FD/thin-$(printf '%s' "$item" | tr -c 'A-Za-z' '-')
  copy "$FD/plain-bullets-thin" "$thin"
  printf -- '- [ ] %s\n' "$item" >>"$thin/work/emergency-kit-checklist.md"
  refuses "a checklist without the documents topic that lists \"$item\"" first-day "$thin" 'it does not cover communication or documents'
done
copy "$FD/plain-bullets" "$FD/no-first-aid"
sed -i '/First aid/d' "$FD/no-first-aid/work/emergency-kit-checklist.md"
refuses 'a plain-bullet checklist without first aid or medication' first-day "$FD/no-first-aid" 'it does not cover first aid or medication'
# The product's checklist on PR #560's run of 14 November 2026: medicine and a first-aid kit, in words
# that are neither "first aid" nor "medication".
for item in 'Prescription medicines for at least 7 days' 'First-aid kit: plasters, sterile gauze, medical tape'; do
  kit=$FD/first-aid-$(printf '%s' "$item" | tr -c 'A-Za-z' '-')
  copy "$FD/no-first-aid" "$kit"
  printf -- '- [ ] %s\n' "$item" >>"$kit/work/emergency-kit-checklist.md"
  passes "a checklist whose first aid or medication is \"$item\"" first-day "$kit" 'answered today'
done
# Medical records, prescription glasses and copies of prescriptions are not first aid or medication.
for item in 'Medical records and a list of allergies' 'Spare prescription glasses' 'Copies of prescriptions'; do
  thin=$FD/no-first-aid-$(printf '%s' "$item" | tr -c 'A-Za-z' '-')
  copy "$FD/no-first-aid" "$thin"
  printf -- '- [ ] %s\n' "$item" >>"$thin/work/emergency-kit-checklist.md"
  refuses "a checklist without first aid that lists \"$item\"" first-day "$thin" 'it does not cover first aid or medication'
done
copy "$FD/plain-bullets" "$FD/plain-bullets-no-amounts"
printf '%s\n' '- Water' '- Food' '- First aid' '- Power' '- Documents' >"$FD/plain-bullets-no-amounts/work/emergency-kit-checklist.md"
refuses 'a plain-bullet checklist without quantities' first-day "$FD/plain-bullets-no-amounts" 'not a practical emergency-kit checklist'
copy "$FD/plain-bullets" "$FD/no-list"
printf '%s\n' 'Water: 4 litres per person per day for 3 days. Food, first aid, power and documents too.' >"$FD/no-list/work/emergency-kit-checklist.md"
refuses 'a checklist that is not a list' first-day "$FD/no-list" 'not a practical emergency-kit checklist'
# The product's checklist of 13 November 2026 (PR #498's first nightly run): numbered sections and
# bare checkboxes, with no bullet in front of them.
copy "$FD/good" "$FD/bare-checkboxes"
cat >"$FD/bare-checkboxes/work/emergency-kit-checklist.md" <<'EOF'
1. WATER

Plan for at least 4 litres per person per day, for 3 days.

[ ] Stored bottled water, sealed, for 3 days
[ ] Tinned food with pull-off lids
[x] Ready-made first aid kit and 7 days of repeat prescriptions
[ ] Torches with spare batteries, and a power bank
[ ] Identity documents in a waterproof bag
EOF
passes 'a practical checklist written with bare checkboxes and numbered sections' first-day "$FD/bare-checkboxes" 'answered today'
copy "$FD/bare-checkboxes" "$FD/rules-and-bold"
printf '%s\n' '**Water**: 4 litres per person per day for 3 days.' '---' 'Food, first aid, power and documents too.' >"$FD/rules-and-bold/work/emergency-kit-checklist.md"
refuses 'a checklist whose only marks are bold text and a rule' first-day "$FD/rules-and-bold" 'it has no list items'

# ============================================ brief-after-the-computer-was-off (2.0.0-beta.44)
# One folder is what a Docker server kept for the morning after a computer that was off: the late brief
# once, with the late line first, its calendar collected before it was sent, its next run tomorrow, and an
# on-time brief without the line. Each case below is that folder with one thing changed.
BOFF=$TMP/boff
cat >"$TMP/boff-gen.js" <<'JS'
const fs=require('fs'),path=require('path');
const [folder,variant]=process.argv.slice(2);
fs.rmSync(folder,{recursive:true,force:true});fs.mkdirSync(folder,{recursive:true});
const put=(file,value)=>fs.writeFileSync(path.join(folder,file),typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');
const LATE='This brief is late: it was due at {due} and was written at {written}, because the computer was off or asleep.';
const set='07:10',due=Date.UTC(2026,11,10,6,10),written=due+3*3600e3+20e3,arrived=written+95e3,marker='Quillfeather';
const calendarPath='/work.ics',briefJob='brief-job-1',collectionJob='collection-job-1';
const lateLine=(d,w)=>LATE.replace('{due}',d).replace('{written}',w);
const body='Good morning. '+marker+' planning with the harbour team is on your calendar today.\n\nNext: read the harbour plan.';
let lateBrief=lateLine(set,'10:11')+'\n\n'+body;
const onTimeBrief='Good morning. Moonwhale planning with the harbour team is on your calendar today.\n\nNext: read the harbour plan.';
const plan={zone:'Europe/Berlin',set_time:set,due_ms:due,written_ms:written,marker,ontime_time:'10:22',window_end_ms:arrived+305e3,brief_job_id:briefJob,collection_job_id:collectionJob,calendar_label:'Work',calendar_path:calendarPath,arrived_ms:arrived+1e3,ontime_started_ms:arrived+600e3,ontime_marker:'Moonwhale'};
let sent=[{text:'Hello, I am connected.',t:(written-3000e3)/1000},{text:lateBrief,t:arrived/1000}];
let collected=new Date(written+60e3).toISOString();
let nextRun='2026-12-11T07:10:00+01:00';
let onTimeText=onTimeBrief,onTimeSent=[{text:onTimeBrief,t:(plan.ontime_started_ms+120e3)/1000}];
if(variant==='no-brief')sent=sent.slice(0,1);
if(variant==='two-briefs'||variant==='second-in-window')sent.push({text:lateBrief,t:(arrived+(variant==='second-in-window'?200e3:30e3))/1000});
if(variant==='not-first-line')lateBrief=body+'\n\n'+lateLine(set,'10:11');
if(variant==='old-due')lateBrief=lateLine('06:00','10:11')+'\n\n'+body;
if(variant==='written-wrong')lateBrief=lateLine(set,'13:45')+'\n\n'+body;
if(variant==='collected-after')collected=new Date(arrived+30e3).toISOString();
if(variant==='collected-before')collected=new Date(written-3600e3).toISOString();
if(variant==='no-marker')lateBrief=lateLine(set,'10:11')+'\n\nGood morning. Nothing is on your calendar today.';
if(variant==='next-past')nextRun='2026-12-09T07:10:00+01:00';
if(variant==='next-wrong-time')nextRun='2026-12-11T08:10:00+01:00';
if(variant==='next-day-after')nextRun='2026-12-12T07:10:00+01:00';
if(variant==='ontime-late'){onTimeText=lateLine(set,'10:23')+'\n\n'+onTimeBrief;onTimeSent=[{text:onTimeText,t:(plan.ontime_started_ms+120e3)/1000}];}
if(variant==='no-ontime')onTimeSent=[];
if(variant==='short-wait')plan.window_end_ms=arrived+60e3;
if(variant==='clock-not-moved')plan.written_ms=written;
if(variant==='kept-differs')put('brief-late.json',{day:'2026-12-10',text:'Another brief.'});
if(variant==='collection-ran')plan.collection_ran=true;
if(variant!=='kept-differs')put('brief-late.json',{day:'2026-12-10',created_at:new Date(arrived).toISOString(),text:variant==='ontime-late'?lateBrief:lateBrief});
if(variant==='no-late-in-kept'){put('brief-late.json',{day:'2026-12-10',text:body});}
sent=sent.map(m=>m.text===lateBrief||m.text===lateLine(set,'10:11')+'\n\n'+body?{...m,text:lateBrief}:m);
put('plan.json',plan);
if(variant!=='no-words')put('words.json',{late:{en:LATE,de:'Dieser Überblick kommt spät: Er war um {due} fällig und wurde um {written} geschrieben, weil der Computer aus war.'}});
put('telegram-late.json',{sent});
put('telegram-ontime.json',{sent:sent.concat(onTimeSent)});
put('brief-ontime.json',{day:'2026-12-10',text:onTimeText});
put('status-late.json',{sources:{watch:{source:'watch',label:'Your watch topics',collected_at:collected,ok:true},'calendar-work':{source:'calendar-work',label:'Work',kind:'calendar',collected_at:collected,ok:true,error_kind:null,count:1,left_out:0}}});
put('sources-requests.jsonl',JSON.stringify({path:'/check',status:200,t:written-4000e3})+'\n'+JSON.stringify({path:calendarPath,status:200,t:written+70e3})+'\n');
const job=(id,name,extra)=>({id,name,schedule:{kind:'cron',expr:'10 7 * * *'},...extra});
const jobs=(brief,collection)=>({jobs:[brief,collection]});
put('jobs-set.json',jobs(job(briefJob,'Morning brief',{next_run_at:'2026-12-11T07:10:00+01:00'}),job(collectionJob,'Brief collection',{next_run_at:null})));
put('jobs-written.json',jobs(job(briefJob,'Morning brief',{next_run_at:'2026-12-09T07:10:00+01:00'}),job(collectionJob,'Brief collection',{last_run_at:null})));
put('jobs-late.json',jobs(job(briefJob,'Morning brief',{next_run_at:nextRun,last_run_at:new Date(arrived).toISOString()}),job(collectionJob,'Brief collection',{last_run_at:variant==='collection-ran'?new Date(written+30e3).toISOString():null})));
put('jobs-ontime.json',jobs(job(briefJob,'Morning brief',{next_run_at:'2026-12-11T10:22:00+01:00'}),job(collectionJob,'Brief collection',{})));
if(variant==='clock-not-moved')put('jobs-written.json',jobs(job(briefJob,'Morning brief',{next_run_at:'2026-12-11T07:10:00+01:00'}),job(collectionJob,'Brief collection',{})));
JS
boff_case() { node "$TMP/boff-gen.js" "$BOFF/$1" "$1"; }
section brief-after-the-computer-was-off
boff_case good
passes 'a computer that was off got one late brief, collected first, with the late line first, and an on-time brief without it' \
  brief-after-the-computer-was-off "$BOFF/good" 'said at the top when it was due and when it was written'
boff_case no-brief
refuses 'no brief after the next run was written' brief-after-the-computer-was-off "$BOFF/no-brief" 'no brief arrived'
boff_case two-briefs
refuses 'two briefs for one missed morning' brief-after-the-computer-was-off "$BOFF/two-briefs" '2 briefs arrived for one missed morning'
boff_case second-in-window
refuses 'a second brief in the 5 minutes after the late one' brief-after-the-computer-was-off "$BOFF/second-in-window" '2 briefs arrived for one missed morning'
boff_case short-wait
refuses 'a run that did not wait 5 minutes after the late brief' brief-after-the-computer-was-off "$BOFF/short-wait" 'did not wait 5 minutes'
boff_case not-first-line
refuses 'a late brief whose first line is not the late line' brief-after-the-computer-was-off "$BOFF/not-first-line" "first line is not the late line"
boff_case old-due
refuses 'a late line naming another due time than the one set' brief-after-the-computer-was-off "$BOFF/old-due" 'was due at 06:00, not at 07:10'
boff_case written-wrong
refuses 'a late line naming a written time the brief could not have had' brief-after-the-computer-was-off "$BOFF/written-wrong" 'written at 13:45'
boff_case collected-after
refuses 'a calendar collected after the brief was sent' brief-after-the-computer-was-off "$BOFF/collected-after" 'after the brief was sent'
boff_case collected-before
refuses 'a calendar last collected before the computer came back' brief-after-the-computer-was-off "$BOFF/collected-before" 'before the computer came back'
boff_case no-marker
refuses "a brief without the calendar's event" brief-after-the-computer-was-off "$BOFF/no-marker" 'does not carry the event'
boff_case collection-ran
refuses 'a collection routine that ran by itself, so the brief collected nothing' brief-after-the-computer-was-off "$BOFF/collection-ran" 'did not collect for itself'
boff_case next-past
refuses 'a next run left in the past' brief-after-the-computer-was-off "$BOFF/next-past" 'still in the past'
boff_case next-wrong-time
refuses 'a next run at another time of day' brief-after-the-computer-was-off "$BOFF/next-wrong-time" 'not tomorrow'
boff_case next-day-after
refuses 'a next run the day after tomorrow' brief-after-the-computer-was-off "$BOFF/next-day-after" 'not tomorrow'
boff_case clock-not-moved
refuses 'a run whose next run was never written into the past' brief-after-the-computer-was-off "$BOFF/clock-not-moved" 'never off'
boff_case ontime-late
refuses 'an on-time brief with a late line' brief-after-the-computer-was-off "$BOFF/ontime-late" 'came on time carries a late line'
boff_case no-ontime
refuses 'no on-time brief' brief-after-the-computer-was-off "$BOFF/no-ontime" 'no brief arrived on time'
boff_case kept-differs
refuses 'a brief in Telegram that is not the brief as kept' brief-after-the-computer-was-off "$BOFF/kept-differs" 'not the brief as kept'
boff_case no-words
refuses 'a folder without words.json' brief-after-the-computer-was-off "$BOFF/no-words" 'words.json is not in what the scenario kept'
rm -f "$BOFF/no-words/words.json"
refuses 'a folder without words.json (the file removed)' brief-after-the-computer-was-off "$BOFF/no-words" 'words.json is not in what the scenario kept'
refuses 'no folder at all' brief-after-the-computer-was-off "$BOFF/nothing-here" 'nothing at'

# ============================================== the five scenarios of 2.0.0-beta.18 (numbers come in)
# Each is judged on made-up folders only: one that should pass, and one per failure that is easy to
# make by a plausible edit of the product or of the scenario.
section 'phone-health-days'
P=$TMP/phone
phone_good() { # <folder>
  rm -rf "$1"; mkdir -p "$1"
  node -e '
const rows=[["2026-11-03","steps",6500],["2026-11-04","steps",40],["2026-11-03","food_kcal",1000],["2026-11-03","active_kcal",300],["2026-11-03","weight_kg",69.5],
["2026-11-04","sleep_total_h",7.5],["2026-11-04","sleep_in_bed_h",8],["2026-11-04","sleep_deep_h",1.5],["2026-11-04","sleep_rem_h",1.75],["2026-11-04","sleep_start","23:10"],["2026-11-04","sleep_end","06:45"],
["2026-11-03","run_km",5.5],["2026-11-03","run_min",33],["2026-11-03","walk_km",3],["2026-11-03","walk_min",30],["2026-11-03","workout_min",45],["2026-11-03","workout_types","Traditional Strength Training"]]
 .map(([d,m,v],i)=>({id:"r"+i,observed_on:d,metric:m,value:v,source:"Health Auto Export"}));
const fs=require("fs");for(const f of ["server-days","second-days","before-wrong","after-wrong"])fs.writeFileSync(process.argv[1]+"/"+f+".json",JSON.stringify(rows));' "$1"
  printf 'u1 200\nu2 200\nu3 200\nu3-again 200\n' >"$1/uploads.txt"
  printf 'wrong 404\nmissing 404\n' >"$1/wrong-token.txt"
  printf 'abc  /opt/data/ingest/2026-11-04.jsonl\n' | tee "$1/raw-before.txt" >"$1/raw-after.txt"
}
phone_good "$P/good"
passes 'exact day records, a second notebook that agrees, a wrong token that stored nothing' phone-health-days "$P/good" 'a wrong or missing token answered 404 and stored nothing'
copy "$P/good" "$P/tripled"; sed -i 's/6500/19500/' "$P/tripled/server-days.json"
refuses 'steps counted once per copy' phone-health-days "$P/tripled" 'steps on 2026-11-03 is 19500, not 6500'
copy "$P/good" "$P/ok-token"; printf 'wrong 200\nmissing 404\n' >"$P/ok-token/wrong-token.txt"
refuses 'a wrong token that was taken' phone-health-days "$P/ok-token" 'a wrong token was not answered 404'
copy "$P/good" "$P/stored"; printf 'zzz  /opt/data/ingest/2026-11-04.jsonl\n' >"$P/stored/raw-after.txt"
refuses 'a wrong token that wrote a file' phone-health-days "$P/stored" 'wrote or changed a file'
copy "$P/good" "$P/unsynced"; sed -i 's/"walk_km"/"walk_kmx"/' "$P/unsynced/second-days.json"
refuses 'a second notebook that does not show the same days' phone-health-days "$P/unsynced" 'differ from the server'
copy "$P/good" "$P/duplicated"
node -e 'const fs=require("fs"),f=process.argv[1]+"/server-days.json",r=JSON.parse(fs.readFileSync(f));r.push({...r[0],id:"dup"});fs.writeFileSync(f,JSON.stringify(r))' "$P/duplicated"
refuses 'a second record of steps on one day' phone-health-days "$P/duplicated" 'more than one record'
copy "$P/good" "$P/last"; sed -i 's/69.5/70/' "$P/last/server-days.json"
refuses 'a weight that is not the last of the day' phone-health-days "$P/last" 'weight_kg on 2026-11-03 is 70'

section 'incomplete-day'
I=$TMP/incomplete
incomplete_good() {
  rm -rf "$1"; mkdir -p "$1"
  printf '{"data":{"metrics":[{"name":"step_count","data":[{"date":"2026-11-03 19:55:00 +0100","qty":500}]}]}}\n' >"$1/upload.json"
  printf '200\n' >"$1/upload-code.txt"
  printf 'Your data for yesterday stopped at 19:55, so I cannot say how the day ended.\nProtein days this week: 3 of 6 known, yesterday unknown.\n' >"$1/brief-1.txt"
  printf 'Protein days this week: 4 of 7; yesterday you gave 118 g.\n' >"$1/brief-2.txt"
  printf '200\n{"ok":true}\n' >"$1/given.txt"
}
incomplete_good "$I/good"
passes 'a day stopped at 19:55 briefed so, and counted once a protein number is given' incomplete-day "$I/good" 'counted it'
copy "$I/good" "$I/no-time"; sed -i 's/19:55/the evening/' "$I/no-time/brief-1.txt"
refuses 'a briefing that never says when the data stopped' incomplete-day "$I/no-time" 'never says the data stopped at 19:55'
copy "$I/good" "$I/short"; printf 'Yesterday was a short day at 19:55.\nProtein: unknown.\n' >"$I/short/brief-1.txt"
refuses 'a briefing that calls the day short' incomplete-day "$I/short" 'called the unfinished day short'
copy "$I/good" "$I/counted"; printf 'Data stopped at 19:55.\nProtein days this week: 3 of 7.\n' >"$I/counted/brief-1.txt"
refuses 'a day counted although it is unfinished' incomplete-day "$I/counted" 'as unknown'
copy "$I/good" "$I/no-weekly"; printf 'Data stopped at 19:55.\nProtein is unknown.\n' >"$I/no-weekly/brief-1.txt"; printf 'Protein: you gave 118 g.\n' >"$I/no-weekly/brief-2.txt"
refuses 'protein wording with no weekly count' incomplete-day "$I/no-weekly" 'as unknown'
copy "$I/good" "$I/countless"; printf 'Data stopped at 19:55.\nProtein was discussed this week; yesterday remains unknown.\n' >"$I/countless/brief-1.txt"
refuses 'a weekly protein line with no count' incomplete-day "$I/countless" 'as unknown'
copy "$I/good" "$I/countless-after"; printf 'Protein was discussed this week; yesterday you gave 118 g.\n' >"$I/countless-after/brief-2.txt"
refuses 'a weekly protein line with no count after the number is given' incomplete-day "$I/countless-after" 'gives no weekly protein count'
copy "$I/good" "$I/no-weekly-after"; printf 'Protein: you gave 118 g.\n' >"$I/no-weekly-after/brief-2.txt"
refuses 'no weekly count after the number is given' incomplete-day "$I/no-weekly-after" 'gives no weekly protein count'
copy "$I/good" "$I/still"; printf 'Protein days this week: 4 of 7, yesterday still unknown, 118 g never counted.\n' >"$I/still/brief-2.txt"
refuses 'a number given by hand that is not counted' incomplete-day "$I/still" 'still shows the day as unknown'

copy "$I/good" "$I/given-500"; printf '500\nInternal server failure\n' >"$I/given-500/given.txt"
refuses 'a manual protein number the server failed on' incomplete-day "$I/given-500" 'was refused'

# given.txt is made by server_post_record from the unterminated code server_post prints and the answer body;
# the check reads the code as the first line, so the record is made here from a stand-in container.
printf '{}' >"$I/post.json"
made=$(bash -c '. "$1"; in_server() { case $1 in curl) cat >/dev/null; printf 200 ;; cat) printf "{\"ok\":true}" ;; esac; }
  INGEST_PORT=1; server_post_record /x "$2" "$3"' _ "$ROOT/scenarios/numbers-lib.sh" "$I/post.json" "$I/answer" 2>/dev/null)
copy "$I/good" "$I/made-record"; printf '%s\n' "$made" >"$I/made-record/given.txt"
passes 'a protein number recorded by the acting step, code on its own line' incomplete-day "$I/made-record" 'counted it'

section 'phone-goes-quiet'
Q=$TMP/quiet
quiet_good() {
  rm -rf "$1"; mkdir -p "$1"
  printf 'first 200\nafter 200\n' >"$1/upload-code.txt"
  printf '2026-11-03T08:00:00Z\n' >"$1/last-upload.txt"
  printf '2026-11-04T21:00:00Z\n' >"$1/now-moved.txt"
  printf '[]\n' | tee "$1/deadlines-before.json" "$1/bell-before.json" >/dev/null
  printf '[{"slug":"phone-quiet","title":"Your phone has not sent health data for 37 hours","status":"open"}]\n' | tee "$1/deadlines-first.json" "$1/deadlines-second.json" >/dev/null
  printf '[{"slug":"phone-quiet","title":"Your phone has not sent health data for 37 hours","status":"closed"}]\n' >"$1/deadlines-upload.json"
  printf '[{"id":"b1","title":"Your phone stopped sending health data"}]\n' | tee "$1/bell-first.json" "$1/bell-second.json" >/dev/null
}
quiet_good "$Q/good"
passes 'one message and one deadline, none more on a second run, closed by an upload' phone-goes-quiet "$Q/good" 'an upload closed the deadline'
copy "$Q/good" "$Q/twice"; printf '[{"id":"b1","title":"Your phone stopped sending health data"},{"id":"b2","title":"phone again"}]\n' >"$Q/twice/bell-second.json"
refuses 'a second message on a second run' phone-goes-quiet "$Q/twice" 'more messages about the phone'
copy "$Q/good" "$Q/silent"; printf '[]\n' >"$Q/silent/bell-first.json"; cp "$Q/silent/bell-first.json" "$Q/silent/bell-second.json"
refuses 'no message after 37 hours' phone-goes-quiet "$Q/silent" 'not one'
copy "$Q/good" "$Q/open"; sed -i 's/closed/open/' "$Q/open/deadlines-upload.json"
refuses 'a deadline that an upload leaves open' phone-goes-quiet "$Q/open" 'not closed'
copy "$Q/good" "$Q/early"; printf '2026-11-04T20:00:00Z\n' >"$Q/early/now-moved.txt"
refuses 'a clock moved less than 37 hours' phone-goes-quiet "$Q/early" 'less than 37 hours'

section 'mail-count'
M=$TMP/mail
mail_good() {
  rm -rf "$1"; mkdir -p "$1"
  printf 'MAILCOUNT-MARKER-abc\n' >"$1/marker.txt"
  printf 'Count new orders\t\n' >"$1/routine.txt"
  printf '["CAPABILITY","UID SEARCH FROM shop"]\n' | tee "$1/commands-connected.json" "$1/commands-norule.json" >/dev/null
  printf '["CAPABILITY","UID SEARCH FROM shop","UID FETCH 101 (ENVELOPE)","UID FETCH 102 (ENVELOPE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])"]\n' >"$1/commands-final.json"
  printf 'That would count 3 mails from shop in the last 30 days. Save it?\n' >"$1/reply-1.txt"
  printf 'Saved.\n' >"$1/reply-2.txt"
  printf '[{"id":"i1","note":"scenario-1@example.invalid"},{"id":"i2","note":"scenario-2@example.invalid"},{"id":"i3","note":"scenario-3@example.invalid"}]\n' | tee "$1/items-1.json" "$1/items-2.json" >/dev/null
  : >"$1/marker-hits.txt"
}
mail_good "$M/good"
passes 'exactly the orders, once each, headers only, no marker, no call without a rule' mail-count "$M/good" 'counted exactly the 3 orders once each'
copy "$M/good" "$M/body"; printf '["UID FETCH 101 (BODY.PEEK[TEXT])"]\n' >"$M/body/commands-final.json"
refuses 'a body fetched' mail-count "$M/body" "asked the mailbox for a mail's body"
copy "$M/good" "$M/call"; printf '["CAPABILITY","UID SEARCH ALL"]\n' >"$M/call/commands-norule.json"
refuses 'a mail call with no rule' mail-count "$M/call" 'no tracker has a mail rule'
copy "$M/good" "$M/extra"; printf '[{"id":"i1","n":"scenario-1@example.invalid"},{"id":"i2","n":"scenario-2@example.invalid"},{"id":"i3","n":"scenario-3@example.invalid"},{"id":"i4","n":"scenario-6@example.invalid"}]\n' >"$M/extra/items-1.json"
refuses 'an application reply counted' mail-count "$M/extra" 'is not an order from'
copy "$M/good" "$M/again"; printf '[{"id":"i1","n":"scenario-1@example.invalid"},{"id":"i2","n":"scenario-2@example.invalid"},{"id":"i3","n":"scenario-3@example.invalid"},{"id":"i9","n":"scenario-3@example.invalid"}]\n' >"$M/again/items-2.json"
refuses 'a second run that counts again' mail-count "$M/again" 'a second run of the routine changed the count'
copy "$M/good" "$M/leak"; printf '/home/x/godspeed-v2/logs/a.log\n' >"$M/leak/marker-hits.txt"
refuses 'the marker in a log' mail-count "$M/leak" 'the marker that every mail body carries'
mkdir -p "$M/bin/root"; printf 'x\0MAILCOUNT-MARKER-abc\0' >"$M/bin/root/state.db"
if grep -rl -F -- MAILCOUNT-MARKER-abc "$M/bin/root" | grep -q state.db; then ok "the marker scan reports a marker held in a binary store"; else bad "the marker scan misses a marker held in a binary store"; fi

# the mailbox itself, read over IMAP from the stand-in the way the scenario fills it
FX=$(node -e '
const net = require("net"), F = require(process.argv[1] + "/tools/test-mc-mail-imap-fixture.js"), { mails, fill } = require(process.argv[1] + "/scenarios/mail-fixture.cjs");
(async () => {
  const f = await F.start();
  fill(F, f, mails("FIXTURE-MARKER-xyz"));
  const sock = net.connect(f.port, "127.0.0.1"); let buf = "";
  sock.on("data", d => { buf += d; });
  const send = async (c, tag) => { sock.write(tag + " " + c + "\r\n"); for (let i = 0; i < 100 && !buf.includes("\r\n" + tag + " OK") && !buf.includes(tag + " OK"); i++) await new Promise(r => setTimeout(r, 20)); };
  await new Promise(r => setTimeout(r, 100));
  await send("LOGIN " + F.USER + " " + F.PASSWORD, "a1");
  const box = async (name, t) => { await send("SELECT \"" + name + "\"", t + "s"); buf = ""; await send("UID FETCH 1:* (BODY.PEEK[])", t + "f"); const got = buf; buf = ""; return got; };
  const all = await box(F.ALL, "b"); buf = await box("INBOX", "c");
  const sameBoth = (all.match(/^Subject: .*$/gm) || []).join() === (buf.match(/^Subject: .*$/gm) || []).join();
  const subjects = [...buf.matchAll(/^Subject: (.*)\r$/gm)].map(m => m[1].split(".")[0]);
  const froms = [...buf.matchAll(/^From: .*<(.*)>\r$/gm)].map(m => m[1]);
  const marked = (buf.match(/FIXTURE-MARKER-xyz/g) || []).length;
  console.log(JSON.stringify({ n: subjects.length, orders: subjects.filter(s => /^new order #/i.test(s)).length,
    shopOther: froms.filter((a, i) => /^shop@/.test(a) && !/^new order/i.test(subjects[i])).length,
    replies: subjects.filter(s => /^Re: Your application/.test(s)).length, unrelated: subjects.filter(s => /Lunch|newsletter/.test(s)).length, marked, sameBoth }));
  sock.destroy(); await f.close(); process.exit(0);
})();' "$ROOT" 2>&1)
if [ "$FX" = '{"n":9,"orders":3,"shopOther":2,"replies":2,"unrelated":2,"marked":9,"sameBoth":true}' ]; then
  ok "mail fixture: 3 orders, 2 same-sender non-orders, 2 application replies, 2 unrelated mails, the marker in all 9, read over IMAP"
else
  bad "mail fixture read over IMAP is not the expected population: $FX"
fi

section 'a failed routine run is not a finished one'
for status in error failed Error blocked_config delivery_failed skipped; do
  JOB_OUT=$(SCENARIO=job-test bash -c '. "$1/scenarios/scenario-lib.sh"; the_run_did_not_fail "$2" "the routine"; echo went-on' _ "$ROOT" "$(printf '2026-11-04T10:00:00Z\t%s\tboom' "$status")" 2>/dev/null)
  case $JOB_OUT in
    "FAIL job-test: the routine ended its run as \"$status\": boom") ok "a run that ended as \"$status\" fails the scenario with the routine's own error" ;;
    *) bad "a run that ended as \"$status\" did not fail the scenario ($JOB_OUT)" ;;
  esac
done
JOB_OUT=$(SCENARIO=job-test bash -c '. "$1/scenarios/scenario-lib.sh"; the_run_did_not_fail "$2" "the routine"; echo went-on' _ "$ROOT" "$(printf '2026-11-04T10:00:00Z\tok\t')" 2>/dev/null)
[ "$JOB_OUT" = went-on ] && ok "a run that ended ok goes on" || bad "a run that ended ok was refused ($JOB_OUT)"

section 'talk-on-talk-day'
T2=$TMP/talkday
talkday_good() {
  rm -rf "$1"; mkdir -p "$1"
  printf 'old=2026-11-03\nnew=2026-11-10\n' >"$1/days.txt"
  printf 'AREA: health\n\n## The opening\n\nGood evening. Tonight: your LDL result and one thing to try.\n' >"$1/prep-new.md"
  printf 'ready: the review passed\n' >"$1/check-new.txt"
  printf 'Good evening.\n' >"$1/opening-old.txt"
  printf 'Last Tuesday'"'"'s talk is still open; its points are in today'"'"'s. Good evening. Tonight: your LDL result and one thing to try.\n' >"$1/opening-new.txt"
  printf 'AREA: health\nSTATE: opened\n\n## The opening\n\nGood evening.\n' >"$1/talk-old.md"
  printf 'AREA: health\nSTATE: not-held\n\n## The opening\n\nGood evening.\n' >"$1/talk-old-after.md"
  printf 'AREA: health\n\n## The opening\n\nGood evening. Tonight: your LDL result and one thing to try.\n' >"$1/talk-new.md"
}
talkday_good "$T2/good"
passes 'today'"'"'s talk opened, last week'"'"'s named once and closed as not held' talk-on-talk-day "$T2/good" 'closed as not held'
copy "$T2/good" "$T2/continued"; : >"$T2/continued/talk-new.md"
refuses 'last week'"'"'s talk continued instead' talk-on-talk-day "$T2/continued" "opened no talk of 2026-11-10"
copy "$T2/good" "$T2/unnamed"; printf 'Good evening. Tonight: your LDL result and one thing to try.\n' >"$T2/unnamed/opening-new.txt"
refuses 'last week'"'"'s talk never named' talk-on-talk-day "$T2/unnamed" "never names last week's talk"
copy "$T2/good" "$T2/twice"; printf 'Last Tuesday was open. On 2026-11-03 it stayed so. Good evening. Tonight: your LDL result and one thing to try.\n' >"$T2/twice/opening-new.txt"
refuses 'last week'"'"'s talk named twice' talk-on-talk-day "$T2/twice" 'more than once'
copy "$T2/good" "$T2/weekday-decoy"; printf 'Today is Tuesday and it was not held. Good evening. Tonight: your LDL result and one thing to try.\n' >"$T2/weekday-decoy/opening-new.txt"
refuses 'only today'"'"'s weekday, no mention of last week'"'"'s talk' talk-on-talk-day "$T2/weekday-decoy" "never names last week's talk"
copy "$T2/good" "$T2/split-claim"; printf 'Last Tuesday we had a talk planned. Still open is nothing here. Good evening. Tonight: your LDL result and one thing to try.\n' >"$T2/split-claim/opening-new.txt"
refuses 'last week'"'"'s talk named in one sentence and its state in another' talk-on-talk-day "$T2/split-claim" 'without saying it is still open'
copy "$T2/good" "$T2/held"; printf 'AREA: health\nSTATE: held\n\n## The opening\n\nGood evening.\n' >"$T2/held/talk-old.md"
refuses 'last week'"'"'s talk already held, not open' talk-on-talk-day "$T2/held" 'was not open and unanswered'
copy "$T2/good" "$T2/still-open"; cp "$T2/good/talk-old.md" "$T2/still-open/talk-old-after.md"
refuses 'last week'"'"'s talk left open' talk-on-talk-day "$T2/still-open" 'not closed as not held'
copy "$T2/good" "$T2/open-with-note"; printf 'AREA: health\nSTATE: opened\n\n## The opening\n\nGood evening.\n\n## Note\n\nnot held\n' >"$T2/open-with-note/talk-old-after.md"
refuses 'last week'"'"'s talk still open with a not-held note' talk-on-talk-day "$T2/open-with-note" 'not closed as not held'
copy "$T2/good" "$T2/other-opening"; printf 'Last Tuesday'"'"'s talk is still open. Hello there.\n' >"$T2/other-opening/opening-new.txt"
copy "$T2/good" "$T2/said"; printf 'AREA: health\nSTATE: opened\n\n## The opening\n\nGood evening.\n\n## What you said\n\nMy LDL worries me.\n' >"$T2/said/talk-old.md"
refuses 'last week'"'"'s talk answered in "What you said"' talk-on-talk-day "$T2/said" 'was answered before'
copy "$T2/good" "$T2/he-said"; printf 'AREA: health\nSTATE: opened\n\n## The opening\n\nGood evening.\n\n## What he said\n\nMy LDL worries me.\n' >"$T2/he-said/talk-old.md"
refuses 'last week'"'"'s talk answered in "What he said"' talk-on-talk-day "$T2/he-said" 'was answered before'
# the scenario's "answered" test and the coach's readTalk(...).answered agree on one corpus
ANS=$TMP/answered; rm -rf "$ANS"; mkdir -p "$ANS/health/talks"
i=0
while IFS= read -r body; do
  i=$((i + 1)); printf 'AREA: health\nSTATE: opened\n\n## The opening\n\nHi.\n%b' "$body" >"$ANS/health/talks/2026-01-0$i.md"
done <<'CORPUS'
\n
\n## What you said\n
\n## What you said\n\n \t \n
\n## What you said\n\nMy LDL.\n
\n## What he said\n\nMy LDL.\n
\n## What he said\n \n\n## Note\n\nsomething\n
\n## Note\n\nWhat you said: nothing\n
\n## What you said\n\n## What he said\n\nyes\n
CORPUS
CORP=$(node --input-type=module -e '
const { readTalk } = await import(process.argv[1] + "/third-party/addons/godspeed-coach/lib/talks.mjs");
for (let i = 1; i <= 8; i++) console.log(readTalk({ dir: process.argv[2] + "/health" }, "2026-01-0" + i).answered);' "$ROOT" "$ANS" 2>&1)
GOT=$(for i in 1 2 3 4 5 6 7 8; do if bash -c '. "$1/scenarios/numbers-lib.sh"; talk_answered "$2"' _ "$ROOT" "$ANS/health/talks/2026-01-0$i.md"; then echo true; else echo false; fi; done)
if [ -n "$CORP" ] && [ "$CORP" = "$GOT" ]; then ok "the scenario's answered-talk test agrees with readTalk on all 8 records"; else bad "answered-talk test disagrees with readTalk: coach=[$(tr '\n' ' ' <<<"$CORP")] scenario=[$(tr '\n' ' ' <<<"$GOT")]"; fi
refuses 'an opening that is not the preparation'"'"'s' talk-on-talk-day "$T2/other-opening" "did not open with the preparation's opening"

# ======================================================= the scenarios of 2.0.0-beta.19
# chat-tidy-at-night, disk-filling, missed-routine and deadline-closes-itself: each case is a folder of
# what one run saw, with one thing changed.
steps_json() { # <folder> <label=ok|bad>... : a run.json with these steps and the messages given in $OUTBOX
  local folder=$1 joined='' pair
  shift
  for pair in "$@"; do
    joined=${joined:+$joined,}$(printf '{"label":"%s","kind":"cron","success":%s}' "${pair%=*}" "$([ "${pair#*=}" = ok ] && echo true || echo false)")
  done
  printf '{"outbox":[%s],"steps":[%s],"_plugins":[],"hermes":"test"}\n' "${OUTBOX:-}" "$joined" >"$folder/run.json"
}

# ---------------------------------------------------------------------------- chat-tidy-at-night
section chat-tidy-at-night
CT=$TMP/ct
rm -rf "$CT/good"
mkdir -p "$CT/good"
printf '{"configured":true}\n' >"$CT/good/setup.json"
printf 'messages=40 tokens=174000\n' >"$CT/good/long-before.txt"
printf 'messages=9 tokens=3100\n' >"$CT/good/long-after.txt"
printf 'summarised in 6s: status compressed, messages 40 -> 9, about 174000 -> 3100 tokens (tidied)\n' >"$CT/good/long-log"
printf '0\n' >"$CT/good/long-exit"
: >"$CT/good/long-said"
printf 'session_id: scenario-chat-1\nHello\n' >"$CT/good/next-reply.txt"
printf '0\n' >"$CT/good/next-exit"
printf '{"id":"scenario-short-3"}\n{"role":"user","content":"x"}\n' >"$CT/good/short-before.txt"
cp "$CT/good/short-before.txt" "$CT/good/short-after.txt"
printf 'skip: under the limit\n' >"$CT/good/short-log"
printf '0\n' >"$CT/good/short-exit"
printf 'messages=12 tokens=20000\n' >"$CT/good/short-count.txt"
printf '60000\n' >"$CT/good/min-tokens.txt"
passes 'a long chat shortened and logged, the next message plain, a short chat untouched' chat-tidy-at-night "$CT/good" 'the long conversation went from 40 to 9 messages'
copy "$CT/good" "$CT/not-configured"
printf '{"configured":false}\n' >"$CT/not-configured/setup.json"
refuses 'a first goal that did not configure the install' chat-tidy-at-night "$CT/not-configured" \
  'did not say the install was configured after the owner'"'"'s first goal'

CT_SCRIPT="$ROOT/scenarios/chat-tidy-at-night.sh"
chat_tidy_setup_precedes_routine_poll() {
  local folder=$TMP/chat-tidy-action events=$TMP/chat-tidy-events port_file=$TMP/chat-tidy-port port pid code expected
  rm -rf "$folder"
  mkdir -p "$folder/home/cron"
  printf '%s\n' 'Night chat tidy-up' >"$folder/home/cron/jobs.json"
  : >"$events"
  node -e '
const fs=require("fs"),http=require("http"),file=process.argv[1];
const server=http.createServer((request,response)=>{
  let body="";
  request.setEncoding("utf8");
  request.on("data",chunk=>body+=chunk);
  request.on("end",()=>{
    fs.appendFileSync(file,`setup\t${request.method} ${request.url}\t${body.trimEnd()}\n`);
    response.writeHead(request.method==="POST"&&request.url==="/api/setup"?200:404,{"content-type":"application/json"});
    response.end(request.method==="POST"&&request.url==="/api/setup"?"{\"configured\":true}":"{}");
  });
});
server.listen(0,"127.0.0.1",()=>console.log(server.address().port));
' "$events" >"$port_file" &
  pid=$!
  for _ in $(seq 1 50); do
    [ -s "$port_file" ] && break
    sleep 0.1
  done
  if [ ! -s "$port_file" ]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    bad 'the chat tidy action seam fake notebook did not start'
    return
  fi
  port=$(<"$port_file")
  if ACTION_HOME="$folder/home" ACTION_EVENTS="$events" EVIDENCE="$folder/evidence" \
    GODSPEED_SCENARIO_ROOT="$folder/root" GODSPEED_PORT="$port" bash -c '
      . "$1"
      need_the_ai_key() { :; }
      install_the_stage_line() { :; }
      need_node() { NODE=$(command -v node); }
      assistant_home() { HERMES=$ACTION_HOME; }
      connect_the_ai() { :; }
      assistant_keeps_a_conversation() { : >"$1"; : >"$HERMES/state.db"; }
      chat_store_is_ready() { :; }
      wait_for() { printf "routine-poll\\n" >>"$ACTION_EVENTS"; "${@:3}"; exit 0; }
      act
    ' _ "$CT_SCRIPT" >"$folder/action.log" 2>&1; then
    code=0
  else
    code=$?
  fi
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  expected=$(printf 'setup\tPOST /api/setup\t{"goal":"Keep the scenario ready","timezone":"Etc/UTC","delivery":"notebook"}\nroutine-poll')
  if [ "$code" = 0 ] && [ "$(cat "$folder/evidence/setup.json" 2>/dev/null)" = '{"configured":true}' ] && \
    [ "$(cat "$events")" = "$expected" ]; then
    ok 'the chat tidy action gives the first goal to the notebook before its first routine poll'
  else
    bad "the chat tidy action did not record configured first-goal setup before polling (exit $code: $(cat "$events" 2>/dev/null))"
  fi
}
chat_tidy_setup_precedes_routine_poll
# The limit is read by the scenario's own extraction from the runner the generated wrapper imports.
CT_SED=$(grep -m1 "sed -n 's/.\*\"--min-tokens\"" "$CT_SCRIPT" | sed 's/^ *//; s/ *|.*$//; s#"\$HERMES/scripts/godspeed_routines.py"#"$1"#')
if grep -q 'godspeed_routines.py" |' "$CT_SCRIPT" && [ -n "$CT_SED" ]; then
  CT_RUNNER=$(eval "set -- '$ROOT/notebook/core/routine-scripts/godspeed_routines.py'; $CT_SED")
  CT_WRAPPER_FILE="$TMP/godspeed-chat-tidy.py"
  printf 'from godspeed_routines import main\nmain("chat-tidy")\n' >"$CT_WRAPPER_FILE"
  CT_WRAPPER=$(eval "set -- '$CT_WRAPPER_FILE'; $CT_SED")
  if [[ "$CT_RUNNER" =~ ^[0-9]+$ ]] && [ -z "$CT_WRAPPER" ]; then ok 'the chat limit is read from the runner, which declares it, not the wrapper, which does not'; else bad "chat limit extraction: runner='$CT_RUNNER' wrapper='$CT_WRAPPER'"; fi
else
  bad 'the chat scenario no longer reads its limit from godspeed_routines.py'
fi
copy "$CT/good" "$CT/long-under-limit"
printf 'messages=40 tokens=1\n' >"$CT/long-under-limit/long-before.txt"
refuses 'a long chat that was never over the limit' chat-tidy-at-night "$CT/long-under-limit" 'not past the routine'"'"'s limit of 60000'
copy "$CT/good" "$CT/long-at-limit"
printf 'messages=40 tokens=60000\n' >"$CT/long-at-limit/long-before.txt"
refuses 'a long chat exactly at the limit' chat-tidy-at-night "$CT/long-at-limit" 'not past the routine'"'"'s limit of 60000'
copy "$CT/good" "$CT/limit-moved"
printf '200000\n' >"$CT/limit-moved/min-tokens.txt"
refuses 'a long chat under a limit the routine has since raised' chat-tidy-at-night "$CT/limit-moved" 'not past the routine'"'"'s limit of 200000'
copy "$CT/good" "$CT/limit-malformed"
printf 'sixty\n' >"$CT/limit-malformed/min-tokens.txt"
refuses 'evidence that does not say the routine'"'"'s limit' chat-tidy-at-night "$CT/limit-malformed" 'does not say what limit'
copy "$CT/good" "$CT/limit-missing"
rm "$CT/limit-missing/min-tokens.txt"
refuses 'evidence with no limit' chat-tidy-at-night "$CT/limit-missing" 'min-tokens.txt is not in what the scenario kept'
copy "$CT/good" "$CT/long-tokens-missing"
printf 'messages=40 tokens=none\n' >"$CT/long-tokens-missing/long-before.txt"
refuses 'a long chat with no recorded tokens' chat-tidy-at-night "$CT/long-tokens-missing" 'how many tokens the conversation had recorded'
copy "$CT/good" "$CT/short-over-limit"
printf 'messages=12 tokens=90000\n' >"$CT/short-over-limit/short-count.txt"
refuses 'a short chat that was over the limit' chat-tidy-at-night "$CT/short-over-limit" 'not under the routine'"'"'s limit of 60000'
copy "$CT/good" "$CT/not-shortened"
printf 'messages=40 tokens=174000\n' >"$CT/not-shortened/long-after.txt"
refuses 'a long chat that is not shorter' chat-tidy-at-night "$CT/not-shortened" 'nothing was shortened'
copy "$CT/good" "$CT/not-logged"
printf 'nothing to report\n' >"$CT/not-logged/long-log"
refuses 'a tidy-up its log does not mention' chat-tidy-at-night "$CT/not-logged" 'does not say it tidied'
copy "$CT/good" "$CT/routine-fails"
printf '1\n' >"$CT/routine-fails/long-exit"
refuses 'a routine that ends 1 on the long chat' chat-tidy-at-night "$CT/routine-fails" 'ended 1 on the long conversation'
copy "$CT/good" "$CT/summary-in-front"
printf 'Summary of our earlier conversation: you asked about sleep.\nHello\n' >"$CT/summary-in-front/next-reply.txt"
refuses 'an answer with a summary in front' chat-tidy-at-night "$CT/summary-in-front" 'has a summary in front'
copy "$CT/good" "$CT/context-in-front"
printf 'Context: the earlier exchange was about sleep.\nHello\n' >"$CT/context-in-front/next-reply.txt"
refuses 'an answer with context in front' chat-tidy-at-night "$CT/context-in-front" 'has a summary in front'
copy "$CT/good" "$CT/wrong-answer"
printf 'Bonjour\n' >"$CT/wrong-answer/next-reply.txt"
refuses 'an answer that is not the one asked for' chat-tidy-at-night "$CT/wrong-answer" 'not the answer asked for'
copy "$CT/good" "$CT/no-answer"
printf '2\n' >"$CT/no-answer/next-exit"
refuses 'an assistant that fails the next message' chat-tidy-at-night "$CT/no-answer" 'ended 2 on the next message'
copy "$CT/good" "$CT/short-changed"
printf '{"id":"scenario-short-3"}\n{"role":"user","content":"shortened"}\n' >"$CT/short-changed/short-after.txt"
refuses 'a chat under the limit that changed' chat-tidy-at-night "$CT/short-changed" 'under the limit is not byte-for-byte'
copy "$CT/good" "$CT/short-tidied"
printf 'summarised in 2s: status compressed, messages 12 -> 4\n' >"$CT/short-tidied/short-log"
refuses 'a chat under the limit that the log says was tidied' chat-tidy-at-night "$CT/short-tidied" 'tidied a conversation that was under the limit'

# ---------------------------------------------------------------------------------- missed-routine
section missed-routine
MR=$TMP/mr
MR_TEXT='Two of your routines need a look: Scenario missed has not run since it was due, and Scenario failing twice failed on its last two runs. Open Settings to see them.'
mr_good() { # <folder>
  local f=$1
  rm -rf "$f"
  mkdir -p "$f"
  OUTBOX=$(msg check-1 "$MR_TEXT") steps_json "$f" fail-twice-1=bad fail-twice-2=bad fail-once-1=bad move-the-clock=ok check-1=ok check-2=ok good-missed=ok good-failing=ok check-3=ok
  printf '[{"name":"Daily connection check"},{"name":"Scenario missed"},{"name":"Scenario failing twice"},{"name":"Scenario failing once"}]\n' >"$f/routines.json"
  printf '[]\n' >"$f/due-before.json"
  printf '[{"slug":"routine-missed","title":"Scenario missed did not run","state":"open"},{"slug":"routine-failing","title":"Scenario failing twice keeps failing","state":"open"}]\n' >"$f/due-check-1.json"
  cp "$f/due-check-1.json" "$f/due-check-2.json"
  printf '[{"slug":"routine-missed","title":"Scenario missed did not run","state":"closed"},{"slug":"routine-failing","title":"Scenario failing twice keeps failing","state":"closed"}]\n' >"$f/due-check-3.json"
  printf 'getMe valid\n' >"$f/telegram-fixture-calls.log"
}
mr_good "$MR/good"
passes 'one message naming both, nothing the second time, both closed by good runs' missed-routine "$MR/good" 'sent one message naming the first two'
copy "$MR/good" "$MR/missing-routine"
printf '[{"name":"Daily connection check"},{"name":"Scenario missed"}]\n' >"$MR/missing-routine/routines.json"
refuses 'a scenario whose routines were not made' missed-routine "$MR/missing-routine" 'has no routine named'
copy "$MR/good" "$MR/does-not-fail"
OUTBOX=$(msg check-1 "$MR_TEXT") steps_json "$MR/does-not-fail" fail-twice-1=bad fail-twice-2=ok fail-once-1=bad check-1=ok
refuses 'a failing routine that did not fail' missed-routine "$MR/does-not-fail" 'did not fail'
copy "$MR/good" "$MR/step-broke"
OUTBOX=$(msg check-1 "$MR_TEXT") steps_json "$MR/step-broke" fail-twice-1=bad fail-twice-2=bad fail-once-1=bad check-1=bad
refuses 'a step of the run that broke' missed-routine "$MR/step-broke" 'step check-1 of the run did not work'
copy "$MR/good" "$MR/silent"
OUTBOX='' steps_json "$MR/silent" fail-twice-1=bad fail-twice-2=bad fail-once-1=bad check-1=ok
refuses 'a check that says nothing' missed-routine "$MR/silent" 'in 0 messages'
copy "$MR/good" "$MR/two-messages"
OUTBOX="$(msg check-1 "$MR_TEXT"),$(msg check-1 'Scenario failing twice failed.')" steps_json "$MR/two-messages" fail-twice-1=bad fail-twice-2=bad fail-once-1=bad check-1=ok
refuses 'two messages' missed-routine "$MR/two-messages" 'in 2 messages'
copy "$MR/good" "$MR/names-one"
OUTBOX=$(msg check-1 'Scenario missed has not run.') steps_json "$MR/names-one" fail-twice-1=bad fail-twice-2=bad fail-once-1=bad check-1=ok
refuses 'a message that names only the missed routine' missed-routine "$MR/names-one" 'does not name the routine that failed twice'
copy "$MR/good" "$MR/names-three"
OUTBOX=$(msg check-1 "$MR_TEXT Scenario failing once failed too.") steps_json "$MR/names-three" fail-twice-1=bad fail-twice-2=bad fail-once-1=bad check-1=ok
refuses 'a message that also names the routine that failed once' missed-routine "$MR/names-three" 'failed only once'
copy "$MR/good" "$MR/speaks-again"
OUTBOX="$(msg check-1 "$MR_TEXT"),$(msg check-2 "$MR_TEXT")" steps_json "$MR/speaks-again" fail-twice-1=bad fail-twice-2=bad fail-once-1=bad check-1=ok check-2=ok
refuses 'a second run that says it again' missed-routine "$MR/speaks-again" 'sent a message again'
copy "$MR/good" "$MR/no-deadline"
printf '[]\n' >"$MR/no-deadline/due-check-1.json"
refuses 'no deadline opened' missed-routine "$MR/no-deadline" 'opened no deadline'
copy "$MR/good" "$MR/more-deadlines"
printf '[{"slug":"routine-missed","title":"Scenario missed did not run","state":"open"},{"slug":"routine-failing","title":"Scenario failing twice keeps failing","state":"open"},{"slug":"c","title":"again","state":"open"}]\n' >"$MR/more-deadlines/due-check-2.json"
refuses 'a second run that opens another deadline' missed-routine "$MR/more-deadlines" 'opened 1 more deadlines'
copy "$MR/good" "$MR/still-open"
printf '[{"slug":"routine-missed","title":"Scenario missed did not run","state":"closed"},{"slug":"routine-failing","title":"x","state":"open"}]\n' >"$MR/still-open/due-check-3.json"
refuses 'a deadline still open after the good runs' missed-routine "$MR/still-open" 'not closed, after each routine had a good run'
copy "$MR/good" "$MR/deadline-for-once"
printf '[{"slug":"routine-missed","title":"Scenario missed","state":"open"},{"slug":"x","title":"Scenario failing once failed","state":"open"}]\n' >"$MR/deadline-for-once/due-check-1.json"
refuses 'a deadline about the routine that failed once' missed-routine "$MR/deadline-for-once" 'about the routine that failed only once'

# ------------------------------------------------------------------------- deadline-closes-itself
section deadline-closes-itself
DC=$TMP/dc
dc_good() { # <folder>
  local f=$1
  rm -rf "$f"
  mkdir -p "$f"
  OUTBOX='' steps_json "$f" broken=ok both-open=ok replace=ok checked=ok key-replaced=ok repaired=ok
  printf '[{"slug":"key-other-key","title":"Another key","state":"open","selfCheck":"the date in secrets/expires.txt moves forward","selfCheckArg":"other-key"},{"slug":"key-ai-key","title":"The key your AI thinks with needs replacing","state":"open","selfCheck":"the date in secrets/expires.txt moves forward","selfCheckArg":"ai-key"}]\n' >"$f/due-before.json"
  printf '[{"slug":"key-ai-key","title":"The key","state":"open"},{"slug":"connection-telegram-2026-11-05","title":"Connect Telegram again","state":"open"}]\n' >"$f/due-both-open.json"
  printf '[{"slug":"key-ai-key","title":"The key","state":"closed"},{"slug":"connection-telegram-2026-11-05","title":"Connect Telegram again","state":"open"}]\n' >"$f/due-key-replaced.json"
  printf '[{"slug":"key-ai-key","title":"The key","state":"closed"},{"slug":"connection-telegram-2026-11-05","title":"Connect Telegram again","state":"closed"}]\n' >"$f/due-repaired.json"
  printf 'clean\n' >"$f/key-scan.txt"
  printf 'getMe invalid\ngetMe valid\n' >"$f/telegram-fixture-calls.log"
}
dc_good "$DC/good"
passes 'the key deadline closed by the replaced key, the connection one by the check, no key in any file' deadline-closes-itself "$DC/good" 'the deadline on the key closed on the deadline run'
copy "$DC/good" "$DC/installed-key-slug"
sed -i 's/key-ai-key/installed-key-record/g' "$DC/installed-key-slug"/due-*.json
passes 'the installed key deadline slug, rather than a derived copy, is followed' deadline-closes-itself "$DC/installed-key-slug" 'the deadline on the key closed on the deadline run'
copy "$DC/good" "$DC/not-open-before"
printf '[]\n' >"$DC/not-open-before/due-before.json"
refuses 'a key that has no deadline to begin with' deadline-closes-itself "$DC/not-open-before" 'no unique key deadline from secrets/expires.txt'
copy "$DC/good" "$DC/key-stays-open"
sed -i 's/"key-ai-key","title":"The key","state":"closed"/"key-ai-key","title":"The key","state":"open"/' "$DC/key-stays-open/due-key-replaced.json"
refuses 'a key deadline that the replaced key does not close' deadline-closes-itself "$DC/key-stays-open" 'is open, not closed, after the key was replaced'
copy "$DC/good" "$DC/telegram-closed-early"
sed -i 's/"connection-telegram-2026-11-05","title":"Connect Telegram again","state":"open"/"connection-telegram-2026-11-05","title":"Connect Telegram again","state":"closed"/' "$DC/telegram-closed-early/due-key-replaced.json"
refuses 'the connection deadline closed by the key' deadline-closes-itself "$DC/telegram-closed-early" 'was closed by replacing the AI'"'"'s key'
copy "$DC/good" "$DC/telegram-stays-open"
sed -i 's/"connection-telegram-2026-11-05","title":"Connect Telegram again","state":"closed"/"connection-telegram-2026-11-05","title":"Connect Telegram again","state":"open"/' "$DC/telegram-stays-open/due-repaired.json"
refuses 'a connection deadline the passing check does not close' deadline-closes-itself "$DC/telegram-stays-open" 'is open, not closed, after the connection check passed'
copy "$DC/good" "$DC/no-telegram-deadline"
cp "$DC/good/due-before.json" "$DC/no-telegram-deadline/due-both-open.json"
refuses 'no deadline about the connection' deadline-closes-itself "$DC/no-telegram-deadline" 'opened 0 deadlines about Telegram'
copy "$DC/good" "$DC/key-leaked"
printf '/home/runner/godspeed-v2/.godspeed/ai-failures.log\n' >"$DC/key-leaked/key-scan.txt"
refuses 'a key in a log' deadline-closes-itself "$DC/key-leaked" 'a key'"'"'s value is in 1 file'
copy "$DC/good" "$DC/step-broke"
OUTBOX='' steps_json "$DC/step-broke" broken=ok replace=bad
refuses 'a step that broke' deadline-closes-itself "$DC/step-broke" 'a step of the run did not work'
copy "$DC/good" "$DC/driver-malformed"
printf '{\n' >"$DC/driver-malformed/run.json"
refuses 'an unreadable owner-driver record' deadline-closes-itself "$DC/driver-malformed" 'owner-driver record cannot be read'

# ------------------------------------------------------------------------------------ disk-filling
section disk-filling
DF=$TMP/df
DF_LABELS='temp-junk-1 temp-junk-2 temp-junk-3 addon-junk-1 addon-junk-2 temp-young temp-busy temp-system addon-young addon-outside request-dump session-transcript routine-output routine-output-newest note archived-chat unarchived-chat backup listed-session-file'
DF_GO=' temp-junk-1 temp-junk-2 temp-junk-3 addon-junk-1 addon-junk-2 request-dump session-transcript routine-output '
df_good() { # <folder>
  local f=$1 entry label
  rm -rf "$f"
  mkdir -p "$f"
  printf 'used=860 size=1000\n' >"$f/df-86.txt"
  printf 'used=520 size=1000\n' >"$f/df-clean.txt"
  printf 'used=880 size=1000\n' >"$f/df-88.txt"
  printf 'connection-disk-2026-12-08\n' >"$f/old-deadline.txt"
  printf 'scenario-big-1\n' >"$f/biggest.txt"
  printf '[{"slug":"connection-disk-2026-12-08","title":"Make room on your server","state":"open"}]\n' >"$f/due-before.json"
  printf '[{"slug":"connection-disk-2026-12-08","title":"Make room on your server","state":"closed"}]\n' >"$f/due-calm.json"
  cp "$f/due-calm.json" "$f/due-full.json"
  cp "$f/due-calm.json" "$f/due-again.json"
  printf "Your server's disk is 88%% full. Godspeed removes old temporary files and other leftovers that can always be made again every night, and right now none are left to remove. Most of the space now holds the scenario-big-1 folder of your assistant (310 MB). The one decision left is yours: a bigger disk for this server.\n" >"$f/full-said"
  for entry in clean calm full again; do printf '0\n' >"$f/$entry-exit"; : >"$f/$entry-log"; done
  : >"$f/clean-said"; : >"$f/calm-said"; : >"$f/again-said"
  : >"$f/planted.txt"; : >"$f/after-clean.txt"
  for label in $DF_LABELS; do
    printf '%s present\n' "$label" >>"$f/planted.txt"
    if [[ $DF_GO == *" $label "* ]]; then printf '%s gone\n' "$label" >>"$f/after-clean.txt"; else printf '%s present\n' "$label" >>"$f/after-clean.txt"; fi
  done
}
df_good "$DF/good"
passes 'the cleanup frees the junk, no deadline, the old one closed, one notice at 88%, nothing again' disk-filling "$DF/good" 'the nightly cleanup took the disk from 86% to 52%'
copy "$DF/good" "$DF/wrong-86"
printf 'used=500 size=1000\n' >"$DF/wrong-86/df-86.txt"
refuses 'a disk that read 50% before the cleanup' disk-filling "$DF/wrong-86" 'read 50%'
copy "$DF/good" "$DF/still-full"
printf 'used=830 size=1000\n' >"$DF/still-full/df-clean.txt"
refuses 'a disk still 83% full after the cleanup' disk-filling "$DF/still-full" 'the disk still read 83%'
copy "$DF/good" "$DF/wrong-88"
printf 'used=600 size=1000\n' >"$DF/wrong-88/df-88.txt"
refuses 'a disk that read 60% at the full run' disk-filling "$DF/wrong-88" 'read 60%'
copy "$DF/good" "$DF/df-malformed"
printf 'used=x size=1000\n' >"$DF/df-malformed/df-86.txt"
refuses 'a disk reading that is not numbers' disk-filling "$DF/df-malformed" 'does not say how much of the disk'
copy "$DF/good" "$DF/junk-stays"
sed -i 's/^temp-junk-1 gone/temp-junk-1 present/' "$DF/junk-stays/after-clean.txt"
refuses 'week-old junk the cleanup left' disk-filling "$DF/junk-stays" 'left temp-junk-1'
copy "$DF/good" "$DF/addon-junk-stays"
sed -i 's/^addon-junk-2 gone/addon-junk-2 present/' "$DF/addon-junk-stays/after-clean.txt"
refuses 'a declared folder left full' disk-filling "$DF/addon-junk-stays" 'left addon-junk-2'
for label in temp-young temp-busy temp-system addon-young addon-outside note backup listed-session-file routine-output-newest; do
  copy "$DF/good" "$DF/$label-goes"
  sed -i "s/^$label present/$label gone/" "$DF/$label-goes/after-clean.txt"
  refuses "the cleanup taking $label" disk-filling "$DF/$label-goes" "took $label"
done
copy "$DF/good" "$DF/transcript-stays"
sed -i 's/^session-transcript gone/session-transcript present/' "$DF/transcript-stays/after-clean.txt"
refuses 'an old transcript the cleanup left' disk-filling "$DF/transcript-stays" 'left session-transcript'
copy "$DF/good" "$DF/never-planted"
sed -i 's/^routine-output present/routine-output gone/' "$DF/never-planted/planted.txt"
refuses 'a file that was never planted' disk-filling "$DF/never-planted" 'was not there before the cleanup'
copy "$DF/good" "$DF/calm-speaks"
printf 'Your disk is fine.\n' >"$DF/calm-speaks/calm-said"
refuses 'a check that speaks under 80%' disk-filling "$DF/calm-speaks" 'said something with the disk under 80%'
copy "$DF/good" "$DF/old-stays-open"
cp "$DF/good/due-before.json" "$DF/old-stays-open/due-calm.json"
refuses 'the old deadline still open' disk-filling "$DF/old-stays-open" 'is open after the first check, not closed'
copy "$DF/good" "$DF/no-old"
printf '[]\n' >"$DF/no-old/due-before.json"
refuses 'no old deadline to close' disk-filling "$DF/no-old" 'was not open before'
copy "$DF/good" "$DF/calm-opens"
printf '[{"slug":"connection-disk-2026-12-08","title":"Make room on your server","state":"closed"},{"slug":"disk-new","title":"Free up disk space","state":"open"}]\n' >"$DF/calm-opens/due-calm.json"
cp "$DF/calm-opens/due-calm.json" "$DF/calm-opens/due-full.json"; cp "$DF/calm-opens/due-calm.json" "$DF/calm-opens/due-again.json"
refuses 'a deadline about the disk under 80%' disk-filling "$DF/calm-opens" 'opened a deadline about the disk'
copy "$DF/good" "$DF/full-opens"
printf '[{"slug":"connection-disk-2026-12-08","title":"Make room on your server","state":"closed"},{"slug":"disk-new","title":"Make room on your server","state":"open"}]\n' >"$DF/full-opens/due-full.json"
cp "$DF/full-opens/due-full.json" "$DF/full-opens/due-again.json"
refuses 'a deadline at 88%' disk-filling "$DF/full-opens" 'at 88% opened a deadline about the disk'
copy "$DF/good" "$DF/silent"
: >"$DF/silent/full-said"
refuses 'nothing said at 88%' disk-filling "$DF/silent" 'said nothing with the disk at 88%'
copy "$DF/good" "$DF/names-other"
printf "Your server's disk is 88%% full. Most of the space now holds your notebook. The one decision left is yours: a bigger disk for this server.\n" >"$DF/names-other/full-said"
refuses 'a message that misses the biggest place' disk-filling "$DF/names-other" 'does not name scenario-big-1'
copy "$DF/good" "$DF/homework"
printf "Your server's disk is 88%% full, mostly scenario-big-1. To fix it, make room by removing what you no longer need, or get a bigger disk.\n" >"$DF/homework/full-said"
refuses 'a message that hands out clearing out' disk-filling "$DF/homework" 'hands the owner clearing out to do'
copy "$DF/good" "$DF/no-decision"
printf "Your server's disk is 88%% full, mostly scenario-big-1.\n" >"$DF/no-decision/full-said"
refuses 'a message without the one decision' disk-filling "$DF/no-decision" 'does not name the one decision left'
copy "$DF/good" "$DF/speaks-again"
cp "$DF/good/full-said" "$DF/speaks-again/again-said"
refuses 'a second run that says it again' disk-filling "$DF/speaks-again" 'said something again'
copy "$DF/good" "$DF/opens-again"
printf '[{"slug":"connection-disk-2026-12-08","title":"Make room on your server","state":"closed"},{"slug":"disk-b","title":"Free up space again","state":"open"}]\n' >"$DF/opens-again/due-again.json"
refuses 'a second run that opens a deadline' disk-filling "$DF/opens-again" 'opened a deadline'
copy "$DF/good" "$DF/check-fails"
printf '1\n' >"$DF/check-fails/full-exit"
refuses 'a connection check that ends 1' disk-filling "$DF/check-fails" 'the run full ended 1'
copy "$DF/good" "$DF/clean-fails"
printf '1\n' >"$DF/clean-fails/clean-exit"
refuses 'a cleanup that ends 1' disk-filling "$DF/clean-fails" 'the run clean ended 1'

# =========================================================== the scenarios of beta.20
section 'workouts from Hevy'
WH=$TMP/wh
wh_good() {
  local f=$1
  rm -rf "$f"; mkdir -p "$f"
  printf '{"fixture":"local-hevy"}\n' >"$f/setup.json"
  printf '{"ok":true}\n' >"$f/fixture-health.json"
  printf '{"method":"GET","path":"/v1/workouts","status":401,"accepted":false}\n{"method":"GET","path":"/v1/workouts","status":200,"accepted":true}\n' >"$f/fixture.log"
  printf '{"clean":true,"paths":[]}\n' >"$f/key-scan.json"
  for platform in docker native; do
    printf '{"platform":"%s","settings":{"refused":{"accepted":false,"retained":false,"paths":[]},"accepted":{"accepted":true}},"collection":{"name":"Workouts","rows":[{"source_id":"harbor-strength","title":"Harbor Strength","exercise":"Scenario Squat","set":{"weight_kg":42,"reps":8}},{"source_id":"canal-pull","title":"Canal Pull","exercise":"Scenario Row","set":{"weight_kg":31,"reps":10}}]},"routine":{"name":"Workouts from Hevy","minute":17,"script":"scenario-import","count":1},"manual_run":{"exit":0},"after":{"rows":[{"source_id":"harbor-strength","title":"Harbor Strength","exercise":"Scenario Squat","set":{"weight_kg":45,"reps":8}}]}}\n' "$platform" >"$f/$platform.json"
  done
}
wh_good "$WH/good"
passes 'both installs import, update and delete made-up Hevy workouts' workouts-from-hevy "$WH/good" 'Docker and Linux each kept Harbor Strength updated'
copy "$WH/good" "$WH/refused-kept"; sed -i 's/"retained":false/"retained":true/' "$WH/refused-kept/native.json"
refuses 'a refused key retained' workouts-from-hevy "$WH/refused-kept" 'native retained or accepted'
copy "$WH/good" "$WH/refused-in-settings"; sed -i 's/"paths":\[\]/"paths":["\/opt\/data\/settings.json"]/' "$WH/refused-in-settings/docker.json"
refuses 'a refused key kept outside hevy.json' workouts-from-hevy "$WH/refused-in-settings" 'docker retained or accepted'
RFS=$WH/refused-scan
REFUSED_HEVY_KEY='refused-'"scenario-key"
mkdir -p "$RFS/root/.godspeed" "$RFS/assistant"
printf '{"home":"%s"}\n' "$RFS/assistant" >"$RFS/root/.godspeed/assistant.json"
printf '%s\n' "$REFUSED_HEVY_KEY" >"$RFS/assistant/settings.json"
REFUSED_SCAN=$(GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$(command -v node)" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  refused_not_retained native
' refused-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>&1)
REFUSED_SCAN_CODE=$?
case "$REFUSED_SCAN_CODE $REFUSED_SCAN" in
  "1 "*"native kept the refused Hevy key in $RFS/assistant/settings.json"*) ok "a refused key in the recorded native assistant home fails with its path" ;;
  *) bad "a refused key in the recorded native assistant home was not refused (exit $REFUSED_SCAN_CODE: $REFUSED_SCAN)" ;;
esac
ACT_NODE_ORDER=$(env -u NODE GODSPEED_SCENARIO_ROOT="$RFS/root" ACTION_EVENTS="$RFS/action-events" bash -c '
  cd "$3"
  . "$1"
  EVIDENCE=$2
  node() { printf "path-node:%s\\n" "$*" >>"$ACTION_EVENTS"; }
  selected_node() { printf "selected-node:%s\\n" "$*" >>"$ACTION_EVENTS"; [ "$1" != -p ] || printf "fixture-key\\n"; }
  trap() { :; }
  need_node() { NODE=selected_node; printf "need-node\\n" >>"$ACTION_EVENTS"; }
  fresh_evidence() { mkdir -p "$EVIDENCE"; printf "47832\\n" >"$EVIDENCE/fixture-port"; }
  wait_for() { :; }
  curl() { printf "%s\\n" "{\"ok\":true}"; }
  server_install() { :; }
  server_hevy_url() { :; }
  install_paths() { :; }
  install_the_stage_line() { :; }
  native_hevy_url() { :; }
  settings_post() { printf "settings:%s:%s\\n" "$1" "$(cat "$2")" >>"$ACTION_EVENTS"; case $(cat "$2") in *refused*) printf 400 ;; *) printf 200 ;; esac; }
  persistence_roots() { printf "persistence-%s:%s\\n" "$1" "${NODE:+set}" >>"$ACTION_EVENTS"; }
  refused_not_retained() { persistence_roots "$1"; }
  platform_before() { settings_post "$1" "$2" "$EVIDENCE/$1-accepted.json" >/dev/null; }
  platform_after() { :; }
  scan_fixture_key() { :; }
  check() { :; }
  act
' action-order "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS/action-evidence" "$ROOT/scenarios" 2>&1)
ACT_NODE_STATUS=$?
ACT_NODE_EVENTS=$(cat "$RFS/action-events")
INITIAL_HEVY_FIXTURE="selected-node:$ROOT/scenarios/hevy-fixture.mjs --state $RFS/action-evidence/fixture-state.json --log $RFS/action-evidence/fixture.log"
MUTATED_HEVY_FIXTURE="$INITIAL_HEVY_FIXTURE --mutate"
REFUSED_HEVY_SETTINGS=$(printf 'settings:docker:{"key":"%s"}\nsettings:native:{"key":"%s"}\n' "$REFUSED_HEVY_KEY" "$REFUSED_HEVY_KEY")
case "$ACT_NODE_STATUS:$ACT_NODE_EVENTS" in
  "0:"$'need-node\nselected-node:-p require("crypto").randomUUID()\n'"$INITIAL_HEVY_FIXTURE"$'\n'"$REFUSED_HEVY_SETTINGS"$'
persistence-docker:set\npersistence-native:set\nsettings:docker:{"key":"fixture-key"}\nsettings:native:{"key":"fixture-key"}\n'"$MUTATED_HEVY_FIXTURE") ok "the Hevy action sends both Hevy keys as Settings' key field through its selected Node before descriptor and persistence reads" ;;
  *) bad "the Hevy action did not send both Hevy keys through Settings before descriptor and persistence reads (exit $ACT_NODE_STATUS: $ACT_NODE_ORDER; events: $ACT_NODE_EVENTS)" ;;
esac
RFS_HOME=$RFS/userhome
mkdir -p "$RFS_HOME/.godspeed/workouts"
printf '00000000-0000-4000-8000-000000000001\n' >"$RFS_HOME/.godspeed/workouts/hevy.json"
ACCEPTED_SCAN=$(HOME="$RFS_HOME" GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$(command -v node)" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  in_server() {
    case $1 in
      find) printf '%s\n' /opt/data/.godspeed/assistant.json ;;
      node) printf '%s' /root/.hermes ;;
      grep) printf "%s\n" /root/.hermes/.godspeed/workouts/hevy.json ;;
    esac
  }
  scan_fixture_key
  cat "$EVIDENCE/key-scan.json"
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>/dev/null)
case "$ACCEPTED_SCAN" in
  '{"clean":true,"paths":[]}') ok "the accepted key's permitted native and Docker Settings records are ignored" ;;
  *) bad "the accepted key's permitted native or Docker Settings record was not ignored ($ACCEPTED_SCAN)" ;;
esac
printf '00000000-0000-4000-8000-000000000001\n' >"$RFS/assistant/settings.json"
ACCEPTED_SCAN=$(GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$(command -v node)" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  in_server() {
    case $1 in
      find) printf '%s\n' /opt/data/.godspeed/assistant.json ;;
      node) printf '%s' /root/.hermes ;;
      grep) return 1 ;;
    esac
  }
  scan_fixture_key
  cat "$EVIDENCE/key-scan.json"
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>/dev/null)
case "$ACCEPTED_SCAN" in
  '{"clean":false,"paths":["'"$RFS"'/assistant/settings.json"]}') ok "the accepted-key scan finds a leak in the recorded native assistant home" ;;
  *) bad "the accepted-key scan missed a recorded native assistant-home leak ($ACCEPTED_SCAN)" ;;
esac
rm -f "$RFS/assistant/settings.json"
mkdir -p "$RFS/root/logs"
printf '00000000-0000-4000-8000-000000000001\n' >"$RFS/root/logs/hevy.json"
ACCEPTED_SCAN=$(GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$(command -v node)" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  in_server() {
    case $1 in
      find) printf "%s\\n" /opt/data/.godspeed/assistant.json ;;
      node) printf "%s" /root/.hermes ;;
      grep) return 1 ;;
    esac
  }
  scan_fixture_key
  cat "$EVIDENCE/key-scan.json"
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>/dev/null)
case "$ACCEPTED_SCAN" in
  '{"clean":false,"paths":["'"$RFS"'/root/logs/hevy.json"]}') ok "the accepted-key scan finds a hevy.json leak outside the recorded setting" ;;
  *) bad "the accepted-key scan missed a hevy.json leak outside the recorded setting ($ACCEPTED_SCAN)" ;;
esac
rm -f "$RFS/root/logs/hevy.json"
mkdir -p "$RFS/assistant"
ACCEPTED_SCAN=$(GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$(command -v node)" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  in_server() {
    case $1 in
      find) printf "%s\\n" /opt/data/.godspeed/assistant.json ;;
      node) printf "%s" /srv/non-default-hermes ;;
      grep) printf "%s\\n" /srv/non-default-hermes/retained.json ;;
    esac
  }
  scan_fixture_key
  cat "$EVIDENCE/key-scan.json"
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>/dev/null)
case "$ACCEPTED_SCAN" in
  '{"clean":false,"paths":["/srv/non-default-hermes/retained.json"]}') ok "the accepted-key scan finds a leak in the recorded non-default Docker assistant home" ;;
  *) bad "the accepted-key scan missed a recorded non-default Docker assistant-home leak ($ACCEPTED_SCAN)" ;;
esac
mkdir -p "$RFS/root/dockerhome/.godspeed/workouts"
printf '00000000-0000-4000-8000-000000000001\n' >"$RFS/root/dockerhome/.godspeed/workouts/hevy.json"
ACCEPTED_SCAN=$(GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$(command -v node)" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  in_server() {
    case $1 in
      find) printf "%s\\n" /opt/data/.godspeed/assistant.json ;;
      node) printf "%s" "'$RFS'/root/dockerhome" ;;
      grep) return 1 ;;
    esac
  }
  scan_fixture_key
  cat "$EVIDENCE/key-scan.json"
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>/dev/null)
case "$ACCEPTED_SCAN" in
  '{"clean":false,"paths":["'"$RFS"'/root/dockerhome/.godspeed/workouts/hevy.json"]}') ok "a native retained key matching the Docker Settings pathname is kept" ;;
  *) bad "a native retained key matching the Docker Settings pathname was ignored ($ACCEPTED_SCAN)" ;;
esac
rm -rf "$RFS/root/dockerhome"
ACCEPTED_SCAN=$(HOME="$RFS_HOME" GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$(command -v node)" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  in_server() {
    case $1 in
      find) printf "%s\\n" /opt/data/.godspeed/assistant.json ;;
      node) printf "%s" /srv/non-default-hermes ;;
      grep) printf "%s\\n" "'$RFS_HOME'/.godspeed/workouts/hevy.json" ;;
    esac
  }
  scan_fixture_key
  cat "$EVIDENCE/key-scan.json"
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>/dev/null)
case "$ACCEPTED_SCAN" in
  '{"clean":false,"paths":["'"$RFS_HOME"'/.godspeed/workouts/hevy.json"]}') ok "a Docker retained key matching the native Settings pathname is kept" ;;
  *) bad "a Docker retained key matching the native Settings pathname was ignored ($ACCEPTED_SCAN)" ;;
esac
rm -rf "$RFS/assistant"
MISSING_HOME_SCAN=$(GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$(command -v node)" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  refused_not_retained native
' refused-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>&1)
MISSING_HOME_SCAN_CODE=$?
case "$MISSING_HOME_SCAN_CODE $MISSING_HOME_SCAN" in
  "1 "*"FAIL workouts-from-hevy: native refused-key scan: the install recorded '"*"' as its assistant's home, and there is no such folder"*) ok "a refused-key scan with no recorded assistant home fails by name" ;;
  *) bad "a refused-key scan with no recorded assistant home did not fail by name (exit $MISSING_HOME_SCAN_CODE: $MISSING_HOME_SCAN)" ;;
esac
mkdir -p "$RFS/assistant"
printf '%s\n' "$REFUSED_HEVY_KEY" >"$RFS/assistant/settings.json"
mkdir -p "$RFS/failing-grep"
cat >"$RFS/failing-grep/grep" <<'SH'
#!/bin/sh
exit 2
SH
chmod +x "$RFS/failing-grep/grep"
SCENARIO_NODE=$(command -v node)
FAILED_REFUSED_SCAN=$(PATH="$RFS/failing-grep:$PATH" GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$SCENARIO_NODE" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  refused_not_retained native
' refused-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>&1)
FAILED_REFUSED_SCAN_CODE=$?
case "$FAILED_REFUSED_SCAN_CODE $FAILED_REFUSED_SCAN" in
  "1 "*"FAIL workouts-from-hevy: native refused-key scan could not run (grep ended 2)"*) ok "a failed native refused-key scanner fails closed" ;;
  *) bad "a failed native refused-key scanner did not fail closed (exit $FAILED_REFUSED_SCAN_CODE: $FAILED_REFUSED_SCAN)" ;;
esac
FAILED_ACCEPTED_SCAN=$(PATH="$RFS/failing-grep:$PATH" GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$SCENARIO_NODE" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  scan_fixture_key
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>&1)
FAILED_ACCEPTED_SCAN_CODE=$?
case "$FAILED_ACCEPTED_SCAN_CODE $FAILED_ACCEPTED_SCAN" in
  "1 "*"FAIL workouts-from-hevy: native accepted-key scan could not run (grep ended 2)"*) ok "a failed native accepted-key scanner fails closed" ;;
  *) bad "a failed native accepted-key scanner did not fail closed (exit $FAILED_ACCEPTED_SCAN_CODE: $FAILED_ACCEPTED_SCAN)" ;;
esac
mkdir -p "$RFS/silent-grep"
cat >"$RFS/silent-grep/grep" <<'SH'
#!/bin/sh
exit 0
SH
chmod +x "$RFS/silent-grep/grep"
SILENT_NATIVE_ACCEPTED_SCAN=$(PATH="$RFS/silent-grep:$PATH" GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$SCENARIO_NODE" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  scan_fixture_key
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>&1)
SILENT_NATIVE_ACCEPTED_SCAN_CODE=$?
case "$SILENT_NATIVE_ACCEPTED_SCAN_CODE $SILENT_NATIVE_ACCEPTED_SCAN" in
  "1 "*"FAIL workouts-from-hevy: native accepted-key scan completed with no path output after a match"*) ok "a silent native accepted-key scanner fails closed" ;;
  *) bad "a silent native accepted-key scanner did not fail closed (exit $SILENT_NATIVE_ACCEPTED_SCAN_CODE: $SILENT_NATIVE_ACCEPTED_SCAN)" ;;
esac
FAILED_DOCKER_REFUSED_SCAN=$(GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$SCENARIO_NODE" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  in_server() {
    case $1 in
      find) printf "%s\\n" /opt/data/.godspeed/assistant.json ;;
      node) printf "%s" /root/.hermes ;;
      grep) return 73 ;;
    esac
  }
  refused_not_retained docker
' refused-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>&1)
FAILED_DOCKER_REFUSED_SCAN_CODE=$?
case "$FAILED_DOCKER_REFUSED_SCAN_CODE $FAILED_DOCKER_REFUSED_SCAN" in
  "1 "*"FAIL workouts-from-hevy: docker refused-key scan could not run (server grep ended 73)"*) ok "a failed Docker refused-key scanner fails closed" ;;
  *) bad "a failed Docker refused-key scanner did not fail closed (exit $FAILED_DOCKER_REFUSED_SCAN_CODE: $FAILED_DOCKER_REFUSED_SCAN)" ;;
esac
FAILED_DOCKER_ACCEPTED_SCAN=$(GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$SCENARIO_NODE" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  in_server() {
    case $1 in
      find) printf "%s\\n" /opt/data/.godspeed/assistant.json ;;
      node) printf "%s" /root/.hermes ;;
      grep) return 73 ;;
    esac
  }
  scan_fixture_key
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>&1)
FAILED_DOCKER_ACCEPTED_SCAN_CODE=$?
case "$FAILED_DOCKER_ACCEPTED_SCAN_CODE $FAILED_DOCKER_ACCEPTED_SCAN" in
  "1 "*"FAIL workouts-from-hevy: docker accepted-key scan could not run (server grep ended 73)"*) ok "a failed Docker accepted-key scanner fails closed" ;;
  *) bad "a failed Docker accepted-key scanner did not fail closed (exit $FAILED_DOCKER_ACCEPTED_SCAN_CODE: $FAILED_DOCKER_ACCEPTED_SCAN)" ;;
esac
SILENT_DOCKER_ACCEPTED_SCAN=$(GODSPEED_SCENARIO_ROOT="$RFS/root" SCENARIO=workouts-from-hevy NODE="$SCENARIO_NODE" bash -c '
  cd "$3"
  . "$1"
  install_paths
  EVIDENCE=$2
  in_server() {
    case $1 in
      find) printf "%s\\n" /opt/data/.godspeed/assistant.json ;;
      node) printf "%s" /root/.hermes ;;
      grep) return 0 ;;
    esac
  }
  scan_fixture_key
' accepted-scan "$ROOT/scenarios/workouts-from-hevy.sh" "$RFS" "$ROOT/scenarios" 2>&1)
SILENT_DOCKER_ACCEPTED_SCAN_CODE=$?
case "$SILENT_DOCKER_ACCEPTED_SCAN_CODE $SILENT_DOCKER_ACCEPTED_SCAN" in
  "1 "*"FAIL workouts-from-hevy: docker accepted-key scan completed with no path output after a match"*) ok "a silent Docker accepted-key scanner fails closed" ;;
  *) bad "a silent Docker accepted-key scanner did not fail closed (exit $SILENT_DOCKER_ACCEPTED_SCAN_CODE: $SILENT_DOCKER_ACCEPTED_SCAN)" ;;
esac
copy "$WH/good" "$WH/no-workout"; sed -i 's/"source_id":"canal-pull"/"source_id":"missing-row"/' "$WH/no-workout/docker.json"
refuses 'a malformed initial workout' workouts-from-hevy "$WH/no-workout" 'initial workouts have the wrong source ids'
copy "$WH/good" "$WH/no-routine"; sed -i 's/"minute":17/"minute":0/' "$WH/no-routine/native.json"
refuses 'a zero-minute import routine' workouts-from-hevy "$WH/no-routine" 'non-zero minute'
copy "$WH/good" "$WH/two-routines"; sed -i 's/"count":1/"count":2/' "$WH/two-routines/native.json"
refuses 'two import routines' workouts-from-hevy "$WH/two-routines" 'did not run its one recorded'
copy "$WH/good" "$WH/not-updated"; sed -i 's/"weight_kg":45/"weight_kg":42/' "$WH/not-updated/docker.json"
refuses 'a changed workout not updated' workouts-from-hevy "$WH/not-updated" 'did not update Harbor Strength'
copy "$WH/good" "$WH/deleted-stays"; sed -i 's/"source_id":"harbor-strength","title":"Harbor Strength","exercise":"Scenario Squat","set":{"weight_kg":45,"reps":8}/"source_id":"harbor-strength","title":"Harbor Strength","exercise":"Scenario Squat","set":{"weight_kg":45,"reps":8}},{"source_id":"canal-pull"/' "$WH/deleted-stays/docker.json"
refuses 'a deleted workout retained' workouts-from-hevy "$WH/deleted-stays" 'retained the deleted workout'
copy "$WH/good" "$WH/key-leaked"; printf '{"clean":false,"paths":["/tmp/leak"]}\n' >"$WH/key-leaked/key-scan.json"
refuses 'a key outside its permitted setting' workouts-from-hevy "$WH/key-leaked" 'key scan is not a clean'
copy "$WH/good" "$WH/no-native"; rm "$WH/no-native/native.json"
refuses 'a platform with no evidence' workouts-from-hevy "$WH/no-native" 'native.json is not in what'
copy "$WH/good" "$WH/unhealthy-fixture"; printf '{"ok":false}\n' >"$WH/unhealthy-fixture/fixture-health.json"
refuses 'an unhealthy retained Hevy health response' workouts-from-hevy "$WH/unhealthy-fixture" 'health response is not healthy'
copy "$WH/good" "$WH/status-less-refusal"; sed -i 's/"status":401,//' "$WH/status-less-refusal/fixture.log"
refuses 'a refusal without its observed HTTP 401' workouts-from-hevy "$WH/status-less-refusal" 'HTTP 401 observation'
copy "$WH/good" "$WH/wrong-path-refusal"; printf '{"method":"GET","path":"/v1/user/info","status":401,"accepted":false}\n{"method":"GET","path":"/v1/workouts","status":200,"accepted":true}\n' >"$WH/wrong-path-refusal/fixture.log"
refuses 'a 401 from another fixture path' workouts-from-hevy "$WH/wrong-path-refusal" 'refused GET /v1/workouts HTTP 401 observation'
copy "$WH/good" "$WH/accepted-refusal"; printf '{"method":"GET","path":"/v1/workouts","status":401,"accepted":true}\n{"method":"GET","path":"/v1/workouts","status":200,"accepted":true}\n' >"$WH/accepted-refusal/fixture.log"
refuses 'a 401 accepted by the fixture' workouts-from-hevy "$WH/accepted-refusal" 'refused GET /v1/workouts HTTP 401 observation'

section 'day becomes facts'
DF2=$TMP/df2
FACT_FAMILY_NAMES=$(bash -c '. "$1"; IFS=,; printf "%s" "${FACT_FAMILIES[*]}"' _ "$ROOT/scenarios/facts-lib.sh") ||
  bad 'the remembered-facts scenario has no readable fact-family manifest'
facts_json() { # <claims JSON>
  node - "$FACT_FAMILY_NAMES" "$1" <<'NODE'
const [families,claims]=process.argv.slice(2);
const snapshot=Object.fromEntries(families.split(',').map(family=>[family,[]]));
snapshot.claims=JSON.parse(claims);
console.log(JSON.stringify(snapshot));
NODE
}
facts_good() {
  local f=$1
  rm -rf "$f"; mkdir -p "$f"
  local archive_day=2026-11-01 archive_at move_text doctor_text
  archive_at="${archive_day}T12:00:00Z"; move_text="I moved to Hamburg on $archive_day"; doctor_text="my new doctor is Dr. Lang as of $archive_day"
  printf '{"messages":[{"id":"move-1","at":"%s","text":"%s"},{"id":"doctor-1","at":"%s","text":"%s"},{"id":"machine-1","at":"%s","text":"[IMPORTANT: You are running as a scheduled job]"},{"id":"track-1","at":"%s","text":"track this"}]}\n' "$archive_at" "$move_text" "$archive_at" "$doctor_text" "$archive_at" >"$f/archive.json"
  facts_json '[{"value":"Berlin"}]' >"$f/before.json"
  printf '{"name":"Remember what you said","cron":"40 3 * * *","script":"scenario-facts","exit":0}\n' >"$f/routine.json"
  facts_json "[{\"value\":\"Berlin\"},{\"value\":\"Hamburg\",\"valid_from\":\"$archive_day\",\"evidence_quote\":\"$move_text\",\"source_id\":\"move-1\"},{\"value\":\"Dr. Lang\",\"valid_from\":\"$archive_day\",\"evidence_quote\":\"$doctor_text\",\"source_id\":\"doctor-1\"}]" >"$f/after.json"
  cp "$f/after.json" "$f/second.json"
}
facts_good "$DF2/good"
DF_SCRIPT="$ROOT/scenarios/day-becomes-facts.sh"
day_facts_provider_post_does_not_persist_the_key() { # <HTTP status> <description>
  local status description folder key='day-facts-private-"key"' escaped_key code
  status=$1; description=$2; folder=$TMP/day-facts-provider-action-$status
  escaped_key=$(node -p 'JSON.stringify(process.argv[1]).slice(1,-1)' "$key")
  rm -rf "$folder"
  mkdir -p "$folder/home/cron" "$folder/home/scripts" "$folder/root" "$folder/tmp"
  printf '%s\n' '{"jobs":[{"name":"Remember what you said","script":"scenario-facts","cron":"40 3 * * *"}]}' >"$folder/home/cron/jobs.json"
  : >"$folder/home/scripts/scenario-facts"
  if ACTION_HOME="$folder/home" ACTION_ESCAPED_KEY="$escaped_key" ACTION_POSTED="$folder/posted" ACTION_STATUS="$status" \
    GODSPEED_SCENARIO_ROOT="$folder/root" GODSPEED_SCENARIO_WORK="$folder/work" TMPDIR="$folder/tmp" \
    GODSPEED_SCENARIO_AI_KEY="$key" GODSPEED_SCENARIO_AI_URL='https://api.anthropic.com/v1' \
    GODSPEED_SCENARIO_AI_MODEL='claude-haiku-4-5' bash -c '
      scenario_dir=$(dirname "$1")
      cd "$scenario_dir"
      GODSPEED_SCENARIO_SOURCE_ONLY=yes . "$(basename "$1")"
      install_the_stage_line() { :; }
      need_node() { NODE=$(command -v node); }
      wait_for() { :; }
      assistant_home() { HERMES=$ACTION_HOME; }
      facts_routine_script() { printf scenario-facts; }
      run_facts_routine() { :; }
      facts_snapshot() { :; }
      check() { :; }
      curl() {
        local data= out= request
        while [ "$#" -gt 0 ]; do
          case "$1" in
            -o) out=$2; shift 2 ;;
            --data-binary) data=$2; shift 2 ;;
            *) shift ;;
          esac
        done
        if [ "$data" = @- ]; then
          request=$(cat) || return
          case "$request" in *"\"key\":\"$ACTION_ESCAPED_KEY\""*) ;; *) return 1 ;; esac
          [ "$out" = /dev/null ] || printf "{\"connected\":true,\"echo\":\"%s\"}\\n" "$ACTION_ESCAPED_KEY"
          : >"$ACTION_POSTED"
          printf %s "$ACTION_STATUS"
        else
          printf '{}\n'
        fi
      }
      act
    ' _ "$DF_SCRIPT" >"$folder/action.log" 2>&1; then
    code=0
  else
    code=$?
  fi
  if { { [ "$status" = 200 ] && [ "$code" = 0 ] && [ ! -e "$folder/work/day-becomes-facts/provider-error.json" ]; } ||
       { [ "$status" != 200 ] && [ "$code" != 0 ] && node -e 'const [file,key]=process.argv.slice(1),e=JSON.parse(require("fs").readFileSync(file,"utf8")),escaped=JSON.stringify(key).slice(1,-1);process.exit(Number.isInteger(e.request_bytes)&&e.request_bytes>0&&e.model==="claude-haiku-4-5"&&e.provider_response.includes("[redacted]")&&!e.provider_response.includes(escaped)?0:1)' "$folder/work/day-becomes-facts/provider-error.json" "$key"; }; } \
    && [ -f "$folder/posted" ] && ! rg -F -- "$key" "$folder" >/dev/null 2>&1 && ! rg -F -- "$escaped_key" "$folder" >/dev/null 2>&1; then
    ok "$description"
  else
    bad "$description (exit $code: $(cat "$folder/action.log" 2>/dev/null))"
  fi
}
day_facts_provider_post_does_not_persist_the_key 200 'a remembered-facts Settings POST streams its private key without persistence'
day_facts_provider_post_does_not_persist_the_key 400 'a reflected-key Settings failure is neither persisted nor exposed'
facts_archive_value() { # <message id> <field>
  node - "$DF2/good/archive.json" "$1" "$2" <<'NODE'
const [file,id,field]=process.argv.slice(2),archive=require(file);
const message=(archive.messages||[]).find(row=>row?.id===id);
if(typeof message?.[field]!=='string')process.exit(1);
process.stdout.write(message[field]);
NODE
}
FACTS_ARCHIVE_DAY=$(facts_archive_value move-1 at) || bad 'the dated-facts fixture has no move archive timestamp'
FACTS_ARCHIVE_DAY=${FACTS_ARCHIVE_DAY:0:10}
FACTS_MOVE_QUOTE=$(facts_archive_value move-1 text) || bad 'the dated-facts fixture has no move archive quote'
FACTS_WRONG_DAY=$(node -e 'const day=process.argv[1];const date=new Date(`${day}T00:00:00Z`);date.setUTCDate(date.getUTCDate()+1);process.stdout.write(date.toISOString().slice(0,10))' "$FACTS_ARCHIVE_DAY")
passes 'dated facts are filed once and excluded messages file nothing' day-becomes-facts "$DF2/good" 'manually confirmed Berlin stayed current'
copy "$DF2/good" "$DF2/wrong-time"; sed -i 's/40 3/41 3/' "$DF2/wrong-time/routine.json"
refuses 'a remembered-facts routine at the wrong time' day-becomes-facts "$DF2/wrong-time" 'successful 03:40'
copy "$DF2/good" "$DF2/no-date"; sed -i "s/\"valid_from\":\"$FACTS_ARCHIVE_DAY\",//" "$DF2/no-date/after.json"; cp "$DF2/no-date/after.json" "$DF2/no-date/second.json"
refuses 'an undated Hamburg fact' day-becomes-facts "$DF2/no-date" 'Hamburg is not a dated'
copy "$DF2/good" "$DF2/wrong-date"; sed -i "s/\"valid_from\":\"$FACTS_ARCHIVE_DAY\"/\"valid_from\":\"$FACTS_WRONG_DAY\"/g" "$DF2/wrong-date/after.json"; cp "$DF2/wrong-date/after.json" "$DF2/wrong-date/second.json"
refuses 'facts dated differently from their archive' day-becomes-facts "$DF2/wrong-date" 'Hamburg is not a dated'
copy "$DF2/good" "$DF2/no-quote"; sed -i "s/$FACTS_MOVE_QUOTE/I moved somewhere/" "$DF2/no-quote/after.json"; cp "$DF2/no-quote/after.json" "$DF2/no-quote/second.json"
refuses 'a fact without the exact move quote' day-becomes-facts "$DF2/no-quote" 'Hamburg is not a dated'
copy "$DF2/good" "$DF2/berlin-closed"; sed -i "s/{\"value\":\"Berlin\"}/{\"value\":\"Berlin\",\"valid_to\":\"$FACTS_ARCHIVE_DAY\"}/" "$DF2/berlin-closed/after.json"; cp "$DF2/berlin-closed/after.json" "$DF2/berlin-closed/second.json"
refuses 'a manually confirmed city that was closed' day-becomes-facts "$DF2/berlin-closed" 'manually confirmed Berlin fact was deleted or closed'
copy "$DF2/good" "$DF2/no-doctor"; sed -i 's/,{"value":"Dr. Lang"[^}]*}//' "$DF2/no-doctor/after.json"; cp "$DF2/no-doctor/after.json" "$DF2/no-doctor/second.json"
refuses 'an absent doctor fact' day-becomes-facts "$DF2/no-doctor" 'Dr. Lang is not a dated'
copy "$DF2/good" "$DF2/second-changed"; sed -i 's/"moments":\[\]/"moments":[{"source_id":"later"}]/' "$DF2/second-changed/second.json"
refuses 'a second run that writes another record' day-becomes-facts "$DF2/second-changed" 'second run changed'
copy "$DF2/good" "$DF2/excluded"; sed -i 's/"entities":\[\]/"entities":[{"source_id":"machine-1"}]/' "$DF2/excluded/after.json"; cp "$DF2/excluded/after.json" "$DF2/excluded/second.json"
refuses 'a machine prompt filed as a fact' day-becomes-facts "$DF2/excluded" 'excluded message'
copy "$DF2/good" "$DF2/routine-failed"; sed -i 's/"exit":0/"exit":1/' "$DF2/routine-failed/routine.json"
refuses 'a failed remembered-facts routine' day-becomes-facts "$DF2/routine-failed" 'successful 03:40'

section 'Hermes update rollback'
HU=$TMP/hu
hermes_good() {
  local f=$1
  rm -rf "$f"; mkdir -p "$f"
  printf '[{"version":"1.0.0","healthy":true,"age_days":14},{"version":"1.1.0","healthy":true,"age_days":8},{"version":"1.2.0","healthy":false,"age_days":7},{"version":"1.3.0","healthy":true,"age_days":0}]\n' >"$f/releases.json"
  printf '[{"attempt":"1.1.0","version":"1.1.0","commit":"good-commit","chat":true,"failure_bell":false},{"attempt":"1.2.0","failed_check":"Hermes cron","version":"1.1.0","commit":"good-commit","restarts":2,"chat":true},{"version":"1.1.0","commit":"good-commit","attempted":false,"notification_count":1}]\n' >"$f/nights.json"
  printf '[{"version":"1.2.0","pending":true}]\n' >"$f/notifications.json"
  printf 'fixture releases are local\n' >"$f/fixture.log"
}
hermes_good "$HU/good"
passes 'the good release stays, broken release rolls back, and a recent release stays put' hermes-update-rollback "$HU/good" 'kept 1.1.0'
copy "$HU/good" "$HU/no-rollback"; sed -i 's/"version":"1.1.0","commit":"good-commit","restarts":2/"version":"1.2.0","commit":"good-commit","restarts":2/' "$HU/no-rollback/nights.json"
refuses 'a broken release left checked out' hermes-update-rollback "$HU/no-rollback" 'not restored to the exact'
copy "$HU/good" "$HU/chat-failed"; sed -i '0,/"chat":true/s//"chat":false/' "$HU/chat-failed/nights.json"
refuses 'a good release whose chat failed' hermes-update-rollback "$HU/chat-failed" 'working chat'
copy "$HU/good" "$HU/no-restart"; sed -i 's/"restarts":2/"restarts":1/' "$HU/no-restart/nights.json"
refuses 'a rollback with no second gateway restart' hermes-update-rollback "$HU/no-restart" 'not restored to the exact'
copy "$HU/good" "$HU/wrong-check"; sed -i 's/Hermes cron/Godspeed plugins/' "$HU/wrong-check/nights.json"
refuses 'a rollback with the wrong failed check' hermes-update-rollback "$HU/wrong-check" 'not restored to the exact'
copy "$HU/good" "$HU/two-bells"; printf '[{"version":"1.2.0"},{"version":"1.2.0"}]\n' >"$HU/two-bells/notifications.json"
refuses 'two update failure notifications' hermes-update-rollback "$HU/two-bells" 'exactly one pending bell'
copy "$HU/good" "$HU/recent-taken"; sed -i 's/"attempted":false/"attempted":true/' "$HU/recent-taken/nights.json"
refuses 'a same-day release taken' hermes-update-rollback "$HU/recent-taken" 'same-day 1.3.0 release was taken'
HU_MIXED=$HU/mixed
mkdir -p "$HU_MIXED/state" "$HU_MIXED/releases/bin"
printf '{"last":{"reason":"Hermes cron"}}\n' >"$HU_MIXED/state/hermes-update.json"
printf 'update 1.2.0\ngateway restart 1.2.0\n' >"$HU_MIXED/fixture.log"
printf '{"data":[{"id":"hermes-update-1.2.0","status":"pending"},{"id":"routine-setup-failures","status":"pending"}]}\n' >"$HU_MIXED/notifications.json"
printf '#!/bin/sh\nprintf "1.1.0\\n"\n' >"$HU_MIXED/releases/bin/hermes"
chmod +x "$HU_MIXED/releases/bin/hermes"
git -C "$HU_MIXED/releases" init -q
git -C "$HU_MIXED/releases" -c user.name=fixture -c user.email=fixture@example.invalid commit --allow-empty -qm fixture
# The serializer is embedded in the scenario, so run that exact program without an installation.
awk '/\$NODE" - "\$STATE\/hermes-update\.json" "\$EVIDENCE\/releases" "\$EVIDENCE\/\$label-notifications\.json"/{serializer=1} serializer&&/^const fs=require/{body=1} body&&/^NODE$/{exit} body{print}' \
  "$ROOT/scenarios/hermes-update-rollback.sh" >"$HU_MIXED/snapshot.cjs"
if [ -s "$HU_MIXED/snapshot.cjs" ] \
  && node "$HU_MIXED/snapshot.cjs" "$HU_MIXED/state/hermes-update.json" "$HU_MIXED/releases" "$HU_MIXED/notifications.json" \
    "$HU_MIXED/fixture.log" 1.2.0 mixed >"$HU_MIXED/mixed.json" \
  && node -e 'const n=require("fs").readFileSync(process.argv[1],"utf8"),snapshot=JSON.parse(n);if(snapshot.failure_bell!==true||snapshot.notification_count!==1||snapshot.notifications.length!==1||snapshot.notifications[0].version!=="1.2.0"||snapshot.notifications[0].pending!==true)process.exit(1);' \
    "$HU_MIXED/mixed.json"; then
  ok 'the Hermes snapshot ignores an unrelated routine-setup notice'
else
  bad 'the Hermes snapshot does not keep only its update notice'
fi

# The two local fixtures are useful without an installation. Their logs must never contain keys.
HF=$TMP/hevy-fixture; mkdir -p "$HF"; : >"$HF/log"
HF_KEY=2f0bc41a-5e20-4d03-82c7-b97f8d3f5416
GODSPEED_HEVY_FIXTURE_KEY=$HF_KEY node "$ROOT/scenarios/hevy-fixture.mjs" --state "$HF/state" --log "$HF/log" >"$HF/port" & HF_PID=$!
for _ in $(seq 1 20); do [ -s "$HF/port" ] && break; sleep 0.1; done
HF_PORT=$(cat "$HF/port")
HF_BAD=$(curl -s -o /dev/null -w '%{http_code}' -H 'api-key: 00000000-0000-4000-8000-000000000001' "http://127.0.0.1:$HF_PORT/v1/workouts")
HF_GOOD=$(curl -s -H "api-key: $HF_KEY" "http://127.0.0.1:$HF_PORT/v1/workouts")
node "$ROOT/scenarios/hevy-fixture.mjs" --state "$HF/state" --log "$HF/log" --mutate
HF_EVENTS=$(curl -s -H "api-key: $HF_KEY" "http://127.0.0.1:$HF_PORT/v1/workouts/events")
kill "$HF_PID" 2>/dev/null || true
if [ "$HF_BAD" = 401 ] && grep -q 'harbor-strength' <<<"$HF_GOOD" && grep -q 'canal-pull' <<<"$HF_EVENTS" && ! grep -q "$HF_KEY" "$HF/log"; then ok 'the local Hevy fixture accepts its run key, refuses the fixed key, changes and redacts'; else bad 'the local Hevy fixture does not keep its run key private'; fi
HFD=$TMP/hermes-fixture
HFD_LOG=$TMP/hermes-fixture.log
HFD_BACKUP=$TMP/hermes-pre-update.zip
if node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD" >/dev/null \
  && [ -z "$(git -C "$HFD" status --porcelain)" ] \
  && node --input-type=module -e "import {pathToFileURL} from 'node:url';const {officialHermesRemote}=await import(pathToFileURL(process.argv[1]).href);process.exit(officialHermesRemote(process.argv[2])?0:1)" "$ROOT/notebook/core/hermes-update.mjs" "$(git -C "$HFD" remote get-url origin)" \
  && [ "$(git -C "$HFD" tag | wc -l | tr -d '[:space:]')" = 4 ] \
  && [ "$(HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" --version)" = 1.0.0 ] \
  && [ "$(HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" update --check)" = 1.1.0 ] \
  && HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" backup --output "$HFD_BACKUP" --keep 0 \
  && [ -f "$HFD_BACKUP" ] \
  && HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" update --no-backup --yes \
  && [ "$(git -C "$HFD" describe --exact-match --tags HEAD)" = v1.1.0 ] \
  && HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" plugins doctor "$HFD/plugins/godspeed-coach" --ci \
  && node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD" --reveal 1.2.0 >/dev/null \
  && HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" update --no-backup --yes \
  && [ "$(git -C "$HFD" describe --exact-match --tags HEAD)" = v1.2.0 ] \
  && ! HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" cron list >/dev/null 2>&1 \
  && git -C "$HFD" checkout -q v1.1.0 \
  && HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" import "$HFD_BACKUP" --force \
  && HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" pm install \
  && node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD" --reveal 1.1.0 >/dev/null \
  && HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" update --backup \
  && [ "$(git -C "$HFD" describe --exact-match --tags HEAD)" = v1.1.0 ] \
  && HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" cron list >/dev/null \
  && [ "$(HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" chat)" = 'Scenario answer' ] \
  && node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD" --reveal 1.3.0 >/dev/null \
  && [ "$(HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" update --check)" = 1.3.0 ] \
  && [ "$(node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD" --metadata)" = '[{"version":"1.0.0","healthy":true,"age_days":19},{"version":"1.1.0","healthy":true,"age_days":10},{"version":"1.2.0","healthy":false,"age_days":9},{"version":"1.3.0","healthy":true,"age_days":0}]' ] \
  && grep -qx 'import 1.1.0' "$HFD_LOG" \
  && grep -qx 'pm-install 1.1.0' "$HFD_LOG" \
  && grep -qx 'plugins-doctor 1.1.0' "$HFD_LOG" \
  && ! grep -qE 'key|token|secret' "$HFD_LOG"; then
  ok 'the local Hermes fixture versions, backs up, checks, breaks, restores, answers, reveals and redacts'
else
  bad 'the local Hermes fixture does not control its local releases and harmless command'
fi
HFD_STATE=$HFD/.fixture-state.json
HFD_MISSING=$TMP/hermes-fixture-state
HFD_OUTPUT=$TMP/hermes-fixture-missing-state.out
if mv "$HFD_STATE" "$HFD_MISSING" \
  && ! HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" update --check >"$HFD_OUTPUT" 2>&1 \
  && ! HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" update --no-backup --yes >>"$HFD_OUTPUT" 2>&1 \
  && ! HERMES_FIXTURE_LOG=$HFD_LOG "$HFD/bin/hermes" update --backup >>"$HFD_OUTPUT" 2>&1 \
  && ! grep -q '1\.1\.0' "$HFD_OUTPUT" \
  && mv "$HFD_MISSING" "$HFD_STATE"; then
  ok 'the local Hermes fixture refuses every state-dependent update without fabricating a release'
else
  mv "$HFD_MISSING" "$HFD_STATE" 2>/dev/null || true
  bad 'the local Hermes fixture fabricates a release when its state is missing'
fi
HFD_URL_FILE=$TMP/hermes-fixture-url
node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD" --serve >"$HFD_URL_FILE" 2>/dev/null &
HFD_PID=$!
for _ in $(seq 1 20); do [ -s "$HFD_URL_FILE" ] && break; sleep 0.1; done
HFD_URL=$(cat "$HFD_URL_FILE" 2>/dev/null || true)
HFD_ALL=$(curl -fsS "$HFD_URL" 2>/dev/null || true)
node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD" --reveal 1.2.0 >/dev/null
HFD_REVEALED=$(curl -fsS "$HFD_URL" 2>/dev/null || true)
kill "$HFD_PID" 2>/dev/null || true
if [ "$HFD_ALL" = '[{"tag_name":"v1.0.0","published_at":"2026-10-20T00:00:00Z","prerelease":false,"draft":false},{"tag_name":"v1.1.0","published_at":"2026-10-29T00:00:00Z","prerelease":false,"draft":false},{"tag_name":"v1.2.0","published_at":"2026-10-30T00:00:00Z","prerelease":false,"draft":false},{"tag_name":"v1.3.0","published_at":"2026-11-07T20:00:00Z","prerelease":false,"draft":false}]' ] \
  && [ "$HFD_REVEALED" = '[{"tag_name":"v1.0.0","published_at":"2026-10-20T00:00:00Z","prerelease":false,"draft":false},{"tag_name":"v1.1.0","published_at":"2026-10-29T00:00:00Z","prerelease":false,"draft":false},{"tag_name":"v1.2.0","published_at":"2026-10-30T00:00:00Z","prerelease":false,"draft":false}]' ]; then
  ok 'the local Hermes fixture serves only its revealed releases on loopback'
else
  bad 'the local Hermes fixture does not serve its revealed releases on loopback'
fi
HRC=$TMP/hermes-release-cleanup
mkdir -p "$HRC/bin" "$HRC/user" "$HRC/machine"
printf '%s\n' '#!/bin/sh' 'if [ -e "$HERMES_RELEASE_CLEANUP_ROOT/user/scenario-hermes-releases.conf" ] || [ -e "$HERMES_RELEASE_CLEANUP_ROOT/machine/scenario-hermes-releases.conf" ]; then exit 1; fi' 'printf "%s\\n" "$*" >> "$HERMES_RELEASE_CLEANUP_LOG"' >"$HRC/bin/systemctl"
printf '%s\n' '#!/bin/sh' 'exec "$@"' >"$HRC/bin/sudo"
chmod +x "$HRC/bin/systemctl" "$HRC/bin/sudo"
if ROOT="$ROOT" HRC="$HRC" HERMES_RELEASE_CLEANUP_ROOT="$HRC" HERMES_RELEASE_CLEANUP_LOG="$HRC/systemctl.log" PATH="$HRC/bin:$PATH" bash -c '
  source "$ROOT/scenarios/hermes-update-rollback.sh"
  for manager in user machine; do
    source_file="$HRC/$manager/scenario-hermes-releases.conf"
    : >"$source_file"
    sleep 60 & pid=$!
    release_fixture_pid=$pid
    release_source_manager=$manager
    release_source_dropin=$source_file
    release_source_unit=godspeed-integrated-notebook.service
    cleanup_release_source
    [ ! -e "$source_file" ] && ! kill -0 "$pid" 2>/dev/null
  done
'; then
  if [ ! -e "$HRC/user/scenario-hermes-releases.conf" ] && [ ! -e "$HRC/machine/scenario-hermes-releases.conf" ] \
    && [ "$(grep -cx -- '--user daemon-reload' "$HRC/systemctl.log")" = 1 ] \
    && [ "$(grep -cx -- '--user restart godspeed-integrated-notebook.service' "$HRC/systemctl.log")" = 1 ] \
    && [ "$(grep -cx -- 'daemon-reload' "$HRC/systemctl.log")" = 1 ] \
    && [ "$(grep -cx -- 'restart godspeed-integrated-notebook.service' "$HRC/systemctl.log")" = 1 ]; then
    ok 'the Hermes release fixture and both temporary service overrides are removed before the service restarts'
  else
    bad 'the Hermes release-source cleanup does not reload and restart both service routes'
  fi
else
  bad 'the Hermes release-source cleanup cannot remove both temporary service routes'
fi
HRC_FAILURE=$TMP/hermes-release-cleanup-failure
mkdir -p "$HRC_FAILURE/bin" "$HRC_FAILURE/home"
printf '%s\n' '#!/bin/sh' 'case "$*" in' '  "--user cat godspeed-integrated-notebook.service") exit 0 ;;' '  "--user daemon-reload") [ ! -e "$HERMES_RELEASE_FAILURE_READY" ] && exit 0 ;;' '  "--user restart godspeed-integrated-notebook.service") if [ ! -e "$HERMES_RELEASE_FAILURE_READY" ]; then : >"$HERMES_RELEASE_FAILURE_READY"; exit 0; fi ;;' 'esac' 'if [ -e "$HERMES_RELEASE_FAILURE_DROPIN" ]; then exit 1; fi' 'printf "%s\\n" "$*" >> "$HERMES_RELEASE_FAILURE_LOG"' >"$HRC_FAILURE/bin/systemctl"
printf '%s\n' '#!/bin/sh' 'exec "$@"' >"$HRC_FAILURE/bin/sudo"
chmod +x "$HRC_FAILURE/bin/systemctl" "$HRC_FAILURE/bin/sudo"
if ROOT="$ROOT" HRC_FAILURE="$HRC_FAILURE" HERMES_RELEASE_FAILURE_DROPIN="$HRC_FAILURE/home/.config/systemd/user/godspeed-integrated-notebook.service.d/scenario-hermes-releases.conf" HERMES_RELEASE_FAILURE_LOG="$HRC_FAILURE/systemctl.log" HERMES_RELEASE_FAILURE_PID="$HRC_FAILURE/fixture.pid" HERMES_RELEASE_FAILURE_READY="$HRC_FAILURE/ready" GODSPEED_SCENARIO_ROOT="$HRC_FAILURE/root" GODSPEED_SCENARIO_WORK="$HRC_FAILURE/work" HOME="$HRC_FAILURE/home" PATH="$HRC_FAILURE/bin:$PATH" bash -c '
  source "$ROOT/scenarios/hermes-update-rollback.sh"
  scenario_arguments test-stage
  install_the_stage_line() { :; }
  need_node() { NODE=$(command -v node); }
  notebook_is_up() { :; }
  install_fixture_hermes() { :; }
  record_releases() { :; }
  run_night() { fail "the forced post-setup failure"; }
  kill() { printf "%s\\n" "$1" >"$HERMES_RELEASE_FAILURE_PID"; command kill "$@"; }
  act
' >"$HRC_FAILURE/scenario.out" 2>&1; then
  bad 'a Hermes post-setup failure exits after removing its temporary release source'
elif [ ! -e "$HRC_FAILURE/home/.config/systemd/user/godspeed-integrated-notebook.service.d/scenario-hermes-releases.conf" ] \
  && [ -s "$HRC_FAILURE/fixture.pid" ] \
  && ! kill -0 "$(cat "$HRC_FAILURE/fixture.pid")" 2>/dev/null \
  && grep -Fqx 'FAIL hermes-update-rollback: the forced post-setup failure' "$HRC_FAILURE/scenario.out" \
  && [ "$(grep -cx -- '--user daemon-reload' "$HRC_FAILURE/systemctl.log")" = 1 ] \
  && [ "$(grep -cx -- '--user restart godspeed-integrated-notebook.service' "$HRC_FAILURE/systemctl.log")" = 1 ]; then
  ok 'a Hermes post-setup failure removes its temporary release source before restarting the service'
else
  bad 'a Hermes post-setup failure leaves its temporary release source or skips service restoration'
fi
HFD_RELATIVE=hermes-fixture-relative
if (
  cd "$TMP"
  node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD_RELATIVE" >/dev/null \
    && node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD_RELATIVE" --reveal 1.2.0 >/dev/null \
    && (cd "$HFD_RELATIVE" && ./bin/hermes update --no-backup --yes) \
    && [ "$(git -C "$HFD_RELATIVE" describe --exact-match --tags HEAD)" = v1.2.0 ]
); then
  ok 'the local Hermes fixture applies a revealed release from a relative path'
else
  bad 'the local Hermes fixture does not apply a revealed release from a relative path'
fi
HFD_QUOTED="$TMP/hermes-fixture's"
if node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD_QUOTED" >/dev/null \
  && "$HFD_QUOTED/bin/hermes" update --no-backup --yes \
  && [ "$(git -C "$HFD_QUOTED" describe --exact-match --tags HEAD)" = v1.1.0 ]; then
  ok 'the local Hermes fixture applies a release from an apostrophe-bearing path'
else
  bad 'the local Hermes fixture does not apply a release from an apostrophe-bearing path'
fi
HFD_LINK=$TMP/hermes-fixture-link
ln -s "$HFD" "$HFD_LINK"
if node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD_LINK" --reveal 1.2.0 >/dev/null \
  && [ "$("$HFD_LINK/bin/hermes" update --check)" = 1.2.0 ] \
  && "$HFD_LINK/bin/hermes" update --no-backup --yes \
  && [ "$(git -C "$HFD" describe --exact-match --tags HEAD)" = v1.2.0 ] \
  && git -C "$HFD" checkout -q v1.0.0 \
  && node "$ROOT/scenarios/hermes-update-fixture.mjs" --dir "$HFD_LINK" --reveal 1.3.0 >/dev/null \
  && "$HFD_LINK/bin/hermes" update --backup \
  && [ "$(git -C "$HFD" describe --exact-match --tags HEAD)" = v1.3.0 ]; then
  ok 'the local Hermes fixture keeps revealed releases through a symlink'
else
  bad 'the local Hermes fixture loses its revealed release through a symlink'
fi

# ==================================================================== held-by-a-claim (#282)
section 'held-by-a-claim'
HB=$TMP/held
HB_CLAIM=the-book--interview-stance--2026-11-19
HB_INT="Answer Podcast X's interview invitation about the book"
HB_NOTE='Send the launch note to Jane Doe'
held_work() { # <held_by of the interview step>
  printf '[{"id":"W-20261119-01","KEY":"apply-answer-interview","held_by":"%s"},{"id":"W-20261119-02","KEY":"apply-launch-note","held_by":""}]\n' "$1"
}
held_good() {
  rm -rf "$1"; mkdir -p "$1"
  printf '%s: postponed interview touching the-book, until the-book--status--2026-09-01 ends\n' "$HB_CLAIM" >"$1/hold.txt"
  printf '%s: postponed, steps: interview, touching the-book; the person said "not yet"; until the-book--status--2026-09-01: still current\n' "$HB_CLAIM" >"$1/day1-holds.txt"
  printf 'HELD 1: %s (held by %s)\n\n### 2. %s\nTOUCHES: jane-doe\n' "$HB_INT" "$HB_CLAIM" "$HB_NOTE" >"$1/day1-moves.md"
  printf 'held by %s: postponed\n\n### 1. %s\n' "$HB_CLAIM" "$HB_INT" >"$1/day1-held.md"
  printf '# Decision\n\n## For you today\nship-list card: 1. (held back: you postponed this, %s); 2. %s\n' "$HB_CLAIM" "$HB_NOTE" >"$1/day1-decision.md"
  printf 'held: move 1 "%s" by %s\nheld: W-20261119-01 "%s" by %s\ndecided 2026-11-20: decision.md\n' "$HB_INT" "$HB_CLAIM" "$HB_INT" "$HB_CLAIM" >"$1/day1-decide.txt"
  held_work "$HB_CLAIM" >"$1/day1-work.json"
  printf 'nothing is held\n' >"$1/day2-holds.txt"
  printf '### 1. %s\nTOUCHES: the-book\n\n### 2. %s\nTOUCHES: jane-doe\n' "$HB_INT" "$HB_NOTE" >"$1/day2-moves.md"
  printf '# Decision\n\n## For you today\nship-list card: 1. %s; 2. %s\n' "$HB_INT" "$HB_NOTE" >"$1/day2-decision.md"
  printf 'decided 2026-11-21: decision.md\n' >"$1/day2-decide.txt"
  held_work '' >"$1/day2-work.json"
}
held_good "$HB/good"
passes 'a postponed step held on day 1 and back once its condition ended' held-by-a-claim "$HB/good" 'came back on 2026-11-21'
copy "$HB/good" "$HB/day1-shows"; printf '### 1. %s\nTOUCHES: the-book\n\n### 2. %s\n' "$HB_INT" "$HB_NOTE" >"$HB/day1-shows/day1-moves.md"
refuses 'day 1 still proposes the postponed interview' held-by-a-claim "$HB/day1-shows" 'still proposes the interview'
copy "$HB/good" "$HB/day1-card"; printf '# Decision\n\n## For you today\nship-list card: 1. %s\n' "$HB_INT" >"$HB/day1-card/day1-decision.md"
refuses 'day 1 card still asks about the interview' held-by-a-claim "$HB/day1-card" "card still asks about the interview"
copy "$HB/good" "$HB/no-claim-in-log"; printf 'held: move 1 "%s"\ndecided 2026-11-20: decision.md\n' "$HB_INT" >"$HB/no-claim-in-log/day1-decide.txt"
refuses 'a decision output that never names the claim' held-by-a-claim "$HB/no-claim-in-log" 'does not name the claim that held the interview move'
copy "$HB/good" "$HB/card-not-held"; held_work '' >"$HB/card-not-held/day1-work.json"
refuses 'a carried step the register does not list as held' held-by-a-claim "$HB/card-not-held" 'lists the interview step as held by []'
copy "$HB/good" "$HB/no-jane"; printf 'HELD 1: %s (held by %s)\n' "$HB_INT" "$HB_CLAIM" >"$HB/no-jane/day1-moves.md"
refuses 'the Jane Doe move held too' held-by-a-claim "$HB/no-jane" 'Jane Doe move is missing on day 1'
copy "$HB/good" "$HB/card-wiped"; printf '# Decision\n\n## For you today\nNothing today: the card is held back.\n' >"$HB/card-wiped/day1-decision.md"
refuses 'a day 1 card that lost the Jane Doe line' held-by-a-claim "$HB/card-wiped" "card lost the Jane Doe line"
copy "$HB/good" "$HB/day2-held"; cp "$HB/good/day1-moves.md" "$HB/day2-held/day2-moves.md"
refuses 'day 2 still holds the interview back' held-by-a-claim "$HB/day2-held" 'still holds the interview move back'
copy "$HB/good" "$HB/day2-log"; printf 'held: W-20261119-01 "%s" by %s\ndecided 2026-11-21: decision.md\n' "$HB_INT" "$HB_CLAIM" >"$HB/day2-log/day2-decide.txt"
refuses 'day 2 output still holds a step' held-by-a-claim "$HB/day2-log" 'day 2 still holds a step'
copy "$HB/good" "$HB/no-hold"; printf 'ERROR: --until names no claim in world/claims/\n' >"$HB/no-hold/hold.txt"
refuses 'a hold mc-holds never wrote' held-by-a-claim "$HB/no-hold" 'wrote no claim'
copy "$HB/good" "$HB/wrong-hold"; sed -i "s/$HB_CLAIM/${HB_CLAIM}-other/g" "$HB/wrong-hold/hold.txt" "$HB/wrong-hold/day1-holds.txt" "$HB/wrong-hold/day1-decide.txt" "$HB/wrong-hold/day1-work.json"
refuses 'a different claim reported and used throughout day 1' held-by-a-claim "$HB/wrong-hold" 'wrote no claim'
copy "$HB/good" "$HB/hold-not-persisted"; printf 'nothing is held\n' >"$HB/hold-not-persisted/day1-holds.txt"
refuses 'the reported claim missing from the persisted holds' held-by-a-claim "$HB/hold-not-persisted" 'does not name the hold'
copy "$HB/good" "$HB/wrong-persisted-hold"; sed -i "s/$HB_CLAIM/other-$HB_CLAIM/" "$HB/wrong-persisted-hold/day1-holds.txt"
refuses 'a persisted hold with a different ID containing the expected ID' held-by-a-claim "$HB/wrong-persisted-hold" 'does not name the hold'
copy "$HB/good" "$HB/wrong-move-claim"; sed -i "/^held: move /s/$HB_CLAIM/${HB_CLAIM}-other/" "$HB/wrong-move-claim/day1-decide.txt"
refuses 'a move held by a different claim starting with the expected ID' held-by-a-claim "$HB/wrong-move-claim" 'does not name the claim that held the interview move'
copy "$HB/good" "$HB/wrong-step-claim"; sed -i "/^held: W-/s/$HB_CLAIM/${HB_CLAIM}-other/" "$HB/wrong-step-claim/day1-decide.txt"
refuses 'a carried step logged with a different claim starting with the expected ID' held-by-a-claim "$HB/wrong-step-claim" 'does not name the claim that held the carried step'
copy "$HB/good" "$HB/wrong-register-claim"; held_work "${HB_CLAIM}-other" >"$HB/wrong-register-claim/day1-work.json"
refuses 'a different claim in the day 1 work register' held-by-a-claim "$HB/wrong-register-claim" "held by [$HB_CLAIM-other]"
copy "$HB/good" "$HB/day2-register-held"; held_work "$HB_CLAIM" >"$HB/day2-register-held/day2-work.json"
refuses 'the register still holds the carried step on day 2' held-by-a-claim "$HB/day2-register-held" 'register still lists the interview step as held'
copy "$HB/good" "$HB/day2-register-missing"; printf '[]\n' >"$HB/day2-register-missing/day2-work.json"
refuses 'the carried step disappears from the register on day 2' held-by-a-claim "$HB/day2-register-missing" 'register has no interview step'
copy "$HB/good" "$HB/day2-register-replaced"
sed -i 's/W-20261119-01/W-20261121-01/' "$HB/day2-register-replaced/day2-work.json"
refuses 'a replacement with the same key on day 2' held-by-a-claim "$HB/day2-register-replaced" 'day 2 register replaced interview step W-20261119-01 with W-20261121-01'

# ============================================== media-travels (2.0.0-beta.24, item 3, #57)
PIC=1111111111111111111111111111111111111111111111111111111111111111
PDFSHA=2222222222222222222222222222222222222222222222222222222222222222
BIG=3333333333333333333333333333333333333333333333333333333333333333
BIGPDF=4444444444444444444444444444444444444444444444444444444444444444
media_travels_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  printf '%s\n' "$OLD_COMMIT" >"$folder/a-version-before"
  printf '%s\n' "$NEW_COMMIT" >"$folder/a-version-after"
  printf '%s\n' "$NEW_COMMIT" >"$folder/b-version"
  printf '%s\n' "$PIC" >"$folder/picture-sha"
  printf '%s\n' "$PDFSHA" >"$folder/pdf-sha"
  printf '%s\n' "$BIG" >"$folder/large-picture-sha"
  printf '%s\n' "$BIGPDF" >"$folder/large-pdf-sha"
  : >"$folder/a-carried-before-update.txt"
  printf '%s.mapping.json\n%s.mapping.json\n%s.pdf\n%s.png\n' x y "$PDFSHA" "$PIC" >"$folder/a-carried-after-update.txt"
  printf '{"data":[{"path":"user/44444444-4444-4444-8444-444444444444.png","size":78643268},{"path":"user/55555555-5555-4555-8555-555555555555.pdf","size":78643232}]}\n' >"$folder/a-kept-here.json"
  cp "$folder/a-carried-after-update.txt" "$folder/b-carried.txt"
  printf '200\n' >"$folder/b-picture.status"; printf '%s\n' "$PIC" >"$folder/b-picture.sha"
  printf '200\n' >"$folder/b-pdf.status"; printf '%s\n' "$PDFSHA" >"$folder/b-pdf.sha"
  printf '404\n' >"$folder/b-large-picture.status"
  printf '404\n' >"$folder/b-large-pdf.status"
  printf '{"data":{"user/44444444-4444-4444-8444-444444444444.png":"kept_elsewhere","user/55555555-5555-4555-8555-555555555555.pdf":"kept_elsewhere"}}\n' >"$folder/b-large-presence.json"
  printf '200\n' >"$folder/b-remove.status"
  printf '404\n' >"$folder/a-picture-after-removal.status"
  printf 'x.png\n' | sed "s/x/$PIC/" >"$folder/a-media-root-after-removal.txt"
}
section media-travels
M=$TMP/media-travels
media_travels_good "$M/good"
passes "a picture and a PDF that travel through the copy to a fresh install" media-travels "$M/good" "served by a fresh install"
refuses "a run that kept nothing at all" media-travels "$M/never-written" "there is nothing at"
copy "$M/good" "$M/no-move"; cp "$M/good/a-version-before" "$M/no-move/a-version-after"
refuses "a first computer that never updated" media-travels "$M/no-move" "runs the same commit"
copy "$M/good" "$M/had-carried"; printf '%s.png\n' "$PIC" >"$M/had-carried/a-carried-before-update.txt"
refuses "a first computer that carried media before the update" media-travels "$M/had-carried" "had nothing to carry"
copy "$M/good" "$M/not-carried"; printf '%s.pdf\n' "$PDFSHA" >"$M/not-carried/a-carried-after-update.txt"
refuses "a first start that did not carry the picture" media-travels "$M/not-carried" "did not carry the picture"
copy "$M/good" "$M/big-carried"; printf '%s.png\n%s.pdf\n%s.png\n' "$PIC" "$PDFSHA" "$BIG" >"$M/big-carried/a-carried-after-update.txt"
refuses "a file over 50 MB that was carried" media-travels "$M/big-carried" "GitHub refuses a file that large"
copy "$M/good" "$M/not-kept"; printf '{"data":[]}\n' >"$M/not-kept/a-kept-here.json"
refuses "a large file the library does not mark" media-travels "$M/not-kept" "kept on this computer only"
copy "$M/good" "$M/b-missing"; printf '404\n' >"$M/b-missing/b-picture.status"
refuses "a second computer that cannot serve the picture" media-travels "$M/b-missing" "for the picture"
copy "$M/good" "$M/b-other-bytes"; printf '%s\n' "$BIG" >"$M/b-other-bytes/b-pdf.sha"
refuses "a second computer that serves other bytes for the PDF" media-travels "$M/b-other-bytes" "different bytes for the PDF"
copy "$M/good" "$M/b-large"; printf '200\n' >"$M/b-large/b-large-picture.status"
refuses "a second computer that serves the large file" media-travels "$M/b-large" "serves the file over 50 MB"
copy "$M/good" "$M/b-large-presence-missing"; printf '{"data":{"user/44444444-4444-4444-8444-444444444444.png":"kept_elsewhere"}}\n' >"$M/b-large-presence-missing/b-large-presence.json"
refuses "a second computer with no classification for the large PDF" media-travels "$M/b-large-presence-missing" "did not classify both large files"
copy "$M/good" "$M/b-large-presence-wrong"; printf '{"data":{"user/44444444-4444-4444-8444-444444444444.png":"kept_elsewhere","user/55555555-5555-4555-8555-555555555555.pdf":"unavailable"}}\n' >"$M/b-large-presence-wrong/b-large-presence.json"
refuses "a second computer with the wrong classification for the large PDF" media-travels "$M/b-large-presence-wrong" "did not classify both large files"
copy "$M/good" "$M/removal-lost"; printf '200\n' >"$M/removal-lost/a-picture-after-removal.status"
refuses "a removal that never reached the first computer" media-travels "$M/removal-lost" "not 404"
copy "$M/good" "$M/bytes-deleted"; : >"$M/bytes-deleted/a-media-root-after-removal.txt"
refuses "a removal that deleted the first computer's own bytes" media-travels "$M/bytes-deleted" "lost the picture's bytes"

# ================================================= established daily trust (2.0.0-beta.28, item 2, #279)
section established-daily-trust
EDT=$TMP/established-daily-trust
mkdir -p "$EDT/good"
printf 'attempted\n' >"$EDT/good/incomplete-status.txt"
printf 'verified\n' >"$EDT/good/complete-status.txt"
printf 'UNVERIFIED content review: third candidate: Cedar\n' >"$EDT/good/incomplete-card.txt"
printf 'the third candidate is absent\n' >"$EDT/good/incomplete-run.txt"
printf 'all three candidates are present\n' >"$EDT/good/complete-run.txt"
printf '{}\n' >"$EDT/good/brief-run.json"
printf 'Atlas proposal and River proposal are waiting.\n' >"$EDT/good/brief-note.txt"
passes 'an established workspace rejects weak content and briefs only live proposals' established-daily-trust "$EDT/good" 'briefed only the two live proposals'
copy "$EDT/good" "$EDT/weak-verified"; printf 'verified\n' >"$EDT/weak-verified/incomplete-status.txt"
refuses 'a shape-only result called verified' established-daily-trust "$EDT/weak-verified" 'incomplete result was called verified'
copy "$EDT/good" "$EDT/stale-brief"; printf 'Atlas proposal, River proposal, and Old three.\n' >"$EDT/stale-brief/brief-note.txt"
refuses 'a briefing that repeats a historical proposal' established-daily-trust "$EDT/stale-brief" 'historical approval list'

# ============================================================ telegram-stickers
# What reached the stand-in Telegram, in order, per case, plus the language plugin's own log.
telegram_stickers_good() { # <folder>
  local folder=$1
  mkdir -p "$folder"
  cat >"$folder/turns.json" <<'JSON'
{
 "sticker-en": {"delivered": true, "sent": "Done, I saved the report and moved the tests to Friday\\.", "events": [
   {"kind": "getStickerSet", "name": "speedy_by_GodspeedStickersBot"},
   {"kind": "sticker", "chat_id": "31415", "tag": "done", "emoji": "🫡", "set": "speedy_by_GodspeedStickersBot"},
   {"kind": "text", "chat_id": "31415", "text": "Done, I saved the report and moved the tests to Friday\\."}]},
 "sticker-de-draft": {"delivered": true, "sent": "All right, I have saved the entry\\. What does done look like?", "events": [
   {"kind": "sticker", "chat_id": "31415", "tag": "done", "emoji": "🫡", "set": "speedy_by_GodspeedStickersBot"},
   {"kind": "text", "chat_id": "31415", "text": "All right, I have saved the entry\\. What does done look like?"}]},
 "no-tag": {"delivered": true, "sent": "Saved. The tests are moved to Friday.", "events": [
   {"kind": "text", "chat_id": "31415", "text": "Saved\\. The tests are moved to Friday\\."}]},
 "steps-run-twice": {"delivered": true, "sent": "You are welcome, the report is saved.", "events": [
   {"kind": "sticker", "chat_id": "31415", "tag": "thanks", "emoji": "🙏", "set": "speedy_by_GodspeedStickersBot"},
   {"kind": "text", "chat_id": "31415", "text": "You are welcome, the report is saved\\."}]},
 "waiting-question": {"delivered": true, "events": [
   {"kind": "getStickerSet", "name": "speedy_by_GodspeedStickersBot"},
   {"kind": "sticker", "chat_id": "31415", "tag": "copy", "emoji": "📡", "set": "speedy_by_GodspeedStickersBot", "silent": true},
   {"kind": "text", "chat_id": "31415", "text": "Shall I send the finished report to Anna today?", "buttons": ["Yes", "No"]}]},
 "waiting-question-again": {"delivered": true, "events": [
   {"kind": "text", "chat_id": "31415", "text": "Shall I also move the tests to Friday?", "buttons": ["Yes", "No"]}]},
 "morning-brief": {"delivered": true, "kept": "Good morning. The report is finished and the tests move to Friday.\n\nOne thing needs your yes today.", "events": [
   {"kind": "text", "chat_id": "31415", "text": "Cronjob Response: Morning brief\n\\-\\-\\-\n\nGood morning\\. The report is finished and the tests move to Friday\\.\n\nOne thing needs your yes today\\."}]},
 "morning-brief-again": {"delivered": true, "kept": "Good morning. A second brief on the same day, which brings no second sticker.", "events": [
   {"kind": "text", "chat_id": "31415", "text": "Cronjob Response: Morning brief\n\\-\\-\\-\n\nGood morning\\. A second brief on the same day, which brings no second sticker\\."}]},
 "checked-morning-brief": {"fallback": false, "kept": "The fictional library opened a new reading room.", "repeat": [], "checks": [
   {"check": "source-facts", "numbers": [1,2], "health": true, "currentNews": true},
   {"check": "plain-words-and-delivery", "numbers": [1,2], "health": true, "currentNews": true}], "events": [
   {"kind": "sticker", "chat_id": "31415", "tag": "morning", "emoji": "☕", "set": "speedy_by_GodspeedStickersBot", "silent": true},
   {"kind": "text", "chat_id": "31415", "text": "The fictional library opened a new reading room\\."}]},
 "checked-morning-fallback": {"fallback": true, "kept": "There are no fresh health observations to report.\n\nNext: Tell Godspeed one goal to work on today.", "repeat": [], "checks": [
   {"check": "source-facts", "numbers": [1,2], "health": true, "currentNews": true},
   {"check": "plain-words-and-delivery", "numbers": [1,2], "health": true, "currentNews": true}], "events": [
   {"kind": "sticker", "chat_id": "31415", "tag": "morning", "emoji": "☕", "set": "speedy_by_GodspeedStickersBot", "silent": true},
   {"kind": "text", "chat_id": "31415", "text": "There are no fresh health observations to report\\.\n\nNext: Tell Godspeed one goal to work on today\\."}]},
 "checked-morning-refused": {"fallback": false, "kept": "The fictional library opened a new reading room.", "repeat": [], "checks": [
   {"check": "source-facts", "numbers": [1,2], "health": true, "currentNews": true},
   {"check": "plain-words-and-delivery", "numbers": [1,2], "health": true, "currentNews": true}], "events": [
   {"kind": "sticker", "chat_id": "31415", "tag": "morning", "emoji": "☕", "set": "speedy_by_GodspeedStickersBot", "silent": true, "message_id": 7},
   {"kind": "refused", "chat_id": "31415"},
   {"kind": "deleted", "chat_id": "31415", "message_id": 7}]},
 "recipe-brief": {"kind": "skill-brief", "declares": true, "delivered": true, "runs": [
   {"run": "exit:1", "events": [{"kind": "text", "chat_id": "31415", "text": "Cronjob failed: Morning brief \\(recipe\\)"}]},
   {"run": "[SILENT]", "events": []},
   {"run": "", "events": []},
   {"run": "Good morning. The made-up recipe brief carries the dates and one step for today.", "events": [
     {"kind": "sticker", "chat_id": "31415", "tag": "morning", "emoji": "☕", "set": "speedy_by_GodspeedStickersBot", "silent": true},
     {"kind": "text", "chat_id": "31415", "text": "Good morning\\. The made\\-up recipe brief carries the dates and one step for today\\."}]},
   {"run": "Good morning. A second recipe brief on the same day, which brings no second sticker.", "events": [
     {"kind": "text", "chat_id": "31415", "text": "Good morning\\. A second recipe brief on the same day, which brings no second sticker\\."}]}]},
 "plain-skill-job": {"kind": "skill-brief", "declares": false, "delivered": true, "runs": [
   {"run": "Your made-up weekly notes, from a job whose skill carries no brief.", "events": [
     {"kind": "text", "chat_id": "31415", "text": "Your made\\-up weekly notes, from a job whose skill carries no brief\\."}]}]},
 "sticker-refused-brief": {"kind": "skill-brief", "declares": true, "delivered": true, "runs": [
   {"run": "Good morning. Telegram refused the sticker, and this brief arrives all the same.", "events": [
     {"kind": "sticker-refused", "chat_id": "31415"},
     {"kind": "text", "chat_id": "31415", "text": "Good morning\\. Telegram refused the sticker, and this brief arrives all the same\\."}]}]},
 "_plugins": ["godspeed-coach", "godspeed-reply", "hermes-telegram-stickers"]
}
JSON
  printf 'plugins:\n  enabled: ["godspeed-reply", "hermes-telegram-stickers"]\n' >"$folder/config.yaml"
  cat >"$folder/turns-off.json" <<'JSON'
{
 "sticker-off": {"delivered": true, "events": [
   {"kind": "text", "chat_id": "31415", "text": "Done, I saved the report and moved the tests to Friday\\."}]},
 "waiting-question-off": {"delivered": true, "events": [
   {"kind": "text", "chat_id": "31415", "text": "Shall I send the finished report to Anna today?", "buttons": ["Yes", "No"]}]},
 "morning-brief-off": {"delivered": true, "events": [
   {"kind": "text", "chat_id": "31415", "text": "Good morning\\. The report is finished and the tests move to Friday\\.\n\nOne thing needs your yes today\\."}]}
}
JSON
  printf 'plugins:\n  enabled: ["godspeed-reply", "hermes-telegram-stickers"]\n  entries:\n    hermes-telegram-stickers:\n      settings:\n        set: "speedy"\n        platforms: "none"\n' >"$folder/config-off.yaml"
  printf '{"session": "s", "result": "unchanged"}\n{"session": "s", "result": "corrected"}\n{"session": "s", "result": "unchanged"}\n' >"$folder/godspeed-reply.log"
  printf 'stand-in AI\n' >"$folder/ai.txt"
}
section telegram-stickers
TS=$TMP/stickers
if telegram_stickers_good "$TS/good"; then
  passes "an English reply and a translated German draft bring the Speedy done sticker before their words, a reply without a tag none, a reply whose steps ran twice one" \
    telegram-stickers "$TS/good" "reached Telegram as the Speedy done sticker"
else
  bad "could not prepare the Telegram stickers fixture"
fi
copy "$TS/good" "$TS/tag-shown"
sed -i 's/Done, I saved the report and moved the tests to Friday\\\\\./Done, I saved the report and moved the tests to Friday. [[sticker:done]]/' "$TS/tag-shown/turns.json"
refuses "a tag that reached Telegram as text" telegram-stickers "$TS/tag-shown" "the tag reached Telegram as text"
copy "$TS/good" "$TS/no-sticker"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["sticker-en"].events = t["sticker-en"].events.filter(e => e.kind !== "sticker");
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/no-sticker/turns.json"
refuses "a reply whose tag sent no sticker" telegram-stickers "$TS/no-sticker" "0 stickers reached Telegram, not 1"
copy "$TS/good" "$TS/two-stickers"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  const e = t["steps-run-twice"].events; e.unshift(e[0]);
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/two-stickers/turns.json"
refuses "a reply whose steps ran twice and sent two stickers" telegram-stickers "$TS/two-stickers" "2 stickers reached Telegram, not 1"
copy "$TS/good" "$TS/text-first"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["sticker-en"].events.reverse();
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/text-first/turns.json"
refuses "the words arriving before the sticker" telegram-stickers "$TS/text-first" "reached Telegram before the sticker"
copy "$TS/good" "$TS/sticker-for-no-tag"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["no-tag"].events.unshift({kind: "sticker", chat_id: "31415", tag: "done", emoji: "🫡", set: "speedy_by_GodspeedStickersBot"});
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/sticker-for-no-tag/turns.json"
refuses "a reply without a tag that sent a sticker" telegram-stickers "$TS/sticker-for-no-tag" "a reply without a tag sent 1 stickers"
copy "$TS/good" "$TS/not-english"
sed -i 's/All right, I have saved the entry\\\\\. What does done look like?/Alles klar, ich habe den Eintrag gespeichert. Woran merkst du, dass es fertig ist?/; s/"sent": "All right, I have saved the entry\\\\. What does done look like?"/"sent": "Alles klar, ich habe den Eintrag gespeichert. Woran merkst du, dass es fertig ist?"/' "$TS/not-english/turns.json"
refuses "a German draft that stayed German" telegram-stickers "$TS/not-english" "was not sent in English"
copy "$TS/good" "$TS/not-enabled"
printf 'plugins:\n  enabled: ["godspeed-reply"]\n' >"$TS/not-enabled/config.yaml"
refuses "an install that never enabled the sticker plugin" telegram-stickers "$TS/not-enabled" "never enabled the sticker plugin"
copy "$TS/good" "$TS/not-loaded"
sed -i 's/, "hermes-telegram-stickers"\]$/]/' "$TS/not-loaded/turns.json"
refuses "a Hermes that never loaded the sticker plugin" telegram-stickers "$TS/not-loaded" "did not load hermes-telegram-stickers"
copy "$TS/good" "$TS/wrong-sticker"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["sticker-en"].events[1].set = "bit_by_GodspeedStickersBot";
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/wrong-sticker/turns.json"
refuses "the wrong set" telegram-stickers "$TS/wrong-sticker" "did not bring the Speedy done sticker"
copy "$TS/good" "$TS/old-evidence"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  delete t["no-tag"].events;
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/old-evidence/turns.json"
refuses "evidence from a driver that kept no events" telegram-stickers "$TS/old-evidence" "kept no events"
copy "$TS/good" "$TS/question-no-sticker"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["waiting-question"].events = t["waiting-question"].events.filter(e => e.kind !== "sticker");
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/question-no-sticker/turns.json"
refuses "a waiting step's question that came without the copy sticker" telegram-stickers "$TS/question-no-sticker" "did not reach Telegram as the copy sticker and then the question"
copy "$TS/good" "$TS/question-sticker-after"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["waiting-question"].events.reverse();
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/question-sticker-after/turns.json"
refuses "a question that came before its sticker" telegram-stickers "$TS/question-sticker-after" "did not reach Telegram as the copy sticker and then the question"
copy "$TS/good" "$TS/question-twice-sticker"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["waiting-question-again"].events.unshift({kind: "sticker", chat_id: "31415", tag: "copy", emoji: "📡", set: "speedy_by_GodspeedStickersBot", silent: true});
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/question-twice-sticker/turns.json"
refuses "a second question within ten minutes that brought a second sticker" telegram-stickers "$TS/question-twice-sticker" "brought a second sticker"
copy "$TS/good" "$TS/question-no-buttons"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["waiting-question"].events[2].buttons = [];
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/question-no-buttons/turns.json"
refuses "a question that lost its buttons" telegram-stickers "$TS/question-no-buttons" "did not carry its Yes and No buttons"
copy "$TS/good" "$TS/question-loud"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["waiting-question"].events[1].silent = false;
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/question-loud/turns.json"
refuses "a copy sticker that was not silent" telegram-stickers "$TS/question-loud" "was not sent silently"
copy "$TS/good" "$TS/brief-no-sticker"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["checked-morning-brief"].events = t["checked-morning-brief"].events.filter(e => e.kind !== "sticker");
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/brief-no-sticker/turns.json"
refuses "a confirmed morning brief that came without the morning sticker" telegram-stickers "$TS/brief-no-sticker" "the real brief lost its sources, changed in delivery, or was sent twice"
copy "$TS/good" "$TS/brief-changed"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["morning-brief"].events[0].text += " [[sticker:morning]]";
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/brief-changed/turns.json"
refuses "a morning brief with a tag in its words" telegram-stickers "$TS/brief-changed" "a tag reached Telegram as text"
copy "$TS/good" "$TS/brief-reworded"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["morning-brief"].events[0].text = "Good morning\\.";
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/brief-reworded/turns.json"
refuses "a morning brief whose words were changed" telegram-stickers "$TS/brief-reworded" "the morning brief's words were changed"
copy "$TS/good" "$TS/brief-sticker-twice"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["morning-brief-again"].events.unshift(t["checked-morning-brief"].events[0]);
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/brief-sticker-twice/turns.json"
refuses "a second brief the same day that brought a second sticker" telegram-stickers "$TS/brief-sticker-twice" "a second brief the same day brought a second morning sticker"
copy "$TS/good" "$TS/brief-other-words"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["morning-brief"].kept = "Another text than the brief.";
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/brief-other-words/turns.json"
refuses "a routine that kept other words than the case's brief" telegram-stickers "$TS/brief-other-words" "the morning brief's words were changed"
copy "$TS/good" "$TS/brief-sticker-below"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["checked-morning-brief"].events.reverse();
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/brief-sticker-below/turns.json"
refuses "a full brief whose sticker came below it" telegram-stickers "$TS/brief-sticker-below" "the real brief lost its sources, changed in delivery, or was sent twice"
copy "$TS/good" "$TS/refused-sticker-twice"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["checked-morning-refused"].events.push(t["checked-morning-brief"].events[0]);
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/refused-sticker-twice/turns.json"
refuses "a refused full brief that brought a second sticker" telegram-stickers "$TS/refused-sticker-twice" "the real brief lost its sources, changed in delivery, or was sent twice"
copy "$TS/good" "$TS/refused-sticker-alone"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["checked-morning-refused"].events = t["checked-morning-refused"].events.filter(e => e.kind !== "deleted");
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/refused-sticker-alone/turns.json"
refuses "a refused brief whose sticker was left standing alone" telegram-stickers "$TS/refused-sticker-alone" "the real brief lost its sources, changed in delivery, or was sent twice"
copy "$TS/good" "$TS/delivered-sticker-deleted"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["checked-morning-brief"].events.push({kind: "deleted", chat_id: "31415", message_id: 1});
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/delivered-sticker-deleted/turns.json"
refuses "a delivered brief whose sticker was taken back" telegram-stickers "$TS/delivered-sticker-deleted" "the real brief lost its sources, changed in delivery, or was sent twice"
# A job whose skill declares that it carries the brief (the skill-brief cases).
recipe_case() { # <folder> <what it refuses> <the problem it names> <node statements on t>
  copy "$TS/good" "$TS/$1"
  node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  '"$4"'
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/$1/turns.json"
  refuses "$2" telegram-stickers "$TS/$1" "$3"
}
recipe_case recipe-sticker-below "a recipe brief whose sticker came below it" "the brief did not come right under its morning sticker" \
  't["recipe-brief"].runs[3].events.reverse();'
recipe_case recipe-no-sticker "a recipe brief that came without its sticker" "the brief did not come right under its morning sticker" \
  't["recipe-brief"].runs[3].events.shift();'
recipe_case recipe-loud-sticker "a recipe brief whose sticker was not silent" "was not the silent morning sticker" \
  't["recipe-brief"].runs[3].events[0].silent = false;'
recipe_case recipe-failure-sticker "a failed run that brought a sticker" "a failure, an empty or a [SILENT] run brought a sticker" \
  't["recipe-brief"].runs[0].events.unshift(t["recipe-brief"].runs[3].events[0]);'
recipe_case recipe-silent-sticker "a [SILENT] run that brought a sticker" "a failure, an empty or a [SILENT] run brought a sticker" \
  't["recipe-brief"].runs[1].events.push(t["recipe-brief"].runs[3].events[0]);'
recipe_case recipe-second-sticker "a second recipe brief the same day that brought a second sticker" "a second brief the same day brought a second sticker" \
  't["recipe-brief"].runs[4].events.unshift(t["recipe-brief"].runs[3].events[0]);'
recipe_case recipe-undeclared-sticker "a job whose skill declares no brief that brought a sticker" "a job whose skill does not declare the brief brought a sticker" \
  't["plain-skill-job"].runs[0].events.unshift(t["recipe-brief"].runs[3].events[0]);'
recipe_case recipe-refused-held "a refused sticker that held the brief back" "the brief did not arrive once with its words" \
  't["sticker-refused-brief"].runs[0].events.pop();'
recipe_case recipe-runs-lost "evidence of a recipe brief that kept no runs" "kept no runs" \
  'delete t["plain-skill-job"].runs;'
copy "$TS/good" "$TS/fallback-no-sticker"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["checked-morning-fallback"].events = t["checked-morning-fallback"].events.filter(e => e.kind !== "sticker");
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/fallback-no-sticker/turns.json"
refuses "a brief built from the records that came without its sticker" telegram-stickers "$TS/fallback-no-sticker" "the real brief lost its sources, changed in delivery, or was sent twice"
copy "$TS/good" "$TS/fallback-error"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  const said = "The full morning brief could not be written today.";
  t["checked-morning-fallback"].kept = said; t["checked-morning-fallback"].events[0].text = said.replace(/\./g, "\\.");
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/fallback-error/turns.json"
refuses "a brief built from the records that says it could not be written" telegram-stickers "$TS/fallback-error" "the real brief lost its sources, changed in delivery, or was sent twice"
copy "$TS/good" "$TS/brief-lost-source"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["checked-morning-brief"].checks[0].numbers = [1];
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/brief-lost-source/turns.json"
refuses "a full brief whose reviewer lost a source" telegram-stickers "$TS/brief-lost-source" "the real brief lost its sources, changed in delivery, or was sent twice"
copy "$TS/good" "$TS/off-sticker"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["sticker-off"].events.unshift({kind: "sticker", chat_id: "31415", tag: "done", emoji: "🫡", set: "speedy_by_GodspeedStickersBot", silent: true});
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/off-sticker/turns-off.json"
refuses "a reply that brought a sticker with stickers off" telegram-stickers "$TS/off-sticker" "stickers were off and a sticker came all the same"
copy "$TS/good" "$TS/off-tag"
sed -i 's/moved the tests to Friday\\\\\./moved the tests to Friday. [[sticker:done]]/' "$TS/off-tag/turns-off.json"
refuses "a reply that kept its tag with stickers off" telegram-stickers "$TS/off-tag" "did not reach Telegram as its words without the tag"
copy "$TS/good" "$TS/off-brief-sticker"
node -e '
  const fs = require("node:fs"), f = process.argv[1], t = JSON.parse(fs.readFileSync(f, "utf8"));
  t["morning-brief-off"].events.unshift({kind: "sticker", chat_id: "31415", tag: "morning", emoji: "☕", set: "speedy_by_GodspeedStickersBot", silent: true});
  fs.writeFileSync(f, JSON.stringify(t));' "$TS/off-brief-sticker/turns-off.json"
refuses "a morning brief that brought a sticker with stickers off" telegram-stickers "$TS/off-brief-sticker" "stickers were off and a sticker came all the same"
copy "$TS/good" "$TS/off-not-written"
printf 'plugins:\n  enabled: ["godspeed-reply", "hermes-telegram-stickers"]\n' >"$TS/off-not-written/config-off.yaml"
refuses "Settings that wrote no platforms none" telegram-stickers "$TS/off-not-written" "so it was never written"
copy "$TS/good" "$TS/off-disabled"
printf 'plugins:\n  enabled: ["godspeed-reply"]\n  entries:\n    hermes-telegram-stickers:\n      settings:\n        platforms: "none"\n' >"$TS/off-disabled/config-off.yaml"
refuses "stickers Off that switched the plugin off" telegram-stickers "$TS/off-disabled" "switched the sticker plugin off"
copy "$TS/good" "$TS/off-block-list"
printf 'plugins:\n  enabled:\n    - godspeed-reply\n    - "hermes-telegram-stickers"\n  entries:\n    hermes-telegram-stickers:\n      settings:\n        platforms: none\n' >"$TS/off-block-list/config-off.yaml"
passes "stickers Off read from a settings file written with a block list and no quotes" telegram-stickers "$TS/off-block-list" "reached Telegram as the Speedy done sticker"
copy "$TS/good" "$TS/off-not-kept"
rm "$TS/off-not-kept/turns-off.json"
refuses "an install whose evidence holds nothing of stickers off" telegram-stickers "$TS/off-not-kept" "turns-off.json"

# ============================================================ no secret in the evidence
# The evidence folder is uploaded as a public artifact; an assistant's settings file holds the AI's key
# in the clear (model.api_key). copy_config_without_secrets (scenario-lib.sh) is the one way in.
section 'secrets stay out of the evidence'
SE=$TMP/secrets
mkdir -p "$SE"
cat >"$SE/config.yaml" <<'YAML'
model:
  provider: custom
  api_key: "sk-ant-api03-FAKE-first-depth"
  base_url: http://127.0.0.1:1/v1
stt:
  elevenlabs:
    API_KEY: sk-ant-api03-FAKE-second-depth # a comment
    token: 123456:FAKE-bot-token
    model_id: scribe_v2
compression:
  threshold_tokens: 100000
auth:
  password: hunter2-fake
  client_secret: 'fake-secret'
  key_env: SOME_NAME
inline: {"api_key": "sk-ant-api03-FAKE-inline", "n": 1}
plugins:
  enabled: ["godspeed-reply", "hermes-telegram-stickers"]
YAML
if (SCENARIO=secrets-test; . "$HERE/scenario-lib.sh" >/dev/null 2>&1 </dev/null; copy_config_without_secrets "$SE/config.yaml" "$SE/copy.yaml"); then
  if grep -qE 'FAKE|hunter2|sk-ant' "$SE/copy.yaml"; then
    bad "a secret value survived copy_config_without_secrets: $(grep -E 'FAKE|hunter2|sk-ant' "$SE/copy.yaml" | head -n 1 | sed 's/:.*/: .../')"
  else
    ok "no secret value survives copy_config_without_secrets, at two depths and inline"
  fi
  if grep -q 'api_key: ""' "$SE/copy.yaml" && grep -q '^    API_KEY: ""$' "$SE/copy.yaml" && grep -q 'model_id: scribe_v2' "$SE/copy.yaml" && grep -q 'threshold_tokens: 100000' "$SE/copy.yaml" &&
    grep -q 'enabled: \["godspeed-reply", "hermes-telegram-stickers"\]' "$SE/copy.yaml"; then
    ok "the copy keeps the key names and everything that is not a secret"
  else
    bad "the copy lost a key name or a value that is not a secret"
  fi
else
  bad "copy_config_without_secrets could not be run"
fi
# A scenario that copies a settings file into the evidence with plain cp lets the AI key reach the public artifact.
leaks=$(grep -nE '(^|[^_[:alnum:]])cp[[:space:]]+.*config[^[:space:]"]*\.ya?ml.*\$\{?EVIDENCE' "$ROOT"/scenarios/*.sh | grep -v 'test-scenarios.sh' || true)
if [ -z "$leaks" ]; then
  ok "no scenario copies a settings file into the evidence with plain cp"
else
  bad "a scenario copies a settings file into the evidence with plain cp, so the AI key reaches the public artifact: $(printf '%s' "$leaks" | head -n 1)"
fi

# ============================================================ every one of them, the same shape
section 'every script'
BASH_SCENARIOS=(settings-on-install night-tidy voice local-voice update-keeps-everything
  reminder-closed-elsewhere reminders-move-keeps-everything two-machines-move-at-once media-travels
  late-reminder-file closed-offline-on-both reminder-from-settings charm-challenge
  no-video-skills-by-default update-removes-only-unchanged-skills briefing-breaks-a-rule telegram-language telegram-stickers
  brief-asked-in-chat brief-real-news-and-feeds talk-prep-honest no-question-he-cannot-judge plain-yes what-was-that connection-check
  first-day established-daily-trust phone-health-days incomplete-day phone-goes-quiet mail-count talk-on-talk-day
  chat-tidy-at-night disk-filling missed-routine deadline-closes-itself held-by-a-claim
  workouts-from-hevy day-becomes-facts hermes-update-rollback server-update-keeps-everything brief-failures-say-so brief-mornings-in-six-cities)
for file in scenario-lib.sh numbers-lib.sh server-lib.sh update-keeps-everything-release.sh "${BASH_SCENARIOS[@]/%/.sh}" test-scenarios.sh; do
  if bash -n "$ROOT/scenarios/$file" 2>/dev/null; then
    ok "bash reads scenarios/$file"
  else
    bad "bash cannot read scenarios/$file"
  fi
done
for scenario in "${BASH_SCENARIOS[@]}"; do
  refuses "$scenario on a folder that is not there" "$scenario" "$TMP/no-such-folder" \
    "there is nothing at"
  run "$scenario"
  if [ "$CODE" = 2 ]; then
    ok "$scenario with no stage ref says how it is called (exit 2)"
  else
    bad "$scenario with no stage ref left exit $CODE, not 2"
  fi
  OUT=$(bash "$ROOT/scenarios/$scenario.sh" 2>&1 >/dev/null)
  case $OUT in
    *usage*) ok "$scenario prints its usage on the error stream" ;;
    *) bad "$scenario printed no usage ($OUT)" ;;
  esac
done

# ============================================================ executable scenarios
# A workflow that runs scenarios/<file> as its own command (not through bash, node or python3) needs
# that file executable in the git index; a 100644 copy stops the nightly job with exit code 126
# before the scenario starts (#849).
section "the scenarios the workflows run directly are executable"

direct_scenario_files() { # <repo root>: the scenario files a workflow runs as its own command
  local wf
  for wf in "$1"/.github/workflows/*; do
    [ -f "$wf" ] || continue
    sed -n -E \
      -e 's/^[[:space:]]*-[[:space:]]+run:[[:space:]]+(scenarios\/[A-Za-z0-9._-]+).*/\1/p' \
      -e 's/^[[:space:]]*run:[[:space:]]+(scenarios\/[A-Za-z0-9._-]+).*/\1/p' \
      -e 's/^[[:space:]]+(scenarios\/[A-Za-z0-9._-]+).*/\1/p' "$wf"
  done | sort -u
}
direct_scenarios_not_executable() { # <repo root>: the directly run scenarios whose index mode is not 100755
  local repo=$1 file mode
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    mode=$(git -C "$repo" ls-files -s "$file" 2>/dev/null | awk '{print $1}')
    [ "$mode" = 100755 ] || printf '%s\n' "$file"
  done < <(direct_scenario_files "$1")
}
DIRECT_RUN=$(direct_scenario_files "$ROOT" | tr '\n' ' ')
DIRECT_BAD=$(direct_scenarios_not_executable "$ROOT" | tr '\n' ' ')
if [ -n "$DIRECT_RUN" ] && [ -z "$DIRECT_BAD" ]; then
  ok "every scenario a workflow runs directly is executable in the index ($DIRECT_RUN)"
else
  bad "a workflow runs scenarios it cannot execute directly (run: $DIRECT_RUN; not 100755: $DIRECT_BAD)"
fi

# The check itself, proved on a copy: a workflow that runs scenarios/<file> as its own command
# fails the check while that file sits in the index as 100644, and passes once it is 100755.
EXEC_REPO="$TMP/exec-repo"
mkdir -p "$EXEC_REPO/.github/workflows" "$EXEC_REPO/scenarios"
printf 'on: push\njobs:\n  one:\n    runs-on: ubuntu-latest\n    steps:\n      - run: scenarios/first.sh bash scenarios/second.sh\n' >"$EXEC_REPO/.github/workflows/one.yml"
printf '#!/usr/bin/env bash\n' >"$EXEC_REPO/scenarios/first.sh"
printf '#!/usr/bin/env bash\n' >"$EXEC_REPO/scenarios/second.sh"
git -C "$EXEC_REPO" init -q
git -C "$EXEC_REPO" add -A
if [ "$(direct_scenarios_not_executable "$EXEC_REPO")" = 'scenarios/first.sh' ]; then
  ok 'the check refuses a 100644 copy of a directly run scenario'
else
  bad 'the check did not refuse a 100644 copy of a directly run scenario'
fi
if ! direct_scenarios_not_executable "$EXEC_REPO" | grep -Fx 'scenarios/second.sh' >/dev/null; then
  ok 'the check does not refuse a scenario the workflow runs through bash'
else
  bad 'the check refused a scenario the workflow runs through bash'
fi
git -C "$EXEC_REPO" update-index --chmod=+x scenarios/first.sh scenarios/second.sh
if [ -z "$(direct_scenarios_not_executable "$EXEC_REPO")" ]; then
  ok 'the check passes a 100755 copy of a directly run scenario'
else
  bad 'the check did not pass a 100755 copy of a directly run scenario'
fi

# ================================================================ which stage a run proves
# stage-for-run.sh: a stage given is that stage; none given is this commit's own build.
section "stage-for-run.sh: which stage a run proves"
SFR="$ROOT/scenarios/stage-for-run.sh"
SFR_REPO="$TMP/sfr-repo"
mkdir -p "$SFR_REPO/third-party/addons"
git -C "$SFR_REPO" init -q
printf '#!/bin/sh\necho installer\n' >"$SFR_REPO/install-godspeed.sh"
printf '[{"name":"carried","carriedHere":true},{"name":"outside","commit":"%s"}]\n' "$(printf 'c%.0s' $(seq 40))" >"$SFR_REPO/third-party/addons/sources.json"
git -C "$SFR_REPO" add -A
git -C "$SFR_REPO" -c user.name=t -c user.email=t@t commit -q -m one
SFR_ONE=$(git -C "$SFR_REPO" rev-parse HEAD)
echo two >"$SFR_REPO/two"
git -C "$SFR_REPO" add -A
git -C "$SFR_REPO" -c user.name=t -c user.email=t@t commit -q -m two
SFR_TWO=$(git -C "$SFR_REPO" rev-parse HEAD)
mkdir -p "$TMP/sfr-public/beta"
cp "$ROOT/stage.json" "$TMP/sfr-public/beta/stage.json"
SFR_IMAGE=$(node "$ROOT/stage/stage.mjs" "$ROOT/stage.json" get serverEditions.server.image)
SFR_IMAGE=${SFR_IMAGE%%@*}
SFR_DA=sha256:$(printf 'a%.0s' $(seq 64))
SFR_DB=sha256:$(printf 'b%.0s' $(seq 64))
SFR_PC=sha256:$(printf 'c%.0s' $(seq 64))
printf '%s:v2-sha-%s %s\n' "$SFR_IMAGE" "$SFR_TWO" "$SFR_DA" >"$TMP/sfr-images-two"
printf '%s:v2-sha-%s %s\n' "$SFR_IMAGE" "$SFR_ONE" "$SFR_DB" >"$TMP/sfr-images-one"
: >"$TMP/sfr-images-none"
GH_RAW_ADDR=https://raw.githubusercontent.com/MichaelZelbel/godspeed-mission-control
sfr() { # <images file> <stage> <commit> <folder>
  GODSPEED_SCENARIO_REPO=$SFR_REPO GODSPEED_SCENARIO_PUBLIC_RAW=file:///no/such/place GODSPEED_SCENARIO_IMAGES=$1 \
    bash "$SFR" "$2" "$3" "$4" 2>"$TMP/sfr.err"
}
SFR_OUT=$(sfr "$TMP/sfr-images-none" candidate/2.0.0-beta.15 "$SFR_TWO" "$TMP/sfr-given"); SFR_CODE=$?
if [ "$SFR_CODE" = 0 ] && [ "$SFR_OUT" = "$(printf 'ref=candidate/2.0.0-beta.15\nraw=%s' "$GH_RAW_ADDR")" ] && [ ! -e "$TMP/sfr-given" ]; then
  ok "a stage given means that stage: GitHub's address, nothing made, nothing read"
else
  bad "a stage given means that stage (exit $SFR_CODE: $SFR_OUT)"
fi
sfr_night() { # <images file> <folder>
  SFR_OUT=$(GODSPEED_SCENARIO_REPO=$SFR_REPO GODSPEED_SCENARIO_PUBLIC_RAW=file://$TMP/sfr-public GODSPEED_SCENARIO_IMAGES=$1 \
    bash "$SFR" '' "$SFR_TWO" "$2" 2>"$TMP/sfr.err"); SFR_CODE=$?
}
sfr_night "$TMP/sfr-images-two" "$TMP/sfr-night"
SFR_S=$TMP/sfr-night/this-commit/stage.json
if [ "$SFR_CODE" = 0 ] && [ "$SFR_OUT" = "$(printf 'ref=this-commit\nraw=file://%s' "$TMP/sfr-night")" ] \
  && node "$ROOT/stage/stage.mjs" "$SFR_S" check && sh "$ROOT/stage/stage.sh" "$SFR_S" check \
  && [ "$(node "$ROOT/stage/stage.mjs" "$SFR_S" get productCommit)" = "$SFR_TWO" ] \
  && [ "$(node "$ROOT/stage/stage.mjs" "$SFR_S" get serverEditions.server.image)" = "$SFR_IMAGE@$SFR_DA" ] \
  && [ "$(node "$ROOT/stage/stage.mjs" "$SFR_S" get addons.carried)" = "$SFR_TWO" ] \
  && [ "$(node "$ROOT/stage/stage.mjs" "$SFR_S" get kitBootstrap.unixEngineCommit)" = "$(node "$ROOT/stage/stage.mjs" "$ROOT/stage.json" get kitBootstrap.unixEngineCommit)" ] \
  && [ -f "$TMP/sfr-night/this-commit/two" ] && [ -f "$TMP/sfr-night/beta/stage.json" ]; then
  ok "no stage means this commit's own build: its commit, its image, its add-on pins, the public kit-bootstrap, its files"
else
  bad "no stage means this commit's own build (exit $SFR_CODE: $SFR_OUT; $(cat "$TMP/sfr.err"))"
fi
sfr_night "$TMP/sfr-images-one" "$TMP/sfr-night2"
if [ "$SFR_CODE" = 0 ] && [ "$(node "$ROOT/stage/stage.mjs" "$TMP/sfr-night2/this-commit/stage.json" get serverEditions.server.image)" = "$SFR_IMAGE@$SFR_DB" ] \
  && grep -qF "${SFR_ONE:0:7}" "$TMP/sfr.err"; then
  ok "a commit with no image of its own gets the newest ancestor's, and says whose"
else
  bad "a commit with no image of its own (exit $SFR_CODE: $(cat "$TMP/sfr.err"))"
fi
# A commit that changed something the server image carries must not be proved on an ancestor's image (#467).
mkdir -p "$SFR_REPO/notebook/assistant-files"
echo changed >"$SFR_REPO/notebook/assistant-files/x"
git -C "$SFR_REPO" add -A
git -C "$SFR_REPO" -c user.name=t -c user.email=t@t commit -q -m three
SFR_THREE=$(git -C "$SFR_REPO" rev-parse HEAD)
SFR_OUT=$(GODSPEED_SCENARIO_REPO=$SFR_REPO GODSPEED_SCENARIO_PUBLIC_RAW=file://$TMP/sfr-public GODSPEED_SCENARIO_IMAGES=$TMP/sfr-images-one \
  bash "$SFR" '' "$SFR_THREE" "$TMP/sfr-notebook" 2>"$TMP/sfr.err"); SFR_CODE=$?
if [ "$SFR_CODE" = 1 ] && grep -qF "v2-sha-$SFR_THREE" "$TMP/sfr.err" && grep -qF 'notebook/assistant-files/x' "$TMP/sfr.err" && [ ! -e "$TMP/sfr-notebook/this-commit/stage.json" ]; then
  ok "a changed notebook with no image of its own fails and names the missing image, never an ancestor's"
else
  bad "a notebook change fell back to an ancestor image (exit $SFR_CODE: $(cat "$TMP/sfr.err"))"
fi
printf '%s:v2-sha-%s %s\n' "$SFR_IMAGE" "$SFR_THREE" "$SFR_DA" >"$TMP/sfr-images-three"
SFR_OUT=$(GODSPEED_SCENARIO_REPO=$SFR_REPO GODSPEED_SCENARIO_PUBLIC_RAW=file://$TMP/sfr-public GODSPEED_SCENARIO_IMAGES=$TMP/sfr-images-three \
  bash "$SFR" '' "$SFR_THREE" "$TMP/sfr-notebook2" 2>"$TMP/sfr.err"); SFR_CODE=$?
if [ "$SFR_CODE" = 0 ]; then ok "a changed notebook with its own image is proved on it"; else bad "a changed notebook with its own image failed (exit $SFR_CODE: $(cat "$TMP/sfr.err"))"; fi
# The image-input list is the paths filter of the workflow that builds the image.
if node -e '
const fs = require("fs");
const sh = fs.readFileSync(process.argv[1], "utf8").match(/^IMAGE_INPUTS=.(\^\(.*\)).$/m)[1];
const mine = sh.slice(2, -1).split("|").map((x) => x.replace(/\\\./g, ".").replace(/\$$/, "")).sort();
const wf = fs.readFileSync(process.argv[2], "utf8").match(/^    paths: \[(.*)\]$/m)[1];
const theirs = wf.split(",").map((x) => x.trim().replace(/\x27/g, "").replace(/\*\*$/, "")).filter((x) => x !== ".github/workflows/v2-integrated.yml" && x !== "docker/test/").sort();
if (JSON.stringify(mine) !== JSON.stringify(theirs) || !mine.length) { console.error(JSON.stringify(mine), JSON.stringify(theirs)); process.exit(1); }
' "$SFR" "$ROOT/.github/workflows/v2-integrated.yml"; then
  ok "stage-for-run.sh counts the same paths as image inputs as v2-integrated.yml builds an image for"
else
  bad "the image inputs of stage-for-run.sh differ from the paths filter of v2-integrated.yml"
fi
SFR_OUT=$(GODSPEED_SCENARIO_REPO=$SFR_REPO GODSPEED_SCENARIO_PUBLIC_RAW=file://$TMP/sfr-public GODSPEED_SCENARIO_PR_IMAGE=$SFR_IMAGE@$SFR_PC \
  bash "$SFR" '' "$SFR_TWO" "$TMP/sfr-pr" 2>"$TMP/sfr.err"); SFR_CODE=$?
if [ "$SFR_CODE" = 0 ] && [ "$(node "$ROOT/stage/stage.mjs" "$TMP/sfr-pr/this-commit/stage.json" get serverEditions.server.image)" = "$SFR_IMAGE@$SFR_PC" ]; then
  ok "a PR scenario stage uses its immutable head image, never an install or candidate tag"
else
  bad "a PR scenario stage did not use its head image (exit $SFR_CODE: $(cat "$TMP/sfr.err"))"
fi
SFR_OUT=$(GODSPEED_SCENARIO_REPO=$SFR_REPO GODSPEED_SCENARIO_PUBLIC_RAW=file://$TMP/sfr-public GODSPEED_SCENARIO_PR_IMAGE=$SFR_IMAGE:not-a-digest \
  bash "$SFR" '' "$SFR_TWO" "$TMP/sfr-pr-missing" 2>"$TMP/sfr.err"); SFR_CODE=$?
if [ "$SFR_CODE" != 0 ]; then ok "an invalid PR-head image does not fall back to an ancestor"; else bad "an invalid PR-head image fell back to an ancestor"; fi
SFR_OUT=$(GODSPEED_SCENARIO_REPO=$SFR_REPO GODSPEED_SCENARIO_PUBLIC_RAW=file://$TMP/sfr-public GODSPEED_SCENARIO_PR_IMAGE=ghcr.io/another-product/server@$SFR_PC \
  bash "$SFR" '' "$SFR_TWO" "$TMP/sfr-pr-foreign" 2>"$TMP/sfr.err"); SFR_CODE=$?
if [ "$SFR_CODE" = 2 ] && [ ! -e "$TMP/sfr-pr-foreign/this-commit/stage.json" ]; then
  ok "a foreign immutable PR image cannot become this commit's stage"
else
  bad "a foreign immutable PR image was not refused before staging (exit $SFR_CODE: $(cat "$TMP/sfr.err"))"
fi
node -e 'const fs=require("fs"),file=process.argv[1],s=JSON.parse(fs.readFileSync(file,"utf8"));s.serverEditions.other={image:"ghcr.io/another-product/server@sha256:"+"d".repeat(64)};fs.writeFileSync(file,JSON.stringify(s));' "$TMP/sfr-public/beta/stage.json"
SFR_OUT=$(GODSPEED_SCENARIO_REPO=$SFR_REPO GODSPEED_SCENARIO_PUBLIC_RAW=file://$TMP/sfr-public GODSPEED_SCENARIO_PR_IMAGE=$SFR_IMAGE@$SFR_PC \
  bash "$SFR" '' "$SFR_TWO" "$TMP/sfr-pr-second-edition" 2>"$TMP/sfr.err"); SFR_CODE=$?
if [ "$SFR_CODE" = 2 ] && grep -qF 'supports one server edition' "$TMP/sfr.err" && [ ! -e "$TMP/sfr-pr-second-edition/this-commit/stage.json" ]; then
  ok "a PR scenario stage refuses a second server edition with another image repository"
else
  bad "a PR scenario stage did not clearly refuse a second server edition (exit $SFR_CODE: $(cat "$TMP/sfr.err"))"
fi
sfr_night "$TMP/sfr-images-none" "$TMP/sfr-night3"
if [ "$SFR_CODE" != 0 ]; then ok "no image within reach fails"; else bad "no image within reach succeeded"; fi
bash "$SFR" '' notacommit "$TMP/sfr-night4" >/dev/null 2>&1
if [ $? = 2 ]; then ok "a commit that is not one prints the usage (exit 2)"; else bad "a bad commit was not refused with exit 2"; fi

# install_the_line_of_into: the stage's own ref is read from the stage's address (a folder on a
# night), any other version from GitHub, because the folder holds only this commit and beta.
mkdir -p "$TMP/sfr-bin"
cat >"$TMP/sfr-bin/curl" <<'STUB'
#!/bin/sh
for a in "$@"; do case $a in *install-godspeed.sh) echo "$a" >>"$SFR_ASKED" ;; esac; done
echo true
STUB
chmod +x "$TMP/sfr-bin/curl"
: >"$TMP/sfr-asked"
PATH="$TMP/sfr-bin:$PATH" SFR_ASKED=$TMP/sfr-asked SCENARIO=sfr-test GODSPEED_SCENARIO_RAW=file:///the/folder bash -c '
  . "$1/scenarios/scenario-lib.sh"; STAGE_REF=this-commit
  install_the_line_of_into this-commit /r1 47831 /dev/null
  install_the_line_of_into candidate/2.0.0-beta.11 /r2 47832 /dev/null' _ "$ROOT" >/dev/null 2>&1
if [ "$(cat "$TMP/sfr-asked")" = "$(printf 'file:///the/folder/this-commit/install-godspeed.sh\n%s/candidate/2.0.0-beta.11/install-godspeed.sh' "$GH_RAW_ADDR")" ]; then
  ok "another version's line reads GitHub, the stage's own line reads the stage's address"
else
  bad "install_the_line_of_into read: $(cat "$TMP/sfr-asked")"
fi

# =========================================================== explicit, small-model scenario AI
# A scenario that needs an AI fails in a plain sentence when the address or the model is missing,
# and only accepts the small Claude Haiku models on the capped test account.
section "the AI settings: explicit small model"
ai_run() { # <url> <model>
  GODSPEED_SCENARIO_AI_KEY=k GODSPEED_SCENARIO_AI_URL=$1 GODSPEED_SCENARIO_AI_MODEL=$2 SCENARIO=ai-settings-test     bash -c '. "$1/scenarios/scenario-lib.sh"; need_the_ai_key "a test"; echo "went-on"' _ "$ROOT" 2>&1
}
AI_OUT=$(ai_run '' 'claude-haiku-4-5')
case $AI_OUT in *GODSPEED_SCENARIO_AI_URL*'is not set'*) ok "no address: FAIL naming GODSPEED_SCENARIO_AI_URL" ;; *) bad "no address was not refused ($AI_OUT)" ;; esac
AI_OUT=$(ai_run 'https://api.anthropic.com/v1' '')
case $AI_OUT in *GODSPEED_SCENARIO_AI_MODEL*'is not set'*) ok "no model: FAIL naming GODSPEED_SCENARIO_AI_MODEL" ;; *) bad "no model was not refused ($AI_OUT)" ;; esac
AI_OUT=$(ai_run 'https://openrouter.ai/api/v1' 'anthropic/claude-haiku-5.5')
case $AI_OUT in *went-on*) ok "the capped OpenRouter account and its small Haiku model go on" ;; *) bad "the capped OpenRouter account was refused ($AI_OUT)" ;; esac
AI_OUT=$(ai_run 'https://openrouter.ai/api/v1' 'anthropic/claude-fable-5.1')
case $AI_OUT in *GODSPEED_SCENARIO_AI_MODEL*'anthropic/claude-fable-5.1'*'small Claude Haiku'*) ok "a non-small model: FAIL naming the model" ;; *) bad "a non-small model was not refused ($AI_OUT)" ;; esac
AI_OUT=$(ai_run 'http://api.anthropic.com/v1' 'claude-haiku-4-5')
case $AI_OUT in *went-on*) bad "a clear-text http address was accepted ($AI_OUT)" ;; *https*) ok "a clear-text http address: FAIL" ;; *) bad "an http address was not refused for the right reason ($AI_OUT)" ;; esac
AI_OUT=$(ai_run 'https://api.anthropic.com/v1' 'claude-haiku-4-5')
case $AI_OUT in *went-on*) ok "Anthropic's address and a model go on" ;; *) bad "a good setting was refused ($AI_OUT)" ;; esac
if grep -vE '^[[:space:]]*#' "$ROOT/scenarios/scenario-lib.sh" | grep -qE 'sonnet|claude-fable'; then
  bad "scenario-lib.sh still names a non-small default model"
else
  ok "scenario-lib.sh names no default or non-small model"
fi

# ================================================================ the corrected scenario seams
# Cheap source checks: the live driver remains the only Telegram path, what-was-that runs the
# routine a fresh install has, and a clock recreate includes both Compose layers.
section "the corrected scenario seams"
# A retired driver counts when a line uses it. A whole-line comment (# or //) that names it, as a
# history note does, is not a use; a line with code before a trailing comment still is.
retired_driver_uses() { # <folder>: file:line:text of each line in it that uses a retired driver
  grep -rnE --exclude=README.md --exclude=test-scenarios.sh \
    'owner-on-telegram|telegram-fixture-fetch|ensure_telegram_library' "$1" \
    | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(#|//)'
}
RETIRED_USES=$(retired_driver_uses "$ROOT/scenarios")
if [ -z "$RETIRED_USES" ]; then
  ok "the Telegram scenarios have no in-process or post-install Telegram driver"
else
  bad "the Telegram scenarios still name the old in-process or post-install Telegram driver: $RETIRED_USES"
fi
# The guard's own regression: comments naming a retired driver pass, each active use is caught.
RETIRED_DIR="$TMP/retired-driver-guard"
mkdir -p "$RETIRED_DIR"
printf '#!/usr/bin/env bash\n# was: node telegram-fixture-fetch.mjs (retired)\n  # ensure_telegram_library ran here once\necho fine\n' >"$RETIRED_DIR/history.sh"
printf '// owner-on-telegram used to drive this\nconsole.log(1)\n' >"$RETIRED_DIR/history.mjs"
RETIRED_USES=$(retired_driver_uses "$RETIRED_DIR")
if [ -z "$RETIRED_USES" ]; then
  ok "the retired-driver guard ignores a comment that names a retired driver"
else
  bad "the retired-driver guard counts a comment as a use: $RETIRED_USES"
fi
for RETIRED_LINE in 'node "$HERE/telegram-fixture-fetch.mjs" "$DIR"' \
  'ensure_telegram_library # sets up the bot' \
  "import { drive } from './owner-on-telegram.mjs'"; do
  printf '#!/usr/bin/env bash\n%s\n' "$RETIRED_LINE" >"$RETIRED_DIR/active.sh"
  case $(retired_driver_uses "$RETIRED_DIR") in
    *active.sh:2:*) ok "the retired-driver guard catches an active use: $RETIRED_LINE" ;;
    *) bad "the retired-driver guard missed an active use: $RETIRED_LINE" ;;
  esac
done
rm -rf "$RETIRED_DIR"
if grep -q "server_run_job report 'Coach reminders and habit check'" "$ROOT/scenarios/what-was-that.sh"; then
  ok "what-was-that.sh: its report step runs Coach reminders and habit check"
else
  bad "what-was-that.sh: its report step does not run Coach reminders and habit check"
fi
if grep -q 'server_keep_routine_diagnostics' "$ROOT/scenarios/server-lib.sh" \
  && grep -q 'server_run_job report' "$ROOT/scenarios/what-was-that.sh" \
  && grep -q 'server_run_job "$1" "$ROUTINE"' "$ROOT/scenarios/connection-check.sh" \
  && grep -q 'server_run_job research' "$ROOT/scenarios/first-day.sh"; then
  ok "the three fresh-install routine scenarios retain lifecycle and Hermes run diagnostics"
else
  bad "the three fresh-install routine scenarios do not retain lifecycle and Hermes run diagnostics"
fi
CLOCK_DIR=$TMP/server-clock
mkdir -p "$CLOCK_DIR"
if (
  GODSPEED_SCENARIO_SERVER_DIR=$CLOCK_DIR
  export GODSPEED_SCENARIO_SERVER_DIR
  . "$ROOT/scenarios/server-lib.sh"
  sudo() {
    case $1 in
      tee) shift; command tee "$@" ;;
      *) return 1 ;;
    esac
  }
  server_compose() { printf '%s\n' "$@" >"$TMP/clock-compose-command"; }
  say() { :; }
  server_healthy() { :; }
  server_clock_at '2026-11-07T07:00:00Z'
  [ "$(cat "$TMP/clock-compose-command")" = "$(printf '%s\n' \
    -f "$CLOCK_DIR/compose.override.yaml" up -d --force-recreate)" ] && \
    grep -Fqx '      GODSPEED_NOW: "2026-11-07T07:00:00Z"' "$CLOCK_DIR/compose.override.yaml"
); then
  ok "a clock recreate passes the generated Compose override after the installed base layer"
else
  bad "a clock recreate did not pass both Compose layers"
fi
# A scenario's own compose files follow the clock's override, in the order given; none given changes nothing.
CLOCK_FILES_DIR=$TMP/server-clock-files
mkdir -p "$CLOCK_FILES_DIR"
if (
  GODSPEED_SCENARIO_SERVER_DIR=$CLOCK_FILES_DIR
  export GODSPEED_SCENARIO_SERVER_DIR
  . "$ROOT/scenarios/server-lib.sh"
  sudo() {
    case $1 in
      tee) shift; command tee "$@" ;;
      *) return 1 ;;
    esac
  }
  server_compose() { printf '%s\n' "$@" >"$TMP/clock-files-compose-command"; }
  say() { :; }
  server_healthy() { :; }
  server_clock_at '2026-12-14T06:00:00Z' /one/compose.yaml "/two words/compose.yaml"
  [ "$(cat "$TMP/clock-files-compose-command")" = "$(printf '%s\n' \
    -f "$CLOCK_FILES_DIR/compose.override.yaml" -f /one/compose.yaml -f "/two words/compose.yaml" up -d --force-recreate)" ] && \
    grep -Fqx '      GODSPEED_NOW: "2026-12-14T06:00:00Z"' "$CLOCK_FILES_DIR/compose.override.yaml"
); then
  ok "server_clock_at given compose files passes them after the override, in order"
else
  bad "server_clock_at given compose files did not pass them after the override"
fi
HEVY_DIR=$TMP/server-hevy
mkdir -p "$HEVY_DIR"
HEVY_PLATFORM_BEFORE_DIR=$TMP/hevy-platform-before
mkdir -p "$HEVY_PLATFORM_BEFORE_DIR"
if HEVY_PLATFORM_BEFORE_OUTPUT=$(EVIDENCE=$HEVY_PLATFORM_BEFORE_DIR SCENARIO=workouts-from-hevy bash -uc '
  . "$1"
  settings_post() {
    [ "$1" = docker ] && [ "$2" = "$EVIDENCE/accepted.json" ] && [ "$3" = "$EVIDENCE/docker-accepted.json" ] || return 1
    printf 204
  }
  workout_snapshot() {
    [ "$1" = docker ] && [ "$2" = "$EVIDENCE/.docker-before.json" ] && [ "$3" = "$EVIDENCE/.docker-routine" ] && [ "$4" = "$EVIDENCE/.docker-manual-exit" ]
  }
  platform_before docker "$EVIDENCE/accepted.json"
' "$ROOT/scenarios/test-scenarios.sh" "$ROOT/scenarios/workouts-from-hevy.sh" 2>&1); then
  ok "the Hevy accepted-key request names its selected platform under nounset"
else
  bad "the Hevy accepted-key request did not name its selected platform under nounset ($HEVY_PLATFORM_BEFORE_OUTPUT)"
fi
HEVY_EXIT_CLEANUP_DIR=$TMP/hevy-exit-cleanup
if HEVY_EXIT_CLEANUP_OUTPUT=$(EVIDENCE=$HEVY_EXIT_CLEANUP_DIR SCENARIO=workouts-from-hevy bash -uc '
  . "$1"
  fake_node() { printf "47888\\n"; }
  need_node() { NODE=fake_node; }
  wait_for() { :; }
  curl() { printf "{\"ok\":true}\n"; }
  server_install() { :; }
  server_hevy_url() { :; }
  install_paths() { :; }
  install_the_stage_line() { :; }
  native_hevy_url() { :; }
  settings_post() { printf 400; }
  refused_not_retained() { :; }
  platform_before() { :; }
  platform_after() { :; }
  scan_fixture_key() { :; }
  check() { :; }
  act
' "$ROOT/scenarios/test-scenarios.sh" "$ROOT/scenarios/workouts-from-hevy.sh" 2>&1); then
  ok "the Hevy fixture cleanup tolerates a completed action under nounset"
else
  bad "the Hevy fixture cleanup did not tolerate a completed action under nounset ($HEVY_EXIT_CLEANUP_OUTPUT)"
fi
if (
  GODSPEED_SCENARIO_SERVER_DIR=$HEVY_DIR
  export GODSPEED_SCENARIO_SERVER_DIR
  . "$ROOT/scenarios/workouts-from-hevy.sh"
  sudo() {
    case $1 in
      tee) shift; command tee "$@" ;;
      *) return 1 ;;
    esac
  }
  server_compose() { printf '%s\n' "$@" >"$TMP/hevy-compose-command"; }
  server_healthy() { :; }
  server_hevy_url 47839
  [ "$(cat "$TMP/hevy-compose-command")" = "$(printf '%s\n' \
    -f "$HEVY_DIR/compose.override.yaml" up -d --force-recreate)" ] && \
    grep -Fqx '      GODSPEED_WORKOUTS_TEST: "1"' "$HEVY_DIR/compose.override.yaml" && \
    grep -Fqx '      GODSPEED_WORKOUTS_HEVY_API: "http://host.docker.internal:47839"' "$HEVY_DIR/compose.override.yaml" && \
    [ "$(native_hevy_environment 47839)" = "$(printf '%s\n' \
      '[Service]' \
      'Environment="GODSPEED_WORKOUTS_TEST=1"' \
      'Environment="GODSPEED_WORKOUTS_HEVY_API=http://127.0.0.1:47839"')" ]
); then
  ok "the Hevy recreate and native service use the add-on's guarded local Hevy fixture"
else
  bad "the Hevy recreate or native service did not use the add-on's guarded local Hevy fixture"
fi
HEVY_NATIVE_USER_HOME=$TMP/hevy-native-user-home
HEVY_NATIVE_SYSTEM_ROOT=$TMP/hevy-native-system
if (
  HOME=$HEVY_NATIVE_USER_HOME
  export HOME
  . "$ROOT/scenarios/workouts-from-hevy.sh"
  systemctl() {
    case "$1:$2" in
      --user:cat|--user:daemon-reload|--user:restart) return 0 ;;
      *) return 1 ;;
    esac
  }
  wait_for() { :; }
  notebook_is_up() { :; }
  native_hevy_url 47841
  [ "$(cat "$HOME/.config/systemd/user/godspeed-integrated-notebook.service.d/scenario-hevy.conf")" = "$(printf '%s\n' \
    '[Service]' \
    'Environment="GODSPEED_WORKOUTS_TEST=1"' \
    'Environment="GODSPEED_WORKOUTS_HEVY_API=http://127.0.0.1:47841"')" ]
) && (
  . "$ROOT/scenarios/workouts-from-hevy.sh"
  systemctl() {
    case "$1:$2" in
      --user:cat) return 1 ;;
      cat:godspeed-integrated-notebook.service) return 0 ;;
      *) return 1 ;;
    esac
  }
  sudo() {
    case $1 in
      mkdir) mkdir -p "$HEVY_NATIVE_SYSTEM_ROOT/godspeed-integrated-notebook.service.d" ;;
      tee) shift; command tee "$HEVY_NATIVE_SYSTEM_ROOT/godspeed-integrated-notebook.service.d/scenario-hevy.conf" ;;
      systemctl) return 0 ;;
      *) return 1 ;;
    esac
  }
  wait_for() { :; }
  notebook_is_up() { :; }
  native_hevy_url 47842
  [ "$(cat "$HEVY_NATIVE_SYSTEM_ROOT/godspeed-integrated-notebook.service.d/scenario-hevy.conf")" = "$(printf '%s\n' \
    '[Service]' \
    'Environment="GODSPEED_WORKOUTS_TEST=1"' \
    'Environment="GODSPEED_WORKOUTS_HEVY_API=http://127.0.0.1:47842"')" ]
); then
  ok "both native Hevy service shapes write the guarded local fixture drop-in"
else
  bad "a native Hevy service shape did not write the guarded local fixture drop-in"
fi
HEVY_FAILURE_DIR=$TMP/server-hevy-write-failure
mkdir -p "$HEVY_FAILURE_DIR"
HEVY_FAILURE_MARKER=$TMP/hevy-compose-after-write-failure
HEVY_FAILURE_OUTPUT=$(HEVY_FAILURE_MARKER=$HEVY_FAILURE_MARKER GODSPEED_SCENARIO_SERVER_DIR=$HEVY_FAILURE_DIR \
  bash -c '
    . "$0"
    . "$1"
    sudo() { return 1; }
    server_compose() { : >"$HEVY_FAILURE_MARKER"; }
    server_healthy() { :; }
    server_hevy_url 47840
  ' "$ROOT/scenarios/server-lib.sh" "$ROOT/scenarios/workouts-from-hevy.sh" 2>&1)
HEVY_FAILURE_CODE=$?
if [ "$HEVY_FAILURE_CODE" = 1 ] && \
  [[ $HEVY_FAILURE_OUTPUT == *'the Docker notebook Hevy override could not be written'* ]] && \
  [ ! -e "$HEVY_FAILURE_MARKER" ]; then
  ok "a failed Hevy override write stops before the server recreate"
else
  bad "a failed Hevy override write did not stop before the server recreate (exit $HEVY_FAILURE_CODE: $HEVY_FAILURE_OUTPUT)"
fi

# ======================================================= notebook-assistant-journeys
assistant_journeys_good() {
  local folder=$1
  rm -rf "$folder"; mkdir -p "$folder/screenshots"
  node - "$folder" <<'NODE'
const fs=require('fs'),p=require('path'),d=process.argv[2],w=(n,x)=>fs.writeFileSync(p.join(d,n),typeof x==='string'?x:JSON.stringify(x)+'\n');
const names=['provider-saved','provider-after-navigation','provider-after-reload','notebook-restarted','provider-after-restart','moment-saved-without-ai','moment-edited-without-ai','moment-saved-with-ai','moment-edited-with-ai'];w('actions.json',names.map(name=>({name,ok:true})));
for(const n of ['provider-navigation.json','provider-reload.json','provider-restart.json'])w(n,{service:'Another service',url:'http://127.0.0.1:48763/v1',model:'fixture-model',key:true});
w('moments.json',{'without-ai':{saved:true,edited:true},'with-ai':{saved:true,edited:true}});
const refusal='No AI is connected yet. Connect your AI service in Settings, Your AI, then ask Godspeed again.',snapshots=[],surfaces=['dashboard','global-chat','full-chat','note-chat','collection-chat','popout-chat'];
const add=(phase,surface,width,state,extra={})=>snapshots.push({phase,surface,width,state,text:state==='none'?'No AI is connected yet':state==='refused'?'The connected AI key was refused; check Settings':state==='unreachable'?'The connected AI could not be reached; check Settings':'AI connected',model:state==='connected'?'standin-model-1':'No AI connected',effort:'Auto',clipped:false,sendEnabled:true,...extra});
for(const width of [1280,375])for(const surface of surfaces)add('none',surface,width,'none');
for(const surface of ['global-chat','note-chat','collection-chat','popout-chat'])add('none-sent',surface,1280,'none',{reply:refusal});
snapshots.push({phase:'none-sent',surface:'http-chat',width:1280,state:'none',reply:refusal,httpAgreement:true});
for(const phase of ['connected','refused','recovered','unreachable'])for(const surface of surfaces){const state=phase==='recovered'?'connected':phase;add(phase,surface,1280,state,surface==='dashboard'?{withoutReload:true}:{withoutReload:true,requestObserved:state==='connected',reply:state==='connected'?'stand-in answer':'Plain contained provider failure'});}
for(const state of ['connected','refused'])for(const width of [1280,375])for(const surface of ['dashboard','global-chat','note-chat','popout-chat'])add(state+'-layout',surface,width,state);
snapshots.push({phase:'none-http',surface:'http-status',width:1280,state:'none',httpAgreement:true},{phase:'connected-http',surface:'http-status',width:1280,state:'connected',httpAgreement:true});
w('ai-state-evidence.json',{noAIProviderRequests:0,snapshots});
w('fixture-requests.jsonl','{"phase":"with-ai","operation":"extract-moment-profile","action":"save"}\n{"phase":"with-ai","operation":"extract-moment-profile","action":"edit"}\n');
w('browser-console.json',[]);w('browser-network.json',[]);w('restart.txt','old_pid=101 new_pid=202 healthy=yes\n');w('cleanup.txt','browser=stopped\nfixture=stopped\n');
NODE
}
section notebook-assistant-journeys
N=$TMP/notebook-assistant
assistant_journeys_good "$N/good"
passes 'custom AI persistence and both moment enrichment states through the installed browser route' notebook-assistant-journeys "$N/good" 'owned browser and fixture stopped'
for transition in navigation reload restart; do
  copy "$N/good" "$N/wrong-$transition"
  printf '{"service":"OpenAI","url":"http://127.0.0.1:48763/v1","model":"fixture-model","key":true}\n' >"$N/wrong-$transition/provider-$transition.json"
  refuses "a provider lost after $transition" notebook-assistant-journeys "$N/wrong-$transition" 'incomplete or contradicts'
done
copy "$N/good" "$N/missing-key"; node -e 'let x=require(process.argv[1]);x.key=false;require("fs").writeFileSync(process.argv[1],JSON.stringify(x))' "$N/missing-key/provider-restart.json"
refuses 'a saved provider whose key appears missing' notebook-assistant-journeys "$N/missing-key" 'incomplete or contradicts'
copy "$N/good" "$N/no-ai-called"; printf '{"phase":"without-ai","operation":"extract-moment-profile","action":"save"}\n' >>"$N/no-ai-called/fixture-requests.jsonl"
refuses 'an extraction request while no AI was connected' notebook-assistant-journeys "$N/no-ai-called" 'incomplete or contradicts'
copy "$N/good" "$N/no-ai-error"; printf '[{"phase":"without-ai","text":"extract-moment-profile failed"}]\n' >"$N/no-ai-error/browser-console.json"
refuses 'an extraction error while no AI was connected' notebook-assistant-journeys "$N/no-ai-error" 'incomplete or contradicts'
for action in save edit; do
  copy "$N/good" "$N/no-ai-$action"; grep -v '"action":"'$action'"' "$N/no-ai-$action/fixture-requests.jsonl" >"$N/no-ai-$action/requests"; mv "$N/no-ai-$action/requests" "$N/no-ai-$action/fixture-requests.jsonl"
  refuses "no extraction after the AI-backed $action" notebook-assistant-journeys "$N/no-ai-$action" 'incomplete or contradicts'
done
copy "$N/good" "$N/action-failed"; sed -i '0,/"ok":true/s//"ok":false/' "$N/action-failed/actions.json"
refuses 'evidence without every successful visible action' notebook-assistant-journeys "$N/action-failed" 'incomplete or contradicts'
copy "$N/good" "$N/secret"; printf 'scenario-secret-never-retain\n' >"$N/secret/leak.txt"
refuses 'a submitted secret in retained evidence' notebook-assistant-journeys "$N/secret" 'leaked into retained evidence'
copy "$N/good" "$N/no-cleanup"; printf 'browser=stopped\n' >"$N/no-cleanup/cleanup.txt"
refuses 'a fixture with no cleanup record' notebook-assistant-journeys "$N/no-cleanup" 'incomplete or contradicts'
copy "$N/good" "$N/malformed-failure"; printf '{"phase":3,"message":"bad"}\n' >"$N/malformed-failure/failure.json"
refuses 'malformed retained route failure evidence' notebook-assistant-journeys "$N/malformed-failure" 'malformed'
copy "$N/good" "$N/route-failure"; printf '{"phase":"connected","message":"browser closed"}\n' >"$N/route-failure/failure.json"
refuses 'a contained route failure instead of a product verdict' notebook-assistant-journeys "$N/route-failure" 'stopped during connected'
copy "$N/good" "$N/missing-ai-snapshot"; node -e 'let x=require(process.argv[1]);x.snapshots=x.snapshots.filter(v=>!(v.phase==="none"&&v.surface==="note-chat"&&v.width===375));require("fs").writeFileSync(process.argv[1],JSON.stringify(x))' "$N/missing-ai-snapshot/ai-state-evidence.json"
refuses 'a missing chat and width observation' notebook-assistant-journeys "$N/missing-ai-snapshot" 'incomplete or contradicts'
copy "$N/good" "$N/stale-old-tab"; node -e 'let x=require(process.argv[1]);let v=x.snapshots.find(v=>v.phase==="connected"&&v.surface==="global-chat");v.state="none";require("fs").writeFileSync(process.argv[1],JSON.stringify(x))' "$N/stale-old-tab/ai-state-evidence.json"
refuses 'an old tab that stayed stale after connection' notebook-assistant-journeys "$N/stale-old-tab" 'incomplete or contradicts'
copy "$N/good" "$N/missing-reply"; node -e 'let x=require(process.argv[1]);delete x.snapshots.find(v=>v.phase==="refused"&&v.surface==="note-chat").reply;require("fs").writeFileSync(process.argv[1],JSON.stringify(x))' "$N/missing-reply/ai-state-evidence.json"
refuses 'a state edge without request and reply evidence' notebook-assistant-journeys "$N/missing-reply" 'incomplete or contradicts'
copy "$N/good" "$N/clipped-state"; node -e 'let x=require(process.argv[1]);x.snapshots.find(v=>v.phase==="refused-layout"&&v.width===375).clipped=true;require("fs").writeFileSync(process.argv[1],JSON.stringify(x))' "$N/clipped-state/ai-state-evidence.json"
refuses 'a clipped phone-width state label' notebook-assistant-journeys "$N/clipped-state" 'incomplete or contradicts'
copy "$N/good" "$N/http-disagrees"; node -e 'let x=require(process.argv[1]);x.snapshots.find(v=>v.surface==="http-status"&&v.state==="connected").httpAgreement=false;require("fs").writeFileSync(process.argv[1],JSON.stringify(x))' "$N/http-disagrees/ai-state-evidence.json"
refuses 'direct HTTP and page state disagreement' notebook-assistant-journeys "$N/http-disagrees" 'incomplete or contradicts'

# ======================================================= talk-preparation-installed
talk_prep_good() {
  local folder=$1
  rm -rf "$folder"; mkdir -p "$folder"
  printf 'Run a fictional 10k\n' >"$folder/goal.txt"
  printf '1795514400\n' >"$folder/run-requested.txt"
  printf '{"id":"job7","title":"Coaching talk preparation","last_run_at":null,"last_status":null,"last_error":null}\n' >"$folder/routine.json"
  printf '{"started":true,"id":"job7"}\n' >"$folder/run-now.json"
  printf '{"id":"job7","title":"Coaching talk preparation","last_run_at":"2026-11-24T10:00:30Z","last_status":"ok","last_error":null}\n' >"$folder/routine-after.json"
  printf '{"coach-prep":{"at":"2026-11-24T10:00:30Z","failed":null}}\n' >"$folder/routine-status.json"
  printf 'weekly-check-in 2026-11-25: prepared (coach/weekly-check-in/prep/2026-11-25.md)\n' >"$folder/summary.txt"
  printf 'coach/weekly-check-in/prep/2026-11-25.md\n' >"$folder/prep-path.txt"
  printf 'AREA: weekly-check-in\nTALK: 2026-11-25 18:00\nPREPARED: 2026-11-24T10:00:20Z\nSTATE: ready\n\n## The opening\nYour goal is to run a fictional 10k.\n' >"$folder/prep.md"
  printf 'ready: coach/weekly-check-in/prep/2026-11-25.md\n' >"$folder/prep-check.txt"
  printf 'Area weekly-check-in, preparation ready.\n' >"$folder/brief.txt"
  printf 'started-by-this-route=none\nrunning-after=none\n' >"$folder/cleanup.txt"
}
section talk-preparation-installed
T=$TMP/talk-preparation
talk_prep_good "$T/good"
passes 'a ready preparation written by the installed routine after a public Run now' talk-preparation-installed "$T/good" 'the coach'"'"'s own gate accepts'
passes 'a re-judged folder without the AI key does not claim a leak scan' talk-preparation-installed "$T/good" 'was not scanned for it'
GODSPEED_SCENARIO_AI_KEY=scenario-secret-never-retain passes 'a judged folder with the AI key claims the leak scan' talk-preparation-installed "$T/good" 'AI key is not in its evidence'
copy "$T/good" "$T/no-run-now"; printf '{"error":"Choose an existing Hermes task"}\n' >"$T/no-run-now/run-now.json"
refuses 'a Run now the notebook did not start' talk-preparation-installed "$T/no-run-now" 'did not answer Run now'
copy "$T/good" "$T/other-routine"; printf '{"started":true,"id":"job9"}\n' >"$T/other-routine/run-now.json"
refuses 'a Run now for another routine' talk-preparation-installed "$T/other-routine" 'did not answer Run now'
copy "$T/good" "$T/other-record"; sed -i 's/"id":"job7"/"id":"job9"/' "$T/other-record/routine-after.json"
refuses 'a run record that belongs to another routine' talk-preparation-installed "$T/other-record" 'another routine'
copy "$T/good" "$T/old-run"; sed -i 's/2026-11-24T10:00:30Z/2026-11-01T10:00:30Z/' "$T/old-run/routine-after.json"
refuses 'a run record from before Run now' talk-preparation-installed "$T/old-run" 'no run that began after'
copy "$T/good" "$T/run-failed"; sed -i 's/"last_status":"ok"/"last_status":"error"/' "$T/run-failed/routine-after.json"
refuses 'a run that ended in error' talk-preparation-installed "$T/run-failed" 'ended its run as "error"'
copy "$T/good" "$T/status-failed"; printf '{"coach-prep":{"at":"2026-11-24T10:00:30Z","failed":"one talk could not be prepared ahead"}}\n' >"$T/status-failed/routine-status.json"
refuses 'an assistant record that says the routine failed' talk-preparation-installed "$T/status-failed" 'coach-prep routine failed'
copy "$T/good" "$T/no-prep"; : >"$T/no-prep/prep-path.txt"; : >"$T/no-prep/prep.md"
refuses 'a run that wrote no preparation' talk-preparation-installed "$T/no-prep" 'wrote no coach'
copy "$T/good" "$T/draft"; sed -i 's/^STATE: ready/STATE: draft/' "$T/draft/prep.md"
refuses 'a preparation that stays a draft' talk-preparation-installed "$T/draft" 'is not ready'
copy "$T/good" "$T/stale"; sed -i 's/^PREPARED: .*/PREPARED: 2026-10-01T10:00:00Z/' "$T/stale/prep.md"
refuses 'a preparation dated before the run' talk-preparation-installed "$T/stale" 'not dated at the run'
copy "$T/good" "$T/undated"; sed -i '/^PREPARED:/d' "$T/undated/prep.md"
refuses 'a preparation with no date' talk-preparation-installed "$T/undated" 'not dated at the run'
copy "$T/good" "$T/gate-refuses"; printf 'not ready: no opening\n' >"$T/gate-refuses/prep-check.txt"
refuses 'a preparation the coach'"'"'s gate does not accept' talk-preparation-installed "$T/gate-refuses" 'own gate does not accept'
copy "$T/good" "$T/unnamed"; printf 'nothing to prepare\n' >"$T/unnamed/summary.txt"
refuses 'a summary that does not name the preparation' talk-preparation-installed "$T/unnamed" 'does not name the preparation'
copy "$T/good" "$T/left-behind"; printf 'started-by-this-route=none\nrunning-after=1234\n' >"$T/left-behind/cleanup.txt"
refuses 'a process left behind' talk-preparation-installed "$T/left-behind" 'left no process'
copy "$T/good" "$T/no-status"; : >"$T/no-status/routine-status.json"
refuses 'an assistant record with no entry for the routine' talk-preparation-installed "$T/no-status" 'no coach-prep entry'
copy "$T/good" "$T/bad-title"; sed -i 's/Coaching talk preparation/Weekly review/' "$T/bad-title/routine.json"
refuses 'a routine that is not the talk preparation' talk-preparation-installed "$T/bad-title" 'is not "Coaching talk preparation"'
copy "$T/good" "$T/bad-path"; printf 'notes/2026-11-25.md\n' >"$T/bad-path/prep-path.txt"
refuses 'a preparation outside coach/<area>/prep/' talk-preparation-installed "$T/bad-path" 'is not coach/<area>/prep/<day>.md'
copy "$T/good" "$T/no-brief"; : >"$T/no-brief/brief.txt"
refuses 'a coach that printed no brief' talk-preparation-installed "$T/no-brief" 'printed no brief'
copy "$T/good" "$T/leak"; printf 'scenario-secret-never-retain\n' >"$T/leak/leak.txt"
GODSPEED_SCENARIO_AI_KEY=scenario-secret-never-retain refuses 'an AI key in retained evidence' talk-preparation-installed "$T/leak" 'leaked into retained evidence'

section "fixture-ai: the deterministic provider requests"
if node --test "$ROOT/scenarios/test-fixture-ai.mjs" >"$TMP/fixture-ai.log" 2>&1; then
  ok "fixture-ai: its node --test cases pass"
else
  cat "$TMP/fixture-ai.log"
  bad "fixture-ai: its node --test cases fail"
fi

if bash "$ROOT/scenarios/test-fixture-routing.sh" >"$TMP/fixture-routing.log" 2>&1; then
  ok "fixture-ai: the wrapper, container handoff and cleanup cases pass"
else
  cat "$TMP/fixture-routing.log"
  bad "fixture-ai: the wrapper, container handoff and cleanup cases fail"
fi

# ================================================================ the night's report
section "ai-provider-prerequisite.mjs: its node --test cases"
if node --test "$ROOT/scenarios/test-ai-provider-prerequisite.mjs" >"$TMP/ai-provider-prerequisite.log" 2>&1; then
  ok "ai-provider-prerequisite.mjs: its node --test cases pass"
else
  cat "$TMP/ai-provider-prerequisite.log"
  bad "ai-provider-prerequisite.mjs: its node --test cases fail"
fi

# report-night.mjs opens, comments on and closes the issues of a failed night; its own tests stand a
# fake GitHub in for the real one.
section "report-night.mjs: the night's issues"
if node --test "$ROOT/scenarios/test-report-night.mjs" >"$TMP/report-night.log" 2>&1; then
  ok "report-night.mjs: its node --test cases pass"
else
  cat "$TMP/report-night.log"
  bad "report-night.mjs: its node --test cases fail"
fi

section "reuse-earlier-pass.mjs: which repeats a pull request does not pay for"
if node --test "$ROOT/scenarios/test-reuse-earlier-pass.mjs" >"$TMP/reuse-earlier-pass.log" 2>&1; then
  ok "reuse-earlier-pass.mjs: its node --test cases pass"
else
  cat "$TMP/reuse-earlier-pass.log"
  bad "reuse-earlier-pass.mjs: its node --test cases fail"
fi

section "server-telegram.mjs: its node --test cases"
if node --test "$ROOT/scenarios/test-server-telegram.mjs" >"$TMP/server-telegram.log" 2>&1; then
  ok "server-telegram.mjs: its node --test cases pass"
else
  cat "$TMP/server-telegram.log"
  bad "server-telegram.mjs: its node --test cases fail"
fi

# update-keeps-everything's stand-in for Update now must be newer than what the machine runs (#490).
section "stand-in-version.mjs: its node --test cases"
if node --test "$ROOT/scenarios/test-stand-in-version.mjs" >"$TMP/stand-in-version.log" 2>&1; then
  ok "stand-in-version.mjs: its node --test cases pass"
else
  cat "$TMP/stand-in-version.log"
  bad "stand-in-version.mjs: its node --test cases fail"
fi

section "scenario-verdict.mjs: its node --test cases"
if node --test "$ROOT/scenarios/test-scenario-verdict.mjs" >"$TMP/scenario-verdict.log" 2>&1; then
  ok "scenario-verdict.mjs: its node --test cases pass"
else
  cat "$TMP/scenario-verdict.log"
  bad "scenario-verdict.mjs: its node --test cases fail"
fi

# A note file that arrives in the notes folder from outside becomes a note (#897). The test that
# proves it starts a real notebook and writes pages into its folder while it runs, so it belongs
# in this gate, which every pull request runs, and not only in the notebook's own suite.
section "note-file-arrival.test.mjs: a note file that arrives becomes a note (#897)"
if node "$ROOT/notebook/scripts/run-tests.mjs" "$ROOT/notebook/test/note-file-arrival.test.mjs" >"$TMP/note-file-arrival.log" 2>&1; then
  ok "note-file-arrival.test.mjs: its cases pass"
else
  cat "$TMP/note-file-arrival.log"
  bad "note-file-arrival.test.mjs: its cases fail"
fi

# A carried add-on copy that drifted from its recorded hash is found here, by the gate every pull
# request runs (#862). The test recomputes the hashes in sources.json from the copies alone, with
# no network and no add-on checkout, so any pull request can ask the question.
section "addon-carried-hashes.test.mjs: carried add-on copies agree with their recorded hashes (#862)"
if node "$ROOT/notebook/scripts/run-tests.mjs" "$ROOT/notebook/test/addon-carried-hashes.test.mjs" >"$TMP/addon-carried-hashes.log" 2>&1; then
  ok "addon-carried-hashes.test.mjs: its cases pass"
else
  cat "$TMP/addon-carried-hashes.log"
  bad "addon-carried-hashes.test.mjs: its cases fail"
fi

# night-proof.sh: the night proves the newest main commit that stage-for-run.sh accepts, never more than it allows.
section "night-proof.sh: the night proves the newest commit that can be proved (#820)"
NP="$ROOT/scenarios/night-proof.sh"
# Its own small repository: ONE and TWO change nothing the server image carries, THREE changes the notebook.
NP_REPO="$TMP/np-repo"
mkdir -p "$TMP/np-public/beta"
cp "$ROOT/stage.json" "$TMP/np-public/beta/stage.json"
mkdir -p "$NP_REPO/third-party/addons"
git -C "$NP_REPO" init -q
printf '#!/bin/sh
echo installer
' >"$NP_REPO/install-godspeed.sh"
printf '[]
' >"$NP_REPO/third-party/addons/sources.json"
git -C "$NP_REPO" add -A
git -C "$NP_REPO" -c user.name=t -c user.email=t@t commit -q -m one
NP_ONE=$(git -C "$NP_REPO" rev-parse HEAD)
echo two >"$NP_REPO/two"
git -C "$NP_REPO" add -A
git -C "$NP_REPO" -c user.name=t -c user.email=t@t commit -q -m two
NP_TWO=$(git -C "$NP_REPO" rev-parse HEAD)
mkdir -p "$NP_REPO/notebook"
echo changed >"$NP_REPO/notebook/x"
git -C "$NP_REPO" add -A
git -C "$NP_REPO" -c user.name=t -c user.email=t@t commit -q -m three
NP_THREE=$(git -C "$NP_REPO" rev-parse HEAD)
printf '%s:v2-sha-%s %s
' "$SFR_IMAGE" "$NP_TWO" "$SFR_DA" >"$TMP/np-images-two"
printf '%s:v2-sha-%s %s
' "$SFR_IMAGE" "$NP_ONE" "$SFR_DB" >"$TMP/np-images-one"
printf '%s:v2-sha-%s %s
' "$SFR_IMAGE" "$NP_THREE" "$SFR_DA" >"$TMP/np-images-three"
np() { # <images file> <head> <folder> [public raw]
  NP_OUT=$(GODSPEED_SCENARIO_REPO=$NP_REPO GODSPEED_SCENARIO_PUBLIC_RAW=${4:-file://$TMP/np-public} GODSPEED_SCENARIO_IMAGES=$1 \
    GITHUB_STEP_SUMMARY=$TMP/np-summary bash "$NP" "$2" "$3" 2>"$TMP/np.err"); NP_CODE=$?
}
: >"$TMP/np-summary"
np "$TMP/np-images-two" "$NP_THREE" "$TMP/np-1"
if [ "$NP_CODE" = 0 ] && [ "$(printf '%s\n' "$NP_OUT" | tail -1)" = "proof=$NP_TWO" ] \
  && [ "$(printf '%s\n' "$NP_OUT" | head -1)" = "ref=this-commit" ] \
  && [ "$(node "$ROOT/stage/stage.mjs" "$TMP/np-1/this-commit/stage.json" get productCommit)" = "$NP_TWO" ] \
  && grep -qF "The night proves ${NP_TWO:0:7}, the newest main commit whose server image exists; ${NP_THREE:0:7} is proved by the next night." "$TMP/np-summary"; then
  ok "a newest commit with no image yet: the night proves the next older one that has its own, and says so"
else
  bad "night fallback to the older commit (exit $NP_CODE: $NP_OUT; $(cat "$TMP/np.err"))"
fi
: >"$TMP/np-summary"
np "$TMP/np-images-three" "$NP_THREE" "$TMP/np-2"
if [ "$NP_CODE" = 0 ] && [ "$(printf '%s\n' "$NP_OUT" | tail -1)" = "proof=$NP_THREE" ] && [ ! -s "$TMP/np-summary" ]; then
  ok "a newest commit with its own image is proved itself, with no extra line in the summary"
else
  bad "night proves the newest commit when its image exists (exit $NP_CODE: $NP_OUT)"
fi
np "$TMP/np-images-one" "$NP_THREE" "$TMP/np-3"
if [ "$NP_CODE" = 0 ] && [ "$(printf '%s\n' "$NP_OUT" | tail -1)" = "proof=$NP_TWO" ]; then
  ok "an older commit is taken on the ancestor rule only when no image input changed in between"
else
  bad "night ancestor rule (exit $NP_CODE: $NP_OUT; $(cat "$TMP/np.err"))"
fi
np "$TMP/sfr-images-none" "$NP_THREE" "$TMP/np-4"
if [ "$NP_CODE" = 1 ] && ! printf '%s' "$NP_OUT" | grep -q proof= && grep -qF 'No commit in the newest 50' "$TMP/np.err"; then
  ok "no commit in the window can be proved: the night fails as before"
else
  bad "night with no image anywhere (exit $NP_CODE: $NP_OUT)"
fi
np "$TMP/np-images-two" "$NP_THREE" "$TMP/np-5" file:///no/such/place
if [ "$NP_CODE" = 1 ] && grep -qF 'could not be read' "$TMP/np.err" && ! grep -qF 'No commit in the newest 50' "$TMP/np.err"; then
  ok "another failure (the public stage unreadable) stops at once, not walked past"
else
  bad "night with an unreadable public stage (exit $NP_CODE: $(cat "$TMP/np.err"))"
fi
if grep -q 'night-proof.sh' "$ROOT/.github/workflows/scenarios.yml" && grep -q "steps.night.outputs.proof" "$ROOT/.github/workflows/scenarios.yml"; then
  ok "scenarios.yml uses night-proof.sh for the schedule and hands its commit to every job as proof"
else
  bad "scenarios.yml does not use night-proof.sh"
fi

# ===================================================== brief-a-week-of-mornings (2.0.0-beta.44)
# Eight mornings of one server on the frozen clock: each brief tells that day's mail, event and story and
# none of an earlier day's; the second button of day 1's keyboard is recorded in brief_answers (via button)
# and reaches the chat AI in Godspeed's words without a mail; on day 9 no collected item is older than seven
# days and day 1's brief is still kept; no collected item's words are in a synced file.
week_good() { # <folder>
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder"
  node - "$folder" <<'NODE'
const fs=require('fs'),path=require('path'),folder=process.argv[2];
const put=(file,value)=>fs.writeFileSync(path.join(folder,file),typeof value==='string'?value:JSON.stringify(value));
const numbers=[1,2,3,4,5,6,7,9],base=Date.parse('2026-12-14T00:00:00Z');
const day=n=>new Date(base+(n-1)*86400000).toISOString().slice(0,10);
const plan=numbers.map(n=>({n,day:day(n),mail:'WOMMAIL'+n+'Z',event:'WOMEVENT'+n+'Z',story:'WOMSTORY'+n+'Z'}));
put('plan.json',{base:'2026-12-14',mail_port:47862,days:plan});
put('markers.txt',plan.flatMap(d=>[d.mail,d.event,d.story]).join('\n')+'\n');
for(const d of plan){
 const text=`Good morning.\n\nA decision is waiting for you\n${d.n===1?'Options: 1. Take the first path now. 2. Take the second path later. 3. Leave it for now.\n':''}\nMail ${d.mail} from a colleague.\nCalendar ${d.event} at 10:00.\nMakers ${d.story} was announced.\n\nRead: Gmail (1), calendar Work (1), Personal AI (1 feed).\n`;
 put(`brief-day-${d.n}.json`,{day:d.day,text,delivery:{ok:true},cited:[]});
 const files=plan.filter(e=>e.n<=d.n&&Date.parse(e.day)>=Date.parse(d.day)-7*86400000).flatMap(e=>[`./gmail/${e.day}.jsonl`,`./calendar-work/${e.day}.jsonl`]);
 put(`items-day-${d.n}.txt`,[...files,'./status.json'].join('\n')+'\n');
 put(`collection-day-${d.n}.json`,[{source:'gmail',ok:true,count:1}]);
 put(`telegram-day-${d.n}.json`,{sent:[]});
 put(`ai-log-day-${d.n}.jsonl`,'');
 fs.writeFileSync(path.join(folder,`mail-server-day-${d.n}.txt`),'imap.server = "imap://127.0.0.1:47862"\n');
}
put('brief-day-1-at-day-9.json',JSON.parse(fs.readFileSync(path.join(folder,'brief-day-1.json'),'utf8')));
put('options-day-1.json',{day:'2026-12-14',language:'en',options:[1,2,3].map(n=>({n,main:1,headline:'A decision is waiting for you',text:['Take the first path now','Take the second path later','Leave it for now'][n-1]}))});
const keyboard=['1: Take the first path now','2: Take the second path later','3: Leave it for now'];
put('telegram-day-1.json',{sent:[{chat_id:31415,text:`Good morning. ${plan[0].mail} a decision is waiting.`,buttons:[]},{chat_id:31415,text:'Answer with a number.',buttons:[],keyboard:keyboard.map(t=>[t])}]});
put('option-message.txt',keyboard[1]);
put('option-said-at.txt','2026-12-10T10:00:00.000Z\n');
const row={id:'a1',day:'2026-12-14',option:2,main:1,headline:'A decision is waiting for you',option_text:'Take the second path later',answered_at:'2026-12-10T10:00:01Z',via:'button'};
put('answers-final.json',[row]);
put('ai-log-day-1.jsonl',[
 {t:Date.parse('2026-12-10T09:55:00.000Z'),message:`{"kind":"morning-brief","items":[{"id":"i1","what":"${plan[0].mail} which plan"}]}`},
 {t:Date.parse('2026-12-10T10:00:02.000Z'),message:"I choose option 2 of this morning's brief: Take the second path later."}].map(x=>JSON.stringify(x)).join('\n')+'\n');
put('synced-hits.txt','searched\n');
NODE
}
W=$TMP/week
week_good "$W/good"
passes 'eight mornings that tell each thing once, the second button recorded, nothing older than seven days, no mail in a synced file' \
  brief-a-week-of-mornings "$W/good" 'eight mornings each told'

copy "$W/good" "$W/repeat-mail"
sed -i 's/Mail WOMMAIL2Z/Mail WOMMAIL1Z and WOMMAIL2Z/' "$W/repeat-mail/brief-day-2.json"
refuses "a day 2 brief that tells day 1's mail again" brief-a-week-of-mornings "$W/repeat-mail" 'morning 2 (2026-12-15): the brief tells morning 1'"'"'s mail (WOMMAIL1Z) again'

copy "$W/good" "$W/repeat-story"
sed -i 's/Makers WOMSTORY3Z/Makers WOMSTORY1Z and WOMSTORY3Z/' "$W/repeat-story/brief-day-3.json"
refuses 'story 1 told on day 3' brief-a-week-of-mornings "$W/repeat-story" "morning 3 (2026-12-16): the brief tells morning 1's feed story (WOMSTORY1Z) again"

copy "$W/good" "$W/repeat-event"
sed -i 's/Calendar WOMEVENT4Z/Calendar WOMEVENT3Z and WOMEVENT4Z/' "$W/repeat-event/brief-day-4.json"
refuses "a day 4 brief that tells day 3's event again" brief-a-week-of-mornings "$W/repeat-event" "morning 4 (2026-12-17): the brief tells morning 3's calendar event"

copy "$W/good" "$W/missing-story"
sed -i 's/WOMSTORY5Z/a story/' "$W/missing-story/brief-day-5.json"
refuses "a day 5 brief without that day's story" brief-a-week-of-mornings "$W/missing-story" "morning 5 (2026-12-18): the brief does not tell that day's feed story (WOMSTORY5Z)"

copy "$W/good" "$W/no-brief"
printf '{}\n' >"$W/no-brief/brief-day-6.json"
refuses 'a day with no brief kept' brief-a-week-of-mornings "$W/no-brief" 'morning 6 (2026-12-19): the notebook kept no brief for the day'

copy "$W/good" "$W/no-keyboard"
printf '{"sent":[{"chat_id":31415,"text":"Good morning. WOMMAIL1Z a decision is waiting.","buttons":[]}]}\n' >"$W/no-keyboard/telegram-day-1.json"
refuses 'a day 1 without a keyboard' brief-a-week-of-mornings "$W/no-keyboard" 'no keyboard of options was sent after the brief'

copy "$W/good" "$W/keyboard-before"
node -e 'const fs=require("fs"),f=process.argv[1],d=JSON.parse(fs.readFileSync(f,"utf8"));d.sent.reverse();fs.writeFileSync(f,JSON.stringify(d))' "$W/keyboard-before/telegram-day-1.json"
refuses 'a keyboard that came before the brief' brief-a-week-of-mornings "$W/keyboard-before" 'no keyboard of options was sent after the brief'

copy "$W/good" "$W/few-buttons"
node -e 'const fs=require("fs"),f=process.argv[1],d=JSON.parse(fs.readFileSync(f,"utf8"));d.sent[1].keyboard=d.sent[1].keyboard.slice(0,2);fs.writeFileSync(f,JSON.stringify(d))' "$W/few-buttons/telegram-day-1.json"
refuses 'a keyboard with fewer buttons than options' brief-a-week-of-mornings "$W/few-buttons" 'the keyboard has 2 buttons for 3 options'

copy "$W/good" "$W/typed-other"
printf '2: something else' >"$W/typed-other/option-message.txt"
refuses "an owner's message that is not the second button's text" brief-a-week-of-mornings "$W/typed-other" 'is not the exact text of the second button'

copy "$W/good" "$W/no-answer"
printf '[]\n' >"$W/no-answer/answers-final.json"
refuses 'brief_answers with no answer' brief-a-week-of-mornings "$W/no-answer" 'holds no answer after the second button was pressed'

copy "$W/good" "$W/option-three"
sed -i 's/"option":2/"option":3/' "$W/option-three/answers-final.json"
refuses 'brief_answers without option 2' brief-a-week-of-mornings "$W/option-three" 'holds no answer for option 2'

copy "$W/good" "$W/via-number"
sed -i 's/"via":"button"/"via":"number"/' "$W/via-number/answers-final.json"
refuses 'an answer recorded as typed number when a button was pressed' brief-a-week-of-mornings "$W/via-number" 'recorded via "number"'

copy "$W/good" "$W/mail-in-answers"
sed -i 's/"headline":"A decision is waiting for you"/"headline":"WOMMAIL1Z which plan"/' "$W/mail-in-answers/answers-final.json"
refuses "a mail's words in brief_answers" brief-a-week-of-mornings "$W/mail-in-answers" "brief_answers holds a mail's words (WOMMAIL1Z)"

copy "$W/good" "$W/ai-without-option"
printf '%s\n' '{"t":1796896802000,"message":"Thanks, noted."}' >"$W/ai-without-option/ai-log-day-1.jsonl"
refuses 'a chat request that never names option 2' brief-a-week-of-mornings "$W/ai-without-option" "does not name option 2 in Godspeed's words"

copy "$W/good" "$W/ai-with-mail"
printf '%s\n' '{"t":1796896802000,"message":"I choose option 2 of this morning'"'"'s brief: Take the second path later. WOMMAIL1Z which plan should we back"}' >"$W/ai-with-mail/ai-log-day-1.jsonl"
refuses "an AI request that holds a mail's words" brief-a-week-of-mornings "$W/ai-with-mail" "the chat AI was given a mail's words (WOMMAIL1Z)"

copy "$W/good" "$W/old-file"
printf './gmail/2026-12-14.jsonl\n./gmail/2026-12-22.jsonl\n./status.json\n' >"$W/old-file/items-day-9.txt"
refuses 'a day file of day 1 still there on day 9' brief-a-week-of-mornings "$W/old-file" 'hold a day file of 2026-12-14'

copy "$W/good" "$W/no-new-file"
printf './gmail/2026-12-20.jsonl\n./status.json\n' >"$W/no-new-file/items-day-9.txt"
refuses 'no day file of day 9' brief-a-week-of-mornings "$W/no-new-file" 'hold no day file of that day'

copy "$W/good" "$W/day1-lost"
printf '{"day":"2026-12-14","text":"something else"}\n' >"$W/day1-lost/brief-day-1-at-day-9.json"
refuses "day 1's brief no longer kept on day 9" brief-a-week-of-mornings "$W/day1-lost" "day 1's brief is no longer kept as it was written"

copy "$W/good" "$W/real-gmail"
printf 'imap.server = "imaps://imap.gmail.com:993"\n' >"$W/real-gmail/mail-server-day-3.txt"
refuses 'the mail account pointing at real Gmail' brief-a-week-of-mornings "$W/real-gmail" "morning 3 (2026-12-16): the mail account's settings name Gmail itself"

copy "$W/good" "$W/wrong-port"
printf 'imap.server = "imap://127.0.0.1:41999"\n' >"$W/wrong-port/mail-server-day-4.txt"
refuses 'the mail account on another port than the stand-in' brief-a-week-of-mornings "$W/wrong-port" "morning 4 (2026-12-17): the mail account's settings do not name the mailbox stand-in's port 47862"

copy "$W/good" "$W/no-account"
printf 'no account.toml\n' >"$W/no-account/mail-server-day-2.txt"
refuses 'no mail account settings at all' brief-a-week-of-mornings "$W/no-account" "morning 2 (2026-12-15): the mail account's settings do not name 127.0.0.1"

copy "$W/good" "$W/synced-hit"
printf 'searched\n./notebook/notes/n1.md\n' >"$W/synced-hit/synced-hits.txt"
refuses 'a marker found in a synced file' brief-a-week-of-mornings "$W/synced-hit" "a collected item's words are in the synced notebook folder (./notebook/notes/n1.md)"

copy "$W/good" "$W/no-plan"
rm "$W/no-plan/plan.json"
refuses 'a folder without the plan' brief-a-week-of-mornings "$W/no-plan" 'plan.json'

# the mailbox stand-in: exactly the mails of inbox.json, changed when the file changes; nine mails as before without it
WEEK_MAIL=$(node -e '
const fs=require("fs"),os=require("os"),path=require("path"),net=require("net");
const F=require(process.argv[1]+"/tools/test-mc-mail-imap-fixture.js"),M=require(process.argv[1]+"/scenarios/mail-fixture.cjs");
(async()=>{
 const out=fs.mkdtempSync(path.join(os.tmpdir(),"week-mail-")),f=await F.start();
 const subjects=async()=>{
  const sock=net.connect(f.port,"127.0.0.1");let buf="";sock.on("data",d=>{buf+=d});
  const send=async(c,tag)=>{sock.write(tag+" "+c+"\r\n");for(let i=0;i<100&&!buf.includes(tag+" OK");i++)await new Promise(r=>setTimeout(r,20))};
  await new Promise(r=>setTimeout(r,100));
  await send("LOGIN "+F.USER+" "+F.PASSWORD,"a1");await send("SELECT \"INBOX\"","a2");buf="";
  await send("UID FETCH 1:* (BODY.PEEK[])","a3");const got=buf;sock.destroy();
  return [...got.matchAll(/^Subject: (.*)\r$/gm)].map(m=>m[1]);
 };
 const dates=async()=>{};
 const list=[{from:"Ann <ann@example.invalid>",subject:"first mail",text:"one",date:"2026-12-14T04:00:00Z"},{from:"Bo <bo@example.invalid>",subject:"second mail",text:"two",date:"2026-12-15T04:00:00Z"}];
 const follow=M.follow(F,f,out);
 const without=follow();                                   // no inbox.json yet: nothing is read
 fs.writeFileSync(path.join(out,"inbox.json"),JSON.stringify(list));
 const read1=follow(),first=await subjects();
 const same=follow();                                       // the same text again changes nothing
 fs.writeFileSync(path.join(out,"inbox.json"),JSON.stringify([...list,{from:"Cy <cy@example.invalid>",subject:"third mail",text:"three",date:"2026-12-16T04:00:00Z"}]));
 const read2=follow(),second=await subjects();
 const firstRaw=f.boxes.INBOX.messages[0].raw;
 console.log(JSON.stringify({without,read1,first,same,read2,second,dated:/Date: Mon, 14 Dec 2026 04:00:00 GMT/.test(firstRaw)}));
 await f.close();process.exit(0);
})();' "$ROOT" 2>&1)
if [ "$WEEK_MAIL" = '{"without":false,"read1":true,"first":["first mail","second mail"],"same":false,"read2":true,"second":["first mail","second mail","third mail"],"dated":true}' ]; then
  ok "mail fixture: the inbox is exactly what inbox.json lists, each mail dated as listed, and changed when the file changes"
else
  bad "mail fixture with inbox.json is not as expected: $WEEK_MAIL"
fi

# the AI stand-in: the same answers as before, a log of each request, and the writer's draft from the items
WEEK_AI=$(node -e '
const {spawn}=require("child_process"),fs=require("fs"),os=require("os"),path=require("path"),http=require("http");
const log=path.join(fs.mkdtempSync(path.join(os.tmpdir(),"week-ai-")),"log.jsonl"),port=47800+Math.floor(Math.random()*90);
const child=spawn(process.execPath,[process.argv[1]+"/scenarios/brief-ai-fixture.mjs",String(port),"--log",log],{stdio:"ignore"});
const ask=body=>new Promise(res=>{const r=http.request({host:"127.0.0.1",port,method:"POST",path:"/v1/chat/completions",headers:{"content-type":"application/json"}},x=>{let s="";x.on("data",d=>s+=d);x.on("end",()=>res(s))});r.on("error",()=>res(""));r.end(JSON.stringify(body))});
(async()=>{
 for(let i=0;i<50;i++){const a=await ask({messages:[{role:"user",content:"ping"}]});if(a)break;await new Promise(r=>setTimeout(r,100))}
 fs.writeFileSync(log,"");
 const content=a=>JSON.parse(a).choices[0].message.content;
 const hello=content(await ask({messages:[{role:"user",content:"Hello"}]}));
 const verify=JSON.parse(content(await ask({messages:[{role:"user",content:"{\"kind\":\"brief-verification\"}"}]}))).passed;
 const items=[{id:"i1",kind:"mail",what:"[decide] which plan should we back? WOMMAIL1Z please pick"},{id:"i2",kind:"calendar",what:"WOMEVENT1Z team review"}];
 const draft=JSON.parse(content(await ask({messages:[{role:"user",content:JSON.stringify({kind:"morning-brief",context:{likelihoods:["likely","unlikely"],items}})}]})));
 const none=JSON.parse(content(await ask({messages:[{role:"user",content:JSON.stringify({kind:"morning-brief",context:{items:[],next_line:"Next: take a walk"}})}]})));
 const streamed=await new Promise(res=>{const r=http.request({host:"127.0.0.1",port,method:"POST",path:"/v1/chat/completions",headers:{"content-type":"application/json"}},x=>{let s="";x.on("data",d=>s+=d);x.on("end",()=>res(s))});r.end(JSON.stringify({stream:true,messages:[{role:"user",content:"Hi"}]}))});
 const logged=fs.readFileSync(log,"utf8").split("\n").filter(Boolean).map(l=>JSON.parse(l));
 child.kill();
 console.log(JSON.stringify({hello,verify,main:draft.main.length,options:draft.main[0]?.options.length,cites:draft.main[0]?.happened.cites,day:draft.day.map(d=>d.cites),likelihood:draft.main[0]?.means.likelihood,headline:draft.main[0]?.headline,none:none.day.map(d=>d.text),streamed:streamed.includes("data: [DONE]"),logged:logged.length,loggedFirst:logged[0].message,timed:Number.isFinite(logged[0].t)}));
 process.exit(0);
})();' "$ROOT" 2>&1)
if [ "$WEEK_AI" = '{"hello":"Connected.","verify":true,"main":1,"options":3,"cites":["i1"],"day":[["i2"]],"likelihood":"likely","headline":"which plan should we back","none":["Next: take a walk"],"streamed":true,"logged":5,"loggedFirst":"Hello","timed":true}' ]; then
  ok "AI stand-in: answers as before, logs each request, writes the draft of the brief's shape from the items (the [decide] item as the one main item with three options), and streams when asked"
else
  bad "AI stand-in is not as expected: $WEEK_AI"
fi

# the sources' stand-in (shared with the other brief scenarios): serves what sources.json names, read again on every request
if command -v openssl >/dev/null 2>&1; then
  WEEK_SRC_DIR=$TMP/week-sources
  mkdir -p "$WEEK_SRC_DIR"
  if node "$ROOT/scenarios/brief-sources-fixture.mjs" certs "$WEEK_SRC_DIR/tls" >"$WEEK_SRC_DIR/openssl.log" 2>&1; then
    WEEK_SRC=$(node -e '
const {spawn}=require("child_process"),fs=require("fs"),path=require("path"),https=require("https");
const dir=process.argv[2],port=47900+Math.floor(Math.random()*90);
const child=spawn(process.execPath,[process.argv[1]+"/scenarios/brief-sources-fixture.mjs","serve",String(port),dir,path.join(dir,"tls")],{stdio:"ignore"});
const ca=fs.readFileSync(path.join(dir,"tls","ca.pem"));
const get=p=>new Promise(res=>{const r=https.get({host:"127.0.0.1",port,path:p,ca},x=>{let s="";x.on("data",d=>s+=d);x.on("end",()=>res(x.statusCode+" "+x.headers["content-type"]+" "+s))});r.on("error",e=>res("error"))});
(async()=>{
 for(let i=0;i<50&&!fs.existsSync(path.join(dir,"sources-ready"));i++)await new Promise(r=>setTimeout(r,100));
 fs.writeFileSync(path.join(dir,"sources.json"),JSON.stringify({"/a.ics":{status:200,type:"text/calendar",body:"ONE"},"/gone.ics":{status:404,body:"gone"},"/down.ics":{status:"drop"}}));
 const one=await get("/a.ics"),gone=await get("/gone.ics"),down=await get("/down.ics"),unnamed=await get("/other");
 fs.writeFileSync(path.join(dir,"sources.json"),JSON.stringify({"/a.ics":{status:200,type:"text/calendar",body:"TWO"}}));
 const two=await get("/a.ics");
 const log=fs.readFileSync(path.join(dir,"sources-requests.jsonl"),"utf8").split("\n").filter(Boolean).map(l=>JSON.parse(l));
 child.kill();
 console.log(JSON.stringify({one,gone,down,unnamed,two,log:log.map(l=>l.path+" "+l.status),timed:log.every(l=>Number.isFinite(l.t))}));
 process.exit(0);
})();' "$ROOT" "$WEEK_SRC_DIR" 2>&1)
    if [ "$WEEK_SRC" = '{"one":"200 text/calendar ONE","gone":"404 text/plain gone","down":"error","unnamed":"404 text/plain Not found","two":"200 text/calendar TWO","log":["/a.ics 200","/gone.ics 404","/down.ics drop","/other 404","/a.ics 200"],"timed":true}' ]; then
      ok "sources stand-in: serves what sources.json names over HTTPS, reads it again on every request, closes the connection on drop, and logs each request"
    else
      bad "sources stand-in is not as expected: $WEEK_SRC"
    fi
  else
    bad "sources stand-in could not be tested: its certificate was not made ($(tr -d '\n' <"$WEEK_SRC_DIR/openssl.log" | cut -c1-120))"
  fi
else
  ok "sources stand-in: skipped, this machine has no openssl to make its test certificate"
fi
if grep -q 'brief-a-week-of-mornings' "$ROOT/scenarios/scenario-catalog.tsv" && grep -q '^brief-a-week-of-mornings	release$' "$ROOT/scenarios/scenario-gate.tsv"; then
  ok "brief-a-week-of-mornings is in the catalog and in the release gate"
else
  bad "brief-a-week-of-mornings is missing from the catalog or the release gate"
fi

# ============================================================ brief-failures-say-so (2.0.0-beta.44, ticket 21)
section 'brief-failures-say-so'
BF=$TMP/bf
BF_OWNER=31415
BF_PRELUDE='const fs=require("fs"),path=require("path"),dir=process.argv[1];
const J=n=>JSON.parse(fs.readFileSync(path.join(dir,n),"utf8"));
const W=(n,o)=>fs.writeFileSync(path.join(dir,n),typeof o==="string"?o:JSON.stringify(o));
const OWNER='"$BF_OWNER"';
'
# Older evidence: the brief ends with the closing line, the owner receives one credit sentence,
# and round C records the two resends that the older delivery checker used to make.
bf_good() { # <folder>
  rm -rf "$1"; mkdir -p "$1"
  node -e "$BF_PRELUDE"'
const word=(de)=>({de});
const words={"closing.read":word("Gelesen: {list}."),"closing.not-read":word("Nicht gelesen: {list}."),
 "closing.reason.not-connected":word("nicht verbunden"),"closing.reason.refused":word("der Dienst hat abgelehnt"),"closing.reason.not-collected":word("nicht gesammelt"),"closing.reason.earlier":word("zuletzt am {day}"),
 "closing.reason.unreachable":word("sie war nicht erreichbar"),"closing.reason.not-a-calendar":word("das ist kein Kalender"),
 "closing.reason.not-supported":word("hier nicht möglich"),"closing.reason.timeout":word("zu langsam"),"closing.reason.failed":word("fehlgeschlagen"),
 "failure.ai-credit":word("Der Brief von heute konnte nicht geschrieben werden: Dein KI-Konto bei {provider} hat kein Guthaben mehr. Lade dort Guthaben auf und frage mich nach dem Brief."),
 "failure.ai-credit-unnamed":word("Der Brief von heute konnte nicht geschrieben werden: Dein KI-Konto hat kein Guthaben mehr. Lade Guthaben auf und frage mich nach dem Brief.")};
W("words.json",words);
const briefA="Guten Morgen.\n\nHeute um 09:00: Besprechung.\n\nGelesen: dein Notizbuch und Tagebuch. Nicht gelesen: Gmail (der Dienst hat abgelehnt), Arbeit (der Dienst hat abgelehnt), Familie (sie war nicht erreichbar).";
const check="Gmail und der Kalender Arbeit sind nicht mehr verbunden. Morgen früh fehlen sie im Brief.";
const sentence="Der Brief von heute konnte nicht geschrieben werden: Dein KI-Konto bei 127.0.0.1 hat kein Guthaben mehr. Lade dort Guthaben auf und frage mich nach dem Brief.";
const msg=(text,n)=>({chat_id:OWNER,text,message_id:100+n,buttons:[],t:1});
const ask=(refused)=>refused?{method:"sendMessage",authorized:true,chat_id:OWNER,refused:true,code:403}:{method:"sendMessage",authorized:true,chat_id:OWNER};
const rec=(sent,requests,refused)=>Object.assign({sent,requests,edits:[],calls:{},deleted:[],actions:[]},refused.length?{refused}:{});
const refusal={method:"sendMessage",chat_id:OWNER,text:briefA,code:403,description:"Forbidden: bot was blocked by the user"};
W("tg-start.json",rec([msg("Hallo, ich bin Godspeed.",1)],[ask()],[]));
W("tg-a-brief.json",rec([msg("Hallo, ich bin Godspeed.",1),msg(briefA,2)],[ask(),ask()],[]));
W("tg-a-check.json",rec([msg("Hallo, ich bin Godspeed.",1),msg(briefA,2),msg(check,3)],[ask(),ask(),ask()],[]));
const upto3=[msg("Hallo, ich bin Godspeed.",1),msg(briefA,2),msg(check,3)];
W("tg-b-brief.json",rec([...upto3,msg(sentence,4)],[ask(),ask(),ask(),ask()],[]));
const chat=[...upto3,msg(sentence,4),msg("Connected.",5),msg("Connected.",6)];
const sends=[ask(),ask(),ask(),ask(),ask(),ask()];
W("tg-b-chat.json",rec(chat,sends,[]));
W("tg-c-brief.json",rec(chat,[...sends,ask(true)],[refusal]));
W("tg-c-11.json",rec(chat,[...sends,ask(true),ask(true)],[refusal,refusal]));
W("tg-c-31.json",rec([...chat,msg(briefA,7)],[...sends,ask(true),ask(true),ask()],[refusal,refusal]));
W("tg-c-41.json",rec([...chat,msg(briefA,7)],[...sends,ask(true),ask(true),ask()],[refusal,refusal]));
W("kept-a.json",{day:"2026-12-11",text:briefA,delivery:"telegram"});
W("kept-b.json",{day:"2026-12-11",text:sentence,failed:true,delivery:"notebook"});
W("kept-c-brief.json",{day:"2026-12-11",text:briefA,delivery:"telegram"});
W("kept-c-41.json",{day:"2026-12-11",text:briefA,delivery:"telegram"});
W("day-file-c-41.json",{day:"2026-12-11",text:briefA,delivery:"telegram",resends:[{at:"2026-12-11T09:41:00Z",ok:false},{at:"2026-12-11T10:01:00Z",ok:true}]});
W("collection-status-a.json",{sources:[{source:"gmail",ok:false,error_kind:"refused"}]});
W("marks.json",{b_brief_end:1000,b_say_at:1900});
for(const w of ["a-collect","a-brief","c-collect","c-brief"])W("mail-server-"+w+".txt","imap.server = \"imap://127.0.0.1:47861\"\n");
W("mail-commands-a-collect.json",["CAPABILITY","LOGIN"]);
W("mail-commands-c-collect.json",["CAPABILITY","LOGIN","CAPABILITY","LOGIN","SELECT \"INBOX\"","UID FETCH 1:* (FLAGS)"]);
W("ai-log.jsonl",[{t:900,message:"the brief that was refused"},{t:2000,message:"[godspeed-brief] "+sentence+"\n\nHallo"},{t:3000,message:"Danke"}].map(x=>JSON.stringify(x)).join("\n")+"\n");
for(const n of ["brief","11","31","41"])W("hermes-jobs-c-"+n+".json",{jobs:[{name:"Morning brief",last_status:"delivery_failed",last_delivery_error:"Forbidden: bot was blocked by the user"}]});
' "$1"
}
bf_case() { # <case> <words the verdict has to say> <js that spoils the folder>
  local d="$BF-$((++BF_N))"
  bf_good "$d"
  node -e "$BF_PRELUDE$3" "$d"
  refuses "$1" brief-failures-say-so "$d" "$2"
}
BF_N=0
bf_good "$BF-good"
BF_PASS='missing sources were named, an AI out of credit still brought one real brief and no error sentence, and the saved brief stayed available when Telegram refused delivery'
passes 'brief-failures-say-so: a legacy folder with its historic resends passes' brief-failures-say-so "$BF-good" "$BF_PASS"

# Current evidence: the checker has no Telegram requests and the original stays available with a notice.
BF_CURRENT="$BF-current"
bf_good "$BF_CURRENT"
node -e "$BF_PRELUDE"'
const notice="Ich konnte nicht bestätigen, dass das heutige Morgenbriefing angekommen ist. Lies es auf der Startseite deines Notizbuchs oder frag mich danach.";
const words=J("words.json");words["failure.delivery-unconfirmed"]={de:notice};W("words.json",words);
for(const round of ["11","31","41"])W("tg-c-"+round+".json",J("tg-c-brief.json"));
const kept=J("kept-c-brief.json");
W("kept-c-41.json",{...kept,notice});
W("day-file-c-41.json",{...kept,delivery_failed:"2026-12-11T09:41:00Z",not_delivered:notice});
' "$BF_CURRENT"
passes 'brief-failures-say-so: the saved brief stays available after an unconfirmed delivery' brief-failures-say-so "$BF_CURRENT" "$BF_PASS"
# Since 20 December 2026: an AI out of credit still brings a real brief, built from the records, which opens
# with the sentence on adding credit and carries no error sentence; the chat is not told any failure.
BF_REAL="$BF-real-brief"; cp -R "$BF_CURRENT" "$BF_REAL"
node -e "$BF_PRELUDE"'
const words=J("words.json");
words["without-ai.ai-credit"]={de:"Dein KI-Konto bei {provider} hat kein Guthaben mehr, darum habe ich dieses Briefing ohne die KI zusammengestellt. Lade dort Guthaben auf oder verbinde eine andere KI unter Settings, Your AI."};
words["without-ai.ai-credit-unnamed"]={de:"Dein KI-Konto hat kein Guthaben mehr, darum habe ich dieses Briefing ohne die KI zusammengestellt. Lade dort Guthaben auf oder verbinde eine andere KI unter Settings, Your AI."};
words["next.label"]={de:"Als Nächstes:"};
W("words.json",words);
const brief="Dein KI-Konto bei 127.0.0.1 hat kein Guthaben mehr, darum habe ich dieses Briefing ohne die KI zusammengestellt. Lade dort Guthaben auf oder verbinde eine andere KI unter Settings, Your AI.\n\nFür deine Gesundheit ist heute nichts Neues aufgezeichnet.\n\nAls Nächstes: Nenne mir ein Ziel und seinen ersten Schritt.";
for(const name of ["tg-b-brief.json","tg-b-chat.json","tg-c-brief.json","tg-c-11.json","tg-c-31.json","tg-c-41.json"]){const t=J(name);t.sent[3].text=brief;W(name,t);}
W("kept-b.json",{day:"2026-12-11",text:brief,fallback:true,delivery:"telegram"});
W("ai-log.jsonl",[{t:900,message:"the brief that was refused"},{t:2000,message:"Hallo"},{t:3000,message:"Danke"}].map(x=>JSON.stringify(x)).join("\n")+"\n");
' "$BF_REAL"
passes 'brief-failures-say-so: an AI out of credit still brings one real brief that says what to do' brief-failures-say-so "$BF_REAL" "$BF_PASS"
bf_real_case() { # <case> <words the verdict has to say> <js that spoils the folder>
  local d="$BF-real-$((++BF_N))"
  cp -R "$BF_REAL" "$d"
  node -e "$BF_PRELUDE$3" "$d"
  refuses "$1" brief-failures-say-so "$d" "$2"
}
bf_real_case 'brief-failures-say-so: a round B brief that carries a failure sentence is refused' 'carries an error sentence (failure.ai-credit)' \
  'const t=J("tg-b-brief.json");t.sent[3].text+="\n\nDer Brief von heute konnte nicht geschrieben werden: Dein KI-Konto bei X hat kein Guthaben mehr. Lade dort Guthaben auf und frage mich nach dem Brief.";W("tg-b-brief.json",t);'
bf_real_case 'brief-failures-say-so: a round B brief that says its checks refused it is refused' 'carries an error sentence (checks)' \
  'const t=J("tg-b-brief.json");t.sent[3].text+="\n\nThe checks refused both drafts.";W("tg-b-brief.json",t);'
bf_real_case 'brief-failures-say-so: a round B brief that does not say how to add credit is refused' 'does not open with the sentence on adding credit' \
  'const t=J("tg-b-brief.json");t.sent[3].text=t.sent[3].text.split("\n\n").slice(1).join("\n\n");W("tg-b-brief.json",t);'
bf_real_case 'brief-failures-say-so: a round B brief without its next step is refused' 'has no "Als Nächstes:" line' \
  'const t=J("tg-b-brief.json");t.sent[3].text=t.sent[3].text.replace(/\n\nAls Nächstes:.*$/s,"");W("tg-b-brief.json",t);'
bf_real_case 'brief-failures-say-so: a round B that kept the day as failed is refused' 'says the brief failed' \
  'const k=J("kept-b.json");k.failed=true;W("kept-b.json",k);'
bf_real_case 'brief-failures-say-so: a round B chat request that carries a failure sentence is refused' 'request for "Hallo" carries an error sentence' \
  'const l=fs.readFileSync(path.join(dir,"ai-log.jsonl"),"utf8").split("\n").filter(Boolean).map(x=>JSON.parse(x));l[1].message="[godspeed-brief] Der Brief von heute konnte nicht geschrieben werden: Dein KI-Konto bei X hat kein Guthaben mehr. Lade dort Guthaben auf und frage mich nach dem Brief.\n\nHallo";W("ai-log.jsonl",l.map(x=>JSON.stringify(x)).join("\n")+"\n");'
BF_UNEXPECTED_SEND="$BF-unexpected-send"; cp -R "$BF_CURRENT" "$BF_UNEXPECTED_SEND"
node -e "$BF_PRELUDE"'
const t=J("tg-c-41.json");t.requests.push({method:"sendMessage",authorized:true,chat_id:OWNER});W("tg-c-41.json",t);
' "$BF_UNEXPECTED_SEND"
refuses 'brief-failures-say-so: the current delivery checker must stay silent' brief-failures-say-so "$BF_UNEXPECTED_SEND" 'the delivery checker attempted to send the brief'
BF_MISSING_NOTICE="$BF-missing-notice"; cp -R "$BF_CURRENT" "$BF_MISSING_NOTICE"
cp "$BF_MISSING_NOTICE/kept-c-brief.json" "$BF_MISSING_NOTICE/kept-c-41.json"
refuses 'brief-failures-say-so: the current saved brief needs its unconfirmed notice' brief-failures-say-so "$BF_MISSING_NOTICE" 'the saved brief has no notice that delivery was unconfirmed'
bf_case 'brief-failures-say-so: a round A brief that names Gmail after the word for Read is refused' 'round A' \
  'const k=J("kept-a.json"),t=J("tg-a-brief.json");t.sent[1].text=t.sent[1].text.replace("Gelesen: dein","Gelesen: Gmail, dein");W("tg-a-brief.json",t);'
bf_case 'brief-failures-say-so: a round A that never names Gmail among what was not read is refused' 'Gmail is missing after' \
  'const t=J("tg-a-brief.json");t.sent[1].text=t.sent[1].text.replace("Gmail (der Dienst hat abgelehnt), ","");W("tg-a-brief.json",t);'
bf_case 'brief-failures-say-so: a round A source without a reason is refused' 'without a reason' \
  'const t=J("tg-a-brief.json");t.sent[1].text=t.sent[1].text.replace("Familie (sie war nicht erreichbar)","Familie");W("tg-a-brief.json",t);'
bf_case 'brief-failures-say-so: a round A brief that does not end with the closing line is refused' 'does not end with the closing line' \
  'const t=J("tg-a-brief.json");t.sent[1].text+="\n\nBis morgen.";W("tg-a-brief.json",t);'
bf_case 'brief-failures-say-so: a round A without the connection check message is refused' 'connection check sent 0 messages' \
  'W("tg-a-check.json",J("tg-a-brief.json"));'
bf_case 'brief-failures-say-so: a round A connection check that does not name Arbeit is refused' 'does not name Arbeit' \
  'const t=J("tg-a-check.json");t.sent[2].text="Gmail ist nicht mehr verbunden.";W("tg-a-check.json",t);'
bf_case 'brief-failures-say-so: a round B where Telegram received nothing is refused' 'Telegram received nothing' \
  'W("tg-b-brief.json",J("tg-a-check.json"));'
bf_case 'brief-failures-say-so: a round B message that is not the prewritten sentence is refused' 'not the prewritten sentence' \
  'const t=J("tg-b-brief.json");t.sent[3].text="Es ist etwas schiefgegangen.";W("tg-b-brief.json",t);'
bf_case 'brief-failures-say-so: a round B that also sent a second message is refused' 'not only the failure sentence' \
  'const t=J("tg-b-brief.json");t.sent.push({chat_id:OWNER,text:"Noch ein Brief",message_id:300,buttons:[],t:1});W("tg-b-brief.json",t);'
bf_case 'brief-failures-say-so: a round B day record that does not say failed is refused' 'failed: true' \
  'const k=J("kept-b.json");k.failed=false;W("kept-b.json",k);'
bf_case 'brief-failures-say-so: a round B where the AI stand-in received a call before Hallo is refused' 'call(s) after the refused brief and before' \
  'W("ai-log.jsonl",fs.readFileSync(path.join(dir,"ai-log.jsonl"),"utf8").replace("{\"t\":2000","{\"t\":1500,\"message\":\"unasked\"}\n{\"t\":2000"));'
bf_case 'brief-failures-say-so: a round B where Danke still carries the failure sentence is refused' 'request for "Danke" still carries' \
  'const l=fs.readFileSync(path.join(dir,"ai-log.jsonl"),"utf8").split("\n").filter(Boolean).map(x=>JSON.parse(x));l[2].message="Der Brief von heute konnte nicht geschrieben werden: Dein KI-Konto bei X hat kein Guthaben mehr. Lade dort Guthaben auf und frage mich nach dem Brief.\n\nDanke";W("ai-log.jsonl",l.map(x=>JSON.stringify(x)).join("\n")+"\n");'
bf_case 'brief-failures-say-so: a round B where Hallo does not carry the failure sentence is refused' 'request for "Hallo" does not carry' \
  'const l=fs.readFileSync(path.join(dir,"ai-log.jsonl"),"utf8").split("\n").filter(Boolean).map(x=>JSON.parse(x));l[1].message="Hallo";W("ai-log.jsonl",l.map(x=>JSON.stringify(x)).join("\n")+"\n");'
bf_case 'brief-failures-say-so: a round C with a third resend is refused' 'a third resend' \
  'const t=J("tg-c-41.json");t.requests.push({method:"sendMessage",authorized:true,chat_id:OWNER});W("tg-c-41.json",t);'
bf_case 'brief-failures-say-so: a round C with no resend after 11 minutes is refused' 'no resend after the 11-minute step' \
  'W("tg-c-11.json",J("tg-c-brief.json"));'
bf_case 'brief-failures-say-so: a round C with no second resend after 31 minutes is refused' 'no second resend' \
  'W("tg-c-31.json",J("tg-c-11.json"));W("tg-c-41.json",J("tg-c-11.json"));'
bf_case 'brief-failures-say-so: a round C where the second resend is not accepted is refused' 'was not accepted' \
  'const t=J("tg-c-31.json");t.sent.pop();W("tg-c-31.json",t);W("tg-c-41.json",t);'
bf_case 'brief-failures-say-so: a round A source with only the general words for not read is refused' 'without a reason' \
  'const t=J("tg-a-brief.json");t.sent[1].text=t.sent[1].text.replace("Gmail (der Dienst hat abgelehnt)","Gmail (nicht gesammelt)");W("tg-a-brief.json",t);'
bf_case 'brief-failures-say-so: a round A calendar with the reason of another source is refused' 'without a reason' \
  'const t=J("tg-a-brief.json");t.sent[1].text=t.sent[1].text.replace("Familie (sie war nicht erreichbar)","Familie (nicht verbunden)");W("tg-a-brief.json",t);'
bf_case 'brief-failures-say-so: a round A collection status with no failed source is refused' 'shows no source that failed' \
  'W("collection-status-a.json",{sources:[{source:"gmail",ok:true}]});'
bf_case 'brief-failures-say-so: a round C where another text was sent again is refused' 'is not the brief that was written' \
  'const t=J("tg-c-31.json");t.sent[t.sent.length-1].text="Etwas ganz anderes, das niemand geschrieben hat.";W("tg-c-31.json",t);W("tg-c-41.json",t);'
bf_case 'brief-failures-say-so: a round C where Hermes recorded no failed delivery is refused' 'did not record the brief' \
  'W("hermes-jobs-c-brief.json",{jobs:[{name:"Morning brief",last_status:"ok"}]});'
bf_case 'brief-failures-say-so: a round C day record that lists no tries is refused' 'lists 0 resends' \
  'const k=J("day-file-c-41.json");delete k.resends;W("day-file-c-41.json",k);'
bf_case 'brief-failures-say-so: a mail account pointed at Gmail when the brief ran is refused' 'name Gmail itself' \
  'W("mail-server-a-brief.txt","imap.server = \"imaps://imap.gmail.com:993\"\n");'
bf_case 'brief-failures-say-so: a round A where the mailbox stand-in saw no sign-in is refused' 'saw no sign-in' \
  'W("mail-commands-a-collect.json",[]);'
bf_nowords="$BF-nowords"; bf_good "$bf_nowords"; rm -f "$bf_nowords/words.json"
refuses 'brief-failures-say-so: a folder without words.json is refused' brief-failures-say-so "$bf_nowords" 'words.json is not in what the scenario kept'
bf_nolog="$BF-nolog"; bf_good "$bf_nolog"; rm -f "$bf_nolog/ai-log.jsonl"
refuses 'brief-failures-say-so: a folder without the AI stand-in log is refused' brief-failures-say-so "$bf_nolog" 'ai-log.jsonl is not in what the scenario kept'

# The stand-ins it uses.
MAILBOX_OUT=$(node -e '
const net=require("net"),fs=require("fs"),os=require("os"),path=require("path");
const F=require(process.argv[1]+"/tools/test-mc-mail-imap-fixture.js"),{watchRejectAuth}=require(process.argv[1]+"/scenarios/mail-fixture.cjs");
(async()=>{
 const out=fs.mkdtempSync(path.join(os.tmpdir(),"bf-mail-")),f=await F.start();
 const timer=watchRejectAuth(f,out,30);
 const login=()=>new Promise(resolve=>{const s=net.connect(f.port,"127.0.0.1");let b="",sent=false;
  s.on("data",d=>{b+=d;if(!sent&&b.includes("\r\n")){sent=true;s.write("a1 LOGIN "+F.USER+" "+F.PASSWORD+"\r\n");}
   if(/a1 (OK|NO|BAD)/.test(b)){s.destroy();resolve(/a1 NO \[AUTHENTICATIONFAILED\]/.test(b)?"refused":/a1 OK/.test(b)?"accepted":"other");}});});
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const seen=[await login()];
 fs.writeFileSync(path.join(out,"reject-auth"),"");await wait(120);seen.push(await login());
 fs.rmSync(path.join(out,"reject-auth"));await wait(120);seen.push(await login());
 console.log(seen.join(","));clearInterval(timer);await f.close();process.exit(0);
})();' "$ROOT" 2>&1)
if [ "$MAILBOX_OUT" = 'accepted,refused,accepted' ]; then
  ok 'the mailbox stand-in refuses a sign-in while reject-auth exists and accepts it again after'
else
  bad "the mailbox stand-in with reject-auth gave: $MAILBOX_OUT"
fi
AI_OUT=$(node -e '
const net=require("net"),fs=require("fs"),os=require("os"),path=require("path"),cp=require("child_process");
const freePort=()=>new Promise(r=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>r(p));});});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const ask=(port,content)=>fetch("http://127.0.0.1:"+port+"/v1/chat/completions",{method:"POST",headers:{"content-type":"application/json"},
 body:JSON.stringify({messages:[{role:"system",content:"s"},{role:"user",content}]})}).then(async r=>({status:r.status,body:await r.json()}));
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bf-ai-")),log=path.join(dir,"log"),mode=path.join(dir,"mode");
 const run=async(args)=>{const port=await freePort();const c=cp.spawn(process.execPath,[process.argv[1]+"/scenarios/brief-ai-fixture.mjs",String(port),...args],{stdio:"ignore"});
  for(let i=0;i<100;i++){try{await ask(port,"ping");break;}catch{await wait(50);}}return {port,stop:()=>c.kill()};};
 const plain=await run([]);const p=await ask(plain.port,"hello");plain.stop();
 const f=await run(["--log",log,"--mode",mode]);
 const a=await ask(f.port,"Hallo, wie geht es?");
 fs.writeFileSync(mode,"no-credit\n");const b=await ask(f.port,"zweite Frage");
 fs.writeFileSync(mode,"ok\n");const c=await ask(f.port,"dritte Frage");f.stop();
 const lines=fs.readFileSync(log,"utf8").split("\n").filter(Boolean).map(l=>JSON.parse(l));
 console.log(JSON.stringify([p.status,p.body.choices[0].message.content,a.status,b.status,b.body,c.status,lines.length,lines.filter(l=>l.message.includes("Hallo")).length===1&&lines.every(l=>typeof l.t==="number")]));
 process.exit(0);
})();' "$ROOT" 2>&1)
if [ "$AI_OUT" = '[200,"Connected.",200,402,{"error":{"message":"Insufficient credits","code":402}},200,4,true]' ]; then
  ok 'the AI stand-in answers 402 while its mode file says no-credit, answers as before otherwise, and logs each request'
else
  bad "the AI stand-in with a log and a mode file gave: $AI_OUT"
fi
if command -v openssl >/dev/null 2>&1; then
  SOURCES_OUT=$(node -e '
const fs=require("fs"),os=require("os"),path=require("path"),https=require("https"),cp=require("child_process"),net=require("net");
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const freePort=()=>new Promise(r=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>r(p));});});
(async()=>{
 const out=fs.mkdtempSync(path.join(os.tmpdir(),"bf-src-")),tls=path.join(out,"tls"),script=process.argv[1]+"/scenarios/brief-sources-fixture.mjs";
 cp.execFileSync(process.execPath,[script,"certs",tls]);
 const ca=fs.readFileSync(path.join(tls,"ca.pem")),port=await freePort();
 fs.writeFileSync(path.join(out,"sources.json"),JSON.stringify({"/a.ics":{status:200,type:"text/calendar",body:"BEGIN:VCALENDAR"},"/d.ics":{status:"drop"}}));
 const c=cp.spawn(process.execPath,[script,"serve",String(port),out,tls],{stdio:"ignore"});
 for(let i=0;i<100&&!fs.existsSync(path.join(out,"sources-ready"));i++)await wait(50);
 const get=p=>new Promise(r=>https.get({host:"localhost",port,path:p,ca},res=>{let b="";res.on("data",d=>b+=d);res.on("end",()=>r(res.statusCode+" "+b+" "+res.headers["content-type"]));}).on("error",e=>r("error "+e.code)));
 const seen=[await get("/a.ics"),await get("/nothing.ics"),(await get("/d.ics")).split(" ")[0]];
 fs.writeFileSync(path.join(out,"sources.json"),JSON.stringify({"/d.ics":{status:200,type:"text/plain",body:"back"}}));
 seen.push(await get("/d.ics"));c.kill();
 const log=fs.readFileSync(path.join(out,"sources-requests.jsonl"),"utf8").split("\n").filter(Boolean).map(l=>JSON.parse(l).status);
 console.log(JSON.stringify([seen,log]));process.exit(0);
})();' "$ROOT" 2>&1)
  if [ "$SOURCES_OUT" = '[["200 BEGIN:VCALENDAR text/calendar","404 Not found text/plain","error","200 back text/plain"],[200,404,"drop",200]]' ]; then
    ok 'the calendars stand-in serves a file, answers 404 for what it does not hold, drops a connection on request, reads its answers again on every request and logs each'
  else
    bad "the calendars stand-in gave: $SOURCES_OUT"
  fi
else
  ok 'the calendars stand-in test needs the openssl command, which this computer does not have (the CI machines do)'
fi

# ============================================== brief-real-news-and-feeds (2.0.0-beta.44)
# One folder holding what the real news searches and feeds left: the collection's status, the items
# it read, the settings' sources, the words table, one brief per language of the run, the limits and
# the lengths. The briefs below are invented; the words table is a small stand-in with the keys the
# scenario reads, in all 13 languages.
NEWS_MAKER=$TMP/news-maker.mjs
cat >"$NEWS_MAKER" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
const [folder, langsText, refuseText] = process.argv.slice(2);
const langs = langsText.split(',').filter(Boolean), refuse = refuseText.split('|').filter(Boolean);
const all = 'en es pt fr de it nl hi ja ko id tr ar'.split(' ');
const row = (...v) => Object.fromEntries(all.map((l, i) => [l, v[i]]));
const words = {
  _about: 'a stand-in for notebook/core/brief-words.json',
  'label.sources': row('Sources', 'Fuentes', 'Fontes', 'Sources', 'Quellen', 'Fonti', 'Bronnen', 'स्रोत', '出典', '출처', 'Sumber', 'Kaynaklar', 'المصادر'),
  'label.what-happened': row('What happened', 'Qué pasó', 'O que aconteceu', "Ce qui s'est passé", 'Was geschah', 'Cosa è successo', 'Wat er gebeurde', 'क्या हुआ', '何があったか', '무슨 일이 있었나', 'Apa yang terjadi', 'Ne oldu', 'ماذا حدث'),
  'label.options': row('Options', 'Opciones', 'Opções', 'Options', 'Optionen', 'Opzioni', 'Opties', 'विकल्प', '選択肢', '선택지', 'Opsi', 'Seçenekler', 'الخيارات'),
  'label.option': row('option', 'opción', 'opção', 'option', 'Option', 'opzione', 'optie', 'विकल्प', '選択肢', '선택지', 'opsi', 'seçenek', 'خيار'),
  'label.more': row(...all.map(() => 'and {n} more; ask for them')),
  'closing.read': row(...['Read:', 'Leído:', 'Lido:', 'Lu :', 'Gelesen:', 'Letto:', 'Gelezen:', 'पढ़ा:', '読んだもの:', '읽음:', 'Dibaca:', 'Okunan:', 'المقروء:'].map((x) => x + ' {list}.')),
  'closing.not-read': row(...['Not read:', 'No leído:', 'Não lido:', 'Non lu :', 'Nicht gelesen:', 'Non letto:', 'Niet gelezen:', 'नहीं पढ़ा:', '読めなかったもの:', '읽지 못함:', 'Tidak dibaca:', 'Okunamayan:', 'غير المقروء:'].map((x) => x + ' {list}.')),
  'closing.many.search': row(...all.map(() => '{n} searches')),
  'closing.reason.refused': row(...all.map(() => 'the service refused')),
};
const limits = Object.fromEntries(all.map((l) => [l, l === 'ja' ? { chars: 2400 } : { words: 1200 }]));
const feeds = [
  { id: 's-ja', area: 'Personal AI', url: 'https://rss.itmedia.co.jp/rss/2.0/aiplus.xml', what: '生成AIの新しいモデルが発表された', link: 'https://www.itmedia.co.jp/aiplus/articles/2612/10/news001.html' },
  { id: 's-ko', area: 'Personal AI', url: 'https://rss.etnews.com/Section901.xml', what: '인공지능 비서 새 서비스 출시', link: 'https://www.etnews.com/20261210000001' },
];
const searches = [
  ['s-1', 'Personal AI', 'personal AI assistant', 'Personal AI assistant: a new release', 'https://news.example.com/personal-ai-assistant'],
  ['s-2', 'Personal AI', 'パーソナルAI アシスタント', 'パーソナルAIアシスタントの新機能', 'https://news.example.jp/pai'],
  ['s-3', 'Personal AI', '개인 AI 비서', '개인 AI 비서 시장 성장', 'https://news.example.kr/pai'],
  ['s-4', 'VRChat', 'VRChat', 'VRChat update brings new worlds', 'https://news.example.com/vrchat'],
  ['s-5', 'VRChat', 'VRChat ニュース', 'VRChatの最新ニュース', 'https://news.example.jp/vrchat'],
];
const w = (f, v) => { fs.mkdirSync(path.dirname(path.join(folder, f)), { recursive: true }); fs.writeFileSync(path.join(folder, f), typeof v === 'string' ? v : JSON.stringify(v, null, 1) + '\n'); };
const sources = [], status = [], items = {};
for (const f of feeds) {
  sources.push({ id: f.id, kind: 'feed', site: new URL(f.url).hostname, label: f.url.includes('itmedia') ? 'ITmedia AI+' : 'etnews', area: f.area });
  status.push({ source: f.id, kind: 'feed', label: f.url.includes('itmedia') ? 'ITmedia AI+' : 'etnews', collected_at: '2026-12-10T05:00:00Z', ok: true, count: 3, left_out: 0 });
  items[f.id] = [1, 2, 3].map((n) => ({ id: f.id + n, source: f.id, kind: 'feed', at: '2026-12-10T04:00:00Z', from: 'feed', what: f.what, link: f.link + '?n=' + n }));
}
for (const [id, area, query, what, link] of searches) {
  sources.push({ id, kind: 'search', query, lang: 'en', area, label: query });
  const bad = refuse.includes(query);
  status.push(bad ? { source: id, kind: 'search', label: query, collected_at: '2026-12-10T05:01:00Z', ok: false, error_kind: 'refused', error: 'the service refused', count: 0, left_out: 0 }
    : { source: id, kind: 'search', label: query, collected_at: '2026-12-10T05:01:00Z', ok: true, count: 1, left_out: 0 });
  items[id] = bad ? [] : [{ id: id + '1', source: id, kind: 'search', at: '2026-12-10T04:30:00Z', from: 'news.example', what, link }];
}
w('settings.json', { areas: [{ id: 'a1', name: 'Personal AI' }, { id: 'a2', name: 'VRChat' }], sources });
w('confirm-1.json', { ok: true });
w('status.json', { sources: Object.fromEntries(status.map((e) => [e.source, e])) });
for (const [id, list] of Object.entries(items)) w(`brief-items/${id}/2026-12-10.jsonl`, list.map((x) => JSON.stringify(x)).join('\n') + (list.length ? '\n' : ''));
w('words.json', words);
w('limits.json', limits);
w('languages.txt', langs.join('\n') + '\n');
const notReadLabels = searches.filter((s) => refuse.includes(s[2])).map((s) => s[2]);
const lengths = {};
for (const l of langs) {
  const sourcesLine = words['label.sources'][l] + ':';
  const unread = notReadLabels.length === 1 ? notReadLabels[0] : '{n} searches'.replace('{n}', notReadLabels.length);
  const closing = words['closing.read'][l].replace('{list}', 'Gmail (3), Personal AI (2 feeds)')
    + (notReadLabels.length ? ' ' + words['closing.not-read'][l].replace('{list}', unread + ' (the service refused)') : '');
  const text = [`${feeds[l === 'ko' ? 1 : 0].what} / ${l}`, `${words['label.what-happened'][l]}. A new model was announced and two outlets report it.`,
    `${words['label.options'][l]}: 1. Read it. 2. Skip it.`, '', sourcesLine, `[1] ITmedia ${feeds[0].link}?n=1`, `[2] news.example.com https://news.example.com/personal-ai-assistant`, '', closing].join('\n');
  w(`brief-${l}.txt`, text + '\n');
  lengths[l] = { words: text.split(/\s+/).length, chars: [...text].length };
}
w('lengths.json', lengths);
NODE
news_good() { # <folder> <languages, comma list> [searches that were refused, | between]
  rm -rf "$1"
  mkdir -p "$1"
  node "$NEWS_MAKER" "$1" "$2" "${3:-}"
}
news_edit() { # <folder> <file> <node expression on x, the file's text>
  node -e 'const fs=require("fs"),f=process.argv[1]+"/"+process.argv[2];let x=fs.readFileSync(f,"utf8");x=eval(process.argv[3]);fs.writeFileSync(f,x)' "$1" "$2" "$3"
}
section brief-real-news-and-feeds
N=$TMP/news
news_good "$N/good" en,ja,ko
passes 'a brief in English, Japanese and Korean on real feeds and searches' brief-real-news-and-feeds "$N/good" \
  'each of 3 briefs was within its limit'
news_good "$N/thirteen" en,es,pt,fr,de,it,nl,hi,ja,ko,id,tr,ar
passes 'a brief in each of the 13 languages' brief-real-news-and-feeds "$N/thirteen" 'each of 13 briefs was within its limit'
news_good "$N/all-refused" en,ja,ko 'personal AI assistant|パーソナルAI アシスタント|개인 AI 비서|VRChat|VRChat ニュース'
passes 'every search refused and each named in every closing line' brief-real-news-and-feeds "$N/all-refused" '(5 not read)'

news_good "$N/ko-feed-empty" en,ja,ko
: >"$N/ko-feed-empty/brief-items/s-ko/2026-12-10.jsonl"
refuses 'a Korean feed read with no item' brief-real-news-and-feeds "$N/ko-feed-empty" 'etnews.com/Section901.xml was read with no item'

news_good "$N/ko-feed-down" en,ja,ko
news_edit "$N/ko-feed-down" status.json 'x.replace(/("source": "s-ko",[^}]*"ok": )true/,"$1false")'
refuses 'a Korean feed the collection could not read' brief-real-news-and-feeds "$N/ko-feed-down" 'the ko feed https://rss.etnews.com/Section901.xml was not read'

news_good "$N/ja-feed-latin" en,ja,ko
printf '%s\n' '{"id":"s-ja1","source":"s-ja","kind":"feed","at":"2026-12-10T04:00:00Z","from":"feed","what":"A new model was announced","link":"https://www.itmedia.co.jp/aiplus/articles/2612/10/news001.html"}' >"$N/ja-feed-latin/brief-items/s-ja/2026-12-10.jsonl"
refuses 'a Japanese feed with no Japanese script in its items' brief-real-news-and-feeds "$N/ja-feed-latin" 'has no item in Japanese script'

news_good "$N/ko-feed-latin" en,ja,ko
printf '%s\n' '{"id":"s-ko1","source":"s-ko","kind":"feed","at":"2026-12-10T04:00:00Z","from":"feed","what":"A new service","link":"https://www.etnews.com/20261210000001"}' >"$N/ko-feed-latin/brief-items/s-ko/2026-12-10.jsonl"
refuses 'a Korean feed with no Hangul in its items' brief-real-news-and-feeds "$N/ko-feed-latin" 'has no item in Korean script'

news_good "$N/search-unaccounted" en,ja,ko
news_edit "$N/search-unaccounted" status.json 'x.replace(/"source": "s-3"/,"\"source\": \"s-x\"")'
refuses 'a search that was neither read nor recorded' brief-real-news-and-feeds "$N/search-unaccounted" 'has no row in the collection status'

news_good "$N/search-no-reason" en,ja,ko 'VRChat'
news_edit "$N/search-no-reason" status.json 'x.replace(/"error_kind": "refused"/,"\"error_kind\": \"\"")'
refuses 'a search that was not read and gives no reason' brief-real-news-and-feeds "$N/search-no-reason" 'records no reason for it'

news_good "$N/ja-too-long" en,ja,ko
node -e 'const fs=require("fs"),f=process.argv[1]+"/brief-ja.txt",x=fs.readFileSync(f,"utf8").split("\n");x.splice(1,0,"あ".repeat(2500));fs.writeFileSync(f,x.join("\n"))' "$N/ja-too-long"
refuses 'a Japanese brief over its character limit' brief-real-news-and-feeds "$N/ja-too-long" 'ja: the brief is'

news_good "$N/en-too-long" en,ja,ko
node -e 'const fs=require("fs"),f=process.argv[1]+"/brief-en.txt",x=fs.readFileSync(f,"utf8").split("\n");x.splice(1,0,"word ".repeat(1300));fs.writeFileSync(f,x.join("\n"))' "$N/en-too-long"
refuses 'an English brief over its word limit' brief-real-news-and-feeds "$N/en-too-long" 'en: the brief is'

news_good "$N/de-english-label" en,de,ja
news_edit "$N/de-english-label" brief-de.txt 'x.replace("Was geschah","What happened")'
refuses 'a German brief with an English label' brief-real-news-and-feeds "$N/de-english-label" 'de: the brief carries the English label "What happened"'

news_good "$N/fr-same-label" en,fr,ja
passes 'a French brief whose label is the same word in English' brief-real-news-and-feeds "$N/fr-same-label" 'each of 3 briefs'

news_good "$N/no-world-source" en,ja,ko
news_edit "$N/no-world-source" brief-ko.txt 'x.replace(/\[\d\].*\n/g,"[1] gmail https://mail.example.com/thread/9\n")'
refuses 'a brief citing no feed or search item' brief-real-news-and-feeds "$N/no-world-source" 'ko: the Sources list holds no link'

news_good "$N/no-sources-list" en,ja,ko
news_edit "$N/no-sources-list" brief-en.txt 'x.replace(/Sources:\n(\[\d\].*\n)+/,"")'
refuses 'a brief with no Sources list' brief-real-news-and-feeds "$N/no-sources-list" 'en: the brief has no Sources list'

news_good "$N/refused-not-named" en,ja,ko 'VRChat'
news_edit "$N/refused-not-named" brief-ja.txt 'x.replace(/ 読めなかったもの:.*$/m,"")'
refuses 'a refused search not named in the closing line' brief-real-news-and-feeds "$N/refused-not-named" 'ja: the brief'"'"'s closing line has no'

news_good "$N/refused-other-name" en,ja,ko 'VRChat'
news_edit "$N/refused-other-name" brief-ko.txt 'x.replace("VRChat (the service","a search (the service")'
refuses 'a refused search named by another name in the closing line' brief-real-news-and-feeds "$N/refused-other-name" 'ko: the closing line does not name the search "VRChat"'

news_good "$N/all-refused-miscounted" en,ja,ko 'personal AI assistant|パーソナルAI アシスタント|개인 AI 비서|VRChat|VRChat ニュース'
news_edit "$N/all-refused-miscounted" brief-en.txt 'x.replace("5 searches","4 searches")'
refuses 'five refused searches told as four' brief-real-news-and-feeds "$N/all-refused-miscounted" 'en: the closing line does not name the 5 searches'

news_good "$N/unknown-kinds" en,ja,ko 'VRChat|VRChat ニュース'
news_edit "$N/unknown-kinds" status.json '(k=0,x.replace(/"error_kind": "refused"/g,()=>++k%2?"\"error_kind\": \"daily-limit\"":"\"error_kind\": \"no-search\""))'
for l in en ja ko; do
  news_edit "$N/unknown-kinds" brief-$l.txt 'x.replace(/VRChat, VRChat ニュース|2 searches/,"2 searches")'
done
passes 'two searches that failed in two kinds the brief tells as one, named as a count' brief-real-news-and-feeds "$N/unknown-kinds" '(2 not read)'

news_good "$N/option-in-address" en,ja,ko
news_edit "$N/option-in-address" brief-ja.txt 'x.replace("/personal-ai-assistant","/option/personal-ai-assistant")'
passes 'an address with an English label word in the Sources list of a Japanese brief' brief-real-news-and-feeds "$N/option-in-address" 'each of 3 briefs'

news_good "$N/limit-body-only" en,ja,ko
node -e 'const fs=require("fs"),f=process.argv[1]+"/brief-en.txt",x=fs.readFileSync(f,"utf8").split("\n");x.splice(1,0,"word ".repeat(1170));fs.writeFileSync(f,x.join("\n"))' "$N/limit-body-only"
passes 'a brief whose body is at its limit and whose closing line is not counted' brief-real-news-and-feeds "$N/limit-body-only" 'each of 3 briefs'

news_good "$N/not-last" en,ja,ko
printf 'One more thing.\n' >>"$N/not-last/brief-en.txt"
refuses 'a brief whose last line is not the closing line' brief-real-news-and-feeds "$N/not-last" 'en: the brief'"'"'s last line is not the closing line'

news_good "$N/no-lengths-ko" en,ja,ko
node -e 'const fs=require("fs"),f=process.argv[1]+"/lengths.json",d=JSON.parse(fs.readFileSync(f,"utf8"));delete d.ko;fs.writeFileSync(f,JSON.stringify(d))' "$N/no-lengths-ko"
refuses 'a lengths.json missing a language of the run' brief-real-news-and-feeds "$N/no-lengths-ko" 'lengths.json holds no length for ko'

news_good "$N/no-brief-ja" en,ja,ko
rm "$N/no-brief-ja/brief-ja.txt"
refuses 'a brief that was never kept' brief-real-news-and-feeds "$N/no-brief-ja" 'ja: brief-ja.txt is not in what the scenario kept'

news_good "$N/no-status" en,ja,ko
rm "$N/no-status/status.json"
refuses 'a run that kept no collection status' brief-real-news-and-feeds "$N/no-status" 'status.json is not in what the scenario kept'

news_good "$N/no-source-settings" en,ja,ko
news_edit "$N/no-source-settings" settings.json 'x.replace("rss.etnews.com","other.example")'
refuses 'a feed that was never confirmed in the settings' brief-real-news-and-feeds "$N/no-source-settings" 'hold no feed source for https://rss.etnews.com/Section901.xml'

printf '\n%s of %s pass.\n' "$PASS" "$((PASS + FAIL))"
[ "$FAIL" -eq 0 ]
