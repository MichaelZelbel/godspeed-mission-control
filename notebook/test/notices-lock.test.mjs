import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync,spawn,fork} from 'node:child_process';
import {queueNotice,readNotices,NOTICES_FILE} from '../core/notices.mjs';

const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
const here=fileURLToPath(import.meta.url);
const stateOf=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-notices-lock-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const state=path.join(root,'.godspeed');fs.mkdirSync(state);return state;};

if(process.argv[2]==='child'){
 process.on('message',([state,id,at])=>{while(Date.now()<at);let error=null;try{queueNotice({state},{id,text:'x'});}catch(e){error=e.code||e.message;}process.send({error});});
 process.send('ready');
}else{
 test('two programs that queue a notice at the same moment lose none',async t=>{
  const kids=['a','b'].map(()=>fork(here,['child'],{silent:true}));t.after(()=>kids.forEach(k=>k.kill()));
  const next=k=>new Promise(r=>k.once('message',r));await Promise.all(kids.map(next));
  for(let round=0;round<25;round++){
   const state=stateOf(t),at=Date.now()+30,answers=kids.map(next);
   kids.forEach((k,j)=>k.send([state,'notice-'+j,at]));await Promise.all(answers);
   assert.deepEqual(readNotices({state}).map(n=>n.id).sort(),['notice-0','notice-1'],'round '+round);
  }
 });
 test('queueing waits for a notices lock another program holds, and the lock is left free after',async t=>{
  const state=stateOf(t),lock=path.join(state,NOTICES_FILE+'.lock');
  const holder=spawn(process.execPath,['--input-type=module','-e',`import {withFileLockSoon} from ${JSON.stringify(new URL('../core/records/store.mjs',import.meta.url).href)};withFileLockSoon(${JSON.stringify(lock)},()=>{console.log('held');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,900);});`],{stdio:['ignore','pipe','ignore']});
  t.after(()=>holder.kill());
  await new Promise(r=>holder.stdout.once('data',r));
  const started=Date.now();queueNotice({state},{id:'late',text:'x'});
  assert.ok(Date.now()-started>=300,'it waited for the holder: '+(Date.now()-started));
  assert.deepEqual(readNotices({state}).map(n=>n.id),['late']);
  assert.equal(fs.existsSync(lock),false);
 });
 test('the routine script holds queued notices under the same lock',{skip:!python&&'needs Python'},async t=>{
  const state=stateOf(t),home=path.dirname(state),script=fileURLToPath(new URL('../core/routine-scripts/godspeed_routines.py',import.meta.url));
  queueNotice({state},{id:'old',text:'x'});
  const lock=path.join(state,NOTICES_FILE+'.lock');
  const holder=spawn(process.execPath,['--input-type=module','-e',`import {withFileLockSoon} from ${JSON.stringify(new URL('../core/records/store.mjs',import.meta.url).href)};withFileLockSoon(${JSON.stringify(lock)},()=>{console.log('held');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500);});`],{stdio:['ignore','pipe','ignore']});
  t.after(()=>holder.kill());
  await new Promise(r=>holder.stdout.once('data',r));
  const started=Date.now();
  execFileSync(python,['-I','-c','import importlib.util,sys;s=importlib.util.spec_from_file_location("r",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);m.held_ids({"adopted":True,"notices":sys.argv[2],"home":sys.argv[3]})',script,path.join(state,NOTICES_FILE),home]);
  assert.ok(Date.now()-started>=500,'it waited for the other program: '+(Date.now()-started));
  assert.ok(readNotices({state})[0].not_sent,'the notice is held');
  assert.equal(fs.existsSync(lock),false);
 });
}
