import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store, atomic } from '../core/records/store.mjs';
import { FileSync, GIT_LIMITS } from '../core/sync/git.mjs';
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();

// 28 December 2026: a sync set up with "Connect record sync" stopped every Git run after 30 seconds.
test('a sync round gives fetch, upload, add and worktree the named limits, in the same way for both modes',t=>{
 assert.deepEqual({...GIT_LIMITS},{fetch:120000,push:600000,heavy:300000},'at least what the other mode allowed');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-sync-limits-')),remote=path.join(root,'remote.git');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(remote);git(remote,'init','--bare','--initial-branch=main');
 const machine=(name,limits)=>{const dir=path.join(root,name);git(root,'clone','-c','core.autocrlf=false',remote,dir);git(dir,'config','user.name','Candidate Test');git(dir,'config','user.email','test@localhost');const store=new Store(dir,{device:name}),sync=new FileSync(store,{limits});sync.initialize('https://github.com/synthetic/private.git');git(dir,'remote','set-url','origin',remote);return [store,sync];};
 const [a,sa]=machine('server');atomic(path.join(a.root,'rules','one.md'),'One\n');assert.equal(sa.reconcile().state,'synced');
 const seen=new Map(),limits={fetch:1111,push:2222,heavy:3333},[b,sb]=machine('laptop',limits);
 const real=sb.gitBytes.bind(sb);sb.gitBytes=(args,cwd,options={})=>{const key=args.filter(x=>!x.startsWith('-')).slice(0,2).join(' ');if(!seen.has(key))seen.set(key,options.timeout);return real(args,cwd,options);};
 // both machines change something, so the round fetches, adds, merges in a worktree and uploads
 atomic(path.join(a.root,'rules','two.md'),'Two\n');assert.equal(sa.reconcile().state,'synced');
 atomic(path.join(b.root,'rules','three.md'),'Three\n');assert.equal(sb.reconcile().state,'synced');
 assert.equal(seen.get('fetch origin'),1111);assert.equal(seen.get('push origin'),2222);
 assert.equal(seen.get('add notebook'),3333);assert.equal(seen.get('worktree add'),3333);
});

// 28 December 2026: a worktree add stopped by its limit left a whole copy of the notebook behind, every round.
test('checkouts left by stopped merge rounds are cleared, only inside their own folder, and a failed add leaves none',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-sync-worktrees-')),remote=path.join(root,'remote.git');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(remote);git(remote,'init','--bare','--initial-branch=main');
 const machine=name=>{const dir=path.join(root,name);git(root,'clone','-c','core.autocrlf=false',remote,dir);git(dir,'config','user.name','Candidate Test');git(dir,'config','user.email','test@localhost');const store=new Store(dir,{device:name}),sync=new FileSync(store);sync.initialize('https://github.com/synthetic/private.git');git(dir,'remote','set-url','origin',remote);return [store,sync];};
 const [a,sa]=machine('server');atomic(path.join(a.root,'rules','one.md'),'One\n');assert.equal(sa.reconcile().state,'synced');
 const [b]=machine('laptop');
 const folder=path.join(b.state,'sync-worktrees'),outside=path.join(b.state,'keep-me.txt');fs.writeFileSync(outside,'not a checkout');
 for(let i=0;i<3;i++){
  atomic(path.join(a.root,'rules','a'+i+'.md'),'A\n');assert.equal(sa.reconcile().state,'synced');
  atomic(path.join(b.root,'rules','b'+i+'.md'),'B\n');
  const stopped=new FileSync(b),real=stopped.gitBytes.bind(stopped);
  stopped.gitBytes=(args,cwd,o)=>{const out=real(args,cwd,o);if(args[0]==='worktree'&&args[1]==='add')throw Object.assign(new Error('spawnSync git ETIMEDOUT'),{code:'ETIMEDOUT'});return out;};
  stopped.reconcile();
  assert.deepEqual(fs.existsSync(folder)?fs.readdirSync(folder):[],[],'a failed add removes its own checkout');
 }
 // a checkout an older version left behind
 fs.mkdirSync(path.join(folder,'left-over'),{recursive:true});fs.writeFileSync(path.join(folder,'left-over','file'),'x');
 assert.equal(new FileSync(b).reconcile().state,'synced');
 assert.deepEqual(fs.readdirSync(folder),[]);assert.equal(fs.readFileSync(outside,'utf8'),'not a checkout');
 assert.equal(git(b.root,'worktree','list').split('\n').length,1,'no registered checkout is left');
});
