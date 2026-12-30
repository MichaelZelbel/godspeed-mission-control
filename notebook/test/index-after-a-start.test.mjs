import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Store,IDENTITY_SETTLE_MS} from '../core/records/store.mjs';
import {SearchIndex} from '../core/index/search.mjs';

// #1734. Every start read every workspace file again. On a busy Windows PC with 45,000 files that took 13 minutes,
// and searches were slow or stayed without an answer meanwhile.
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
const start=async(root,background=true,options={})=>{const index=new SearchIndex(new Store(root),{background,...options});await index.ready;return index;};
const finds=(index,word)=>index.db.prepare('SELECT d.id FROM docs_fts f JOIN docs d ON d.rowid=f.rowid WHERE docs_fts MATCH ?').all(word).map(r=>path.basename(r.id)).sort();

for(const background of [true,false])test((background?'the server':'a command-line program')+' opens no file again at its next start, and what changed while it was off is found',async t=>{
  const root=workspace(t);await settle();
  await (await start(root)).close(); // the server writes the identities down; a command-line program only uses them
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
  if(!background){assert.deepEqual([...new Set(await opened(root,async()=>{index=await start(root);}))].sort(),[...new Set(names)].sort(),'what a command-line program read is read by the server too');await index.close();}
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

// Whatever is wrong with the table of the identities costs a read of the files, never the index beside it: its rows,
// and the vectors in it that a paid service may have made.
for(const [what,sql] of [['no number','UPDATE workspace_files SET ino=\'x\' WHERE name=\'goals/g3.md\''],['a number written as a fraction','UPDATE workspace_files SET ctime=17e18 WHERE name=\'goals/g3.md\''],['another form','DROP TABLE workspace_files;CREATE TABLE workspace_files (name TEXT, other TEXT)']])test('a damaged table of identities ('+what+') is made anew and the index stays',async t=>{
  const root=workspace(t);await settle();
  await (await start(root)).close();
  const where=path.join(root,'.godspeed','search.sqlite');let db=new DatabaseSync(where);db.exec("INSERT INTO meta VALUES('still-the-same','yes');"+sql);db.close();
  let index;const names=await opened(root,async()=>{index=await start(root);});
  assert.equal(index.recovered,undefined,'the whole index was set aside');assert.equal(index.db.prepare("SELECT value FROM meta WHERE key='still-the-same'").get()?.value,'yes');
  assert.equal(new Set(names).size,FILES);assert.deepEqual(finds(index,'fictional7'),['g7.md']);await index.close();
  assert.deepEqual(await opened(root,async()=>{index=await start(root);}),[],'the next start reads nothing again');await index.close();
});

test('a table of identities whose page on the disk is damaged costs only a read',async t=>{
  const root=workspace(t);await settle();
  await (await start(root)).close();
  const where=path.join(root,'.godspeed','search.sqlite');let db=new DatabaseSync(where);db.exec("INSERT INTO meta VALUES('still-the-same','yes');PRAGMA wal_checkpoint(TRUNCATE)");
  const page=db.prepare("SELECT rootpage n FROM sqlite_master WHERE name='workspace_files'").get().n,size=db.prepare('PRAGMA page_size').get().page_size;db.close();
  const fd=fs.openSync(where,'r+');fs.writeSync(fd,Buffer.alloc(size,0xa5),0,size,(page-1)*size);fs.closeSync(fd);
  let index;const names=await opened(root,async()=>{index=await start(root);});
  assert.equal(index.recovered,undefined,'the whole index was set aside');assert.equal(index.db.prepare("SELECT value FROM meta WHERE key='still-the-same'").get()?.value,'yes');
  assert.equal(new Set(names).size,FILES);assert.deepEqual(finds(index,'fictional7'),['g7.md']);await index.close();
});

test('a first pass that is cut off is not lost: what it read is written down while it goes on',async t=>{
  const root=workspace(t);await settle();
  await (await start(root)).close();
  const where=path.join(root,'.godspeed','search.sqlite'),other=new DatabaseSync(where);other.exec('DROP TABLE workspace_files'); // an index of the version before
  const seen=[],open=fs.openSync;let index;
  fs.openSync=function(f,...rest){if(typeof f==='string'&&f.startsWith(path.join(root,'goals')))seen.push(other.prepare('SELECT count(*) n FROM workspace_files').get().n);return open.call(this,f,...rest);};
  try{index=await start(root,true,{keepEvery:0});}finally{fs.openSync=open;}
  assert.equal(seen.length,FILES);assert.ok(seen.at(-1)>=FILES-2,'only '+seen.at(-1)+' of '+FILES+' files were written down before the last one was read');
  other.close();await index.close();
});

test('where the drive only repeats the write time as change time, an edit with the old write time put back is still found',async t=>{
  const root=workspace(t),old=1700000000;fs.utimesSync(file(root,2),old,old);await settle();
  // FAT and exFAT under Linux, sshfs: every look at a file gives the write time twice.
  const repeats=stat=>{if(typeof stat?.ctimeNs==='bigint'){stat.ctimeNs=stat.mtimeNs;stat.ctimeMs=stat.mtimeMs;}return stat;};
  for(const [where,name] of [[fs,'lstatSync'],[fs,'statSync'],[fs,'fstatSync']]){const real=where[name];t.mock.method(where,name,function(...a){return repeats(real.apply(this,a));});}
  const real=fs.promises.lstat;t.mock.method(fs.promises,'lstat',async function(...a){return repeats(await real.apply(this,a));});
  await (await start(root)).close();
  fs.writeFileSync(file(root,2),'# goal 2\n\nfictionalX words');fs.utimesSync(file(root,2),old,old);
  const index=await start(root);assert.deepEqual(finds(index,'fictionalX'),['g2.md']);assert.deepEqual(finds(index,'fictional2'),[]);await index.close();
});

test('a command-line program neither waits for the index nor keeps it for the identities alone',async t=>{
  const root=workspace(t);await settle();
  await (await start(root)).close();
  const other=new DatabaseSync(path.join(root,'.godspeed','search.sqlite'));other.exec('DELETE FROM workspace_files');
  other.exec('BEGIN IMMEDIATE');const began=performance.now(),index=await start(root,false);await index.close();const took=performance.now()-began;other.exec('ROLLBACK');
  assert.ok(took<4000,'it waited '+Math.round(took)+' ms for the program that holds the index');
  assert.equal(other.prepare('SELECT count(*) n FROM workspace_files').get().n,0);other.close();
});

test('records that open slowly are read with other work in between, also in a store that is not watched',async t=>{
  const root=workspace(t),writer=new Store(root);for(let i=0;i<40;i++)writer.save('notes',{id:'slow'+i,title:'Slow '+i,content:'words '+i});
  const store=new Store(root),index=new SearchIndex(store,{background:true}),read=fs.readFileSync;await index.ready;
  const records=path.join(root,'notebook');let slow=0;
  fs.readFileSync=function(f,...rest){if(typeof f==='string'&&f.startsWith(records)){slow++;const end=performance.now()+10;while(performance.now()<end);}return read.call(this,f,...rest);};
  let longest=0,last=performance.now(),going=true;(function tick(){const now=performance.now();longest=Math.max(longest,now-last);last=now;if(going)setImmediate(tick);})();
  store.scan=()=>{};
  try{await index.readBackground();}finally{fs.readFileSync=read;going=false;}
  await index.close();
  assert.ok(slow>=40,'the records were not read');
  // 25 files of 10 ms each are 250 ms; by time it is two or three files and what the machine adds.
  assert.ok(longest<150,'nothing else was done for '+Math.round(longest)+' ms');
});
