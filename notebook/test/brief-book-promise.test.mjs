// THE MORNING BRIEF THE BOOK PROMISES (Teach It Once, chapter 25; 8 December 2026). A few plain
// sentences, a "Next:" line with the one thing that needs the person today, built on the daily round's
// choice, and one sentence on health from the last week. On a copy of a real install the brief came
// out as the short fallback with 45 lines of "On <day>, steps was 2112 so far; ..." and a generic
// "Next:", for three faults these tests hold:
//  1. one phone day that stopped before 21:00 anywhere in the week threw every written draft away;
//  2. every unknown phone column of every such day was put in word for word, a dump no check could cut;
//  3. the brief read only notebook decision records, which the daily round never writes, and not the
//     decision the round writes every morning (routines/next-action/<day>/decision.md).
// #255's protection stays: no number of a day the phone sent only part of is told as that day's value.
// Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefing} from '../core/briefing.mjs';
import {PHONE_SUM_METRICS} from '../core/phone-health-columns.mjs';

const now=new Date('2026-12-08T07:00:00Z'),today='2026-12-08';
const PARTIAL_THREE='Your phone sent only part of the day\'s health data on 3 days this week, so those days are left out.';
function workspace(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-promise-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'UTC'});
 return {root,store,query:new QueryService(store)};
}
const phone=(store,day,metric,value,until)=>store.save('health_observations',{metric,value,source:'Health Auto Export',via:'phone-receiver',observed_on:day,date_precision:'day',observed_at:day+'T00:00:00Z',data_until:until});
const noteOf=(store,result)=>store.get('notes',result.record_id).content;
const passes=input=>input.kind==='brief-verification'?{passed:true,reason:'Fictional sources checked.'}:null;
const readerFails=input=>input.kind==='brief-verification'?(input.check==='source-facts'?{passed:true,reason:'Fictional sources checked.'}:{passed:false,reason:'The fictional draft is not useful.',rejection_scope:'non-source',rejected_source_ids:[]}):null;
// Three days of the week whose phone data stopped before 21:00, each with every phone column.
const INCOMPLETE=['2026-12-01','2026-12-03','2026-12-06'];
function incompleteWeek(store){
 const values=[];
 for(const [d,day] of INCOMPLETE.entries())for(const [m,metric] of Object.values(PHONE_SUM_METRICS).entries()){const value=2112+d*1000+m*37;values.push(value);phone(store,day,metric,value,'20:58:00');}
 return values;
}

test('a phone that stopped early on some days of the week no longer costs the written brief, and their numbers are never told',async t=>{
 const {store,query}=workspace(t);
 const values=incompleteWeek(store);phone(store,'2026-12-07','steps',9500,'22:30:00');
 // An older brief that told such a number: the writer may copy it, and the sentence is cut.
 store.save('notes',{title:'Your morning briefing',content:'On 2026-12-01, steps was 2112 so far; phone data stopped at 20:58:00.',source_app:'morning-brief',brief_day:'2026-12-07',created_at:'2026-12-07T07:00:00Z'});
 let writes=0,seen=null;
 const provider=async input=>{
  const verdict=passes(input);if(verdict)return verdict;
  writes++;seen=input.context;
  return 'You walked 9,500 steps yesterday. On 1 December you managed only 2,112 steps. Your phone sent only part of three days this week, so those days are left out.\n\nNext: walk 20 minutes after lunch.';
 };
 const result=await briefing({id:'brief-promise-health'},{store,query,provider,now}),content=noteOf(store,result);
 assert.equal(result.fallback,undefined,'the written brief went out, not the fallback');assert.equal(writes,1);
 const given=JSON.stringify([seen.health,seen.health_freshness]);
 for(const value of values)assert.ok(!given.includes(String(value)),'the writer was not given '+value);
 assert.ok(given.includes('9500'),'a complete day is known and given');
 assert.equal(seen.health_partial_days.sentence,PARTIAL_THREE);
 assert.equal(content,'You walked 9,500 steps yesterday. Your phone sent only part of three days this week, so those days are left out.\n\nNext: walk 20 minutes after lunch.');
 const gate=query.rows('job_receipts').find(row=>row.kind==='brief-code-gate');
 assert.equal(gate.state,'verified');assert.deepEqual(gate.health_cut,['On 1 December you managed only 2,112 steps.']);
});

test('the days the phone sent only part of are one sentence, and the short fallback stays short',async t=>{
 const {store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});
 const values=incompleteWeek(store);
 const provider=async input=>readerFails(input)||'A fictional draft the reader refuses.';
 const result=await briefing({id:'brief-promise-fallback'},{store,query,provider,now}),content=noteOf(store,result);
 assert.equal(result.fallback,true);
 const lines=content.split('\n').filter(line=>line.trim());
 assert.ok(lines.length<=5,'a short note: '+content);
 assert.equal(lines.filter(line=>line===PARTIAL_THREE).length,1,'the days are one sentence: '+content);
 assert.equal(lines.filter(line=>/^Next:/.test(line)).length,1,'with one next step');
 assert.doesNotMatch(content,/so far|^On 2026-|unknown phone-health|20:58/m);
 for(const value of values)assert.doesNotMatch(content,new RegExp('\\b'+value+'\\b'));
});

// The daily round's decision, in the words a real round writes it: its card's id, the numbered
// steps and where to answer.
const FOR_YOU='ship-list-2026-12-05: 1. Spend 15 minutes answering everyone waiting. 2. Go to the fictional book evening on 11 December. Reply with the numbers you want: https://fictional.invalid/moves.html';
const ROUND_NEXT='Next: 1. Spend 15 minutes answering everyone waiting. 2. Go to the fictional book evening on 11 December. Reply with the numbers you want: https://fictional.invalid/moves.html';
function decide(root,day,forYou=FOR_YOU,{whole=null}={}){
 const folder=path.join(root,'routines','next-action',day);fs.mkdirSync(folder,{recursive:true});
 fs.writeFileSync(path.join(folder,'decision.md'),whole??'# Decision '+day+'\n\n## Scoreboard\n\nfictional-goal: 0 this week, 0 a week ago.\n\n## For you today\n\n'+forYou+'\n\n## Not done and why\n\nNothing.\n\n## Next decision\n\nLook at the fictional replies first.\n');
}

test('the "Next:" line is built on what today\'s daily round chose for the person',async t=>{
 const {root,store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});decide(root,today);
 let writes=0,seen=null,contract='';const feedback=[];
 const provider=async input=>{
  const verdict=passes(input);if(verdict)return verdict;
  writes++;seen=input.context;contract=input.contract;feedback.push(...(input.context.check_feedback||[]));
  return writes===1?'Two fictional steps are ready for you.\n\nNext: walk 20 minutes after lunch.':'Two fictional steps from this morning are ready for you.\n\nNext: reply with the numbers you want for today\'s two steps: https://fictional.invalid/moves.html';
 };
 const result=await briefing({id:'brief-promise-decision'},{store,query,provider,now}),content=noteOf(store,result);
 assert.equal(seen.current_decision.source,'routines/next-action/'+today+'/decision.md');
 assert.equal(seen.current_decision.for_you,FOR_YOU);assert.equal(seen.current_decision.nothing,false);
 assert.ok(seen.action_artifacts.some(a=>a.kind==='daily-round-choice'&&a.link==='https://fictional.invalid/moves.html'&&a.content===FOR_YOU));
 assert.match(contract,/today’s daily round chose for the owner/);
 assert.equal(writes,2,'a first "Next:" line without the round\'s choice asks for the one rewrite');
 assert.ok(feedback.some(reason=>/daily round chose for you/.test(reason)&&reason.includes('https://fictional.invalid/moves.html')));
 assert.match(content,/^Next: reply with the numbers you want for today's two steps: https:\/\/fictional\.invalid\/moves\.html$/m);
 const final=query.rows('job_receipts').find(row=>row.kind==='brief-final-check');
 assert.equal(final.has_action,true,'something waits for the person\'s decision');assert.ok(!(final.reasons||[]).includes('nothing waits for your decision'));
});

test('the short fallback\'s "Next:" line is the daily round\'s own choice of today',async t=>{
 const {root,store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});decide(root,today);
 const provider=async input=>readerFails(input)||'A fictional draft the reader refuses.';
 const result=await briefing({id:'brief-promise-decision-fallback'},{store,query,provider,now}),content=noteOf(store,result);
 assert.equal(result.fallback,true);
 assert.deepEqual(content.split('\n').filter(line=>/^Next:/.test(line)),[ROUND_NEXT]);
});

test('no other day\'s decision is today\'s, nor a round that did not finish or chose nothing for the person',async t=>{
 for(const [name,make] of [
  ['yesterday\'s',root=>decide(root,'2026-12-07')],
  ['an unfinished round\'s',root=>decide(root,today,'',{whole:'# Decision '+today+'\n\nThe daily round did not finish and wrote no record of its own.\n'})],
  ['a round with nothing for the person',root=>decide(root,today,'nothing today, because every fictional step is waiting on the runner.')],
 ]){
  const {root,store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});make(root);
  let seen=null;const provider=async input=>{const verdict=readerFails(input);if(verdict)return verdict;seen=input.context;return 'A fictional draft the reader refuses.';};
  const result=await briefing({id:'brief-promise-no-decision'},{store,query,provider,now}),content=noteOf(store,result);
  assert.ok(!seen.action_artifacts.some(a=>a.kind==='daily-round-choice'),name);
  if(name.startsWith('a round with nothing'))assert.equal(seen.current_decision.nothing,true);else assert.equal(seen.current_decision,null,name);
  assert.deepEqual(content.split('\n').filter(line=>/^Next:/.test(line)),['Next: Ask Godspeed to work on Plant the fictional garden and show you one concrete result today.'],name);
 }
});

test('a decision record of today still comes before the daily round\'s file',async t=>{
 const {root,store,query}=workspace(t);decide(root,today);
 const record=store.save('decisions',{title:'Choose the fictional Alpha',state:'selected',created_at:today+'T06:00:00Z'});
 let seen=null;const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;seen=input.context;return 'The fictional Alpha waits for your choice.\n\nNext: choose Alpha or leave it.';};
 await briefing({id:'brief-promise-record'},{store,query,provider,now});
 assert.equal(seen.current_decision.id,record.id);assert.ok(!seen.action_artifacts.some(a=>a.kind==='daily-round-choice'));
});

test('a rehearsal reads today\'s decision of the daily round like the real brief',async t=>{
 const {root,store,query}=workspace(t);decide(root,today);decide(root,'2026-12-07','ship-list-2026-12-07: an older fictional card.');
 let seen=null;const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;seen=input.context;return 'Two fictional steps are ready.\n\nNext: reply with the numbers you want: https://fictional.invalid/moves.html';};
 const result=await briefing({id:'brief-promise-rehearsal',rehearsal:true},{store,query,provider,now});
 assert.equal(seen.current_decision.for_you,FOR_YOU);
 assert.ok(fs.existsSync(path.join(result.rehearsal_workspace,'routines','next-action',today,'decision.md')));
 assert.ok(!fs.existsSync(path.join(result.rehearsal_workspace,'routines','next-action','2026-12-07')),'only today\'s decision is copied');
});
