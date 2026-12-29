import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {archivePieces,modelRequest,qualifiesMessage,rememberWhatYouSaid,RUN_LIMIT_MS} from '../core/memory-daily.mjs';
import {frontMatter} from '../core/world-facts.mjs';

const now=new Date('2026-11-07T04:00:00Z');
const workspace=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-memory-daily-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'prompts','archive'),{recursive:true});return root;};
const archive=(root,rows)=>fs.writeFileSync(path.join(root,'prompts','archive','laptop-2026-11.jsonl'),rows.map(JSON.stringify).join('\n')+'\n');
const self={kind:'self'};
const answer=row=>({facts:[{subject:self,kind:'home-city',value:'Hamburg',date:'2026-11-01',one_or_many:'one',confidence:'certain',citation:{id:row.id,quote:'I moved to Hamburg on 1 November'}}],people:[],things:[],events:[]});

test('the daily memory files a dated quoted fact once and retains the fact it replaces',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query);domains.writeFact({label:'Home city',value:'Kiel',valid_from:'2026-01-01',origin:'remember-what-you-said'});
 const row={id:'moved',at:'2026-11-01T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[row]);let calls=0;
 const run=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>{calls++;return answer(row);}});
 assert.equal(run.completed,1);assert.equal(calls,1);const facts=query.rows('claims').filter(f=>f.attribute==='lives-in');assert.equal(facts.length,2);assert.equal(facts.find(f=>f.value==='Kiel').valid_to,'2026-11-01','new routine evidence still ends a fact filed by the routine');assert.equal(facts.find(f=>f.value==='Hamburg').evidence_quote,row.text);
 await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>{calls++;return answer(row);}});assert.equal(calls,1,'a consumed archive row is never sent again');
});

test('the daily memory does not end a fact the person entered',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query);domains.writeFact({label:'Home city',value:'Kiel',valid_from:'2026-01-01'});
 const before=query.rows('claims').find(fact=>fact.value==='Kiel'),row={id:'typed-value',at:'2026-11-01T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[row]);
 await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>answer(row)});
 const facts=query.rows('claims').filter(fact=>fact.attribute==='lives-in'),typed=facts.find(fact=>fact.value==='Kiel');
 assert.equal(facts.length,2);assert.equal(typed.valid_to,null);assert.equal(typed.origin,'user_manual');assert.equal(typed._hash,before._hash);assert.equal(facts.find(fact=>fact.value==='Hamburg').origin,'remember-what-you-said');
});

test('concurrent daily-memory runs submit one archive piece once',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),nb={store,query,domains:new Domains(query)},row={id:'once',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[row]);let calls=0,entered,release;const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve),model=async()=>{calls++;entered();await gate;return answer(row);};
 const first=rememberWhatYouSaid({root,...nb,now,model});await started;const second=rememberWhatYouSaid({root,...nb,now,model});await new Promise(resolve=>setTimeout(resolve,30));assert.equal(calls,1,'the waiting run has not sent the same private message');release();const [one,two]=await Promise.all([first,second]);assert.equal(calls,1);assert.equal(one.completed+two.completed,1);
});

test('an interrupted notebook event recovers every participant before consuming its receipt',async t=>{
 const root=workspace(t),row={id:'event-recovery',at:'2026-11-02T12:00:00Z',text:'Alex and the project launched today'},reply={people:[{id:'alex',name:'Alex'}],things:[{id:'project',name:'Project'}],events:[{what:'Alex and the project launched',day:'2026-11-02',participants:[{kind:'new-person',id:'alex'},{kind:'new-thing',id:'project'}],citation:{id:'event-recovery',quote:'Alex and the project launched today'}}]};archive(root,[row]);const store=new Store(root),query=new QueryService(store),domains=new Domains(query);let calls=0;store.failAfter=3;
 const interrupted=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>{calls++;return reply;}});assert.equal(interrupted.completed,0);assert.equal(interrupted.failed,1);assert.equal(fs.readdirSync(path.join(root,'routines','remember-what-you-said','pending')).length,1,'the receipt remains pending after its moment is written');
 store.failAfter=null;const recoveredStore=new Store(root),recoveredQuery=new QueryService(recoveredStore),recoveredDomains=new Domains(recoveredQuery);const recovered=await rememberWhatYouSaid({root,store:recoveredStore,query:recoveredQuery,domains:recoveredDomains,notebook:true,now,model:async()=>{calls++;return reply;}});assert.equal(recovered.completed,1);assert.equal(calls,1,'receipt recovery does not send the archive piece again');assert.equal(recoveredQuery.rows('moments').length,1);assert.equal(recoveredQuery.rows('moment_participants').length,1);assert.equal(recoveredQuery.rows('moment_entities').length,1);
});

test('invalid quotes and machine prompts are refused without filing them',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query);const human={id:'human',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November'},machine={id:'machine',at:'2026-11-02T13:00:00Z',text:'[CRON RUN] never send this'};archive(root,[human,machine]);
 const result=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>({facts:[{subject:self,kind:'home-city',value:'Hamburg',date:'2026-11-01',citation:{id:'human',quote:'not in the message'}}]})});
 assert.equal(result.completed,1);assert.equal(query.rows('claims').length,0);const state=JSON.parse(fs.readFileSync(path.join(root,'routines','remember-what-you-said','state.json')));assert.ok(state.consumed.includes('machine'));assert.ok(state.consumed.includes('human'));
});

test('the daily memory refuses credential fields and impossible dates without retaining credentials',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),ordinary='I moved to Hamburg on 1 November',secret='My password is swordfish',key='My key is swordfish, for the front door',spellings=['api_key','apikey','private_key','privatekey'],credentialFacts=spellings.map(kind=>{const quote=`My ${kind} is swordfish`;return {subject:'self',kind,value:'swordfish',date:'2026-11-02',citation:{id:'private',quote}};}),row={id:'private',at:'2026-11-02T12:00:00Z',text:[ordinary,secret,key,...credentialFacts.map(({citation})=>citation.quote)].join('. ')+'.'};archive(root,[row]);
 const result=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>({people:[{id:'person-key',name:'Key'}],things:[{id:'thing-key',name:'Key'}],facts:[{subject:self,kind:'password',value:'swordfish',date:'2026-11-02',citation:{id:row.id,quote:ordinary}},{subject:self,kind:'home-city',value:'api key',date:'2026-11-02',citation:{id:row.id,quote:ordinary}},{subject:self,kind:'home-city',value:'key',date:'2026-11-02',citation:{id:row.id,quote:ordinary}},{subject:self,kind:'key',value:'swordfish',date:'2026-11-02',citation:{id:row.id,quote:key}},{subject:self,kind:'home-city',value:'Hamburg',date:'2026-11-02',citation:{id:row.id,quote:secret}},{subject:self,kind:'home-city',value:'Hamburg',date:'2026-02-31',citation:{id:row.id,quote:ordinary}},...credentialFacts.map(item=>({...item,subject:self}))],events:[{what:'Updated my password',day:'2026-11-02',participants:[],citation:{id:row.id,quote:ordinary}},{what:'My key is swordfish',day:'2026-11-02',participants:[{kind:'new-person',id:'person-key'}],citation:{id:row.id,quote:key}},{what:'Moved to Hamburg',day:'2026-11-02',participants:[],citation:{id:row.id,quote:secret}},{what:'Moved to Hamburg',day:'2026-02-31',participants:[],citation:{id:row.id,quote:ordinary}}]})});
 assert.equal(result.completed,1);assert.equal(query.rows('claims').length,0);assert.equal(query.rows('moments').length,0);const receipt=fs.readFileSync(path.join(root,'routines','remember-what-you-said','runs','2026-11-07',fs.readdirSync(path.join(root,'routines','remember-what-you-said','runs','2026-11-07'))[0]),'utf8');assert.doesNotMatch(receipt,/swordfish|password|api key|My key|api_key|apikey|private_key|privatekey/);
});

test('the daily memory refuses relabeled credentials and employer names from their cited source context',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),row={id:'relabeled-private',at:'2026-11-02T12:00:00Z',text:'My password is swordfish. My employer is Acme.'};archive(root,[row]);
 const result=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>({facts:[{subject:self,kind:'home-city',value:'swordfish',date:'2026-11-02',citation:{id:row.id,quote:'swordfish'}},{subject:self,kind:'home-city',value:'Acme',date:'2026-11-02',citation:{id:row.id,quote:'Acme'}}]})});
 assert.equal(result.completed,1);assert.equal(query.rows('claims').length,0);const receipt=fs.readFileSync(path.join(root,'routines','remember-what-you-said','runs','2026-11-07',fs.readdirSync(path.join(root,'routines','remember-what-you-said','runs','2026-11-07'))[0]),'utf8');assert.doesNotMatch(receipt,/swordfish|Acme|password|employer/);
});

test('the daily memory refuses citations spanning private sentence punctuation',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),row={id:'spanning-private',at:'2026-11-02T12:00:00Z',text:'My password is swordfish. I moved to Hamburg on 1 November.'},citation={id:'spanning-private',quote:'swordfish. I moved to Hamburg on 1 November'};archive(root,[row]);
 const result=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>({facts:[{subject:self,kind:'home-city',value:'Hamburg',date:'2026-11-01',citation}],events:[{what:'Moved to Hamburg',day:'2026-11-01',participants:[],citation}]})});
 assert.equal(result.completed,1);assert.equal(query.rows('claims').length,0);assert.equal(query.rows('moments').length,0);const receipt=fs.readFileSync(path.join(root,'routines','remember-what-you-said','runs','2026-11-07',fs.readdirSync(path.join(root,'routines','remember-what-you-said','runs','2026-11-07'))[0]),'utf8');assert.doesNotMatch(receipt,/swordfish|password|Hamburg/);
});

test('the daily memory preserves likely confidence in notebook claims',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),row={id:'likely',at:'2026-11-02T12:00:00Z',text:'I may have moved to Hamburg on 1 November'};archive(root,[row]);
 await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>({facts:[{subject:self,kind:'home-city',value:'Hamburg',date:'2026-11-01',confidence:'likely',citation:{id:row.id,quote:row.text}}]})});
 assert.equal(query.rows('claims').find(claim=>claim.value==='Hamburg').confidence,'likely');
});

test('the daily memory resolves subjects by typed IDs, not matching display names',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),row={id:'same-name',at:'2026-11-02T12:00:00Z',text:'My cat Robin moved to Hamburg'};store.save('contacts',{id:'person-robin',name:'Robin'});store.save('entities',{id:'thing-robin',name:'Robin'});archive(root,[row]);
 await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>({facts:[{subject:{kind:'entity',id:'thing-robin'},kind:'home-city',value:'Hamburg',citation:{id:row.id,quote:row.text}}],events:[{what:'Robin moved to Hamburg',day:'2026-11-02',participants:[{kind:'entity',id:'thing-robin'}],citation:{id:row.id,quote:row.text}}]})});
 const claim=query.rows('claims').find(item=>item.value==='Hamburg');assert.equal(claim.subject_type,'entity');assert.equal(claim.subject_id,'thing-robin');assert.equal(query.rows('moment_entities')[0].entity_id,'thing-robin');assert.equal(query.rows('moment_participants').length,0);
});

test('the first run sends only the seven-day archive window',async t=>{
 const root=workspace(t),old={id:'old',at:'2026-10-31T12:00:00Z',text:'I moved to Oldtown on 31 October'},current={id:'current',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[old,current]);let request;
 await rememberWhatYouSaid({root,now,model:async input=>{request=JSON.parse(input.prompt);return answer(current);}});
 assert.deepEqual(request.messages.map(message=>message.id),['current']);
});

test('the daily memory sends ordered archive pieces no larger than 40,000 bytes',async t=>{
 const root=workspace(t),rows=Array.from({length:16},(_,index)=>({id:'piece-'+String(index).padStart(2,'0'),at:'2026-11-02T12:'+String(index).padStart(2,'0')+':00Z',text:'I recorded item '+index+' '+'.'.repeat(2900)}));archive(root,rows);const requests=[];
 await rememberWhatYouSaid({root,now,model:async input=>{const request=JSON.parse(input.prompt);requests.push(request.messages);return {facts:[],events:[]};}});
 assert.ok(requests.length>1);assert.ok(requests.every(messages=>Buffer.byteLength(JSON.stringify(messages))<=40000));assert.deepEqual(requests.flat().map(message=>message.id),rows.map(row=>row.id));
});

test('the daily memory matches every machine-banner form the archive collector rejects',()=>{
 const cases=[['[WORK ORDER from the company] do this',true],['[CONTEXT COMPACTION - REFERENCE ONLY] context',true],['[IMPORTANT: scheduled work] context',true],['[ABC] scheduled work',true],['[AB] a message the person typed',false],['[CRON RUN] scheduled work',true],['[Cron delivery: morning-brief] brief',true],['[Webhook delivery: mc-notice] notice',true],['[Sam] a message the person typed',false],['[Replying to: "x"] a message the person typed',false],['[cron delivery: lower case] a message the person typed',false],['[Cron deliveries: ordinary words] a message the person typed',false],['a prefix [CRON RUN] a message the person typed',false]];
 const script=`import importlib.machinery, importlib.util, json, sys
loader=importlib.machinery.SourceFileLoader('collector',sys.argv[1])
spec=importlib.util.spec_from_loader(loader.name,loader)
collector=importlib.util.module_from_spec(spec)
loader.exec_module(collector)
print(json.dumps([bool(collector.MACHINE_BANNER.match(text)) for text in json.load(sys.stdin)]))`;
 const collector=spawnSync(process.env.PYTHON||'python3',['-c',script,fileURLToPath(new URL('../../tools/mc-prompt-archive',import.meta.url))],{input:JSON.stringify(cases.map(([text])=>text)),encoding:'utf8'});assert.equal(collector.status,0,collector.stderr);assert.deepEqual(JSON.parse(collector.stdout),cases.map(([,machine])=>machine));
 for(const [index,[text,machine]] of cases.entries())assert.equal(qualifiesMessage({id:'banner-'+index,at:'2026-11-02T12:00:00Z',text}).reason==='machine-prompt',machine,text);
});

test('a failed model piece remains eligible for the next night',async t=>{
 const root=workspace(t),row={id:'retry',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[row]);let calls=0;
 const failed=await rememberWhatYouSaid({root,now,model:async()=>{calls++;throw Error('offline');}});assert.equal(failed.failed,1);assert.equal(calls,3);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'routines','remember-what-you-said','state.json'))).consumed,[]);
 const store=new Store(root),query=new QueryService(store),done=await rememberWhatYouSaid({root,store,query,domains:new Domains(query),now,model:async()=>answer(row)});assert.equal(done.completed,1);assert.equal(query.rows('claims').length,1);
});

test('a refused deadline leaves its prepared piece unread and recovery does not ask the model again',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),row={id:'done',at:'2026-11-02T12:00:00Z',text:'I filed the tax return today; keep this private detail out of the receipt'};archive(root,[row]);
 const reply={facts:[{subject:self,kind:'home-city',value:'Hamburg',date:'2026-11-02',citation:{id:'done',quote:'I filed the tax return today'}}],events:[{what:'Filed the tax return',day:'2026-11-02',participants:[],deadline_id:'tax',deadline_complete:true,citation:{id:'done',quote:'I filed the tax return today'}}]};let calls=0;
 const first=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,deadlines:[{slug:'tax',title:'Tax return',doneWhen:'I filed the tax return today'}],model:async()=>{calls++;return reply;},due:async()=>false});
 assert.equal(first.completed,0);assert.equal(query.rows('claims').length,0);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'routines','remember-what-you-said','state.json'))).consumed,[]);
 assert.doesNotMatch(fs.readFileSync(path.join(root,'routines','remember-what-you-said','pending',fs.readdirSync(path.join(root,'routines','remember-what-you-said','pending'))[0]),'utf8'),/private detail/,'the pending receipt retains IDs and quotes only');
 const second=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,deadlines:[{slug:'tax',title:'Tax return',doneWhen:'I filed the tax return today'}],model:async()=>{calls++;return reply;},due:async()=>true});
 assert.equal(second.completed,1);assert.equal(calls,1);assert.equal(query.rows('claims').length,1);
});

test('a later deadline refusal leaves every selected piece unconsumed until recovery',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),rows=Array.from({length:16},(_,index)=>({id:'deadline-piece-'+String(index).padStart(2,'0'),at:'2026-11-02T12:'+String(index).padStart(2,'0')+':00Z',text:index===15?'I filed the tax return today. '+'.'.repeat(2870):'I recorded item '+index+' '+'.'.repeat(2900)}));archive(root,rows);let calls=0,dueCalls=0;
 const model=async input=>{calls++;const ids=JSON.parse(input.prompt).messages.map(message=>message.id);return ids.includes(rows[15].id)?{events:[{what:'Filed the tax return',day:'2026-11-02',participants:[],deadline_id:'tax',deadline_complete:true,citation:{id:rows[15].id,quote:'I filed the tax return today'}}]}:{facts:[],events:[]};};
 const deadline={slug:'tax',title:'Tax return',doneWhen:'I filed the tax return today'},first=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,deadlines:[deadline],model,due:async()=>{dueCalls++;return false;}});
 assert.equal(first.completed,1);assert.equal(first.failed,1);assert.equal(calls,2);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'routines','remember-what-you-said','state.json'))).consumed,[]);
 const second=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,deadlines:[deadline],model,due:async()=>{dueCalls++;return true;}});
 assert.equal(second.completed,2);assert.equal(calls,2,'recovery uses both prepared receipts');assert.equal(dueCalls,2);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'routines','remember-what-you-said','state.json'))).consumed.sort(),rows.map(row=>row.id).sort());
});

test('a malformed persisted plan is never passed to daily-memory recovery',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),row={id:'malformed-recovery',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November'},piece=archivePieces([{...row,ok:true}])[0];archive(root,[row]);const pending=path.join(root,'routines','remember-what-you-said','pending');fs.mkdirSync(pending,{recursive:true});fs.writeFileSync(path.join(pending,piece.id+'.json'),JSON.stringify({id:piece.id,message_ids:[row.id],plan:{people:[],things:[],effects:[{type:'fact'}]}}));
 await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>answer(row)});
 assert.equal(query.rows('claims').length,1);assert.throws(()=>domains.writeDailyMemory({people:[],things:[],effects:[{type:'fact'}]}),/invalid plan/);
});

test('a message read before a refused deadline is not sent again when a newer message arrives',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),first={id:'read-a',at:'2026-11-02T12:00:00Z',text:'I filed the tax return today. As promised.'},second={id:'read-b',at:'2026-11-03T12:00:00Z',text:'I moved to Hamburg on 1 November'},sent=[];
 const deadline={slug:'tax',title:'Tax return',doneWhen:'I filed the tax return today'},model=async input=>{const ids=JSON.parse(input.prompt).messages.map(message=>message.id);sent.push(ids);return ids.includes('read-a')&&!sent.some((_,index)=>index>0)?{events:[{what:'Filed the tax return',day:'2026-11-02',participants:[],deadline_id:'tax',deadline_complete:true,citation:{id:'read-a',quote:'I filed the tax return today'}}]}:{events:[]};};
 archive(root,[first]);const refused=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,deadlines:[deadline],model,due:async()=>false});assert.equal(refused.completed,0);
 archive(root,[first,second]);const later=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,deadlines:[deadline],model,due:async()=>true});
 assert.deepEqual(sent,[['read-a'],['read-b']],'the recovered message goes to the AI once, and only the new one is sent');assert.equal(later.completed,2);
});

test('a world file the starter formats allow is read the way it was written',()=>{
 const text='---\nsubject: me\nattribute: lives-in\nvalue: "you" said it\nnickname: *Bear*\nproject: [draft] memoir\npriority: #1 priority\nowner: null\naliases: [Peter, "Pete"]\n---\nbody\n',{fields,body}=frontMatter(text);
 assert.deepEqual({value:fields.value,nickname:fields.nickname,project:fields.project,priority:fields.priority,owner:fields.owner,aliases:fields.aliases,body},{value:'"you" said it',nickname:'*Bear*',project:'[draft] memoir',priority:'#1 priority',owner:'',aliases:["Peter","Pete"],body:'body'});
});

test('an impossible model date refuses that item and files the rest',async t=>{
 const root=workspace(t),row={id:'dates',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[row]);
 const good=answer(row).facts[0],bad={...good,kind:'work-city',value:'Berlin',date:'2026-13-01'};
 const store=new Store(root),query=new QueryService(store),result=await rememberWhatYouSaid({root,store,query,domains:new Domains(query),now,model:async()=>({facts:[bad,good]})});
 assert.equal(result.completed,1);assert.equal(result.failed,0);assert.equal(query.rows('claims').length,1);
 const logs=fs.readdirSync(path.join(root,'routines','remember-what-you-said','runs','2026-11-07')).map(n=>fs.readFileSync(path.join(root,'routines','remember-what-you-said','runs','2026-11-07',n),'utf8')).join('');assert.match(logs,/private-or-invalid/);
});

test('messages of an applied receipt whose deadline piece was refused are not sent again',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),rows=Array.from({length:16},(_,index)=>({id:'p-'+String(index).padStart(2,'0'),at:'2026-11-02T12:'+String(index).padStart(2,'0')+':00Z',text:index===15?'I filed the tax return today. '+'.'.repeat(2870):'I recorded item '+index+' '+'.'.repeat(2900)}));archive(root,rows);const sent=[];
 const model=async input=>{const ids=JSON.parse(input.prompt).messages.map(m=>m.id);sent.push(ids);return ids.includes('p-15')?{events:[{what:'Filed the tax return',day:'2026-11-02',participants:[],deadline_id:'tax',deadline_complete:true,citation:{id:'p-15',quote:'I filed the tax return today'}}]}:{events:[]};};
 const deadline={slug:'tax',title:'Tax return',doneWhen:'I filed the tax return today'},go=due=>rememberWhatYouSaid({root,store,query,domains,notebook:true,now,deadlines:[deadline],model,due});
 await go(async()=>false);const earlier=sent.length;
 archive(root,[...rows,{id:'p-new',at:'2026-11-03T12:00:00Z',text:'A new note today'}]);await go(async()=>true);
 assert.deepEqual(sent.slice(earlier),[['p-new']]);
});

test('the request names a doctor as a fixed fact, so "my new doctor is" becomes a dated fact',t=>{
 const root=workspace(t),request=modelRequest({messages:[{id:'doctor-1',at:'2026-11-01T12:00:00Z',text:'my new doctor is Dr. Lang'}],query:null,root});
 assert.ok(JSON.parse(request.prompt).fixed_fact_names.some(line=>line.startsWith('doctor:')),'a doctor is one of the fixed fact names');
 assert.match(request.system,/who their doctor is\) is a fact dated from that day/);
});

test('without a notebook a fact is not filed and its message stays unread',async t=>{
 const root=workspace(t),row={id:'bare',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[row]);
 const result=await rememberWhatYouSaid({root,now,model:async()=>answer(row)});
 assert.equal(result.completed,0);assert.equal(result.failed,1);assert.ok(!fs.existsSync(path.join(root,'world')));
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'routines','remember-what-you-said','state.json'))).consumed,[]);
});

test('the daily memory still sends only id, time, own day and the person\'s own words when a row also holds the assistant\'s answer (#1647)',async t=>{
 const root=workspace(t),row={id:'with-answer',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November',answer:'Congratulations, Hamburg is lovely. I will remember the move.'};archive(root,[row]);let request,raw;
 await rememberWhatYouSaid({root,now,model:async input=>{raw=input.prompt;request=JSON.parse(input.prompt);return answer(row);}});
 assert.deepEqual(request.messages,[{id:'with-answer',at:'2026-11-02T12:00:00Z',day:'2026-11-02',time:'12:00',text:'I moved to Hamburg on 1 November'}]);
 assert.ok(!raw.includes('Congratulations'),'the assistant\'s answer never reaches the memory request');
});

// #1656: a notebook with more known facts than one model request can carry.
const bulkFacts=(domains,count,{pad=12000,word='filler'}={})=>{for(let i=0;i<count;i++)domains.writeFact({label:'Note '+i,value:word+' '+i+' '+'x'.repeat(pad),valid_from:'2026-01-01'});};
const limit=256000;

test('a notebook over the model limit still has its messages read, and every request fits the limit (#1656)',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query);bulkFacts(domains,30);
 const row={id:'moved',at:'2026-11-01T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[row]);const sizes=[];
 const run=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async input=>{sizes.push([Buffer.byteLength(input.system),Buffer.byteLength(input.prompt)]);return answer(row);}});
 assert.ok(sizes.length>0&&sizes.every(([system,prompt])=>system<limit&&prompt<limit),'system and prompt stay under the model command limit');
 assert.equal(run.completed,1);assert.equal(run.success,true);assert.equal(query.rows('claims').filter(f=>f.value==='Hamburg').length,1,'the fact is remembered');
 const {modelInput}=await import('../core/addon-model.mjs');assert.doesNotThrow(()=>modelInput({system:'s',prompt:'p'.repeat(limit)}));
});

test('facts about names in the messages stay in the prompt when others are left out (#1656)',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query);bulkFacts(domains,30);domains.writeFact({label:'Pet',value:'Biscuit',valid_from:'2026-01-01'});
 const messages=[{id:'m',at:'2026-11-01T12:00:00Z',text:'Biscuit went to the vet today'}];
 const request=modelRequest({messages,query,root});assert.ok(Buffer.byteLength(request.prompt)<limit);const known=JSON.parse(request.prompt).known;assert.ok(known.facts.some(f=>f.value.includes('Biscuit')),'a fact whose value appears in a message is kept');assert.equal(known.partial,true);
});

test('a fact left out of the prompt is still known and is not saved a second time (#1656)',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query);store.save('contacts',{id:'person-anna',name:'Anna Berg'});store.save('contacts',{id:'person-bo',name:'Bo Lund'});
 const about=(id,fields)=>domains.writeFact({subject_type:'contact',subject_id:id,contact_id:id,valid_from:'2026-01-01',...fields});
 about('person-bo',{label:'Home city',attribute:'home-city',value:'Kiel'});for(let i=0;i<30;i++)about('person-anna',{label:'Note '+i,attribute:'note-'+i,value:'note '+i+' '+'x'.repeat(12000)});
 const row={id:'again',at:'2026-11-01T12:00:00Z',text:'Anna Berg says Bo now lives up north'};archive(root,[row]);let prompt;
 const before=query.rows('claims').length,again={facts:[{subject:{kind:'contact',id:'person-bo'},kind:'home-city',value:'Kiel',date:'2026-11-01',one_or_many:'one',confidence:'certain',citation:{id:row.id,quote:row.text}}]};
 const run=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async input=>{prompt=input.prompt;return again;}});
 assert.ok(!JSON.parse(prompt).known.facts.some(f=>f.value==='Kiel'),'the existing fact really was left out of the request');
 assert.equal(run.completed,1);assert.equal(query.rows('claims').length,before,'no second copy of it');
});

test('a backlog is worked off oldest first over several nights, each message read once (#1656)',async t=>{
 const root=workspace(t),start=Date.parse('2026-11-04T00:00:00Z');
 const rows=Array.from({length:560},(_,i)=>({id:'b-'+String(i).padStart(3,'0'),at:new Date(start+i*1000).toISOString(),text:'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);
 const seen=[];const model=async input=>{seen.push(...JSON.parse(input.prompt).messages.map(m=>m.id));return {facts:[],events:[]};};
 const first=await rememberWhatYouSaid({root,now,model});
 assert.equal(first.completed,10);assert.ok(first.deferred>0);assert.equal(first.success,true,'pieces left on purpose are not a failed run');assert.equal(first.failed,0);
 let nights=1;for(let last=first;last.deferred>0&&nights<10;nights++)last=await rememberWhatYouSaid({root,now,model});
 assert.ok(nights>=3&&nights<=6,'a 40-piece backlog takes a few nights, took '+nights);
 assert.deepEqual(seen,rows.map(r=>r.id),'oldest first, nothing twice, nothing lost');
});

test('a normal day is never cut by the nightly limit (#1656)',async t=>{
 const root=workspace(t),rows=Array.from({length:6},(_,i)=>({id:'d'+i,at:'2026-11-06T0'+i+':00:00Z',text:'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);
 const run=await rememberWhatYouSaid({root,now,model:async()=>({facts:[],events:[]})});assert.equal(run.deferred,0);assert.equal(run.failed,0);
});

test('when every piece fails the run says why (#1656)',async t=>{
 const root=workspace(t),row={id:'why',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[row]);
 const failed=await rememberWhatYouSaid({root,now,model:async()=>{throw Error('offline');}});assert.equal(failed.success,false);assert.equal(failed.reason,'model-failed');
 const junk=await rememberWhatYouSaid({root,now,model:async()=>'not json'});assert.equal(junk.reason,'unusable-answer');
});

test('a first name in a message finds the person, so no second person is made (#1656)',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query);store.save('contacts',{id:'person-anna',name:'Anna Berg'});
 for(let i=0;i<5;i++)store.save('contacts',{id:'person-x'+i,name:'Person Number'+i});
 bulkFacts(domains,30);const row={id:'kiel',at:'2026-11-01T12:00:00Z',text:'Anna moved to Kiel'};archive(root,[row]);let known;
 const people=query.rows('contacts').length;
 const run=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async input=>{known=JSON.parse(input.prompt).known;const anna=known.people.find(p=>/^Anna/.test(p.name));
  return anna?{facts:[{subject:{kind:'contact',id:anna.id},kind:'home-city',value:'Kiel',date:'2026-11-01',one_or_many:'one',confidence:'certain',citation:{id:row.id,quote:row.text}}]}:{people:[{id:'new-anna',name:'Anna'}],facts:[{subject:{kind:'new-person',id:'new-anna'},kind:'home-city',value:'Kiel',date:'2026-11-01',citation:{id:row.id,quote:row.text}}]};}});
 assert.equal(known.partial,true);assert.ok(known.people.some(p=>p.name==='Anna Berg'));assert.equal(run.completed,1);assert.equal(query.rows('contacts').length,people,'no second Anna');
});

test('the person\'s own fact whose value or kind appears in the messages is kept (#1656)',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query);
 domains.writeFact({label:'Tea favourite',attribute:'tea-favourite',value:'oolong',valid_from:'2026-01-01'});domains.writeFact({label:'Pet food',attribute:'pet-food',value:'salmon',valid_from:'2026-01-01'});bulkFacts(domains,30);
 const known=text=>JSON.parse(modelRequest({messages:[{id:'m',at:'2026-11-01T12:00:00Z',text}],query,root}).prompt).known;
 assert.ok(known('I only drink oolong now').facts.some(f=>f.value==='oolong'),'by value');
 assert.ok(known('My favourite tea changed').facts.some(f=>f.value==='oolong'),'by kind words');
 assert.ok(!known('Nothing about drinks today').facts.some(f=>f.value==='salmon'),'an unrelated own fact is not forced in');
});

test('pieces that fail every night are tried last, so the others are still read (#1656)',async t=>{
 const root=workspace(t),start=Date.parse('2026-11-04T00:00:00Z'),at=i=>new Date(start+i*1000).toISOString();
 const rows=Array.from({length:15*14},(_,i)=>({id:(i<12*14?'bad-':'ok-')+String(i).padStart(3,'0'),at:at(i),text:'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);
 const read=[];const model=async input=>{const ids=JSON.parse(input.prompt).messages.map(m=>m.id);if(ids[0].startsWith('bad'))return 'not json';read.push(...ids);return {facts:[],events:[]};};
 const one=await rememberWhatYouSaid({root,now,model});assert.equal(one.failed,10);assert.equal(read.length,0);
 const two=await rememberWhatYouSaid({root,now,model});assert.ok(read.length>0,'new messages are read on the second night although ten pieces failed on the first');
 assert.ok(read.every(id=>id.startsWith('ok-')));
});

test('no new piece starts when the time left would not cover one more (#1656)',async t=>{
 const root=workspace(t),start=Date.parse('2026-11-04T00:00:00Z');
 const rows=Array.from({length:5*14},(_,i)=>({id:'t-'+String(i).padStart(3,'0'),at:new Date(start+i*1000).toISOString(),text:'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);
 let clock=0,asked=0;const run=await rememberWhatYouSaid({root,now,clock:()=>clock,budgetMs:900000-30000,model:async()=>{asked++;clock+=200000;return {facts:[],events:[]};}});
 assert.ok(asked>=2&&asked<5,'asked '+asked);assert.equal(run.completed,asked);assert.ok(run.deferred>0);assert.equal(run.success,true);
});

test('a night without the AI leaves the pieces in their order, and a piece that fails beside answered ones goes last (#1656)',async t=>{
 const root=workspace(t),start=Date.parse('2026-11-04T00:00:00Z'),at=i=>new Date(start+i*1000).toISOString();
 const rows=Array.from({length:3*14},(_,i)=>({id:'p-'+String(i).padStart(3,'0'),at:at(i),text:'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);const order=[];
 await rememberWhatYouSaid({root,now,model:async()=>{throw Error('offline');}});
 assert.ok(!fs.existsSync(path.join(root,'routines','remember-what-you-said','failures.json'))||Object.keys(JSON.parse(fs.readFileSync(path.join(root,'routines','remember-what-you-said','failures.json')))).length===0,'no failure was held against a piece');
 const second=async input=>{const ids=JSON.parse(input.prompt).messages.map(m=>m.id);order.push(ids[0]);if(ids[0]==='p-000')throw Error('this one fails');return {facts:[],events:[]};};
 await rememberWhatYouSaid({root,now,model:second});assert.equal(order[0],'p-000','still first, oldest first');
 assert.ok(Object.keys(JSON.parse(fs.readFileSync(path.join(root,'routines','remember-what-you-said','failures.json')))).length>=1,'it failed while others were answered');
 order.length=0;await rememberWhatYouSaid({root,now,model:second});assert.equal(order.at(-1),'p-000','now it goes last');
});

test('a failures file that is not an object is read as empty (#1656)',async t=>{
 const root=workspace(t),row={id:'f',at:'2026-11-02T12:00:00Z',text:'I moved to Hamburg on 1 November'};archive(root,[row]);
 for(const text of ['null','7','[1]']){fs.mkdirSync(path.join(root,'routines','remember-what-you-said'),{recursive:true});fs.writeFileSync(path.join(root,'routines','remember-what-you-said','failures.json'),text);
  const run=await rememberWhatYouSaid({root,now,model:async()=>({facts:[],events:[]})});assert.equal(run.failed,0,text);fs.rmSync(path.join(root,'routines','remember-what-you-said','state.json'),{force:true});}
});

test('a failure is on disk the moment it happens (#1656)',async t=>{
 const root=workspace(t),rows=Array.from({length:28},(_,i)=>({id:(i<14?'a-':'b-')+i,at:new Date(Date.parse('2026-11-04T00:00:00Z')+i*1000).toISOString(),text:'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);
 // the first piece is unusable; the run is "stopped" by the second request, which looks at the disk
 let seen;const run=rememberWhatYouSaid({root,now,model:async input=>{const id=JSON.parse(input.prompt).messages[0].id;if(id==='a-0')return 'not json';seen=fs.readFileSync(path.join(root,'routines','remember-what-you-said','failures.json'),'utf8');return {facts:[],events:[]};}});
 await run;assert.ok(seen&&Object.keys(JSON.parse(seen)).length===1);
});

test('the clock of the whole run counts, and the time a request takes to build counts for the next piece (#1656)',async t=>{
 const root=workspace(t),start=Date.parse('2026-11-04T00:00:00Z');
 const rows=Array.from({length:4*14},(_,i)=>({id:'c-'+String(i).padStart(3,'0'),at:new Date(start+i*1000).toISOString(),text:'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);
 let asked=0;const late=await rememberWhatYouSaid({root,now,startedAt:-600000,clock:()=>0,budgetMs:900000-30000,model:async()=>{asked++;return {facts:[],events:[]};}});
 assert.equal(asked,0,'a run that began ten minutes before it reached the pieces has no time for one');assert.ok(late.deferred>0);
 let ticks=0;asked=0;const slow=await rememberWhatYouSaid({root,now,clock:()=>ticks+=60000,budgetMs:900000-30000,model:async()=>{asked++;return {facts:[],events:[]};}});
 assert.ok(asked<4,'reading time is part of what a piece needs, asked '+asked);
});

test('one piece reads the notebook a small fixed number of times however many events it holds (#1656)',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query);
 for(let i=0;i<300;i++)store.save('moments',{id:'ev'+i,title:'Event number '+i,happened_at:'2026-10-'+String(1+i%28).padStart(2,'0')+'T10:00:00Z'});
 const row={id:'ev',at:'2026-11-01T12:00:00Z',text:'I went swimming on 1 November'};archive(root,[row]);
 const reply={events:[{what:'Went swimming',day:'2026-11-01',participants:[{kind:'self'}],citation:{id:row.id,quote:row.text}}]};
 const before=store.reads||0;const run=await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,model:async()=>reply});
 const reads=(store.reads||0)-before;assert.equal(run.completed,1);assert.ok(query.rows('moments').some(m=>m.title==='Went swimming'||m.description==='Went swimming'),'what this run wrote is there');
 assert.ok(reads<=8,'full reads of the notebook: '+reads);
});

test('pieces that time out are held against at once, and the pieces behind them are read on the second night (#1656)',async t=>{
 const root=workspace(t),start=Date.parse('2026-11-04T00:00:00Z'),at=i=>new Date(start+i*1000).toISOString();
 const rows=Array.from({length:15*14},(_,i)=>({id:(i<12*14?'slow-':'ok-')+String(i).padStart(3,'0'),at:at(i),text:'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);
 const read=[];const model=async input=>{const ids=JSON.parse(input.prompt).messages.map(m=>m.id);if(ids[0].startsWith('slow'))throw Object.assign(Error('model failed'),{code:'timeout'});read.push(...ids);return {facts:[],events:[]};};
 const one=await rememberWhatYouSaid({root,now,model});assert.equal(one.failed,10);assert.equal(one.reason,'timed-out');
 const file=path.join(root,'routines','remember-what-you-said','failures.json');assert.equal(Object.keys(JSON.parse(fs.readFileSync(file))).length,10,'written at once');
 await rememberWhatYouSaid({root,now,model});assert.ok(read.length>0&&read.every(id=>id.startsWith('ok-')),'the pieces behind them are read on the second night');
});

test('a quick failure waits for proof that the AI answers, and an unusable answer is that proof (#1656)',async t=>{
 const root=workspace(t),start=Date.parse('2026-11-04T00:00:00Z');
 const rows=Array.from({length:28},(_,i)=>({id:'q-'+String(i).padStart(3,'0'),at:new Date(start+i*1000).toISOString(),text:'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);
 const file=path.join(root,'routines','remember-what-you-said','failures.json');
 await rememberWhatYouSaid({root,now,model:async()=>{throw Error('offline');}});assert.ok(!fs.existsSync(file)||Object.keys(JSON.parse(fs.readFileSync(file))).length===0);
 let n=0;await rememberWhatYouSaid({root,now,model:async()=>{if(n++<3)throw Error('offline');return 'not json';}});
 assert.equal(Object.keys(JSON.parse(fs.readFileSync(file))).length,3,'every piece is held against once an answer, even an unusable one, came back');
});

test('a refused deadline keeps the failure counts of pieces it did not reach (#1656)',async t=>{
 const root=workspace(t),store=new Store(root),query=new QueryService(store),domains=new Domains(query),start=Date.parse('2026-11-04T00:00:00Z');
 const rows=Array.from({length:28},(_,i)=>({id:'r-'+String(i).padStart(3,'0'),at:new Date(start+i*1000).toISOString(),text:i===0?'I filed the tax return today. '+'.'.repeat(2870):'I recorded item '+i+' '+'.'.repeat(2900)}));archive(root,rows);
 const folder=path.join(root,'routines','remember-what-you-said'),file=path.join(folder,'failures.json');
 fs.mkdirSync(folder,{recursive:true});const pieces=archivePieces(rows.map(r=>({...r,ok:true}))),second=pieces[1].id;fs.writeFileSync(file,JSON.stringify({[second]:2}));
 const model=async input=>{const ids=JSON.parse(input.prompt).messages.map(m=>m.id);return ids[0]==='r-000'?{events:[{what:'Filed the tax return',day:'2026-11-04',participants:[],deadline_id:'tax',deadline_complete:true,citation:{id:'r-000',quote:'I filed the tax return today'}}]}:{facts:[],events:[]};};
 await rememberWhatYouSaid({root,store,query,domains,notebook:true,now,deadlines:[{slug:'tax',title:'Tax',doneWhen:'I filed the tax return today'}],model,due:async()=>false});
 assert.equal(JSON.parse(fs.readFileSync(file))[second],2);
});

test('the run limit is one number in the program, the job and the Hermes wrapper (#1656)',()=>{
 const job=fs.readFileSync(fileURLToPath(new URL('../core/jobs/remember-job.mjs',import.meta.url)),'utf8'),py=fs.readFileSync(fileURLToPath(new URL('../core/routine-scripts/godspeed_routines.py',import.meta.url)),'utf8');
 assert.match(job,/timeoutMs:RUN_LIMIT_MS/);assert.match(py,new RegExp('c\\["memory_daily"\\]\\], c, environment\\(c, today\\(c\\)\\), timeout='+RUN_LIMIT_MS/1000+'\\)'));
 assert.ok(RUN_LIMIT_MS<45*60000&&RUN_LIMIT_MS<9000000,'below the notebook\'s job limit and Hermes\'s script limit');
});
