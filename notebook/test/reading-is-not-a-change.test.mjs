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
