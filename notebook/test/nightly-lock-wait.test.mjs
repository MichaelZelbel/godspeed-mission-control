import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {Store,NIGHTLY_LOCK_WAIT_MS} from '../core/records/store.mjs';
import {run as runNowNote} from '../scripts/now-note.mjs';
import {readNowNote} from '../core/now-note.mjs';
import {runDayLog,readDayLogs} from '../core/day-log.mjs';
import {QueryService} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {rememberWhatYouSaid} from '../core/memory-daily.mjs';
import {notebookNoteText} from '../core/notebook-note.mjs';

// #1657: the nightly routines wait for the writer lock instead of failing when Godspeed is saving something else.
// Another PROCESS holds the lock, as the sync round does; the lock is not re-entrant, so a thread cannot stand in.
const storeUrl=new URL('../core/records/store.mjs',import.meta.url).href;
const workspace=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-lock-wait-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'prompts','archive'),{recursive:true});new Store(root);return root;};
const hold=(t,root,ms)=>new Promise((resolve,reject)=>{
 const code=`import {Store} from ${JSON.stringify(storeUrl)};const s=new Store(process.argv[1]);s.withLock(()=>{console.log('held');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,${ms});});`;
 const child=spawn(process.execPath,['--input-type=module','-e',code,root],{stdio:['ignore','pipe','inherit'],windowsHide:true});
 let out='';child.stdout.on('data',d=>{out+=d;if(out.includes('held'))resolve(child);});child.once('error',reject);t.after(()=>child.kill());
});
const ends=child=>new Promise(resolve=>child.exitCode!==null||child.signalCode?resolve():child.once('close',resolve));

test('a store asked to wait opens and saves while another process holds the lock for a moment',async t=>{
 const root=workspace(t);let child=await hold(t,root,1500);const started=Date.now();
 const store=new Store(root,{waitMs:10000});assert.ok(Date.now()-started>=1000,'it waited for its turn');await ends(child);
 child=await hold(t,root,1500);store.save('notes',{id:'n1',title:'t',content:'c'});assert.ok(store.get('notes','n1'));await ends(child);
});

test('a store that was not asked to wait fails at once, as before',async t=>{
 const root=workspace(t),child=await hold(t,root,1500);
 assert.throws(()=>new Store(root),/Workspace is being written by another process/);await ends(child);
});

test('the now note script waits, and gives the same plain failure when the lock is held beyond its limit',async t=>{
 const root=workspace(t);let child=await hold(t,root,1500);
 const built=await runNowNote({root,lockWaitMs:10000});await ends(child);
 assert.ok(readNowNote(new Store(root)).text===built.text,'the note was saved');
 child=await hold(t,root,2500);
 await assert.rejects(runNowNote({root,lockWaitMs:300}),/Workspace is being written by another process/);await ends(child);
});

test('a day log whose answer was paid for is saved after a busy moment',async t=>{
 const root=workspace(t);fs.writeFileSync(path.join(root,'prompts','archive','laptop-2026-12.jsonl'),JSON.stringify({id:'a1',at:'2026-12-01T09:00:00Z',text:'Please book the dentist for Tuesday, I decided to go with Dr. Mira Voss.',answer:'Booked Dr. Mira Voss for Tuesday at 10:00.'})+'\n');
 const store=new Store(root,{waitMs:10000});let child;
 const model=async()=>{child=await hold(t,root,1500);return {items:[{kind:'decided',who:'person',text:'Go with Dr. Mira Voss.',cites:[{id:'a1',quote:'I decided to go with Dr. Mira Voss'}]}]};};
 const result=await runDayLog({root,store,model,now:new Date('2026-12-02T04:20:00Z'),timezone:'UTC',terms:[]});await ends(child);
 assert.deepEqual(result.built,['2026-12-01']);assert.equal(readDayLogs(store).length,1);
});

test('remember what you said files its facts after a busy moment',async t=>{
 const root=workspace(t),store=new Store(root,{waitMs:10000}),query=new QueryService(store),domains=new Domains(query);
 const row={id:'m1',at:'2026-12-01T12:00:00Z',text:'I moved to Hamburg on 1 December'};fs.writeFileSync(path.join(root,'prompts','archive','laptop-2026-12.jsonl'),JSON.stringify(row)+'\n');let child;
 const model=async()=>{child=await hold(t,root,1500);return {facts:[{subject:{kind:'self'},kind:'home-city',value:'Hamburg',date:'2026-12-01',one_or_many:'one',confidence:'certain',citation:{id:'m1',quote:row.text}}]};};
 const result=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now:new Date('2026-12-02T04:00:00Z'),model});await ends(child);
 assert.equal(result.completed,1);assert.equal(query.rows('claims').filter(f=>f.value==='Hamburg').length,1);
});

const fixture=name=>fileURLToPath(new URL('./fixtures/'+name,import.meta.url));
const dueTool=fileURLToPath(new URL('../../tools/due.js',import.meta.url));
const exited=(args,env)=>new Promise(resolve=>{const c=spawn(process.execPath,args,{env:{...process.env,...env},stdio:'ignore',windowsHide:true});c.once('close',resolve);});

test('the day log script and the memory script open their notebook against a held lock (#1657)',async t=>{
 for(const name of ['day-log','memory-daily']){
  const root=workspace(t);fs.writeFileSync(path.join(root,'NOTEBOOK.md'),notebookNoteText);
  const {main}=await import('../scripts/'+name+'.mjs'),child=await hold(t,root,1500),started=Date.now();
  await main({root,modelCommand:fixture('memory-daily-model.mjs'),...(name==='memory-daily'?{dueCommand:fixture('memory-daily-due.mjs')}:{})});await ends(child);
  assert.ok(Date.now()-started>=1000,name+' waited for its turn');
 }
});

test('due.js waits for the writer only when asked, and the memory script asks for both of its calls',async t=>{
 const root=workspace(t);fs.writeFileSync(path.join(root,'NOTEBOOK.md'),notebookNoteText);
 let child=await hold(t,root,1500);assert.equal(await exited([dueTool,'state','--json','--godspeed',root],{}),1,'everyone else fails at once, as before');await ends(child);
 child=await hold(t,root,1500);const started=Date.now();assert.equal(await exited([dueTool,'state','--json','--godspeed',root],{GODSPEED_LOCK_WAIT_MS:'10000'}),0);assert.ok(Date.now()-started>=1000);await ends(child);
 // the script hands the wait to its two calls
 const log=path.join(root,'env.log'),spy=path.join(root,'spy-due.mjs');fs.writeFileSync(spy,"import fs from 'node:fs';fs.appendFileSync(process.env.SPY_LOG,process.argv[2]+' '+process.env.GODSPEED_LOCK_WAIT_MS+'\\n');if(process.argv[2]==='state')process.stdout.write('[{\"slug\":\"d\",\"state\":\"open\",\"doneWhen\":\"I finished the report\",\"title\":\"Report\"}]\\n');");
 fs.writeFileSync(path.join(root,'prompts','archive','laptop-2026-12.jsonl'),JSON.stringify({id:'m',at:new Date().toISOString(),text:'I finished the report.'})+'\n');
 const {main}=await import('../scripts/memory-daily.mjs');process.env.SPY_LOG=log;
 const reply=JSON.stringify({events:[{what:'Finished the report',day:new Date().toISOString().slice(0,10),participants:[{kind:'self'}],citation:{id:'m',quote:'I finished the report'},deadline_id:'d',deadline_complete:true}]});
 process.env.FIXTURE_MEMORY_MODEL_RESPONSE=reply;
 try{await main({root,modelCommand:fixture('memory-daily-model.mjs'),dueCommand:spy});}finally{delete process.env.SPY_LOG;delete process.env.FIXTURE_MEMORY_MODEL_RESPONSE;}
 const lines=fs.readFileSync(log,'utf8').trim().split('\n');assert.ok(lines.some(l=>l==='state '+NIGHTLY_LOCK_WAIT_MS),lines.join('|'));assert.ok(lines.some(l=>l==='done '+NIGHTLY_LOCK_WAIT_MS),'closing a deadline waits too: '+lines.join('|'));
});

test('withLockAsync keeps its own limit and signal on a store that waits (#1657)',async t=>{
 const root=workspace(t),store=new Store(root,{waitMs:60000}),child=await hold(t,root,3000),started=Date.now();
 await assert.rejects(store.withLockAsync(()=>1,{timeoutMs:300}),/still being written/);assert.ok(Date.now()-started<2500,'it did not wait out the 60 seconds');
 await assert.rejects(store.withLockAsync(()=>1,{signal:AbortSignal.abort()}),/abort/i);t.after(()=>child.kill());
});

test('saveAsync inside a staged view of a waiting store works at once (#1657)',async t=>{
 const root=workspace(t),store=new Store(root,{waitMs:60000}),started=Date.now();
 let pending;store.transaction(view=>{pending=view.saveAsync('notes',{id:'staged',title:'t',content:'c'});});await pending;
 assert.ok(store.get('notes','staged'));assert.ok(Date.now()-started<5000,'it did not wait for its own lock');
});

// #1717: every routine gets the wait through the routine runner's environment(), so no script has to ask for it.
const routines=fileURLToPath(new URL('../core/routine-scripts/godspeed_routines.py',import.meta.url));
const routineEnvironment=()=>{
 const code="import importlib.util,json,sys\nspec=importlib.util.spec_from_file_location('r',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)\nc={'bin':'b','tools':'t','node':sys.executable,'root':'r','home':'h','timezone':'UTC','coach':'c','coach_app':'a'}\nprint(json.dumps(m.environment(c,'2026-12-01')))";
 const run=spawnSync(process.env.PYTHON||'python',['-c',code,routines],{encoding:'utf8',windowsHide:true,env:{...process.env,GODSPEED_LOCK_WAIT_MS:''}});
 assert.equal(run.status,0,run.stderr);return JSON.parse(run.stdout);
};
const connectionCheck=fileURLToPath(new URL('../scripts/connection-check.mjs',import.meta.url));
const evening=(root,env)=>new Promise(resolve=>{const c=spawn(process.execPath,[connectionCheck,'--evening'],{env:{...process.env,GODSPEED_LOCK_WAIT_MS:'',...env,GODSPEED_WORKSPACE:root,HERMES_HOME:root},stdio:'ignore',windowsHide:true});c.once('close',resolve);});

test('a routine gets the lock wait through its environment, and a store with no wait of its own uses it (#1717)',async t=>{
 const env=routineEnvironment();assert.equal(env.GODSPEED_LOCK_WAIT_MS,String(NIGHTLY_LOCK_WAIT_MS));
 const root=workspace(t),before=process.env.GODSPEED_LOCK_WAIT_MS;t.after(()=>{if(before===undefined)delete process.env.GODSPEED_LOCK_WAIT_MS;else process.env.GODSPEED_LOCK_WAIT_MS=before;});
 delete process.env.GODSPEED_LOCK_WAIT_MS;assert.equal(new Store(root).lockWaitMs,0,'outside a routine: no wait');
 process.env.GODSPEED_LOCK_WAIT_MS='5000';assert.equal(new Store(root).lockWaitMs,5000);assert.equal(new Store(root,{waitMs:0}).lockWaitMs,0,'an explicit 0 still means no wait');
 process.env.GODSPEED_LOCK_WAIT_MS='99999999';assert.equal(new Store(root).lockWaitMs,5*NIGHTLY_LOCK_WAIT_MS,'a wild value is capped');
});

test('the evening connection check passes a held lock inside a routine and fails at once outside one (#1717)',async t=>{
 const env=routineEnvironment(),root=workspace(t);
 let child=await hold(t,root,1500);const started=Date.now();
 assert.equal(await evening(root,{GODSPEED_LOCK_WAIT_MS:env.GODSPEED_LOCK_WAIT_MS}),0);assert.ok(Date.now()-started>=1000,'it waited for its turn');await ends(child);
 child=await hold(t,root,1500);assert.equal(await evening(root,{}),1,'without the routine environment it fails at once');await ends(child);
});
