import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createService} from '../server/main.mjs';
import {NO_AI_CONNECT} from '../core/no-ai.mjs';
import {readNotices} from '../core/notices.mjs';

async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-gives-up-'));
 const service=await createService({root,port:0});
 t.after(async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});});
 service.scheduler.configure({goal:'Fictional rain notebook',timezone:'UTC'});
 for(const job of service.store.list('jobs'))service.store.save('jobs',{id:job.id,paused:true});
 return service;
}
const DAY=86400000;
function routine(s,extra={}){
 const id='morning-brief';
 s.store.save('jobs',{id,kind:id,owner:s.scheduler.device,paused:false,state:'pending',title:'Fictional morning note',next_run:'2020-01-01T09:00:00.000Z',calendar:{time:'09:00'},interval_ms:DAY,retry_count:0,max_retries:3,...extra});
 return id;
}

test('a routine with no AI connected waits: no try used up, no failed receipt, not paused',async t=>{
 const s=await fixture(t),id=routine(s);
 s.scheduler.executor=async()=>{throw new Error(NO_AI_CONNECT);};
 const day=Date.parse('2020-01-01T10:00:00Z');
 for(let night=0;night<5;night++)await s.scheduler.tick(day+night*DAY);
 const job=s.store.get('jobs',id);
 assert.equal(job.paused,false);assert.notEqual(job.state,'needs_review');assert.equal(job.retry_count||0,0);assert.equal(job.last_outcome,NO_AI_CONNECT);
 assert.equal(s.store.list('job_receipts').filter(r=>r.job_id===id).length,0);
 assert.deepEqual(readNotices(s.store),[]);
 let ran=0;s.scheduler.executor=async()=>{ran++;return {verified:true,silent:true};};
 await s.scheduler.tick(day+6*DAY);assert.equal(ran,1,'once an AI is connected the routine runs');
});

test('a routine that failed its quick tries tries again at its next usual time and says nothing in the chat',async t=>{
 const s=await fixture(t),id=routine(s);
 s.scheduler.executor=async()=>{throw new Error('Fictional model answered nothing');};
 let at=Date.parse('2020-01-01T10:00:00Z');
 for(let i=0;i<3;i++){await s.scheduler.tick(at);at+=3700000;}
 const job=s.store.get('jobs',id);
 assert.equal(job.paused,false);assert.equal(job.state,'failed');assert.equal(job.retry_count,0);
 assert.ok(Date.parse(job.next_run)>at-3700000+3600000,'next try is at the next usual time, not in minutes');
 assert.equal(new Date(job.next_run).toISOString().slice(11,16),'09:00');
 assert.deepEqual(readNotices(s.store),[],'no notice in the chat');assert.match(job.last_outcome,/Fictional model answered nothing/,'the routine\'s row in Settings says it');
 let ran=0;s.scheduler.executor=async()=>{ran++;return {verified:true,silent:true};};
 await s.scheduler.tick(Date.parse(job.next_run)+1000);assert.equal(ran,1);
});

test('a routine an older version stopped for good after three failed tries starts again',async t=>{
 const s=await fixture(t),id=routine(s,{paused:true,state:'needs_review',retry_count:3,last_outcome:NO_AI_CONNECT});
 s.store.save('job_receipts',{id:id+'-'+Date.parse('2020-01-01T09:00:00.000Z'),job_id:id,state:'failed',error:NO_AI_CONNECT,finished_at:'2020-01-01T09:01:00.000Z'});
 let ran=0;s.scheduler.executor=async()=>{ran++;return {verified:true,silent:true};};
 await s.scheduler.tick(Date.parse('2020-01-02T10:00:00Z'));
 const job=s.store.get('jobs',id);assert.equal(job.paused,false);assert.notEqual(job.state,'needs_review');
 await s.scheduler.tick(Date.parse('2020-01-03T10:00:00Z'));assert.ok(ran>=1,'it ran again');
});

test('a stopped routine with an uncertain outward send is left for review',async t=>{
 const s=await fixture(t),id=routine(s,{paused:true,state:'needs_review',retry_count:3,outward:true});
 s.scheduler.executor=async()=>{throw new Error('must not run');};
 await s.scheduler.tick(Date.parse('2020-01-02T10:00:00Z'));
 const job=s.store.get('jobs',id);assert.equal(job.paused,true);assert.equal(job.state,'needs_review');
});
