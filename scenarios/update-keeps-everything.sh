#!/usr/bin/env bash
# PROVING SCENARIO 4: an update from the current public version keeps everything.
#
# What it proves (godspeed-dev, releases/godspeed-2.0.0-beta.8-faster-chat/plan.md, scenario 4, and
# #456): a machine that installed the current public version through today's public line, updated
# with the stage's own godspeed-update command (notebook/core/update.mjs), ran the line against the
# stage once more, and then pressed Update now in Settings, ends on the stage's own commits with
# everything of the owner's still there: every notebook record, the setting they made in the
# assistant's own settings file, their chat history - and one night chat tidy-up, restored by this
# release after it had left on 27 October 2026 although the notebook of main made it for a while.
# The owner gives the installed notebook its first goal first: that is when it makes its starting
# routines, including a tidy-up once a chat app is connected.
#
# The line after the command, because an update that is run again is what a person does when they
# are not sure the first one finished, and because nothing of theirs may be doubled or lost by it.
#
# The command and the button read GitHub's releases from a stand-in on this machine
# (update-keeps-everything-release.sh), whose Latest release is the stage: its source archive is
# made from this checkout and vouched for by its own SHA256SUMS. The button then gets a second
# Latest release, "stand-in", whose stage names the same commits under a newer version, so the
# notebook's own service takes a version over (scripts/native-start-script.mjs) with nothing of the
# administrator's: its systemd unit is told where both stand-ins are, and nothing else changes.
#
# The owner's chat history is a conversation they had with the assistant, which is also what makes
# the assistant's chat store at all (scenario-lib.sh, assistant_keeps_a_conversation), so the job
# hands this scenario an AI as well: GODSPEED_SCENARIO_AI_KEY (without it: FAIL), and
# GODSPEED_SCENARIO_AI_URL and GODSPEED_SCENARIO_AI_MODEL, as night-tidy.sh takes them.
#
#   bash scenarios/update-keeps-everything.sh candidate/2.0.0-beta.8
#   bash scenarios/update-keeps-everything.sh --check <folder>
#
# What it keeps for its checking part:
#   version-before / version-after    the runtime commit before the update and after it
#   stage.json / kept-stage.json      the stage's own file, and the one the machine kept
#   update-said.txt                   what godspeed-update said while it updated to the stage
#   trace-2.log                       what the run of the line after it did
#   button-said.json / button-status.json   Update now's answer, and how the update it started ended
#   button-kept-stage.json            the stage file the machine kept after Update now
#   button-version.txt                the stand-in release's version (stand-in-version.mjs)
#   records-before.txt / -after.txt   one line per notebook record, from the notebook's own export
#   owner-setting-before.txt / -after.txt  the value the owner set in the assistant's settings
#   chat-before.txt / -after.txt      the chat history's own rows
#   setup.json                        the notebook's configured answer to the owner's first goal
#   routines-after.txt                the names of the assistant's routines after the update
#   health.txt                        what the notebook answered on its own address
# And, for the night chat tidy-up, whose every gate on the way to being made says nothing (#721):
#   tidy-<step>/                      after the command, the line, Update now, and the first and the
#                                     second tick: the scheduler's own files (starting-routines.json,
#                                     notebook-routines.json, assistant.json), the assistant's
#                                     cron/jobs.json and `cron list`, whether its .env names a Telegram
#                                     bot (never what it says), the routing table as the scheduler's
#                                     home keys it, and gates.json (night-tidy-gates.mjs), which says
#                                     what followChatTidy does if the tick reaches it, which gate
#                                     stops the tidy-up; gates.json is in the step log too
#   tidy-watch.txt                    every five seconds of the two ticks, how many tidy-ups there are
#   journal.txt                       the notebook service's journal from the first update to the end
SCENARIO=update-keeps-everything
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "$0")/scenario-lib.sh"
# shellcheck source=scenarios/update-keeps-everything-release.sh
. "$HERE/update-keeps-everything-release.sh"
# shellcheck source=scenarios/fixture-ai.sh disable=SC1091
. "$HERE/fixture-ai.sh"
if [ "${GITHUB_EVENT_NAME:-}" = pull_request ]; then export GODSPEED_SCENARIO_AI_FIXTURE=1; fi
scenario_arguments "$@"
. "$HERE/hermes-profile-proof.sh"

ROUTINE='Night chat tidy-up'
CHAT=scenario-chat-1
OWNER_VALUE=150000
FIRST_GOAL='Keep the scenario ready'
BUTTON_TAG=stand-in
UNIT=godspeed-integrated-notebook.service

# One line per notebook record, so "every record is still there" is a comparison and not a count.
# The same key the linux-update job of .github/workflows/scenarios.yml compares them by.
RECORD_KEYS='
const fs=require("fs");
const data=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const list=x=>Array.isArray(x)?x:(x.records||x.items||Object.values(x).find(Array.isArray)||[]);
const key=r=>JSON.stringify([r.type||r.kind||"",r.id||r.slug||r.path||JSON.stringify(r)]);
process.stdout.write(list(data).map(key).sort().join("\n")+"\n");
'

# Asked by wait_for, which takes the command to try as its arguments.
# shellcheck disable=SC2329
notebook_answers() { curl -fsS "http://127.0.0.1:$NOTEBOOK_PORT/health" >/dev/null 2>&1; }

# THE PUBLIC VERSION'S FIRST-DAY HERMES UPDATE (19 December 2026). Up to 2.0.0-beta.48.3 a fresh install
# updated Hermes on its first tick once a newer Hermes release was a day old, and the owner's first goal
# waited for the whole update (over five minutes) before it answered, so this scenario stopped there
# every afternoon. That is the public version's own fault, kept out of later versions by
# notebook/core/hermes-update.mjs, and no candidate can change the public version, so the owner switches
# "keep the assistant up to date" off in Settings for the first goal and on again after it. The day's
# check is then made (switched off counts), so nothing updates Hermes again today. Remove this once the
# public version leaves a Hermes installed today alone.
assistant_updates() { # <true|false> <answer file>
  local code
  code=$(curl -sS -o "$2" -w '%{http_code}' --max-time 60 -X POST -H 'Content-Type: application/json' \
    -d "{\"enabled\":$1}" "http://127.0.0.1:$NOTEBOOK_PORT/api/hermes-update") && [ "$code" = 200 ] &&
    [ "$(json_value "$2" enabled 2>/dev/null)" = "$1" ]
}
# Asked by wait_for, as notebook_answers is.
# shellcheck disable=SC2329
no_hermes_update_running() { [ ! -e "$STATE/hermes-update.lock" ]; }
chat_store_is_ready() { chat_store count --session "$CHAT" >/dev/null 2>&1; }
# THE STAGE'S OWN COMMAND, from this checkout, run as godspeed-update runs on the installation:
# with its node, for its folder, against the stand-in releases.
update_with_the_command() { # <file for what it said>
  say "godspeed-update, the stage's own, against the stand-in releases"
  GODSPEED_WORKSPACE="$ROOT" GODSPEED_SCENARIO_RELEASES_URL="$RELEASES_URL" GODSPEED_STAGE_RAW="$RAW" \
    "$NODE" "$HERE/../notebook/bin/godspeed.mjs" update 2>&1 | tee "$1" >&2
  [ "${PIPESTATUS[0]}" = 0 ] ||
    fail "godspeed-update stopped before the machine was on the stage: $(tail -n 3 "$1" | tr '\n' ' ' | cut -c1-300)"
}

# The stand-in stage for Update now: the stage's own file under a newer version, its reader, and
# the public stage, as the installers read them from GODSPEED_STAGE_RAW.
stand_in_stage() { # <folder>
  mkdir -p "$1/$BUTTON_TAG/stage" "$1/beta" || fail "the stand-in stage folder $1 could not be made"
  curl -fsSL "$RAW/$STAGE_REF/stage.json" -o "$1/.stage.json" &&
    curl -fsSL "$RAW/$STAGE_REF/stage/stage.sh" -o "$1/$BUTTON_TAG/stage/stage.sh" &&
    curl -fsSL "$RAW/beta/stage.json" -o "$1/beta/stage.json" ||
    fail "the stage's own files at $STAGE_REF could not be read for the stand-in stage"
  # Newer than the stage and than the version the notebook says it runs, which after a release step
  # is above the public version a night's stage is named after (#490).
  local installed version
  installed=$("$NODE" --input-type=module -e '
const {installedVersion}=await import(process.argv[1]);
process.stdout.write(installedVersion({root:process.argv[2]}));
' "$HERE/../notebook/core/update.mjs" "$ROOT") && [ -n "$installed" ] ||
    fail "the version the notebook runs could not be read, so no newer stand-in can be named"
  version=$("$NODE" "$HERE/stand-in-version.mjs" "$(json_value "$1/.stage.json" version)" "$installed") ||
    fail "no stand-in version newer than the stage and $installed could be named"
  printf '%s\n' "$version" >"$EVIDENCE/button-version.txt"
  "$NODE" -e '
const fs=require("fs"),[from,to,version]=process.argv.slice(1),stage=JSON.parse(fs.readFileSync(from,"utf8"));
stage.version=version;
fs.writeFileSync(to,JSON.stringify(stage,null,2)+"\n");
' "$1/.stage.json" "$1/$BUTTON_TAG/stage.json" "$version" || fail "the stand-in stage file could not be written"
}

# The notebook's own service, told where the stand-in releases and the stand-in stage are, and
# started again so its notebook reads them. The unit itself stays as the installer wrote it.
service_reads_the_stand_ins() { # <stage folder>
  local text dropin
  text=$(printf '[Service]\nEnvironment="GODSPEED_SCENARIO_RELEASES_URL=%s"\nEnvironment="GODSPEED_STAGE_RAW=file://%s"\n' "$RELEASES_URL" "$1")
  if systemctl --user cat "$UNIT" >/dev/null 2>&1; then
    dropin=$HOME/.config/systemd/user/$UNIT.d
    mkdir -p "$dropin" && printf '%s\n' "$text" >"$dropin/scenario-releases.conf" &&
      systemctl --user daemon-reload && systemctl --user restart "$UNIT" ||
      fail "the notebook's service could not be told where the stand-in releases are"
  elif systemctl cat "$UNIT" >/dev/null 2>&1; then
    dropin=/etc/systemd/system/$UNIT.d
    sudo mkdir -p "$dropin" && printf '%s\n' "$text" | sudo tee "$dropin/scenario-releases.conf" >/dev/null &&
      sudo systemctl daemon-reload && sudo systemctl restart "$UNIT" ||
      fail "the notebook's service could not be told where the stand-in releases are"
  else
    fail "the notebook runs under no service of its own, so Update now has nothing to restart"
  fi
}

# shellcheck disable=SC2329  # asked by wait_for
update_ended() {
  case $(json_value "$STATE/update/status.json" state 2>/dev/null) in updated | failed) return 0 ;; esac
  return 1
}

# UPDATE NOW, as Settings, About presses it, and how the update it started ended.
press_update_now() {
  local code
  code=$(curl -sS -o "$EVIDENCE/button-said.json" -w '%{http_code}' --max-time 300 -X POST \
    "http://127.0.0.1:$NOTEBOOK_PORT/api/update") || fail "the notebook could not be reached to press Update now"
  [ "$code" = 202 ] ||
    fail "Update now did not start an update (HTTP $code): $(tr -d '\n' <"$EVIDENCE/button-said.json" | cut -c1-300)"
  wait_for 1500 "the update Update now started to end" update_ended ||
    fail "Update now did not finish within 1500 s; it said: $(tail -n 5 "$STATE/update/update.log" 2>/dev/null | tr '\n' ' ' | cut -c1-300)"
  cp "$STATE/update/status.json" "$EVIDENCE/button-status.json"
  wait_for 120 "the notebook to answer after Update now" notebook_answers ||
    fail "the notebook does not answer after Update now"
  cp "$STATE/stage.json" "$EVIDENCE/button-kept-stage.json" ||
    fail "the machine kept no stage file after Update now"
}

# THE NIGHT CHAT TIDY-UP'S EVIDENCE (#721). On 18 November 2026 this scenario found no tidy-up after
# the update and had kept nothing that could say why. What the scheduler reads on the way to making
# it, kept after each step; the gates also go to the step log, which a night keeps when the
# evidence folder is gone with the machine.
keep_tidy_evidence() { # <step>
  local folder=$EVIDENCE/tidy-$1 file executable
  mkdir -p "$folder" || return 0
  for file in starting-routines.json notebook-routines.json assistant.json; do
    cp "$STATE/$file" "$folder/$file" 2>/dev/null || printf 'not there\n' >"$folder/$file.missing"
  done
  cp "$HERMES/cron/jobs.json" "$folder/jobs.json" 2>/dev/null || printf 'not there\n' >"$folder/jobs.json.missing"
  executable=$(json_value "$STATE/assistant.json" executable 2>/dev/null)
  if [ -n "$executable" ]; then
    HERMES_HOME=$HERMES timeout 60 "$executable" cron list >"$folder/cron-list.txt" 2>&1 ||
      printf '(cron list ended with %s)\n' "$?" >>"$folder/cron-list.txt"
  fi
  if grep -qE '^[[:space:]]*TELEGRAM_BOT_TOKEN[[:space:]]*=[[:space:]]*[^[:space:]]' "$HERMES/.env" 2>/dev/null; then
    printf 'yes\n' >"$folder/telegram-bot-in-env.txt"
  else
    printf 'no\n' >"$folder/telegram-bot-in-env.txt"
  fi
  chat_store routing >"$folder/routing.json" 2>&1 || true
  "$NODE" "$HERE/night-tidy-gates.mjs" --workspace "$ROOT" --home "$HERMES" >"$folder/gates.json" 2>&1 || true
  say "  the night chat tidy-up, $1: $(cut -c1-1500 "$folder/gates.json")"
}

# The notebook's own service journal since a time, from the user's service or the system's.
notebook_journal() { # <since, as journalctl takes it>
  if systemctl --user cat "$UNIT" >/dev/null 2>&1; then
    journalctl --user -u "$UNIT" --since "$1" --no-pager -o short-iso 2>&1
  else
    sudo journalctl -u "$UNIT" --since "$1" --no-pager -o short-iso 2>&1
  fi
}

tidy_count() { # <names file>
  grep -c -x -F "$ROUTINE" "$1" || true
}

# Two of the notebook's ticks, watched: the notebook makes its routines on its own tick, at most
# once a minute (native-scheduler.mjs), so 150 seconds are two ticks, which prove the connected chat
# app gets one routine without doubling it. Every five seconds it notes how many there are, so when
# it came, or that it never did, is in the evidence; the wait is as long as it always was.
watch_two_ticks() {
  local waited=0 count last=none names=$EVIDENCE/.routines-now.txt
  : >"$EVIDENCE/tidy-watch.txt"
  while [ "$waited" -lt 150 ]; do
    routine_names "$names"
    count=$(tidy_count "$names")
    printf '%s s\t%s\n' "$waited" "$count" >>"$EVIDENCE/tidy-watch.txt"
    if [ "$count" != "$last" ]; then
      say "  after $waited s: \"$ROUTINE\" $count times"
      last=$count
    fi
    if [ "$waited" = 75 ]; then keep_tidy_evidence first-tick; fi
    sleep 5
    waited=$((waited + 5))
  done
  rm -f "$names"
  keep_tidy_evidence second-tick
}

routine_names() { # <file>
  "$NODE" -e '
const fs=require("fs");
let data;try{data=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));}catch{data=[];}
const jobs=Array.isArray(data)?data:(data.jobs||[]);
process.stdout.write(jobs.map(j=>String(j&&j.name||"")).join("\n")+"\n");
' "$HERMES/cron/jobs.json" >"$1"
}

act() {
  trap 'update_cleanup "$?"' EXIT
  fixture_ai_clear_inputs
  fixture_ai_requested || need_the_ai_key "the owner's chat with the assistant"
  fresh_evidence
  install_paths
  install_the_public_line
  need_node
  if fixture_ai_requested; then fixture_ai_start; fi
  assistant_home
  wait_for 120 "the notebook to answer after the public install" notebook_answers ||
    fail "the notebook of the current public version does not answer, so there was nothing to update from"
  cp "$RUNTIME/version" "$EVIDENCE/version-before" ||
    fail "the public install left no version file, so what it was cannot be said"
  say "The machine starts on $(cat "$EVIDENCE/version-before")"

  say "Keep the assistant up to date: off for the first goal (the public version updates Hermes on its first day)"
  assistant_updates false "$EVIDENCE/assistant-updates-off.json" ||
    fail "the public version's notebook would not switch its assistant updates off: $(tr -d '\n' <"$EVIDENCE/assistant-updates-off.json" 2>/dev/null | cut -c1-200)"
  wait_for 1500 "a Hermes update the public version started before the switch to end" no_hermes_update_running ||
    fail "a Hermes update the public version started on its own did not end within 1500 s ($STATE/hermes-update.lock is still there)"
  say "The owner's first goal, so the notebook starts this install's routines"
  printf '{"goal":"%s","timezone":"Etc/UTC","delivery":"notebook"}\n' "$FIRST_GOAL" >"$EVIDENCE/.setup.json"
  local setup_status
  setup_status=$(curl -sS -o "$EVIDENCE/setup.json" -w '%{http_code}' --max-time 300 -X POST \
    -H 'Content-Type: application/json' --data-binary @"$EVIDENCE/.setup.json" \
    "http://127.0.0.1:$NOTEBOOK_PORT/api/setup") ||
    fail "the notebook could not be reached to give the owner their first goal"
  [ "$setup_status" = 200 ] ||
    fail "the notebook refused the owner's first goal with HTTP $setup_status: $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-200)"
  [ "$(json_value "$EVIDENCE/setup.json" configured)" = true ] ||
    fail "the notebook accepted the owner's first-goal request but did not say the install is configured"
  assistant_updates true "$EVIDENCE/assistant-updates-on.json" ||
    fail "the public version's notebook would not switch its assistant updates on again: $(tr -d '\n' <"$EVIDENCE/assistant-updates-on.json" 2>/dev/null | cut -c1-200)"

  say "Something of the owner's: a notebook record, a setting of their own, and a chat history"
  printf '%s\n' '{"title":"Scenario four","content":"A note the owner wrote before the update"}' >"$EVIDENCE/note.json"
  notebook_cli record save notes "$EVIDENCE/note.json" >&2 ||
    fail "the owner's own note could not be saved in the notebook before the update"
  notebook_cli export "$EVIDENCE/export-before.json" >&2 ||
    fail "the notebook could not be exported before the update"
  "$NODE" -e "$RECORD_KEYS" "$EVIDENCE/export-before.json" >"$EVIDENCE/records-before.txt" ||
    fail "the notebook's export before the update could not be read"
  owner_sets_threshold "$HERMES/config.yaml" "$OWNER_VALUE"
  config_value "$HERMES/config.yaml" compression.threshold_tokens >"$EVIDENCE/owner-setting-before.txt"
  connect_the_ai
  assistant_keeps_a_conversation "$EVIDENCE/first-conversation.txt"
  chat_store_is_ready ||
    fail "the assistant's own chat store holds no conversations and messages to write a chat history beside ($HERMES/state.db)"
  chat_store seed --session "$CHAT" --tokens 174000 --quiet-minutes 60 --messages 12 >&2 ||
    fail "a chat history could not be written into the assistant's chat store"
  chat_store dump --session "$CHAT" >"$EVIDENCE/chat-before.txt"

  rm -rf "$EVIDENCE.releases" "$EVIDENCE.stage"
  stand_in_release "$EVIDENCE.releases" "$STAGE_REF"
  serve_stand_in_releases "$EVIDENCE.releases"
  local journal_since
  journal_since=$(date '+%Y-%m-%d %H:%M:%S')
  prepare_hermes_profile_evidence
  "$NODE" "$HERE/seed-hermes-profile.mjs" "$HERMES" || fail "could not seed explicit Hermes plugin choices"
  GODSPEED_SCENARIO_HERMES_SNAPSHOTS="$EVIDENCE/hermes-profile" update_with_the_command "$EVIDENCE/update-said.txt"
  assistant_home
  verify_hermes_profile
  wait_for 120 "the notebook to answer after godspeed-update" notebook_answers ||
    fail "the notebook does not answer after godspeed-update brought it to the stage"
  keep_tidy_evidence command
  # A person who is not sure the update finished runs the line as well, and nothing of theirs may
  # be doubled or lost by it.
  say "The line after the command, so nothing is doubled by a second update"
  install_the_stage_line "$EVIDENCE/trace-2.log"
  assistant_home
  wait_for 120 "the notebook to answer after the second run" notebook_answers ||
    fail "the notebook does not answer after the line ran a second time"
  keep_tidy_evidence line
  cp "$STATE/stage.json" "$EVIDENCE/kept-stage.json" ||
    fail "the update kept no stage file on the machine, so what it installed cannot be said"

  say "Update now, in Settings, About, for a newer stand-in release of the same commits"
  stand_in_stage "$EVIDENCE.stage"
  stand_in_release "$EVIDENCE.releases" "$BUTTON_TAG"
  service_reads_the_stand_ins "$EVIDENCE.stage"
  wait_for 180 "the notebook to answer with the stand-in releases" notebook_answers ||
    fail "the notebook does not answer after its service was told where the stand-in releases are"
  press_update_now
  assistant_home
  keep_tidy_evidence button
  say "Two of the notebook's own ticks, in which one night routine is made"
  watch_two_ticks
  notebook_journal "$journal_since" >"$EVIDENCE/journal.txt"

  cp "$RUNTIME/version" "$EVIDENCE/version-after" || fail "the update left no version file behind"
  curl -fsSL "$RAW/$STAGE_REF/stage.json" -o "$EVIDENCE/stage.json" ||
    fail "the stage's own file at $STAGE_REF could not be read, so there is nothing to compare with"
  notebook_cli export "$EVIDENCE/export-after.json" >&2 ||
    fail "the notebook could not be exported after the update"
  "$NODE" -e "$RECORD_KEYS" "$EVIDENCE/export-after.json" >"$EVIDENCE/records-after.txt" ||
    fail "the notebook's export after the update could not be read"
  config_value "$HERMES/config.yaml" compression.threshold_tokens >"$EVIDENCE/owner-setting-after.txt" ||
    printf 'gone\n' >"$EVIDENCE/owner-setting-after.txt"
  chat_store dump --session "$CHAT" >"$EVIDENCE/chat-after.txt"
  routine_names "$EVIDENCE/routines-after.txt"
  if [ "$(tidy_count "$EVIDENCE/routines-after.txt")" != 1 ]; then
    say "What the notebook itself said from the first update on (its journal, its own lines):"
    grep -F 'Godspeed Mission Control' "$EVIDENCE/journal.txt" | tail -n 60 >&2 || true
  fi
  curl -sS -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:$NOTEBOOK_PORT/health" \
    >"$EVIDENCE/health.txt" 2>/dev/null || printf '000\n' >"$EVIDENCE/health.txt"
}

check() { # <evidence folder>
  local folder=$1
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of an update"
  need_node
  for file in version-before version-after stage.json kept-stage.json update-said.txt trace-2.log \
    button-said.json button-status.json button-kept-stage.json \
    records-before.txt records-after.txt export-after.json owner-setting-before.txt \
    owner-setting-after.txt chat-before.txt chat-after.txt setup.json \
    routines-after.txt health.txt; do
    kept "$folder" "$file" "what the machine looked like before the update and after it"
  done

  local product engine before after
  product=$(json_value "$folder/stage.json" productCommit) ||
    fail "the stage's own file names no productCommit, so it is no stage file"
  engine=$(json_value "$folder/stage.json" kitBootstrap.unixEngineCommit) ||
    fail "the stage's own file names no kit-bootstrap commit, so it is no stage file"
  before=$(tr -d ' \n\r' <"$folder/version-before")
  after=$(tr -d ' \n\r' <"$folder/version-after")

  # On the stage's own commits: its product, its kit-bootstrap, its starter, its stage file.
  [ "$after" = "$product" ] ||
    fail "the machine runs $after after the update, and the stage names $product"
  grep -qF "kit-bootstrap/$engine/setup-godspeed.sh" "$folder/trace-2.log" ||
    fail "the update did not run kit-bootstrap $engine, the stage's"
  grep -qF "KB_BRANCH=$engine" "$folder/trace-2.log" ||
    fail "the update did not run kit-bootstrap $engine, the stage's"
  grep -qF "GODSPEED_STARTER_REF=$product" "$folder/trace-2.log" ||
    fail "the update did not make the mission control from starter $product, the stage's"
  cmp -s "$folder/stage.json" "$folder/kept-stage.json" ||
    fail "the stage file the machine kept is not the stage's own"

  # The stage's own command did the update, from a download it checked.
  local version
  version=$(json_value "$folder/stage.json" version) ||
    fail "the stage's own file names no version, so it is no stage file"
  grep -qF "The download of $version matched the checksum its release publishes." "$folder/update-said.txt" ||
    fail "godspeed-update did not say the download of $version matched its release's checksum, so the command did not verify the download"
  grep -qF "Godspeed Mission Control is now $version." "$folder/update-said.txt" ||
    fail "godspeed-update did not say it brought the machine to $version, the stage's version"

  # Update now: the notebook's own service took the newer version over and settled it.
  local button
  button=$(json_value "$folder/button-status.json" state) || button=none
  [ "$button" = updated ] ||
    fail "Update now did not finish: the update it started ended $button ($(json_value "$folder/button-status.json" message 2>/dev/null))"
  local stand_in
  stand_in=$(tr -d ' \n\r' <"$folder/button-version.txt" 2>/dev/null) && [ -n "$stand_in" ] ||
    fail "button-version.txt names no stand-in version, so what Update now should have taken cannot be said"
  "$NODE" --input-type=module -e '
const {compareVersions}=await import(process.argv[1]);
process.exit(compareVersions(process.argv[2],process.argv[3])>0?0:1);
' "$HERE/../notebook/core/update.mjs" "$stand_in" "$version" 2>/dev/null ||
    fail "the stand-in release $stand_in is not newer than the stage's $version, so Update now proved nothing"
  [ "$(json_value "$folder/button-kept-stage.json" version)" = "$stand_in" ] ||
    fail "after Update now the machine keeps the stage file of $(json_value "$folder/button-kept-stage.json" version), not the newer release's $stand_in"

  # Everything of the owner's.
  local lost
  lost=$(comm -23 <(sort "$folder/records-before.txt") <(sort "$folder/records-after.txt") | grep -c . || true)
  [ "$lost" = 0 ] || fail "$lost notebook records of the owner's are gone after the update"
  grep -qF "A note the owner wrote before the update" "$folder/export-after.json" ||
    fail "the owner's own note is not in the notebook's export after the update"
  local owner_before owner_after
  owner_before=$(tr -d ' \n\r' <"$folder/owner-setting-before.txt")
  owner_after=$(tr -d ' \n\r' <"$folder/owner-setting-after.txt")
  [ "$owner_before" = "$OWNER_VALUE" ] ||
    fail "the owner's own setting was $owner_before before the update, not $OWNER_VALUE, so the scenario had nothing to keep"
  [ "$owner_after" = "$owner_before" ] ||
    fail "the owner's own setting is $owner_after after the update and was $owner_before"
  cmp -s "$folder/chat-before.txt" "$folder/chat-after.txt" ||
    fail "the chat history is not the same after the update"
  [ "$(json_value "$folder/setup.json" configured)" = true ] ||
    fail "the notebook did not say the install was configured after the owner's first goal"

  # The notebook answers, and the connected chat app has one night routine.
  [ "$(tr -d ' \n\r' <"$folder/health.txt")" = 200 ] ||
    fail "the notebook answered $(tr -d ' \n\r' <"$folder/health.txt") on its own address after the update, not 200"
  local routines
  routines=$(grep -c -x -F "$ROUTINE" "$folder/routines-after.txt" || true)
  [ "$routines" = 1 ] ||
    fail "the assistant has the routine \"$ROUTINE\" $routines times after the update, not the one this release makes"

  pass "$before became $after, the stage's own commit, through godspeed-update from a checked download, with its kit-bootstrap $engine and its stage file; Update now took $stand_in over; every notebook record, the owner's own $owner_after and the chat history came through the command, the line and the button, the notebook answers, and there is one \"$ROUTINE\""
}

if [ "$CHECK_ONLY" = yes ]; then
  install_paths
  check "$EVIDENCE"
else
  act
  fixture_ai_require_matches update-greeting
  check "$EVIDENCE"
fi
