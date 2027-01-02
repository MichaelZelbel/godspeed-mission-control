#!/usr/bin/env bash
# PROVING SCENARIO of 2.0.14: a chat forgotten on one computer is gone on the other one too, and stays gone.
#
# What it proves (godspeed-dev, releases/godspeed-2.0.14-forget-this-chat, ticket 04): a person has two
# computers with one private copy on GitHub. On the first one (A) they said something private to their AI
# program. It was saved, synced, and quoted in the night's day log. A is then switched off, with a few more
# words said in that chat and one other chat that nobody has saved yet. On the second computer (B) they open
# the page Past chats, look at what goes, and say yes. A comes back, and every computer makes its hourly run.
#   - The words are in no file of either mission control, except in Git's own folder and the backups, which
#     is what the page says stays.
#   - No search finds them, and A's AI program has no copy of the chat.
#   - A's other chat is there, on both computers.
#   - The page on B said "coming" for A while it was off, and says "done" afterwards.
#   - Two more runs on each computer bring nothing back.
#
# The two computers are two installations on this one machine, each with its own mission control, its own home
# folder for its AI programs, and its own name, joined through one bare repository standing in for the private
# GitHub repository. The chats are written the way Claude Code writes its own log. The AI that writes the day
# log is always the stand-in (fixture-ai.mjs): this scenario is never given a key.
#
#   bash scenarios/forget-a-chat.sh candidate/2.0.14
#   bash scenarios/forget-a-chat.sh --check <folder>
#
# What it keeps for its checking part:
#   what.txt                       the words to look for, and those of the two chats nobody asked to forget
#   a-before.txt / b-before.txt    the files of each mission control that hold the words, before
#   a-program-before.txt           the files of A's AI program that hold them, before
#   page-find.json, page-preview.json, page-forget.json   what the page on B was told
#   page-while-off.json            the page's list of computers while A was off
#   a-after.txt / b-after.txt      the same files after A came back and each computer made one hourly run
#   a-program-after.txt            the same for A's AI program
#   a-search.txt / b-search.txt    what a search of the saved chats finds for the words
#   a-kept.txt / b-kept.txt        what it finds for the other two chats
#   page-after.json                the page's list of computers afterwards
#   page-search.json               what the page's own search finds for the words
#   *-later.txt                    all of this again, two runs later
#   runs.txt                       what every hourly run said
#   fixture-ai.log                 what the stand-in AI was asked
SCENARIO='forget-a-chat'
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "$0")/scenario-lib.sh"
# shellcheck source=scenarios/fixture-ai.sh disable=SC1091
. "$HERE/fixture-ai.sh"
scenario_arguments "$@"

COMPUTERS='a b'
B_PORT=47841
# Words that stand nowhere else, so a file that holds one of them holds this chat.
SECRET_WORDS='Snorkelwort Pixelbeak'      # said, saved, synced, and in the day log
LATE_WORDS='Quokkaberry'                  # said in the same chat after A's last hourly run
KEPT_WORDS='Glimmerfence'                 # another chat, saved before
KEPT_LATE_WORDS='Turniptram'              # A's other chat, which nobody had saved when A was switched off
ALL_SECRET_WORDS="$SECRET_WORDS $LATE_WORDS"
SAID='I decided that Doctor Snorkelwort looks after my finch Pixelbeak from now on.'

said() { # <file> <key>
  awk -F'\t' -v key="$2" '$1==key{print $2;exit}' "$1"
}

# ------------------------------------------------------------------------------------ the acting
# A computer: its mission control, and the home its AI programs keep their chats in.
root_of() { if [ "$1" = a ]; then printf '%s\n' "$ROOT"; else printf '%s\n' "$B_ROOT"; fi; }
home_of() { printf '%s/home-%s\n' "$WORK" "$1"; }
# Runs one of the product's programs as that computer. Git keeps this run's own settings, in which the
# address of the private copy leads to the folder on this machine.
as_computer() { # <a|b> <command...>
  local computer=$1 home
  shift
  home=$(home_of "$computer")
  env -u HERMES_HOME -u CODEX_HOME -u CLAUDE_CONFIG_DIR -u XDG_DATA_HOME -u XDG_CONFIG_HOME -u GODSPEED_WORKSPACE \
    GIT_CONFIG_GLOBAL="${GIT_CONFIG_GLOBAL:-$HOME/.gitconfig}" HOME="$home" GODSPEED_HOME="$home" \
    GODSPEED_DIR="$(root_of "$computer")" GODSPEED_MACHINE="scenario-$computer" GODSPEED_HERMES_NO_SYSTEM=1 "$@"
}
# A program of the notebook by its real path: in the builder's copy the version is a link, and a module started
# through a link does not see that it is the one that was started.
module_of() { # <root> <path inside the version>
  readlink -f "$(product_script "$1" "$2")"
}
# What the schedule of an installed computer starts every hour.
hourly_run_on() { # <a|b> <what it is, for the log>
  local computer=$1 what=$2
  printf '== %s, %s\n' "$computer" "$what" >>"$EVIDENCE/runs.txt"
  as_computer "$computer" "$NODE" "$(product_script "$(root_of "$computer")" tools/prompt-harvest.js)" --verbose >>"$EVIDENCE/runs.txt" 2>&1 ||
    fail "the hourly run on computer $computer ($what) failed: $(tail -n 1 "$EVIDENCE/runs.txt" | cut -c1-200)"
}
# An hour of a computer that is on: the sync its notebook makes every minute, the hourly run, and the sync again.
# What was forgotten elsewhere comes with the first sync, and what this computer did goes out with the last one.
hour_on() { # <a|b> <what it is>
  local root
  root=$(root_of "$1")
  sync_round "$root" "$1" "comes before the hourly run ($2)"
  hourly_run_on "$1" "$2"
  sync_round "$root" "$1" "follows the hourly run ($2)"
}
# One exchange of a Claude Code chat on computer A, written the way that program writes it. The file is as old as
# its last words, because a chat that is still being written to is left alone for an hour.
say_on_a() { # <chat> <moment> <words> <answer>
  "$NODE" -e '
const fs=require("fs"),path=require("path"),[home,chat,at,text,answer]=process.argv.slice(1);
const file=path.join(home,".claude","projects","-home-scenario-garden",chat+".jsonl"),line=value=>JSON.stringify({sessionId:chat,cwd:"/home/scenario/garden",...value})+"\n";
fs.mkdirSync(path.dirname(file),{recursive:true});
fs.appendFileSync(file,line({type:"user",timestamp:at,promptId:at,message:{role:"user",content:text}})
 +line({type:"assistant",timestamp:at.replace(/\.\d+Z$/,".900Z"),message:{role:"assistant",content:[{type:"text",text:answer}]}}));
fs.utimesSync(file,new Date(at),new Date(at));
' "$(home_of a)" "$@" || fail "the made-up chat could not be written on the first computer"
}
moment() { # <hours ago>
  "$NODE" -p 'new Date(Date.now()-Number(process.argv[1])*3600000).toISOString()' "$1"
}
# The files below a folder that hold one of the words, in their name or inside, without Git's own folder and the
# backups. These are the two places the page names as the ones where an older copy stays. The installed program is left
# out as well: it is the same on every computer, and this scenario, with its words in it, is part of it.
files_holding() { # <folder> <file for the list>
  local word patterns=()
  for word in $ALL_SECRET_WORDS; do patterns+=(-e "$word"); done
  {
    grep -rlaiF "${patterns[@]}" --exclude-dir=.git "$1" 2>/dev/null
    find "$1" -name .git -prune -o -type f -print 2>/dev/null | grep -iF "${patterns[@]}"
  } | sed "s|^$1/||" | grep -vE '^\.godspeed/(backups|integrated-runtime/versions)/' | sort -u >"$2"
}
# What an assistant's own search of the saved chats finds: the lines "Q:" and "A:" of the messages.
search_on() { # <a|b> <file> <words...>
  local computer=$1 file=$2 word
  shift 2
  for word in "$@"; do
    as_computer "$computer" python3 "$(product_script "$(root_of "$computer")" tools/mc-prompt-archive)" \
      --godspeed "$(root_of "$computer")" search "$word" 2>&1 | grep -E '^ *[QA]: '
  done >"$file"
}
# The notebook of an installed computer runs already. The builder's copy has no service, so it is started here.
STARTED=()
notebook_runs() { # <a|b> <port>
  local computer=$1 port=$2 root home settings=${GIT_CONFIG_GLOBAL:-$HOME/.gitconfig}
  root=$(root_of "$computer")
  home=$(home_of "$computer")
  if ! curl -fsS "http://127.0.0.1:$port/health" >/dev/null 2>&1 && [ -n "${GODSPEED_SCENARIO_PRODUCT:-}" ]; then
    HOME=$home GIT_CONFIG_GLOBAL=$settings GODSPEED_WORKSPACE=$root GODSPEED_PORT=$port \
      GODSPEED_MEDIA_ROOT="$(runtime_of "$root")/media" "$NODE" "$(module_of "$root" notebook/server/main.mjs)" >"$EVIDENCE/$computer-notebook.log" 2>&1 &
    STARTED+=("$!")
    eval "NOTEBOOK_$computer=$!"
  fi
  wait_for 180 "the notebook of computer $computer to answer" curl -fsS "http://127.0.0.1:$port/health" >/dev/null ||
    fail "the notebook of computer $computer does not answer"
}
# The first computer's notebook has the installer's usual service name.
switch_off_a() {
  curl -fsS "http://127.0.0.1:$NOTEBOOK_PORT/health" >/dev/null 2>&1 || fail "the first computer's notebook was not running any more before it was switched off"
  if [ -n "${NOTEBOOK_a:-}" ]; then
    kill "$NOTEBOOK_a" 2>/dev/null
    wait "$NOTEBOOK_a" 2>/dev/null
  else
    systemctl --user stop godspeed-integrated-notebook.service 2>/dev/null || sudo systemctl stop godspeed-integrated-notebook.service ||
      fail "the first computer's notebook could not be stopped, so the computer is not off"
  fi
  ! curl -fsS --max-time 5 "http://127.0.0.1:$NOTEBOOK_PORT/health" >/dev/null 2>&1 || fail "the first computer's notebook still answers after it was switched off"
}
switch_on_a() {
  [ -n "${NOTEBOOK_a:-}" ] || systemctl --user start godspeed-integrated-notebook.service 2>/dev/null ||
    sudo systemctl start godspeed-integrated-notebook.service || fail "the first computer's notebook could not be started again"
  notebook_runs a "$NOTEBOOK_PORT"
}
# What the page Past chats of computer B asks its notebook: the same addresses, sent from the page's own address.
page_asks() { # <file> <address below /api/past-chats> [what it sends]
  local file=$1 address=$2 code arguments=()
  [ $# -lt 3 ] || arguments=(-X POST -H 'Content-Type: application/json' -H "Origin: http://127.0.0.1:$B_PORT" --data "$3")
  code=$(curl -sS -o "$file" -w '%{http_code}' --max-time 620 "${arguments[@]}" "http://127.0.0.1:$B_PORT/api/past-chats$address") ||
    fail "the page Past chats got no answer for $address"
  [ "$code" = 200 ] || fail "the page Past chats was refused for $address (HTTP $code): $(tr -d '\n' <"$file" | cut -c1-200)"
}
# A running notebook takes what a sync changed into its search a moment later, so the look waits for that, at most
# two minutes. What is still there then is what the lists name.
no_file_holds_it() {
  local computer list=$EVIDENCE/.holding.txt
  for computer in $COMPUTERS; do
    files_holding "$(root_of "$computer")" "$list"
    [ ! -s "$list" ] || return 1
  done
}
look_everywhere() { # <after|later>
  local when=$1 computer suffix=''
  [ "$when" = after ] || suffix=-later
  wait_for 120 "no file of either mission control to hold the words" no_file_holds_it || true
  for computer in $COMPUTERS; do
    files_holding "$(root_of "$computer")" "$EVIDENCE/$computer-$when.txt"
    # shellcheck disable=SC2086  # every word is searched on its own
    search_on "$computer" "$EVIDENCE/$computer-search$suffix.txt" $ALL_SECRET_WORDS
    # shellcheck disable=SC2086
    search_on "$computer" "$EVIDENCE/$computer-kept$suffix.txt" $KEPT_WORDS $KEPT_LATE_WORDS
  done
  files_holding "$(home_of a)" "$EVIDENCE/a-program-$when.txt"
}
stop_what_was_started() {
  local one
  for one in "${STARTED[@]}"; do kill "$one" 2>/dev/null; done
  fixture_ai_stop
}

act() {
  export GODSPEED_SCENARIO_AI_FIXTURE=1
  fixture_ai_clear_inputs
  fresh_evidence
  install_paths
  WORK=${GODSPEED_SCENARIO_WORK:-${RUNNER_TEMP:-/tmp}}/$SCENARIO-computers
  B_ROOT=$WORK/computer-b
  rm -rf "$WORK"
  local computer chat preview day
  {
    printf 'secret\t%s\n' "$ALL_SECRET_WORDS"
    printf 'kept\t%s\n' "$KEPT_WORDS"
    printf 'kept-late\t%s\n' "$KEPT_LATE_WORDS"
  } >"$EVIDENCE/what.txt"
  : >"$EVIDENCE/runs.txt"

  say "== the first computer, and two chats of yesterday"
  install_the_stage_line_into "$ROOT" "$NOTEBOOK_PORT" "$EVIDENCE/a-install.log"
  RUNTIME=$(runtime_of "$ROOT")
  need_node
  read_version "$ROOT"
  for computer in $COMPUTERS; do
    mkdir -p "$(home_of "$computer")/.godspeed" || fail "the home of computer $computer could not be made"
    # As the installer writes it: chats from before this moment are not brought in.
    printf 'GODSPEED_PROMPT_SINCE=%sT00:00:00Z\n' "$(day_in -5)" >"$(home_of "$computer")/.godspeed/device.env"
  done
  day=$(day_in -1)
  say_on_a finch-chat "${day}T11:58:00.101Z" "$SAID" 'Doctor Snorkelwort it is. Shall I write to her about Pixelbeak?'
  say_on_a fence-chat "${day}T12:04:00.102Z" 'I decided to paint the Glimmerfence green.' 'A fine colour.'

  say "== the private copy, the hourly run that saves the chats, and the night that writes the day log"
  trap stop_what_was_started EXIT
  stand_in_github "$WORK/github"
  sync_on "$ROOT" configure "$STAND_IN_ADDRESS" >"$EVIDENCE/configure.json" ||
    fail "Settings' own way of connecting a repository was refused on the first computer"
  hour_on a 'the two chats are saved'
  fixture_ai_start
  trap stop_what_was_started EXIT
  notebook_runs a "$NOTEBOOK_PORT"
  printf '{"url":%s,"key":%s,"model":%s}' "$(quoted_json "$AI_URL")" "$(quoted_json "$GODSPEED_SCENARIO_AI_KEY")" "$(quoted_json "$AI_MODEL")" |
    curl -fsS --max-time 300 -X POST -H 'Content-Type: application/json' --data-binary @- "http://127.0.0.1:$NOTEBOOK_PORT/api/provider" >/dev/null ||
    fail "Settings on the first computer refused the stand-in AI"
  GODSPEED_WORKSPACE="$ROOT" "$NODE" "$(module_of "$ROOT" notebook/scripts/day-log.mjs)" >&2 || fail "the night's day log failed on the first computer"
  grep -qx 'completion day-log' "$FIXTURE_AI_LOG" || fail "the night's day log never asked the AI about yesterday"
  sync_round "$ROOT" a "carries the day log to the private copy"

  say "== the second computer, set up from the copy on GitHub the way Settings makes one"
  git clone -q "$STAND_IN_ADDRESS" "$B_ROOT" || fail "the second computer could not be set up from the copy on GitHub"
  # A service of its own. Under the usual name it would take the place of the first computer's, on this one machine.
  GODSPEED_SERVICE=godspeed-second-computer.service install_the_stage_line_into "$B_ROOT" "$B_PORT" "$EVIDENCE/b-install.log"
  read_version "$B_ROOT"
  notebook_on "$B_ROOT" sync folder >&2 || fail "godspeed sync folder was refused on the second computer, so it never joined"
  hour_on b 'the second computer is there'
  hour_on a 'the first computer knows of it'
  notebook_runs b "$B_PORT"
  files_holding "$ROOT" "$EVIDENCE/a-before.txt"
  files_holding "$B_ROOT" "$EVIDENCE/b-before.txt"
  files_holding "$(home_of a)" "$EVIDENCE/a-program-before.txt"

  say "== the first computer is switched off, with words nobody has saved yet"
  say_on_a finch-chat "$(moment 3)" 'And may Pixelbeak eat Quokkaberry seeds?' 'A few, yes.'
  say_on_a tram-chat "$(moment 2)" 'When does the Turniptram leave on Sunday?' 'At ten.'
  switch_off_a

  say "== on the second computer: the page Past chats, a look, and the yes"
  page_asks "$EVIDENCE/page-find.json" '?q=Snorkelwort'
  chat=$("$NODE" -p 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).data;d.length===1?d[0].chat:""' "$EVIDENCE/page-find.json")
  [ -n "$chat" ] || fail "the page on the second computer does not find the one chat with these words: $(cut -c1-200 "$EVIDENCE/page-find.json")"
  page_asks "$EVIDENCE/page-preview.json" /preview "{\"chat\":$(quoted_json "$chat")}"
  preview=$(json_value "$EVIDENCE/page-preview.json" id) || fail "the look at the chat has no name, so there is nothing to say yes to"
  page_asks "$EVIDENCE/page-forget.json" /forget "{\"preview\":$(quoted_json "$preview"),\"also\":[],\"yes\":\"Forget this chat\"}"
  hour_on b 'the chat was forgotten here'
  page_asks "$EVIDENCE/page-while-off.json" /status

  say "== the first computer comes back: one hourly run on each"
  switch_on_a
  hour_on a 'it was off when the chat was forgotten'
  hour_on b 'the first computer is back'
  look_everywhere after
  page_asks "$EVIDENCE/page-after.json" /status
  page_asks "$EVIDENCE/page-search.json" '?q=Snorkelwort'

  say "== two more runs on each bring nothing back"
  for _ in 1 2; do
    hour_on a 'another hour'
    hour_on b 'another hour'
  done
  look_everywhere later
}

# ----------------------------------------------------------------------------------- the judging
# What the page says about computer A, or why it cannot be said.
# shellcheck disable=SC2016  # a JavaScript program, which this shell must not expand
COMPUTER_STATE='
const fs=require("fs");
let asked;try{asked=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).data;}catch{process.exit(3);}
if(!Array.isArray(asked)||asked.length!==1)process.exit(3);
const one=(asked[0].computers||[]).find(c=>c.computer==="scenario-"+process.argv[2]);
process.stdout.write(one?one.state+(one.why?" ("+one.why+")":""):"not named");
'
want_state() { # <file> <a|b> <state> <when>
  local state
  state=$("$NODE" -e "$COMPUTER_STATE" "$1" "$2") || fail "$(basename "$1") is not the page's list of one forgotten chat"
  [ "$state" = "$3" ] || fail "the page on the second computer says \"$state\" about computer $2 $4, and it should say \"$3\""
}
want_nothing() { # <file> <what it is a list of>
  [ -f "$1" ] || fail "the scenario did not keep $(basename "$1"), so whether anything is left cannot be said"
  [ ! -s "$1" ] || fail "$2: $(head -n 3 "$1" | cut -c1-160 | tr '\n' ' ')"
}
want_word() { # <file> <word> <what is missing when it is not there>
  grep -qiF "$2" "$1" || fail "$3"
}

check() { # <evidence folder>
  local folder=$1 computer secret kept kept_late went suffix when
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of a forgotten chat"
  need_node
  kept_all "$folder" 'what the two computers held before and after, and what the page said' \
    what.txt a-before.txt b-before.txt a-program-before.txt page-preview.json page-forget.json page-while-off.json page-after.json page-search.json
  secret=$(said "$folder/what.txt" secret)
  kept=$(said "$folder/what.txt" kept)
  kept_late=$(said "$folder/what.txt" kept-late)
  [ -n "$secret" ] && [ -n "$kept" ] && [ -n "$kept_late" ] || fail "what.txt names no words, so there is nothing to look for"

  # IT WAS THERE. Otherwise an empty list afterwards proves nothing.
  for computer in $COMPUTERS; do
    grep -q '^prompts/archive/.*\.jsonl$' "$folder/$computer-before.txt" ||
      fail "computer $computer never had the chat among its saved ones, so its being gone proves nothing"
    grep -q '^notebook/.*[Dd]ay log' "$folder/$computer-before.txt" ||
      fail "computer $computer never had a day log that quotes the chat, so its being gone proves nothing"
  done
  grep -q '\.jsonl$' "$folder/a-program-before.txt" || fail "the AI program on computer a never had the chat, so its being gone proves nothing"

  # THE PAGE. It showed what goes before the yes, and it did not call computer A done while that was off.
  "$NODE" -e '
const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
if(!p.id||!p.always?.some(a=>/day log/.test(a.kind))||!p.stays?.length)process.exit(1);
' "$folder/page-preview.json" || fail "the look at the chat did not name the day log, or did not say what stays"
  went=$("$NODE" -e '
const f=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
if(f.done!==true||!(f.went?.messages>0))process.exit(1);process.stdout.write(String(f.went.messages));
' "$folder/page-forget.json") || fail "the page was not told that the chat is forgotten: $(tr -d '\n' <"$folder/page-forget.json" | cut -c1-200)"
  want_state "$folder/page-while-off.json" a coming 'while that is switched off'
  want_state "$folder/page-after.json" a 'done' 'after its hourly run'
  want_state "$folder/page-after.json" b 'done' 'after its hourly run'
  "$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).data;process.exit(Array.isArray(d)&&!d.length?0:1)' "$folder/page-search.json" ||
    fail "the page still finds a chat with the forgotten words"

  # GONE, AND IT STAYS GONE. After one run on each computer, and after two more.
  for when in after later; do
    suffix=''
    [ "$when" = after ] || suffix=-later
    for computer in $COMPUTERS; do
      want_nothing "$folder/$computer-$when.txt" "the forgotten words are still in files of computer $computer ($when)"
      want_nothing "$folder/$computer-search$suffix.txt" "a search on computer $computer still finds the forgotten chat ($when)"
      # AND NOTHING ELSE WENT.
      [ -f "$folder/$computer-kept$suffix.txt" ] || fail "the scenario did not keep $computer-kept$suffix.txt, so whether the other chats are there cannot be said"
      want_word "$folder/$computer-kept$suffix.txt" "$kept" "another chat ($kept) is not found on computer $computer any more ($when)"
      want_word "$folder/$computer-kept$suffix.txt" "$kept_late" "the chat that computer a had not saved yet ($kept_late) is not found on computer $computer ($when)"
    done
    want_nothing "$folder/a-program-$when.txt" "the AI program on computer a still has the forgotten chat ($when)"
  done

  pass "a chat ($went of its messages saved) that a day log quoted, forgotten on one computer while the other was off, is in no file, no search and no AI program of either after one hourly run on each, and not two runs later either; the other chats are there, and the page said \"coming\" and then \"done\""
}

if [ "$CHECK_ONLY" = yes ]; then
  install_paths
  check "$EVIDENCE"
else
  act
  check "$EVIDENCE"
fi
