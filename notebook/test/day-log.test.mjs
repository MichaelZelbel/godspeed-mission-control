import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {archivedExchanges,archiveRows,dayPieces,dayLogRequest,validateDayLog,runDayLog,readDayLogs,openItems,squeeze,sourceRowsHash,instant,dayLogBody} from '../core/day-log.mjs';
import {spawnSync} from 'node:child_process';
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
 archive(root,[...base(),rowOf('a3','2026-12-01T18:00:00Z','I will start working at Northwind Logistics next week, so please keep Friday free.','Good luck with the new job.'),rowOf('a4','2026-12-01T19:00:00Z','Remind me about the zebra project','Noted the zebra project.')]);
 let request;
 const exchanges=archivedExchanges(root,{day:DAY,timezone:'UTC',terms:['zebra']});
 assert.deepEqual(exchanges.map(r=>r.id),['a1','a2','a3'],'the row with the redaction term is left out');
 const employer={kind:'open',who:'person',text:'Start the new job at Northwind Logistics.',cites:[{id:'a3',quote:'will start working at Northwind Logistics'}]};
 const neutral={kind:'open',who:'person',text:'Start the new job next week.',cites:[{id:'a3',quote:'please keep Friday free'}]};
 const termItem={kind:'open',who:'person',text:'The zebra project.',cites:[{id:'a2',quote:'Still not sure which tent'}]};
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
 store.save('spend_guard_runs',{id:'latest',status:'ok',daily_spend:5,balance:50,checked_at:now.toISOString()});
 const gated=await run(root,store,async()=>{calls++;return {items:[]};});
 assert.equal(gated.skipped,true);assert.equal(calls,0);assert.equal(store.get('notes','day-log-'+DAY),undefined);
 store.save('spend_guard_runs',{id:'latest',status:'ok',daily_spend:1,balance:50,checked_at:now.toISOString()},store.get('spend_guard_runs','latest')._hash);
 await run(root,store,async()=>{calls++;return {items:[]};});assert.equal(calls,1);
 store.save('notes',{id:'day-log-'+DAY,source_app:'day-log',day:DAY,items:[],source_rows:'stale'});
 store.save('spend_guard_runs',{id:'latest',status:'ok',daily_spend:9,balance:50,checked_at:new Date(now.getTime()-3*3600000).toISOString()},store.get('spend_guard_runs','latest')._hash);
 await run(root,store,async()=>{calls++;return {items:[]};});assert.equal(calls,2,'a reading older than two hours is unknown, so the night goes ahead');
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

test('a day is cut by the install\'s own clock, and an archive time with no zone mark is UTC whatever this machine\'s clock says',()=>{
 const late=rowOf('b1','2026-12-01T23:30:00','Question late in the evening here.','Answer late in the evening here.'),early=rowOf('b2','2026-12-01T22:59:59','Question a bit earlier here.','Answer a bit earlier here.');
 const rows=[late,early];
 assert.deepEqual(archivedExchanges('.',{day:'2026-12-02',timezone:'Europe/Berlin',terms:[],rows}).map(r=>r.id),['b1'],'23:30 UTC is 00:30 the next day in Berlin');
 assert.deepEqual(archivedExchanges('.',{day:'2026-12-01',timezone:'Europe/Berlin',terms:[],rows}).map(r=>r.id),['b2']);
 assert.equal(instant('2026-12-01T23:30:00'),Date.parse('2026-12-01T23:30:00Z'));assert.equal(instant('2026-12-01T23:30:00+01:00'),Date.parse('2026-12-01T22:30:00Z'));
 const other=spawnSync(process.execPath,['--input-type=module','-e',"import {archivedExchanges} from './notebook/core/day-log.mjs';const rows=[{id:'b1',at:'2026-12-01T23:30:00',text:'q',answer:'a'}];console.log(archivedExchanges('.',{day:'2026-12-02',timezone:'Europe/Berlin',terms:[],rows}).length)"],{cwd:path.join(import.meta.dirname,'..','..'),env:{...process.env,TZ:'Pacific/Auckland'},encoding:'utf8'});
 assert.equal(other.stdout.trim(),'1','the same answer on a machine set to another time zone');
});

test('rebuilding a day also rebuilds the later days, so their closes name the new ids',async t=>{
 const root=workspace(t),store=new Store(root);
 const d0=[rowOf('e0','2026-11-30T10:00:00Z','Which tent should I buy for the trip?','Three tents fit.')],d1=base();
 archive(root,[...d0,...d1]);
 const opened=n=>({kind:'open',who:'person',text:'Open thing '+n+' about the trip.',cites:[{id:'e0',quote:'Which tent should I buy'}]});
 let phase=1;const asked=[];
 const model=async input=>{const request=JSON.parse(input.prompt);asked.push(request.day);if(request.day==='2026-11-30')return {items:phase===1?[opened(1)]:[opened(2),opened(3)]};return {items:[{kind:'done',who:'person',text:'The tent is chosen.',cites:[{id:'a2',quote:'Still not sure which tent to buy'}],closes:request.earlier_open_items.map(i=>i.id)}]};};
 await run(root,store,model,{now:new Date('2026-12-01T04:20:00Z')});await run(root,store,model);
 assert.deepEqual(asked,['2026-11-30','2026-12-01']);
 asked.length=0;phase=2;archive(root,[...d0,rowOf('e1','2026-11-30T11:00:00Z','Another question about the trip.','Another answer.'),...d1]);
 await run(root,store,model);
 assert.deepEqual(asked,['2026-11-30','2026-12-01'],'the later day was rebuilt although its own rows did not change');
 const first=store.get('notes','day-log-2026-11-30'),second=store.get('notes','day-log-2026-12-01');
 assert.deepEqual(second.items[0].closes,first.items.map(i=>i.id));
});

test('an answer added later to an existing row changes the source hash and rebuilds the day',()=>{
 const before=sourceRowsHash([rowOf('c1','2026-12-01T10:00:00Z','A question that was asked.','')]),after=sourceRowsHash([rowOf('c1','2026-12-01T10:00:00Z','A question that was asked.','The answer arrived later.')]);
 assert.notEqual(before,after);
});

test('a quote must be at least three words and fifteen characters, and a question does not carry a decision',()=>{
 const exchanges=[rowOf('t1','2026-12-01T09:00:00Z','Which tent should I buy?','Buy the Fjord 2.')];
 const asked={kind:'decided',who:'person',text:'Buy the Fjord 2 tent.',cites:[{id:'t1',quote:'Which tent should I buy?'}]};
 const oneWord={kind:'open',who:'person',text:'Tent is open.',cites:[{id:'t1',quote:'tent'}]};
 const short={kind:'open',who:'person',text:'Tent is open.',cites:[{id:'t1',quote:'a b c d'}]};
 const askedDone={...asked,kind:'done'};
 const fine={kind:'open',who:'person',text:'The tent is not chosen.',cites:[{id:'t1',quote:'Which tent should I buy?'}]};
 const {items,refusals}=validateDayLog({items:[asked,askedDone,oneWord,short,fine]},{exchanges});
 assert.deepEqual(items.map(i=>i.text),['The tent is not chosen.']);assert.equal(refusals.length,4);
});

test('the prompt names the installation language for every item text, and quotes stay as they were said',async t=>{
 const root=workspace(t),store=new Store(root);archive(root,base());
 store.save('settings',{id:'installation',timezone:'UTC',language:'de'});
 let system;
 await run(root,store,async input=>{system=input.system;return {items:[]};});
 assert.match(system,/in German whatever language the exchange is in/);assert.doesNotMatch(system,/language of the exchange/);
 assert.match(system,/quote in cites stays word for word/);
 assert.match(dayLogRequest({day:DAY,exchanges:[]}).system,/in English whatever language/,'English by default');
 const german=[rowOf('g1','2026-12-01T09:00:00Z','Ich habe mich fuer das gruene Zelt entschieden.','Gut, das gruene Zelt ist notiert.')];
 const {items}=validateDayLog({items:[{kind:'decided',who:'person',text:'Chose the green tent.',cites:[{id:'g1',quote:'fuer das gruene Zelt entschieden'}]}]},{exchanges:german});
 assert.equal(items.length,1,'a German quote with an English text passes the cite check');
});

test('the page\'s own words follow the installation language, and English is unchanged',async t=>{
 const root=workspace(t),store=new Store(root);archive(root,base());
 store.save('settings',{id:'installation',timezone:'UTC',language:'de'});
 await run(root,store,async()=>({items:[person,ai,open]}));
 const german=store.get('notes','day-log-'+DAY).content;
 assert.match(german,/^Tageslog für 2026-12-01/);assert.match(german,/- Entschieden: Go with/);assert.match(german,/- Erledigt \(Assistent\): The dentist/);assert.match(german,/- Offen: The tent/);
 assert.doesNotMatch(german,/Decided:|Done|Open:|Day log for/);
 const items=[{kind:'decided',who:'person',text:'T.',cites:[{id:'a1',quote:'q'}]},{kind:'done',who:'person',text:'U.',cites:[{id:'a1',quote:'q'}]}];
 assert.equal(dayLogBody(DAY,items),'Day log for 2026-12-01\n\n- Decided: T. (a1)\n- Done: U. (a1)\n');
 assert.equal(dayLogBody(DAY,[],'de'),'Tageslog für 2026-12-01\n\nNichts Erwähnenswertes an diesem Tag.\n');
 assert.match(dayLogBody(DAY,[],'xx'),/^Day log for/,'an unknown language falls back to English');
});
