#!/usr/bin/env bash
# PROVING SCENARIO: a freshly installed Docker server turns one fictional first goal into useful
# private work, a saved morning brief, and a matching reply on its installed Telegram gateway. Each
# direct routine run retains its lifecycle admission record and Hermes run log in the evidence folder.
#
# THE FIRST BRIEF, WRITTEN AT SETUP (2.0.0-beta.44, ticket 40, #1532): the setup names the brief's hour,
# as the notebook's first setup form does, and so writes the first brief at once. Its hour is three
# hours before the setup, so a brief that took itself for Hermes's catch-up would open with "This brief
# is late ... because the computer was off or asleep", as every new user's first brief after 07:30 did
# until then. It must not: a person asked for it. Its day file is taken away once it is kept, as the
# next morning would find it, so the day's brief the scheduler writes later is written fresh.
SCENARIO=first-day
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/scenario-lib.sh"
# shellcheck source=scenarios/server-lib.sh
. "$HERE/server-lib.sh"
# shellcheck source=scenarios/fixture-ai.sh disable=SC1091
. "$HERE/fixture-ai.sh"
# shellcheck source=scenarios/server-fixture-ai.sh disable=SC1091
. "$HERE/server-fixture-ai.sh"
if [ "${GITHUB_EVENT_NAME:-}" = pull_request ]; then export GODSPEED_SCENARIO_AI_FIXTURE=1; fi
scenario_arguments "$@"

GOAL='Prepare a practical household emergency-kit checklist by Sunday.'
RESEARCH='Nightly goal research'
CHOOSE="Daily round: choose today's work"
WORK='Daily round: do the work'
WORK_ID='W-000-first-day-emergency-kit'
WORK_KEY='first-day-emergency-kit'
RESULT_FILE='work/emergency-kit-checklist.md'
CURRENT_STEP='fresh Docker server installation'

fail() {
  if [ "${CHECK_ONLY:-no}" = no ] && [ -n "${EVIDENCE:-}" ]; then
    printf 'FAIL %s: %s: %s\n' "$SCENARIO" "$CURRENT_STEP" "$*" | tee -a "$EVIDENCE/steps.tsv" >&2
    # A refused item's own log and verdict live in the workspace; keep them so the cause is read, not guessed (#1104).
    if type server_copy_evidence_if_there >/dev/null 2>&1; then
      server_copy_evidence_if_there /opt/data/full-candidate/workspace/work "$EVIDENCE" 2>/dev/null || true
      server_copy_evidence_if_there /opt/data/full-candidate/workspace/routines/work "$EVIDENCE" 2>/dev/null || true
    fi
  fi
  verdict "FAIL $SCENARIO: $*"
  exit 1
}

rows_with() { # <file> <needle>
  "$NODE" -e 'const fs=require("fs"),d=JSON.parse(fs.readFileSync(process.argv[1],"utf8")),rows=Array.isArray(d)?d:d.data||[];process.stdout.write(String(rows.filter(r=>JSON.stringify(r).includes(process.argv[2])).length))' "$1" "$2"
}
file_first_day_work() {
  in_server_as_hermes env GODSPEED_ROOT=/opt/data/full-candidate/workspace /usr/local/bin/node /opt/godspeed/kit/tools/work.js file \
    --id "$WORK_ID" --key "$WORK_KEY" --what "Write a practical household emergency-kit checklist at $RESULT_FILE" \
    --done-when "A practical household emergency-kit checklist is written at $RESULT_FILE and ready for a reader" \
    --check "test -s $RESULT_FILE" --source first-day-scenario >"$EVIDENCE/first-day-work-filed.txt" 2>&1 ||
    fail "the scenario could not file its emergency-kit work: $(tr -d '\n' <"$EVIDENCE/first-day-work-filed.txt" | cut -c1-200)"
  grep -Fqx "$WORK_ID: planned" "$EVIDENCE/first-day-work-filed.txt" ||
    fail 'the scenario-filed emergency-kit work was not planned'
}
# The work routine's recorded run (issue #492). Since 9 October 2026 a run in which some item did not
# pass its check ends as "error" and says so, and the round also works items the choice filed itself.
# So an error is this day's failure only when it is anything but failed checks of such items: the
# scenario's own item failing, an item that could not be finished, or a failure that names no item.
# Whether the round did verified work for the goal is the card check's question, not this one.
# Only the run of the routine the kept record names, recorded after the scenario's trigger, is this
# day's run, the same rule own_run_ok holds research and choice to (issue #546).
work_run_fault() { # <jobs JSON>: prints why the work routine's run does not count, if it does not
  "$NODE" - "$1" "$WORK" "Write a practical household emergency-kit checklist at $RESULT_FILE" <<'NODE'
const fs=require('fs'),[file,name,ownWhat]=process.argv.slice(2),d=JSON.parse(fs.readFileSync(file,'utf8'));
const fault=reason=>{console.log(reason);process.exit(0)};
const hasBaseline=d&&!Array.isArray(d)&&Object.hasOwn(d,'before_last_run_at'),baseline=hasBaseline?d.before_last_run_at:undefined;
if(!d?.id||!hasBaseline||!(baseline===null||typeof baseline==='string'))fault(`the record of the installed routine "${name}" does not say which run the scenario triggered`);
const job=(d.data||[]).find(j=>j?.id===d.id&&(j.title===name||j.name===name));
if(!job?.last_run_at)fault(`the installed routine "${name}" has no recorded run`);
if(baseline!==null&&(job.last_run_at===baseline||Date.parse(job.last_run_at)<=Date.parse(baseline)))fault(`the installed routine "${name}" has no run recorded after the scenario triggered it`);
if(job.last_status==='ok')process.exit(0);
const error=String(job.last_error||'').trim(),sentence=/Today's work did not pass its check, so it is not done yet: "(.+?)"\.(?:\s+|$)/y,siblings=[];
for(let m;sentence.lastIndex<error.length&&(m=sentence.exec(error));)siblings.push(m[1].replace(/\.\.\.$/,''));
const tellsAll=error&&sentence.lastIndex>=error.length;
if(job.last_status!=='error'||!tellsAll||!siblings.length)fault(`the installed routine "${name}" ended with ${job.last_status}: ${error||'no error recorded'}`);
if(siblings.some(what=>ownWhat.startsWith(what)))fault(`the scenario's own emergency-kit work did not pass its check: ${error}`);
NODE
}
# A routine's kept record (server_run_job, server_scheduled_brief) names the routine and its last run
# before the scenario triggered it. Only that routine's own run, recorded after the trigger, counts,
# and only when it ended ok: an earlier success, or a sibling's, is not this day's run (issue #508).
own_run_ok() { # <job record JSON>
  "$NODE" -e 'const fs=require("fs"),d=JSON.parse(fs.readFileSync(process.argv[1],"utf8")),rows=Array.isArray(d)?d:d.data||[],hasBaseline=Object.hasOwn(d,"before_last_run_at"),baseline=d.before_last_run_at,job=rows.find(j=>j?.id===d.id),after=(run,before)=>before===null||(run!==before&&!(Date.parse(run)<=Date.parse(before)));process.exit(d.id&&hasBaseline&&(baseline===null||typeof baseline==="string")&&job?.last_run_at&&after(job.last_run_at,baseline)&&job?.last_status==="ok"?0:1)' "$1"
}
step_passed() { # <name>
  printf 'PASS %s: %s\n' "$SCENARIO" "$1" | tee -a "$EVIDENCE/steps.tsv" >&2
}
first_day_phase() { # <step name>
  CURRENT_STEP=$1
  phase "$1"
}
# The first brief's run is over once the notebook recorded how the routine run it admitted for the brief
# ended (core/native-scheduler.mjs, startRun): its exit status, its signal, or the error it said.
# shellcheck disable=SC2317,SC2329  # asked by wait_for
first_day_setup_brief_ended() { # <brief routine id> <diagnostics path in the server>
  in_server cat "$2" >"$EVIDENCE/.setup-brief-diagnostics.json" 2>/dev/null || return 1
  "$NODE" -e 'const runs=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).runs||[],run=runs.filter(r=>r?.requested_job===process.argv[2]&&r.admitted!==false).at(-1);process.exit(run&&(run.exit_status!=null||run.signal!=null||String(run.stderr||"").trim())?0:1)' \
    "$EVIDENCE/.setup-brief-diagnostics.json" "$1"
}
first_day_setup_brief() {
  local id paths diagnostics day
  id=$(json_value "$EVIDENCE/setup.json" brief.routine) && [ -n "$id" ] && [ "$id" != null ] ||
    fail "the setup made no morning brief, though it was given the brief's hour: $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-200)"
  [ "$(json_value "$EVIDENCE/setup.json" brief.sent)" = true ] ||
    fail "the setup did not start the first brief: $(json_value "$EVIDENCE/setup.json" brief.said 2>/dev/null | cut -c1-300)"
  paths=$(server_routine_evidence_paths) || fail 'the installed server did not name its routine evidence paths'
  diagnostics=$(server_routine_evidence_path "$paths" diagnostics) || fail 'the installed server named no routine diagnostics path'
  wait_for 1800 'the first brief, which the setup started, to be written and sent' first_day_setup_brief_ended "$id" "$diagnostics" ||
    fail 'the first brief the setup started did not end within 1800 s'
  server_keep_routine_diagnostics setup-brief
  server_get /api/brief/sent "$EVIDENCE/setup-brief.json" || fail 'the notebook would not show the first brief it kept (/api/brief/sent)'
  server_telegram_mark setup-brief cron
  day=$(json_value "$EVIDENCE/setup-brief.json" day) && [ -n "$day" ] || fail 'the first brief as kept names no day'
  in_server rm -f "/opt/data/full-candidate/workspace/assistant-state/briefs/$day.json" ||
    fail "the first brief's day file could not be taken away"
  rm -f "$EVIDENCE/.setup-brief-diagnostics.json"
}
act() {
  local reason
  fresh_evidence
  fixture_ai_clear_inputs
  install_paths
  need_node
  first_day_phase 'fresh Docker server installed the frozen stage'
  server_install
  server_fixture_prepare
  step_passed 'fresh Docker server installed the frozen stage'
  server_connects_the_model
  step_passed 'dedicated test AI connected through Settings'
  first_day_phase 'fictional bot connects through the installed Docker Telegram setup'
  if fixture_ai_requested; then server_fixture_telegram_setup; else server_telegram_setup; fi
  step_passed 'fictional bot reached the installed Telegram gateway'
  first_day_phase 'fictional emergency-kit goal is filed through the installed notebook'
  server_sparse_state
  server_remember_gateway
  # The brief's hour three hours before now (UTC, the zone the setup names), and what the check needs:
  # the late line's words as the stage has them, the hour and the moment of the setup.
  local brief_at set_up_ms
  brief_at=$("$NODE" -e 'process.stdout.write(new Date(Date.now()-3*36e5).toISOString().slice(11,16))') || fail "the brief's hour could not be worked out"
  cp "$HERE/../notebook/core/brief-words.json" "$EVIDENCE/words.json" || fail 'the stage has no notebook/core/brief-words.json to keep'
  set_up_ms=$("$NODE" -p 'Date.now()')
  printf '{"brief_at":"%s","set_up_ms":%s,"zone":"Etc/UTC","language":"en"}\n' "$brief_at" "$set_up_ms" >"$EVIDENCE/setup-brief-plan.json"
  printf '{"goal":%s,"timezone":"Etc/UTC","delivery":"telegram","brief_at":"%s","language":"en"}\n' "$(quoted_json "$GOAL")" "$brief_at" >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/setup.json")" = 200 ] ||
    fail "the installed notebook would not file the emergency-kit goal: $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-200)"
  server_pause_all_jobs
  server_settle_gateway
  # The Hermes runtime's /api/setup answers with the routines it made, not the goal it filed, so the
  # notebook's goals are read back for the proof that it kept the goal.
  server_table goals "$EVIDENCE/goals-after-setup.json"
  step_passed 'fictional emergency-kit goal filed through the notebook'
  first_day_phase 'the first brief, which the setup writes at once'
  first_day_setup_brief
  step_passed 'the first brief, written at setup, was kept'
  first_day_phase 'installed research routine'
  server_run_job research "$RESEARCH" 1800
  server_telegram_mark research cron
  first_day_phase 'installed choice routine'
  server_run_job choice "$CHOOSE" 1800
  server_telegram_mark choice cron
  first_day_phase 'scenario files the emergency-kit work for the installed daily round'
  file_first_day_work
  first_day_phase 'installed work routine'
  server_run_job work "$WORK" 1800 'ok|error'
  reason=$(work_run_fault "$EVIDENCE/job-work.json") && [ -z "$reason" ] || fail "${reason:-the record of the work routine could not be read}"
  server_telegram_mark work cron
  step_passed 'installed research, choice, and work routines completed'
  first_day_phase 'installed morning brief and its Telegram delivery'
  server_scheduled_brief "$EVIDENCE/brief.txt" 1800
  server_telegram_mark scheduled-brief cron
  server_table job_receipts "$EVIDENCE/job-receipts-after-brief.json"
  server_table notes "$EVIDENCE/notes-before-reply.json"
  server_telegram_say todays-brief "today's brief"
  server_telegram_snapshot
  server_table work_items "$EVIDENCE/work-items.json"
  server_table notes "$EVIDENCE/notes-after-reply.json"
  server_copy_evidence /opt/data/full-candidate/workspace/work "$EVIDENCE"
  copy_kept_results
  server_copy_evidence_if_there /opt/data/full-candidate/workspace/goals "$EVIDENCE"
  server_copy_evidence_if_there /opt/data/full-candidate/workspace/ideas "$EVIDENCE"
  server_copy_evidence_if_there /opt/data/full-candidate/workspace/drafts "$EVIDENCE"
  server_fixture_matches research research-answer choice choice-answer work work-answer work-review-answer \
    first-day-setup-brief first-day-setup-source-facts first-day-setup-plain-words-and-delivery \
    first-day-brief first-day-source-facts first-day-plain-words-and-delivery
  server_manifest
  step_passed 'morning brief was saved, delivered, and read back through Telegram'
  rm -f "$EVIDENCE"/.[a-z]*
}

# Each result a verified work card's check names, wherever in the workspace the product kept it, beside the
# folders act() copies (20 December 2026: the checklist was kept at the top of the workspace and never reached
# the evidence). The same paths as the judge in check(): relative, no ".." or hidden step, not a card.
copy_kept_results() {
  local container rel; container=$(server_container)
  [ -n "$container" ] && [ -d "$EVIDENCE/work" ] || return 0
  while IFS= read -r rel; do
    [ -n "$rel" ] && [ ! -e "$EVIDENCE/$rel" ] || continue
    sudo docker exec "$container" test -f "/opt/data/full-candidate/workspace/$rel" || continue
    mkdir -p "$EVIDENCE/$(dirname "$rel")"
    sudo docker cp "$container:/opt/data/full-candidate/workspace/$rel" "$EVIDENCE/$rel" && sudo chmod a+r "$EVIDENCE/$rel" ||
      fail "the installed server did not retain $rel as evidence"
  done < <("$NODE" -e '
const fs=require("fs"),path=require("path"),folder=process.argv[1];
const pattern=/(?<![A-Za-z0-9._\/\\:~-])([A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*\.md)(?![A-Za-z0-9._\/-])/g;
for(const name of fs.readdirSync(path.join(folder,"work")).filter(n=>/^W-[A-Za-z0-9._-]+\.md$/.test(n))){
 const text=fs.readFileSync(path.join(folder,"work",name),"utf8"),field=key=>(text.match(new RegExp("^"+key+":\\s*(.+)$","mi"))||[])[1]||"";
 if(field("STATUS").trim()!=="verified")continue;
 const found=[...(field("CHECK")+" "+field("DONE WHEN")).matchAll(pattern)].map(m=>m[1]).find(p=>!/^W-[A-Za-z0-9._-]+\.md$/.test(path.basename(p)));
 if(found)console.log(found);
}' "$EVIDENCE")
}

check() { # <evidence folder>
  local folder=$1 reason table
  local -a sparse_files=()
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no first-day evidence"
  need_node
  kept_all "$folder" 'the installed first day' setup.json job-research.json job-choice.json job-work.json first-day-work-filed.txt job-scheduled-brief.json brief.txt brief-cron-runs.txt scheduled-telegram-requests.json run.json runner.json telegram-requests.json work-items.json notes-before-reply.json notes-after-reply.json briefing-source-tables.txt manifest.json
  mapfile -t SERVER_SPARSE_TABLES <"$folder/briefing-source-tables.txt"
  [ "${#SERVER_SPARSE_TABLES[@]}" -gt 0 ] || fail 'the installed server named no morning-brief source records'
  for table in "${SERVER_SPARSE_TABLES[@]}"; do sparse_files+=("sparse-${table//_/-}.json"); done
  kept_all "$folder" 'the installed first day' "${sparse_files[@]}"
  kept_all "$folder" 'the first brief, written at setup' setup-brief.json setup-brief-plan.json words.json
  # The first brief, which the setup started three hours after the brief's hour, says nothing about the
  # computer being off: not as its first line, not anywhere, not as Telegram got it (ticket 40, #1532).
  if ! reason=$("$NODE" - "$folder" 2>&1 <<'NODE'
const fs=require('fs'),path=require('path'),folder=process.argv[2],read=file=>fs.readFileSync(path.join(folder,file),'utf8');
const fail=message=>{console.error(message);process.exit(1)};
// The words the owner reads: Telegram shows Markdown marks as formatting, not as characters.
const strip=value=>String(value||'').replace(/\r\n?/g,'\n').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/[*_~`#]/g,'').replace(/^[ \t]*>[ \t]?/gm,'').split('\n').map(line=>line.trim()).join('\n').trim();
const plan=JSON.parse(read('setup-brief-plan.json')),words=JSON.parse(read('words.json'));
const entry=words.late,late=typeof entry==='string'?entry:(entry&&(entry[plan.language]||entry.en))||'';
if(!late.includes('{due}')||!late.includes('{written}'))fail(`words.json holds no late line with its {due} and {written} in "${plan.language}"`);
const prefix=strip(late.split('{')[0]);
// The case this is for: the setup came more than 30 minutes after the brief's hour, in the zone it named.
const [hour,minute]=String(plan.brief_at).split(':').map(Number),at=new Date(Number(plan.set_up_ms));
const after=(at.getUTCHours()*60+at.getUTCMinutes()-(hour*60+minute)+1440)%1440;
if(plan.zone!=='Etc/UTC'||!Number.isFinite(after)||after<=30)fail(`the setup came ${after} minutes after the brief's hour ${plan.brief_at} (${plan.zone}), too soon for a late line to be wrong`);
const text=strip(JSON.parse(read('setup-brief.json')).text);
if(!text)fail('the first brief, which the setup started, was never written');
const first=text.split('\n').find(Boolean)||'';
if(text.includes(prefix))fail(`the first brief, which the setup started, says the computer was off: "${first.slice(0,160)}"`);
const run=JSON.parse(read('run.json')),sent=(run.outbox||[]).filter(m=>m.label==='setup-brief'&&m.accepted!==false).map(m=>strip(m.text));
if(sent.some(message=>message.includes(prefix)))fail('the first brief, as Telegram got it, says the computer was off');
NODE
  ); then
    fail "$reason"
  fi
  { [ -f "$folder/goals-after-setup.json" ] &&
    "$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")),rows=Array.isArray(d)?d:d.data||[];process.exit(rows.some(g=>String(g?.title||"").trim()===process.argv[2])?0:1)' "$folder/goals-after-setup.json" "$GOAL"; } ||
    grep -Fqx "$GOAL" <(json_value "$folder/setup.json" results.goal.title 2>/dev/null || true) ||
    grep -Fq "$GOAL" "$folder/setup.json" || fail 'the notebook did not retain the fictional emergency-kit goal'
  grep -Fqx "$WORK_ID: planned" "$folder/first-day-work-filed.txt" ||
    fail 'the scenario did not retain its emergency-kit work filing'
  for label in research choice; do
    own_run_ok "$folder/job-$label.json" ||
      fail "the installed $label routine has no successful recorded run"
  done
  reason=$(work_run_fault "$folder/job-work.json") && [ -z "$reason" ] || fail "${reason:-the record of the work routine could not be read}"
  own_run_ok "$folder/job-scheduled-brief.json" ||
    fail 'the installed scheduled morning brief has no successful recorded run'
  grep -Eqi 'source[[:space:]]*[:=][[:space:]]*"?builtin' "$folder/brief-cron-runs.txt" ||
    fail 'the morning brief was not triggered by the installed scheduler'
  "$NODE" "$HERE/../notebook/scripts/briefing-unread-state.mjs" "$folder" "${sparse_files[@]}" ||
    fail 'the brief was not run with the required sparse installed state'
  if ! reason=$("$NODE" - "$folder" "$GOAL" "$WORK_ID" "$WORK_KEY" "$RESULT_FILE" 2>&1 <<'NODE'
const fs=require('fs'),path=require('path');
const [folder,goal,workId,workKey,resultFile]=process.argv.slice(2),read=file=>fs.readFileSync(path.join(folder,file),'utf8');
const rows=file=>{const d=JSON.parse(read(file));return Array.isArray(d)?d:d.data||[]};
const fail=message=>{console.error(message);process.exit(1)};
const normalized=value=>String(value||'').replace(/\r\n?/g,'\n').trim();
if(!normalized(read('brief.txt')))fail('the installed morning brief saved no readable text');
// The finished work is the scenario's own card when the daily round took it, held to its checklist,
// or else work the product chose for this goal itself (since 9 November 2026: the choice files its
// own items and the round takes those first): a card under its own ID, verified by its recorded
// check, with a title, a result and the file its check names, kept here and not a placeholder.
const cards=fs.existsSync(path.join(folder,'work'))?fs.readdirSync(path.join(folder,'work')).filter(name=>/^W-[A-Za-z0-9._-]+\.md$/.test(name)):[];
const card=name=>{const text=fs.readFileSync(path.join(folder,'work',name),'utf8');const field=key=>(text.match(new RegExp(`^${key}:\\s*(.+)$`,'mi'))||[])[1]?.trim()||'';return {name,text,field};};
const verified=c=>c.field('ID')===c.name.replace(/\.md$/,'')&&c.field('STATUS')==='verified'&&/VERIFIED check passed/i.test(c.text);
const slug=value=>value.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
// A title as the brief says it (owner, PR #449: by its title, without file paths): the title, or the
// title without the place its file goes ("... at work/emergency-kit-checklist.md"), when at least
// four words of it are left that the goal does not already say.
const titles=title=>{const plain=title.replace(/\s+(?:at|in|into|to|under|as|from)\s+(?=\S*[\\/])\S*?(?=[,;:.!?)]*(?:\s|$))/gi,'').replace(/\s+/g,' ').trim().replace(/[\s,;:.]+$/,'');return plain!==title&&plain.split(' ').length>=4&&!goal.toLowerCase().includes(plain.toLowerCase())?[title,plain]:[title];};
const own=cards.includes(`${workId}.md`)?card(`${workId}.md`):null;
let named;
if(own&&verified(own)){
 const field=own.field,text=own.text;
 if(field('KEY')!==workKey||field('SOURCE')!=='first-day-scenario')fail('the selected emergency-kit work card does not retain the scenario filing');
 const title=field('WHAT'),result=field('RESULT');
 if(!title||!result)fail('the verified work card lacks its title or result');
 named=[[...titles(title),result]];
 const declared=(text.match(/^DONE WHEN:\s*A practical household emergency-kit checklist is written at (work\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.md) and ready for a reader\s*$/mi)||[])[1];
 if(!declared||declared!==resultFile)fail('the selected emergency-kit work card does not name its result file');
 const artifact=path.join(folder,declared),notPractical=why=>fail(`the result artifact ${declared} is not a practical emergency-kit checklist: ${why}`);
 if(!fs.existsSync(artifact)||!fs.statSync(artifact).isFile())notPractical('it was not kept');
 const practical=fs.readFileSync(artifact,'utf8');
 // A list item opens its line with a bullet, a checkbox or a number, as the product writes them in
 // its own words: "- [ ] water", "* food", "[ ] torches", "1. WATER".
 if(!/^[ \t]*(?:[-*\u2022](?:[ \t]*\[[ xX]\]|[ \t])|\[[ xX]\]|\d+[.)][ \t])[ \t]*\S/m.test(practical))notPractical('it has no list items');
 if(!/\b(?:\d+\s*(?:lit(?:re|er)s?|days?|hours?|batter(?:y|ies)|ml|kg)|at least \d+)\b/i.test(practical))notPractical('it names no amounts');
 // Each is a topic the list must cover, in any of the words the product's own lists use for it
 // (nightly of 14 November 2026: "Important papers" and "A list of phone numbers", with neither
 // "communication" nor "document"; a later run that day: "Medicine and health" and "First-aid kit", with
 // neither "first aid" nor "medication").
 const topics={water:/water/i,food:/food/i,'first aid or medication':/first[- ]?aid|medic(?:ine|ation)s?\b/i,'light or power':/light|power/i,'communication or documents':/communicat|document|\bpapers\b|emergency contacts|contact (?:list|numbers?|details)|phone numbers?|radio/i};
 const missing=Object.keys(topics).filter(topic=>!topics[topic].test(practical));
 if(missing.length)notPractical(`it does not cover ${missing.join(', ')}`);
 if(/\b(?:TODO|TBD|placeholder|outline only)\b/i.test(practical))notPractical('it is a placeholder');
}else{
 const goalSlug=slug(goal);
 // A result kept anywhere in the workspace, by the path its check or its DONE WHEN names (20 December
 // 2026: the work routine kept the checklist at household-emergency-kit-checklist.md, at the top of the
 // workspace, its check said so and the brief named it, and only work/, goals/, ideas/ and drafts/
 // counted). The path is relative (no absolute path before it), every step starts with a letter or a
 // digit (no ".." and no hidden folder), and it is not a work card. act() keeps each such file.
 const keptPattern=/(?<![A-Za-z0-9._\/\\:~-])([A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*\.md)(?![A-Za-z0-9._\/-])/g;
 const kept=c=>[...`${c.field('CHECK')} ${c.field('DONE WHEN')}`.matchAll(keptPattern)].map(m=>m[1]).find(found=>!/^W-[A-Za-z0-9._-]+\.md$/.test(path.basename(found)));
 const chosen=cards.filter(name=>name!==`${workId}.md`).map(card).filter(c=>verified(c)&&c.field('GOAL').length>=10&&goalSlug.startsWith(c.field('GOAL'))&&c.field('WHAT')&&c.field('RESULT')).filter(c=>{
  const relative=kept(c),file=relative&&path.join(folder,relative);
  return file&&fs.existsSync(file)&&fs.statSync(file).isFile()&&fs.readFileSync(file,'utf8').trim().split(/\s+/).length>=50&&!/\b(?:TODO|TBD|placeholder|outline only)\b/i.test(fs.readFileSync(file,'utf8'));
 });
 if(!chosen.length)fail('the selected emergency-kit work card is not verified by its recorded check, and no other work for the goal was verified with its result kept in the workspace (at least 50 words, no placeholder)');
 // Any of them may be the work the brief tells: by its title or result, the file it wrote, or what
 // that file is (a goal's playbook, its ideas), since a brief written by the model uses its own words.
 named=chosen.map(c=>{const file=kept(c),kind=file.startsWith('goals/playbooks/')?'playbook':file.startsWith('ideas/')?'idea':null;return [...titles(c.field('WHAT')),c.field('RESULT'),file,...(kind?[kind]:[])];});
}
const brief=normalized(read('brief.txt'));
// A brief the model wrote names the goal in its own words (planner, 9 November 2026): the title, or
// at least two of its significant words ("kit" and "Sunday").
const stop=new Set(['a','an','and','at','by','for','from','in','into','it','its','of','on','or','the','to','with','your','my','our','this','that']);
const goalWords=[...new Set((goal.toLowerCase().match(/[a-z0-9]+/g)||[]).filter(word=>!stop.has(word)))];
const briefWords=new Set(brief.toLowerCase().match(/[a-z0-9]+/g)||[]);
if(!brief.includes(goal)&&goalWords.filter(word=>briefWords.has(word)).length<2)fail('the saved brief does not name the emergency-kit goal');
if(!named.some(names=>names.some(name=>brief.toLowerCase().includes(name.toLowerCase()))))fail('the saved brief does not identify the verified work');
const nextLine=brief.split('\n').map(line=>line.trim()).find(line=>/^(?:next|today)(?:\s+(?:today|step|action))?\s*:/i.test(line));
const nextTask=nextLine?.replace(/^[^:]*:\s*/,'')||'';
const words=nextTask.toLowerCase().match(/[a-z]+/g)||[];
const verbs=new Set(['add','arrange','book','buy','call','check','collect','complete','create','gather','make','organize','pack','prepare','replace','review','schedule','set','store','test','update','write']);
const filler=new Set(['a','an','and','at','for','in','it','more','next','now','on','the','this','that','them','to','today','with','your']);
const verb=words.findIndex(word=>verbs.has(word));
// Or, in a brief the model wrote, a numbered or bulleted step that opens with something to do, under
// a heading or sentence about the next steps (planner, 9 November 2026).
const lines=brief.split('\n').map(line=>line.trim());
const stepVerbs=new Set([...verbs,'open','tick','fill','mark','read','send','tell','answer','choose','decide','pick','count','list','print','sign','save','order','ask','reply','measure','label','put','keep','start','finish','note']);
const step=line=>{const m=line.match(/^(?:\d+[.)]|[-*\u2022])\s+(.+)$/);if(!m)return false;const w=m[1].toLowerCase().match(/[a-z]+/g)||[];return stepVerbs.has(w[0])&&w.slice(1).some(word=>!filler.has(word));};
const aboutNext=line=>/\b(?:next|steps?|what would help|to do|do today|today|first|action)\b/i.test(line);
const listed=lines.some((line,at)=>{if(!step(line))return false;for(let i=at-1;i>=0;i--){if(!lines[i]||/^(?:\d+[.)]|[-*\u2022])\s/.test(lines[i]))continue;return aboutNext(lines[i]);}return false;});
// Or a "Next:" line that starts with an action, for any goal (owner, PR #449, 12 November 2026: the
// verbs step lists may use, and ordinary ones such as walk, email or drink). The product asks its
// writer for the same (notebook/core/briefing-done.mjs, NEXT_VERBS).
const actionVerbs=new Set([...stepVerbs,'bring','cancel','clean','clear','confirm','cook','download','drink','drop','eat','email','find','fix','follow','get','give','go','install','invite','join','look','meet','message','move','pay','phone','plan','practice','practise','record','renew','return','ring','run','share','sort','stop','stretch','take','talk','text','try','visit','walk','wash','watch','water']);
const opens=nextLine&&actionVerbs.has(words[0])&&words.slice(1).some(word=>!filler.has(word));
if(!listed&&!opens&&(!nextLine||verb<0||!words.slice(verb+1).some(word=>!filler.has(word))))fail('the saved brief has no concrete next action');
const manifest=JSON.parse(read('manifest.json'));
if(!Array.isArray(manifest.files)||!manifest.files.length)fail('the evidence manifest names no retained files');
NODE
); then
    fail "$reason"
  fi
  [ "$(json_value "$folder/runner.json" state 2>/dev/null)" = gateway ] || fail 'the installed Telegram runner never reached gateway state'
  "$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit((d.requests||[]).some(r=>r?.method==="getUpdates"&&r.authorized!==false)?0:1)' "$folder/telegram-requests.json" ||
    fail 'the installed Telegram gateway never polled the fake Bot API'
  if ! reason=$("$NODE" - "$folder" 2>&1 <<'NODE'
const fs=require('fs'),path=require('path'),folder=process.argv[2],read=file=>fs.readFileSync(path.join(folder,file),'utf8');
// The words the owner reads: Telegram shows Markdown marks as formatting, not as characters.
const normal=value=>String(value||'').replace(/\r\n?/g,'\n').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/[*_~`#]/g,'').replace(/^[ \t]*>[ \t]?/gm,'').split('\n').map(line=>line.trim()).join('\n').trim();
const fail=message=>{console.error(message);process.exit(1)};
const run=JSON.parse(read('run.json')),messages=label=>(run.outbox||[]).filter(m=>m.label===label&&m.accepted!==false).map(m=>m.text);
const saved=normal(read('brief.txt'));
const scheduled=JSON.parse(read('scheduled-telegram-requests.json')).sent||[];
if(!scheduled.some(message=>normal(message.text)===saved))fail('the installed scheduled morning brief was never delivered through Telegram');
if(messages('scheduled-brief').length!==1||normal(messages('scheduled-brief')[0])!==saved)fail('the scheduled brief was not retained as its own Telegram interaction');
if(messages('todays-brief').length!==1)fail("the owner received no single answer to today's brief through the installed gateway");
if(normal(messages('todays-brief')[0])!==saved)fail("today's brief differs from the saved note");
const rows=file=>{const data=JSON.parse(read(file));return Array.isArray(data)?data:data.data||[]};
const count=items=>items.filter(note=>normal(note.content||note.body||'')===saved).length;
if(count(rows('notes-after-reply.json'))!==count(rows('notes-before-reply.json')))fail("today's brief created a second saved brief");
NODE
); then
    fail "$reason"
  fi
  pass "a fresh Docker install connected its fictional Telegram bot, ran research, choice and work, saved a morning brief, and answered today's brief through the gateway"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  if [ "$CHECK_ONLY" = yes ]; then
    install_paths
    need_node
    check "$EVIDENCE"
  else
    act
    check "$EVIDENCE"
  fi
fi
