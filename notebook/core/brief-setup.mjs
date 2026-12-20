// THE NEW MORNING BRIEF, SET UP ONCE (2.0.0-beta.44, ticket 19, #1467).
//
// Every way into Godspeed sets the brief up here: the server installer and the one-click server's
// setup chat through scripts/brief-setup.mjs, the notebook's first setup form through
// NativeScheduler.configure. The answers are the brief's hour, the person's zone and language, one
// area and its stake, Observed State's line and one calendar by its secret link; the routine is the
// notebook's own script brief (NativeScheduler.makeBrief), with the zone and catch-up, and when this
// made it the first brief is written at once. Running it again with the same answers changes nothing.
//
// Until this release the server installer's "yes" made no brief at all: its kb_cron_job came from the
// shared install code, failed behind an `|| true`, and only an AI-written job named "morning-brief"
// made by an earlier installer was edited. That job, and the starter recipe's "Morning brief", become
// the script brief on the first tick after the update (NativeScheduler.followBrief), once, and
// moveOver below keeps the one thing such a person still has to do: the next brief opens with one
// program line, in the brief's language, asking for the calendar's secret address, when none is set.
//
// No secret passes through here on a command line, in a log or in a message: the calendar's link
// comes on standard input (scripts/brief-setup.mjs) and goes straight to addCalendarLink, which keeps
// it locked with age on this computer.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {atomic} from './records/store.mjs';
import {LANGUAGES,setBriefLanguage,briefLanguage} from './brief-language.mjs';
import {setObservedState,observedStateOn,briefSources} from './brief-items.mjs';
import {saveArea,briefAreas,RSS_FEEDS_SKILL,feedReaderPath} from './brief-world.mjs';
import {addCalendarLink,calendarLink} from './brief-calendar.mjs';
import {prepareMailSources} from './brief-mail.mjs';
import {BRIEF_SCRIPT,BRIEF_JOB,isBriefJob,isManagedBriefScript,preferredBriefScript,readNotebookRoutines} from './notebook-routines.mjs';
import {cronOf,cronCalendar,calendarCron} from './routine-times.mjs';
import {telegramInHermes,writeRoutineFiles} from './starting-routines.mjs';
import {assistantEnvironment} from './assistant-files.mjs';
import {jobsOf,markAsked,dropAsked} from './brief-late.mjs';
import {readConfigValue} from './hermes-config.mjs';
import {words} from './brief-words.mjs';

const require=createRequire(import.meta.url);
const EVERY_DAY=[0,1,2,3,4,5,6];
export const DEFAULT_HOUR='07:00';
// The AI-written brief earlier versions of server/install-hermes.sh made with kb_cron_job.
export const SERVER_BRIEF_JOB='morning-brief';

export const systemZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
export const validZone=zone=>{try{return typeof zone==='string'&&!!zone&&!!new Intl.DateTimeFormat('en',{timeZone:zone});}catch{return false;}};
// The zone Hermes runs its jobs in when a job names none: HERMES_TIMEZONE, then `timezone` in its
// config.yaml, then this computer's (hermes-config.mjs). An installation made here for a brief an
// earlier installer made takes it, so that brief keeps its real hour.
export function hermesZone(home,env=process.env){
 const named=String(env.HERMES_TIMEZONE||'').trim();if(validZone(named))return named;
 let text='';try{text=fs.readFileSync(path.join(home,'config.yaml'),'utf8');}catch{}
 const value=readConfigValue(text,['timezone']),zone=typeof value==='string'?value.trim().replace(/^(["'])(.*)\1$/,'$2'):'';
 return validZone(zone)?zone:systemZone();
}
// "7:30", "07:30" and "7" are 07:30, 07:30 and 07:00; anything else is null.
export function briefHour(text){
 const m=/^([01]?\d|2[0-3])(?::([0-5]\d))?$/.exec(String(text??'').trim());
 return m?m[1].padStart(2,'0')+':'+(m[2]||'00'):null;
}

const real=folder=>{try{return fs.realpathSync(folder);}catch{return path.resolve(folder);}};
const here=(job,root)=>typeof job?.workdir==='string'&&real(job.workdir)===real(root);
const paused=job=>job.enabled===false||job.state==='paused'||!!job.paused_at;
// The server installer's AI job of this folder: named "morning-brief", no script, a prompt.
export const isServerBriefJob=(job,root)=>!!job&&job.name===SERVER_BRIEF_JOB&&!job.script&&here(job,root);
// Any brief of this folder that Godspeed made: the script brief, the starter recipe's, the server's.
const briefOfFolder=(job,root,mine)=>(job.script===BRIEF_SCRIPT&&here(job,root))||isServerBriefJob(job,root)||(isBriefJob(job)&&(mine.has(job.id)||(job.name===BRIEF_JOB&&here(job,root))));
// The script brief of this folder: the one this machine remembers making, else the one in this folder.
export function briefRoutineOf({store,home}){
 const routines=readNotebookRoutines(store),mine=new Set(routines.jobs.filter(e=>e.key==='morning-brief').map(e=>e.id));
 const jobs=jobsOf(home).filter(job=>isManagedBriefScript(job,here(job,store.root),mine.has(job.id)));
 return preferredBriefScript(jobs,routines.briefSenderId);
}
export const hasCalendar=store=>briefSources(store).some(s=>s.kind==='calendar');

// MOVING OVER, ONCE PER COMPUTER: .godspeed/brief-moved.json, which never travels, written the first
// time a tick or this setup runs after the update. {at, had_brief, line: 'due'|'none'|'shown',
// again?}. had_brief: a brief of this folder was already there, so this person had a brief before the
// new one. line 'due' arms the one program line of the next brief (newsLine); a new person, and one
// with a calendar already, gets 'none'. again: the command that sets the brief up again, where there
// is no notebook to open (a server installed with the installer).
const movedFile=store=>path.join(store.state,'brief-moved.json');
export function readMoved(store){try{const value=JSON.parse(fs.readFileSync(movedFile(store),'utf8'));return value&&typeof value==='object'&&!Array.isArray(value)?value:null;}catch{return null;}}
const writeMoved=(store,value)=>atomic(movedFile(store),JSON.stringify(value,null,1)+'\n');

// The first time after the update: the marker, and a brief without a language of its own gets the
// installation's, else English. Then the old briefs become the script brief (followBrief, which since
// this release also knows the server installer's job). Only on the machine that runs the routines.
export async function moveOver({store,scheduler,again=null,now=new Date()}){
 if(!scheduler.owns())return {moved:[],marker:readMoved(store)};
 let marker=readMoved(store);
 if(!marker){
  const mine=new Set(readNotebookRoutines(store).jobs.map(e=>e.id)),had=jobsOf(scheduler.home).some(j=>briefOfFolder(j,store.root,mine));
  marker={at:now.toISOString(),had_brief:had,line:had&&!hasCalendar(store)?'due':'none',...(again?{again}:{})};
  const installation=store.get('settings','installation');
  if(had&&installation){
   const saved=String(installation.language||'').trim().toLowerCase();
   if(!Object.hasOwn(LANGUAGES,saved))setBriefLanguage(store,Object.hasOwn(LANGUAGES,saved.slice(0,2))?saved.slice(0,2):'en');
  }
  writeMoved(store,marker);
 }else if(again&&marker.line==='due'&&marker.again!==again)writeMoved(store,marker={...marker,again});
 const moved=await scheduler.followBrief();
 return {moved,marker};
}

// The one program line of the first brief written after the update, or null. Shown once: the marker
// says so from then on. A calendar added meanwhile settles it without a line. link: the notebook's
// Morning brief section, when this computer has a notebook with an address.
export function newsLine(store,{link=null,now=new Date()}={}){
 const marker=readMoved(store);
 if(marker?.line!=='due')return null;
 if(hasCalendar(store)){writeMoved(store,{...marker,line:'none',settled_at:now.toISOString()});return null;}
 const language=briefLanguage(store);
 const how=marker.again?words(language,'news.calendar.setup',{command:marker.again}):link?words(language,'news.calendar.settings',{link}):words(language,'news.calendar.settings-nolink');
 writeMoved(store,{...marker,line:'shown',shown_at:now.toISOString()});
 return words(language,'news.calendar',{how});
}

// What an installer asks before it asks anything: is there a brief here, and a calendar.
export function briefStatus({store,home}){
 const mine=new Set(readNotebookRoutines(store).jobs.map(e=>e.id));
 return {brief:jobsOf(home).some(j=>briefOfFolder(j,store.root,mine)),calendar:hasCalendar(store),owner:store.get('settings','installation')?.owner||null};
}

// The first brief, written now and delivered the way every one is. From the command line the run goes
// on after the command has finished (Hermes' `cron run` waits for the whole run, minutes with an AI).
// A person asked for it, so it leaves the mark that keeps the late line out (brief-late.mjs, ticket 40);
// by: 'setup' or 'send-now'. A command that could not start takes its mark away.
export function startDetached(scheduler,id,{by='setup'}={}){
 const zone=scheduler.store.get('settings','installation')?.timezone,env=assistantEnvironment({home:scheduler.home,workspace:scheduler.store.root});
 if(zone)env.HERMES_TIMEZONE=zone;
 let asked=null;
 try{if(jobsOf(scheduler.home).some(j=>j.id===id&&j.script===BRIEF_SCRIPT))asked=markAsked(scheduler.store.root,{by,job:id,now:scheduler.now?scheduler.now():Date.now()});}catch{}
 const child=spawn(scheduler.executable,['cron','run',id],{cwd:scheduler.store.root,env,detached:true,stdio:'ignore',windowsHide:true});
 child.on('error',()=>{dropAsked(scheduler.store.root,asked);});child.unref();
 return {started:true,id};
}

// The two things the brief reads with that live outside the folder, installed once: the pinned
// calendar reader (tools/calendula.js, about 7 MB) and Hermes' feed reader. Neither failing fails the
// setup; each says what happened in one line.
export async function installReaders({scheduler,say=()=>{},calendula=()=>require('../../tools/calendula.js').install(),run=scheduler.run}){
 try{await calendula();say('The calendar reader is installed.');}
 catch(error){say('The calendar reader could not be installed now ('+String(error?.message||error).split('\n')[0]+'). The brief installs it again before it reads a calendar.');}
 if(fs.existsSync(feedReaderPath(scheduler.home))){say('The news feed reader is installed.');return;}
 try{
  const result=await run(scheduler.executable,['skills','install',RSS_FEEDS_SKILL,'--yes'],{cwd:scheduler.home,env:assistantEnvironment({home:scheduler.home,workspace:scheduler.store.root}),windowsHide:true,shell:false,timeout:150000,maxBuffer:1024*1024});
  if(result&&typeof result.code==='number'&&result.code!==0)throw Error('exit '+result.code);
  say('The news feed reader is installed.');
 }catch(error){say('The news feed reader could not be installed now ('+String(error?.message||error).split('\n')[0]+'). The brief installs it again before it reads a feed.');}
}

// Checks every answer before anything is saved, so a wrong one changes nothing (the command line
// checks them before it checks the assistant, too).
export function checked({hour,zone,language,observedState,area,stake,calendar,deliver}){
 const out={};
 if(hour!==undefined&&hour!==null&&hour!==''){out.hour=briefHour(hour);if(!out.hour)throw Error('Give the brief\'s hour written like 07:00');}
 if(zone!==undefined&&zone!==null&&zone!==''){if(!validZone(zone))throw Error('"'+zone+'" is not a time zone. Give one like Europe/Vienna');out.zone=zone;}
 if(language!==undefined&&language!==null&&language!==''){const code=String(language).trim().toLowerCase();if(!Object.hasOwn(LANGUAGES,code))throw Error('The brief cannot be written in "'+language+'"; the languages are '+Object.keys(LANGUAGES).join(', '));out.language=code;}
 if(observedState!==undefined&&observedState!==null){if(typeof observedState!=='boolean')throw Error('Observed State is yes or no');out.observedState=observedState;}
 const name=String(area??'').trim();
 if(name){out.area=name;out.stake=String(stake??'').trim()||null;}
 else if(String(stake??'').trim())throw Error('Name the area the stake belongs to');
 if(calendar&&String(calendar.url??'').trim()){out.calendar={name:String(calendar.name??'').trim()||'Calendar',url:calendarLink(calendar.url)};}
 if(deliver!==undefined&&deliver!==null&&deliver!==''){if(!['telegram','local'].includes(deliver))throw Error('The brief is delivered to telegram or local');out.deliver=deliver;}
 return out;
}

// Sets the brief up. Every answer may be left out: an hour left out keeps the brief's hour (07:00 for
// a new one), a zone left out keeps the installation's (this computer's for a new one), a language
// left out keeps the brief's (English for a new one), Observed State left out stays as it is.
// send: 'new' writes the first brief at once when this made the routine and it can be delivered;
// 'no' never. start: how that run starts (the notebook's own startRun by default).
// Returns {routine, made, sent, elsewhere, said}.
// The routines' lock refuses a run while the assistant restarts or another routine runs
// (native-scheduler.mjs, startRun).
const busy=error=>/^The assistant is updating or another routine/.test(String(error?.message||error));
// Starts the first brief again every `every` ms, at most `tries` times, until it starts or is refused for
// another reason. The timers never keep a command alive.
export function startWhenFree(begin,{every=10000,tries=30}={}){
 return new Promise(resolve=>{
  let left=tries;
  const attempt=()=>{left--;Promise.resolve().then(begin).then(()=>resolve(true),error=>{if(left>0&&busy(error)){const t=setTimeout(attempt,every);t.unref?.();}else resolve(false);});};
  const t=setTimeout(attempt,every);t.unref?.();
 });
}
// retry: how the first brief is started again when the assistant is busy ({every, tries}; null never).
export async function setUpBrief(options={}){
 const {store,scheduler,send='new',say=()=>{},again=null,readers=false,start=(id,how)=>scheduler.startRun(id,how),now=new Date(),retry={every:10000,tries:30}}=options;
 const want=checked(options),said=[],tell=line=>{said.push(line);say(line);};
 const old=store.get('settings','installation');
 // The installation: a new one is this computer's, in the zone given or the one Hermes keeps time in.
 if(!old)await store.saveAsync('settings',{id:'installation',owner:store.device,timezone:want.zone||hermesZone(scheduler.home),delivery:'notebook'});
 else{
  const patch={};
  if(!old.owner)patch.owner=store.device;
  if(want.zone&&want.zone!==old.timezone)patch.timezone=want.zone;
  if(Object.keys(patch).length)await store.saveAsync('settings',{id:'installation',...patch});
 }
 const moved=await moveOver({store,scheduler,again,now});
 // The brief's own settings, which travel with the folder: saved wherever the brief is written.
 const installation=store.get('settings','installation');
 if(want.language&&want.language!==installation.language)setBriefLanguage(store,want.language);
 else if(!want.language&&!Object.hasOwn(LANGUAGES,String(installation.language||'')))setBriefLanguage(store,'en');
 if(want.observedState!==undefined&&want.observedState!==observedStateOn(store))setObservedState(store,want.observedState);
 if(want.area){
  const same=briefAreas(store).find(a=>a.name.toLowerCase()===want.area.toLowerCase());
  if(!same||same.name!==want.area||(want.stake&&same.stake!==want.stake))saveArea(store,{...(same?{id:same.id,languages:same.languages}:{}),name:want.area,stake:want.stake??same?.stake??null});
 }
 if(!scheduler.owns()){
  tell('Your morning brief is written on the computer named '+scheduler.owner()+', which runs your routines; your answers are saved for it. A calendar is added there, in Settings, Morning brief.');
  return {routine:null,made:false,sent:false,elsewhere:scheduler.owner(),said,moved:moved.moved};
 }
 // The routines' scripts follow this version of the kit on every run, also where no notebook ticks.
 writeRoutineFiles(scheduler.home,scheduler.workoutsFiles());
 if(want.calendar)await addCalendar(store,want.calendar,tell);
 try{prepareMailSources(store);}catch{}
 // The routine: the script brief of this folder at the hour asked for, else made at it.
 let job=briefRoutineOf({store,home:scheduler.home}),made=false;
 if(job){
  const calendar=cronCalendar(cronOf(job));
  if(want.hour&&calendar&&calendar.times.length===1&&calendar.times[0]!==want.hour){await scheduler.retime(job,{times:[want.hour],weekdays:calendar.weekdays.length?calendar.weekdays:EVERY_DAY});tell('Your morning brief now comes at '+want.hour+'.');}
  else if(want.hour&&!calendar)tell('Your morning brief runs on a rhythm, not at an hour, so its time was left as it is.');
  // An hour given now is a person asking for the brief now: a brief they had paused comes back.
  if(want.hour&&paused(job)){await scheduler.command(['resume',job.id]);tell('Your morning brief was paused; it is on again.');}
 }else{
  const id=await scheduler.makeBrief(calendarCron({times:[want.hour||DEFAULT_HOUR],weekdays:EVERY_DAY}));
  if(!id)throw Error('Hermes did not keep the morning brief. Run this again; nothing else was changed.');
  job=jobsOf(scheduler.home).find(j=>j.id===id);made=true;
  tell('Your morning brief comes every day at '+(want.hour||DEFAULT_HOUR)+', '+store.get('settings','installation').timezone+' time.');
 }
 if(made&&want.deliver&&job.deliver!==want.deliver){await scheduler.command(['edit',job.id,'--deliver',want.deliver]);job={...job,deliver:want.deliver};}
 // Its zone and its collection follow it here too, where no notebook ticks.
 await scheduler.followBriefZone().catch(()=>null);
 await scheduler.followCollectionQuietly();
 if(readers)await installReaders({scheduler,say:tell});
 let sent=false;
 if(made&&send==='new'){
  if(job.deliver==='telegram'&&!telegramInHermes(scheduler.home))tell('Your first brief comes once Telegram is connected.');
  else{try{await start(job.id,{by:'setup'});sent=true;tell('Your first brief is being written now and arrives in a few minutes.');}
  catch(error){
   // Setup has just restarted the assistant on the new time zone, and that restart can still hold the
   // routines' lock: the first run is then refused as busy. The first brief is what a new owner waits
   // for, so it is started again in the background until the assistant is free (beta.44, found by
   // first-day on #1535). Any other refusal is said as before.
   if(retry&&busy(error)){sent=true;tell('Your first brief is written as soon as the assistant is free, in a few minutes.');startWhenFree(()=>start(job.id,{by:'setup'}),retry);}
   else tell('Your first brief could not be started now ('+String(error?.message||error).split('\n')[0]+'). It comes at its hour.');
  }}
 }
 return {routine:job.id,made,sent,elsewhere:null,said,moved:moved.moved};
}

// A calendar by its secret link, once: the same link given again is not added a second time.
async function addCalendar(store,{name,url},tell){
 const C=require('../../tools/calendula.js');
 for(const source of briefSources(store).filter(s=>s.kind==='calendar')){
  let link=null;try{link=C.unlockLink(source.id);}catch{}
  if(link&&link===url){tell('The calendar "'+source.label+'" is already in your brief.');return;}
 }
 try{const added=await addCalendarLink(store,{label:name,url});tell('The calendar "'+added.label+'" is in your brief now.');}
 catch(error){tell('The calendar could not be added: '+String(error?.message||error).split('\n')[0]);}
}
