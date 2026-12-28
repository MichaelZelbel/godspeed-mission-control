import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {SearchIndex} from '../core/index/search.mjs';
import {MeaningIndex,MEANING_TYPES,decides} from '../core/index/meaning.mjs';

// A round of meaning search runs every 20 seconds. Until 28 December 2026 it
// read every document and every digest twice and worked out again who may be
// sent, also when nothing had changed: the server of a large notebook made
// gigabytes of garbage an hour and answered no page for about a second each
// time. These tests count what a round reads, not seconds.
function fixture(t,notes=40){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-meaning-round-')),store=new Store(root);
  store.commit(Array.from({length:notes},(_,i)=>store.prepare('notes',{id:'n'+i,title:'Note '+i,content:'Ordinary words number '+i})));
  const index=new SearchIndex(store),sent=[];
  // As the server does: what the store finds changed goes straight into the index.
  store.onChange(({changed,gone})=>{index.update(changed);index.forget(gone);});
  const service=async texts=>{sent.push(...texts);await service.answering?.();return {vectors:texts.map(()=>Float32Array.from([1,0,0]))};};
  const connect=(model='fictional')=>index.meaning=new MeaningIndex(index,{config:{url:'http://127.0.0.1:9/v1',model,dimensions:3},embed:service});
  connect();
  t.after(async()=>{await index.close();fs.rmSync(root,{recursive:true,force:true});});
  const has=record=>index.db.prepare('SELECT COUNT(*) AS n FROM vectors WHERE uid=?').get(record.uid).n>0;
  // Rounds until nothing waits, then one more, so the next one starts from "nothing to do".
  const settle=async()=>{do await index.meaning.step();while(index.meaning.status.pending);await index.meaning.step();sent.length=0;};
  // The last line of each text the service was sent.
  const words=()=>sent.map(text=>text.split('\n').at(-1));
  return {root,store,index,sent,words,service,connect,has,settle};
}
// The rows SQLite handed over, and the tables read to work out who may be sent, while `run` ran.
async function work(index,run){
  let rows=0;const tables=[],prepare=index.db.prepare,read=QueryService.prototype.rows;
  index.db.prepare=function(sql){
    const statement=prepare.call(this,sql);if(/^PRAGMA/.test(sql))return statement;
    return new Proxy(statement,{get(target,name){
      const value=Reflect.get(target,name,target);if(typeof value!=='function')return value;
      return (...values)=>{const result=value.apply(target,values);
        if(name==='all')rows+=result.length;else if(name==='get')rows+=result?1:0;else if(name==='iterate')return (function*(){for(const row of result){rows++;yield row;}})();
        return result;};
    }});
  };
  QueryService.prototype.rows=function(table){tables.push(table);return read.call(this,table);};
  try{await run();}finally{delete index.db.prepare;QueryService.prototype.rows=read;}
  return {rows,tables};
}

test('a round with nothing changed reads no row and does not work out again who may be sent',async t=>{
  const {index,settle}=fixture(t);await settle();
  const idle=await work(index,()=>index.meaning.step());
  assert.deepEqual(idle,{rows:0,tables:[]});
  assert.equal(index.meaning.status.indexed,40);assert.equal(index.meaning.status.pending,0);
});

test('a changed note costs a few rows, however many notes there are',async t=>{
  const costs=[];
  for(const notes of [20,120]){
    const {store,index,words,settle}=fixture(t,notes);await settle();
    store.save('notes',{id:'n7',content:'Quite other words'});
    costs.push((await work(index,()=>index.meaning.step())).rows);
    assert.deepEqual(words(),['Quite other words']);
    assert.equal(index.meaning.status.indexed,notes);assert.equal(index.meaning.status.pending,0);
  }
  assert.equal(costs[0],costs[1]);assert.ok(costs[0]<=10,costs[0]+' rows were read for one changed note');
});

test('who may be sent is worked out once for all kinds, and not at all after a run receipt',async t=>{
  const {store,index,settle}=fixture(t);await settle();
  store.save('job_receipts',{id:'run-1',content:'done'});
  assert.deepEqual((await work(index,()=>index.meaning.step())).tables,[]);
  store.save('notes',{id:'n1',content:'Changed'});
  const {tables}=await work(index,()=>index.meaning.step());
  assert.equal(tables.length,new Set(tables).size,'a table was read twice: '+tables);
});

test('every kind a visibility rule reads counts as a change of who may be sent',async t=>{
  const {store,index}=fixture(t),asked=new Set(),ofType=store.ofType;
  store.ofType=function(type){asked.add(type);return ofType.call(this,type);};
  index.meaning.shared();delete store.ofType;
  for(const type of MEANING_TYPES)assert.ok(asked.has(type));
  for(const type of asked)assert.ok(decides(type),type+' decides who may be sent, and a change of it is not noticed');
});

test('what becomes hidden loses its vectors in the next round, and gets them back when it is shown',async t=>{
  const {store,index,sent,has,settle}=fixture(t,3);
  const person=store.save('contacts',{id:'p1',name:'Fictional Person'}),named=store.save('notes',{id:'named',title:'Lunch',content:'Lunch with Fictional Person'});
  const moment=store.save('moments',{id:'m1',title:'A walk',happened_at:'2026-05-01'}),therapy=store.save('notes',{id:'therapy',title:'Private talk',content:'Sensitive words',is_sensitive:true});
  store.save('profile_categories',{id:'c1',slug:'health',name:'Health'});store.save('fact_slots',{id:'s1',subject_type:'self',attribute:'diagnosis',category_slug:'health'});
  const fact=store.save('claims',{id:'f1',subject_type:'self',attribute:'diagnosis',value:'A fictional diagnosis'});
  const plain=store.records.get('notes/n1');
  await settle();
  assert.deepEqual([person,named,moment,fact,plain,therapy].map(has),[true,true,true,true,true,false]);
  const round=async(change,records,expected,why)=>{change();await index.meaning.step();assert.deepEqual(records.map(has),records.map(()=>expected),why);assert.equal(index.meaning.status.pending,0);await settle();};
  await round(()=>store.save('notes',{id:'n1',ai_visibility:'hidden'}),[plain],false,'a hidden note');
  await round(()=>store.save('notes',{id:'n1',ai_visibility:'visible'}),[plain],true,'the note shown again');
  await round(()=>store.save('contacts',{id:'p1',ai_visibility:'hidden'}),[person,named],false,'a hidden person and the note that names them');
  await round(()=>store.save('contacts',{id:'p1',ai_visibility:'visible'}),[person,named],true,'the person shown again');
  await round(()=>store.save('profile_categories',{id:'c1',visibility_scope:'private'}),[fact],false,'a fact in a section made private');
  await round(()=>store.save('profile_categories',{id:'c1',visibility_scope:'personal'}),[fact],true,'the section opened again');
  await round(()=>store.save('event_corrections',{id:'e1',moment_id:'m1',sequence:1,patch:{ai_visibility:'hidden'}}),[moment],false,'a moment hidden by a correction');
  await round(()=>store.save('mcp_preferences',{id:'prefs',hide_sensitive_from_ai:false}),[therapy],true,'sensitive things allowed');
  await round(()=>store.save('mcp_preferences',{id:'prefs',hide_sensitive_from_ai:true}),[therapy],false,'sensitive things hidden again');
  assert.deepEqual(sent,[]);
});

test('what another program wrote to the index file is not mistaken for nothing changed',async t=>{
  const {store,index,words,has,settle}=fixture(t,5);await settle();
  const other=new DatabaseSync(index.file),first=store.records.get('notes/n1'),second=store.records.get('notes/n2');
  try{
    other.prepare('DELETE FROM vectors WHERE uid=?').run(first.uid);
    await index.meaning.step();
    assert.deepEqual(words(),['Ordinary words number 1']);assert.equal(has(first),true);
    other.prepare('DELETE FROM docs WHERE uid=?').run(second.uid);
    await index.meaning.step();
    assert.equal(has(second),false);assert.equal(index.meaning.status.indexed,4);
  }finally{other.close();}
});

test('a changed setting, an index built again and a restored notebook are looked at',async t=>{
  const {root,store,index,sent,words,connect,has,settle}=fixture(t,5);await settle();
  await index.meaning.close();connect('another');
  assert.equal(await index.meaning.step(),5,'every note is embedded for the other model');
  await settle();
  // A file of Mission Control's own, found when the index is built again.
  fs.mkdirSync(path.join(root,'goals'),{recursive:true});fs.writeFileSync(path.join(root,'goals','one.md'),'A goal in a file');
  index.rebuild();await index.meaning.step();
  assert.equal(sent.length,1);assert.match(sent[0],/A goal in a file/);await settle();
  // An earlier copy of the notebook put back over this one: one note as it was, one that is gone.
  const file=store.fileOf.get('notes/n1'),before=fs.readFileSync(file),gone=store.records.get('notes/n2');
  store.save('notes',{id:'n1',content:'Later words'});await settle();
  fs.writeFileSync(file,before);fs.rmSync(store.fileOf.get('notes/n2'));
  await index.meaning.step();
  assert.deepEqual(words(),['Ordinary words number 1']);assert.equal(has(gone),false);
  assert.equal(index.meaning.status.indexed,5);assert.equal(index.meaning.status.pending,0);
});

test('while the service cannot be reached what waits is counted, and one round later it is made',async t=>{
  const {store,index,service,settle}=fixture(t,5);await settle();
  service.answering=()=>{throw Error('unreachable');};
  store.save('notes',{id:'n3',content:'New words'});
  await assert.rejects(index.meaning.step(),/unreachable/);
  await assert.rejects(index.meaning.step(),/unreachable/,'it is tried again');
  service.answering=null;
  assert.equal(await index.meaning.step(),1);assert.equal(index.meaning.status.pending,0);
});

// A round asks the service for 64 passages at a time. A text was read under the
// row number its document had when the round began, and SQLite gives the number
// of a deleted last row to the next new one: a note hidden from assistants,
// written while the service answered, was sent under the name of a deleted one.
test('a note written while the service answers is never sent in place of a deleted one',async t=>{
  const {store,index,sent,service}=fixture(t,70);
  service.answering=()=>{
    service.answering=null;
    const last=index.db.prepare('SELECT id FROM docs ORDER BY rowid DESC LIMIT 1').get().id;
    store.commit([],{removeKeys:['notes/'+last]});
    store.save('notes',{id:'secret',title:'Hidden note',content:'Secret hidden words',ai_visibility:'hidden'});
    assert.equal(index.db.prepare('SELECT id FROM docs ORDER BY rowid DESC LIMIT 1').get().id,'secret');
  };
  do await index.meaning.step();while(index.meaning.status.pending);
  assert.ok(!sent.join('\n').includes('Secret'),'the hidden note was sent');assert.equal(sent.length,69);
});

// Who may be sent was asked once, when the round began. With a slow service a round takes a
// while, and what was hidden in that time was still sent with a later part of it.
test('a note hidden while the service answers is not sent with a later part of the round',async t=>{
  const {store,index,sent,service,has}=fixture(t,70);
  store.save('contacts',{id:'p1',name:'Fictional Person'});store.save('notes',{id:'named',title:'Lunch',content:'Lunch with Fictional Person'});
  service.answering=()=>{
    service.answering=null;assert.equal(sent.length,64);assert.ok(!sent.join('\n').includes('number 69')&&!sent.join('\n').includes('Fictional Person'),'they still wait');
    store.save('notes',{id:'n69',ai_visibility:'hidden'});store.save('contacts',{id:'p1',ai_visibility:'hidden'});
  };
  await index.meaning.step();
  for(const words of ['number 69','Fictional Person'])assert.ok(!sent.join('\n').includes(words),words+' was sent');
  assert.equal(sent.length,69);assert.ok(sent.join('\n').includes('number 68'));
  assert.equal(has(store.records.get('notes/n69')),false);assert.equal(index.meaning.status.pending,0);assert.equal(index.meaning.status.indexed,69);
});

// Until 28 December 2026 every search listed the documents of the asked kinds
// on the thread that answers the browser, and sent the list to the search's own.
test('a search among some kinds lists no documents, and its own thread lists them once until they change',async t=>{
  const {store,index,settle}=fixture(t,30);
  store.save('contacts',{id:'p1',name:'Fictional Person'});await settle();
  const search=async types=>(await index.meaning.search('words',{limit:100,types})).map(r=>r.uid),uids=type=>[...store.records.values()].filter(r=>r.type===type).map(r=>r.uid);
  const reads=async()=>(await index.meaning.worker.request({kind:'stats'})).kindReads;
  await search(['notes']);const first=await reads();
  const {rows}=await work(index,async()=>{
    assert.deepEqual(new Set(await search(['notes'])),new Set(uids('notes')));
    assert.deepEqual(await search(['contacts']),uids('contacts'));
    assert.equal((await search(['notes','contacts'])).length,31);
    assert.deepEqual(await search(['moments']),[]);
    assert.equal((await search(null)).length,31);
  });
  assert.ok(rows<=5,'five searches read '+rows+' rows on the thread that answers the browser');
  assert.equal(await reads(),first);
  // A new note is found, one that is gone is not, before the next round made or removed a vector.
  store.commit([],{removeKeys:['notes/n3']});
  assert.equal((await search(['notes'])).length,29);
  store.save('notes',{id:'new',title:'New',content:'New words'});await index.meaning.step();
  assert.ok((await search(['notes'])).includes(store.records.get('notes/new').uid));
  assert.ok(await reads()>first);
});
