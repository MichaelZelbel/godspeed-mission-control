import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {Store,atomic} from '../core/records/store.mjs';
import {FileSync} from '../core/sync/git.mjs';
import {isSkippedReceipt} from '../core/file-policy.mjs';
import {rememberWhatYouSaid,tidySkippedReceipts,KEEP_DAYS} from '../core/memory-daily.mjs';

const now=new Date('2026-11-07T04:00:00Z');
const FOLDER=['routines','remember-what-you-said'];
const workspace=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-memory-skipped-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'prompts','archive'),{recursive:true});return root;};
const archive=(root,rows)=>fs.writeFileSync(path.join(root,'prompts','archive','laptop-2026-11.jsonl'),rows.map(JSON.stringify).join('\n')+'\n');
const runsOf=(root,day)=>path.join(root,...FOLDER,'runs',...(day?[day]:[]));
const hex=n=>n.toString(16).padStart(18,'0');
const oldReceipt=(root,day,n,reason='length')=>{fs.mkdirSync(runsOf(root,day),{recursive:true});fs.writeFileSync(path.join(runsOf(root,day),'refused-'+hex(n)+'.json'),JSON.stringify({at:day+'T03:00:00.000Z',message_id:'m'+n,reason},null,2)+'\n');};
const state=root=>JSON.parse(fs.readFileSync(path.join(root,...FOLDER,'state.json'),'utf8'));
const notModel=()=>{throw Error('the model is not asked about skipped messages');};

test('a run writes one note for all the skipped messages, not one file for each',async t=>{
 const root=workspace(t);
 archive(root,Array.from({length:40},(_,i)=>({id:'short-'+i,at:'2026-11-06T10:00:00Z',text:'too short '+i})).concat([{id:'tracked',at:'2026-11-06T11:00:00Z',text:'track my steps for today please'}]));
 const result=await rememberWhatYouSaid({root,now,model:notModel});
 assert.equal(result.refused,41);
 const files=fs.readdirSync(runsOf(root,'2026-11-07'));
 assert.deepEqual(files.filter(n=>n.startsWith('refused-')),[],'no file for a single skipped message');
 const notes=files.filter(n=>n.startsWith('skipped-'));assert.equal(notes.length,1);
 const note=JSON.parse(fs.readFileSync(path.join(runsOf(root,'2026-11-07'),notes[0]),'utf8'));
 assert.equal(note.total,41);assert.deepEqual(note.reasons,{length:40,'tracker-prompt':1});
 assert.equal(state(root).consumed.length,41,'each is still remembered as handled');
 await rememberWhatYouSaid({root,now:new Date(now.getTime()+3600000),model:notModel});
 assert.equal(fs.readdirSync(runsOf(root,'2026-11-07')).length,1,'a second run finds nothing new and writes nothing');
});

test('the old one-file-per-message receipts are counted into one note a day and removed, in portions',async t=>{
 const root=workspace(t);
 for(let i=0;i<7;i++)oldReceipt(root,'2026-11-12',i,i<5?'length':'machine-prompt');
 oldReceipt(root,'2026-11-13',100);
 // Not the shape of those files: a real receipt with a plan, a file of the right name with other content, other names.
 fs.writeFileSync(path.join(runsOf(root,'2026-11-12'),'a'.repeat(64)+'.json'),JSON.stringify({id:'a'.repeat(64),message_ids:['x'],plan:{people:[],things:[],effects:[]}}));
 fs.writeFileSync(path.join(runsOf(root,'2026-11-12'),'refused-'+hex(900)+'.json'),JSON.stringify({at:'x',message_id:'m',reason:'length',plan:{}}));
 fs.writeFileSync(path.join(runsOf(root,'2026-11-12'),'refused-notes.json'),'{}');
 fs.writeFileSync(path.join(runsOf(root,'2026-11-12'),'refused-'+hex(901)+'.json'),'not json');
 const left=day=>fs.readdirSync(runsOf(root,day)).filter(n=>/^refused-[0-9a-f]{18}\.json$/.test(n));
 assert.deepEqual(tidySkippedReceipts(root,{now,limit:3}),{removed:3});
 assert.equal(left('2026-11-12').length,4+2,'a portion removes only that many');
 assert.deepEqual(tidySkippedReceipts(root,{now:new Date(now.getTime()+1000),limit:100}),{removed:5});
 assert.deepEqual(left('2026-11-12'),['refused-'+hex(900)+'.json','refused-'+hex(901)+'.json'],'a file that is not exactly that shape stays');
 assert.ok(fs.existsSync(path.join(runsOf(root,'2026-11-12'),'a'.repeat(64)+'.json')),'a real receipt stays');
 assert.ok(fs.existsSync(path.join(runsOf(root,'2026-11-12'),'refused-notes.json')));
 const notes=day=>fs.readdirSync(runsOf(root,day)).filter(n=>n.startsWith('skipped-earlier-')).map(n=>JSON.parse(fs.readFileSync(path.join(runsOf(root,day),n),'utf8')));
 const day12=notes('2026-11-12');assert.equal(day12.reduce((n,x)=>n+x.total,0),7);
 assert.deepEqual(day12.reduce((r,x)=>{for(const [k,v] of Object.entries(x.reasons))r[k]=(r[k]||0)+v;return r;},{}),{length:5,'machine-prompt':2});
 assert.equal(notes('2026-11-13')[0].total,1);
});

test('the nightly run removes the old receipts by itself and does not read them as receipts',async t=>{
 const root=workspace(t);for(let i=0;i<30;i++)oldReceipt(root,'2026-11-05',i);
 archive(root,[]);
 await rememberWhatYouSaid({root,now,model:notModel});
 assert.equal(fs.readdirSync(runsOf(root,'2026-11-05')).filter(n=>n.startsWith('refused-')).length,0);
});

test('state.consumed stays small and no message is handled twice or lost while it does',async t=>{
 const root=workspace(t);
 const rows=[{id:'old-skipped',at:'2026-09-01T10:00:00Z',text:'short'},{id:'old-read',at:'2026-09-02T10:00:00Z',text:'I moved to Hamburg on 1 September'},{id:'recent',at:'2026-11-05T10:00:00Z',text:'tiny'}];
 fs.mkdirSync(path.join(root,...FOLDER),{recursive:true});
 fs.writeFileSync(path.join(root,...FOLDER,'state.json'),JSON.stringify({version:1,not_before:'2026-08-01',consumed:['old-skipped','old-read','gone-from-the-archive']}));
 archive(root,rows);
 await rememberWhatYouSaid({root,now,model:notModel});
 const next=state(root);
 assert.equal(next.not_before,new Date(now.getTime()-KEEP_DAYS*86400000).toISOString().slice(0,10),'the window moves up behind the handled messages');
 assert.deepEqual(next.consumed.sort(),['gone-from-the-archive','recent'],'messages before it need no entry; one the archive does not list yet is kept');
 const again=await rememberWhatYouSaid({root,now:new Date(now.getTime()+86400000),model:notModel});
 assert.equal(again.refused,0,'a message before the window is not skipped again');
 assert.ok(!fs.existsSync(runsOf(root,'2026-11-08')),'and nothing is written for it');
});

test('the window never moves past a message that is still waiting',async t=>{
 const root=workspace(t);
 const waiting={id:'waiting',at:'2026-09-20T10:00:00Z',text:'I moved to Hamburg on 20 September, a normal long enough message'};
 fs.mkdirSync(path.join(root,...FOLDER),{recursive:true});
 fs.writeFileSync(path.join(root,...FOLDER,'state.json'),JSON.stringify({version:1,not_before:'2026-08-01',consumed:[]}));
 archive(root,[waiting]);
 await rememberWhatYouSaid({root,now,model:async()=>{throw Object.assign(Error('offline'),{code:'failed'});}});
 assert.ok(state(root).not_before<='2026-09-20','the waiting message is still inside the window');
});

// What the other computers see: the removal travels as a removal.
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
function pair(files){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-skipped-sync-')),remote=path.join(root,'remote.git');fs.mkdirSync(remote);git(remote,'init','--bare','--initial-branch=main');
 const machine=name=>{const dir=path.join(root,name);git(root,'clone','-c','core.autocrlf=false',remote,dir);git(dir,'config','user.name','Candidate Test');git(dir,'config','user.email','test@localhost');const store=new Store(dir,{device:name}),sync=new FileSync(store);sync.initialize('https://github.com/synthetic/private.git');git(dir,'remote','set-url','origin',remote);return [store,sync];};
 const [a,sa]=machine('server');for(const [file,text] of Object.entries(files))atomic(path.join(a.root,file),text);
 assert.equal(sa.reconcile().state,'synced');const [b,sb]=machine('laptop');assert.equal(sb.reconcile().state,'synced');
 return {root,a,b,sa,sb};
}
const receiptPath=(day,n)=>'routines/remember-what-you-said/runs/'+day+'/refused-'+hex(n)+'.json';

test('the removal of many skipped-message notes reaches the other computer as a plain removal',t=>{
 const receipts=Array.from({length:60},(_,i)=>receiptPath('2026-11-1'+(i%3),i));
 const {root,a,b,sa,sb}=pair({...Object.fromEntries(receipts.map(f=>[f,'{"reason":"length"}\n'])),'work/a.md':'A\n','work/b.md':'B\n'});
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 assert.ok(receipts.every(f=>fs.existsSync(path.join(b.root,f))));
 for(const f of receipts)fs.unlinkSync(path.join(a.root,f));
 assert.equal(sa.reconcile().state,'synced');
 assert.equal(sb.reconcile().state,'synced','not held for a decision');
 assert.ok(receipts.every(f=>!fs.existsSync(path.join(b.root,f))),'gone on the other computer');
 assert.equal(fs.readFileSync(path.join(b.root,'work','a.md'),'utf8'),'A\n');
 assert.ok(!fs.existsSync(path.join(b.root,'conflicts'))||fs.readdirSync(path.join(b.root,'conflicts')).length===0,'no review, no conflict copy');
 assert.equal(sa.reconcile().state,'synced');assert.equal(sb.reconcile().state,'synced');
 assert.ok(receipts.every(f=>!fs.existsSync(path.join(a.root,f))&&!fs.existsSync(path.join(b.root,f))),'nothing comes back');
});

test('the same removal of other documents is still stopped for review',t=>{
 const docs=Array.from({length:30},(_,i)=>'work/item-'+i+'.md'),receipts=Array.from({length:30},(_,i)=>receiptPath('2026-11-12',i));
 const {root,a,b,sa,sb}=pair(Object.fromEntries([...docs,...receipts].map(f=>[f,'x '+f+'\n'])));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const f of [...docs,...receipts])fs.unlinkSync(path.join(a.root,f));
 assert.equal(sa.reconcile().state,'synced');
 assert.notEqual(sb.reconcile().state,'synced');
 assert.ok(docs.every(f=>fs.existsSync(path.join(b.root,f))),'the guard still holds for what is not a skipped-message note');
});

test('only files named exactly like the old skipped-message notes are bookkeeping',()=>{
 assert.equal(isSkippedReceipt(receiptPath('2026-11-12',5)),true);
 for(const name of ['routines/remember-what-you-said/runs/2026-11-12/'+'a'.repeat(64)+'.json','routines/remember-what-you-said/runs/2026-11-12/refused-xyz.json','routines/remember-what-you-said/pending/refused-'+hex(1)+'.json','work/runs/2026-11-12/refused-'+hex(1)+'.json','routines/remember-what-you-said/runs/2026-11-12/skipped-20261112T030000000Z.json','routines/remember-what-you-said/runs/2026-11-12/x/refused-'+hex(1)+'.json'])assert.equal(isSkippedReceipt(name),false,name);
});
