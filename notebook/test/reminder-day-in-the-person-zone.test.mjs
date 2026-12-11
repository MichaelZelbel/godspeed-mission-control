// A reminder's days are the person's own days, in the installation's zone (11 December 2026, #1481).
// Until then dueRows turned a day into a time with a fixed 'Z': a reminder that starts today stayed
// hidden until midnight UTC (one hour in Berlin, nine in Tokyo), and a last day ended early behind
// UTC (from 16:00 in Los Angeles). The clock is moved inside each test (a shifted Date, which the
// reminder program's child also sees through GODSPEED_TODAY), never by waiting for an hour.
// Everything in here is made up.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {Domains} from '../core/domains.mjs';
import {personalOperation} from '../core/personal-operations.mjs';import {dueRows} from '../core/native-due.mjs';
import {zonedToUtc} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';
import {remind,deadlineLive} from '../core/deadline-reminders.mjs';import {briefing} from '../core/briefing.mjs';
import {sentNote,sentNotes} from './sent-brief.mjs';

function withClock(iso,body){
 const RealDate=Date,at=RealDate.parse(iso);
 class Moved extends RealDate{constructor(...args){if(args.length)super(...args);else super(at);}static now(){return at;}}
 globalThis.Date=Moved;
 const restore=()=>{globalThis.Date=RealDate;};
 try{const out=body();if(out&&typeof out.then==='function')return out.finally(restore);restore();return out;}catch(error){restore();throw error;}
}
function installation(t,zone){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-reminder-day-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root,{device:'pc'});store.save('settings',{id:'installation',owner:'pc',timezone:zone,delivery:'notebook'});
 const query=new QueryService(store),domains=new Domains(query);domains.nativeScheduler={control:async()=>null};
 return {store,query,domains};
}
const noon=(day,zone='UTC')=>zonedToUtc(day,'12:00',zone).toISOString();
const provider=async input=>input.kind==='brief-verification'?{passed:true,reason:'Fictional sources checked.'}:'One fictional step is ready for you today.\n\nNext: walk 20 minutes after lunch.';
const row=(store,slug)=>dueRows(store).find(r=>r.native_slug===slug);

// zone, the moment on the clock, the person's day then, the offsets of that zone's midnight and end of day
const cases=[
 {zone:'Asia/Tokyo',clock:'2026-12-14T22:00:00Z',today:'2026-12-15',start:'2026-12-14T15:00:00Z',end:'2026-12-15T14:59:59Z',label:'07:00 in Tokyo'},
 {zone:'Europe/Berlin',clock:'2026-12-14T23:30:00Z',today:'2026-12-15',start:'2026-12-14T23:00:00Z',end:'2026-12-15T22:59:59Z',label:'00:30 in Berlin'},
 {zone:'America/Los_Angeles',clock:'2026-12-16T01:00:00Z',today:'2026-12-15',start:'2026-12-15T08:00:00Z',end:'2026-12-16T07:59:59Z',label:'17:00 in Los Angeles'},
];

for(const c of cases)test('a reminder that starts today is said, and one whose last day is today is not overdue, at '+c.label,async t=>{
 const {store,query,domains}=installation(t,c.zone);
 await withClock(c.clock,async()=>{
  personalOperation(domains,{type:'obligation-add',title:'Start the fictional garden',done_when:'Planted.',target_at:noon('2026-12-20'),start_at:noon(c.today)});
  personalOperation(domains,{type:'obligation-add',title:'File the fictional form',done_when:'Filed.',due_at:noon(c.today),cost:'A fictional fee.'});
  const starts=row(store,'start-the-fictional-garden'),last=row(store,'file-the-fictional-form');
  // The times are the person's day in the installation's zone.
  assert.equal(starts.start_at,c.start);assert.equal(starts.created_at,c.start);
  assert.equal(last.due_at,c.end);
  assert.equal(starts.target_at,new Date(Date.parse(c.end)+5*86400000).toISOString().replace('.000Z','Z'));
  const now=Date.now();
  assert.ok(Date.parse(starts.start_at)<=now&&deadlineLive(starts,now),'a reminder that starts today is live');
  assert.ok(Date.parse(last.due_at)>=now&&deadlineLive(last,now),'a reminder whose last day is today has not ended');
  // The 08:00 reminders say it, and the day they name is the person's own.
  const result=remind({},{store,query,notices:[]});
  assert.equal(result.silent,false);
  assert.ok(result.lines.some(l=>/fictional form/i.test(l)),'the last-day reminder is said: '+result.lines);
  assert.ok(result.lines.every(l=>!/overdue|was due/i.test(l)),'and none of it is overdue: '+result.lines);
  // The morning brief is handed the reminder that starts today, and tells the last day as the person's own.
  let seen=null;const capture=async input=>{if(input.kind!=='brief-verification')seen=input.context;return provider(input);};
  const made=await briefing({id:'brief-day-'+c.zone},{store,query,provider:capture,now:new Date()});
  assert.ok(seen.deadlines.some(d=>d.native_slug==='start-the-fictional-garden'),'the brief has the reminder that starts today');
  assert.ok(seen.deadlines.some(d=>d.native_slug==='file-the-fictional-form'),'and the one that ends today');
  const content=sentNote(store,made).content;
  assert.doesNotMatch(content,/overdue/i);
 });
});

test('the brief says a last day far ahead as the person\'s own day, ahead of UTC and behind it',async t=>{
 for(const [zone,clock,last,word] of [['Asia/Tokyo','2026-12-14T22:00:00Z','2027-02-12','Friday 12 February 2027'],['America/Los_Angeles','2026-12-16T01:00:00Z','2027-02-12','Friday 12 February 2027']]){
  const {store,query,domains}=installation(t,zone);
  await withClock(clock,async()=>{
   // Four reminders: the 08:00 reminders and the brief carry three, so the fourth is named by the brief's own line.
   for(const title of ['Send the fictional letter','Send the fictional parcel','Send the fictional card','Send the fictional note'])personalOperation(domains,{type:'obligation-add',title,done_when:'Sent.',due_at:noon(last,zone),cost:'A fictional fee.'});
   // The writer's draft is refused, so the brief's own factual lines carry the date.
   store.save('goals',{title:'Prepare a fictional guide',status:'adopted'});
   const failing=async input=>input.kind==='brief-verification'?(input.check==='source-facts'?{passed:true,reason:'Fictional sources checked.'}:{passed:false,reason:'No useful action',rejection_scope:'non-source',rejected_source_ids:[]}):'Unsupported draft.';
   const made=await briefing({id:'brief-words-'+zone},{store,query,provider:failing,now:new Date()});
   const content=sentNote(store,made).content;
   assert.match(content,new RegExp('^Send the fictional \\w+ is due on '+word+'\\.$','m'),zone+': '+content);
  });
 }
});

test('every zone reads a reminder\'s first and last day back as the same day',t=>{
 for(const [zone,clock] of [['Pacific/Auckland','2026-12-14T11:00:00Z'],['Asia/Tokyo','2026-12-14T22:00:00Z'],['Europe/Berlin','2026-12-14T23:30:00Z'],['UTC','2026-12-15T12:00:00Z'],['America/Los_Angeles','2026-12-16T01:00:00Z'],['Pacific/Honolulu','2026-12-16T09:00:00Z']]){
  const {store,domains}=installation(t,zone);
  withClock(clock,()=>{
   personalOperation(domains,{type:'obligation-add',title:'Mend the fictional fence',done_when:'Mended.',start_at:noon('2026-12-15',zone),due_at:noon('2026-12-18',zone),cost:'A fictional fee.'});
   const r=row(store,'mend-the-fictional-fence'),dayIn=value=>new Intl.DateTimeFormat('en-CA',{timeZone:zone}).format(new Date(value));
   assert.equal(dayIn(r.start_at),'2026-12-15',zone);assert.equal(dayIn(r.due_at),'2026-12-18',zone);
   assert.equal(dayIn(Date.parse(r.start_at)-1000),'2026-12-14',zone+': the start is the first second of its day');
   assert.equal(dayIn(Date.parse(r.due_at)+1000),'2026-12-19',zone+': the end is the last second of its day');
  });
 }
});
