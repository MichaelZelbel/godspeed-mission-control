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

export const LATE_AFTER_MINUTES=30;

// Hermes's own record of its jobs (<hermes home>/cron/jobs.json); none when it cannot be read.
export function jobsOf(home){
 try{const data=JSON.parse(fs.readFileSync(path.join(home,'cron','jobs.json'),'utf8')),jobs=Array.isArray(data)?data:data.jobs||[];return jobs.filter(j=>j&&typeof j==='object');}catch{return [];}
}

const two=n=>String(n).padStart(2,'0');
const sameRoot=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a)===path.resolve(b);

// The hour and minute of a daily schedule, or null.
export function dailyDue(job){
 const raw=job?.schedule,text=String((raw&&typeof raw==='object'?raw.expr||raw.display:raw)||job?.schedule_display||'').trim();
 let m=/^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
 if(m)return {hour:Number(m[1]),minute:Number(m[2])};
 m=/^([0-5]?\d)\s+([01]?\d|2[0-3])\s+\*\s+\*\s+\*$/.exec(text);
 if(m)return {hour:Number(m[2]),minute:Number(m[1])};
 return null;
}

// The zone Hermes keeps for a job, or null.
export const jobZone=job=>{const z=job?.timezone??job?.tz??(job?.schedule&&typeof job.schedule==='object'?job.schedule.timezone:null);return typeof z==='string'&&z.trim()?z.trim():null;};

const parts=(ms,zone)=>{
 const o=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(new Date(ms)).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));
 return o;
};
// The instant at which a clock in `zone` shows year-month-day hour:minute.
function instantOf(zone,y,mo,d,hour,minute){
 const wall=Date.UTC(y,mo-1,d,hour,minute);let guess=wall;
 for(let i=0;i<3;i++){const p=parts(guess,zone),shown=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);guess+=wall-shown;}
 return guess;
}
export const clockIn=(ms,zone)=>{const p=parts(ms,zone);return two(p.hour)+':'+two(p.minute);};

// {late, due_at, minutes} for the brief job of this folder, or {late:false} when there is nothing to say.
export function lateness({jobs,script,root,zone,now=new Date()}={}){
 const none={late:false,due_at:null,minutes:0};
 const job=(jobs||[]).find(j=>j&&j.script===script&&sameRoot(j.workdir,root));
 const due=job&&dailyDue(job);if(!due)return none;
 const where=jobZone(job)||zone||'UTC',at=now instanceof Date?now.getTime():Date.parse(now);
 try{
  const p=parts(at,where);let day=Date.UTC(p.year,p.month-1,p.day),dueAt=instantOf(where,p.year,p.month,p.day,due.hour,due.minute);
  if(dueAt>at){day-=86400000;const y=new Date(day);dueAt=instantOf(where,y.getUTCFullYear(),y.getUTCMonth()+1,y.getUTCDate(),due.hour,due.minute);}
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
