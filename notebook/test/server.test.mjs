import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createService } from '../server/main.mjs';
import {Store} from '../core/records/store.mjs';

test('read-only people RPCs do not rebuild the full index while mutating RPCs still refresh it',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-read-rpc-')),seed=new Store(root),person=seed.save('contacts',{name:'Fictional index check'}),template=seed.save('collection_templates',{title:'Fictional template',usage_count:0}),service=await createService({root,port:0}),base='http://127.0.0.1:'+service.address.port;let rebuilds=0;const original=service.index.rebuild.bind(service.index);service.index.rebuild=()=>{rebuilds++;return original();};
 const rpc=async(name,args)=>{const response=await fetch(base+'/api/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rpc:name,args})});assert.equal(response.status,200);return response.json();};
 try{const read=await rpc('search_contacts_page',{search_text:'Fictional index'});assert.equal(read.data.rows[0].id,person.id);await rpc('notes_mentioning_people',{names:['Fictional index']});await rpc('my_staff_access_log',{});assert.equal(rebuilds,0);await rpc('increment_collection_template_usage',{template_id:template.id});
  // A changed record reaches the index row by row (since 6 October 2026), never through a full rebuild.
  assert.equal(rebuilds,0);const saved=service.store.get('collection_templates',template.id);assert.equal(saved.usage_count,1);assert.equal(service.index.indexed.get(saved.uid),saved._hash);assert.ok(service.index.search('Fictional template').some(r=>r.id===template.id));}finally{await service.close();}
});

// Related Notes on a person's profile. Until 18 December 2026 the RPC matched the names as text in
// a note's content, so the profile of one of two people called Al listed the other Al's notes and
// every note that merely contained "al" inside another word ("calendar"), while the notes actually
// linked to him were missing, and a trashed one counted against the limit (#1573).
test("Related Notes lists the notes linked to one person's id, trashed ones left out before the limit",async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-related-notes-')),seed=new Store(root);
 const day=n=>'2026-12-0'+n+'T00:00:00.000Z',former='contact-al-before-the-merge';
 const al=seed.save('contacts',{name:'Al',aliases:['Ally'],former_ids:[former]}),namesake=seed.save('contacts',{name:'Al'});
 // His notes, each linked a different way, and none of them naming him.
 const own=seed.save('notes',{title:'His own note',content:'Nothing names anybody here',contact_id:al.id,created_at:day(5)});
 const matched=seed.save('notes',{title:'Matched note',content:'Nothing names anybody here',metadata:{matched_people:[{name:'Al',contact_id:al.id}]},created_at:day(4)});
 const referenced=seed.save('notes',{title:'Referenced note',content:'Nothing names anybody here',references:[{type:'contacts',id:al.id}],created_at:day(3)});
 const document=seed.save('notes',{title:'Linked note',content:'Nothing names anybody here',created_at:day(2)});
 seed.save('person_documents',{contact_id:al.id,note_id:document.id});
 // Matched before two contacts were merged into him, so its stable id is one he only answers to now.
 const beforeMerge=seed.save('notes',{title:'Note from before the merge',content:'Nothing names anybody here',metadata:{matched_people:[{name:'Al',contact_id:former}]},created_at:day(1)});
 // Not his: a trashed one of his own (the newest, so the limit would cut a real note if it counted),
 // his name inside another word, his alias standing alone with nothing linked, and the namesake's.
 seed.save('notes',{title:'Trashed note',content:'Nothing names anybody here',contact_id:al.id,is_trashed:true,created_at:day(6)});
 seed.save('notes',{title:'The calendar',content:'AL filled the calendar all week',created_at:day(9)});
 seed.save('notes',{title:'Someone said',content:'Ally came by and said hello',created_at:day(8)});
 seed.save('notes',{title:'The other Al',content:'Al again',contact_id:namesake.id,created_at:day(7)});
 const service=await createService({root,port:0}),base='http://127.0.0.1:'+service.address.port;
 const rpc=async args=>{const response=await fetch(base+'/api/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rpc:'notes_mentioning_people',args})});assert.equal(response.status,200,await response.clone().text());return (await response.json()).data.map(n=>n.id);};
 const his=[own.id,matched.id,referenced.id,document.id,beforeMerge.id];
 try{
  assert.deepEqual(await rpc({p_contact_id:al.id,p_limit:100}),his);
  // A page still holding an id he was merged under asks about him, not about nobody.
  assert.deepEqual(await rpc({p_contact_id:former,p_limit:100}),his);
  // The limit is the number of his notes asked for, not a window the left-out ones eat into.
  assert.deepEqual(await rpc({p_contact_id:al.id,p_limit:2}),[own.id,matched.id]);
  // A tab opened before the fix sends names: an alias exactly one person goes by is that person,
  // and a name two people share is nobody, never both their notes.
  assert.deepEqual(await rpc({p_names:['Ally'],p_limit:100}),his);
  assert.deepEqual(await rpc({p_names:['Al'],p_limit:100}),[]);
  // Names that are not names at all are nobody, and answered rather than thrown.
  assert.deepEqual(await rpc({p_names:['  ',null,7],p_limit:100}),[]);
  assert.deepEqual(await rpc({p_names:'Al',p_limit:100}),[]);
 }finally{await service.close();}
});

test('enabling a routine repeatedly updates its one schedule and preserves other pauses',async()=>{
 const service=await createService({root:fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-routine-choice-')),port:0}),base='http://127.0.0.1:'+service.address.port;
 const post=async(route,input)=>{const r=await fetch(base+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});assert.equal(r.status,200);return r.json();};
 try{
  service.scheduler.configure({goal:'Fictional schedule acceptance',timezone:'Europe/Berlin'});service.store.save('jobs',{id:'coaching',paused:true});
  for(let i=0;i<3;i++)await post('jobs/add',{kind:'review',interval_ms:60000});
  assert.equal(service.store.list('jobs').filter(j=>j.kind==='review').length,1);assert.equal(service.store.get('jobs','review').interval_ms,60000);assert.equal(service.store.get('jobs','coaching').paused,true);
 }finally{await service.close();}
});

test('installed recovery restores a separate empty copy and verifies bytes without replacing the active workspace',async()=>{
 const service=await createService({root:fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-recovery-controls-')),port:0}),base='http://127.0.0.1:'+service.address.port;
 const post=async(route,input)=>{const r=await fetch(base+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});assert.equal(r.status,200,await r.clone().text());return r.json();};
 try{
  const original=service.store.save('notes',{title:'Fictional recovery',content:'Exact fictional rain rule'});
  const saved=await post('backup',{}),id=path.basename(saved.path);service.store.save('notes',{id:original.id,content:'Later fictional edit'});
  const result=await post('restore-copy',{backup_id:id});assert.equal(result.verified,true);assert.ok(result.compared_files>0);
  assert.equal(service.store.get('notes',original.id).content,'Later fictional edit');assert.match(fs.readFileSync(path.join(result.workspace,'notebook','Fictional recovery.md'),'utf8'),/Exact fictional rain rule/);
  const refused=await fetch(base+'/api/restore-copy',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({backup_id:'../outside'})});assert.equal(refused.status,400);
 }finally{await service.close();}
});
test('actual HTTP notebook CRUD, media preview, profile review, backup and restart',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-service-test-'));
  let service=await createService({root,port:0,provider:async()=> 'A concrete conversation draft.'});
  let base='http://127.0.0.1:'+service.address.port;
  const post=async(route,value)=>{const response=await fetch(base+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;};
  try{
    await post('setup',{goal:'Prepare a conversation',timezone:'Europe/Berlin'});
    const note=(await post('query',{table:'notes',operation:'insert',values:{title:'My note',content:'Local'},single:true})).data;
    const person=(await post('query',{table:'contacts',operation:'insert',values:{name:'Alex'},single:true})).data;
    await post('functions/normalize-profile',{action:'write_fact',contact_id:person.id,label:'Home city',value:'A town'});
    assert.equal((await post('query',{table:'world_claims'})).data.length,1);
    const form=new FormData();form.append('file',new Blob(['candidate media'],{type:'text/plain'}),'example.txt');form.append('path','owner/example.txt');
    const uploaded=await fetch(base+'/api/media/upload',{method:'POST',body:form});assert.equal(uploaded.status,200);
    const downloaded=await fetch(base+'/api/media/file/'+encodeURIComponent('owner/example.txt'));assert.equal(await downloaded.text(),'candidate media');
    const backup=await post('backup',{});assert.ok(fs.existsSync(backup.path));
    await service.close();service=await createService({root,port:0});base='http://127.0.0.1:'+service.address.port;
    assert.equal((await post('query',{table:'notes',filters:[['eq','id',note.id]],single:true})).data.content,'Local');
    const denied=await fetch(base+'/api/query',{method:'POST',headers:{'Content-Type':'application/json','Origin':'https://unrelated.example'},body:'{}'});assert.equal(denied.status,403);
  }finally{await service.close();}
});

test('the add-ons route asks for the plain yes before installing a repository outside the list',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-addons-route-'));
  const service=await createService({root,port:0});
  const base='http://127.0.0.1:'+service.address.port;
  const add=async value=>(await fetch(base+'/api/addons/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)}));
  try{
    const asked=await add({addon:'acme/demo'});assert.equal(asked.status,200);
    const body=await asked.json();assert.equal(body.state,'confirm');assert.equal(body.repository,'acme/demo');
    assert.equal(fs.existsSync(path.join(root,'.godspeed','addons','acme--demo')),false);
    // Only the boolean true counts as the yes.
    assert.equal((await (await add({addon:'acme/demo',confirmed:'yes'})).json()).state,'confirm');
  }finally{await service.close();}
});

test('the add-ons remove route asks before changing files, then keep removes only the fetched copy',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-addons-remove-route-'));
  const copy=path.join(root,'.godspeed','addons','teston'),catalog=path.join(root,'catalog.json');
  fs.mkdirSync(copy,{recursive:true});
  fs.writeFileSync(path.join(copy,'teston.mjs'),`import fs from 'node:fs';\nconst marker=new URL('marker',import.meta.url);\nif(process.argv[2]==='remove'){fs.rmSync(marker);process.exit(0)}\nif(process.argv[2]==='check')process.exit(fs.existsSync(marker)?0:3);\n`);
  fs.writeFileSync(path.join(copy,'marker'),'installed');
  fs.writeFileSync(path.join(root,'.godspeed','addons','added.json'),JSON.stringify({teston:{checked_at:new Date().toISOString()}}));
  fs.writeFileSync(catalog,JSON.stringify([{id:'teston',name:'the Teston',repository:'acme/teston',description:'Test.',setup:['teston.mjs','setup'],check:['teston.mjs','check'],remove:['teston.mjs','remove']}]))
  const previous=process.env.GODSPEED_ADDON_CATALOG;process.env.GODSPEED_ADDON_CATALOG=catalog;
  const service=await createService({root,port:0}),base='http://127.0.0.1:'+service.address.port;
  const remove=async value=>{const response=await fetch(base+'/api/addons/remove',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});assert.equal(response.status,200,await response.clone().text());return response.json();};
  try{
    const asked=await remove({addon:'teston'});assert.equal(asked.state,'ask');assert.equal(fs.existsSync(copy),true);
    const kept=await remove({addon:'teston',data:'keep'});assert.equal(kept.state,'removed');assert.equal(fs.existsSync(copy),false);
  }finally{await service.close();if(previous===undefined)delete process.env.GODSPEED_ADDON_CATALOG;else process.env.GODSPEED_ADDON_CATALOG=previous;}
});
