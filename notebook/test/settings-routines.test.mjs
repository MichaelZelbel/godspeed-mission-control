import http from 'node:http';import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';import {isolatedEnv} from './isolated-env.mjs';import {execFileSync,execFile,spawnSync,spawn} from 'node:child_process';
import {NativeScheduler,nativeJobs,routinesOnId} from '../core/native-scheduler.mjs';import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {Domains} from '../core/domains.mjs';
import {installStarter} from '../core/starter-workspace.mjs';import {readMachineRecord,telegramInHermes,chatAppInHermes,OWNER_CHAT_KEY,STARTING_ROUTINES} from '../core/starting-routines.mjs';import {runCommand} from '../core/child-process.mjs';
import {DatabaseSync} from 'node:sqlite';import {CONNECTION_NOTICE_PREFIX,AI_REQUEST_PREFIXES,ROUTINES_LABEL} from '../core/connection-names.mjs';
import {cronCalendar,calendarCron,retimeWhat} from '../core/routine-times.mjs';import {enableKinds,readNotebookRoutines,rememberNotebookRoutine,writeNotebookRoutines,JOURNAL_JOB,CHAT_TIDY_JOB,CHAT_TIDY_SCRIPT,BRIEF_SCRIPT,BRIEF_COLLECT_SCRIPT,BRIEF_DELIVERY_SCRIPT,deliveryFor,CONNECTION_JOB,CONNECTION_WHAT} from '../core/notebook-routines.mjs';
import {personalOperation} from '../core/personal-operations.mjs';import {readArea} from '../../third-party/addons/godspeed-coach/lib/areas.mjs';
import {briefJob} from '../core/brief-failure.mjs';
import {acceptUpload} from '../core/phone-health.mjs';import {readConfigValue,godspeedHermesSettings} from '../core/hermes-config.mjs';
import {stateDir,statePaths} from '../../third-party/addons/godspeed-workouts/lib/paths.mjs';import {saveKey} from '../../third-party/addons/godspeed-workouts/lib/keys.mjs';

// THE SETTINGS CONTROLS FOR HERMES' ROUTINES, 18 October 2026. Routine times was refused for every
// Hermes routine, Enable routine refused most kinds with "Choose an installed Godspeed skill", Routine
// delivery only saved a setting, results reached Telegram only if Telegram came before the first
// goal, and the journal's check-ins were never scheduled.
const temporary=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-settings-routines-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
// A Hermes stand-in that keeps its jobs the way Hermes does (cron/jobs.json), with create, edit,
// pause, resume and remove; tools/goals.js files the goal for real.
function fakeHermes(home){
 let serial=0;const calls=[],file=path.join(home,'cron','jobs.json'),read=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).jobs:[],write=jobs=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({jobs}));};
 const run=async(exe,args,options={})=>{
  if(exe!=='hermes')return runCommand(exe,args,options);
  calls.push(args);const [,verb,...rest]=args,flag=name=>{const i=rest.indexOf(name);return i===-1?null:rest[i+1];};
  const jobs=read();
  if(verb==='create'){const noAgent=rest.includes('--no-agent');jobs.push({id:'job'+(++serial),name:flag('--name'),schedule:{kind:'cron',expr:rest[0]},schedule_display:rest[0],prompt:noAgent?null:rest[1],script:flag('--script'),skill:flag('--skill'),no_agent:noAgent,deliver:flag('--deliver'),failure_deliver:flag('--failure-deliver'),workdir:flag('--workdir'),enabled:true,state:'scheduled',created_at:new Date().toISOString()});write(jobs);}
  if(verb==='edit'){
   const job=jobs.find(j=>j.id===rest[0]);if(!job)throw Error('Job not found');
   if(flag('--schedule'))Object.assign(job,{schedule:{kind:'cron',expr:flag('--schedule')},schedule_display:flag('--schedule')});
   for(const [flagName,key] of [['--script','script'],['--deliver','deliver'],['--failure-deliver','failure_deliver'],['--name','name']])if(flag(flagName))job[key]=flag(flagName);
   if(rest.includes('--no-agent'))job.no_agent=true;
   if(rest.includes('--clear-skills'))Object.assign(job,{skill:null,skills:[]});
   write(jobs);
  }
  if(verb==='pause'||verb==='resume'){const job=jobs.find(j=>j.id===rest[0]);job.enabled=verb==='resume';job.state=job.enabled?'scheduled':'paused';if(job.enabled)job.paused_at=null;write(jobs);}
  if(verb==='cancel'){const job=jobs.find(j=>j.id===rest[0]);delete job.fire_claim;write(jobs);}
  if(verb==='remove')write(jobs.filter(j=>j.id!==rest[0]));
  return {stdout:''};
 };
 return {run,calls,jobs:read,write};
}
async function withGoal(t,{device='pc'}={}){
 // These tests are about a computer. The check's server source (the disk) must not come from the environment the tests run in:
 // the installed image sets GODSPEED_REVISION, which makes every install a server and the daily connection check always wanted.
 for(const name of ['GODSPEED_REVISION','GODSPEED_WEB_ADDRESS']){const was=process.env[name];delete process.env[name];t.after(()=>{if(was===undefined)delete process.env[name];else process.env[name]=was;});}
 const root=temporary(t),home=path.join(root,'.hermes-home');installStarter(root);fs.mkdirSync(home,{recursive:true});fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  default: x\n');
 const store=new Store(root,{device}),hermes=fakeHermes(home),scheduler=new NativeScheduler(store,{home,executable:'hermes',device,run:hermes.run});
 await scheduler.configure({goal:'Run a fictional 10k',timezone:'Europe/Berlin'});
 const job=name=>hermes.jobs().find(j=>j.name===name);
 return {root,home,store,hermes,scheduler,job};
}

test('a routine\'s cron line is the form\'s calendar, and back',()=>{
 assert.deepEqual(cronCalendar('30 5 * * *'),{times:['05:30'],weekdays:[0,1,2,3,4,5,6],month_day:null});
 assert.deepEqual(cronCalendar('0 10,16 * * 1,3,5'),{times:['10:00','16:00'],weekdays:[1,3,5],month_day:null});
 assert.deepEqual(cronCalendar('0 9 15 * *'),{times:['09:00'],weekdays:[0,1,2,3,4,5,6],month_day:15});
 for(const none of ['*/15 * * * *','1440m','0 9-17 * * *',''])assert.equal(cronCalendar(none),null,none);
 assert.equal(calendarCron({times:['06:15']}),'15 6 * * *');
 assert.equal(calendarCron({times:['16:00','09:00'],weekdays:[6,0]}),'0 9,16 * * 0,6');
 assert.equal(calendarCron({time:'07:00',month_day:1,weekdays:[0,1,2,3,4,5,6]}),'0 7 1 * *');
 assert.throws(()=>calendarCron({times:['09:00','16:30']}),/same minutes/);
 assert.throws(()=>calendarCron({times:['25:00']}),/like 07:30/);
 assert.throws(()=>calendarCron({times:['07:00'],weekdays:[1],month_day:3}),/every weekday/);
 assert.equal(retimeWhat('At 10:00 and 16:00 it does the work',['10:00','16:00'],['09:00']),'At 09:00 it does the work');
});

test('Routine times moves the routines a first goal started, and says the new time',async t=>{
 const {store,hermes,scheduler,job,home}=await withGoal(t),domains=new Domains(new QueryService(store));domains.nativeScheduler=scheduler;domains.query.nativeHermesHome=home;
 const rows=domains.query.rows('jobs');
 assert.deepEqual(rows.find(j=>j.title==='Daily round: choose today\'s work').calendar,{times:['05:30'],weekdays:[0,1,2,3,4,5,6],month_day:null},'the form shows the real time');
 // The form sends a routine-change with a calendar, as Settings does.
 await personalOperation(domains,{type:'routine-change',id:job('Daily round: choose today\'s work').id,calendar:{times:['06:15'],weekdays:[1,2,3,4,5]}});
 assert.equal(job('Daily round: choose today\'s work').schedule.expr,'15 6 * * 1,2,3,4,5');
 assert.match(readMachineRecord(store).jobs.find(j=>j.key==='decide').what,/at 06:15 it picks/);
 await personalOperation(domains,{type:'routine-change',id:job('Daily round: do the work').id,calendar:{times:['09:00','17:00']}});
 assert.equal(job('Daily round: do the work').schedule.expr,'0 9,17 * * *');
 assert.match(readMachineRecord(store).jobs.find(j=>j.key==='work').what,/^At 09:00 and 17:00/);
 // The weekly check-in moves its talk: the coach opens it on Saturdays at six.
 await personalOperation(domains,{type:'routine-change',id:job('Weekly check-in').id,calendar:{times:['18:00'],weekdays:[6]}});
 const area=readArea(path.join(store.root,'coach','weekly-check-in'));assert.equal(area.rhythmText,'weekly saturday');assert.equal(area.time,'18:00');
 assert.equal(job('Weekly check-in').schedule.expr,'*/15 * * * *','its Hermes job still looks every 15 minutes');
 assert.match(readMachineRecord(store).jobs.find(j=>j.key==='coach-gate').what,/every Saturday at 18:00/);
 assert.deepEqual(new QueryService(store).rows&&(()=>{const q=new QueryService(store);q.nativeHermesHome=home;return q.rows('jobs').find(j=>j.title==='Weekly check-in').calendar;})(),{times:['18:00'],weekdays:[6],month_day:null});
 // The coach's reminders have no time of their own, and say so.
 await assert.rejects(personalOperation(domains,{type:'routine-change',id:job('Coach reminders and habit check').id,calendar:{times:['09:00']}}),/no time of its own/);
 assert.ok(!hermes.calls.some(c=>c[1]==='edit'&&c[2]===job('Coach reminders and habit check').id));
});

test('Enable routine offers the mission control\'s own recipes by name, and Hermes runs them',async t=>{
 const {root,home,store,hermes,scheduler}=await withGoal(t);
 // The starter includes coach-prep because its canonical script routine requires that recipe.
 // Two other notebook-packaged recipes stand in for the ones godspeed init adds.
 assert.ok(fs.existsSync(path.join(root,'skills','coach-prep','SKILL.md')),'a clean installed workspace carries the coaching preparation recipe');
 for(const name of ['mc-radar','audit']){fs.mkdirSync(path.join(root,'skills',name),{recursive:true});fs.writeFileSync(path.join(root,'skills',name,'SKILL.md'),'# '+name);}
 assert.deepEqual(enableKinds(root),[{kind:'morning-brief',label:'Morning brief'},{kind:'review',label:'Weekly review'},{kind:'coach-prep',label:'Coaching talk preparation'},{kind:'research-watch',label:'Research watches'},{kind:'radar',label:'AI radar'},{kind:'audit',label:'Mission control audit'}]);
 fs.rmSync(path.join(root,'skills','audit'),{recursive:true,force:true});assert.ok(!enableKinds(root).some(k=>k.kind==='audit'),'a recipe that is not here is not offered');
 const row=await scheduler.control({kind:'review',at:'17:00'},{enable:true});
 const made=hermes.jobs().find(j=>j.id===row.id);
 assert.equal(made.name,'Weekly review');assert.equal(made.skill,'weekly-review');assert.equal(made.schedule.expr,'0 17 * * *');assert.equal(made.workdir,store.root);assert.equal(made.deliver,'local');
 assert.match(made.prompt,/weekly-review recipe/);
 const installedPrep=hermes.jobs().find(j=>j.name==='Coaching talk preparation');
 await assert.rejects(scheduler.control({kind:'coach-prep',at:'04:00'},{enable:true}),/already runs/);
 hermes.write(hermes.jobs().filter(j=>j.id!==installedPrep.id));
 const prep=await scheduler.control({kind:'coach-prep',at:'03:30'},{enable:true});
 const prepJob=hermes.jobs().find(j=>j.id===prep.id);
 assert.equal(prepJob.script,'godspeed-coach-prep.py');assert.equal(prepJob.skill,null);assert.equal(prepJob.no_agent,true);assert.equal(prepJob.schedule.expr,'30 3 * * *');
 assert.match(fs.readFileSync(path.join(home,'scripts','godspeed-coach-prep.py'),'utf8'),/main\("coach-prep"\)/);
 await assert.rejects(scheduler.control({kind:'coach-prep',at:'04:00'},{enable:true}),/already runs/);
 assert.equal(hermes.jobs().filter(j=>j.name==='Coaching talk preparation').length,1);
 assert.ok(readNotebookRoutines(store).jobs.some(j=>j.id===made.id&&j.what),'its row says what it does');
 await assert.rejects(scheduler.control({kind:'review',at:'18:00'},{enable:true}),/already runs/);
 await assert.rejects(scheduler.control({kind:'audit',at:'18:00'},{enable:true}),/does not have the recipe/);
});
test('every selectable starting routine keeps its canonical script route',async t=>{
 const {root,home,hermes,scheduler}=await withGoal(t),routine={key:'future-starting',name:'Future starting routine',script:'godspeed-future-starting.py',what:'Proves registry-owned dispatch.'};
 STARTING_ROUTINES.push(routine);t.after(()=>STARTING_ROUTINES.splice(STARTING_ROUTINES.indexOf(routine),1));
 fs.mkdirSync(path.join(root,'skills',routine.key),{recursive:true});fs.writeFileSync(path.join(root,'skills',routine.key,'SKILL.md'),'# Future starting routine');
 const row=await scheduler.control({kind:routine.key,at:'04:15'},{enable:true}),made=hermes.jobs().find(job=>job.id===row.id);
 assert.equal(made.script,routine.script);assert.equal(made.skill,null);assert.equal(made.no_agent,true);
 assert.match(fs.readFileSync(path.join(home,'scripts',routine.script),'utf8'),/main\("future-starting"\)/);
});
test('a routine Hermes holds paused in any of its three forms is shown paused and can be resumed through enable',async t=>{
 const {hermes,scheduler}=await withGoal(t);
 const row=await scheduler.control({kind:'review',at:'17:00'},{enable:true});
 for(const paused of [{enabled:false},{enabled:true,state:'paused'},{enabled:true,paused_at:'2026-11-01T00:00:00Z'}]){
  hermes.write(hermes.jobs().map(j=>j.id===row.id?{...j,enabled:true,state:'scheduled',paused_at:null,...paused}:j));
  assert.equal(nativeJobs(scheduler.home,'pc').find(j=>j.id===row.id).paused,true);
  await assert.doesNotReject(scheduler.control({kind:'review',at:'18:00'},{enable:true}));hermes.write(hermes.jobs().filter(j=>j.id===row.id));
 }
});

test('results go to Telegram whenever Telegram is connected, whatever came first, and Keep results here keeps them here',async t=>{
 const {home,store,hermes,scheduler,job}=await withGoal(t,{device:'vps'});
 const mine=()=>[...readMachineRecord(store).jobs.map(j=>j.id)].map(id=>hermes.jobs().find(j=>j.id===id).deliver);
 assert.ok(mine().every(d=>d==='local'),'no Telegram at the first goal: results are kept here');
 // Telegram is connected after the first goal.
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\nTELEGRAM_HOME_CHANNEL=42\n');
 await scheduler.followDelivery();
 assert.ok(mine().every(d=>d==='telegram'),'every starting routine now delivers to Telegram');
 assert.equal(readMachineRecord(store).delivery,'telegram');
 assert.equal(JSON.parse(fs.readFileSync(path.join(store.root,'coach','settings.json'),'utf8')).talk_delivery,'messenger','the weekly check-in is sent, not left waiting in the chat');
 // A routine asked for in the chat answers where it was asked, and is left alone.
 const jobs=hermes.jobs();jobs.push({id:'chat1',name:'Plan my day',deliver:'origin',enabled:true});hermes.write(jobs);
 // Pressing "Keep results here" keeps them here.
 store.save('settings',{id:'installation',delivery:'notebook',delivery_chosen_at:new Date().toISOString()});
 await scheduler.followDelivery();
 assert.ok(mine().every(d=>d==='local'));assert.equal(hermes.jobs().find(j=>j.id==='chat1').deliver,'origin');
 assert.equal(deliveryFor({delivery:'telegram',delivery_chosen_at:'x'},{telegram:false}),'local','Telegram chosen but not connected keeps them here until it is');
 assert.equal(job('Deadline reminders').deliver,'local');
});

test('the journal\'s check-ins are scheduled once any of them is switched on, on the person\'s clock, and paused when all are off',async t=>{
 const {root,home,store,hermes,scheduler}=await withGoal(t);
 const journal=fileURLToPath(new URL('../../third-party/addons/godspeed-journal/bin/godspeed-journal.mjs',import.meta.url));
 const set=(key,value)=>execFileSync(process.execPath,[journal,'config','set',key,value,'--godspeed',root],{env:isolatedEnv(home,{GODSPEED_JOURNAL_GIT_SYNC:'off'}),windowsHide:true});
 const mine=()=>hermes.jobs().find(j=>j.name===JOURNAL_JOB);
 await scheduler.followJournal();assert.equal(mine(),undefined,'nothing while every check-in is off, as they start');
 set('nudge.enabled','on');
 await scheduler.followJournal();
 const made=mine();assert.ok(made,'switched on in the chat: the routine exists');
 assert.equal(made.schedule.expr,'*/15 * * * *');assert.equal(made.script,'godspeed-journal-checkins.py');assert.equal(made.no_agent,true);assert.equal(made.workdir,root);
 assert.match(fs.readFileSync(path.join(home,'scripts','godspeed-journal-checkins.py'),'utf8'),/main\("journal-tick"\)/);
 const config=JSON.parse(fs.readFileSync(path.join(home,'scripts','godspeed-routines.json'),'utf8'));assert.ok(config.journal.endsWith('godspeed-journal.mjs'));
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'routines','journal','settings.json'),'utf8')).timezone,'Europe/Berlin','the journal reads its times on the person\'s clock');
 const q=new QueryService(store);q.nativeHermesHome=home;assert.match(q.rows('jobs').find(j=>j.title===JOURNAL_JOB).what,/check-ins/);
 await scheduler.followJournal();assert.equal(hermes.jobs().filter(j=>j.name===JOURNAL_JOB).length,1,'once');
 set('nudge.enabled','off');await scheduler.followJournal();assert.equal(mine().enabled,false,'all off: paused');
 set('evening.enabled','on');await scheduler.followJournal();assert.equal(mine().enabled,true,'one on again: resumed');
 // A routine the person removed stays removed.
 hermes.write(hermes.jobs().filter(j=>j.name!==JOURNAL_JOB));await scheduler.followJournal();assert.equal(mine(),undefined);
});

test('the mail counts are scheduled while a tracker has a mail rule, stay on this machine, and are paused when none has',async t=>{
 const {root,home,store,hermes,scheduler}=await withGoal(t);
 const mine=()=>hermes.jobs().find(j=>j.name==='Mail counts');
 await scheduler.followMailCount();assert.equal(mine(),undefined,'no rule: no routine');
 const rule={senders:['shop.example.invalid'],subjects:['order'],mailbox:'gmail'};
 const tracker=store.save('collections',{name:'Orders',field_schema:[],tracker:{names:['Orders'],cadence:'any',talks:[],specialist:null,mail:rule}});
 await scheduler.followMailCount();
 const made=mine();assert.ok(made,'a rule: the routine exists');
 assert.equal(made.schedule.expr,'30 4 * * *');assert.equal(made.script,'godspeed-mail-count.py');assert.equal(made.no_agent,true);assert.equal(made.deliver,'local');assert.equal(made.workdir,root);
 assert.match(fs.readFileSync(path.join(home,'scripts','godspeed-mail-count.py'),'utf8'),/main\("mail-count"\)/);
 const q=new QueryService(store);q.nativeHermesHome=home;assert.match(q.rows('jobs').find(j=>j.title==='Mail counts').what,/never reads a mail's text and sends nothing/);
 store.save('settings',{id:'installation',timezone:'Europe/Berlin',delivery:'telegram'});
 await scheduler.followDelivery();assert.equal(mine().deliver,'local','it never sends, whatever the others deliver');
 await scheduler.followMailCount();assert.equal(hermes.jobs().filter(j=>j.name==='Mail counts').length,1,'once');
 store.save('collections',{...tracker,tracker:{...tracker.tracker,mail:undefined}});
 await scheduler.followMailCount();assert.equal(mine().enabled,false,'no rule left: paused');
 store.save('collections',tracker);await scheduler.followMailCount();assert.equal(mine().enabled,true,'a rule again: resumed');
 hermes.write(hermes.jobs().filter(j=>j.name!=='Mail counts'));await scheduler.followMailCount();assert.equal(mine(),undefined,'removed by the person: not made again');
});

test('a mail-count routine Hermes cannot make is a pending notice after a periodic tick, resolved once it is made',async t=>{
 const {store,scheduler}=await withGoal(t);
 store.save('collections',{name:'Orders',field_schema:[],tracker:{names:['Orders'],cadence:'any',talks:[],specialist:null,mail:{senders:['shop.example.invalid'],subjects:['order'],mailbox:'gmail'}}});
 const command=scheduler.command.bind(scheduler);
 scheduler.command=async(args,...rest)=>{if(args[0]==='create')throw Error('hermes is down');return command(args,...rest);};
 const pending=()=>store.list('notifications').filter(n=>n.id==='mail-count-routine'&&n.status==='pending');
 scheduler.lastTick=0;await scheduler.tick();
 scheduler.lastTick=0;await scheduler.tick();
 assert.equal(pending().length,1);assert.match(pending()[0].body,/mail rules are not counting/);
 scheduler.command=command;scheduler.lastTick=0;await scheduler.tick();
 assert.equal(store.get('notifications','mail-count-routine').status,'resolved');
});

test('routine setup failures keep scrubbed diagnostics, back off, and share one recovering bell notice',async t=>{
 const {store,hermes,scheduler,tick}=await adoptedFixture(t),{setRoutineSwitch}=await import('../core/routine-switches.mjs');
 await setRoutineSwitch(store,{key:'decide',on:true});let now=Date.parse('2030-01-01T00:00:00Z'),mode='verbose',commands=[],logged=[];scheduler.now=()=>now;
 const details=Array.from({length:7},(_,index)=>Array.from({length:35},()=>`detail-${index}`).join(' '));details[6]+=' \u001b[31mtoken=tok_0123456789abcdef\u001b[0m';
 const verbose=[...details,'Traceback (most recent call last):','  File "routine.py", line 1',"ModuleNotFoundError: No module named 'ruamel'"].join('\n'),plain='connection to Hermes failed\nError: retry exhausted\n';
 const command=scheduler.run;scheduler.run=async(executable,args,options)=>{
  commands.push(args.join(' '));const name=args[args.indexOf('--name')+1],fails=args[1]==='create'&&(mode==='verbose'||mode==='recover'&&name==='Daily round: choose today\'s work'||mode==='plain'&&name==='Nightly cleanup');
  if(fails)throw Object.assign(new Error('Command failed with exit code 1'),{code:1,stderr:mode==='plain'?plain:verbose});
  return command('hermes',args,options);
 };
 const original=console.error;console.error=(...line)=>logged.push(line.join(' '));t.after(()=>{console.error=original;});
 const run=async minutes=>{now+=minutes*60000;scheduler.lastTick=0;await tick();};
 const cleanupCreates=()=>commands.filter(command=>command.includes('cron create')&&command.includes('Nightly cleanup')).length;
 await run(0);await run(1);await run(2);await run(1);await run(2);assert.equal(cleanupCreates(),3,'the fourth try waits the full four minutes');await run(1);await run(7);assert.equal(cleanupCreates(),4,'the fifth try waits the full eight minutes');await run(1);
 const state=()=>JSON.parse(fs.readFileSync(path.join(store.state,'routine-setup-failures.json'),'utf8')).steps,notice=()=>store.get('notifications','routine-setup-failures');
 const failure=state().cleanup;
 assert.equal(failure.step,'cleanup');assert.equal(failure.exit_code,1);assert.equal(failure.attempts,5);assert.equal(failure.stderr.length,2000);assert.ok(failure.stderr.split(/\r?\n/).length<=10);assert.doesNotMatch(failure.stderr,/\x1b\[/);assert.match(failure.stderr,/ModuleNotFoundError/);assert.ok(!failure.stderr.includes('tok_0123456789abcdef'));assert.ok(!logged.join('\n').includes('tok_0123456789abcdef'));assert.match(logged.join('\n'),/Nightly cleanup.*ModuleNotFoundError/);
 assert.equal(cleanupCreates(),5,'it retries after 1, 2, 4 and 8 minutes, never before');
 assert.equal(commands.filter(command=>command==='cron tick').length,8,'Hermes still ticks every time');
 assert.equal(notice().status,'pending');assert.match(notice().body,/Notice sender/);assert.match(notice().body,/ModuleNotFoundError: No module named 'ruamel'/);assert.equal(store.list('notifications').filter(n=>n.id==='routine-setup-failures'&&n.status==='pending').length,1);
 mode='recover';await run(16);
 assert.equal(notice().status,'pending');assert.deepEqual(notice().steps,['decide']);assert.match(notice().body,/Daily round: choose today's work/);
 mode='ok';await run(1);assert.equal(store.get('notifications','routine-setup-failures').status,'resolved');assert.equal(Object.keys(state()).length,0);
 const removeCleanup=()=>{hermes.write(hermes.jobs().filter(job=>job.name!=='Nightly cleanup'));const routines=readNotebookRoutines(store);writeNotebookRoutines(store,{...routines,jobs:routines.jobs.filter(job=>job.key!=='cleanup')});};
 removeCleanup();mode='plain';await assert.rejects(scheduler.followCleanup(),/exit code 1/);await assert.rejects(scheduler.followCleanup(),/exit code 1/);assert.equal(notice().status,'resolved','two failures followed by recovery tell nothing');
 mode='ok';await scheduler.followCleanup();assert.equal(Object.keys(state()).length,0);
 removeCleanup();mode='plain';await run(0);const fresh=new NativeScheduler(store,{home:scheduler.home,executable:'hermes',device:'pc',run:scheduler.run,now:()=>now});await assert.rejects(fresh.followCleanup({retry:true}),/exit code 1/);fresh.executable='hermes-replaced';await assert.rejects(fresh.followCleanup({retry:true}),/exit code 1/);
 assert.equal(state().cleanup.attempts,3);assert.equal(state().cleanup.executable,'hermes-replaced');assert.equal(state().cleanup.error_line,undefined);assert.match(logged.at(-1),/Nightly cleanup could not be set up: connection to Hermes failed/);assert.doesNotMatch(logged.at(-1),/retry exhausted/);assert.equal(notice().status,'pending','a new failure spell tells again after three attempts');assert.match(notice().body,/connection to Hermes failed/);assert.doesNotMatch(notice().body,/retry exhausted/);
});

test('a busy setup notice store does not stop Hermes ticks',async t=>{
 const {store,scheduler,tick}=await adoptedFixture(t);let now=Date.parse('2030-01-01T00:00:00Z'),mode='fail',commands=[],blocked=false,logged=[];scheduler.now=()=>now;
 const command=scheduler.run,save=store.save.bind(store);scheduler.run=async(executable,args,options)=>{commands.push(args.join(' '));if(args[1]==='create'&&mode==='fail')throw Object.assign(new Error('Command failed with exit code 1'),{code:1,stderr:'Hermes is unavailable\n'});return command('hermes',args,options);};
 store.save=(type,value,...rest)=>{if(blocked&&type==='notifications'&&value.id==='routine-setup-failures')throw Object.assign(new Error('Workspace is being written by another process'),{code:'WRITER_BUSY'});return save(type,value,...rest);};
 const original=console.error;console.error=(...line)=>logged.push(line.join(' '));t.after(()=>{console.error=original;});
 const run=async minutes=>{now+=minutes*60000;scheduler.lastTick=0;await tick();};
 await run(0);await run(1);blocked=true;await run(2);assert.equal(store.get('notifications','routine-setup-failures'),undefined,'a busy store can refuse the pending notice');
 blocked=false;await run(4);assert.equal(store.get('notifications','routine-setup-failures').status,'pending');
 blocked=true;mode='ok';await run(8);assert.equal(store.get('notifications','routine-setup-failures').status,'pending','a busy store can refuse the resolution too');
 blocked=false;await run(1);assert.equal(store.get('notifications','routine-setup-failures').status,'resolved');
 assert.equal(commands.filter(command=>command==='cron tick').length,6);assert.equal(logged.filter(line=>line.includes('routine setup notice could not be saved')).length,2);
});

test('the routine scripts run the journal\'s tick and say a queued notice once',{skip:!['python','python3'].some(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}})&&'needs Python'},async t=>{
 const {root,home,store,scheduler}=await withGoal(t);
 const journal=fileURLToPath(new URL('../../third-party/addons/godspeed-journal/bin/godspeed-journal.mjs',import.meta.url));
 execFileSync(process.execPath,[journal,'config','set','nudge.enabled','on','--godspeed',root],{env:isolatedEnv(home,{GODSPEED_JOURNAL_GIT_SYNC:'off'}),windowsHide:true});
 await scheduler.followJournal();
 const {queueNotice}=await import('../core/notices.mjs');queueNotice(store,{id:'backup-1',text:'Last night\'s backup failed.'});
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const run=()=>execFileSync(python,[path.join(home,'scripts','godspeed-journal-checkins.py')],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home),windowsHide:true});
 assert.equal(run().trim(),'Last night\'s backup failed.','the notice, and the journal had nothing due');
 assert.equal(run().trim(),'','said once');
 const sent=()=>store.list('conversation_messages').filter(m=>m.source_app==='background');
 assert.deepEqual(sent().map(m=>[m.content,m.report.written]),[['Last night\'s backup failed.','fallback']],'said with no AI, and recorded');
});

test('a notice that cannot be recorded is not said or marked said, and goes out once recording works',{skip:!['python','python3'].some(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}})&&'needs Python'},async t=>{
 const {root,home,store,scheduler}=await withGoal(t);
 const journal=fileURLToPath(new URL('../../third-party/addons/godspeed-journal/bin/godspeed-journal.mjs',import.meta.url));
 execFileSync(process.execPath,[journal,'config','set','nudge.enabled','on','--godspeed',root],{env:isolatedEnv(home,{GODSPEED_JOURNAL_GIT_SYNC:'off'}),windowsHide:true});
 await scheduler.followJournal();
 const {queueNotice}=await import('../core/notices.mjs');queueNotice(store,{id:'backup-1',text:'Last night\'s backup failed.'});
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const configFile=path.join(home,'scripts','godspeed-routines.json'),good=fs.readFileSync(configFile,'utf8');
 fs.writeFileSync(configFile,JSON.stringify({...JSON.parse(good),reports:path.join(root,'missing.mjs')}));
 const run=()=>spawnSync(python,[path.join(home,'scripts','godspeed-journal-checkins.py')],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home),windowsHide:true});
 const failed=run();assert.notEqual(failed.status,0);assert.equal(failed.stdout,'');assert.match(failed.stderr,/could not be recorded/);
 assert.equal(fs.existsSync(path.join(home,'godspeed-notices-said.json')),false,'not marked said');
 fs.writeFileSync(configFile,good);
 const again=run();assert.equal(again.status,0,again.stderr);assert.equal(again.stdout.trim(),'Last night\'s backup failed.');
});

test('two queued notices are said one in each run',{skip:!['python','python3'].some(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}})&&'needs Python'},async t=>{
 const {root,home,store,scheduler}=await withGoal(t);
 const journal=fileURLToPath(new URL('../../third-party/addons/godspeed-journal/bin/godspeed-journal.mjs',import.meta.url));
 execFileSync(process.execPath,[journal,'config','set','nudge.enabled','on','--godspeed',root],{env:isolatedEnv(home,{GODSPEED_JOURNAL_GIT_SYNC:'off'}),windowsHide:true});
 await scheduler.followJournal();
 const {queueNotice}=await import('../core/notices.mjs');queueNotice(store,{id:'a-1',text:'First thing.'});queueNotice(store,{id:'b-1',text:'Second thing.'});
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const run=()=>execFileSync(python,[path.join(home,'scripts','godspeed-journal-checkins.py')],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home),windowsHide:true}).trim();
 assert.deepEqual([run(),run(),run()],['First thing.','Second thing.','']);
});

// THE DAILY CONNECTION CHECK (#200, 4 November 2026): a script routine at 05:00 (earlier before an early Morning brief), on when Telegram,
// Gmail, a mail rule, phone health data, or another routine is active, and paused when none is; Settings > Routines lists it with its switch.
const noMail=t=>{const was=process.env.GODSPEED_MAIL_HOME,dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-no-mail-'));process.env.GODSPEED_MAIL_HOME=dir;t.after(()=>{if(was===undefined)delete process.env.GODSPEED_MAIL_HOME;else process.env.GODSPEED_MAIL_HOME=was;fs.rmSync(dir,{recursive:true,force:true});});};
const quiet=hermes=>hermes.write(hermes.jobs().map(j=>j.name===CONNECTION_JOB?j:{...j,enabled:false}));
test('the daily connection check is listed with its switch, on while any routine is on or a connection exists, paused otherwise',async t=>{
 noMail(t);
 // Run as the installed image runs: its environment says this is a server. withGoal must take that away, because this test is about a computer.
 const restore=[];for(const [name,value] of [['GODSPEED_REVISION','0123456789abcdef0123456789abcdef01234567'],['GODSPEED_WEB_ADDRESS','https://notes.example.test']]){restore.push([name,process.env[name]]);process.env[name]=value;}
 t.after(()=>{for(const [name,was] of restore){if(was===undefined)delete process.env[name];else process.env[name]=was;}});
 const {root,home,store,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();
 const made=job(CONNECTION_JOB);assert.ok(made,'made beside the starting routines');
 assert.equal(made.schedule.expr,'0 5 * * *');assert.equal(made.script,'godspeed-connection-check.py');assert.equal(made.no_agent,true);assert.equal(made.workdir,root);assert.equal(made.enabled,true,'no connection, but the starting routines are on: its routines source has work');
 assert.match(fs.readFileSync(path.join(home,'scripts','godspeed-connection-check.py'),'utf8'),/main\("connection-check"\)/);
 assert.ok(JSON.parse(fs.readFileSync(path.join(home,'scripts','godspeed-routines.json'),'utf8')).connection_check.endsWith('connection-check.mjs'));
 const q=new QueryService(store);q.nativeHermesHome=home;
 const row=q.rows('jobs').find(j=>j.title===CONNECTION_JOB);assert.match(row.what,/phone has not sent health data for 36 hours/);assert.ok(row.what.includes(ROUTINES_LABEL));assert.equal(row.paused,false);
 // An install made before "your routines" was a source keeps the old sentence until the next tick refreshes it.
 writeNotebookRoutines(store,{...readNotebookRoutines(store),jobs:readNotebookRoutines(store).jobs.map(j=>j.key==='connection-check'?{...j,what:'An older sentence.'}:j)});
 scheduler.lastTick=0;await scheduler.tick();
 assert.equal(q.rows('jobs').find(j=>j.title===CONNECTION_JOB).what,CONNECTION_WHAT);
 // Every other routine switched off and no connection: the notebook pauses it.
 quiet(hermes);scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,false);
 // Telegram connected later: the notebook, which paused it, resumes it.
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\n');
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,true);
 // Routines paused in either other form Hermes writes do not keep it on without a connection.
 for(const paused of [{state:'paused'},{paused_at:'2026-11-01T00:00:00Z'}]){
  fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\n');hermes.write(hermes.jobs().map(j=>j.name===CONNECTION_JOB?j:{...j,enabled:true,state:'scheduled',paused_at:null}));scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,true);
  fs.writeFileSync(path.join(home,'.env'),'');hermes.write(hermes.jobs().map(j=>j.name===CONNECTION_JOB?j:{...j,...paused}));scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,false);
 }
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\n');scheduler.lastTick=0;await scheduler.tick();
 // The last connection removed while it still runs as the notebook left it: the notebook pauses it, and resumes it when one returns.
 fs.writeFileSync(path.join(home,'.env'),'');
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,false);
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\n');
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,true);
 // The person pauses it: it stays paused, with Telegram connected.
 const domains=new Domains(q);domains.nativeScheduler=scheduler;
 await personalOperation(domains,{type:'routine-change',id:made.id,paused:true});assert.equal(job(CONNECTION_JOB).enabled,false);
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,false);
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,false);
 // Removed: stays removed.
 hermes.write(hermes.jobs().filter(j=>j.name!==CONNECTION_JOB));scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB),undefined);
});

test('a mail rule alone starts the daily connection check on, so its failed searches reach the owner',async t=>{
 noMail(t);
 const {store,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();quiet(hermes);scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,false);
 store.save('collections',{name:'Orders',field_schema:[],tracker:{names:['Orders'],cadence:'any',talks:[],specialist:null,mail:{senders:['shop.example.invalid'],subjects:['order'],mailbox:'godspeed'}}});
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,true);
});

test('an accepted phone upload alone starts the daily connection check',async t=>{
 noMail(t);
 const {store,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();quiet(hermes);scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,false);
 acceptUpload(store,{metrics:[]},{now:new Date('2026-11-04T10:00:00Z')});
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,true);
});

test('an existing daily connection check refreshes its Settings description',async t=>{
 noMail(t);
 const {home,store,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();quiet(hermes);scheduler.lastTick=0;await scheduler.tick();
 const existing=readNotebookRoutines(store).jobs.find(j=>j.key==='connection-check');rememberNotebookRoutine(store,{...existing,what:'Checks the connections you set up.'});
 scheduler.lastTick=0;await scheduler.tick();
 const refreshed=readNotebookRoutines(store).jobs.find(j=>j.key==='connection-check');assert.equal(refreshed.what,CONNECTION_WHAT);assert.equal(refreshed.paused_by_notebook,true,'the upgrade keeps the notebook-owned pause');
 const q=new QueryService(store);q.nativeHermesHome=home;assert.equal(q.rows('jobs').find(j=>j.title===CONNECTION_JOB).what,CONNECTION_WHAT);assert.equal(job(CONNECTION_JOB).enabled,false);
});

test('an active notebook-owned daily connection check refreshes its Settings description',async t=>{
 noMail(t);
 const {home,store,scheduler,job}=await withGoal(t);
 acceptUpload(store,{metrics:[]},{now:new Date('2026-11-04T10:00:00Z')});
 scheduler.lastTick=0;await scheduler.tick();
 const existing=readNotebookRoutines(store).jobs.find(j=>j.key==='connection-check');assert.equal(existing.paused_by_notebook,false);assert.equal(existing.running_by_notebook,true);assert.equal(job(CONNECTION_JOB).enabled,true);
 rememberNotebookRoutine(store,{...existing,what:'Checks the connections you set up.'});
 scheduler.lastTick=0;await scheduler.tick();
 const refreshed=readNotebookRoutines(store).jobs.find(j=>j.key==='connection-check');assert.equal(refreshed.what,CONNECTION_WHAT);assert.equal(refreshed.paused_by_notebook,false,'the upgrade keeps the notebook-owned active state');assert.equal(refreshed.running_by_notebook,true);
 const q=new QueryService(store);q.nativeHermesHome=home;assert.equal(q.rows('jobs').find(j=>j.title===CONNECTION_JOB).what,CONNECTION_WHAT);assert.equal(job(CONNECTION_JOB).enabled,true);
});

test('a Morning brief set early brings the daily connection check ahead of it, and a failed creation reaches the setup tick',async t=>{
 noMail(t);
 const {store,home,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).schedule.expr,'0 5 * * *');
 await scheduler.setNotifications({daily:{enabled:true,time:'04:30'}});
 assert.equal(job(CONNECTION_JOB).schedule.expr,'0 4 * * *','before a 04:30 brief');
 await scheduler.setNotifications({daily:{enabled:true,time:'00:10'}});
 assert.equal(job(CONNECTION_JOB).schedule.expr,'40 23 * * *','before a 00:10 brief');
 await scheduler.setNotifications({daily:{enabled:true,time:'07:00'}});
 assert.equal(job(CONNECTION_JOB).schedule.expr,'0 5 * * *','a later brief gives the check its usual time back');
 await scheduler.setNotifications({daily:{enabled:true,time:'09:00'}});
 hermes.write(hermes.jobs().filter(j=>j.name!==CONNECTION_JOB));writeNotebookRoutines(store,{...readNotebookRoutines(store),jobs:readNotebookRoutines(store).jobs.filter(j=>j.key!=='connection-check')});
 const failing=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:async(exe,args,options)=>{if(args[1]==='create'&&args.includes(CONNECTION_JOB))throw Error('Hermes could not create it');return hermes.run(exe,args,options);}});
 await failing.tick();failing.lastTick=0;assert.equal(job(CONNECTION_JOB),undefined,'a periodic tick swallows it');
 await assert.rejects(failing.tick({raise:true}),/could not create it/);
 // The cooldown from the tick above is still running: the setup hears it too.
 await assert.rejects(failing.tick({raise:true}),/could not create it/);
});

test('a failed creation of the night chat tidy-up reaches the setup tick, and a periodic tick reports it',async t=>{
 const {store,home,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\nTELEGRAM_HOME_CHANNEL=42\n');
 const failing=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:async(exe,args,options)=>{if(args[1]==='create'&&args.includes(CHAT_TIDY_JOB))throw Error('Hermes could not create it');return hermes.run(exe,args,options);}});
 const reported=[];failing.onFailure=error=>reported.push(error.message);
 await failing.tick();failing.lastTick=0;assert.equal(job(CHAT_TIDY_JOB),undefined);
 assert.match(reported.join(),/could not create it/,'a periodic tick reports it');
 await assert.rejects(failing.tick({raise:true}),/could not create it/);
});

test('two periodic creation failures in one tick are both reported',async t=>{
 const {store,home,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\nTELEGRAM_HOME_CHANNEL=42\n');
 hermes.write(hermes.jobs().filter(j=>j.name!==CONNECTION_JOB));writeNotebookRoutines(store,{...readNotebookRoutines(store),jobs:readNotebookRoutines(store).jobs.filter(j=>j.key!=='connection-check')});
 const failing=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:async(exe,args,options)=>{if(args[1]==='create'&&(args.includes(CONNECTION_JOB)||args.includes(CHAT_TIDY_JOB)))throw Error('could not create '+(args.includes(CHAT_TIDY_JOB)?'chat-tidy':'connection'));return hermes.run(exe,args,options);}});
 const reported=[];failing.onFailure=error=>reported.push(error.message);
 await failing.tick();
 assert.deepEqual(reported.sort(),['could not create chat-tidy','could not create connection']);
});

test('the running service logs a routine that could not be created, and its tick still ends',async t=>{
 const root=temporary(t),home=path.join(root,'.hermes-home');installStarter(root);fs.mkdirSync(home,{recursive:true});fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  default: x\n');
 const assistant=path.join(root,'assistant-test.json');fs.writeFileSync(assistant,JSON.stringify({verified:true,executable:'hermes',home}));
 const saved={runtime:process.env.GODSPEED_ORIGINAL_RUNTIME,config:process.env.GODSPEED_ASSISTANT_CONFIG};
 process.env.GODSPEED_ORIGINAL_RUNTIME='on';process.env.GODSPEED_ASSISTANT_CONFIG=assistant;
 t.after(()=>{for(const [name,value] of [['GODSPEED_ORIGINAL_RUNTIME',saved.runtime],['GODSPEED_ASSISTANT_CONFIG',saved.config]])if(value===undefined)delete process.env[name];else process.env[name]=value;});
 const {createService}=await import('../server/main.mjs');
 const service=await createService({root,port:0});t.after(()=>service.close());
 const hermes=fakeHermes(home);
 service.scheduler.run=async(exe,args,options)=>{if(args[1]==='create'&&args.includes(CHAT_TIDY_JOB))throw Error('Hermes could not create it');return hermes.run(exe,args,options);};
 await service.scheduler.configure({goal:'Run a fictional 10k',timezone:'Europe/Berlin'});
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\nTELEGRAM_HOME_CHANNEL=42\n');
 const logged=[],original=console.error;console.error=(...line)=>{logged.push(line.join(' '));};
 try{service.scheduler.lastTick=0;await service.scheduler.tick();}finally{console.error=original;}
 assert.ok(logged.some(line=>/could not be created, the next tick tries again.*could not create it/.test(line)),logged.join('\n'));
});

// An assistant program that is not Hermes, with no other AI connected, stopped startup with
// "Choose the verified Hermes runtime" and the supervisor started it again in a loop (#506).
async function startWithAssistant(t,{text,originalRuntime,provider=false}){
 const root=temporary(t);installStarter(root);
 if(provider){fs.mkdirSync(path.join(root,'.godspeed'),{recursive:true});fs.writeFileSync(path.join(root,'.godspeed','provider.json'),JSON.stringify({url:'http://127.0.0.1:9/v1/chat/completions',key:'k',model:'m'}));}
 const assistant=path.join(root,'assistant-test.json');if(text)fs.writeFileSync(assistant,text(root));
 const names=['GODSPEED_ORIGINAL_RUNTIME','GODSPEED_ASSISTANT_CONFIG','GODSPEED_MODEL_URL'],saved=Object.fromEntries(names.map(name=>[name,process.env[name]]));
 if(originalRuntime)process.env.GODSPEED_ORIGINAL_RUNTIME='on';else delete process.env.GODSPEED_ORIGINAL_RUNTIME;
 process.env.GODSPEED_ASSISTANT_CONFIG=assistant;delete process.env.GODSPEED_MODEL_URL;
 t.after(()=>{for(const name of names)if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name];});
 const {createService}=await import('../server/main.mjs');
 const logged=[],original=console.error;console.error=(...line)=>{logged.push(line.join(' '));};
 let service;try{service=await createService({root,port:0,device:'pc'});}finally{console.error=original;}
 t.after(()=>service.close());
 const base='http://127.0.0.1:'+service.address.port;
 const health=await fetch(base+'/health');assert.equal(health.status,200);assert.equal((await health.json()).ok,true);
 const status=await (await fetch(base+'/api/status')).json();assert.equal(status.runtimeConfigured,false);
 assert.ok(logged.some(line=>line.includes(status.assistantProblem)),logged.join('\n'));
 return {problem:status.assistantProblem,base,logged,assistant};
}
const hermesHome=root=>{const home=path.join(root,'.hermes-home');fs.mkdirSync(home,{recursive:true});return home;};
test('a non-Hermes assistant program does not stop the notebook from starting and is named in plain words',async t=>{
 const {problem}=await startWithAssistant(t,{originalRuntime:true,text:root=>JSON.stringify({verified:true,executable:path.join(root,'bin','hermes-agent'),home:hermesHome(root)})});
 assert.match(problem,/hermes-agent", which is not Hermes\. Set "executable"/);
});
test('an assistant program that is not a name at all is named in plain words too',async t=>{
 const {problem}=await startWithAssistant(t,{originalRuntime:true,text:root=>JSON.stringify({verified:true,executable:5,home:hermesHome(root)})});
 assert.match(problem,/is "5", which is not Hermes\. Set "executable"/);
});
test('an assistant.json that cannot be read does not stop the notebook from starting and is named in plain words',async t=>{
 const {problem}=await startWithAssistant(t,{originalRuntime:false,text:()=>'{"verified":true,'});
 assert.match(problem,/The assistant setup in .*assistant-test\.json cannot be read\. Run the Godspeed installer again/);
});

// With the original runtime on, a setup that is unreadable, empty or not verified used to stop
// startup, over and over (#524).
const unconnected={
 'cut short':{text:()=>'{"verified":true,',words:/cannot be read\. Run the Godspeed installer again/},
 empty:{text:()=>'',words:/is empty\. Run the Godspeed installer again/},
 'an empty object':{text:()=>'{}',words:/is not verified, so the assistant is not connected\. Run the Godspeed installer again to connect the assistant/},
 'not verified':{text:root=>JSON.stringify({verified:false,executable:'hermes',home:hermesHome(root)}),words:/is not verified, so the assistant is not connected\. Run the Godspeed installer again to connect the assistant/},
 missing:{text:null,words:/There is no assistant setup at .*Run the Godspeed installer again to set up the assistant/},
};
async function startUnconnected(t,{text,words},provider=false){
 const {problem,base,logged,assistant}=await startWithAssistant(t,{originalRuntime:true,text,provider});
 const lines=logged.filter(line=>words.test(line));
 assert.equal(lines.length,1,logged.join('\n'));assert.ok(lines[0].includes(assistant),lines[0]);
 assert.doesNotMatch(logged.join('\n'),/SyntaxError|^\s+at |will answer/m);
 assert.match(problem,words);
 const chat=await fetch(base+'/api/browser-chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'hello'})});
 assert.match((await chat.json()).error,words);
 for(const route of ['/api/owner','/api/routines/switch','/api/delivery','/api/setup','/api/jobs/run','/api/jobs/update','/api/jobs/add']){
  const refused=await fetch(base+route,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  assert.match((await refused.json()).error,words,route);
 }
}
for(const [name,setup] of Object.entries(unconnected))test(`with the original runtime on, an assistant setup that is ${name} leaves the notebook running and says so in plain words`,t=>startUnconnected(t,setup));
test('a connected Settings provider does not hide an assistant setup that is not verified, and the chat is not sent to it',t=>startUnconnected(t,unconnected['not verified'],true));

test('a setup that overlaps the running periodic tick still hears its failed connection-check creation',async t=>{
 noMail(t);
 const {store,home,hermes,job}=await withGoal(t);
 let entered,release;const inside=new Promise(r=>{entered=r;}),gate=new Promise(r=>{release=r;});
 const failing=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:async(exe,args,options)=>{if(args[1]==='create'&&args.includes(CONNECTION_JOB)){entered();await gate;throw Error('Hermes could not create it');}return hermes.run(exe,args,options);}});
 const periodic=failing.tick();
 await inside;
 const setup=assert.rejects(failing.tick({raise:true}),/could not create it/);
 release();
 await Promise.all([periodic,setup]);
 assert.equal(job(CONNECTION_JOB),undefined);
});

test('a Morning brief already at 04:30 when the daily connection check is first made puts the check ahead of it',async t=>{
 noMail(t);
 const {scheduler,job}=await withGoal(t);
 await scheduler.setNotifications({daily:{enabled:true,time:'04:30'}});
 assert.equal(job(CONNECTION_JOB),undefined,'not made yet');
 scheduler.lastTick=0;await scheduler.tick();
 assert.equal(job(CONNECTION_JOB).schedule.expr,'0 4 * * *');
});

test('Gmail alone, read through the real mail adapter, starts the daily connection check on',async t=>{
 const mail=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-gmail-only-')),was=process.env.GODSPEED_MAIL_HOME;
 fs.mkdirSync(path.join(mail,'.godspeed','mail','imap'),{recursive:true});
 fs.writeFileSync(path.join(mail,'.godspeed','mail','imap','state.json'),JSON.stringify({address:'someone@example.invalid',state:'ready'}));
 process.env.GODSPEED_MAIL_HOME=mail;
 t.after(()=>{if(was===undefined)delete process.env.GODSPEED_MAIL_HOME;else process.env.GODSPEED_MAIL_HOME=was;fs.rmSync(mail,{recursive:true,force:true});});
 const {home,scheduler,job}=await withGoal(t);
 assert.equal(telegramInHermes(home),false);
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,true);
});

test('a person who resumes the daily connection check keeps it on, and one with Telegram from the start gets it on',async t=>{
 noMail(t);
 const {home,store,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();quiet(hermes);scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,false);
 const q=new QueryService(store);q.nativeHermesHome=home;const domains=new Domains(q);domains.nativeScheduler=scheduler;
 await personalOperation(domains,{type:'routine-change',id:job(CONNECTION_JOB).id,paused:false});assert.equal(job(CONNECTION_JOB).enabled,true);
 scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,true);
 assert.equal(readNotebookRoutines(store).jobs.find(j=>j.key==='connection-check').paused_by_notebook,false,'the notebook no longer thinks it is theirs to resume');
 // A fresh machine whose Hermes already has a Telegram bot.
 const other=temporary(t),otherHome=path.join(other,'.hermes-home');installStarter(other);fs.mkdirSync(otherHome,{recursive:true});fs.writeFileSync(path.join(otherHome,'config.yaml'),'model:\n  default: x\n');fs.writeFileSync(path.join(otherHome,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\n');
 const otherStore=new Store(other,{device:'pc'}),otherHermes=fakeHermes(otherHome),otherScheduler=new NativeScheduler(otherStore,{home:otherHome,executable:'hermes',device:'pc',run:otherHermes.run});
 await otherScheduler.configure({goal:'Run a fictional 10k',timezone:'Europe/Berlin'});otherScheduler.lastTick=0;await otherScheduler.tick();
 const made=otherHermes.jobs().find(j=>j.name===CONNECTION_JOB);assert.ok(made);assert.notEqual(made.enabled,false,'Telegram connected: on from the start');assert.equal(made.deliver,'telegram');
 fs.writeFileSync(path.join(otherHome,'.env'),'');quiet(otherHermes);otherScheduler.lastTick=0;await otherScheduler.tick();
 assert.equal(otherHermes.jobs().find(j=>j.name===CONNECTION_JOB).enabled,false,'made running by the notebook, it goes off with the last connection');
});

test('the daily connection check\'s script says what the check queued, once',{skip:!['python','python3'].some(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}})&&'needs Python'},async t=>{
 noMail(t);
 const {root,home,store,scheduler}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();
 const stand=path.join(root,'stand-in-check.mjs');
 fs.writeFileSync(stand,"import {Store} from '"+new URL('../core/records/store.mjs',import.meta.url).href+"';import {queueNotice} from '"+new URL('../core/notices.mjs',import.meta.url).href+"';queueNotice(new Store(process.env.GODSPEED_WORKSPACE,{device:'pc'}),{id:'"+CONNECTION_NOTICE_PREFIX+"telegram-2026-11-04',text:'Telegram refused your bot key.'});");
 const file=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file,'utf8')),connection_check:stand}));
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const run=()=>execFileSync(python,[path.join(home,'scripts','godspeed-connection-check.py')],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home),windowsHide:true});
 assert.equal(run().trim(),'Telegram refused your bot key.');
 assert.equal(run().trim(),'','said once');
});

// THE NIGHT CHAT TIDY-UP IS GIVEN TO EVERY INSTALL WITH A CHAT APP (notebook-routines.mjs).
test('an install with a chat app connected gets the night chat tidy-up at 01:30, once; one without gets none',async t=>{
 const {store,home,hermes,scheduler}=await withGoal(t);
 const mine=()=>hermes.jobs().filter(j=>j.name===CHAT_TIDY_JOB);
 scheduler.lastTick=0;await scheduler.tick().catch(()=>null);
 assert.equal(chatAppInHermes(home),false);
 assert.equal(mine().length,0,'no chat app, no routine');
 assert.ok(!readNotebookRoutines(store).jobs.some(j=>j.key==='chat-tidy'));
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\nTELEGRAM_HOME_CHANNEL=42\n');
 scheduler.lastTick=0;await scheduler.tick().catch(()=>null);
 assert.equal(mine().length,1);
 assert.equal(mine()[0].schedule.expr,'30 1 * * *');
 assert.equal(mine()[0].script,CHAT_TIDY_SCRIPT);assert.equal(mine()[0].no_agent,true);
 assert.equal(mine()[0].deliver,'local','its results are never delivered to the chat');
 assert.equal(mine()[0].failure_deliver,'local','a failed tidy-up is never delivered to the chat');
 assert.ok(readNotebookRoutines(store).jobs.some(j=>j.key==='chat-tidy'&&j.id===mine()[0].id));
 scheduler.lastTick=0;await scheduler.tick().catch(()=>null);
 assert.equal(mine().length,1,'made once');
 assert.equal(mine()[0].deliver,'local','and still not moved to Telegram by the delivery follow-up');
 assert.equal(mine()[0].failure_deliver,'local','and neither is a later failure');
 // Removed by the person: it stays removed.
 hermes.write(hermes.jobs().filter(j=>j.name!==CHAT_TIDY_JOB));
 scheduler.lastTick=0;await scheduler.tick().catch(()=>null);
 assert.equal(mine().length,0);
});

// What the night chat tidy-up will count as a chat app (starting-routines.mjs, chatAppInHermes).
test("a chat app is any app the gateway routes the owner's own chat through, never a group or the terminal",async t=>{
 const {home}=await withGoal(t);
 assert.equal(chatAppInHermes(home),false,'no chat app at all');
 // What this Hermes has is no Telegram bot, but a private chat the gateway routes through another
 // app: the shape the routine itself reads the table for (agent:main:<app>:dm:<id>).
 const db=new DatabaseSync(path.join(home,'state.db'));
 db.exec('create table gateway_routing(scope text, session_key text, entry_json text)');
 const route=(key,id)=>db.prepare('insert into gateway_routing values (?,?,?)').run(path.join(home,'sessions'),key,JSON.stringify({session_id:id}));
 route('agent:main:telegram:group:8','a-group-chat');
 assert.equal(chatAppInHermes(home),false,"a group chat is not the owner's own chat");
 route('agent:main:local:dm:local-1','a-conversation-in-the-terminal');
 assert.equal(chatAppInHermes(home),false,"the assistant's own terminal is no chat app");
 for(const own of ['cli','tui','cron','webhook','api_server'])route('agent:main:'+own+':dm:1','not-a-chat-'+own);
 assert.equal(chatAppInHermes(home),false,'the five non-chat entry points are no chat app');
 route('agent:main:signal:dm:7','the-owners-chat');
 db.close();
 assert.equal(telegramInHermes(home),false,'still no Telegram bot in Hermes');
 assert.equal(chatAppInHermes(home),true);
});

test("the scheduler and the installed godspeed-chat-tidy plugin classify the owner's chat from one vocabulary",()=>{
 const plugin=fs.readFileSync(fileURLToPath(new URL('../assistant-files/godspeed-chat-tidy/__init__.py',import.meta.url)),'utf8');
 const pattern=plugin.match(/^CHAT_KEY = r"(.+)"$/m)?.[1];
 const excluded=plugin.match(/^NOT_A_CHAT_APP = \((.+)\)$/m)?.[1].split(',').map(name=>name.trim().replace(/"/g,''));
 assert.equal(pattern,OWNER_CHAT_KEY.source,'the plugin and the scheduler declare the same pattern');
 assert.ok(excluded?.length>0);
 for(const name of excluded)assert.equal(OWNER_CHAT_KEY.test('agent:main:'+name+':dm:1'),false,name+' is no chat app');
 assert.equal(OWNER_CHAT_KEY.test('agent:main:signal:dm:1'),true);
});

test('/radar and /subs are short names for their recipes in Telegram, and an owner\'s own short name stays',async()=>{
 const {godspeedHermesSettings,readConfigValue}=await import('../core/hermes-config.mjs');
 const out=godspeedHermesSettings('model:\n  default: x\nquick_commands: {}\n');
 assert.equal(readConfigValue(out,['quick_commands','radar','type']),'alias');assert.equal(readConfigValue(out,['quick_commands','radar','target']),'"/mc-radar"');
 assert.equal(readConfigValue(out,['quick_commands','subs','target']),'"/subscription-review"');
 assert.equal(godspeedHermesSettings(out),out,'written once');
 const mine=godspeedHermesSettings('quick_commands:\n  subs:\n    type: exec\n    command: my-subs\n');
 assert.equal(readConfigValue(mine,['quick_commands','subs','command']),'my-subs');assert.equal(readConfigValue(mine,['quick_commands','radar','target']),'"/mc-radar"');
});

test('Settings, Notifications switches the morning brief and the weekly review on and off, at the times chosen',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 assert.deepEqual(scheduler.notifications(),{daily:{enabled:false,time:'07:00'},weekly:{enabled:false,time:'17:00',day:5},delivery:'local'});
 await scheduler.setNotifications({daily:{enabled:true,time:'06:45'},weekly:{enabled:true,day:5,time:'17:00'}});
 const brief=()=>hermes.jobs().find(j=>j.script===BRIEF_SCRIPT),review=()=>hermes.jobs().find(j=>j.skill==='weekly-review');
 assert.equal(brief().schedule.expr,'45 6 * * *');assert.equal(brief().name,'Morning brief');assert.equal(brief().workdir,store.root);
 assert.equal(brief().no_agent,true,'the notebook\'s own briefing, not the recipe (#160)');assert.equal(brief().skill,null);
 assert.equal(review().schedule.expr,'0 17 * * 5');
 assert.deepEqual(scheduler.notifications().daily,{enabled:true,time:'06:45'});
 const promise=path.join(store.root,'work','promises','routine-brief.md'),written=fs.readFileSync(promise,'utf8');
 assert.match(written,/^DUE: daily 06:45 Europe\/Berlin$/m,'the brief\'s promise, written when it was made');
 await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});assert.equal(brief().schedule.expr,'30 7 * * *','moved, not doubled');assert.equal(hermes.jobs().filter(j=>j.script===BRIEF_SCRIPT).length,1);
 assert.equal(fs.readFileSync(promise,'utf8'),written,'never written over');
 await scheduler.setNotifications({daily:{enabled:false,time:'07:30'}});assert.equal(brief().enabled,false,'off pauses it');
 await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});assert.equal(brief().enabled,true,'on resumes it');
 await assert.rejects(scheduler.setNotifications({weekly:{enabled:true,day:9,time:'17:00'}}),/day of the week/);
});

test('the morning brief reads what the watches found',()=>{
 const recipe=fs.readFileSync(fileURLToPath(new URL('../../starter-godspeed/skills/morning-brief/SKILL.md',import.meta.url)),'utf8');
 assert.match(recipe,/## What your watches found/);assert.match(recipe,/mc-watch pull --channel brief --limit 1 --dry-run/);assert.match(recipe,/watch\/\*\/findings\.md/);
});

// THE MORNING BRIEF IS THE NOTEBOOK'S OWN BRIEFING (#160): a script routine whose script runs
// core/briefing.mjs (scripts/morning-brief.mjs), never the starter recipe as an AI job.
test('a Morning brief added in Settings is the script that runs the notebook\'s own briefing',async t=>{
 const {store,hermes,scheduler,home}=await withGoal(t);
 const row=await scheduler.control({kind:'morning-brief',interval_ms:86400000},{enable:true});
 const job=hermes.jobs().find(j=>j.id===row.id);
 assert.equal(job.script,BRIEF_SCRIPT);assert.equal(job.no_agent,true);assert.equal(job.skill,null);assert.equal(job.name,'Morning brief');
 assert.equal(job.schedule_display,'1440m');assert.equal(job.workdir,store.root);
 const wrapper=fs.readFileSync(path.join(home,'scripts',BRIEF_SCRIPT),'utf8');assert.match(wrapper,/main\("brief"\)/);
 const config=JSON.parse(fs.readFileSync(path.join(home,'scripts','godspeed-routines.json'),'utf8'));
 assert.ok(fs.existsSync(config.brief),'the script it runs is there: '+config.brief);assert.match(config.brief,/morning-brief\.mjs$/);
 assert.equal(readNotebookRoutines(store).jobs.find(e=>e.id===row.id)?.key,'morning-brief');
 await assert.rejects(scheduler.control({kind:'morning-brief',at:'07:00'},{enable:true}),/already runs this/);
 assert.deepEqual(scheduler.notifications().daily.enabled,true,'Settings > Notifications finds it');
});

// ANOTHER ROUTINE MADE WHILE THE BRIEF IS ADDED (2.0.0-beta.44, ticket 29, #1511). The notebook's
// routine tick makes the Nightly cleanup by itself, and on a fresh install its first tick can land in
// the second Hermes takes to create the brief. Until this the brief was "the first routine that was
// not there before": the answer to Settings named the Nightly cleanup, a run started with it ran the
// cleanup (silent, "ok") and no brief was written, and the notebook remembered the cleanup as its brief.
function cleanupMadeMeanwhile(hermes,{briefKept=true}={}){
 const cleanup=STARTING_ROUTINES.find(r=>r.key==='cleanup'),run=hermes.run;
 return async(exe,args,options)=>{
  if(exe==='hermes'&&args[1]==='create'&&args.includes(BRIEF_SCRIPT)){
   // The tick's own create lands first, in the same folder.
   const jobs=hermes.jobs();jobs.push({id:'job-made-meanwhile',name:cleanup.name,schedule:{kind:'cron',expr:cleanup.schedule},schedule_display:cleanup.schedule,prompt:null,script:cleanup.script,skill:null,no_agent:true,deliver:'local',workdir:args[args.indexOf('--workdir')+1],enabled:true,state:'scheduled'});hermes.write(jobs);
   if(!briefKept)return {stdout:''};
  }
  return run(exe,args,options);
 };
}
test('a Morning brief added while another routine is made answers and remembers the brief, never the other routine',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 scheduler.run=cleanupMadeMeanwhile(hermes);
 const row=await scheduler.control({kind:'morning-brief',interval_ms:86400000},{enable:true});
 const brief=hermes.jobs().find(j=>j.script===BRIEF_SCRIPT);
 assert.ok(brief,'the brief was made');
 assert.equal(row.id,brief.id,'the answer is the brief, so "Run now" with it runs the brief');assert.equal(row.title,'Morning brief');
 const remembered=readNotebookRoutines(store).jobs;
 assert.equal(remembered.find(e=>e.key==='morning-brief')?.id,brief.id,'the notebook remembers the brief as its brief');
 assert.ok(!remembered.some(e=>e.id==='job-made-meanwhile'&&e.key==='morning-brief'),'and never the routine made meanwhile');
});

test('a Morning brief Hermes did not keep is said, never answered with another routine',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 scheduler.run=cleanupMadeMeanwhile(hermes,{briefKept:false});
 await assert.rejects(scheduler.control({kind:'morning-brief',interval_ms:86400000},{enable:true}),/Hermes did not keep the routine "Morning brief"/);
 assert.equal(hermes.jobs().some(j=>j.script===BRIEF_SCRIPT),false);
 assert.ok(!readNotebookRoutines(store).jobs.some(e=>e.key==='morning-brief'),'nothing is remembered as the brief');
});

// EVERY MAKER TAKES THE ROUTINE IT ASKED FOR (ticket 33 of 2.0.0-beta.44, #1521). The routine tick
// makes routines of its own at any moment; here one lands in the same second as the routine a maker
// asks Hermes for, in the same folder, and first. Until this the recipe routines took "the first
// routine that was not there before" (and answered the last routine in the list when there was none),
// and the script makers matched the name only, which a routine of the person's own may also carry.
// sameName: the routine made meanwhile carries the name asked for, so only the asked routine's own
// script or recipe tells them apart. kept: false, Hermes makes the other routine and not the one asked.
function routineMadeMeanwhile(hermes,{sameName=false,kept=true}={}){
 const cleanup=STARTING_ROUTINES.find(r=>r.key==='cleanup'),run=hermes.run,asked=[];let serial=0;
 const wrapped=async(exe,args,options)=>{
  if(exe==='hermes'&&args[1]==='create'){
   const flag=name=>{const i=args.indexOf(name);return i===-1?null:args[i+1];};
   asked.push({name:flag('--name'),script:flag('--script'),skill:flag('--skill')});
   const script=flag('--script')===cleanup.script?'godspeed-fictional-other.py':cleanup.script;
   const jobs=hermes.jobs();jobs.push({id:'made-meanwhile-'+(++serial),name:sameName?flag('--name'):cleanup.name,schedule:{kind:'cron',expr:cleanup.schedule},schedule_display:cleanup.schedule,prompt:null,script,skill:null,no_agent:true,deliver:'local',workdir:flag('--workdir'),enabled:true,state:'scheduled'});hermes.write(jobs);
   if(!kept)return {stdout:''};
  }
  return run(exe,args,options);
 };
 return Object.assign(wrapped,{asked});
}
const meanwhile=id=>String(id).startsWith('made-meanwhile-');

test('a routine added from a recipe while another routine is made answers and remembers the routine asked for',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 assert.ok(!hermes.jobs().some(j=>j.skill==='weekly-review'),'no weekly review yet');
 scheduler.run=routineMadeMeanwhile(hermes);
 const row=await scheduler.control({kind:'review',at:'17:00'},{enable:true});
 const review=hermes.jobs().find(j=>j.skill==='weekly-review');
 assert.ok(review,'the weekly review was made');
 assert.equal(row.id,review.id,'the answer is the weekly review, so "Run now" with it runs the review');assert.equal(row.title,'Weekly review');
 const remembered=readNotebookRoutines(store).jobs;
 assert.equal(remembered.find(e=>e.key==='review')?.id,review.id,'the notebook remembers the review');
 assert.ok(!remembered.some(e=>meanwhile(e.id)),'and never the routine made meanwhile');
 // Under the person's own name, beside a routine made meanwhile under that same name.
 const named=await withGoal(t);named.scheduler.run=routineMadeMeanwhile(named.hermes,{sameName:true});
 const mine=await named.scheduler.control({kind:'review',at:'17:00',title:'Sunday tidy'},{enable:true});
 assert.equal(mine.id,named.hermes.jobs().find(j=>j.skill==='weekly-review').id);assert.equal(mine.title,'Sunday tidy');
 // A title Hermes keeps tidied is still the routine made, never "not kept" while it runs.
 const tidied=await withGoal(t),run=tidied.hermes.run;
 tidied.scheduler.run=async(exe,args,options)=>{const answer=await run(exe,args,options);if(args[1]==='create'&&args.includes('weekly-review'))tidied.hermes.write(tidied.hermes.jobs().map(j=>j.skill==='weekly-review'?{...j,name:j.name.replace(/\s+/g,' ')}:j));return answer;};
 const kept=await tidied.scheduler.control({kind:'review',at:'17:00',title:'Sunday   tidy'},{enable:true});
 assert.equal(kept.id,tidied.hermes.jobs().find(j=>j.skill==='weekly-review').id);
 assert.equal(readNotebookRoutines(tidied.store).jobs.find(e=>e.key==='review')?.id,kept.id);
});

test('a routine from a recipe Hermes did not keep is said, never answered with the last routine in the list',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 scheduler.run=routineMadeMeanwhile(hermes,{kept:false});
 await assert.rejects(scheduler.control({kind:'review',at:'17:00'},{enable:true}),/Hermes did not keep the routine "Weekly review"/);
 assert.ok(!hermes.jobs().some(j=>j.skill==='weekly-review'));
 assert.ok(!readNotebookRoutines(store).jobs.some(e=>e.key==='review'),'nothing is remembered as the review');
});

test('the weekly review switched on under Notifications is the review, never a routine made in the same second',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 scheduler.run=routineMadeMeanwhile(hermes);
 await scheduler.setNotifications({weekly:{enabled:true,time:'17:00',day:5}});
 const review=hermes.jobs().find(j=>j.skill==='weekly-review');
 assert.ok(review,'the weekly review was made');
 assert.equal(readNotebookRoutines(store).jobs.find(e=>e.key==='review')?.id,review.id);
 assert.ok(!readNotebookRoutines(store).jobs.some(e=>meanwhile(e.id)));
 const lost=await withGoal(t);lost.scheduler.run=routineMadeMeanwhile(lost.hermes,{kept:false});
 await assert.rejects(lost.scheduler.setNotifications({weekly:{enabled:true,time:'17:00',day:5}}),/Hermes did not keep the routine "Weekly review"/);
 assert.ok(!readNotebookRoutines(lost.store).jobs.some(e=>e.key==='review'));
});

// The makers of the notebook's own script routines, each asked beside a routine made in the same
// second under the same name: each takes the routine with its own script.
const journalSwitch=(root,home)=>execFileSync(process.execPath,[fileURLToPath(new URL('../../third-party/addons/godspeed-journal/bin/godspeed-journal.mjs',import.meta.url)),'config','set','nudge.enabled','on','--godspeed',root],{env:isolatedEnv(home,{GODSPEED_JOURNAL_GIT_SYNC:'off'}),windowsHide:true});
async function notStarterBorn(t){
 const root=temporary(t),home=path.join(root,'.hermes-home');fs.mkdirSync(home,{recursive:true});
 const store=new Store(root,{device:'pc'});store.save('settings',{id:'installation',owner:'pc',timezone:'UTC',delivery:'notebook'});
 const hermes=fakeHermes(home),scheduler=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:hermes.run});
 return {root,home,store,hermes,scheduler};
}
for(const maker of [
 {key:'research',what:'a starting routine',make:({scheduler})=>scheduler.createStartingRoutines('local',[STARTING_ROUTINES.find(r=>r.key==='research')]).then(made=>made[0].id)},
 {key:'journal-tick',what:'the journal\'s check-ins',make:({root,home,scheduler})=>{journalSwitch(root,home);return scheduler.followJournal();}},
 {key:'mail-count',what:'the mail counts',make:({store,scheduler})=>{store.save('collections',{name:'Orders',field_schema:[],tracker:{names:['Orders'],cadence:'any',talks:[],specialist:null,mail:{senders:['shop.example.invalid'],subjects:['order'],mailbox:'gmail'}}});return scheduler.followMailCount();}},
 {key:'connection-check',what:'the daily connection check',make:({hermes,store,scheduler})=>{hermes.write(hermes.jobs().filter(j=>j.name!==CONNECTION_JOB));writeNotebookRoutines(store,{...readNotebookRoutines(store),jobs:readNotebookRoutines(store).jobs.filter(e=>e.key!=='connection-check')});return scheduler.followConnectionCheck();}},
 {key:'chat-tidy',what:'the night chat tidy-up',make:({home,scheduler})=>{fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=fictional-token\n');return scheduler.followChatTidy();}},
 {key:'notices',what:'the notice sender',fixture:notStarterBorn,make:({scheduler})=>scheduler.followNoticeSenderNow()},
])test('the maker of '+maker.what+' takes the routine it asked for, never one made in the same second under its name',async t=>{
 const made=await (maker.fixture||withGoal)(t),before=new Set(made.hermes.jobs().map(j=>j.id)),run=routineMadeMeanwhile(made.hermes,{sameName:true});
 made.scheduler.run=run;
 const id=await maker.make(made),[asked]=run.asked;
 assert.ok(asked?.script,'it asked Hermes for a script routine');
 const mine=made.hermes.jobs().filter(j=>!before.has(j.id)&&!meanwhile(j.id)&&j.script===asked.script);
 assert.equal(mine.length,1,'Hermes made the routine asked for');
 assert.equal(id,mine[0].id,'the maker answers the routine it asked for');
 const remembered=readNotebookRoutines(made.store).jobs;
 if(maker.key!=='research')assert.equal(remembered.find(e=>e.key===maker.key)?.id,mine[0].id,'and the notebook remembers it');
 assert.ok(!remembered.some(e=>meanwhile(e.id)),'never the routine made meanwhile');
});

test('a Morning brief the notebook made as the recipe becomes the script, at its time and paused as it was',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 const jobs=hermes.jobs();
 const next='2026-12-21T06:15:00Z',previous='2026-12-20T06:15:00Z';
 jobs.push({id:'old-brief',name:'Morning brief',schedule:{kind:'cron',expr:'15 6 * * *'},schedule_display:'15 6 * * *',prompt:'Follow the morning-brief recipe for this mission control.',script:null,skill:'morning-brief',no_agent:false,deliver:'telegram',workdir:store.root,enabled:false,next_run_at:next,last_run_at:previous,last_status:'ok'});
 jobs.push({id:'theirs',name:'My own brief',schedule:{kind:'cron',expr:'0 9 * * *'},schedule_display:'0 9 * * *',prompt:'Brief me',script:null,skill:'morning-brief',no_agent:false,deliver:'local',workdir:'/somewhere/else',enabled:true});
 const sameName={...jobs.at(-1),id:'same-name',name:'Morning brief',workdir:store.root};
 jobs.push(sameName);
 hermes.write(jobs);rememberNotebookRoutine(store,{id:'old-brief',key:'morning-brief',name:'Morning brief',skill:'morning-brief'});
 const moved=await scheduler.followBrief();
 assert.equal(moved.length,1);
 const now=hermes.jobs(),made=now.find(j=>j.id===moved[0]);
 assert.deepEqual([made.id,made.last_run_at,made.last_status,made.next_run_at],['old-brief',previous,'ok',next]);
 assert.equal(made.script,BRIEF_SCRIPT);assert.equal(made.schedule.expr,'15 6 * * *');assert.equal(made.enabled,false,'paused as it was');assert.equal(made.deliver,'telegram');
 assert.equal(made.no_agent,true);assert.equal(made.skill,null);
 assert.ok(!hermes.calls.some(call=>call[1]==='create'&&call.includes(BRIEF_SCRIPT)));
 assert.ok(now.some(j=>j.id==='theirs'),'a brief of the owner\'s own stays');
 assert.deepEqual(now.find(j=>j.id===sameName.id),sameName,'the same name, skill and folder do not make a custom prompt managed');
 assert.deepEqual(readNotebookRoutines(store).jobs.filter(e=>e.key==='morning-brief').map(e=>e.id),[made.id]);
 assert.deepEqual(await scheduler.followBrief(),[],'once');
});

test('Settings, Notifications moves a recipe brief over before it changes it',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 const jobs=hermes.jobs();
 jobs.push({id:'old-brief',name:'Morning brief',schedule:{kind:'cron',expr:'15 6 * * *'},schedule_display:'15 6 * * *',prompt:'Follow the morning-brief recipe for this mission control.',script:null,skill:'morning-brief',no_agent:false,deliver:'local',workdir:store.root,enabled:true});
 hermes.write(jobs);
 await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});
 const briefs=hermes.jobs().filter(j=>j.name==='Morning brief');
 assert.equal(briefs.length,1);assert.equal(briefs[0].script,BRIEF_SCRIPT);assert.equal(briefs[0].schedule.expr,'30 7 * * *');
});

// The assistant may write the recipe's prompt in its own words or another language; such a brief is still
// the recipe's, so Settings moves it over and never makes a second brief beside it (review of #1608).
test('Settings moves a recipe brief whose prompt the assistant put in its own words, and makes no second brief',async t=>{
 for(const prompt of ['Follow the morning-brief recipe for this mission control','Run the morning-brief recipe.','Folge dem morning-brief-Rezept für diese Mission Control.']){
  const {store,hermes,scheduler}=await withGoal(t);
  hermes.write([...hermes.jobs(),{id:'old-brief',name:'Morning brief',schedule:{kind:'cron',expr:'15 6 * * *'},schedule_display:'15 6 * * *',prompt,script:null,skill:'morning-brief',no_agent:false,deliver:'local',workdir:store.root,enabled:true}]);
  await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});
  const briefs=hermes.jobs().filter(j=>j.name==='Morning brief');
  assert.deepEqual(briefs.map(j=>[j.id,j.script]),[['old-brief',BRIEF_SCRIPT]],prompt);
 }
});

test('a move of the recipe brief resumes safely after interruption and never enables a second sender',async t=>{
 const {store,hermes,scheduler,home}=await withGoal(t);
 const recipe=over=>({id:'old-brief',name:'Morning brief',schedule:{kind:'cron',expr:'15 6 * * *'},schedule_display:'15 6 * * *',prompt:'Follow the morning-brief recipe for this mission control.',script:null,skill:'morning-brief',no_agent:false,deliver:'local',workdir:store.root,enabled:true,...over});
 const replacement={id:'made-before',name:'Morning brief',schedule:{kind:'cron',expr:'30 7 * * *'},schedule_display:'30 7 * * *',prompt:null,script:BRIEF_SCRIPT,no_agent:true,deliver:'local',workdir:store.root,enabled:true,last_status:'ok'};
 const selected=()=>hermes.jobs().filter(job=>job.name==='Morning brief');
 const stop=(verb,id)=>new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:async(exe,args,options)=>{
  if(args[1]===verb&&args[2]===id)throw Error('Interrupted migration');
  const result=await hermes.run(exe,args,options);
  if(['edit','pause','resume','remove'].includes(args[1]))assert.ok(selected().filter(job=>job.enabled).length<=1);
  return result;
 }});
 hermes.write([...hermes.jobs(),recipe(),replacement]);
 await assert.rejects(stop('remove','old-brief').followBrief(),/Interrupted migration/);
 assert.deepEqual(selected().map(job=>job.enabled),[false,false],'both IDs are held during the handoff');
 await assert.rejects(stop('edit',replacement.id).followBrief(),/Interrupted migration/);
 assert.deepEqual(selected().map(job=>[job.id,job.enabled]),[[replacement.id,false]],'legacy is gone before editing the replacement');
 await assert.rejects(stop('resume',replacement.id).followBrief(),/Interrupted migration/);
 assert.deepEqual(selected().map(job=>[job.id,job.enabled]),[[replacement.id,false]],'legacy is gone before a resume is attempted');
 assert.deepEqual(await scheduler.followBrief(),[]);
 assert.deepEqual(selected().map(j=>[j.id,j.enabled,j.last_status,j.schedule.expr]),[[replacement.id,true,'ok','15 6 * * *']]);
 assert.equal(readNotebookRoutines(store).briefHandoff,undefined);
 // A paused recipe keeps its replacement paused, including after interrupted retirement.
 hermes.write([...hermes.jobs().filter(j=>j.name!=='Morning brief'),recipe({enabled:false}),replacement]);
 await assert.rejects(stop('remove','old-brief').followBrief(),/Interrupted migration/);
 assert.deepEqual(selected().map(job=>job.enabled),[false,false]);
 await scheduler.followBrief();
 assert.deepEqual(selected().map(job=>[job.id,job.enabled]),[[replacement.id,false]]);
});

test('Enable routine reuses a paused managed morning brief and leaves a custom sender alone',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 const managed={id:'managed',name:'Morning brief',script:BRIEF_SCRIPT,workdir:store.root,schedule:{kind:'cron',expr:'15 6 * * *'},deliver:'telegram',enabled:false,state:'paused',last_status:'ok'};
 const custom={...managed,id:'custom',name:'My own brief',script:'mine.py',enabled:true,state:'scheduled'};
 hermes.write([...hermes.jobs(),managed,custom]);
 const enabled=await scheduler.control({kind:'morning-brief',at:'07:30'},{enable:true});
 assert.equal(enabled.id,managed.id);
 assert.deepEqual(hermes.jobs().find(job=>job.id===custom.id),custom);
 assert.deepEqual(hermes.jobs().filter(job=>job.script===BRIEF_SCRIPT).map(job=>[job.id,job.enabled,job.deliver,job.schedule.expr,job.last_status]),[['managed',true,'telegram','30 7 * * *','ok']]);
 assert.ok(!hermes.calls.some(call=>call[1]==='create'&&call.includes(BRIEF_SCRIPT)));
});

test('Settings never resumes a custom same-name and same-skill morning brief',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 const custom={id:'custom',name:'Morning brief',skill:'morning-brief',workdir:store.root,prompt:'My own briefing instructions.',schedule:{kind:'cron',expr:'15 6 * * *'},deliver:'telegram',enabled:false,state:'paused'};
 hermes.write([...hermes.jobs(),custom]);
 assert.equal(scheduler.notificationJob('morning-brief'),null);
 await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});
 assert.deepEqual(hermes.jobs().find(job=>job.id===custom.id),custom);
 assert.equal(scheduler.notificationJob('morning-brief').script,BRIEF_SCRIPT);
 assert.equal(hermes.jobs().filter(job=>job.script===BRIEF_SCRIPT).length,1);
});

test('Settings and Routines keep one existing managed script active without losing older run history',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 const older={id:'older',name:'Morning brief',script:BRIEF_SCRIPT,workdir:store.root,schedule:{kind:'cron',expr:'15 6 * * *'},deliver:'telegram',enabled:false,state:'paused',last_status:'ok',last_run_at:'2026-12-19T06:15:00Z'};
 const installed={...older,id:'installed',schedule:{kind:'cron',expr:'30 7 * * *'},enabled:true,state:'scheduled',last_run_at:'2026-12-20T07:30:00Z'};
 const custom={...installed,id:'custom',name:'My own brief',script:'my-own.py'};
 hermes.write([...hermes.jobs(),older,installed,custom]);
 for(const job of [older,installed])rememberNotebookRoutine(store,{id:job.id,key:'morning-brief',name:job.name});
 await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});
 assert.equal(scheduler.notificationJob('morning-brief').id,installed.id);
 assert.equal(briefJob(hermes.jobs(),store.root,readNotebookRoutines(store)).id,installed.id);
 assert.deepEqual(hermes.jobs().find(job=>job.id===older.id),older,'the old paused ID is left as history');
 // A pre-upgrade race can also leave both already enabled. Pause and fence the extra claim.
 hermes.write(hermes.jobs().map(job=>job.id===older.id?{...job,enabled:true,state:'scheduled',fire_claim:{at:'2026-12-20T06:15:01Z'}}:job));
 await scheduler.followBrief();
 assert.ok(hermes.calls.some(call=>call[1]==='cancel'&&call[2]===older.id));
 assert.deepEqual(hermes.jobs().find(job=>job.id===older.id),older);
 await assert.rejects(scheduler.control({id:older.id,paused:false}),/Use the morning brief in Settings/);
 assert.throws(()=>scheduler.startRun(older.id),/Use the morning brief in Settings/);
 await scheduler.setNotifications({daily:{enabled:false,time:'07:30'}});
 assert.equal(scheduler.notificationJob('morning-brief').id,installed.id,'Settings keeps the same brief even when both are paused');
 await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});
 assert.deepEqual(hermes.jobs().filter(job=>job.script===BRIEF_SCRIPT&&job.enabled).map(job=>job.id),[installed.id]);
 assert.deepEqual(hermes.jobs().find(job=>job.id===custom.id),custom);
});

test('parallel Enable routine and Notifications requests share one morning brief creation',async t=>{
 const {hermes,scheduler}=await withGoal(t);
 let confirmCreate,releaseCreate,confirmBoth;
 const created=new Promise(resolve=>{confirmCreate=resolve;});
 const unblocked=new Promise(resolve=>{releaseCreate=resolve;});
 const both=new Promise(resolve=>{confirmBoth=resolve;});
 const make=scheduler.makeBrief.bind(scheduler);let requests=0,creates=0;
 scheduler.makeBrief=(...args)=>{if(++requests===2)confirmBoth();return make(...args);};
 scheduler.run=async(exe,args,options)=>{
  if(args[1]==='create'&&args.includes(BRIEF_SCRIPT)){creates++;confirmCreate();await unblocked;}
  return hermes.run(exe,args,options);
 };
 const enable=scheduler.control({kind:'morning-brief',at:'07:30'},{enable:true});
 await created;
 const notify=scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});
 await both;
 releaseCreate();
 await Promise.all([enable,notify]);
 assert.equal(creates,1);
 assert.equal(hermes.jobs().filter(job=>job.script===BRIEF_SCRIPT).length,1);
});

test('the first tick after an interrupted in-place morning brief edit restores its companion routines',async t=>{
 const {store,home,hermes,scheduler}=await withGoal(t);
 const job={id:'legacy',name:'Morning brief',skill:'morning-brief',workdir:store.root,prompt:'Follow the morning-brief recipe for this mission control.',schedule:{kind:'cron',expr:'15 6 * * *'},deliver:'telegram',enabled:true};
 hermes.write([...hermes.jobs(),job]);
 scheduler.run=async(exe,args,options)=>{
  const result=await hermes.run(exe,args,options);
  if(args[1]==='edit'&&args[2]===job.id&&args.includes('--no-agent'))throw Error('Interrupted after commit');
  return result;
 };
 await assert.rejects(scheduler.followBrief(),/Interrupted after commit/);
 assert.ok(readNotebookRoutines(store).jobs.some(entry=>entry.id===job.id&&entry.key==='morning-brief'));
 const restarted=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:hermes.run});
 await restarted.tick();
 assert.deepEqual(hermes.jobs().filter(row=>row.script===BRIEF_SCRIPT).map(row=>row.id),[job.id]);
 for(const script of [BRIEF_COLLECT_SCRIPT,BRIEF_DELIVERY_SCRIPT])assert.equal(hermes.jobs().filter(row=>row.script===script).length,1);
});

test('a script brief already there takes the recipe brief\'s time, delivery and on or off before the recipe brief goes',async t=>{
 const {store,hermes,scheduler}=await withGoal(t);
 hermes.write([...hermes.jobs(),
  {id:'old-brief',name:'Morning brief',schedule:{kind:'cron',expr:'15 6 * * *'},schedule_display:'15 6 * * *',prompt:'Follow the morning-brief recipe for this mission control.',script:null,skill:'morning-brief',no_agent:false,deliver:'telegram',workdir:store.root,enabled:true},
  {id:'script-brief',name:'Morning brief',schedule:{kind:'cron',expr:'0 9 * * *'},schedule_display:'0 9 * * *',prompt:null,script:BRIEF_SCRIPT,no_agent:true,deliver:'local',workdir:store.root,enabled:false}]);
 await scheduler.followBrief();
 const left=hermes.jobs().filter(j=>j.name==='Morning brief');
 assert.deepEqual(left.map(j=>[j.id,j.schedule.expr,j.deliver,j.enabled]),[['script-brief','15 6 * * *','telegram',true]],'the briefing stays switched on, at its time, where it went');
});

test('two routines running at once say a queued notice once',{skip:!['python','python3'].some(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}})&&'needs Python'},async t=>{
 const {root,home,store,scheduler}=await withGoal(t);
 const journal=fileURLToPath(new URL('../../third-party/addons/godspeed-journal/bin/godspeed-journal.mjs',import.meta.url));
 execFileSync(process.execPath,[journal,'config','set','nudge.enabled','on','--godspeed',root],{env:isolatedEnv(home,{GODSPEED_JOURNAL_GIT_SYNC:'off'}),windowsHide:true});
 await scheduler.followJournal();
 const {queueNotice}=await import('../core/notices.mjs');queueNotice(store,{id:'backup-1',text:'Last night\'s backup failed.'});
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const script=path.join(home,'scripts','godspeed-journal-checkins.py');
 const start=()=>new Promise(resolve=>{const child=spawn(python,[script],{cwd:path.join(home,'scripts'),env:isolatedEnv(home),windowsHide:true});let out='';child.stdout.on('data',d=>out+=d);child.on('close',code=>resolve({code,out:out.trim()}));});
 const ticks=await Promise.all([start(),start()]);
 assert.deepEqual(ticks.map(r=>r.code),[0,0]);assert.deepEqual(ticks.map(r=>r.out).sort(),['','Last night\'s backup failed.'],'said by one of them');
 assert.equal(store.list('conversation_messages').filter(m=>m.source_app==='background').length,1,'and recorded once');
 assert.deepEqual(fs.readdirSync(home).filter(f=>f.endsWith('.claim')),[],'no claim left behind');
});

test('two routines running at once say two queued notices once each, and a third tick has nothing left',{skip:!['python','python3'].some(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}})&&'needs Python'},async t=>{
 const {root,home,store,scheduler}=await withGoal(t);
 const journal=fileURLToPath(new URL('../../third-party/addons/godspeed-journal/bin/godspeed-journal.mjs',import.meta.url));
 execFileSync(process.execPath,[journal,'config','set','nudge.enabled','on','--godspeed',root],{env:isolatedEnv(home,{GODSPEED_JOURNAL_GIT_SYNC:'off'}),windowsHide:true});
 await scheduler.followJournal();
 const {queueNotice}=await import('../core/notices.mjs');queueNotice(store,{id:'backup-1',text:'Last night\'s backup failed.'});queueNotice(store,{id:'disk-1',text:'The disk is nearly full.'});
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const script=path.join(home,'scripts','godspeed-journal-checkins.py');
 const start=()=>new Promise(resolve=>{const child=spawn(python,[script],{cwd:path.join(home,'scripts'),env:isolatedEnv(home),windowsHide:true});let out='';child.stdout.on('data',d=>out+=d);child.on('close',code=>resolve({code,out:out.trim()}));});
 const ticks=await Promise.all([start(),start()]);
 assert.deepEqual(ticks.map(r=>r.code),[0,0]);assert.deepEqual(ticks.map(r=>r.out).sort(),['Last night\'s backup failed.','The disk is nearly full.'],'one each');
 assert.equal((await start()).out,'','both are remembered');
 assert.equal(store.list('conversation_messages').filter(m=>m.source_app==='background').length,2,'and recorded once each');
 assert.deepEqual(fs.readdirSync(home).filter(f=>f.endsWith('.claim')),[],'no claim left behind');
});

test('the daily connection check the notebook paused is resumed in any of its three paused forms once a routine is active',async t=>{
 noMail(t);
 const {store,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();
 for(const paused of [{enabled:false},{enabled:true,state:'paused'},{enabled:true,paused_at:'2026-11-01T00:00:00Z'}]){
  quiet(hermes);scheduler.lastTick=0;await scheduler.tick();assert.equal(job(CONNECTION_JOB).enabled,false);
  assert.equal(readNotebookRoutines(store).jobs.find(j=>j.key==='connection-check').paused_by_notebook,true);
  hermes.write(hermes.jobs().map(j=>j.name===CONNECTION_JOB?{...j,enabled:true,state:'scheduled',paused_at:null,...paused}:{...j,enabled:true,state:'scheduled',paused_at:null}));
  scheduler.lastTick=0;await scheduler.tick();
  const check=job(CONNECTION_JOB);assert.equal(check.enabled,true);assert.ok(!check.paused_at&&check.state!=='paused');
  assert.equal(readNotebookRoutines(store).jobs.find(j=>j.key==='connection-check').paused_by_notebook,false);
 }
});

test('a morning brief on its own wakes the daily connection check',async t=>{
 noMail(t);
 const {root,hermes,scheduler,job}=await withGoal(t);
 scheduler.lastTick=0;await scheduler.tick();
 quiet(hermes);await scheduler.followConnectionCheck();
 assert.equal(job(CONNECTION_JOB).enabled,false);
 hermes.write([...hermes.jobs(),{id:'brief-only',name:'Morning brief',script:BRIEF_SCRIPT,workdir:root,
  schedule:{kind:'cron',expr:'30 6 * * *'},enabled:true}]);
 await scheduler.followConnectionCheck();
 assert.equal(job(CONNECTION_JOB).enabled,true);
});

// AN ADOPTED MISSION CONTROL (4 November 2026, #225): the one Godspeed did not make from the starter gets
// the notice sender, and each of its routines is a switch that is off until switched on in Settings.
const havePython=['python','python3'].some(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
async function adoptedFixture(t,{device='pc'}={}){
 const root=temporary(t),home=path.join(root,'.hermes-home');
 fs.mkdirSync(path.join(root,'rules'),{recursive:true});fs.writeFileSync(path.join(root,'AGENTS.md'),'# My own mission control\n');fs.writeFileSync(path.join(root,'rules','my-own-rule.md'),'Mine.\n');
 installStarter(root);fs.mkdirSync(home,{recursive:true});fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  default: x\n');
 const store=new Store(root,{device}),hermes=fakeHermes(home),scheduler=new NativeScheduler(store,{home,executable:'hermes',device,run:hermes.run});
 await store.saveAsync('settings',{id:'installation',owner:device,timezone:'Europe/Berlin',delivery:'notebook'});
 const tick=async()=>{scheduler.lastTick=0;await scheduler.tick();};
 const job=name=>hermes.jobs().find(j=>j.name===name);
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const runScript=name=>execFileSync(python,[path.join(home,'scripts',name)],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home),windowsHide:true}).trim();
 return {root,home,store,hermes,scheduler,tick,job,runScript,python};
}

test('an adopted mission control gets the notice sender, keeps the notices queued before it, and says only later ones',{skip:!havePython&&'needs Python'},async t=>{
 const {root,home,store,hermes,tick,job,runScript,python}=await adoptedFixture(t),{queueNotice,readNotices}=await import('../core/notices.mjs');
 const credit=AI_REQUEST_PREFIXES['connection-ai-credit']+'first';
 const missing=AI_REQUEST_PREFIXES['connection-ai-missing']+'first';
 queueNotice(store,{id:'before-1',text:'An old notice.'});
 store.save('notifications',{id:'connection-ai-credit',status:'pending',body:'Add credit.'});
 queueNotice(store,{id:credit,text:'Add credit.'});
 await tick();
 assert.equal(readNotices(store).find(n=>n.id===credit).not_sent,undefined);
 assert.deepEqual(hermes.calls.filter(c=>c[1]==='create').map(c=>c[c.indexOf('--name')+1]),['Nightly cleanup','Godspeed notices'],'the cleanup and sender');
 const sender=job('Godspeed notices');assert.equal(sender.schedule.expr,'*/15 * * * *');assert.equal(sender.no_agent,true);assert.equal(sender.script,'godspeed-notices.py');assert.equal(sender.workdir,root);assert.equal(sender.enabled,true);
 assert.ok(!store.get('settings','starting-routines'));assert.equal(fs.existsSync(path.join(root,'coach','weekly-check-in')),false);
 const old=readNotices(store).find(n=>n.id==='before-1');assert.match(old.not_sent.reason,/before Godspeed began sending/);
 await tick();assert.equal(hermes.calls.filter(c=>c[1]==='create').length,2,'made once');
 queueNotice(store,{id:'between-1',text:'Queued after the job was made, before it first ran.'});
 store.save('notifications',{id:'connection-ai-missing',status:'pending',body:'Connect AI.'});
 queueNotice(store,{id:missing,text:'Connect AI.'});
 assert.equal(runScript('godspeed-notices.py'),'','the first run says nothing that was queued before it');
 assert.match(readNotices(store).find(n=>n.id==='between-1').not_sent.reason,/before Godspeed began sending/);
 for(const id of [credit,missing])assert.equal(readNotices(store).find(n=>n.id===id).not_sent,undefined);
 const daily=execFileSync(python,['-c',`import types
import godspeed_routines as g
c = g.config()
assert c["adopted"]
c["reports"] = None
g.run = lambda *args, **kw: types.SimpleNamespace(returncode=0, stdout="", stderr="")
print(g.connection_check(c)[0])`],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home)});
 assert.equal(daily.trim(),'Add credit.\n\nConnect AI.');
 queueNotice(store,{id:'after-1',text:'A new notice.'});
 assert.equal(runScript('godspeed-notices.py'),'A new notice.');
 assert.equal(runScript('godspeed-notices.py'),'','the old ones are never said');
 assert.equal(readNotices(store).length,5,'and are kept');
 // A producer that read the queue before the first start and wrote it back after brings the old notice back unmarked.
 const file=path.join(store.state,'notices.json'),queued=JSON.parse(fs.readFileSync(file,'utf8'));
 queued.notices=queued.notices.map(({not_sent,...n})=>n.id==='before-1'?{...n,at:new Date(Date.now()+60000).toISOString()}:n).filter(n=>n.id==='before-1'||n.id==='after-1');
 fs.writeFileSync(file,JSON.stringify(queued));queueNotice(store,{id:'later-1',text:'A later notice.'});
 assert.equal(runScript('godspeed-notices.py'),'A later notice.','the old one is not sent though nothing marks it and its stamp is no older than the start');
});

test('a notice sender its owner removed from Hermes is not made again',{skip:!havePython&&'needs Python'},async t=>{
 const {hermes,tick,job}=await adoptedFixture(t),made=()=>hermes.calls.filter(c=>c[1]==='create').length;
 await tick();assert.equal(made(),2);
 hermes.write(hermes.jobs().filter(j=>j.name!=='Godspeed notices'));
 await tick();await tick();
 assert.equal(job('Godspeed notices'),undefined,'it stays removed');assert.equal(made(),2,'and no create is attempted');
});

test('a notice queued before the first start stays held after more than 200 later deliveries, and a restored unmarked copy is not sent',{skip:!havePython&&'needs Python'},async t=>{
 const {store,home,tick,runScript}=await adoptedFixture(t),{queueNotice,readNotices}=await import('../core/notices.mjs');
 queueNotice(store,{id:'before-1',text:'An old notice.'});await tick();
 const file=path.join(store.state,'notices.json'),old=JSON.parse(fs.readFileSync(file,'utf8')).notices.map(({not_sent,...n})=>n);
 assert.equal(runScript('godspeed-notices.py'),'');
 fs.writeFileSync(path.join(home,'godspeed-notices-said.json'),JSON.stringify({ids:Array.from({length:250},(_,i)=>'later-'+i)}));
 const queued=JSON.parse(fs.readFileSync(file,'utf8'));queued.notices=old;fs.writeFileSync(file,JSON.stringify(queued));
 assert.equal(runScript('godspeed-notices.py'),'','the held id is in its own set, which the bounded history never trims');
 assert.equal(readNotices(store).length,1);
});

test('a reader that runs while the first-start hold is in progress says no old notice',{skip:!havePython&&'needs Python'},async t=>{
 const {store,home,tick,runScript}=await adoptedFixture(t),{queueNotice}=await import('../core/notices.mjs'),{setRoutineSwitch}=await import('../core/routine-switches.mjs');
 queueNotice(store,{id:'before-1',text:'An old notice.'});await tick();
 await setRoutineSwitch(store,{key:'coach-tick',on:true});await tick();
 // Many readers start together on the first start: the hold is under one lock, so each one sees it finished.
 const run=name=>new Promise(resolve=>{const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});execFile(python,[path.join(home,'scripts',name)],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home),windowsHide:true},(e,out)=>resolve(out.trim()));});
 const outs=await Promise.all(['godspeed-notices.py','godspeed-coach-reminders.py','godspeed-notices.py','godspeed-coach-reminders.py'].map(run));
 assert.deepEqual(outs,['','','','']);
 assert.equal(runScript('godspeed-notices.py'),'');
});

test('Settings lists the routines of an adopted mission control, all off, and a starter-born one has no switches',async t=>{
 const {store,hermes,home}=await adoptedFixture(t),{routineSwitches,setRoutineSwitch,ADOPTED_NOTE,PROVIDER_NOTE}=await import('../core/routine-switches.mjs');
 const listed=routineSwitches(store,{jobs:hermes.jobs()});
 assert.equal(listed.note,ADOPTED_NOTE);assert.equal(listed.routines.length,11);
 assert.ok(listed.routines.every(r=>r.on===false&&r.state==='off'&&r.what));
 assert.equal(listed.routines.find(r=>r.key==='memory-daily').name,'Remember what you said');
 assert.equal(listed.routines.find(r=>r.key==='workouts'),undefined,'a no-key install has no unusable Workouts switch');
 const prior=process.env.GODSPEED_WORKOUTS_STATE;process.env.GODSPEED_WORKOUTS_STATE=path.join(store.state,'workouts');t.after(()=>{if(prior===undefined)delete process.env.GODSPEED_WORKOUTS_STATE;else process.env.GODSPEED_WORKOUTS_STATE=prior;});
 saveKey(statePaths(stateDir()),'11111111-2222-4333-8444-555555555555');
 assert.equal(routineSwitches(store,{jobs:[]}).routines.find(r=>r.key==='workouts').name,'Workouts from Hevy','a connected add-on exposes its adopted switch');
 await setRoutineSwitch(store,{key:'workouts',on:true});assert.equal(routineSwitches(store,{jobs:[]}).routines.find(r=>r.key==='workouts').state,'waiting');
 await setRoutineSwitch(store,{key:'connection-check',on:true});
 assert.equal(routineSwitches(store,{jobs:[]}).routines.find(r=>r.key==='connection-check').state,'waiting');
 await assert.rejects(setRoutineSwitch(store,{key:'nope',on:true}),/Choose one of the routines/);
 await assert.rejects(setRoutineSwitch(store,{key:'research',on:'yes'}),/switch it on or off/);
 assert.equal(routineSwitches(store,{jobs:[],home}).providerNote,null,'no provider set: the wrapper is active, no note');
 fs.appendFileSync(path.join(home,'config.yaml'),'cron:\n  provider: owners_own\n');
 assert.equal(routineSwitches(store,{jobs:[],home}).providerNote,PROVIDER_NOTE,'the owner\'s provider stays and the note says what is not delivered');
 const born=await withGoal(t);
 assert.equal(routineSwitches(born.store,{jobs:born.hermes.jobs()}),null);
 await assert.rejects(setRoutineSwitch(born.store,{key:'research',on:true}),/did not make from its starter/);
});

test('a routine switched on in an adopted mission control is made as on a starter-born one, paused when switched off, and no update switches it off',async t=>{
 noMail(t);
 const {root,home,store,hermes,scheduler,tick,job}=await adoptedFixture(t),{setRoutineSwitch,switchedOn}=await import('../core/routine-switches.mjs');
 await tick();assert.equal(hermes.jobs().length,2,'before any switch the cleanup and sender run');
 // The daily connection check, with a messenger connected.
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\n');
 await tick();assert.equal(job(CONNECTION_JOB),undefined,'off: not made');
 await setRoutineSwitch(store,{key:'connection-check',on:true});await tick();
 const check=job(CONNECTION_JOB);assert.equal(check.schedule.expr,'0 5 * * *');assert.equal(check.script,'godspeed-connection-check.py');assert.equal(check.enabled,true);assert.equal(check.workdir,root);
 // An update puts the starter files again; the switch and the job stay.
 installStarter(root);
 const later=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:hermes.run});later.lastTick=0;await later.tick();
 assert.equal(switchedOn(store,'connection-check'),true);assert.equal(job(CONNECTION_JOB).enabled,true);
 await setRoutineSwitch(store,{key:'connection-check',on:false});await tick();assert.equal(job(CONNECTION_JOB).enabled,false,'off pauses it');
 await setRoutineSwitch(store,{key:'connection-check',on:true});await tick();assert.equal(job(CONNECTION_JOB).enabled,true,'on again resumes it');
 // A starting routine: the coach's reminders, made with the weekly check-in's clock.
 await setRoutineSwitch(store,{key:'coach-tick',on:true});await tick();
 const reminders=job('Coach reminders and habit check');assert.ok(reminders,'made');assert.equal(reminders.script,'godspeed-coach-reminders.py');assert.equal(reminders.deliver,'telegram');assert.equal(reminders.enabled,true);
 assert.ok(fs.existsSync(path.join(root,'coach','weekly-check-in')));
 await setRoutineSwitch(store,{key:'coach-tick',on:false});await tick();assert.equal(job('Coach reminders and habit check').enabled,false);
 await setRoutineSwitch(store,{key:'coach-tick',on:true});await tick();assert.equal(job('Coach reminders and habit check').enabled,true);
 // A routine the person removed in Hermes stays removed while its switch stays on.
 hermes.write(hermes.jobs().filter(j=>j.name!=='Coach reminders and habit check'));await tick();assert.equal(job('Coach reminders and habit check'),undefined);
 assert.equal(hermes.jobs().filter(j=>j.name==='Godspeed notices').length,1);
 void scheduler;
});

test('a switched-on coach routine never says a notice queued before the sender started',{skip:!havePython&&'needs Python'},async t=>{
 const {store,tick,runScript,home}=await adoptedFixture(t),{setRoutineSwitch}=await import('../core/routine-switches.mjs'),{queueNotice}=await import('../core/notices.mjs');
 queueNotice(store,{id:'before-1',text:'An old notice.'});
 await setRoutineSwitch(store,{key:'coach-tick',on:true});
 await tick();
 assert.ok(fs.existsSync(path.join(home,'scripts','godspeed-coach-reminders.py')));
 assert.equal(runScript('godspeed-coach-reminders.py'),'','the first reader holds what was queued before it, and says none of it');
 queueNotice(store,{id:'after-1',text:'A new notice.'});
 const said=[runScript('godspeed-coach-reminders.py'),runScript('godspeed-notices.py')].filter(Boolean);
 assert.deepEqual(said,['A new notice.'],'the new one once, the old one never');
});

test('a switch that the assistant cannot set up yet is saved and the answer says so',async t=>{
 const root=temporary(t);fs.mkdirSync(path.join(root,'rules'),{recursive:true});fs.writeFileSync(path.join(root,'AGENTS.md'),'# My own mission control\n');installStarter(root);
 const was=process.env.GODSPEED_ORIGINAL_RUNTIME;process.env.GODSPEED_ORIGINAL_RUNTIME='on';
 const {createService}=await import('../server/main.mjs');
 const assistant=path.join(root,'assistant.json');fs.writeFileSync(assistant,JSON.stringify({verified:true,executable:'hermes',home:path.join(root,'.hermes-home')}));
 const was2=process.env.GODSPEED_ASSISTANT_CONFIG;process.env.GODSPEED_ASSISTANT_CONFIG=assistant;
 t.after(()=>{if(was2===undefined)delete process.env.GODSPEED_ASSISTANT_CONFIG;else process.env.GODSPEED_ASSISTANT_CONFIG=was2;});
 const service=await createService({root,device:'pc',port:0});
 t.after(async()=>{await service.close();if(was===undefined)delete process.env.GODSPEED_ORIGINAL_RUNTIME;else process.env.GODSPEED_ORIGINAL_RUNTIME=was;});
 service.store.save('settings',{id:'installation',owner:'pc',timezone:'Europe/Berlin',delivery:'notebook'});
 service.scheduler.followNoticeSender=async()=>{throw Error('Hermes refused the job');};
 const response=await fetch('http://127.0.0.1:'+service.address.port+'/api/routines/switch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:'connection-check',on:true})});
 assert.notEqual(response.status,200);
 const {error}=await response.json();assert.match(error,/Your switch is saved/);assert.match(error,/Hermes refused the job/);assert.match(error,/longer waits after repeated failures/);assert.doesNotMatch(error,/every minute/);
 const {switchedOn}=await import('../core/routine-switches.mjs');assert.equal(switchedOn(service.store,'connection-check'),true);
});

test('switching Mail counts on in an adopted mission control follows it at once',async t=>{
 const root=temporary(t);fs.mkdirSync(path.join(root,'rules'),{recursive:true});fs.writeFileSync(path.join(root,'AGENTS.md'),'# My own mission control\n');installStarter(root);
 const was=process.env.GODSPEED_ORIGINAL_RUNTIME;process.env.GODSPEED_ORIGINAL_RUNTIME='on';
 const {createService}=await import('../server/main.mjs');
 const assistant=path.join(root,'assistant.json');fs.writeFileSync(assistant,JSON.stringify({verified:true,executable:'hermes',home:path.join(root,'.hermes-home')}));
 const was2=process.env.GODSPEED_ASSISTANT_CONFIG;process.env.GODSPEED_ASSISTANT_CONFIG=assistant;
 t.after(()=>{if(was2===undefined)delete process.env.GODSPEED_ASSISTANT_CONFIG;else process.env.GODSPEED_ASSISTANT_CONFIG=was2;});
 const service=await createService({root,device:'pc',port:0});
 t.after(async()=>{await service.close();if(was===undefined)delete process.env.GODSPEED_ORIGINAL_RUNTIME;else process.env.GODSPEED_ORIGINAL_RUNTIME=was;});
 service.store.save('settings',{id:'installation',owner:'pc',timezone:'Europe/Berlin',delivery:'notebook'});
 const hermes=fakeHermes(path.join(root,'.hermes-home'));service.scheduler.run=hermes.run;
 service.store.save('collections',{name:'Orders',field_schema:[],tracker:{names:['Orders'],cadence:'any',talks:[],specialist:null,mail:{senders:['shop.example.invalid'],subjects:['order'],mailbox:'gmail'}}});
 const response=await fetch('http://127.0.0.1:'+service.address.port+'/api/routines/switch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:'mail-count',on:true})});
 assert.equal(response.status,200);
 const made=hermes.jobs().find(j=>j.name==='Mail counts');
 assert.ok(made,'the job exists as soon as the answer does');assert.notEqual(made.enabled,false);assert.equal(made.deliver,'local');
});

test('the first enabled connection check says the failure notice it queued itself, and a routine that fails to be made does not stop the next one',{skip:!havePython&&'needs Python'},async t=>{
 noMail(t);
 const {root,home,store,hermes,tick,job,runScript}=await adoptedFixture(t),{setRoutineSwitch}=await import('../core/routine-switches.mjs'),{queueNotice}=await import('../core/notices.mjs');
 await tick();
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\n');
 await setRoutineSwitch(store,{key:'connection-check',on:true});await tick();
 queueNotice(store,{id:'old-1',text:'An old notice.'});
 const stand=path.join(root,'stand-in-check.mjs');
 fs.writeFileSync(stand,"import {Store} from '"+new URL('../core/records/store.mjs',import.meta.url).href+"';import {queueNotice} from '"+new URL('../core/notices.mjs',import.meta.url).href+"';queueNotice(new Store(process.env.GODSPEED_WORKSPACE,{device:'pc'}),{id:'"+CONNECTION_NOTICE_PREFIX+"telegram-2026-11-05',text:'Telegram refused your bot key.'});");
 const file=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file,'utf8')),connection_check:stand}));
 assert.equal(runScript('godspeed-connection-check.py'),'Telegram refused your bot key.','the first run says its own notice and not the old one');
 // Two routines switched on, the earlier one refused by Hermes: the later one is still made.
 const refusing=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:(...a)=>{const args=a.find(Array.isArray)||[];if(args.includes('create')&&args.includes('godspeed-daily-round-choose.py'))return Promise.reject(Error('refused'));return hermes.run(...a);}});
 await setRoutineSwitch(store,{key:'decide',on:true});await setRoutineSwitch(store,{key:'due',on:true});
 const quiet=console.error;console.error=()=>{};
 try{await assert.rejects(refusing.followSwitches(),/refused/);}finally{console.error=quiet;}
 assert.ok(job('Deadline reminders'),'the later routine was made');
});

// Two languages share these: the wrapper files the notebook writes name a routine that the Python
// runner must dispatch, and both write the same reason into the queue the sender reads.
test('every routine wrapper names a routine the Python runner dispatches',async t=>{
 const {routineFiles}=await import('../core/starting-routines.mjs');
 const runner=fs.readFileSync(fileURLToPath(new URL('../core/routine-scripts/godspeed_routines.py',import.meta.url)),'utf8');
 const table=runner.match(/^ROUTINES = \{([\s\S]*?)\}$/m)[1],dispatched=[...table.matchAll(/"([a-z-]+)":/g)].map(m=>m[1]).sort();
 const root=temporary(t),files=routineFiles({root,home:path.join(root,'.hermes-home'),state:path.join(root,'.godspeed')});
 const emitted=Object.entries(files).filter(([name])=>name!=='godspeed_routines.py'&&name.endsWith('.py')).map(([,text])=>text.match(/^main\("([a-z-]+)"\)$/m)[1]).sort();
 assert.deepEqual([...new Set(emitted)],dispatched);
});

test('both startup holds write the same not_sent object: exactly a reason and an ISO time',{skip:!havePython&&'needs Python'},async t=>{
 const {store,tick,runScript}=await adoptedFixture(t),{queueNotice,readNotices,holdQueuedNotices}=await import('../core/notices.mjs');
 const shape=n=>{assert.deepEqual(Object.keys(n.not_sent).sort(),['at','reason']);assert.equal(typeof n.not_sent.reason,'string');assert.match(n.not_sent.at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);};
 await tick();
 queueNotice(store,{id:'node-1',text:'One.'});holdQueuedNotices(store);
 const fromNode=readNotices(store)[0];shape(fromNode);
 queueNotice(store,{id:'python-1',text:'Two.'});runScript('godspeed-notices.py');
 const py=readNotices(store).find(n=>n.id==='python-1');shape(py);
 assert.equal(py.not_sent.reason,fromNode.not_sent.reason);
});

// WHICH ROUTINE'S STOP HINT A NOTICE CARRIES (18 November 2026, #712). Hermes frames whatever a routine
// prints with the routine's name and a stop hint for it, unless cron.wrap_response is false: a stand-in
// for cron/scheduler_delivery.py _deliver_result in Hermes v0.23.1, whose default is true.
const hermesDelivers=(configText,job,out)=>{
 if(!out)return null;
 const wrap=readConfigValue(configText,['cron','wrap_response']),name=job.name||job.id;
 if(wrap!==null&&['false','0','no','off'].includes(String(wrap).trim().toLowerCase()))return out;
 return `Cronjob Response: ${name}\n(job_id: ${job.id})\n-------------\n\n${out}\n\nTo stop or manage this job, send me a new message (e.g. "stop reminder ${name}").`;
};
const COACH_JOB='Coach reminders and habit check',NOTICE_JOB='Godspeed notices';
const journalBin=fileURLToPath(new URL('../../third-party/addons/godspeed-journal/bin/godspeed-journal.mjs',import.meta.url));
const journalEnv=home=>isolatedEnv(home,{GODSPEED_JOURNAL_GIT_SYNC:'off'});
// An adopted mission control with the journal's check-ins and the coach's reminders switched on, after
// the notice sender's first start: the owner's config.yaml is left as it is, so Hermes wraps.
async function adoptedWithCheckIns(t){
 const fixture=await adoptedFixture(t),{setRoutineSwitch}=await import('../core/routine-switches.mjs');
 execFileSync(process.execPath,[journalBin,'config','set','nudge.enabled','on','--godspeed',fixture.root],{env:journalEnv(fixture.home),windowsHide:true});
 await fixture.tick();await setRoutineSwitch(fixture.store,{key:'journal-tick',on:true});await setRoutineSwitch(fixture.store,{key:'coach-tick',on:true});await fixture.tick();
 assert.ok(fixture.job(JOURNAL_JOB)&&fixture.job(COACH_JOB)&&fixture.job(NOTICE_JOB),'all three routines are made');
 assert.equal(fixture.runScript('godspeed-notices.py'),'','the sender\'s first start');
 return {...fixture,config:fs.readFileSync(path.join(fixture.home,'config.yaml'),'utf8')};
}

test('a queued notice is said by the notice sender on an adopted mission control, and with no stop hint on a starter-born one',{skip:!havePython&&'needs Python'},async t=>{
 const {store,job,runScript,config}=await adoptedWithCheckIns(t),{queueNotice}=await import('../core/notices.mjs');
 const words='The release driver used its AI allowance.';
 queueNotice(store,{id:'release-1',text:words});
 assert.equal(runScript('godspeed-journal-checkins.py'),'','the journal leaves it');
 assert.equal(runScript('godspeed-coach-reminders.py'),'','and so does the coach');
 const out=runScript('godspeed-notices.py');assert.equal(out,words);
 const delivered=hermesDelivers(config,job(NOTICE_JOB),out);
 assert.ok(delivered.endsWith(`stop reminder ${NOTICE_JOB}").`),delivered);
 assert.ok(!delivered.includes(JOURNAL_JOB)&&!delivered.includes(COACH_JOB),delivered);
 // A starter-born install: wire-assistant.mjs switches Hermes' wrapper off, so the journal says it bare.
 const born=await withGoal(t);
 execFileSync(process.execPath,[journalBin,'config','set','nudge.enabled','on','--godspeed',born.root],{env:journalEnv(born.home),windowsHide:true});
 await born.scheduler.followJournal();
 queueNotice(born.store,{id:'release-1',text:words});
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const said=execFileSync(python,[path.join(born.home,'scripts','godspeed-journal-checkins.py')],{cwd:path.join(born.home,'scripts'),encoding:'utf8',env:isolatedEnv(born.home),windowsHide:true}).trim();
 const bornConfig=godspeedHermesSettings(fs.readFileSync(path.join(born.home,'config.yaml'),'utf8'));
 assert.equal(hermesDelivers(bornConfig,born.job(JOURNAL_JOB),said),words,'its own words, no stop hint');
});

test('a journal check-in on an adopted mission control keeps its own stop hint and leaves the queued notice to the sender',{skip:!havePython&&'needs Python'},async t=>{
 const {root,home,store,job,runScript,config}=await adoptedWithCheckIns(t),{queueNotice}=await import('../core/notices.mjs');
 queueNotice(store,{id:'backup-1',text:'Last night\'s backup failed.'});
 execFileSync(process.execPath,[journalBin,'start','Edit video','--godspeed',root],{env:{...journalEnv(home),GODSPEED_NOW:'2026-09-22T08:40:00Z'},windowsHide:true});
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const checkin=execFileSync(python,[path.join(home,'scripts','godspeed-journal-checkins.py')],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home,{GODSPEED_JOURNAL_GIT_SYNC:'off',GODSPEED_NOW:'2026-09-22T11:45:00Z'}),windowsHide:true}).trim();
 assert.match(checkin,/^From your journal: today at 10:40 you started "Edit video"/);
 const delivered=hermesDelivers(config,job(JOURNAL_JOB),checkin);
 assert.ok(delivered.endsWith(`stop reminder ${JOURNAL_JOB}").`),delivered);
 assert.ok(!delivered.includes('backup failed'),'the notice is not in it');
 assert.equal(runScript('godspeed-notices.py'),'Last night\'s backup failed.','the sender still says it');
});

test('on an adopted mission control each queued notice is said exactly once, by the notice sender, while all three routines run at once',{skip:!havePython&&'needs Python'},async t=>{
 const {home,store,runScript}=await adoptedWithCheckIns(t),{queueNotice}=await import('../core/notices.mjs');
 // More notices than sender runs at once, so a journal or coach run would find one left to say.
 const words=['Last night\'s backup failed.','The disk is nearly full.','Telegram refused your bot key.','The phone has been quiet for a day.'];
 words.forEach((text,i)=>queueNotice(store,{id:'notice-'+i,text}));
 const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
 const scripts=['godspeed-journal-checkins.py','godspeed-coach-reminders.py','godspeed-notices.py'];
 const start=name=>new Promise(resolve=>{const child=spawn(python,[path.join(home,'scripts',name)],{cwd:path.join(home,'scripts'),env:isolatedEnv(home),windowsHide:true});let out='';child.stdout.on('data',d=>out+=d);child.on('close',code=>resolve({name,code,out:out.trim()}));});
 const runs=await Promise.all([...scripts,...scripts].map(start));
 assert.deepEqual(runs.map(r=>r.code),runs.map(()=>0));
 for(let i=0;i<words.length+1;i++)for(const name of scripts)runs.push({name,out:runScript(name)});
 const said=runs.filter(r=>r.out);
 assert.deepEqual(said.map(r=>r.out).sort(),[...words].sort(),'each once');
 assert.deepEqual([...new Set(said.map(r=>r.name))],['godspeed-notices.py'],'only by the sender');
 assert.equal(store.list('conversation_messages').filter(m=>m.source_app==='background').length,words.length,'and recorded once each');
 assert.deepEqual(fs.readdirSync(home).filter(f=>f.endsWith('.claim')),[],'no claim left behind');
});

// ROUTINES RUN ONLY ON THE MACHINE CHOSEN FOR THEM (9 December 2026, #1435). Until then choosing
// another machine left the routines Godspeed made in this machine's Hermes on, a running gateway
// ticked them, and the new machine made its own: every routine message arrived twice. The review of
// the first fix found it could stop a routine everywhere, since the new machine does not make every
// routine the old one had: this machine stands down only what the new one says it runs.
test('after the routines move to another machine, its tick pauses only the routines Godspeed made here that the new machine says it runs, once, and moving back resumes exactly those',async t=>{
 const {store,hermes,scheduler,job,home}=await withGoal(t),away=path.join(store.state,'routines-paused-for-owner.json'),record=()=>JSON.parse(fs.readFileSync(away,'utf8'));
 const logged=t.mock.method(console,'error',()=>{});let clock=Date.now();
 await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});
 // The person's own routine in Hermes, and a starting routine they paused themselves.
 hermes.write([...hermes.jobs(),{id:'mine',name:'Plan my day',schedule:{kind:'cron',expr:'0 7 * * *'},prompt:'Plan my day.',workdir:store.root,enabled:true,state:'scheduled'}]);
 const ownPaused=job('Deadline reminders').id;await scheduler.control({id:ownPaused,paused:true});
 // The machine that runs the routines says which on its tick: each one Godspeed made in its Hermes,
 // paused or not, but the nightly cleanup, which looks after that machine alone.
 scheduler.lastTick=0;await scheduler.tick();
 const made=[...readMachineRecord(store).jobs,...readNotebookRoutines(store).jobs],here=store.get('settings',routinesOnId('pc'));
 assert.equal(here.machine,'pc');assert.deepEqual(here.keys,[...new Set(made.map(j=>j.key))].filter(k=>k!=='cleanup').sort());
 assert.ok(here.keys.includes('due')&&here.keys.includes('morning-brief'));
 const brief=made.find(j=>j.key==='morning-brief').id,cleanup=made.find(j=>j.key==='cleanup').id;
 // The new machine will run all of them but the morning brief, which only the person makes there.
 const expected=[...new Set(made.map(j=>j.id))].filter(id=>![cleanup,ownPaused,brief].includes(id)).sort();
 assert.ok(expected.length>=7);
 // An owner still called by the old shared name is no choice yet: nothing is paused for it.
 store.save('settings',{id:'installation',owner:'local'});hermes.calls.length=0;await scheduler.tick();
 assert.deepEqual(hermes.calls,[]);
 // Until the new machine says what it runs, everything here runs as before, and this machine's own record names nothing now.
 await scheduler.transfer('vps');hermes.calls.length=0;await scheduler.tick();
 assert.deepEqual(hermes.calls,[]);assert.equal(fs.existsSync(away),false);
 assert.deepEqual(store.get('settings',routinesOnId('pc')).keys,[]);
 // The new machine's record arrives with the folder.
 store.save('settings',{id:routinesOnId('vps'),machine:'vps',keys:here.keys.filter(k=>k!=='morning-brief')});
 // A pause Hermes refuses never stops the tick and leaves nothing marked. That job is tried again after
 // a minute, then two, and so on, not on every tick, and the log says so in its own words.
 let refused=0;
 const failing=new NativeScheduler(store,{home,executable:'hermes',device:'pc',now:()=>clock,run:async(exe,args,options)=>{if(args[1]==='pause'){refused++;throw Error('Hermes could not pause it');}return hermes.run(exe,args,options);}});
 const config=path.join(home,'scripts','godspeed-routines.json');fs.rmSync(config);
 await failing.tick();
 assert.equal(refused,expected.length);assert.deepEqual(record().jobs,[]);
 assert.equal(JSON.parse(fs.readFileSync(config,'utf8')).device,'pc','the scripts here learn this machine\'s name, for their own check');
 const said=logged.mock.calls.map(c=>String(c.arguments[0]));
 assert.ok(said.some(line=>line.includes('could not be paused here while vps runs the routines, tried again in 1 minute: Hermes could not pause it')),said.join('\n'));
 assert.ok(!said.some(line=>/could not be created/.test(line)));
 await failing.tick();assert.equal(refused,expected.length,'not again at once');
 clock+=61000;await failing.tick();assert.equal(refused,2*expected.length,'again after a minute');
 clock+=61000;await failing.tick();assert.equal(refused,2*expected.length,'then only after two');
 assert.deepEqual(hermes.jobs().filter(j=>j.enabled===false).map(j=>j.id),[ownPaused]);
 hermes.calls.length=0;await scheduler.tick();
 assert.deepEqual(hermes.calls.map(a=>a.slice(1).join(' ')).sort(),expected.map(id=>'pause '+id),'only Godspeed\'s running routines that the new machine runs too, and no cron tick here');
 assert.deepEqual(record().jobs.map(j=>j.id).sort(),expected);assert.equal(record().owner,'vps');assert.ok(record().jobs.every(j=>!j.pending));
 assert.equal(hermes.jobs().find(j=>j.id===brief).enabled,true,'the new machine has no morning brief, so the one here goes on');
 assert.equal(hermes.jobs().find(j=>j.id==='mine').enabled,true,'the person\'s own routine stays on');
 assert.equal(hermes.jobs().find(j=>j.id===cleanup).enabled,true,'the nightly cleanup looks after this machine and stays on');
 // Once: a routine the person resumes here is not paused again.
 await hermes.run('hermes',['cron','resume',expected[0]]);hermes.calls.length=0;await scheduler.tick();
 assert.deepEqual(hermes.calls,[]);
 // Back here: exactly the routines it paused and that are still paused are resumed, the mark goes, and
 // this machine says again what it runs.
 await scheduler.transfer('pc');scheduler.lastTick=0;hermes.calls.length=0;await scheduler.tick();
 assert.deepEqual(hermes.calls.filter(a=>a[1]==='resume').map(a=>a[2]).sort(),expected.slice(1));
 assert.ok(hermes.jobs().filter(j=>expected.includes(j.id)).every(j=>j.enabled!==false));
 assert.equal(job('Deadline reminders').enabled,false,'a routine the owner paused stays paused');
 assert.ok(!hermes.calls.some(a=>['pause','resume'].includes(a[1])&&['mine',cleanup,brief].includes(a[2])),'the person\'s own routine, the cleanup and the brief were never touched');
 assert.equal(fs.existsSync(away),false);
 assert.deepEqual(store.get('settings',routinesOnId('pc')).keys,here.keys);
});

// From the same review: a pause Hermes saved before its command failed or ran out of time was left
// unmarked, so it was never resumed; and a mark written just before a pause that never came (the
// notebook stopped between the two) counted as done, so that routine ran on here for good.
test('a pause Hermes made before its command failed is marked for the resume, and a mark left by a pause that never came is tried again',async t=>{
 const {store,hermes,scheduler,job,home}=await withGoal(t),away=path.join(store.state,'routines-paused-for-owner.json'),record=()=>JSON.parse(fs.readFileSync(away,'utf8'));
 t.mock.method(console,'error',()=>{});
 const due=job('Deadline reminders').id,decide=job('Daily round: choose today\'s work').id,work=job('Daily round: do the work').id;
 await scheduler.transfer('vps');store.save('settings',{id:routinesOnId('vps'),machine:'vps',keys:['due']});
 // Hermes kept the pause, then the command ran out of time.
 const slow=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:async(exe,args,options)=>{const out=await hermes.run(exe,args,options);if(args[1]==='pause')throw Object.assign(Error('Hermes did not answer in time'),{code:'ETIMEDOUT'});return out;}});
 await slow.tick();
 assert.equal(job('Deadline reminders').enabled,false);
 assert.deepEqual(record().jobs,[{id:due,name:'Deadline reminders',key:'due'}],'marked, so that it is resumed');
 // The notebook stopped after marking the daily round's choice and before pausing it: it still runs.
 // And after Hermes paused its work and before the mark was finished: it is paused.
 await hermes.run('hermes',['cron','pause',work]);
 fs.writeFileSync(away,JSON.stringify({...record(),jobs:[...record().jobs,{id:decide,name:'Daily round: choose today\'s work',key:'decide',pending:true},{id:work,name:'Daily round: do the work',key:'work',pending:true}]}));
 store.save('settings',{id:routinesOnId('vps'),machine:'vps',keys:['due','decide','work']});
 hermes.calls.length=0;await scheduler.tick();
 assert.deepEqual(hermes.calls.map(a=>a.slice(1).join(' ')),['pause '+decide],'the one still running is paused, the paused one not twice');
 assert.deepEqual(record().jobs.map(j=>j.id).sort(),[due,decide,work].sort());assert.ok(record().jobs.every(j=>!j.pending));
 hermes.calls.length=0;await scheduler.tick();assert.deepEqual(hermes.calls,[],'and that is all');
 // Back here: all three are resumed.
 await scheduler.transfer('pc');scheduler.lastTick=0;hermes.calls.length=0;await scheduler.tick();
 assert.deepEqual(hermes.calls.filter(a=>a[1]==='resume').map(a=>a[2]).sort(),[due,decide,work].sort());
 assert.equal(fs.existsSync(away),false);
});

async function dailyRequestFixture(t){
 const fixture=await adoptedFixture(t);
 const {root,home,store,tick}=fixture;
 await tick();
 fixture.runScript('godspeed-notices.py');
 const scripts=path.join(home,'scripts'),file=path.join(scripts,'godspeed-routines.json');
 const check=path.join(root,'check.mjs'),reports=path.join(root,'reports.mjs');
 fs.writeFileSync(check,'');
 const configure=values=>fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file,'utf8')),connection_check:check,reports,...values}));
 configure({});
 const env={...isolatedEnv(home),GODSPEED_WORKSPACE:root,HERMES_HOME:home};
 const args=[path.join(scripts,'godspeed-connection-check.py')];
 const run=()=>execFileSync(fixture.python,args,{env,cwd:scripts,encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']}).trim();
 const status=()=>JSON.parse(fs.readFileSync(path.join(home,'godspeed-routines-status.json'),'utf8'))['connection-check'];
 const {queueNotice}=await import('../core/notices.mjs');
 const recordFiles={};
 const notice=(id,text)=>queueNotice(store,{id,text,written:true});
 const request=(kind,{legacy=false}={})=>{
  const id='connection-ai-'+kind;
  store.save('notifications',{id,status:'pending',body:kind});
  const canonical=path.join(root,'notebook','_system','notifications',id+'.json');
  const older=path.join(root,'notebook','notifications',id+'.json');
  if(legacy){fs.mkdirSync(path.dirname(older),{recursive:true});fs.renameSync(canonical,older);}
  recordFiles[kind]=legacy?older:canonical;
  notice(AI_REQUEST_PREFIXES[id]+'first',kind);
 };
 return {...fixture,scripts,env,args,run,status,notice,request,recordFiles,configure,check,reports};
}

test('daily AI handoff survives later report failure and ordinary sent history turnover',{skip:!havePython&&'needs Python'},async t=>{
 const f=await dailyRequestFixture(t),sent=path.join(f.home,'godspeed-notices-said.json');
 f.notice(AI_REQUEST_PREFIXES['connection-ai-credit']+'retired','old credit');
 f.request('credit',{legacy:true});f.request('missing',{legacy:true});
 f.notice(CONNECTION_NOTICE_PREFIX+'mail-error','mail error');
 f.notice(CONNECTION_NOTICE_PREFIX+'mail-ok','mail ok');
 fs.writeFileSync(f.reports,`
  import fs from 'node:fs';
  const notice=JSON.parse(fs.readFileSync(0,'utf8'));
  if(notice.text==='mail error')process.exit(1);
  process.stdout.write(notice.text);
 `);
 assert.equal(f.run(),'credit\n\nmissing\n\nmail ok');
 assert.match(f.status().failed,/daily connection notice could not be recorded/);
 const remembered=JSON.parse(fs.readFileSync(sent,'utf8')).ids;
 assert.deepEqual(remembered.filter(id=>id.startsWith(CONNECTION_NOTICE_PREFIX+'ai-')),
  Object.values(AI_REQUEST_PREFIXES).map(prefix=>prefix+'first'));
 execFileSync(f.python,['-c',`import sys
import godspeed_routines as g
for i in range(201):
    g.mark_said(g.config(), {"id":"ordinary-" + str(i)}, sys.argv[1])`,sent],{cwd:f.scripts,timeout:10000});
 fs.writeFileSync(f.reports,'');
 assert.equal(f.run(),'mail error\n\nmail ok','AI history survives ordinary history turnover');
 assert.equal(f.run(),'');
});

for(const kind of ['credit','missing']){
 test(`unreadable ${kind} state leaves mail eligible at claim and handoff`,{skip:!havePython&&'needs Python'},async t=>{
  const f=await dailyRequestFixture(t);
  const other=kind==='credit'?'missing':'credit';
  f.notice(CONNECTION_NOTICE_PREFIX+'mail-before','before');
  f.request(kind,{legacy:true});f.request(other);
  fs.writeFileSync(f.recordFiles[kind],'damaged before claim');
  f.notice(CONNECTION_NOTICE_PREFIX+'mail-after','after');
  fs.writeFileSync(f.reports,`
   import fs from 'node:fs';
   const notice=JSON.parse(fs.readFileSync(0,'utf8'));
   if(notice.text==='before')fs.writeFileSync(${JSON.stringify(f.recordFiles[other])},'damaged before handoff');
   process.stdout.write(notice.text);
  `);
  assert.equal(f.run(),'before\n\nafter');
  assert.match(f.status().failed,/saved AI request could not be read/);
 });
}

test('daily claim distinguishes a live holder, failed takeover, vanished claim and successful takeover',{skip:!havePython&&'needs Python'},async t=>{
 const f=await dailyRequestFixture(t);
 const output=execFileSync(f.python,['-c',`import os, time
from types import SimpleNamespace
from unittest.mock import patch
import godspeed_routines as g
c = g.config()
c["reports"] = None
said = os.path.join(c["home"],g.NOTICES_SAID)
held = g.claim(said,"connection-check")
calls = []
def probe(*args, **kwargs):
    calls.append(True)
    return SimpleNamespace(returncode=0)
with patch.object(g,"run",probe):
    g.connection_check(c)
    assert not calls and not g.FAILED_THIS_RUN
    def age():
        os.utime(held, (time.time() - 10000,) * 2)
    age()
    with patch.object(g.os,"rename",side_effect=PermissionError()):
        g.connection_check(c)
    assert not calls and g.FAILED_THIS_RUN
    with patch.object(g.os,"remove",side_effect=PermissionError()):
        g.connection_check(c)
    assert not calls and not os.path.exists(held)
    assert g.claim(said,"connection-check") == held
    age()
    def vanish(source,dest):
        os.unlink(source)
        raise FileNotFoundError()
    with patch.object(g.os,"rename",side_effect=vanish):
        g.connection_check(c)
    assert len(calls) == 1 and not os.path.exists(held)
    assert g.claim(said,"connection-check") == held
    age()
    g.connection_check(c)
    assert len(calls) == 2 and not os.path.exists(held)
print("checked")`],{env:f.env,cwd:f.scripts,encoding:'utf8',timeout:15000});
 assert.equal(output.trim(),'checked');
 assert.match(f.status().failed,/could not take over/);
});

test('direct daily recovery waits for installed handoff, and another installed run skips the live holder',{skip:!havePython&&'needs Python'},async t=>{
 const f=await dailyRequestFixture(t);
 f.request('credit',{legacy:true});f.request('missing',{legacy:true});
 const entered=path.join(f.root,'report-entered'),allow=path.join(f.root,'allow-handoff');
 const attempted=path.join(f.root,'recovery-attempted'),probes=path.join(f.root,'installed-probes');
 fs.writeFileSync(f.check,`import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(probes)},'probe\\n');`);
 fs.writeFileSync(f.reports,`
  import fs from 'node:fs';
  const notice=JSON.parse(fs.readFileSync(0,'utf8'));
  if(notice.text==='credit'){
   fs.writeFileSync(${JSON.stringify(entered)},'');
   const end=Date.now()+10000;
   while(!fs.existsSync(${JSON.stringify(allow)})&&Date.now()<end)await new Promise(r=>setTimeout(r,10));
   if(!fs.existsSync(${JSON.stringify(allow)}))process.exit(1);
  }
  process.stdout.write(notice.text);
 `);
 const server=http.createServer((request,response)=>{
  request.resume();
  response.end(JSON.stringify({choices:[{message:{content:'ok'}}]}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 fs.writeFileSync(path.join(f.store.state,'provider.json'),JSON.stringify({
  url:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',key:'fixture',model:'fixture',
 }));
 const preload=path.join(f.root,'observe-lock.mjs');
 fs.writeFileSync(preload,`
  import fs from 'node:fs';
  const open=fs.openSync;
  fs.openSync=(name,...args)=>{
   try{return open(name,...args);}
   catch(error){
    if(error.code==='EEXIST'&&String(name).endsWith('connection-ai.lock'))fs.writeFileSync(${JSON.stringify(attempted)},'');
    throw error;
   }
  };
 `);
 const launch=(exe,args,env)=>{
  const child=execFile(exe,args,{cwd:f.scripts,env,timeout:15000});
  const result=new Promise(resolve=>{
   let stdout='',stderr='';
   child.stdout.on('data',data=>{stdout+=data;});
   child.stderr.on('data',data=>{stderr+=data;});
   child.on('close',code=>resolve({code,stdout,stderr}));
  });
  return result;
 };
 const waitFor=async file=>{
  const end=Date.now()+7000;
  while(!fs.existsSync(file)&&Date.now()<end)await new Promise(r=>setTimeout(r,10));
  assert.ok(fs.existsSync(file),file);
 };
 const installed=launch(f.python,f.args,f.env);
 let direct;
 try{
  await waitFor(entered);
  assert.equal(f.run(),'','a live installed runner owns its probe and handoff');
  assert.equal(fs.readFileSync(probes,'utf8'),'probe\n');
  direct=launch(process.execPath,['--import',preload,fileURLToPath(new URL('../scripts/connection-check.mjs',import.meta.url))],f.env);
  await waitFor(attempted);
  for(const kind of ['credit','missing'])assert.equal(f.store.get('notifications','connection-ai-'+kind).status,'pending');
 }finally{
  fs.writeFileSync(allow,'');
  await Promise.all([installed,direct]);
 }
 const sent=await installed,recovered=await direct;
 assert.equal(sent.code,0,sent.stderr);
 assert.equal(sent.stdout.trim(),'credit\n\nmissing');
 assert.equal(recovered.code,0,recovered.stderr);
 for(const kind of ['credit','missing'])assert.equal(f.store.get('notifications','connection-ai-'+kind).status,'resolved');
 fs.unlinkSync(path.join(f.home,'godspeed-notices-said.json'));
 assert.equal(f.run(),'','resolved requests stay quiet even without sent history');
});
