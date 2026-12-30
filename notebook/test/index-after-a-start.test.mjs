import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Store,IDENTITY_SETTLE_MS} from '../core/records/store.mjs';
import {SearchIndex} from '../core/index/search.mjs';

// #1734. Every start read every workspace file again, 25 of them at a time without an answer in between. On a busy
// Windows PC with 45,000 files that took 13 minutes, and searches stayed without an answer meanwhile.
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const settle=()=>sleep(IDENTITY_SETTLE_MS+250);
const FILES=60;
function workspace(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-after-start-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  new Store(root).save('notes',{id:'one',title:'A note',content:'fictional words'});
  fs.mkdirSync(path.join(root,'goals'));for(let i=0;i<FILES;i++)fs.writeFileSync(path.join(root,'goals','g'+i+'.md'),'# goal '+i+'\n\nfictional'+i+' words');
  return root;
}
const file=(root,i)=>path.join(root,'goals','g'+i+'.md');
// The names of the files under goals/ that are opened or read while `run` goes on.
async function opened(root,run){
  const names=[],open=fs.openSync,read=fs.readFileSync,note=f=>{if(typeof f==='string'&&path.resolve(f).startsWith(path.join(root,'goals')))names.push(path.basename(f));};
  fs.openSync=function(f,...rest){note(f);return open.call(this,f,...rest);};fs.readFileSync=function(f,...rest){note(f);return read.call(this,f,...rest);};
  try{await run();}finally{fs.openSync=open;fs.readFileSync=read;}
  return names;
}
const start=async(root,background=true)=>{const index=new SearchIndex(new Store(root),{background});await index.ready;return index;};
const finds=(index,word)=>index.db.prepare('SELECT d.id FROM docs_fts f JOIN docs d ON d.rowid=f.rowid WHERE docs_fts MATCH ?').all(word).map(r=>path.basename(r.id)).sort();

for(const background of [true,false])test((background?'the server':'a command-line program')+' opens no file again at its next start, and what changed while it was off is found',async t=>{
  const root=workspace(t);await settle();
  await (await start(root,background)).close();
  let index;assert.deepEqual(await opened(root,async()=>{index=await start(root,background);}),[],'files that did not change were opened again');
  assert.deepEqual(finds(index,'fictional7'),['g7.md']);await index.close();
  // Edited, edited with the old write time put back, replaced by another file of the same size and time, new, deleted.
  const before=fs.statSync(file(root,2));
  fs.writeFileSync(file(root,1),'# goal 1\n\nplainedit words');
  fs.writeFileSync(file(root,2),'# goal 2\n\nfictionalX words');fs.utimesSync(file(root,2),before.atime,before.mtime);
  const third=fs.statSync(file(root,3));fs.writeFileSync(file(root,3)+'.new','# goal 3\n\nfictionalY words');fs.utimesSync(file(root,3)+'.new',third.atime,third.mtime);fs.renameSync(file(root,3)+'.new',file(root,3));
  fs.writeFileSync(file(root,FILES),'# goal new\n\nfreshfile words');fs.rmSync(file(root,4));
  const names=await opened(root,async()=>{index=await start(root,background);});
  assert.deepEqual([...new Set(names)].sort(),['g1.md','g2.md','g3.md','g'+FILES+'.md'].sort());
  for(const [word,name] of [['plainedit','g1.md'],['fictionalX','g2.md'],['fictionalY','g3.md'],['freshfile','g'+FILES+'.md']])assert.deepEqual(finds(index,word),[name],word);
  for(const word of ['fictional1','fictional2','fictional3','fictional4'])assert.deepEqual(finds(index,word),[],word+' is still found');
  await index.close();
  const db=new DatabaseSync(path.join(root,'.godspeed','search.sqlite'));
  assert.equal(db.prepare("SELECT count(*) n FROM workspace_files WHERE name='goals/g4.md'").get().n,0,'a deleted file is remembered');db.close();
});

test('an index from before this version, one whose rows went and one that is busy all read the files, and lose nothing',async t=>{
  const root=workspace(t);await settle();
  await (await start(root)).close();
  const where=path.join(root,'.godspeed','search.sqlite'),change=sql=>{const db=new DatabaseSync(where);db.exec(sql);db.close();};
  change('DROP TABLE workspace_files');
  let index;assert.equal(new Set(await opened(root,async()=>{index=await start(root);})).size,FILES);assert.deepEqual(finds(index,'fictional7'),['g7.md']);await index.close();
  // The identity is there and the row is not (another program dropped it): the file is read.
  change("DELETE FROM docs_fts WHERE rowid=(SELECT rowid FROM docs WHERE id='goals/g7.md');DELETE FROM docs WHERE id='goals/g7.md'");
  assert.deepEqual([...new Set(await opened(root,async()=>{index=await start(root);}))],['g7.md']);assert.deepEqual(finds(index,'fictional7'),['g7.md']);
  // Written down never while another program holds the index: the pass still ends, and the next one does it.
  fs.writeFileSync(file(root,5),'# goal 5\n\nafterwards words');await settle();
  const other=new DatabaseSync(where);index.refreshFiles(['goals/g5.md']);other.exec('BEGIN IMMEDIATE');
  await index.rebuildBackground();other.exec('ROLLBACK');other.close();
  assert.deepEqual(finds(index,'afterwards'),['g5.md']);await index.close();
  assert.deepEqual(await opened(root,async()=>{index=await start(root);}),[]);await index.close();
});

test('the server answers while files that open slowly are read',async t=>{
  const root=workspace(t),open=fs.openSync;
  fs.openSync=function(f,...rest){if(typeof f==='string'&&f.startsWith(path.join(root,'goals'))){const end=performance.now()+10;while(performance.now()<end);}return open.call(this,f,...rest);};
  let longest=0,last=performance.now(),going=true;(function tick(){const now=performance.now();longest=Math.max(longest,now-last);last=now;if(going)setImmediate(tick);})();
  try{
    const index=new SearchIndex(new Store(root),{background:true});longest=0;last=performance.now();
    await index.ready;going=false;await index.close();
  }finally{fs.openSync=open;going=false;}
  // 25 files of 10 ms each are 250 ms; by time it is one or two files and what the machine adds.
  assert.ok(longest<150,'nothing was answered for '+Math.round(longest)+' ms');
});
