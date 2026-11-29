import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {AddonChat,addonFieldAccess} from '../core/addon-chat.mjs';
import {QueryService} from '../core/query.mjs';
import {Store} from '../core/records/store.mjs';
import {readSection} from '../core/addon-fields.mjs';

function fixture(t,{linked=false,checked=false}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'addon-chat-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new Store(root),query=new QueryService(store);
  const save=(title,content,meta={})=>store.save('notes',{title,content,...meta});
  const profile=save('Profile','## About\n\nOriginal.\n\n## Likes\n\n- tea\n\n## Other\n\nKeep.\n');
  const secret=save('Personal','## Private\n\nHIDDEN-VALUE\n',{ai_visibility:'hidden'});
  save('Ceramics class','The ceramics course starts on Tuesday.');
  const part=(id,section,note=profile,extra={})=>({
    kind:'text',id,label:section,guide:'Write in the first person about ceramics.',
    bind:{note:path.relative(store.recordsRoot,store.fileOf.get('notes/'+note.id)),section},...extra
  });
  const page={id:'profile',title:'Profile',parts:[
    part('about','About',profile,checked?{brief:'brief',check:'check'}:{}),
    part('likes','Likes',profile,{kind:'list'}),
    part('private','Private',secret),
    ...(linked?[{...part('alias','About',profile,checked?{check:'check'}:{}),label:'Linked summary'}]:[])
  ]};
  const calls=[],hooks=[],revision={commit:'test'};
  const addons={
    installed:()=>({record:revision}),
    page:async(id,pageId)=>id==='teston'&&pageId===page.id?structuredClone(page):null,
    action:async(id,action,input)=>{
      calls.push([id,action,input]);
      if(action==='brief')return {state:'done',message:'Keep this short.'};
      if(input.value==='Bad')return {state:'failed',message:'Use a complete sentence.'};
      return {state:'done'};
    },
    changed:async(id,field)=>{hooks.push([id,field]);return {changed:true};}
  };
  const chat=new AddonChat(query,addons);
  const input={addon:'teston',page:'profile'};
  const answer=(provider,args={})=>chat.answer({...input,...args},{session:'session',provider});
  const draft=(value)=>answer(async()=>({reply:'Draft',field_changes:[{field:'about',value}]}),{draft:true,field:'about'});
  const accept=(proposal,session='session')=>chat.accept('teston',{page:'profile',token:proposal.token},session);
  const prepare=(proposal,values)=>chat.prepare('teston',{page:'profile',id:proposal.id,values},'session');
  const contents=()=>store.get('notes',profile.id).content;
  const edit=content=>store.save('notes',{id:profile.id,content});
  const conflicts=()=>fs.readdirSync(path.join(root,'conflicts')).map(file=>JSON.parse(fs.readFileSync(path.join(root,'conflicts',file))));
  return {chat,store,profile,secret,query,page,part,calls,hooks,revision,answer,draft,accept,prepare,contents,edit,conflicts};
}

test('Draft includes visible fields, retrieval, guide and brief, and saves only on scoped acceptance',async t=>{
  const f=fixture(t,{checked:true});
  const {proposal}=await f.answer(async({context,kind})=>{
    assert.equal(kind,'addon-chat');
    assert.deepEqual(context.addon_page.parts.map(p=>p.value),['Original.',['tea']]);
    assert.equal(context.addon_page.parts[0].guide,'Write in the first person about ceramics.');
    assert.deepEqual(context.addon_page.briefs,[{field:'about',text:'Keep this short.'}]);
    assert.ok(context.notes.some(n=>n.title==='Ceramics class'));
    assert.doesNotMatch(JSON.stringify(context),/HIDDEN-VALUE|Personal\.md|"private"/);
    return {reply:'Drafting',field_changes:[{field:'about',value:'New words.'}]};
  },{draft:true,field:'about'});
  assert.equal(readSection(f.contents(),'About'),'Original.');
  assert.equal((await f.accept(proposal,'another session')).state,'expired');
  assert.deepEqual(await Promise.all([f.accept(proposal),f.accept(proposal)]),[
    {state:'saved',warnings:[]},{state:'saved',warnings:[]}
  ]);
  assert.equal(readSection(f.contents(),'About'),'New words.');
  assert.equal(readSection(f.contents(),'Likes'),'- tea');
  assert.deepEqual(f.hooks,[['teston','about']]);
});

test('chat previews two exact-message edits and ignores an ungrounded edit',async t=>{
  const f=fixture(t);
  const message='Change About and Likes.';
  const fields=[{field:'about',value:'Changed.',source_quote:message},{field:'likes',value:['coffee'],source_quote:message}];
  assert.equal((await f.answer(async()=>({reply:'Draft',field_changes:fields}),{message:'What is in About?'})).proposal,undefined);
  const {proposal,reply}=await f.answer(async()=>({reply:'Draft',field_changes:fields}),{message});
  assert.match(reply,/About, Likes/);
  f.edit(f.contents().replace('Keep.','Edited independently.'));
  assert.equal((await f.accept(proposal)).state,'saved');
  assert.equal(readSection(f.contents(),'About'),'Changed.');
  assert.equal(readSection(f.contents(),'Likes'),'- coffee');
  assert.equal(readSection(f.contents(),'Other'),'Edited independently.');
});

test('checks apply to linked fields and revised values, with one model redraft',async t=>{
  const f=fixture(t,{linked:true,checked:true});
  const reasons=[];
  const {reply}=await f.answer(async({input})=>{
    reasons.push(input.check_reason);
    return {reply:'Draft',field_changes:[{field:'about',value:'Bad'}]};
  },{draft:true,field:'about'});
  assert.equal(reply,'Use a complete sentence.');
  assert.deepEqual(reasons,[undefined,'Use a complete sentence.']);
  const {proposal}=await f.draft('Good.');
  assert.deepEqual(proposal.fields.map(p=>[p.id,p.value,p.explicit]),[['about','Good.',true],['alias','Good.',false]]);
  assert.equal((await f.prepare(proposal,{about:'Bad'})).state,'rejected');
  const ready=await f.prepare(proposal,{about:'Better.'});
  assert.equal(ready.state,'ready');
  assert.equal((await f.accept(proposal)).state,'expired');
  assert.equal(readSection(f.contents(),'About'),'Original.');
  assert.equal((await f.accept(ready.proposal)).state,'saved');
  assert.deepEqual(f.calls.filter(([,verb,input])=>verb==='check'&&input.value==='Better.').map(([, ,i])=>i.field),['about','alias']);
  assert.deepEqual(f.hooks,[['teston','about'],['teston','alias']]);
});

test('a stale group saves nothing and records the model baseline for conflict review',async t=>{
  const f=fixture(t);
  let resume,started;
  const pending=new Promise(resolve=>{resume=resolve;});
  const entered=new Promise(resolve=>{started=resolve;});
  const message='Update About and Likes.';
  const reply=f.answer(async()=>{
    started();
    await pending;
    return {reply:'Draft',field_changes:[
      {field:'about',value:'New.',source_quote:message},{field:'likes',value:['coffee'],source_quote:message}
    ]};
  },{message});
  await entered;
  f.edit(f.contents().replace('- tea','- juice').replace('Keep.','New independent text.'));
  resume();
  const {proposal}=await reply;
  assert.equal((await f.accept(proposal)).state,'conflict');
  assert.equal(readSection(f.contents(),'About'),'Original.');
  assert.equal(readSection(f.contents(),'Likes'),'- juice');
  assert.equal(f.hooks.length,0);
  const [conflict]=f.conflicts();
  assert.equal(readSection(conflict.base.content,'Likes'),'- tea');
  assert.equal(readSection(conflict.local.content,'Likes'),'- coffee');
  assert.equal(readSection(conflict.remote.content,'Likes'),'- juice');
  assert.equal(readSection(conflict.local.content,'Other'),'New independent text.');
});

test('a changed binding never redirects a draft and a new check requires preparation',async t=>{
  const f=fixture(t,{checked:true});
  const {proposal}=await f.draft('New.');
  f.page.parts[0].check='new-check';
  f.revision.commit='new-revision';
  assert.equal((await f.accept(proposal)).state,'prepare');
  const {proposal:ready}=await f.prepare(proposal,{about:'Revised.'});
  assert.ok(f.calls.some(([,verb,input])=>verb==='new-check'&&input.value==='Revised.'));
  const other=f.store.save('notes',{title:'Other profile',content:f.contents()});
  f.page.parts[0].bind=f.part('about','About',other).bind;
  assert.equal((await f.accept(ready)).state,'conflict');
  assert.equal(f.store.get('notes',other.id).content,f.contents());
  assert.equal(f.conflicts()[0].record_id,f.profile.id);
});

test('private fields are manual and visibility changes invalidate pending help',async t=>{
  const f=fixture(t,{checked:true});
  assert.deepEqual([...addonFieldAccess(f.query,f.page)],['about','likes']);
  const unreachable=()=>assert.fail('A private request reached the provider');
  assert.match((await f.answer(unreachable,{message:'What is in Private?'})).reply,/private.*by hand/);
  assert.match((await f.answer(unreachable,{draft:true,field:'private'})).reply,/private.*by hand/);
  const {proposal}=await f.draft('New.');
  f.store.save('notes',{id:f.profile.id,ai_visibility:'hidden'});
  assert.equal((await f.prepare(proposal,{about:'Typed.'})).state,'private');
  assert.equal((await f.accept(proposal)).state,'private');
  assert.equal(readSection(f.contents(),'About'),'Original.');
  assert.equal(f.hooks.length,0);
});

test('missing facts ask a question without generating a preview',async t=>{
  const f=fixture(t);
  const reply=await f.answer(async()=>({reply:'When did that happen?',field_changes:[]}),{message:'Say when I moved.'});
  assert.deepEqual(reply,{reply:'When did that happen?'});
});

test('a removed original note still has a review copy and is never recreated',async t=>{
  const f=fixture(t);
  const {proposal}=await f.draft('New.');
  fs.unlinkSync(f.store.fileOf.get('notes/'+f.profile.id));
  assert.equal((await f.accept(proposal)).state,'conflict');
  const [conflict]=f.conflicts();
  assert.equal(conflict.record_id,f.profile.id);
  assert.equal(conflict.remote,null);
  assert.equal(readSection(conflict.local.content,'About'),'New.');
  assert.equal(f.hooks.length,0);
});

test('visibility withdrawn while the provider is answering prevents a preview',async t=>{
  const f=fixture(t);
  await assert.rejects(f.answer(async()=>{
    f.store.save('notes',{id:f.profile.id,ai_visibility:'hidden'});
    return {reply:'Draft',field_changes:[{field:'about',value:'New.'}]};
  },{draft:true,field:'about'}),/Notebook visibility changed/);
  assert.equal(readSection(f.contents(),'About'),'Original.');
});

test('an expired preview can be checked again only against its original scoped baseline',async t=>{
  const f=fixture(t,{checked:true,linked:true});
  const {proposal}=await f.draft('New words.');
  f.chat.drafts.clear();
  f.chat.previews.clear();
  const recover=(session,value)=>f.chat.prepare('teston',{
    page:'profile',id:proposal.id,previous:proposal,values:{about:value}
  },session);
  assert.equal((await recover('other session','Revised words.')).state,'expired');
  assert.equal((await recover('session','Bad')).state,'rejected');
  const refreshed=await recover('session','Revised words.');
  assert.equal(refreshed.state,'ready');
  assert.notEqual(refreshed.proposal.token,proposal.token);
  assert.deepEqual(refreshed.proposal.fields.map(field=>field.value),['Revised words.','Revised words.']);
  f.edit(f.contents().replace('Original.','Newer manual words.'));
  assert.equal((await recover('session','Revised words.')).state,'expired');
  assert.match(f.contents(),/Newer manual words/);
});
