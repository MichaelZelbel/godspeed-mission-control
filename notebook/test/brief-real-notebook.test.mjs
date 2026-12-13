// A MORNING BRIEF ON A NOTEBOOK THAT HAS BEEN USED FOR MONTHS (13 December 2026). The release scenarios
// start from a fresh workspace: no goals, no history, a handful of mails. A real one has a dozen goals
// whose change logs run to hundreds of entries, twenty work items with their own logs, open reminders,
// and a morning of twenty mails and fifteen calendar events. On the first such morning after
// 2.0.0-beta.44 the writer was handed the goals whole (their logs alone were about 83,000 tokens, more
// than the writer's whole 50,000), so every one of the 36 collected items was left out before a single
// record was shortened, and the brief said nothing of the mail or the calendar and ended with "and 36
// more; ask for them". This test builds that shape. Everything in it is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefing} from '../core/briefing.mjs';
import {saveBriefSource,addItems,writeStatus} from '../core/brief-items.mjs';
import {useMailApi} from '../core/brief-mail.mjs';
import {callTokens,tokensOf,WRITER_INPUT_TOKENS,CHECK_INPUT_TOKENS} from '../core/brief-writing.mjs';
import {sentNote} from './sent-brief.mjs';

const NOW=new Date('2026-12-08T07:00:00Z'),TODAY='2026-12-08';
const HEALTH='There are no fresh health observations to report.';
const pass={passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};
const LOG=300;

function workspace(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-real-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'UTC'});
 return {root,store,query:new QueryService(store)};
}
// A change log as the goals filed from a mission control carry it: one entry a day or more, oldest first.
const changeLog=(name,n)=>Array.from({length:n},(_,k)=>({date:new Date(Date.parse('2026-02-01T00:00:00Z')+k*86400000).toISOString().slice(0,10),event:k?'ATTENTION':'FILED',rest:'Fictional entry '+k+' of '+name+': '.padEnd(200,'the fictional daily round looked at this goal again and wrote down what it saw. ')}));
// Twelve goals, twenty work items with logs of their own, open reminders and one due today.
function usedNotebook(store){
 const goals=Array.from({length:12},(_,g)=>({id:'fictional-goal-'+g,title:'Fictional goal number '+g,status:'adopted',kind:'outcome',area:'fictional',measure:'Fictional measure of goal '+g+'.',
  legacy_fields:{ID:'fictional-goal-'+g,STATUS:'adopted',TITLE:'Fictional goal number '+g,MEASURE:'Fictional measure of goal '+g+'. '.padEnd(900,'Fictional words. ')},legacy_log:changeLog('goal '+g,LOG)}));
 for(const goal of goals)store.save('goals',goal);
 for(let w=0;w<20;w++)store.save('work_items',{id:'W-fictional-'+w,kind:'legacy-work',state:'open',goal_id:'fictional-goal-'+(w%12),check:'Fictional check of work '+w+'.',legacy_fields:{ID:'W-fictional-'+w,STATUS:'open',WHAT:'Fictional work item '+w+' '.padEnd(1200,'with a long fictional description. ')},legacy_log:changeLog('work '+w,30)});
 for(let d=0;d<19;d++)store.save('deadlines',{title:'Fictional later reminder '+d,status:'open',due_at:new Date(NOW.getTime()+(40+d*9)*86400000).toISOString()});
 store.save('deadlines',{title:'Send the fictional tax form',status:'open',due_at:'2026-12-08T17:00:00Z'});
 return goals;
}
// A morning's collection: 20 mails (half of them from people), 15 calendar events and one LinkedIn message.
function morning(store,root,t){
 const undo=useMailApi({gmailState:()=>({connected:true,kind:'gmail',address:'me@example.invalid'})});t.after(undo);
 const at=k=>new Date(NOW.getTime()-k*600000).toISOString();
 const sources=[
  {id:'gmail',kind:'mail',label:'Gmail',items:Array.from({length:20},(_,k)=>({ref:'m-'+k,at:at(k),from:k%2?'Fictional Shop '+k+' <news'+k+'@example.invalid>':'Fictional Person '+k+' <person'+k+'@example.invalid>',what:'Fictional mail '+k+': '.padEnd(500,'a fictional question about the fictional garden plan. ')}))},
  {id:'cal',kind:'calendar',label:'Calendar',items:Array.from({length:15},(_,k)=>({ref:'c-'+k,at:at(k),from:'Fictional you',what:'Fictional event '+k+' at '+(8+k%10)+':00.'}))},
  {id:'linkedin',kind:'linkedin',label:'LinkedIn',items:[{ref:'l-0',at:at(1),from:'Fictional Colleague',what:'Fictional message asking about the fictional talk.'}]}];
 const status={watch:{source:'watch',label:'Your watch topics',kind:'watch',collected_at:NOW.toISOString(),ok:true,error_kind:null,error:null,count:0,left_out:0}};
 for(const source of sources){
  saveBriefSource(store,{id:source.id,kind:source.kind,label:source.label});
  addItems(root,{source:{id:source.id,kind:source.kind,note:null},day:TODAY,items:source.items,now:NOW});
  status[source.id]={source:source.id,label:source.label,kind:source.kind,collected_at:NOW.toISOString(),ok:true,error_kind:null,error:null,count:source.items.length,left_out:0};
 }
 writeStatus(root,status);
 return sources.reduce((n,source)=>n+source.items.length,0);
}

test('a notebook used for months still lets the writer see every mail and event of the morning, and every goal',async t=>{
 const env=workspace(t),goals=usedNotebook(env.store),collected=morning(env.store,env.root,t);
 assert.equal(collected,36);
 assert.ok(tokensOf(JSON.stringify(goals))>WRITER_INPUT_TOKENS,'the goals alone, whole, are more than the writer\'s call may hold');
 // Yesterday's brief at full length: the writer must read all of it not to repeat its advice.
 const yesterday=('Fictional brief of yesterday. ').padEnd(6000,'Fictional advice given yesterday. ');
 env.store.save('notes',{title:'Fictional morning brief of yesterday',source_app:'morning-brief',content:yesterday});
 const calls=[];
 const provider=async input=>{
  calls.push(input);
  if(input.kind==='brief-verification')return pass;
  if(input.kind==='brief-sentence-repair')return {sentence:''};
  const items=input.context.items,mails=items.filter(i=>i.kind==='mail'||i.kind==='linkedin'),event=items.find(i=>i.kind==='calendar');
  return JSON.stringify({main:[],world:[],more:0,
   day:[...(event?[{text:'Fictional event 0 is at eight.',cites:[event.id]}]:[]),{text:'Fictional goal number 3 has a step open this week.',cites:['fictional-goal-3']},{text:HEALTH,cites:['health']}],
   triage:mails.map(m=>({id:m.id,disposition:'reference',reason:'Fictional information only.'}))});
 };
 const result=await briefing({id:'brief-real-notebook'},{store:env.store,query:env.query,provider,now:NOW});
 const writes=calls.filter(c=>c.kind==='morning-brief'),checks=calls.filter(c=>c.kind==='brief-verification');
 assert.equal(writes.length,1,'the first draft passed');
 const [write]=writes;
 assert.ok(callTokens(write)<WRITER_INPUT_TOKENS,'the call is under 50,000 tokens: '+callTokens(write));
 assert.equal(write.context.items.length,36,'every collected item reached the writer');
 assert.equal(write.context.goals.length,12,'and every goal');
 for(const goal of write.context.goals){
  const log=goal.legacy_log.map(entry=>entry.rest);
  assert.ok(log.at(-1).startsWith('Fictional entry '+(LOG-1)+' of'),'a goal keeps its newest log entries');
  assert.ok(!log.some(rest=>rest.startsWith('Fictional entry 0 of')),'and leaves the oldest out');
  assert.ok(!Object.keys(goal).some(key=>key.startsWith('_')),'and none of the store\'s own fields');
 }
 assert.ok(write.context.due_lines.length>0,'the date line is there');
 assert.equal(write.context.previous.at(-1)?.content,yesterday,'yesterday\'s brief reached the writer whole');
 const note=sentNote(env.store,result);
 assert.ok(note&&!result.fallback,'the brief went out in full');
 assert.match(note.content,/^Fictional event 0 is at eight\. \(Fictional you\)$/m,'the calendar reached the brief');
 assert.doesNotMatch(note.content,/^Not shown here: \d+ more from today; ask me and I'll tell you\.$/m,'nothing was left out for room');
 assert.equal(note.evidence.writer.items,36);assert.equal(note.evidence.writer.left_out,0);
 // The check of a line citing a goal is given that goal, whose log no longer fills its call.
 for(const call of checks){
  assert.ok(callTokens(call)<=CHECK_INPUT_TOKENS);
  assert.ok(call.context.notebook.some(record=>record.id==='fictional-goal-3'),'the cited goal reached the check');
 }
});

test('when the morning\'s items and the notebook do not both fit, the notebook\'s lists give way before the items',async t=>{
 const env=workspace(t);usedNotebook(env.store);morning(env.store,env.root,t);
 // Forty long day notes: the notebook's own lists now need more than the call holds.
 for(let n=0;n<40;n++)env.store.save('notes',{title:'Fictional note '+n+' about '+TODAY,content:('Fictional note '+n+' for '+TODAY+'. ').padEnd(3000,'Fictional words of the day. ')});
 const calls=[];
 const provider=async input=>{
  calls.push(input);
  if(input.kind==='brief-verification')return pass;
  const mails=input.context.items.filter(i=>i.kind==='mail'||i.kind==='linkedin');
  return JSON.stringify({main:[],world:[],more:0,day:[{text:HEALTH,cites:['health']}],triage:mails.map(m=>({id:m.id,disposition:'reference',reason:'Fictional information only.'}))});
 };
 await briefing({id:'brief-real-notebook-full'},{store:env.store,query:env.query,provider,now:NOW});
 const [write]=calls.filter(c=>c.kind==='morning-brief');
 assert.ok(callTokens(write)<WRITER_INPUT_TOKENS);
 assert.equal(write.context.items.length,36,'the items keep their room');
});
