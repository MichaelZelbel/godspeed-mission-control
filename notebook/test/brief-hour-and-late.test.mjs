// YOUR HOUR IN YOUR ZONE, AND A LATE BRIEF SAYS SO (release 2.0.0-beta.44, ticket 15).
import {sentNote,sentNotes} from './sent-brief.mjs';
// The brief's Hermes job carries the installation's zone and catch-up; a brief written more than 30
// minutes after its hour begins with one program line; the brief script reads the frozen clock.
// Every clock in here is moved inside the test; none reads the real hour. Everything is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {NativeScheduler} from '../core/native-scheduler.mjs';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {BRIEF_SCRIPT,BRIEF_COLLECT_SCRIPT,BRIEF_DELIVERY_SCRIPT,EVENING_CHECK_SCRIPT,BRIEF_MISSES_SCRIPT} from '../core/notebook-routines.mjs';
import {lateness,lateLine} from '../core/brief-late.mjs';
import {words} from '../core/brief-words.mjs';
import {runMorningBrief,briefNow} from '../scripts/morning-brief.mjs';

// A Hermes stand-in that records its arguments and keeps its jobs the way Hermes does (cron/jobs.json),
// with the zone and catch-up it was given.
function fakeHermes(home){
 let serial=0;const calls=[],file=path.join(home,'cron','jobs.json'),read=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).jobs:[],write=jobs=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({jobs}));};
 const run=async(exe,args)=>{
  calls.push(args);const [,verb,...rest]=args,flag=name=>{const i=rest.indexOf(name);return i===-1?null:rest[i+1];},jobs=read();
  if(verb==='create')jobs.push({id:'job'+(++serial),name:flag('--name'),schedule:{kind:'cron',expr:rest[0]},schedule_display:rest[0],script:flag('--script'),no_agent:true,deliver:flag('--deliver'),workdir:flag('--workdir'),timezone:flag('--timezone'),catch_up:flag('--catch-up')==='on',enabled:true,state:'scheduled',created_at:new Date().toISOString()});
  if(verb==='edit'){const job=jobs.find(j=>j.id===rest[0]);if(flag('--schedule'))Object.assign(job,{schedule:{kind:'cron',expr:flag('--schedule')},schedule_display:flag('--schedule')});if(flag('--timezone'))job.timezone=flag('--timezone');if(flag('--catch-up'))job.catch_up=flag('--catch-up')==='on';}
  if(verb==='pause'||verb==='resume'){jobs.find(j=>j.id===rest[0]).enabled=verb==='resume';}
  if(verb==='remove')return write(jobs.filter(j=>j.id!==rest[0])),{stdout:''};
  write(jobs);return {stdout:''};
 };
 return {run,calls,jobs:read,write};
}
function setup(t,timezone='America/Sao_Paulo'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-hour-')),home=path.join(root,'.hermes-home');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));fs.mkdirSync(home,{recursive:true});
 const store=new Store(root,{device:'pc'});store.save('settings',{id:'installation',owner:'pc',timezone,delivery:'notebook'});
 const hermes=fakeHermes(home),scheduler=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:hermes.run});
 return {root,home,store,hermes,scheduler};
}
const brief=hermes=>hermes.jobs().find(j=>j.script===BRIEF_SCRIPT);
const flagOf=(args,name)=>args[args.indexOf(name)+1];

test('makeBrief gives the job the installation\'s zone and catch-up',async t=>{
 const {hermes,scheduler}=setup(t);
 await scheduler.makeBrief('0 6 * * *');
 const create=hermes.calls.find(c=>c[1]==='create');
 assert.equal(flagOf(create,'--timezone'),'America/Sao_Paulo');assert.equal(flagOf(create,'--catch-up'),'on');
 assert.equal(brief(hermes).timezone,'America/Sao_Paulo');assert.equal(brief(hermes).catch_up,true);
});

test('a time change and a pause keep the zone and catch-up',async t=>{
 const {hermes,scheduler}=setup(t);
 await scheduler.makeBrief('0 6 * * *');
 await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}}).catch(()=>null);
 const job=brief(hermes);
 // The retime goes through retime(): that edit names both flags.
 await scheduler.retime(job,{times:['07:30'],weekdays:[0,1,2,3,4,5,6]});
 const edit=hermes.calls.filter(c=>c[1]==='edit'&&c.includes('--schedule')).at(-1);
 assert.equal(flagOf(edit,'--schedule'),'30 7 * * *');assert.equal(flagOf(edit,'--timezone'),'America/Sao_Paulo');assert.equal(flagOf(edit,'--catch-up'),'on');
 await scheduler.command(['pause',job.id]);await scheduler.command(['resume',job.id]);
 assert.equal(brief(hermes).timezone,'America/Sao_Paulo');assert.equal(brief(hermes).catch_up,true);
});

test('a brief job without a zone gets one on the next tick, and follows a zone change',async t=>{
 const {hermes,scheduler,store}=setup(t,'Asia/Tokyo');
 await scheduler.makeBrief('0 6 * * *');
 const id=brief(hermes).id;
 // A job made before this change has no zone.
 hermes.write(hermes.jobs().map(j=>{const {timezone,catch_up,...rest}=j;return rest;}));hermes.calls.length=0;
 // The brief's collection half an hour before it (#1449) keeps the same zone, so it stays half an hour before;
 // so do its delivery check and the evening connection check (ticket 17), and its weekly count of missed stories (#1461).
 const collection=hermes.jobs().find(j=>j.script===BRIEF_COLLECT_SCRIPT).id,beside=[BRIEF_DELIVERY_SCRIPT,EVENING_CHECK_SCRIPT,BRIEF_MISSES_SCRIPT].map(script=>hermes.jobs().find(j=>j.script===script).id);
 assert.deepEqual(await scheduler.followBriefZone(),[id,collection,...beside]);
 const edit=hermes.calls.find(c=>c[1]==='edit');assert.equal(flagOf(edit,'--timezone'),'Asia/Tokyo');assert.equal(flagOf(edit,'--catch-up'),'on');
 assert.equal(brief(hermes).timezone,'Asia/Tokyo');assert.equal(hermes.jobs().find(j=>j.id===collection).timezone,'Asia/Tokyo');
 // Nothing more to do while the zone is right.
 hermes.calls.length=0;assert.deepEqual(await scheduler.followBriefZone(),[]);assert.equal(hermes.calls.length,0);
 // A city named later: the installation's zone changes and the job's follows on the same tick.
 store.save('settings',{...store.get('settings','installation'),timezone:'Europe/Berlin'});
 assert.deepEqual(await scheduler.followBriefZone(),[id,collection,...beside]);assert.equal(brief(hermes).timezone,'Europe/Berlin');
 for(const job of beside)assert.equal(hermes.jobs().find(j=>j.id===job).timezone,'Europe/Berlin');assert.equal(hermes.jobs().find(j=>j.id===collection).timezone,'Europe/Berlin');
});

test('a brief job of the person\'s own is not changed',async t=>{
 const {hermes,scheduler,root}=setup(t);
 hermes.write([{id:'mine',name:'My own',schedule:{kind:'cron',expr:'0 6 * * *'},script:'my-script.py',workdir:root,enabled:true},{id:'elsewhere',name:'Morning brief',schedule:{kind:'cron',expr:'0 6 * * *'},script:BRIEF_SCRIPT,workdir:path.join(root,'other'),enabled:true}]);
 assert.deepEqual(await scheduler.followBriefZone(),[]);assert.equal(hermes.calls.length,0);
});

const jobAt=(expr,extra={})=>[{id:'b',name:'Morning brief',script:BRIEF_SCRIPT,workdir:'/tmp/mc',schedule:{kind:'cron',expr},schedule_display:expr,timezone:'America/Sao_Paulo',...extra}];
const ask=(jobs,iso,language)=>({jobs,script:BRIEF_SCRIPT,root:'/tmp/mc',zone:'UTC',now:new Date(iso),...(language?{language}:{})});

test('ten minutes after 06:00 in Sao Paulo is on time; 09:12 is late, in the brief\'s language',()=>{
 const jobs=jobAt('0 6 * * *');
 // Sao Paulo is UTC-3 in December: 06:10 there is 09:10 UTC.
 assert.deepEqual({late:lateness(ask(jobs,'2026-12-10T09:10:00Z')).late,minutes:lateness(ask(jobs,'2026-12-10T09:10:00Z')).minutes},{late:false,minutes:10});
 assert.equal(lateLine(ask(jobs,'2026-12-10T09:10:00Z')),'');
 const late=lateness(ask(jobs,'2026-12-10T12:12:00Z'));
 assert.equal(late.late,true);assert.equal(late.due_at,'2026-12-10T09:00:00.000Z');assert.equal(late.minutes,192);
 assert.equal(lateLine(ask(jobs,'2026-12-10T12:12:00Z','en')),'This brief is late: it was due at 06:00 and was written at 09:12, because the computer was off or asleep.');
 const pt=lateLine(ask(jobs,'2026-12-10T12:12:00Z','pt'));
 assert.equal(pt,words('pt','late',{due:'06:00',written:'09:12'}));assert.match(pt,/atrasado/);assert.match(pt,/06:00/);assert.match(pt,/09:12/);
 // Before the day's hour, the last time it was due is yesterday's.
 assert.equal(lateness(ask(jobs,'2026-12-10T08:00:00Z')).due_at,'2026-12-09T09:00:00.000Z');
});

test('the form "HH:MM" counts, an interval and a weekday schedule give no late line',()=>{
 const hhmm=[{...jobAt('x')[0],schedule:'06:00',schedule_display:'06:00'}];
 assert.equal(lateness(ask(hhmm,'2026-12-10T12:12:00Z')).late,true);
 for(const expr of ['*/30 * * * *','30m','every 30m','0 6 * * 1-5','0 6 1 * *','0 6,18 * * *'])assert.equal(lateness(ask(jobAt(expr),'2026-12-10T12:12:00Z')).late,false,expr);
 assert.equal(lateness({...ask(jobAt('0 6 * * *'),'2026-12-10T12:12:00Z'),jobs:[]}).late,false,'no brief job, no line');
});

test('the brief script takes GODSPEED_NOW as now and writes the brief of that day',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-clock-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'America/Sao_Paulo',language:'pt'});
 assert.equal(briefNow({GODSPEED_NOW:'2026-12-10T05:00:00Z'}).toISOString(),'2026-12-10T05:00:00.000Z');
 assert.ok(Math.abs(briefNow({}).getTime()-Date.now())<5000);assert.ok(Math.abs(briefNow({GODSPEED_NOW:'not a time'}).getTime()-Date.now())<5000);
 const OK='Nothing needs you today. Review the fictional list today.';
 const provider=async input=>input.kind==='brief-verification'?{passed:true,reason:'ok'}:input.check==='source-facts'?{passed:true,reason:'ok'}:OK;
 const env={GODSPEED_NOW:'2026-12-10T05:00:00Z',GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json')};
 const {result}=await runMorningBrief({root,provider,env});
 const note=sentNote(new Store(root),result);
 assert.equal(note.brief_day,'2026-12-10','the day of the frozen clock (02:00 in Sao Paulo is still the 10th)');
 // Asked the same day again, the day's brief is the one saved.
 const again=await runMorningBrief({root,provider:async()=>{throw Error('the AI must not be asked');},env});
 assert.equal(again.existing,true);
});

test('a brief written late begins with the program\'s line and the line is saved with it; on time it has none',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-late-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'America/Sao_Paulo',language:'pt'});
 const OK='Nada precisa de voce hoje. Review the fictional list today.';
 const provider=async input=>input.kind==='brief-verification'?{passed:true,reason:'ok'}:input.check==='source-facts'?{passed:true,reason:'ok'}:OK;
 const jobs=[{id:'b',script:BRIEF_SCRIPT,workdir:root,schedule:{kind:'cron',expr:'0 6 * * *'},timezone:'America/Sao_Paulo'}];
 const env={GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json')};
 const {text,result}=await runMorningBrief({root,provider,env:{...env,GODSPEED_NOW:'2026-12-10T12:12:00Z'},late:{jobs}});
 const first=text.split(/\r?\n/)[0];
 assert.equal(first,words('pt','late',{due:'06:00',written:'09:12'}));
 assert.equal(sentNote(new Store(root),result).content.split(/\r?\n/)[0],first,'saved with the note, so the chat shows it too');
 // The next day, on time: no line.
 const onTime=await runMorningBrief({root,provider:async input=>input.kind==='brief-verification'?{passed:true,reason:'ok'}:input.check==='source-facts'?{passed:true,reason:'ok'}:OK+' Another fictional line.',env:{...env,GODSPEED_NOW:'2026-12-11T09:05:00Z'},late:{jobs}});
 assert.doesNotMatch(onTime.text,/atrasado/);
});
