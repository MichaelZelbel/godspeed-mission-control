// THE BRIEF COLLECTION (2.0.0-beta.44, ticket 01, #1449). Until this release the morning brief fetched
// the pages of its watch topics while it wrote, and more of them when its news was thin, so a slow or
// failing site held up or thinned the morning. Now every source is collected before the brief
// (scripts/brief-collect.mjs), each with its own time limit, a failing one recorded and skipped, one
// collection at a time; the brief collects first only what was not collected today, and reads only
// what was collected; and a routine collects half an hour before the brief, moving with it.
// Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefing} from '../core/briefing.mjs';
import {thinReasons} from '../core/briefing-news.mjs';
import {runCommand} from '../core/child-process.mjs';
import {registerCollector} from '../core/brief-collectors.mjs';
import {saveBriefSource,readStatus,readItems,itemsFolder,takeCollectLock,LOCK_STALE_MS} from '../core/brief-items.mjs';
import {briefCollection,collectAll} from '../scripts/brief-collect.mjs';
import {NativeScheduler,collectionSchedule} from '../core/native-scheduler.mjs';
import {readNotebookRoutines,BRIEF_SCRIPT,BRIEF_COLLECT_SCRIPT,BRIEF_COLLECT_JOB} from '../core/notebook-routines.mjs';
import {routineFiles,writeRoutineFiles} from '../core/starting-routines.mjs';
import {sentNote,sentNotes} from './sent-brief.mjs';
import {jsonWriter} from './brief-draft.mjs';

const workspace=t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-collect-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 return {root,store,query:new QueryService(store)};
};
// A collector made for one test, taken back after it.
const collector=(t,kind,module)=>{const undo=registerCollector(kind,module);t.after(undo);};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('a source that throws and one that runs out of time are recorded with their error, and the others still collect',async t=>{
 const {root,store}=workspace(t);
 collector(t,'test-throws',{collect:()=>{throw Object.assign(Error('The fictional portal wants you to sign in again.'),{kind:'needs-sign-in'});}});
 collector(t,'test-slow',{timeoutMs:300,collect:({signal})=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve([{what:'Too late.'}]),20000);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error('stopped'));});})});
 collector(t,'test-nothing',{collect:()=>'not a list'});
 collector(t,'test-fine',{collect:({source,since})=>{assert.ok(since instanceof Date);return [{ref:'f1',what:'A fictional parent evening is on Thursday.',link:'https://school.invalid/1',from:source.label}];}});
 for(const [id,kind] of [['broken','test-throws'],['slow','test-slow'],['empty','test-nothing'],['fine','test-fine']])saveBriefSource(store,{id,kind,label:'Fictional '+id,note:'Fictional note for '+id+'.'});
 // Collection stores items under the workspace's local day. Here UTC is still on the 19th.
 const now=new Date('2026-01-19T23:15:00Z');
 const started=Date.now();
 const {ran,results}=await collectAll({root,now});
 assert.equal(ran,true);
 assert.ok(Date.now()-started<10000,'the slow source was stopped at its limit, not waited for');
 const status=readStatus(root);
 assert.deepEqual(Object.keys(status).sort(),['broken','empty','fine','slow','watch']);
 assert.deepEqual([status.broken.ok,status.broken.error_kind,status.broken.error],[false,'needs-sign-in','The fictional portal wants you to sign in again.']);
 assert.deepEqual([status.slow.ok,status.slow.error_kind],[false,'timeout']);assert.match(status.slow.error,/took longer than 0 seconds|took longer than 1 second/);
 assert.deepEqual([status.empty.ok,status.empty.error_kind],[false,'failed']);
 assert.deepEqual([status.fine.ok,status.fine.count,status.fine.left_out,status.fine.label],[true,1,0,'Fictional fine']);
 assert.equal(status.watch.ok,true,'the watch topics, a source with nothing to read here');
 for(const entry of Object.values(status))assert.deepEqual(Object.keys(entry).slice(0,9),['source','label','kind','collected_at','ok','error_kind','error','count','left_out']);
 assert.equal(results.length,5);
 assert.equal(status.fine.collected_at,now.toISOString());
 const items=readItems(root,{day:'2026-01-20'});
 assert.deepEqual(items.map(i=>[i.source,i.what,i.note]),[['fine','A fictional parent evening is on Thursday.','Fictional note for fine.']]);
});

test('a second collection waits for the running one and never reads the same source at once',async t=>{
 const {root,store}=workspace(t);
 const calls=[];let running=0;
 collector(t,'test-hold',{collect:async()=>{running++;assert.equal(running,1,'never two at once');calls.push(Date.now());await sleep(400);running--;return [{what:'A fictional held item.'}];}});
 saveBriefSource(store,{id:'held',kind:'test-hold'});
 const first=collectAll({root,only:['held']});await sleep(50);
 const second=collectAll({root,only:['held']});
 // A caller that will not wait long hears that a collection is still running.
 const impatient=await collectAll({root,only:['held'],waitMs:50});
 assert.deepEqual(impatient,{ran:false,busy:true,results:[]});
 const [a,b]=await Promise.all([first,second]);
 assert.equal(a.results.length,1);
 assert.equal(b.ran,true);assert.deepEqual(b.results,[],'what the running collection read is not read again');
 assert.equal(calls.length,1);
 assert.ok(!fs.existsSync(path.join(itemsFolder(root),'collect.lock')),'the lock is gone after');
});

test('a lock left by a collection that died, or one older than fifteen minutes, is taken over',async t=>{
 const {root}=workspace(t);
 const file=path.join(itemsFolder(root),'collect.lock');
 (await takeCollectLock(root)).release();
 // Older than fifteen minutes, whoever holds it.
 fs.writeFileSync(file,JSON.stringify({pid:process.pid,host:os.hostname(),token:'old',at:new Date(Date.now()-LOCK_STALE_MS-60000).toISOString()}));
 const old=(Date.now()-LOCK_STALE_MS-60000)/1000;fs.utimesSync(file,old,old);
 const taken=await takeCollectLock(root,{waitMs:0});
 assert.ok(taken,'taken over');assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).pid,process.pid);taken.release();
 // A fresh lock of a program on this computer that is gone.
 fs.writeFileSync(file,JSON.stringify({pid:2147483646,host:os.hostname(),token:'dead',at:new Date().toISOString()}));
 const again=await takeCollectLock(root,{waitMs:0});assert.ok(again,'taken over from a program that is gone');again.release();
 // A fresh lock of a running program is waited for.
 fs.writeFileSync(file,JSON.stringify({pid:process.pid,host:os.hostname(),token:'alive',at:new Date().toISOString()}));
 assert.equal(await takeCollectLock(root,{waitMs:150}),null);
 fs.rmSync(file);
});

// The brief, with a writer and checks that pass: what it was given is what the test looks at.
const pass={passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};
const HEALTH='No fresh fictional health observations are available.';
const brief=async(store,query,{now=new Date(),order=[]}={})=>{
 const writes=[];
 const provider=async input=>{if(input.kind==='brief-verification')return pass;if(input.kind==='morning-brief'){order.push('write');writes.push(input);}return HEALTH;};
 const result=await briefing({kind:'morning-brief',id:'brief-1449'},{store,query,provider:jsonWriter(provider),now});
 return {result,writes,note:result.brief_day?sentNote(store,result):null};
};
const filesUnder=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?filesUnder(path.join(dir,e.name)):[path.join(dir,e.name)]):[];

test('the brief collects a source not collected today before it writes, and keeps no collected item in a synced record',async t=>{
 const {root,store,query}=workspace(t);const order=[];
 const SAID='A fictional parent evening is on Thursday at 18:00.';
 collector(t,'test-school',{collect:()=>{order.push('collect');return [{ref:'pe-1',what:SAID,link:'https://school.invalid/evening'}];}});
 saveBriefSource(store,{id:'school',kind:'test-school',label:'Fictional school portal',note:'Fictional: parent evenings matter.'});
 // Collected yesterday, as after a computer that was off: not today, so the brief collects first.
 fs.mkdirSync(itemsFolder(root),{recursive:true});
 fs.writeFileSync(path.join(itemsFolder(root),'status.json'),JSON.stringify({sources:{school:{source:'school',label:'Fictional school portal',kind:'test-school',collected_at:new Date(Date.now()-36*3600000).toISOString(),ok:true,error_kind:null,error:null,count:1,left_out:0}}}));
 const {writes,note}=await brief(store,query,{order});
 assert.deepEqual(order,['collect','write'],'collected before anything is written');
 // Since 2.0.0-beta.44 (ticket 14) the writer gets how each source went in collection.sources and what
 // the sources brought in its one items list.
 const given={...writes[0].context.collection,items:writes[0].context.items};
 const school=given.sources.find(s=>s.source==='school');
 assert.deepEqual([school.collected_today,school.ok,school.count,school.label],[true,true,1,'Fictional school portal']);
 assert.equal(given.sources.find(s=>s.source==='watch').collected_today,true);
 assert.deepEqual(given.items.map(i=>[i.source,i.what,i.link,i.note]),[['school',SAID,'https://school.invalid/evening','Fictional: parent evenings matter.']]);
 // The saved note keeps how each source went, never what a source brought.
 assert.deepEqual(Object.keys(note.evidence.collection).sort(),['items','sources','untrusted'],'kept on this computer only; the synced check below proves none is synced');
 const synced=filesUnder(store.recordsRoot).filter(file=>fs.readFileSync(file,'utf8').includes('Thursday at 18:00'));
 assert.deepEqual(synced,[],'no collected item in the notebook\'s records');
});

test('a source collected today is not collected again by the brief, and one that failed today is told as failed',async t=>{
 const {root,store,query}=workspace(t);let calls=0,failures=0;
 collector(t,'test-once',{collect:()=>{calls++;return [{ref:'o-1',what:'A fictional item collected early.'}];}});
 collector(t,'test-down',{collect:()=>{failures++;throw Error('The fictional feed did not answer.');}});
 saveBriefSource(store,{id:'early',kind:'test-once'});saveBriefSource(store,{id:'down',kind:'test-down',label:'Fictional feed'});
 await collectAll({root});
 const {writes}=await brief(store,query);
 assert.equal(calls,1,'collected once, by the routine');assert.equal(failures,1,'a failed source is not tried again while the brief waits');
 const down=writes[0].context.collection.sources.find(s=>s.source==='down');
 assert.deepEqual([down.collected_today,down.ok,down.error],[true,false,'The fictional feed did not answer.']);
 assert.deepEqual(writes[0].context.items.map(i=>i.what),['A fictional item collected early.']);
});

test('the morning brief retries a source that timed out and gives the writer the recovered item',async t=>{
 const {root,store,query}=workspace(t),order=[];
 const before=new Date('2026-12-20T08:00:00Z'),now=new Date('2026-12-20T08:30:00Z');
 let calls=0;
 collector(t,'test-recovers',{timeoutMs:100,collect:({signal})=>{
  calls++;
  if(calls===1)return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true}));
  order.push('retry');
  return [{ref:'recovered',what:'A fictional mail that arrived on the second read.'}];
 }});
 saveBriefSource(store,{id:'slow',kind:'test-recovers'});
 await collectAll({root,now:before});
 assert.equal(readStatus(root).slow.error_kind,'timeout');
 const {writes}=await brief(store,query,{now,order});
 assert.deepEqual(order,['retry','write']);
 assert.equal(writes[0].context.collection.sources.find(s=>s.source==='slow').ok,true);
 assert.ok(writes[0].context.items.some(item=>item.what==='A fictional mail that arrived on the second read.'));
 assert.equal(calls,2);
});

test('an overlapping morning brief and later manual collection do not grant another automatic timeout retry that day',async t=>{
 const {root,store,query}=workspace(t);
 const earlier=new Date('2026-12-20T08:00:00Z'),now=new Date('2026-12-20T08:30:00Z');
 const later=new Date('2026-12-20T09:00:00Z'),tomorrow=new Date('2026-12-21T08:30:00Z');
 const timeout=()=>Object.assign(Error('Took too long.'),{kind:'timeout'});
 const {promise:retrying,resolve:started}=Promise.withResolvers();
 const {promise:finishRetry,resolve:allowRetryToFinish}=Promise.withResolvers();
 let calls=0;
 collector(t,'test-still-slow',{collect:async()=>{
  calls++;
  if(calls===2){
   started(readStatus(root).slow.brief_timeout_retry_day);
   await finishRetry;
  }
  throw timeout();
 }});
 saveBriefSource(store,{id:'slow',kind:'test-still-slow'});
 await collectAll({root,now:earlier});
 const first=briefCollection({store,query,now});
 const claimedDay=await Promise.race([retrying,first.then(()=>null)]);
 const overlapping=briefCollection({store,query,now});
 allowRetryToFinish();
 const results=await Promise.all([first,overlapping]);
 assert.equal(claimedDay,'2026-12-20','the retry is claimed before any read');
 assert.equal(calls,2);
 for(const result of results)assert.equal(result.sources.find(s=>s.source==='slow').error_kind,'timeout');
 await collectAll({root,now:later,only:['slow']});
 assert.equal(calls,3,'manual collection is still available');
 await briefCollection({store,query,now:later});
 assert.equal(calls,3,'manual collection did not erase the brief retry claim');
 await collectAll({root,now:tomorrow,only:['slow']});
 await briefCollection({store,query,now:tomorrow});
 assert.equal(calls,5,'tomorrow can use its own one retry');
});

const serve=async(t,{status=200}={})=>{
 let requests=0;
 const server=http.createServer((req,res)=>{requests++;res.statusCode=status;res.end('<html><body><h1>Fictional release notes</h1><script>x()</script><p>Version 3 &amp; more.</p></body></html>');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const saved=process.env.GODSPEED_OUTBOUND_ALLOW_LOCAL;process.env.GODSPEED_OUTBOUND_ALLOW_LOCAL='1';t.after(()=>{if(saved===undefined)delete process.env.GODSPEED_OUTBOUND_ALLOW_LOCAL;else process.env.GODSPEED_OUTBOUND_ALLOW_LOCAL=saved;});
 return {base:'http://127.0.0.1:'+server.address().port,requests:()=>requests};
};

test('the brief makes no watch procedure call of its own: its watch pages are read by the collection',async t=>{
 const source=fs.readFileSync(fileURLToPath(new URL('../core/briefing.mjs',import.meta.url)),'utf8');
 assert.doesNotMatch(source,/\bprocedure\s*\(/,'no watch procedure is run by the brief');
 assert.doesNotMatch(source,/from '\.\/procedures\.mjs'/);
 const {base,requests}=await serve(t),{root,store,query}=workspace(t);
 const topic=store.save('watch_topics',{title:'Fictional release notes',url:base+'/notes',include_in_brief:true});
 await collectAll({root});
 assert.equal(requests(),1,'the collection read the page');
 const {writes}=await brief(store,query);
 assert.equal(requests(),1,'the brief read none');
 // What the collection read reaches the writer as its items, never as a list of its own (ticket 14).
 assert.ok(!('source_receipts' in writes[0].context));
 const watch=writes[0].context.items.filter(i=>i.source==='watch');
 assert.equal(watch.length,1);assert.equal(watch[0].from,'Fictional release notes');assert.equal(watch[0].link,base+'/notes');
 assert.equal(watch[0].what,'Fictional release notes Version 3 & more.','the page\'s words, without its markup');
 assert.equal(readStatus(root).watch.ok,true);
 assert.ok(store.list('watch_runs').some(r=>r.topic_id===topic.id),'the watch topic keeps its own record of the read');
});

test('a watch page that could not be read is named in a thin brief, from the collection\'s status',async t=>{
 const {base}=await serve(t,{status:500}),{root,store,query}=workspace(t);
 store.save('watch_topics',{title:'Fictional broken feed',url:base+'/broken',include_in_brief:true});
 await collectAll({root});
 assert.deepEqual(readStatus(root).watch.unread.map(u=>[u.title,u.problems[0].reason]),[['Fictional broken feed','could not be read']]);
 const {result,note}=await brief(store,query);
 // The page is named in the brief's closing line, not in the thin note (brief-closing.mjs).
 assert.ok(!result.thin.reasons.some(r=>/Fictional broken feed/.test(r)),JSON.stringify(result.thin.reasons));
 assert.match(note.content,/\nRead: .*Not read: Fictional broken feed \(it failed\)\.$/);
 // The reasons come from the status: a whole watch source that failed is named by its label.
 const check={has_action:false,fresh_news:0},pool={fresh:0,search_start:'2026-12-08',topics:[{status:'partial',title:'Pool only'}]};
 assert.deepEqual(thinReasons(check,pool,{sources:[{kind:'watch',ok:false,label:'Your watch topics'}]}),['nothing waits for your decision','only 0 recent news items came in since 8 December','Your watch topics could not be read']);
 // One not collected today (still collecting past the brief's wait) is named too, when the brief follows topics.
 assert.deepEqual(thinReasons(check,pool,{sources:[{kind:'watch',ok:null,error_kind:'still-collecting',label:'Your watch topics'}]}).at(-1),'Your watch topics could not be read');
 assert.equal(thinReasons(check,{...pool,topics:[]},{sources:[{kind:'watch',ok:null,label:'Your watch topics'}]}).length,2,'a brief with no watch topics says nothing about them');
 assert.deepEqual(thinReasons(check,pool),['nothing waits for your decision','only 0 recent news items came in since 8 December','Pool only could not be read'],'without a status, as before');
});

// A Hermes stand-in that keeps its jobs the way Hermes does (cron/jobs.json).
function fakeHermes(home){
 let serial=0;const file=path.join(home,'cron','jobs.json'),read=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).jobs:[],write=jobs=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({jobs}));};
 const run=async(exe,args,options={})=>{
  if(exe!=='hermes')return runCommand(exe,args,options);
  const [,verb,...rest]=args,flag=name=>{const i=rest.indexOf(name);return i===-1?null:rest[i+1];},jobs=read();
  if(verb==='create')jobs.push({id:'job'+(++serial),name:flag('--name'),schedule:{kind:'cron',expr:rest[0]},schedule_display:rest[0],script:flag('--script'),no_agent:rest.includes('--no-agent'),deliver:flag('--deliver'),failure_deliver:flag('--failure-deliver'),workdir:flag('--workdir'),enabled:true,state:'scheduled'});
  if(verb==='edit'){const job=jobs.find(j=>j.id===rest[0]);if(flag('--schedule'))Object.assign(job,{schedule:{kind:'cron',expr:flag('--schedule')},schedule_display:flag('--schedule')});}
  if(verb==='pause'||verb==='resume')jobs.find(j=>j.id===rest[0]).enabled=verb==='resume';
  write(verb==='remove'?jobs.filter(j=>j.id!==rest[0]):jobs);
  return {stdout:''};
 };
 return {run,jobs:read};
}

test('the Brief collection routine is made half an hour before the brief, and moves, pauses and resumes with it',async t=>{
 const {root,store}=workspace(t),home=path.join(root,'.hermes-home');
 fs.mkdirSync(path.join(root,'skills','morning-brief'),{recursive:true});fs.writeFileSync(path.join(root,'skills','morning-brief','SKILL.md'),'# Morning brief\n');
 const hermes=fakeHermes(home),scheduler=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:hermes.run});
 const brief=()=>hermes.jobs().find(j=>j.script===BRIEF_SCRIPT),collection=()=>hermes.jobs().find(j=>j.script===BRIEF_COLLECT_SCRIPT);
 await scheduler.setNotifications({daily:{enabled:true,time:'06:45'}});
 assert.equal(brief().schedule.expr,'45 6 * * *');
 const made=collection();
 assert.deepEqual([made.name,made.schedule.expr,made.no_agent,made.deliver,made.failure_deliver,made.workdir,made.enabled],[BRIEF_COLLECT_JOB,'15 6 * * *',true,'local','local',root,true]);
 assert.equal(readNotebookRoutines(store).jobs.find(e=>e.key==='brief-collect')?.id,made.id,'recorded with the notebook\'s routines');
 assert.match(fs.readFileSync(path.join(home,'scripts',BRIEF_COLLECT_SCRIPT),'utf8'),/main\("brief-collect"\)/);
 const config=JSON.parse(fs.readFileSync(path.join(home,'scripts','godspeed-routines.json'),'utf8'));
 assert.ok(fs.existsSync(config.brief_collect)&&/brief-collect\.mjs$/.test(config.brief_collect),'its script runs the collection: '+config.brief_collect);
 // The brief moves: so does it, and it is never made twice.
 await scheduler.setNotifications({daily:{enabled:true,time:'07:30'}});
 assert.equal(collection().schedule.expr,'0 7 * * *');assert.equal(hermes.jobs().filter(j=>j.script===BRIEF_COLLECT_SCRIPT).length,1);
 await scheduler.setNotifications({daily:{enabled:true,time:'00:10'}});
 assert.equal(collection().schedule.expr,'40 23 * * *','a brief just after midnight is collected for the evening before');
 // Paused and resumed with the brief.
 await scheduler.setNotifications({daily:{enabled:false,time:'00:10'}});
 assert.equal(brief().enabled,false);assert.equal(collection().enabled,false);
 await scheduler.setNotifications({daily:{enabled:true,time:'08:00'}});
 assert.equal(collection().enabled,true);assert.equal(collection().schedule.expr,'30 7 * * *');
 // Moved from Settings, Routine times, as any routine is.
 await scheduler.control({id:brief().id,calendar:{times:['09:30'],weekdays:[1,2,3,4,5]}});
 assert.equal(collection().schedule.expr,'0 9 * * 1,2,3,4,5');
 await scheduler.control({id:brief().id,paused:true});assert.equal(collection().enabled,false);
 await scheduler.control({id:brief().id,paused:false});assert.equal(collection().enabled,true);
 // A time the person gave the collection itself stays until the brief changes.
 await scheduler.control({id:collection().id,calendar:{times:['05:00'],weekdays:[1,2,3,4,5]}});
 await scheduler.followCollection();assert.equal(collection().schedule.expr,'0 5 * * 1,2,3,4,5');
 // One the person removed is not made again, until a new brief is made.
 await hermes.run('hermes',['cron','remove',collection().id]);
 await scheduler.followCollection();assert.equal(collection(),undefined);
 // The rule itself.
 assert.equal(collectionSchedule('0 7 * * *'),'30 6 * * *');
 assert.equal(collectionSchedule('10 0 * * 1'),'40 23 * * 0','Monday just after midnight is Sunday evening');
 assert.equal(collectionSchedule('0 7 1 * *'),'30 6 1 * *');
 assert.equal(collectionSchedule('1440m'),null,'a brief without a time of day collects at its own start');
});

const python=process.env.GODSPEED_TEST_PYTHON||(process.platform==='win32'?'python':'python3');
const havePython=spawnSync(python,['--version']).status===0;
test('the routine\'s script runs the collection and says nothing',{skip:!havePython&&'no Python here'},async t=>{
 const {root}=workspace(t),home=path.join(root,'.hermes-home');
 writeRoutineFiles(home,routineFiles({root,home,state:path.join(root,'.godspeed'),timezone:'Europe/Berlin'}));
 const run=spawnSync(python,[path.join(home,'scripts',BRIEF_COLLECT_SCRIPT)],{cwd:path.join(home,'scripts'),encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'},timeout:120000});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'','it sends nothing');
 assert.equal(readStatus(root).watch.ok,true,'the watch topics were collected');
});
