import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {Scheduler} from '../core/jobs/scheduler.mjs';
import {FileSync} from '../core/sync/git.mjs';
import {activityRows} from '../core/activity.mjs';
import {previousProcessedText} from '../core/suggestion-filter.mjs';

const DAY=86400000,NOW=Date.parse('2026-12-28T12:00:00Z');
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const iso=t=>new Date(t).toISOString();
const temp=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-retention-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};

// Earlier versions of one record, written the way commit() writes them: `count` versions, the version
// k saved `age(k)` before NOW. Returns the history records.
function versions(store,{type,source,count,age,change=(k)=>({title:'Title '+k})}){
  const records=[];
  for(let k=1;k<=count;k++){
    const at=iso(NOW-age(k)),snapshot={format:1,type,id:source.id,uid:source.uid,device:'x',revision:k,created_at:at,updated_at:at,...change(k)};
    records.push(store.prepare('record_history',{id:source.uid+'-'+k+'-'+String(k).padStart(12,'0'),uid:undefined,created_at:at,updated_at:at,recorded_at:at,source_uid:source.uid,source_type:type,source_id:source.id,snapshot}));
  }
  store.commit(records);return records;
}
// A record as it is after 30 earlier saves, without those saves' own history files.
const saveAt=(store,revision,value)=>{const record={...store.prepare('notes',value),revision};store.commit([record]);return store.get('notes',record.id);};
const left=(store,source)=>store.list('record_history').filter(h=>h.source_uid===source.uid).map(h=>h.snapshot.revision).sort((a,b)=>a-b);
async function clearAll(store,now=NOW){const scheduler=new Scheduler(store);let total=0,rounds=0;for(;;){const n=await scheduler.prune(now);total+=n;rounds++;if(!scheduler.pruneAgain)break;}return {total,rounds};}

test('a record with 200 old versions over 200 days keeps the last 90 days, over the rounds it needs',async t=>{
  const store=new Store(temp(t)),notes=Array.from({length:6},(_,i)=>store.save('notes',{title:'Note '+i,content:'x'}));
  // Version k was current from day k to day k+1 before today; day 200 is the oldest.
  for(const note of notes)versions(store,{type:'notes',source:note,count:200,age:k=>(201-k)*DAY});
  const {total,rounds}=await clearAll(store);
  assert.ok(rounds>=2,'more than one batch of 500 was needed: '+rounds);
  for(const note of notes){
    const kept=left(store,note);
    // Version k was replaced at day k+1; the replacement of version 110 is exactly 90 days before today.
    assert.equal(kept[0],110,'the first kept version');assert.equal(kept.at(-1),200);assert.equal(kept.length,91,'no gap');
  }
  assert.equal(total,6*109);
});

test('a type nobody thought of gets the careful rule: old versions stay, the newest 20 always',async t=>{
  const store=new Store(temp(t)),thing=store.save('widgets',{title:'A thing'});
  versions(store,{type:'widgets',source:thing,count:25,age:k=>(400-k)*DAY});
  await clearAll(store);
  assert.deepEqual(left(store,thing),Array.from({length:20},(_,i)=>i+6),'the 20 newest stay however old');
  const few=store.save('widgets',{title:'Few versions'});
  versions(store,{type:'widgets',source:few,count:5,age:k=>(400-k)*DAY});
  await clearAll(store);
  assert.equal(left(store,few).length,5,'a record with few versions loses none');
});

test('the short rule: two days for the machine\'s own bookkeeping, the newest 3 of a setting',async t=>{
  const store=new Store(temp(t)),note=store.save('notifications',{title:'N'}),prefs=store.save('settings',{id:'ui-preferences',preferences:{}}),job=store.save('jobs',{id:'a-job',kind:'x'});
  const age=k=>k<=5?(5-k)*3600000*60+3*DAY:(10-k)*3600000;
  for(const [type,source] of [['notifications',note],['settings',prefs],['jobs',job]])versions(store,{type,source,count:10,age});
  // Versions 1 to 5 were written 3 days ago and more, 6 to 10 in the last 4 hours. Version 5 was the current
  // one until 4 hours ago, so a save that started from it still finds it.
  await clearAll(store);
  assert.deepEqual(left(store,note),[5,6,7,8,9,10]);
  assert.deepEqual(left(store,job),[5,6,7,8,9,10]);
  assert.deepEqual(left(store,prefs),[5,6,7,8,9,10],'a setting keeps its recent versions too');
  const old=store.save('settings',{id:'old-setting',x:1});
  versions(store,{type:'settings',source:old,count:6,age:k=>(30-k)*DAY});
  await clearAll(store);
  assert.deepEqual(left(store,old),[4,5,6],'only the newest 3 of a setting stay once all are old');
});

test('a version something still points at is never cleared',async t=>{
  const store=new Store(temp(t)),item=store.save('collection_items',{title:'Row',data:{}}),note=saveAt(store,31,{title:'Read',content:'x',processed_at:'2026-12-01T00:00:00.000Z'}),plain=store.save('notes',{title:'Plain',content:'y'});
  const rows=versions(store,{type:'collection_items',source:item,count:30,age:k=>(400-k)*DAY});
  // Version 3 of the note is the first one that carries its newest processed_at: previousProcessedText reads that one.
  const read=versions(store,{type:'notes',source:note,count:30,age:k=>(400-k)*DAY,change:k=>({title:'T'+k,content:'text '+k,...(k>=3?{processed_at:'2026-12-01T00:00:00.000Z'}:{})})});
  versions(store,{type:'notes',source:plain,count:30,age:k=>(400-k)*DAY});
  const pointed=rows[1];
  store.save('lead_comparisons',{id:'cmp',outputs:[{side:'a',source_id:item.id,history_id:pointed.id,source_hash:'f'.repeat(64)}]});
  await clearAll(store);
  assert.ok(store.get('record_history',pointed.id),'the version a lead comparison names stays');
  assert.ok(!store.get('record_history',rows[2].id),'its neighbour is cleared');
  assert.ok(store.get('record_history',read[2].id),'the version the last processing read stays');
  assert.ok(!store.get('record_history',read[3].id));
  assert.ok(String(previousProcessedText(new QueryService(store),store.get('notes',note.id))).includes('text 3'));
  assert.equal(left(store,plain).length,20,'a note nothing points at keeps the newest 20');
});

test('the Activity Log stays true after versions are cleared',()=>{
  // Version r was saved (140-r) days ago: 40 and all before it are older than the 90 days everything is kept.
  const note=(revision,extra={})=>({type:'notes',id:'n',uid:'u',revision,title:'Title '+revision,content:'c'+revision,created_at:'2026-01-01T00:00:00.000Z',updated_at:iso(NOW-(140-revision)*DAY),...extra});
  const history=revisions=>revisions.map(r=>({source_type:'notes',snapshot:note(r)}));
  const log=(record,revisions=[])=>activityRows({records:[record],history:history(revisions),corrections:[],find:()=>null,now:NOW});
  // Revisions 1 to 14 were cleared: 15 to 39 remain beside the current 40.
  const rows=log(note(40),Array.from({length:25},(_,i)=>i+15));
  assert.equal(rows.filter(r=>r.action==='create').length,0,'the oldest version left is a starting point, never "created"');
  assert.equal(rows.length,25,'one update for every version after the starting point');
  // A gap in the middle (a pinned version left behind): the version after the gap says nothing about a change.
  const gap=log(note(40),[30,31,32,36,37,38,39]);
  assert.equal(gap.filter(r=>r.action==='create').length,0);
  assert.equal(gap.length,2+3+1,'31,32 | 37,38,39 | 40: the changes between the versions that follow each other');
  // A record that was never cleared still starts with its creation.
  assert.deepEqual(log(note(3),[1,2]).map(r=>r.action),['create','update','update']);
});

test('the Activity Log leaves out only what can have been cleared',()=>{
  const day=n=>iso(NOW-n*DAY),log=(record,versions=[])=>activityRows({records:[record],history:versions.map(snapshot=>({source_type:record.type,snapshot})),corrections:[],find:()=>null,now:NOW}).map(r=>r.action);
  const person=(revision,updated_at,extra={})=>({type:'contacts',id:'p',uid:'p',revision,name:'Name '+revision,created_at:'2025-05-01T00:00:00.000Z',updated_at,...extra});
  assert.deepEqual(log(person(7,day(10))),['create'],'an imported record may begin above revision 1; nothing of the last 90 days is ever cleared');
  assert.deepEqual(log(person(7,day(10)),[person(3,day(20)),person(4,day(15))]),['create','update','update'],'nor is a gap in the last 90 days a cleared one');
  assert.deepEqual(log(person(7,day(200),{created_at:day(200)})),['create'],'created and saved in the same moment is the creation, however old');
  const purged={type:'collections',id:'c',uid:'c',revision:31,created_at:day(400),updated_at:day(200),removed_at:day(200),purged:true};
  assert.deepEqual(log(purged),['delete'],'a purge keeps no earlier version and is still told');
});

test('a save that began from an earlier version, still inside the window, is merged field by field',async t=>{
  const store=new Store(temp(t)),query=new QueryService(store),first=store.save('notes',{title:'One',content:'text'}),started=store.get('notes',first.id);
  store.save('notes',{id:first.id,title:'Changed elsewhere'});
  await clearAll(store,Date.now());
  assert.ok(store.versionOf(store.get('notes',first.id),started._hash),'the version the save began from is still there');
  const saved=query.execute({table:'notes',operation:'update',filters:[['eq','id',first.id]],values:{content:'typed here'},expected:{[first.id]:started._hash}});
  const now=store.get('notes',first.id);
  assert.equal(now.title,'Changed elsewhere');assert.equal(now.content,'typed here');assert.ok(saved.data);
});

// Two notebooks that both clear the same earlier versions in the same round, then sync.
function machines(t){
  const root=temp(t),remote=path.join(root,'remote.git');fs.mkdirSync(remote);git(remote,'init','--bare','--initial-branch=main');
  return name=>{const dir=path.join(root,name);git(root,'clone','-q','-c','core.autocrlf=false',remote,dir);git(dir,'config','user.name',name);git(dir,'config','user.email',name+'@localhost');
    const store=new Store(dir,{device:name}),sync=new FileSync(store);sync.initialize('https://github.com/synthetic/private.git');git(dir,'remote','set-url','origin',remote);return {dir,store,sync};};
}
test('clearing by the careful rule on two notebooks at once syncs without a question or a conflict',async t=>{
  const machine=machines(t),desktop=machine('desktop'),note=desktop.store.save('notes',{title:'A note',content:'kept\n'}),thing=desktop.store.save('widgets',{title:'Thing'});
  versions(desktop.store,{type:'notes',source:note,count:60,age:k=>(300-k)*DAY});versions(desktop.store,{type:'widgets',source:thing,count:40,age:k=>(300-k)*DAY});
  assert.equal(desktop.sync.reconcile().state,'synced');
  const laptop=machine('laptop');assert.equal(laptop.sync.reconcile().state,'synced');
  assert.equal(laptop.store.list('record_history').length,100);
  // Both clear the same files before either has synced.
  const [a,b]=await Promise.all([clearAll(desktop.store),clearAll(laptop.store)]);
  assert.equal(a.total,40+20);assert.equal(b.total,60);
  for(const m of [desktop,laptop,desktop,laptop]){const result=m.sync.reconcile();assert.equal(result.state,'synced',JSON.stringify(result));}
  for(const m of [desktop,laptop]){
    assert.equal(m.store.list('record_history').length,40,'the newest 20 of each record stay on both');
    assert.equal(m.store.list('record_history',{removed:true}).filter(h=>h.removed_at).length,0,'no tombstone');
    assert.deepEqual(fs.existsSync(path.join(m.dir,'conflicts'))?fs.readdirSync(path.join(m.dir,'conflicts')):[],[],'no conflict, no question');
  }
  // What the guide says: a cleared version is gone from the notebook, but a notebook connected to GitHub still has it in Git's history.
  const cleared=path.join('notebook','_system','record_history',note.uid+'-1-000000000001.json').split(path.sep).join('/');
  const history=git(path.join(desktop.dir,'..','remote.git'),'log','--all','--format=%H','--',cleared).split('\n').filter(Boolean);
  assert.equal(history.length,2,'one commit added the file, a later one removed it');
});
