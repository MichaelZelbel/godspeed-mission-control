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

async function checkImportHeartbeat(t,{blocksEventLoop=false}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-import-beat-'));
  const store=new Store(root);
  const exited=Promise.withResolvers();
  let worker,beatsBeforeExit;
  let beats=0;

  class ImportWorker extends EventEmitter{
    constructor(){
      super();
      worker=this;
      if(blocksEventLoop)queueMicrotask(()=>{
        // Start after listener registration and complete without yielding to timers.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
        this.finish(0);
      });
    }
    finish(code){
      beatsBeforeExit=beats;
      this.emit('exit',code);
      exited.resolve();
    }
    async terminate(){this.finish(1);}
  }

  const job=new MenerioImport(store,path.join(root,'media'),()=>{},{
    Worker:ImportWorker,
    beatEvery,
    beat(){
      beats++;
      if(!blocksEventLoop&&beatsBeforeExit===undefined&&beats===minimumBeats)queueMicrotask(()=>worker.finish(0));
    }
  });
  t.after(async ()=>{
    await job.close();
    fs.rmSync(root,{recursive:true,force:true});
  });
  job.save({id:'job-1',state:'ready',startedAt:new Date().toISOString(),summary:{}});
  await job.start({action:'apply',id:'job-1'});

  // The watchdog also keeps the loop alive while the heartbeat timer is unref'ed.
  const watchdog=setTimeout(()=>exited.reject(new Error(`worker did not exit within 5 seconds (observed ${beats} beats)`)),5000);
  try{
    await exited.promise;
  }finally{
    clearTimeout(watchdog);
  }
  assert.ok(beatsBeforeExit>=minimumBeats,`expected at least ${minimumBeats} beats before worker exit, saw ${beatsBeforeExit}`);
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
    message:'expected at least 5 beats before worker exit, saw 1'
  });
});
