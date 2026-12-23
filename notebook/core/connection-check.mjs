import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {CONNECTION_NAMES,CONNECTION_NOTICE_PREFIX} from './connection-names.mjs';
import {atomic} from './records/store.mjs';
import {queueNotice} from './notices.mjs';
import {routineAIStatus,askDirectly} from './routine-ai.mjs';
import {readBriefAI,savedNotebookAI} from './brief-ai-state.mjs';
import {FileSync,readSyncConfig} from './sync/git.mjs';
import {telegramInHermes} from './starting-routines.mjs';
import {isServerInstall} from './about.mjs';
import {mailboxInUse,mailCountWanted} from './mail-trackers.mjs';
import {lastAcceptedUpload} from './phone-health.mjs';
import {telegramAPI} from './telegram-api.mjs';
import {addDays,daysBetween,now as clockNow,whenSaid} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';
import {addonDeadlines} from './addon-deadlines.mjs';
import {briefSources} from './brief-items.mjs';
import {briefLanguage} from './brief-language.mjs';
import {words} from './brief-words.mjs';
import {jobsOf} from './brief-late.mjs';
import {briefJob,deliveryTarget} from './brief-failure.mjs';
import {KEEP_BELOW,TELL_AT,diskPercent,keepDisk,readKeeperRecord,writeKeeperRecord,rememberRun,freedSince,diskNotice,spacePlaces,biggestPlaces,readDeclarations,usedBytes,readHostDisk} from './disk-keeper.mjs';

// THE DAILY CONNECTION CHECK (4 November 2026, #200). Godspeed only noticed a broken connection (the
// AI it thinks with, the Telegram bot, the GitHub sync, Gmail, or the phone's health uploads) when
// something failed in front of the owner: the briefing did not arrive, or a reply failed without
// saying why. Once a day, early in the morning (scripts/connection-check.mjs, the routine "Daily
// connection check"), this makes one harmless call to each network connection that is set up and
// reads the last accepted phone upload. A connection that needs the owner's login or key is said
// once, with a deadline that the routine closes itself on the first day the call works again; a
// quiet phone is said on its first check after 36 hours; any other failure (the network, the service
// being down) is said only on its second failure in a row. Nothing here sends, posts or changes
// anything, and no call costs more than one short request to the AI.
//
// Until #198 (reports in the chat's voice) and #199 (a no-sign-in Git helper) are on main, the words
// go through the notebook's notices (tellOwner, the one place to change) and the GitHub read uses
// the sync's own settings, which already refuse to ask for a sign-in (FileSync.gitBytes).
//
// The owner's routines are a second source, read from Hermes' jobs list with no call (routine-check.mjs, #239).
//
// A probe answers only {set_up, ok, kind}; kind is 'sign-in' (login or key refused), 'quiet'
// (the phone has not uploaded), or 'other'. No service text, address or key ever leaves a probe,
// so none can reach a record, a message or a log.
export const CONNECTIONS={
 ai:{...CONNECTION_NAMES.ai,probe:deps=>aiProbe(deps),
  signIn:'Your AI did not accept its sign-in or key this morning. To fix it, open Settings in your notebook and connect your AI again under Your AI.'},
 telegram:{...CONNECTION_NAMES.telegram,probe:deps=>telegramProbe(deps),
  signIn:'Telegram refused your bot\'s key this morning, so nothing from your mission control reaches you on Telegram and your messages there go unanswered. To fix it, get the bot\'s current key from BotFather and connect Telegram again in Settings.'},
 github:{...CONNECTION_NAMES.github,probe:deps=>githubProbe(deps),
  signIn:'GitHub did not let this computer read your notebook\'s repository this morning, so your notebook stops syncing with your other computers. To fix it, open Settings in your notebook and press Connect record sync again; GitHub\'s sign-in page opens.'},
 mail:{...CONNECTION_NAMES.mail,probe:deps=>mailProbe(deps),
  signIn:'Gmail did not accept the app password this morning, so your assistants cannot search your mail or save drafts. To fix it, ask your assistant: Connect Gmail for me.'},
 agentmail:{...CONNECTION_NAMES.agentmail,probe:deps=>agentmailProbe(deps),
  signIn:'Your mission control\'s own mailbox did not accept its key this morning, so the trackers that count its mail cannot read it. To fix it, ask your assistant: Connect the mission control\'s own address.'},
 phone:{...CONNECTION_NAMES.phone,probe:deps=>phoneProbe(deps),attention:'Your phone health data needs attention',
  notice:({store,now})=>{const received=lastAcceptedUpload(store.state),timezone=store.get('settings','installation')?.timezone||'UTC';return `Your phone has sent no health data since ${whenSaid(received,now(),timezone)}. Your briefing's health numbers stop until it does. To fix it, open Health Auto Export and check its automation sends to the address in Settings.`;}},
};
const NAMES=Object.keys(CONNECTIONS);
export const RECORD_FILE='connection-check.json';
const WORKED_FOLDER='connection-check';
const DEADLINE_DAYS=3;
const ENV_TOKEN=/^\s*TELEGRAM_BOT_TOKEN\s*=\s*(\S+)/m;
const GIT_SIGN_IN=/Authentication failed|could not read Username|terminal prompts disabled|Permission denied \(publickey\)|Repository not found|Invalid username or password|returned error: 40[13]/i;
const kit=fileURLToPath(new URL('../../',import.meta.url));
const dueScript=path.join(kit,'tools','due.js');

// Whether this install has what the check is for: Telegram, Gmail (either way it was connected), a
// tracker's mail rule, or an accepted phone upload. It decides only whether the routine starts on or paused (NativeScheduler.followConnectionCheck).
export function mailImap(){return createRequire(import.meta.url)('../../tools/mc-mail-imap.js');}
export function mailLegacy(){return createRequire(import.meta.url)('../../tools/mc-mail-gmail.js');}
export function mailGodspeedStatus(){return createRequire(import.meta.url)('../../tools/mc-mail.js').godspeedStatus();}
const legacyConnected=legacy=>{try{return !!legacy().credentials().GMAIL_REFRESH_TOKEN;}catch{return false;}};
export function mailConnected(imap=mailImap,legacy=mailLegacy){try{if(imap().status().state!=='not connected')return true;}catch{}return legacyConnected(legacy);}
export const connectionCheckWanted=(home,imap,store,legacy,server=isServerInstall)=>telegramInHermes(home)||mailConnected(imap,legacy)||(!!store&&(mailCountWanted(store)||!!lastAcceptedUpload(store.state)))||server();

export const telegramKind=(status,body)=>[401,404].includes(status)||body?.error_code===401?'sign-in':'other';
export const gitKind=stderr=>GIT_SIGN_IN.test(String(stderr||''))?'sign-in':'other';
export const aiKind=error=>error?.reason==='sign-in'?'sign-in':'other';
export const mailKind=state=>state==='disconnected'||state==='reconnect needed'?'sign-in':'other';

export {telegramAPI};

const outcome=(ok,kind)=>ok?{set_up:true,ok:true}:{set_up:true,ok:false,kind};
const NOT_SET_UP={set_up:false};

// THE AI IS ASKED FOR IN THREE PLAIN REQUESTS, each said once while it lasts and never by the brief (#1617): a
// refused key or sign-in, no credit left, and no AI connected. Each carries its cause, so a change of cause is told
// once as the new instruction and the old one closes. Only a refused key opens a deadline, and no deadline of the AI
// ever shows in the brief or in the reminders (tools/due.js): somebody may want no AI, and the request is said once.
// All three wait for the person, so all three are the owner's kind 'sign-in'. The words are English for now.
const AI_WORDS={
 refused:{words:'Your AI did not accept its sign-in or key this morning. To fix it, open Settings in your notebook and connect your AI again under Your AI.',title:'Your AI needs a new sign-in'},
 'no-credit':{words:'Your AI account has no credit left. To fix it, add credit at your AI provider, or connect another AI in Settings under Your AI.',title:'Your AI has no credit left',plain:true},
 missing:{words:'No AI is connected yet. Your routines and your chat need one: open Settings in your notebook and connect an AI under Your AI.',title:'No AI is connected yet',plain:true},
};
const aiFailure=(cause,place)=>({...outcome(false,'sign-in'),cause,words:AI_WORDS[cause].words+(place?' It is the AI your morning brief uses.':''),title:AI_WORDS[cause].title,...(AI_WORDS[cause].plain?{plain:true}:{})});
// Hermes' own sign-ins and keys: a provider of "auto" (what Hermes' installer writes) finds its key itself, so such
// a home may have an AI the status cannot name. Only a home with no key and no sign-in at all is missing one.
const readText=f=>{try{return fs.readFileSync(f,'utf8');}catch{return '';}};
// Hermes' own starter config.yaml already names OpenRouter's address next to provider "auto": that is a default, not a
// connection, so with "auto" (or no provider) only another address counts. A key line counts only with a value on it.
const DEFAULT_ADDRESS=/^["']?https:\/\/openrouter\.ai\/api\/v1\/?["']?$/i;
const hermesMayHaveAI=home=>{
 if(!home)return true;
 if(/^[ \t]*(?:export[ \t]+)?[A-Z0-9_]*API_KEY[ \t]*=[ \t]*(?!["']{2}[ \t]*(?:#.*)?$)[^\s#]/m.test(readText(path.join(home,'.env'))))return true;
 if(readText(path.join(home,'auth.json')).replace(/\s+/g,'').length>4)return true;
 const config=readText(path.join(home,'config.yaml')),own=/^[ \t]*provider[ \t]*:[ \t]*["']?(?!auto["']?[ \t]*(?:#.*)?$)[^\s"'#]/m.test(config);
 if(own||/^[ \t]*api_key[ \t]*:[ \t]*(?!["']{2}[ \t]*(?:#.*)?$)[^\s#]/m.test(config))return true;
 const address=/^[ \t]*base_url[ \t]*:[ \t]*([^#\r\n]*)/m.exec(config)?.[1].trim().replace(/^(["'])\1$/,'');
 return !!address&&!DEFAULT_ADDRESS.test(address);
};
export const aiProbe=({store,home,hermes,hermesSource,ask=askDirectly})=>async()=>{
 const routines=routineAIStatus({home,state:store.state}).source!=='none',askable=routines&&!!hermes&&path.isAbsolute(hermes);
 let asked=null,other=null;
 if(askable){
  try{await ask({executable:hermes,home,cwd:store.root,sourceRoot:hermesSource||undefined,route:'main'});asked=outcome(true);}
  catch(error){
   // One broken AI is one request: Hermes' own AI first, then what the brief met with the AI of Settings.
   if(error?.reason==='no-credit')return aiFailure('no-credit');
   if(error?.reason==='sign-in')return aiFailure('refused');
   other=outcome(false,aiKind(error));
  }
 }
 // The brief's record is read even when Hermes could not answer, so a refused key is never "nothing needs you".
 const met=readBriefAI(store.state),worked=met?.cause==='worked';
 if(met&&!worked&&(met.ai==='notebook'||!asked))return aiFailure(met.cause,met.ai==='notebook');
 if(asked)return asked;
 if(other)return other;
 // Hermes' provider "auto" cannot be asked: a brief that was written with this very AI says it works.
 if(worked)return outcome(true);
 if(routines)return NOT_SET_UP;
 if(savedNotebookAI(store.state))return outcome(true);
 return hermesMayHaveAI(home)?NOT_SET_UP:aiFailure('missing');
};
export const telegramProbe=({home,fetcher=fetch,api='https://api.telegram.org'})=>async()=>{
 let token;try{token=ENV_TOKEN.exec(fs.readFileSync(path.join(home,'.env'),'utf8'))?.[1]?.replace(/^["']|["']$/g,'');}catch{}
 if(!token)return NOT_SET_UP;
 try{
  const response=await fetcher(`${telegramAPI(api)}/bot${token}/getMe`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(15000)});
  const body=await response.json().catch(()=>({}));
  return response.ok&&body.ok?outcome(true):outcome(false,telegramKind(response.status,body));
 }catch{return outcome(false,'other');}
};
// ls-remote only reads the remote; FileSync.gitBytes sets GIT_TERMINAL_PROMPT=0, so it never asks.
export const githubProbe=({store,run=args=>new FileSync(store).git(args,undefined,{timeout:60000})})=>async()=>{
 const sync=readSyncConfig(store.state);
 if(!sync||sync.enabled===false)return NOT_SET_UP;
 try{run(['ls-remote','--heads','origin','main']);return outcome(true);}
 catch(error){return outcome(false,gitKind(error?.stderr));}
};
// Gmail by app password (IMAP) when it is connected, otherwise Gmail connected the older way (OAuth). A tracker's
// rule for Gmail with neither left is a sign-in: nothing will be counted until it is connected again.
export const mailProbe=({imap=mailImap,legacy=mailLegacy,store}={})=>async()=>{
 let tool;try{tool=imap();if(tool.status().state==='not connected')tool=null;}catch{tool=null;}
 if(!tool){
  if(!legacyConnected(legacy))return store&&mailboxInUse(store,'mail')?outcome(false,'sign-in'):NOT_SET_UP;
  try{const {state}=await legacy().status();return ['connected','reading only'].includes(state)?outcome(true):outcome(false,mailKind(state));}
  catch{return outcome(false,'other');}
 }
 try{const result=await tool.check();return result.state==='connected'&&!result.error?outcome(true):outcome(false,mailKind(result.state));}
 catch{return outcome(false,'other');}
};
// The mission control's own mailbox, probed only while a tracker's mail rule names it. A rule for it with no key
// is a sign-in too: nothing will ever be counted until it is connected.
export const agentmailProbe=({store,godspeed=mailGodspeedStatus})=>async()=>{
 if(!mailboxInUse(store,'agentmail'))return NOT_SET_UP;
 try{const {state}=await godspeed();return state==='connected'?outcome(true):outcome(false,state==='unreachable'?'other':'sign-in');}
 catch{return outcome(false,'other');}
};
export const phoneProbe=({store,now=clockNow})=>async()=>{
 const received=lastAcceptedUpload(store.state);if(!received)return NOT_SET_UP;
 return now().getTime()-new Date(received).getTime()>=36*60*60*1000?outcome(false,'quiet'):outcome(true);
};
export const defaultProbes=deps=>Object.fromEntries(NAMES.map(name=>[name,CONNECTIONS[name].probe(deps)]));

const otherWords=name=>`Your mission control could not reach ${CONNECTIONS[name].label} yesterday or today, so ${CONNECTIONS[name].stops} may not be working. Nothing needs your sign-in: it is tried again tomorrow. If this computer's internet works, the service may be down.`;
const noticeWords=(name,store,now)=>{const notice=CONNECTIONS[name].notice;return typeof notice==='function'?notice({store,now}):CONNECTIONS[name].signIn;};
const deadlineKey=(name,day)=>`${name}:${day}`;
// A notice's id: the refused key keeps its old form; another cause of the same connection says which.
const noticeId=(name,entry)=>`${CONNECTION_NOTICE_PREFIX}${name}-${entry.cause&&entry.cause!=='refused'?entry.cause+'-':''}${entry.failing_since}`;
const deadlineSlug=(name,day)=>`connection-${name}-${day}`;
const needsOwner=kind=>kind==='sign-in'||kind==='quiet';

// What one connection's result today comes to, given its entry from the last check. Pure: the
// entry to keep and the things to do, in words the caller carries out.
export function nextState(prev={},result,day){
 const carried=prev.deadline?{deadline:prev.deadline}:{};
 // An unset day keeps a pending owner alert whole (what was told, since when, its deadline), so the next day neither repeats the message nor forgets to recover.
 if(!result.set_up){
  const pending=needsOwner(prev.kind)?{kind:prev.kind,told:prev.told,failing_since:prev.failing_since,...prev.cause?{cause:prev.cause}:{}}:{};
  return {entry:{set_up:false,...pending,...carried},actions:[]};
 }
 if(result.ok)return {entry:{set_up:true,ok:true},actions:prev.deadline||needsOwner(prev.kind)?[{do:'recover'}]:[]};
 if(needsOwner(result.kind)){
  // A cause that changes while the person has not yet fixed the first (a refused key, then no credit) is a new
  // request: told once, with its own instruction, and the old one closes (the old deadline, the old bell text).
  const cause=result.cause,was=prev.cause||'refused';
  if(cause&&needsOwner(prev.kind)&&prev.told&&was!==cause)return {entry:{set_up:true,ok:false,kind:result.kind,failing_since:day,told:true,cause},actions:[{do:'close-old'},{do:result.kind},result.plain?{do:'notice'}:{do:'deadline'}]};
  const keep=cause?{cause}:{};
  if(needsOwner(prev.kind)&&prev.told||prev.deadline)return {entry:{...prev,...keep,set_up:true,ok:false,kind:result.kind,told:true},actions:[...prev.deadline||result.plain?[]:[{do:'deadline'}],...prev.deadline&&prev.told===false?[{do:'notice'}]:[]]};
  return {entry:{set_up:true,ok:false,kind:result.kind,failing_since:day,told:true,...keep},actions:[{do:result.kind},result.plain?{do:'notice'}:{do:'deadline'}]};
 }
 // A pending owner alert outlives a day of network trouble: only a working probe resolves it.
 // Only a refused key (or a connection without a cause) opens a deadline: no credit and no AI are said in words.
 if(needsOwner(prev.kind))return {entry:{...prev,set_up:true,ok:false},actions:prev.deadline||prev.cause&&prev.cause!=='refused'?[]:[{do:'deadline'}]};
 const sameDay=prev.kind==='other'&&prev.last_failed_day===day,again=sameDay||prev.kind==='other'&&prev.last_failed_day===addDays(day,-1);
 const failedDays=again?prev.failed_days+(sameDay?0:1):1,told=again&&prev.told;
 return {entry:{set_up:true,ok:false,kind:'other',failing_since:again?prev.failing_since:day,failed_days:failedDays,last_failed_day:day,told:told||failedDays>=2,...carried},
  actions:failedDays>=2&&!told?[{do:'other'}]:[]};
}

// The one place the owner is told; #198's report in the chat's voice replaces this body.
export function tellOwner(store,{id,text,about,facts}){return queueNotice(store,{id,text,about,facts});}

// tools/due.js as its own process, as every other deadline change is made: it takes the
// workspace lock itself, so nothing here may hold it (addon-deadlines.mjs, due).
export function runDue(store,day,args){
 const run=spawnSync(process.execPath,[dueScript,...args,'--godspeed',store.root],{cwd:store.root,encoding:'utf8',timeout:60000,windowsHide:true,shell:false,env:{...process.env,GODSPEED_TODAY:day}});
 try{store.scan(true);}catch{}
 return {status:run.status,out:String(run.stdout||run.stderr||'').trim()};
}
const bell=async(store,record)=>{try{await store.saveAsync('notifications',record,undefined,{timeoutMs:30000});}catch{}};

// An accepted upload is the phone's successful connection check. The receiver calls this as soon as
// it stores one, so a quiet-phone deadline does not wait for tomorrow's daily routine to close.
export async function recoverPhoneConnection({store,day,now=clockNow,due=runDue}){
 const before=readCheckRecord(store),previous=before.connections.phone;
 if(previous?.kind!=='quiet')return false;
 const {entry,actions}=nextState(previous,outcome(true),day);
 if(!actions.some(action=>action.do==='recover'))return false;
 const worked=path.join(store.state,WORKED_FOLDER,'phone.worked');
 fs.mkdirSync(path.dirname(worked),{recursive:true});fs.writeFileSync(worked,'');
 const slug=previous.deadline?.slug;
 if(slug&&due(store,day,['check',slug]).status!==0)throw new Error('The phone connection deadline could not be closed');
 await bell(store,{id:'connection-phone',status:'resolved',resolved_at:now().toISOString()});
 atomic(path.join(store.state,RECORD_FILE),JSON.stringify({...before,at:now().toISOString(),day,connections:{...before.connections,phone:entry}},null,2)+'\n');
 return true;
}

const isText=v=>typeof v==='string'&&v!=='';
// The finite shapes nextState writes: unset, working, an owner alert (maybe with its deadline), an ordinary failure.
function validEntry(e,name){
 if(!e||typeof e!=='object'||Array.isArray(e)||typeof e.set_up!=='boolean')return false;
 if(e.kind===undefined)return e.deadline===undefined&&(e.set_up?e.ok===true:e.ok===undefined);
 if(needsOwner(e.kind)){
  if(!isText(e.failing_since)||typeof e.told!=='boolean'||(e.set_up&&e.ok!==false))return false;
  const d=e.deadline;
  return d===undefined||!!d&&d.slug===deadlineSlug(name,e.failing_since)&&d.key===deadlineKey(name,e.failing_since);
 }
 return e.kind==='other'&&e.set_up&&e.ok===false&&e.deadline===undefined&&isText(e.failing_since)&&isText(e.last_failed_day)&&Number.isInteger(e.failed_days)&&typeof e.told==='boolean';
}

// Only an absent record is a first run; a damaged one throws, so an outage streak is never silently restarted.
export function readCheckRecord(store){
 let text;try{text=fs.readFileSync(path.join(store.state,RECORD_FILE),'utf8');}catch(error){if(error.code==='ENOENT')return {connections:{}};throw error;}
 const data=JSON.parse(text);
 if(!data||typeof data.connections!=='object'||!data.connections||Array.isArray(data.connections))throw new Error('The connection check record is damaged');
 for(const name of NAMES)if(data.connections[name]!==undefined&&!validEntry(data.connections[name],name))throw new Error('The connection check record is damaged');
 return data;
}

// Runs every probe once, in turn, and does what each result calls for. A probe that throws counts
// as a failure that needs no sign-in. Keeps its record in .godspeed/connection-check.json and, when a deadline could not be made or closed, throws after writing it so the next run retries and the routine reports the failure.
export async function checkConnections({store,day,probes,due=runDue,now=()=>new Date()}){
 const before=readCheckRecord(store),connections={},failures=[];
 for(const name of NAMES.filter(n=>probes[n])){
  let result;try{result=await probes[name]();}catch{result=outcome(false,'other');}
  const worked=path.join(store.state,WORKED_FOLDER,name+'.worked'),{entry,actions}=nextState(before.connections[name],result,day);
  connections[name]=entry;
  const label=CONNECTIONS[name].label;
  for(const action of actions){
   if(action.do==='recover'){
    try{fs.mkdirSync(path.dirname(worked),{recursive:true});fs.writeFileSync(worked,'');}
    catch{connections[name]=before.connections[name];failures.push(name);continue;}
    const slug=before.connections[name]?.deadline?.slug;
    if(slug&&due(store,day,['check',slug]).status!==0){connections[name]=before.connections[name];failures.push(name);continue;}
    await bell(store,{id:'connection-'+name,status:'resolved',resolved_at:now().toISOString()});
   }
   if(action.do==='other'){
    try{tellOwner(store,{id:`${CONNECTION_NOTICE_PREFIX}${name}-other-${entry.failing_since}`,text:otherWords(name)});}
    catch{entry.told=false;failures.push(name);}
   }
   if(needsOwner(action.do)){
    fs.rmSync(worked,{force:true});
    await bell(store,{id:'connection-'+name,status:'pending',title:result.title||CONNECTIONS[name].attention||CONNECTIONS[name].title||`${label} needs your sign-in`,body:result.words||noticeWords(name,store,now),link:'/dashboard/settings'});
   }
   if(action.do==='notice'){
    try{tellOwner(store,{id:noticeId(name,entry),text:result.words||noticeWords(name,store,now)});}
    catch{entry.told=false;failures.push(name);}
   }
   if(action.do==='close-old'){
    // The first request is replaced by the new one: its deadline is closed the way a recovery closes it.
    const slug=before.connections[name]?.deadline?.slug;
    try{fs.mkdirSync(path.dirname(worked),{recursive:true});fs.writeFileSync(worked,'');}catch{failures.push(name);continue;}
    if(slug&&due(store,day,['check',slug]).status!==0){failures.push(name);continue;}
   }
   if(action.do==='deadline'){
    const since=entry.failing_since,slug=deadlineSlug(name,since),key=deadlineKey(name,since);
    const made=due(store,day,['add',slug,'--title',CONNECTIONS[name].deadline||`Connect ${label} again`,'--target',day,'--to',addDays(day,DEADLINE_DAYS),
     '--done-when',CONNECTIONS[name].doneWhen||`The daily connection check reaches ${label} again; it closes this itself.`,'--cost',`Until then ${CONNECTIONS[name].stops}.`,
     '--self-check','file-newer','--self-check-arg',`.godspeed/${WORKED_FOLDER}/${name}.worked`,'--addon','connection-check','--addon-key',key]);
    // The owner is told only once the deadline exists, so a run with nothing left over from a failed delivery queues no owner notice for a connection that works again. A notice kept after a failed delivery may still be said on a later run even if its connection has recovered; queueNotice keeps a retry from telling twice.
    if(made.status!==0){failures.push(name);continue;}
    entry.deadline={slug,key};
    try{tellOwner(store,{id:noticeId(name,entry),text:result.words||noticeWords(name,store,now)});}
    catch{entry.told=false;failures.push(name);}
   }
  }
 }
 const record={at:now().toISOString(),day,connections};
 atomic(path.join(store.state,RECORD_FILE),JSON.stringify(record,null,2)+'\n');
 if(failures.length)throw new Error('A deadline or notice could not be changed for: '+failures.join(', '));
 return record;
}

// THE EVENING CHECK OF THE BRIEF'S OWN SOURCES (2.0.0-beta.44, ticket 17, #1465). The check above runs
// early in the morning, so a Gmail sign-in or a calendar link that broke during the day was found only
// when the brief had already gone out without it. At 20:00 in the person's zone (the routine "Evening
// connection check", notebook-routines.mjs) this checks only what tomorrow's brief reads: Gmail's
// sign-in when the brief reads mail, each calendar link the brief reads (does the address still
// answer), and that Telegram may write to the owner. One that would break tomorrow's brief, a refused
// sign-in or a link that answers "not found", is told that evening, once while it lasts, in the brief's
// language with its fix (brief-words.json, evening.*): a notice and a bell on the dashboard. A network
// failure is not told: it may be gone by morning, and the morning check says it on its second day. One
// the morning check already told and that still waits for the owner is not told again. Its record is
// .godspeed/brief-evening-check.json: {day, failing: {<key>: {since}}}. The morning run is unchanged.
export const EVENING_RECORD_FILE='brief-evening-check.json';
const MAIL_KINDS=new Set(['mail','linkedin']);
const OWNER_CHAT=/^-?\d{1,20}$/;
const envValue=(text,name)=>new RegExp('^\\s*'+name+'\\s*=\\s*(\\S+)','m').exec(text)?.[1]?.replace(/^["']|["']$/g,'')||'';

// Telegram may write to the owner: one "typing" signal to the owner's chat (sendChatAction), which
// Telegram refuses when the owner blocked the bot or never pressed Start, and when the key is refused.
// It shows the bot "typing" for a few seconds and sends no message.
export const telegramSendProbe=({home,env=process.env,fetcher=fetch,api='https://api.telegram.org'})=>async()=>{
 let file='';try{file=fs.readFileSync(path.join(home||'','.env'),'utf8');}catch{}
 const token=envValue(file,'TELEGRAM_BOT_TOKEN');
 const chat=[envValue(file,'TELEGRAM_HOME_CHANNEL'),String(env.TELEGRAM_HOME_CHANNEL||'').trim(),...envValue(file,'TELEGRAM_ALLOWED_USERS').split(',')].map(s=>s.trim()).find(s=>OWNER_CHAT.test(s));
 if(!token||!chat)return NOT_SET_UP;
 try{
  const response=await fetcher(`${telegramAPI(api)}/bot${token}/sendChatAction`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:chat,action:'typing'}),signal:AbortSignal.timeout(15000)});
  const body=await response.json().catch(()=>({}));
  if(response.ok&&body.ok)return outcome(true);
  return outcome(false,[400,401,403,404].includes(response.status)?'sign-in':'other');
 }catch{return outcome(false,'other');}
};
// A calendar's secret link still answers: the file is downloaded, not read (brief-calendar.mjs). A link
// kept on another computer is not set up here.
export const calendarProbe=({id,linkOf,download})=>async()=>{
 const unlock=linkOf||(await import('./brief-calendar.mjs')).calendarLinkOf;
 const link=unlock(id);if(!link)return NOT_SET_UP;
 try{await (download||(await import('./brief-calendar.mjs')).downloadCalendar)(link);return outcome(true);}
 catch(error){return outcome(false,error?.kind==='refused'?'sign-in':'other');}
};
// The probes of what tomorrow's brief reads, by key: gmail, telegram, calendar:<source id>. Telegram only
// when the brief goes there (its job's delivery), or when no brief job is found to say where it goes.
const briefGoesToTelegram=(home,root)=>{const job=briefJob(jobsOf(home),root);return !job||/^telegram(?::|$)/i.test(deliveryTarget(job)||'');};
export function briefSourceProbes({store,home,env=process.env,api,fetcher,imap,legacy,linkOf,download}){
 const sources=briefSources(store).filter(s=>s.enabled!==false),probes={};
 if(sources.some(s=>MAIL_KINDS.has(s.kind)))probes.gmail=mailProbe({store,...(imap?{imap}:{}),...(legacy?{legacy}:{})});
 for(const s of sources.filter(s=>s.kind==='calendar'))probes['calendar:'+s.id]=calendarProbe({id:s.id,linkOf,download});
 if(briefGoesToTelegram(home,store.root))probes.telegram=telegramSendProbe({home,env,...(fetcher?{fetcher}:{}),...(api?{api}:{})});
 return probes;
}
const MORNING_NAME={gmail:'mail',telegram:'telegram'};
function readEveningRecord(store){
 try{const data=JSON.parse(fs.readFileSync(path.join(store.state,EVENING_RECORD_FILE),'utf8'));return data&&typeof data.failing==='object'&&data.failing&&!Array.isArray(data.failing)?data:{failing:{}};}
 catch{return {failing:{}};}
}
const eveningWords=(key,store,language)=>{
 if(key==='gmail')return words(language,'evening.gmail');
 if(key==='telegram')return words(language,'evening.telegram');
 const id=key.slice('calendar:'.length),label=briefSources(store).find(s=>s.id===id)?.label||'';
 return words(language,'evening.calendar',{label});
};
// Runs every probe once and tells what would break tomorrow's brief. Returns {day, failing, told:[keys]}.
export async function checkBriefSources({store,day,probes,now=()=>new Date()}){
 const before=readEveningRecord(store),language=briefLanguage(store),failing={},told=[];
 let morning={};try{morning=readCheckRecord(store).connections;}catch{}
 for(const [key,probe] of Object.entries(probes)){
  let result;try{result=await probe();}catch{result=outcome(false,'other');}
  const id='brief-evening-'+key.replace(/[^a-z0-9-]/gi,'-');
  if(!result.set_up||result.ok){
   if(before.failing[key])await bell(store,{id,status:'resolved',resolved_at:now().toISOString()});
   continue;
  }
  if(result.kind!=='sign-in'){if(before.failing[key])failing[key]=before.failing[key];continue;}
  if(before.failing[key]){failing[key]=before.failing[key];continue;}
  failing[key]={since:day};
  const waiting=morning[MORNING_NAME[key]];
  if(waiting&&needsOwner(waiting.kind)&&waiting.told)continue;
  const say=eveningWords(key,store,language);
  try{tellOwner(store,{id:`${CONNECTION_NOTICE_PREFIX}evening-${key.replace(/[^a-z0-9-]/gi,'-')}-${day}`,text:say});told.push(key);}
  catch{delete failing[key];continue;}
  await bell(store,{id,status:'pending',title:'Tomorrow\'s morning brief needs your attention',body:say,link:'/dashboard/settings'});
 }
 const record={at:now().toISOString(),day,failing};
 atomic(path.join(store.state,EVENING_RECORD_FILE),JSON.stringify(record,null,2)+'\n');
 return {...record,told};
}

// THE DISK, ON A SERVER (#238; since 8 December 2026 the disk keeper, core/disk-keeper.mjs). Until then
// a disk at 85% opened a deadline for the owner, "Make room on your server", whose words told them to
// remove what they no longer need; on one server it stood in the list three times over two weeks while
// nothing freed a byte. Now at or above KEEP_BELOW the keeper runs at once and frees what can always be
// made again. Only when the disk is still at or above TELL_AT after that does the owner hear about it:
// one notice saying what Godspeed already freed, what holds the space now and the one decision left (a
// bigger disk), at most once a week while it lasts, and never a deadline. A deadline an earlier version
// opened about the disk is closed here, the way its own self check closes it, so an upgrade drops it.
// In a container on the one-line Docker install, the server's own keeper leaves its figures beside the
// keeper's record (readHostDisk): the fuller disk of the two counts, and the notice adds what was freed
// on the server and what holds the space there.
const WEEK_DAYS=7,DAY_MS=86400000;
export async function checkDisk({store,home,day,due=runDue,percent=diskPercent,keep=keepDisk,places=spacePlaces,measure=biggestPlaces,used=usedBytes,clock=Date.now}){
 const failures=[];
 const old=addonDeadlines(store,{addon:'connection-check',action:'list'}).deadlines.filter(d=>/^disk:/.test(d.key)&&d.state==='open');
 if(old.length){
  const worked=path.join(store.state,WORKED_FOLDER,'disk.worked');
  fs.mkdirSync(path.dirname(worked),{recursive:true});fs.writeFileSync(worked,'');
  for(const deadline of old)if(due(store,day,['check',deadline.slug]).status!==0)failures.push(deadline.slug);
 }
 if(store.get('notifications','connection-disk')?.status==='pending')await bell(store,{id:'connection-disk',status:'resolved',resolved_at:new Date(clock()).toISOString()});
 let record=readKeeperRecord(store.root),reading=null,ran=false,told=false;
 const host=readHostDisk(store.root,clock()),fuller=p=>host?.percent==null?p:p===null?host.percent:Math.max(p,host.percent);
 try{reading=percent(store.root);}catch{failures.push('the disk\'s reading');}
 reading=fuller(reading);
 // The keeper's record keeps the day the owner was told; when it cannot be kept, nothing is said,
 // so a record that cannot be written never makes the notice come every day.
 const remember=next=>{try{writeKeeperRecord(store.root,next,atomic);return true;}catch{failures.push('the keeper\'s record');return false;}};
 if(reading!==null&&reading>=KEEP_BELOW){
  try{
   const result=keep({root:store.root,home,server:true});
   record=rememberRun(record,result,'check');ran=true;
   if(result.after!==null)reading=fuller(result.after);
  }catch{failures.push('freeing space');}
 }
 if(reading!==null&&reading>=TELL_AT&&!(record.told&&daysBetween(record.told,day)<WEEK_DAYS)&&remember({...record,told:day})){
  try{
   const here=measure(places({root:store.root,home,server:true,declared:readDeclarations(store.root).folders}));
   const notice=diskNotice({percent:reading,freed:freedSince(record,clock()-WEEK_DAYS*DAY_MS)+(host?.freed||0),
    places:[...here,...(host?.places||[])].sort((a,b)=>b.bytes-a.bytes).slice(0,3),used:used(store.root)});
   tellOwner(store,{id:`${CONNECTION_NOTICE_PREFIX}disk-${day}`,text:notice.text,about:notice.about,facts:notice.facts});
   record={...record,told:day};told=true;
  }catch{failures.push('the notice');}
 }
 remember(record);
 // A reminder that waits for the disk (tools/due.js, connection-ok) reads it from the check's record:
 // working under KEEP_BELOW. A disk that could not be read leaves the last finding as it was.
 if(reading!==null){
  try{const saved=readCheckRecord(store);atomic(path.join(store.state,RECORD_FILE),JSON.stringify({...saved,day:saved.day||day,connections:{...saved.connections,disk:{set_up:true,ok:reading<KEEP_BELOW,percent:reading}}},null,2)+'\n');}
  catch{failures.push('the check\'s record');}
 }
 if(failures.length)throw new Error('The disk check could not finish: '+[...new Set(failures)].join(', '));
 return {percent:reading,ran,told};
}
