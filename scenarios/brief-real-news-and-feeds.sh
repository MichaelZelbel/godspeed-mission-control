#!/usr/bin/env bash
# PROVING SCENARIO (2.0.0-beta.44): the morning brief's world part, on the real outside services. One
# Docker server is installed, its Telegram is the stand-in, the real AI is connected with the
# scenario's capped key. Two areas are saved the way Settings saves them, "Personal AI" and
# "VRChat", with two real feeds (ITmedia AI+ in Japanese, etnews in Korean) and five real searches
# (Hermes's own keyless web search) confirmed under them. The collection runs once. Then, for each
# language of the run, the brief's language is set and the brief runs by hand, and the brief as kept
# is read right after each run.
#
# The only real services are the two feeds, Hermes's web search and the scenario's AI key. A search
# the search services refuse (likelier from GitHub's machines than at home) does not fail this
# scenario when the brief's closing line names it: saying so is the brief's job.
#
# The languages: English, Japanese and Korean, or all 13 when GODSPEED_SCENARIO_BRIEF_LANGUAGES is
# "all" (the workflow sets that when it proves a candidate's stage), or a comma list for a hand run.
#
# What the acting part keeps in the evidence folder:
#   languages.txt      the languages of the run, one per line
#   status.json        the collection's per-source status (.godspeed/brief-items/status.json)
#   brief-items/       the collected items (one folder per source, one file per day)
#   settings.json      what the brief's settings route answered after the sources were confirmed
#   confirm-*.json     what each confirm answered
#   brief-<lang>.txt   the brief as kept right after that language's run
#   brief-record-<lang>.json  that day's record in the brief's own folder (assistant-state/briefs), without
#                      its copy of what the writer was given: the brief, whether it failed, and its drafts
#                      (the refused draft, the sentences cut and the checks' reasons in words), so a brief
#                      that fell back to its short form can be read for why (#1533); fictional data only
#   words.json         the stage's notebook/core/brief-words.json
#   limits.json        briefLimit of every language, from the stage's notebook/core/brief-words.mjs
#   lengths.json       per language: the brief's words and characters without its Sources list
#                      (the release step reads the Japanese one to set the Japanese limit)
SCENARIO=brief-real-news-and-feeds
# shellcheck source=scenarios/scenario-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/scenario-lib.sh"
# shellcheck source=scenarios/server-lib.sh
. "$HERE/server-lib.sh"
scenario_arguments "$@"

BRIEF='Morning brief'
COLLECT='Brief collection'
ALL_LANGUAGES='en es pt fr de it nl hi ja ko id tr ar'
GOAL='Follow the news about personal AI and VRChat.'
CURRENT_STEP='fresh Docker server installation'
WORKSPACE=/opt/data/full-candidate/workspace

# The two areas, the two feeds and the five searches. One line each: area, kind, language, address
# or phrase. Both the acting and the judging part read this list.
AREAS='Personal AI|a personal AI product, and being heard on the subject|en ja ko
VRChat|a coaching business for people who meet in VRChat|en ja'
SOURCES='Personal AI|feed|ja|https://rss.itmedia.co.jp/rss/2.0/aiplus.xml
Personal AI|feed|ko|https://rss.etnews.com/Section901.xml
Personal AI|search|en|personal AI assistant
Personal AI|search|ja|パーソナルAI アシスタント
Personal AI|search|ko|개인 AI 비서
VRChat|search|en|VRChat
VRChat|search|ja|VRChat ニュース'

fail() {
  if [ "${CHECK_ONLY:-no}" = no ] && [ -n "${EVIDENCE:-}" ]; then
    printf 'FAIL %s: %s: %s\n' "$SCENARIO" "$CURRENT_STEP" "$*" | tee -a "$EVIDENCE/steps.tsv" >&2
  fi
  verdict "FAIL $SCENARIO: $*"
  exit 1
}
step_passed() { # <name>
  printf 'PASS %s: %s\n' "$SCENARIO" "$1" | tee -a "$EVIDENCE/steps.tsv" >&2
}
brief_phase() { # <step name>
  CURRENT_STEP=$1
  phase "$1"
}

# The languages of this run, one per line.
run_languages() {
  case ${GODSPEED_SCENARIO_BRIEF_LANGUAGES:-} in
    all) printf '%s\n' $ALL_LANGUAGES ;;
    '') printf 'en\nja\nko\n' ;;
    *) printf '%s\n' "${GODSPEED_SCENARIO_BRIEF_LANGUAGES//,/ }" | tr ' ' '\n' | grep . ;;
  esac
}

# A brief's measure: its words and characters without its Sources list. The list is the Sources label
# and the numbered lines under it ("[1] ..."), the reply hint and the closing line, as the product
# leaves them out of its limit. Used by the acting part (lengths.json) and the judging part (the limit), the same way.
# shellcheck disable=SC2016  # JavaScript
MEASURE='
const sourcesLabel=(words,lang)=>{const w=(words["label.sources"]||{});return String(w[lang]||w.en||"Sources").replace(/[:：]\s*$/,"")};
const split=(text,label)=>{
 const lines=String(text).replace(/\r\n?/g,"\n").split("\n");
 const at=lines.findIndex(l=>l.trim().replace(/[:：]\s*$/,"")===label||l.trim().startsWith(label+":")||l.trim().startsWith(label+"："));
 if(at<0)return {body:lines,list:[],hasList:false};
 let end=at+1;
 while(end<lines.length&&(lines[end].trim()===""||/^\s*\[\d+\]/.test(lines[end])))end++;
 return {body:[...lines.slice(0,at),...lines.slice(end)],list:lines.slice(at,end),hasList:true};
};
// The product holds the limit against the body of the brief: the Sources list, the reply hint and
// the closing line of the program come after it and are not counted.
const programLines=(words,lang)=>["closing.read","closing.not-read","label.reply-hint"].map(k=>String((words[k]||{})[lang]||"").split("{list}")[0].trim()).filter(Boolean);
const measure=(text,label,own=[])=>{
 const body=split(text,label).body.filter(l=>!own.some(p=>l.trim().startsWith(p))).join("\n").trim();
 return {words:body.split(/\s+/).filter(Boolean).length,chars:[...body].length};
};
'

# ------------------------------------------------------------------------------ the acting part
server_get_code() { # <path> <file>
  local code
  code=$(in_server curl -sS -o /tmp/answer -w '%{http_code}' --max-time 300 "http://127.0.0.1:$INGEST_PORT$1" 2>"$2.err") || true
  in_server cat /tmp/answer >"$2" 2>/dev/null || : >"$2"
  printf '%s' "$code"
}
# One operation of the brief's settings, as Settings sends it.
brief_setting() { # <body JSON> <answer file> <what it is for>
  printf '%s\n' "$1" >"$EVIDENCE/.setting.json"
  [ "$(server_post /api/brief/settings "$EVIDENCE/.setting.json" "$2")" = 200 ] ||
    fail "the notebook's brief settings refused $3: $(tr -d '\n' <"$2" | cut -c1-200)"
}
# The id the settings answered for an area it saved (the object that carries the area's name).
# shellcheck disable=SC2016  # JavaScript
AREA_ID='
const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")),name=process.argv[2];
const walk=v=>{if(Array.isArray(v)){for(const x of v){const r=walk(x);if(r)return r}return ""}
 if(v&&typeof v==="object"){if(v.name===name&&typeof v.id==="string")return v.id;for(const x of Object.values(v)){const r=walk(x);if(r)return r}}return ""};
process.stdout.write(walk(d)||(d.area&&d.area.id)||(d.data&&d.data.id)||d.id||"");
'
# shellcheck disable=SC2016  # JavaScript
SENT_TEXT='
const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
const t=d.text??d.data?.text??d.brief?.text??d.data?.brief?.text??"";
process.stdout.write(String(t));
'
# The day's record in the brief's own folder (notebook/core/brief-sent.mjs), less its evidence (the whole
# view the writer was given, which is not needed to read a refusal). The receipts and the repair item keep
# only hashes and kinds of the checks' reasons; this record keeps them in words. A record that cannot be
# read is said, never a failure of the scenario: it is there to explain a run, not to judge it.
# shellcheck disable=SC2016  # JavaScript
RECORD_KEPT='
const fs=require("fs"),[from,to]=process.argv.slice(1),r=JSON.parse(fs.readFileSync(from,"utf8")),d=r.drafts||{};
if(typeof r.text!=="string")throw Error("the record holds no brief");
fs.writeFileSync(to,JSON.stringify({day:r.day,created_at:r.created_at,failed:r.failed===true,failure:r.failure||null,text:r.text,
 drafts:{rejected:d.rejected??null,cut:Array.isArray(d.cut)?d.cut:[],reasons:Array.isArray(d.reasons)?d.reasons:[]}},null,1)+"\n");
'
keep_brief_record() { # <lang>
  local day
  day=$("$NODE" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")),v=String(d.day??d.data?.day??"");process.stdout.write(/^\d{4}-\d{2}-\d{2}$/.test(v)?v:"")' "$EVIDENCE/sent-$1.json") || day=
  if [ -n "$day" ] && in_server_as_hermes cat "$WORKSPACE/assistant-state/briefs/$day.json" >"$EVIDENCE/.record-$1.json" 2>/dev/null &&
    "$NODE" -e "$RECORD_KEPT" "$EVIDENCE/.record-$1.json" "$EVIDENCE/brief-record-$1.json"; then
    return 0
  fi
  say "$1: the brief's own record of the day could not be kept, so its drafts and the checks' reasons are not in this run's evidence"
}
brief_job_id() { # <job name>
  server_table jobs "$EVIDENCE/.jobs.json"
  server_job_id "$1" "$EVIDENCE/.jobs.json"
}
# free-first.sh runs this scenario a second time on the same machine when the free model's try did
# not pass, and the first try's server (its areas, items, briefs and Telegram state) would still be
# there. Take it away, with its volumes, so the paid try starts from nothing.
server_start_clean() {
  [ -d "$SERVER_DIR" ] || return 0
  say "A server from an earlier try is taken away first: $SERVER_DIR"
  server_compose down -v --remove-orphans >&2 || true
  sudo rm -rf "$SERVER_DIR" || fail "the server of an earlier try could not be removed"
}
act() {
  local area stake langs id n=0 row lang chosen ref
  local -a area_rows languages
  fresh_evidence
  install_paths
  need_node
  server_start_clean
  brief_phase 'fresh Docker server installed the frozen stage'
  server_install
  step_passed 'fresh Docker server installed the frozen stage'
  server_connects_the_model
  step_passed 'the real AI connected with the scenario key'
  brief_phase 'fictional bot connects through the installed Docker Telegram setup'
  server_telegram_setup
  step_passed 'fictional bot reached the installed Telegram gateway'
  brief_phase 'the installed notebook is set up and every routine paused'
  server_remember_gateway
  # The setup a person does: the goal, the zone, and the brief's hour and language (brief_at, language),
  # which makes the morning brief and, beside it, its collection routine, as the installers do.
  printf '{"goal":%s,"timezone":"Etc/UTC","delivery":"telegram","brief_at":"07:00","language":"en"}\n' "$(quoted_json "$GOAL")" >"$EVIDENCE/.setup.json"
  [ "$(server_post /api/setup "$EVIDENCE/.setup.json" "$EVIDENCE/setup.json")" = 200 ] ||
    fail "the installed notebook would not take its setup: $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-200)"
  # Setting the brief up also writes the first brief at once; it must be over before the routines are
  # paused and run by hand, or it would meet the first run.
  if grep -Eq '"sent"[[:space:]]*:[[:space:]]*true' "$EVIDENCE/setup.json"; then
    # shellcheck disable=SC2317,SC2329  # asked by wait_for
    first_brief_over() { server_table jobs "$EVIDENCE/.jobs.json" 2>/dev/null && "$NODE" -e 'const fs=require("fs"),d=JSON.parse(fs.readFileSync(process.argv[1],"utf8")),rows=Array.isArray(d)?d:d.data||[],j=rows.find(v=>v&&(v.name===process.argv[2]||v.title===process.argv[2]));process.exit(j&&j.last_run_at?0:1)' "$EVIDENCE/.jobs.json" "$BRIEF"; }
    wait_for 900 'the first brief the setup wrote at once to be over' first_brief_over ||
      fail 'the first brief the setup wrote at once did not finish within 900 s'
  fi
  server_pause_all_jobs
  server_settle_gateway
  [ -n "$(brief_job_id "$BRIEF")" ] ||
    fail "the setup with the brief's hour made no routine called \"$BRIEF\": $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-300)"
  [ -n "$(brief_job_id "$COLLECT")" ] ||
    fail "the setup with the brief's hour made no routine called \"$COLLECT\" (a product fault, the setup answered: $(tr -d '\n' <"$EVIDENCE/setup.json" | cut -c1-300))"
  step_passed 'the installed notebook is set up and every routine paused'

  brief_phase 'the two areas and their feeds and searches are saved and confirmed'
  mapfile -t area_rows <<<"$AREAS"
  for row in "${area_rows[@]}"; do
    IFS='|' read -r area stake langs <<<"$row"
    [ -n "$area" ] || continue
    n=$((n + 1))
    brief_setting "$("$NODE" -e 'const [name,stake,langs]=process.argv.slice(1);process.stdout.write(JSON.stringify({op:"area-save",area:{name,stake,languages:langs.split(" ")}}))' "$area" "$stake" "$langs")" \
      "$EVIDENCE/area-$n.json" "the area \"$area\""
    id=$("$NODE" -e "$AREA_ID" "$EVIDENCE/area-$n.json" "$area")
    [ -n "$id" ] || fail "the brief's settings saved the area \"$area\" and named no id for it: $(tr -d '\n' <"$EVIDENCE/area-$n.json" | cut -c1-200)"
    chosen=$(printf '%s\n' "$SOURCES" | "$NODE" -e '
const area=process.argv[1],rows=require("fs").readFileSync(0,"utf8").split("\n").filter(Boolean).map(l=>l.split("|"));
process.stdout.write(JSON.stringify(rows.filter(r=>r[0]===area).map(([,kind,lang,what])=>kind==="feed"?{kind,lang,url:what}:{kind,lang,query:what})));
' "$area")
    brief_setting "$("$NODE" -e 'process.stdout.write(JSON.stringify({op:"confirm",area:process.argv[1],sources:JSON.parse(process.argv[2])}))' "$id" "$chosen")" \
      "$EVIDENCE/confirm-$n.json" "the sources of the area \"$area\""
  done
  [ "$(server_get_code /api/brief/settings "$EVIDENCE/settings.json")" = 200 ] ||
    fail "the notebook's brief settings could not be read: $(tr -d '\n' <"$EVIDENCE/settings.json" | cut -c1-200)"
  step_passed 'two areas, two feeds and five searches confirmed'

  brief_phase 'the collection runs once, on the real feeds and the real search'
  server_run_job collect "$COLLECT" 1800
  step_passed 'the collection routine ran once'

  cp "$HERE/../notebook/core/brief-words.json" "$EVIDENCE/words.json" ||
    fail 'the stage holds no notebook/core/brief-words.json'
  "$NODE" -e '
const words=JSON.parse(require("fs").readFileSync(process.argv[2],"utf8"));
import(require("url").pathToFileURL(process.argv[1]).href).then(m=>{
 const out={};for(const lang of Object.keys(words["closing.read"]||{}))out[lang]=m.briefLimit(lang);
 require("fs").writeFileSync(process.argv[3],JSON.stringify(out,null,1)+"\n");
}).catch(e=>{console.error(e.message);process.exit(1)});
' "$HERE/../notebook/core/brief-words.mjs" "$EVIDENCE/words.json" "$EVIDENCE/limits.json" ||
    fail "the stage's briefLimit could not be read for the limits of each language"
  run_languages >"$EVIDENCE/languages.txt"

  mapfile -t languages <"$EVIDENCE/languages.txt"
  for lang in "${languages[@]}"; do
    brief_phase "the brief in $lang is written by the real AI and read as kept"
    brief_setting "{\"op\":\"language\",\"language\":\"$lang\"}" "$EVIDENCE/language-$lang.json" "the brief's language $lang"
    # A story told by an earlier brief of this day is left out of the next one; every language is
    # proved on the same stories, so the memory of what was told is cleared between them.
    in_server_as_hermes rm -f "$WORKSPACE/.godspeed/brief-stories.json" || true
    # The brief keeps one a day: a brief already kept for today is what a second run answers with and
    # writes no other. Each language is a brief of its own, so the day's kept brief is taken away first
    # (each is read right after its run, below).
    in_server_as_hermes sh -c 'rm -f "$1"/*.json' _ "$WORKSPACE/assistant-state/briefs" || true
    server_run_job "brief-$lang" "$BRIEF" 1800
    # What the brief's own checks said about this run, kept for whoever reads a brief that fell back.
    server_table work_items "$EVIDENCE/repairs-$lang.json"
    server_table job_receipts "$EVIDENCE/receipts-$lang.json"
    ref=$(server_get_code /api/brief/sent "$EVIDENCE/sent-$lang.json")
    [ "$ref" = 200 ] || fail "$lang: the notebook would not give the brief as kept (HTTP $ref): $(tr -d '\n' <"$EVIDENCE/sent-$lang.json" | cut -c1-200)"
    "$NODE" -e "$SENT_TEXT" "$EVIDENCE/sent-$lang.json" >"$EVIDENCE/brief-$lang.txt" ||
      fail "$lang: the brief as kept could not be read"
    [ -s "$EVIDENCE/brief-$lang.txt" ] || fail "$lang: the brief run left no brief as kept"
    keep_brief_record "$lang"
    step_passed "the brief in $lang was kept"
  done

  server_copy_evidence "$WORKSPACE/.godspeed/brief-items" "$EVIDENCE/brief-items"
  [ -f "$EVIDENCE/brief-items/status.json" ] || fail 'the collection left no status.json in .godspeed/brief-items'
  cp "$EVIDENCE/brief-items/status.json" "$EVIDENCE/status.json"
  "$NODE" -e "$MEASURE"'
const fs=require("fs"),[dir,out]=process.argv.slice(1);
const words=JSON.parse(fs.readFileSync(dir+"/words.json","utf8")),langs=fs.readFileSync(dir+"/languages.txt","utf8").split("\n").filter(Boolean);
const lengths={};for(const l of langs)lengths[l]=measure(fs.readFileSync(dir+"/brief-"+l+".txt","utf8"),sourcesLabel(words,l),programLines(words,l));
fs.writeFileSync(out,JSON.stringify(lengths,null,1)+"\n");
' "$EVIDENCE" "$EVIDENCE/lengths.json" || fail 'the length of each brief could not be measured'
  server_telegram_record "$EVIDENCE/telegram-requests.json"
  rm -f "$EVIDENCE"/.[a-z]* "$EVIDENCE"/*.err
}

# ------------------------------------------------------------------------------ what it judges
check() { # <evidence folder>
  local folder=$1 reason count refused tally
  [ -d "$folder" ] || fail "there is nothing at $folder, so this scenario kept no evidence of the real news searches and feeds"
  need_node
  kept_all "$folder" 'what the real news searches and feeds left' languages.txt status.json settings.json words.json limits.json lengths.json
  [ -d "$folder/brief-items" ] || fail 'brief-items is not in what the scenario kept: the items the collection read'
  tally=$(mktemp) || fail 'a scratch file for the verdict could not be made'
  if ! reason=$("$NODE" -e "$MEASURE"'
const fs=require("fs"),path=require("path"),[folder,sourcesText]=process.argv.slice(1);
const read=f=>fs.readFileSync(path.join(folder,f),"utf8");
const json=f=>{try{return JSON.parse(read(f))}catch(e){fail(f+" is not readable JSON: "+e.message)}};
const fail=m=>{console.error(m);process.exit(1)};
const langs=read("languages.txt").split("\n").map(s=>s.trim()).filter(Boolean);
if(!langs.length)fail("languages.txt names no language, so no brief was written");
const words=json("words.json"),limits=json("limits.json"),lengths=json("lengths.json"),settings=json("settings.json");
const wantSources=sourcesText.split("\n").filter(Boolean).map(l=>{const [area,kind,lang,what]=l.split("|");return {area,kind,lang,what}});

// The collection status, whatever shape holds its rows.
const statusRaw=json("status.json");
const statusMap=statusRaw&&typeof statusRaw==="object"&&statusRaw.sources&&typeof statusRaw.sources==="object"&&!Array.isArray(statusRaw.sources)?statusRaw.sources:statusRaw;
let rows=Array.isArray(statusMap)?statusMap:Array.isArray((statusRaw||{}).sources)?statusRaw.sources:Object.entries(statusMap||{}).map(([k,v])=>v&&typeof v==="object"?{source:k,...v}:null).filter(Boolean);
const statusOf=id=>rows.find(r=>r&&(r.source===id||r.id===id));

// The settings source each feed and search became: an object with an id that holds the address or the phrase.
const found=[];
const walk=v=>{if(Array.isArray(v))v.forEach(walk);else if(v&&typeof v==="object"){if(typeof v.id==="string")found.push(v);Object.values(v).forEach(walk)}};
walk(settings);
for(const f of fs.readdirSync(folder))if(/^confirm-.*\.json$/.test(f))walk(json(f));
const hostOf=u=>{try{return new URL(u).hostname.replace(/^www\./,"").toLowerCase()}catch{return ""}};
// The settings show a feed by its site (its host), a search by its phrase.
const sourceFor=w=>found.find(o=>o.kind===w.kind&&Object.values(o).some(x=>typeof x==="string"&&(x===w.what||(w.kind==="feed"&&hostOf(w.what)&&x.replace(/^www\./,"").toLowerCase()===hostOf(w.what)))));

// The items one source collected.
const itemsOf=id=>{
 const dir=path.join(folder,"brief-items",id);
 if(!fs.existsSync(dir))return [];
 return fs.readdirSync(dir).filter(f=>f.endsWith(".jsonl")).flatMap(f=>read(path.join("brief-items",id,f)).split("\n").filter(Boolean).map(l=>{try{return JSON.parse(l)}catch{return null}}).filter(Boolean));
};
const scripts={ja:/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u,ko:/\p{Script=Hangul}/u};

// 1. The feeds were read with items in the feed'"'"'s own script; every search was read or recorded as not read with its reason.
// The brief tells every kind the product does not know as "failed" (brief-closing.mjs), and groups by that.
const KNOWN=["not-connected","refused","unreachable","not-a-calendar","not-supported","timeout","failed"],ALIAS={"needs-sign-in":"not-connected","no-collector":"not-supported","not-kept":"failed"};
const reasonKind=k=>{const m=ALIAS[k]||k;return KNOWN.includes(m)?m:"failed"};
const notRead=[];
const linkSet=new Set();
const norm=u=>{try{const x=new URL(String(u).trim());return x.hostname.replace(/^www\./,"").toLowerCase()+x.pathname.replace(/\/+$/,"")}catch{return ""}};
for(const w of wantSources){
 const src=sourceFor(w);
 if(!src)fail("the notebook'"'"'s brief settings hold no "+w.kind+" source for "+w.what+" (area "+w.area+"), so it was never confirmed");
 const st=statusOf(src.id),items=itemsOf(src.id);
 for(const it of items)if(it&&(it.kind==="feed"||it.kind==="search")&&it.link)linkSet.add(norm(it.link));
 if(w.kind==="feed"){
  if(!st||st.ok!==true)fail("the "+w.lang+" feed "+w.what+" was not read: "+(st?(st.error_kind||"no reason")+" "+String(st.error||"").slice(0,120):"the collection status has no row for it"));
  if(items.length<1)fail("the "+w.lang+" feed "+w.what+" was read with no item");
  if(!items.some(it=>scripts[w.lang].test(String(it.what||"")+" "+String(it.from||""))))fail("the "+w.lang+" feed "+w.what+" has no item in "+(w.lang==="ja"?"Japanese":"Korean")+" script");
 }else{
  if(!st)fail("the search \""+w.what+"\" has no row in the collection status: it was neither read nor recorded as not read");
  if(st.ok!==true){
   if(!st.error_kind)fail("the search \""+w.what+"\" was not read and the status records no reason for it");
   notRead.push({what:w.what,label:String(st.label||""),reason:reasonKind(st.error_kind)});
  }
 }
}

// 2. Every brief.
const english=Object.keys(words).filter(k=>k.startsWith("label.")&&!/\{/.test(words[k].en||""));
for(const lang of langs){
 const file="brief-"+lang+".txt";
 if(!fs.existsSync(path.join(folder,file))||!read(file).trim())fail(lang+": "+file+" is not in what the scenario kept, or is empty");
 const text=read(file).replace(/\r\n?/g,"\n"),label=sourcesLabel(words,lang),lines=text.split("\n").map(l=>l.trim()).filter(Boolean);
 // the limit
 const limit=limits[lang];
 if(!limit)fail(lang+": limits.json holds no limit for "+lang);
 const m=measure(text,label,programLines(words,lang));
 if(limit.words!==undefined&&m.words>limit.words)fail(lang+": the brief is "+m.words+" words, over its limit of "+limit.words);
 if(limit.chars!==undefined&&m.chars>limit.chars)fail(lang+": the brief is "+m.chars+" characters, over its limit of "+limit.chars);
 // the Sources list holds a link of a feed or search item
 const s=split(text,label);
 if(!s.hasList)fail(lang+": the brief has no Sources list (\""+label+"\")");
 const urls=(s.list.join("\n").match(/https?:\/\/[^\s)\]>"]+/g)||[]).map(u=>norm(u.replace(/[.,;]+$/,"")));
 if(!urls.some(u=>u&&linkSet.has(u)))fail(lang+": the Sources list holds no link of a feed or search item that was collected");
 // no English label in a brief of another language
 if(lang!=="en"){
  for(const k of english){
   const en=String(words[k].en||"").replace(/[:：]\s*$/,""),own=String(words[k][lang]||"").replace(/[:：]\s*$/,"");
   if(!en||en.toLowerCase()===own.toLowerCase())continue;
   const esc=en.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
   if(new RegExp("(?<![\\p{L}])"+esc+"(?![\\p{L}])","u").test(split(text,label).body.join("\n")))fail(lang+": the brief carries the English label \""+en+"\" ("+k+")");
  }
 }
 // the closing line is the last line, and names every search that was not read. The table
 // opening holds {list}: the part before it is the opening ("Read: "), as the line starts with it.
 const opening=k=>String((words[k]||{})[lang]||"").split("{list}")[0].trim();
 const readWord=opening("closing.read"),notReadWord=opening("closing.not-read");
 if(!readWord)fail(lang+": words.json has no closing.read for "+lang);
 const last=lines[lines.length-1];
 if(!last.startsWith(readWord)&&!(notReadWord&&last.startsWith(notReadWord)))fail(lang+": the brief'"'"'s last line is not the closing line (it should start with \""+readWord+"\"): "+last.slice(0,120));
 if(notRead.length){
  const at=notReadWord?last.indexOf(notReadWord):-1;
  if(at<0)fail(lang+": the brief'"'"'s closing line has no \""+notReadWord+"\" part, but "+notRead.length+" search(es) were not read ("+notRead.map(n=>n.what).join(", ")+")");
  const named=last.slice(at+notReadWord.length);
  // The line names one source by its label, several of one kind and reason as a count ("5 searches").
  const byReason={};for(const n of notRead)(byReason[n.reason]||(byReason[n.reason]=[])).push(n);
  const many=String((words["closing.many.search"]||{})[lang]||"");
  for(const group of Object.values(byReason)){
   if(group.length===1){const n=group[0];if(!(n.label&&named.includes(n.label))&&!named.includes(n.what))fail(lang+": the closing line does not name the search \""+n.what+"\" that was not read ("+n.reason+")");}
   else{const count=many.replace("{n}",String(group.length));if(!named.includes(count)&&!group.every(n=>(n.label&&named.includes(n.label))||named.includes(n.what)))fail(lang+": the closing line does not name the "+group.length+" searches that were not read ("+group[0].reason+"), as \""+count+"\"");}
  }
  const why=String((words["closing.reason."+notRead[0].reason]||{})[lang]||"");
  if(why&&!named.includes(why))fail(lang+": the closing line does not give the reason for the search that was not read (\""+why+"\")");
 }
 // lengths.json
 const l=lengths[lang];
 if(!l||!Number.isFinite(l.words)||!Number.isFinite(l.chars))fail("lengths.json holds no length for "+lang);
}
console.log(langs.length+"|"+notRead.length);
' "$folder" "$SOURCES" 2>&1 >"$tally"); then
    rm -f "$tally"
    fail "$reason"
  fi
  count=$(cut -d'|' -f1 "$tally")
  refused=$(cut -d'|' -f2 "$tally")
  rm -f "$tally"
  pass "both feeds were read with their own script, the five searches were read or named in every closing line ($refused not read), and each of $count briefs was within its limit, cited a feed or search link in its Sources list, carried no English label of another language's table, and ended with its closing line; lengths.json holds every language of the run"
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
