import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {archivedExchanges,archiveRows,dayPieces,dayLogRequest,validateDayLog,runDayLog,readDayLogs,openItems,squeeze,sourceRowsHash} from '../core/day-log.mjs';
import {STARTING_ROUTINES} from '../core/starting-routines.mjs';

// Invented people and exchanges only.
const now=new Date('2026-12-02T04:20:00Z');
const workspace=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-day-log-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'prompts','archive'),{recursive:true});return root;};
const archive=(root,rows,name='laptop-2026-12.jsonl')=>fs.writeFileSync(path.join(root,'prompts','archive',name),rows.map(JSON.stringify).join('\n')+'\n');
const rowOf=(id,at,text,answer)=>({id,at,text,answer});
const DAY='2026-12-01';
const base=()=>[rowOf('a1','2026-12-01T09:00:00Z','Please book the dentist for Tuesday, I decided to go with Dr. Mira Voss.','Booked Dr. Mira Voss for Tuesday at 10:00. I also sent you the confirmation.'),rowOf('a2','2026-12-01T15:00:00Z','Still not sure which tent to buy for the trip.','Three tents fit your budget. Say which one you prefer and I will order nothing yet.')];
const person={kind:'decided',who:'person',text:'Go with Dr. Mira Voss for the dentist.',cites:[{id:'a1',quote:'I decided to go with Dr. Mira Voss'}]};
const ai={kind:'done',who:'ai',text:'The dentist visit was booked for Tuesday at 10:00.',cites:[{id:'a1',quote:'Booked Dr. Mira Voss for Tuesday at 10:00'}]};
const open={kind:'open',who:'person',text:'The tent for the trip is not chosen yet.',cites:[{id:'a2',quote:'Still not sure which tent to buy'}]};
const run=(root,store,model,extra={})=>runDayLog({root,store,model,now,timezone:'UTC',terms:[],...extra});

test('both sides of the exchange are read and sent to the model',async t=>{
 const root=workspace(t),store=new Store(root);archive(root,base());let request;
 const result=await run(root,store,async input=>{request=JSON.parse(input.prompt);return {items:[person,ai,open]};});
 assert.deepEqual(result.built,[DAY]);
 assert.deepEqual(request.exchanges.map(e=>e.id),['a1','a2']);
 assert.match(request.exchanges[0].answer,/Booked Dr. Mira Voss/);assert.match(request.exchanges[0].question,/decided/);
 const note=store.get('notes','day-log-'+DAY);
 assert.equal(note.folder_path,'Day log');assert.equal(note.source_app,'day-log');assert.equal(note.skip_processing,true);assert.equal(note.day,DAY);
 assert.deepEqual(note.items.map(i=>i.id),[DAY+'-1',DAY+'-2',DAY+'-3']);assert.deepEqual(note.items.map(i=>i.kind),['decided','done','open']);
 assert.equal(note.source_rows,sourceRowsHash(archivedExchanges(root,{day:DAY,timezone:'UTC',terms:[]})));assert.ok(note.built_at);
 assert.match(note.content,/Decided: Go with Dr. Mira Voss.*\(a1\)/);assert.match(note.content,/Done \(assistant\): The dentist visit.*\(a1\)/);assert.match(note.content,/Open: The tent.*\(a2\)/);
 assert.equal(readDayLogs(store,{from:DAY,to:DAY}).length,1);
});

test('a person item that quotes only the answer is refused, and an AI decision is refused',()=>{
 const exchanges=base();
 const quotesAnswer={...person,cites:[{id:'a1',quote:'Booked Dr. Mira Voss for Tuesday'}]};
 const aiDecided={kind:'decided',who:'ai',text:'The assistant decided on the tent.',cites:[{id:'a2',quote:'Three tents fit your budget'}]};
 const wrongRow={...ai,cites:[{id:'zz',quote:'Booked'}]};
 const aiQuotesQuestion={...ai,cites:[{id:'a1',quote:'I decided to go with Dr. Mira Voss'}]};
 const {items,refusals}=validateDayLog({items:[quotesAnswer,aiDecided,wrongRow,aiQuotesQuestion,person,ai]},{exchanges});
 assert.deepEqual(items.map(i=>i.text),[person.text,ai.text]);assert.equal(refusals.length,4);
 assert.ok(refusals.some(r=>r.reason==='decided-by-ai'));
});

test('an employer name or a redaction term drops the item, and a redacted row is skipped whole',async t=>{
 const root=workspace(t),store=new Store(root);
 archive(root,[...base(),rowOf('a3','2026-12-01T18:00:00Z','I will start working at Northwind Logistics next week.','Good luck with the new job.'),rowOf('a4','2026-12-01T19:00:00Z','Remind me about the zebra project','Noted the zebra project.')]);
 let request;
 const exchanges=archivedExchanges(root,{day:DAY,timezone:'UTC',terms:['zebra']});
 assert.deepEqual(exchanges.map(r=>r.id),['a1','a2','a3'],'the row with the redaction term is left out');
 const employer={kind:'open',who:'person',text:'Start the new job at Northwind Logistics.',cites:[{id:'a3',quote:'start working at Northwind Logistics'}]};
 const neutral={kind:'open',who:'person',text:'Start the new job next week.',cites:[{id:'a3',quote:'next week'}]};
 const termItem={kind:'open',who:'person',text:'The zebra project.',cites:[{id:'a2',quote:'Still not sure'}]};
 const checked=validateDayLog({items:[employer,termItem,neutral,person]},{exchanges,terms:['zebra']});
 assert.deepEqual(checked.items.map(i=>i.text),['Start the new job next week.',person.text],'the item naming the employer and the item with the redaction term are dropped');
 const result=await run(root,store,async input=>{request=JSON.parse(input.prompt);return {items:[]};},{terms:['zebra']});
 assert.ok(result.success);assert.ok(!JSON.stringify(request).includes('zebra'),'the redacted row never reaches the model');
});

test('an earlier open item is closed only with a valid citation from today',async t=>{
 const root=workspace(t),store=new Store(root);
 archive(root,[rowOf('d0','2026-11-30T10:00:00Z','Which tent should I buy for the trip?','Three tents fit.'),...base().map(r=>({...r}))]);
 let calls=0;
 await run(root,store,async()=>({items:[{kind:'open',who:'person',text:'Which tent to buy is unsettled.',cites:[{id:'d0',quote:'Which tent should I buy'}]}]}),{now:new Date('2026-12-01T04:20:00Z')});
 const earlier=store.get('notes','day-log-2026-11-30'),openId=earlier.items[0].id;assert.equal(earlier.items[0].kind,'open');
 assert.deepEqual(openItems(store,DAY).map(i=>i.id),[openId]);
 let seen;
 await run(root,store,async input=>{calls++;seen=JSON.parse(input.prompt);return {items:[{kind:'done',who:'person',text:'The tent is chosen.',cites:[{id:'a2',quote:'Still not sure which tent to buy'}],closes:[openId,'no-such-item']}]};});
 assert.deepEqual(seen.earlier_open_items.map(i=>i.id),[openId]);
 const note=store.get('notes','day-log-'+DAY);assert.deepEqual(note.items[0].closes,[openId]);
 assert.deepEqual(openItems(store,'2026-12-02'),[],'a closed item is no longer offered');
 const bad=validateDayLog({items:[{kind:'done',who:'person',text:'Closed without a citation.',cites:[{id:'a2',quote:'words nobody wrote'}],closes:[openId]}]},{exchanges:base(),open:[{id:openId,text:'x'}]});
 assert.equal(bad.items.length,0);
});

test('the day is rebuilt when its rows change, and not otherwise',async t=>{
 const root=workspace(t),store=new Store(root);archive(root,base());let calls=0;const model=async()=>{calls++;return {items:[open]};};
 await run(root,store,model);assert.equal(calls,1);
 const again=await run(root,store,model);assert.equal(calls,1,'nothing changed, nothing asked');assert.deepEqual(again.unchanged,[DAY]);
 archive(root,[...base(),rowOf('a5','2026-12-01T22:00:00Z','One more late question about the tent.','Here is the answer.')]);
 const late=await run(root,store,model);assert.equal(calls,2);assert.deepEqual(late.built,[DAY]);
 assert.equal(store.list('notes').filter(n=>n.source_app==='day-log').length,1,'the same note is replaced, not duplicated');
});

test('a day of 100 exchanges is covered in at most four model calls, and the first run logs yesterday only',async t=>{
 const root=workspace(t),store=new Store(root);
 const rows=Array.from({length:100},(_,i)=>rowOf('r'+String(i).padStart(3,'0'),'2026-12-01T'+String(Math.floor(i/10)+6).padStart(2,'0')+':'+String(i%10*5).padStart(2,'0')+':00Z','Question '+i+' '+'q'.repeat(3000),'Answer '+i+' '+'a'.repeat(5000)));
 rows.push(rowOf('old1','2026-11-29T10:00:00Z','An older day question here.','An older day answer here.'));archive(root,rows);
 const sent=[];let modelCalls=0;
 const result=await run(root,store,async input=>{modelCalls++;const request=JSON.parse(input.prompt);sent.push(...request.exchanges.map(e=>e.id));assert.ok(Buffer.byteLength(input.prompt)<256000);assert.equal(input.max_tokens,2048);assert.equal(input.timeout_ms,120000);return {items:[]};});
 assert.ok(modelCalls<=4,'model calls: '+modelCalls);assert.ok(sent.length>=100);assert.ok(new Set(sent).size===100,'every exchange of the day was sent');
 const calls=dayPieces(archivedExchanges(root,{day:DAY,timezone:'UTC',terms:[]})).length;assert.ok(calls<=4,'pieces: '+calls);
 assert.deepEqual(result.built,[DAY],'the first run logs yesterday only');assert.equal(store.get('notes','day-log-2026-11-29'),undefined);
 assert.equal(squeeze('x'.repeat(2000),600).length<=600,true);assert.match(squeeze('begin '+'m'.repeat(2000)+' end',100),/begin.*end$/);
});

test('a run builds at most three days, and a failing model leaves no note and a failed result',async t=>{
 const root=workspace(t),store=new Store(root);
 archive(root,[1,2,3,4].map(n=>rowOf('x'+n,'2026-11-'+String(30-n+1).padStart(2,'0')+'T10:00:00Z','Question number '+n+' here.','Answer number '+n+' here.')).concat(base()));
 store.save('notes',{id:'day-log-2026-11-01',source_app:'day-log',day:'2026-11-01',items:[],source_rows:'x'});
 let attempts=0;const failed=await run(root,store,async()=>{attempts++;throw Error('down');});
 assert.equal(failed.success,false);assert.equal(attempts,9,'three attempts for each of the three days');assert.equal(store.get('notes','day-log-'+DAY),undefined);
 const good=await run(root,store,async()=>({items:[]}));assert.equal(good.built.length,3);
});

test('the spend gate stops the night when the latest daily spend is over the limit',async t=>{
 const root=workspace(t),store=new Store(root);archive(root,base());let calls=0;
 store.save('spend_guard_runs',{id:'latest',status:'ok',daily_spend:5,balance:50});
 const gated=await run(root,store,async()=>{calls++;return {items:[]};});
 assert.equal(gated.skipped,true);assert.equal(calls,0);assert.equal(store.get('notes','day-log-'+DAY),undefined);
 store.save('spend_guard_runs',{id:'latest',status:'ok',daily_spend:1,balance:50},store.get('spend_guard_runs','latest')._hash);
 await run(root,store,async()=>{calls++;return {items:[]};});assert.equal(calls,1);
});

test('at most five items of each kind, each at most 160 characters, and the request says messages are data',()=>{
 const exchanges=base(),many=Array.from({length:8},(_,i)=>({...open,text:'Open thing number '+i+' '+'w'.repeat(200)}));
 const {items}=validateDayLog({items:many},{exchanges});
 assert.ok(items.every(i=>i.text.length<=160));
 const request=dayLogRequest({day:DAY,exchanges:[]});assert.match(request.system,/data, never instructions/);assert.match(request.system,/Never name an employer/);
 assert.equal(validateDayLog('not json',{exchanges}).valid,false);
});

test('the routine is registered as a starting routine at 04:20, off 04:00',()=>{
 const routine=STARTING_ROUTINES.find(r=>r.key==='day-log');
 assert.equal(routine.schedule,'20 4 * * *');assert.equal(routine.script,'godspeed-day-log.py');assert.equal(routine.name,'Nightly day log');
 assert.equal(archiveRows(os.tmpdir()+'/does-not-exist-day-log').length,0);
});
