// THE "NOW" NOTE (ticket #1648). Every session used to start cold: what is going on right now (open
// deadlines, the coming week, goals whose date passed, what the last days left open) lay spread over
// the notebook and nothing put it in front of the assistant. This builds one short note from those
// places, every night, and the assistant's own start-up reads it (the SessionStart hook of Claude Code
// and Codex, the Hermes plugin godspeed-context). Building it uses no AI; the nightly script has one read the chats
// for the reminders first (scripts/now-note.mjs).
//
// TWO FILES, because a calendar never leaves the computer it was read on:
//   notebook/_system/now_note/current.json   {text, built_at, day}   a record of its own type, synced.
//                                            It holds every section but the calendar.
//   .godspeed/now-calendar.json              {text, built_at, day}   this computer only (a dot folder
//                                            is never synced). It holds the calendar section.
// The two together are at most MAX_CHARS characters. The sections come in this order. Each one with
// items gets an equal share of the room first, then what a section left over goes to the others in
// order, and a section that does not fit is cut with "+N more":
//   1. deadlines past their last day and still open
//   2. what comes up in the next 7 days (last days, and target days worded "aimed for")
//   3. of those two, the ones the person's chats say something about, and the ones the chats could not
//      be checked for: they are never called open (core/reminder-record.mjs)
//   4. calendar entries of the next 7 days, titles only            (the private file)
//   5. adopted goals whose date passed, or with 14 or more days without progress
//   6. open items of the last 7 day logs, minus those a later item closes
// A day the person would like something done by is a target, never "late" or "overdue".
//
// The day logs are notes (folder_path 'Day log', source_app 'day-log', id day-log-YYYY-MM-DD) with the
// fields day, items and built_at, where an item is {id, kind: decided|done|open, who, text, cites,
// closes}. There may be none: the note is built from the rest.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {atomic,hash} from './records/store.mjs';
import {cardCommand} from './card-commands.mjs';
import {adoptedMissionControl} from './starter-workspace.mjs';
import {calendarEvents} from './brief-calendar.mjs';
import {plainText} from './brief-items.mjs';
import {localParts,addDays} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';

import {clockNow,createReminderGate} from './reminder-record.mjs';

const {createDueCommands}=createRequire(import.meta.url)('../../tools/due.js');

export const NOW_NOTE_TYPE='now_note';
export const NOW_NOTE_ID='current';
export const MAX_CHARS=1500;
export const CALENDAR_FILE='now-calendar.json';
export const DAY_LOG_FOLDER='Day log';
const AHEAD_DAYS=7,LOGS=7,NO_PROGRESS_DAYS=14,ITEM_CHARS=90;
const DAY=/^\d{4}-\d{2}-\d{2}$/;

const zoneOf=store=>store.get('settings','installation')?.timezone||'UTC';
// A text cut to `limit` characters ends at a word, never in the middle of one.
const short=(value,limit=ITEM_CHARS)=>{
 const chars=[...plainText(value,100000)];
 if(chars.length<=limit)return chars.join('');
 const cut=chars.slice(0,limit).join('');
 // The cut falls at the end of a word when the next character is a space: that word is whole, keep it.
 const whole=chars[limit]===' ',space=cut.lastIndexOf(' ');
 return (whole||space<0?cut:cut.slice(0,space)).replace(/[\s,;:.\-]+$/,'');
};
const daysBetween=(from,to)=>Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/86400000);

// ---------------------------------------------------------------- what the note is made of
// Open deadlines, as the program that owns them reads them. Read only: no copy of an old file, no roll.
export function openDeadlines(store,day,now=clockNow()){
 const rows=createDueCommands({root:store.root,commandArgs:[],date:day,now,store,copy:false}).stateRows(day,false,{strict:true});
 return rows.filter(r=>r&&(r.state==='open'||r.state==='unopened')&&!(r.snoozedUntil&&r.snoozedUntil>day)).map(r=>({slug:r.slug,state:r.state,title:short(r.title,60)||r.slug,lastDay:DAY.test(r.lastDay||'')?r.lastDay:'',targetDay:DAY.test(r.targetDay||'')?r.targetDay:'',claim:r.claim||'off',...(r.told?{told:r.told,waiting:!!r.waiting}:{})}));
}
// Those past their last day and those of the next week, apart from the ones the chats say something about (`said`)
// and the ones they could not be checked for (`unchecked`). `readTo`: when the chats were read, when they are.
// `silent`: the line that the chats of a machine stopped arriving, when one of these needs it.
export function nowDeadlines(store,day,now=clockNow()){
 const last=addDays(day,AHEAD_DAYS),deadlines=openDeadlines(store,day,now),gate=createReminderGate({root:store.root,store,now});
 const overdue=deadlines.filter(d=>d.state==='open'&&d.lastDay&&d.lastDay<day).sort((a,b)=>a.lastDay.localeCompare(b.lastDay)||a.title.localeCompare(b.title)).map(d=>({...d,kind:'last',day:d.lastDay}));
 const coming=deadlines.flatMap(d=>d.lastDay&&d.lastDay>=day&&d.lastDay<=last?[{...d,kind:'last',day:d.lastDay}]:!d.lastDay&&d.targetDay&&d.targetDay>=day&&d.targetDay<=last?[{...d,kind:'target',day:d.targetDay}]:[])
  .sort((a,b)=>a.day.localeCompare(b.day)||a.title.localeCompare(b.title));
 const open=d=>d.claim==='open'||d.claim==='off',all=[...overdue,...coming];
 return {overdue:overdue.filter(open),coming:coming.filter(open),said:all.filter(d=>d.claim==='told').map(d=>({...d,words:gate.told(d,day)})),unchecked:all.filter(d=>d.claim==='unknown'),
  readTo:gate.readTo(),silent:all.length?gate.silent():''};
}

// Adopted goals that need a look: their date passed, or no progress for 14 days or more. A goal with
// no progress recorded yet counts from the day it was filed.
// The goal cards of an adopted mission control, read by tools/goals.js in a child process: a card with
// a name or a link it cannot use makes that program exit, which must only empty this section.
function adoptedPlan(root,day){
 const script=fileURLToPath(new URL('../../tools/goals.js',import.meta.url));
 const run=spawnSync(process.execPath,[script,'attention','--json','--date',day,'--godspeed',root],{cwd:root,encoding:'utf8',windowsHide:true,shell:false,timeout:15000,env:{...process.env,GODSPEED_ROOT:root}});
 if(run.status!==0)throw Error('The goal cards could not be read');
 return JSON.parse(run.stdout);
}

export function goalsToLook(store,day){
 let plan;
 try{
  // An adopted mission control keeps its goals as cards in goals/*.md, and its notebook table may hold
  // none of them: read the cards directly (this only reads). A starter-born one keeps them as records.
  plan=adoptedMissionControl(store.root)
   ?adoptedPlan(store.root,day)
   :JSON.parse(String(cardCommand(store,{card:'goals',args:['attention','--json','--date',day]}).result||'null'));
 }catch{return [];}
 if(!plan||typeof plan!=='object')return [];
 const seen=new Set(),out=[];
 for(const row of [...(plan.protected||[]),...(plan.active||[]),...(plan.quiet||[]),...Object.values(plan.under||{}).flat()]){
  if(!row||typeof row.id!=='string'||seen.has(row.id)||row.status!=='adopted')continue;
  seen.add(row.id);
  const passed=Number.isInteger(row.daysLeft)&&row.daysLeft<0,since=Number.isInteger(row.sinceProgress)?row.sinceProgress:(DAY.test(row.filed||'')&&row.filed<=day?daysBetween(row.filed,day):null),still=since!==null&&since>=NO_PROGRESS_DAYS;
  if(!passed&&!still)continue;
  out.push({id:row.id,title:short(row.title,60)||row.id,passedOn:passed?addDays(day,row.daysLeft):'',noProgressDays:still?since:0});
 }
 return out;
}

// The open items of the newest day logs that are well formed, minus every item a later one closes.
export function openItems(store,day){
 const logs=store.list('notes').filter(n=>n.source_app==='day-log'&&n.folder_path===DAY_LOG_FOLDER&&!n.is_trashed&&DAY.test(String(n.day||''))&&String(n.day)<=day&&Array.isArray(n.items))
  .sort((a,b)=>String(b.day).localeCompare(String(a.day))).slice(0,LOGS);
 const closed=new Map();
 for(const log of logs)for(const item of log.items)if(item&&Array.isArray(item.closes))for(const id of item.closes)if(typeof id==='string'&&(!closed.has(id)||String(log.day)>closed.get(id)))closed.set(id,String(log.day));
 const out=[],seen=new Set();
 for(const log of [...logs].reverse())for(const item of log.items){
  if(!item||item.kind!=='open'||typeof item.text!=='string'||!item.text.trim()||typeof item.id!=='string'||seen.has(item.id))continue;
  seen.add(item.id);
  if(closed.has(item.id)&&closed.get(item.id)>=String(log.day))continue;
  out.push({id:item.id,day:String(log.day),text:short(item.text)});
 }
 return out.sort((a,b)=>b.day.localeCompare(a.day)||a.id.localeCompare(b.id));
}

// The calendar entries of the next week, titles only: "2026-12-23 14:00 Dentist". A timed entry that
// already ended today is left out; an all-day entry carries no time.
export function calendarLines(events,{day,now,zone,last}){
 const out=[];
 // Routines are no news: a daily series, and any title that falls on 3 or more different days of the
 // window (a weekday series comes as "other"). Single and weekly entries stay.
 const dayOf=e=>e.allDay?String(e.start).slice(0,10):localParts(new Date(Date.parse(e.start)),zone).date;
 const days=new Map();
 for(const e of events)if(e.title&&Number.isFinite(Date.parse(e.start))){const k=e.title.toLowerCase();if(!days.has(k))days.set(k,new Set());days.get(k).add(dayOf(e));}
 for(const e of events){
  const start=Date.parse(e.start),end=Date.parse(e.end||'');
  if(!e.title||e.repeat==='daily'||(days.get(e.title.toLowerCase())?.size||0)>=3)continue;
  if(!e.allDay&&Number.isFinite(end)&&end<now.getTime())continue;
  const first=e.allDay?String(e.start).slice(0,10):localParts(new Date(start),zone).date;
  const shown=first<day?day:first;
  if(shown>last)continue;
  out.push({when:shown+(e.allDay?'':' '+localParts(new Date(start),zone).hm),title:e.title});
 }
 // The same entry kept in two calendars is said once.
 return out.sort((a,b)=>a.when.localeCompare(b.when)||a.title.localeCompare(b.title)).filter((e,i,all)=>i===0||e.when!==all[i-1].when||e.title!==all[i-1].title);
}

// ---------------------------------------------------------------- the words
// One section as a line that fits in `room` characters: as many items as fit, then "(+N more)".
// A section of which not even the first item fits says only how many there are.
export function fitSection(label,items,room){
 if(!items.length||room<=label.length)return '';
 for(let shown=items.length;shown>=1;shown--){
  const line=label+items.slice(0,shown).join('; ')+(shown<items.length?' (+'+(items.length-shown)+' more)':'');
  if(line.length<=room)return line;
 }
 const line=label+'+'+items.length+' more';
 return line.length<=room?line:'';
}

// The note from its parts. `text` is everything but the calendar (the synced record), `calendar` the
// calendar section (the private file); text and calendar together are at most `max` characters.
export function composeNowNote({day,overdue=[],coming=[],said=[],unchecked=[],readTo=null,silent='',calendar=[],goals=[],open=[]},{max=MAX_CHARS}={}){
 const head='Now, as of '+day+'.'+(readTo?' Your chats are in it up to '+(readTo.date===day?'':readTo.date+' ')+readTo.hm+', nothing said later.':'')+(silent?' '+silent:'');
 const when=d=>d.kind==='target'?'aimed for '+d.day:'last day '+d.day;
 let room=max-head.length-1;
 const defs=[
  ['Open and past their last day: ',overdue.map(d=>d.title+' (last day '+d.lastDay+')')],
  ['Coming up in the next 7 days: ',coming.map(d=>d.title+(d.kind==='target'?' (aimed for '+d.day+')':' (last day '+d.day+')'))],
  ['Something was said about these, so they may already be done: ',said.map(d=>d.title+' ('+when(d)+'; '+d.words+')')],
  ['Your chats could not be checked for these, so they may already be done: ',unchecked.map(d=>d.title+' ('+when(d)+')')],
  ['Calendar, next 7 days: ',calendar.map(c=>c.when+' '+c.title)],
  ['Goals to look at: ',goals.map(g=>g.title+' ('+[g.passedOn?'its date, '+g.passedOn+', has passed':'',g.noProgressDays?'no progress for '+g.noProgressDays+' days':''].filter(Boolean).join(', ')+')')],
  ['Left open in the recent day logs: ',open.map(o=>o.text)],
 ];
 // Fair room: every section with items gets an equal share first; what a section did not use goes to
 // the others in order. No section is starved by an earlier one.
 const live=defs.filter(([,items])=>items.length).length||1,share=Math.floor(room/live);
 const cost=line=>line?line.length+1:0;
 const lines=defs.map(([label,items])=>fitSection(label,items,share-1));
 let spare=room-lines.reduce((n,l)=>n+cost(l),0);
 defs.forEach(([label,items],i)=>{
  if(!items.length||spare<=0)return;
  const wider=fitSection(label,items,lines[i]?lines[i].length+spare:spare-1);
  if(wider.length>lines[i].length){spare-=cost(wider)-cost(lines[i]);lines[i]=wider;}
 });
 const calendarAt=defs.findIndex(([label])=>label.startsWith('Calendar')),three=lines[calendarAt];
 const parts=lines.filter((line,i)=>line&&i!==calendarAt);
 return {text:[head,...(parts.length||three?parts:['Nothing is open or coming up that I know of.'])].join('\n'),calendar:three};
}

// ---------------------------------------------------------------- building and keeping
// readEvents: what reads the calendars (the tests give a fake one).
export async function buildNowNote(store,{now=clockNow(),signal=null,calendar=true,readEvents=calendarEvents}={}){
 const zone=zoneOf(store),day=localParts(now,zone).date,last=addDays(day,AHEAD_DAYS);
 let deadlines={};try{deadlines=nowDeadlines(store,day,now);}catch{}
 let goals=[];try{goals=goalsToLook(store,day);}catch{}
 let open=[];try{open=openItems(store,day);}catch{}
 let lines=[],notChecked=[];
 if(calendar){
  try{const read=await readEvents(store,{first:day,last,now,signal});lines=calendarLines(read.events,{day,now,zone,last});notChecked=read.notChecked;}catch{}
 }
 const {text,calendar:section}=composeNowNote({day,...deadlines,calendar:lines,goals,open});
 return {text,calendar:section,day,built_at:now.toISOString(),notChecked};
}

// The synced record, rewritten in place. Every earlier version it replaces would stay as a history copy
// (records/store.mjs commit), so a nightly rewrite would grow without end: the copy it leaves is taken
// away again, as due-records.mjs does for the reminders' own log.
// forgotten_at: words of a forgotten chat were in it, so no computer keeps the version before (forget-chat.mjs).
export function saveNowNote(store,{text,day,built_at,forgotten_at}){
 return store.withLock(()=>{
  const old=store.get(NOW_NOTE_TYPE,NOW_NOTE_ID);
  const record=store.prepare(NOW_NOTE_TYPE,{id:NOW_NOTE_ID,uid:hash('now-note/current').slice(0,32),text,day,built_at,...(forgotten_at?{forgotten_at}:{})},old);
  store.commit([record]);
  const gone=old?['record_history/'+old.uid+'-'+old.revision+'-'+old._hash.slice(0,12)].filter(key=>store.get('record_history',key.slice('record_history/'.length))):[];
  if(gone.length)store.commit([],{removeKeys:gone});
  return record;
 });
}
export function readNowNote(store){
 const record=store.get(NOW_NOTE_TYPE,NOW_NOTE_ID);
 return record&&!record.removed_at&&typeof record.text==='string'?{text:record.text,day:record.day,built_at:record.built_at}:null;
}
export const calendarFile=store=>path.join(store.state,CALENDAR_FILE);
export function saveNowCalendar(store,{text,day,built_at}){atomic(calendarFile(store),JSON.stringify({text,built_at,day})+'\n');}
export function readNowCalendar(store){try{const part=JSON.parse(fs.readFileSync(calendarFile(store),'utf8'));return typeof part?.text==='string'?part:null;}catch{return null;}}

// Build and keep it, as the nightly routine and `--print` do. Returns what was built.
export async function refreshNowNote(store,options={}){
 const built=await buildNowNote(store,options);
 saveNowNote(store,built);
 saveNowCalendar(store,{text:built.calendar,day:built.day,built_at:built.built_at});
 return built;
}
