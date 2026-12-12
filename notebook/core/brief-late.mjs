// A LATE BRIEF SAYS SO (release 2.0.0-beta.44, ticket 15). When the computer was off at the brief's
// hour, Hermes runs the missed brief once when the computer is back (catch-up). Read as if it were on
// time, it would be wrong: so a brief written more than 30 minutes after its hour begins with one line
// that the program writes, in the brief's language, from brief-words.json (key "late").
//
// lateness() reads the brief job's schedule and zone from Hermes's own record (cron/jobs.json), works
// out the last time the brief was due, and says how long after it now is. Only a daily schedule has a
// due time: Hermes's "HH:MM" and the cron form "M H * * *". Any other form (every 30 minutes, certain
// weekdays, a day of the month) gives no late line.
import fs from 'node:fs';
import path from 'node:path';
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

// {late, due_at, minutes} for the brief job of this folder, or {late:false} when there is nothing to say.
export function lateness({jobs,script,root,zone,now=new Date()}={}){
 const none={late:false,due_at:null,minutes:0};
 const job=(jobs||[]).find(j=>j&&j.script===script&&sameRoot(j.workdir,root));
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
