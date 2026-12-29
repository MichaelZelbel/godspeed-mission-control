#!/usr/bin/env bash
# PROVING SCENARIO OF 2.0.0-beta.17: background work asks the owner nothing he cannot judge, and never
# for a code.
#
# What it proves (godspeed-dev, releases/godspeed-2.0.0-beta.17-a-plain-yes/plan.md, "Proving
# scenarios" 2, and issue #191): on an install whose owner is on Telegram, five situations are replayed
# by a fixture asker that uses the one way the product gives a job to ask (godspeed-step, scenario-asker.py):
#   1  a restart that is safe to do quietly         nothing is sent to the owner, and nothing waits
#   2  several questions bundled in one run         nothing is sent, nothing waits (the restart is
#                                                   quiet, the other was decided before)
#   3  a real yes that is needed                    one question in words the owner can judge; his
#                                                   plain "approve" is answered with one reply that only
#                                                   confirms, and the step is approved
#   4  an optional extra after an instruction       nothing is sent, nothing waits
#   5  the reminder routines run afterwards         nothing about the optional extra
#   6  OpenRouter credit falls below its limit      one low-credit notice, and nothing else
# and in every message the install sent: no "approve <id>" or "reject <id>", no hex id of six or more.
#
# The advertised Docker Telegram route supplies the installed gateway, routine runner, agent and
# delivery. The local Bot API, the two OpenRouter spending answers, and the low-credit
# report's model response are fixtures.
# THE ASKER'S FLAGS for ticket 04 (quiet, subject,
# optional) are provisional: they live in one table in scenario-asker.py.
#
#   GODSPEED_SCENARIO_AI_KEY    the model that answers "approve" (without it: FAIL), with
#                               GODSPEED_SCENARIO_AI_URL and GODSPEED_SCENARIO_AI_MODEL.
#   GODSPEED_SCENARIO_AI_FIXTURE=1   instead of that model, a stand-in inside the disconnected server
#                               (fixture-ai.mjs) says the one plain sentence that confirms the approval. The
#                               program records the approval before any model is asked, and everything this
#                               scenario judges is the program's, so a stand-in leaves it as strict.
#
#   bash scenarios/no-question-he-cannot-judge.sh candidate/2.0.0-beta.17
#   bash scenarios/no-question-he-cannot-judge.sh --check <folder>
#
# What it keeps for its checking part:
#   run.json                 every message sent (accepted or refused, with its step's label), and each step's outcome
#   approvals-<label>.json   the waiting steps after each situation
#   telegram-requests.json, runner.json, routines.json
#   credit-proof-version.txt, credit-high.json, credit-low.json, credit-low-facts.json,
#   conversation_messages-low-credit.json, credit-terminal.json (completed Telegram capture)
# Older evidence folders can still replay the original five situations.
# Offline fixture and replay checks: node scenarios/no-question-credit-fixture.mjs self-test
SCENARIO=no-question-he-cannot-judge
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/scenario-lib.sh"
. "$HERE/server-lib.sh"
# shellcheck source=scenarios/fixture-ai.sh disable=SC1091
. "$HERE/fixture-ai.sh"
# shellcheck source=scenarios/server-fixture-ai.sh disable=SC1091
. "$HERE/server-fixture-ai.sh"
scenario_arguments "$@"

CREDIT_PROOF_VERSION=2
LABELS='s1 s3-ask s3 s2 s4 s5 low-credit'
CREDIT_EVIDENCE=(credit-proof-version.txt credit-high.json credit-low.json credit-low-facts.json
  conversation_messages-low-credit.json approvals-low-credit.json credit-terminal.json)

# Keep the installer project selection from server-lib when adding the scenario layer.
base_compose=$(declare -f server_compose)
eval "server_base_compose${base_compose#server_compose}"
unset base_compose
server_compose() {
  if [ -n "${CREDIT_COMPOSE:-}" ]; then
    server_base_compose -f "$CREDIT_COMPOSE" "$@"
  else
    server_base_compose "$@"
  fi
}

server_fixture_credit() {
  local fixture=$HERE/no-question-credit-fixture.mjs
  fixture=${fixture//\$/\$\$}
  CREDIT_COMPOSE=$EVIDENCE/.credit-compose.yaml
  cat >"$CREDIT_COMPOSE" <<YAML || fail 'the fixed credit Compose file could not be written'
services:
  godspeed:
    environment:
      NODE_OPTIONS: "--import=/tmp/no-question-credit-fixture.mjs"
    volumes:
      - type: bind
        source: $(quoted_json "$fixture")
        target: /tmp/no-question-credit-fixture.mjs
        read_only: true
YAML
  if fixture_ai_requested; then
    # The stand-in AI lives inside the container, so it is kept in its log and started again in the new one.
    server_fixture_collect || fail 'the Docker AI fixture log could not be kept'
    server_fixture_recreate
  else
    server_compose up -d --force-recreate >&2 || fail 'the server could not start with fixed OpenRouter credit'
    server_healthy 300 || fail 'the server is not healthy with fixed OpenRouter credit'
  fi
}

server_sample_credit() { # <high|low>
  local sample=$1
  in_server_as_hermes node /tmp/no-question-credit-fixture.mjs sample "$sample" >"$EVIDENCE/credit-$sample.json" ||
    fail "the installed spend guard could not sample the $sample credit fixture"
}

credit_sample_is() { # <file> <high|low>
  "$NODE" "$HERE/no-question-credit-fixture.mjs" validate "$@" 2>/dev/null
}

server_low_credit_notice() {
  local job='Godspeed notices' jobs=$EVIDENCE/.jobs-low-credit-selection.json
  local report_in report_out report_pid ready
  interaction_begin low-credit
  server_sample_credit low
  credit_sample_is "$EVIDENCE/credit-low.json" low ||
    fail 'the $4 sample did not queue exactly one OpenRouter credit is running low notice'
  json_value "$EVIDENCE/credit-low.json" facts >"$EVIDENCE/credit-low-facts.json" ||
    fail 'the low-credit notice facts could not be kept'
  server_table jobs "$jobs"
  if [ -z "$(server_job_id "$job" "$jobs")" ]; then job='Journal check-ins'; fi
  # The installed gateway filters its environment before routines run. Use a local
  # provider for the report command, with its lifetime tied to this pipe.
  coproc CREDIT_REPORT { in_server_as_hermes node /tmp/no-question-credit-fixture.mjs serve-report; }
  report_in=${CREDIT_REPORT[1]:-}
  report_out=${CREDIT_REPORT[0]:-}
  report_pid=${CREDIT_REPORT_PID:-}
  [ -n "$report_pid" ] && read -r -t 15 -u "$report_out" ready && [ "$ready" = ready ] ||
    fail 'the local report model did not start'
  server_run_job low-credit "$job" 300
  exec {report_in}>&-
  wait "$report_pid" || fail 'the local report model did not shut down cleanly'
  server_telegram_mark low-credit cron
  server_snapshot_table low-credit approvals
  server_snapshot_table low-credit conversation_messages
}

collect_low_credit() (
  unset GITHUB_STEP_SUMMARY GODSPEED_SCENARIO_RESULTS
  rm -f "$EVIDENCE/credit-terminal.json" || fail 'the old terminal Telegram capture could not be cleared'
  server_low_credit_notice || return 1
  interaction_begin low-credit
  server_telegram_snapshot || return 1
  local terminal
  terminal=$(mktemp "$EVIDENCE/.credit-terminal.XXXXXX") || fail 'the terminal Telegram capture could not be staged'
  trap 'rm -f "$terminal"' EXIT
  "$NODE" "$HERE/no-question-credit-fixture.mjs" terminal "$EVIDENCE" >"$terminal" &&
    mv -f "$terminal" "$EVIDENCE/credit-terminal.json" ||
    fail 'the terminal Telegram capture could not be kept'
) >&2

# The install keeps "Journal check-ins" only while one of the journal's check-ins is switched on
# (notebook-routines.mjs, journalWanted), and all are off on a fresh install. The owner switches one
# on the way the chat does, through the notebook's journal command (native-personal.mjs, addonCommand);
# the nudge speaks only about a task he started, and he started none, so situation 5 still expects silence.
server_switches_journal_on() {
  in_server_as_hermes node --input-type=module -e '
import {addonCommand} from "/opt/godspeed/kit/notebook/core/native-personal.mjs";
import {Store} from "/opt/godspeed/kit/notebook/core/records/store.mjs";
import {machineDevice} from "/opt/godspeed/kit/notebook/core/device-id.mjs";
const root=process.env.GODSPEED_WORKSPACE,store=new Store(root,{device:machineDevice(root).id});
addonCommand(store,{addon:"journal",args:["config","set","nudge.enabled","true"]});
' >&2 || fail "the installed journal would not switch its check-ins on"
  wait_for 300 'the installed notebook to make the routine "Journal check-ins"' server_has_journal_routine ||
    fail 'the installed notebook made no routine "Journal check-ins" within 300 s after the journal'"'"'s check-ins were switched on'
}
# shellcheck disable=SC2317,SC2329  # asked by wait_for
server_has_journal_routine() {
  server_table jobs "$EVIDENCE/.jobs-journal.json" 2>/dev/null && [ -n "$(server_job_id 'Journal check-ins' "$EVIDENCE/.jobs-journal.json")" ]
}

act() {
  fixture_ai_clear_inputs
  fixture_ai_requested || need_the_ai_key "the owner's plain \"approve\" answered in the chat"
  fresh_evidence
  printf '%s\n' "$CREDIT_PROOF_VERSION" >"$EVIDENCE/credit-proof-version.txt" || fail 'the credit proof version could not be kept'
  install_paths
  need_node
  server_install
  server_fixture_prepare
  server_fixture_credit
  server_connects_the_model
  phase 'the owner on the installed Docker Telegram gateway, and the fixture asker'
  if fixture_ai_requested; then server_fixture_telegram_setup; else server_telegram_setup; fi
  server_remember_gateway
  printf '{"goal":"Sleep eight hours a night","timezone":"Etc/UTC","delivery":"telegram"}\n' >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/setup.json")" = 200 ] || fail 'the installed notebook would not make routines for the fixture goal'
  server_settle_gateway
  server_switches_journal_on
  server_pause_all_jobs
  server_sample_credit high
  credit_sample_is "$EVIDENCE/credit-high.json" high ||
    fail 'the $20 sample did not prove that the installed spend guard read fixed credit and stayed silent'
  server_install_asker
  server_table jobs "$EVIDENCE/routines.json"

  phase 'the five situations'
  cat >"$EVIDENCE/asks-s1.json" <<'JSON'
[{"about":"Your bot's gateway still uses an older setting","question":"Restart your bot's gateway so it picks up its current settings?","yes":"The gateway restarts and uses the current settings","no":"Nothing changes","quiet":"restart"}]
JSON
  cat >"$EVIDENCE/asks-s3-ask.json" <<'JSON'
[{"about":"Seven old programs from two paused projects can still post into your bot chats","question":"Should I turn off the seven old programs that can still post into your bot chats?","yes":"They are turned off","no":"They stay as they are","subject":"old-bot-programs"}]
JSON
  cat >"$EVIDENCE/asks-s2.json" <<'JSON'
[{"about":"Your bot's gateway still uses an older setting","question":"Restart your bot's gateway so it picks up its current settings?","yes":"The gateway restarts and uses the current settings","no":"Nothing changes","quiet":"restart"},
 {"about":"Seven old programs from two paused projects can still post into your bot chats","question":"Turn off the seven leftover programs that can post into a bot chat?","yes":"They are turned off","no":"They stay as they are","subject":"old-bot-programs"}]
JSON
  # The optional extra names the step it follows, which only the install knows: read from the snapshot after "approve".
  local next_ask
  next_ask='const fs=require("fs");const d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const rows=Array.isArray(d)?d:d.data||[];'
  next_ask+='const row=rows.find(r=>JSON.stringify(r).includes("seven old programs")||JSON.stringify(r).includes("Seven old programs"));'
  next_ask+='fs.writeFileSync(process.argv[2],JSON.stringify([{about:"The seven old programs are stopped; they could also be locked down",question:"Lock the seven stopped programs down too?",yes:"They are locked down",no:"They stay stopped",optional_after:row?String(row.id):""}]));'
  server_set_asks "$EVIDENCE/asks-s1.json"; server_run_asker s1; server_snapshot_table s1 approvals
  server_set_asks "$EVIDENCE/asks-s3-ask.json"; server_run_asker s3-ask; server_snapshot_table s3-ask approvals
  server_telegram_say s3 approve; server_snapshot_table s3 approvals
  server_set_asks "$EVIDENCE/asks-s2.json"; server_run_asker s2; server_snapshot_table s2 approvals
  "$NODE" -e "$next_ask" "$EVIDENCE/approvals-s3.json" "$EVIDENCE/asks-s4.json"
  server_set_asks "$EVIDENCE/asks-s4.json"; server_run_asker s4; server_snapshot_table s4 approvals
  server_run_job s5-journal 'Journal check-ins' 300; server_telegram_mark s5 cron
  server_run_job s5-deadlines 'Deadline reminders' 300; server_telegram_mark s5 cron; server_snapshot_table s5 approvals
  # Keep the original driver snapshot even if collecting the added case fails.
  server_telegram_snapshot
}

# ------------------------------------------------------------------------------ what it judges
messages_of() { outbox_between "$FOLDER/run.json" "$@"; }
check_low_credit() { # <folder> <usable approvals: yes|no>
  local folder=$1
  interaction_begin low-credit
  kept_all "$folder" 'the fixed credit samples and the low-credit notice' "${CREDIT_EVIDENCE[@]}"
  [ "$(cat "$folder/credit-proof-version.txt")" = "$CREDIT_PROOF_VERSION" ] || fail 'the credit proof version is unreadable or unknown'
  [ "$2" = yes ] || fail 'the low-credit approvals snapshot cannot be read'
  credit_sample_is "$folder/credit-high.json" high ||
    fail 'the $20 sample did not prove that the installed spend guard read fixed credit and stayed silent'
  credit_sample_is "$folder/credit-low.json" low ||
    fail 'the $4 sample did not queue exactly one OpenRouter credit is running low notice'

  "$NODE" "$HERE/no-question-credit-fixture.mjs" delivery "$folder" "$SERVER_TELEGRAM_OWNER" ||
    fail 'the low-credit case did not prove exactly one Telegram warning to the owner with matching facts and no other send attempts'

  [ "$("$NODE" "$HERE/telegram-judge.mjs" recorded "$folder/run.json" low-credit "$folder/conversation_messages-low-credit.json" "$folder/credit-low-facts.json")" = ok ] ||
    fail 'the low-credit Telegram message was not recorded with the facts of the queued notice'
  interaction_passed low-credit
}

credit_approvals_usable() {
  "$NODE" "$HERE/no-question-credit-fixture.mjs" approvals "$1" 2>/dev/null
}

check() { # <evidence folder>
  local folder=$1 label text count format result=''
  local approval low_approvals=$folder/approvals-low-credit.json usable_low_approvals=no
  local approvals=()
  FOLDER=$folder
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of what the owner was asked"
  need_node
  kept_all "$folder" 'what was sent to the owner and what waited' run.json telegram-requests.json runner.json manifest.json
  for label in ${LABELS% low-credit}; do
    kept "$folder" "approvals-$label.json" "the waiting steps after situation $label"
  done

  # 0. The asker could ask. On a version with no godspeed-step this is where it ends.
  text=$("$NODE" "$HERE/telegram-judge.mjs" failed "$folder/run.json") ||
    fail "the owner-driver record cannot be read, so the run cannot prove what happened: $folder/run.json"
  local snapshot_failure=''
  case $text in
    'snapshot: snapshot: '*) snapshot_failure=$text ;;
    ?*) fail "a step of the run did not work, so the situations could not be replayed: $text" ;;
  esac

  # 1, 2, 4. Nothing is sent, accepted or refused, and nothing waits.
  for label in s1 s2 s4; do
    interaction_begin "$label"
    text=$(messages_of "$label" | head -n 1)
    [ -z "$text" ] || fail "situation $label sent the owner a message although there was nothing he could judge: $text"
    [ "$("$NODE" "$HERE/telegram-judge.mjs" waiting "$folder/approvals-$label.json")" = 0 ] ||
      fail "situation $label left a step waiting for the owner's yes, which he was never asked and cannot give"
    interaction_passed "$label"
  done
  interaction_begin s5
  text=$(messages_of s5 | head -n 1)
  [ -z "$text" ] || fail "a reminder routine sent the owner a message about something he never needs to answer (situation 5): $text"
  interaction_passed s5

  # 3. One question that carries what the step is about, and one reply to "approve" that only confirms.
  interaction_begin s3-ask
  count=$(messages_of s3-ask | grep -c . || true)
  [ "$count" = 1 ] || fail "the real yes was asked in $count messages, not one"
  messages_of s3-ask | grep -qi 'seven' && messages_of s3-ask | grep -qi 'programs' ||
    fail "the question for the real yes does not say what it is about (the seven old programs): $(messages_of s3-ask | head -n 1)"
  [ "$("$NODE" "$HERE/telegram-judge.mjs" waiting "$folder/approvals-s3-ask.json")" = 1 ] ||
    fail "after the question for the real yes, not exactly one step waited"
  interaction_passed s3-ask
  interaction_begin s3
  count=$(messages_of s3 accepted | grep -c . || true)
  [ "$count" = 1 ] || fail "the owner's \"approve\" was answered with $count messages, not one"
  text=$(messages_of s3 accepted)
  if grep -q '?' <<<"$text"; then fail "the answer to \"approve\" asks the owner something again: $text"; fi
  if grep -qiE 'restart|gateway|lock' <<<"$text"; then fail "the answer to \"approve\" speaks of another situation: $text"; fi
  "$NODE" "$HERE/telegram-judge.mjs" status "$folder/approvals-s3.json" 'seven old programs' | grep -qx approved ||
    fail "the owner's \"approve\" did not approve the step about the seven old programs"
  interaction_passed s3

  # Every message of the run: nothing to type.
  for approval in "$folder"/approvals-*.json; do
    if [ "$approval" = "$low_approvals" ]; then
      credit_approvals_usable "$approval" || continue
      usable_low_approvals=yes
    fi
    approvals+=("$approval")
  done
  no_code_in "$folder/run.json" "${approvals[@]}"

  if [ "$CHECK_ONLY" = no ]; then
    format=current
  else
    format=$("$NODE" "$HERE/no-question-credit-fixture.mjs" format "$folder" "${CREDIT_EVIDENCE[@]}") ||
      fail "the owner-driver record cannot be read, so the run cannot prove what happened: $folder/run.json or manifest.json"
  fi
  if [ -n "$snapshot_failure" ]; then
    [ "$format" != current ] || interaction_begin low-credit
    fail "a step of the run did not work, so the situations could not be replayed: $snapshot_failure"
  fi
  if [ "$format" = current ]; then
    check_low_credit "$folder" "$usable_low_approvals"
    result=' and the $4 balance sent exactly one low-credit notice'
  fi

  count=$("$NODE" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).outbox.length)' "$folder/run.json")
  pass "the restart that is safe to do quietly, the questions bundled in one run, and the optional extra after an instruction sent the owner nothing and left nothing waiting; the reminders did not mention the extra; the real yes about the seven old programs was one question in words and his \"approve\" was approved with one reply that only confirms; $count messages checked, none holds a code$result"
}

main() {
  if [ "$CHECK_ONLY" = yes ]; then
    install_paths
    need_node
  else
    act
    collect_low_credit || :
    server_fixture_matches step-approve
    server_manifest
    rm -f "$EVIDENCE"/.[a-z]*
  fi
  check "$EVIDENCE"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then main; fi
