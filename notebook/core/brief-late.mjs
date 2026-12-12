// A LATE BRIEF SAYS SO (release 2.0.0-beta.44, ticket 15). When the computer was off at the brief's
// hour, Hermes runs the missed brief once when the computer is back (catch-up). Read as if it were on
// time, it would be wrong: so a brief written more than 30 minutes after its hour begins with one line
// that the program writes, in the brief's language, from brief-words.json (key "late").
//
// lateness() reads the brief job's schedule and zone from Hermes's own record (cron/jobs.json), works
// out the last time the brief was due, and says how long after it now is. Only a daily schedule has a
// due time: Hermes's "HH:MM" and the cron form "M H * * *". Any other form (every 30 minutes, certain
// weekdays, a day of the month) gives no late line.
//
// A BRIEF A PERSON STARTED HAS NO LATE LINE (ticket 40, #1532). lateness() reads only the clock and the
// schedule, so it could not tell Hermes's catch-up from a brief a person asked for: the first brief at
// setup, "Send now" in Settings, Morning brief, and "Run now" in Settings, Routines. Every new user who
// set Godspeed up after 07:30 read, as the first line of their first brief, that their computer had
// been off. So Godspeed leaves a mark when it starts the brief by hand (markAsked: NativeScheduler.startRun
// and, from the command line, brief-setup.mjs startDetached), and the brief's run takes it away as it
// starts (takeAsked, scripts/morning-brief.mjs): a run that found a fresh mark writes no late line.
//
// The mark is a file, <mission control>/.godspeed/brief-asked.json {at, by, job, id}, which never leaves
// this computer. An environment variable would not reach the run: Hermes 1.0 gives a script only a
// cleaned copy of its own environment (cron/scheduler_script.py), and `hermes cron run` may hand the run
// to the gateway's next tick, another process, when the job delivers through it
// (tools/cronjob_tools.py, _action_run). A mark older than ASKED_WAIT_MINUTES is not a person's request
// any more: it is taken away and the run keeps its late line, so a mark left by a run that never happened
// cannot silence a real catch-up on a later day. A run Hermes refused takes its mark away at once (dropAsked).
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {words} from './brief-words.mjs';
import {cronOf,cronCalendar} from './routine-times.mjs';
import {localParts,zonedToUtc,addDays} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';

export const LATE_AFTER_MINUTES=30;

// Hermes's own record of its jobs (<hermes home>/cron/jobs.json); none when it cannot be read.
export function jobsOf(home){
 try{const data=JSON.parse(fs.readFileSync(path.join(home,'cron','jobs.json'),'utf8')),jobs=Array.isArray(data)?data:data.jobs||[];return jobs.filter(j=>j&&typeof j==='object');}catch{return [];}
}

const two=n=>String(n).padStart(2,'0');
const sameRoot=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a)===path.resolve(b);

// The hour and minute of a daily schedule, or null: Hermes's "HH:MM", or a cron line that is one time
// every day (routine-times.mjs reads the cron forms).
export function dailyDue(job){
 const text=cronOf(job),m=/^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
 if(m)return {hour:Number(m[1]),minute:Number(m[2])};
 const calendar=cronCalendar(text);
 if(!calendar||calendar.times.length!==1||calendar.weekdays.length!==7||calendar.month_day!==null)return null;
 const [hour,minute]=calendar.times[0].split(':').map(Number);
 return {hour,minute};
}

// The zone Hermes keeps for a job, or null.
export const jobZone=job=>{const z=job?.timezone??job?.tz??(job?.schedule&&typeof job.schedule==='object'?job.schedule.timezone:null);return typeof z==='string'&&z.trim()?z.trim():null;};

export const clockIn=(ms,zone)=>localParts(new Date(ms),zone).hm;

// A job Hermes holds paused (enabled:false, state 'paused' or a paused_at time) never runs, by schedule
// or by hand, so it is never the brief being written.
const paused=job=>job.enabled===false||job.state==='paused'||!!job.paused_at;

// {late, due_at, minutes} for the brief job of this folder, or {late:false} when there is nothing to say.
// With more than one brief job here, the one that is on: a paused one cannot be the run (ticket 40).
export function lateness({jobs,script,root,zone,now=new Date()}={}){
 const none={late:false,due_at:null,minutes:0};
 const mine=(jobs||[]).filter(j=>j&&j.script===script&&sameRoot(j.workdir,root)),job=mine.find(j=>!paused(j))||mine[0];
 const due=job&&dailyDue(job);if(!due)return none;
 const where=jobZone(job)||zone||'UTC',at=now instanceof Date?now.getTime():Date.parse(now);
 try{
  const hm=two(due.hour)+':'+two(due.minute),today=localParts(new Date(at),where).date;
  let dueAt=zonedToUtc(today,hm,where).getTime();
  if(dueAt>at)dueAt=zonedToUtc(addDays(today,-1),hm,where).getTime();
  const minutes=Math.floor((at-dueAt)/60000);
  return {late:minutes>LATE_AFTER_MINUTES,due_at:new Date(dueAt).toISOString(),minutes,zone:where};
 }catch{return none;}
}

// The program's own first line, in the brief's language; '' when the brief is on time.
export function lateLine({jobs,script,root,zone,now=new Date(),language='en'}){
 const found=lateness({jobs,script,root,zone,now});
 if(!found.late)return '';
 const where=found.zone;
 return words(language,'late',{due:clockIn(Date.parse(found.due_at),where),written:clockIn(now instanceof Date?now.getTime():Date.parse(now),where)});
}

// A PERSON ASKED FOR THIS BRIEF (ticket 40, the mark the top of this file describes). The wait between
// the mark and the run's start: seconds when `hermes cron run` runs the brief itself, one gateway tick
// when it hands the run to the gateway; fifteen minutes is well past both and far short of a day.
export const ASKED_FILE='brief-asked.json';
export const ASKED_WAIT_MINUTES=15;
// A clock moved back a little on this computer does not turn a person's request into a catch-up.
const ASKED_SKEW_MS=60000;
const askedFile=root=>path.join(root,'.godspeed',ASKED_FILE);
const msOf=value=>value instanceof Date?value.getTime():typeof value==='number'?value:Date.parse(value);

// Leaves the mark before the brief is started by hand. by: 'setup', 'send-now' or 'run-now'; job: the
// brief's Hermes id. now: the real clock, never the brief's frozen one (GODSPEED_NOW). Returns the mark.
export function markAsked(root,{by='run-now',job=null,now=Date.now()}={}){
 const mark={at:new Date(msOf(now)).toISOString(),by,job:typeof job==='string'?job:null,id:randomUUID()},file=askedFile(root),tmp=file+'.'+process.pid+'.tmp';
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(tmp,JSON.stringify(mark)+'\n');fs.renameSync(tmp,file);
 return mark;
}

// The mark, read and taken away by the brief's run as it starts: the mark when it is fresh (a person asked
// for this brief), else null. A mark too old, from the future or unreadable is taken away all the same.
export function takeAsked(root,{now=Date.now()}={}){
 const file=askedFile(root);let mark=null;
 try{mark=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
 try{fs.rmSync(file,{force:true});}catch{}
 const at=Date.parse(mark?.at),age=msOf(now)-at;
 return Number.isFinite(age)&&age>=-ASKED_SKEW_MS&&age<=ASKED_WAIT_MINUTES*60000?mark:null;
}

// Takes this mark away when the run it was left for did not happen (Hermes refused it, the command could
// not start). A newer mark, of a later request, stays.
export function dropAsked(root,mark){
 if(!mark?.id)return;
 const file=askedFile(root);
 try{if(JSON.parse(fs.readFileSync(file,'utf8'))?.id===mark.id)fs.rmSync(file,{force:true});}catch{}
}
