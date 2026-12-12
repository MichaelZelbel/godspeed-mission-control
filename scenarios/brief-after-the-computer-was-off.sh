#!/usr/bin/env bash
# PROVING SCENARIO OF 2.0.0-beta.44: a brief after the computer was off arrives once, collects its
# sources first, and says at the top that it is late.
#
# What it proves (godspeed-dev, releases/godspeed-2.0.0-beta.44-morning-brief, ticket 23): on a Docker
# server in Europe/Berlin whose computer "was off since yesterday morning", Hermes's own scheduler
# runs the morning brief once (not once per missed day), the brief collects its calendar before it
# writes (the collection routine's own time is also in the past and Hermes plans it for tomorrow, and the check fails if it ran, so only the brief itself collected), its first line is
# the program's `late` line with the last due time and the time it was written, and the brief's next
# run is tomorrow at the set time. The brief of the next minutes, on time, has no late line.
#
# THE COMPUTER WAS OFF is written, as scenarios/missed-routine.sh writes it: the brief's time is set
# through /api/jobs/update to the minute three hours before the server's Berlin time now, so Hermes
# plans the next run ahead; then the brief job's next run in Hermes's own record (cron/jobs.json) is
# written to yesterday at that time. Two due times have passed without a run, which is what Hermes
# sees on a computer that was off since yesterday morning. Nothing starts the brief by hand.
#
# THE SOURCE is one calendar "Work" with an event today that carries a marker word, served over
# HTTPS from loopback inside the server by scenarios/brief-sources-fixture.mjs, with a certificate
# from a test authority made for the run (a compose file of this scenario's own, beside
# compose.scenario-telegram.yaml, makes the server trust it). The AI is scenarios/brief-ai-fixture.mjs,
# started inside the server. Every address, event and word is invented.
#
#   bash scenarios/brief-after-the-computer-was-off.sh candidate/2.0.0-beta.44
#   bash scenarios/brief-after-the-computer-was-off.sh --check <folder>
#
# What it keeps for its checking part:
#   words.json                   the stage's notebook/core/brief-words.json
#   plan.json                    the zone, the time set, the due and written moments, the marker, the ids
#   jobs-set.json                cron/jobs.json after the time was set, before the next run was written
#   jobs-written.json            cron/jobs.json right after the next run was written into the past
#   jobs-late.json               cron/jobs.json after the late brief and the 5 minutes after it
#   jobs-ontime.json             cron/jobs.json after the on-time brief
#   telegram-late.json           every message the Telegram stand-in received, with its time, after the wait
#   brief-late.json              the late brief as kept (/api/brief/sent)
#   status-late.json             the collection status (.godspeed/brief-items/status.json) after it
#   sources-requests.jsonl       the sources' stand-in's request log after it
#   telegram-ontime.json, brief-ontime.json   the same for the on-time brief
SCENARIO=brief-after-the-computer-was-off
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/scenario-lib.sh"
# shellcheck source=scenarios/server-lib.sh
. "$HERE/server-lib.sh"
scenario_arguments "$@"

ZONE=Europe/Berlin
BRIEF_JOB='Morning brief'
COLLECTION_JOB='Brief collection'
CALENDAR_LABEL=Work
MARKER=Quillfeather
# The event of the next morning, which the on-time brief tells (an identical brief for the same day is never sent twice).
MARKER2=Moonwhale
SOURCES_PORT=47443
CALENDAR_PATH=/work.ics
CALENDAR_URL="https://localhost:$SOURCES_PORT$CALENDAR_PATH"
AI_PORT=47441
# Inside the server container: the stand-ins' own folder (lost with the container), and the folder that
# survives its restarts (the test authority and the CA bundle the server trusts).
SCENE=/tmp/scenario-brief-late
KEEP=/opt/data/scenario-brief-late
COMPOSE_SOURCES=compose.scenario-brief-sources.yaml
WORKSPACE_IN_SERVER=/opt/data/full-candidate/workspace

# The server's own Compose project plus this scenario's file once it is written, so that every later
# recreation (the Telegram setup's) keeps the server trusting the calendars' test authority.
SOURCES_COMPOSE=no
server_compose() {
  local extra=()
  [ "$SOURCES_COMPOSE" = yes ] && extra=(-f "$SERVER_DIR/$COMPOSE_SOURCES")
  sudo docker compose -p godspeed-mission-control --project-directory "$SERVER_DIR" -f "$SERVER_DIR/compose.yaml" \
    ${extra[@]+"${extra[@]}"} --env-file "$SERVER_DIR/.env" "$@"
}
in_scene() { in_server_as_hermes "$@"; }
put_in_server() { # <host file> <path in the container>
  in_server_as_hermes sh -c 'cat >"$1"' sh "$2" <"$1" || fail "the server would not take $2"
}

# The clock of the zone, worked out on the runner (the server shares its clock): the time three hours
# ago and yesterday's wall-clock moment for it; the minute two to three minutes ahead; today's date;
# a moment written the way Hermes wrote the one it replaces.
ZONE_JS='
const [zone,mode,arg1,arg2]=process.argv.slice(1),now=Date.now();
const fmt=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const parts=ms=>Object.fromEntries(fmt.formatToParts(ms).map(p=>[p.type,p.value]));
const offset=ms=>{const p=parts(ms);return (Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second)-Math.floor(ms/1000)*1000)/60000;};
const zoned=(y,m,d,h,mi)=>{const guess=Date.UTC(y,m-1,d,h,mi),first=guess-offset(guess)*6e4;return guess-offset(first)*6e4;};
const out=value=>process.stdout.write(JSON.stringify(value));
if(mode==="plan"){
 const due=Math.floor((now-3*36e5)/6e4)*6e4,p=parts(due),day=new Date(Date.UTC(+p.year,+p.month-1,+p.day-1));
 out({time:p.hour+":"+p.minute,due_ms:due,previous_ms:zoned(day.getUTCFullYear(),day.getUTCMonth()+1,day.getUTCDate(),+p.hour,+p.minute)});
}else if(mode==="ontime"){
 const at=Math.ceil((now+12e4)/6e4)*6e4,p=parts(at);
 out({time:p.hour+":"+p.minute,ms:at});
}else if(mode==="today"){
 const p=parts(now),next=new Date(Date.UTC(+p.year,+p.month-1,+p.day+1)),midnight=zoned(next.getUTCFullYear(),next.getUTCMonth()+1,next.getUTCDate(),0,0);
 out({day:p.year+p.month+p.day,next_day:String(next.getUTCFullYear())+String(next.getUTCMonth()+1).padStart(2,"0")+String(next.getUTCDate()).padStart(2,"0"),seconds_to_midnight:Math.round((midnight-now)/1000)});
}else if(mode==="render"){
 const ms=Number(arg1),example=String(arg2||"");
 if(!/[+-]\d\d:\d\d$/.test(example)){let s=new Date(ms).toISOString();if(!/\.\d/.test(example))s=s.replace(/\.\d+Z$/,"Z");process.stdout.write(s);}
 else{const p=parts(ms),o=offset(ms),sign=o<0?"-":"+",a=Math.abs(o),fraction=/\.\d{6}[+-]/.test(example)?".000000":/\.\d+[+-]/.test(example)?".000":"";
  process.stdout.write(p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute+":"+p.second+fraction+sign+String(Math.floor(a/60)).padStart(2,"0")+":"+String(a%60).padStart(2,"0"));}
}
'
# The brief job's next run written into Hermes's own record of its jobs.
WRITE_NEXT_RUN_JS='
const fs=require("fs"),path=require("path"),file=path.join(process.env.HERMES_HOME,"cron","jobs.json");
const data=JSON.parse(fs.readFileSync(file,"utf8")),list=Array.isArray(data)?data:data.jobs;
const job=(list||[]).find(j=>j&&j.id===process.env.JOB_ID);
if(!job){console.error("no routine "+process.env.JOB_ID+" in "+file);process.exit(1);}
job.next_run_at=process.env.NEXT_RUN;
const tmp=file+".scenario";
fs.writeFileSync(tmp,JSON.stringify(data,null,2)+"\n");
fs.chmodSync(tmp,fs.statSync(file).mode);
fs.renameSync(tmp,file);
'
# One field of the plan, or a JSON value out of a file.
plan_value() { "$NODE" -e 'const v=JSON.parse(process.argv[1])[process.argv[2]];process.stdout.write(String(v))' "$1" "$2"; }
zone_says() { "$NODE" -e "$ZONE_JS" "$ZONE" "$@" || fail "the clock of $ZONE could not be worked out"; }

server_get() { # <path> <answer file>
  in_server curl -sS -o /tmp/answer -w '%{http_code}' --max-time 60 "http://127.0.0.1:$INGEST_PORT$1" >"$2.code" 2>"$2.err" || true
  in_server cat /tmp/answer >"$2" 2>/dev/null || : >"$2"
  cat "$2.code"
}
keep_jobs() { # <file>: Hermes's record of its jobs
  in_server_as_hermes sh -c 'cat "$HERMES_HOME/cron/jobs.json"' >"$1" 2>/dev/null && [ -s "$1" ] ||
    fail "Hermes's record of its routines (cron/jobs.json) could not be read in the server"
}
job_field() { # <jobs json file> <job id> <field>
  "$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")),l=Array.isArray(d)?d:d.jobs||[],j=l.find(v=>v&&v.id===process.argv[2]);process.stdout.write(j&&j[process.argv[3]]!=null?String(j[process.argv[3]]):"")' "$1" "$2" "$3"
}
# One operation of the brief's Settings (notebook/core/brief-settings.mjs): {"op": ..., ...}.
brief_settings() { # <JSON> <answer file>
  printf '%s\n' "$1" >"$EVIDENCE/.brief-settings.json"
  [ "$(server_post /api/brief/settings "$EVIDENCE/.brief-settings.json" "$2")" = 200 ] ||
    fail "Settings would not take the brief's operation: $(tr -d '\n' <"$2" | cut -c1-200)"
}
set_the_brief_time() { # <HH:MM> <label>: the brief's routine, on, at that time, through Settings
  printf '{"id":%s,"calendar":{"time":%s},"paused":false}\n' "$(quoted_json "$BRIEF_ID")" "$(quoted_json "$1")" >"$EVIDENCE/.brief-time.json"
  [ "$(server_post /api/jobs/update "$EVIDENCE/.brief-time.json" "$EVIDENCE/brief-time-$2.json")" = 200 ] ||
    fail "Settings would not set the morning brief to $1: $(tr -d '\n' <"$EVIDENCE/brief-time-$2.json" | cut -c1-200)"
}
sources_set() { # <file>: the answers the sources' stand-in gives from now on
  put_in_server "$1" "$SCENE/sources.json"
}

# The calendar file the stand-in serves: one event today whose title carries the marker.
write_calendar() { # <marker> <sources file>
  "$NODE" -e '
const [day,next,marker,out]=process.argv.slice(1);
const ics=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Godspeed scenario//EN","BEGIN:VEVENT","UID:scenario-"+marker+"@example.invalid","DTSTAMP:"+day+"T000000Z","DTSTART;VALUE=DATE:"+day,"DTEND;VALUE=DATE:"+next,"SUMMARY:"+marker+" planning with the harbour team","END:VEVENT","END:VCALENDAR",""].join("\r\n");
require("fs").writeFileSync(out,JSON.stringify({"/check":{status:200,type:"text/plain",body:"ok"},["'"$CALENDAR_PATH"'"]:{status:200,type:"text/calendar",body:ics}}));
' "$CAL_DAY" "$CAL_NEXT" "$1" "$2" || fail 'the calendar file could not be written'
}
# ---------------------------------------------------------------------------- the stand-ins
tls_in_server() {
  local tls=$EVIDENCE/.tls
  rm -rf "$tls"
  "$NODE" "$HERE/brief-sources-fixture.mjs" certs "$tls" || fail 'the calendars stand-in could not make its test authority (it needs the openssl command)'
  in_server mkdir -p "$KEEP/tls" && in_server chown -R hermes "$KEEP" || fail 'the server has no place for the test authority'
  put_in_server "$tls/ca.pem" "$KEEP/tls/ca.pem"
  put_in_server "$tls/server.key" "$KEEP/tls/server.key"
  put_in_server "$tls/server.pem" "$KEEP/tls/server.pem"
  in_scene sh -c 'cat /etc/ssl/certs/ca-certificates.crt "$1/tls/ca.pem" >"$1/ca-bundle.pem"' sh "$KEEP" ||
    fail "the server has no system certificates to put the test authority beside"
  rm -rf "$tls"
  printf 'services:\n  godspeed:\n    environment:\n      NODE_EXTRA_CA_CERTS: %s/tls/ca.pem\n      SSL_CERT_FILE: %s/ca-bundle.pem\n      REQUESTS_CA_BUNDLE: %s/ca-bundle.pem\n' \
    "$KEEP" "$KEEP" "$KEEP" | sudo tee "$SERVER_DIR/$COMPOSE_SOURCES" >/dev/null ||
    fail 'the server could not be told to trust the calendars stand-in'
  SOURCES_COMPOSE=yes
}
# shellcheck disable=SC2317,SC2329  # asked by wait_for
stand_in_ready() { in_scene test -f "$1"; }
start_the_stand_ins() {
  in_scene mkdir -p "$SCENE" || fail 'the server has no place for the stand-ins'
  for file in brief-sources-fixture.mjs brief-ai-fixture.mjs; do put_in_server "$HERE/$file" "$SCENE/$file"; done
  printf '{"/check":{"status":200,"type":"text/plain","body":"ok"}}\n' >"$EVIDENCE/.sources.json"
  sources_set "$EVIDENCE/.sources.json"
  in_scene sh -c 'cd "$1" && nohup node brief-sources-fixture.mjs serve "$2" "$1" "$3/tls" >sources.out 2>&1 </dev/null &' sh "$SCENE" "$SOURCES_PORT" "$KEEP"
  in_scene sh -c 'cd "$1" && nohup node brief-ai-fixture.mjs "$2" >ai.out 2>&1 </dev/null &' sh "$SCENE" "$AI_PORT"
  wait_for 60 'the calendars stand-in to listen' stand_in_ready "$SCENE/sources-ready" || fail 'the calendars stand-in did not start'
  # The server trusts it: one download the way the server's own program makes it.
  in_scene node -e 'require("https").get(process.argv[1],r=>process.exit(r.statusCode===200?0:1)).on("error",e=>{console.error(e.message);process.exit(1)})' \
    "https://localhost:$SOURCES_PORT/check" ||
    fail "the server does not trust the calendars stand-in (the test authority is not in its certificates)"
}
connect_the_stand_in_ai() {
  printf '{"url":"http://127.0.0.1:%s/v1","key":"stand-in","model":"stand-in","routines":true}\n' "$AI_PORT" >"$EVIDENCE/.provider.json"
  [ "$(server_post /api/provider "$EVIDENCE/.provider.json" "$EVIDENCE/.provider.answer")" = 200 ] ||
    fail "Settings on the server refused the AI stand-in: $(tr -d '\n' <"$EVIDENCE/.provider.answer" | cut -c1-200)"
}

# ----------------------------------------------------------------------------- what it waits for
# A message counts as a brief when it carries the event's marker or the start of the late line.
BRIEF_MESSAGE_JS='
const fs=require("fs"),[recordFile,wordsFile,marker,sinceMs]=process.argv.slice(1);
const strip=s=>String(s||"").replace(/\r\n?/g,"\n").replace(/\[([^\]]*)\]\([^)]*\)/g,"$1").replace(/[*_~`#]/g,"");
const words=JSON.parse(fs.readFileSync(wordsFile,"utf8")),entry=words.late??(words.words||{}).late??(words.keys||{}).late;
const late=typeof entry==="string"?entry:(entry&&entry.en)||"",prefix=strip(late.split("{")[0]).trim();
const sent=(JSON.parse(fs.readFileSync(recordFile,"utf8")).sent||[]).filter(m=>m.t*1000>=Number(sinceMs));
const briefs=sent.filter(m=>strip(m.text).includes(marker)||(prefix&&strip(m.text).includes(prefix)));
process.exit(briefs.length?0:1);
'
# shellcheck disable=SC2317,SC2329  # asked by wait_for
a_brief_arrived() { # uses SINCE_MS
  server_telegram_record "$EVIDENCE/.record.json" 2>/dev/null || return 1
  "$NODE" -e "$BRIEF_MESSAGE_JS" "$EVIDENCE/.record.json" "$EVIDENCE/words.json" "${WAIT_MARKER:-$MARKER}" "$SINCE_MS"
}

# ------------------------------------------------------------------------------ the acting part
act() {
  fresh_evidence
  install_paths
  need_node
  phase 'the server, installed from the stage'
  server_install
  cp "$HERE/../notebook/core/brief-words.json" "$EVIDENCE/words.json" 2>/dev/null ||
    fail 'the stage has no notebook/core/brief-words.json to keep'
  phase 'the server trusts the sources stand-in, and the owner is on the Telegram stand-in'
  tls_in_server
  # The Telegram setup files the installation with its zone (Etc/UTC unless told); a later setup keeps it.
  export GODSPEED_SCENARIO_TIMEZONE=$ZONE
  server_telegram_setup without-ai
  start_the_stand_ins
  phase "the zone $ZONE, the AI stand-in, and one calendar with an event today"
  # A goal filed without an AI names the zone and makes the routines (the brief and its collection among them).
  server_remember_gateway
  printf '{"goal":"Sleep eight hours a night","timezone":"%s","delivery":"telegram","brief_at":"07:00","language":"en"}\n' "$ZONE" >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/setup.json")" = 200 ] ||
    fail "the installed notebook would not name the zone $ZONE: $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-200)"
  server_wait_setup_brief "$EVIDENCE/setup.json"
  server_settle_gateway
  connect_the_stand_in_ai
  # Not in the last minutes before midnight: the event is today's, and the clock below counts days.
  local today seconds
  today=$(zone_says today)
  seconds=$(plan_value "$today" seconds_to_midnight)
  if [ "$seconds" -lt 2400 ]; then
    say "It is within 40 minutes of midnight in $ZONE; waiting $((seconds + 120)) s so the day does not change mid-test"
    sleep $((seconds + 120))
    today=$(zone_says today)
  fi
  CAL_DAY=$(plan_value "$today" day)
  CAL_NEXT=$(plan_value "$today" next_day)
  write_calendar "$MARKER" "$EVIDENCE/.sources.json"
  sources_set "$EVIDENCE/.sources.json"
  brief_settings "{\"op\":\"calendar-add\",\"label\":\"$CALENDAR_LABEL\",\"url\":\"$CALENDAR_URL\"}" "$EVIDENCE/calendar-add.json"
  server_pause_all_jobs
  server_table jobs "$EVIDENCE/.jobs.json"
  BRIEF_ID=$(server_job_id "$BRIEF_JOB" "$EVIDENCE/.jobs.json")
  [ -n "$BRIEF_ID" ] || fail "the installed server has no routine called \"$BRIEF_JOB\""
  COLLECTION_ID=$(server_job_id "$COLLECTION_JOB" "$EVIDENCE/.jobs.json")
  [ -n "$COLLECTION_ID" ] || fail "the installed server has no routine called \"$COLLECTION_JOB\""

  phase 'the computer was off: the brief is due three hours ago, and two due times passed without a run'
  local plan
  plan=$(zone_says plan)
  SET_TIME=$(plan_value "$plan" time)
  set_the_brief_time "$SET_TIME" late
  keep_jobs "$EVIDENCE/jobs-set.json"
  "$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")),l=Array.isArray(d)?d:d.jobs||[],j=l.find(v=>v&&v.id===process.argv[2]);process.exit(j&&Date.parse(j.next_run_at)>Date.now()?0:1)' \
    "$EVIDENCE/jobs-set.json" "$BRIEF_ID" || fail "Hermes did not plan the brief's next run ahead after its time was set to $SET_TIME"
  local next_run
  next_run=$(zone_says render "$(plan_value "$plan" previous_ms)" "$(job_field "$EVIDENCE/jobs-set.json" "$BRIEF_ID" next_run_at)")
  WRITTEN_MS=$("$NODE" -p 'Date.now()')
  in_server_as_hermes env JOB_ID="$BRIEF_ID" NEXT_RUN="$next_run" node -e "$WRITE_NEXT_RUN_JS" ||
    fail "the brief's next run could not be written into Hermes's record of its routines"
  keep_jobs "$EVIDENCE/jobs-written.json"
  say "The brief's next run is written as $next_run; it was due at $SET_TIME today and the day before"
  SINCE_MS=$WRITTEN_MS
  wait_for 300 'Hermes to run the missed brief once, on its own' a_brief_arrived ||
    fail "no brief arrived within 5 minutes after the brief's next run was written into the past"
  local arrived_ms
  arrived_ms=$("$NODE" -p 'Date.now()')
  [ "$(server_get /api/brief/sent "$EVIDENCE/brief-late.json")" = 200 ] || fail "the notebook would not show the brief it kept (/api/brief/sent)"
  in_server cat "$WORKSPACE_IN_SERVER/.godspeed/brief-items/status.json" >"$EVIDENCE/status-late.json" 2>/dev/null || : >"$EVIDENCE/status-late.json"
  in_scene cat "$SCENE/sources-requests.jsonl" >"$EVIDENCE/sources-requests.jsonl" 2>/dev/null || : >"$EVIDENCE/sources-requests.jsonl"
  say 'The late brief is here; waiting 5 more minutes for anything else'
  sleep 300
  server_telegram_record "$EVIDENCE/telegram-late.json"
  keep_jobs "$EVIDENCE/jobs-late.json"
  local window_end_ms
  window_end_ms=$("$NODE" -p 'Date.now()')

  phase 'then on time: the brief at a minute two to three minutes ahead'
  # The product writes one brief a day (a brief already kept for the day is never written again), so the
  # late brief's day file is taken away, as the next morning would find it, before the brief of this day's
  # new hour is due. Nothing else of the late brief is touched; it was kept above.
  local kept_day
  kept_day=$(json_value "$EVIDENCE/brief-late.json" day) && [ -n "$kept_day" ] || fail "the late brief as kept names no day"
  in_server sh -c 'test -f "$1" && rm -f "$1"' sh "$WORKSPACE_IN_SERVER/assistant-state/briefs/$kept_day.json" ||
    fail "the late brief left no day file at assistant-state/briefs/$kept_day.json to take away"
  # The next morning also finds its sources not collected yet, and a calendar with a new event on it.
  in_server rm -f "$WORKSPACE_IN_SERVER/.godspeed/brief-items/status.json" || fail 'the collection status of the late brief could not be taken away'
  write_calendar "$MARKER2" "$EVIDENCE/.sources.json"
  sources_set "$EVIDENCE/.sources.json"
  WAIT_MARKER=$MARKER2
  local ontime
  ontime=$(zone_says ontime)
  set_the_brief_time "$(plan_value "$ontime" time)" ontime
  SINCE_MS=$("$NODE" -p 'Date.now()')
  local ontime_started_ms=$SINCE_MS
  wait_for 420 'Hermes to run the brief at its new time' a_brief_arrived || {
    server_telegram_record "$EVIDENCE/telegram-ontime.json" || true
    keep_jobs "$EVIDENCE/jobs-ontime.json"
    in_server_as_hermes sh -c 'cat "$HERMES_HOME/logs/"*.log 2>/dev/null | tail -n 80' >"$EVIDENCE/hermes-log-tail.txt" 2>/dev/null || true
    fail 'no brief arrived within 7 minutes after the brief was set two minutes ahead'
  }
  sleep 20
  server_telegram_record "$EVIDENCE/telegram-ontime.json"
  [ "$(server_get /api/brief/sent "$EVIDENCE/brief-ontime.json")" = 200 ] || fail "the notebook would not show the on-time brief it kept"
  keep_jobs "$EVIDENCE/jobs-ontime.json"
  server_pause_job "$BRIEF_ID" after

  "$NODE" -e '
const [out,zone,time,due,written,marker,ontime,window,briefId,collectionId,label,calendarPath,arrived,ontimeStarted,ontimeMarker]=process.argv.slice(1);
require("fs").writeFileSync(out,JSON.stringify({zone,set_time:time,due_ms:Number(due),written_ms:Number(written),marker,ontime_time:ontime,window_end_ms:Number(window),brief_job_id:briefId,collection_job_id:collectionId||null,calendar_label:label,calendar_path:calendarPath,arrived_ms:Number(arrived),ontime_started_ms:Number(ontimeStarted),ontime_marker:ontimeMarker},null,2)+"\n");
' "$EVIDENCE/plan.json" "$ZONE" "$SET_TIME" "$(plan_value "$plan" due_ms)" "$WRITTEN_MS" "$MARKER" "$(plan_value "$ontime" time)" \
    "$window_end_ms" "$BRIEF_ID" "${COLLECTION_ID:-}" "$CALENDAR_LABEL" "$CALENDAR_PATH" "$arrived_ms" "$ontime_started_ms" "$MARKER2" ||
    fail 'the plan of the run could not be kept'
  rm -f "$EVIDENCE"/.[a-z]*
}

# --------------------------------------------------------------------------- the judging part
check() { # <evidence folder>
  local folder=$1 reason
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of a brief after the computer was off"
  need_node
  kept_all "$folder" 'a brief after the computer was off' words.json plan.json jobs-set.json jobs-written.json jobs-late.json jobs-ontime.json \
    telegram-late.json telegram-ontime.json brief-late.json brief-ontime.json status-late.json sources-requests.jsonl
  if ! reason=$("$NODE" - "$folder" 2>&1 <<'NODE'
const fs=require('fs'),path=require('path'),folder=process.argv[2];
const read=file=>fs.readFileSync(path.join(folder,file),'utf8'),json=file=>JSON.parse(read(file));
const fail=message=>{console.error(message);process.exit(1)};
// The words the owner reads: Telegram shows Markdown marks as formatting, not as characters.
const strip=value=>String(value||'').replace(/\r\n?/g,'\n').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/[*_~`#]/g,'').replace(/^[ \t]*>[ \t]?/gm,'').split('\n').map(line=>line.trim()).join('\n').trim();
const escape=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const plan=json('plan.json'),words=json('words.json');
const clock=ms=>new Intl.DateTimeFormat('en-GB',{timeZone:plan.zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(ms);
const day=ms=>new Intl.DateTimeFormat('en-CA',{timeZone:plan.zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(ms);
const minutes=text=>{const [h,m]=text.split(':').map(Number);return h*60+m;};
const entry=words.late??(words.words||{}).late??(words.keys||{}).late,lateText=strip(typeof entry==='string'?entry:(entry&&entry.en)||'');
if(!lateText.includes('{due}')||!lateText.includes('{written}'))fail('words.json holds no late line with its {due} and {written}');
const prefix=lateText.split('{')[0].trim();
const lateAnyTimes=new RegExp('^'+lateText.split(/(\{due\}|\{written\})/).map(t=>t==='{due}'||t==='{written}'?'(\\d{1,2}:\\d\\d)':escape(t)).join('')+'(?:\\s|$)');
const isBrief=(message,marker=plan.marker)=>{const text=strip(message.text);return text.includes(marker)||(prefix&&text.includes(prefix));};
const jobsOf=file=>{const d=json(file);return Array.isArray(d)?d:d.jobs||[];};
const jobIn=(file,id)=>jobsOf(file).find(j=>j&&j.id===id);
const textOf=file=>{const d=json(file),value=d.text??(d.data||{}).text??(d.brief||{}).text;return typeof value==='string'?value:'';};

// 1. the scenario really moved the clock: the next run it wrote was in the past
const written=jobIn('jobs-written.json',plan.brief_job_id);
if(!written||!(Date.parse(written.next_run_at)<plan.written_ms))fail("the brief job's next run was not written into the past, so the computer was never off");

// 2. exactly one brief, none in the five minutes after it
const late=(json('telegram-late.json').sent||[]).filter(m=>m.t*1000>=plan.written_ms);
const briefs=late.filter(isBrief);
if(!briefs.length)fail("no brief arrived after the brief's next run was written");
if(briefs.length>1)fail(`${briefs.length} briefs arrived for one missed morning, where one was due`);
const arrived=briefs[0].t*1000;
if(plan.window_end_ms<arrived+290000)fail('the scenario did not wait 5 minutes after the late brief, so a second one could not have been seen');

// 3. its first line is the late line, with the last due time and the time it was written
const kept=textOf('brief-late.json');
if(!kept.trim())fail('the late brief as kept (brief-late.json) holds no text');
if(strip(kept)!==strip(briefs[0].text))fail('the brief that arrived in Telegram is not the brief as kept');
const first=strip(kept).split('\n').find(line=>line.trim())||'';
const found=lateAnyTimes.exec(first);
if(!found)fail(`the late brief's first line is not the late line of the words table: "${first.slice(0,120)}"`);
const lateLine=lateText.split(/(\{due\}|\{written\})/).filter(t=>t==='{due}'||t==='{written}');
const at=Object.fromEntries(lateLine.map((t,i)=>[t,found[i+1]]));
if(at['{due}']!==plan.set_time)fail(`the late line says the brief was due at ${at['{due}']}, not at ${plan.set_time}, the last time it was due`);
const lowest=minutes(clock(plan.written_ms)),highest=minutes(clock(arrived)),said=minutes(at['{written}']);
if((said-lowest+1440)%1440>(highest-lowest+1440)%1440)fail(`the late line says the brief was written at ${at['{written}']}, outside ${clock(plan.written_ms)} to ${clock(arrived)}`);

// 4. its sources were collected first, after the computer came back and before the brief was sent
const status=json('status-late.json'),all=Array.isArray(status)?status:Array.isArray(status.sources)?status.sources:status.sources&&typeof status.sources==='object'?Object.values(status.sources):Object.entries(status).map(([source,value])=>({source,...value}));
const calendar=all.find(row=>row&&row.label===plan.calendar_label);
if(!calendar)fail(`the collection status holds no entry for the calendar "${plan.calendar_label}"`);
const collected=Date.parse(calendar.collected_at);
if(!Number.isFinite(collected)||calendar.ok===false)fail(`the calendar "${plan.calendar_label}" was not collected (${calendar.error_kind||calendar.error||'no time'})`);
if(collected<plan.written_ms)fail(`the calendar was last collected at ${calendar.collected_at}, before the computer came back: the brief was written from old items`);
if(collected>arrived)fail(`the calendar was collected at ${calendar.collected_at}, after the brief was sent`);
const requests=read('sources-requests.jsonl').split('\n').filter(Boolean).map(line=>JSON.parse(line));
if(!requests.some(r=>r.path===plan.calendar_path&&r.status===200&&r.t>=plan.written_ms&&r.t<=arrived))fail("the calendar's own server saw no download between the computer coming back and the brief being sent");
if(plan.collection_job_id){
 const collection=jobIn('jobs-late.json',plan.collection_job_id);
 if(collection&&collection.last_run_at&&Date.parse(collection.last_run_at)>=plan.written_ms)fail('the collection routine ran, so the brief did not collect for itself');
}
if(!kept.includes(plan.marker))fail(`the brief does not carry the event of the calendar (${plan.marker})`);

// 5. the next run is tomorrow at the set time
const job=jobIn('jobs-late.json',plan.brief_job_id);
if(!job||!job.next_run_at)fail("Hermes's record names no next run of the brief after the late one");
const next=Date.parse(job.next_run_at),dueDay=day(plan.due_ms),after=new Date(Date.parse(dueDay+'T12:00:00Z')+86400000).toISOString().slice(0,10);
if(!Number.isFinite(next)||next<=arrived)fail(`the brief job's next run is ${job.next_run_at}, still in the past after the late brief`);
if(day(next)!==after||clock(next)!==plan.set_time)fail(`the brief job's next run is ${job.next_run_at}, not tomorrow (${after}) at ${plan.set_time}`);

// 6. the brief on time has no late line
const ontime=(json('telegram-ontime.json').sent||[]).filter(m=>m.t*1000>=plan.ontime_started_ms&&isBrief(m,plan.ontime_marker));
if(!ontime.length)fail('no brief arrived on time after the brief was set two minutes ahead');
if(ontime.length>1)fail(`${ontime.length} briefs arrived on time, where one was due`);
if(prefix&&strip(ontime[0].text).includes(prefix))fail('the brief that came on time carries a late line');
const onKept=textOf('brief-ontime.json');
if(!onKept.trim())fail('the on-time brief as kept (brief-ontime.json) holds no text');
if(prefix&&strip(onKept).includes(prefix))fail('the on-time brief as kept carries a late line');
if(!onKept.includes(plan.ontime_marker))fail(`the on-time brief does not carry the new event of the calendar (${plan.ontime_marker})`);
NODE
  ); then
    fail "$reason"
  fi
  pass "a computer that was off since yesterday got one brief, which collected its calendar first and said at the top when it was due and when it was written; the brief that came on time did not"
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
