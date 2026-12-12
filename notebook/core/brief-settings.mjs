// THE MORNING BRIEF'S SETTINGS (2.0.0-beta.44, ticket 18, #1466).
//
// Settings had no place for the brief: its hour was one routine among the others, its language could
// not be chosen, and the sources this release adds (areas and what is at stake, calendar links, Gmail
// and LinkedIn, each source's one sentence) could not be set, changed or removed anywhere but in the
// installers. This file is what Settings > Morning brief reads and does (ui/src/local/MorningBrief.tsx,
// through the owner-only routes /api/brief/settings in server/main.mjs):
//
//   briefSettingsView(...)       everything the section shows; never a secret and never a link: a
//                                calendar shows its name only, a feed its site's name, a search its words
//   briefSettingsOperation(...)  one operation per request: language, area-save, area-remove, propose,
//                                preview, confirm, calendar-add, calendar-remove, calendar-check,
//                                source-note, source-switch, source-remove, observed-state, send-now,
//                                gmail-connect
//   briefLinkedin(...)           how many emails LinkedIn sent the connected Gmail in 21 days
//
// The work itself is the release's own modules': the language (brief-language.mjs), the sources and
// their deletion (brief-items.mjs), Gmail and LinkedIn (brief-mail.mjs), calendars by their secret link
// (brief-calendar.mjs), the areas and their sites and searches (brief-world.mjs). The brief's hour is
// today's routine time change (personal-operation `routine-change`, NativeScheduler.retime), which the
// section calls itself; "Send me a brief now" is today's manual run of the brief's routine
// (NativeScheduler.startRun, `hermes cron run <id>`), which collects first and delivers where the brief
// goes.
//
// A CALENDAR'S SECRET LINK goes from the request straight to addCalendarLink and nowhere else: never into
// an answer, a log, a setting or an error. Whatever goes wrong while adding, the answer is a sentence
// chosen by its kind here, never the error's own text. The link is locked on the computer that adds it
// and read only there (brief-calendar.mjs), so a calendar is added only on the computer that writes the
// brief, and the section says so on any other.
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {briefSources,saveBriefSource,removeBriefSource,readStatus,collectedOn,plainText,observedStateOn,setObservedState} from './brief-items.mjs';
import {briefLanguage,setBriefLanguage} from './brief-language.mjs';
import {mailApi,linkedinReaches,prepareMailSources,LINKEDIN_REACH_DAYS} from './brief-mail.mjs';
import {addCalendarLink,removeCalendarLink,checkCalendarLink} from './brief-calendar.mjs';
import {briefAreas,saveArea,removeArea,proposeSources,confirmSources,previewArea,shortReason,WORLD_KINDS,SEARCH_GAP_MS} from './brief-world.mjs';
import {nativeJobs} from './native-scheduler.mjs';
import {cronOf,cronCalendar} from './routine-times.mjs';
import {dayOf} from './trackers.mjs';
import {now as clockNow} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';

const C=createRequire(import.meta.url)('../../tools/calendula.js');
// The observed state of the world (ticket 16): its site, credited and linked wherever the switch is shown.
const {LINK:OBSERVED_STATE_LINK}=createRequire(import.meta.url)('../../tools/observed-state.js');

// How long each setup step takes, in minutes: {gmail_app_password_minutes, calendar_link_minutes,
// telegram_qr_minutes}. The release step writes the measured ones; a step not in the file is not shown.
export const SETUP_TIMES_FILE=fileURLToPath(new URL('./brief-setup-times.json',import.meta.url));
const SETUP_STEPS=['gmail_app_password_minutes','calendar_link_minutes','telegram_qr_minutes'];
export function setupTimes(file=SETUP_TIMES_FILE){
 let read=null;try{read=JSON.parse(fs.readFileSync(file,'utf8').replace(/^﻿/,''));}catch{}
 return Object.fromEntries(SETUP_STEPS.map(step=>[step,Number.isFinite(read?.[step])&&read[step]>0?read[step]:null]));
}

// A calendar's failure in plain words, by its kind. Never the error's own text, so nothing it might
// carry can reach the page; the kinds are brief-calendar.mjs's and tools/calendula.js's.
const CALENDAR_WORDS={
 'not-https':'A calendar\'s secret address starts with https:// or webcal://. An address starting with http:// would carry your calendar unprotected, so Godspeed does not take it. Nothing was kept.',
 'not-a-link':'That is not a calendar\'s address. Copy the secret address in iCal format from your calendar\'s settings. Nothing was kept.',
 refused:'The calendar refused its secret address: it was probably reset, or the calendar was removed. Copy its new secret address and add the calendar again.',
 unreachable:'The calendar did not answer. Godspeed tries again at the next collection, before your next brief.',
 'not-a-calendar':'That address does not give a calendar. Copy the secret address in iCal format from your calendar\'s settings.',
 'too-large':'The calendar is larger than 10 MB, so Godspeed does not read it.',
 'no-link-here':'This calendar\'s secret address is kept on the computer it was added on, not on this one, so this computer cannot read it.',
 'no-lock':'The calendar\'s secret address could not be locked away, or opened again, on this computer. Remove the calendar and add it again.',
 'reader-failed':'The calendar program could not list the calendar\'s events. Godspeed tries again at the next collection.',
 'not-supported':'The calendar program does not run on this kind of computer yet.',
 'not-installed':'The calendar program is not on this computer and could not be installed. Godspeed tries again at the next collection.',
 integrity:'The calendar program Godspeed downloaded was not the one it expected, so it was not used. Godspeed tries again at the next collection.',
 'link-in-command-line':'The calendar\'s address was given in a command line, where other programs could read it, so nothing was kept.',
 'not-a-source':'There is no such calendar in your brief.',
 failed:'The calendar could not be read.',
};
export const calendarWords=kind=>CALENDAR_WORDS[kind]||CALENDAR_WORDS.failed;

// The words of a source's failure that may go to the page: a calendar's by its kind, anyone else's own
// sentence with every address cut to its site (brief-world.mjs shortReason).
const failureWords=(kind,entry)=>kind==='calendar'?calendarWords(entry?.error_kind):entry?.error?shortReason(entry.error,null):null;

const SOURCE_ID=/^[a-z0-9][a-z0-9-]{0,62}$/;
const hostOf=value=>{try{return new URL(String(value)).hostname.toLowerCase().replace(/^www\./,'');}catch{return null;}};
const zoneOf=store=>store.get('settings','installation')?.timezone||null;

// One source as the page shows it. Only these fields, whatever else a source holds: a feed shows its
// site's name, never an address, and a calendar shows whether its secret address is on this computer.
function sourceView(source,entry,{today,zone}){
 const view={id:source.id,kind:source.kind,label:source.label,note:source.note??null,enabled:source.enabled!==false,area:typeof source.area==='string'?source.area:null};
 if(source.kind==='feed'){view.site=hostOf(source.site)||hostOf(source.url);view.maker=source.maker===true;}
 if(source.kind==='search'){view.query=typeof source.query==='string'?source.query:null;view.lang=typeof source.lang==='string'?source.lang:null;}
 if(source.kind==='calendar'){let here=false;try{here=C.hasLink(source.id);}catch{}view.link_here=here;}
 view.last=entry&&typeof entry==='object'?{
  ok:entry.ok===true,
  today:!!(today&&zone&&collectedOn(entry,today,zone)),
  at:typeof entry.collected_at==='string'?entry.collected_at:null,
  count:Number.isInteger(entry.count)?entry.count:null,
  error_kind:entry.ok===true?null:typeof entry.error_kind==='string'?entry.error_kind:'failed',
  words:entry.ok===true?null:failureWords(source.kind,entry),
 }:null;
 return view;
}

// The brief's routine on this computer: its id, its time and days, whether it is paused, where it delivers.
function briefRoutine(scheduler){
 const job=scheduler.notificationJob('morning-brief');
 if(!job)return null;
 const calendar=cronCalendar(cronOf(job)),row=nativeJobs(scheduler.home,scheduler.device).find(j=>j.id===job.id);
 return {id:job.id,time:calendar?.times?.length===1?calendar.times[0]:null,times:calendar?.times||null,weekdays:calendar?.weekdays||null,paused:!!row?.paused,
  delivery:/telegram/i.test(String(job.deliver||''))?'telegram':'notebook'};
}

const gmailOf=api=>{
 try{const state=api.gmailState?.()||{};return {connected:!!state.connected,address:state.connected&&state.address?String(state.address).toLowerCase():null};}
 catch{return {connected:false,address:null};}
};

// EVERYTHING THE SECTION SHOWS. here: this computer writes the brief (it runs the routines); on any
// other the hour, calendars and Gmail are said to be set there.
export function briefSettingsView({store,scheduler,api=mailApi(),platform=process.platform,now=clockNow()}){
 const here=scheduler.owns(),zone=zoneOf(store),today=zone?dayOf(now,zone):null;
 const gmail=gmailOf(api);
 // A Gmail connected on this computer gets its two sources at once, not at the next collection
 // (brief-mail.mjs); only where the brief is written, since the record is synced.
 if(here&&gmail.connected)try{prepareMailSources(store,{api});}catch{}
 const status=readStatus(store.root),routine=here?briefRoutine(scheduler):null;
 return {
  available:true,
  here,
  owner:here?null:scheduler.owner(),
  when:{routine,zone},
  language:briefLanguage(store),
  areas:briefAreas(store),
  sources:briefSources(store).map(source=>sourceView(source,status[source.id],{today,zone})),
  // Off unless the person switched it on; the line is printed as Observed State builds it (brief-closing.mjs).
  observed_state:{on:observedStateOn(store),site:'Observed State',author:'Angel Cabrera',link:OBSERVED_STATE_LINK},
  gmail:{...gmail,window:platform==='win32'},
  setup_times:setupTimes(),
  search_seconds:Math.round(SEARCH_GAP_MS/1000),
 };
}

// HOW MANY EMAILS LINKEDIN SENT THE CONNECTED GMAIL in the last 21 days, by header only (no mail is
// opened). Asked of Gmail at most once an hour per address, and given up on after 30 seconds.
const LINKEDIN_CACHE_MS=3600000,LINKEDIN_WAIT_MS=30000;
const linkedinCache=new Map();
export async function briefLinkedin({api=mailApi(),now=clockNow(),cache=linkedinCache}={}){
 const gmail=gmailOf(api);
 if(!gmail.connected)return {connected:false,count:null,days:LINKEDIN_REACH_DAYS};
 const kept=cache.get(gmail.address);
 if(kept&&Math.abs(now.getTime()-kept.at)<LINKEDIN_CACHE_MS)return kept.answer;
 let timer;
 try{
  const count=await Promise.race([linkedinReaches('gmail',{now,api}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('slow')),LINKEDIN_WAIT_MS);})]);
  const answer={connected:true,count,days:LINKEDIN_REACH_DAYS,error:null};
  cache.set(gmail.address,{at:now.getTime(),answer});
  return answer;
 }catch{
  return {connected:true,count:null,days:LINKEDIN_REACH_DAYS,error:'Gmail could not be asked just now how many emails LinkedIn sent. Open this page again later.'};
 }finally{clearTimeout(timer);}
}

// THE OPERATIONS. Each returns {status, body}; a refusal is a plain sentence (status 400).
const say=(status,body)=>({status,body});
const refuse=(error,more={})=>say(400,{error,...more});
const findSource=(store,id)=>SOURCE_ID.test(String(id||''))?briefSources(store).find(s=>s.id===id)||null:null;
const elsewhere=(scheduler,what)=>'Your brief is written on the computer named "'+scheduler.owner()+'". '+what;

// The sources a proposal or the page hands back for a preview or to confirm: only the fields those
// take, at most 30 of them.
function worldChoice(list){
 if(!Array.isArray(list))return null;
 return list.slice(0,30).filter(s=>s&&typeof s==='object'&&WORLD_KINDS.includes(s.kind)).map(s=>s.kind==='feed'
  ?{kind:'feed',...(typeof s.id==='string'?{id:s.id}:{}),url:String(s.url||''),site:typeof s.site==='string'?s.site:null,label:typeof s.label==='string'?s.label:null,maker:s.maker===true}
  :{kind:'search',...(typeof s.id==='string'?{id:s.id}:{}),query:String(s.query||''),lang:String(s.lang||''),label:typeof s.label==='string'?s.label:null});
}
const areaId=value=>typeof value==='string'?value:value?.id;

async function addCalendar(input,{store,scheduler,signal}){
 // The address is read once, here, and handed to addCalendarLink; it is never put in an answer or a log.
 const url=typeof input.url==='string'?input.url:'';
 if(!scheduler.owns())return refuse(elsewhere(scheduler,'A calendar\'s secret address stays locked on the computer that reads it, so add the calendar in Settings on that computer.'),{error_kind:'elsewhere'});
 try{
  const added=await addCalendarLink(store,{label:plainText(input.label,80)||'Calendar',url,note:typeof input.note==='string'?input.note:null},{signal});
  return say(200,{calendar:{id:added.id,label:added.label,note:added.note??null,events:Number.isInteger(added.events)?added.events:null}});
 }catch(error){
  const kind=typeof error?.kind==='string'&&CALENDAR_WORDS[error.kind]?error.kind:'failed';
  return refuse(calendarWords(kind),{error_kind:kind});
 }
}

export async function briefSettingsOperation(input,{store,scheduler,provider=null,api=mailApi(),platform=process.platform,signal=null}){
 if(!input||typeof input!=='object'||Array.isArray(input))return refuse('Send one operation, like {"op": "language", "language": "de"}.');
 const op=String(input.op||'');
 switch(op){
  case 'language':return say(200,{language:setBriefLanguage(store,input.language)});
  case 'area-save':{
   const area=input.area&&typeof input.area==='object'?input.area:{};
   // With an id it changes that area, its sources and what they collected staying; its languages stay
   // unless given. Without one it is a new area, never a second one of a name already followed.
   const areas=briefAreas(store),changed=area.id!==undefined&&area.id!==null&&area.id!==''?areas.find(a=>a.id===area.id):null;
   if(area.id!==undefined&&area.id!==null&&area.id!==''&&!changed)return refuse('There is no such area in your brief.');
   const named=String(area.name??'').trim().toLowerCase(),twin=named?areas.find(a=>a.id!==changed?.id&&a.name.trim().toLowerCase()===named):null;
   if(twin)return refuse('You already follow '+twin.name+'. Change its name or what is at stake with its Change button.');
   const languages=area.languages!==undefined?area.languages:changed?changed.languages:undefined;
   return say(200,{area:saveArea(store,{id:changed?.id,name:area.name,stake:area.stake,...(languages!==undefined?{languages}:{})})});
  }
  case 'area-remove':return say(200,removeArea(store,areaId(input.area)));
  case 'propose':{
   if(typeof provider!=='function')return refuse('Godspeed needs your AI to find where to look. Connect one under Your AI, then try again.');
   return say(200,await proposeSources(areaId(input.area),{provider,store,now:clockNow(),signal}));
  }
  case 'preview':return say(200,{preview:await previewArea(areaId(input.area),worldChoice(input.sources),{store,now:clockNow(),signal})});
  case 'confirm':{
   const chosen=worldChoice(input.sources);if(!chosen)return refuse('Choose the sites and searches to use as a list.');
   confirmSources(store,areaId(input.area),chosen);
   return say(200,{area:areaId(input.area),sources:briefSources(store).filter(s=>s.area===areaId(input.area)).map(s=>s.id)});
  }
  case 'calendar-add':return addCalendar(input,{store,scheduler,signal});
  case 'calendar-remove':{
   const source=findSource(store,input.id);
   if(!source||source.kind!=='calendar')return refuse(calendarWords('not-a-source'));
   removeCalendarLink(store,source.id);
   return say(200,{removed:source.id});
  }
  case 'calendar-check':{
   const checked=await checkCalendarLink(store,String(input.id||''),{now:clockNow(),signal});
   return say(200,{id:String(input.id||''),ok:checked.ok,events_today:checked.events_today,error_kind:checked.error_kind,words:checked.ok?null:calendarWords(checked.error_kind)});
  }
  case 'source-note':
  case 'source-switch':{
   const source=findSource(store,input.id);if(!source)return refuse('There is no such source in your brief.');
   if(op==='source-switch'&&typeof input.enabled!=='boolean')return refuse('Switch a source on or off with true or false.');
   // The observed state line is the setting brief.observed_state, not a saved source, and is printed as built.
   if(source.kind==='observed-state'){
    if(op==='source-note')return refuse('The observed state of the world is printed exactly as its site builds it, so it takes no sentence of yours.');
    return say(200,{source:{id:source.id,note:null,enabled:setObservedState(store,input.enabled)}});
   }
   if(op==='source-note'&&input.note!==null&&typeof input.note!=='string')return refuse('A source\'s sentence for the brief is one sentence.');
   const saved=saveBriefSource(store,{...source,...(op==='source-note'?{note:input.note}:{enabled:input.enabled})});
   return say(200,{source:{id:saved.id,note:saved.note,enabled:saved.enabled}});
  }
  case 'source-remove':{
   const source=findSource(store,input.id);if(!source)return refuse('There is no such source in your brief.');
   if(source.kind==='watch')return refuse('Your watch topics stay one source of the brief: switch them off here, or remove a topic under Sources to watch.');
   if(source.kind==='calendar')removeCalendarLink(store,source.id);
   else if(source.kind==='observed-state')setObservedState(store,false);
   else removeBriefSource(store,source.id);
   return say(200,{removed:source.id});
  }
  case 'observed-state':{
   if(typeof input.on!=='boolean')return refuse('Switch the observed state of the world on or off with true or false.');
   return say(200,{observed_state:setObservedState(store,input.on)});
  }
  case 'send-now':{
   if(!scheduler.owns())return refuse(elsewhere(scheduler,'Send it from Settings on that computer.'));
   const routine=briefRoutine(scheduler);
   if(!routine)return refuse('There is no morning brief on this computer yet. Choose its hour above first.');
   // A brief asked for now has no line saying the computer was off (brief-late.mjs, ticket 40).
   scheduler.startRun(routine.id,{by:'send-now'});
   return say(200,{started:true,id:routine.id,delivery:routine.delivery});
  }
  case 'gmail-connect':{
   if(!scheduler.owns())return say(200,{started:false,words:elsewhere(scheduler,'Gmail is read there, so connect it in Settings on that computer.')});
   const askAssistant='This computer has no screen for the window that takes your app password. Ask your assistant "Connect Gmail for me": it tells you the one command to type in this computer\'s own terminal.';
   if(platform!=='win32'||typeof api.startConnect!=='function')return say(200,{started:false,words:askAssistant});
   let started=null;try{started=await api.startConnect();}catch{}
   if(!started?.started)return say(200,{started:false,words:askAssistant});
   return say(200,{started:true,words:'A window opened on this computer. In it you type your Gmail address, make an app password on the Google page it opens, and type that password in the window. It never passes through this page. When the window says you are connected, open this page again.'});
  }
  default:return refuse('Settings cannot change "'+plainText(op,40)+'" of the morning brief.');
 }
}
