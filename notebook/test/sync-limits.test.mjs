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
