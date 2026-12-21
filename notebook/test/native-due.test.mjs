import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {Domains} from '../core/domains.mjs';import {remind} from '../core/deadline-reminders.mjs';
const fixture=()=>{const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-due-'))),query=new QueryService(store);return {store,query,domains:new Domains(query)};};
// The days are counted from today (UTC, as mc-due counts them). Until 13 October 2026 they were
// written out, and on that day the marker's day (2026-10-13) was no longer after today, so the stale
// list was rightly empty and the test failed: a day that has gone by stays in the calendar.
const dayFrom=n=>new Date(Date.parse(new Date().toISOString().slice(0,10)+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
test('installed obligation help and calendar bookkeeping share the canonical plan without calendar access',async()=>{
 const {store,domains}=fixture(),run=args=>domains.invoke('personal-operation',{type:'due-command',args});
 const from=dayFrom(-10),target=dayFrom(20),to=dayFrom(23),moved=dayFrom(21);
 assert.match((await run(['help'])).result,/mc-due/);
 await run(['add','fictional-marker','--title','Fictional inspection','--from',from,'--target',target,'--to',to,'--done-when','Inspection recorded','--cost','Fictional missed inspection']);
 assert.match((await run(['marker','--needed'])).result,new RegExp('fictional-marker\t'+target+'\t'+to));
 await run(['marker','fictional-marker','--set','fictional-event-id']);
 assert.equal((await run(['marker','--needed'])).result,'');
 await run(['target','fictional-marker',moved]);
 assert.match((await run(['marker','--needed'])).result,new RegExp('\t'+moved+'\t'));
 await run(['marker','fictional-marker','--set','fictional-new-event']);
 await run(['done','fictional-marker','--evidence','Fictional inspection recorded']);
 assert.match((await run(['marker','--stale'])).result,new RegExp('fictional-new-event\t'+moved));
 await run(['marker','fictional-marker','--clear']);
 assert.equal((await run(['marker','--stale'])).result,'');
 // The reminder is the file in due/, and since 30 October 2026 the notebook holds a copy of it as
 // a page of its own (core/due-copy.mjs): one page, with the file's own name on it.
 assert.deepEqual(store.list('deadlines').map(d=>d.native_slug),['fictional-marker']);
 await assert.rejects(run(['done','../../outside','--evidence','fictional']),/slug|inside/i);
 await assert.rejects(run(['marker','fictional-marker','--set','id\nTITLE: changed']),/single line/i);
});
test('the reminder itself is canonical, recurring closures keep evidence and a repeated reminder is quiet',async()=>{
 const {store,query,domains}=fixture(),today=new Date().toISOString().slice(0,10),command=message=>domains.invoke('conversation-chat',{message,conversation_id:'due-test',request_id:message});
 await command('/due add fictional --title "Fictional practice" --from '+today+' --to '+today+' --done-when "Practice recorded" --cost "Fictional missed practice" --repeats "every 7 days"');assert.equal(query.rows('deadlines').length,1);assert.deepEqual(store.list('deadlines').map(d=>d.native_slug),['fictional'],'the page copied out of the file, and the list still names the reminder once');
 assert.equal(remind({}, {store,query}).silent,false);assert.equal(remind({}, {store,query}).silent,true);
 const row=query.rows('deadlines')[0];await domains.invoke('personal-operation',{type:'obligation-complete',id:row.id,evidence:'Fictional diary records practice'});assert.ok(store.list('moments').some(m=>m.category==='obligation'&&m.evidence.includes('Fictional diary records practice')),'the closing is a moment on the timeline, with what shows it');assert.equal(query.rows('deadlines').length,1);assert.notEqual(query.rows('deadlines')[0].start_at,row.start_at);
 assert.throws(()=>query.execute({table:'deadlines',operation:'update',values:{status:'closed'},filters:[['eq','id',row.id]]}),/read-only/);
});
test('safe completion check rolls exactly once and does not reuse old proof for the next occurrence',async()=>{
 const {store,query,domains}=fixture(),note=store.save('notes',{title:'Fictional receipt',content:'Not ready'});
 const d=await domains.invoke('personal-operation',{type:'obligation-add',title:'Practice',start_at:'2020-01-01T00:00:00Z',due_at:'2020-01-02T00:00:00Z',recurrence:{days:7},completion_check:{type:'note-contains',note_id:note.id,text:'Practice complete'}});
 store.save('notes',{id:note.id,content:'Practice complete'});remind({}, {store,query});assert.equal(store.get('deadlines',d.id).status,'closed');assert.equal(store.list('deadlines').length,2);remind({}, {store,query});assert.equal(store.list('deadlines').length,2);
});
// 9 October 2026: an assistant wrote a deadline by hand (KIND:, TARGET-DATE:, no STRIP line) and the
// notebook showed it as closed. A due file the plan cannot be read from needs a look, by its file
// name, is said in the reminders, and is never rewritten.
test('a due file without readable dates needs a look and is never closed',()=>{
 const {store,query}=fixture(),file=path.join(store.root,'due','present.md');fs.mkdirSync(path.dirname(file),{recursive:true});
 const text='ID: present\nKIND: target (not costly deadline)\nTITLE: Fictional present, bought and wrapped\nTARGET-DATE: 2026-10-08\nSELF-CHECK: none\n';fs.writeFileSync(file,text);
 const [row]=query.rows('deadlines');
 assert.equal(row.status,'needs-a-look');assert.notEqual(row.status,'closed');
 assert.match(row.problem,/no STRIP line/);assert.equal(row.native_file,'due/present.md');
 assert.match(row.sentence,/^due\/present\.md \(Fictional present, bought and wrapped\): it has no STRIP line/);
 const reminded=remind({}, {store,query});assert.equal(reminded.silent,false);assert.equal(reminded.checkFailure,undefined);
 assert.match(store.get('notes',reminded.record_id).content,/due\/present\.md/);
 assert.equal(fs.readFileSync(file,'utf8'),text,'the hand-written file is left as it was');
});
test('a key named like a path can still be asked for as a secret-changed deadline, while file-newer stays inside the workspace',async()=>{
 const {domains}=fixture(),run=args=>domains.invoke('personal-operation',{type:'due-command',args}),day=dayFrom(0),base=['--title','Fictional key','--from',day,'--to',dayFrom(5),'--done-when','Replaced','--cost','Fictional'];
 await run(['add','fictional-key',...base,'--self-check','secret-changed','--self-check-arg','../production']);
 await run(['check']);
 await assert.rejects(run(['add','fictional-file',...base,'--self-check','file-newer','--self-check-arg','../outside.txt']),/inside/i);
 await assert.rejects(run(['add','fictional-upper',...base,'--self-check','FILE-NEWER','--self-check-arg','../outside.txt']),/inside/i);
});
