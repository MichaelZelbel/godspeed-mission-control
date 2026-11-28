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
# delivery. The local Bot API and the two OpenRouter spending answers are fixtures.
# THE ASKER'S FLAGS for ticket 04 (quiet, subject,
# optional) are provisional: they live in one table in scenario-asker.py.
#
#   GODSPEED_SCENARIO_AI_KEY    the model that answers "approve" (without it: FAIL), with
#                               GODSPEED_SCENARIO_AI_URL and GODSPEED_SCENARIO_AI_MODEL.
#
#   bash scenarios/no-question-he-cannot-judge.sh candidate/2.0.0-beta.17
#   bash scenarios/no-question-he-cannot-judge.sh --check <folder>
#
# What it keeps for its checking part:
#   run.json                 every message sent (accepted or refused, with its step's label), and each step's outcome
#   approvals-<label>.json   the waiting steps after each situation
#   telegram-requests.json, runner.json, routines.json
#   credit-proof-version.txt, credit-high.json, credit-low.json, credit-low-facts.json,
#   conversation_messages-low-credit.json
# Older evidence folders can still replay the original five situations.
SCENARIO=no-question-he-cannot-judge
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "$0")/scenario-lib.sh"
. "$HERE/server-lib.sh"
scenario_arguments "$@"

ORIGINAL_LABELS='s1 s3-ask s3 s2 s4 s5'
LABELS="$ORIGINAL_LABELS low-credit"
CREDIT_EVIDENCE=(credit-proof-version.txt credit-high.json credit-low.json credit-low-facts.json
  conversation_messages-low-credit.json approvals-low-credit.json)

server_compose() {
  local layers=()
  if [ -n "${CREDIT_COMPOSE:-}" ]; then layers=(-f "$CREDIT_COMPOSE"); fi
  sudo docker compose -p godspeed-mission-control --project-directory "$SERVER_DIR" -f "$SERVER_DIR/compose.yaml" --env-file "$SERVER_DIR/.env" "${layers[@]}" "$@"
}

server_fixture_credit() {
  CREDIT_COMPOSE=$EVIDENCE/.credit-compose.yaml
  cat >"$CREDIT_COMPOSE" <<YAML || fail 'the fixed credit Compose file could not be written'
services:
  godspeed:
    environment:
      NODE_OPTIONS: "--import=/tmp/no-question-credit-fixture.mjs"
    volumes:
      - type: bind
        source: $(quoted_json "$HERE/no-question-credit-fixture.mjs")
        target: /tmp/no-question-credit-fixture.mjs
        read_only: true
YAML
  server_compose up -d --force-recreate >&2 || fail 'the server could not start with fixed OpenRouter credit'
  server_healthy 300 || fail 'the server is not healthy with fixed OpenRouter credit'
}

server_sample_credit() { # <high|low>
  local sample=$1 low=0
  if [ "$sample" = low ]; then low=1; fi
  # Supply a key even if the model connected for chat uses a different provider.
  in_server_as_hermes env GODSPEED_SCENARIO_LOW_CREDIT="$low" node --input-type=module >"$EVIDENCE/credit-$sample.json" <<'JS' || fail "the installed spend guard could not sample the $sample credit fixture"
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '/opt/godspeed/kit/notebook/core/records/store.mjs';
import {machineDevice} from '/opt/godspeed/kit/notebook/core/device-id.mjs';
import {runSpendGuard} from '/opt/godspeed/kit/notebook/core/spend-guard.mjs';
import {readNotices} from '/opt/godspeed/kit/notebook/core/notices.mjs';

const root = process.env.GODSPEED_WORKSPACE;
const store = new Store(root, {device: machineDevice(root).id});
const hermesHome = fs.mkdtempSync(path.join(os.tmpdir(), 'scenario-credit-'));
try {
  fs.writeFileSync(path.join(hermesHome, 'config.yaml'), 'model:\n  provider: openrouter\n');
  fs.writeFileSync(path.join(hermesHome, '.env'), 'OPENROUTER_API_KEY=scenario-fake\n', {mode: 0o600});
  const before = new Set(readNotices(store).map(notice => notice.id));
  const {balance, daily_spend, key_count, notices} = await runSpendGuard({store, hermesHome});
  const queued = readNotices(store).filter(notice => !before.has(notice.id));
  const title = queued.length === 1 ? store.get('notifications', queued[0].id)?.title : null;
  console.log(JSON.stringify({balance, daily_spend, key_count, notices, queued: queued.length, title, facts: queued[0]?.facts}));
} finally {
  fs.rmSync(hermesHome, {recursive: true, force: true});
}
JS
}

credit_sample_is() { # <file> <balance> <expected notice kind, if any>
  "$NODE" -e '
const assert = require("node:assert/strict");
const [file, balance, kind] = process.argv.slice(1);
const sample = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
assert.equal(sample.balance, Number(balance));
assert.equal(sample.daily_spend, 0);
assert.ok(Number.isSafeInteger(sample.key_count) && sample.key_count > 0);
assert.deepEqual(sample.notices, kind ? [kind] : []);
assert.equal(sample.queued, kind ? 1 : 0);
if (kind) {
  assert.equal(sample.title, "OpenRouter credit is running low");
  assert.ok(Array.isArray(sample.facts) && sample.facts.length &&
    sample.facts.every(fact => typeof fact === "string" && fact.trim()));
}
' "$@" 2>/dev/null
}

server_low_credit_notice() {
  local job='Godspeed notices' jobs=$EVIDENCE/.jobs-notices.json
  interaction_begin low-credit
  server_sample_credit low
  credit_sample_is "$EVIDENCE/credit-low.json" 4 low-balance ||
    fail 'the $4 sample did not queue exactly one OpenRouter credit is running low notice'
  json_value "$EVIDENCE/credit-low.json" facts >"$EVIDENCE/credit-low-facts.json" ||
    fail 'the low-credit notice facts could not be kept'
  server_table jobs "$jobs"
  if [ -z "$(server_job_id "$job" "$jobs")" ]; then job='Journal check-ins'; fi
  server_run_job low-credit "$job" 300
  server_telegram_mark low-credit cron
  server_snapshot_table low-credit approvals
  server_snapshot_table low-credit conversation_messages
}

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
  need_the_ai_key "the owner's plain \"approve\" answered in the chat"
  fresh_evidence
  printf '1\n' >"$EVIDENCE/credit-proof-version.txt" || fail 'the credit proof version could not be kept'
  install_paths
  need_node
  server_install
  server_fixture_credit
  server_connects_the_model
  phase 'the owner on the installed Docker Telegram gateway, and the fixture asker'
  server_telegram_setup
  server_remember_gateway
  printf '{"goal":"Sleep eight hours a night","timezone":"Etc/UTC","delivery":"telegram"}\n' >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/setup.json")" = 200 ] || fail 'the installed notebook would not make routines for the fixture goal'
  server_settle_gateway
  server_switches_journal_on
  server_pause_all_jobs
  server_sample_credit high
  credit_sample_is "$EVIDENCE/credit-high.json" 20 ||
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
  server_low_credit_notice
  server_telegram_snapshot
  server_manifest
  rm -f "$EVIDENCE"/.[a-z]*
}

# ------------------------------------------------------------------------------ what it judges
messages_of() { outbox_between "$FOLDER/run.json" "$@"; }
credit_proof_format() { # <folder>
  "$NODE" -e '
const fs = require("node:fs");
const path = require("node:path");
const [folder, ...files] = process.argv.slice(1);
const read = name => JSON.parse(fs.readFileSync(path.join(folder, name), "utf8"));
const run = read("run.json");
const current = files.some(name => fs.existsSync(path.join(folder, name))) ||
  run.steps.some(step => step.label === "low-credit") ||
  run.outbox?.some(message => message.label === "low-credit") ||
  read("manifest.json").files?.some(entry => files.includes(entry.file));
console.log(current ? "current" : "original");
' "$1" "${CREDIT_EVIDENCE[@]}"
}

check_low_credit() { # <folder>
  local folder=$1
  interaction_begin low-credit
  kept_all "$folder" 'the fixed credit samples and the low-credit notice' "${CREDIT_EVIDENCE[@]}"
  [ "$(cat "$folder/credit-proof-version.txt")" = 1 ] || fail 'the credit proof version is unreadable or unknown'
  credit_sample_is "$folder/credit-high.json" 20 ||
    fail 'the $20 sample did not prove that the installed spend guard read fixed credit and stayed silent'
  credit_sample_is "$folder/credit-low.json" 4 low-balance ||
    fail 'the $4 sample did not queue exactly one OpenRouter credit is running low notice'

  "$NODE" -e '
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = name => JSON.parse(fs.readFileSync(path.join(process.argv[1], name), "utf8"));
const sample = read("credit-low.json");
assert.deepEqual(read("credit-low-facts.json"), sample.facts);

const {steps, outbox} = read("run.json");
const marks = steps.filter(step => step.label === "low-credit");
assert.equal(marks.length, 1);
const finalS5 = steps.findLast(step => step.label === "s5");
assert.ok(finalS5 && steps.indexOf(finalS5) < steps.indexOf(marks[0]));
const start = finalS5.request_end;
const end = marks[0].request_end;
const {requests} = read("telegram-requests.json");
assert.ok(Array.isArray(requests) && Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
  start >= 0 && start < end && end <= requests.length);
const sends = requests.slice(start, end).filter(request =>
  request.method === "sendMessage" || request.method === "sendDocument");
assert.equal(sends.length, 1);
assert.equal(sends[0].method, "sendMessage");
assert.equal(sends[0].authorized, true);
const messages = outbox.filter(message => message.label === "low-credit");
assert.equal(messages.length, 1);
assert.equal(messages[0].accepted, true);
' "$folder" 2>/dev/null || fail 'the low-credit case did not keep matching facts and exactly one accepted Telegram message with no other send attempts'

  [ "$("$NODE" "$HERE/telegram-judge.mjs" recorded "$folder/run.json" low-credit "$folder/conversation_messages-low-credit.json" "$folder/credit-low-facts.json")" = ok ] ||
    fail 'the low-credit Telegram message was not recorded with the facts of the queued notice'
  interaction_passed low-credit
}

check() { # <evidence folder>
  local folder=$1 label text count format result='' labels=$ORIGINAL_LABELS
  FOLDER=$folder
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of what the owner was asked"
  need_node
  kept_all "$folder" 'what was sent to the owner and what waited' run.json telegram-requests.json runner.json manifest.json
  if [ "$CHECK_ONLY" = no ]; then
    format=current
  else
    format=$(credit_proof_format "$folder") || fail "the owner-driver record cannot be read, so the run cannot prove what happened: $folder/run.json or manifest.json"
  fi
  if [ "$format" = current ]; then labels=$LABELS; fi
  for label in $labels; do
    kept "$folder" "approvals-$label.json" "the waiting steps after situation $label"
  done

  # 0. The asker could ask. On a version with no godspeed-step this is where it ends.
  text=$(step_failure "$folder/run.json")
  [ -z "$text" ] || fail "a step of the run did not work, so the situations could not be replayed: $text"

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

  if [ "$format" = current ]; then
    check_low_credit "$folder"
    result=' and the $4 balance sent exactly one low-credit notice'
  fi

  # Every message of the run: nothing to type.
  no_code_in "$folder/run.json" "$folder"/approvals-*.json
  count=$("$NODE" -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).outbox.length)' "$folder/run.json")
  pass "the restart that is safe to do quietly, the questions bundled in one run, and the optional extra after an instruction sent the owner nothing and left nothing waiting; the reminders did not mention the extra; the real yes about the seven old programs was one question in words and his \"approve\" was approved with one reply that only confirms; $count messages checked, none holds a code$result"
}

if [ "$CHECK_ONLY" = yes ]; then
  install_paths
  need_node
  check "$EVIDENCE"
else
  act
  check "$EVIDENCE"
fi
