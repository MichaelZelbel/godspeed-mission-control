#!/usr/bin/env bash
# PROVING SCENARIO OF 2.0.0-beta.44: the morning brief arrives at the person's own hour, in their own
# zone and language.
#
# What it proves (godspeed-dev, releases/godspeed-2.0.0-beta.44-morning-brief, ticket 20, issue
# #1468): on one Docker server install, with Telegram connected to the stand-in, the brief's routine
# is set to a minute two to three minutes ahead of the local time of six cities in turn, and Hermes's
# own scheduler runs it. Nothing here starts the brief by hand. For every city the brief's job
# carries the city's zone, exactly one brief reaches the Telegram stand-in at most 3 minutes after
# the set minute (in that zone), it carries its language's labels from the brief's words table, no
# English label of that table where the language is not English, its last line is the closing line,
# and what Telegram received is the brief as the notebook kept it.
#
#   Los Angeles  America/Los_Angeles  English      Sao Paulo  America/Sao_Paulo   Portuguese
#   Berlin       Europe/Berlin        German       Mumbai     Asia/Kolkata        Hindi
#   Tokyo        Asia/Tokyo           Japanese     Sydney     Australia/Sydney    English
#
# WHAT IS INVENTED. Only the cities, their zones and languages. The AI is the scenarios' own stand-in
# (scenarios/brief-ai-fixture.mjs), started inside the server container on a loopback port and
# connected through Settings (/api/provider); no key is needed. Each city has its own news: a small
# feed served from inside the server (an invented story that holds [decide], with an address at
# example.invalid), followed as an area's source through Settings (/api/brief/settings: area-save,
# confirm), so the brief has options and a source list and the labels the program writes for them can
# be judged. A source told once is never told again, so every city gets a feed of its own.
#
# ONE BRIEF A DAY. The brief as sent is one file per day and a brief already kept today is never
# written again, so two cities that share a local day would meet it. The scenario keeps each city's
# brief first, then removes the day's file before the next city; nothing else about the brief is touched.
#
#   bash scenarios/brief-mornings-in-six-cities.sh candidate/2.0.0-beta.44
#   bash scenarios/brief-mornings-in-six-cities.sh --check <folder>
#
# What it keeps for its checking part (<id> is los-angeles, sao-paulo, berlin, mumbai, tokyo, sydney):
#   words.json            the stage's notebook/core/brief-words.json
#   job-<id>.json         the brief's job from Hermes' jobs.json after the wait (schedule and zone)
#   set-<id>.json         {city, zone, language, time, at_epoch, window_start}: the minute that was set
#   messages-<id>.json    [{t, text}] every message the Telegram stand-in received from that moment on
#   brief-<id>.txt        the brief as kept (GET /api/brief/sent)
SCENARIO=brief-mornings-in-six-cities
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "$0")/scenario-lib.sh"
# shellcheck source=scenarios/server-lib.sh
. "$HERE/server-lib.sh"
scenario_arguments "$@"

# id|name|zone|language code
CITIES='los-angeles|Los Angeles|America/Los_Angeles|en
sao-paulo|São Paulo|America/Sao_Paulo|pt
berlin|Berlin|Europe/Berlin|de
mumbai|Mumbai|Asia/Kolkata|hi
tokyo|Tokyo|Asia/Tokyo|ja
sydney|Sydney|Australia/Sydney|en'
AI_PORT=47951
CURRENT_ZONE=''
ARRIVE_WITHIN=480    # seconds, from the moment the minute is set
LATE_COPY_WAIT=90    # seconds to go on watching after the brief, for a second one

start_the_stand_in_ai() {
  local container
  container=$(server_container)
  [ -n "$container" ] || fail 'the server container is gone, so the stand-in AI could not be started inside it'
  sudo docker exec -d "$container" /usr/local/bin/node /opt/godspeed/kit/scenarios/brief-ai-fixture.mjs "$AI_PORT" ||
    fail 'the stand-in AI could not be started inside the server'
  # shellcheck disable=SC2317,SC2329  # asked by wait_for
  stand_in_answers() { in_server curl -fsS --max-time 10 -X POST -H 'Content-Type: application/json' -d '{}' "http://127.0.0.1:$AI_PORT/v1/chat/completions" 2>/dev/null | grep -q choices; }
  wait_for 60 'the stand-in AI to answer inside the server' stand_in_answers ||
    fail 'the stand-in AI started inside the server answers nothing'
  printf '{"url":"http://127.0.0.1:%s/v1","key":"stand-in","model":"stand-in","routines":true}\n' "$AI_PORT" >"$EVIDENCE/.provider.json"
  [ "$(server_post /api/provider "$EVIDENCE/.provider.json" "$EVIDENCE/.provider.answer")" = 200 ] ||
    fail "Settings on the server refused the stand-in AI: $(tr -d '\n' <"$EVIDENCE/.provider.answer" | cut -c1-200)"
  printf 'stand-in AI inside the server\n' >"$EVIDENCE/ai.txt"
}

# The feed server: a few lines of node inside the server, answering /<name>.xml from a folder.
FEED_PORT=47952
FEED_DIR=/tmp/scenario-feed
start_the_feed_server() {
  local container
  container=$(server_container)
  [ -n "$container" ] || fail 'the server container is gone, so the feed could not be served inside it'
  in_server mkdir -p "$FEED_DIR" || fail 'the feed folder could not be made inside the server'
  # shellcheck disable=SC2016  # the program is node's, not the shell's
  sudo docker exec -d "$container" /usr/local/bin/node -e '
const http=require("http"),fs=require("fs"),path=require("path");
http.createServer((q,r)=>{const f=path.join(process.argv[1],path.basename(q.url.split("?")[0]));
 try{const b=fs.readFileSync(f);r.writeHead(200,{"content-type":"application/rss+xml"});r.end(b)}catch{r.writeHead(404);r.end()}
}).listen(Number(process.argv[2]),"127.0.0.1");' "$FEED_DIR" "$FEED_PORT" ||
    fail 'the feed server could not be started inside the server'
  # shellcheck disable=SC2317,SC2329  # asked by wait_for
  feed_answers() { in_server curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$FEED_PORT/none.xml" 2>/dev/null | grep -q 404; }
  wait_for 30 'the feed server to answer inside the server' feed_answers || fail 'the feed server answers nothing inside the server'
}

# One brief a day: the previous city's brief is kept by now, so today's file goes (see the top).
clear_the_day() {
  in_server_as_hermes sh -c 'rm -f "$GODSPEED_WORKSPACE"/assistant-state/briefs/*.json' ||
    fail "the day's brief file of the last city could not be removed"
  # The product also keeps a "sent" key of the day and the draft, and the collection's status: a morning whose
  # draft equals an earlier one stays silent. The status goes too, so the next brief collects its own news.
  in_server sh -c 'find / -xdev -path "*/.godspeed/brief-items/status.json" -not -path "/opt/godspeed/*" -delete 2>/dev/null; true'
}

# This city's news: its feed, with one story that holds [decide], and the area that follows it.
give_the_city_its_news() { # <id> <name> <language>
  local id=$1 name=$2 lang=$3 area answer title text
  # The story is written in the city's own language: a brief in another language leaves out a story it cannot read.
  case "$lang" in
    pt) title="Atlas ou River para o plano de outono ($name)"; text="O Atlas entrega mais cedo e o River custa menos." ;;
    de) title="Atlas oder River für den Herbstplan ($name)"; text="Atlas liefert früher und River kostet weniger." ;;
    hi) title="शरद योजना के लिए एटलस या रिवर ($name)"; text="एटलस जल्दी पूरा होता है और रिवर कम खर्च में।" ;;
    ja) title="秋の計画はアトラスかリバーか ($name)"; text="アトラスは早く、リバーは費用が少ない。" ;;
    *) title="Atlas or River for the autumn plan ($name)"; text="Atlas ships sooner and River costs less." ;;
  esac
  in_server env CITY_ID="$id" TITLE="$title" TEXT="$text" FEED_DIR="$FEED_DIR" PORT="$FEED_PORT" node -e '
const fs=require("fs"),{CITY_ID:id,TITLE:title,TEXT:text,FEED_DIR:dir,PORT:port}=process.env;
const xml=`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Atlas Weekly</title><link>http://127.0.0.1:${port}/</link><description>Atlas Weekly</description><item><title>[decide] ${title}</title><link>https://news.example.invalid/${id}</link><guid>${id}</guid><pubDate>${new Date().toUTCString()}</pubDate><description>${text}</description></item></channel></rss>`;
fs.writeFileSync(dir+"/"+id+".xml",xml);' || fail "the feed of $name could not be written"
  printf '{"op":"area-save","area":{"name":%s,"stake":"The autumn plan, Atlas or River"}}\n' "$(quoted_json "Plans of $name")" >"$EVIDENCE/.area.json"
  [ "$(server_post /api/brief/settings "$EVIDENCE/.area.json" "$EVIDENCE/.area-answer.json")" = 200 ] ||
    fail "Settings would not save the area of $name: $(tr -d '\n' <"$EVIDENCE/.area-answer.json" | cut -c1-200)"
  area=$(json_value "$EVIDENCE/.area-answer.json" area.id) && [ -n "$area" ] || fail "Settings saved the area of $name and named no id"
  printf '{"op":"confirm","area":%s,"sources":[{"kind":"feed","url":"http://127.0.0.1:%s/%s.xml","site":"http://127.0.0.1:%s/","label":"Atlas Weekly"}]}\n' \
    "$(quoted_json "$area")" "$FEED_PORT" "$id" "$FEED_PORT" >"$EVIDENCE/.confirm.json"
  answer=$(server_post /api/brief/settings "$EVIDENCE/.confirm.json" "$EVIDENCE/.confirm-answer.json")
  [ "$answer" = 200 ] || fail "Settings would not follow the feed of $name: $(tr -d '\n' <"$EVIDENCE/.confirm-answer.json" | cut -c1-200)"
}

# The brief's job in the notebook, made by the setup: its id, found by its name.
brief_job_id() { # prints the id
  local jobs=$EVIDENCE/.jobs.json id
  server_table jobs "$jobs"
  id=$(server_job_id 'Morning brief' "$jobs")
  [ -n "$id" ] || fail "the setup made no routine called \"Morning brief\"; the notebook's routines are: $("$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log((Array.isArray(d)?d:d.data||[]).map(j=>j.name||j.title).join(", "))' "$jobs")"
  printf '%s' "$id"
}

# Every routine but the brief is paused: only the brief may speak in the windows.
pause_all_but_the_brief() { # <brief id>
  local jobs=$EVIDENCE/.jobs-all.json id
  server_table jobs "$jobs"
  for id in $("$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));for(const j of Array.isArray(d)?d:d.data||[])if(j?.id&&j.id!==process.argv[2])console.log(j.id)' "$jobs" "$1"); do
    printf '{"id":%s,"paused":true}' "$(quoted_json "$id")" >"$EVIDENCE/.job-pause.json"
    [ "$(server_post /api/jobs/update "$EVIDENCE/.job-pause.json" "$EVIDENCE/.job-pause.answer")" = 200 ] || fail "Settings would not pause routine $id"
  done
}

# The first city, the way a person sets Godspeed up: the setup form's own answers, the brief's hour and
# language included. setUpBrief writes a first brief at once when its answer says it was sent: that one
# is waited for here, so it cannot be taken for a city's own brief.
first_setup() { # <zone> <language> <name>
  local start lang=$2
  start=$(in_server node -e 'process.stdout.write(String(Date.now()/1000))')
  printf '{"goal":"Sleep eight hours a night","timezone":%s,"delivery":"telegram","brief_at":"07:00","language":%s}\n' \
    "$(quoted_json "$1")" "$(quoted_json "$2")" >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/.setup-answer.json")" = 200 ] ||
    fail "the installed notebook would not take the setup of $3: $(tr -d '\n' <"$EVIDENCE/.setup-answer.json" | cut -c1-300)"
  say "the setup answered, its brief part: $("$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(JSON.stringify(d.brief||null))' "$EVIDENCE/.setup-answer.json")"
  if [ "$(json_value "$EVIDENCE/.setup-answer.json" brief.sent 2>/dev/null)" = true ]; then
    # shellcheck disable=SC2317,SC2329  # asked by wait_for
    first_brief_came() {
      keep_the_messages "$start" "$EVIDENCE/.first.json"
      "$NODE" -e "$BRIEF_ARRIVED" "$EVIDENCE/words.json" "$EVIDENCE/.first.json" "$lang"
    }
    wait_for 600 'the first brief the setup writes at once' first_brief_came ||
      fail "the setup said it sent a first brief, and none reached Telegram within 600 s"
    sleep 30
    server_telegram_mark first-brief cron
  fi
}

# The zone Hermes keeps for the brief's job ("" when it has none).
brief_job_zone() {
  in_server_as_hermes sh -c 'cat "$HERMES_HOME/cron/jobs.json"' 2>/dev/null | "$NODE" -e '
let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{let d={};try{d=JSON.parse(t)}catch{}
const rows=Array.isArray(d)?d:(d.jobs||d.data||[]);
const job=rows.find(j=>j&&/morning-brief/i.test(String(j.script||"")))||rows.find(j=>j&&/^morning brief$/i.test(String(j.name||j.title||"")))||{};
process.stdout.write(String(job.timezone||job.tz||(job.schedule&&job.schedule.timezone)||""));});'
}

# A person who moves to another city tells the assistant ("I live in Lisbon now"), and the assistant
# calls the notebook's tool context_setup with {action: timezone, city}: that saves the installation's
# zone and Hermes' own. (/api/setup keeps the zone of an installation it already has.) The zone name
# is given as the city, which the tool takes as it takes a city, since Mumbai has no zone of that name.
# Then the scheduler's next tick moves the brief and the routines beside it (followBriefZone), which
# is waited for: the brief is timed only once its job carries the new zone.
move_to_the_zone() { # <zone>
  local zone=$1 answer=$EVIDENCE/.timezone-answer.json code
  printf '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"context_setup","arguments":{"action":"timezone","city":%s}}}\n' \
    "$(quoted_json "$zone")" >"$EVIDENCE/.timezone.json"
  code=$(server_post /mcp "$EVIDENCE/.timezone.json" "$answer")
  [ "$code" = 200 ] || fail "the notebook's context_setup tool answered HTTP $code when told the zone $zone: $(tr -d '\n' <"$answer" | cut -c1-300)"
  "$NODE" -e 'const t=require("fs").readFileSync(process.argv[1],"utf8");process.exit(/found\\?"\s*:\s*true/.test(t)&&t.includes(process.argv[2])?0:1)' "$answer" "$zone" ||
    fail "context_setup did not take the zone $zone: $(tr -d '\n' <"$answer" | cut -c1-300)"
  # shellcheck disable=SC2317,SC2329  # asked by wait_for
  job_has_the_zone() { [ "$(brief_job_zone)" = "$zone" ]; }
  wait_for 240 "the scheduler's next tick to move the brief's job to $zone" job_has_the_zone ||
    fail "the brief's job is still in zone \"$(brief_job_zone)\" 240 s after the notebook was told $zone"
}

# The minute two to three minutes from now, in the zone: {"time":"HH:MM","at_epoch":seconds,"now":seconds}.
the_minute_ahead() { # <zone>
  in_server env ZONE="$1" node -e '
const zone=process.env.ZONE,now=Date.now(),at=Math.floor((now+3*60000)/60000)*60000;
const time=new Intl.DateTimeFormat("en-GB",{timeZone:zone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(at);
process.stdout.write(JSON.stringify({time,at_epoch:at/1000,now:now/1000}));
' || fail 'the server could not tell the time in its zone'
}

# What the stand-in received from <window start> on, as [{t, text}].
keep_the_messages() { # <window start> <file>
  server_telegram_record "$EVIDENCE/.record.json"
  "$NODE" -e '
const fs=require("fs"),r=JSON.parse(fs.readFileSync(process.argv[1],"utf8")),from=Number(process.argv[3]);
fs.writeFileSync(process.argv[2],JSON.stringify((r.sent||[]).filter(m=>Number(m.t)>=from).map(m=>({t:m.t,text:String(m.text||"")})),null,1)+"\n");
' "$EVIDENCE/.record.json" "$2" "$1" || fail 'what the Telegram stand-in received could not be read'
}

# A brief is a message whose last line opens with its language's "Read:" (the closing line).
BRIEF_ARRIVED='
const fs=require("fs"),[words,messages,lang]=process.argv.slice(1);
const w=JSON.parse(fs.readFileSync(words,"utf8")),table=w.words||w.keys||w;
const open=String((table["closing.read"]||{})[lang]||"").split("{")[0].trim();if(!open)process.exit(2);
const last=t=>String(t).split("\n").map(l=>l.trim()).filter(Boolean).pop()||"";
process.exit(JSON.parse(fs.readFileSync(messages,"utf8")).some(m=>last(m.text).startsWith(open))?0:1);
'

one_city() { # <id> <name> <zone> <language>
  local id=$1 name=$2 zone=$3 lang=$4 job minute time at start
  phase "$name: $zone, the brief in $lang"
  server_remember_gateway
  if [ "$zone" != "$CURRENT_ZONE" ]; then move_to_the_zone "$zone"; fi
  CURRENT_ZONE=$zone
  server_settle_gateway
  printf '{"op":"language","language":%s}\n' "$(quoted_json "$lang")" >"$EVIDENCE/.language.json"
  [ "$(server_post /api/brief/settings "$EVIDENCE/.language.json" "$EVIDENCE/.language-answer.json")" = 200 ] ||
    fail "Settings would not set the brief's language to $lang for $name: $(tr -d '\n' <"$EVIDENCE/.language-answer.json" | cut -c1-200)"
  clear_the_day
  give_the_city_its_news "$id" "$name" "$lang"
  job=$(brief_job_id)
  minute=$(the_minute_ahead "$zone")
  time=$("$NODE" -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).time' <<<"$minute")
  at=$("$NODE" -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).at_epoch' <<<"$minute")
  start=$("$NODE" -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).now' <<<"$minute")
  printf '{"id":%s,"paused":false,"calendar":{"times":[%s],"weekdays":[0,1,2,3,4,5,6]}}\n' "$(quoted_json "$job")" "$(quoted_json "$time")" >"$EVIDENCE/.job-update.json"
  [ "$(server_post /api/jobs/update "$EVIDENCE/.job-update.json" "$EVIDENCE/.job-update-answer.json")" = 200 ] ||
    fail "Settings would not set the brief of $name to $time: $(tr -d '\n' <"$EVIDENCE/.job-update-answer.json" | cut -c1-200)"
  say "$name: the brief is set to $time ($zone); Hermes' own scheduler has to run it"
  "$NODE" -e 'const [city,zone,language,time,at,start,file]=process.argv.slice(1);require("fs").writeFileSync(file,JSON.stringify({city,zone,language,time,at_epoch:Number(at),window_start:Number(start)},null,1)+"\n")' \
    "$name" "$zone" "$lang" "$time" "$at" "$start" "$EVIDENCE/set-$id.json" || fail 'what was set could not be written down'

  # shellcheck disable=SC2317,SC2329  # asked by wait_for
  brief_has_come() {
    keep_the_messages "$start" "$EVIDENCE/messages-$id.json"
    "$NODE" -e "$BRIEF_ARRIVED" "$EVIDENCE/words.json" "$EVIDENCE/messages-$id.json" "$lang"
  }
  if wait_for "$ARRIVE_WITHIN" "the brief of $name to reach Telegram, run by Hermes' scheduler" brief_has_come; then
    sleep "$LATE_COPY_WAIT"
  else
    say "$name: no brief reached Telegram within $ARRIVE_WITHIN s; the checking part says so"
    say "$name: Telegram received: $("$NODE" -e 'for(const m of JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")))console.log(JSON.stringify(m.text.slice(0,200)))' "$EVIDENCE/messages-$id.json")"
    say "$name: Hermes' record of its routines:"
    in_server_as_hermes sh -c 'cat "$HERMES_HOME/cron/jobs.json"' 2>&1 | cut -c1-1500 >&2 || true
    in_server_as_hermes hermes cron runs 2>&1 | tail -n 15 >&2 || true
  fi
  keep_the_messages "$start" "$EVIDENCE/messages-$id.json"

  in_server_as_hermes sh -c 'cat "$HERMES_HOME/cron/jobs.json"' >"$EVIDENCE/.jobs-hermes.json" 2>/dev/null || : >"$EVIDENCE/.jobs-hermes.json"
  "$NODE" -e '
const fs=require("fs"),[file,out,id]=process.argv.slice(1);
let d={};try{d=JSON.parse(fs.readFileSync(file,"utf8"))}catch{}
const rows=Array.isArray(d)?d:(d.jobs||d.data||[]);
const own=rows.filter(j=>j&&(j.id===id||/^morning brief$/i.test(String(j.name||j.title||""))||/morning-brief/i.test(String(j.script||""))));
const job=own.find(j=>j.id===id)||own[0]||{};
fs.writeFileSync(out,JSON.stringify(job,null,1)+"\n");
' "$EVIDENCE/.jobs-hermes.json" "$EVIDENCE/job-$id.json" "$job" || fail "Hermes' record of the brief of $name could not be read"

  in_server curl -sS --max-time 60 "http://127.0.0.1:$INGEST_PORT/api/brief/sent" >"$EVIDENCE/.sent.json" 2>/dev/null || : >"$EVIDENCE/.sent.json"
  "$NODE" -e '
const fs=require("fs");let text="";
try{let d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(d&&d.data!==undefined)d=d.data;if(Array.isArray(d))d=d[d.length-1];text=String((d&&d.text)||"")}catch{}
fs.writeFileSync(process.argv[2],text.endsWith("\n")||!text?text:text+"\n");
' "$EVIDENCE/.sent.json" "$EVIDENCE/brief-$id.txt"
  say "$name: kept $(wc -c <"$EVIDENCE/brief-$id.txt") bytes of the brief and $("$NODE" -pe 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).length' "$EVIDENCE/messages-$id.json") messages"
  say "$name: the brief as kept begins: $(head -c 300 "$EVIDENCE/brief-$id.txt" | tr '\n' '|')"
  server_pause_job "$job" "brief-$id"
  server_telegram_mark "brief-$id" cron
}

act() {
  fresh_evidence
  install_paths
  need_node
  phase 'one Docker server, Telegram connected to the stand-in, the stand-in AI'
  server_install
  server_telegram_setup without-ai
  server_remember_gateway
  in_server cat /opt/godspeed/kit/notebook/core/brief-words.json >"$EVIDENCE/words.json" 2>/dev/null &&
    [ -s "$EVIDENCE/words.json" ] ||
    fail "the stage has no notebook/core/brief-words.json, so the brief has no words table in its languages yet"
  start_the_stand_in_ai
  start_the_feed_server
  IFS='|' read -r _ first_name first_zone first_lang <<<"$(printf '%s\n' "$CITIES" | head -n 1)"
  phase "$first_name: the first setup, with the brief's hour and language"
  # The Telegram setup wrote the installation (Etc/UTC) before this, and the setup keeps an installation it
  # finds, so the first city's zone is told the way every later one is, in its own round.
  first_setup "$first_zone" "$first_lang" "$first_name"
  pause_all_but_the_brief "$(brief_job_id)"
  # fd 3: the commands run inside the server read standard input and would eat the list of cities.
  while IFS='|' read -r id name zone lang <&3; do
    [ -n "$id" ] || continue
    one_city "$id" "$name" "$zone" "$lang"
  done 3<<<"$CITIES"
  server_telegram_snapshot
  rm -f "$EVIDENCE"/.[a-z]*
}

# ------------------------------------------------------------------------------ what it judges
check() { # <evidence folder>
  local folder=$1 id name zone lang out
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of six mornings"
  need_node
  kept "$folder" words.json "the stage's brief-words.json, which the labels and the closing line are judged against"
  while IFS='|' read -r id name zone lang; do
    [ -n "$id" ] || continue
    kept "$folder" "job-$id.json" "Hermes' record of the brief's job in $name"
    kept "$folder" "set-$id.json" "the minute that was set in $name"
    kept "$folder" "messages-$id.json" "what the Telegram stand-in received in $name"
  done <<<"$CITIES"
  if ! out=$("$NODE" - "$folder" "$CITIES" 2>&1 <<'NODE'
const fs=require('fs'),path=require('path');
const [folder,cityText]=process.argv.slice(2);
const die=m=>{console.log(m);process.exit(1)};
const read=f=>fs.readFileSync(path.join(folder,f),'utf8');
const json=(f,what)=>{try{return JSON.parse(read(f))}catch(e){die(`${what} (${f}) cannot be read: ${e.message}`)}};
const cities=cityText.split('\n').filter(Boolean).map(l=>{const [id,name,zone,lang]=l.split('|');return {id,name,zone,lang}});
const words=json('words.json','the stage\'s words table');
const table=words.words||words.keys||words;
const word=(key,lang)=>{const e=table[key];return e&&typeof e[lang]==='string'?e[lang]:''};
const hm=(seconds,zone)=>new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(seconds*1000);
const zoneOf=o=>{if(!o||typeof o!=='object')return '';for(const [k,v] of Object.entries(o))if(/^(timezone|tz|time_zone|zone)$/i.test(k)&&typeof v==='string'&&v)return v;for(const v of Object.values(o)){const z=zoneOf(v);if(z)return z}return ''};
// The words the person reads: Telegram shows Markdown marks as formatting, not as characters.
const shown=v=>String(v||'').replace(/\r\n?/g,'\n').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/[*_~`#]/g,'').replace(/^[ \t]*>[ \t]?/gm,'').split('\n').map(l=>l.trim()).join('\n').trim();
const lines=t=>String(t).split('\n').map(l=>l.trim()).filter(Boolean);
const bare=s=>s.replace(/[\s.:]+$/,'');
// The literal parts of a word that holds {placeholders}: each has to stand in the brief.
const parts=w=>w.split(/\{[^}]*\}/).map(s=>s.trim()).filter(s=>s.length>=3);
const minutes=[];
for(const c of cities){
  const say=m=>die(`${c.name}: ${m}`);
  const job=json(`job-${c.id}.json`,`Hermes' record of the brief's job in ${c.name}`);
  const set=json(`set-${c.id}.json`,`the minute set in ${c.name}`);
  const messages=json(`messages-${c.id}.json`,`what Telegram received in ${c.name}`);
  const kept=fs.existsSync(path.join(folder,`brief-${c.id}.txt`))?read(`brief-${c.id}.txt`).trim():'';
  // 1. the job carries the city's zone
  const jobZone=zoneOf(job);
  if(jobZone!==c.zone)say(`the brief's job is in zone ${jobZone||'(none)'}, not ${c.zone}`);
  if(set.zone!==c.zone||set.language!==c.lang)say(`the scenario set ${set.zone} and ${set.language}, not ${c.zone} and ${c.lang}`);
  if(hm(set.at_epoch,c.zone)!==set.time)say(`the minute set (${set.time}) is not the local time of its moment in ${c.zone}`);
  const [hh,mm]=set.time.split(':'),cron=new RegExp(`(^|\\D)${Number(mm)}\\s+${Number(hh)}\\s`);
  if(!cron.test(JSON.stringify(job.schedule??job)))say(`the brief's job does not say it runs at ${set.time}`);
  // 2. exactly one brief, at most 3 minutes after the set minute
  const open=word('closing.read',c.lang).split('{')[0].trim();
  if(!open)say(`the words table has no "closing.read" in ${c.lang}`);
  // A brief is the message that is the kept brief, or one that ends with the closing line.
  const briefs=messages.filter(m=>(kept&&shown(m.text)===shown(kept))||lines(shown(m.text)).pop()?.startsWith(open));
  if(!briefs.length)say(`no brief reached Telegram (${messages.length} other messages came after the minute was set)`);
  if(briefs.length>1)say(`${briefs.length} briefs reached Telegram, not one`);
  const late=briefs[0].t-set.at_epoch;
  if(late<-1)say(`the brief came ${Math.round(-late)} s before its minute, ${set.time}`);
  if(late>180)say(`the brief came ${Math.round(late)} s after its minute, ${set.time}; at most 180 s is allowed`);
  minutes.push(`${c.name} ${set.time} +${Math.max(0,Math.round(late))}s`);
  // 3. its language's labels, and no English label of the table where the language is not English
  if(!kept)say('the notebook kept no brief (GET /api/brief/sent was empty)');
  const sources=bare(word('label.sources',c.lang));
  if(!sources)say(`the words table has no "label.sources" in ${c.lang}`);
  if(!kept.includes(sources))say(`the brief has no "${sources}" label, the ${c.lang} word for Sources`);
  if(!kept.includes('news.example.invalid/'+c.id))say(`the brief does not carry ${c.name}'s own story (its link news.example.invalid/${c.id}), so it may be an earlier morning's brief`);
  const hint=word('label.reply-hint',c.lang);
  if(!hint)say(`the words table has no "label.reply-hint" in ${c.lang}`);
  const need=parts(hint);
  if(!need.length||!need.every(p=>kept.includes(p)))say(`the brief has no reply hint ("${hint}") although it has options`);
  if(c.lang!=='en'){
    for(const key of Object.keys(table).filter(k=>k.startsWith('label.')||k.startsWith('closing.'))){
      const en=bare(word(key,'en')),own=bare(word(key,c.lang));
      if(!en||en===own)continue;
      const esc=en.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
      // The label opens a line, or stands before a colon anywhere (a label sits beside its text).
      const re=new RegExp('^'+esc+'(?:\\s*[:.(]|$)'),inline=new RegExp('(?:^|[^\\p{L}])'+esc+'\\s*:','u');
      const hit=lines(kept).find(l=>re.test(l)||inline.test(l));
      if(hit)say(`the brief has the English label "${en}" (${key}) in a ${c.lang} brief: ${hit.slice(0,80)}`);
    }
  }
  // 4. the closing line is last
  const last=lines(shown(kept)).pop()||'';
  if(!last.startsWith(open))say(`the brief's last line is not the closing line (it should start with "${open}"): ${last.slice(0,80)}`);
  // 5. what Telegram received is the brief as kept
  if(shown(briefs[0].text)!==shown(kept))say('the text Telegram received is not the brief as the notebook kept it');
}
console.log(`each of ${cities.length} cities got its brief once, within 3 minutes of its own minute (${minutes.join('; ')}), from a job in its own zone, in its language's labels, with the closing line last and the same text kept as sent`);
NODE
); then
    fail "$out"
  fi
  pass "$out"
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
