import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {rememberWhatYouSaid,modelRequest,qualifiesMessage} from '../core/memory-daily.mjs';

const FOLDER=['routines','remember-what-you-said'];
function setup(t,timezone){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-memory-zone-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new Store(root),query=new QueryService(store),domains=new Domains(query);
 store.save('settings',{id:'installation',owner:'local',timezone});
 fs.mkdirSync(path.join(root,'prompts','archive'),{recursive:true});
 return {root,store,query,domains};
}
const write=(root,rows)=>fs.writeFileSync(path.join(root,'prompts','archive','laptop-2026-12.jsonl'),rows.map(JSON.stringify).join('\n')+'\n');
const state=root=>JSON.parse(fs.readFileSync(path.join(root,...FOLDER,'state.json'),'utf8'));
const answer=id=>({facts:[{subject:{kind:'self'},kind:'lives in',value:'Boston',confidence:'certain',citation:{id,quote:'I moved into my new flat in Boston today'}}],events:[{what:'Moved into a new flat',day:'2026-12-27',participants:[],citation:{id,quote:'I moved into my new flat in Boston today'}}]});

test('the model is shown the message in the person\'s own day, time and zone, and the fact is dated that day',async t=>{
 const s=setup(t,'America/New_York');
 // 20:30 on Sunday 27 December in New York is 01:30 UTC on the 28th
 write(s.root,[{id:'m1',at:'2026-12-28T01:30:00',text:'I moved into my new flat in Boston today'}]);
 let seen;
 await rememberWhatYouSaid({...s,model:async r=>{seen=JSON.parse(r.prompt);return answer('m1');},now:new Date('2026-12-28T08:40:00Z'),notebook:true});
 assert.equal(seen.time_zone,'America/New_York');
 assert.equal(seen.messages[0].day,'2026-12-27');assert.equal(seen.messages[0].time,'20:30');
 assert.match(JSON.parse(JSON.stringify(seen)).messages[0].at,/^2026-12-28T01:30/);
 const claim=s.store.list('claims').find(c=>c.value==='Boston');
 assert.ok(claim,'the fact is saved');
 assert.ok(String(claim.valid_from).startsWith('2026-12-27'),'dated by the person\'s day, not the UTC day: '+claim.valid_from);
});

test('the window is cut by the person\'s day, and a message waiting when the change arrives is not lost',()=>{
 // its UTC day (28) reaches the window and its own day (27) does not: it still counts
 assert.equal(qualifiesMessage({id:'a',at:'2026-12-28T01:30:00',text:'a message long enough to count'},{notBefore:'2026-12-28',timezone:'America/New_York'}).ok,true);
 // its own day (28 in Tokyo) reaches the window though its UTC day (27) does not
 assert.equal(qualifiesMessage({id:'b',at:'2026-12-27T20:00:00',text:'a message long enough to count'},{notBefore:'2026-12-28',timezone:'Asia/Tokyo'}).ok,true);
 // both days are before it
 assert.equal(qualifiesMessage({id:'c',at:'2026-12-26T12:00:00',text:'a message long enough to count'},{notBefore:'2026-12-28',timezone:'Asia/Tokyo'}).reason,'before-first-run-window');
});

test('modelRequest names the zone and gives each message its own day and time',()=>{
 const s={root:fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-memory-zone-'))};
 try{
  const store=new Store(s.root),query=new QueryService(store);
  const request=modelRequest({messages:[{id:'m',at:'2026-12-28T01:30:00',text:'text'}],query,root:s.root,timezone:'Asia/Tokyo'});
  const body=JSON.parse(request.prompt);assert.equal(body.time_zone,'Asia/Tokyo');assert.equal(body.messages[0].day,'2026-12-28');assert.equal(body.messages[0].time,'10:30');
 }finally{fs.rmSync(s.root,{recursive:true,force:true});}
});

test('a run handles each message once across the change: read once stays read, waiting ones are read',async t=>{
 const s=setup(t,'America/New_York');
 write(s.root,[{id:'m1',at:'2026-12-28T01:30:00',text:'I moved into my new flat in Boston today'}]);
 let calls=0;const model=async()=>{calls++;return answer('m1');};
 const now=new Date('2026-12-28T08:40:00Z');
 await rememberWhatYouSaid({...s,model,now,notebook:true});
 assert.equal(calls,1);assert.ok(state(s.root).consumed.includes('m1'));
 await rememberWhatYouSaid({...s,model,now:new Date(now.getTime()+3600000),notebook:true});
 assert.equal(calls,1,'not read twice');
});
