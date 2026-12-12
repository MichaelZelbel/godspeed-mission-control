// THE ITEMS THE MORNING BRIEF IS WRITTEN FROM (2.0.0-beta.44, ticket 01, #1449). Every source of the
// brief is collected into one list kept on this computer (core/brief-items.mjs): one shape for every
// item, its text cut to 600 characters, at most 20 a day per source with the rest counted, each
// item once however often it is collected, seven days and then gone, a disconnected source gone at
// once, and none of it readable by another account. Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {makeItem,addItems,readItems,readStatus,writeStatus,pruneItems,forgetSource,itemsFolder,briefSources,saveBriefSource,removeBriefSource,plainText,ITEM_TEXT_LIMIT,MAX_ITEMS_PER_DAY,WATCH_SOURCE} from '../core/brief-items.mjs';
import {shared,durable} from '../core/file-policy.mjs';

const workspace=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-items-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));return {root,store:new Store(root)};};
const SCHOOL={id:'school-portal',kind:'feed',label:'Fictional school portal',note:'School portal: exams and parent evenings matter, lunch menus do not.',enabled:true};
const at=minute=>new Date(Date.UTC(2026,11,10,6,minute)).toISOString();

test('an item has one shape, its text cut to 600 characters by the program and its control characters gone',()=>{
 const long='A fictional parent evening is on Thursday. '.repeat(40);
 const item=makeItem({ref:'msg-1',at:at(5),from:'Fictional\nSchool',what:'Exam\u0007 week\r\nstarts ‮Monday.\t'+long,link:'https://school.invalid/news/1'},{source:SCHOOL});
 assert.deepEqual(Object.keys(item),['id','source','kind','at','from','what','link','note']);
 assert.equal(item.source,'school-portal');assert.equal(item.kind,'feed');assert.equal(item.at,at(5));
 assert.equal(item.from,'Fictional School');assert.equal(item.link,'https://school.invalid/news/1');
 assert.equal(item.note,SCHOOL.note,'every item carries its source\'s one sentence');
 assert.ok([...item.what].length<=ITEM_TEXT_LIMIT,'cut to '+ITEM_TEXT_LIMIT+': '+[...item.what].length);
 assert.ok([...item.what].length>=ITEM_TEXT_LIMIT-1,'and not shorter than the cut needs');
 assert.ok(item.what.startsWith('Exam week starts Monday. A fictional parent evening'),item.what.slice(0,80));
 assert.doesNotMatch(item.what,/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/,'plain text: no control or direction characters');
 // A character is never cut in half.
 const emoji=makeItem({what:'\u{1F600}'.repeat(700)},{source:SCHOOL});
 assert.equal([...emoji.what].length,ITEM_TEXT_LIMIT);assert.ok(!/[\ud800-\udbff]$/.test(emoji.what));
 // A link that is no web address is no link, an item that says nothing is no item, and a kind is a word.
 assert.equal(makeItem({what:'Fictional.',link:'javascript:alert(1)'},{source:SCHOOL}).link,null);
 assert.equal(makeItem({what:'Fictional.',link:'file:///etc/passwd'},{source:SCHOOL}).link,null);
 assert.equal(makeItem({what:'   \u0000 '},{source:SCHOOL}),null);
 assert.equal(makeItem({what:'Fictional.',kind:'Not a kind!'},{source:SCHOOL}).kind,'feed');
 assert.equal(makeItem({what:'Fictional.',at:'not a time'},{source:SCHOOL,now:new Date(at(9))}).at,at(9));
 assert.equal(plainText('a\n\nb'),'a b');
 // The same item from the same source has the same id; from another source, another one.
 assert.equal(makeItem({ref:'msg-1',what:'Other words.'},{source:SCHOOL}).id,item.id);
 assert.notEqual(makeItem({ref:'msg-1',what:'Other words.'},{source:{...SCHOOL,id:'other'}}).id,item.id);
 assert.equal(makeItem({what:'A.',link:'https://school.invalid/x'},{source:SCHOOL}).id,makeItem({what:'B.',link:'https://school.invalid/x'},{source:SCHOOL}).id,'without its own id, its link names it');
});

test('25 items in a day keep the 20 newest and count 5 left out',t=>{
 const {root}=workspace(t);
 const items=Array.from({length:25},(_,n)=>({ref:'n'+n,at:at(n),what:'Fictional item '+n+'.'}));
 const stored=addItems(root,{source:SCHOOL,day:'2026-12-10',items});
 assert.equal(stored.count,MAX_ITEMS_PER_DAY);assert.equal(stored.left_out,5);
 const kept=readItems(root,{day:'2026-12-10'});
 assert.equal(kept.length,20);
 assert.deepEqual(kept.map(i=>i.what).sort(),Array.from({length:20},(_,n)=>'Fictional item '+(n+5)+'.').sort(),'the 20 newest');
 assert.equal(kept[0].what,'Fictional item 24.','newest first');
 const file=path.join(itemsFolder(root),'school-portal','2026-12-10.jsonl');
 assert.equal(fs.readFileSync(file,'utf8').trim().split('\n').length,20,'one line per item');
});

test('the same item collected twice is kept once',t=>{
 const {root}=workspace(t);
 const one={ref:'msg-7',at:at(1),what:'A fictional exam moved to Friday.',link:'https://school.invalid/7'};
 assert.equal(addItems(root,{source:SCHOOL,day:'2026-12-10',items:[one,one]}).count,1,'twice in one collection');
 const again=addItems(root,{source:SCHOOL,day:'2026-12-10',items:[one,{ref:'msg-8',at:at(2),what:'A fictional trip is planned.'}]});
 assert.equal(again.count,2);assert.equal(again.added,1,'only the new one is added');
 assert.deepEqual(readItems(root,{day:'2026-12-10'}).map(i=>i.what),['A fictional trip is planned.','A fictional exam moved to Friday.']);
 // Another source's item is its own.
 addItems(root,{source:{id:'watch',kind:'watch'},day:'2026-12-10',items:[one]});
 assert.equal(readItems(root,{day:'2026-12-10'}).length,3);
 assert.equal(readItems(root,{day:'2026-12-10',sources:['watch']}).length,1);
});

test('day files older than seven days are deleted',t=>{
 const {root}=workspace(t);
 for(const day of ['2026-12-01','2026-12-02','2026-12-03','2026-12-09','2026-12-10'])addItems(root,{source:SCHOOL,day,items:[{what:'Fictional item of '+day+'.'}]});
 addItems(root,{source:{id:'gone',kind:'feed'},day:'2026-11-20',items:[{what:'A fictional old item.'}]});
 const removed=pruneItems(root,{today:'2026-12-10',defined:['watch','school-portal']});
 assert.deepEqual(removed.sort(),['gone/2026-11-20.jsonl','school-portal/2026-12-01.jsonl','school-portal/2026-12-02.jsonl']);
 assert.deepEqual(fs.readdirSync(path.join(itemsFolder(root),'school-portal')).sort(),['2026-12-03.jsonl','2026-12-09.jsonl','2026-12-10.jsonl'],'seven days back and today stay');
 assert.ok(!fs.existsSync(path.join(itemsFolder(root),'gone')),'the emptied folder of a source no longer defined goes');
});

test('forgetSource deletes a source\'s items and status at once, and disconnecting a source calls it',t=>{
 const {root,store}=workspace(t);
 saveBriefSource(store,SCHOOL);
 addItems(root,{source:SCHOOL,day:'2026-12-10',items:[{what:'A fictional exam.'}]});
 addItems(root,{source:{id:'watch',kind:'watch'},day:'2026-12-10',items:[{what:'A fictional page.'}]});
 writeStatus(root,{'school-portal':{source:'school-portal',ok:true,count:1},watch:{source:'watch',ok:true,count:1}});
 forgetSource(root,'watch');
 assert.ok(!fs.existsSync(path.join(itemsFolder(root),'watch')));assert.deepEqual(Object.keys(readStatus(root)),['school-portal']);
 removeBriefSource(store,'school-portal');
 assert.ok(!fs.existsSync(path.join(itemsFolder(root),'school-portal')),'its items are gone');
 assert.deepEqual(readStatus(root),{},'its status is gone');
 assert.deepEqual(briefSources(store).map(s=>s.id),['watch'],'and its definition');
 assert.throws(()=>forgetSource(root,'../notebook'),/by its id/);
});

test('the source definitions are one synced settings record, never with a secret, and the watch topics are always a source',t=>{
 const {store}=workspace(t);
 assert.deepEqual(briefSources(store),[{...WATCH_SOURCE}],'no sources defined: the watch topics, as before');
 saveBriefSource(store,{...SCHOOL,feed_url:'https://school.invalid/feed'});
 assert.deepEqual(briefSources(store).map(s=>[s.id,s.kind,s.note,s.enabled]),[['watch','watch',null,true],['school-portal','feed',SCHOOL.note,true]]);
 assert.equal(briefSources(store)[1].feed_url,'https://school.invalid/feed','a kind\'s own fields are kept');
 assert.equal(store.get('settings','brief').sources.length,1,'kept in the settings record brief');
 assert.throws(()=>saveBriefSource(store,{...SCHOOL,app_password:'fictional'}),/never holds a secret/);
 assert.throws(()=>saveBriefSource(store,{...SCHOOL,api_key:'fictional'}),/never holds a secret/);
 assert.throws(()=>saveBriefSource(store,{...SCHOOL,id:'School Portal'}),/small letters/);
 assert.throws(()=>saveBriefSource(store,{...SCHOOL,kind:'telepathy'}),/cannot read a source of the kind/);
 assert.throws(()=>saveBriefSource(store,{id:'more-watches',kind:'watch'}),/one source, with the id "watch"/);
 // The watch topics take a note, or are switched off, under their own id.
 saveBriefSource(store,{id:'watch',kind:'watch',note:'Fictional: only releases matter.',enabled:false});
 assert.deepEqual(briefSources(store).map(s=>[s.id,s.enabled,s.note]),[['school-portal',true,SCHOOL.note],['watch',false,'Fictional: only releases matter.']]);
 // A definition that cannot be read is skipped, never the brief.
 store.save('settings',{id:'brief',sources:[{id:'Broken!'},SCHOOL]});
 assert.deepEqual(briefSources(store).map(s=>s.id),['watch','school-portal']);
});

test('nothing collected is in a synced path, and its folder and files are this account\'s only',{skip:process.platform==='win32'&&'Windows has no such modes'},t=>{
 const {root}=workspace(t);
 const old=process.umask(0o022);t.after(()=>process.umask(old));
 addItems(root,{source:SCHOOL,day:'2026-12-10',items:[{what:'A fictional exam.'}]});
 writeStatus(root,{'school-portal':{source:'school-portal',ok:true}});
 const mode=file=>fs.statSync(file).mode&0o777;
 assert.equal(mode(itemsFolder(root)),0o700);
 assert.equal(mode(path.join(itemsFolder(root),'school-portal')),0o700);
 assert.equal(mode(path.join(itemsFolder(root),'school-portal','2026-12-10.jsonl')),0o600);
 assert.equal(mode(path.join(itemsFolder(root),'status.json')),0o600);
});

test('the item store is never synced, backed up or read into the AI\'s context',t=>{
 const {root}=workspace(t);
 addItems(root,{source:SCHOOL,day:'2026-12-10',items:[{what:'A fictional exam.'}]});
 const relative=path.relative(root,path.join(itemsFolder(root),'school-portal','2026-12-10.jsonl')).split(path.sep).join('/');
 assert.equal(relative,'.godspeed/brief-items/school-portal/2026-12-10.jsonl');
 assert.equal(durable(relative),false);assert.equal(shared(relative),false);
});
