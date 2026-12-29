import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';import {installStarter} from '../core/starter-workspace.mjs';
import {readNotices} from '../core/notices.mjs';
import {checkRoutines,routineFinding,settleRoutine,outageWords} from '../core/routine-check.mjs';import {runConnectionCheck} from '../scripts/connection-check.mjs';
import {QueryService} from '../core/query.mjs';import {routineRow} from '../ui/src/local/routine-row.mjs';
import {writeNotebookRoutines,CONNECTION_SCRIPT} from '../core/notebook-routines.mjs';import {chatContext} from '../core/chat-context.mjs';import {STARTING_ROUTINES} from '../core/starting-routines.mjs';import {nativeJobs} from '../core/native-scheduler.mjs';import {calendarCron} from '../core/routine-times.mjs';

for(const key of Object.keys(process.env))if(/^(GODSPEED_|HERMES_)/.test(key))delete process.env[key];

// "YOUR ROUTINES" IN THE DAILY CONNECTION CHECK (#239): one repair item per routine and spell, and nothing in
// the chat (#1618). The clock and the jobs list are made up.
const NOW=Date.parse('2026-11-05T05:00:00Z'),DAY='2026-11-05',ago=h=>new Date(NOW-h*3600000).toISOString(),ahead=h=>ago(-h);
const fixture=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-routine-check-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));installStarter(root);const home=path.join(root,'hermes');fs.mkdirSync(home);return {root,home,store:new Store(root,{device:'pc'})};};
const daily=(id,over={})=>({id,name:'Routine '+id,enabled:true,schedule:{kind:'cron',expr:'0 23 * * *'},created_at:ago(500),last_run_at:ago(30),last_status:'ok',next_run_at:ahead(18),...over});
const failing=(id,streak,over={})=>daily(id,{last_run_at:ago(5),last_status:'error',last_error:'Traceback\nstderr:\nthe backup disk is full',next_run_at:ahead(19),failure_streak:streak,...over});
const check=(f,jobs)=>checkRoutines({store:f.store,home:f.home,day:DAY,timezone:'UTC',now:()=>new Date(NOW),jobs});
// The repair items, oldest first; every look also proves that nothing was queued for the chat.
const filed=f=>{assert.deepEqual(readNotices(f.store),[],'nothing goes to the chat');return f.store.list('work_items').filter(w=>w.kind==='repair').sort((a,b)=>a.created_at.localeCompare(b.created_at));};
const open=f=>filed(f).filter(w=>w.state!=='verified');

test('a daily routine last run 30 hours ago gets one repair item, and 20 hours ago none',t=>{
 const f=fixture(t),jobs=()=>[daily('late'),daily('fine',{schedule:{kind:'cron',expr:'0 9 * * *'},last_run_at:ago(20),next_run_at:ahead(4)})];
 check(f,jobs());
 const [item,...rest]=filed(f);assert.equal(rest.length,0);
 assert.equal(item.title,'The routine "Routine late" did not run when it was due');assert.equal(item.error,'It was due Wednesday 4 November at 23:00.');
 assert.equal(item.missed_at,'2026-11-04T23:00:00.000Z');assert.equal(item.job_id,'late');assert.equal(item.state,'needs_review');
 assert.equal(item.check,'The routine runs again and works');assert.equal(item.allowed_action,'inspect-and-retry');
 check(f,jobs());assert.equal(filed(f).length,1,'the same spell files no second item');
});

test('a first run is quiet until an occurrence after it was made is overdue',()=>{
 for(const schedule of [{kind:'cron',expr:'0 23 * * *'},{kind:'interval',minutes:1440}]){
  const job=daily('first',{schedule,created_at:'2026-11-04T23:30:00Z',last_run_at:null,last_status:null,next_run_at:'2026-11-05T23:00:00Z'});
  assert.equal(routineFinding(job,{},{now:NOW,day:DAY,timezone:'UTC'}).problem,null);
 }
});

test('a quarter-hourly starting routine reports its latest missed occurrence',()=>{
 const job=daily('stepped',{schedule:{kind:'cron',expr:'*/15 * * * *'},last_run_at:'2026-11-05T03:30:00Z',next_run_at:'2026-11-05T05:15:00Z'});
 const {problem}=routineFinding(job,{},{now:NOW,day:DAY,timezone:'UTC'});
 assert.match(problem.error,/Thursday 5 November at 04:45/);
});

test('an unsupported Hermes cron does not create a missed-run item',()=>{
 const job=daily('custom-month',{schedule:{kind:'cron',expr:'0 9 * 1 *'},last_run_at:'2025-01-09T09:00:00Z',next_run_at:'2027-01-09T09:00:00Z'});
 assert.equal(routineFinding(job,{},{now:NOW,day:DAY,timezone:'UTC'}).problem,null);
});

test('an interval routine uses its own recurrence',()=>{
 const job=daily('interval',{schedule:{kind:'interval',minutes:15},last_run_at:'2026-11-05T04:30:00Z',next_run_at:'2026-11-05T05:15:00Z'});
 assert.match(routineFinding(job,{},{now:NOW,day:DAY,timezone:'UTC'}).problem.error,/Thursday 5 November at 04:45/);
});

test('every cron schedule Godspeed emits has a prior occurrence',()=>{
 const settings=[
  {times:['09:00','16:00']},
  {times:['09:00'],weekdays:[1,3,5]},
  {times:['09:00'],month_day:31},
 ];
 for(const [index,expr] of [...STARTING_ROUTINES.map(r=>r.schedule),...settings.map(calendarCron)].entries()){
  const job=daily('emitted-'+index,{schedule:{kind:'cron',expr},last_run_at:ago(500),next_run_at:ahead(1)});
  assert.ok(routineFinding(job,{},{now:Date.parse('2026-11-05T00:10:00Z'),day:DAY,timezone:'UTC'}).problem,expr);
 }
});

test('weekday, month-day, and six-field Hermes schedules use only their own occurrences',()=>{
 const now=Date.parse('2026-11-05T12:00:00Z'),nextMonday='2026-11-09T09:00:00Z';
 const jobs=[
  daily('weekday',{schedule:{kind:'cron',expr:'0 9 * * 1'},last_run_at:'2026-11-02T09:00:00Z',next_run_at:nextMonday}),
  daily('month-day',{schedule:{kind:'cron',expr:'0 9 1 * *'},last_run_at:'2026-11-01T09:00:00Z',next_run_at:'2026-12-01T09:00:00Z'}),
  daily('seconds',{schedule:{kind:'cron',expr:'0 9 * * 1 30'},last_run_at:'2026-11-02T09:00:30Z',next_run_at:'2026-11-09T09:00:30Z'}),
 ];
 for(const job of jobs)assert.equal(routineFinding(job,{},{now,day:DAY,timezone:'UTC'}).problem,null,job.id);
 const missed=daily('seconds-late',{schedule:{kind:'cron',expr:'0 9 * * 1 30'},last_run_at:'2026-10-26T09:00:30Z',next_run_at:'2026-11-09T09:00:30Z'});
 assert.match(routineFinding(missed,{},{now,day:DAY,timezone:'UTC'}).problem.error,/Monday 2 November at 09:00/);
});

test('a selected seconds field stays quiet through its grace boundary',()=>{
 const job=daily('seconds-grace',{schedule:{kind:'cron',expr:'0 9 * * 1 30'},last_run_at:'2026-10-26T09:00:30Z',next_run_at:'2026-11-09T09:00:30Z'});
 assert.equal(routineFinding(job,{},{now:Date.parse('2026-11-02T11:00:30Z'),day:'2026-11-02',timezone:'UTC'}).problem,null);
 assert.match(routineFinding(job,{},{now:Date.parse('2026-11-02T11:00:31Z'),day:'2026-11-02',timezone:'UTC'}).problem.error,/Monday 2 November at 09:00/);
});

test('a month-day schedule finds its previous date across a month without it',()=>{
 const job=daily('month-end',{schedule:{kind:'cron',expr:'0 9 31 * *'},last_run_at:'2025-12-31T09:00:00Z',next_run_at:'2026-03-31T09:00:00Z'});
 assert.match(routineFinding(job,{},{now:Date.parse('2026-03-01T12:00:00Z'),day:'2026-03-01',timezone:'UTC'}).problem.error,/Saturday 31 January at 09:00/);
});

test("a prior cron occurrence keeps the owner's non-UTC clock",()=>{
 const job=daily('berlin',{last_run_at:'2026-11-03T22:00:00Z',next_run_at:'2026-11-05T22:00:00Z'});
 const {problem}=routineFinding(job,{},{now:NOW,day:DAY,timezone:'Europe/Berlin'});
 assert.match(problem.error,/Wednesday 4 November at 23:00/);
});

test('a daily local cron keeps its grace boundary through Berlin spring daylight saving',()=>{
 const job=daily('berlin-spring',{schedule:{kind:'cron',expr:'0 9 * * *'},last_run_at:'2026-03-28T08:00:00Z',next_run_at:'2026-03-30T07:00:00Z'}),ctx={day:'2026-03-29',timezone:'Europe/Berlin'};
 assert.equal(routineFinding(job,{},{...ctx,now:Date.parse('2026-03-29T09:00:00Z')}).problem,null);
 assert.match(routineFinding(job,{},{...ctx,now:Date.parse('2026-03-29T09:00:01Z')}).problem.error,/Sunday 29 March at 09:00/);
});

test('one failure files nothing; two file one item with the error beside a plain title, and no credentials',t=>{
 const f=fixture(t),last_error='Script exited with code 1\nstderr:\nThe backup disk is full.\napi_key=made-up-secret-value';
 check(f,[failing('a',1)]);assert.equal(filed(f).length,0);
 check(f,[failing('a',2,{last_run_at:ago(4),last_error})]);
 assert.equal(filed(f).length,1);assert.equal(filed(f)[0].title,'The routine "Routine a" failed');
 assert.match(filed(f)[0].error,/^The backup disk is full\. /);assert.doesNotMatch(filed(f)[0].error,/made-up-secret|stderr/);
 check(f,[failing('a',3,{last_run_at:ago(3)})]);assert.equal(filed(f).length,1,'the next failure is the same spell');
});

test('an unsupported cron still reports two failed runs',t=>{
 const f=fixture(t);
 check(f,[failing('unsupported',2,{schedule:{kind:'cron',expr:'0 9 * 1 *'}})]);
 assert.deepEqual(filed(f).map(w=>w.title),['The routine "Routine unsupported" failed']);
});

test('without a failure streak, two errored runs seen at different checks are not taken for consecutive',t=>{
 const f=fixture(t),bare=over=>{const j=failing('a',0,over);delete j.failure_streak;return j;};
 check(f,[bare()]);check(f,[bare({last_run_at:ago(1)})]);
 assert.equal(filed(f).length,0,'a good run may have come between them');
});

// A daily-round routine: Hermes records the run as good and godspeed-routines-status.json says it failed.
const round=(f,now,failed,failure_streak=failed?1:0)=>{
 const job=daily('round',{script:'godspeed-daily-round-choose.py',last_run_at:new Date(now-5*3600000).toISOString(),next_run_at:new Date(now+19*3600000).toISOString()});
 fs.writeFileSync(path.join(f.home,'godspeed-routines-status.json'),JSON.stringify(failed?{decide:{failed:'the goal file is damaged',at:job.last_run_at,failure_streak}}:{}));
 return job;
};

test('a failure its own script recorded is one item from its first run, across days, until a good run closes it',t=>{
 const f=fixture(t),on=(day,now,failed,failure_streak)=>checkRoutines({store:f.store,home:f.home,day,timezone:'UTC',now:()=>new Date(now),jobs:[round(f,now,failed,failure_streak)]});
 const dayAfter=n=>NOW+n*24*3600000;
 on(DAY,NOW,true,1);
 const [first]=filed(f);assert.equal(first.title,'The routine "Routine round" failed');assert.equal(first.error,'the goal file is damaged');assert.equal(first.routine,'decide');assert.equal(first.job_id,'round');
 on('2026-11-06',dayAfter(1),true,2);on('2026-11-07',dayAfter(2),true,3);
 assert.deepEqual(filed(f).map(w=>w.id),[first.id],'the same spell files no second item on a later day');
 on('2026-11-08',dayAfter(3),false);
 assert.deepEqual(filed(f).map(w=>w.state),['verified'],'a good run closes it');assert.match(filed(f)[0].evidence,/^Its run of 2026-11-0\dT.* worked$/);
 on('2026-11-09',dayAfter(4),true,1);assert.equal(filed(f).length,2,'a failure after the good run is a new spell');assert.equal(open(f).length,1);
});

test('an item the store was too busy for is filed by the next check, and so is a closing',t=>{
 const f=fixture(t),busy=()=>{const lock=path.join(f.store.state,'workspace.lock');fs.writeFileSync(lock,JSON.stringify({pid:process.ppid,token:'held',at:new Date().toISOString()}));return ()=>fs.rmSync(lock);};
 const on=(day,jobs)=>checkRoutines({store:f.store,home:f.home,day,timezone:'UTC',now:()=>new Date(day+'T05:00:00Z'),jobs,waitMs:50});
 let free=busy();assert.deepEqual(on(DAY,[daily('late'),failing('a',2)]).saved,[]);free();
 assert.equal(filed(f).length,0);
 const again=[daily('late'),failing('a',3,{last_run_at:ahead(1)})];on('2026-11-06',again);assert.equal(filed(f).length,2);
 on('2026-11-06',again);assert.equal(filed(f).length,2);
 const good=[daily('late',{last_run_at:'2026-11-06T23:00:00Z',next_run_at:'2026-11-07T23:00:00Z'}),daily('a',{last_run_at:'2026-11-06T23:00:00Z',next_run_at:'2026-11-07T23:00:00Z'})];
 free=busy();on('2026-11-07',good);free();assert.equal(open(f).length,2);
 on('2026-11-07',good);assert.equal(open(f).length,0);
});

test('a spell older versions told in the chat gets one item at the upgrade, and no message',t=>{
 const f=fixture(t),jobs=[failing('a',4),daily('late'),round(f,NOW,true,3)];
 fs.writeFileSync(path.join(f.store.state,'connection-check-routines.json'),JSON.stringify({routines:{
  a:{spell:{kind:'failing',since:'2026-11-03',run:ago(53)}},late:{ok_at:'2026-11-03T00:00:00Z',error_run:'obsolete',spell:{kind:'missed',since:'2026-11-04',run:ago(30)}},round:{spell:{kind:'failing',since:'2026-11-04',run:ago(29)}}}}));
 check(f,jobs);check(f,jobs);
 assert.deepEqual(filed(f).map(w=>w.title).sort(),['The routine "Routine a" failed','The routine "Routine late" did not run when it was due','The routine "Routine round" failed']);
 const saved=JSON.parse(fs.readFileSync(path.join(f.store.state,'connection-check-routines.json'),'utf8')).routines.late;
 assert.deepEqual(Object.keys(saved),['spell'],'removed fields of older records are not written back');
 check(f,[daily('a',{last_run_at:ago(1),next_run_at:ahead(22)})]);
 assert.equal(open(f).length,2,'the good run that ends the old spell closes its item');
});

test('an item someone closed is not filed again while its spell lasts',t=>{
 const f=fixture(t);
 check(f,[failing('a',2)]);f.store.save('work_items',{id:filed(f)[0].id,state:'cancelled'});
 check(f,[failing('a',3,{last_run_at:ago(1)})]);assert.equal(filed(f).length,1);
});

test('a routine that missed its time and then failed has one item, which says the newest cause',t=>{
 const f=fixture(t),says=()=>filed(f).map(w=>[w.title,w.error,w.missed_at]);
 check(f,[daily('round',{script:'godspeed-daily-round-choose.py'}),daily('a')]);assert.equal(filed(f).length,2);
 const late=[round(f,NOW,true,1),failing('a',1)];check(f,late);
 assert.deepEqual(says(),[['The routine "Routine round" failed','the goal file is damaged',null],['The routine "Routine a" failed','the backup disk is full',null]]);
 const revisions=()=>filed(f).map(w=>w.revision),before=revisions();
 check(f,late);assert.deepEqual(revisions(),before,'nothing new, so nothing is written');
 check(f,[late[0],failing('a',2,{last_run_at:ago(1),last_error:'stderr:\nthe backup folder is gone'})]);
 assert.deepEqual(says().map(([,error])=>error),['the goal file is damaged','the backup folder is gone']);assert.deepEqual(revisions(),[before[0],before[1]+1]);
});

// The run worked and only its message did not go out: Hermes says delivery_failed (review of #1664).
test('a good run whose message could not be sent ends the spell and files nothing new',t=>{
 const f=fixture(t),job=(ran,over={})=>daily('round',{script:'godspeed-daily-round-choose.py',last_run_at:ran,next_run_at:ahead(66),...over});
 const status=run=>fs.writeFileSync(path.join(f.home,'godspeed-routines-status.json'),JSON.stringify({decide:run}));
 const on=(now,jobs)=>checkRoutines({store:f.store,home:f.home,day:now.slice(0,10),timezone:'UTC',now:()=>new Date(now),jobs}),states=()=>filed(f).map(w=>w.state);
 status({failed:'It did not finish.',at:'2026-11-05T23:00:00Z',failure_streak:1,failing_since:'2026-11-05T23:00:00Z'});
 settleRoutine(f.store,{home:f.home,key:'decide',jobs:[job(ago(6))]});
 on('2026-11-06T05:00:00Z',[job('2026-11-05T23:00:05Z')]);assert.deepEqual(states(),['needs_review']);
 status({failed:null,at:'2026-11-06T23:00:00Z',failure_streak:0});
 settleRoutine(f.store,{home:f.home,key:'decide',jobs:[job('2026-11-05T23:00:05Z')]});assert.deepEqual(states(),['verified']);
 on('2026-11-07T05:00:00Z',[job('2026-11-06T23:00:05Z',{last_status:'delivery_failed'})]);assert.deepEqual(states(),['verified'],'no second item for the spell that is over');
 const other=fixture(t);check(other,[failing('a',2)]);check(other,[daily('a',{last_run_at:ago(1),last_status:'delivery_failed',next_run_at:ahead(22)})]);
 assert.deepEqual(filed(other).map(w=>w.state),['verified'],'it closes an item like any good run');
});

test('a run Hermes ended long after its script recorded the failure does not close the item',t=>{
 const f=fixture(t),since=ago(5);
 fs.writeFileSync(path.join(f.home,'godspeed-routines-status.json'),JSON.stringify({decide:{failed:'It did not finish.',at:since,failure_streak:1,failing_since:since}}));
 const job=ran=>daily('round',{script:'godspeed-daily-round-choose.py',last_run_at:ran,next_run_at:ahead(19)});
 settleRoutine(f.store,{home:f.home,key:'decide',jobs:[job(ago(29))]});
 for(const minutes of [9,11,90]){check(f,[job(new Date(Date.parse(since)+minutes*60000).toISOString())]);assert.deepEqual(filed(f).map(w=>w.state),['needs_review'],minutes+' minutes later');}
});

test('the item of a deleted routine is cancelled, by the machine that filed it and never from an empty list',t=>{
 const f=fixture(t),states=()=>filed(f).map(w=>w.state),round=over=>daily('round',{script:'godspeed-daily-round-choose.py',...over}),fine=daily('fine',{last_run_at:ago(6)});
 check(f,[daily('late'),round()]);assert.equal(open(f).length,2);
 check(f,[]);assert.equal(open(f).length,2,'a list that could not be read deletes nothing');
 checkRoutines({store:new Store(f.root,{device:'laptop'}),home:f.home,day:DAY,timezone:'UTC',now:()=>new Date(NOW),jobs:[fine]});assert.equal(open(f).length,2,'another machine has other routines');
 check(f,[daily('late',{enabled:false}),round({id:'made-again'})]);assert.equal(open(f).length,2,'a paused routine keeps its item, and so does one made again under another id');
 check(f,[fine]);assert.deepEqual(states(),['cancelled','cancelled']);assert.equal(filed(f)[0].reason,'The routine was deleted');
});

test('a credential in what an older version recorded reaches neither the item nor the Routines list',t=>{
 const f=fixture(t),job=round(f,NOW,true,1),file=path.join(f.home,'godspeed-routines-status.json');
 fs.writeFileSync(file,JSON.stringify({decide:{...JSON.parse(fs.readFileSync(file,'utf8')).decide,failed:'It did not finish; routines/coach-prep/2026-11-05/summary.txt says why.',detail:'HTTP 401 api_key=sk-or-v1-madeupmadeupmadeup123'}}));
 fs.mkdirSync(path.join(f.home,'cron'));fs.writeFileSync(path.join(f.home,'cron','jobs.json'),JSON.stringify({jobs:[job]}));check(f,[job]);
 const said='It did not finish; routines/coach-prep/2026-11-05/summary.txt says why.';
 assert.equal(nativeJobs(f.home)[0].last_error,said+'\nHTTP 401 credential: ***');assert.equal(filed(f)[0].error,said+' HTTP 401 credential: ***');
});

test('a good run closes the spell and a later failure files a new item',t=>{
 const f=fixture(t);
 check(f,[failing('a',2)]);assert.equal(open(f).length,1);
 check(f,[daily('a',{last_run_at:ago(1),next_run_at:ahead(22)})]);assert.equal(open(f).length,0);
 check(f,[failing('a',2,{last_run_at:ahead(0.001)})]);
 assert.equal(filed(f).length,2);assert.equal(open(f).length,1);
});

test('paused, switched off and made-today routines and the check\'s own routine file nothing',t=>{
 const f=fixture(t);
 check(f,[daily('off',{enabled:false}),daily('paused',{paused_at:ago(9)}),failing('state-paused',2,{state:'paused',paused_at:null}),daily('new',{last_run_at:null,last_status:null,created_at:ago(2)}),failing('offfail',2,{enabled:false}),failing('own',2,{script:'godspeed-connection-check.py'})]);
 assert.equal(filed(f).length,0);
});

test('two found the same morning, one of them from the AI\'s sign-in, are an item each',t=>{
 const f=fixture(t);
 check(f,[daily('one'),failing('two',2,{last_error:'AuthenticationError: invalid_api_key'})]);
 assert.deepEqual(filed(f).map(w=>w.job_id).sort(),['one','two']);
});

test('Settings > Routines says that a routine missed its time, until it ran again',t=>{
 const f=fixture(t),options={now:NOW,timeZone:'UTC'},query=new QueryService(f.store);query.nativeHermesHome=f.home;fs.mkdirSync(path.join(f.home,'cron'));
 const row=jobs=>{fs.writeFileSync(path.join(f.home,'cron','jobs.json'),JSON.stringify({jobs}));return routineRow(query.rows('jobs').find(j=>j.id==='late'),options).last;};
 assert.equal(row([daily('late')]),'Last ran Tuesday 3 November at 23:00, and it worked.');
 check(f,[daily('late')]);
 assert.equal(row([daily('late')]),'Last ran Tuesday 3 November at 23:00, and it worked. It did not run when it was due yesterday at 23:00.');
 assert.equal(row([daily('late',{last_run_at:ago(1)})]),'Last ran today at 04:00, and it worked.');
 assert.equal(row([daily('late',{enabled:false})]),'Last ran Tuesday 3 November at 23:00, and it worked.','a paused routine is not due');
});

test('runConnectionCheck files the routines even when the connections fail, and still rejects',async t=>{
 const f=fixture(t);
 fs.mkdirSync(path.join(f.store.state,'connection-check.json'),{recursive:true});
 await assert.rejects(runConnectionCheck({root:f.root,home:f.home,env:{GODSPEED_TODAY:DAY},probes:{},jobs:[daily('late',{last_run_at:new Date(Date.now()-30*3600000).toISOString(),next_run_at:new Date(Date.now()-6*3600000).toISOString()})]}));
 assert.equal(filed(f).length,1);
});

test('runConnectionCheck keeps its request for a refused connection when the routines cannot be read',async t=>{
 const f=fixture(t),jobs={*[Symbol.iterator](){throw Error('made-up damage');}};
 const probes={telegram:async()=>({set_up:true,ok:false,kind:'sign-in'})};
 await assert.rejects(runConnectionCheck({root:f.root,home:f.home,env:{GODSPEED_TODAY:DAY},probes,jobs}),/made-up damage/);
 assert.equal(f.store.get('notifications','connection-telegram').status,'pending');assert.equal(readNotices(f.store).length,1);
 const record=JSON.parse(fs.readFileSync(path.join(f.store.state,'connection-check.json'),'utf8'));
 assert.equal(record.connections.telegram.kind,'sign-in');assert.equal(record.day,DAY);
});

test('the check reads Hermes\' own jobs list from the home when none is given',async t=>{
 const f=fixture(t);
 fs.mkdirSync(path.join(f.home,'cron'));fs.writeFileSync(path.join(f.home,'cron','jobs.json'),JSON.stringify({jobs:[daily('late',{last_run_at:new Date(Date.now()-30*3600000).toISOString(),next_run_at:new Date(Date.now()-6*3600000).toISOString()})]}));
 await runConnectionCheck({root:f.root,home:f.home,env:{GODSPEED_TODAY:DAY},probes:{}});
 assert.deepEqual(filed(f).map(w=>w.title),['The routine "Routine late" did not run when it was due']);
});

test('an old record with the removed error_run field is written back without it, paused or not',()=>{
 const prev={ok_at:'2026-01-01T00:00:00Z',error_run:'2026-01-02T00:00:00Z'},ctx={now:Date.parse('2026-01-03T00:00:00Z'),day:'2026-01-03',timezone:'UTC'};
 for(const job of [{id:'a',last_status:'ok',last_run_at:'2026-01-02T12:00:00Z'},{id:'a',state:'paused'}]){
  const {entry}=routineFinding(job,prev,ctx);
  assert.equal('error_run' in entry,false);assert.equal('ok_at' in entry,false);
 }
});

// The Daily connection check cannot look at itself: the evening check applies the same rule to that one job (#1618, review).
test('the evening check files an item for a Daily connection check that keeps failing, and closes it at its next good run; the morning check leaves that job alone',async t=>{
 const f=fixture(t),fine=()=>daily('fine',{schedule:{kind:'cron',expr:'0 9 * * *'},last_run_at:ago(20),next_run_at:ahead(4)}),self=(over={})=>daily('check',{script:CONNECTION_SCRIPT,...over}),selfFailing=streak=>failing('check',streak,{script:CONNECTION_SCRIPT});
 check(f,[selfFailing(3),fine()]);assert.equal(filed(f).length,0,'the morning check does not look at itself');
 await runConnectionCheck({root:f.root,home:f.home,env:{GODSPEED_TODAY:DAY},evening:true,sourceProbes:{},jobs:[selfFailing(2),fine()]});
 assert.equal(open(f).length,1);assert.equal(open(f)[0].job_id,'check');assert.equal(open(f)[0].title,'The routine "Routine check" failed');
 checkRoutines({store:f.store,home:f.home,day:DAY,timezone:'UTC',now:()=>new Date(NOW),jobs:[self({last_run_at:ago(1)}),fine()],self:true});
 assert.equal(open(f).length,0,'its next good run closes it');
 check(f,[self({last_run_at:ago(1)}),fine()]);
 const record=JSON.parse(fs.readFileSync(path.join(f.store.state,'connection-check-routines.json'),'utf8')).routines;
 assert.ok('check' in record,'the morning check keeps the evening check\'s entry');
});

test('Settings > Routines says on the Daily connection check\'s row which connections cannot be reached, and the chat\'s AI is told neither that nor a missed time',t=>{
 const f=fixture(t),query=new QueryService(f.store);query.nativeHermesHome=f.home;fs.mkdirSync(path.join(f.home,'cron'));
 writeNotebookRoutines(f.store,{jobs:[{key:'connection-check',id:'check',name:'Daily connection check'}]});
 f.store.save('work_items',{id:'repair-connection-telegram-2026-12-28',kind:'repair',title:'x',state:'needs_review',connection:'telegram',failing_since:'2026-12-28'});
 f.store.save('work_items',{id:'repair-connection-ai-2026-12-29',kind:'repair',title:'x',state:'needs_review',connection:'ai',failing_since:'2026-12-29'});
 f.store.save('work_items',{id:'repair-connection-github-2026-12-20',kind:'repair',title:'x',state:'verified',connection:'github',failing_since:'2026-12-20'});
 assert.equal(outageWords(f.store),'Telegram could not be reached since 28 December. Your AI could not be reached since 29 December.');
 fs.writeFileSync(path.join(f.home,'cron','jobs.json'),JSON.stringify({jobs:[daily('check'),daily('late')]}));
 check(f,[daily('late')]);
 const rows=query.rows('jobs'),options={now:NOW,timeZone:'UTC'};
 assert.match(routineRow(rows.find(j=>j.id==='check'),options).last,/Telegram could not be reached since 28 December\. Your AI could not be reached since 29 December\.$/);
 assert.doesNotMatch(routineRow(rows.find(j=>j.id==='late'),options).last,/could not be reached/);
 const context=chatContext(query,{message:'hello'});
 assert.ok(context.personal.jobs.length>=2);assert.ok(context.personal.jobs.every(j=>!('missed_at' in j)&&!('outage' in j)),'neither reaches the chat\'s AI');
});
