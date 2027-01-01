import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createService} from '../server/main.mjs';
import {ApiKeys,toolScope} from '../core/api-keys.mjs';
import {wikilinkRowsToRemove} from '../ui/src/lib/wikilink-resolver.ts';

test('the included note recipe files the note and keeps the notebook links in both directions',async()=>{
 const service=await createService({root:fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-note-recipe-')),port:0,webPort:0});
 const base='http://127.0.0.1:'+service.address.port;
 const remote='http://127.0.0.1:'+service.webAddress.port;
 const {api_key:key}=new ApiKeys(service.store).invoke('mc-api-keys/generate',{name:'Fictional Codex',scopes:['notes','profile']});
 const call=async(name,args={})=>{const response=await fetch(remote+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});assert.equal(response.status,200);const result=(await response.json()).result;assert.equal(result.isError,undefined,result.content[0].text);return JSON.parse(result.content[0].text);};
 const links=async(field,id)=>{
  const response=await fetch(base+'/api/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({table:'note_connections',filters:[['eq','connection_type','manual_link'],['eq',field,id]]})});
  assert.equal(response.status,200);
  return (await response.json()).data;
 };
 try{
  const rain=service.store.save('notes',{title:'Fictional rain rule',content:'Stop watering when wet.',folder_path:'Home/Garden'});
  const forecast=service.store.save('notes',{title:'Fictional forecast',content:'Check before watering.'});
  const weather=service.store.save('notes',{title:'Fictional weather log',content:'An older note.'});
  const hidden=service.store.save('notes',{title:'Hidden rain rule',content:'Hidden.',folder_path:'Private',ai_visibility:'hidden'});
  service.store.save('notes',{title:'Fictional protected source',content:'A note with a withheld relationship.',related:[hidden.id]});
  const folders=await call('list_note_folders');assert.equal(folders.some(f=>f.folder_path==='Home/Garden'&&f.note_count===1),true);assert.equal(folders.some(f=>f.folder_path==='Private'),false);
  const matches=await call('search_notes',{query:'rain',source:'native'});
  assert.ok(matches.some(match=>match.id===rain.id));
  assert.ok(matches.every(match=>match.id!==hidden.id));
  const {note,linked,links_to_no_note}=await call('capture_note',{title:'Fictional inspection',folder_path:'Home/Garden',tags:['garden','inspection'],related:[forecast.id],content:'Inspect tomorrow.\nRelated: [[Fictional rain rule]] [[fictional rain rule]] [[Hidden rain rule]] [[Fictional protected source]]'});
  assert.deepEqual(linked.map(link=>link.id),[forecast.id,rain.id]);
  assert.deepEqual(links_to_no_note,['Hidden rain rule','Fictional protected source']);
  const saved=service.store.get('notes',note.id);assert.equal(saved.folder_path,'Home/Garden');assert.deepEqual(saved.tags,['garden','inspection']);assert.match(saved.content,/Related: \[\[Fictional rain rule\]\]/);
  const outgoing=()=>links('source_note_id',note.id);
  const incoming=()=>links('target_note_id',note.id);
  const createdLinks=await outgoing();
  assert.deepEqual(createdLinks.map(link=>link.target_note_id).sort(),[forecast.id,rain.id].sort());
  const [wikiLinkId]=createdLinks.filter(link=>link.target_note_id===rain.id).map(link=>link.id);
  assert.deepEqual(wikilinkRowsToRemove(createdLinks,new Set()),[wikiLinkId]);
  assert.deepEqual(wikilinkRowsToRemove(createdLinks.map(link=>({...link,metadata:{}})),new Set(),note.related),[wikiLinkId]);
  assert.deepEqual((await links('target_note_id',rain.id)).map(link=>link.source_note_id),[note.id]);
  const resources=rain.content+'\nResources: [[Fictional inspection]]';
  const changed=await call('update_note',{id:rain.id,expected_hash:rain._hash,content:resources});
  const [reverse]=await incoming();
  await call('update_note',{id:rain.id,expected_hash:changed._hash,content:resources});
  assert.deepEqual((await incoming()).map(link=>link.source_note_id),[rain.id]);
  assert.equal((await incoming())[0].id,reverse.id);

  const manual=service.store.save('note_connections',{source_note_id:note.id,target_note_id:weather.id,connection_type:'manual_link',strength:1});
  const read=await call('get_note',{id:note.id});assert.equal(read._hash,saved._hash);
  const revised=await call('update_note',{id:note.id,expected_hash:read._hash,content:'Inspect tomorrow.',folder_path:'Work',title:'Fictional revised inspection'});
  assert.deepEqual((await outgoing()).map(link=>link.target_note_id).sort(),[forecast.id,weather.id].sort());
  assert.equal((await outgoing()).find(link=>link.target_note_id===weather.id).id,manual.id);
  assert.deepEqual((await links('target_note_id',rain.id)).map(link=>link.source_note_id),[]);
  assert.deepEqual((await incoming()).map(link=>link.source_note_id),[rain.id]);
  assert.equal(service.store.get('notes',note.id).folder_path,'Work');assert.equal(service.store.list('notes').length,6);

  const linkedAgain=await call('update_note',{id:note.id,expected_hash:revised._hash,content:'[[Fictional rain rule]]'});
  const latestRain=service.store.get('notes',rain.id);
  service.store.save('notes',{id:rain.id,related:[hidden.id]},latestRain._hash);
  const afterProtection=await call('update_note',{id:note.id,expected_hash:linkedAgain._hash,content:'The source note can still be edited.'});
  assert.equal(afterProtection.content,'The source note can still be edited.');
  assert.ok((await outgoing()).some(link=>link.target_note_id===rain.id),'a now-protected link remains untouched');
  for(const name of ['list_note_folders','search_notes','get_note','update_note'])assert.equal(toolScope(name,{}),'notes');
 }finally{await service.close();}
});
