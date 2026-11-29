import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {AddonChat,addonFieldAccess,redactHidden} from '../core/addon-chat.mjs';
import {QueryService} from '../core/query.mjs';
import {Store} from '../core/records/store.mjs';
import {readSection} from '../core/addon-fields.mjs';
import {conflictView,resolveSavedConflict} from '../core/conflicts.mjs';
import {Domains} from '../core/domains.mjs';
import {walkPath} from '../core/addon-walk.mjs';

function fixture(t,{linked=false,checked=false,crossNote=false}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'addon-chat-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new Store(root),query=new QueryService(store);
  const save=(title,content,meta={})=>store.save('notes',{title,content,...meta});
  const profile=save('Profile','## About\n\nOriginal.\n\n## Likes\n\n- tea\n\n## Other\n\nKeep.\n');
  const likes=crossNote?save('Preferences','## Likes\n\n- tea\n'):profile;
  const secret=save('Personal','## Private\n\nHIDDEN-VALUE\n',{ai_visibility:'hidden'});
  save('Ceramics class','The ceramics course starts on Tuesday.');
  const part=(id,section,note=profile,extra={})=>({
    kind:'text',id,label:section,guide:'Write in the first person about ceramics.',
    bind:{note:path.relative(store.recordsRoot,store.fileOf.get('notes/'+note.id)),section},...extra
  });
  const page={id:'profile',title:'Profile',parts:[
    part('about','About',profile,checked?{brief:'brief',check:'check'}:{}),
    part('likes','Likes',likes,{kind:'list'}),
    part('private','Private',secret),
    ...(linked?[{...part('alias','About',profile,checked?{check:'check'}:{}),label:'Linked summary'}]:[])
  ]};
  const calls=[],hooks=[],revision={commit:'test'},hookText={};
  const addons={
    installed:()=>({record:revision}),
    page:async(id,pageId)=>id==='teston'&&pageId===page.id?structuredClone(page):null,
    action:async(id,action,input)=>{
      calls.push([id,action,input]);
      if(action==='brief')return {state:'done',message:hookText.brief??'Keep this short.'};
      if(hookText.refusal&&input.value==='Bad')return {state:'failed',message:hookText.refusal};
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
  return {hookText,chat,addons,store,profile,likes,secret,query,page,part,calls,hooks,revision,answer,draft,accept,prepare,contents,edit,conflicts};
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

test('chat validates intent and saves two independently bound notes as one group',async t=>{
  const f=fixture(t,{crossNote:true});
  const message='Change About and Likes.';
  const fields=[{field:'about',value:'Changed.',source_quote:message},{field:'likes',value:['coffee'],source_quote:message}];
  const question='What is in About?';
  assert.deepEqual(await f.answer(async()=>({reply:'About',edit_intent:null,field_changes:[
    {...fields[0],source_quote:question}
  ]}),{message:question}),{reply:'About'});
  const aboutOnly='Change About.';
  assert.deepEqual(await f.answer(async()=>({reply:'About',edit_intent:{fields:['about'],source_quote:question},field_changes:[
    {...fields[0],source_quote:question}
  ]}),{message:question,field:'about'}),{reply:'About'});
  assert.equal((await f.answer(async()=>({reply:'Draft',edit_intent:{fields:['likes'],source_quote:aboutOnly},field_changes:[
    {...fields[1],source_quote:aboutOnly}
  ]}),{message:aboutOnly})).proposal,undefined);
  assert.equal((await f.answer(async()=>({reply:'Draft',edit_intent:{fields:['about'],source_quote:aboutOnly},field_changes:[
    {...fields[1],source_quote:aboutOnly}
  ]}),{message:aboutOnly})).proposal,undefined);
  const {proposal,reply}=await f.answer(async()=>({reply:'Draft',
    edit_intent:{fields:['about','likes'],source_quote:message},field_changes:fields}),{message});
  const likes=()=>readSection(f.store.get('notes',f.likes.id).content,'Likes');
  assert.match(reply,/About, Likes/);
  assert.equal(readSection(f.contents(),'About'),'Original.');
  assert.equal(likes(),'- tea');
  f.edit(f.contents().replace('Keep.','Edited independently.'));
  assert.equal((await f.accept(proposal)).state,'saved');
  assert.equal(readSection(f.contents(),'About'),'Changed.');
  assert.equal(likes(),'- coffee');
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
    return {reply:'Draft',edit_intent:{fields:['about','likes'],source_quote:message},field_changes:[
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

for(const companion of [false,true]){
  test('a stale explicit no-op retains the approved footprint'+(companion?' and its companion':''),async t=>{
    const f=fixture(t,{crossNote:true});
    const message=companion?'Update About and Likes.':'Update Likes.';
    const changes={...(companion?{about:'New.'}:{}),likes:['tea']};
    const {proposal}=await f.answer(async()=>({
      reply:'Draft',edit_intent:{fields:Object.keys(changes),source_quote:message},
      field_changes:Object.entries(changes).map(([field,value])=>({field,value,source_quote:message}))
    }),{message});
    f.store.save('notes',{id:f.likes.id,content:'## Likes\n\n- juice\n'});
    assert.equal((await f.accept(proposal)).state,'conflict');
    const byId=new Map(f.conflicts().map(item=>[item.record_id,item]));
    assert.equal(readSection(byId.get(f.likes.id).local.content,'Likes'),'- tea');
    if(companion)assert.equal(readSection(byId.get(f.profile.id).local.content,'About'),'New.');
    assert.equal(byId.size,companion?2:1);
    assert.equal(readSection(f.contents(),'About'),'Original.');
    assert.deepEqual(f.hooks,[]);
  });
}

for(const value of ['tea','coffee'])test('deletion on the final transaction reread aborts a group with proposed Likes '+value,async t=>{
  const f=fixture(t,{crossNote:true});
  const message='Update About and Likes.';
  const {proposal}=await f.answer(async()=>({
    reply:'Draft',edit_intent:{fields:['about','likes'],source_quote:message},field_changes:[
      {field:'about',value:'New.',source_quote:message},{field:'likes',value:[value],source_quote:message},
    ]
  }),{message});
  const file=f.store.fileOf.get('notes/'+f.likes.id);
  const freshen=f.store.freshen.bind(f.store);
  f.store.watch();
  t.after(()=>f.store.unwatch());
  f.store.freshen=files=>{
    if(files.includes(file)&&fs.existsSync(file))fs.unlinkSync(file);
    return freshen(files);
  };
  assert.equal((await f.accept(proposal)).state,'conflict');
  assert.equal(fs.existsSync(file),false);
  assert.equal(readSection(f.contents(),'About'),'Original.');
  const byId=new Map(f.conflicts().map(item=>[item.record_id,item]));
  assert.equal(byId.get(f.likes.id).remote,null);
  assert.equal(readSection(byId.get(f.likes.id).base.content,'Likes'),'- tea');
  assert.equal(readSection(byId.get(f.likes.id).local.content,'Likes'),'- '+value);
  assert.equal(readSection(byId.get(f.profile.id).local.content,'About'),'New.');
  const retained=conflictView(f.store,byId.get(f.likes.id).id);
  assert.equal(retained.source_missing,true);
  assert.equal(retained.current,null);
  assert.equal(readSection(retained.local.content,'Likes'),'- '+value);
  assert.throws(()=>resolveSavedConflict(f.store,{id:retained.id,choice:'local',expected_hash:null}),/current record is missing/);
  assert.deepEqual(f.hooks,[]);
});

test('checked revisions reach the model and unusable draft references stop the turn',async t=>{
  const f=fixture(t);
  const {proposal}=await f.draft('New.');
  const {proposal:ready}=await f.prepare(proposal,{about:'My revision.'});
  const message='Shorter please.';
  const followup=await f.answer(async({context})=>{
    assert.equal(context.active_draft.find(item=>item.id==='about').value,'My revision.');
    return {reply:'Draft',edit_intent:{fields:['about'],source_quote:message},
      field_changes:[{field:'about',value:'Short.',source_quote:message}]};
  },{message,field:'about',proposal_id:ready.id});
  assert.ok(followup.proposal);
  const unavailable=provider=>f.answer(provider,{message,field:'about',proposal_id:ready.id});
  const unreachable=()=>assert.fail('An unusable draft must not reach the provider');
  assert.equal((await f.accept(followup.proposal)).state,'saved');
  assert.equal((await f.answer(unreachable,{message,proposal_id:followup.proposal.id})).draftUnavailable,true);
  assert.equal((await unavailable(unreachable)).draftUnavailable,true);
  f.store.save('notes',{id:f.secret.id,ai_visibility:'visible'});
  assert.equal((await unavailable(unreachable)).draftUnavailable,true);
  f.chat.drafts.delete(ready.id);
  assert.equal((await unavailable(unreachable)).draftUnavailable,true);
});

test('a private name in the synthetic Draft message does not block another field',async t=>{
  const f=fixture(t);
  f.page.parts.find(part=>part.id==='private').label='Field';
  assert.ok((await f.draft('New.')).proposal);
  assert.match((await f.answer(()=>assert.fail(),{message:'What is in Field?'})).reply,/private/);
});

test('a declared brief failure blocks dependent drafts but empty guidance succeeds',async t=>{
  const f=fixture(t,{checked:true});
  const draft=()=>f.answer(()=>assert.fail('The brief failed'),{draft:true,field:'about'});
  for(const result of [null,{state:'failed'},{state:'ask'},{state:'working'}]){
    f.addons.action=async()=>result;
    assert.match((await draft()).reply,/guidance for About/);
  }
  f.addons.action=async()=>({state:'done'});
  assert.ok((await f.draft('New.')).proposal);
});

test('failed and malformed linked hooks block linked drafts while other fields remain available',async t=>{
  const f=fixture(t,{linked:true});
  const linked=f.page.parts.find(part=>part.id==='alias');
  linked.brief='brief';
  f.addons.action=async()=>({state:'failed'});
  assert.match((await f.draft('New.')).reply,/guidance for Linked summary/);
  const message='Change About.';
  assert.match((await f.answer(async()=>({
    reply:'Draft',edit_intent:{fields:['about'],source_quote:message},
    field_changes:[{field:'about',value:'New.',source_quote:message}],
  }),{message})).reply,/guidance for Linked summary/);
  linked.aiHookInvalid=true;
  assert.match((await f.draft('New.')).reply,/invalid AI action/);
  const independent=await f.answer(async()=>({
    reply:'Draft',field_changes:[{field:'likes',value:['coffee']}],
  }),{draft:true,field:'likes'});
  assert.ok(independent.proposal);
});

test('cached recovery refreshes unrelated visibility but refuses a changed baseline',async t=>{
  const f=fixture(t);
  const {proposal}=await f.draft('New.');
  const recover=()=>f.chat.prepare('teston',{
    page:'profile',id:proposal.id,previous:proposal,values:{about:'Edited draft.'}
  },'session');
  f.store.save('notes',{id:f.secret.id,ai_visibility:'visible'});
  const ready=await recover();
  assert.equal(ready.state,'ready');
  await f.answer(async({context})=>{
    assert.equal(context.active_draft[0].value,'Edited draft.');
    return {reply:'I can see the draft.'};
  },{message:'What is in the draft?',field:'about',proposal_id:ready.proposal.id});
  f.edit(f.contents().replace('Original.','Newer manual words.'));
  assert.equal((await recover()).state,'expired');
});

test('concurrent turns both remain in history until visibility changes',async t=>{
  const f=fixture(t);
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const first=f.answer(async()=>{await pending;return {reply:'Original. quoted in the first turn'};},{message:'First question'});
  await f.answer(async()=>({reply:'Second reply'}),{message:'Second question'});
  release();
  await first;
  await f.answer(async({context})=>{
    assert.deepEqual(context.messages.map(item=>item.content),[
      'Second question','Second reply','First question','Original. quoted in the first turn',
    ]);
    return {reply:'Follow-up'};
  },{message:'Check history'});
  f.store.save('notes',{id:f.profile.id,ai_visibility:'hidden'});
  await f.answer(async input=>{
    assert.deepEqual(input.context.messages,[]);
    assert.doesNotMatch(JSON.stringify(input),/Original\.|quoted in the first turn/);
    return {reply:'Fresh turn'};
  },{message:'Check again'});
});

test('hidden field values never reach the model through a brief or a check refusal',async t=>{
  const f=fixture(t,{checked:true});
  f.hookText.brief='Keep it short. Note: HIDDEN-VALUE is private.';
  const seen=[];
  await f.answer(async({context})=>{
    seen.push(JSON.stringify(context));
    return {reply:'Drafting',field_changes:[{field:'about',value:'Fine.'}]};
  },{draft:true,field:'about'});
  assert.match(seen[0],/Keep it short\./);
  assert.match(seen[0],/\[hidden field\]/);
  assert.doesNotMatch(seen[0],/HIDDEN-VALUE/);

  const g=fixture(t,{linked:true,checked:true});
  g.hookText.refusal='Not allowed: HIDDEN-VALUE\n is the problem.';
  const requests=[];
  const {reply}=await g.answer(async req=>{
    requests.push(JSON.stringify(req.input));
    return {reply:'Draft',field_changes:[{field:'about',value:'Bad'}]};
  },{draft:true,field:'about'});
  assert.match(requests[1],/is the problem/);
  assert.doesNotMatch(requests[1],/HIDDEN-VALUE/);
  assert.doesNotMatch(reply,/HIDDEN-VALUE/);
  assert.match(reply,/\[hidden field\]/);
  assert.ok(g.calls.every(([,,input])=>!JSON.stringify(input).includes('HIDDEN-VALUE')));
});

test('redaction handles overlapping hidden values and cuts only after redacting',()=>{
  assert.equal(redactHidden('a Alice sees Dr Bob for anxiety',[['Alice','Carol'],'Alice sees Dr Bob for anxiety']),'a [hidden field]');
  assert.equal(redactHidden('x alpha  bravo y',['alpha','alpha bravo']),'x [hidden field] y');
  const long='z'.repeat(3990)+' secret words here';
  assert.doesNotMatch(redactHidden(long,['secret words here'],4000),/secret|words/);
});

// The guided walk (#1184) asks for each field's draft in the page's order, through the same field help.
test('guided walk: each step drafts only its own field and a missing fact asks before any draft',async t=>{
  const f=fixture(t,{checked:true});
  const order=f.page.parts.filter(part=>part.kind==='text'||part.kind==='list').map(part=>part.id);
  assert.deepEqual(order,['about','likes','private']);
  const seen=[];
  const step=(field,value,extra=[])=>async({context})=>{
    seen.push(context.addon_page.parts.map(part=>part.id));
    return {reply:'Draft',field_changes:[{field,value},...extra]};
  };
  // A step's draft that also changes another field is refused whole; nothing is proposed or written.
  const greedy=await f.answer(step('about','Walked about.',[{field:'likes',value:['walking']}]),{draft:true,field:'about'});
  assert.equal(greedy.proposal,undefined);
  const first=await f.answer(step('about','Walked about.'),{draft:true,field:'about'});
  assert.deepEqual(first.proposal.fields.map(field=>field.id),['about']);
  const second=await f.answer(step('likes',['walking']),{draft:true,field:'likes'});
  assert.deepEqual(second.proposal.fields.map(field=>field.id),['likes']);
  // A hidden field is never drafted, and its value never reaches the model on any step.
  assert.equal((await f.answer(step('private','Invented.'),{draft:true,field:'private'})).proposal,undefined);
  assert.ok(seen.every(ids=>!ids.includes('private')));
  assert.equal(readSection(f.contents(),'About'),'Original.');
  assert.equal(readSection(f.contents(),'Likes'),'- tea');
  const question=await f.answer(async()=>({reply:'What is the class called?',field_changes:[]}),{draft:true,field:'about'});
  assert.deepEqual(question,{reply:'What is the class called?'});
});

test('guided walk: asked in words, any notebook chat answers with the page link that starts the walk',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'addon-walk-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new Store(root),query=new QueryService(store);
  let installed=[{id:'godspeed-wingman',menu:'Dating',pages:[
    {id:'overview',title:'Overview',walk:false},{id:'your-way',title:'Your way',walk:true},{id:'photos',title:'Photos',walk:true},
  ]}];
  const addonNotebook={guidedPages:async()=>structuredClone(installed)};
  const calls=[];
  const domains=new Domains(query,{provider:async input=>{calls.push(input.kind);return {reply:'The ordinary chat answer'};},addonNotebook});
  const ask=(message,extra={conversation_id:'notebook:walk'})=>domains.invoke('conversation-chat',{...extra,message},{session:'local'});
  const yourWay=walkPath('godspeed-wingman','your-way');
  assert.equal(yourWay,'/dashboard/addons/godspeed-wingman/your-way?guide=1');
  assert.ok((await ask('help me with my dating profile')).reply.includes('('+yourWay+')'));
  assert.ok((await ask('Lead me through Photos, please')).reply.includes('('+walkPath('godspeed-wingman','photos')+')'));
  assert.ok((await ask('Hilf mir bei meinem Dating-Profil')).reply.includes('('+yourWay+')'));
  const note=store.save('notes',{title:'Current note',content:'Current'});
  assert.ok((await domains.invoke('note-chat',{note_id:note.id,message:'walk me through your way'},{session:'local'})).reply.includes('('+yourWay+')'));
  assert.deepEqual(calls,[]);
  assert.equal(store.list('conversation_messages').filter(m=>m.source_app==='addon-walk').length,4);
  // Without such a page, or for anything else, it is an ordinary chat turn.
  assert.equal((await ask('help me with my taxes')).reply,'The ordinary chat answer');
  assert.equal((await ask('what is on my dating calendar?')).reply,'The ordinary chat answer');
  assert.equal((await ask('lead me through Overview')).reply,'The ordinary chat answer');
  installed=[];
  assert.equal((await ask('help me with my dating profile')).reply,'The ordinary chat answer');
  assert.equal(calls.filter(kind=>kind==='conversation-chat').length,4);
});
