import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {SearchIndex} from '../core/index/search.mjs';
import {MeaningIndex} from '../core/index/meaning.mjs';
import {PAST_CHATS,chatOf} from '../core/index/past-chats.mjs';
import {createService} from '../server/main.mjs';

// The notebook searches the owner's past chats with AIs: every row of
// prompts/archive/*.jsonl is one search item, found by words and, when a
// meaning service is connected, by meaning (issue #1627). Until then a word
// search for "imprint address" found nothing although an earlier chat had
// recommended exactly that kind of service, in other words.
//
// Everything here is made up: the chats, the machines, the provider.

// A stand-in embeddings service that knows a few meanings: an address for a
// business (postal, postbox, imprint, legal notice), music, home networks,
// groceries. Vectors are unit length, as the real service's are.
const concepts=[
  ['address','addresses','postal','postbox','mailbox','imprint','legal','notice','letters'],
  ['guitar','song','music','chords','capo'],
  ['router','wifi','network','ip','dhcp','lease'],
  ['bread','milk','groceries','sourdough','bakery'],
];
const vectorOf=text=>{const words=String(text).toLowerCase().match(/\p{L}+/gu)||[];const v=Float32Array.from([...concepts.map(c=>words.filter(w=>c.includes(w)).length),0.01]);let n=0;for(const x of v)n+=x*x;n=Math.sqrt(n);return v.map(x=>x/n);};
function fakeMeaning(index){
  const sent=[];
  index.meaning=new MeaningIndex(index,{config:{url:'http://127.0.0.1:9/v1',model:'fictional-embed',dimensions:concepts.length+1},embed:async texts=>{sent.push(...texts);return {vectors:texts.map(vectorOf)};}});
  return sent;
}

const TARGET='a100000000000001',ROUTER='b200000000000002',GUITAR='c300000000000003',BENCH='d400000000000004',EMPTY='e500000000000005',BREAD='f600000000000006';
const row=(id,at,text,answer,extra={})=>({id,at,machine:'laptop',tool:'claude-code',project:'C--example',text,...(answer?{answer}:{}),...extra});
const chats=()=>[
  row(TARGET,'2026-11-03T10:15:00','Which provider can give my one-person company a business address?','Try Example Postbox Ltd: for a small monthly fee they give you a postal address you can print on your legal notice page and on letters. Their plan includes mail scanning.'),
  row(ROUTER,'2026-11-04T09:00:00','Why does my router keep changing its IP address?','Your network router hands out addresses by DHCP; give the laptop a fixed lease in the wifi settings.'),
  row(GUITAR,'2026-11-05T20:30:00','Which chords fit this song?','G, C and D work for most of the song; put the capo on the second fret.'),
  // The memory benchmark's own questions are not the owner's chats.
  row(BENCH,'2026-11-06T07:00:00','What is the zebrafinch address for the imprint?','zebrafinch postbox imprint',{project:'C--example-routines-memory-bench'}),
  // Neither a question nor an answer: nothing to find.
  row(EMPTY,'2026-11-07T07:00:00','',''),
];
const archive=root=>path.join(root,'prompts','archive');
const writeArchive=(root,name,rows)=>{fs.mkdirSync(archive(root),{recursive:true});fs.writeFileSync(path.join(archive(root),name),rows.map(r=>typeof r==='string'?r:JSON.stringify(r)).join('\n')+'\n');};
const appendArchive=(root,name,rows)=>fs.appendFileSync(path.join(archive(root),name),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
function fixture(){
  const store=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-past-chats-')));
  store.save('notes',{title:'Postbox key',content:'The spare key of the postbox is in the drawer.'});
  // A damaged line is skipped; the rows around it are still read.
  writeArchive(store.root,'laptop-2026-11.jsonl',[...chats().slice(0,2),'{"id":"0000000000000009","text":"cut off',...chats().slice(2)]);
  return store;
}
const pastChats=rows=>rows.filter(r=>r.type===PAST_CHATS);
const count=index=>index.db.prepare('SELECT COUNT(*) AS n FROM docs WHERE type=?').get(PAST_CHATS).n;
const IMPRINT='a service that gives me an address for my imprint';
// The ids of the rows whose text a pass writes.
const spyWrites=index=>{const written=[],writeChats=index.writeChats.bind(index);index.writeChats=work=>{written.push(...(work?.put||[]).map(c=>c.id));return writeChats(work);};return written;};
const vectorCount=index=>index.db.prepare("SELECT COUNT(*) AS n FROM vectors WHERE uid LIKE 'chat-%'").get().n;
const owners=index=>index.db.prepare('SELECT DISTINCT file FROM chat_rows ORDER BY file').all().map(r=>r.file);
const laptopRows=root=>fs.readFileSync(path.join(archive(root),'laptop-2026-11.jsonl'),'utf8').trim().split('\n').map(line=>{try{return JSON.parse(line);}catch{return line;}});

test('a question in other words finds the stored exchange first by meaning',async()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    const plain=await index.searchHybrid(IMPRINT,{types:[PAST_CHATS]});
    assert.equal(plain.mode,'words');assert.match(plain.note,/words only/);
    assert.notEqual(plain.rows[0]?.id,TARGET,'words alone do not put the recommendation first');
    const sent=fakeMeaning(index);await index.meaning.step();
    assert.equal(index.meaning.status.pending,0);
    const found=await index.searchHybrid(IMPRINT,{types:[PAST_CHATS]});
    assert.equal(found.mode,'words and meaning');
    assert.equal(found.rows[0].id,TARGET);assert.match(found.rows[0].matched,/meaning/);
    assert.equal(found.rows[0].type,PAST_CHATS);assert.match(found.rows[0].title,/^2026-11-03: Which provider can give my one-person company/);
    assert.ok(found.rows[0].snippet.length>0,'a meaning match still shows a snippet');
    assert.equal(found.rows[0].at,'2026-11-03T10:15:00');assert.equal(found.rows[0].machine,'laptop');assert.equal(found.rows[0].tool,'claude-code');assert.equal(found.rows[0].project,'C--example');
    // Each exchange is embedded on its own; the archive file as a whole never is.
    assert.ok(sent.some(t=>t.includes('Example Postbox Ltd')));
    assert.ok(!sent.some(t=>t.includes('{"id":')),'the archive file itself was sent to the embeddings service');
  }finally{await index.close();}
});

test('a word from an answer finds its exchange',()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    const rows=index.search('scanning',{types:[PAST_CHATS]});
    assert.deepEqual(rows.map(r=>r.id),[TARGET]);assert.match(rows[0].snippet,/\[scanning\]/);
    assert.deepEqual(index.search('capo',{types:[PAST_CHATS]}).map(r=>r.id),[GUITAR]);
    // Three rows are chats: the benchmark row, the empty row and the damaged line are not.
    assert.equal(count(index),3);
  }finally{index.close();}
});

test('a memory benchmark row is never returned, by words or by meaning',async()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    assert.equal(chatOf(chats()[3]),null);assert.equal(chatOf(chats()[4]),null);
    assert.deepEqual(index.search('zebrafinch',{types:[PAST_CHATS]}),[]);
    const sent=fakeMeaning(index);await index.meaning.step();
    assert.ok(!sent.some(t=>t.includes('zebrafinch')),'the benchmark row was embedded');
    const found=await index.searchHybrid('zebrafinch imprint postbox',{types:[PAST_CHATS],limit:50});
    assert.ok(!found.rows.some(r=>r.id===BENCH||r.id===EMPTY));
  }finally{await index.close();}
});

test('adding one row to an archive file indexes that row and embeds only it',async()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    const sent=fakeMeaning(index);await index.meaning.step();
    const written=spyWrites(index);
    const reads=[],readArchive=index.readArchive.bind(index);index.readArchive=file=>{reads.push(path.basename(file));return readArchive(file);};
    // An unchanged archive is not read again.
    index.rebuild();assert.deepEqual(reads,[]);assert.deepEqual(written,[]);
    writeArchive(store.root,'server-2026-10.jsonl',[row('a700000000000007','2026-10-01T12:00:00','How do I renew a domain?','Log in at the registrar and choose renew.',{machine:'server'})]);
    appendArchive(store.root,'laptop-2026-11.jsonl',[row(BREAD,'2026-11-20T08:00:00','Which bread is best for sandwiches?','A sourdough loaf from the bakery keeps for days.')]);
    index.rebuild();
    assert.deepEqual(written.sort(),['a700000000000007',BREAD].sort(),'only the two new rows were written');
    assert.deepEqual(reads.sort(),['laptop-2026-11.jsonl','server-2026-10.jsonl']);
    assert.equal(count(index),5);
    const before=sent.length;await index.meaning.step();
    const embedded=sent.slice(before);
    assert.equal(embedded.length,2,'two passages for two short new rows: '+JSON.stringify(embedded));
    assert.ok(embedded.some(t=>t.includes('sourdough'))&&embedded.some(t=>t.includes('registrar')));
    assert.deepEqual(index.search('sourdough',{types:[PAST_CHATS]}).map(r=>r.id),[BREAD]);
    // A second pass with nothing new writes and sends nothing.
    assert.equal(index.syncPastChats(),0);await index.meaning.step();assert.equal(sent.length,before+2);
    // An answer attached later to a stored row (the archive tool does that) is
    // that row changed, and only it.
    written.length=0;
    writeArchive(store.root,'laptop-2026-11.jsonl',laptopRows(store.root).map(r=>r.id===GUITAR?{...r,answer:r.answer+' A metronome helps.'}:r));
    index.syncPastChats();assert.deepEqual(written,[GUITAR]);
  }finally{await index.close();}
});

test('past chats are listed only when their type is asked for',async()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    assert.ok(pastChats(index.search('postbox',{types:[PAST_CHATS]})).length>0);
    assert.deepEqual(pastChats(index.search('postbox')),[],'a search without types lists no past chats');
    assert.deepEqual(pastChats(index.search('postbox',{types:['notes']})),[]);
    assert.ok(index.search('postbox').some(r=>r.type==='notes'),'the other kinds are found as before');
    // Inside longer words: "ostbox" is in "Postbox" and is no word of its own.
    assert.deepEqual(index.search('ostbox',{types:[PAST_CHATS]}).map(r=>r.id),[TARGET]);
    assert.deepEqual(pastChats(index.search('ostbox')),[],'nor does the search inside longer words');
    assert.ok(index.search('ostbox').some(r=>r.type==='notes'));
    assert.deepEqual(pastChats(index.searchAny(['postbox','chords'])),[]);
    // Their text is in a table of its own, which no other search reads.
    assert.equal(index.db.prepare("SELECT COUNT(*) AS n FROM docs_fts JOIN docs d ON d.rowid=docs_fts.rowid WHERE d.type=?").get(PAST_CHATS).n,0);
    assert.equal(index.db.prepare('SELECT COUNT(*) AS n FROM chats_fts').get().n,3);
    // Asked for beside another kind, both are listed.
    const both=index.search('postbox',{types:['notes',PAST_CHATS]});
    assert.ok(both.some(r=>r.type==='notes')&&both.some(r=>r.type===PAST_CHATS));
    fakeMeaning(index);await index.meaning.step();
    assert.deepEqual(pastChats((await index.searchHybrid(IMPRINT)).rows),[],'nor does meaning');
    assert.deepEqual(pastChats((await index.searchHybrid(IMPRINT,{types:['notes']})).rows),[]);
    assert.ok(!(await index.meaning.search(IMPRINT)).some(r=>r.uid.startsWith('chat-')),'the meaning index lists no past chat without its type');
    assert.ok((await index.meaning.search(IMPRINT,{types:[PAST_CHATS]})).some(r=>r.uid.startsWith('chat-')));
  }finally{await index.close();}
});

test('the items are derived: rebuilt when the search file is deleted, gone a while after their file is',async()=>{
  const store=fixture();let index=new SearchIndex(store);
  try{
    assert.equal(count(index),3);await index.close();
    for(const suffix of ['','-wal','-shm'])fs.rmSync(path.join(store.state,'search.sqlite'+suffix),{force:true});
    index=new SearchIndex(store);
    assert.deepEqual(index.search('scanning',{types:[PAST_CHATS]}).map(r=>r.id),[TARGET]);
    const sent=fakeMeaning(index);await index.meaning.step();assert.ok(sent.length>0);
    fs.rmSync(path.join(archive(store.root),'laptop-2026-11.jsonl'));
    // A missing file's rows stay for a while, in case it comes back.
    index.rebuild();index.rebuild();assert.equal(count(index),3);
    // Once it has been missing for longer, the next pass removes them.
    index.chatGrace=0;index.rebuild();
    assert.equal(count(index),0);assert.deepEqual(index.search('scanning',{types:[PAST_CHATS]}),[]);
    assert.deepEqual(owners(index),[]);assert.equal(index.db.prepare('SELECT COUNT(*) AS n FROM chat_files').get().n,0);
    await index.meaning.step();
    assert.equal(vectorCount(index),0,'the vectors of the removed chats went too');
  }finally{await index.close();}
});

test('a renamed archive file keeps its rows and their vectors, even with meaning rounds during the pass',async()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    const sent=fakeMeaning(index);await index.meaning.step();const embedded=sent.length,vectors=vectorCount(index);
    const written=spyWrites(index);
    fs.renameSync(path.join(archive(store.root),'laptop-2026-11.jsonl'),path.join(archive(store.root),'laptop-2026-11-moved.jsonl'));
    // A meaning round between every step of the pass: none finds a row gone.
    await index.meaning.step();
    const steps=index.chatPass();
    for(let step=steps.next();!step.done;step=steps.next())await index.meaning.step();
    await index.meaning.step();
    assert.deepEqual(written,[],'no text was written again');
    assert.equal(sent.length,embedded,'nothing was embedded again');assert.equal(vectorCount(index),vectors);
    assert.equal(count(index),3);assert.deepEqual(owners(index),['prompts/archive/laptop-2026-11-moved.jsonl']);
    assert.deepEqual(index.search('scanning',{types:[PAST_CHATS]}).map(r=>r.id),[TARGET]);
    // A later pass, after any wait, removes nothing.
    index.chatGrace=0;index.rebuild();assert.equal(count(index),3);
  }finally{await index.close();}
});

test('a file copied under a new name before the old one is deleted keeps its rows',async()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    const sent=fakeMeaning(index);await index.meaning.step();const embedded=sent.length;
    const written=spyWrites(index),old=path.join(archive(store.root),'laptop-2026-11.jsonl');
    fs.copyFileSync(old,path.join(archive(store.root),'laptop-2026-11-copy.jsonl'));index.rebuild();
    fs.rmSync(old);index.rebuild();
    index.chatGrace=0;index.rebuild();await index.meaning.step();
    assert.equal(count(index),3);assert.deepEqual(owners(index),['prompts/archive/laptop-2026-11-copy.jsonl']);
    assert.deepEqual(written,[]);assert.equal(sent.length,embedded,'nothing was embedded again');
  }finally{await index.close();}
});

test('an archive deleted and put back costs nothing',async()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    const sent=fakeMeaning(index);await index.meaning.step();const embedded=sent.length,vectors=vectorCount(index);
    const written=spyWrites(index),saved=fs.readFileSync(path.join(archive(store.root),'laptop-2026-11.jsonl'));
    // The whole folder goes, as a deletion reverted a few seconds later.
    fs.rmSync(archive(store.root),{recursive:true});
    index.rebuild();await index.meaning.step();index.rebuild();await index.meaning.step();
    assert.equal(count(index),3,'the rows stay while their file is missing');assert.equal(vectorCount(index),vectors);
    fs.mkdirSync(archive(store.root),{recursive:true});fs.writeFileSync(path.join(archive(store.root),'laptop-2026-11.jsonl'),saved);
    index.rebuild();await index.meaning.step();
    assert.deepEqual(written,[]);assert.equal(sent.length,embedded,'nothing was embedded again');assert.equal(vectorCount(index),vectors);
    assert.equal(index.db.prepare('SELECT COUNT(*) AS n FROM chat_files WHERE missing_since IS NOT NULL').get().n,0,'the file is no longer counted as missing');
    // Back for good: a later pass long after removes nothing.
    index.chatGrace=0;index.rebuild();assert.equal(count(index),3);
  }finally{await index.close();}
});

test('a row moved to another file stays found, whichever file sorts first',async()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    const sent=fakeMeaning(index);await index.meaning.step();const embedded=sent.length;
    const written=spyWrites(index),rows=laptopRows(store.root);
    // Into a file that is read before the one it left, and into one read after it.
    writeArchive(store.root,'laptop-2026-10.jsonl',rows.filter(r=>r.id===GUITAR));
    writeArchive(store.root,'laptop-2026-12.jsonl',rows.filter(r=>r.id===ROUTER));
    writeArchive(store.root,'laptop-2026-11.jsonl',rows.filter(r=>r.id!==GUITAR&&r.id!==ROUTER));
    index.rebuild();await index.meaning.step();
    assert.deepEqual(index.search('capo',{types:[PAST_CHATS]}).map(r=>r.id),[GUITAR]);
    assert.deepEqual(index.search('dhcp',{types:[PAST_CHATS]}).map(r=>r.id),[ROUTER]);
    assert.equal(index.db.prepare('SELECT file FROM chat_rows WHERE uid=?').get('chat-'+GUITAR).file,'prompts/archive/laptop-2026-10.jsonl');
    assert.equal(index.db.prepare('SELECT file FROM chat_rows WHERE uid=?').get('chat-'+ROUTER).file,'prompts/archive/laptop-2026-12.jsonl');
    assert.deepEqual(written,[]);assert.equal(sent.length,embedded,'a moved row is not embedded again');
  }finally{await index.close();}
});

test('an archive file that starts with a byte order mark keeps its first row',()=>{
  const store=fixture();
  fs.writeFileSync(path.join(archive(store.root),'laptop-2026-12.jsonl'),'\uFEFF'+JSON.stringify(row('a900000000000009','2026-12-02T09:00:00','Where is the spare tyre?','Under the boot floor.'))+'\n');
  const index=new SearchIndex(store);
  try{assert.deepEqual(index.search('tyre',{types:[PAST_CHATS]}).map(r=>r.id),['a900000000000009']);}
  finally{index.close();}
});

test('the background pass after an append writes and embeds exactly one row',async()=>{
  const store=fixture(),index=new SearchIndex(store,{background:true});
  try{
    await index.initialPublication;await index.refreshPastChats();
    assert.equal(count(index),3);
    const sent=fakeMeaning(index);await index.meaning.step();const embedded=sent.length;
    const written=spyWrites(index);
    appendArchive(store.root,'laptop-2026-11.jsonl',[row(BREAD,'2026-11-20T08:00:00','Which bread is best for sandwiches?','A sourdough loaf from the bakery keeps for days.')]);
    assert.equal(await index.refreshPastChats(),1);
    assert.deepEqual(written,[BREAD]);
    await index.meaning.step();
    assert.equal(sent.length,embedded+1);assert.match(sent.at(-1),/sourdough/);
    assert.equal(await index.refreshPastChats(),0,'a pass with nothing new writes nothing');
  }finally{await index.close();}
});

test('a very long question is found by words in full, and meaning reads its start and the answer',async()=>{
  const store=fixture(),index=new SearchIndex(store);
  try{
    writeArchive(store.root,'laptop-2026-12.jsonl',[row('a800000000000008','2026-12-01T09:00:00','Please read this log. '+'pasted log line with nothing in it. '.repeat(400)+'tailmarker','The log shows that the disk is full.')]);
    index.rebuild();
    assert.deepEqual(index.search('tailmarker',{types:[PAST_CHATS]}).map(r=>r.id),['a800000000000008']);
    const sent=fakeMeaning(index);await index.meaning.step();
    const mine=sent.filter(t=>t.startsWith('2026-12-01: Please read this log.'));
    assert.ok(mine.length>0&&mine.length<=4,'a long question is embedded by its start: '+mine.length+' passages');
    assert.ok(mine.some(t=>t.includes('disk is full')),'the answer is embedded');
    assert.ok(!sent.some(t=>t.includes('tailmarker')));
  }finally{await index.close();}
});

test('the notebook answers /api/search for past chats with their date, machine, tool and a snippet, and follows the archive as it grows',async()=>{
  const store=fixture(),app=await createService({root:store.root,port:0}),base='http://127.0.0.1:'+app.address.port;
  const get=async query=>(await fetch(base+'/api/search?'+query)).json();
  try{
    await app.index.initialPublication;await app.index.refreshPastChats();
    let found=await get('types=past_chats&q=postbox&limit=10');
    assert.equal(found.mode,'words');assert.match(found.note,/words only/);
    const hit=found.data[0];
    assert.equal(hit.type,PAST_CHATS);assert.equal(hit.id,TARGET);assert.match(hit.title,/^2026-11-03: /);assert.match(hit.snippet,/\[Postbox\]/);
    assert.deepEqual([hit.at,hit.machine,hit.tool,hit.project],['2026-11-03T10:15:00','laptop','claude-code','C--example']);
    assert.deepEqual(pastChats((await get('q=postbox')).data),[],'the default search lists no past chats');
    assert.deepEqual(pastChats((await get('types=notes&q=postbox')).data),[]);
    // By meaning, once a service is connected.
    await app.index.meaning?.close();fakeMeaning(app.index);await app.index.meaning.step();
    found=await get('types=past_chats&q='+encodeURIComponent(IMPRINT));
    assert.equal(found.mode,'words and meaning');assert.equal(found.data[0].id,TARGET);assert.ok(found.data[0].snippet);assert.equal(found.data[0].machine,'laptop');
    assert.deepEqual(pastChats((await get('q='+encodeURIComponent(IMPRINT))).data),[]);
    // A row the archive tool appends is found without a restart.
    appendArchive(store.root,'laptop-2026-11.jsonl',[row(BREAD,'2026-11-20T08:00:00','Which bread is best for sandwiches?','A sourdough loaf from the bakery keeps for days.')]);
    let fresh=[];
    for(let i=0;i<150&&!fresh.some(r=>r.id===BREAD);i++){await new Promise(r=>setTimeout(r,100));fresh=(await get('types=past_chats&q=sourdough&mode=words')).data;}
    assert.deepEqual(fresh.map(r=>r.id),[BREAD]);
  }finally{await app.close();}
});
