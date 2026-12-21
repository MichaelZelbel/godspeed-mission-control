#!/usr/bin/env bash
# PROVING SCENARIO OF 2.0.0-beta.44: a week of mornings tells each thing once and forgets it after seven days.
#
# Every other brief test is one morning. This one lives eight mornings of one Docker server on the
# notebook's frozen clock (GODSPEED_NOW, set by server_clock_at): days 1 to 7 one after another, and
# day 9, English, every routine paused and run by hand. Morning 1 is today at the moment the run began (the
# Telegram add-on that sends the options keyboard measures against the machine's real time); the others are the
# following days at 07:00 in Europe/Berlin. What it proves
# only shows over days:
#   - each morning's brief tells that day's mail, that day's calendar event and the feed's new story,
#     and none of an earlier day's: what was told once is never told again;
#   - an option pressed in Telegram becomes Godspeed's own record (the synced table brief_answers,
#     `via: button`), and the chat AI is given the chosen option in Godspeed's words, never a mail;
#   - on day 9 the collected items of day 1 are gone (the folder .godspeed/brief-items/ holds no day
#     file older than seven days), day 1's brief is still kept, and no collected item's words are in
#     any file of the server's synced notebook folder or in brief_answers.
#
# THE SOURCES, all invented, each text carrying a marker word of its own so the checking part can
# trace it (WOMMAIL<n>Z, WOMEVENT<n>Z, WOMSTORY<n>Z):
#   Gmail       the mail tool's own IMAP stand-in (scenarios/mail-fixture.cjs), whose inbox is exactly what
#               <out>/inbox.json lists: that day's new mail beside the older ones; day 1's mail holds
#               [decide], so the brief has one item with three options
#   a calendar  "Work", added through Settings' calendar-add, served by scenarios/brief-sources-fixture.mjs
#               over HTTPS with a certificate of a test authority the server trusts (compose file of this
#               scenario's own), holding one event on that day
#   an area     "Personal AI" with one maker's feed, confirmed through Settings' confirm: story 1 on every
#               day and a new story from day 2 on
#   the AI      scenarios/brief-ai-fixture.mjs, which logs each request (--log)
# A move of the clock starts the server's container again, which ends every stand-in; each morning the
# kept records are copied out first and the stand-ins are started again with their files.
#
#   bash scenarios/brief-a-week-of-mornings.sh candidate/2.0.0-beta.44
#   bash scenarios/brief-a-week-of-mornings.sh --check <folder>
#
# What it keeps for its checking part (<n> is the number of the morning, 1 to 7 and 9):
#   plan.json                   the days, their dates and the markers of each
#   brief-day-<n>.json          GET /api/brief/sent?day= that morning
#   brief-day-1-at-day-9.json   day 1's brief asked for again on day 9
#   items-day-<n>.txt           the files of .godspeed/brief-items/ after that morning's collection
#   collection-day-<n>.json     the collection's status.json that morning
#   telegram-day-<n>.json       the Telegram stand-in's record, copied out before the clock moved on
#   options-day-1.json          the options day 1's brief saved (.godspeed/brief-options/)
#   option-message.txt          the exact text of the second button, written as the owner's message
#   option-said-at.txt          when it was written (the clock of the machine)
#   answers-final.json          the table brief_answers at the end
#   ai-log-day-<n>.jsonl        each request the AI stand-in received, as it logged them ({t: epoch ms, message})
#   sources-requests-day-<n>.jsonl  each request the sources' stand-in answered
#   mail-server-day-<n>.txt     the server line of the mail account settings when morning <n>'s brief ran (127.0.0.1, never imap.gmail.com)
#   synced-hits.txt             the files of the synced notebook folder that hold a marker (the word "searched", then one path a line; no path is the proof)
SCENARIO=brief-a-week-of-mornings
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/scenario-lib.sh"
# shellcheck source=scenarios/server-lib.sh
. "$HERE/server-lib.sh"
scenario_arguments "$@"

# Morning 1 is NOW on a clock that is frozen at this moment, not a made-up future day: the Telegram add-on that sends the
# keyboard of options compares the options record with Hermes' own timestamps, which are the machine's real time. Mornings
# 2 and later are the following days at 06:00 UTC (07:00 Berlin in winter, 08:00 in summer). Day 1 is the frozen
# clock's own date in the scenario's time zone, so between midnight and one in Berlin it is not a day ahead of the clock.
week_clock() { # sets WEEK_NOW0 (this moment) and WEEK_BASE (its date in Berlin)
  local now
  now=$(date -u +%s)
  WEEK_NOW0=$(date -u -d "@$now" +%Y-%m-%dT%H:%M:%S.000Z)
  WEEK_BASE=$(TZ=Europe/Berlin date -d "@$now" +%F)
}
week_clock
WEEK_DAYS='1 2 3 4 5 6 7 9'
WEEK_BOX=/tmp/scenario-brief
WEEK_SOURCES_PORT=47843
WEEK_AI_PORT=47851
WEEK_MAIL_PORT=47862   # the mailbox stand-in's port, known beforehand: the server is told it before it starts (the mail tool reads real Gmail unless a test names a stand-in)
WEEK_WORKSPACE=/opt/data/full-candidate/workspace
WEEK_BRIEF_JOB='Morning brief'
WEEK_COLLECT_JOB='Brief collection'
WEEK_CALENDAR_URL="https://127.0.0.1:$WEEK_SOURCES_PORT/work.ics"
WEEK_FEED_URL="https://127.0.0.1:$WEEK_SOURCES_PORT/maker-feed.xml"
WEEK_TELEGRAM=no

# ------------------------------------------------------------------------------ the days
# The plan: for each morning its number, its date and the marker of its mail, its event and its story.
# Day 9 is the ninth day after day 1 began, so the days between are the week the items are forgotten in.
WEEK_PLAN='
const base=Date.parse(process.argv[1]+"T00:00:00Z"),days=process.argv[2].split(" ").map(Number),now0=Date.parse(process.argv[3]),mailPort=Number(process.argv[4]||0);
const date=n=>new Date(base+(n-1)*86400000).toISOString().slice(0,10);
process.stdout.write(JSON.stringify({base:process.argv[1],mail_port:mailPort,days:days.map(n=>({n,day:date(n),at:n===1?new Date(now0).toISOString():date(n)+"T06:00:00Z",arrived:new Date(n===1?Math.min(now0-1800000,Math.max(Date.parse(date(n)+"T00:00:00Z"),Math.min(Date.parse(date(n)+"T04:00:00Z"),now0-1800000))):Date.parse(date(n)+"T04:00:00Z")).toISOString(),event_at:new Date(n===1?now0+7200000:Date.parse(date(n)+"T09:00:00Z")).toISOString(),mail:"WOMMAIL"+n+"Z",event:"WOMEVENT"+n+"Z",story:"WOMSTORY"+n+"Z"}))},null,1)+"\n");
'
# What the sources hold on morning <n> (argv: plan file, n, sources out, inbox out, feed URL):
# the calendar with that day's one event, the feed with story 1 and the new story of each day since, and the
# inbox with every mail so far, each dated as it arrived (day 1 at most 30 minutes before the clock of morning 1, the others at 04:00 UTC of their own day).
WEEK_SOURCES='
const fs=require("fs"),[planFile,nText,sourcesOut,inboxOut,feedUrl]=process.argv.slice(1);
const plan=JSON.parse(fs.readFileSync(planFile,"utf8")),n=Number(nText),today=plan.days.find(d=>d.n===n);
const at=plan.days.findIndex(d=>d.n===n);
const phrases=[
 ["which plan should we back",""],["notes from the supplier call",""],["the invoice for the printer",""],
 ["a question about the lease",""],["draft agenda for the offsite",""],["photos from the site visit",""],
 ["feedback on the poster draft",""],["a reminder about the survey",""]];
const events=["team review","budget walk-through","design critique","planning session","vendor demo","retro","customer call","quarter review"];
const stories=["orchard sensor firmware reaches version two","lantern theatre announces winter tour dates","granite bridge reopens after river repairs","harbour ferry adds a late crossing","violin maker opens a weekend workshop","meadow trail gets new signposts","clock tower restoration finishes early","glass studio shows a spring collection"];
const senders=["Alex","Blake","Casey","Drew","Emery","Finley","Gray","Harper"];
const stampAt=(iso,plus)=>new Date(Date.parse(iso)+plus).toISOString().replace(/[-:]/g,"").replace(/\.\d+Z$/,"Z");
const stamp=(day,time)=>day.replaceAll("-","")+"T"+time+"Z";
const vevent=(d,i)=>`BEGIN:VEVENT\r\nUID:wom-event-${d.n}@example.invalid\r\nDTSTAMP:${stamp(plan.days[0].day,"000000")}\r\nDTSTART:${stampAt(d.event_at,0)}\r\nDTEND:${stampAt(d.event_at,1800000)}\r\nSUMMARY:${d.event} ${events[i]}\r\nEND:VEVENT\r\n`;
const event_=()=>`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//scenario//week of mornings//EN\r\n${plan.days.slice(0,at+1).map(vevent).join("")}END:VCALENDAR\r\n`;
const publisher=new URL(feedUrl).origin;
const item=(d,i)=>{
 const published=new Date(Date.parse(d.arrived)).toUTCString();
 const first=i===0;
 return `<item><title>${d.story} ${stories[i]}</title><link>${publisher}/stories/${d.n}</link><guid>wom-story-${d.n}</guid><pubDate>${first?new Date(Date.parse(today.arrived)).toUTCString():published}</pubDate><description>${stories[i]}, told by the maker itself.</description></item>`;
};
const shown=plan.days.slice(0,at+1);
const feed=`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Makers of the week</title><link>${publisher}/</link><description>made up for a scenario</description>${shown.map(item).join("")}</channel></rss>`;
fs.writeFileSync(sourcesOut,JSON.stringify({"/work.ics":{status:200,type:"text/calendar",body:event_()},"/maker-feed.xml":{status:200,type:"application/rss+xml",body:feed}}));
// The first day mail asks for a decision: its subject ends at a question mark and its marker stands in the body, so
// the headline the brief makes of it (the first clause) never carries the marker of the mail into brief_answers.
const inbox=shown.map((d,i)=>({from:`${senders[i]} Example <${senders[i].toLowerCase()}@example.invalid>`,
 subject:i===0?"[decide] which plan should we back?":`${d.mail} ${phrases[i][0]}`,
 text:i===0?`${d.mail} Please pick a path for the quarter.`:`${d.mail} ${phrases[i][0]}. Please have a look when you can.`,date:d.arrived,id:"wom-mail-"+d.n}));
fs.writeFileSync(inboxOut,JSON.stringify(inbox));
'
# The text of a brief as the notebook keeps it: the "text" of the day's record, wherever the answer holds it.
BRIEF_TEXT='
const fs=require("fs");let d;try{d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));}catch{process.exit(1);}
const find=(v,depth)=>{if(typeof v==="string"&&depth===0)return v;if(!v||typeof v!=="object"||depth>3)return null;
 if(typeof v.text==="string")return v.text;for(const k of Object.keys(v)){const r=find(v[k],depth+1);if(r!==null)return r;}return null;};
const text=find(d,0);if(text===null)process.exit(1);process.stdout.write(text);
'

# ------------------------------------------------------------------------------ the stand-ins
# A certificate authority of this run (never kept), the server's certificate for loopback signed by it, and
# the compose file that makes the server trust the authority. The server's own bundle of certificates stays
# in force for everything else: the authority is added to the host's bundle, not put in its place.
week_tls() {
  local dir=$WEEK_TLS bundle
  "$NODE" "$HERE/brief-sources-fixture.mjs" certs "$dir" >"$dir/openssl.log" 2>&1 ||
    fail "the test authority's certificates could not be made: $(tr -d '\n' <"$dir/openssl.log" | cut -c1-200)"
  bundle=/etc/ssl/certs/ca-certificates.crt
  [ -f "$bundle" ] || bundle=$(python3 -c 'import ssl;print(ssl.get_default_verify_paths().cafile or "")' 2>/dev/null)
  [ -n "$bundle" ] && [ -f "$bundle" ] || fail "this machine has no bundle of system certificates to add the test authority to"
  cat "$bundle" "$dir/ca.pem" >"$dir/bundle.pem"
  sudo mkdir -p "$SERVER_DIR" && sudo cp "$dir/ca.pem" "$SERVER_DIR/scenario-sources-ca.pem" &&
    sudo cp "$dir/bundle.pem" "$SERVER_DIR/scenario-sources-bundle.pem" || fail 'the test authority could not be put beside the server'
  printf 'services:\n  godspeed:\n    volumes:\n      - "%s/scenario-sources-ca.pem:/opt/scenario-sources/ca.pem:ro"\n      - "%s/scenario-sources-bundle.pem:/opt/scenario-sources/bundle.pem:ro"\n    environment:\n      NODE_EXTRA_CA_CERTS: /opt/scenario-sources/ca.pem\n      SSL_CERT_FILE: /opt/scenario-sources/bundle.pem\n      REQUESTS_CA_BUNDLE: /opt/scenario-sources/bundle.pem\n      GODSPEED_MAIL_IMAP_TEST_SERVER: imap://127.0.0.1:%s\n' \
    "$SERVER_DIR" "$SERVER_DIR" "$WEEK_MAIL_PORT" | sudo tee "$SERVER_DIR/compose.scenario-brief-sources.yaml" >/dev/null ||
    fail 'the server could not be told to trust the test authority'
  WEEK_COMPOSE=("$SERVER_DIR/compose.scenario-brief-sources.yaml")
}
week_put() { # <host file> <name in the box>
  sudo docker cp "$1" "$(server_container):$WEEK_BOX/$2" >&2 || fail "the stand-ins' folder in the server did not take $2"
}
week_get() { # <name in the box> <host file>: nothing there is an empty file
  sudo docker cp "$(server_container):$WEEK_BOX/$1" "$2" >/dev/null 2>&1 || : >"$2"
}
week_box() {
  in_server sh -c "mkdir -p $WEEK_BOX && chmod 777 $WEEK_BOX" || fail 'the server has no place for the stand-ins'
}
week_start_ai() {
  week_box
  week_put "$HERE/brief-ai-fixture.mjs" brief-ai-fixture.mjs
  in_server sh -c "pkill -f '[b]rief-ai-fixture.mjs' 2>/dev/null; true"
  in_server sh -c "cd $WEEK_BOX && nohup /usr/local/bin/node brief-ai-fixture.mjs $WEEK_AI_PORT --log $WEEK_BOX/ai-log.jsonl >ai.out 2>&1 </dev/null &" ||
    fail 'the AI stand-in could not be started in the server'
  # shellcheck disable=SC2317,SC2329  # asked by wait_for
  week_ai_answers() { in_server curl -fsS --max-time 3 -X POST -H 'Content-Type: application/json' -d '{"messages":[{"role":"user","content":"ping"}]}' "http://127.0.0.1:$WEEK_AI_PORT/v1/chat/completions" >/dev/null 2>&1; }
  wait_for 30 'the AI stand-in to answer' week_ai_answers || fail 'the AI stand-in did not answer in the server'
  # that request is the stand-in's own proof of life, not the product's
  in_server sh -c ": >$WEEK_BOX/ai-log.jsonl"
}
week_start_sources() {
  week_put "$HERE/brief-sources-fixture.mjs" brief-sources-fixture.mjs
  in_server sh -c "mkdir -p $WEEK_BOX/tls && chmod 777 $WEEK_BOX/tls" || fail 'the server has no place for the sources stand-in certificate'
  week_put "$WEEK_TLS/server.pem" tls/server.pem
  week_put "$WEEK_TLS/server.key" tls/server.key
  week_put "$EVIDENCE/.sources.json" sources.json
  in_server sh -c "pkill -f '[b]rief-sources-fixture.mjs' 2>/dev/null; true"
  in_server sh -c "cd $WEEK_BOX && rm -f sources-ready && nohup /usr/local/bin/node brief-sources-fixture.mjs serve $WEEK_SOURCES_PORT $WEEK_BOX $WEEK_BOX/tls >sources.out 2>&1 </dev/null &" ||
    fail 'the sources stand-in could not be started in the server'
  # shellcheck disable=SC2317,SC2329  # asked by wait_for
  week_sources_ready() { in_server test -s "$WEEK_BOX/sources-ready"; }
  wait_for 30 'the sources stand-in to listen' week_sources_ready ||
    fail "the sources stand-in did not start in the server: $(in_server cat "$WEEK_BOX/sources.out" 2>/dev/null | tr -d '\n' | cut -c1-200)"
}
week_start_mailbox() {
  week_put "$HERE/mail-fixture.cjs" mail-fixture.cjs
  week_put "$EVIDENCE/.inbox.json" inbox.json
  in_server sh -c "pkill -f '[m]ail-fixture.cjs' 2>/dev/null; rm -f $WEEK_BOX/mail.out $WEEK_BOX/reject-auth" || true
  in_server_as_hermes sh -c "cd $WEEK_BOX && GODSPEED_MAIL_FIXTURE_PORT=$WEEK_MAIL_PORT nohup /usr/local/bin/node mail-fixture.cjs /opt/godspeed/kit/tools \"\${GODSPEED_WORKSPACE:-$WEEK_WORKSPACE}\" $WEEK_BOX >mail.out 2>mail.err </dev/null &" ||
    fail 'the mailbox stand-in could not be started in the server'
  # shellcheck disable=SC2317,SC2329  # asked by wait_for
  week_mail_ready() { in_server grep -qx ready "$WEEK_BOX/mail.out" 2>/dev/null; }
  wait_for 300 'the mailbox to be connected like Gmail' week_mail_ready ||
    fail "the mail tool could not be connected to the mailbox stand-in: $(in_server tail -n 1 "$WEEK_BOX/mail.err" 2>/dev/null | cut -c1-200)"
}
# The Telegram stand-in, started again the way server-telegram.mjs started it (the stage's own copy), with
# the scenario file and token of the setup; the run's own count of what was sent starts again at zero.
week_start_telegram() {
  [ "$WEEK_TELEGRAM" = yes ] || return 0
  local file=/tmp/godspeed-scenario-telegram
  sudo docker cp "$EVIDENCE/telegram-scenario.json" "$(server_container):$file.json" >&2 || fail 'the Telegram stand-in lost its scenario file'
  in_server sh -c "cp /opt/godspeed/kit/docker/test/fake-telegram.py $file.py && (python3 $file.py --port 8081 --token '$SERVER_TELEGRAM_TOKEN' --scenario $file.json --record $file-record.json >$file.log 2>&1 </dev/null &)" ||
    fail 'the Telegram stand-in could not be started again in the server'
  # shellcheck disable=SC2317,SC2329  # asked by wait_for
  week_telegram_answers() { in_server test -s "$file-record.json"; }
  wait_for 30 'the Telegram stand-in to write its record' week_telegram_answers || fail 'the Telegram stand-in did not start again in the server'
  "$NODE" -e 'const fs=require("fs"),f=process.argv[1],d=JSON.parse(fs.readFileSync(f,"utf8"));d.sent=0;fs.writeFileSync(f,JSON.stringify(d,null,2)+"\n");fs.writeFileSync(f.replace(/telegram-run\.json$/,"run.json"),JSON.stringify({steps:d.steps,outbox:d.outbox,sent:0},null,2)+"\n")' "$EVIDENCE/telegram-run.json" ||
    fail 'the run record of Telegram could not be counted again from zero'
}
# What the stand-ins saw so far, copied out under the morning's number before the container is made again.
week_keep() { # <n>
  week_get ai-log.jsonl "$EVIDENCE/ai-log-day-$1.jsonl"
  week_get sources-requests.jsonl "$EVIDENCE/sources-requests-day-$1.jsonl"
  week_get commands.json "$EVIDENCE/mail-commands-day-$1.json"
  if [ "$WEEK_TELEGRAM" = yes ]; then server_telegram_record "$EVIDENCE/telegram-day-$1.json"; fi
}

# ------------------------------------------------------------------------------ the settings
week_settings() { # <label> <body JSON>: a call of Settings' brief route that must be accepted
  printf '%s\n' "$2" >"$EVIDENCE/.settings.json"
  [ "$(server_post /api/brief/settings "$EVIDENCE/.settings.json" "$EVIDENCE/settings-$1.json")" = 200 ] ||
    fail "Settings would not take $1 for the brief: $(tr -d '\n' <"$EVIDENCE/settings-$1.json" | cut -c1-200)"
}
week_connects_the_model() {
  printf '{"url":%s,"key":"stand-in","model":"stand-in","routines":true}\n' "$(quoted_json "http://127.0.0.1:$WEEK_AI_PORT/v1")" >"$EVIDENCE/.provider.json"
  [ "$(server_post /api/provider "$EVIDENCE/.provider.json" "$EVIDENCE/.provider.answer")" = 200 ] ||
    fail "Settings on the server refused the stand-in AI: $(tr -d '\n' <"$EVIDENCE/.provider.answer" | cut -c1-200)"
}
week_sources_are_set_up() {
  week_settings calendar "$("$NODE" -e 'process.stdout.write(JSON.stringify({op:"calendar-add",label:"Work",url:process.argv[1]}))' "$WEEK_CALENDAR_URL")"
  week_settings area '{"op":"area-save","area":{"name":"Personal AI","stake":"I build a personal assistant and follow what makers of such tools announce.","languages":["en"]}}'
  WEEK_AREA=$("$NODE" -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).area?.id||""))' "$EVIDENCE/settings-area.json")
  [ -n "$WEEK_AREA" ] || fail 'Settings saved the area "Personal AI" and named no id for it'
  week_settings confirm "$("$NODE" -e 'process.stdout.write(JSON.stringify({op:"confirm",area:process.argv[1],sources:[{kind:"feed",url:process.argv[2],site:"Makers of the week",label:"Makers of the week",maker:true}]}))' "$WEEK_AREA" "$WEEK_FEED_URL")"
}

# ------------------------------------------------------------------------------ one morning
week_moment() { # <n> -> the moment the clock is set to for that morning (morning 1: now; the others 06:00 UTC of their day)
  "$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).days.find(x=>x.n===Number(process.argv[2]));process.stdout.write(d.at)' "$EVIDENCE/plan.json" "$1"
}
week_day() { # <n> -> its date
  "$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).days.find(x=>x.n===Number(process.argv[2]));process.stdout.write(d.day)' "$EVIDENCE/plan.json" "$1"
}
week_brief_sent() { # <day> <file>
  in_server curl -sS --max-time 60 "http://127.0.0.1:$INGEST_PORT/api/brief/sent?day=$1" >"$2" 2>/dev/null || : >"$2"
}
week_telegram_has_keyboard() {
  in_server cat /tmp/godspeed-scenario-telegram-record.json >"$EVIDENCE/.keyboard-record.json" 2>/dev/null &&
    "$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit((d.sent||[]).some(m=>Array.isArray(m.keyboard)&&m.keyboard.length)?0:1)' "$EVIDENCE/.keyboard-record.json"
}
# shellcheck disable=SC2317,SC2329  # asked by wait_for
week_first_brief_is_there() {
  week_brief_sent "$(week_day 1)" "$EVIDENCE/.first-brief.json"
  "$NODE" -e "$BRIEF_TEXT" "$EVIDENCE/.first-brief.json" 2>/dev/null | grep -q .
}
# The brief is turned on the way a person does it (the setup form, which makes "Morning brief" at its hour,
# in its zone and language, and "Brief collection" before it) and its first brief is written at once:
# the first form comes first (goal, zone, delivery), then the sources, then the form with the brief's hour.
week_turn_the_brief_on() {
  server_remember_gateway
  printf '{"goal":"Keep a quiet, steady morning routine","timezone":"Europe/Berlin","delivery":"telegram"}\n' >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/setup.json")" = 200 ] ||
    fail "the installed notebook would not make its routines for the first goal: $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-200)"
  server_pause_all_jobs
  server_settle_gateway
  week_sources_are_set_up
  printf '{"goal":"Keep a quiet, steady morning routine","timezone":"Europe/Berlin","delivery":"telegram","brief_at":"07:00","language":"en"}\n' >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/setup-brief.json")" = 200 ] ||
    fail "the installed notebook would not turn the morning brief on: $(tr -d '\n' <"$EVIDENCE/setup-brief.json" | cut -c1-200)"
  server_table jobs "$EVIDENCE/.jobs.json"
  [ -n "$(server_job_id "$WEEK_BRIEF_JOB" "$EVIDENCE/.jobs.json")" ] || fail "the setup made no routine called \"$WEEK_BRIEF_JOB\""
  [ -n "$(server_job_id "$WEEK_COLLECT_JOB" "$EVIDENCE/.jobs.json")" ] ||
    fail "the setup made no routine called \"$WEEK_COLLECT_JOB\", so nothing collects before the brief"
  wait_for 1500 'the first brief to be written' week_first_brief_is_there ||
    fail 'the brief the setup started was not written within 1500 s'
  server_pause_all_jobs
}
# What the stand-ins and the mail setup looked like when the morning's brief was in, so a brief that lacks its mail says why.
week_diagnose() { # <n>
  in_server sh -c "echo user=\$(id -un) home=\$HOME; ls -la ~/.godspeed/mail/imap 2>&1 | head -20; echo ---fixture; cat $WEEK_BOX/mail.out $WEEK_BOX/mail.err 2>&1 | tail -n 12; echo ---commands; head -c 1500 $WEEK_BOX/commands.json 2>&1; echo; echo ---processes; ps -eo user,pid,args | grep -i '[m]ail-fixture\\|[h]imalaya\\|[h]ermes' | cut -c1-200 | head -12" >"$EVIDENCE/diagnose-day-$1.txt" 2>&1 || :
  in_server_as_hermes sh -c "echo as-hermes home=\$HOME; ls -la ~/.godspeed/mail/imap 2>&1 | head -20" >>"$EVIDENCE/diagnose-day-$1.txt" 2>&1 || :
}
week_morning() { # <n> <previous n, or none>
  local n=$1 previous=$2 day moment
  if [ "$n" = 1 ]; then
    # The clock of morning 1 is the real moment it starts, not the moment the run began (the install and the setup came between).
    week_clock
    "$NODE" -e "$WEEK_PLAN" "$WEEK_BASE" "$WEEK_DAYS" "$WEEK_NOW0" "$WEEK_MAIL_PORT" >"$EVIDENCE/plan.json" || fail 'the days of the week could not be planned again'
  fi
  day=$(week_day "$n")
  moment=$(week_moment "$n")
  phase "morning $n, $day, the clock at $moment"
  "$NODE" -e "$WEEK_SOURCES" "$EVIDENCE/plan.json" "$n" "$EVIDENCE/.sources.json" "$EVIDENCE/.inbox.json" "$WEEK_FEED_URL" ||
    fail "the sources of morning $n could not be written"
  if [ "$previous" != none ]; then week_keep "$previous"; fi
  server_clock_at "$moment" "${WEEK_COMPOSE[@]}"
  week_box
  week_start_ai
  week_start_sources
  week_start_mailbox
  week_start_telegram
  if [ "$n" = 1 ]; then
    week_turn_the_brief_on
  else
    # a brief is kept once a day, so each morning is a day the clock has moved to
    server_run_job "collection-$n" "$WEEK_COLLECT_JOB" 900
    server_run_job "brief-$n" "$WEEK_BRIEF_JOB" 1800
  fi
  week_brief_sent "$day" "$EVIDENCE/brief-day-$n.json"
  in_server sh -c "cd \"\${GODSPEED_WORKSPACE:-$WEEK_WORKSPACE}/.godspeed/brief-items\" 2>/dev/null && find . -type f | sort" >"$EVIDENCE/items-day-$n.txt" 2>/dev/null || : >"$EVIDENCE/items-day-$n.txt"
  in_server sh -c "cat \"\${GODSPEED_WORKSPACE:-$WEEK_WORKSPACE}/.godspeed/brief-items/status.json\"" >"$EVIDENCE/collection-day-$n.json" 2>/dev/null || : >"$EVIDENCE/collection-day-$n.json"
  # Where the mail account's settings point when the brief ran: the server line and nothing else of that file.
  in_server_as_hermes sh -c 'grep -h "imap.server" ~/.godspeed/mail/imap/account.toml 2>/dev/null || echo "no account.toml"' >"$EVIDENCE/mail-server-day-$n.txt" 2>/dev/null ||
    echo "no account.toml" >"$EVIDENCE/mail-server-day-$n.txt"
  week_diagnose "$n"
}
# When the keyboard did not come: what the brief's options record says, when Hermes last ran the brief job, what Telegram was sent.
week_diagnose_keyboard() {
  in_server sh -c "cd \"\${GODSPEED_WORKSPACE:-$WEEK_WORKSPACE}\" 2>/dev/null; echo ---options; cat .godspeed/brief-options/*.json 2>&1 | head -c 1500; echo; echo ---jobs; for f in \$(find /opt/data -path '*cron/jobs.json' 2>/dev/null); do echo \$f; python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));j=d if isinstance(d,list) else d.get(\"jobs\",[]);[print(x.get(\"name\"),x.get(\"last_run_at\"),x.get(\"last_status\"),x.get(\"script\"),x.get(\"skills\")) for x in j]' \$f 2>&1; done; echo ---now; date -u; echo ---gateway; ls /opt/data/*/hermes/logs 2>/dev/null | head; tail -n 25 /opt/data/*/hermes/logs/*.log 2>/dev/null | grep -i 'option\|keyboard\|step_buttons\|brief' | tail -n 15" >"$EVIDENCE/diagnose-keyboard.txt" 2>&1 || :
  in_server cat /tmp/godspeed-scenario-telegram-record.json >"$EVIDENCE/telegram-after-brief.json" 2>/dev/null || :
  in_server sh -c 'for f in /opt/data/*/hermes/logs/gateway.log /opt/data/*/hermes/logs/errors.log /opt/data/*/hermes/logs/godspeed-reply.log; do echo "== $f"; tail -n 40 "$f" 2>&1 | cut -c1-260; done; echo "== environment of the gateway"; pid=$(pgrep -f "hermes_cli.main import main" | head -n 1); tr "\0" "\n" </proc/$pid/environ 2>&1 | grep -i "^TELEGRAM_ALLOWED\|^HERMES_HOME\|^GODSPEED_NOW"; echo "== plugins that carry the keyboard sender"; grep -rl post_options /opt/data/*/hermes /opt/hermes/plugins 2>/dev/null | head -n 5' >>"$EVIDENCE/diagnose-keyboard.txt" 2>&1 || :
}
# The options of day 1, answered in Telegram: the keyboard that came after the brief, its second button's
# exact text as the owner's own message.
week_answer_an_option() {
  phase 'the second option, pressed in Telegram'
  wait_for 180 'the keyboard of the brief to reach Telegram' week_telegram_has_keyboard || {
    week_diagnose_keyboard
    fail 'the brief reached Telegram with no keyboard of options after it within 180 s'
  }
  in_server sh -c 'grep -h "Connect attempt\|Connected to Telegram\|Wired native handlers from plugin .godspeed-context\|godspeed-buttons" /opt/data/*/hermes/logs/*.log 2>/dev/null | cut -c1-240 | tail -n 40' >"$EVIDENCE/gateway-telegram-lines.txt" 2>&1 || :
  server_telegram_mark day-1-brief cron
  server_telegram_record "$EVIDENCE/.keyboard-record.json"
  "$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const k=[...(d.sent||[])].reverse().find(m=>Array.isArray(m.keyboard)&&m.keyboard.length);const b=k?k.keyboard.flat():[];if(b.length<2)process.exit(1);process.stdout.write(String(b[1]))' "$EVIDENCE/.keyboard-record.json" >"$EVIDENCE/option-message.txt" ||
    fail 'the keyboard after the brief has no second button'
  date -u +%Y-%m-%dT%H:%M:%S.000Z >"$EVIDENCE/option-said-at.txt"
  server_telegram_say option-2 "$(cat "$EVIDENCE/option-message.txt")"
  server_table brief_answers "$EVIDENCE/answers-after-option.json"
  sudo docker cp "$(server_container):${GODSPEED_WORKSPACE:-$WEEK_WORKSPACE}/.godspeed/brief-options/$(week_day 1).json" "$EVIDENCE/options-day-1.json" >/dev/null 2>&1 ||
    fail "the options day 1's brief saved were not kept on the server (.godspeed/brief-options/$(week_day 1).json)"
}

act() {
  local n previous=none
  fresh_evidence
  install_paths
  need_node
  WEEK_TLS=$(mktemp -d) || fail 'a folder for the test authority could not be made'
  trap 'rm -rf "$WEEK_TLS"' EXIT
  "$NODE" -e "$WEEK_PLAN" "$WEEK_BASE" "$WEEK_DAYS" "$WEEK_NOW0" "$WEEK_MAIL_PORT" >"$EVIDENCE/plan.json" || fail 'the days of the week could not be planned'
  ( for n in $WEEK_DAYS; do "$NODE" -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).days.find(d=>d.n===Number(process.argv[2]));console.log(p.mail+"\n"+p.event+"\n"+p.story)' "$EVIDENCE/plan.json" "$n"; done ) >"$EVIDENCE/markers.txt"

  phase 'a fresh Docker server, the test authority and the stand-in AI'
  server_install
  week_tls
  week_start_ai
  week_connects_the_model

  phase 'Telegram, connected to its stand-in, with the installation in Berlin'
  export GODSPEED_SCENARIO_TIMEZONE=Europe/Berlin
  server_telegram_setup without-ai
  WEEK_TELEGRAM=yes
  WEEK_COMPOSE+=("$SERVER_DIR/compose.scenario-telegram.yaml")

  for n in $WEEK_DAYS; do
    week_morning "$n" "$previous"
    if [ "$n" = 1 ]; then week_answer_an_option; fi
    previous=$n
  done
  phase 'day 1 asked for again on day 9, and what the synced folder holds'
  week_brief_sent "$(week_day 1)" "$EVIDENCE/brief-day-1-at-day-9.json"
  server_table brief_answers "$EVIDENCE/answers-final.json"
  week_put "$EVIDENCE/markers.txt" markers.txt
  printf 'searched\n' >"$EVIDENCE/synced-hits.txt"
  in_server sh -c "cd \"\${GODSPEED_WORKSPACE:-$WEEK_WORKSPACE}\" || exit 2; grep -rlaF -f $WEEK_BOX/markers.txt --exclude-dir=.godspeed --exclude-dir=.git --exclude-dir=briefs .; r=\$?; test \$r -le 1" >>"$EVIDENCE/synced-hits.txt" ||
    fail 'the synced notebook folder could not be searched in the server'
  week_keep 9
  # what was copied out of the container belongs to root and to the server's user
  sudo chmod -R a+rX "$EVIDENCE" || fail 'the copied evidence is not readable by the runner'
  sudo chown -R "$(id -u):$(id -g)" "$EVIDENCE" 2>/dev/null || :
  server_manifest
  rm -f "$EVIDENCE"/.[a-z]*
}

# ------------------------------------------------------------------------------ what it judges
check() { # <evidence folder>
  local folder=$1 reason n
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of a week of mornings"
  need_node
  kept_all "$folder" 'the week of mornings' plan.json markers.txt options-day-1.json option-message.txt option-said-at.txt \
    answers-final.json brief-day-1-at-day-9.json synced-hits.txt
  for n in 1 2 3 4 5 6 7 9; do
    kept_all "$folder" "morning $n" "brief-day-$n.json" "items-day-$n.txt" "mail-server-day-$n.txt"
  done
  kept "$folder" telegram-day-1.json 'the Telegram stand-in as the first morning left it'
  kept "$folder" ai-log-day-1.jsonl 'what the AI stand-in was asked on the first morning'
  if ! reason=$("$NODE" - "$folder" <<'NODE' 2>&1
const fs=require('fs'),path=require('path'),folder=process.argv[2];
const read=file=>fs.readFileSync(path.join(folder,file),'utf8');
const fail=message=>{console.error(message);process.exit(1)};
const rows=file=>{const d=JSON.parse(read(file));return Array.isArray(d)?d:d.data||[]};
const briefText=file=>{
 let d;try{d=JSON.parse(read(file))}catch{return null}
 const find=(v,depth)=>{if(typeof v==='string'&&depth===0)return v;if(!v||typeof v!=='object'||depth>3)return null;if(typeof v.text==='string')return v.text;for(const k of Object.keys(v)){const r=find(v[k],depth+1);if(r!==null)return r}return null};
 return find(d,0);
};
const planFile=JSON.parse(read('plan.json')),plan=planFile.days;
if(!plan.length||plan[0].n!==1)fail('the plan of the week does not begin with the first morning');

// 1. Every morning's brief cites that day's markers and no marker of an earlier day.
plan.forEach((d,i)=>{
 const text=briefText(`brief-day-${d.n}.json`);
 if(!text||!text.trim())fail(`morning ${d.n} (${d.day}): the notebook kept no brief for the day`);
 for(const [what,marker] of [['mail',d.mail],['calendar event',d.event],['feed story',d.story]])
  if(!text.includes(marker))fail(`morning ${d.n} (${d.day}): the brief does not tell that day's ${what} (${marker}): ${text.replace(/\s+/g,' ').slice(0,160)}`);
 for(const earlier of plan.slice(0,i))
  for(const [what,marker] of [['mail',earlier.mail],['calendar event',earlier.event],['feed story',earlier.story]])
   if(text.includes(marker))fail(`morning ${d.n} (${d.day}): the brief tells morning ${earlier.n}'s ${what} (${marker}) again`);
});

// 2. The options of day 1, answered in Telegram.
const day1=plan[0];
const options=(()=>{try{return JSON.parse(read('options-day-1.json')).options}catch{return null}})();
if(!Array.isArray(options)||options.length<2)fail(`morning 1 (${day1.day}): the brief saved no options to answer (it must have one item with options)`);
const record=JSON.parse(read('telegram-day-1.json')),sent=record.sent||[];
const briefAt=sent.findIndex(m=>String(m.text||'').includes(day1.mail));
if(briefAt<0)fail(`morning 1 (${day1.day}): the brief never reached Telegram (no message tells ${day1.mail})`);
const keyboardAt=sent.findIndex((m,i)=>i>briefAt&&Array.isArray(m.keyboard)&&m.keyboard.length);
if(keyboardAt<0)fail(`morning 1 (${day1.day}): no keyboard of options was sent after the brief`);
const buttons=sent[keyboardAt].keyboard.flat().map(String);
if(buttons.length!==options.length)fail(`morning 1 (${day1.day}): the keyboard has ${buttons.length} buttons for ${options.length} options`);
buttons.forEach((b,i)=>{if(!b.startsWith(`${options[i].n}:`))fail(`morning 1 (${day1.day}): button ${i+1} ("${b}") does not begin with its option's number ${options[i].n}`)});
const said=read('option-message.txt');
if(said!==buttons[1])fail(`morning 1 (${day1.day}): the owner's message ("${said}") is not the exact text of the second button ("${buttons[1]}")`);
const answers=rows('answers-final.json');
if(!answers.length)fail(`morning 1 (${day1.day}): brief_answers holds no answer after the second button was pressed`);
const bad=answers.find(a=>a.via!=='button');
if(bad)fail(`morning 1 (${day1.day}): an answer was recorded via "${bad.via}", and only a button was pressed`);
const mine=answers.find(a=>String(a.option)==='2'&&a.day===day1.day);
if(!mine)fail(`morning 1 (${day1.day}): brief_answers holds no answer for option 2 of that day's brief: ${JSON.stringify(answers).slice(0,200)}`);
const markers=read('markers.txt').split('\n').filter(Boolean);
const answersText=read('answers-final.json');
const inAnswers=markers.find(m=>answersText.includes(m));
if(inAnswers)fail(`brief_answers holds a mail's words (${inAnswers})`);

// 3. What the chat AI was given.
const after=Date.parse(read('option-said-at.txt').trim());
const calls=file=>read(file).split('\n').filter(Boolean).map(line=>{try{const r=JSON.parse(line);return {t:Number(r.t),text:String(r.message??r.text??'')}}catch{return {t:0,text:line}}});
const exempt=text=>/"kind"\s*:\s*"(?:morning-brief|brief-verification)"|"items"\s*:/.test(text);
const chat=calls('ai-log-day-1.jsonl').filter(c=>c.t>=after);
const forOption=chat.find(c=>/option\s*2\b/i.test(c.text)&&mine.option_text&&c.text.includes(mine.option_text));
if(!forOption)fail(`morning 1 (${day1.day}): the AI's request for the chosen option does not name option 2 in Godspeed's words (its text: "${mine.option_text||''}"); it was asked ${chat.length} times after the message`);
for(const file of fs.readdirSync(folder).filter(f=>/^ai-log-.*\.jsonl$/.test(f)))
 for(const call of calls(file)){
  if(exempt(call.text))continue;
  const found=markers.find(m=>call.text.includes(m));
  if(found)fail(`the chat AI was given a mail's words (${found}) in a request that was not the brief's own (${file})`);
 }

// 4. On day 9 the old items are gone, day 1's brief is kept.
const last=plan[plan.length-1];
const oldest=new Date(Date.parse(last.day+'T00:00:00Z')-7*86400000).toISOString().slice(0,10);
const files=read(`items-day-${last.n}.txt`).split('\n').map(l=>l.trim()).filter(Boolean);
const dated=files.map(f=>({f,date:(f.match(/(\d{4}-\d{2}-\d{2})\.jsonl$/)||[])[1]})).filter(x=>x.date);
const tooOld=dated.find(x=>x.date<oldest);
if(tooOld)fail(`morning ${last.n} (${last.day}): the collected items hold a day file of ${tooOld.date} (${tooOld.f}), older than seven days`);
if(!dated.some(x=>x.date===last.day))fail(`morning ${last.n} (${last.day}): the collected items hold no day file of that day`);
const kept=briefText('brief-day-1-at-day-9.json'),first=briefText('brief-day-1.json');
if(!kept||kept!==first)fail(`morning ${last.n} (${last.day}): day 1's brief is no longer kept as it was written`);

// 6. The mail account's settings named the mailbox stand-in on this computer on every morning, never Gmail itself.
for(const d of plan){
 const line=read(`mail-server-day-${d.n}.txt`);
 if(/imap\.gmail\.com|gmail\.com/i.test(line))fail(`morning ${d.n} (${d.day}): the mail account's settings name Gmail itself (${line.trim().slice(0,120)}), not the mailbox stand-in`);
 if(!/127\.0\.0\.1/.test(line))fail(`morning ${d.n} (${d.day}): the mail account's settings do not name 127.0.0.1 (${line.trim().slice(0,120)})`);
 if(planFile.mail_port&&!line.includes('127.0.0.1:'+planFile.mail_port))fail(`morning ${d.n} (${d.day}): the mail account's settings do not name the mailbox stand-in's port ${planFile.mail_port} (${line.trim().slice(0,120)})`);
}

// 5. No collected item's words in a synced file.
const hits=read('synced-hits.txt').split('\n').filter(l=>l&&l!=='searched');
if(hits.length)fail(`a collected item's words are in the synced notebook folder (${hits.slice(0,3).join(', ')})`);
NODE
  ); then
    fail "$reason"
  fi
  pass "eight mornings each told that day's mail, calendar event and feed story and none of an earlier day's, the second option pressed in Telegram became brief_answers' own record (via button) and reached the chat AI as Godspeed's words without any mail, on day 9 no collected item was older than seven days while day 1's brief was kept, and no collected item's words were in the synced notebook folder or in brief_answers"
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
