import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {Store,atomic} from '../core/records/store.mjs';
import {SearchIndex} from '../core/index/search.mjs';
import {MeaningIndex} from '../core/index/meaning.mjs';
import {PAST_CHATS} from '../core/index/past-chats.mjs';
import {FileSync} from '../core/sync/git.mjs';
import {archiveRows,archiveMarks} from '../core/prompt-archive.mjs';
import {archivedMessages} from '../core/memory-daily.mjs';
import {readForgotten,isForgotten,writeForgotten,mergeRows} from '../core/forgotten-chats.mjs';

// A chat the person asked to forget (2.0.14, #1777): what the notebook does about it. The collector and the plain
// Git route are in tools/test-forget-chat.sh, made-up lists, merges and runs in tools/test-forget-chat-property.js.
// Every chat here is made up, in a folder of its own.

const row=(n,chat,text,answer,more={})=>({id:String(n).padStart(16,'0'),at:`2026-12-01T08:${String(n).padStart(2,'0')}:00`,machine:'laptop',tool:'claude-code',project:'p',text,...(chat?{chat:'claude-code:'+chat}:{}),...(answer?{answer}:{}),...more});
const KEEP=[row(1,'keep','Plan the harbour','Three piers would do.'),row(3,'keep','And a lighthouse','White, with a red cap.'),row(5,'later','What about the weather?','Rain.')];
const GONE=[row(2,'gone','My zebrafinch is ill','Call the vet about the zebrafinch.'),row(4,'gone','Which quokkafood is best?','Leaves.')];
const all=[KEEP[0],GONE[0],KEEP[1],GONE[1],KEEP[2]],text=rows=>rows.map(r=>JSON.stringify(r)+'\n').join('');
const WORDS=['zebrafinch','quokkafood'];
const file=(root,name='laptop-2026-12.jsonl')=>path.join(root,'prompts','archive',name);
const temp=(t,name)=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-forgotten-'+name+'-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));return root;};
const mission=(t,name='mc')=>{const root=temp(t,name);atomic(file(root),text(all));return root;};
const forgetGone=root=>writeForgotten(root,{chats:['claude-code:gone']});

test('a request names the chat and its rows, holds no words of it, and is never changed',t=>{
  const root=mission(t),ask=writeForgotten(root,{chats:['claude-code:gone'],id:'one',at:'2026-12-02T10:00:00Z',by:'laptop'});
  const saved=fs.readFileSync(path.join(root,'prompts','forgotten','one.json'),'utf8');
  assert.deepEqual(JSON.parse(saved),ask);
  assert.deepEqual({...ask,times:undefined},{version:1,id:'one',at:'2026-12-02T10:00:00Z',by:'laptop',chats:['claude-code:gone'],rows:GONE.map(r=>r.id),times:undefined,days:['2026-12-01','2026-12-01'],tools:['claude-code'],machines:['laptop']});
  for(const word of [...WORDS,'vet','Leaves'])assert.ok(!saved.includes(word),word);
  assert.throws(()=>writeForgotten(root,{chats:['claude-code:keep'],id:'one'}),/never changed/);
  assert.throws(()=>writeForgotten(root,{}),/needs a chat/);
  assert.throws(()=>writeForgotten(root,{chats:['claude-code:keep'],id:'../one'}),/letters/);
  assert.equal(fs.readFileSync(path.join(root,'prompts','forgotten','one.json'),'utf8'),saved);
  assert.deepEqual(all.map(r=>isForgotten(r,root)),[false,true,false,true,false]);
});

test('an id of today needs no time in the request, and one from before 2.0.13 gets it',async t=>{
  const {createHash}=await import('node:crypto'),id=(...p)=>createHash('sha256').update(p.join('|')).digest('hex').slice(0,16),root=temp(t,'times');
  const today={...row(1,'gone','yes'),id:id('claude-code','yes','2026-12-01T08:01:00')},before={...row(2,'gone','yes'),id:id('claude-code','yes')},elsewhere={...before,at:'2026-12-01T09:00:00',chat:'claude-code:keep'};
  atomic(file(root),text([today,before,elsewhere]));
  const ask=forgetGone(root);
  assert.deepEqual(ask.times,{[before.id]:['2026-12-01T08:02:00']});
  assert.deepEqual([today,before,elsewhere].map(r=>isForgotten(r,root)),[true,true,false],'the same word of another chat, with the same id, stays');
});

test('a damaged request forgets nothing and is named, and the others count',t=>{
  const root=mission(t),dir=path.join(root,'prompts','forgotten');forgetGone(root);
  const before=readForgotten(root);assert.equal(readForgotten(root),before,'nothing new, and the very same list');
  atomic(path.join(dir,'bad.json'),'{"version":1,"chats":["claude-code:keep"');atomic(path.join(dir,'newer.json'),JSON.stringify({version:2,chats:['claude-code:keep'],rows:[]}));
  atomic(path.join(dir,'done','laptop.json'),JSON.stringify({version:1,chats:['claude-code:keep'],rows:[]}));
  const list=readForgotten(root);
  assert.notEqual(list,before);assert.deepEqual(list.problems.map(p=>p.file),['prompts/forgotten/bad.json','prompts/forgotten/newer.json']);
  assert.deepEqual(all.map(r=>isForgotten(r,list)),[false,true,false,true,false]);
});

test('what reads the archive leaves the chat out from the moment it is asked for',t=>{
  const root=mission(t),kept=KEEP.map(r=>r.id);
  assert.equal(archiveMarks(root).length,5);assert.equal(archiveMarks(root),archiveMarks(root));
  forgetGone(root);
  assert.equal(fs.readFileSync(file(root),'utf8'),text(all),'its rows are still in the file');
  assert.deepEqual(archiveRows(root).map(r=>r.id),kept);
  assert.deepEqual(archiveMarks(root).map(r=>r.id),kept);assert.equal(archiveMarks(root),archiveMarks(root));
  assert.ok(!JSON.stringify(archivedMessages(root,{state:{},now:new Date('2026-12-02T09:00:00Z')})).includes('zebrafinch'));
});

// ---------------------------------------------------------------- search
const bytes=index=>['','-wal','-shm'].map(s=>{try{return fs.readFileSync(index.file+s,'latin1');}catch{return '';}}).join('').toLowerCase();
const chats=(index,words)=>index.search(words,{types:[PAST_CHATS]}).map(r=>r.id);
function meaning(index){index.meaning=new MeaningIndex(index,{config:{url:'http://127.0.0.1:9/v1',model:'fictional',dimensions:3},embed:async texts=>({vectors:texts.map(()=>Float32Array.from([1,0,0]))})});return index.meaning;}
const vectors=index=>index.db.prepare("SELECT COUNT(*) AS n FROM vectors WHERE uid LIKE 'chat-%'").get().n;

test('search leaves it out at once, and after the next index run its words are in no byte of the index',async t=>{
  const root=mission(t),store=new Store(root),index=new SearchIndex(store);
  try{
    await meaning(index).step({budget:512});
    assert.deepEqual(chats(index,'zebrafinch'),[GONE[0].id]);assert.equal(vectors(index),5);
    assert.ok(WORDS.every(w=>bytes(index).includes(w)),'the words are in the index before');
    forgetGone(root);
    // Nothing has run since.
    assert.deepEqual(chats(index,'zebrafinch'),[]);assert.deepEqual(chats(index,'harbour'),[KEEP[0].id]);
    assert.deepEqual(index.search('zebrafinch',{types:['workspace_file']}),[]);assert.deepEqual(index.searchAny(['zebrafinch','vet'],{types:[PAST_CHATS]}),[]);
    const found=await index.searchHybrid('the ill zebrafinch',{types:[PAST_CHATS],limit:10});
    assert.ok(found.rows.length&&found.rows.every(r=>KEEP.some(k=>k.id===r.id)),JSON.stringify(found.rows));
    await index.refreshPastChats();
    assert.equal(index.forgetError??null,null);
    for(const word of WORDS)assert.ok(!bytes(index).includes(word),word+' is still in the index');
    assert.equal(vectors(index),3,'nor is its meaning');
    assert.deepEqual(chats(index,'lighthouse'),[KEEP[1].id]);
    assert.deepEqual(index.db.prepare('SELECT COUNT(*) AS n FROM docs WHERE type=?').get(PAST_CHATS).n,3);
  }finally{await index.close();}
  // And a later start, which reads the file with its rows still in it, does not bring it back.
  const again=new SearchIndex(store);
  try{again.search('harbour');await again.refreshPastChats();for(const word of WORDS)assert.ok(!bytes(again).includes(word),word+' came back');assert.deepEqual(chats(again,'zebrafinch'),[]);}finally{await again.close();}
});

test('an index from before 2.0.14, which never overwrote what it removed, is written anew once',async t=>{
  const root=mission(t),store=new Store(root),first=new SearchIndex(store);first.search('harbour');await first.close();
  const db=new DatabaseSync(first.file);
  db.exec("PRAGMA secure_delete=OFF; DELETE FROM meta WHERE key='overwrites'; CREATE TABLE was(x); ");
  const put=db.prepare('INSERT INTO was VALUES(?)');for(let i=0;i<200;i++)put.run('the quokkafood of row '+i+' '.repeat(600));
  db.exec('DROP TABLE was; PRAGMA wal_checkpoint(TRUNCATE)');db.close();
  atomic(path.join(store.state,'search.sqlite.corrupt-1'),'a damaged index with a zebrafinch in it');
  const index=new SearchIndex(store);
  try{
    assert.ok(bytes(index).split('quokkafood of row').length>50,'the fixture: its free pages hold the words');
    let anew=0;const exec=index.db.exec.bind(index.db);index.db.exec=sql=>{if(/VACUUM/.test(sql))anew++;return exec(sql);};
    forgetGone(root);await index.refreshPastChats();assert.equal(anew,1);
    assert.equal(index.forgetError??null,null);for(const word of WORDS)assert.ok(!bytes(index).includes(word),word+' is still in the index');
    assert.ok(!fs.existsSync(path.join(store.state,'search.sqlite.corrupt-1')),'nor in an index that was set aside');
    assert.deepEqual(chats(index,'lighthouse'),[KEEP[1].id]);
    writeForgotten(root,{chats:['claude-code:later']});await index.refreshPastChats();
    assert.deepEqual(chats(index,'weather'),[]);assert.ok(!bytes(index).includes('weather'));assert.equal(anew,1,'once is enough');
  }finally{await index.close();}
});

// ---------------------------------------------------------------- sync, both ways it is set up
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const person=(dir,name)=>{git(dir,'config','user.name',name);git(dir,'config','user.email',name+'@localhost');};
const WAYS={
  // The private copy: each computer has its own folder with its own Git.
  copy(root){const origin=path.join(root,'origin.git');fs.mkdirSync(origin);git(origin,'init','-q','--bare','--initial-branch=main');
    return name=>{const dir=path.join(root,name);fs.mkdirSync(dir);git(dir,'init','-q','-b','main');person(dir,name);git(dir,'remote','add','origin',origin);const store=new Store(dir,{device:name}),sync=new FileSync(store);sync.initialize('https://github.com/synthetic/private.git');git(dir,'remote','set-url','origin',origin);return {dir,store,sync};};},
  // The folder's own repository, which the person's sessions commit to as well.
  folder(root){const origin=path.join(root,'origin.git'),seed=path.join(root,'seed');fs.mkdirSync(origin);git(origin,'init','-q','--bare','--initial-branch=main');git(root,'clone','-q',origin,seed);person(seed,'Owner');
    atomic(path.join(seed,'.gitignore'),'/.godspeed/\n/conflicts/\n/assistant-state/\n');atomic(path.join(seed,'.gitattributes'),'* text=auto eol=lf\nnotebook/** -text\n');atomic(path.join(seed,'AGENTS.md'),'Manual\n');git(seed,'add','-A');git(seed,'commit','-q','-m','start');git(seed,'push','-q','origin','main');
    return name=>{const dir=path.join(root,name);git(root,'clone','-q',origin,dir);person(dir,name);const store=new Store(dir,{device:name});atomic(path.join(store.state,'sync-config.json'),JSON.stringify({enabled:true,repository:'folder',paths:['*']}));return {dir,store,sync:new FileSync(store)};};},
};
const conflicts=dir=>{try{return fs.readdirSync(path.join(dir,'conflicts')).map(n=>fs.readFileSync(path.join(dir,'conflicts',n),'utf8'));}catch{return [];}};
const archive=(dir,name)=>{try{return fs.readFileSync(file(dir,name),'utf8');}catch{return null;}};
const removed=dir=>atomic(file(dir),mergeRows('',archive(dir),'',readForgotten(dir))); // what the collector does on its next run
for(const [way,setup] of Object.entries(WAYS))test(`two computers change one file while a chat in it is forgotten, synced as a ${way}: both end equal, without it and without a conflict`,t=>{
  const install=setup(temp(t,'sync')),a=install('desktop'),synced=m=>{const s=m.sync.reconcile();assert.equal(s.state,'synced',JSON.stringify(s));};
  atomic(file(a.dir),text(all.slice(0,4)));synced(a);
  const b=install('laptop');synced(b);assert.equal(archive(b.dir),text(all.slice(0,4)));
  // The first one is asked to forget, has carried it out and says something new. The second one knows nothing of it
  // and adds to the same file, to that chat as well, and completes an answer.
  forgetGone(a.dir);removed(a.dir);fs.appendFileSync(file(a.dir),text([row(6,'keep','On the desktop','Yes.')]));
  const done={...KEEP[1],answer:KEEP[1].answer+' And a lamp.'};
  atomic(file(b.dir),text([KEEP[0],GONE[0],done,GONE[1],KEEP[2],row(7,'gone','The zebrafinch sings again','Good.'),row(8,'keep','On the laptop','Yes.')]));
  synced(a);synced(b);synced(a);synced(b);
  const want=text([KEEP[0],done,KEEP[2],row(6,'keep','On the desktop','Yes.'),row(8,'keep','On the laptop','Yes.')]);
  for(const m of [a,b]){
    assert.deepEqual(archive(m.dir).trim().split('\n').map(l=>JSON.parse(l)),want.trim().split('\n').map(l=>JSON.parse(l)),path.basename(m.dir));
    assert.deepEqual(conflicts(m.dir),[]);assert.equal(m.sync.pendingConflicts().length,0);
    assert.equal(fs.readdirSync(path.join(m.dir,'prompts','forgotten')).length,1,'the request is on both');
    assert.ok(!fs.existsSync(path.join(m.store.state,'sync-merge')),'no working copy of the file is left');
  }
  assert.equal(archive(a.dir),archive(b.dir));
});

for(const [way,setup] of Object.entries(WAYS))test(`both change the same rows and nobody asked to forget, synced as a ${way}: every row of both is there once`,t=>{
  const install=setup(temp(t,'rows')),a=install('desktop'),synced=m=>{const s=m.sync.reconcile();assert.equal(s.state,'synced',JSON.stringify(s));};
  atomic(file(a.dir),text([KEEP[0],KEEP[1]]));synced(a);const b=install('laptop');synced(b);
  const plain=({chat,...r})=>r,longer={...KEEP[1],answer:KEEP[1].answer+' It turns.'};
  atomic(file(a.dir),text([KEEP[0],longer,GONE[1]]));atomic(file(b.dir),text([KEEP[0],{...KEEP[1],answer:'White.'},row(5,null,'Something else')]));
  synced(a);synced(b);synced(a);
  assert.equal(archive(a.dir),archive(b.dir));assert.deepEqual(conflicts(a.dir).concat(conflicts(b.dir)),[]);
  assert.deepEqual(archive(a.dir).trim().split('\n').map(l=>JSON.parse(l)).map(plain),[KEEP[0],longer,GONE[1],row(5,null,'Something else')].map(plain));
});

test('a conflict about a file of chats that an older version saved is settled by its rows, and a settled one loses the chat',t=>{
  const install=WAYS.folder(temp(t,'old')),a=install('desktop'),saved=(id,more)=>atomic(path.join(a.dir,'conflicts',id+'.json'),JSON.stringify({id,path:'prompts/archive/laptop-2026-12.jsonl',kind:'git',encoding:'utf8',created_at:'2026-12-01T12:00:00Z',base:text([KEEP[0]]),local:text([KEEP[0],GONE[0]]),remote:text([KEEP[0],GONE[1],KEEP[2]]),...more},null,2));
  atomic(file(a.dir),text([KEEP[0],GONE[0],KEEP[1]]));forgetGone(a.dir);
  saved('waiting',{});saved('settled',{resolved_at:'2026-12-01T13:00:00Z',path:'prompts/archive/other-2026-12.jsonl'});
  const note={id:'note',path:'notebook/A note.md',kind:'git',encoding:'utf8',created_at:'2026-12-01T12:00:00Z',base:'a',local:'b zebrafinch',remote:'c'};atomic(path.join(a.dir,'conflicts','note.json'),JSON.stringify(note));
  const state=a.sync.reconcile();
  assert.equal(archive(a.dir),text([KEEP[0],KEEP[1],KEEP[2]]),JSON.stringify(state));
  assert.deepEqual(fs.readdirSync(path.join(a.dir,'conflicts')).sort(),['note.json','settled.json']);
  const settled=JSON.parse(fs.readFileSync(path.join(a.dir,'conflicts','settled.json'),'utf8'));
  assert.deepEqual([settled.base,settled.local,settled.remote,settled.resolved_at],[text([KEEP[0]]),text([KEEP[0]]),text([KEEP[0],KEEP[2]]),'2026-12-01T13:00:00Z']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a.dir,'conflicts','note.json'),'utf8')),note,'a conflict about anything else waits for the person, as it is');
});
