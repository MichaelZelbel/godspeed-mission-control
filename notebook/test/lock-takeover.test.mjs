import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn,spawnSync} from 'node:child_process';
import {Store,withFileLockAsync} from '../core/records/store.mjs';

// Reviewed on 6 October 2026: two programs that both found a dead writer's
// lock each removed "its" lock, the second removing the first's fresh one, so
// both wrote at once; the loser crashed with a raw ENOENT or EPERM. A lock
// whose number now belongs to another program, or an empty one left by a
// crash, blocked every save for good.
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-lock-takeover-'));
const storeUrl=new URL('../core/records/store.mjs',import.meta.url).href;
const deadPid=()=>Number(spawnSync(process.execPath,['-e','console.log(process.pid)'],{encoding:'utf8'}).stdout.trim());
// A program that enters the writer lock once, notes when it held it, and
// retries a busy workspace, holding it for `hold` milliseconds. `pause` makes
// it stop for a while each time it has read the lock file, as a descheduled
// process does.
function writer(root,start,pause=0,hold=40){
  const script=path.join(root,'writer.mjs');
  if(!fs.existsSync(script))fs.writeFileSync(script,`import fs from 'node:fs';import path from 'node:path';
const {Store}=await import(${JSON.stringify(storeUrl)});
const [root,start,pause,hold]=process.argv.slice(2),log=path.join(root,'holders.log'),sleep=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
const s=Object.create(Store.prototype);s.root=root;s.state=path.join(root,'.godspeed');
if(Number(pause)){const read=fs.readFileSync;fs.readFileSync=function(file,...rest){const value=read.call(this,file,...rest);if(String(file).endsWith('workspace.lock'))sleep(Number(pause));return value;};}
while(Date.now()<Number(start))sleep(2);
for(let i=0;i<400;i++){
  try{s.withLock(()=>{fs.appendFileSync(log,'in '+process.pid+'\\n');sleep(Number(hold));fs.appendFileSync(log,'out '+process.pid+'\\n');});break;}
  catch(e){if(e.code!=='WRITER_BUSY'){fs.appendFileSync(log,'err '+e.code+' '+e.message+'\\n');break;}sleep(5);}
}`);
  return new Promise(resolve=>{const child=spawn(process.execPath,[script,root,String(start),String(pause),String(hold)],{stdio:'ignore',windowsHide:true});child.on('exit',resolve);});
}
function holders(root){
  let depth=0,most=0,entered=0;const errors=[];
  for(const line of fs.readFileSync(path.join(root,'holders.log'),'utf8').split('\n')){if(line.startsWith('in ')){entered++;most=Math.max(most,++depth);}if(line.startsWith('out '))depth--;if(line.startsWith('err'))errors.push(line);}
  return {most,entered,errors};
}
const deadLock=root=>{fs.mkdirSync(path.join(root,'.godspeed'),{recursive:true});fs.writeFileSync(path.join(root,'.godspeed','workspace.lock'),JSON.stringify({pid:deadPid(),at:new Date().toISOString()}));};

test('two programs that find the same dead writer take its lock one after the other',async()=>{
  const root=temp();deadLock(root);
  // The second reads the dead lock, then stops long enough for the first to take it over.
  const start=Date.now()+1500;await Promise.all([writer(root,start,0,900),writer(root,start-100,600)]);
  const seen=holders(root);
  assert.deepEqual(seen.errors,[],'a race while taking over reads as busy, never as an error');
  assert.equal(seen.entered,2);assert.equal(seen.most,1,'two programs held the lock at once');
});

test('six programs racing for one dead lock never write at the same time',async()=>{
  for(let round=0;round<4;round++){
    const root=temp();deadLock(root);
    const start=Date.now()+1500;await Promise.all(Array.from({length:6},()=>writer(root,start)));
    const seen=holders(root);
    assert.deepEqual(seen.errors,[]);assert.equal(seen.entered,6);assert.equal(seen.most,1,'round '+round+': two programs held the lock at once');
  }
});

test('a lock written before this computer started is stale, whoever has its number now',async()=>{
  const store=new Store(temp()),other=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{windowsHide:true});
  try{
    await new Promise(resolve=>other.once('spawn',resolve));
    fs.writeFileSync(path.join(store.state,'workspace.lock'),JSON.stringify({pid:other.pid,at:'2001-01-01T00:00:00.000Z'}));
    const started=Date.now(),saved=await store.saveAsync('notes',{title:'Typed after a restart'},undefined,{timeoutMs:5000});
    assert.ok(Date.now()-started<3000);assert.equal(store.get('notes',saved.id).title,'Typed after a restart');
  }finally{other.kill();}
});

test('this program\'s own number on a lock it does not hold is a restarted container\'s or a lost release',()=>{
  const store=new Store(temp()),lock=path.join(store.state,'workspace.lock');
  const beforeStart=new Date(Date.now()-process.uptime()*1000-5000).toISOString();
  fs.writeFileSync(lock,JSON.stringify({pid:process.pid,token:'from-the-container-before',at:beforeStart}));
  assert.equal(store.withLock(()=>'written'),'written');assert.equal(fs.existsSync(lock),false);
  fs.writeFileSync(lock,JSON.stringify({pid:process.pid,thread:0,token:'a-release-that-failed',at:new Date().toISOString()}));
  assert.equal(store.withLock(()=>'written'),'written');
  // A lock this program's number wrote since it started, without a token, is another part of this program: busy.
  fs.writeFileSync(lock,JSON.stringify({pid:process.pid,at:new Date().toISOString()}));
  assert.throws(()=>store.withLock(()=>1),{code:'WRITER_BUSY'});fs.unlinkSync(lock);
});

test('an empty lock left for longer than ten seconds is a writer that died, and the workspace opens',async()=>{
  const root=temp();new Store(root);const lock=path.join(root,'.godspeed','workspace.lock');
  fs.writeFileSync(lock,'');const old=new Date(Date.now()-60000);fs.utimesSync(lock,old,old);
  const store=new Store(root);store.save('notes',{title:'Opens again'});
  fs.writeFileSync(lock,'');fs.utimesSync(lock,old,old);
  assert.equal(await store.withLockAsync(()=>'written',{timeoutMs:2000}),'written');
});

test('a lock is only ever removed by the writer that took it',()=>{
  const store=new Store(temp()),lock=path.join(store.state,'workspace.lock');
  store.withLock(()=>{fs.unlinkSync(lock);fs.writeFileSync(lock,JSON.stringify({pid:process.pid,thread:99,token:'someone-else',at:new Date().toISOString()}));});
  assert.equal(JSON.parse(fs.readFileSync(lock,'utf8')).token,'someone-else','releasing left the other writer\'s lock alone');
  fs.unlinkSync(lock);
});


function inspectionFixture(t){
  const root=temp(),store=new Store(root);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const open=fs.openSync,created=new Map();
  const opening=t.mock.method(fs,'openSync',(file,flags,...rest)=>{
    const fd=open(file,flags,...rest);
    if(flags==='wx')created.set(file,fd);
    return fd;
  });
  store.withLock(()=>{});
  const [lock]=created.keys();
  assert.ok(lock);
  created.clear();
  const stale=()=>{
    fs.writeFileSync(lock,'');
    const old=new Date(Date.now()-60000);
    fs.utimesSync(lock,old,old);
  };
  return {store,lock,stale,created,opening};
}

for(const phase of ['takeover recheck','writer poll']){
  test('a permanent inspection error during '+phase+' reaches the caller',async t=>{
    const {store,lock,stale,created,opening}=inspectionFixture(t);
    const read=fs.readFileSync,error=Object.assign(new Error('Cannot read the writer lock'),{code:'EIO'});
    let reads=0;
    const fault=t.mock.method(fs,'readFileSync',(file,...rest)=>{
      if(file===lock&&++reads===2)throw error;
      return read(file,...rest);
    });
    const acquire=()=>store.withLockAsync(()=>assert.fail('Acquired an unreadable lock'),{timeoutMs:1000});
    if(phase==='takeover recheck'){
      stale();
      await assert.rejects(acquire(),got=>got===error);
      const [breaker]=created.keys();
      assert.ok(breaker);
      assert.equal(fs.existsSync(breaker),false);
    }else{
      let pending;
      store.withLock(()=>{pending=acquire();});
      await assert.rejects(pending,got=>got===error);
    }
    fault.mock.restore();
    opening.mock.restore();
  });
}

for(const [phase,faultAt] of [['initial inspection',1],['takeover recheck',2],['writer poll',2]]){
  test('a Windows sharing error during '+phase+' can be retried',async t=>{
    const {store,lock,stale,opening}=inspectionFixture(t),read=fs.readFileSync;
    const platform=Object.getOwnPropertyDescriptor(process,'platform');
    let reads=0,faults=0;
    const fault=t.mock.method(fs,'readFileSync',(file,...rest)=>{
      if(file===lock&&++reads===faultAt){
        faults++;
        throw Object.assign(Error('File is temporarily shared'),{code:'EBUSY'});
      }
      return read(file,...rest);
    });
    Object.defineProperty(process,'platform',{...platform,value:'win32'});
    try{
      const acquire=()=>store.withLockAsync(()=>'written',{timeoutMs:1000});
      let pending;
      if(phase==='writer poll')store.withLock(()=>{pending=acquire();});
      else{stale();pending=acquire();}
      assert.equal(await pending,'written');
      assert.equal(faults,1);
    }finally{
      Object.defineProperty(process,'platform',platform);
      fault.mock.restore();
      opening.mock.restore();
    }
  });
}

for(const replaced of [false,true]){
  test('a failed breaker token write '+(replaced?'leaves a replacement alone':'leaves cleanup to breaker expiry'),t=>{
    const {store,lock,stale,created}=inspectionFixture(t);
    stale();
    const write=fs.writeFileSync,error=Object.assign(Error('Cannot write the breaker token'),{code:'ENOSPC'});
    let breaker,token;
    const fault=t.mock.method(fs,'writeFileSync',(file,...rest)=>{
      const entry=[...created].find(([,fd])=>fd===file);
      if(!entry)return write(file,...rest);
      [breaker]=entry;
      [token]=rest;
      write(file,...rest);
      if(replaced){
        fs.renameSync(breaker,breaker+'.moved');
        write(breaker,'replacement');
      }
      throw error;
    });
    try{assert.throws(()=>store.withLock(()=>assert.fail('Acquired without the breaker')),got=>got===error);}
    finally{fault.mock.restore();}
    assert.ok(breaker);
    assert.equal(fs.readFileSync(lock,'utf8'),'');
    if(replaced)assert.equal(fs.readFileSync(breaker,'utf8'),'replacement');
    else{
      assert.equal(fs.readFileSync(breaker,'utf8'),token);
      assert.throws(()=>store.withLock(()=>assert.fail('Acquired before breaker expiry')),{code:'WRITER_BUSY'});
      const old=new Date(Date.now()-60000);
      fs.utimesSync(breaker,old,old);
      assert.throws(()=>store.withLock(()=>assert.fail('Acquired during breaker expiry')),{code:'WRITER_BUSY'});
      assert.equal(fs.existsSync(breaker),false);
      assert.equal(store.withLock(()=>'written'),'written');
    }
  });
}

for(const phase of ['initial inspection','takeover recheck','writer poll']){
  test('persistent Windows denial during '+phase+' reaches the caller at expiry',async t=>{
    const {store,lock,stale,created}=inspectionFixture(t),read=fs.readFileSync;
    const platform=Object.getOwnPropertyDescriptor(process,'platform');
    const denied=Object.assign(Error('Cannot inspect the writer lock'),{code:'EACCES'});
    let faults=0;
    t.mock.method(fs,'readFileSync',(file,...rest)=>{
      if(file===lock&&(phase==='initial inspection'||phase==='takeover recheck'&&[...created.keys()].some(file=>fs.existsSync(file))||phase==='writer poll')){
        faults++;
        throw denied;
      }
      return read(file,...rest);
    });
    Object.defineProperty(process,'platform',{...platform,value:'win32'});
    try{
      const acquire=()=>store.withLockAsync(()=>assert.fail('Acquired an unreadable lock'),{timeoutMs:100});
      stale();
      const pending=phase==='writer poll'?store.waitForWriter({timeoutMs:100}):acquire();
      await assert.rejects(pending,error=>error===denied);
      assert.ok(faults>1);
    }finally{
      Object.defineProperty(process,'platform',platform);
    }
  });
}


for(const caller of ['workspace','standalone']){
  test(caller+' acquisition drops a superseded denial before the stale takeover pause',async t=>{
    const {store,lock,stale}=inspectionFixture(t),read=fs.readFileSync;
    const platform=Object.getOwnPropertyDescriptor(process,'platform');
    const controller=new AbortController(),expired=Error('Acquisition expired');
    stale();
    let reads=0;
    t.mock.method(fs,'readFileSync',(file,...args)=>{
      if(file===lock){
        if(++reads===1)throw Object.assign(Error('Temporary denial'),{code:'EACCES'});
        if(reads===2)queueMicrotask(()=>controller.abort(expired));
      }
      return read(file,...args);
    });
    Object.defineProperty(process,'platform',{...platform,value:'win32'});
    try{
      const options={signal:controller.signal,timeoutMs:1000};
      const fail=()=>assert.fail('Acquired after expiry');
      const pending=caller==='workspace'?store.withLockAsync(fail,options):withFileLockAsync(lock,fail,options);
      await assert.rejects(pending,error=>error===expired);
      assert.equal(reads,2);
    }finally{Object.defineProperty(process,'platform',platform);}
  });
}

test('writer polling keeps confirmed ownership through late sharing faults and a recovered read',async t=>{
  const {store,lock}=inspectionFixture(t),read=fs.readFileSync;
  const platform=Object.getOwnPropertyDescriptor(process,'platform');
  const controller=new AbortController(),expired=Error('Acquisition expired');
  let reads=0;
  Object.defineProperty(process,'platform',{...platform,value:'win32'});
  try{
    await withFileLockAsync(lock,async()=>{
      const fault=t.mock.method(fs,'readFileSync',(file,...args)=>{
        if(file===lock){
          reads++;
          if(reads===4)controller.abort(expired);
          if(reads===2||reads===4)throw Object.assign(Error('Temporary denial'),{code:'EBUSY'});
        }
        return read(file,...args);
      });
      try{await assert.rejects(store.waitForWriter({signal:controller.signal,timeoutMs:1000}),error=>error===expired);}
      finally{fault.mock.restore();}
      assert.equal(reads,4);
    });
  }finally{Object.defineProperty(process,'platform',platform);}
});

test('standalone acquisition of an absent lock yields and preserves a persistent creation error',async t=>{
  const {lock}=inspectionFixture(t),open=fs.openSync;
  const platform=Object.getOwnPropertyDescriptor(process,'platform');
  const denied=Object.assign(Error('Cannot create the lock'),{code:'EACCES'});
  let attempts=0,yielded=false;
  t.mock.method(fs,'openSync',(file,flags,...args)=>{
    if(file===lock&&flags==='wx'){
      if(++attempts>100)throw Error('Acquisition spun without waiting');
      throw denied;
    }
    return open(file,flags,...args);
  });
  const timer=setTimeout(()=>{yielded=true;},0);
  Object.defineProperty(process,'platform',{...platform,value:'win32'});
  try{
    await assert.rejects(withFileLockAsync(lock,()=>assert.fail('Acquired a denied lock'),{timeoutMs:100}),
      error=>error===denied);
    assert.ok(yielded);
    assert.ok(attempts>1);
  }finally{
    clearTimeout(timer);
    Object.defineProperty(process,'platform',platform);
  }
});
