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
# connected through Settings (/api/provider); no key is needed. Each morning one collected item with
# an invented address (example.invalid) that holds [decide] is put in the brief's own folder of
# collected items, so the brief has a source list and options whatever the writer does, and the labels
# the program writes for them can be judged.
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

# The brief's job in the notebook: its id, found by its name, or made once the way Settings makes it.
brief_job_id() { # prints the id
  local jobs=$EVIDENCE/.jobs.json id
  server_table jobs "$jobs"
  id=$(server_job_id 'Morning brief' "$jobs")
  if [ -z "$id" ]; then
    printf '{"kind":"morning-brief","interval_ms":86400000}' >"$EVIDENCE/.brief-add.json"
    [ "$(server_post /api/jobs/add "$EVIDENCE/.brief-add.json" "$EVIDENCE/.brief-added.json")" = 200 ] ||
      fail "the server would not make its morning brief: $(tr -d '\n' <"$EVIDENCE/.brief-added.json" | cut -c1-200)"
    id=$(json_value "$EVIDENCE/.brief-added.json" data.id) && [ -n "$id" ] ||
      fail 'the server made its morning brief but named no routine'
  fi
  printf '%s' "$id"
}

# What the brief reads this morning: one collected item with a link, which holds [decide].
seed_the_morning() { # <zone>
  in_server_as_hermes env ZONE="$1" node -e '
const fs=require("fs"),path=require("path");
const zone=process.env.ZONE,day=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const dir=path.join(process.env.GODSPEED_WORKSPACE,".godspeed","brief-items","scenario-notes");
fs.mkdirSync(dir,{recursive:true,mode:0o700});
const item={id:"scenario-six-cities-"+day,source:"scenario-notes",kind:"feed",at:new Date().toISOString(),from:"Atlas Weekly",
 what:"[decide] Atlas or River for the autumn plan: Atlas ships sooner and River costs less.",link:"https://news.example.invalid/atlas-or-river",note:""};
fs.writeFileSync(path.join(dir,day+".jsonl"),JSON.stringify(item)+"\n",{mode:0o600});
' || fail 'the morning'"'"'s collected item could not be put in the server'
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
const open=(table["closing.read"]||{})[lang];if(!open)process.exit(2);
const last=t=>String(t).split("\n").map(l=>l.trim()).filter(Boolean).pop()||"";
process.exit(JSON.parse(fs.readFileSync(messages,"utf8")).some(m=>last(m.text).startsWith(open))?0:1);
'

one_city() { # <id> <name> <zone> <language>
  local id=$1 name=$2 zone=$3 lang=$4 job minute time at start
  phase "$name: $zone, the brief in $lang"
  server_remember_gateway
  printf '{"goal":"Sleep eight hours a night","timezone":%s,"delivery":"telegram"}\n' "$(quoted_json "$zone")" >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/.setup-answer.json")" = 200 ] ||
    fail "the installed notebook would not take the time zone of $name: $(tr -d '\n' <"$EVIDENCE/.setup-answer.json" | cut -c1-200)"
  server_pause_all_jobs
  server_settle_gateway
  printf '{"operation":"language","language":%s}\n' "$(quoted_json "$lang")" >"$EVIDENCE/.language.json"
  [ "$(server_post /api/brief/settings "$EVIDENCE/.language.json" "$EVIDENCE/.language-answer.json")" = 200 ] ||
    fail "Settings would not set the brief's language to $lang for $name: $(tr -d '\n' <"$EVIDENCE/.language-answer.json" | cut -c1-200)"
  seed_the_morning "$zone"
  job=$(brief_job_id)
  minute=$(the_minute_ahead "$zone")
  time=$("$NODE" -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).time' <<<"$minute")
  at=$("$NODE" -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).at_epoch' <<<"$minute")
  start=$("$NODE" -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).now' <<<"$minute")
  printf '{"id":%s,"paused":false,"calendar":{"time":%s}}\n' "$(quoted_json "$job")" "$(quoted_json "$time")" >"$EVIDENCE/.job-update.json"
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
  server_pause_job "$job" "brief-$id"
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
  while IFS='|' read -r id name zone lang; do
    [ -n "$id" ] || continue
    one_city "$id" "$name" "$zone" "$lang"
  done <<<"$CITIES"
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
  if(!JSON.stringify(job).includes(set.time)&&!cron.test(JSON.stringify(job)))say(`the brief's job does not say it runs at ${set.time}`);
  // 2. exactly one brief, at most 3 minutes after the set minute
  const open=word('closing.read',c.lang);
  if(!open)say(`the words table has no "closing.read" in ${c.lang}`);
  // A brief is the message that is the kept brief, or one that ends with the closing line.
  const briefs=messages.filter(m=>(kept&&shown(m.text)===shown(kept))||lines(m.text).pop()?.startsWith(open));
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
  const last=lines(kept).pop()||'';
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
