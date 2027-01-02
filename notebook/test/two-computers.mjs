// Two computers that share one mission control, both ways sync is set up: for the tests of what sync does.
//   const install=WAYS.copy(root), a=install('desktop'), b=install('laptop');  each {dir, store, sync}
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {Store,atomic} from '../core/records/store.mjs';
import {FileSync} from '../core/sync/git.mjs';

const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const person=(dir,name)=>{git(dir,'config','user.name',name);git(dir,'config','user.email',name+'@localhost');};
export const WAYS={
  // The private copy: each computer has its own folder with its own Git.
  copy(root){const origin=path.join(root,'origin.git');fs.mkdirSync(origin);git(origin,'init','-q','--bare','--initial-branch=main');
    return name=>{const dir=path.join(root,name);fs.mkdirSync(dir);git(dir,'init','-q','-b','main');person(dir,name);git(dir,'remote','add','origin',origin);const store=new Store(dir,{device:name}),sync=new FileSync(store);sync.initialize('https://github.com/synthetic/private.git');git(dir,'remote','set-url','origin',origin);return {dir,store,sync};};},
  // The folder's own repository, which the person's sessions commit to as well.
  folder(root){const origin=path.join(root,'origin.git'),seed=path.join(root,'seed');fs.mkdirSync(origin);git(origin,'init','-q','--bare','--initial-branch=main');git(root,'clone','-q',origin,seed);person(seed,'Owner');
    atomic(path.join(seed,'.gitignore'),'/.godspeed/\n/conflicts/\n/assistant-state/\n');atomic(path.join(seed,'.gitattributes'),'* text=auto eol=lf\nnotebook/** -text\n');atomic(path.join(seed,'AGENTS.md'),'Manual\n');git(seed,'add','-A');git(seed,'commit','-q','-m','start');git(seed,'push','-q','origin','main');
    return name=>{const dir=path.join(root,name);git(root,'clone','-q',origin,dir);person(dir,name);const store=new Store(dir,{device:name});atomic(path.join(store.state,'sync-config.json'),JSON.stringify({enabled:true,repository:'folder',paths:['*']}));return {dir,store,sync:new FileSync(store)};};},
};
export const conflicts=dir=>{try{return fs.readdirSync(path.join(dir,'conflicts')).map(n=>fs.readFileSync(path.join(dir,'conflicts',n),'utf8'));}catch{return [];}};
