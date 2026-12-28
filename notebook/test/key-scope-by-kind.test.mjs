import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {SearchIndex} from '../core/index/search.mjs';
import {mcp} from '../server/mcp.mjs';

// A key the owner gives another program reads what its scopes cover. Scope
// was decided by the table a tool reads, so a key holding only "notes" read
// facts through search_brain, and the coaching, journal and habit check-ins,
// which are saved as notes, through every note tool (7 October 2026). What a
// key may read is now decided by what a record is: a fact about you needs
// "profile" (or "world"), one about someone else "contacts" (or "world"), and
// a note written by the coach, the journal, a habit check or a goal needs
// "actions" as well as "notes".
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-key-scope-'));
  const store=new Store(root),query=new QueryService(store),insert=(table,values)=>query.execute({table,operation:'insert',values}).data[0];
  insert('notes',{title:'Garden plan',content:'Plant tomatoes near the fence'});
  insert('notes',{title:'From your coach',content:'Coach asked about tomatoes and your sleep',source_app:'coach-tick'});
  insert('notes',{title:'Your journal check-in',content:'Journal entry mentions tomatoes and anxiety',source_app:'journal-tick'});
  insert('notes',{title:'Review head lifts',content:'Habit check about tomatoes',source_app:'habit-check',habit_ids:['h1']});
  insert('claims',{subject_type:'self',attribute:'favourite_vegetable',value:'tomatoes grown at home'});
  insert('contacts',{name:'Fictional Friend'});insert('entities',{name:'Fictional Fence',entity_type:'thing'});
  insert('notes',{title:'Coach on the fence',content:'your sleep, says Fictional Friend at the Fictional Fence',source_app:'coach-tick'});
  const index=new SearchIndex(store);index.syncRecords();
  t.after(async()=>{await index.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const call=(name,args,scopes)=>mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},{store,query,index,domains:new Domains(query),scopes,delegated:true}).then(r=>r.result.content[0].text);
  return {store,call};
}

test('a notes-only key reads ordinary notes, never facts or check-ins',async t=>{
  const {store,call}=fixture(t),scopes=['notes'];
  const brain=await call('search_brain',{query:'tomatoes'},scopes);
  assert.match(brain,/Garden plan/);
  for(const hidden of ['tomatoes grown at home','From your coach','journal check-in','Review head lifts'])assert.ok(!brain.includes(hidden),'search_brain showed '+hidden);
  const notes=await call('search_notes',{query:'tomatoes'},scopes);
  assert.match(notes,/Garden plan/);
  assert.ok(!/From your coach|journal check-in|Review head lifts/.test(notes),notes);
  const coach=store.list('notes').find(n=>n.title==='From your coach');
  assert.ok(!(await call('get_note',{note_id:coach.id},scopes)).includes('your sleep'));
});

test('a key with the scopes for them reads them',async t=>{
  const {call}=fixture(t);
  const brain=await call('search_brain',{query:'tomatoes'},['notes','actions','profile']);
  for(const shown of ['Garden plan','tomatoes grown at home','From your coach','journal check-in','Review head lifts'])assert.ok(brain.includes(shown),'search_brain missed '+shown);
});

// Until 28 December 2026 two tools of a notes-only key still read the whole notebook: retrieve_memory
// gave it the passages of the check-ins, and capture_note the ids and titles of the ones that look alike.
test('no notes tool shows a notes-only key a check-in, in its answer or in what it links',async t=>{
  const {store,call}=fixture(t),scopes=['notes'],hidden=/From your coach|journal check-in|Review head lifts|your sleep|anxiety|Habit check/;
  const coach=store.list('notes').find(n=>n.title==='From your coach'),garden=store.list('notes').find(n=>n.title==='Garden plan');
  const memory=JSON.parse(await call('retrieve_memory',{query:'tomatoes sleep anxiety'},scopes));
  assert.deepEqual([memory.windows.map(w=>w.title),memory.broad.map(n=>n.title),memory.coverage.visible_notes],[['Garden plan'],['Garden plan'],1]);
  for(const [name,args] of [['list_recent_notes',{}],['list_recent',{}],['list_records',{type:'notes'}],['list_note_folders',{}],['search_brain',{query:'tomatoes sleep'}],['search_notes',{query:'anxiety'}]])assert.doesNotMatch(await call(name,args,scopes),hidden,name);
  for(const name of ['search_knowledge','get_stats'])assert.doesNotMatch(await call(name,{query:'tomatoes'},['notes','stats']),hidden,name);
  for(const [name,args] of [['get_person_notes',{name:'Fictional Friend'}],['get_contact_context',{name:'Fictional Friend'}],['get_entity_context',{id_or_name:'Fictional Fence'}]])assert.doesNotMatch(await call(name,args,['contacts','world']),hidden,name);
  const captured=JSON.parse(await call('capture_note',{title:'Tomatoes',content:'Coach asked about tomatoes and your sleep. [[From your coach]]'},scopes));
  assert.deepEqual(captured.similar_not_linked.map(n=>n.title),['Garden plan']);assert.deepEqual(captured.linked,[]);assert.deepEqual(captured.links_to_no_note,['From your coach']);
  // Named by id, one it may not read cannot be linked, changed or removed either, even with its right hash.
  const second=JSON.parse(await call('capture_note',{title:'Second',content:'Fictional words',related:[coach.id]},scopes));assert.deepEqual([second.linked,second.note.related,second.links_to_no_note],[[],[],[coach.id]]);
  for(const [name,args] of [['update_note',{id:coach.id,content:'Overwritten',expected_hash:coach._hash}],['save_record',{type:'notes',value:{id:coach.id,content:'Overwritten'},expected_hash:coach._hash}],
    ['structural_change',{type:'notes',id:coach.id,action:'remove',expected_hash:coach._hash}],['trash_note',{note_id:coach.id}],['get_note',{note_id:coach.id}],['get_note',{note_id:'From your coach'}]]){
    const answer=await call(name,args,scopes);assert.doesNotMatch(answer,hidden,name);assert.match(answer,/visible existing|No visible note/,name+': '+answer);
  }
  assert.equal(store.get('notes',coach.id)._hash,coach._hash);
  // Its own notes it still changes, links and trashes.
  assert.equal(JSON.parse(await call('update_note',{id:garden.id,content:'Plant beans',expected_hash:garden._hash},scopes)).content,'Plant beans');
  assert.equal(JSON.parse(await call('capture_note',{title:'Third',content:'Fictional words',related:['Garden plan']},scopes)).linked[0].id,garden.id);
  assert.equal(JSON.parse(await call('trash_note',{note_id:garden.id},scopes)).trashed,true);
});

test('a key that may read them finds the check-ins through the same tools, as the owner does',async t=>{
  const {call}=fixture(t);
  for(const scopes of [['notes','actions'],undefined]){
    const memory=await call('retrieve_memory',{query:'tomatoes'},scopes);for(const title of ['Garden plan','From your coach','journal check-in','Review head lifts'])assert.ok(memory.includes(title),title);
    assert.ok(JSON.parse(await call('capture_note',{title:'Tomatoes',content:'Coach asked about tomatoes and your sleep'},scopes)).similar_not_linked.some(n=>n.title==='From your coach'));
  }
});
