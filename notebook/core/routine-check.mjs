import fs from 'node:fs';
import path from 'node:path';
import {atomic,hash,NIGHTLY_LOCK_WAIT_MS} from './records/store.mjs';
import {hermesJobs,pausedJob} from './native-scheduler.mjs';
import {STARTING_ROUTINES,routineStatus,recordedRun} from './starting-routines.mjs';
import {readNotebookRoutines,CONNECTION_SCRIPT,BRIEF_SCRIPT} from './notebook-routines.mjs';
import {cronOf,cronCalendar} from './routine-times.mjs';
import {scrubCredentials} from './runtime.mjs';
import {CONNECTION_NAMES} from './connection-names.mjs';

// "YOUR ROUTINES" AS THE DAILY CONNECTION CHECK'S SECOND SOURCE (5 November 2026, #239). A routine
// that stopped running or keeps failing (the morning brief, the coach, the backup) showed only as a
// status in Settings > Routines, and nobody looked. Every morning this reads Hermes' own jobs list (no
// call to anything) and files one repair item for each routine that did not run when it was due or that
// keeps failing. While the spell lasts the item says its newest cause. A spell ends on the routine's first
// good run, which closes its item; a later failure files a new one. The item of a routine that was deleted
// is cancelled, and a paused routine keeps its item until it runs again.
//
// NOTHING OF IT GOES TO THE CHAT (23 December 2026, #1618). Until then the owner was told, so a morning
// without AI brought several failure messages at once. The owner's chat gets results and questions they
// can act on; what only they can fix (a sign-in, a key, credit) is connection-check.mjs's to ask.
//
// TWO WRITERS, ONE ITEM. A starting routine's script files its own failure right after it recorded it in
// the routine's status (settleRoutine, run by routine-scripts/godspeed_routines.py, remember), and this
// check files it from that same status when the script could not. Both name the item after the routine and
// the start of its spell, and neither files a second one while the routine has one open.
//
// It is not one of connection-check.mjs's probes: a probe answers {set_up, ok, kind} for one connection
// and may become a deadline, and this is per routine. It keeps its own record,
// .godspeed/connection-check-routines.json: {routines:{<job id>:{spell}}}. A damaged record reads as empty.
export const ROUTINES_RECORD_FILE='connection-check-routines.json';
const HOUR=3600000,DAY=24*HOUR;

const time=value=>{const at=Date.parse(value);return Number.isFinite(at)?at:null;};
const all=(count,from=0)=>new Set(Array.from({length:count},(_,index)=>index+from));
// The technical words of a failure, for the item's error field: what the script said after "stderr:", else all of it.
const errorWords=text=>String(text||'').replace(/^[\s\S]*?\bstderr:\s*\n/,'').split(/\r?\n/).map(l=>l.trim()).filter(Boolean).join(' ').slice(0,300)||'No reason was recorded.';
// A run that worked, also when only its message could not be sent (Hermes' delivery_failed).
const worked=job=>['ok','delivery_failed'].includes(job.last_status)&&time(job.last_run_at)!==null;

// The time Hermes gives a late tick before a run counts as missed: half the period, between 2 minutes and 2 hours (Hermes' own catch-up grace).
function slackFor(job,interval=DAY){
 interval=job.schedule?.kind==='interval'&&job.schedule.minutes>0?job.schedule.minutes*60000:interval;
 return Math.min(2*HOUR,Math.max(120000,interval/2));
}
const datePartsFormatters=new Map();
const localParts=(at,timezone)=>{
 let formatter=datePartsFormatters.get(timezone);if(!formatter){formatter=new Intl.DateTimeFormat('en-GB',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});datePartsFormatters.set(timezone,formatter);}
 return Object.fromEntries(formatter.formatToParts(new Date(at)).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));
};
function cronSchedule(job){
 const fields=cronOf(job).split(/\s+/);
 if(fields.join(' ')==='*/15 * * * *')return {minutes:new Set([0,15,30,45]),hours:all(24),days:all(31,1),months:all(12,1),weekdays:all(7),seconds:new Set([0]),daysAny:true,weekdaysAny:true};
 const [minute,hour,monthDay,month,weekday,second,...rest]=fields;if(rest.length||!minute||!hour||!monthDay||!month||!weekday||(second!==undefined&&(!/^\d{1,2}$/.test(second)||Number(second)>59)))return null;
 const calendar=cronCalendar([minute,hour,monthDay,month,weekday].join(' '));
 if(calendar){
  const times=calendar.times.map(t=>t.split(':').map(Number)),daysAny=calendar.month_day===null,weekdays=new Set(calendar.weekdays);
  return {minutes:new Set(times.map(([,minute])=>minute)),hours:new Set(times.map(([hour])=>hour)),days:new Set(daysAny?all(31,1):[calendar.month_day]),months:all(12,1),weekdays,seconds:new Set([Number(second||0)]),daysAny,weekdaysAny:weekdays.size===7};
 }
 return null;
}
function cronMinuteDue(schedule,local){
 const weekday=new Date(Date.UTC(local.year,local.month-1,local.day)).getUTCDay(),dayMatches=schedule.days.has(local.day),weekdayMatches=schedule.weekdays.has(weekday);
 const dayDue=schedule.daysAny&&schedule.weekdaysAny||schedule.daysAny?weekdayMatches:schedule.weekdaysAny?dayMatches:dayMatches||weekdayMatches;
 return schedule.minutes.has(local.minute)&&schedule.hours.has(local.hour)&&schedule.months.has(local.month)&&dayDue;
}
function cronGapDays(schedule){
 if(schedule.daysAny)return schedule.weekdaysAny?1:7;
 if(!schedule.weekdaysAny)return 7;
 const day=[...schedule.days][0];return day<=28?31:day+30;
}
function previousCronDue(job,before,timezone){
 const schedule=cronSchedule(job);if(!schedule)return null;
 const seconds=[...schedule.seconds].sort((a,b)=>b-a),gap=cronGapDays(schedule);let days=0,previousDay=null;
 for(let at=Math.floor((before-1)/60000)*60000;;at-=60000){
  const local=localParts(at,timezone),day=`${local.year}-${local.month}-${local.day}`;
  if(day!==previousDay){if(previousDay!==null&&++days>gap)return null;previousDay=day;}
  if(!cronMinuteDue(schedule,local))continue;
  for(const second of seconds){const due=at+second*1000;if(due<before)return due;}
 }
}
function missed(job,{now,day,timezone}){
 if(job.schedule?.kind==='once'||job.state==='completed')return null;
 const dueAt=time(job.next_run_at),ranAt=time(job.last_run_at);
 if(dueAt===null)return null;
 const interval=job.schedule?.kind==='interval'&&job.schedule.minutes>0?job.schedule.minutes*60000:null;
 const expected=interval?(dueAt<=now?dueAt:dueAt-Math.ceil((dueAt-now+1)/interval)*interval):(dueAt<=now?dueAt:previousCronDue(job,Math.min(dueAt,now),timezone));
 const prior=expected===null?null:interval?expected-interval:previousCronDue(job,expected,timezone);
 const createdAt=time(job.created_at);
 if(expected===null||prior===null||now<=expected+slackFor(job,interval||expected-prior))return null;
 if(ranAt===null)return dayOf(job.created_at,timezone)!==day&&createdAt!==null&&createdAt<expected?expected:null;
 return ranAt<expected?expected:null;
}
const dayOf=(value,timezone)=>time(value)===null?null:new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
const when=(value,timezone)=>new Intl.DateTimeFormat('en-GB',{timeZone:timezone,weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value));

// One routine's turn. `job` carries the status Settings shows. Returns the routine's new record and, while a
// spell lasts, its problem: what the repair item says now, and `start`, which names the spell. Every day of a
// spell returns it, so an item that could not be saved is filed the next day, and so is that of a spell
// older versions told in the chat.
export function routineFinding(job,prev={},{now,day,timezone}){
 const {error_run:_legacy,ok_at:_oldOk,failed_at:_oldFailure,...entry}=prev;
 if(pausedJob(job))return {entry,problem:null};
 if(entry.spell&&worked(job)&&time(job.last_run_at)>(time(entry.spell.run)??0))delete entry.spell;
 const errored=job.last_status==='error',missedAt=errored?null:missed(job,{now,day,timezone});
 const kind=errored?'failing':missedAt!==null?'missed':null;
 // A failure the routine's own script recorded counts from its first run, as its script files it. For any
 // other, Hermes' count of failures in a row decides, from the second.
 if(!entry.spell&&kind&&(!errored||job.failing_since||job.failure_streak>=2))entry.spell={kind,since:day,run:job.last_run_at||null};
 if(!entry.spell||!kind)return {entry,problem:null};
 const {spell}=entry;
 return {entry,problem:{kind,start:errored&&job.failing_since||spell.run||spell.since,run:spell.run,
  error:errored?errorWords(job.last_error):`It was due ${when(missedAt,timezone)}.`,missed_at:errored?null:new Date(missedAt).toISOString()}};
}

// The repair items to write. A problem files its spell's item, unless that spell had one; an item the routine
// has open takes the problem's words when they are new. A good run closes the items the routine had open
// before it, and those of a deleted routine are cancelled, by the machine that filed them: another machine's
// routines are not in this one's list.
const isOpen=item=>!item.removed_at&&!['verified','cancelled'].includes(item.state);
const routineItems=(store,options)=>store.list('work_items',options).filter(w=>w.kind==='repair'&&w.routine);
function repairRecords(store,changes){
 const items=routineItems(store,{removed:true});
 return changes.flatMap(({routine,name,job_id,problem,ran,deleted})=>{
  const open=items.filter(w=>w.routine===routine&&isOpen(w));
  if(problem){
   const says={title:`The routine "${name}" ${problem.kind==='missed'?'did not run when it was due':'failed'}`,error:problem.error,missed_at:problem.missed_at||null};
   if(open.length)return open.filter(w=>Object.keys(says).some(field=>(w[field]??null)!==says[field])).map(w=>({id:w.id,...says}));
   const id='repair-routine-'+hash([routine,problem.start]).slice(0,24);
   return items.some(w=>w.id===id)?[]:[{id,kind:'repair',...says,state:'needs_review',job_id,routine,last_run_at:problem.run,check:'The routine runs again and works',allowed_action:'inspect-and-retry',dependencies:[],max_attempts:3}];
  }
  if(deleted)return open.filter(w=>w.device===store.device).map(w=>({id:w.id,state:'cancelled',reason:'The routine was deleted'}));
  return open.filter(w=>time(ran)>(time(w.last_run_at)??time(w.created_at))).map(w=>({id:w.id,state:'verified',evidence:'Its run of '+ran+' worked'}));
 });
}
// Writes them in one turn at the writer lock, looked up again inside it, so two writers never file two.
export function settleRepairs(store,changes,{waitMs=NIGHTLY_LOCK_WAIT_MS}={}){
 if(!repairRecords(store,changes).length)return [];
 return store.withLock(()=>repairRecords(store,changes).map(record=>store.saveUnderLock('work_items',record)),{waitMs});
}
// One starting routine, from the status its script has just recorded (scripts/background-report.mjs, repair).
export function settleRoutine(store,{home,key,jobs=hermesJobs(home)}){
 const routine=STARTING_ROUTINES.find(r=>r.key===key),run=recordedRun(home,key);
 if(!routine||!run)return [];
 const job=jobs.find(j=>j.script===routine.script);
 return settleRepairs(store,[{routine:key,name:job?.name||routine.name,job_id:job?.id||key,
  ...(run.failed?{problem:{kind:'failing',start:run.failing_since,run:run.at,error:errorWords(run.error)}}:{ran:run.at})}]);
}
// When each routine with an open item missed its time, for its row in Settings > Routines: {<job id>: time}.
// What the Daily connection check's own row in Settings > Routines says about the connections it cannot reach,
// from their open repair items (connection-check.mjs, fileOutage): "Telegram could not be reached since 28 December."
export function outageWords(store){
 const day=since=>new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',day:'numeric',month:'long'}).format(new Date(since+'T12:00:00Z'));
 return store.list('work_items').filter(w=>w.kind==='repair'&&w.connection&&isOpen(w)&&/^\d{4}-\d\d-\d\d$/.test(w.failing_since||'')&&CONNECTION_NAMES[w.connection]).sort((a,b)=>a.failing_since.localeCompare(b.failing_since))
  .map(w=>{const label=CONNECTION_NAMES[w.connection].label;return label[0].toUpperCase()+label.slice(1)+' could not be reached since '+day(w.failing_since)+'.';}).join(' ');
}
export const missedRuns=store=>Object.fromEntries(routineItems(store).filter(w=>w.missed_at&&isOpen(w)).map(w=>[w.job_id,w.missed_at]));

function readRecord(store){
 try{const data=JSON.parse(fs.readFileSync(path.join(store.state,ROUTINES_RECORD_FILE),'utf8'));if(data&&typeof data.routines==='object'&&data.routines&&!Array.isArray(data.routines))return data.routines;}catch{}
 return {};
}

// Reads the jobs list, writes the record and files or closes the repair items. While another program writes
// the workspace for longer than the wait, they are left to the next check, which finds them in the record and
// in the routines' statuses again; any other failure is thrown.
// `self` is the evening check's turn (scripts/connection-check.mjs, --evening): the Daily connection check cannot
// look at itself, so the evening check applies the same rule to that one job, files or closes its item and leaves
// every other routine and the record of the others as they are. Without the evening check (paused) nobody looks.
export function checkRoutines({store,home,day,timezone,now=()=>new Date(),jobs=hermesJobs(home),waitMs,self=false}){
 const before=readRecord(store),routines={},changes=[],own=readNotebookRoutines(store).jobs.find(j=>j.key==='connection-check')?.id;
 const isSelf=job=>job.script===CONNECTION_SCRIPT||(!!own&&job.id===own);
 // A starting routine keeps its key when Hermes' job is made again under another id.
 const startingKey=job=>STARTING_ROUTINES.find(r=>r.script===job.script)?.key,routineOf=job=>startingKey(job)||job.id;
 for(const job of jobs){
  if(!job.id||isSelf(job)!==self)continue;
  // A brief that could not be written files its own repair item (scripts/morning-brief.mjs) and its run ends
  // delivered, so its kept failure is not filed again here; a brief that missed its time still is.
  const shown={...job,last_error:scrubCredentials(job.last_error),...(job.script===BRIEF_SCRIPT?{}:routineStatus(home,job))};
  const {entry,problem}=routineFinding(shown,before[job.id],{now:now().getTime(),day,timezone});
  routines[job.id]=entry;
  const routine={routine:routineOf(job),name:job.name||job.id,job_id:job.id};
  if(problem)changes.push({...routine,problem});
  // A starting routine's script records its good runs too, so while the last thing it recorded is a failure no
  // run has worked since, whatever Hermes says: Hermes may end that run long after the script recorded it.
  else if(worked(shown)&&!(startingKey(job)&&recordedRun(home,startingKey(job))?.failed))changes.push({...routine,ran:job.last_run_at});
 }
 // An empty list may be one that could not be read, so it says nothing about what was deleted.
 if(jobs.length&&!self)for(const w of routineItems(store))if(isOpen(w)&&!jobs.some(j=>j.id===w.job_id||routineOf(j)===w.routine))changes.push({routine:w.routine,deleted:true});
 // The morning check and the evening check each keep the other's entries.
 const kept=Object.fromEntries(Object.entries(before).filter(([id])=>self?!(id in routines):jobs.some(j=>j.id===id&&isSelf(j))));
 atomic(path.join(store.state,ROUTINES_RECORD_FILE),JSON.stringify({routines:self?{...before,...routines}:{...kept,...routines}},null,2)+'\n');
 let saved=[];
 try{saved=settleRepairs(store,changes,{waitMs});}catch(error){if(error?.code!=='WRITER_BUSY')throw error;}
 return {routines,saved:saved.map(r=>r.id)};
}
