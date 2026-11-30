import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {Store} from '../core/records/store.mjs';
import {MenerioImport} from '../server/menerio-import.mjs';

// The supervisor restarts a notebook whose heartbeat has not moved for
// eleven minutes. While a Menerio import runs the scheduler is paused, so
// nothing moved it, and an import of a large account was killed half way
// after about twelve minutes, on every attempt (7 October 2026). The running
// import now keeps the heartbeat moving, for as long as its own limit.
const minimumBeats=5;
const beatEvery=20;
const progressBudget=5000;
const insufficientBeatsMessage=observed=>`expected at least ${minimumBeats} beats before worker exit, saw ${observed}`;

async function checkImportHeartbeat(t,{blocksEventLoop=false}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-import-beat-'));
  const store=new Store(root);
  const exited=Promise.withResolvers();
  const waitCell=new Int32Array(new SharedArrayBuffer(4));
  let worker,blockingResult;
  let beats=0;

  class ImportWorker extends EventEmitter{
    constructor(){
      super();
      worker=this;
      this.once('exit',()=>{
        worker=null;
        exited.resolve(beats);
      });
      if(blocksEventLoop)queueMicrotask(()=>{
        // Start after listener registration and complete without yielding to timers.
        blockingResult=Atomics.wait(waitCell,0,0,100);
        this.emit('exit',0);
      });
    }
    async terminate(){this.emit('exit',1);}
  }

  const job=new MenerioImport(store,path.join(root,'media'),()=>{},{
    Worker:ImportWorker,
    beatEvery,
    beat(){
      beats++;
      if(blocksEventLoop||!worker)return;
      // Delay dispatch after the first periodic beat past the old 200 ms exit timer.
      if(beats===2)Atomics.wait(waitCell,0,0,260);
      if(beats===minimumBeats)queueMicrotask(()=>worker.emit('exit',0));
    }
  });
  t.after(async ()=>{
    await job.close();
    fs.rmSync(root,{recursive:true,force:true});
  });
  job.save({id:'job-1',state:'ready',startedAt:new Date().toISOString(),summary:{}});
  // The watchdog also keeps the loop alive while the heartbeat timer is unref'ed.
  const deadline=performance.now()+progressBudget;
  const progressError=()=>new Error(`import startup and worker exit exceeded ${progressBudget} ms (observed ${beats} beats)`);
  const expired=Promise.withResolvers();
  const watchdog=setTimeout(()=>expired.reject(progressError()),progressBudget);
  let beatsBeforeExit;
  try{
    const started=job.start({action:'apply',id:'job-1'});
    [beatsBeforeExit]=await Promise.race([expired.promise,Promise.all([exited.promise,started])]);
    // A synchronous stall can let completion microtasks run before the overdue timer.
    if(performance.now()>=deadline)throw progressError();
  }finally{
    clearTimeout(watchdog);
  }
  if(blocksEventLoop)assert.equal(blockingResult,'timed-out','the blocking wait ran to completion');
  assert.ok(beatsBeforeExit>=minimumBeats,insufficientBeatsMessage(beatsBeforeExit));
  assert.equal(beats,beatsBeforeExit+1,'worker exit sends a final heartbeat');
  await wait(5*beatEvery);
  assert.equal(beats,beatsBeforeExit+1,'the heartbeat stops when the import ends');
}

test('a running Menerio import keeps the heartbeat moving until it ends',async t=>{
  await checkImportHeartbeat(t);
});

test('the heartbeat check rejects an import that blocks the notebook event loop',async t=>{
  await assert.rejects(checkImportHeartbeat(t,{blocksEventLoop:true}),{
    code:'ERR_ASSERTION',
    message:insufficientBeatsMessage(1)
  });
});
