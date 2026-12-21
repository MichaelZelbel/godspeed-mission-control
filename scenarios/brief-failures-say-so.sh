#!/usr/bin/env bash
# EVERY WAY A BRIEF CAN FAIL STILL DELIVERS A REAL BRIEF AND NEVER AN ERROR SENTENCE (20 December 2026;
# the proving scenario of 2.0.0-beta.44, where every failure reached the person as one sentence saying so).
# Michael, 20 December 2026: "don't throw error messages at me ... do your job."
#
# What it proves (godspeed-dev, releases/godspeed-2.0.0-beta.44-morning-brief, ticket 21, issue #1469),
# on one installed Docker server whose Telegram is the stand-in, whose brief is in German, and whose
# routines are paused and run by hand:
#   A  a source down and an expired sign-in: Gmail (the mailbox refuses every sign-in), the calendar
#      "Arbeit" (its link answers 404) and the calendar "Familie" (its server closes every connection)
#      all stand after "Nicht gelesen" in the brief's closing line, none after "Gelesen", and the
#      connection check tells the owner about Gmail and "Arbeit" in one message
#   B  the AI account out of credit (HTTP 402): Telegram receives one message, a real brief built from the
#      records without the AI, with the day's "Als Nächstes:" line and no failure or setup sentence.
#      The day's record is a brief, not a
#      failure; the AI is not asked anything more until the owner writes "Hallo" in the chat, and neither
#      that request nor the one for "Danke" carries an error sentence. Evidence of a stage before
#      20 December 2026 (its words table has no without-ai.ai-credit) is judged as that stage promised:
#      the prewritten failure sentence, told once in the chat
#   C  a bot the owner blocked (the stand-in returns 403): Hermes reports the failed delivery and
#      the notebook shows the saved brief with its delivery status. Repeated checks send nothing.
#      When run against an older stage the scenario checks that stage's two scheduled resends.
#
# THE STAND-INS run INSIDE the server container, because that is the only place its loopback reaches:
# the mailbox (scenarios/mail-fixture.cjs, connected as Gmail is), the calendars' HTTPS server
# (scenarios/brief-sources-fixture.mjs, its test authority trusted through a compose file of this
# scenario's own) and the AI (scenarios/brief-ai-fixture.mjs, with its log and its mode file). The
# Telegram stand-in is the installed one (docker/test/fake-telegram.py with --refuse).
# THE CLOCK IS MOVED BY WRITING, as scenarios/missed-routine.sh does it: the brief job's last run is
# written 11, 31 and 41 minutes into the past in Hermes' own list of jobs.
# The evening run of the connection check is the routine "Evening connection check" (ticket 17).
# Every mailbox, address and calendar here is invented (example.invalid, loopback).
#
#   bash scenarios/brief-failures-say-so.sh candidate/2.0.0-beta.44
#   bash scenarios/brief-failures-say-so.sh --check <folder>
#
# What it keeps for its checking part:
#   words.json                   the stage's own notebook/core/brief-words.json
#   tg-start.json, tg-a-brief.json, tg-a-check.json, tg-b-brief.json, tg-b-chat.json,
#   tg-c-brief.json, tg-c-11.json, tg-c-31.json, tg-c-41.json
#                                the Telegram stand-in's whole record after each step
#   kept-a.json, kept-b.json, kept-c-brief.json, kept-c-41.json   GET /api/brief/sent after each step
#   day-file-c-41.json           the saved brief and its delivery status
#   collection-status-a.json     the collection's status for round A
#   ai-log.jsonl, marks.json     every request the AI stand-in received, and when round B's brief ended and when the chat began
#   hermes-jobs-c-brief.json, hermes-jobs-c-11.json, hermes-jobs-c-31.json, hermes-jobs-c-41.json
#                                Hermes' own list of jobs after each step of round C
#   sources-requests.jsonl       every request the calendars' stand-in answered
#   mail-server-a-collect.txt, mail-server-a-brief.txt, mail-server-c-collect.txt, mail-server-c-brief.txt
#                                the server line of the mail account's settings after each collection and before each brief
#   mail-commands-a-collect.json, mail-commands-c-collect.json   what the mailbox stand-in had been asked by then
SCENARIO=brief-failures-say-so
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/scenario-lib.sh"
# shellcheck source=scenarios/server-lib.sh
. "$HERE/server-lib.sh"
scenario_arguments "$@"

BRIEF='Morning brief'
COLLECT='Brief collection'
DELIVERY_CHECK='Brief delivery check'
EVENING_CHECK='Evening connection check'
ANY_END='ok|error|failed|delivery_failed'
SOURCES_PORT=47900
AI_PORT=47951
# The mailbox stand-in's port, known beforehand: the server is told it through its compose file before it starts, because the
# mail tool reads real Gmail unless the process that calls it names a stand-in, and the brief's collection runs in Hermes's routine.
MAIL_PORT=47861
# Inside the server container: the stand-ins' own folder (lost with the container), and the folder that
# survives its restarts (the test authority and the CA bundle the server trusts).
SCENE=/tmp/scenario-brief
KEEP=/opt/data/scenario-brief
REFUSE_FILE=/tmp/godspeed-scenario-telegram-refuse.json
COMPOSE_SOURCES=compose.scenario-brief-sources.yaml

# The server's own Compose project plus this scenario's file once it is written, so that every later
# recreation (the Telegram setup's) keeps the server trusting the calendars' test authority.
SOURCES_COMPOSE=no
server_compose() {
  local extra=()
  [ "$SOURCES_COMPOSE" = yes ] && extra=(-f "$SERVER_DIR/$COMPOSE_SOURCES")
  sudo docker compose -p godspeed-mission-control --project-directory "$SERVER_DIR" -f "$SERVER_DIR/compose.yaml" \
    ${extra[@]+"${extra[@]}"} --env-file "$SERVER_DIR/.env" "$@"
}

# A routine's start is refused while the server's own routine tick holds the lock ("another routine is
# already running"). The shared helper waits 5 seconds once; after a chat and a refused-send round the tick
# can hold it longer, so this scenario's starts wait for it for up to three minutes.
eval "$(declare -f server_post | sed '1s/^server_post/server_post_once/')"
server_post() { # <path> <json file> <answer file>
  local code tries=0
  while :; do
    code=$(server_post_once "$@")
    if [ "$1" = /api/jobs/run ] && [ "$code" != 200 ] && [ "$code" != 202 ] && [ "$tries" -lt 18 ] &&
       grep -q 'already running' "$3" 2>/dev/null; then
      tries=$((tries + 1)); sleep 10; continue
    fi
    printf '%s' "$code"; return
  done
}

in_scene() { in_server_as_hermes "$@"; }
put_in_server() { # <host file> <path in the container>
  in_server_as_hermes sh -c 'cat >"$1"' sh "$2" <"$1" || fail "the server would not take $2"
}
server_get_code() { # <path> <answer file>: the code
  in_server curl -sS -o /tmp/answer-get -w '%{http_code}' --max-time 120 "http://127.0.0.1:$INGEST_PORT$1" >"$2.code" 2>"$2.err" || true
  in_server cat /tmp/answer-get >"$2" 2>/dev/null || : >"$2"
  cat "$2.code"
}
keep_brief_as_kept() { # <name>
  [ "$(server_get_code /api/brief/sent "$EVIDENCE/kept-$1.json")" = 200 ] ||
    fail "the server's notebook would not give the brief as kept ($1): $(tr -d '\n' <"$EVIDENCE/kept-$1.json" | cut -c1-200)"
}
# The day's file of the brief as sent (core/brief-sent.mjs): the delivery status is written there,
# and the notebook's own answer to GET /api/brief/sent does not carry them.
keep_day_file() { # <name>
  in_scene sh -c 'cat "$(ls -t "$GODSPEED_WORKSPACE"/assistant-state/briefs/*.json | head -n 1)"' >"$EVIDENCE/day-file-$1.json" ||
    fail "the brief's day file could not be read ($1)"
}
new_morning() { # a day with a written brief keeps it (recordFailedBrief), so each round starts on a day with none
  in_scene sh -c 'rm -f "$GODSPEED_WORKSPACE"/assistant-state/briefs/*.json' || fail 'the last round'"'"'s brief could not be put away'
}
keep_telegram() { # <name>
  server_telegram_record "$EVIDENCE/tg-$1.json"
}
keep_hermes_jobs() { # <name>
  in_server_as_hermes sh -c 'cat "$HERMES_HOME/cron/jobs.json"' >"$EVIDENCE/hermes-jobs-$1.json" ||
    fail "Hermes' own list of jobs could not be read ($1)"
}
set_ai_mode() { # <mode>
  printf '%s' "$1" | in_scene sh -c 'cat >"$1"' sh "$SCENE/ai-mode" || fail "the AI stand-in's mode could not be set to $1"
}
now_ms() { "$NODE" -e 'process.stdout.write(String(Date.now()))'; }

# The brief's job in Hermes' list moves back in time, as a clock that went on without it would find it.
# shellcheck disable=SC2317,SC2329  # asked by wait_for
brief_delivery_settled() {
  in_server_as_hermes sh -c 'cat "$HERMES_HOME/cron/jobs.json"' 2>/dev/null |
    "$NODE" -e 'let t="";process.stdin.on("data",c=>t+=c).on("end",()=>{try{const d=JSON.parse(t),j=(Array.isArray(d)?d:d.jobs||[]).find(x=>x&&x.name==="Morning brief");process.exit(j&&j.last_status==="delivery_failed"?0:1)}catch{process.exit(1)}})'
}
move_brief_last_run() { # <minutes into the past>
  in_scene env MINUTES="$1" BRIEF_NAME="$BRIEF" node -e '
const fs=require("fs"),f=process.env.HERMES_HOME+"/cron/jobs.json",d=JSON.parse(fs.readFileSync(f,"utf8"));
const jobs=Array.isArray(d)?d:d.jobs,job=(jobs||[]).find(j=>j&&j.name===process.env.BRIEF_NAME);
if(!job){console.error("no job named "+process.env.BRIEF_NAME);process.exit(1);}
job.last_run_at=new Date(Date.now()-Number(process.env.MINUTES)*60000).toISOString();
fs.writeFileSync(f+".tmp",JSON.stringify(d,null,2)+"\n");fs.renameSync(f+".tmp",f);
' || fail "the brief's last run could not be moved $1 minutes into the past in Hermes' list of jobs"
}

CALENDAR_ICS='
const day=process.argv[1],who=process.argv[2];
process.stdout.write(["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//scenario//EN","BEGIN:VEVENT","UID:scenario-"+who+"@example.invalid",
 "DTSTAMP:20261210T000000Z","DTSTART:"+day+"T090000Z","DTEND:"+day+"T100000Z","SUMMARY:Besprechung "+who,"END:VEVENT","END:VCALENDAR",""].join("\r\n"));
'
# What the calendars' stand-in answers: both calendars good (to add them), or the way round A breaks them.
write_sources() { # <good|broken>
  local day
  day=$(day_in +1 | tr -d '-')
  "$NODE" -e '
const [mode,day,ics]=process.argv.slice(1);
const make=(who)=>require("child_process").execFileSync(process.execPath,["-e",ics,day,who]).toString();
const good={"/arbeit.ics":{status:200,type:"text/calendar",body:make("arbeit")},"/familie.ics":{status:200,type:"text/calendar",body:make("familie")}};
const broken={"/arbeit.ics":{status:404,type:"text/plain",body:"Not found"},"/familie.ics":{status:"drop"}};
process.stdout.write(JSON.stringify(mode==="good"?good:broken));
' "$1" "$day" "$CALENDAR_ICS" >"$EVIDENCE/.sources.json" || fail 'the calendars the stand-in serves could not be written'
  put_in_server "$EVIDENCE/.sources.json" "$SCENE/sources.json"
}

# --------------------------------------------------------------------------------- the stand-ins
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
  printf 'services:\n  godspeed:\n    environment:\n      NODE_EXTRA_CA_CERTS: %s/tls/ca.pem\n      SSL_CERT_FILE: %s/ca-bundle.pem\n      REQUESTS_CA_BUNDLE: %s/ca-bundle.pem\n      GODSPEED_MAIL_IMAP_TEST_SERVER: imap://127.0.0.1:%s\n' \
    "$KEEP" "$KEEP" "$KEEP" "$MAIL_PORT" | sudo tee "$SERVER_DIR/$COMPOSE_SOURCES" >/dev/null ||
    fail 'the server could not be told to trust the calendars stand-in'
  SOURCES_COMPOSE=yes
}
# shellcheck disable=SC2317,SC2329  # asked by wait_for
stand_in_ready() { in_scene test -f "$1"; }
# shellcheck disable=SC2317,SC2329  # asked by wait_for
mailbox_ready() { in_scene grep -q '^ready$' "$SCENE/mail/out"; }
start_stand_ins() {
  in_scene mkdir -p "$SCENE/mail" || fail 'the server has no place for the stand-ins'
  for file in brief-sources-fixture.mjs brief-ai-fixture.mjs mail-fixture.cjs; do put_in_server "$HERE/$file" "$SCENE/$file"; done
  printf 'BRIEF-FAILURES-MARKER-1\n' | in_scene sh -c 'cat >"$1"' sh "$SCENE/mail/marker.txt"
  write_sources good
  set_ai_mode ok
  in_scene sh -c 'cd "$1" && nohup node brief-sources-fixture.mjs serve "$2" "$1" "$3/tls" >sources.out 2>&1 </dev/null &' sh "$SCENE" "$SOURCES_PORT" "$KEEP"
  in_scene sh -c 'cd "$1" && nohup node brief-ai-fixture.mjs "$2" --log "$1/ai-log.jsonl" --mode "$1/ai-mode" >ai.out 2>&1 </dev/null &' sh "$SCENE" "$AI_PORT"
  wait_for 60 'the calendars stand-in to listen' stand_in_ready "$SCENE/sources-ready" || fail 'the calendars stand-in did not start'
  # The mailbox is connected the way a person connects Gmail; a refusal here would be the scenario's own fault.
  in_scene sh -c 'cd "$1/mail" && GODSPEED_MAIL_FIXTURE_PORT="$2" nohup node "$1/mail-fixture.cjs" /opt/godspeed/kit/tools "$GODSPEED_WORKSPACE" "$1/mail" >out 2>err </dev/null &' sh "$SCENE" "$MAIL_PORT"
  wait_for 300 'the mailbox to be connected' mailbox_ready ||
    fail "the mail tool could not be connected to the mailbox stand-in: $(in_scene tail -n 1 "$SCENE/mail/err" 2>/dev/null)"
}
# Where the mail account's settings point and what the mailbox stand-in has been asked, kept at the moment <label>.
keep_mail() { # <label>
  in_scene sh -c 'grep -h "imap.server" ~/.godspeed/mail/imap/account.toml 2>/dev/null || echo "no account.toml"' >"$EVIDENCE/mail-server-$1.txt" 2>/dev/null ||
    echo "no account.toml" >"$EVIDENCE/mail-server-$1.txt"
  in_scene cat "$SCENE/mail/commands.json" >"$EVIDENCE/mail-commands-$1.json" 2>/dev/null || echo '[]' >"$EVIDENCE/mail-commands-$1.json"
}
settings_say() { # <JSON> <label>: one operation of the brief's Settings, which must be accepted
  printf '%s' "$1" >"$EVIDENCE/.ask.json"
  [ "$(server_post /api/brief/settings "$EVIDENCE/.ask.json" "$EVIDENCE/.ask.answer")" = 200 ] ||
    fail "Settings would not take $2: $(tr -d '\n' <"$EVIDENCE/.ask.answer" | cut -c1-200)"
}
server_has_job() { # <name> <jobs file>
  [ -n "$(server_job_id "$1" "$2")" ]
}

act() {
  fresh_evidence
  install_paths
  need_node
  phase 'the server, its Telegram, its stand-ins'
  server_install
  tls_in_server
  server_telegram_setup without-ai
  server_remember_gateway
  printf '{"goal":"Sleep eight hours a night","timezone":"Etc/UTC","delivery":"telegram","brief_at":"07:00","language":"de"}\n' >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/setup.json")" = 200 ] ||
    fail "the installed notebook would not set up for the scenario: $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-300)"
  server_wait_setup_brief "$EVIDENCE/setup.json"
  server_settle_gateway
  start_stand_ins
  printf '{"url":"http://127.0.0.1:%s/v1","key":"stand-in","model":"stand-in","routines":true}\n' "$AI_PORT" >"$EVIDENCE/.provider.json"
  [ "$(server_post /api/provider "$EVIDENCE/.provider.json" "$EVIDENCE/.provider.answer")" = 200 ] ||
    fail "Settings on the server refused the AI stand-in: $(tr -d '\n' <"$EVIDENCE/.provider.answer" | cut -c1-200)"
  cp "$HERE/../notebook/core/brief-words.json" "$EVIDENCE/words.json" 2>/dev/null ||
    fail 'the stage has no notebook/core/brief-words.json to keep'
  settings_say "{\"op\":\"calendar-add\",\"label\":\"Arbeit\",\"url\":\"https://localhost:$SOURCES_PORT/arbeit.ics\"}" 'the calendar Arbeit'
  settings_say "{\"op\":\"calendar-add\",\"label\":\"Familie\",\"url\":\"https://localhost:$SOURCES_PORT/familie.ics\"}" 'the calendar Familie'
  server_table jobs "$EVIDENCE/jobs-before.json"
  # The first setup made the brief at 07:00 in German (setUpBrief), as a person's setup does; its collection,
  # delivery check and the evening check come with it. Nothing here makes up for a setup that did not.
  for name in "$BRIEF" "$COLLECT" "$DELIVERY_CHECK" "$EVENING_CHECK"; do
    server_has_job "$name" "$EVIDENCE/jobs-before.json" || fail "the installed server has no routine called \"$name\" (setup answered: $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-300); it has: $(grep -o '"title": *"[^"]*"' "$EVIDENCE/jobs-before.json" | cut -d'"' -f4 | tr '\n' ',' | cut -c1-300))"
  done
  server_pause_all_jobs
  keep_telegram start

  phase 'A: a source down and an expired sign-in'
  in_scene touch "$SCENE/mail/reject-auth"
  write_sources broken
  server_run_job a-collect "$COLLECT" 900 "$ANY_END"
  in_scene sh -c 'cat "$GODSPEED_WORKSPACE/.godspeed/brief-items/status.json"' >"$EVIDENCE/collection-status-a.json" ||
    fail 'the collection left no status of its sources'
  sleep 3   # the stand-in writes what it was asked once a second
  keep_mail a-collect
  keep_mail a-brief
  server_run_job a-brief "$BRIEF" 1800 "$ANY_END"
  keep_telegram a-brief
  keep_brief_as_kept a
  server_run_job a-check "$EVENING_CHECK" 600 "$ANY_END"
  keep_telegram a-check

  phase 'B: the AI account out of credit'
  new_morning
  set_ai_mode no-credit
  server_run_job b-brief "$BRIEF" 1800 "$ANY_END"
  "$NODE" -e 'process.stdout.write(JSON.stringify({b_brief_end:Number(process.argv[1])})+"\n")' "$(now_ms)" >"$EVIDENCE/marks.json"
  keep_telegram b-brief
  keep_brief_as_kept b
  set_ai_mode ok
  # What the routines sent so far is theirs; the chat helper counts only what answers its own message.
  server_telegram_mark routines-so-far
  "$NODE" -e 'const f=process.argv[1],m=JSON.parse(require("fs").readFileSync(f,"utf8"));m.b_say_at=Number(process.argv[2]);require("fs").writeFileSync(f,JSON.stringify(m)+"\n")' "$EVIDENCE/marks.json" "$(now_ms)"
  server_telegram_say hallo 'Hallo'
  server_telegram_say danke 'Danke'
  keep_telegram b-chat

  phase 'C: a bot the owner blocked'
  new_morning
  # The same day's brief with the same words is never sent twice (briefing.mjs, the notification key), so this
  # round's brief must read something else: the calendars and the mailbox answer again before it is written.
  write_sources good
  in_scene rm -f "$SCENE/mail/reject-auth"
  server_run_job c-collect "$COLLECT" 900 "$ANY_END"
  sleep 3
  keep_mail c-collect
  printf '{"method":"sendMessage","chat":%s,"times":2,"code":403,"description":"Forbidden: bot was blocked by the user"}\n' "$SERVER_TELEGRAM_OWNER" |
    in_server sh -c "cat >$REFUSE_FILE" || fail 'the Telegram stand-in could not be told to refuse the owner'
  keep_mail c-brief
  server_run_job c-brief "$BRIEF" 1800 "$ANY_END"
  keep_telegram c-brief
  keep_brief_as_kept c-brief
  # Hermes settles a queued delivery to delivery_failed a moment after the run; the check reads only the settled one.
  wait_for 180 'Hermes to record the brief as not delivered' brief_delivery_settled || :
  keep_hermes_jobs c-brief
  for minutes in 11 31 41; do
    move_brief_last_run "$minutes"
    server_run_job "c-$minutes" "$DELIVERY_CHECK" 600 "$ANY_END"
    keep_telegram "c-$minutes"
    keep_hermes_jobs "c-$minutes"
  done
  keep_brief_as_kept c-41
  keep_day_file c-41
  in_server rm -f "$REFUSE_FILE"

  in_scene cat "$SCENE/ai-log.jsonl" >"$EVIDENCE/ai-log.jsonl" 2>/dev/null || : >"$EVIDENCE/ai-log.jsonl"
  in_scene cat "$SCENE/sources-requests.jsonl" >"$EVIDENCE/sources-requests.jsonl" 2>/dev/null || : >"$EVIDENCE/sources-requests.jsonl"
  server_telegram_mark routines-last
  server_telegram_snapshot
  rm -f "$EVIDENCE"/.[a-z]*
}

# ------------------------------------------------------------------------------ what it judges
CHECK_NODE='
const fs=require("fs"),path=require("path");
const folder=process.argv[1],owner=Number(process.argv[2]);
const read=name=>fs.readFileSync(path.join(folder,name),"utf8");
const json=name=>JSON.parse(read(name));
const wrong=(round,what)=>{console.error(round+": "+what);process.exit(1)};
const words=json("words.json");
const word=(key,lang="de")=>{const w=(words[key]&&words[key][lang])??(words[lang]&&words[lang][key]);
 if(typeof w!=="string"||!w.trim())wrong("words.json","it has no German text for "+key);return w;};
const fold=text=>String(text||"").replace(/\r\n?/g,"\n").replace(/[*_~`]/g,"").replace(/[ \t]+/g," ").replace(/\s*\n\s*/g,"\n").trim();
const flat=text=>fold(text).replace(/\s+/g," ");
// a prewritten sentence as a pattern: its {placeholders} match any text
const pattern=template=>new RegExp(flat(template).split(/\{[A-Za-z0-9_.-]+\}/).map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join(".+?"),"s");
const ownerSends=r=>(r.sent||[]).filter(m=>Number(m.chat_id)===owner);
const attempts=r=>(r.requests||[]).filter(q=>q.method==="sendMessage"&&Number(q.chat_id)===owner).length;
const fresh=(after,before)=>ownerSends(after).slice(ownerSends(before).length).map(m=>fold(m.text));
const kept=name=>{const d=json(name);return d&&d.data!==undefined?d.data:d;};
const KINDS=["not-connected","refused","unreachable","not-a-calendar","not-supported","timeout","failed"];

// ---- round A
{
 const R="round A (a source down and an expired sign-in)";
 const got=fresh(json("tg-a-brief.json"),json("tg-start.json"));
 if(!got.length)wrong(R,"the owner received no brief, so a source that failed looks like a quiet morning");
 const brief=got[got.length-1];
 const lines=brief.split("\n").map(l=>l.trim()).filter(Boolean);
 const last=lines[lines.length-1];
 const prefix=key=>word(key).split("{list}")[0].trim();
 const read_=prefix("closing.read"),notRead=prefix("closing.not-read");
 if(!last.startsWith(read_)&&!last.startsWith(notRead))wrong(R,"the brief does not end with the closing line (its last line is: "+last.slice(0,160)+")");
 const at=last.indexOf(notRead);
 if(at<0)wrong(R,"the closing line has no \""+notRead+"\" part, though Gmail and two calendars were not read: "+last.slice(0,200));
 const readPart=last.startsWith(read_)?last.slice(0,at):"",notPart=last.slice(at+notRead.length);
 const names=["Gmail","Arbeit","Familie"];
 for(const n of names)if(readPart.includes(n))wrong(R,n+" stands after \""+read_+"\" in the closing line though it could not be read: "+last.slice(0,200));
 const where=names.map(n=>[n,notPart.indexOf(n)]);
 for(const [n,i] of where)if(i<0)wrong(R,n+" is missing after \""+notRead+"\" in the closing line: "+last.slice(0,200));
 const sorted=[...where].sort((a,b)=>a[1]-b[1]);
 // Each source has a reason its own failure can produce; the general words for not read today do not count.
 const allowed={Gmail:["not-connected","refused"],Arbeit:["not-a-calendar","failed","refused"],Familie:["unreachable","timeout","failed"]};
 sorted.forEach(([n,i],k)=>{
  const part=notPart.slice(i,k+1<sorted.length?sorted[k+1][1]:undefined);
  if(!allowed[n].map(kind=>pattern(word("closing.reason."+kind))).some(re=>re.test(flat(part))))wrong(R,n+" stands after \""+notRead+"\" without a reason its failure can have ("+allowed[n].join(", ")+"): "+part.slice(0,160));
 });
 const checks=fresh(json("tg-a-check.json"),json("tg-a-brief.json"));
 if(checks.length!==1)wrong(R,"the connection check sent "+checks.length+" messages, not one");
 for(const n of ["Gmail","Arbeit"])if(!checks[0].includes(n))wrong(R,"the connection check message does not name "+n+": "+checks[0].slice(0,200));
 {const st=json("collection-status-a.json"),text=JSON.stringify(st);if(!/"ok"\s*:\s*false/.test(text))wrong(R,"the collection\x27s status shows no source that failed: "+text.slice(0,200));}
 const keptA=kept("kept-a.json");
 if(!keptA||!String(keptA.text||"").trim())wrong(R,"the brief as kept holds no text");
}
// ---- round B
{
 const R="round B (the AI account out of credit)";
 const got=fresh(json("tg-b-brief.json"),json("tg-a-check.json"));
 if(!got.length)wrong(R,"Telegram received nothing, so a brief that could not be written looks like a quiet morning");
 const day=kept("kept-b.json");
 const marks=json("marks.json");
 const calls=read("ai-log.jsonl").split("\n").filter(Boolean).map(l=>JSON.parse(l));
 const hallo=calls.find(c=>c.t>marks.b_brief_end&&String(c.message).includes("Hallo"));
 if(!hallo)wrong(R,"the AI stand-in received no request for \"Hallo\", so the chat was never asked");
 const between=calls.filter(c=>c.t>marks.b_brief_end&&c.t<marks.b_say_at);
 if(between.length)wrong(R,"the AI stand-in received "+between.length+" call(s) after the refused brief and before \"Hallo\": "+String(between[0].message).slice(0,120));
 const danke=calls.find(c=>c.t>hallo.t&&String(c.message).includes("Danke"));
 if(!danke)wrong(R,"the AI stand-in received no request for \"Danke\"");
 const has=key=>{const w=(words[key]&&words[key].de)??(words.de&&words.de[key]);return typeof w==="string"&&w.trim()?w:null;};
 const current=has("connection.ai-credit");
 if(current||has("without-ai.ai-credit")){
  const errors=Object.keys(words).flatMap(key=>{
   if(current&&/^(failure|without-ai)\./.test(key))return Object.values(words[key]).map(phrase=>[key,pattern(phrase)]);
   if(!current&&key.startsWith("failure.")&&key!=="failure.delivery-unconfirmed"&&has(key))return [[key,pattern(word(key))]];
   return [];
  });
  const errorIn=text=>{const said=flat(text),found=errors.find(([,re])=>re.test(said));if(found)return found[0];
   return ["could not be written","konnte nicht geschrieben","checks","refused","repair item"].find(w=>said.toLowerCase().includes(w))||null;};
  if(got.length!==1)wrong(R,"Telegram received "+got.length+" messages, not only the brief");
  const text=flat(got[0]||"");
  if(!current){
   const opening=[pattern(word("without-ai.ai-credit")),...(has("without-ai.ai-credit-unnamed")?[pattern(word("without-ai.ai-credit-unnamed"))]:[])];
   if(!opening.some(re=>text.search(re)===0))wrong(R,"the brief does not open with the sentence on adding credit (without-ai.ai-credit): "+text.slice(0,200));
  }
  if(!fold(got[0]||"").split("\n").some(line=>line.startsWith(word("next.label"))))wrong(R,"the brief built without the AI has no \""+word("next.label")+"\" line: "+text.slice(0,200));
  const error=errorIn(got[0]||"");
  if(error)wrong(R,"the brief carries an error sentence ("+error+"): "+text.slice(0,200));
  if(!day||day.failed===true)wrong(R,"the day\x27s record says the brief failed, though a brief went out");
  for(const [name,call] of [["Hallo",hallo],["Danke",danke]]){const found=errorIn(call.message);if(found)wrong(R,"the AI\x27s request for \""+name+"\" carries an error sentence ("+found+")");}
 }else{
  // A stage before 20 December 2026 told the failure in one prewritten sentence.
  const named=pattern(word("failure.ai-credit")),unnamed=pattern(word("failure.ai-credit-unnamed"));
  const sentence={test:t=>named.test(t)||unnamed.test(t)};
  if(got.length!==1)wrong(R,"Telegram received "+got.length+" messages, not only the failure sentence");
  if(!sentence.test(flat(got[0])))wrong(R,"the message Telegram received is not the prewritten sentence \"failure.ai-credit\": "+got[0].slice(0,200));
  if(!day||day.failed!==true)wrong(R,"the day\x27s record does not say failed: true");
  if(!sentence.test(flat(hallo.message)))wrong(R,"the AI\x27s request for \"Hallo\" does not carry the failure sentence");
  if(sentence.test(flat(danke.message)))wrong(R,"the AI\x27s request for \"Danke\" still carries the failure sentence");
 }
}
// ---- round C
{
 const R="round C (a bot the owner blocked)";
 const jobOf=name=>{const d=json(name),jobs=Array.isArray(d)?d:d.jobs;return (jobs||[]).find(j=>j&&j.name==="Morning brief");};
 const job=jobOf("hermes-jobs-c-brief.json");
 if(!job)wrong(R,"Hermes\x27 list of jobs holds no brief job");
 if(!(job.last_status==="delivery_failed"||String(job.last_delivery_error||"").trim()))
  wrong(R,"Hermes did not record the brief\x27s delivery as failed (last_status: "+job.last_status+")");
 const before=json("tg-b-chat.json"),brief=json("tg-c-brief.json"),r11=json("tg-c-11.json"),r31=json("tg-c-31.json"),r41=json("tg-c-41.json");
 if((brief.refused||[]).length<1)wrong(R,"the Telegram stand-in refused no send, so the delivery never failed");
 const first=attempts(brief)-attempts(before);
 if(first<1)wrong(R,"the brief was not sent to the owner at all");
 const a=[attempts(brief),attempts(r11),attempts(r31),attempts(r41)];
 const sentBrief=kept("kept-c-brief.json"),keptEnd=kept("kept-c-41.json");
 if(!String(sentBrief?.text||"").trim()||keptEnd?.text!==sentBrief.text)
  wrong(R,"the original saved brief must stay available after the check");
 const dayFile=json("day-file-c-41.json"),tries=Array.isArray(dayFile.resends)?dayFile.resends:[];
 if(words["failure.delivery-unconfirmed"]||words.de?.["failure.delivery-unconfirmed"]){
  if(a.some(n=>n!==a[0]))wrong(R,"the delivery checker attempted to send the brief");
  if(fresh(r41,brief).length)wrong(R,"a message arrived after the delivery checker ran");
  if(keptEnd.notice!==word("failure.delivery-unconfirmed"))wrong(R,"the saved brief has no notice that delivery was unconfirmed");
  if(tries.length)wrong(R,"the delivery checker recorded its own resend");
 }else{
 if(a[1]-a[0]===0)wrong(R,"no resend after the 11-minute step");
 if(a[1]-a[0]>1)wrong(R,"more than one resend after the 11-minute step ("+(a[1]-a[0])+")");
 if(a[2]-a[1]===0)wrong(R,"no second resend after the 31-minute step");
 if(a[2]-a[1]>1)wrong(R,"more than one resend after the 31-minute step ("+(a[2]-a[1])+")");
 if(a[3]-a[2]>0)wrong(R,"the brief was sent again after the 41-minute step: a third resend ("+(a[3]-a[2])+")");
 if((r11.refused||[]).length!==2)wrong(R,"the first resend was not the second refused send ("+(r11.refused||[]).length+" refused in all)");
 if(ownerSends(r11).length!==ownerSends(brief).length)wrong(R,"a brief arrived after the 11-minute step though the bot was still blocked");
 const accepted=fresh(r31,r11);
 const startOf=flat(String(sentBrief&&sentBrief.text||"")).slice(0,40);
 if(accepted.length!==1)wrong(R,"the second resend was not accepted ("+accepted.length+" new messages after the 31-minute step)");
 if(accepted.length===1&&(!startOf||!flat(accepted[0]).includes(startOf)))wrong(R,"the message that was sent again is not the brief that was written: "+accepted[0].slice(0,160));
 if((r31.refused||[]).length!==2)wrong(R,"the second resend was refused too");
 if(tries.length!==2)wrong(R,"the day\x27s record lists "+tries.length+" resends, not two");
 if(tries[1].ok!==true)wrong(R,"the day\x27s record does not say the second resend was accepted");
 }
}
// ---- the mail tool reached the mailbox stand-in, never Gmail
{
 const R="the mailbox";
 for(const w of ["a-collect","a-brief","c-collect","c-brief"]){
  const line=read("mail-server-"+w+".txt");
  if(/gmail\.com/i.test(line))wrong(R,"the mail account\x27s settings name Gmail itself when "+w+" ran ("+line.trim().slice(0,120)+")");
  if(!/127\.0\.0\.1/.test(line))wrong(R,"the mail account\x27s settings do not name 127.0.0.1 when "+w+" ran ("+line.trim().slice(0,120)+")");
 }
 const a=json("mail-commands-a-collect.json"),c=json("mail-commands-c-collect.json");
 if(!a.some(x=>/^(LOGIN|AUTHENTICATE)/.test(x)))wrong(R,"the mailbox stand-in saw no sign-in during round A\x27s collection, so Gmail was not refused by it");
 if(a.some(x=>/(SELECT|FETCH|SEARCH)/.test(x)))wrong(R,"the mailbox stand-in refused the sign-in but was still asked to read in round A: "+a.find(x=>/(SELECT|FETCH|SEARCH)/.test(x)));
 if(c.length<=a.length||!c.slice(a.length).some(x=>/(SELECT|FETCH|SEARCH)/.test(x)))wrong(R,"the mailbox stand-in was not asked to read anything in round C\x27s collection");
}
console.log("ok");
'

check() { # <evidence folder>
  local folder=$1 reason
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of failed briefs"
  need_node
  kept_all "$folder" 'what the failed briefs left' words.json marks.json ai-log.jsonl collection-status-a.json \
    mail-server-a-collect.txt mail-server-a-brief.txt mail-server-c-collect.txt mail-server-c-brief.txt mail-commands-a-collect.json mail-commands-c-collect.json \
    tg-start.json tg-a-brief.json tg-a-check.json tg-b-brief.json tg-b-chat.json tg-c-brief.json tg-c-11.json tg-c-31.json tg-c-41.json \
    kept-a.json kept-b.json kept-c-brief.json kept-c-41.json day-file-c-41.json hermes-jobs-c-brief.json
  if ! reason=$("$NODE" -e "$CHECK_NODE" "$folder" "${SERVER_TELEGRAM_OWNER:-31415}" 2>&1 >/dev/null); then
    fail "$reason"
  fi
  pass "missing sources were named, an AI out of credit still brought one real brief and no error sentence, and the saved brief stayed available when Telegram refused delivery"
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
