import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {Store,NIGHTLY_LOCK_WAIT_MS} from '../core/records/store.mjs';
import {run as runNowNote} from '../scripts/now-note.mjs';
import {readNowNote} from '../core/now-note.mjs';
import {runDayLog,readDayLogs} from '../core/day-log.mjs';
import {QueryService} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {rememberWhatYouSaid} from '../core/memory-daily.mjs';

// #1657: the nightly routines wait for the writer lock instead of failing when Godspeed is saving something else.
// Another PROCESS holds the lock, as the sync round does; the lock is not re-entrant, so a thread cannot stand in.
const storeUrl=new URL('../core/records/store.mjs',import.meta.url).href;
const workspace=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-lock-wait-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'prompts','archive'),{recursive:true});new Store(root);return root;};
const hold=(t,root,ms)=>new Promise((resolve,reject)=>{
 const code=`import {Store} from ${JSON.stringify(storeUrl)};const s=new Store(process.argv[1]);s.withLock(()=>{console.log('held');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,${ms});});`;
 const child=spawn(process.execPath,['--input-type=module','-e',code,root],{stdio:['ignore','pipe','inherit'],windowsHide:true});
 let out='';child.stdout.on('data',d=>{out+=d;if(out.includes('held'))resolve(child);});child.once('error',reject);t.after(()=>child.kill());
});
const ends=child=>new Promise(resolve=>child.once('close',resolve));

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

test('the three nightly scripts open their notebook with the shared wait',()=>{
 for(const name of ['now-note','day-log','memory-daily'])assert.match(fs.readFileSync(fileURLToPath(new URL('../scripts/'+name+'.mjs',import.meta.url)),'utf8'),/waitMs:(NIGHTLY_LOCK_WAIT_MS|lockWaitMs)/,name);
 assert.ok(NIGHTLY_LOCK_WAIT_MS>=30000);
});
