import {readAddonPage} from '../shared/addon-page.mts';
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import childProcess,{execFile} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {promisify} from 'node:util';
import {createService} from '../server/main.mjs';
import {hash} from '../core/records/store.mjs';
import {previewFields} from '../core/addon-field-preview.mjs';
import {applyField,projectField,readSection,writeSection} from '../core/addon-fields.mjs';
import {validatePages} from '../core/addon-notebook.mjs';
// An add-on's pages in the notebook (#1182), against a local test add-on: nothing reaches GitHub.
const pagesVerb='pages';
const stopFiles={setting:'stop-stage',marker:'stop-pid',observation:'stop-pid-observation'};
const stopStage=([verb,action])=>verb==='action'?action:verb;
const program=`import fs from 'node:fs';
const w=process.env.GODSPEED_WORKSPACE,[,,verb,...rest]=process.argv;
const stopStage=${stopStage};
const stopFiles=${JSON.stringify(stopFiles)};
const setting=w+'/'+stopFiles.setting,stage=stopStage([verb,...rest]);
if(fs.existsSync(setting)&&fs.readFileSync(setting,'utf8')===stage){
  const marker=w+'/'+stopFiles.marker,staging=marker+'.tmp';
  if(stage===${JSON.stringify(pagesVerb)}){
    const write=fs.writeFileSync, rename=fs.renameSync, copy=fs.copyFileSync;
    const observations={};
    const readMarker=()=>fs.existsSync(marker)?fs.readFileSync(marker,'utf8'):null;
    fs.writeFileSync=(file,value)=>{
      // Sample after the writer opens its destination, before it writes any bytes.
      const fd=fs.openSync(file,'w');
      try{
        observations.duringWrite=readMarker();
        write(fd,value);
      }finally{fs.closeSync(fd);}
    };
    fs.copyFileSync=(source,destination)=>{
      // Expose the destination open that a native copy would otherwise hide.
      fs.closeSync(fs.openSync(destination,'w'));
      observations.duringCopy=readMarker();
      copy(source,destination);
    };
    fs.renameSync=(source,destination)=>{
      observations.beforeRename=readMarker();
      observations.staged=fs.readFileSync(source,'utf8');
      rename(source,destination);
      observations.afterRename=readMarker();
    };
    try{
      publishPid();
    }finally{
      fs.writeFileSync=write;
      fs.renameSync=rename;
      fs.copyFileSync=copy;
      const observation=w+'/'+stopFiles.observation;
      write(observation+'.tmp',JSON.stringify(observations));
      rename(observation+'.tmp',observation);
    }
  }else{
    publishPid();
  }
  function publishPid(){
    fs.writeFileSync(staging,String(process.pid));
    fs.renameSync(staging,marker);
  }
  await new Promise(resolve=>setTimeout(resolve,30000));
}
if(verb===${JSON.stringify(pagesVerb)}){const m=JSON.parse(fs.readFileSync(w+'/model.json','utf8'));if(m==='bad'){process.stdout.write('not json');process.exit(0)}if(m==='fail')process.exit(2);console.log(JSON.stringify(m));}
else if(verb==='remove')process.exit(rest.includes('--yes')?0:2);
else if(verb==='check')process.exit(3);
else if(verb==='changed'){if(fs.existsSync(w+'/fail-changed'))process.exit(2);fs.appendFileSync(w+'/changed.txt',rest.join(' ')+'\\n');}
else if(verb==='action'&&rest[0]==='patch-save'){
  // Saves the way the Wingman's apps-save-patch does: only the values sent, each checked against
  // the hash of the value the page showed (cut to 8,000 characters).
  const {createHash}=await import('node:crypto');
  const input=JSON.parse(fs.readFileSync(0,'utf8')),m=JSON.parse(fs.readFileSync(w+'/model.json','utf8'));
  fs.appendFileSync(w+'/received-save.jsonl',JSON.stringify(input)+'\\n');
  const app=m.pages[0].parts.find(p=>p.id==='apps').sections[0].apps.find(a=>a.id===input.app);
  const base=JSON.parse(input.base),fields=JSON.parse(input.fields??'{}'),sha=v=>createHash('sha256').update(v).digest('hex');
  if(input.name!==undefined&&base.name!==sha(app.name)||
    Object.keys(fields).some(id=>base['field:'+id]!==sha(app.fields.find(f=>f.id===id).value.slice(0,8000)))){
    console.log(JSON.stringify({state:'failed',message:'Stale',refresh:true}));
  }else{
    if(input.name!==undefined)app.name=input.name;
    for(const [id,value] of Object.entries(fields))app.fields.find(f=>f.id===id).value=value;
    fs.writeFileSync(w+'/model.json',JSON.stringify(m));
    console.log(JSON.stringify({state:"done",message:'Saved',refresh:true}));
  }
}
else if(verb==='action'){const input=fs.readFileSync(0,'utf8');console.log(JSON.stringify({state:'done',message:'Did '+rest[0]+' with '+input,refresh:true,html:'<b>x</b>'}))}
else if(verb==='job')console.log(JSON.stringify({state:'working',message:'Halfway',progress:0.5}));`;
const model=bind=>({format:1,menu:{title:'Dating',icon:'heart'},pages:[{id:'profile',title:'Profile',intro:'Set up your profile.',parts:[
  {kind:'text',id:'about',title:'About',label:'About you',guide:'Use your own words.',bind},{kind:'list',id:'likes',title:'Likes',bind:{...bind,section:'Likes'}},
  {kind:'people',id:'dates',title:'Dates',filter:{property:'relationship',value:'date'}},{kind:'action',id:'go',title:'Go',action:'refresh',label:'Go'},{kind:'blink',id:'x'},{kind:'choice',id:'pick',value:'tea',choices:[{id:'tea',title:'Tea'}],action:'pick'}]}]});
const installationToken="fixture-installation-token";
async function world(modelValue,provider){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-addon-pages-')),copy=path.join(root,'.godspeed','addons','teston'),catalog=path.join(root,'catalog.json');
  const script='teston.mjs',entrypoint=path.join(copy,script);
  fs.mkdirSync(copy,{recursive:true});fs.writeFileSync(entrypoint,program);
  fs.writeFileSync(path.join(root,'.godspeed','addons','added.json'),JSON.stringify({teston:{commit:'c1',checked_at:'2026-11-28T00:00:00Z'}}));
  fs.writeFileSync(catalog,JSON.stringify([{id:'teston',name:'the Teston',repository:'acme/teston',description:'Test.',setup:[script,'setup'],check:[script,'check'],remove:[script,'remove'],pages:[script,pagesVerb],changed:[script,'changed']}]));
  fs.writeFileSync(path.join(root,'model.json'),JSON.stringify(modelValue??model({note:'Dating Profile.md',section:'About'})));
  const previous=process.env.GODSPEED_ADDON_CATALOG;process.env.GODSPEED_ADDON_CATALOG=catalog;
  const service=await createService({root,port:0,webPort:0,token:installationToken,provider}),base='http://127.0.0.1:'+service.address.port;
  const get=async route=>{const r=await fetch(base+route);return {status:r.status,body:await r.json()};};
  const post=async(route,value)=>{const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});return {status:r.status,body:await r.json()};};
  const close=async()=>{await service.close();fs.rmSync(root,{recursive:true,force:true});if(previous===undefined)delete process.env.GODSPEED_ADDON_CATALOG;else process.env.GODSPEED_ADDON_CATALOG=previous;};
  return {root,service,base,catalog,entrypoint,get,post,close};
}
const about={note:'Dating Profile.md',section:'About'};
const bindingOf=({note,section})=>hash([note,section]);
const ABOUT=bindingOf(about);
const LIKES=bindingOf({...about,section:'Likes'});
const NOTE='# Dating\n\n## About\n\nOld words.\n\n## Likes\n\n- tea\n\n## Other\n\nKeep me.\n';

test('sections are read and replaced without touching the rest of the note',()=>{
  assert.equal(readSection(NOTE,'About'),'Old words.');assert.equal(readSection(NOTE,'Missing'),'');
  assert.equal(writeSection(NOTE,'About','New.'),'# Dating\n\n## About\n\nNew.\n\n## Likes\n\n- tea\n\n## Other\n\nKeep me.\n');
  assert.match(writeSection('Intro','Likes','- a'),/Intro\n\n## Likes\n\n- a\n$/);
  const nested='About\n=====\n\nFirst.\n\n  ### Other   details ###\n\nKeep.\n';
  assert.equal(readSection(nested,'About'),'First.\n\n  ### Other   details ###\n\nKeep.');
  assert.equal(readSection(nested,'Other details'),'Keep.');
  assert.equal(writeSection(nested,'About',readSection(nested,'About').replace('First.','New.')),nested.replace('First.','New.'));
  assert.equal(writeSection(nested,'Other details','Also new.'),nested.replace('Keep.','Also new.'));
});

test('bound saves preserve nested text, neighboring sections and note history across repeated writes',async()=>{
  const w=await world();
  try{
    const nested='Old words.\n\n### Details\n\nKeep these details.';
    const original=NOTE.replace('Old words.',nested);
    const note=w.service.store.save('notes',{title:'Dating Profile',content:original});
    const save=(value,base)=>w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value,base});
    const read=async()=>(await w.get('/api/addons/teston/pages/profile')).body.parts[0].value;
    assert.equal(await read(),nested);
    for(const fence of ['`'.repeat(3),'~~~~']){
      assert.equal((await save(nested+'\n'+fence+'js\nunfinished',nested)).status,400);
      assert.equal(w.service.store.get('notes',note.id).content,original);
    }
    const code='~~~md\n## A literal heading\n~~~';
    const first=nested.replace('Old words.',code),second=first.replace(code,'Replaced.');
    assert.equal((await save(first,await read())).status,200);
    assert.equal(await read(),first);
    assert.equal((await save(second,await read())).status,200);
    assert.equal(w.service.store.get('notes',note.id).content,original.replace(nested,second));
    assert.ok(w.service.store.list('record_history').length>=2);
  }finally{await w.close();}
});

test('text saves and AI previews allow nested matches only when the original binding stays put',async()=>{
  const w=await world();
  try{
    const note=w.service.store.save('notes',{title:'Dating Profile',content:NOTE});
    const original=NOTE;
    for(const nested of ['about','ABOUT']){
      w.service.store.save('notes',{id:note.id,content:original});
      const value='New words.\n\n### '+nested+'\n\nNested.';
      const result=await w.post('/api/addons/teston/field',{
        page:'profile',part:'about',binding:ABOUT,value,base:'Old words.'
      });
      assert.equal(result.status,200,nested);
      assert.equal(w.service.store.get('notes',note.id).content,original.replace('Old words.',value));
      assert.equal(readSection(w.service.store.get('notes',note.id).content,'About'),value);
      assert.equal(readSection(w.service.store.get('notes',note.id).content,'Other'),'Keep me.');
      const fields=new Map([['about',{part:{bind:about,kind:'text'},note:{...note,content:original}}]]);
      assert.doesNotThrow(()=>previewFields(fields,new Map([['about',value]])));
    }
    const invalid=[
      {original:NOTE.replace('## About\n\nOld words.\n\n',''),base:'',value:'New words.\n\n### About\n\nNested.'},
      {original:NOTE,base:'Old words.',value:'New words.\n\n## About\n\nSplit.'},
      {original:NOTE.replace('## About','## about'),base:'Old words.',value:'New words.\n\n### About\n\nRedirect.'},
    ];
    for(const {original,base,value} of invalid){
      w.service.store.save('notes',{id:note.id,content:original});
      assert.equal((await w.post('/api/addons/teston/field',{
        page:'profile',part:'about',binding:ABOUT,value,base
      })).status,400);
      const fields=new Map([['about',{part:{bind:about,kind:'text'},note:{...note,content:original}}]]);
      assert.throws(()=>previewFields(fields,new Map([['about',value]])),{status:400});
      assert.equal(w.service.store.get('notes',note.id).content,original);
    }
    assert.match(applyField(NOTE,'Likes',true,['### Likes']),/^- ### Likes$/m);
  }finally{await w.close();}
});

test('case matching includes Greek final sigma and treats punctuation literally',()=>{
  for(const [stored,binding] of [['ς (a+b)','Σ (A+B)'],['İ','i\u0307']]){
    const note='## '+stored+'\n\nExisting.\n';
    assert.equal(readSection(note,binding),'Existing.');
    assert.equal(applyField(note,binding,false,'Updated.'),note.replace('Existing.','Updated.'));
    assert.throws(()=>applyField(note,binding,false,'Updated.\n\n### '+binding),{status:400});
  }
  assert.equal(readSection('## σ (a+b)\nFirst.\n## Σ (A+B)\nExact.','Σ (A+B)'),'Exact.');
});

test('bound text and lists match uppercase expansions in both directions',()=>{
  for(const [left,right] of [['Straße','STRASSE'],['ﬃ','FFI'],['ΐ','Ϊ́'],['ΐ','Ϊ́'],['ΰ','Ϋ́'],['ῒ','Ϊ̀'],['ΐ','Ϊ́'],['ῗ','Ϊ͂'],['ῢ','Ϋ̀'],['ΰ','Ϋ́'],['ῧ','Ϋ͂'],['և','ԵՒ']]){
    for(const [stored,section] of [[left,right],[right,left]]){
      const bind={...about,section};
      for(const list of [false,true]){
        const original='## '+stored+'\n\n'+(list?'- ':'')+'Old.\n\n## Other\n\nKeep.\n';
        const value=list?['New.']:'New.';
        const updated=original.replace('Old.','New.');
        assert.deepEqual(projectField(original,section,list).value,list?['Old.']:'Old.');
        assert.equal(applyField(original,section,list,value),updated);
        assert.deepEqual(previewFields(
          new Map([['field',{part:{bind,kind:list?'list':'text'},note:{uid:'note',content:original}}]]),
          new Map([['field',value]])
        ).affected.get('field').value,value);
      }
    }
  }
});

test('bound text and list save in place through case variants and prefer an exact heading',async()=>{
  const w=await world();
  try{
    const original=NOTE.replace('## About','## about').replace('## Likes','## likes');
    const note=w.service.store.save('notes',{title:'Dating Profile',content:original});
    const read=async()=>(await w.get('/api/addons/teston/pages/profile')).body.parts;
    const save=(part,binding,value,base)=>w.post('/api/addons/teston/field',{page:'profile',part,binding,value,base});
    const [text,list]=await read();
    assert.equal(text.value,'Old words.');
    assert.deepEqual(list.items,['tea']);
    assert.equal((await save('about',ABOUT,'New words.',text.value)).status,200);
    assert.equal((await save('likes',LIKES,['coffee'],list.base)).status,200);
    const updated=original.replace('Old words.','New words.').replace('- tea','- coffee');
    assert.equal(w.service.store.get('notes',note.id).content,updated);

    const withExact=updated+'\n## About\n\nExact text.\n';
    w.service.store.save('notes',{...w.service.store.get('notes',note.id),content:withExact});
    assert.equal((await read())[0].value,'Exact text.');
    assert.equal((await save('about',ABOUT,'New exact text.','Exact text.')).status,200);
    assert.equal(w.service.store.get('notes',note.id).content,withExact.replace('Exact text.','New exact text.'));
  }finally{await w.close();}
});

test('reserved notebook notes cannot be linked or written to',async()=>{
  const reserved='./_system/Reserved.md';
  const declaration=model({note:reserved,section:'About'});
  declaration.pages[0].parts.push({kind:'note',id:'reserved',note:reserved});
  const w=await world(declaration);
  try{
    const note=w.service.store.save('notes',{title:'Reserved',content:NOTE});
    const file=path.join(w.service.store.recordsRoot,'_system/Reserved.md');
    fs.renameSync(w.service.store.fileOf.get('notes/'+note.id),file);
    const page=(await w.get('/api/addons/teston/pages/profile')).body;
    assert.equal(page.parts[0].value,'');
    assert.equal(page.parts.at(-1).noteId,'');
    assert.equal((await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:bindingOf(declaration.pages[0].parts[0].bind),value:'x',base:''})).status,404);
    assert.match(fs.readFileSync(file,'utf8'),/Old words/);
  }finally{await w.close();}
});

test('a CRLF section loads and saves in place, and a mismatched target writes nothing',async()=>{
  const w=await world();
  try{
    const original=NOTE.replace(/\n/g,'\r\n');
    const note=w.service.store.save('notes',{title:'Dating Profile',content:original});
    const file=w.service.store.fileOf.get('notes/'+note.id);
    const before=fs.readFileSync(file,'utf8');
    const read=async()=>(await w.get('/api/addons/teston/pages/profile')).body.parts[0].value;
    const input={page:'profile',part:'about',binding:ABOUT,value:'First.\nSecond.',base:'Old words.'};
    assert.equal(await read(),input.base);
    for(const extra of [{note:'Other.md'},{bind:{note:'Other.md'}}]){
      assert.equal((await w.post('/api/addons/teston/field',{...input,...extra})).status,400);
      assert.equal(fs.readFileSync(file,'utf8'),before);
      assert.equal(fs.existsSync(path.join(w.root,'changed.txt')),false);
    }
    assert.equal((await w.post('/api/addons/teston/field',input)).status,200);
    assert.equal(await read(),input.value);
    assert.equal(w.service.store.get('notes',note.id).content,original.replace('Old words.','First.\r\nSecond.'));
    assert.ok(w.service.store.list('record_history').length);
  }finally{await w.close();}
});

test('equal text in a new binding cannot redirect a draft to another section or note',async()=>{
  const w=await world();
  try{
    const original=NOTE.replace('Keep me.','Old words.');
    const note=w.service.store.save('notes',{title:'Dating Profile',content:original});
    const other=w.service.store.save('notes',{title:'Other Profile',content:NOTE});
    const loaded=(await w.get('/api/addons/teston/pages/profile')).body.parts[0];
    const input={page:'profile',part:'about',value:'My draft.',base:loaded.value,binding:loaded.binding};
    for(const target of [{...about,section:'Other'},{...about,note:'Other Profile.md'}]){
      fs.writeFileSync(path.join(w.root,'model.json'),JSON.stringify(model(target)));
      const response=await w.post('/api/addons/teston/field',input);
      assert.equal(w.service.store.get('notes',note.id).content,original);
      assert.equal(w.service.store.get('notes',other.id).content,NOTE);
      assert.equal(fs.existsSync(path.join(w.root,'changed.txt')),false);
      assert.equal(response.status,409);
    }
    assert.equal(loaded.binding,ABOUT);
    const {binding,...unbound}=input;
    const response=await w.post('/api/addons/teston/field',unbound);
    assert.equal(response.status,400);
    assert.equal(w.service.store.get('notes',other.id).content,NOTE);
    assert.equal(fs.existsSync(path.join(w.root,'changed.txt')),false);
  }finally{await w.close();}
});

test('menu titles stay complete and malformed known parts fall back to unsupported content',async()=>{
  const declaration=model({note:'Dating Profile.md',section:'About'});
  declaration.menu.title='A long add-on title '.repeat(10)+'with an ending';
  declaration.pages[0].parts.push(...['', 'bad id', 123, 'about'].map(id=>({kind:'steps',id,steps:[{title:'Invalid step'}]})));
  const w=await world(declaration);
  try{
    const menus=(await w.get('/api/addons')).body.addons;
    assert.equal(menus.find(a=>a.id==='teston').pages.title,declaration.menu.title);
    const page=(await w.get('/api/addons/teston/pages/profile')).body;
    assert.deepEqual(page.parts.slice(-4),Array.from({length:4},()=>({kind:'unknown'})));
  }finally{await w.close();}
});

test('step destinations and a page conversation survive validation while invalid destinations do not',async()=>{
  const declaration=model({note:'Dating Profile.md',section:'About'});
  declaration.pages[0].chat={label:'Talk to Godspeed about a date',prompt:'I want help with a person or date.'};
  declaration.pages[0].parts.push({kind:'steps',id:'way',steps:[
    {title:'Photos',state:'current',page:'photos',part:'photo-guide'},
    {title:'Broken target',state:'todo',page:'../outside',part:'x'},
  ]});
  const w=await world(declaration);
  try{
    const page=(await w.get('/api/addons/teston/pages/profile')).body;
    assert.deepEqual(page.chat,declaration.pages[0].chat);
    assert.equal(Object.hasOwn(page,'walk'),false);
    for(const walk of [false,true,'false']){
      declaration.pages[0].walk=walk;
      fs.writeFileSync(path.join(w.root,'model.json'),JSON.stringify(declaration));
      const detail=(await w.get('/api/addons/teston/pages/profile')).body;
      if(typeof walk==='boolean')assert.equal(detail.walk,walk);
      else assert.equal(Object.hasOwn(detail,'walk'),false);
    }
    assert.deepEqual(page.parts.at(-1).steps,[
      {title:'Photos',state:'current',page:'photos',part:'photo-guide'},
      {title:'Broken target',state:'todo'},
    ]);
  }finally{await w.close();}
});

test('pages read fresh state and the menu refreshes after a saved field, action or finished job',async()=>{
  const w=await world();
  const menu=async()=> (await w.get('/api/addons')).body.addons.find(a=>a.id==='teston').pages.title;
  const setModel=title=>{
    const next=model({note:'Dating Profile.md',section:'About'});
    next.menu.title=title;
    next.pages[0].intro=title;
    fs.writeFileSync(path.join(w.root,'model.json'),JSON.stringify(next));
  };
  try{
    w.service.store.save('notes',{title:'Dating Profile',content:NOTE});
    assert.equal(await menu(),'Dating');
    setModel('Current');
    assert.equal(await menu(),'Dating');
    assert.equal((await w.get('/api/addons/teston/pages/profile')).body.intro,'Current');
    setModel('Done');
    assert.equal((await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value:'New words.',base:'Old words.'})).status,200);
    assert.equal((await w.get('/api/addons/teston/pages/profile')).body.intro,'Done');
    assert.equal(await menu(),'Done');
    setModel('After action');
    assert.equal((await w.post('/api/addons/teston/action',{page:'profile',part:'go',input:{}})).body.state,'done');
    assert.equal(await menu(),'After action');
    const choose=choice=>w.post('/api/addons/teston/action',{page:'profile',part:'pick',input:{choice}});
    assert.equal((await choose('coffee')).status,400);
    assert.match((await choose('tea')).body.message,/Did pick/);
    assert.equal(await menu(),'After action');
    setModel('After job');
    assert.equal((await w.get('/api/addons/teston/job/j-1')).body.state,'working');
    assert.equal(await menu(),'After action');
    fs.writeFileSync(w.entrypoint,program.replace("state:'working',message:'Halfway'","state:'done',message:'Done'"));
    assert.equal((await w.get('/api/addons/teston/job/j-1')).body.state,'done');
    assert.equal(await menu(),'After job');
  }finally{await w.close();}
});

test('tagged actions validate choices and reject a stale action tag',async()=>{
  const w=await world();
  try{
    const action=(part,action,input)=>w.post('/api/addons/teston/action',{page:'profile',part,action,input});
    assert.equal((await action('go','refresh',{})).body.state,'done');
    assert.equal((await action('pick','pick',{choice:'coffee'})).status,400);
    assert.match((await action('pick','pick',{choice:'tea'})).body.message,/Did pick/);
    for(const [part,input] of [['go',{answer:'Monday'}],['pick',{choice:'tea',answer:'Monday'}]]){
      const stale=await action(part,'old-command',input);
      assert.equal(stale.status,409);
      assert.match(stale.body.error,/changed this action/);
    }
  }finally{await w.close();}
});

test('app board move and patch save commands run through the authenticated action route',async()=>{
  const page=model(about);
  page.pages[0].parts.push({kind:'app-board',id:'apps',instruction:'Drag apps to arrange them.',assistantName:'Wingman',
    sections:[{id:'in-use',title:'In use',apps:[
      {id:'feeld',name:'Feeld',photoIds:['second','removed','first'],fields:[{id:'about',label:'About',input:'textarea',value:'Old text'}]},
    ]}],
    files:['first','second'].map(id=>({id,title:id,path:path.resolve(id+'.png'),mediaType:'image/png'})),
    actions:{move:'apps-move',savePatch:'apps-save-patch'}});
  const w=await world(page);
  try{
    const action=(command,input)=>w.post('/api/addons/teston/action',{page:'profile',part:'apps',action:command,input});
    const listing=await w.get('/api/addons/teston/pages/profile');
    assert.equal(listing.status,200);
    const board=readAddonPage(listing.body).parts.find(part=>part.id==='apps');
    assert.deepEqual(board.sections[0].apps[0].photoIds,['second','first']);
    assert.deepEqual(board.actions,{move:'apps-move',savePatch:'apps-save-patch'});
    const moved=await action('apps-move',{app:'feeld',section:'parked',index:'0'});
    assert.equal(moved.status,200);
    assert.match(moved.body.message,/Did apps-move/);
    assert.match(moved.body.message,/\"section\":\"parked\"/);
    const patch={app:'feeld',fields:JSON.stringify({about:'New text'}),photos:'[]',
      base:JSON.stringify({'field:about':hash('Old text'),photos:hash('["second","first"]')})};
    const patched=await action('apps-save-patch',patch);
    assert.equal(patched.status,200);
    assert.equal(patched.body.message,'Did apps-save-patch with '+JSON.stringify(patch));
    assert.equal((await action('apps-undeclared',{app:'feeld'})).status,404);
  }finally{await w.close();}
});

test('a rename through patch Save sends only the edit and keeps an untouched 8,001-character field whole',async()=>{
  const page=model(about);
  const bio='My long bio. '.padEnd(8001,'!');
  const app={id:'feeld',name:'Feeld',url:'https://example.com/',
    fields:[{id:'bio',label:'Bio',value:bio},{id:'handle',label:'Handle',value:'michael'}],photoIds:['first']};
  page.pages[0].parts.push({kind:'app-board',id:'apps',sections:[{id:'in-use',apps:[app]}],
    files:[{id:'first',path:path.resolve('first.png')}],actions:{save:'full-save',savePatch:'patch-save'}});
  const w=await world(page);
  try{
    const submit=(action,input)=>w.post('/api/addons/teston/action',{page:'profile',part:'apps',action,input});
    const listed=async()=>readAddonPage((await w.get('/api/addons/teston/pages/profile')).body).parts.find(p=>p.id==='apps').sections[0].apps[0];
    const stored=()=>JSON.parse(fs.readFileSync(path.join(w.root,'model.json'),'utf8')).pages[0].parts.find(p=>p.id==='apps').sections[0].apps[0];
    const received=()=>fs.readFileSync(path.join(w.root,'received-save.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
    assert.equal((await listed()).fields[0].value,bio.slice(0,8000));
    // The editor's rename: the new name and the hash of the name it was editing, nothing else.
    const rename={app:'feeld',name:'My Feeld',base:JSON.stringify({name:hash('Feeld')})};
    // The add-on's full-profile Save is not reachable: the notebook only shows 8,000 characters
    // of each field, so it cannot rebuild a whole profile without cutting long text.
    const original=await submit('full-save',rename);
    assert.equal(original.status,404);
    assert.equal(original.body.message,undefined);
    const saved=await submit('patch-save',rename);
    assert.equal(saved.status,200);
    assert.equal(saved.body.state,'done');
    assert.deepEqual(received(),[rename]);
    assert.equal(stored().name,'My Feeld');
    assert.equal(stored().fields[0].value.length,8001);
    assert.equal(stored().fields[0].value,bio);
    assert.equal((await listed()).name,'My Feeld');
    // A second rename from the old name reaches the add-on, which refuses it as stale.
    const stale=await submit('patch-save',{...rename,name:'Stale name'});
    assert.equal(stale.body.state,'failed');
    assert.equal(stored().name,'My Feeld');
    assert.equal(stored().fields[0].value,bio);
  }finally{await w.close();}
});

test('unsigned requests cannot use any of the integrated add-on endpoints',async()=>{
  const w=await world();
  try{
    const web='http://127.0.0.1:'+w.service.webAddress.port;
    assert.equal((await fetch(web+'/api/functions/addon-chat',{method:'POST',body:'{}'})).status,401);
    for(const [route,method] of [['','GET'],['/events','GET'],['/teston/pages/profile','GET'],['/teston/field','POST'],['/teston/field-proposal','POST'],['/teston/action','POST'],['/teston/job/j-1','GET']]){
      const response=await fetch(web+'/api/addons'+route,{method,body:method==='POST'?'{}':undefined});
      assert.equal(response.status,401,route);
      assert.equal((await response.json()).code,'SIGN_IN_REQUIRED');
    }
  }finally{await w.close();}
});

test('list conflict resolution compares the original Markdown and preserves other sections',async()=>{
  const w=await world();
  try{
    const original=NOTE.replace('- tea','* tea\n2. jam\n\n### Details\n\nKeep these too.');
    const note=w.service.store.save('notes',{title:'Dating Profile',content:original});
    const list=(await w.get('/api/addons/teston/pages/profile')).body.parts[1];
    assert.deepEqual(list.items,['tea','jam']);
    w.service.store.save('notes',{id:note.id,content:original.replace('2. jam','2. honey')});
    const write=base=>w.post('/api/addons/teston/field',{page:'profile',part:'likes',binding:LIKES,value:['wine'],base});
    const conflict=await write(list.base);
    assert.equal(conflict.status,409);
    assert.deepEqual(conflict.body.current,['tea','honey']);
    assert.equal((await write(conflict.body.base)).status,200);
    assert.equal(w.service.store.get('notes',note.id).content,original.replace('* tea\n2. jam','- wine'));
  }finally{await w.close();}
});

test('empty People filters show nobody and notes in Trash cannot be opened',async()=>{
  const declaration=model({note:'Dating Profile.md',section:'About'});
  declaration.pages[0].parts[2].filter={property:'relationship',value:''};
  declaration.pages[0].parts.push({kind:'note',id:'trash',note:'Trash/Discarded.md'});
  const w=await world(declaration);
  try{
    w.service.store.save('contacts',{name:'Nobody to match'});
    w.service.store.save('notes',{title:'Discarded',content:'Discarded text',is_trashed:true});
    const page=(await w.get('/api/addons/teston/pages/profile')).body;
    assert.deepEqual(page.parts[2].people,[]);
    assert.equal(page.parts.at(-1).noteId,'');
    declaration.pages[0].parts[2].filter.value='date';
    fs.writeFileSync(path.join(w.root,'model.json'),JSON.stringify(declaration));
    w.service.store.save('contacts',{name:'Visible person',relationship:'date'});
    w.service.store.save('contacts',{name:'Trashed person',relationship:'date',is_trashed:true});
    const refreshed=(await w.get('/api/addons/teston/pages/profile')).body;
    assert.deepEqual(refreshed.parts[2].people.map(person=>person.name),['Visible person']);
  }finally{await w.close();}
});

test('people discussions project only onto eligible matching contacts',async t=>{
  const declaration=model(about),parts=declaration.pages[0].parts,people=parts[2];
  const calls=[];
  const w=await world(declaration,async input=>{
    calls.push(input);
    return {reply:'Discussion reply',field_changes:[{field:'about',value:'An edit'}]};
  });
  t.after(w.close);
  const save=(name,relationship,extra={})=>w.service.store.save('contacts',{name,relationship,...extra});
  const a=save('Ada','date'),b=save('Bea','date',{ai_visibility:'hidden'}),c=save('Cam','friend');
  const topic={id:'prepare',title:'<b>Prepare</b>',prompt:'Plan with Ada.'};
  people.people=[{id:a.id,discussions:[topic]},{id:b.id,discussions:[{...topic,prompt:'Hidden prompt'}]},
    {id:c.id,discussions:[{...topic,prompt:'Unmatched prompt'}]}];
  const load=async()=>{
    fs.writeFileSync(path.join(w.root,'model.json'),JSON.stringify(declaration));
    return w.get('/api/addons/teston/pages/profile');
  };
  const {status,body}=await load();
  assert.equal(status,200);
  assert.deepEqual(new Map(body.parts[2].people.map(person=>[person.id,person])),new Map([
    [a.id,{id:a.id,name:'Ada',discussions:[topic]}],[b.id,{id:b.id,name:'Bea'}],
  ]));
  assert.doesNotMatch(JSON.stringify(body),/Hidden prompt|Unmatched prompt/);
  const discuss=(person,extra={})=>w.post('/api/functions/addon-chat',{
    addon:'teston',page:'profile',message:"Please show me today's brief.",
    discussion:{person,id:topic.id},...extra,
  });
  assert.deepEqual(await discuss(a.id),{status:200,body:{data:{reply:'Discussion reply'},error:null}});
  assert.deepEqual(calls[0].context.discussion,{...topic,person:{id:a.id,name:'Ada'}});
  assert.notEqual((await discuss(b.id)).status,200);
  assert.notEqual((await discuss(a.id,{field:'about'})).status,200);
  assert.equal(calls.length,1);
  const duplicate={...people,id:'another',people:[{id:a.id,discussions:[topic]}]};
  parts.push(duplicate);
  assert.equal((await load()).status,200);
  duplicate.people[0].discussions=[{...topic,prompt:'Conflict'}];
  assert.equal((await load()).status,503);
  parts.pop();
  people.people.push(people.people[0]);
  assert.equal((await load()).status,503);
  people.people.pop();
  people.people[0].discussions=[{...topic,html:'<p>bad</p>'}];
  assert.equal((await load()).status,503);
});

test('an add-on that answers pages gets a menu entry, a page with its values, writes through the note, and loses both when removed',async()=>{
  const w=await world();
  try{
    const note=w.service.store.save('notes',{title:'Dating Profile',content:NOTE});
    const listed=(await w.get('/api/addons')).body.addons.find(a=>a.id==='teston');
    assert.deepEqual(listed.pages,{title:'Dating',icon:'heart',pages:[{id:'profile',title:'Profile'}]});
    const page=(await w.get('/api/addons/teston/pages/profile')).body;
    assert.equal(page.intro,'Set up your profile.');
    assert.equal(page.parts[0].label,'About you');assert.equal(page.parts[0].guide,'Use your own words.');
    assert.equal(page.parts[5].value,'tea');
    assert.equal(page.parts[0].value,'Old words.');assert.deepEqual(page.parts[1].items,['tea']);assert.equal(page.parts[0].bind,undefined);
    assert.deepEqual(page.parts[4],{kind:'blink'});
    const saved=await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value:'New words.',base:'Old words.'});
    assert.equal(saved.status,200);assert.equal(saved.body.changed,true);
    const after=w.service.store.get('notes',note.id);
    assert.equal(after.content,NOTE.replace('Old words.','New words.'));assert.equal(after.revision,note.revision+1);
    assert.equal(fs.readFileSync(path.join(w.root,'changed.txt'),'utf8'),'--field about\n');
    assert.ok(w.service.store.list('record_history').length>0);
    fs.writeFileSync(path.join(w.root,'fail-changed'),'');
    const warning=await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value:'Still saved.',base:'New words.'});
    assert.equal(warning.status,200);assert.equal(warning.body.changed,false);assert.match(warning.body.message,/Saved/);
    assert.equal(w.service.store.get('notes',note.id).content,NOTE.replace('Old words.','Still saved.'));
    const list=await w.post('/api/addons/teston/field',{page:'profile',part:'likes',binding:LIKES,value:['tea','jam'],base:['tea']});
    assert.deepEqual(list.body.value,['tea','jam']);assert.match(w.service.store.get('notes',note.id).content,/- tea\n- jam\n/);
    const action=await w.post('/api/addons/teston/action',{page:'profile',part:'go',input:{a:1}});
    assert.deepEqual(action.body,{state:'done',message:'Did refresh with {"a":1}',refresh:true});
    assert.deepEqual((await w.get('/api/addons/teston/job/j-1')).body,{state:'working',message:'Halfway',refresh:false,progress:0.5});
    fs.rmSync(path.join(w.root,'.godspeed','addons','teston'),{recursive:true});fs.writeFileSync(path.join(w.root,'.godspeed','addons','added.json'),'{}');
    assert.equal((await w.get('/api/addons')).body.addons.find(a=>a.id==='teston').pages,undefined);
    assert.equal((await w.get('/api/addons/teston/pages/profile')).status,404);
  }finally{await w.close();}
});

test('a section changed since the page loaded it is not overwritten: nothing is written and both texts are kept',async()=>{
  const w=await world();
  try{
    const note=w.service.store.save('notes',{title:'Dating Profile',content:NOTE});
    w.service.store.save('notes',{id:note.id,content:NOTE.replace('Old words.','Someone else.')});
    const stale=await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value:'Mine.',base:'Old words.'});
    assert.equal(stale.status,409);assert.equal(stale.body.current,'Someone else.');
    assert.match(w.service.store.get('notes',note.id).content,/Someone else\./);assert.doesNotMatch(w.service.store.get('notes',note.id).content,/Mine\./);
    const kept=fs.readdirSync(path.join(w.root,'conflicts')).map(f=>JSON.parse(fs.readFileSync(path.join(w.root,'conflicts',f),'utf8')));
    assert.ok(kept.some(c=>c.local.content.includes('Mine.')&&c.remote.content.includes('Someone else.')));
    assert.equal(fs.existsSync(path.join(w.root,'changed.txt')),false);
    // A change elsewhere in the note is not a conflict.
    w.service.store.save('notes',{id:note.id,content:w.service.store.get('notes',note.id).content.replace('Keep me.','Elsewhere.')});
    const fine=await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value:'Mine.',base:'Someone else.'});
    assert.deepEqual(fine,{status:200,body:{state:'saved',value:'Mine.',changed:true}});
    assert.equal(w.service.store.get('notes',note.id).content,NOTE.replace('Old words.','Mine.').replace('Keep me.','Elsewhere.'));
    assert.equal(fs.readFileSync(path.join(w.root,'changed.txt'),'utf8'),'--field about\n');
  }finally{await w.close();}
});

test('bad ids, unknown parts and a bind outside the notebook are refused',async()=>{
  for(const note of ['../outside.md','/etc/passwd','sub\\\\x.md','Link.md']){
    const w=await world(model({note,section:'About'}));
    try{
      fs.writeFileSync(path.join(w.root,'secret.md'),'## About\n\nsecret\n');
      if(note==='Link.md')fs.symlinkSync(path.join(w.root,'secret.md'),path.join(w.service.store.recordsRoot,'Link.md'));
      const written=await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:bindingOf({note,section:'About'}),value:'x',base:''});
      assert.ok([400,404].includes(written.status),note+' '+written.status);
      assert.equal(fs.readFileSync(path.join(w.root,'secret.md'),'utf8'),'## About\n\nsecret\n');
      assert.equal((await w.get('/api/addons/teston/pages/profile')).body.parts[0].value,'');
    }finally{await w.close();}
  }
  const w=await world();
  try{
    for(const route of ['/api/addons/nope/pages/profile','/api/addons/teston/pages/missing','/api/addons/teston/job/..%2Fx'])assert.equal((await w.get(route)).status,404,route);
    assert.equal((await w.post('/api/addons/teston/field',{page:'profile',part:'dates',value:'x',base:''})).status,404);
    const note=w.service.store.save('notes',{title:'Dating Profile',content:NOTE});
    assert.equal((await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value:'one\n## Sub\ntwo',base:'Old words.'})).status,400);
    assert.equal(w.service.store.get('notes',note.id).content,NOTE);
    assert.equal((await w.post('/api/addons/teston/action',{page:'profile',part:'about',input:{}})).status,404);
  }finally{await w.close();}
});

test('an add-on whose pages fail has no entry and one plain line',async()=>{
  for(const bad of ['bad','fail',{format:1,pages:[]}]){
    const w=await world(bad);
    try{
      const listed=(await w.get('/api/addons')).body.addons.find(a=>a.id==='teston');
      assert.equal(listed.pages,undefined);assert.match(listed.pagesError,/did not say what its pages are/);
      const detail=await w.get('/api/addons/teston/pages/profile');
      assert.equal(detail.status,503);
      assert.equal(detail.body.pageRemoved,undefined);
      for(const operation of ['field','action']){
        assert.equal((await w.post('/api/addons/teston/'+operation,{page:'profile'})).status,404);
      }
    }finally{await w.close();}
  }
});


test('only a successful declaration confirms a missing page on a detail read',async()=>{
  const w=await world();
  try{
    const route='/api/addons/teston/pages/profile';
    assert.equal((await w.get(route)).status,200);
    fs.writeFileSync(path.join(w.root,'model.json'),JSON.stringify({format:1,pages:[{id:'other'}]}));
    assert.deepEqual(await w.get(route),{status:404,body:{error:'That page is not there.',pageRemoved:true}});
    assert.deepEqual(await w.get('/api/addons/unknown/pages/profile'),{status:404,body:{error:'That page is not there.'}});
  }finally{await w.close();}
});

test('list add, edit and remove preserve untouched Markdown, even when item labels match',async()=>{
  const w=await world();
  try{
    const original=NOTE.replace('- tea','* tea  \n  + nested   words\n2. tea\n\nPlain prose.').replaceAll('\n','\r\n');
    const note=w.service.store.save('notes',{title:'Dating Profile',content:original});
    const list=(await w.get('/api/addons/teston/pages/profile')).body.parts[1];
    assert.deepEqual(list.items,['tea','nested   words','tea','Plain prose.']);
    const save=(value,base,indices)=>w.post('/api/addons/teston/field',{page:'profile',part:'likes',binding:LIKES,value,base,indices});
    const added=await save([...list.items,'jam'],list.base,[0,1,2,3,null]);
    assert.equal(added.status,200);
    const withJam=original.replace('Plain prose.','Plain prose.\r\n- jam');
    assert.equal(w.service.store.get('notes',note.id).content,withJam);
    const edited=await save(['coffee',...added.body.value.slice(1)],added.body.base,[0,1,2,3,4]);
    assert.equal(edited.status,200);
    const withCoffee=withJam.replace('* tea  ','* coffee  ');
    assert.equal(w.service.store.get('notes',note.id).content,withCoffee);
    assert.equal((await save(['tea',...edited.body.value.slice(1)],edited.body.base,[0,1,2,3,4])).status,200);
    const restored=(await w.get('/api/addons/teston/pages/profile')).body.parts[1];
    assert.equal((await save(restored.items.slice(1),restored.base,[1,2,3,4])).status,200);
    assert.equal(w.service.store.get('notes',note.id).content,withJam.replace('* tea  \r\n',''));
  }finally{await w.close();}
});

test('unknown action and job states return the plain malformed-response failure',async()=>{
  const w=await world();
  try{
    fs.writeFileSync(w.entrypoint,program.replace("state:'done'","state:'unknown'").replace("state:'working'","state:'unknown'"));
    const expected={state:'failed',message:'The add-on did not answer.',refresh:false};
    assert.deepEqual((await w.post('/api/addons/teston/action',{page:'profile',part:'go',input:{}})).body,expected);
    assert.deepEqual((await w.get('/api/addons/teston/job/j-1')).body,expected);
  }finally{await w.close();}
});

test('installed actions project valid question choices and reject malformed choices',async()=>{
  const w=await world();
  try{
    const choices=[{id:'first',title:'<b>First</b>'}];
    const act=()=>w.post('/api/addons/teston/action',{page:'profile',part:'go',input:{}});
    for(const [declared,valid] of [[choices,true],[[...choices,...choices],false]]){
      const reply={state:'ask',message:'Which?',choices:declared};
      fs.writeFileSync(w.entrypoint,program.replace(/else if\(verb==='action'\).*\n/,"else if(verb==='action')console.log("+JSON.stringify(JSON.stringify(reply))+");\n"));
      assert.deepEqual((await act()).body,valid
        ?{...reply,refresh:false}
        :{state:'failed',message:'The add-on did not answer.',refresh:false});
    }
  }finally{await w.close();}
});

test('CLI removal notifies both connected notebook clients',async()=>{
  const w=await world();
  const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(),8000);
  try{
    const clients=await Promise.all(Array.from({length:2},async()=>{
      const response=await fetch(w.base+'/api/addons/events',{signal:controller.signal});
      assert.match(response.headers.get('content-type'),/^text\/event-stream/);
      const reader=response.body.getReader();
      let pending='';
      return async wanted=>{
        while(!pending.includes(wanted)){
          const {done,value}=await reader.read();
          assert.equal(done,false);
          pending+=Buffer.from(value).toString();
        }
        pending=pending.slice(pending.indexOf(wanted)+wanted.length);
      };
    }));
    await Promise.all(clients.map(read=>read('data: ["teston"]\n\n')));
    const cli=new URL('../bin/godspeed.mjs',import.meta.url);
    const {stdout}=await promisify(execFile)(process.execPath,[cli.pathname,'addon','remove','teston','--keep'],
      {env:{...process.env,GODSPEED_WORKSPACE:w.root,GODSPEED_ADDON_CATALOG:w.catalog},timeout:5000});
    assert.equal(JSON.parse(stdout).state,'removed');
    await Promise.all(clients.map(read=>read('data: []\n\n')));
  }finally{clearTimeout(deadline);controller.abort();await w.close();}
});

test('signed-in add-on chat prepares a checked revision and accepts only its session’s preview',async t=>{
  const declaration=model(about);
  const field=Object.assign(declaration.pages[0].parts[0],{brief:'context',check:'validate'});
  const w=await world(declaration);
  let spawnMock;
  try{
    const root='http://127.0.0.1:'+w.service.webAddress.port;
    const send=(route,data,cookie)=>fetch(root+route,{method:'POST',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(data)});
    const invitation=await (await send('/api/auth/bootstrap',{token:installationToken})).json();
    const invite=new URLSearchParams(invitation.path.split('#')[1]).get('invite');
    const credentials={username:'owner-test',password:'fixture password for add-on chat'};
    const setup=await send('/api/auth/setup',{...credentials,invite});
    assert.equal(setup.status,200);
    const cookie=response=>response.headers.get('set-cookie').split(';')[0];
    const first=cookie(setup),second=cookie(await send('/api/login',credentials));
    const note=w.service.store.save('notes',{title:'Dating Profile',content:NOTE});
    const loaded=(await w.get('/api/addons/teston/pages/profile')).body.parts[0];
    assert.equal(loaded.aiEligible,true);
    assert.equal(loaded.check,field.check);
    let calls=0;
    w.service.domains.provider=async request=>{
      calls++;
      assert.ok(request.context.addon_page.briefs[0].text.includes('Did '+field.brief));
      return {reply:'Draft prepared.',field_changes:[{field:'about',value:'Model draft.'}]};
    };
    const draft=await send('/api/functions/addon-chat',{addon:'teston',page:'profile',field:'about',draft:true,request_id:crypto.randomUUID()},first);
    assert.equal(draft.status,200);
    const {data:{proposal}}=await draft.json();
    assert.equal(calls,1);
    assert.equal(w.service.store.get('notes',note.id).content,NOTE);
    assert.equal(w.service.store.list('command_receipts').length,0);
    assert.equal(w.service.store.list('conversation_messages').length,0);
    const post=async(data,session=first)=>(await send('/api/addons/teston/field-proposal',{page:'profile',...data},session)).json();
    const {baseline,...invalidPrevious}=proposal;
    assert.equal(typeof baseline,'string');
    const malformed=await send('/api/addons/teston/field-proposal',{
      page:'profile',operation:'prepare',id:proposal.id,values:{about:'My revision.'},previous:invalidPrevious
    },first);
    assert.equal(malformed.status,400);
    const nullProposal=await send('/api/addons/teston/field-proposal',null,first);
    assert.equal(nullProposal.status,400);
    assert.equal((await nullProposal.json()).error,'Send a valid draft to prepare or save.');
    const revised=await post({operation:'prepare',id:proposal.id,values:{about:'My revision.'}});
    assert.equal(revised.state,'ready');
    const accept={operation:'accept',token:revised.proposal.token};
    assert.equal((await post(accept,second)).state,'expired');
    assert.equal((await post({operation:'accept',token:proposal.token})).state,'expired');
    assert.equal(w.service.store.get('notes',note.id).content,NOTE);
    assert.equal((await post(accept)).state,'saved');
    assert.equal((await post(accept)).state,'saved');
    assert.equal(w.service.store.get('notes',note.id).content,NOTE.replace('Old words.','My revision.'));
    assert.equal(fs.readFileSync(path.join(w.root,'changed.txt'),'utf8'),'--field about\n');
    const stageChildren=new Map();
    const spawn=childProcess.spawn;
    spawnMock=t.mock.method(childProcess,'spawn',(executable,args,options)=>{
      const child=spawn(executable,args,options);
      if(args?.[0]===w.entrypoint&&options?.env?.GODSPEED_WORKSPACE===w.root)
        stageChildren.set(stopStage(args.slice(1)),child);
      return child;
    });
    syncBuiltinESMExports();
    const marker=path.join(w.root,stopFiles.marker),setting=path.join(w.root,stopFiles.setting);
    const observation=path.join(w.root,stopFiles.observation);
    const readMarker=()=>{
      try{return fs.readFileSync(marker,'utf8');}
      catch(error){if(error.code==='ENOENT')return null;throw error;}
    };
    const markerContents=contents=>contents===null?'<missing>':JSON.stringify(contents);
    for(const stage of [pagesVerb,field.brief,field.check]){
      const request_id=crypto.randomUUID();
      stageChildren.clear();
      fs.writeFileSync(setting,stage);
      const started=performance.now();
      const pending=send('/api/functions/addon-chat',{addon:'teston',page:'profile',field:'about',draft:true,request_id},first);
      const settledPending=Promise.allSettled([pending]);
      let stop;
      try{
        await waitFor(()=>fs.existsSync(marker)&&
          (stage!==pagesVerb||fs.existsSync(observation)),{timeout:5000,message:()=>{
            return `PID marker for ${stage}: ${markerContents(readMarker())}; readiness timed out`;
          }});
        const readyAt=performance.now(),contents=readMarker();
        const child=stageChildren.get(stage),pid=child?.pid;
        const markerDetail=`PID marker for ${stage}: ${markerContents(contents)}; spawned PID: ${pid}`;
        assert.ok(Number.isSafeInteger(pid)&&pid>0,markerDetail);
        assert.equal(contents,String(pid),markerDetail);
        if(stage===pagesVerb){
          const samples=JSON.parse(fs.readFileSync(observation,'utf8'));
          assert.deepEqual(samples,{
            duringWrite:null,beforeRename:null,staged:String(pid),afterRename:String(pid)
          },`Expected atomic publication for ${stage}; ${markerDetail}`);
          t.diagnostic(`PID publication for ${stage}: ${JSON.stringify(samples)}`);
        }

        const stopAt=performance.now();
        stop=send('/api/chat/stop',{id:request_id},first);
        const stopped=await stop,interrupted=await pending;
        assert.equal(stopped.status,200);
        assert.notEqual(interrupted.status,200);
        const pollAt=performance.now();
        await waitFor(()=>{
          try{process.kill(pid,0);return false;}catch(error){if(error.code==='ESRCH')return true;throw error;}
        },{timeout:5000});
        t.diagnostic(`Stop ${stage}: PID ${pid}; ready ${(readyAt-started).toFixed(1)} ms; HTTP ${stopped.status}/${interrupted.status} settled in ${(pollAt-stopAt).toFixed(1)} ms; ESRCH ${(performance.now()-pollAt).toFixed(1)} ms into poll; exit code ${child.exitCode}, signal ${child.signalCode}`);
      }finally{
        stop??=send('/api/chat/stop',{id:request_id},first);
        await Promise.allSettled([stop,settledPending]);
      }
      fs.unlinkSync(marker);
      fs.unlinkSync(setting);
    }
  }finally{
    spawnMock?.mock.restore();
    syncBuiltinESMExports();
    await w.close();
  }
});

async function waitFor(ready,{timeout,message=()=> 'The add-on stage did not settle'}){
  const until=Date.now()+timeout;
  while(!ready()){
    if(Date.now()>=until)assert.fail(message());
    await new Promise(resolve=>setTimeout(resolve,20));
  }
}

test('malformed AI hooks disable help without removing manual text or list saves',async()=>{
  const declaration=model(about);
  declaration.pages[0].parts[0].brief=['invalid'];
  declaration.pages[0].parts[1].check='not a valid id';
  const w=await world(declaration);
  try{
    w.service.store.save('notes',{title:'Dating Profile',content:NOTE});
    const {body:page}=await w.get('/api/addons/teston/pages/profile');
    for(const [part,base,value] of [[page.parts[0],page.parts[0].value,'Manual text.'],[page.parts[1],page.parts[1].base,['coffee']]]){
      assert.equal(part.aiHookInvalid,true);
      assert.equal(part.aiVisible,true);
      assert.equal(part.aiEligible,false);
      assert.equal((await w.post('/api/addons/teston/field',{
        page:'profile',part:part.id,binding:part.binding,base,value
      })).status,200);
    }
  }finally{await w.close();}
});

test('installed People rows project optional presentation without changing discussion context',async t=>{
  const declaration=model(about),parts=declaration.pages[0].parts,people=parts[2];
  people.filter.value='dating';
  const calls=[];
  const w=await world(declaration,async input=>{
    calls.push(input);
    return {reply:'Discussion reply',field_changes:[{field:'about',value:'An edit'}]};
  });
  t.after(w.close);
  const save=(name,relationship,extra={})=>w.service.store.save('contacts',{name,relationship,...extra});
  const a=save('Ada','dating'),b=save('Bea','dating',{ai_visibility:'hidden'}),c=save('Cam','friend');
  const legacy=save('Legacy contact','dating');
  const nameless=[
    w.service.store.save('contacts',{relationship:'dating'}),
    ...[null,42,{first:'Mara'},['Mara'],''].map(name=>save(name,'dating')),
  ];
  const mara=save('Mara Klein','dating',{
    metadata:{wingman:{version:1,id:'p-4a5b6c',app:'feeld',stage:'date-planned'}},
    app_mappings:{feeld:{display_name:'Starling'},discord:{display_name:'mara.k'}},
  });
  const topic={id:'prepare',title:'<b>Prepare</b>',prompt:'Plan with Ada.'};
  const note='Feeld · date planned · your turn · date on 2026-12-12, 19:00, Café Nord';
  people.people=[
    {id:a.id,discussions:[topic],note:'Ada display line',open_tab:'profile'},
    {id:b.id,discussions:[{...topic,prompt:'Hidden prompt'}],note:'  Owner-only\nline ',open_tab:'unknown',app:'<b>feeld</b>'},
    {id:c.id,discussions:[{...topic,prompt:'Unmatched prompt'}],note:'Unmatched line'},
    {id:legacy.id,discussions:[topic]},
    {id:mara.id,person:'p-4a5b6c',name:'Producer name',note,open_tab:'conversation',app:'feeld',stage:'date-planned'},
  ];
  const load=async()=>{
    fs.writeFileSync(path.join(w.root,'model.json'),JSON.stringify(declaration));
    return w.get('/api/addons/teston/pages/profile');
  };
  const {status,body}=await load();
  assert.equal(status,200);
  const decoded=readAddonPage(body);
  assert.deepEqual(new Map(decoded.parts[2].people.map(person=>[person.id,person])),new Map([
    [a.id,{id:a.id,name:'Ada',note:'Ada display line',open_tab:'profile',discussions:[topic]}],
    [b.id,{id:b.id,name:'Bea',note:'Owner-only line'}],
    [legacy.id,{id:legacy.id,name:'Legacy contact',discussions:[topic]}],
    [mara.id,{id:mara.id,name:'Mara Klein',note,open_tab:'conversation',app:'feeld'}],
    ...nameless.map(({id})=>[id,{id,name:''}]),
  ]));
  assert.doesNotMatch(JSON.stringify(body),/Hidden prompt|Unmatched prompt/);
  const discuss=(person,extra={})=>w.post('/api/functions/addon-chat',{
    addon:'teston',page:'profile',message:"Please show me today's brief.",
    discussion:{person,id:topic.id},...extra,
  });
  assert.deepEqual(await discuss(a.id),{status:200,body:{data:{reply:'Discussion reply'},error:null}});
  assert.deepEqual(calls[0].context.discussion,{...topic,person:{id:a.id,name:'Ada'}});
  assert.doesNotMatch(JSON.stringify(calls[0]),/Ada display line|date planned|Owner-only line|Unmatched line|Producer name/);
  assert.notEqual((await discuss(b.id)).status,200);
  assert.notEqual((await discuss(a.id,{field:'about'})).status,200);
  assert.equal(calls.length,1);
  const duplicate={...people,id:'another',people:[{id:a.id,discussions:[topic]}]};
  parts.push(duplicate);
  assert.equal((await load()).status,200);
  duplicate.people[0].discussions=[{...topic,prompt:'Conflict'}];
  assert.equal((await load()).status,503);
  parts.pop();
  people.people[0].html='<p>bad</p>';
  assert.equal((await load()).status,503);
});

test('a field guide reaches Godspeed whole, up to 4000 characters',()=>{
  // Guides were cut at 1000 characters, mid-sentence: an add-on's guide lost its "never write" rules
  // and the one question to ask, which come last.
  const guide=['What it is for: '+'the people the person hopes to meet. '.repeat(30),'Never write: a stereotype.','Ask: what made you like a profile lately?'].join('\n');
  assert.ok(guide.length>1000&&guide.length<4000);
  const bind={note:'Dating/Profile.md',section:'Who I want to meet'};
  const page=pages=>validatePages({format:1,pages:[{id:'who',title:'Who I want to meet',parts:pages}]}).pages[0];
  const part=page([{kind:'text',id:'who',label:'Who I want to meet',guide,bind}]).parts[0];
  assert.equal(part.guide,guide.replace(/\s+/g,' ').trim());
  assert.match(part.guide,/Ask: what made you like a profile lately\?$/);
  assert.equal(page([{kind:'text',id:'who',guide:'x'.repeat(5000),bind}]).parts[0].guide.length,4000);
});

test('steps keep a valid action and a one-line sub, and drop an invalid action',()=>{
  const page=validatePages({format:1,pages:[{id:'photos',title:'Photos',parts:[{kind:'steps',id:'way',steps:[
    {title:'Pick',state:'done',action:'pick',sub:'  Choose\nscenes  '},
    {title:'Make',state:'current',action:'bad id'},
    {title:'Old',state:'todo',page:'photos',part:'way'},
    {title:'Long',state:'todo',sub:'x'.repeat(200)},
  ]}]}]}).pages[0];
  const steps=page.parts[0].steps;
  assert.deepEqual(steps.slice(0,3),[
    {title:'Pick',state:'done',action:'pick',sub:'Choose scenes'},
    {title:'Make',state:'current'},
    {title:'Old',state:'todo',page:'photos',part:'way'},
  ]);
  assert.equal(steps[3].sub.length,120);
});

test('a step action id must be a string',()=>{
  const steps=validatePages({format:1,pages:[{id:'p',title:'P',parts:[{kind:'steps',id:'way',steps:[{title:'A',action:1},{title:'B',action:['x']}]}]}]}).pages[0].parts[0].steps;
  assert.deepEqual(steps,[{title:'A',state:'todo'},{title:'B',state:'todo'}]);
});

async function signedIn(w){
  const root='http://127.0.0.1:'+w.service.webAddress.port;
  const send=(route,data,cookie)=>fetch(root+route,{method:'POST',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(data)});
  const invitation=await (await send('/api/auth/bootstrap',{token:installationToken})).json();
  const invite=new URLSearchParams(invitation.path.split('#')[1]).get('invite');
  const credentials={username:'owner-test',password:'fixture password for add-on chat'};
  const setup=await send('/api/auth/setup',{...credentials,invite});
  const cookie=setup.headers.get('set-cookie').split(';')[0];
  return {send,cookie};
}

test('a field whose note is gone is empty, cannot be written, and gets no Godspeed draft',async()=>{
  const w=await world();
  try{
    const page=(await w.get('/api/addons/teston/pages/profile')).body;
    const about=page.parts.find(p=>p.id==='about');
    assert.deepEqual({value:about.value,aiVisible:about.aiVisible,aiEligible:about.aiEligible},{value:'',aiVisible:false,aiEligible:false});
    const save=await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value:'Mine.',base:''});
    assert.deepEqual([save.status,save.body],[404,{error:'The note this page keeps its text in is not there.'}]);
    const {send,cookie}=await signedIn(w);
    w.service.domains.provider=async()=>({reply:'Draft.',field_changes:[{field:'about',value:'Model draft.'}]});
    const draft=await send('/api/functions/addon-chat',{addon:'teston',page:'profile',field:'about',draft:true,request_id:crypto.randomUUID()},cookie);
    assert.equal(draft.status,400);
  }finally{await w.close();}
});

test('a field in a hidden note is not drafted for and its neighbours stay as they are',async()=>{
  const w=await world();
  try{
    const note=w.service.store.save('notes',{title:'Dating Profile',content:NOTE,ai_visibility:'hidden'});
    const page=(await w.get('/api/addons/teston/pages/profile')).body;
    const about=page.parts.find(p=>p.id==='about');
    assert.deepEqual({value:about.value,aiVisible:about.aiVisible,aiEligible:about.aiEligible},{value:'Old words.',aiVisible:false,aiEligible:false});
    const {send,cookie}=await signedIn(w);
    w.service.domains.provider=async()=>({reply:'Draft.',field_changes:[{field:'about',value:'Model draft.'}]});
    const draft=await send('/api/functions/addon-chat',{addon:'teston',page:'profile',field:'about',draft:true,request_id:crypto.randomUUID()},cookie);
    assert.match((await draft.json()).data.reply,/private and can only be edited by hand/);
    assert.equal(w.service.store.get('notes',note.id).content,NOTE);
    const save=await w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value:'Mine.',base:'Old words.'});
    assert.equal(save.status,200);
    assert.equal(w.service.store.get('notes',note.id).content,NOTE.replace('Old words.','Mine.'));
  }finally{await w.close();}
});

test('two fields of one note saved at the same moment both reach the note',async()=>{
  const w=await world();
  try{
    const note=w.service.store.save('notes',{title:'Dating Profile',content:NOTE});
    const [a,b]=await Promise.all([
      w.post('/api/addons/teston/field',{page:'profile',part:'about',binding:ABOUT,value:'Mine.',base:'Old words.'}),
      w.post('/api/addons/teston/field',{page:'profile',part:'likes',binding:LIKES,value:['tea','jam'],base:'\n- tea\n'}),
    ]);
    assert.deepEqual([a.status,b.status],[200,200],JSON.stringify([a.body,b.body]));
    assert.equal(w.service.store.get('notes',note.id).content,NOTE.replace('Old words.','Mine.').replace('- tea','- tea\n- jam'));
  }finally{await w.close();}
});
