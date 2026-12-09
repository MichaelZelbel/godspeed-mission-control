import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {Store,atomic} from '../core/records/store.mjs';
import {FileSync} from '../core/sync/git.mjs';
import {conflictView,resolveSavedConflict} from '../core/conflicts.mjs';
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const read=(...parts)=>fs.readFileSync(path.join(...parts),'utf8');
const reviews=dir=>{const folder=path.join(dir,'conflicts');return fs.existsSync(folder)?fs.readdirSync(folder).map(n=>JSON.parse(fs.readFileSync(path.join(folder,n),'utf8'))).filter(c=>!c.resolved_at):[];};
const starterAboutMe=fs.readFileSync(fileURLToPath(new URL('../../starter-godspeed/profile/about-me.md',import.meta.url)));

// Two private repositories on "GitHub", both bare ones here: the addresses
// lead to them for this process and every Git it starts, so origin keeps the
// address the owner typed in Settings, as it does on a real computer.
function github(t){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-reconnect-')),hub=path.join(base,'github');
  const saved=Object.fromEntries(['GIT_CONFIG_COUNT','GIT_CONFIG_KEY_0','GIT_CONFIG_VALUE_0'].map(k=>[k,process.env[k]]));
  Object.assign(process.env,{GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+pathToFileURL(hub).href+'/.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/synthetic/'});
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
