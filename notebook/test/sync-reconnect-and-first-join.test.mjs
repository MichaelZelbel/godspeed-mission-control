import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Store,atomic} from '../core/records/store.mjs';
import {FileSync,besideOwnRefusal} from '../core/sync/git.mjs';
import {conflictView,resolveSavedConflict} from '../core/conflicts.mjs';
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const read=(...parts)=>fs.readFileSync(path.join(...parts),'utf8');
const reviews=dir=>{const folder=path.join(dir,'conflicts');return fs.existsSync(folder)?fs.readdirSync(folder).map(n=>JSON.parse(fs.readFileSync(path.join(folder,n),'utf8'))).filter(c=>!c.resolved_at):[];};
const starterAboutMe=fs.readFileSync(fileURLToPath(new URL('../../starter-godspeed/profile/about-me.md',import.meta.url)));

// Two private repositories on "GitHub", both bare ones here: the addresses
// lead to them for this process and every Git it starts, so origin keeps the
// address the owner typed in Settings, as it does on a real computer. `also`:
// more spellings, each [address prefix, where under the hub it leads].
function github(t,also=[]){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-reconnect-')),hub=path.join(base,'github');
  const maps=[['https://github.com/synthetic/','/'],...also].map(([from,at])=>['url.'+pathToFileURL(hub).href+at+'.insteadOf',from]);
  const saved=Object.fromEntries(['GIT_CONFIG_COUNT',...maps.flatMap((_,i)=>['GIT_CONFIG_KEY_'+i,'GIT_CONFIG_VALUE_'+i])].map(k=>[k,process.env[k]]));
  Object.assign(process.env,{GIT_CONFIG_COUNT:String(maps.length)},...maps.map(([key,value],i)=>({['GIT_CONFIG_KEY_'+i]:key,['GIT_CONFIG_VALUE_'+i]:value})));
  t.after(()=>{for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;fs.rmSync(base,{recursive:true,force:true});});
  for(const name of ['a.git','b.git']){const dir=path.join(hub,name);fs.mkdirSync(dir,{recursive:true});git(dir,'init','-q','--bare','--initial-branch=main');}
  const head=name=>{try{return git(path.join(hub,name),'rev-parse','main');}catch{return null;}};
  // A computer the way Settings connects it: a plain folder, then initialize.
  const computer=(name,before=()=>{})=>{const dir=path.join(base,name);fs.mkdirSync(dir);const store=new Store(dir,{device:name});before(dir,store);return {dir,store,sync:new FileSync(store)};};
  return {base,hub,head,computer,A:'https://github.com/synthetic/a.git',B:'https://github.com/synthetic/b.git'};
}

// Until 9 December 2026 connecting another repository in Settings left origin
// on the first one: Settings showed the new address, and every push still went
// to the old one, checked as private only when it was connected.
test('connecting another repository moves origin to it, and the next round pushes there, not to the old one',t=>{
  const g=github(t),laptop=g.computer('laptop');
  laptop.sync.initialize(g.A);laptop.store.save('notes',{title:'First',content:'one\n'});
  assert.equal(laptop.sync.reconcile().state,'synced');
  const oldHead=g.head('a.git');assert.ok(oldHead);
  laptop.sync.initialize(g.B);
  assert.equal(git(laptop.dir,'config','--get-all','remote.origin.url'),g.B);
  laptop.store.save('notes',{title:'Second',content:'two\n'});
  const status=laptop.sync.reconcile();
  assert.equal(status.state,'synced',JSON.stringify(status));
  assert.equal(g.head('a.git'),oldHead,'nothing more reaches the old repository');
  const sent=git(path.join(g.hub,'b.git'),'ls-tree','-r','--name-only','main');
  assert.match(sent,/Second/);assert.match(sent,/First/);
  assert.equal(git(laptop.dir,'rev-parse','HEAD'),g.head('b.git'));
});

test('connecting another repository that already has a notebook joins it the way a first connect does',t=>{
  const g=github(t),desktop=g.computer('desktop');
  desktop.sync.initialize(g.B);desktop.store.save('notes',{title:'On the desktop',content:'d\n'});
  assert.equal(desktop.sync.reconcile().state,'synced');
  const laptop=g.computer('laptop');
  laptop.sync.initialize(g.A);laptop.store.save('notes',{title:'On the laptop',content:'l\n'});
  assert.equal(laptop.sync.reconcile().state,'synced');
  const oldHead=g.head('a.git');
  laptop.sync.initialize(g.B);
  assert.equal(laptop.sync.reconcile().state,'synced',JSON.stringify(laptop.sync.last));
  assert.equal(g.head('a.git'),oldHead);
  assert.deepEqual(laptop.store.list('notes').map(n=>n.title).sort(),['On the desktop','On the laptop']);
  assert.equal(desktop.sync.reconcile().state,'synced');
  assert.deepEqual(desktop.store.list('notes').map(n=>n.title).sort(),['On the desktop','On the laptop']);
});

// Until 9 December 2026 a computer's first join took the notebook's text for
// every file both sides held: a profile page, a journal day or a coach note
// written on the joining computer was replaced without a word.
test('a first join keeps the joining computer\'s own page and records one review of the two versions',t=>{
  const g=github(t),desktop=g.computer('desktop');
  atomic(path.join(desktop.dir,'profile','about-me.md'),'# About me\nWritten on the desktop.\n');
  desktop.sync.initialize(g.A);assert.equal(desktop.sync.reconcile().state,'synced');
  const laptop=g.computer('laptop',dir=>atomic(path.join(dir,'profile','about-me.md'),'# About me\nLaptop: allergic to penicillin.\n'));
  laptop.sync.initialize(g.A);
  const status=laptop.sync.reconcile();
  assert.equal(status.state,'conflict',JSON.stringify(status));
  assert.equal(read(laptop.dir,'profile','about-me.md'),'# About me\nLaptop: allergic to penicillin.\n');
  const kept=reviews(laptop.dir);
  assert.equal(kept.length,1,JSON.stringify(kept));
  assert.equal(kept[0].path,'profile/about-me.md');assert.equal(kept[0].kind,'git');assert.equal(kept[0].base,null);
  assert.equal(kept[0].local,'# About me\nLaptop: allergic to penicillin.\n');assert.equal(kept[0].remote,'# About me\nWritten on the desktop.\n');
  // Neither side is written over while the review waits.
  assert.equal(git(path.join(g.hub,'a.git'),'show','main:profile/about-me.md')+'\n','# About me\nWritten on the desktop.\n');
  assert.equal(desktop.sync.reconcile().state,'synced');
  assert.equal(read(desktop.dir,'profile','about-me.md'),'# About me\nWritten on the desktop.\n');
  assert.equal(laptop.sync.reconcile().state,'conflict');
  assert.equal(read(laptop.dir,'profile','about-me.md'),'# About me\nLaptop: allergic to penicillin.\n');
  // Keeping the laptop's version sends it to the other computers.
  resolveSavedConflict(laptop.store,{id:kept[0].id,choice:'local',expected_hash:conflictView(laptop.store,kept[0].id).current_hash});
  assert.equal(laptop.sync.reconcile().state,'synced',JSON.stringify(laptop.sync.last));
  assert.equal(desktop.sync.reconcile().state,'synced');
  assert.equal(read(desktop.dir,'profile','about-me.md'),'# About me\nLaptop: allergic to penicillin.\n');
});

// A page that differs only in its line endings loses nobody's writing either.
test('a first join takes the notebook\'s page without a review where this computer still has the starter\'s copy',t=>{
  const g=github(t),desktop=g.computer('desktop'),day=path.join('routines','journal','2026-12-08.md');
  atomic(path.join(desktop.dir,'profile','about-me.md'),'# About me\nWritten on the desktop.\n');atomic(path.join(desktop.dir,day),'- 09:00 wrote the report\n');
  desktop.sync.initialize(g.A);assert.equal(desktop.sync.reconcile().state,'synced');
  const laptop=g.computer('laptop',dir=>{atomic(path.join(dir,'profile','about-me.md'),starterAboutMe);atomic(path.join(dir,day),'- 09:00 wrote the report\r\n');});
  laptop.sync.initialize(g.A);
  const status=laptop.sync.reconcile();
  assert.equal(status.state,'synced',JSON.stringify(status));
  assert.deepEqual(reviews(laptop.dir),[]);
  assert.equal(read(laptop.dir,'profile','about-me.md'),'# About me\nWritten on the desktop.\n');
  assert.equal(read(laptop.dir,day),'- 09:00 wrote the report\n');
});

// GitHub names a repository the same however its address is spelled; a
// reconnect under another spelling meets the history it already shares.
test('connecting the same repository under another spelling keeps both computers alike, with no review',t=>{
  const g=github(t,[['git@github.com:synthetic/','/'],['https://github.com/Synthetic/A.git','/a.git']]),page=path.join('profile','about-me.md');
  const laptop=g.computer('laptop'),desktop=g.computer('desktop');
  laptop.sync.initialize(g.A);atomic(path.join(laptop.dir,page),'# me\nline one\n');assert.equal(laptop.sync.reconcile().state,'synced');
  desktop.sync.initialize(g.A);assert.equal(desktop.sync.reconcile().state,'synced');
  for(const spelling of ['https://github.com/synthetic/a','git@github.com:synthetic/a.git','https://github.com/Synthetic/A.git']){
    atomic(path.join(desktop.dir,page),read(desktop.dir,page)+'desktop '+spelling+'\n');assert.equal(desktop.sync.reconcile().state,'synced');
    atomic(path.join(laptop.dir,page),'laptop '+spelling+'\n'+read(laptop.dir,page));
    laptop.sync.initialize(spelling);
    assert.equal(laptop.sync.reconcile().state,'synced',spelling+': '+JSON.stringify(laptop.sync.last));
    assert.equal(desktop.sync.reconcile().state,'synced');
    assert.equal(read(desktop.dir,page),read(laptop.dir,page),spelling);
  }
  assert.deepEqual([...reviews(laptop.dir),...reviews(desktop.dir)],[]);
  assert.equal(git(laptop.dir,'rev-parse','HEAD'),git(desktop.dir,'rev-parse','HEAD'));
});

// Beside an owner's own repository a first join keeps the owner's files
// unreviewed, so a move to a repository other computers use would write over
// their pages. Settings refuses it and says so; nothing changes.
test('connecting another repository beside an owner\'s own repository is refused, and origin stays where it was',t=>{
  const g=github(t),dir=path.join(g.base,'owner');fs.mkdirSync(dir);
  git(dir,'init','-q','-b','main');git(dir,'config','user.name','Owner');git(dir,'config','user.email','owner@localhost');
  fs.writeFileSync(path.join(dir,'program.js'),'1\n');git(dir,'add','program.js');git(dir,'commit','-qm','Own program');
  atomic(path.join(dir,'profile','about-me.md'),'Owner writing\n');
  const store=new Store(dir,{device:'owner'}),sync=new FileSync(store);sync.initialize(g.A);atomic(path.join(store.state,'sync-config.json'),JSON.stringify({enabled:true}));
  assert.ok(sync.gitDir,'the knowledge repository lives beside the owner\'s');assert.equal(sync.reconcile().state,'synced');
  const origin=()=>git(dir,'--git-dir='+sync.gitDir,'config','--get-all','remote.origin.url'),config=fs.readFileSync(path.join(store.state,'sync-config.json'),'utf8');
  assert.throws(()=>sync.initialize(g.B),{message:besideOwnRefusal});assert.equal(origin(),g.A);
  // Settings: GitHub says the repository is private (404), Git can read it, and the refusal is shown as it is.
  const worker=fileURLToPath(new URL('../scripts/sync-worker.mjs',import.meta.url)),stub='data:text/javascript,globalThis.fetch=async()=>new Response(null,{status:404})';
  const out=JSON.parse(execFileSync(process.execPath,['--import',stub,worker,dir,'configure',g.B],{encoding:'utf8',windowsHide:true}).trim().split('\n').at(-1));
  assert.equal(out.state,'configuration_failed');assert.equal(out.configuration_error,besideOwnRefusal);
  assert.equal(origin(),g.A);assert.equal(fs.readFileSync(path.join(store.state,'sync-config.json'),'utf8'),config);
  store.save('notes',{title:'Later',content:'x\n'});assert.equal(sync.reconcile().state,'synced');
  assert.equal(g.head('b.git'),null,'nothing reaches the other repository');
  assert.match(git(path.join(g.hub,'a.git'),'ls-tree','-r','--name-only','main'),/Later/);
});

test('a first join takes this computer\'s own page where the notebook still has the starter\'s copy, with no review',t=>{
  const g=github(t),page=path.join('profile','voice.md'),starterVoice=fs.readFileSync(fileURLToPath(new URL('../../starter-godspeed/profile/voice.md',import.meta.url)));
  const desktop=g.computer('desktop',dir=>atomic(path.join(dir,page),starterVoice));
  desktop.sync.initialize(g.A);assert.equal(desktop.sync.reconcile().state,'synced');
  const laptop=g.computer('laptop',dir=>atomic(path.join(dir,page),'# Voice\nmy own voice notes\n'));
  laptop.sync.initialize(g.A);
  const status=laptop.sync.reconcile();
  assert.equal(status.state,'synced',JSON.stringify(status));
  assert.deepEqual(reviews(laptop.dir),[]);
  assert.equal(read(laptop.dir,page),'# Voice\nmy own voice notes\n');
  assert.equal(git(path.join(g.hub,'a.git'),'show','main:profile/voice.md')+'\n','# Voice\nmy own voice notes\n');
  assert.equal(desktop.sync.reconcile().state,'synced');
  assert.equal(read(desktop.dir,page),'# Voice\nmy own voice notes\n');
});

test('a first join that stopped after its review and runs again keeps the owner\'s decision, without asking again',t=>{
  const g=github(t),desktop=g.computer('desktop'),page=path.join('profile','about-me.md');
  atomic(path.join(desktop.dir,page),'# About me\nWritten on the desktop.\n');
  desktop.sync.initialize(g.A);assert.equal(desktop.sync.reconcile().state,'synced');
  const laptop=g.computer('laptop',dir=>atomic(path.join(dir,page),'# About me\nWritten on the laptop.\n'));
  laptop.sync.initialize(g.A);
  // The merge stops after the review is written (a crash, a full disk): nothing is committed or sent.
  const original=laptop.sync.git;let stopped=false;
  laptop.sync.git=function(args,...rest){if(!stopped&&args[0]==='commit'&&args[1]==='--no-edit'){stopped=true;throw new Error('Interrupted');}return original.call(this,args,...rest);};
  assert.equal(laptop.sync.reconcile().state,'conflict');assert.ok(stopped);delete laptop.sync.git;
  const [kept]=reviews(laptop.dir);assert.equal(kept.path,'profile/about-me.md');
  resolveSavedConflict(laptop.store,{id:kept.id,choice:'local',expected_hash:conflictView(laptop.store,kept.id).current_hash});
  const status=laptop.sync.reconcile();
  assert.equal(status.state,'synced',JSON.stringify(status));
  assert.deepEqual(reviews(laptop.dir),[]);
  assert.equal(git(path.join(g.hub,'a.git'),'show','main:profile/about-me.md')+'\n','# About me\nWritten on the laptop.\n');
  assert.equal(desktop.sync.reconcile().state,'synced');
  assert.equal(read(desktop.dir,page),'# About me\nWritten on the laptop.\n');
});
