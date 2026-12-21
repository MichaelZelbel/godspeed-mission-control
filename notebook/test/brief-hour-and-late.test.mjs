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
import http from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {NativeScheduler} from '../core/native-scheduler.mjs';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {BRIEF_SCRIPT,BRIEF_COLLECT_SCRIPT,BRIEF_DELIVERY_SCRIPT,EVENING_CHECK_SCRIPT,BRIEF_MISSES_SCRIPT} from '../core/notebook-routines.mjs';
import {lateness,lateLine,markAsked,takeAsked,dropAsked,ASKED_FILE,ASKED_WAIT_MINUTES} from '../core/brief-late.mjs';
import {asDraft,jsonWriter} from './brief-draft.mjs';
import {words} from '../core/brief-words.mjs';
import {runMorningBrief,briefNow} from '../scripts/morning-brief.mjs';
import {setUpBrief,startDetached} from '../core/brief-setup.mjs';
import {briefSettingsOperation} from '../core/brief-settings.mjs';
import {sentBrief} from '../core/brief-sent.mjs';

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
 const provider=jsonWriter(async input=>input.kind==='brief-verification'?{passed:true,reason:'ok'}:input.check==='source-facts'?{passed:true,reason:'ok'}:OK);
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
 const provider=jsonWriter(async input=>input.kind==='brief-verification'?{passed:true,reason:'ok'}:input.check==='source-facts'?{passed:true,reason:'ok'}:OK);
 const jobs=[{id:'b',script:BRIEF_SCRIPT,workdir:root,schedule:{kind:'cron',expr:'0 6 * * *'},timezone:'America/Sao_Paulo'}];
 const env={GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json')};
 const {text,result}=await runMorningBrief({root,provider,env:{...env,GODSPEED_NOW:'2026-12-10T12:12:00Z'},late:{jobs}});
 const first=text.split(/\r?\n/)[0];
 assert.equal(first,words('pt','late',{due:'06:00',written:'09:12'}));
 assert.equal(sentNote(new Store(root),result).content.split(/\r?\n/)[0],first,'saved with the note, so the chat shows it too');
 // The next day, on time: no line.
 const onTime=await runMorningBrief({root,provider:jsonWriter(async input=>input.kind==='brief-verification'?{passed:true,reason:'ok'}:input.check==='source-facts'?{passed:true,reason:'ok'}:OK+' Another fictional line.'),env:{...env,GODSPEED_NOW:'2026-12-11T09:05:00Z'},late:{jobs}});
 assert.doesNotMatch(onTime.text,/atrasado/);
});

// A BRIEF A PERSON STARTED NEVER SAYS THE COMPUTER WAS OFF (ticket 40, #1532). Scenario 24 on #1512 ran
// the brief by hand at 11:18 with its hour at 07:00, and every language's brief opened with "This brief is
// late ... because the computer was off or asleep". Here the brief's hour is 07:00 in Sao Paulo and every
// run is at 11:18 there (14:18 UTC), so a catch-up is 258 minutes late. Hermes is a stand-in whose
// `cron run <id>` runs the brief's program in this process, as Hermes 1.0 runs a manual run to its end;
// its own scheduled run (the catch-up) runs the same program with no request behind it. Both clocks are
// moved in here: the brief's (GODSPEED_NOW) and the real one the request is held against (startedAt).
const AT='2026-12-10T14:18:00Z',DUE='07:00',WRITTEN='11:18';
const WRITER={en:'Nothing needs you today. Review the fictional list today.',pt:'Nada precisa de voce hoje. Reveja a lista ficticia hoje.',de:'Heute braucht dich nichts. Geh heute die erfundene Liste durch.'};
// The late line's own words, before its first time: what a brief may never open with when a person started it.
const lateStart=language=>words(language,'late',{due:'\u0000',written:'\u0000'}).split('\u0000')[0];
function briefWorld(t,{language='en',at=AT}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-asked-')),home=path.join(root,'.hermes-home');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 fs.mkdirSync(home,{recursive:true});fs.mkdirSync(path.join(root,'profile'),{recursive:true});
 fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\n\n```\n');
 const store=new Store(root,{device:'pc'});store.save('settings',{id:'installation',owner:'pc',timezone:'America/Sao_Paulo',delivery:'notebook',language});
 const clock={at},provider=jsonWriter(async input=>input.kind==='brief-verification'?{passed:true,reason:'ok'}:input.check==='source-facts'?{passed:true,reason:'ok'}:WRITER[language]);
 const hermes=fakeHermes(home),texts=[];
 // The brief's program, run the way Hermes runs the brief's script: as the routine's run (late), at the clock.
 const script=async()=>{const {text,existing}=await runMorningBrief({root,provider,env:{GODSPEED_NOW:clock.at,GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json')},late:{jobs:hermes.jobs()},startedAt:Date.parse(clock.at)});texts.push(existing?null:text);return text;};
 const run=async(exe,args,options)=>{
  if(args[0]==='cron'&&args[1]==='run'){
   if(clock.refuse){const error=Error('Failed to run job: '+clock.refuse);error.code=1;throw error;}
   return {code:0,stdout:hermes.jobs().find(j=>j.id===args[2])?.script===BRIEF_SCRIPT?await script():'',stderr:''};
  }
  return hermes.run(exe,args,options);
 };
 const scheduler=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run,now:()=>Date.parse(clock.at),lifecycle:{acquire:()=>()=>{}}});
 const asked=()=>{try{return JSON.parse(fs.readFileSync(path.join(root,'.godspeed',ASKED_FILE),'utf8'));}catch{return null;}};
 return {root,home,store,hermes,scheduler,clock,texts,script,asked,brief:()=>brief(hermes)};
}
const firstLine=text=>String(text||'').split(/\r?\n/).find(line=>line.trim())||'';
// The brief as written and as kept, in its language: no late line anywhere in it.
function noLateLine(world,language,how){
 const text=world.texts.at(-1),kept=sentBrief(world.root,'2026-12-10')?.text;
 assert.ok(text&&text.trim(),how+': a brief was written');
 assert.ok(!text.includes(lateStart(language)),how+' ('+language+'): '+firstLine(text));
 assert.equal(kept?.trim(),text.trim(),how+': kept as written');
 assert.equal(world.asked(),null,how+': the run took its mark away');
}

test('the first brief at setup, Send now and Run now write no late line, in their languages; Hermes\'s catch-up after the hour keeps it',async t=>{
 // 1. The first brief at setup (the notebook's first setup form and the setup chat: setUpBrief).
 const setup=briefWorld(t,{language:'pt'});
 const made=await setUpBrief({store:setup.store,scheduler:setup.scheduler,hour:DUE,language:'pt'});
 assert.equal(made.sent,true,made.said.join(' '));
 await setup.scheduler.running;
 noLateLine(setup,'pt','the first brief at setup');
 // 2. Settings, Morning brief, "Send now".
 const send=briefWorld(t,{language:'de'});
 const id=await send.scheduler.makeBrief('0 7 * * *');
 const answer=await briefSettingsOperation({op:'send-now'},{store:send.store,scheduler:send.scheduler});
 assert.equal(answer.status,200,JSON.stringify(answer));
 await send.scheduler.running;
 noLateLine(send,'de','Send now');
 // 3. Settings, Routines, "Run now" on the brief (/api/jobs/run: NativeScheduler.startRun with its id).
 const runNow=briefWorld(t,{language:'en'});
 const runId=await runNow.scheduler.makeBrief('0 7 * * *');
 assert.deepEqual(runNow.scheduler.startRun(runId),{started:true,id:runId});
 await runNow.scheduler.running;
 noLateLine(runNow,'en','Run now');
 // Hermes's own catch-up, the same hour, nobody asking: the line stays, in each language, word for word.
 for(const [language,how] of [['pt','setup'],['de','send'],['en','run']]){
  const world=briefWorld(t,{language});
  await world.scheduler.makeBrief('0 7 * * *');
  const text=await world.script();
  assert.equal(firstLine(text),words(language,'late',{due:DUE,written:WRITTEN}),how+': the catch-up\'s first line');
 }
 assert.ok(id);
});

test('the brief started from the command line (an installer\'s first brief, --send-now) leaves the mark too, and one that could not start takes it away',async t=>{
 const world=briefWorld(t);
 const id=await world.scheduler.makeBrief('0 7 * * *');
 // A command that starts and ends at once: the mark stays for the run Hermes was asked for.
 world.scheduler.executable=process.execPath;
 assert.deepEqual(startDetached(world.scheduler,id,{by:'send-now'}),{started:true,id});
 assert.deepEqual([world.asked()?.by,world.asked()?.job,world.asked()?.at],['send-now',id,new Date(AT).toISOString()]);
 assert.equal(firstLine(await world.script()).includes(lateStart('en')),false,'the run it started has no late line');
 assert.equal(world.asked(),null);
 // A Hermes that is not there: the command never starts, and its mark goes.
 world.scheduler.executable=path.join(world.root,'no-such-hermes');
 startDetached(world.scheduler,id);
 assert.equal(world.asked()?.by,'setup');
 for(let i=0;i<200&&world.asked();i++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(world.asked(),null,'a command that could not start leaves no mark');
});

test('a request mark does not outlive its wait: a run that never happened cannot silence a catch-up on a later day',async t=>{
 const world=briefWorld(t);
 const id=await world.scheduler.makeBrief('0 7 * * *');
 // Run now, which Hermes refused (the brief was being fired by its scheduler, or was paused): the mark goes at once.
 world.clock.refuse='Job is already being fired by the scheduler; not run again.';
 world.scheduler.startRun(id);
 await world.scheduler.running?.catch(()=>null);
 assert.equal(world.asked(),null,'a refused run takes its mark away');
 // A mark left behind all the same (a run handed to a gateway that never ran it), and the catch-up the next
 // morning at 11:18: the mark is a day old, so the line stays, and the mark is gone with that run.
 markAsked(world.root,{by:'run-now',job:id,now:Date.parse(AT)});
 world.clock.at='2026-12-11T14:18:00Z';
 const text=await world.script();
 assert.equal(firstLine(text),words('en','late',{due:DUE,written:WRITTEN}));
 assert.equal(world.asked(),null);
 // The wait itself: fresh up to fifteen minutes, then not; a little clock skew still counts, a mark far in the future does not.
 const at=Date.parse(AT),mark=now=>{markAsked(world.root,{job:id,now:at});return takeAsked(world.root,{now});};
 assert.ok(mark(at+ASKED_WAIT_MINUTES*60000));
 assert.equal(mark(at+ASKED_WAIT_MINUTES*60000+1),null);
 assert.ok(mark(at-30000));
 assert.equal(mark(at-3600000),null);
 // dropAsked takes away only its own mark: a newer request stays.
 const old=markAsked(world.root,{job:id,now:at}),newer=markAsked(world.root,{job:id,now:at+1000});
 dropAsked(world.root,old);assert.equal(world.asked()?.id,newer.id);
 dropAsked(world.root,newer);assert.equal(world.asked(),null);
});

test('one brief a day stays: Send now on a day whose brief is written stays silent, and takes its mark away',async t=>{
 const world=briefWorld(t);
 const id=await world.scheduler.makeBrief('0 7 * * *');
 world.scheduler.startRun(id);await world.scheduler.running;
 noLateLine(world,'en','Run now');
 world.clock.at='2026-12-10T15:00:00Z';
 world.scheduler.startRun(id);await world.scheduler.running;
 assert.equal(world.texts.at(-1),null,'the second run of the day writes nothing');
 assert.equal(world.asked(),null);
 // Only the brief leaves a mark: Run now on another routine leaves none for the brief to find.
 world.hermes.write([...world.hermes.jobs(),{id:'other',name:'Nightly fictional routine',script:'godspeed-nightly-cleanup.py',workdir:world.root,schedule:{kind:'cron',expr:'45 2 * * *'},enabled:true}]);
 world.scheduler.startRun('other');await world.scheduler.running;
 assert.equal(world.asked(),null);
});

test('with a paused brief beside the one that runs, the late line follows the one that runs',()=>{
 const daily={id:'a',name:'Morning brief',script:BRIEF_SCRIPT,workdir:'/tmp/mc',schedule:{kind:'cron',expr:'0 6 * * *'},timezone:'America/Sao_Paulo'};
 const interval={id:'b',name:'Morning brief',script:BRIEF_SCRIPT,workdir:'/tmp/mc',schedule:{kind:'interval',minutes:1},schedule_display:'every 1m'};
 for(const pause of [{enabled:false},{state:'paused'},{paused_at:'2026-12-10T09:00:00Z'}])
  assert.equal(lateness(ask([{...daily,...pause},interval],AT)).late,false,JSON.stringify(pause));
 assert.equal(lateness(ask([daily,interval],AT)).late,true,'the first one that is on, as before');
 assert.equal(lateness(ask([{...daily,enabled:false}],AT)).late,true,'only paused ones: the first, as before');
});

test('a late wrapper retry, forced fallback and successful AI retry add no late line',async t=>{
 for(const options of [{again:true},{withoutAI:'timeout'},{retry:true}]){
  const world=briefWorld(t,{at:'2026-12-10T11:00:00Z'});
  await world.scheduler.makeBrief('0 7 * * *');
  let first=true;
  const provider=jsonWriter(async input=>{
   if(options.retry&&first){first=false;throw Error('Connection timed out');}
   return input.kind==='brief-verification'||input.check==='source-facts'?{passed:true,reason:'ok'}:WRITER.en;
  });
  const at=world.clock.at;
  const outcome=await runMorningBrief({root:world.root,provider,env:{GODSPEED_NOW:at},late:{jobs:world.hermes.jobs()},pauseMs:0,again:options.again,withoutAI:options.withoutAI});
  world.texts.push(outcome.text);
  noLateLine(world,'en',JSON.stringify(options));
  if(options.retry){
   assert.equal(outcome.result.without_ai,undefined,'the AI retry supplied the text');
   assert.equal(outcome.result.fallback,undefined);
  }
 }
});

test('a fresh CLI retry one hour after the scheduled time omits the late line',async t=>{
 const server=http.createServer(async (request,response)=>{
  let body='';for await(const chunk of request)body+=chunk;
  const input=JSON.parse(JSON.parse(body).messages.at(-1).content);
  const content=input.kind==='brief-verification'||input.check==='source-facts'?
   JSON.stringify({passed:true,reason:'ok'}):asDraft(WRITER.en);
  response.setHeader('content-type','application/json');
  response.end(JSON.stringify({choices:[{message:{content}}]}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const cli=fileURLToPath(new URL('../scripts/morning-brief.mjs',import.meta.url));
 for(const again of [true,false]){
  const world=briefWorld(t);
  await world.scheduler.makeBrief('0 7 * * *');
  fs.writeFileSync(path.join(world.store.state,'provider.json'),JSON.stringify({
   url:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',key:'fixture',model:'fixture',
  }));
  const {stdout}=await promisify(execFile)(process.execPath,[cli,'--godspeed',world.root,...(again?['--again']:[])],{
   timeout:15000,env:{...process.env,HERMES_HOME:world.home,GODSPEED_ASSISTANT_CONFIG:path.join(world.root,'none.json'),GODSPEED_NOW:again?'2026-12-10T11:00:00Z':'2026-12-11T11:00:00Z'},
  });
  assert.match(stdout,/Review the fictional list today/);
  assert.equal(stdout.includes(lateStart('en')),!again,stdout);
 }
});

for(const rejectedBy of ['review','writing rules'])test(`a late scheduled run that falls back after ${rejectedBy} omits the late line`,async t=>{
 const world=briefWorld(t,{at:'2026-12-10T11:00:00Z'});
 await world.scheduler.makeBrief('0 7 * * *');
 if(rejectedBy==='writing rules'){
  fs.writeFileSync(path.join(world.root,'profile','voice.md'),'# Voice\n\n```voice-rules\nBANNED-WORD: realm\n```\n');
 }
 const provider=jsonWriter(async input=>input.kind==='brief-verification'?
  rejectedBy==='review'?{passed:false,reason:'The draft is not useful enough.',rejection_scope:'non-source',rejected_source_ids:[]}:
   {passed:true,reason:'ok'}:'Your realm is open today. The realm of your list waits.');
 const {text,result}=await runMorningBrief({root:world.root,provider,env:{GODSPEED_NOW:world.clock.at},late:{jobs:world.hermes.jobs()}});
 assert.equal(result.fallback,true);
 assert.equal(result.without_ai,undefined);
 const receipt=world.store.list('job_receipts').find(r=>rejectedBy==='review'?
  r.kind==='brief-factual-fallback'&&r.state==='verified':r.kind==='brief-cut'&&r.state==='fallback');
 assert.ok(receipt);
 world.texts.push(text);
 noLateLine(world,'en','checked factual fallback');
});
