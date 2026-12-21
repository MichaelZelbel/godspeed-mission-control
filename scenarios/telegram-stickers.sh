#!/usr/bin/env bash
# PROVING SCENARIO: the Speedy stickers arrive as stickers and never as tags.
#
# What it proves (product issue #1561, release 2.0.0-beta.45.3): on an install whose assistant was
# wired by the product, the hermes-telegram-stickers plugin the install carries is loaded and enabled,
# and a reply that ends in [[sticker:done]] reaches Telegram as the Speedy "done" sticker followed by
# the words without the tag. A reply the model drafted in German to an English message, ending in the
# same tag, reaches Telegram in English, with the sticker and without the tag (the language step runs
# first, and shields the tag). A reply without a tag sends no sticker. A reply whose steps run twice
# (godspeed-charm and godspeed-coach hand their changed reply to godspeed-reply's bus, and Hermes then
# runs godspeed-reply's own hook on the original reply) brings one sticker.
#
# TICKET 02 (issue #1562): a waiting step's yes/no question is preceded by the "copy" sticker, sent silently,
# and a second question to the same chat within ten minutes by none. The
# driver runs the installed StepButtons (godspeed-context, through godspeed-buttons) on a stand-in Telegram app;
# and for the brief it installs the product's own routine scripts into Hermes, makes the job with `hermes cron
# create` and runs it with `hermes cron run` and `hermes cron tick` as separate Hermes processes with NO gateway,
# the way the notebook runs its own tick, the stand-in Telegram being every Bot's address; only the brief's own
# program (what the notebook writes it from) is a stand-in, printing the case's text and keeping it.
# The checked morning cases additionally run Godspeed's real writer, verifier and saved-brief path.
# A synthetic large health history must leave room for the two sources. The full briefing arrives once,
# right under its silent morning sticker, which is sent just before the text (21 December 2026). If both drafts fail
# review, the brief built from the records arrives once, with no error sentence, under its sticker the same way.
# A job whose skill declares that it carries the brief (brief-carries, as the brief on its owner's server runs) brings
# the sticker right above its brief too; a job whose skill does not, a failure, an empty or [SILENT] run and a second
# brief the same day bring none; and a sticker Telegram refuses never holds the brief back (the skill-brief cases).
# A brief whose text Telegram refuses has its sticker taken back (checked-morning-refused).
#
# THROUGH THE INSTALLED HERMES, as telegram-language.sh does it (telegram-through-hermes.py): the
# plugins the install wired are loaded by Hermes' own plugin manager, the incoming message is written
# into Hermes' own session store, the draft goes through Hermes' own transform_llm_output hook, and the
# result goes through Hermes' own Telegram adapter's send into a stand-in bot. Besides that, the
# driver stands in for the Telegram Bot API on 127.0.0.1 (--sticker-set): the sticker plugin looks the
# Speedy set up there with the bot's token and sends the sticker there, and every sticker and text is
# kept in the order it was sent. Only the Telegram account and the model's draft are stood in for.
#
#   bash scenarios/telegram-stickers.sh candidate/2.0.0-beta.45.3   on a throwaway machine, the install line
#   GODSPEED_SCENARIO_PRODUCT=<a checkout> bash scenarios/telegram-stickers.sh local
#       the builder's copy: this checkout is installed and its assistant wired by its own
#       wire-assistant.mjs, into folders of its own. Needs a Hermes it can run (GODSPEED_SCENARIO_HERMES
#       names its launcher; or GODSPEED_SCENARIO_HERMES_PYTHON and GODSPEED_SCENARIO_HERMES_SOURCE).
#   bash scenarios/telegram-stickers.sh --check <folder>
#
# THE AI that translates the German draft is the one connected in Settings, as in telegram-language.sh:
# a candidate's job has GODSPEED_SCENARIO_AI_KEY (and _URL, _MODEL); on a pull request the fixture AI
# answers from telegram-stickers-cases.json; in the builder's copy without a key a stand-in on
# 127.0.0.1 does.
#
# TICKET 03 (issue #1563): with Stickers set to Off in Settings (the product's own writer, notebook/core/
# sticker-settings.mjs, writes platforms: none for the plugin and leaves it enabled), a reply ending in
# [[sticker:done]] reaches Telegram as its words without the tag and no sticker, and a question and the morning
# brief come with none either. A second pass of the driver runs telegram-stickers-off-cases.json after that.
#
# TO ADD A CASE: a line in telegram-stickers-cases.json (name, session, user message, draft; "held"
# and "translation" when the draft must be translated, the tag held back as {{1}}; "bus_first" to run
# the steps twice), and its judgement in `check` below. A case with "kind": "question" (a "text" to ask)
# or "kind": "brief" (the "brief" the routine prints) goes through the buttons or Hermes' own tick, not a reply
# (see the driver). The tags and emoji the stand-in Telegram knows
# are in telegram-stickers-set.json.
#
# What it keeps for its checking part:
#   turns.json   per case: the message, the draft, the text the hook made, whether it was delivered,
#                "events": every sticker and text the stand-in Telegram was sent, in order; "_plugins"
#                is what Hermes loaded
#   config.yaml  the assistant's settings          godspeed-reply.log  the language plugin's own log
#   ai.txt       which AI translated
SCENARIO=telegram-stickers
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "$0")/scenario-lib.sh"
# shellcheck source=scenarios/fixture-ai.sh disable=SC1091
. "$HERE/fixture-ai.sh"
if [ "${GITHUB_EVENT_NAME:-}" = pull_request ]; then export GODSPEED_SCENARIO_AI_FIXTURE=1; fi
scenario_arguments "$@"

CASES=$HERE/telegram-stickers-cases.json
# The same moments with Settings, Stickers set to Off (ticket 03): run after the cases above, in a second
# pass of the driver, once the product's own writer has set Off in the assistant's settings.
OFF_CASES=$HERE/telegram-stickers-off-cases.json
STICKER_SET=$HERE/telegram-stickers-set.json
STAND_IN_PORT=${GODSPEED_SCENARIO_STAND_IN_PORT:-47981}

# The assistant's own Python and source folder, as the product itself finds them (an installed one).
assistant_python() {
  local version executable source_root
  version=$(cat "$RUNTIME/version") || fail "the install left no version file behind"
  executable=$(json_value "$STATE/assistant.json" executable) ||
    fail "this install's notebook has no assistant of its own, so a reply has nothing to go through"
  source_root=$(json_value "$STATE/assistant.json" sourceRoot) || source_root=''
  "$NODE" -e '
const [module_,executable,sourceRoot,home]=process.argv.slice(1);
import(require("url").pathToFileURL(module_).href).then(m=>{
 const {python,source}=m.hermesPython({executable,sourceRoot:sourceRoot||undefined,home});
 process.stdout.write(JSON.stringify({python:python||"",source:source||sourceRoot||""}));
}).catch(error=>{console.error(error.message);process.exit(1);});
' "$RUNTIME/versions/$version/notebook/core/runtime.mjs" "$executable" "$source_root" "$HERMES"
}

# The builder's copy: the Python and source of a Hermes found by its launcher, which is a script that
# execs the real one, which execs the Python (-I -c ...) with the source folder two levels above it.
local_hermes() { # sets PYTHON and SOURCE
  PYTHON=${GODSPEED_SCENARIO_HERMES_PYTHON:-}
  SOURCE=${GODSPEED_SCENARIO_HERMES_SOURCE:-}
  if [ -z "$PYTHON" ] || [ -z "$SOURCE" ]; then
    local launcher=${GODSPEED_SCENARIO_HERMES:-$(command -v hermes 2>/dev/null || true)} inner
    [ -n "$launcher" ] && [ -f "$launcher" ] ||
      fail "no Hermes to run in this copy: set GODSPEED_SCENARIO_HERMES to its launcher, so this scenario cannot run here"
    inner=$(sed -n 's/^exec \(\/[^ ]*\) "\$@".*/\1/p' "$launcher" | head -n 1)
    [ -n "$inner" ] || inner=$launcher
    PYTHON=$(sed -n 's/^exec \(\/[^ ]*\) .*/\1/p' "$inner" | head -n 1)
    SOURCE=$(cd "$(dirname "$inner")/../.." 2>/dev/null && pwd)
  fi
  [ -x "$PYTHON" ] || fail "the Hermes launcher leads to no Python I can run ($PYTHON)"
  # A Hermes source folder holds its command and its agent, and its session store: persistence_assembly.py in
  # Hermes 0.23 and 1.0, hermes_state.py in one older (1.0 keeps hermes_state.py only as a stand-in it removes later).
  { [ -f "$SOURCE/hermes_cli/main.py" ] && [ -f "$SOURCE/run_agent.py" ] &&
    { [ -f "$SOURCE/persistence_assembly.py" ] || [ -f "$SOURCE/hermes_state.py" ]; }; } || fail "the Hermes launcher leads to no Hermes source folder ($SOURCE)"
}

# The AI the person connected, for the builder's copy: a stand-in endpoint when there is no key.
# The notebook's own record of it (.godspeed/provider.json) is what godspeed-model reads where no
# Hermes descriptor was installed.
connect_the_local_ai() {
  local url key model
  if fixture_ai_requested; then
    fixture_ai_start "$CASES"
    url="$AI_URL/chat/completions" key=$GODSPEED_SCENARIO_AI_KEY model=$AI_MODEL
  elif [ -n "${GODSPEED_SCENARIO_AI_KEY:-}" ]; then
    check_the_ai_settings
    url="${AI_URL%/}/chat/completions" key=$GODSPEED_SCENARIO_AI_KEY model=$AI_MODEL
    echo "the connected AI ($AI_MODEL)" >"$EVIDENCE/ai.txt"
  else
    "$NODE" -e '
const fs=require("fs");const table={};
for(const c of JSON.parse(fs.readFileSync(process.argv[1],"utf8")))if(c.translation)table[c.held||c.draft]=c.translation;
fs.writeFileSync(process.argv[2],JSON.stringify(table));' "$CASES" "$EVIDENCE/stand-in-table.json" ||
      fail "the stand-in AI's table could not be made"
    python3 "$HERE/telegram-through-hermes.py" serve --port "$STAND_IN_PORT" --table "$EVIDENCE/stand-in-table.json" \
      2>"$EVIDENCE/stand-in.log" &
    STAND_IN_PID=$!
    # shellcheck disable=SC2064
    trap "kill $STAND_IN_PID 2>/dev/null" EXIT
    url="http://127.0.0.1:$STAND_IN_PORT/v1/chat/completions" key=stand-in model=stand-in
    echo "stand-in AI" >"$EVIDENCE/ai.txt"
    sleep 1
  fi
  "$NODE" -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({url:process.argv[2],key:process.argv[3],model:process.argv[4]}),{mode:0o600})' \
    "$STATE/provider.json" "$url" "$key" "$model" || fail "the AI could not be connected in the builder's copy"
}

# Settings, Stickers: the choice written by the product's own code (notebook/core/sticker-settings.mjs, the
# writer behind Settings) into the assistant's settings, as the page does. The installed copy's writer is
# used on an install line, this checkout's in the builder's copy.
stickers_choice() { # <speedy|bit|mochi|off>
  local writer
  if [ -n "${GODSPEED_SCENARIO_PRODUCT:-}" ]; then
    writer=$GODSPEED_SCENARIO_PRODUCT/notebook/core/sticker-settings.mjs
  else
    writer=$RUNTIME/versions/$(cat "$RUNTIME/version")/notebook/core/sticker-settings.mjs
  fi
  [ -f "$writer" ] || fail "the install holds no sticker settings writer ($writer), so Settings cannot choose stickers"
  mkdir -p "$STATE"
  "$NODE" --input-type=module -e '
import {pathToFileURL} from "node:url";
const [writer,home,state,choice]=process.argv.slice(1);
const {saveStickers}=await import(pathToFileURL(writer).href);
const saved=saveStickers({home,state,choice,telegram:true});
if(saved.choice!==choice){console.error("the choice read back as "+saved.choice);process.exit(1);}' "$writer" "$HERMES" "$STATE" "$1" ||
    fail "Settings could not choose stickers $1 in the assistant's settings"
}

# Back to the untouched default, as a fresh install has it: the plugin's own settings are taken out of the
# assistant's settings and what Settings remembered is forgotten, so the cases of ticket 01 and 02 test the
# default and not a leftover of the Off pass (a rerun in the same assistant home included).
stickers_reset() {
  local config
  if [ -n "${GODSPEED_SCENARIO_PRODUCT:-}" ]; then
    config=$GODSPEED_SCENARIO_PRODUCT/notebook/core/hermes-config.mjs
  else
    config=$RUNTIME/versions/$(cat "$RUNTIME/version")/notebook/core/hermes-config.mjs
  fi
  [ -f "$config" ] || fail "the install holds no settings editor ($config)"
  "$NODE" --input-type=module -e '
import {pathToFileURL} from "node:url";
import fs from "node:fs";
const [editor,home]=process.argv.slice(1);
const {deleteConfigValue}=await import(pathToFileURL(editor).href);
const file=home+"/config.yaml";
fs.writeFileSync(file,deleteConfigValue(fs.readFileSync(file,"utf8"),["plugins","entries","hermes-telegram-stickers","settings"]));' "$config" "$HERMES" ||
    fail "the sticker settings could not be taken out of the assistant's settings"
  rm -f "$STATE/stickers.json" "$HERMES/godspeed-brief-sticker.json"
}

# The sticker plugin is in the assistant's list of enabled plugins, as a one-line list or as list items.
fail_unless_enabled() { # <settings file>
  local listed
  listed=$(config_value "$1" plugins.enabled || true)
  case $listed in *hermes-telegram-stickers*) return 0 ;; esac
  grep -Eq '^[[:space:]]*-[[:space:]]+["'"'"']?hermes-telegram-stickers["'"'"']?[[:space:]]*(#.*)?$' "$1" ||
    fail "stickers Off switched the sticker plugin off, so a tag would show as text (config-off.yaml)"
}

act() {
  fixture_ai_clear_inputs
  fresh_evidence
  local python source
  if [ -n "${GODSPEED_SCENARIO_PRODUCT:-}" ]; then
    local work=${GODSPEED_SCENARIO_WORK:-${RUNNER_TEMP:-/tmp}}
    GODSPEED_SCENARIO_ROOT=$work/telegram-stickers-mission-control
    install_paths
    rm -rf "$ROOT" "$work/telegram-stickers-assistant"
    local_install_into "$ROOT" "$NOTEBOOK_PORT" "$EVIDENCE/install-trace.log"
    need_node
    HERMES=$work/telegram-stickers-assistant
    mkdir -p "$HERMES"
    say "The assistant wired by the product's own wire-assistant.mjs into $HERMES"
    GODSPEED_WORKSPACE="$ROOT" GODSPEED_PORT="$NOTEBOOK_PORT" GODSPEED_DEVICE=local \
      "$NODE" "$GODSPEED_SCENARIO_PRODUCT/notebook/scripts/wire-assistant.mjs" "$HERMES" >"$EVIDENCE/wire.log" 2>&1 ||
      fail "the product could not wire an assistant (wire.log in the evidence folder)"
    sed 's/^/  | /' "$EVIDENCE/wire.log" >&2
    local_hermes
    python=$PYTHON source=$SOURCE
    connect_the_local_ai
  else
    install_paths
    install_the_stage_line "$EVIDENCE/install-trace.log"
    need_node
    assistant_home
    local found
    found=$(assistant_python) || fail "the assistant's own Python could not be found on this install"
    python=$(printf '%s' "$found" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).python))')
    source=$(printf '%s' "$found" | "$NODE" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).source))')
    [ -n "$python" ] && [ -f "$python" ] || fail "the assistant's own Python is not on this machine"
    if fixture_ai_requested; then
      fixture_ai_start "$CASES"
    else
      echo "the connected AI ($AI_MODEL)" >"$EVIDENCE/ai.txt"
    fi
    need_the_ai_key "the translation of a reply"
    connect_the_ai
  fi
  # free-first.sh reruns this scenario in the same assistant home, so drop the free run's lines: the log must hold only this run's replies
  rm -f "$HERMES/logs/godspeed-reply.log"
  copy_config_without_secrets "$HERMES/config.yaml" "$EVIDENCE/config.yaml" || fail "the assistant has no settings file ($HERMES/config.yaml)"
  say "Replies through the installed Hermes: $python (source ${source:-none})"
  # Hermes sends a routine's words to Telegram, with no gateway, through python-telegram-bot, which Hermes' own
  # installer leaves out (its messaging extra): without it a delivery fails with "python-telegram-bot not installed.
  # Run: hermes pm install --extra telegram". So it is installed the way Hermes says and the way the notebook's
  # installer installs the speech extra (install-native-notebook.sh, install_local_stt), once, where it is missing.
  # Seen the way Hermes sees it: its launcher runs the bare store Python and `import hermes_bootstrap` selects the
  # dependency generation (the venv pm install made), so a plain `python -c "import telegram"` would not find it.
  local see_telegram='import sys
sys.path.insert(0, sys.argv[1])
try:
    import hermes_bootstrap
except ImportError:
    pass
import telegram, telegram.ext'
  local hermes_bin=${GODSPEED_SCENARIO_HERMES:-$(command -v hermes 2>/dev/null || true)}
  [ -n "$hermes_bin" ] || hermes_bin=$HOME/.local/bin/hermes
  if ! "$python" -I -c "$see_telegram" "$source" 2>/dev/null; then
    [ -x "$hermes_bin" ] || fail "no Hermes command to install its Telegram extra with ($hermes_bin)"
    say "Installing Hermes' Telegram extra: hermes pm install --extra telegram"
    "$hermes_bin" pm install --extra telegram >"$EVIDENCE/pm-install-telegram.log" 2>&1 ||
      { tail -n 5 "$EVIDENCE/pm-install-telegram.log" >&2; fail "Hermes could not install its Telegram extra (pm-install-telegram.log in the evidence folder)"; }
    "$python" -I -c "$see_telegram" "$source" 2>"$EVIDENCE/telegram-import.log" ||
      { tail -n 3 "$EVIDENCE/telegram-import.log" >&2; fail "Hermes installed its Telegram extra, but its Python still cannot import python-telegram-bot"; }
  fi
  # The routine scripts the product installs into Hermes (routineFiles, writeRoutineFiles) and the install's
  # assistant files (whose sitecustomize.py sends a Hermes run as its own process to the stand-in Telegram).
  local kit
  if [ -n "${GODSPEED_SCENARIO_PRODUCT:-}" ]; then
    kit=$GODSPEED_SCENARIO_PRODUCT/notebook
  else
    kit=$RUNTIME/versions/$(cat "$RUNTIME/version")/notebook
  fi
  [ -f "$kit/core/starting-routines.mjs" ] || fail "the install holds no routine scripts ($kit/core/starting-routines.mjs), so a morning brief has no job to run"
  "$NODE" --input-type=module -e '
import {pathToFileURL} from "url";
const [module_,home,root,state]=process.argv.slice(1);
const m=await import(pathToFileURL(module_).href);
m.writeRoutineFiles(home,m.routineFiles({root,home,state,timezone:"Europe/Berlin"}));' \
    "$kit/core/starting-routines.mjs" "$HERMES" "$ROOT" "$STATE" >"$EVIDENCE/routine-files.log" 2>&1 ||
    fail "the product's routine scripts could not be installed into the assistant (routine-files.log in the evidence folder)"
  [ -f "$HERMES/scripts/godspeed-morning-brief.py" ] || fail "the install left no morning brief script ($HERMES/scripts)"
  stickers_reset   # a rerun in the same assistant home starts from the default
  "$python" "$HERE/telegram-through-hermes.py" drive --home "$HERMES" --source "$source" --assistant-files "$kit/assistant-files" \
    --hermes "$hermes_bin" --cases "$CASES" --sticker-set "$STICKER_SET" --out "$EVIDENCE/turns.json" 2>"$EVIDENCE/drive.log" ||
    { sed 's/^/  | /' "$EVIDENCE/drive.log" >&2; fail "the replies did not go through the installed Hermes (its words are in the step log): $(tail -n 1 "$EVIDENCE/drive.log")"; }
  # Stickers Off, as Settings writes it, and the same moments again.
  stickers_choice off
  copy_config_without_secrets "$HERMES/config.yaml" "$EVIDENCE/config-off.yaml" || fail "the assistant has no settings file ($HERMES/config.yaml)"
  "$python" "$HERE/telegram-through-hermes.py" drive --home "$HERMES" --source "$source" --assistant-files "$kit/assistant-files" \
    --hermes "$hermes_bin" --cases "$OFF_CASES" --sticker-set "$STICKER_SET" --out "$EVIDENCE/turns-off.json" 2>"$EVIDENCE/drive-off.log" ||
    { sed 's/^/  | /' "$EVIDENCE/drive-off.log" >&2; fail "the replies with stickers off did not go through the installed Hermes: $(tail -n 1 "$EVIDENCE/drive-off.log")"; }
  stickers_reset
  cp "$HERMES/logs/godspeed-reply.log" "$EVIDENCE/godspeed-reply.log" 2>/dev/null ||
    fail "the reply plugin wrote no log ($HERMES/logs/godspeed-reply.log), so it never saw a reply"
}

# Whether a text is plainly English or plainly German, by words only the one language has.
is_english() { grep -qiwE 'the|you|what|how|it|are|and|that|will|does|done' <<<"$1" && ! grep -qiwE 'du|dass|woran|ist|und|nicht|ich|die|der|das' <<<"$1"; }
is_german() { grep -qiwE 'du|dass|woran|ist|und|nicht|ich|die|der|das' <<<"$1" && ! grep -qiwE 'the|you|what|how|are|that|will|does|done' <<<"$1"; }

# What the plugin's own log says about the replies it did not correct: its result and, for a failed
# translation, why each try failed (godspeed-model's own error words). With a case's name, only the
# lines that sent what reached the bot in that case. Empty when the log has nothing to add; it never changes the verdict.
plugin_said() { # <evidence folder> [case]
  "$NODE" -e '
const fs=require("fs");const [folder,name]=process.argv.slice(1);
let sent=null;
if(name){try{sent=(JSON.parse(fs.readFileSync(folder+"/turns.json","utf8"))[name]||{}).sent??null;}catch{}}
const said=new Set();
for(const line of fs.readFileSync(folder+"/godspeed-reply.log","utf8").split("\n")){
 let e;try{e=JSON.parse(line);}catch{continue;}
 if(!e||e.result==="corrected"||e.result==="scheduled")continue;
 if(sent!==null&&e.sent!==sent)continue;
 said.add(String(e.result)+(Array.isArray(e.failed_tries)&&e.failed_tries.length?" (tries: "+e.failed_tries.join(" | ")+")":""));
}
if(said.size)process.stdout.write("; the plugin logged: "+[...said].join("; "));
' "$1" "${2:-}" 2>/dev/null || true
}

# What the stand-in Telegram was sent for a case, read from turns.json: prints the case's events in
# order as "sticker <tag> <emoji> <set> <chat>" and "text <text>" lines (Telegram's own MarkdownV2
# escapes removed from the texts, which only escape punctuation), one per line, getStickerSet calls left out.
sent_events() { # <turns.json> <case>
  "$NODE" -e '
const [file, name] = process.argv.slice(1);
const turn = JSON.parse(require("fs").readFileSync(file, "utf8"))[name];
if (!turn || !Array.isArray(turn.events)) process.exit(1);
for (const e of turn.events) {
  if (e.kind === "sticker") console.log(["sticker", e.tag, e.emoji, e.set, e.chat_id].join(" "));
  else if (e.kind === "text") console.log("text " + e.text.replace(/\\(.)/g, "$1").replace(/\n/g, "\\n"));
}' "$1" "$2"
}

check() { # <evidence folder>
  local folder=$1 name sent events stickers texts
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of a reply"
  need_node
  for file in turns.json config.yaml godspeed-reply.log ai.txt; do
    kept "$folder" "$file" "what the replies went through and what reached the bot"
  done
  grep -q 'hermes-telegram-stickers' "$folder/config.yaml" ||
    fail "hermes-telegram-stickers is not in the assistant's settings, so the install never enabled the sticker plugin"
  grep -q 'godspeed-reply' "$folder/config.yaml" ||
    fail "godspeed-reply is not in the assistant's settings, so the install never enabled the plugin that runs the sticker step"
  for plugin in hermes-telegram-stickers godspeed-reply; do
    json_value "$folder/turns.json" _plugins | grep -q "$plugin" ||
      fail "Hermes did not load $plugin (it loaded: $(json_value "$folder/turns.json" _plugins))"
  done
  for name in sticker-en sticker-de-draft no-tag steps-run-twice; do
    want_json "$folder/turns.json" "$name.delivered" true "what reached the bot in case $name"
    events=$(sent_events "$folder/turns.json" "$name") ||
      fail "case $name kept no events, so what reached the bot cannot be judged; recapture with the updated driver"
    stickers=$(grep -c '^sticker ' <<<"$events" || true)
    texts=$(grep '^text ' <<<"$events" || true)
    # Never a tag, in any text the bot was sent.
    grep -qiE 'sticker:|\[\[' <<<"$texts" &&
      fail "case $name: the tag reached Telegram as text: $texts$(plugin_said "$folder" "$name")"
    case $name in
      no-tag)
        [ "$stickers" = 0 ] || fail "case $name: a reply without a tag sent $stickers stickers: $(tr "\n" "|" <<<"$events")"
        [ "$texts" = "text Saved. The tests are moved to Friday." ] ||
          fail "case $name: the words were changed: $texts" ;;
      *)
        [ "$stickers" = 1 ] ||
          fail "case $name: $stickers stickers reached Telegram, not 1 (the events: $(tr '\n' '|' <<<"$events"))$(plugin_said "$folder" "$name")"
        # The sticker first, then the words.
        [ "$(head -n 1 <<<"$events" | cut -d' ' -f1)" = sticker ] ||
          fail "case $name: the words reached Telegram before the sticker: $(tr '\n' '|' <<<"$events")" ;;
    esac
    [ "$(grep -c '^text ' <<<"$events" || true)" = 1 ] ||
      fail "case $name: Telegram was sent $(grep -c '^text ' <<<"$events" || true) texts, not 1"
  done
  local line
  # The Speedy "done" sticker, from the Speedy set, to the chat that was answered, then the words.
  line=$(grep '^sticker ' <<<"$(sent_events "$folder/turns.json" sticker-en)")
  [ "$line" = "sticker done 🫡 speedy_by_GodspeedStickersBot 31415" ] ||
    fail "the English reply did not bring the Speedy done sticker to the chat (it sent: $line)"
  [ "$(grep '^text ' <<<"$(sent_events "$folder/turns.json" sticker-en)")" = "text Done, I saved the report and moved the tests to Friday." ] ||
    fail "the English reply's words are not the draft without its tag"
  # German draft to an English message: English words, the done sticker, no tag.
  sent=$(json_value "$folder/turns.json" sticker-de-draft.sent)
  is_english "$sent" || fail "the German draft to an English message was not sent in English: $sent$(plugin_said "$folder" sticker-de-draft)"
  case $sent in *"Woran merkst"* | *erledigt* | *Aufkleber*) fail "the German draft's words or a translated tag reached Telegram: $sent$(plugin_said "$folder" sticker-de-draft)" ;; esac
  line=$(grep '^sticker ' <<<"$(sent_events "$folder/turns.json" sticker-de-draft)")
  [ "$line" = "sticker done 🫡 speedy_by_GodspeedStickersBot 31415" ] ||
    fail "the translated reply did not bring the Speedy done sticker (it sent: $line)$(plugin_said "$folder" sticker-de-draft)"
  # A reply whose steps ran twice: one thanks sticker.
  line=$(grep '^sticker ' <<<"$(sent_events "$folder/turns.json" steps-run-twice)")
  [ "$line" = "sticker thanks 🙏 speedy_by_GodspeedStickersBot 31415" ] ||
    fail "the reply whose steps ran twice did not bring exactly the thanks sticker (it sent: $line)"
  # A waiting step's yes/no question (ticket 02): the "copy" sticker, silently, then the question with its
  # Yes and No buttons; a second question to the same chat within ten minutes brings no second sticker.
  # A direct Hermes run without the provider still delivers the words, with no optional sticker.
  for name in waiting-question waiting-question-again morning-brief morning-brief-again; do
    want_json "$folder/turns.json" "$name.delivered" true "what reached the bot in case $name"
    events=$(sent_events "$folder/turns.json" "$name") ||
      fail "case $name kept no events, so what reached the bot cannot be judged; recapture with the updated driver"
    texts=$(grep '^text ' <<<"$events" || true)
    grep -qiE 'sticker:|\[\[' <<<"$texts" && fail "case $name: a tag reached Telegram as text: $texts"
    [ "$(grep -c '^text ' <<<"$events" || true)" = 1 ] ||
      fail "case $name: Telegram was sent $(grep -c '^text ' <<<"$events" || true) texts, not 1 ($(tr '\n' '|' <<<"$events"))"
  done
  events=$(sent_events "$folder/turns.json" waiting-question)
  [ "$(head -n 1 <<<"$events")" = "sticker copy 📡 speedy_by_GodspeedStickersBot 31415" ] &&
    [ "$(tail -n 1 <<<"$events")" = "text Shall I send the finished report to Anna today?" ] ||
    fail "a waiting step's question did not reach Telegram as the copy sticker and then the question (it sent: $(tr '\n' '|' <<<"$events"))"
  events=$(sent_events "$folder/turns.json" waiting-question-again)
  [ "$(grep -c '^sticker ' <<<"$events" || true)" = 0 ] ||
    fail "a second question within ten minutes brought a second sticker (it sent: $(tr '\n' '|' <<<"$events"))"
  [ "$events" = "text Shall I also move the tests to Friday?" ] ||
    fail "the second question did not arrive as asked (it sent: $(tr '\n' '|' <<<"$events"))"
  for name in waiting-question waiting-question-again; do
    [ "$("$NODE" -e '
const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]];
const text=t.events.filter(e=>e.kind==="text");
process.stdout.write(text.length===1&&JSON.stringify(text[0].buttons)===JSON.stringify(["Yes","No"])?"yes":"no");' "$folder/turns.json" "$name")" = yes ] ||
      fail "case $name: the question did not carry its Yes and No buttons"
  done
  events=$(sent_events "$folder/turns.json" morning-brief)
  [ "$(grep -c '^sticker ' <<<"$events" || true)" = 0 ] &&
    [ "$(grep -c '^text ' <<<"$events" || true)" = 1 ] ||
    fail "a direct Hermes run did not deliver the morning brief alone (it sent: $(tr '\n' '|' <<<"$events"))"
  # The brief is the one the routine's program printed and the notebook's stand-in kept, delivered by Hermes' own
  # `hermes cron tick` with no gateway; Hermes adds its own header and footer around it.
  "$NODE" -e '
const fs=require("fs");const [turns,cases]=process.argv.slice(1);
const t=JSON.parse(fs.readFileSync(turns,"utf8"));
const brief=JSON.parse(fs.readFileSync(cases,"utf8")).find(c=>c.name==="morning-brief").brief;
const text=t["morning-brief"].events.filter(e=>e.kind==="text").map(e=>e.text.replace(/\\(.)/g,"$1"));
if(t["morning-brief"].kept!==brief){console.error("the routine kept: "+JSON.stringify(t["morning-brief"].kept));process.exit(1);}
if(text.length!==1||!text[0].includes(t["morning-brief"].kept)){console.error("the brief reached Telegram as: "+JSON.stringify(text));process.exit(1);}' "$folder/turns.json" "$CASES" ||
    fail "the morning brief's words were changed on the way to Telegram"
  # The same day's second brief brings no second sticker.
  [ "$(grep -c '^sticker ' <<<"$(sent_events "$folder/turns.json" morning-brief-again)" || true)" = 0 ] ||
    fail "a second brief the same day brought a second morning sticker"
  "$NODE" -e '
const assert=require("node:assert/strict");
const turns=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
for(const name of ["checked-morning-brief","checked-morning-fallback","checked-morning-refused"]){
 const run=turns[name],fallback=name==="checked-morning-fallback",refused=name==="checked-morning-refused";
 assert.equal(run.fallback,fallback,name);
 assert.ok(run.checks.some(c=>c.check==="source-facts"),name);
 assert.ok(run.checks.some(c=>c.check==="plain-words-and-delivery"),name);
 for(const check of run.checks){assert.equal(check.health,true,name);assert.equal(check.currentNews,true,name);assert.deepEqual(check.numbers,[1,2],name);}
 const sent=run.events.filter(e=>["sticker","text","refused"].includes(e.kind));
 // The sticker is sent right before the text, so it sits right above the brief; a text Telegram then refuses
 // has its sticker taken back, so no sticker stands alone, and the day stays open for the next run of the brief.
 assert.deepEqual(sent.map(e=>e.kind),refused?["sticker","refused"]:["sticker","text"],name);
 const deleted=run.events.filter(e=>e.kind==="deleted");
 if(refused)assert.ok(deleted.length===1&&deleted[0].message_id===sent[0].message_id&&String(deleted[0].chat_id)===String(sent[0].chat_id),name+": the lone sticker was not taken back");
 else assert.equal(deleted.length,0,name+": the sticker of a delivered brief was taken back");
 if(!fallback)assert.match(run.kept,/The fictional library opened a new reading room/);
 else for(const words of ["could not be written","checks","refused","repair item"])assert.ok(!run.kept.toLowerCase().includes(words),name+" says "+words);
 assert.equal(sent[0].tag,"morning",name);assert.equal(sent[0].silent,true,name);
 if(!refused)assert.ok(sent[1].text.replace(/\\(.)/g,"$1").includes(run.kept),name);
 assert.deepEqual(run.repeat,[],name);
}' "$folder/turns.json" || fail "the real brief lost its sources, changed in delivery, or was sent twice"
  # A job whose skill declares that it carries the brief: the silent morning sticker right above its first brief of
  # the day, none beside a failure, an empty or [SILENT] run, a second brief or a job whose skill declares nothing,
  # and a sticker Telegram refuses still lets the brief through.
  local problem
  problem=$("$NODE" -e '
const fs=require("fs");const [turns,cases]=process.argv.slice(1).map(f=>JSON.parse(fs.readFileSync(f,"utf8")));
const kinds=run=>run.events.map(e=>e.kind).join(",")||"nothing";
for(const c of cases.filter(c=>c.kind==="skill-brief")){
 const t=turns[c.name];
 if(!t||!Array.isArray(t.runs)||t.runs.length!==c.runs.length){console.log("case "+c.name+" kept no runs, so what reached the bot cannot be judged");process.exit(1);}
 let stickered=false;
 c.runs.forEach((words,i)=>{
  const run=t.runs[i],say=what=>{console.log("case "+c.name+", run "+(i+1)+": "+what+" (it sent: "+kinds(run)+")");process.exit(1);};
  const stickers=run.events.filter(e=>e.kind==="sticker"),texts=run.events.filter(e=>e.kind==="text");
  if(words.startsWith("exit:")||!words.trim()||words.trim()==="[SILENT]"){
   if(stickers.length)say("a failure, an empty or a [SILENT] run brought a sticker");
   return;
  }
  if(texts.length!==1||!texts[0].text.replace(/\\(.)/g,"$1").includes(words.trim()))say("the brief did not arrive once with its words");
  if(c.reject_sticker){
   if(!run.events.some(e=>e.kind==="sticker-refused"))say("the sticker Telegram refuses was never tried");
  }else if(c.declares&&!stickered){
   if(kinds(run)!=="sticker,text")say("the brief did not come right under its morning sticker");
   if(stickers[0].tag!=="morning"||stickers[0].silent!==true||String(stickers[0].chat_id)!==String(c.chat||31415))
    say("the sticker was not the silent morning sticker in the brief\x27s chat");
   stickered=true;
  }else if(stickers.length)say(c.declares?"a second brief the same day brought a second sticker":"a job whose skill does not declare the brief brought a sticker");
  if(run.events.at(-1).kind!=="text")say("something reached the chat after the brief");
 });
}' "$folder/turns.json" "$CASES") || fail "${problem:-the recipe brief cases could not be judged}"
  # The waiting question's sticker was also sent without a notification.
  for name in waiting-question; do
    [ "$("$NODE" -e '
const t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))[process.argv[2]];
const s=t.events.filter(e=>e.kind==="sticker");process.stdout.write(s.length===1&&s[0].silent===true?"yes":"no");' "$folder/turns.json" "$name")" = yes ] ||
      fail "case $name: the sticker was not sent silently, so the phone buzzes twice"
  done
  # Stickers set to Off in Settings: the plugin stays enabled and sends nowhere, so a reply's tag is taken out and
  # no sticker comes with it or with a question. The morning-brief-off case still checks that the brief's words
  # arrive once, but it cannot show the Off setting: its stand-in job is not the morning brief's script, so it
  # never earns a sticker anyway. That the morning sticker obeys Off is shown by morning-sticker.test.py
  # (test_off_and_an_unknown_tag_use_the_day_up_so_nothing_is_tried_again).
  kept "$folder" turns-off.json "what reached the bot with stickers off"
  kept "$folder" config-off.yaml "the assistant's settings with stickers off"
  want_config "$folder/config-off.yaml" plugins.entries.hermes-telegram-stickers.settings.platforms none "the assistant's settings with stickers off"
  fail_unless_enabled "$folder/config-off.yaml"
  for name in sticker-off waiting-question-off morning-brief-off; do
    want_json "$folder/turns-off.json" "$name.delivered" true "what reached the bot in case $name with stickers off"
    events=$(sent_events "$folder/turns-off.json" "$name") ||
      fail "case $name kept no events, so what reached the bot cannot be judged"
    [ "$(grep -c '^sticker ' <<<"$events" || true)" = 0 ] ||
      fail "case $name: stickers were off and a sticker came all the same (it sent: $(tr '\n' '|' <<<"$events"))"
    [ "$(grep -c '^text ' <<<"$events" || true)" = 1 ] ||
      fail "case $name: Telegram was sent $(grep -c '^text ' <<<"$events" || true) texts, not 1 (with stickers off)"
  done
  [ "$(sent_events "$folder/turns-off.json" sticker-off)" = "text Done, I saved the report and moved the tests to Friday." ] ||
    fail "with stickers off the reply ending in [[sticker:done]] did not reach Telegram as its words without the tag (it sent: $(sent_events "$folder/turns-off.json" sticker-off | tr '\n' '|'))"
  # The language plugin's own log: the one German draft was corrected, nothing failed to be.
  local corrected
  corrected=$(times_in "$folder/godspeed-reply.log" '"result": "corrected"')
  [ "$corrected" = 1 ] || fail "the language plugin's log records $corrected corrections, not 1 (the German draft)$(plugin_said "$folder")"
  ! grep -q 'correction-failed' "$folder/godspeed-reply.log" ||
    fail "the language plugin could not translate a reply and sent it with its notice$(plugin_said "$folder")"

  pass "through the installed Hermes hook and its Telegram send path (AI: $(cat "$folder/ai.txt")), an English reply ending in [[sticker:done]] reached Telegram as the Speedy done sticker and then the words without the tag, a German draft to an English message reached it in English with the sticker and no tag, a reply without a tag sent no sticker, a reply whose steps ran twice sent one sticker, a waiting step's yes/no question came with the silent copy sticker and its buttons and a second one within ten minutes with none, a checked morning brief's words arrived once unchanged right under its silent morning sticker, and so did the brief built from the records when both drafts failed their checks and a brief whose skill declares it, with no sticker beside a failure, an empty or [SILENT] run, a second brief, a job whose skill declares nothing, and the brief arriving when Telegram refused its sticker, a sticker taken back when Telegram refused its brief, and with Stickers set to Off in Settings a reply ending in [[sticker:done]] reached Telegram as its words without the tag, with no sticker, and a question came with none"
}

if [ "$CHECK_ONLY" = yes ]; then
  install_paths
  check "$EVIDENCE"
else
  act
  fixture_ai_require_matches translate-sticker-de-draft
  check "$EVIDENCE"
fi
