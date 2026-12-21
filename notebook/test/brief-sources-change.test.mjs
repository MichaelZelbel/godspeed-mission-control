// A SOURCE THAT CHANGES WHILE THE BRIEF IS WRITTEN (19 December 2026).
//
// On a real install the brief read a day note ("Obligations needing attention"), wrote, rewrote and
// passed every check, and at 08:33 the notebook's own analysis gave that note its tags, topics and
// summary. The brief compared every record it read by its whole hash, threw "Briefing sources changed
// during judgment" while saving, and the person got the sentence that the brief could not be written.
// Now a record counts as changed only when what the brief read of it changed, and a brief whose
// sources really changed is written once more from fresh sources before anything says it failed.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {visibleRows} from '../core/visibility.mjs';
import {briefing,briefingRead} from '../core/briefing.mjs';
import {recordFailedBrief} from '../core/brief-failure.mjs';
import {sentBrief} from '../core/brief-sent.mjs';
import {runMorningBrief} from '../scripts/morning-brief.mjs';
import {sentNotes} from './sent-brief.mjs';
import {jsonWriter} from './brief-draft.mjs';
import {assertNoErrorSentence} from './no-error-sentence.mjs';

const OK='No fresh health observations are recorded. Review the fictional list today.';
function workspace(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-sources-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'UTC'});
 fs.mkdirSync(path.join(root,'profile'),{recursive:true});
 fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\n\n```\n');
 // A note of today, as the due routine writes one during the brief's run: one of the brief's day notes.
 const note=store.save('notes',{title:'Fictional obligations needing attention',content:'Fictional: the tax return is due on Friday.'});
 return {root,store,note};
}
// Another program, as the notebook's own note analysis does: tags, metadata and a new time of change,
// the note's words untouched.
const analyse=(root,id)=>new Store(root).save('notes',{id,tags:['fictional-taxes','deadline'],metadata:{type:'task',topics:['fictional taxes'],sentiment:'neutral',summary:'A fictional tax return is due on Friday.',people:[],action_items:['File the fictional tax return']}});
const edit=(root,id,content)=>new Store(root).save('notes',{id,content});
// A stand-in AI: the checks pass, and change(attempt) runs at each writing's first check, after the brief
// chose its sources and before it saves. writes holds what each writing was given of the note.
function writer(id,change=()=>{}){
 const writes=[];let checks=0;
 const provider=jsonWriter(async input=>{
  if(input.kind==='brief-verification'){if(input.check==='source-facts'&&checks++===0)change(writes.length);return {passed:true,reason:'Fictional sources checked.'};}
  if(input.kind==='morning-brief'){checks=0;writes.push(input.context.day_notes.find(n=>n.id===id)||null);return OK;}
  return {passed:true,reason:'Fictional.'};
 });
 return {provider,writes};
}
const receipts=(root,kind)=>new Store(root).list('job_receipts').filter(r=>r.kind===kind);

test('a day note the notebook analyses while the brief is written does not cost the brief',async t=>{
 const {root,note}=workspace(t),{provider,writes}=writer(note.id,()=>analyse(root,note.id));
 const {text,existing}=await runMorningBrief({root,provider});
 assert.equal(writes.length,1,'written once: tags, metadata and a new time are not what the brief read');
 assert.equal(writes[0].content,note.content,'the note was one of the brief\'s sources');
 const tagged=new Store(root).get('notes',note.id);
 assert.deepEqual(tagged.tags,['fictional-taxes','deadline']);assert.equal(tagged.metadata.summary,'A fictional tax return is due on Friday.');
 assert.equal(existing,false);assert.match(text,/Review the fictional list today\./);
 const saved=sentNotes(new Store(root));assert.equal(saved.length,1);assert.equal(saved[0].content.trim(),text);
 assert.equal(receipts(root,'brief-sources-changed').length,0);
});

test('a source whose words change while the brief is written gets the brief written once more, from fresh sources',async t=>{
 const {root,note}=workspace(t);
 const {provider,writes}=writer(note.id,attempt=>{if(attempt===1)edit(root,note.id,'Fictional: the tax return was filed this morning.');});
 const {text,existing}=await runMorningBrief({root,provider});
 assert.equal(writes.length,2,'one more writing');
 assert.deepEqual(writes.map(w=>w.content),[note.content,'Fictional: the tax return was filed this morning.'],'the second writing read the note as it is now');
 assert.equal(existing,false);assert.match(text,/Review the fictional list today\./);
 const saved=sentNotes(new Store(root));assert.equal(saved.length,1,'saved once');assert.equal(saved[0].content.trim(),text);
 assert.equal(new Store(root).list('notifications').filter(n=>n.brief_day).length,1,'one notification for the day');
 const [dropped,...more]=receipts(root,'brief-sources-changed');
 assert.equal(more.length,0);assert.ok(dropped.changed.includes('notes:'+note.id),'the receipt names what changed: '+JSON.stringify(dropped.changed));
 assert.equal(sentBrief(root,saved[0].brief_day).failed,undefined);
});

// A source that changed during both writings: the brief is built from the records, never a sentence that it
// could not be written (20 December 2026), and the AI is not asked a third time.
test('a source that changes during both writings still ends in a brief built from the records',async t=>{
 const {root,note}=workspace(t);
 const {provider,writes}=writer(note.id,attempt=>edit(root,note.id,'Fictional change number '+attempt+'.'));
 const outcome=await runMorningBrief({root,provider,pauseMs:0});
 assert.equal(writes.length,2,'written twice, never a third time');
 assert.equal(receipts(root,'brief-sources-changed').length,2);
 assert.equal(outcome.result.fallback,true);assert.equal(outcome.result.without_ai,'failed');
 assert.match(outcome.text,/^Next: /m);assertNoErrorSentence(outcome.text);
 assert.equal(receipts(root,'brief-without-ai').length,1);
 const sent=sentBrief(root,outcome.result.brief_day);
 assert.equal(sent.failed,undefined);assert.equal(sent.text,outcome.text);
 // What the routine's script does when even that brief cannot be built (scripts/morning-brief.mjs).
 const store=new Store(root),failed=recordFailedBrief({store,error:Object.assign(Error('sources changed'),{code:'sources-changed'})});
 assert.equal(failed.kept,true,'the brief of the day stays the one that went out');
});

test('what the brief read of a note is its words and what it is, of a watch topic what decides its news',t=>{
 const {root,store,note}=workspace(t);
 const query=new QueryService(store),read=id=>visibleRows(query,'notes').find(n=>n.id===id);
 const before=read(note.id);analyse(root,note.id);store.scan(true);const after=read(note.id);
 assert.notEqual(after._hash,before._hash);assert.notEqual(after.updated_at,before.updated_at);
 assert.deepEqual(briefingRead('notes',after),briefingRead('notes',before),'tags, metadata and the time of change are not read');
 edit(root,note.id,'Fictional: changed words.');store.scan(true);
 assert.notDeepEqual(briefingRead('notes',read(note.id)),briefingRead('notes',before),'the words are read');
 const topic=store.save('watch_topics',{title:'Fictional topic',urls:['https://fictional.invalid/'],paused:false,include_in_brief:true});
 const ran=store.save('watch_topics',{id:topic.id,last_run_at:new Date().toISOString(),next_run_at:new Date(Date.now()+86400000).toISOString(),blind_runs:1});
 assert.deepEqual(briefingRead('watch_topics',ran),briefingRead('watch_topics',topic),'when a topic last ran is not read');
 assert.notDeepEqual(briefingRead('watch_topics',store.save('watch_topics',{id:topic.id,paused:true})),briefingRead('watch_topics',topic));
 const goal=store.save('goals',{title:'Fictional goal',status:'adopted'}),resaved=store.save('goals',{id:goal.id,status:'adopted'});
 assert.deepEqual(briefingRead('goals',resaved),briefingRead('goals',goal),'a save that changes nothing the brief reads');
 assert.notDeepEqual(briefingRead('goals',store.save('goals',{id:goal.id,tags:['fictional']})),briefingRead('goals',goal),'a goal reaches the writer whole, its tags too');
});

for(const fault of ['recovers','stays unreadable','fails both publication reads']){
 test('the routine reacquires a dropped deadline snapshot when access '+fault,async t=>{
  const {root,store}=workspace(t),date=store.save('deadlines',{title:'Fictional date',status:'open',due_at:'2099-01-01T12:00:00Z'});
  const cause='Fictional date read failed at publication',writes=[];
  let failedReads=0,beganWriting=false;
  const rows=QueryService.prototype.rows,save=Store.prototype.saveAsync;
  t.mock.method(QueryService.prototype,'rows',function(table,...rest){
   if(table==='deadlines'&&this.store.root===root&&beganWriting&&(
    (!failedReads&&this.snapshotDepth)||(failedReads&&fault==='stays unreadable')||
    (fault==='fails both publication reads'&&failedReads===1&&writes.length===2&&this.snapshotDepth)
   )){
    failedReads++;
    throw Error(cause);
   }
   return rows.call(this,table,...rest);
  });
  const errors=t.mock.method(console,'error',()=>{});
  if(fault==='stays unreadable')t.mock.method(Store.prototype,'saveAsync',function(table,record,...rest){
   if(this.root===root&&table==='work_items'&&record.id?.startsWith('repair-brief-unread-'))throw Error('Fictional outage repair write failed');
   return save.call(this,table,record,...rest);
  });
  const provider=jsonWriter(async input=>{
   if(input.kind==='brief-verification')return {passed:true};
   if(input.kind==='morning-brief'){
    beganWriting=true;
    writes.push(input.context.deadlines.map(row=>row.id));
    return writes.length===1?'Review the fictional date today.':OK;
   }
   return {passed:true};
  });
  const outcome=await runMorningBrief({root,provider,pauseMs:0});
  assert.deepEqual(writes,[[date.id],fault==='stays unreadable'?[]:[date.id]]);
  assert.equal(failedReads,fault==='recovers'?1:2);
  assert.equal(outcome.text.includes('Your dates could not be checked today.'),fault==='stays unreadable');
  assert.doesNotMatch(outcome.text,/Review the fictional date today|Fictional date read failed/);
  assert.equal(sentNotes(store).length,1);
  const dropped=receipts(root,'brief-sources-changed');
  assert.equal(dropped.length,fault==='fails both publication reads'?2:1);
  for(const receipt of dropped){
   assert.deepEqual(receipt.changed,['deadlines']);
   assert.match(receipt.error,new RegExp(cause));
  }
  if(fault==='stays unreadable')assert.ok(errors.mock.calls.some(({arguments:[message]})=>message.includes(cause)&&message.includes('Fictional outage repair write failed')));
 });
}

test('a factual brief can leave dates out after two failed publication reads',async t=>{
 const {root,store}=workspace(t),cause='Fictional date read failure at /quota/deadlines';
 const rows=QueryService.prototype.rows;
 let failedReads=0;
 t.mock.method(QueryService.prototype,'rows',function(table,...rest){
  if(table==='deadlines'&&this.store.root===root&&this.snapshotDepth>1){failedReads++;throw Error(cause);}
  return rows.call(this,table,...rest);
 });
 const outcome=await runMorningBrief({root,withoutAI:'no-ai'});
 assert.match(outcome.text,/^Your dates could not be checked today\./);
 assert.equal(failedReads,2);
 assert.equal(sentNotes(store).length,1);
 assert.equal(receipts(root,'brief-sources-changed').length,2);
});

test('rehearsal rejects an unreadable deadline snapshot with the cause intact',async t=>{
 const {root,store}=workspace(t),query=new QueryService(store),cause='Fictional rehearsal date read failure at /quota/deadlines';
 const rows=QueryService.prototype.rows;
 let checking=false;
 t.mock.method(QueryService.prototype,'rows',function(table,...rest){
  if(table==='deadlines'&&this.store.root!==root&&this.snapshotDepth&&checking)throw Error(cause);
  return rows.call(this,table,...rest);
 });
 const provider=jsonWriter(async input=>{
  if(input.kind==='brief-verification'){checking=true;return {passed:true};}
  return OK;
 });
 await assert.rejects(briefing({id:'rehearsal-date-read',rehearsal:true},{store,query,provider}),
  error=>{
   assert.equal(error.dateReadError,cause);
   assert.ok(!error.message.includes(cause));
   const now=new Date('2099-01-01T10:00:00Z');
   assert.equal(recordFailedBrief({store,error,now}).kind,'failed');
   assert.equal(sentBrief(root,'2099-01-01').failure.kind,'failed');
   return true;
  });
});

test('the terminal routine error keeps the date read cause when the fallback also fails',async t=>{
 const {root,store}=workspace(t),dateCause='Fictional date read failure at /quota/deadlines',saveCause='Fictional fallback receipt failure';
 let finalCheck=false,readFailed=false;
 const rows=QueryService.prototype.rows,save=Store.prototype.saveAsync;
 t.mock.method(QueryService.prototype,'rows',function(table,...rest){
  if(table==='deadlines'&&this.store.root===root&&this.snapshotDepth&&finalCheck){readFailed=true;throw Error(dateCause);}
  return rows.call(this,table,...rest);
 });
 t.mock.method(Store.prototype,'saveAsync',function(table,record,...rest){
  if(this.root===root&&table==='job_receipts'&&record.kind==='brief-final-check')finalCheck=true;
  if(this.root===root&&readFailed&&table==='job_receipts'&&record.kind==='brief-without-ai')throw Error(saveCause);
  return save.call(this,table,record,...rest);
 });
 const errors=t.mock.method(console,'error',()=>{});
 await assert.rejects(runMorningBrief({root,withoutAI:'no-ai'}),error=>{
  assert.equal(error.message,saveCause);
  assert.equal(recordFailedBrief({store,error}).kind,'failed');
  assert.equal(sentBrief(root,new Date().toISOString().slice(0,10)).failure.kind,'failed');
  return true;
 });
 assert.ok(errors.mock.calls.some(({arguments:[message]})=>message.includes(dateCause)));
 assert.ok(receipts(root,'brief-sources-changed').some(receipt=>receipt.error.includes(dateCause)));
});
