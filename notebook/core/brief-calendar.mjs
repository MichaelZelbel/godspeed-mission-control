// CALENDARS BY THEIR SECRET LINK (2.0.0-beta.44, ticket 11, #1459).
//
// Until this release the morning brief read no calendar. Reading Google Calendar through Google's
// sign-in needs an app in Google's console that expires every seven days while unverified; most
// calendars, Google's included, also offer a secret address that serves the whole calendar as one
// iCalendar file to anyone who holds it (https://support.google.com/calendar/answer/37648). This
// file keeps such a link safe and turns it into today's and tomorrow's events:
//
//   addCalendarLink(store, {label, url, note})  checks the link gives a calendar, locks it with age
//                                                on this computer and adds the brief source
//   removeCalendarLink(store, id)                deletes the locked link, the downloaded copy, the
//                                                source and everything collected from it
//   checkCalendarLink(store, id)                 {ok, events_today, error_kind}
//   collectCalendar(...)                         the collector of the kind "calendar"
//                                                (brief-collectors/calendar.mjs)
//
// THE LINK. Only https:// and webcal:// (read as https://) are taken. It is kept locked with age in
// ~/.godspeed/calendar/<source id>.age, the key beside it, the folder this account's only
// (tools/calendula.js), and never in the notebook folder, a setting, a log, a status, the chat or a
// program's command line: age gets it on its standard input, Calendula never gets it at all. The
// brief's settings record (brief-items.mjs) holds only {id, kind: 'calendar', label, note}. A
// settings record syncs to the person's other computers; the locked link does not, so a calendar
// is read on the computer it was added on (error kind no-link-here anywhere else). A calendar whose
// source is gone, also when it was removed on another computer, loses its link and copy at this
// computer's next collection (sweepCalendars).
//
// READING. The file is downloaded over HTTPS only (at most three redirects, at most 10 MB, 30
// seconds), split into one .ics file per event UID with the file's time zone blocks copied into each,
// and written to ~/.godspeed/calendar/vdir/<source id>/, the folder replaced whole every time. Then
// Calendula (pinned, tools/calendula.json) lists the events with repeating events expanded, moved
// ones moved and excluded ones dropped, run with TZ set to the installation's zone. Its window is a
// day wider on each side than today and tomorrow, and this file keeps what overlaps the person's own
// today and tomorrow: Calendula's --help calls its bounds UTC midnights, while version 1.0.0 was seen
// to read them in TZ, so neither is relied on. A cancelled occurrence is left out. Nothing here
// writes to a calendar.
//
// ERRORS, by kind (error.kind, recorded in the collection's status for the closing line and the
// failure messages): refused (the link answers 401, 403, 404 or 410: it was reset or removed),
// unreachable (no answer, a timeout, another error, a redirect that is not https or one too many),
// not-a-calendar, too-large, not-https and not-a-link (adding only), no-link-here, no-lock (age is
// missing or cannot open the link), reader-failed (Calendula could not list the events), and from
// tools/calendula.js not-supported, not-installed and integrity.
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import {spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {saveBriefSource,removeBriefSource,briefSources,plainText} from './brief-items.mjs';
import {briefLanguage} from './brief-language.mjs';
import {words} from './brief-words.mjs';
import {localParts,zonedToUtc,addDays} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';

const C=createRequire(import.meta.url)('../../tools/calendula.js');

export const DOWNLOAD_TIMEOUT_MS=30000;
export const MAX_CALENDAR_BYTES=10*1024*1024;
export const MAX_REDIRECTS=3;
// At most this many events a collection: the earliest, so today's come first (the item list keeps
// 20 a source and day).
export const MAX_EVENTS=20;
const READER_TIMEOUT_MS=30000;
const SOURCE_ID=/^[a-z0-9][a-z0-9-]{0,62}$/;
const fail=(kind,message)=>Object.assign(Error(message),{kind});
const zoneOf=store=>store.get('settings','installation')?.timezone||'UTC';

// ============================================================ the link
// The link as Godspeed reads it: webcal:// is the same address over https://.
export function calendarLink(text){
 const raw=String(text??'').trim();
 if(/^http:\/\//i.test(raw))throw fail('not-https','A calendar link starts with https:// or webcal://. An http:// link would carry your calendar unprotected, so Godspeed does not take it.');
 let url;
 try{url=new URL(raw.replace(/^webcals?:\/\//i,'https://'));}catch{throw fail('not-a-link','That is not a calendar link. Copy the secret address in iCal format from your calendar\'s settings.');}
 if(url.protocol!=='https:'||!url.hostname)throw fail('not-a-link','That is not a calendar link. Copy the secret address in iCal format from your calendar\'s settings.');
 return url.href;
}

// For the tests only: a stand-in on this computer, trusted by the certificate named in
// GODSPEED_CALENDAR_TEST_CA. Never for any other host.
function testTrust(url){
 const file=process.env.GODSPEED_CALENDAR_TEST_CA;
 if(!file||!['127.0.0.1','localhost','[::1]'].includes(url.hostname))return {};
 return {ca:fs.readFileSync(file,'utf8')};
}
function ask(url,signal){
 return new Promise((resolve,reject)=>{
  const request=https.get(url,{signal,agent:false,headers:{'user-agent':'Godspeed calendar reader','accept':'text/calendar, */*;q=0.5'},...testTrust(url)},resolve);
  request.on('error',reject);
 });
}
const UNREACHABLE='The calendar did not answer. It is tried again at the next collection.';

// The calendar's file as text. Errors carry a kind (refused, unreachable, too-large) and never the link.
export async function downloadCalendar(link,{signal=null,timeoutMs=DOWNLOAD_TIMEOUT_MS}={}){
 const every=AbortSignal.any([AbortSignal.timeout(timeoutMs),...(signal?[signal]:[])]);
 let url=new URL(link);
 for(let hop=0;;hop++){
  if(url.protocol!=='https:')throw fail('unreachable','The calendar\'s address sent Godspeed to an address that is not https, which it does not follow.');
  let response;
  try{response=await ask(url,every);}catch{throw fail('unreachable',UNREACHABLE);}
  const status=response.statusCode;
  if([301,302,303,307,308].includes(status)&&response.headers.location){
   response.resume();
   if(hop>=MAX_REDIRECTS)throw fail('unreachable','The calendar\'s address sent Godspeed on more than '+MAX_REDIRECTS+' times, so it stopped.');
   try{url=new URL(response.headers.location,url);}catch{throw fail('unreachable',UNREACHABLE);}
   continue;
  }
  if([401,403,404,410].includes(status)){response.resume();throw fail('refused','The calendar refused its secret link: the link was probably reset or the calendar removed. Copy the calendar\'s new secret address and add it again.');}
  if(status<200||status>=300){response.resume();throw fail('unreachable','The calendar answered with an error ('+status+'). It is tried again at the next collection.');}
  const tooLarge=()=>fail('too-large','The calendar file is larger than '+Math.round(MAX_CALENDAR_BYTES/1048576)+' MB, so Godspeed does not read it.');
  if(Number(response.headers['content-length'])>MAX_CALENDAR_BYTES){response.destroy();throw tooLarge();}
  const chunks=[];let size=0;
  try{
   for await(const chunk of response){size+=chunk.length;if(size>MAX_CALENDAR_BYTES){response.destroy();throw tooLarge();}chunks.push(chunk);}
  }catch(error){if(error.kind)throw error;throw fail('unreachable','The calendar stopped answering part way. It is tried again at the next collection.');}
  return Buffer.concat(chunks).toString('utf8');
 }
}

// ============================================================ the file
// Splits an iCalendar file into one file per event UID, each with the calendar's own lines (its
// version, product and X- lines) and every time zone block of the file, as Calendula's vdir store
// reads them. ok is false when the text is not a calendar: no BEGIN:VCALENDAR, or no event while it
// holds other things (a task list); an empty calendar is a calendar.
export function splitCalendar(text){
 const lines=String(text??'').replace(/^﻿/,'').split(/\r\n|\n|\r/);
 const header=[],zones=new Map(),events=new Map();
 let inCalendar=false,seenCalendar=false,ended=false,current=null,others=0;
 const unfolded=block=>block.reduce((out,line)=>{if(/^[ \t]/.test(line)&&out.length)out[out.length-1]+=line.slice(1);else out.push(line);return out;},[]);
 const property=(block,name)=>{const line=unfolded(block).find(l=>new RegExp('^'+name+'(;[^:]*)?:','i').test(l));return line?line.slice(line.indexOf(':')+1).trim():null;};
 for(const line of lines){
  if(!inCalendar){if(/^BEGIN:VCALENDAR\s*$/i.test(line)){inCalendar=true;seenCalendar=true;}continue;}
  if(current){
   current.lines.push(line);
   if(/^BEGIN:/i.test(line))current.depth++;
   else if(/^END:/i.test(line)&&--current.depth===0){
    if(current.name==='VTIMEZONE'){const id=property(current.lines,'TZID')||'zone-'+zones.size;if(!zones.has(id))zones.set(id,current.lines);}
    else if(current.name==='VEVENT'){const uid=property(current.lines,'UID')||'no-uid-'+createHash('sha256').update(current.lines.join('\n')).digest('hex').slice(0,24);if(!events.has(uid))events.set(uid,[]);events.get(uid).push(current.lines);}
    else others++;
    current=null;
   }
   continue;
  }
  const begin=/^BEGIN:([A-Za-z0-9-]+)\s*$/i.exec(line);
  if(begin){current={name:begin[1].toUpperCase(),lines:[line],depth:1};continue;}
  if(/^END:VCALENDAR\s*$/i.test(line)){inCalendar=false;ended=true;continue;}
  // The calendar's own lines, from its first block only; a METHOD line belongs to invitations.
  if(line.trim()&&!ended&&!/^METHOD[;:]/i.test(line))header.push(line);
 }
 if(!seenCalendar||!events.size&&others)return {ok:false,events:0,files:[]};
 const own=header.filter(line=>!/^(VERSION|PRODID)[;:]/i.test(line));
 const top=['BEGIN:VCALENDAR','VERSION:2.0',header.find(line=>/^PRODID[;:]/i.test(line))||'PRODID:-//Godspeed Mission Control//Calendar copy//EN',...own,...[...zones.values()].flat()];
 const files=[...events.entries()].map(([uid,blocks])=>['e-'+createHash('sha256').update(uid).digest('hex').slice(0,40)+'.ics',[...top,...blocks.flat(),'END:VCALENDAR'].join('\r\n')+'\r\n']);
 const recurrence=new Map();
 for(const [uid,blocks] of events){
  // Only the master VEVENT has the series rule. A time zone's RRULE or an exception is not the event's cadence.
  const master=blocks.find(block=>!property(block,'RECURRENCE-ID'));
  if(!master)continue;
  const rule=property(master,'RRULE')?.toUpperCase().split(';')||[];
  if(!rule.length&&!property(master,'RDATE'))continue;
  const daily=rule.includes('FREQ=DAILY')&&(!rule.some(part=>part.startsWith('INTERVAL='))||rule.includes('INTERVAL=1'))&&!rule.some(part=>/^BY(?:DAY|MONTH|WEEKNO|YEARDAY|SETPOS)/.test(part));
  recurrence.set(uid,daily?'daily':'other');
 }
 return {ok:true,events:events.size,files,...(recurrence.size?{recurrence}:{})};
}

// ============================================================ the downloaded copy
const vdirRoot=()=>path.join(C.base(),'vdir');
const vdirOf=id=>path.join(vdirRoot(),id);
const pause=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
// Windows refuses to move a folder a program is reading this instant; it is tried a few times.
function move(from,to){
 for(let attempt=0;;attempt++){
  try{fs.renameSync(from,to);return;}catch(error){if(attempt>=10||!['EPERM','EBUSY','EACCES'].includes(error.code))throw error;pause(100);}
 }
}
// The calendar's copy, replaced whole: nothing of an older download is left in it.
function writeCopy(id,files){
 C.ensureBase();
 fs.mkdirSync(vdirRoot(),{recursive:true,mode:0o700});
 const target=vdirOf(id),fresh=target+'.new-'+randomBytes(4).toString('hex'),old=target+'.old-'+randomBytes(4).toString('hex');
 fs.mkdirSync(fresh,{mode:0o700});
 try{for(const [name,text] of files)fs.writeFileSync(path.join(fresh,name),text,{mode:0o600});}
 catch(error){fs.rmSync(fresh,{recursive:true,force:true});throw error;}
 if(fs.existsSync(target))move(target,old);
 move(fresh,target);
 fs.rmSync(old,{recursive:true,force:true});
}
// The copy, and what a download that died between its two moves left beside it (<id>.new-…, <id>.old-…).
const leftovers=id=>{try{return fs.readdirSync(vdirRoot()).filter(name=>name.startsWith(id+'.new-')||name.startsWith(id+'.old-'));}catch{return [];}};
function removeCopy(id){
 fs.rmSync(vdirOf(id),{recursive:true,force:true});
 for(const name of leftovers(id))fs.rmSync(path.join(vdirRoot(),name),{recursive:true,force:true});
}

// WHOSE A CALENDAR IS. Beside each locked link, <id>.owner names the mission control folder it was
// added to, so the sweep below only ever touches that mission control's own calendars (another one
// on this computer, or a test's, never removes them).
const ownerFile=id=>path.join(C.base(),id+'.owner');
const ownRoot=store=>path.resolve(store.root);
const ownerOf=id=>{try{return fs.readFileSync(ownerFile(id),'utf8').trim();}catch{return null;}};
function forgetCalendar(id){C.forgetLink(id);fs.rmSync(ownerFile(id),{force:true});removeCopy(id);}

// A calendar whose source is gone leaves nothing behind. Removed here, removeCalendarLink deletes it
// at once; removed on another computer (the settings sync, the locked link does not), or removed
// without removeCalendarLink, its link, its copy and any half-written copy go at this computer's
// next collection (scripts/brief-collect.mjs). Ten minutes' grace, so a calendar being added or read
// this minute is never taken.
export const SWEEP_GRACE_MS=10*60000;
export function sweepCalendars(store,{now=Date.now()}={}){
 const base=C.base(),root=ownRoot(store),removed=[];
 let names;try{names=fs.readdirSync(base);}catch{return removed;}
 const kept=new Set(briefSources(store).filter(s=>s.kind==='calendar').map(s=>s.id));
 const old=file=>{try{return now-fs.statSync(file).mtimeMs>SWEEP_GRACE_MS;}catch{return false;}};
 for(const name of names){
  const id=/^(.+)\.owner$/.exec(name)?.[1];
  if(!id||!SOURCE_ID.test(id)||ownerOf(id)!==root)continue;
  if(!kept.has(id)){if(old(ownerFile(id))){forgetCalendar(id);removed.push(id);}continue;}
  for(const left of leftovers(id))if(old(path.join(vdirRoot(),left))){fs.rmSync(path.join(vdirRoot(),left),{recursive:true,force:true});removed.push(left);}
 }
 return removed;
}

// Calendula's settings: Godspeed's own file, which names only the folder of downloaded copies.
const CONFIG='# Godspeed Mission Control\'s own settings for Calendula: it reads the calendar copies Godspeed\n# downloaded into ./vdir and nothing else. Written by notebook/core/brief-calendar.mjs; no secret in it.\n[accounts.godspeed]\ndefault = true\nvdir.root = "./vdir"\n';
function writeConfig(){
 const file=path.join(C.base(),'calendula.toml');
 let before=null;try{before=fs.readFileSync(file,'utf8');}catch{}
 if(before!==CONFIG){fs.writeFileSync(file+'.tmp',CONFIG,{mode:0o600});move(file+'.tmp',file);}
}

// Runs Calendula with the arguments given in the calendar folder, with TZ the person's zone.
function runReader(exe,args,{zone,signal}){
 return new Promise(resolve=>{
  let child;
  try{child=spawn(exe,['-c','./calendula.toml','--json','--log-level','off',...args],{cwd:C.base(),env:{...process.env,TZ:zone},windowsHide:true,stdio:['ignore','pipe','pipe']});}
  catch(error){resolve({code:null,stdout:'',stderr:String(error.code||error.message)});return;}
  const out=[];let size=0,stderr='',done=false;
  const stop=()=>{try{child.kill();}catch{}};
  const timer=setTimeout(stop,READER_TIMEOUT_MS);signal?.addEventListener('abort',stop,{once:true});
  child.stdout.on('data',chunk=>{size+=chunk.length;if(size>64*1024*1024)stop();else out.push(chunk);});
  child.stderr.on('data',chunk=>{if(stderr.length<4000)stderr+=chunk;});
  const finish=code=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',stop);resolve({code,stdout:Buffer.concat(out).toString('utf8'),stderr});};
  child.on('error',error=>{stderr+=String(error.code||error.message);finish(null);});
  child.on('close',finish);
 });
}

// ============================================================ reading a calendar
const dayAfter=(day,days)=>addDays(day,days);
const dayStart=(day,zone)=>zonedToUtc(day,'00:00',zone).getTime();
const allDayEnd=e=>{const start=String(e.start).slice(0,10),end=/^\d{4}-\d{2}-\d{2}/.test(String(e.end||''))?String(e.end).slice(0,10):null;return end&&end>start?end:dayAfter(start,1);};
// When an event begins, as an instant: a whole day at its local midnight.
const startsAt=(e,zone)=>e.allDay?dayStart(String(e.start).slice(0,10),zone):Date.parse(e.start);
// Whether the event overlaps the days from first to last (local, both included).
function overlaps(e,first,last,zone){
 if(e.allDay){const start=String(e.start).slice(0,10);return start<=last&&allDayEnd(e)>first;}
 const start=Date.parse(e.start),end=Date.parse(e.end),from=dayStart(first,zone),to=dayStart(dayAfter(last,1),zone);
 if(!Number.isFinite(start))return false;
 return start<to&&(Number.isFinite(end)&&end>start?end>from:start>=from);
}

// Downloads the calendar, keeps the copy, and lists its events from the day before `first` to the
// day after `last` with Calendula. Returns {events (those overlapping first..last, cancelled ones
// left out, earliest first), errors (what Calendula could not read)}.
// The calendar's secret link on this computer, or null (the evening check, connection-check.mjs, ticket 17).
export const calendarLinkOf=id=>C.unlockLink(id);
async function readCalendar(store,id,{first,last,zone,signal}){
 const link=C.unlockLink(id);
 if(!link){
  if(C.hasLink(id))throw fail('no-lock','The calendar\'s locked link could not be opened on this computer. Add the calendar\'s secret link again.');
  throw fail('no-link-here','This calendar\'s secret link is kept on the computer it was added on, not on this one. Add the link again on this computer to read it here.');
 }
 // The calendar first, then the reader: a link that fails is told as the link's failure on every computer.
 const parsed=splitCalendar(await downloadCalendar(link,{signal}));
 if(!parsed.ok)throw fail('not-a-calendar','The calendar\'s link no longer gives a calendar. Copy its secret address in iCal format and add it again.');
 writeCopy(id,parsed.files);writeConfig();
 const exe=await C.install();
 const run=await runReader(exe,['event','list','-k',id,'-s','0','--from',dayAfter(first,-1),'--to',dayAfter(last,1)],{zone,signal});
 let listed=null;try{listed=JSON.parse(run.stdout);}catch{}
 // Exit 3: listed, with some events it could not read named in errors.
 if(![0,3].includes(run.code)||!Array.isArray(listed?.events))throw fail('reader-failed','The calendar reader could not list the calendar\'s events'+(listed?.code?' ('+String(listed.code).slice(0,60)+')':'')+'.');
 const events=listed.events.filter(e=>e&&typeof e==='object'&&String(e.status||'').toUpperCase()!=='CANCELLED'&&overlaps(e,first,last,zone))
  .sort((a,b)=>startsAt(a,zone)-startsAt(b,zone)||String(a.summary||'').localeCompare(String(b.summary||'')));
 return {events,recurrence:parsed.recurrence,errors:Array.isArray(listed.errors)?listed.errors:[]};
}

// One event in the person's words: its local start and end (or all day), title, place, organizer and
// number of attendees, in the brief's language.
const localDay=(instant,zone)=>localParts(new Date(instant),zone).date;
const localTime=(instant,zone)=>localParts(new Date(instant),zone).hm;
export function eventText(e,{zone,language='en'}){
 let when;
 if(e.allDay){
  const start=String(e.start).slice(0,10),lastDay=dayAfter(allDayEnd(e),-1);
  when=(lastDay>start?start+' - '+lastDay:start)+' '+words(language,'calendar.all-day');
 }else{
  const start=Date.parse(e.start),end=Date.parse(e.end),day=localDay(start,zone);
  when=day+' '+localTime(start,zone);
  if(Number.isFinite(end)&&end>start)when+=localDay(end,zone)===day?'-'+localTime(end,zone):' - '+localDay(end,zone)+' '+localTime(end,zone);
 }
 const organizer=plainText(e.organizer?.name||e.organizer?.email,100),attendees=Array.isArray(e.attendees)?e.attendees.length:0;
 return [when,plainText(e.summary,200),...(e.location?[words(language,'calendar.place',{place:plainText(e.location,150)})]:[]),
  ...(organizer?[words(language,'calendar.organizer',{name:organizer})]:[]),...(attendees?[words(language,'calendar.attendees',{count:attendees})]:[])].filter(Boolean).join(', ');
}

// THE COLLECTOR (brief-collectors/calendar.mjs): one item per event of the person's today and
// tomorrow, a repeating event once for each day it falls on.
// An event's title with every link and address taken out, as the brief shows it.
export const eventTitle=summary=>plainText(String(summary||'').replace(/\b(?:https?:\/\/|mailto:)\S+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,''),80);
export function calendarItem(event,{source,zone,language,recurrence}){
 const uid=String(event.uid||event.id);
 const repeat=recurrence?.get(uid)||(event.recurring===false?'other':null);
 const at=new Date(startsAt(event,zone)).toISOString();
 // Keep the title separately from the description so the agenda needs neither to parse prose nor show details such as meeting links.
 const title=eventTitle(event.summary);
 const key=event.uid?createHash('sha256').update(uid+'\n'+at).digest('hex').slice(0,40):null;
 const calendar=!event.allDay&&repeat&&title?{title,repeat,key}:null;
 return {ref:'event:'+uid+'\n'+String(event.recurrenceId||''),kind:'calendar',at,from:source.label,what:eventText(event,{zone,language}),link:typeof event.onlineMeetingUrl==='string'?event.onlineMeetingUrl:null,...(calendar?{calendar}:{})};
}

export function calendarAgenda(items,{now,zone,language,allow=()=>true}){
 const day=localDay(now,zone),seen=new Set(),included=new Set(),shown=new Set(),others=new Set(),entries=[];
 for(const item of items.filter(item=>item.kind==='calendar'&&item.calendar?.repeat==='other').sort((a,b)=>a.at.localeCompare(b.at))){
  const start=Date.parse(item.at);
  if(!(start>=now.getTime())||localDay(start,zone)!==day)continue;
  const text=localTime(start,zone)+' '+item.calendar.title.replace(/[\u2013\u2014\u2015]/g,'-');
  if(!allow(text))continue;
  const key=item.calendar.key||item.id;
  if(!seen.has(key)){
   // The same entry kept in two calendars is printed once and counts as shown (20 December 2026: the
   // line said "11:30 Workshop · 11:30 Workshop" and pushed a real third entry into the count).
   if(entries.includes(text))included.add(key);
   else if(entries.length<3){entries.push(text);included.add(key);}
   else others.add(text);
  }
  seen.add(key);
  if(included.has(key))shown.add(item.id);
 }
 const extra=others.size?' (+'+others.size+')':'';
 const line=entries.length?words(language,'calendar.agenda',{list:entries.join(' · ')})+extra:'';
 return line&&allow(line)?{line,shown}:{line:'',shown:new Set()};
}

export async function collectCalendar({store,source,now=new Date(),signal}){
 const zone=zoneOf(store),language=briefLanguage(store),today=localParts(now,zone).date;
 const {events,recurrence,errors}=await readCalendar(store,source.id,{first:today,last:dayAfter(today,1),zone,signal});
 const kept=events.slice(0,MAX_EVENTS);
 const items=kept.map(event=>calendarItem(event,{source,zone,language,recurrence}));
 // What Calendula could not read is counted by its code, never its text (it can quote the event).
 const codes=[...new Set(errors.map(e=>String(e?.code||'unreadable').slice(0,60)))].slice(0,10);
 return {items,status:{events:events.length,...(events.length>kept.length?{events_left_out:events.length-kept.length}:{}),unreadable:errors.length,...(codes.length?{unreadable_codes:codes}:{})}};
}

// THE EVENTS OF A SPAN OF DAYS, TITLES ONLY (ticket #1648; the weekly check, ticket #1650, reads them
// too). Every calendar source of the brief is read for the local days first..last, and an event keeps
// its title (cleaned as the brief cleans it), its times, whether it fills the day, how it repeats
// ('daily' for a plain every-day series, 'other' for any other, null for a single event) and which
// calendar it came from by its label. Never a link, a place, an organizer or an attendee. A calendar
// that could not be read here (its link is kept on another computer, it refused its link, it did not
// answer) is named in notChecked with the kind of the error, and the others are still read.
// {events, notChecked: [{label, kind}], errors: [{label, count, codes}]}
export async function calendarEvents(store,{first,last,now=new Date(),signal=null}={}){
 const zone=zoneOf(store),from=first||localParts(now,zone).date,to=last||from;
 const events=[],notChecked=[],errors=[];
 for(const source of briefSources(store).filter(s=>s.kind==='calendar'&&s.enabled!==false)){
  try{
   const read=await readCalendar(store,source.id,{first:from,last:to,zone,signal});
   if(read.errors?.length)errors.push({label:source.label,count:read.errors.length,codes:[...new Set(read.errors.map(e=>String(e?.code||'unreadable').slice(0,60)))].slice(0,5)});
   for(const e of read.events){
    const title=eventTitle(e.summary);
    if(!title)continue;
    const uid=String(e.uid||e.id||''),repeat=read.recurrence?.get(uid)||(e.recurring===false?'other':null);
    events.push({calendar:source.label,title,start:e.allDay?String(e.start).slice(0,10):new Date(Date.parse(e.start)).toISOString(),
     end:e.allDay?allDayEnd(e):(Number.isFinite(Date.parse(e.end))?new Date(Date.parse(e.end)).toISOString():null),allDay:!!e.allDay,repeat});
   }
  }catch(error){notChecked.push({label:source.label,kind:typeof error?.kind==='string'?error.kind:'failed'});}
 }
 events.sort((a,b)=>String(a.start).localeCompare(String(b.start))||a.title.localeCompare(b.title));
 return {events,notChecked,errors};
}

// ============================================================ adding, checking, removing
const calendarSource=(store,id)=>briefSources(store).find(s=>s.id===id)||null;
function newId(store){
 for(;;){const id='calendar-'+randomBytes(4).toString('hex');if(!calendarSource(store,id)&&!C.hasLink(id)&&!fs.existsSync(ownerFile(id))&&!fs.existsSync(vdirOf(id)))return id;}
}

// Adds a calendar by its secret link: downloads it once to check it is a calendar, locks the link on
// this computer and adds the source {id, kind: 'calendar', label, note}. Nothing is kept when a step
// fails. Returns the source with the number of events the file holds.
export async function addCalendarLink(store,{label,url,note=null}={},{signal=null,timeoutMs=DOWNLOAD_TIMEOUT_MS}={}){
 const link=calendarLink(url);
 const name=plainText(label,80)||'Calendar';
 const parsed=splitCalendar(await downloadCalendar(link,{signal,timeoutMs}));
 if(!parsed.ok)throw fail('not-a-calendar','That link does not give a calendar. Copy the secret address in iCal format from your calendar\'s settings.');
 const id=newId(store);
 await C.lockLink(id,link);
 try{
  fs.writeFileSync(ownerFile(id),ownRoot(store)+'\n',{mode:0o600});
  const saved=saveBriefSource(store,{id,kind:'calendar',label:name,note});
  writeCopy(id,parsed.files);
  return {...saved,events:parsed.events};
 }catch(error){forgetCalendar(id);try{removeBriefSource(store,id);}catch{}throw error;}
}

// Reads the calendar now, as the collection would, without keeping any item: how many of its
// events fall on the person's today.
export async function checkCalendarLink(store,id,{now=new Date(),signal=null}={}){
 const source=calendarSource(store,id);
 if(!source||source.kind!=='calendar')return {ok:false,events_today:null,error_kind:'not-a-source'};
 const zone=zoneOf(store),today=localParts(now,zone).date;
 try{const {events}=await readCalendar(store,id,{first:today,last:today,zone,signal});return {ok:true,events_today:events.length,error_kind:null};}
 catch(error){return {ok:false,events_today:null,error_kind:typeof error?.kind==='string'?error.kind:'failed'};}
}

// Disconnects a calendar: its locked link, its downloaded copy, its source, and the items and status
// collected from it (brief-items.mjs removeBriefSource) all go at once.
export function removeCalendarLink(store,id){
 if(!SOURCE_ID.test(String(id||'')))throw Error('Choose a calendar by its id');
 const source=calendarSource(store,id);
 if(source&&source.kind!=='calendar')throw Error('"'+id+'" is not a calendar');
 forgetCalendar(id);removeBriefSource(store,id);
 return {removed:!!source};
}
