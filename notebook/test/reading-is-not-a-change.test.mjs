import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store,encode,readAheadOf,READ_AHEAD_LIMIT,IDENTITY_SETTLE_MS} from '../core/records/store.mjs';
import {SearchIndex} from '../core/index/search.mjs';
import {createService} from '../server/main.mjs';
import {recordsFolder,rememberWhatYouSaidRoot} from '../core/file-policy.mjs';

// #1720. On Windows the folder watcher reports a file whose last-access time moved because something read it.
// Such an event must cost one stat: no read, no index write, no sync round. A real edit (also one that puts
// the old write time back, or a file replaced by another of the same size and time) is still seen.
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const settle=()=>sleep(IDENTITY_SETTLE_MS+250);
const temporary=()=>fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-reading-'));
const until=async(check,ms=5000)=>{const end=Date.now()+ms;for(;;){const value=check();if(value||Date.now()>end)return value;await sleep(25);}};
// Counts the files under `root` that are opened or read by path while `run` goes on.
function counting(root){
  const inside=file=>typeof file==='string'&&path.resolve(file).startsWith(root)&&!path.resolve(file).includes(path.sep+'.godspeed');
  const names=[],open=fs.openSync,read=fs.readFileSync,promised=fs.promises.open;
  fs.openSync=function(file,...rest){if(inside(file))names.push(file);return open.call(this,file,...rest);};
  fs.readFileSync=function(file,...rest){if(inside(file))names.push(file);return read.call(this,file,...rest);};
  fs.promises.open=function(file,...rest){if(inside(file))names.push(file);return promised.call(this,file,...rest);};
  return {names,stop(){fs.openSync=open;fs.readFileSync=read;fs.promises.open=promised;}};
}
const walk=(dir,out=[])=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){if(e.name.startsWith('.'))continue;const f=path.join(dir,e.name);if(e.isDirectory())walk(f,out);else out.push(f);}return out;};
function seed(dir){
  const store=new Store(dir);
  for(let i=0;i<12;i++)store.save('notes',{id:'n'+i,title:'Note '+i,content:'body '+i});
  for(const [name,text] of [['profile/a.md','# alpha\n\nzebraprofile'],['profile/b.md','# beta\n\nbeta words'],['goals/g.md','# goal\n\ngoal words'],[rememberWhatYouSaidRoot+'/runs/r1.json','{"said":"zebrarunlog"}'],[rememberWhatYouSaidRoot+'/notes.md','# kept\n\nzebrakept']]){
    fs.mkdirSync(path.dirname(path.join(dir,name)),{recursive:true});fs.writeFileSync(path.join(dir,name),text);
  }
}

test('an event for a file that was only read costs no read, no index write and no sync round',async()=>{
  const tmp=temporary(),root=path.join(tmp,'ws');fs.mkdirSync(root);seed(root);
  await settle();
  const service=await createService({root,port:0,token:'t'});
  try{
    await service.index.initialPublication;await sleep(1200);
    // What the server itself wrote at its start (the starter templates) is read once more, to learn its identity.
    await settle();
    for(const file of walk(root)){const relative=path.relative(root,file).split(path.sep).join('/'),top=relative.split('/')[0];service.store.touched(top===recordsFolder?relative.slice(recordsFolder.length+1):'');}
    service.store.scan();
    for(const file of walk(root)){const relative=path.relative(root,file).split(path.sep).join('/'),top=relative.split('/')[0],durable=top===recordsFolder?recordsFolder:relative.startsWith(rememberWhatYouSaidRoot)?rememberWhatYouSaidRoot:top;service.workspaceEvent(durable)('change',relative.slice(durable.length+1));}
    await sleep(1200);await service.index.rebuildBackground();
    const writes=[],write=service.index.write.bind(service.index);service.index.write=(a,b)=>{if(a.length||b.length)writes.push([a.length,b.length]);return write(a,b);};
    const refreshed=[],refresh=service.index.refreshFiles.bind(service.index);service.index.refreshFiles=names=>{refreshed.push(...names);return refresh(names);};
    const spy=counting(root),fullReads=service.store.reads,answers=[];
    try{
      // Every file of the notebook is named by the watcher, none of them changed.
      for(const file of walk(root)){
        const relative=path.relative(root,file).split(path.sep).join('/'),top=relative.split('/')[0];
        const durable=top===recordsFolder?recordsFolder:relative.startsWith(rememberWhatYouSaidRoot)?rememberWhatYouSaidRoot:top;
        answers.push(service.workspaceEvent(durable)('change',relative.slice(durable.length+1)));
        if(top===recordsFolder)service.store.touched(relative.slice(recordsFolder.length+1));
      }
      service.store.scan();
      await sleep(1200);                       // past the 750 ms the index waits before it reads what was named
    }finally{spy.stop();}
    assert.deepEqual(spy.names,[],'files were opened: '+spy.names.slice(0,3));
    assert.deepEqual(refreshed,[],'the index was asked to look at files');
    assert.deepEqual(writes,[],'the index wrote rows');
    assert.equal(service.store.reads,fullReads,'the store read the notebook again');
    assert.ok(answers.filter(a=>a==='unchanged').length>=walk(root).length-12,'the events were not recognised as unchanged: '+answers.filter(a=>a!=='unchanged').length);
    // The ten-minute pass reads no file whose identity is the one it last read.
    const pass=counting(root);try{await service.index.rebuildBackground();}finally{pass.stop();}
    assert.deepEqual(pass.names.filter(f=>!/\.godspeed/.test(f)),[],'the second pass read files');
    assert.deepEqual(writes,[],'the second pass wrote rows');
  }finally{await service.close();fs.rmSync(tmp,{recursive:true,force:true});}
});

test('a change is seen: edit in place, old write time put back, replaced by a file of the same size and time, another writer',async()=>{
  const tmp=temporary(),root=path.join(tmp,'ws');fs.mkdirSync(root);seed(root);
  await settle();
  const service=await createService({root,port:0,token:'t'});
  try{
    await service.index.initialPublication;await sleep(500);
    const file=path.join(root,'profile','a.md'),before=fs.statSync(file);
    const events=()=>service.workspaceEvent('profile')('change','a.md');
    events();assert.equal(events(),'unchanged');
    // Obsidian saves in place, and a tool puts the old write time back: the change time still moves.
    fs.writeFileSync(file,'# alpha\n\nzebraprofilx');fs.utimesSync(file,before.atime,before.mtime);
    assert.notEqual(events(),'unchanged','an edit with its old write time put back was taken for a read');
    // Replaced by another file with the same size and times (rename): another identity.
    await settle();service.index.refreshFiles(['profile/a.md']);events();assert.equal(events(),'unchanged');
    const other=file+'.new';fs.writeFileSync(other,'# alpha\n\nzebraprofilz');fs.utimesSync(other,before.atime,before.mtime);fs.renameSync(other,file);
    assert.equal(fs.statSync(file).size,before.size);assert.notEqual(events(),'unchanged','a file replaced by rename was taken for a read');
    service.index.refreshFiles(['profile/a.md']);
    assert.equal(service.index.search('zebraprofilz').length>0,true);
  }finally{await service.close();fs.rmSync(tmp,{recursive:true,force:true});}
});

test('the store reads an edit whose old write time was put back, a file replaced by rename, and another writer\'s save under the lock',async()=>{
  const dir=temporary();seed(dir);await settle();
  const store=new Store(dir,{watch:true});
  try{
    const file=path.join(dir,recordsFolder,fs.readdirSync(path.join(dir,recordsFolder)).find(n=>n.endsWith('.md'))),original=fs.readFileSync(file,'utf8'),stat=fs.statSync(file);
    const key=[...store.fileOf].find(([,f])=>f===file)[0],content=()=>store.records.get(key).content;
    const body=store.records.get(key).content,variant=c=>original.replace(body,body.slice(0,-1)+c),mark=c=>body.slice(0,-1)+c,edited=variant('Q');
    assert.notEqual(edited,original);
    // 1. in place, the old times put back
    fs.writeFileSync(file,edited);fs.utimesSync(file,stat.atime,stat.mtime);
    store.touched(path.relative(path.join(dir,recordsFolder),file).split(path.sep).join('/'));store.scan();
    assert.equal(content(),mark('Q'));
    // 2. replaced by another file of the same size and times
    await settle();store.touched(path.relative(path.join(dir,recordsFolder),file).split(path.sep).join('/'));store.scan();
    const again=variant('R'),other=file+'.swap';fs.writeFileSync(other,again);fs.utimesSync(other,stat.atime,stat.mtime);fs.renameSync(other,file);
    store.touched(path.relative(path.join(dir,recordsFolder),file).split(path.sep).join('/'));store.scan();
    assert.equal(content(),mark('R'));
    // 3. under the lock, before the watcher has said anything (freshen)
    await settle();store.touched(path.relative(path.join(dir,recordsFolder),file).split(path.sep).join('/'));store.scan();
    const last=variant('S');fs.writeFileSync(file,last);fs.utimesSync(file,stat.atime,stat.mtime);
    assert.equal(store.withLock(()=>store.freshen([file])),true);
    assert.equal(content(),mark('S'));
  }finally{store.unwatch();}
});

test('a page that arrived while the notebook was stopped still becomes a note',async()=>{
  const dir=temporary();seed(dir);
  fs.writeFileSync(path.join(dir,recordsFolder,'Arrived.md'),'plain words from outside');
  const first=new Store(dir,{watch:true});first.unwatch();   // first look on this machine: pages are the owner's own
  fs.writeFileSync(path.join(dir,recordsFolder,'Later.md'),'a page that came in while stopped');
  await settle();
  const store=await Store.open(dir,{watch:true});
  try{assert.equal(await until(()=>[...store.records.values()].some(r=>r.title==='Later'||/came in while stopped/.test(r.content||''))),true);}finally{store.unwatch();}
});

test('a watching store reads no file for events about files that were only read (Windows: real old access times, real reads)',{skip:process.platform!=='win32'},async t=>{
  const dir=temporary();seed(dir);
  const files=walk(path.join(dir,recordsFolder));
  const old=new Date(Date.now()-3*3600*1000);for(const f of files)fs.utimesSync(f,old,fs.statSync(f).mtime);
  await settle();
  // Does this PC update the access time at all? ("System Managed" does; a PC set to never does not.)
  const probe=files[0],was=fs.statSync(probe).atimeMs;fs.readFileSync(probe);
  if(fs.statSync(probe).atimeMs===was){t.skip('this PC does not update access times');return;}
  fs.utimesSync(probe,old,fs.statSync(probe).mtime);await settle();
  const events=[],watcher=fs.watch(path.join(dir,recordsFolder),{recursive:true},(e,n)=>events.push(n));
  const store=new Store(dir,{watch:true});
  try{
    await sleep(1500);                                  // the start's own reading has been reported by now
    assert.ok(events.length>0,'the system reported nothing for the start\'s own reading');
    const spy=counting(dir),full=store.reads;
    try{for(const n of events)store.touched(String(n));store.scan();}finally{spy.stop();}
    assert.deepEqual(spy.names.filter(f=>f.endsWith('.md')),[],'files were read for events that only moved an access time');
    assert.equal(store.reads,full);
  }finally{watcher.close();store.unwatch();}
});

test('runs of a routine are never indexed, in whichever root; rows already there go away',async()=>{
  const dir=temporary();seed(dir);
  const store=new Store(dir),index=new SearchIndex(store);
  try{
    const stale=index.fileDocument(rememberWhatYouSaidRoot+'/runs/old.json',JSON.stringify({said:'zebraoldrun'}));
    index.write([stale],[]);
    assert.ok(index.indexed.has(stale[0]));
    index.rebuild();
    assert.equal(index.search('zebrarunlog').length,0,'a run of the root was indexed');
    assert.equal(index.search('zebraoldrun').length,0);assert.equal(index.indexed.has(stale[0]),false,'the old row stayed');
    assert.ok(index.search('zebrakept').length>0,'the root\'s other files are still searched');
    index.write([stale],[]);
    await index.rebuildBackground();
    assert.equal(index.indexed.has(stale[0]),false,'the ten-minute pass kept the old row');
    // An event for a run drops its row too.
    index.write([stale],[]);index.refreshFiles([rememberWhatYouSaidRoot+'/runs/r1.json',rememberWhatYouSaidRoot+'/runs/old.json']);
    assert.equal(index.indexed.has(stale[0]),false);
  }finally{index.close();}
});

test('the bounded reader gives the same records as the sequential one, unreadable and vanishing files included',async()=>{
  const dir=temporary(),base=new Store(dir);for(let i=0;i<60;i++)base.save('notes',{id:'n'+i,title:'Note '+i,content:'body '+i});
  const files=walk(path.join(dir,recordsFolder)),broken=files[3],vanishing=files[7];
  fs.writeFileSync(files[11],'---\nnot a record: [\n---\n');
  await settle();
  const sequential=new Store(dir);
  const open=fs.promises.open;let inFlight=0,most=0;
  fs.promises.open=async function(file,...rest){
    if(file===vanishing){throw Object.assign(new Error('gone'),{code:'ENOENT'});}
    if(file===broken){throw Object.assign(new Error('denied'),{code:'EACCES'});}
    const handle=await open.call(this,file,...rest);inFlight++;most=Math.max(most,inFlight);
    const close=handle.close.bind(handle);handle.close=async()=>{inFlight--;return close();};return handle;
  };
  let bounded;try{bounded=await Store.open(dir);}finally{fs.promises.open=open;}
  assert.deepEqual([...bounded.records.keys()].sort(),[...sequential.records.keys()].sort());
  assert.deepEqual(bounded.problems.map(p=>p.file).sort(),sequential.problems.map(p=>p.file).sort());
  for(const [key,record] of sequential.records)assert.equal(bounded.records.get(key)._hash,record._hash);
  assert.ok(most>1&&most<=READ_AHEAD_LIMIT,'files open at once: '+most);
  assert.equal(bounded.ahead,null,'the read-ahead texts were not given back');
  // And what the reader found is what scan() uses instead of reading.
  const ahead=await readAheadOf(path.join(dir,recordsFolder));assert.ok(ahead.size>=55);
});

// A note save must never wait for an open handle of the server's own: on Windows the rename behind a save fails
// while a file is open, and the wait for it runs on the thread that would have to close the handle. So the
// server reads ahead only at start, before anything can save, and releases what it read.
for(const [kind,count] of [['a journal that says everything changed',12],['a watcher that overflowed',60]])
test('a note saved right after '+kind+' succeeds, and nothing read ahead is held',async()=>{
  const tmp=temporary(),root=path.join(tmp,'ws');fs.mkdirSync(root);
  {const s=new Store(root);for(let i=0;i<count;i++)s.save('notes',{id:'n'+i,title:'Note '+i,content:'body '+i});}
  await settle();
  const service=await createService({root,port:0,token:'t'}),store=service.store;
  try{
    await service.index.initialPublication;await sleep(500);
    assert.equal(store.ahead,null,'the start\'s read-ahead texts were not given back');
    let current=store.get('notes','n0');store.save('notes',{...current,content:'first edit'},current._hash);
    current=store.get('notes','n0');
    if(kind.startsWith('a journal'))new Store(root).journal(['*']);else store.touched(null);
    await new Promise(r=>setImmediate(r));
    const started=Date.now();
    store.save('notes',{...current,content:'second edit'},current._hash);
    assert.ok(Date.now()-started<1000,'the save waited '+(Date.now()-started)+' ms');
    assert.equal(new Store(root).get('notes','n0').content,'second edit');
    assert.equal(store.ahead,null);
  }finally{await service.close();fs.rmSync(tmp,{recursive:true,force:true});}
});

test('under the writer lock the actual bytes are read, whatever the file system says about the file (a network drive may show old attributes)',async()=>{
  const dir=temporary();seed(dir);await settle();
  const store=new Store(dir,{watch:true});
  try{
    const file=path.join(dir,recordsFolder,fs.readdirSync(path.join(dir,recordsFolder)).find(n=>n.endsWith('.md'))),original=fs.readFileSync(file,'utf8'),stat=fs.lstatSync(file,{bigint:true});
    const key=[...store.fileOf].find(([,f])=>f===file)[0],body=store.records.get(key).content;
    // Another machine's edit: same size, and every attribute this machine is shown is the earlier one.
    fs.writeFileSync(file,original.replace(body,body.slice(0,-1)+'Q'));
    const lstat=fs.lstatSync;fs.lstatSync=(f,...rest)=>String(f)===file?stat:lstat(f,...rest);
    try{
      assert.equal(store.withLock(()=>store.freshen([file])),true,'freshen trusted the attributes');
      assert.equal(store.records.get(key).content,body.slice(0,-1)+'Q');
      // The same through the change journal (another program's save, named for this store).
      fs.writeFileSync(file,original.replace(body,body.slice(0,-1)+'R'));
      store.touched(path.relative(path.join(dir,recordsFolder),file).split(path.sep).join('/'),true);store.scan();
      assert.equal(store.records.get(key).content,body.slice(0,-1)+'R','a file named by the journal was judged by its attributes');
    }finally{fs.lstatSync=lstat;}
  }finally{store.unwatch();}
});

test('an edit the index read before its event came is still acted on once; a pure read afterwards starts nothing',async()=>{
  const tmp=temporary(),root=path.join(tmp,'ws');fs.mkdirSync(root);seed(root);
  fs.mkdirSync(path.join(root,'assistant'),{recursive:true});fs.writeFileSync(path.join(root,'assistant','extra-instructions.md'),'# Extra\n\nbe brief');
  await settle();
  const service=await createService({root,port:0,token:'t'});
  try{
    await service.index.initialPublication;await sleep(500);
    for(const [top,name,relative] of [['assistant','extra-instructions.md','assistant/extra-instructions.md'],['profile','a.md','profile/a.md']]){
      service.workspaceEvent(top)('change',name);        // acted on: the start's own reading
      await sleep(1000);
      const file=path.join(root,relative),was=fs.statSync(file);
      fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace(/.$/,'!'));fs.utimesSync(file,was.atime,was.mtime);
      await settle();
      service.index.refreshFiles([relative]);            // the index reads the edit before the event is handled
      assert.equal(service.index.unchangedFile(relative),true);
      assert.notEqual(service.workspaceEvent(top)('change',name),'unchanged','the edit was lost to the identity the index read: '+relative);
      assert.equal(service.workspaceEvent(top)('change',name),'unchanged','a pure read was acted on again: '+relative);
    }
  }finally{await service.close();fs.rmSync(tmp,{recursive:true,force:true});}
});

// A flood of "something changed" from the watcher (a backup or a scanner reading the whole folder) is answered by
// a look at the files' attributes in the background; it opens no record file and holds the thread only briefly.
const slowLstat=(ms=3)=>{const real=fs.promises.lstat;fs.promises.lstat=async(...a)=>{await sleep(ms);return real.apply(fs.promises,a);};return()=>{fs.promises.lstat=real;};};
const notePath=(store,id)=>store.file(store.get('notes',id));
const quiet=store=>{try{store.watcher.close();}catch{}};   // so that only the flood can tell the store what changed

test('after a flood with outside edits, a new and a deleted file, the view and its listeners are right once the check is done',async()=>{
  const dir=temporary();seed(dir);await settle();
  const store=new Store(dir,{watch:true}),told={changed:new Set(),gone:new Set()};
  try{
    store.onChange(({changed,gone})=>{for(const r of changed)told.changed.add(r.id);for(const r of gone)told.gone.add(r.id);});
    quiet(store);
    const body=id=>store.get('notes',id).content,edit=id=>{const f=notePath(store,id),t=fs.readFileSync(f,'utf8');fs.writeFileSync(f,t.replace(body(id),body(id).slice(0,-1)+'#'));};
    edit('n1');edit('n2');edit('n3');
    fs.unlinkSync(notePath(store,'n4'));
    const added=new Store(dir);added.save('notes',{id:'fresh',title:'Fresh',content:'arrived outside'});
    const reads=store.reads;
    store.touched(null);
    assert.ok(store.checking,'no check was started');
    await store.checking;
    for(const id of ['n1','n2','n3'])assert.equal(body(id).endsWith('#'),true,id+' is not the outside edit');
    assert.equal(store.get('notes','n4'),undefined);
    assert.equal(store.get('notes','fresh')?.content,'arrived outside');
    assert.equal(store.reads,reads,'the check did a full read');
    assert.deepEqual([...told.changed].sort(),['fresh','n1','n2','n3']);assert.deepEqual([...told.gone],['n4']);
  }finally{store.unwatch();}
});

test('an edit made while the check runs is not missed, and two floods during a check give one more check',async()=>{
  const dir=temporary();seed(dir);await settle();
  const store=new Store(dir,{watch:true}),restore=slowLstat(4);let runs=0;const look=store.lookAround.bind(store);store.lookAround=e=>{runs++;return look(e);};
  try{
    store.touched(null);store.touched(null);store.touched('');store.touched(null);
    assert.equal(runs,1);
    await sleep(60);
    const f=notePath(store,'n7'),t=fs.readFileSync(f,'utf8'),body=store.get('notes','n7').content;
    fs.writeFileSync(f,t.replace(body,body.slice(0,-1)+'!'));       // the real watcher reports this one while the check runs
    while(store.checking)await store.checking;
    assert.equal(runs,2,'three floods during a check should give exactly one more check');
    assert.equal(await until(()=>store.scan()&&store.get('notes','n7').content.endsWith('!')),true,'an edit made during the check was missed');
  }finally{restore();store.unwatch();}
});

test('a save made while the check runs succeeds and acts on an outside edit of the same note: the conflict is reported',async()=>{
  const dir=temporary();seed(dir);await settle();
  const store=new Store(dir,{watch:true}),restore=slowLstat(4);
  try{
    quiet(store);
    const note=store.get('notes','n5'),f=notePath(store,'n5'),t=fs.readFileSync(f,'utf8');
    fs.writeFileSync(f,t.replace(note.content,note.content.slice(0,-1)+'#'));
    store.touched(null);assert.ok(store.checking);
    assert.throws(()=>store.save('notes',{...note,content:'mine'},note._hash),error=>error.code==='CONFLICT','the save did not see the outside edit');
    // and a save of another note goes through at once
    const other=store.get('notes','n6');store.save('notes',{...other,content:'fine'},other._hash);
    assert.equal(store.get('notes','n6').content,'fine');
    await store.checking;
  }finally{restore();store.unwatch();}
});

test('while a check runs, scan() answers from the view and the names it has, without a full look',async()=>{
  const dir=temporary();seed(dir);await settle();
  const store=new Store(dir,{watch:true}),restore=slowLstat(4);
  try{
    const reads=store.reads;store.touched(null);
    for(let i=0;i<5;i++)store.scan();
    assert.equal(store.reads,reads);
    await store.checking;
  }finally{restore();store.unwatch();}
});

test('/health answers within 500 ms during a check on a large made-up folder',async()=>{
  const tmp=temporary(),root=path.join(tmp,'ws');fs.mkdirSync(root);
  {const s=new Store(root);s.withLock(()=>s.commit(Array.from({length:2500},(_,i)=>s.prepare('notes',{id:'h'+i,title:'H '+i,content:'made up '+i}))));}
  await settle();
  const service=await createService({root,port:0,token:'t'});
  try{
    await service.index.initialPublication;await sleep(800);
    const {default:http}=await import('node:http');
    const ask=()=>new Promise(resolve=>{const started=Date.now();http.get({host:'127.0.0.1',port:service.address.port,path:'/health'},res=>{res.resume();res.on('end',()=>resolve(Date.now()-started));}).on('error',()=>resolve(Infinity));});
    service.store.touched(null);assert.ok(service.store.checking);
    let worst=0;while(service.store.checking){worst=Math.max(worst,await ask());await sleep(10);}
    assert.ok(worst<500,'/health took '+worst+' ms during the check');
  }finally{await service.close();fs.rmSync(tmp,{recursive:true,force:true});}
});

// ---- An event that names a folder -------------------------------------------------------------------------------
// notebook/_system/record_history holds 24,506 files in one folder and every save adds one, so the system names
// the folder after every save. Only what the folder's listing adds or loses is looked at.
const recordsIn=(store,dir,folder,count,tag='a')=>{
  const base=path.join(dir,recordsFolder,...folder.split('/'));fs.mkdirSync(base,{recursive:true});
  for(let i=0;i<count;i++){const record=store.prepare('notes',{id:folder.replace(/\W/g,'')+tag+i,title:'T'+i,content:tag+' body '+i});fs.writeFileSync(path.join(base,'r'+i+'.md'),encode(record));}
};
const touching=folder=>{
  const inside=file=>typeof file==='string'&&path.resolve(file).startsWith(folder+path.sep),calls=[],originals={};
  for(const fn of ['lstatSync','statSync','openSync','readFileSync']){originals[fn]=fs[fn];fs[fn]=function(file,...rest){if(inside(file))calls.push(path.basename(String(file)));return originals[fn].call(this,file,...rest);};}
  return {calls,stop(){for(const fn of Object.keys(originals))fs[fn]=originals[fn];}};
};
const folderStore=async(count,name='Big')=>{
  const dir=temporary(),seeded=new Store(dir);recordsIn(seeded,dir,name,count);await settle();
  return {dir,store:new Store(dir,{watch:true}),folder:path.join(dir,recordsFolder,name)};
};

test('a new file in a folder of 3,000 files costs no stat or read of the others, and appears; a deleted one goes',{skip:process.platform!=='win32'},async()=>{
  const {dir,store,folder}=await folderStore(3000);
  try{
    quiet(store);
    assert.equal(store.entries.size>=3000,true);
    fs.writeFileSync(path.join(folder,'new.md'),encode(store.prepare('notes',{id:'brandnew',title:'New',content:'arrived'})));
    store.touched('Big',false,'change');
    let spy=touching(folder);try{store.scan();}finally{spy.stop();}
    assert.deepEqual([...new Set(spy.calls)],['new.md'],'other files of the folder were looked at: '+[...new Set(spy.calls)].slice(0,4));
    assert.equal(store.get('notes','brandnew')?.content,'arrived');
    fs.unlinkSync(path.join(folder,'r17.md'));store.touched('Big',false,'change');
    spy=touching(folder);try{store.scan();}finally{spy.stop();}
    assert.deepEqual(spy.calls,[]);
    assert.equal(store.get('notes','Big'+'a17'),undefined);
  }finally{store.unwatch();}
});

test('an edit of an existing file in the same batch as a folder event is seen through its own event',{skip:process.platform!=='win32'},async()=>{
  const {dir,store,folder}=await folderStore(40);
  try{
    quiet(store);
    const f=path.join(folder,'r5.md'),was=fs.statSync(f),text=fs.readFileSync(f,'utf8');
    fs.writeFileSync(f,text.replace('a body 5','a body X'));fs.utimesSync(f,was.atime,was.mtime);
    fs.writeFileSync(path.join(folder,'extra.md'),encode(store.prepare('notes',{id:'extra1',title:'E',content:'e'})));
    store.touched('Big',false,'change');store.touched('Big/r5.md',false,'change');store.scan();
    assert.equal(store.get('notes','Biga5').content,'a body X');assert.equal(store.get('notes','extra1').content,'e');
  }finally{store.unwatch();}
});

test('a folder swapped by rename for another with the same file names and other contents is seen',async()=>{
  const {dir,store,folder}=await folderStore(8,'Sw');
  try{
    quiet(store);
    const swapped=folder+'-old';fs.renameSync(folder,swapped);
    recordsIn(new Store(dir),dir,'Sw',8,'b');   // the same names r0..r7, other contents (and other record ids)
    store.touched('Sw');store.scan();
    assert.equal(store.get('notes','Swb3')?.content,'b body 3');assert.equal(store.get('notes','Swa3'),undefined);
  }finally{store.unwatch();}
});

test('a folder renamed only in case keeps its records, once',async()=>{
  const {dir,store,folder}=await folderStore(6,'Case');
  try{
    quiet(store);const count=store.records.size;
    fs.renameSync(folder,folder+'-t');fs.renameSync(folder+'-t',path.join(dir,recordsFolder,'CASE'));
    store.touched('Case');store.touched('CASE');store.scan();
    assert.equal(store.records.size,count);assert.deepEqual(store.problems.filter(p=>/Duplicate/.test(p.error||'')),[]);
    assert.ok([...store.fileOf.values()].filter(f=>/Case|CASE/i.test(f)).every(f=>f.includes(path.sep+'CASE'+path.sep)),'the records are not under the new spelling');
  }finally{store.unwatch();}
});

test('a subfolder moved in is walked, and a folder whose access time is 3 h old costs nothing when it is only listed',{skip:process.platform!=='win32'},async()=>{
  const {dir,store,folder}=await folderStore(300);
  try{
    quiet(store);
    const outside=path.join(dir,'moving');fs.mkdirSync(outside,{recursive:true});
    for(let i=0;i<3;i++)fs.writeFileSync(path.join(outside,'m'+i+'.md'),encode(store.prepare('notes',{id:'moved'+i,title:'M',content:'moved '+i})));
    fs.renameSync(outside,path.join(folder,'inner'));
    store.touched('Big');store.scan();
    assert.equal(store.get('notes','moved2')?.content,'moved 2');
    // listed only
    const old=new Date(Date.now()-3*3600*1000),was=fs.statSync(folder);fs.utimesSync(folder,old,was.mtime);
    store.touched('Big',false,'change');
    const spy=touching(folder);try{store.scan();}finally{spy.stop();}
    assert.deepEqual(spy.calls,[],'a listed folder cost '+spy.calls.length+' calls');
    // and its subfolder is known now: a file added in it is found by the subfolder's own event
    fs.writeFileSync(path.join(folder,'inner','m9.md'),encode(store.prepare('notes',{id:'moved9',title:'M',content:'nine'})));
    store.touched('Big/inner',false,'change');store.scan();assert.equal(store.get('notes','moved9')?.content,'nine');
  }finally{store.unwatch();}
});

// ---- from the re-check ------------------------------------------------------------------------------------------
test('a program that does not watch also judges the files it overwrites by their bytes (old attributes simulated)',async()=>{
  const dir=temporary();seed(dir);await settle();
  const store=new Store(dir);
  const note=store.get('notes','n5'),f=notePath(store,'n5'),stat=fs.lstatSync(f,{bigint:true}),t=fs.readFileSync(f,'utf8');
  fs.writeFileSync(f,t.replace(note.content,note.content.slice(0,-1)+'#'));
  const lstat=fs.lstatSync;fs.lstatSync=(file,...rest)=>String(file)===f?stat:lstat(file,...rest);
  try{assert.throws(()=>store.save('notes',{...note,content:'mine'},note._hash),error=>error.code==='CONFLICT');}finally{fs.lstatSync=lstat;}
});

test('a save during a check does the full look once, and so do three saves in one request',async()=>{
  const dir=temporary();seed(dir);await settle();
  const store=new Store(dir,{watch:true}),restore=slowLstat(4);
  try{
    quiet(store);
    store.touched(null);let reads=store.reads;
    const n0=store.get('notes','n0');store.save('notes',{...n0,content:'one'},n0._hash);
    assert.equal(store.reads-reads,1,'one save did '+(store.reads-reads)+' full looks');
    await store.checking;
    store.touched(null);reads=store.reads;
    for(const id of ['n1','n2','n3']){const n=store.get('notes',id);store.save('notes',{...n,content:'again '+id},n._hash);}
    assert.equal(store.reads-reads,1,'three saves did '+(store.reads-reads)+' full looks');
    await store.checking;
  }finally{restore();store.unwatch();}
});

test('a full look that throws keeps the names that were waiting and is tried again',async()=>{
  const dir=temporary();seed(dir);await settle();
  const store=new Store(dir,{watch:true});
  try{
    quiet(store);
    const name=path.relative(path.join(dir,recordsFolder),notePath(store,'n2')).split(path.sep).join('/');
    store.touched(name);store.dirtyAll=true;
    const readdir=fs.readdirSync;let thrown=false;
    fs.readdirSync=function(dirName,...rest){if(!thrown&&path.resolve(String(dirName))===path.resolve(store.recordsRoot)){thrown=true;throw Object.assign(new Error('EPERM: simulated'),{code:'EPERM'});}return readdir.call(this,dirName,...rest);};
    try{assert.throws(()=>store.scan(),/EPERM/);}finally{fs.readdirSync=readdir;}
    assert.equal(store.dirtyAll,true,'the next scan would not look again');assert.equal(store.dirty.has(name),true,'a waiting name was lost');
    assert.ok(store.scan().size>0);assert.equal(store.dirtyAll,false);
  }finally{store.unwatch();}
});

// ---- folders that go away and come back ---------------------------------------------------------------------------
const nested=async()=>{
  const dir=temporary(),seeded=new Store(dir);
  for(const [folder,id] of [['Trips','t0'],['Trips/Rome','t1'],['Trips/Rome/Old','t2'],['Other','o0']]){
    const base=path.join(dir,recordsFolder,...folder.split('/'));fs.mkdirSync(base,{recursive:true});
    fs.writeFileSync(path.join(base,id+'.md'),encode(seeded.prepare('notes',{id,title:id,content:id+' body 000'})));
  }
  await settle();
  return {dir,store:new Store(dir,{watch:true}),nb:path.join(dir,recordsFolder)};
};
const ids=store=>[...store.records.keys()].map(k=>k.split('/')[1]).sort().join(',');
const viewIs=async(store,expected)=>until(()=>{store.scan();return ids(store)===expected;});

test('a folder with subfolders renamed away and back, with a scan in between, keeps every note (real watcher)',async()=>{
  const {dir,store,nb}=await nested();
  try{
    fs.renameSync(path.join(nb,'Trips'),path.join(nb,'Away'));
    const where=id=>String(store.fileOf.get('notes/'+id));
    assert.equal(await until(()=>{store.scan();return ['t0','t1','t2'].every(id=>where(id).includes(path.sep+'Away'+path.sep));}),true,'the move was not seen: '+where('t2'));
    assert.equal(ids(store),'o0,t0,t1,t2');
    fs.renameSync(path.join(nb,'Away'),path.join(nb,'Trips'));
    assert.equal(await until(()=>{store.scan();return ['t0','t1','t2'].every(id=>where(id).includes(path.sep+'Trips'+path.sep));}),true,'the notes of the subfolders did not come back: '+where('t2'));
    assert.equal(ids(store),'o0,t0,t1,t2');
    const fresh=new Store(dir);assert.equal(ids(store),ids(fresh));
  }finally{store.unwatch();}
});

test('a nested folder moved out of the notebook and back keeps every note (real watcher)',async()=>{
  const {dir,store,nb}=await nested();
  try{
    const outside=path.join(dir,'outside');
    fs.renameSync(path.join(nb,'Trips','Rome'),outside);
    assert.equal(await viewIs(store,'o0,t0'),true,ids(store));
    fs.renameSync(outside,path.join(nb,'Trips','Rome'));
    assert.equal(await viewIs(store,'o0,t0,t1,t2'),true,ids(store));
  }finally{store.unwatch();}
});

test('a folder renamed away, edited inside and renamed back in one batch: the edit is seen (real watcher)',async()=>{
  const {dir,store,nb}=await nested();
  try{
    fs.renameSync(path.join(nb,'Trips'),path.join(nb,'Away'));
    const f=path.join(nb,'Away','Rome','t1.md'),was=fs.statSync(f);
    fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace('t1 body 000','t1 body 111'));fs.utimesSync(f,was.atime,was.mtime);
    fs.renameSync(path.join(nb,'Away'),path.join(nb,'Trips'));
    assert.equal(await until(()=>{store.scan();return store.get('notes','t1')?.content==='t1 body 111';}),true,'the edit made while the folder was away was missed');
    assert.equal(ids(store),'o0,t0,t1,t2');
  }finally{store.unwatch();}
});

test('a folder named by a change and a rename in one batch is walked: the rename wins',async()=>{
  const {dir,store,nb}=await nested();
  try{
    quiet(store);
    const f=path.join(nb,'Trips','Rome','t1.md'),was=fs.statSync(f);
    fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace('t1 body 000','t1 body 222'));fs.utimesSync(f,was.atime,was.mtime);
    store.touched('Trips/Rome',false,'change');store.touched('Trips/Rome',false,'rename');store.scan();
    assert.equal(store.get('notes','t1').content,'t1 body 222');
    // and a name without a known type counts as a rename
    fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace('t1 body 222','t1 body 333'));fs.utimesSync(f,was.atime,was.mtime);
    store.touched('Trips/Rome');store.scan();
    assert.equal(store.get('notes','t1').content,'t1 body 333');
  }finally{store.unwatch();}
});

test('a move out that a flood hid is found by the check, and so is the move back',async()=>{
  const {dir,store,nb}=await nested();
  try{
    quiet(store);
    const outside=path.join(dir,'outside');
    fs.renameSync(path.join(nb,'Trips'),outside);store.touched(null);await store.checking;store.scan();
    assert.equal(ids(store),'o0');
    fs.renameSync(outside,path.join(nb,'Trips'));store.touched(null);await store.checking;store.scan();
    assert.equal(ids(store),'o0,t0,t1,t2');
  }finally{store.unwatch();}
});

test('a save succeeds while a folder cannot be listed, and what is held under that folder stays',async()=>{
  const {dir,store,nb}=await nested();
  const readdir=fs.readdirSync;
  try{
    quiet(store);
    const locked=path.join(nb,'Trips','Rome');
    fs.readdirSync=function(d,...rest){if(path.resolve(String(d))===locked)throw Object.assign(new Error('EPERM: simulated'),{code:'EPERM'});return readdir.call(this,d,...rest);};
    store.touched(null);await store.checking;           // the background check meets the folder too
    store.dirtyAll=true;
    const other=store.get('notes','o0');
    store.save('notes',{...other,content:'saved meanwhile'},other._hash);
    assert.equal(store.get('notes','o0').content,'saved meanwhile');
    for(const id of ['t0','t1','t2'])assert.ok(store.get('notes',id),id+' was lost with the unlistable folder');
    store.save('notes',{...store.get('notes','o0'),content:'and again'},store.get('notes','o0')._hash);
    assert.ok(store.retryLook,'the folder is not looked at again later');
  }finally{fs.readdirSync=readdir;store.unwatch();}
});

// #1728. The folder is there and cannot be listed for a moment (another program holds it): that says nothing about its notes.
for(const [what,names] of [['a note in it was edited',['Trips/Rome/t1.md']],['the folder itself was named',['Trips/Rome']]])test('a folder that cannot be listed for a moment keeps its notes when '+what+', and is looked at again',async()=>{
  const {dir,store,nb}=await nested();
  const readdir=fs.readdirSync,timer=globalThis.setTimeout,pauses=[];
  try{
    quiet(store);const locked=path.join(nb,'Trips','Rome'),held=ids(store),file=notePath(store,'t1'),name=path.relative(nb,file).split(path.sep).join('/');
    globalThis.setTimeout=(run,ms,...rest)=>{if(ms>=10000){pauses.push(ms);return {unref(){},run};}return timer(run,ms,...rest);};
    fs.readdirSync=function(d,...rest){if(path.resolve(String(d))===locked)throw Object.assign(new Error('EBUSY: simulated'),{code:'EBUSY'});return readdir.call(this,d,...rest);};
    fs.writeFileSync(file,fs.readFileSync(file,'utf8')+'\nedited outside\n');
    for(const n of names)store.touched(n==='Trips/Rome'?n:name);
    store.scan();
    assert.equal(ids(store),held,'notes left the view');
    assert.deepEqual(pauses,[10000],'it is not looked at again');
    fs.readdirSync=readdir;store.retryLook.run();await store.checking;
    assert.match(store.get('notes','t1').content,/edited outside/);
    assert.equal(store.lookPause,0,'the pause starts small again');
  }finally{fs.readdirSync=readdir;globalThis.setTimeout=timer;store.unwatch();}
});

test('a folder that stays unlistable is looked at less and less often',async()=>{
  const {store}=await nested(),timer=globalThis.setTimeout,pauses=[];
  try{
    quiet(store);globalThis.setTimeout=(run,ms,...rest)=>{if(ms>=10000){pauses.push(ms);return {unref(){}};}return timer(run,ms,...rest);};
    for(let i=0;i<9;i++){store.lookLater(['Trips/Rome']);store.retryLook=null;}
    assert.deepEqual(pauses,[10000,20000,40000,80000,160000,320000,600000,600000,600000]);
    // Another folder that is locked now does not wait for the one that has been locked for long.
    store.lookLater(['Trips/Rome']);store.lookLater(['Trips/Rome','Trips/Oslo']);assert.deepEqual(pauses.slice(9),[600000,10000]);
  }finally{globalThis.setTimeout=timer;store.unwatch();}
});

test('a folder that cannot be listed: a name with "read the bytes" waits for the next look and keeps that mark',async()=>{
  const {store,nb}=await nested(),readdir=fs.readdirSync,lstat=fs.lstatSync,promised=fs.promises.lstat,timer=globalThis.setTimeout;
  try{
    quiet(store);const locked=path.join(nb,'Trips','Rome'),file=notePath(store,'t1'),name=path.relative(nb,file).split(path.sep).join('/'),old=lstat(file,{bigint:true});
    // A network drive that still shows the attributes from before the other program's save.
    fs.lstatSync=function(f,...rest){return path.resolve(String(f))===path.resolve(file)?old:lstat.call(this,f,...rest);};fs.promises.lstat=async function(f,...rest){return path.resolve(String(f))===path.resolve(file)?old:promised.call(this,f,...rest);};
    globalThis.setTimeout=(run,ms,...rest)=>ms>=10000?{unref(){},run}:timer(run,ms,...rest);
    fs.readdirSync=function(d,...rest){if(path.resolve(String(d))===locked)throw Object.assign(new Error('EBUSY: simulated'),{code:'EBUSY'});return readdir.call(this,d,...rest);};
    fs.writeFileSync(file,fs.readFileSync(file,'utf8')+'\nsaved by another program\n');
    store.touched(name,true);store.scan();assert.doesNotMatch(store.get('notes','t1').content,/another program/);
    fs.readdirSync=readdir;store.retryLook.run();await store.checking;
    assert.match(store.get('notes','t1').content,/saved by another program/);
  }finally{fs.readdirSync=readdir;fs.lstatSync=lstat;fs.promises.lstat=promised;globalThis.setTimeout=timer;store.unwatch();}
});

test('while the notebook folder itself cannot be listed every note is still served, and it is looked at again',async()=>{
  const {store,nb}=await nested(),readdir=fs.readdirSync,promised=fs.promises.readdir,timer=globalThis.setTimeout,pauses=[];
  const busy=Object.assign(new Error('EBUSY: simulated'),{code:'EBUSY'}),top=d=>path.resolve(String(d))===path.resolve(nb);
  try{
    quiet(store);const held=ids(store),name=path.relative(nb,notePath(store,'t1')).split(path.sep).join('/');
    globalThis.setTimeout=(run,ms,...rest)=>{if(ms>=10000){pauses.push(ms);return {unref(){},run};}return timer(run,ms,...rest);};
    fs.readdirSync=function(d,...rest){if(top(d))throw busy;return readdir.call(this,d,...rest);};fs.promises.readdir=async function(d,...rest){if(top(d))throw busy;return promised.call(this,d,...rest);};
    fs.writeFileSync(notePath(store,'t1'),fs.readFileSync(notePath(store,'t1'),'utf8')+'\nedited outside\n');
    store.touched(name);store.scan();assert.equal(ids(store),held);
    store.retryLook.run();await store.checking;
    assert.equal(ids(store),held);assert.equal(store.get('notes','t1').id,'t1');assert.deepEqual(pauses,[10000,20000]);
    fs.readdirSync=readdir;fs.promises.readdir=promised;store.retryLook.run();await store.checking;
    assert.match(store.get('notes','t1').content,/edited outside/);
  }finally{fs.readdirSync=readdir;fs.promises.readdir=promised;globalThis.setTimeout=timer;store.unwatch();}
});
