// ONE BROKEN REMINDER PAGE NO LONGER STOPS THE OTHERS OR THE BRIEF, AND A SNOOZE LASTS UNTIL THE DAY
// YOU SAID (9 December 2026, #1434). A review found that one page the check cannot read (the owner
// sets `repeats: daily` by hand) made `mc-due check` exit 1, which remind() threw, so the 08:00
// reminders and the morning brief failed every day; and that a snooze from the notebook ran
// `mc-due target` with the UTC day, so "until 19 December" from Berlin was a target on the 18th, a
// deadline was said through it, and a repeating one got that target in every later window.
// Everything in here is made up.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';
import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {Domains} from '../core/domains.mjs';
import {personalOperation} from '../core/personal-operations.mjs';import {dueCommand,dueRows,localDay} from '../core/native-due.mjs';
import {remind,deadlineLive} from '../core/deadline-reminders.mjs';import {readNotices} from '../core/notices.mjs';import {briefing,SOURCES_CHANGED} from '../core/briefing.mjs';
import {useMailApi} from '../core/brief-mail.mjs';
import {addItems,saveBriefSource,writeStatus} from '../core/brief-items.mjs';
import {words} from '../core/brief-words.mjs';
import {asDraft} from './brief-draft.mjs';
import {sentNote,sentNotes} from './sent-brief.mjs';
const {createDueCommands}=createRequire(import.meta.url)('../../tools/due.js');

const ZONE='Europe/Berlin';
function berlin(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-reminders-survive-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root,{device:'pc'});store.save('settings',{id:'installation',owner:'pc',timezone:ZONE,delivery:'notebook'});
 const query=new QueryService(store),domains=new Domains(query);domains.nativeScheduler={control:async()=>null};
 return {root,store,query,domains};
}
// The reminders go by the person's day, on the installation's clock, so these do too.
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:ZONE}).format(new Date());
const plus=(day,n)=>new Date(Date.parse(day+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
const page=(store,slug)=>store.list('deadlines').find(r=>r.native_slug===slug);
// The owner opens a reminder's page in their editor and writes a repeat the check cannot read.
function breakRepeats(store,slug){const file=store.file(page(store,slug));fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace(/^repeats: .*$/m,'repeats: daily'));store.scan(true);}
function twoReminders(domains,day){
 personalOperation(domains,{type:'obligation-add',title:'Renew the fictional passport',done_when:'Renewed.',due_at:plus(day,2)+'T12:00:00+01:00',cost:'No fictional trip.'});
 personalOperation(domains,{type:'obligation-add',title:'Water the fictional plants',done_when:'Watered.',target_at:day+'T12:00:00+01:00'});
}
const provider=async input=>input.kind==='brief-verification'?{passed:true,reason:'Fictional sources checked.'}:asDraft('One fictional step is ready for you today.\n\nNext: walk 20 minutes after lunch.');
const checkNotices=store=>readNotices(store).filter(n=>n.id.startsWith('due-check-'));

test('a check that exits 1 still gives the other reminders, and one notice that names the page',t=>{
 const {store,query,domains}=berlin(t),day=today();twoReminders(domains,day);breakRepeats(store,'water-the-fictional-plants');
 assert.throws(()=>dueCommand(store,['check']),error=>error.status===1&&/says it repeats "daily"/.test(error.stdout),'the check itself still says something is wrong');
 const notices=[],result=remind({},{store,query,notices});
 assert.equal(result.silent,false);assert.equal(result.checkFailure,undefined);assert.ok(result.lines.some(line=>/^Renew the fictional passport: /.test(line)),'the other reminder is said: '+result.lines);
 const [notice,...more]=checkNotices(store);
 assert.equal(more.length,0);assert.match(notice.text,/Deadlines\/Water the fictional plants\.md says it repeats "daily"/,'it names the page the owner opens');
 assert.deepEqual(notices,[notice.text],'the caller hears it too');
 // Said once: the next run neither throws nor says it again.
 const again=[];remind({},{store,query,notices:again});
 assert.deepEqual(again,[]);assert.equal(checkNotices(store).length,1);
});

test('the morning brief is written when the check exits 1, and when the dates cannot be checked at all it says so in one line',async t=>{
 {
  const {store,query,domains}=berlin(t),day=today();twoReminders(domains,day);breakRepeats(store,'water-the-fictional-plants');
  const notices=[],result=await briefing({id:'brief-check-exits-1'},{store,query,provider,now:new Date(),notices});
  const content=sentNote(store,result).content;
  assert.match(content,/^Renew the fictional passport: /m,'the other date is in the brief: '+content);
  assert.doesNotMatch(content,/Your dates could not be checked today/);
  assert.ok(notices.some(line=>/Water the fictional plants\.md/.test(line)),'and the page is named once');
 }
 {
  // Whatever else goes wrong in the reminders: the brief goes on, and says so first.
  const {store,query}=berlin(t);let first=true;
  const failing=Object.create(query);failing.rows=function(table,...rest){if(table==='deadlines'&&first){first=false;throw Error('Fictional failure');}return query.rows(table,...rest);};
  const notices=[],result=await briefing({id:'brief-dates-unchecked'},{store,query:failing,provider,now:new Date(),notices});
  const content=sentNote(store,result).content;
  assert.equal(content.split('\n')[0],'Your dates could not be checked today.');assert.match(content,/Next: walk 20 minutes after lunch\./);
  assert.equal(content.split('\n').filter(line=>line==='Your dates could not be checked today.').length,1);
  assert.doesNotMatch(content,/Fictional failure/);
  assert.deepEqual(notices,['Your dates could not be checked today: Fictional failure'],'and the cause is kept');
  const repair=store.list('work_items').find(item=>item.id.startsWith('repair-brief-unread-'));
  assert.equal(repair?.state,'needs_review');assert.match(repair.error,/dates: .*Fictional failure/);
 }
 {
  // A reminder paused until a later day is not handed to the writer either, so its sentence stays out.
  const {store,query,domains}=berlin(t),day=today();
  personalOperation(domains,{type:'obligation-add',title:'Pay the fictional rent',done_when:'Paid.',due_at:plus(day,4)+'T12:00:00+01:00',cost:'A fictional late fee.'});
  personalOperation(domains,{type:'obligation-add',title:'Renew the fictional passport',done_when:'Renewed.',due_at:plus(day,9)+'T12:00:00+01:00',cost:'No fictional trip.'});
  const row=dueRows(store).find(r=>r.native_slug==='pay-the-fictional-rent');personalOperation(domains,{type:'obligation-snooze',id:row.id,until:plus(day,3)+'T00:00+01:00',expected:row._hash});
  let seen=null;const capture=async input=>{if(input.kind!=='brief-verification')seen=input.context;return provider(input);};
  const result=await briefing({id:'brief-paused'},{store,query,provider:capture,now:new Date()});
  assert.deepEqual(seen.deadlines.map(d=>d.native_slug),['renew-the-fictional-passport'],'the one not paused is there');
  assert.doesNotMatch(sentNote(store,result).content,/fictional rent/i);
 }
});

test('a check that fails without naming a page says the reminders could not be checked, once that day',async t=>{
 const {store,query,domains}=berlin(t),day=today();twoReminders(domains,day);
 // A self check pointed outside the workspace stops the check before it starts: no page line comes back.
 const file=store.file(page(store,'renew-the-fictional-passport'));
 fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace(/^self_check: .*$/m,'self_check: file-newer').replace(/^self_check_arg: .*$/m,'self_check_arg: ../outside.txt'));store.scan(true);
 const notices=[],result=remind({},{store,query,notices});
 assert.equal(result.silent,false,'the reminders still go out');
 assert.equal(result.checkFailure,'File must stay inside the isolated workspace');
 const [notice,...more]=checkNotices(store);
 assert.equal(more.length,0);assert.equal(notice.text,'Your reminders could not be checked today: File must stay inside the isolated workspace.');
 assert.match(notice.id,new RegExp('^due-check-'+day+'-'),'once that day');assert.deepEqual(notices,[notice.text]);
 const resultBrief=await briefing({id:'brief-native-preflight'},{store,query,provider,notices});
 assert.equal(notices.length,1);
 const content=sentNote(store,resultBrief).content;
 assert.equal(content.split('\n').filter(line=>line==='Your dates could not be checked today.').length,1);
 assert.match(content,/^Next: walk/m);
 assert.doesNotMatch(content,/File must stay inside/);
 const repair=store.list('work_items').find(item=>item.id.startsWith('repair-brief-unread-'));
 assert.match(repair.error,/File must stay inside/);
});

test('a snooze until midnight in Berlin pauses until that day there, not the UTC day before, and writes no target',t=>{
 const {store,domains}=berlin(t);
 assert.equal(localDay(store,'2026-12-19T00:00+01:00','Pause until'),'2026-12-19');
 // With no zone set, UTC, the clock the reminders count today by (never this computer's own).
 const bare=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-reminders-survive-bare-')),{device:'pc'});t.after(()=>fs.rmSync(bare.root,{recursive:true,force:true,maxRetries:5}));
 assert.equal(localDay(bare,'2026-12-19T00:30+01:00','Pause until'),'2026-12-18');
 const day=today(),until=plus(day,10);
 personalOperation(domains,{type:'obligation-add',title:'Submit the fictional timesheet',done_when:'Submitted.',due_at:plus(day,20)+'T12:00:00+01:00',cost:'No fictional pay.',recurrence:{days:30}});
 const row=dueRows(store).find(r=>r.native_slug==='submit-the-fictional-timesheet');
 const {result}=personalOperation(domains,{type:'obligation-snooze',id:row.id,until:until+'T00:00+01:00',expected:row._hash});
 assert.match(result,new RegExp('^Paused submit-the-fictional-timesheet until '+until));
 assert.deepEqual(page(store,'submit-the-fictional-timesheet').windows,[{start:day,deadline:plus(day,20),target:'',moved:'',extra:['snoozed',until]}]);
 const paused=dueRows(store).find(r=>r.native_slug==='submit-the-fictional-timesheet');
 const localOf=at=>new Intl.DateTimeFormat('en-CA',{timeZone:ZONE}).format(new Date(at));
 assert.equal(localOf(Date.parse(paused.snoozed_until)),until);assert.equal(localOf(Date.parse(paused.snoozed_until)-1),plus(until,-1),'it ends at midnight in Berlin');
 assert.equal(paused.target_at,null);
});

test('a snooze on a weekly reminder pauses this window only: nothing says it until its day, and no later window changes',t=>{
 const {root,store,domains}=berlin(t),day=today(),at=n=>new Date(plus(day,n)+'T10:00:00Z');
 personalOperation(domains,{type:'obligation-add',title:'Pay the fictional rent',done_when:'Paid.',due_at:plus(day,4)+'T12:00:00+01:00',cost:'A fictional late fee.',recurrence:{days:7}});
 const row=dueRows(store)[0];
 // A day past this window's last day is refused in mc-due's own words, naming when the next one opens.
 assert.throws(()=>personalOperation(domains,{type:'obligation-snooze',id:row.id,until:plus(day,8)+'T00:00+01:00',expected:row._hash}),
  error=>error.refused===true&&error.message.includes('its next window opens on '+plus(day,7)+', so pause it until '+plus(day,4)+' at most.'));
 assert.deepEqual(page(store,'pay-the-fictional-rent').windows[0].extra,[],'nothing was written');
 personalOperation(domains,{type:'obligation-snooze',id:row.id,until:plus(day,3)+'T00:00+01:00',expected:row._hash});
 // During the pause: not in the 08:00 reminders, the full list or the check, and not live for the brief.
 for(const command of ['today','list','check'])assert.doesNotMatch(dueCommand(store,[command]).result,/fictional rent/i,command);
 for(const n of [0,1,2]){const r=dueRows(store,at(n))[0];assert.equal(r.attention,false,'day '+n);assert.equal(deadlineLive(r,at(n).getTime()),false,'day '+n);}
 // On its day it is said as before.
 const on=dueRows(store,at(3))[0];
 assert.equal(on.attention,true);assert.equal(on.snoozed_until,undefined);assert.ok(deadlineLive(on,at(3).getTime()));assert.match(on.sentence,/^Pay the fictional rent: 2 days left/);
 // Three weeks on, the windows that grew carry neither a target nor the pause.
 createDueCommands({root,commandArgs:[],date:plus(day,20),store,copy:false}).stateRows(plus(day,20),true);
 const windows=page(store,'pay-the-fictional-rent').windows;
 assert.equal(windows.length,4);assert.ok(windows.every(w=>!w.target&&!w.moved),JSON.stringify(windows));
 assert.deepEqual(windows.map(w=>w.extra),[['snoozed',plus(day,3)],[],[],[]]);
});

for(const readable of [0,3]){
 test('a persistent deadline read outage after '+readable+' successful reads leaves a real brief',async t=>{
  const {store,query}=berlin(t),failing=Object.create(query);
  let reads=0;
  failing.rows=function(table,...rest){
   if(table==='deadlines'&&reads++>=readable)throw Error('Fictional sustained date outage');
   return query.rows(table,...rest);
  };
  const notices=[],result=await briefing({id:'brief-persistent-date-outage'},{store,query:failing,provider,notices});
  const content=sentNote(store,result).content;
  assert.equal(content.split('\n')[0],'Your dates could not be checked today.');
  assert.match(content,/^Next: walk/m);
  assert.doesNotMatch(content,/Fictional sustained date outage/);
  assert.equal(reads,readable+1,'unavailable deadline rows are not reread');
  assert.match(notices[0],/Fictional sustained date outage/);
 });
}

for(const check of ['promises','dates']){
 test('an exact '+check+' coverage line in the draft is reused, and recovery does not repeat the brief',async t=>{
  const {store,query}=berlin(t),now=new Date(),failing=Object.create(query);
  const dir=path.join(store.root,'work','promises');
  store.save('settings',{...store.get('settings','installation'),language:'de'});
  const notice=words('de','coverage.'+check);
  failCoverage(check,{store,query:failing},t);
  const writer=async input=>input.kind==='brief-verification'?provider(input):asDraft('One fictional step is ready for you today.\n\n'+notice+'\n\nNext: walk 20 minutes after lunch.');
  const result=await briefing({id:'brief-check-outage'},{store,query:failing,provider:writer,now});
  const content=sentNote(store,result).content;
  assert.equal(content.split('\n')[0],notice);
  assert.equal(content.split('\n').filter(line=>line===notice).length,1);
  assert.match(content,/^Next: walk/m);
  if(check==='promises')fs.unlinkSync(dir);
  await assert.rejects(briefing({id:'brief-check-recovered'},{store,query,provider,now}),/same note was already saved today/);
  assert.equal(sentNote(store,result).content,content);
 });
}

for(const change of ['edit','closure','addition','read failure']){
 test('the date snapshot is revalidated at publication after a deadline '+change,async t=>{
  const {store,query}=berlin(t),now=new Date(),date={title:'Fictional date',status:'open',due_at:plus(today(),10)+'T12:00:00+01:00'};
  const original=['edit','closure'].includes(change)?store.save('deadlines',date):null;
  const current=Object.create(query);
  let changed=false;
  current.rows=function(table,...rest){
   if(table==='deadlines'&&changed&&change==='read failure')throw Error('Fictional deadline read failure after drafting');
   return query.rows(table,...rest);
  };
  const writer=async input=>{
   if(input.kind==='brief-verification'&&!changed){
    if(change==='edit')store.save('deadlines',{id:original.id,title:'Edited fictional date'});
    if(change==='closure')store.save('deadlines',{id:original.id,status:'closed'});
    if(change==='addition')store.save('deadlines',date);
    changed=true;
   }
   return provider(input);
  };
  await assert.rejects(briefing({id:'brief-date-snapshot'},{store,query:current,provider:writer,now}),
   error=>error.code===SOURCES_CHANGED&&error.changed.includes(change==='edit'?'deadlines:'+original.id:'deadlines')&&
    (change==='read failure'?error.dateReadError==='Fictional deadline read failure after drafting':error.dateReadError===undefined));
  assert.equal(sentNotes(store).length,0);
 });
}

for(const status of [1,2,null]){
 test('a native check interrupted after a page diagnostic discloses the date outage ('+(status??'signal')+')',async t=>{
  const {root,store,query,domains}=berlin(t),day=today();
  twoReminders(domains,day);breakRepeats(store,'water-the-fictional-plants');
  const hook=path.join(root,'interrupt-check.cjs');
  fs.writeFileSync(hook,`
   if(process.argv[2]==='check'){
    const {writeSync}=require('node:fs'),log=console.log;
    console.log=function(first,...rest){
     if(String(first).includes('says it repeats')){
      writeSync(1,first+'\\n');
      ${status===null?"process.kill(process.pid,'SIGTERM')":"process.exit("+status+")"};
     }else log(first,...rest);
    };
   }
  `);
  const previous=process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS=[previous,'--require='+JSON.stringify(hook)].filter(Boolean).join(' ');
  t.after(()=>{if(previous===undefined)delete process.env.NODE_OPTIONS;else process.env.NODE_OPTIONS=previous;});
  const notices=[],result=await briefing({id:'brief-interrupted-date-check'},{store,query,provider,notices});
  const content=sentNote(store,result).content;
  assert.equal(content.split('\n')[0],'Your dates could not be checked today.');
  assert.match(content,/^Next: walk/m);
  assert.doesNotMatch(content,/SIGTERM|stopped before finishing/);
  assert.match(notices[0],/could not be checked today: .*Water the fictional plants/);
  assert.doesNotMatch(notices[0],/other reminders are said as usual/);
 });
}

function failCoverage(check,{store,query},t){
 if(check==='promises'){
  const dir=path.join(store.root,'work','promises');
  fs.mkdirSync(path.dirname(dir),{recursive:true});fs.writeFileSync(dir,'a file where the folder should be');
 }else{
  const rows=query.rows;
  t.mock.method(query,'rows',function(table,...rest){
   if(table==='deadlines')throw Error('Fictional date outage');
   return rows.call(this,table,...rest);
  });
 }
}

for(const outage of [null,'promises','dates']){
 test('writer coverage lines follow the actual check outcomes with '+(outage??'neither check')+' unavailable',async t=>{
  const fixture=berlin(t),{store,query}=fixture;
  if(outage)failCoverage(outage,fixture,t);
  const now=new Date(),day=today();
  const source=saveBriefSource(store,{id:'gmail',kind:'mail',label:'Gmail'});
  t.after(useMailApi({gmailState:()=>({connected:true,kind:'gmail',address:'me@example.invalid'})}));
  const status=(source,kind)=>({source,kind,ok:true,count:1,collected_at:now.toISOString()});
  writeStatus(store.root,{gmail:status('gmail','mail'),linkedin:status('linkedin','linkedin')});
  const link='https://coverage.invalid/story';
  addItems(store.root,{source,day,now,items:[{link,what:'A fictional request.',at:now.toISOString()},{ref:'unlinked',from:'Fictional sender',what:'Another fictional request.',at:now.toISOString()}]});
  const claims=['promises','dates'].map(check=>words('en','coverage.'+check));
  const writer=async input=>{
   if(input.kind==='brief-verification')return provider(input);
   const item=input.context.items.find(item=>item.link===link);
   const unlinked=input.context.items.find(item=>item.from==='Fictional sender');
   assert.ok(item&&unlinked);
   return {main:[],world:[],triage:[item,unlinked].map(({id},index)=>({
    id,disposition:'reply',reason:'A fictional request.',reply:claims[index],
   })),day:[
    {text:'One fictional step is ready for you today.\nNext: walk 20 minutes after lunch.',cites:[]},
    ...claims.flatMap(text=>[{text,cites:[item.id]},{text,cites:[unlinked.id]}]),
   ]};
  };
  const result=await briefing({id:'brief-writer-coverage'},{store,query,provider:writer,now});
  const content=sentNote(store,result).content;
  for(const claim of claims)assert.equal(content.split(claim).length-1,claim===words('en','coverage.'+outage)?1:0);
  assert.ok(!content.includes(link));
  assert.match(content,/^Next: walk/m);
 });
}

for(const check of ['promises','dates']){
 const notice=words('en','coverage.'+check);
 const before='Fictional text prepared for your review.';
 const after=before+'\n\n'+notice+'\n\nA fictional closing sentence.';
 function ready(store,content,entry){
  const note=store.save('notes',{...(entry?{id:entry.note_id}:{}),title:'Fictional contribution',content});
  return store.save('lead_entries',{...(entry?{id:entry.id}:{}),title:note.title,content,note_id:note.id,status:'ready',delivery_day:today()});
 }
 test('a protected '+check+' coverage line supplies the disclosure in place',async t=>{
  const fixture=berlin(t),{store,query}=fixture;failCoverage(check,fixture,t);
  const entry=ready(store,after);
  const writer=async input=>input.kind==='brief-verification'?provider(input):
   asDraft('One fictional step is ready for you today.\n\n'+notice+'\n\nNext: walk 20 minutes after lunch.');
  const result=await briefing({id:'brief-coverage-contribution'},{store,query,provider:writer});
  const content=sentNote(store,result).content;
  assert.ok(content.includes(after));
  assert.equal(content.split('\n').filter(line=>line===notice).length,1);
  assert.equal(store.get('lead_entries',entry.id).status,'queued');
 });
 test('adding a '+check+' notice inside a checked contribution is a substantive revision',async t=>{
  const {store,query}=berlin(t),now=new Date();
  const tail='\n\nA fictional closing sentence.';
  const entry=ready(store,before+tail);
  const first=await briefing({id:'brief-contribution-original'},{store,query,provider,now});
  assert.ok(sentNote(store,first).content.includes(before+tail));
  ready(store,after,entry);
  const revision=await briefing({id:'brief-contribution-revised'},{store,query,provider,now});
  assert.ok(sentNote(store,revision).content.includes(after));
 });
}
