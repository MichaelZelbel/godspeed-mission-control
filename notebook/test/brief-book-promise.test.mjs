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
import {sentNote,sentNotes} from './sent-brief.mjs';
import {jsonWriter} from './brief-draft.mjs';

const now=new Date('2026-12-08T07:00:00Z'),today='2026-12-08';
const PARTIAL_THREE='Your phone sent only part of the day\'s health data on 3 days this week, so those days are left out.';
function workspace(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-promise-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'UTC'});
 return {root,store,query:new QueryService(store)};
}
const phone=(store,day,metric,value,until)=>store.save('health_observations',{metric,value,source:'Health Auto Export',via:'phone-receiver',observed_on:day,date_precision:'day',observed_at:day+'T00:00:00Z',data_until:until});
const noteOf=(store,result)=>sentNote(store,result).content;
const page=(store,slug)=>store.list('deadlines').find(r=>r.native_slug===slug);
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
  return 'You walked 9,500 steps yesterday. On 1 December you managed only 2,112 steps. You were short on steps on 3 December, so walk more today. The fictional invoice for 2,149 euros is still unpaid. Your phone sent only part of three days this week, so those days are left out.\n\nNext: walk 20 minutes after lunch.';
 };
 const result=await briefing({id:'brief-promise-health'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
 assert.equal(result.fallback,undefined,'the written brief went out, not the fallback');assert.equal(writes,1);
 // Without the record's random parts (its uid, hash and save times), whose digits can hold a value
 // by chance (11 December 2026: the check failed on "3112" inside one of them), and only as a whole
 // number.
 const given=JSON.stringify([seen.health,seen.health_freshness],(key,value)=>['uid','_hash','id','created_at','updated_at'].includes(key)?undefined:value);
 for(const value of values)assert.doesNotMatch(given,new RegExp('\\b'+value+'\\b'),'the writer was not given '+value);
 assert.ok(given.includes('9500'),'a complete day is known and given');
 // A known day exists, so the one health sentence is about it, not about the days left out.
 assert.equal(seen.health_partial_days,null);
 assert.deepEqual(seen.health_latest,{date:'2026-12-07',weekday:'Monday',values:{steps:9500}});
 // Calling such a day short is cut with its advice, and a number that equals one of those days'
 // values in a sentence that is not about health is kept.
 assert.equal(content,'You walked 9,500 steps yesterday. The fictional invoice for 2,149 euros is still unpaid. Your phone sent only part of three days this week, so those days are left out.\n\nNext: walk 20 minutes after lunch.\n\nRead: Your watch topics (0), your notebook.');
 const gate=query.rows('job_receipts').find(row=>row.kind==='brief-code-gate');
 assert.equal(gate.state,'verified');assert.equal(gate.health_cut.count,2);
});

test('the days the phone sent only part of are one sentence, and the short fallback stays short',async t=>{
 const {store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});
 const values=incompleteWeek(store);
 const provider=async input=>readerFails(input)||'A fictional draft the reader refuses.';
 const result=await briefing({id:'brief-promise-fallback'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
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
// The round offers numbered choices, so the program writes the "Next:" line: its first choice, with
// its link. Until 8 December 2026 the line was the whole list, which the checks refused as too long.
const ROUND_NEXT='Next: Spend 15 minutes answering everyone waiting. https://fictional.invalid/moves.html';
// A round whose line is one action keeps the line as the round wrote it.
const ONE_ACTION='Reply to the fictional landlord about the lease: https://fictional.invalid/lease.html';
function decide(root,day,forYou=FOR_YOU,{whole=null}={}){
 const folder=path.join(root,'routines','next-action',day);fs.mkdirSync(folder,{recursive:true});
 fs.writeFileSync(path.join(folder,'decision.md'),whole??'# Decision '+day+'\n\n## Scoreboard\n\nfictional-goal: 0 this week, 0 a week ago.\n\n## For you today\n\n'+forYou+'\n\n## Not done and why\n\nNothing.\n\n## Next decision\n\nLook at the fictional replies first.\n');
}

test('the "Next:" line is built on what today\'s daily round chose for the person, and a draft that passed is kept',async t=>{
 // Since 2.0.0-beta.44 (ticket 14) a writer writes no web address: every link is the program's.
 const OWN='Next step: reply with the numbers you want.';
 for(const [name,draft,next] of [
  ['a goal step in its place','Two fictional steps are ready for you.\n\nNext: walk 20 minutes after lunch.',ROUND_NEXT],
  ['no "Next:" line','Two fictional steps are ready for you.',ROUND_NEXT],
  ['the writer\'s own line','Two fictional steps are ready for you.\n\n'+OWN,ROUND_NEXT],
 ]){
  const {root,store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});decide(root,today);
  let writes=0,seen=null,contract='';
  const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;writes++;seen=input.context;contract=input.contract;return draft;};
  const result=await briefing({id:'brief-promise-decision'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
  assert.equal(seen.current_decision.source,'routines/next-action/'+today+'/decision.md');
  assert.equal(seen.current_decision.for_you,FOR_YOU);assert.equal(seen.current_decision.nothing,false);assert.equal(seen.current_decision.card,'ship-list-2026-12-05');
  assert.ok(seen.action_artifacts.some(a=>a.kind==='daily-round-choice'&&a.link==='https://fictional.invalid/moves.html'&&a.content===FOR_YOU));
  assert.match(contract,/today’s daily round chose for the owner/);
  // The program writes the line from the round's first choice, the writer is told so, and a line
  // the program puts in is never asked about: no rewrite is asked for where the link sits.
  assert.equal(seen.next_line,ROUND_NEXT,name);assert.match(contract,/When next_line is a line, the program puts it in the note itself/);
  assert.equal(writes,1,name+': no rewrite');assert.equal(result.fallback,undefined,name);
  assert.deepEqual(content.split('\n').filter(line=>/^Next/.test(line)),[next],name);
  const final=query.rows('job_receipts').find(row=>row.kind==='brief-final-check');
  assert.equal(final.has_action,true,'something waits for the person\'s decision');assert.ok(!(final.reasons||[]).includes('nothing waits for your decision'));
 }
});

test('a round whose line is one action keeps it as the round wrote it, in place of the writer\'s own line',async t=>{
 // Until 2.0.0-beta.44 a writer's own line that carried the round's link was kept. A writer writes no web
 // address since then (ticket 14), so the round's own line, with its link, takes the place of the writer's.
 const OWN='Next: write to the fictional landlord about the lease today.';
 for(const [name,draft,next] of [
  ['a goal step in its place','Two fictional steps are ready for you.\n\nNext: walk 20 minutes after lunch.','Next: '+ONE_ACTION],
  ['no "Next:" line','Two fictional steps are ready for you.','Next: '+ONE_ACTION],
  ['the writer\'s own line','Two fictional steps are ready for you.\n\n'+OWN,'Next: '+ONE_ACTION],
 ]){
  const {root,store,query}=workspace(t);decide(root,today,ONE_ACTION);
  let seen=null;const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;seen=input.context;return draft;};
  const content=noteOf(store,await briefing({id:'brief-promise-one-action'},{store,query,provider:jsonWriter(provider),now}));
  assert.equal(seen.next_line,null,name);
  assert.deepEqual(content.split('\n').filter(line=>/^Next/.test(line)),[next],name);
 }
});

test('the round\'s card read as written: its id left out, a card in fields, and a question after "nothing today"',async t=>{
 for(const [name,forYou,line,link] of [
  ['an id on a line of its own','ship-list-2026-12-08\nOne fictional change is ready: tighten the fictional pricing page. Reply yes to apply it: https://fictional.invalid/one.html','One fictional change is ready: tighten the fictional pricing page. Reply yes to apply it: https://fictional.invalid/one.html','https://fictional.invalid/one.html'],
  // The nightly of 21 December 2026, word for word: the brief said "Next: Card: ship-list-2026-12-21 One reply ...".
  ['an id with its name in front','Card: ship-list-2026-12-21\n\nOne reply can cover both fictional questions, and nothing is applied before you answer.','One reply can cover both fictional questions, and nothing is applied before you answer.',null],
  ['the same on one line','Ship list card: `ship-list-2026-12-21`. Send the fictional household numbers.','Send the fictional household numbers.',null],
  ['the recipe\'s fields','ship-list-2026-12-08\nWHAT: 2 fictional changes are ready: 1. A. 2. B.\nIF IGNORED: Nothing changes.\nNEXT: Reply ship all, or the numbers you want.\nLINK: https://fictional.invalid/two.html','2 fictional changes are ready: 1. A. 2. B. Reply ship all, or the numbers you want. https://fictional.invalid/two.html','https://fictional.invalid/two.html'],
  ['a question only the person can answer','nothing today, because every fictional move is the runner\'s own.\nWhat was your fictional newsletter revenue this week?','What was your fictional newsletter revenue this week?',null],
 ]){
  const {root,store,query}=workspace(t);decide(root,today,forYou);
  let seen=null;const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;seen=input.context;return 'A fictional note.\n\nNext: answer the fictional question.';};
  await briefing({id:'brief-promise-card'},{store,query,provider:jsonWriter(provider),now});
  assert.equal(seen.current_decision.nothing,false,name);assert.equal(seen.current_decision.line,line,name);
  assert.doesNotMatch(seen.current_decision.line,/ship-list|IF IGNORED|Nothing changes/,name);
  assert.equal(seen.action_artifacts.find(a=>a.kind==='daily-round-choice')?.link||null,link,name);
 }
});

test('a card the person already answered is not asked again, and one still waiting is',async t=>{
 for(const [name,states,asked] of [['answered',['pending','attempted'],false],['one line still waiting',['pending','awaiting_approval'],true]]){
  const {root,store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});decide(root,today);
  for(const [i,state] of states.entries())store.save('work_items',{id:'W-20261208-0'+(i+1),title:'Fictional line '+(i+1),state,legacy_fields:{CARD:'ship-list-2026-12-05'}});
  let seen=null;const provider=async input=>{const verdict=readerFails(input);if(verdict)return verdict;seen=input.context;return 'A fictional draft the reader refuses.';};
  const result=await briefing({id:'brief-promise-answered'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
  assert.equal(seen.current_decision.answered===true,!asked,name);
  assert.equal(seen.action_artifacts.some(a=>a.kind==='daily-round-choice'),asked,name);
  assert.deepEqual(content.split('\n').filter(line=>/^Next:/.test(line)),[asked?ROUND_NEXT:'Next: Ask Godspeed to work on Plant the fictional garden and show you one concrete result today.'],name);
 }
});

test('a round line that breaks a writing rule is not the fallback\'s next step',async t=>{
 const {root,store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});decide(root,today);
 // "waiting" is in the round's first choice, so the line built from it breaks the rule as well.
 fs.mkdirSync(path.join(root,'profile'),{recursive:true});fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\nBANNED-WORD: waiting\n```\n');
 const provider=async input=>readerFails(input)||'A fictional draft the reader refuses.';
 const result=await briefing({id:'brief-promise-round-rule'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
 assert.equal(result.fallback,true);assert.doesNotMatch(content,/waiting/);
 assert.deepEqual(content.split('\n').filter(line=>/^Next:/.test(line)),['Next: Ask Godspeed to work on Plant the fictional garden and show you one concrete result today.']);
});

test('the short fallback\'s "Next:" line is the daily round\'s own choice of today',async t=>{
 const {root,store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});decide(root,today);
 const provider=async input=>readerFails(input)||'A fictional draft the reader refuses.';
 const result=await briefing({id:'brief-promise-decision-fallback'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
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
  const result=await briefing({id:'brief-promise-no-decision'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
  assert.ok(!seen.action_artifacts.some(a=>a.kind==='daily-round-choice'),name);
  if(name.startsWith('a round with nothing'))assert.equal(seen.current_decision.nothing,true);else assert.equal(seen.current_decision,null,name);
  assert.deepEqual(content.split('\n').filter(line=>/^Next:/.test(line)),['Next: Ask Godspeed to work on Plant the fictional garden and show you one concrete result today.'],name);
 }
});

test('a decision record of today still comes before the daily round\'s file',async t=>{
 const {root,store,query}=workspace(t);decide(root,today);
 const record=store.save('decisions',{title:'Choose the fictional Alpha',state:'selected',created_at:today+'T06:00:00Z'});
 let seen=null;const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;seen=input.context;return 'The fictional Alpha waits for your choice.\n\nNext: choose Alpha or leave it.';};
 await briefing({id:'brief-promise-record'},{store,query,provider:jsonWriter(provider),now});
 assert.equal(seen.current_decision.id,record.id);assert.ok(!seen.action_artifacts.some(a=>a.kind==='daily-round-choice'));
});

test('a rehearsal reads today\'s decision of the daily round like the real brief',async t=>{
 const {root,store,query}=workspace(t);decide(root,today);decide(root,'2026-12-07','ship-list-2026-12-07: an older fictional card.');
 let seen=null;const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;seen=input.context;return 'Two fictional steps are ready.\n\nNext: reply with the numbers you want: https://fictional.invalid/moves.html';};
 const result=await briefing({id:'brief-promise-rehearsal',rehearsal:true},{store,query,provider:jsonWriter(provider),now});
 assert.equal(seen.current_decision.for_you,FOR_YOU);
 assert.ok(fs.existsSync(path.join(result.rehearsal_workspace,'routines','next-action',today,'decision.md')));
 assert.ok(!fs.existsSync(path.join(result.rehearsal_workspace,'routines','next-action','2026-12-07')),'only today\'s decision is copied');
});

// THE FOLLOW-UP OF THE PROOF RUN ON 8 DECEMBER 2026. On a copy of a real install the note came out as
// the finished-work line and "Next:" alone: a check refused a correct weekday (and then its correction),
// another refused health sentences in German beside English ones, the dates were missing, the sentence
// about the days left out was refused as useless, and the round's link came twice.

test('weekdays are the program\'s: every check gets them, a wrong one is corrected or cut, a right one stays',async t=>{
 const WRONG='On Sunday, 7 December you walked 9,500 steps.',RIGHT='On Monday, 7 December you walked 9,500 steps.';
 for(const [name,drafts,kept,writes] of [['a wrong weekday',[WRONG,WRONG],false,2],['a right one',[RIGHT],true,1]]){
  const {store,query}=workspace(t);phone(store,'2026-12-07','steps',9500,'22:30:00');
  let calls=0,seen=null;const contracts=[],feedback=[];
  const provider=async input=>{
   if(input.kind==='brief-verification'){contracts.push(input.contract);return {passed:true,reason:'Fictional sources checked.'};}
   seen=input.context;feedback.push(...(input.context.check_feedback||[]));return drafts[calls++]+'\n\nNext: walk 20 minutes after lunch.';
  };
  const result=await briefing({id:'brief-promise-weekday'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
  assert.ok(seen.calendar.some(day=>day.date==='2026-12-07'&&day.weekday==='Monday'&&day.relation==='yesterday'),name);
  assert.ok(contracts.every(contract=>/judge weekdays only by calendar/.test(contract)),name);
  assert.equal(calls,writes,name);
  if(kept)assert.match(content,/^On Monday, 7 December you walked 9,500 steps\.$/m);
  else{
   assert.ok(feedback.some(reason=>reason.includes('it is a Monday (calendar)')),name);
   assert.doesNotMatch(content,/Sunday/);
   assert.equal(query.rows('job_receipts').find(row=>row.kind==='brief-code-gate'&&row.attempt===1).program_cut.count,1);
  }
 }
});

test('the note is in one language the program chose: a sentence in another is corrected or cut',async t=>{
 const GERMAN='Am Montag wurden 9.500 Schritte aufgezeichnet.';
 {
  const {store,query}=workspace(t);phone(store,'2026-12-07','steps',9500,'22:30:00');
  let calls=0,contract='';const feedback=[];
  const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;calls++;contract=input.contract;feedback.push(...(input.context.check_feedback||[]));return 'Two fictional steps are ready for you today. '+GERMAN+'\n\nNext: walk 20 minutes after lunch.';};
  const result=await briefing({id:'brief-promise-language'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
  assert.match(contract,/Write every sentence of the note in English/);
  assert.equal(calls,2);assert.ok(feedback.some(reason=>reason==='Write the sentence "'+GERMAN+'" in English, like the rest of the note'));
  assert.equal(content,'Two fictional steps are ready for you today.\n\nNext: walk 20 minutes after lunch.\n\nRead: Your watch topics (0), your notebook.');
 }
 {
  const {store,query}=workspace(t);store.save('settings',{id:'installation',timezone:'UTC',language:'de'});
  let seen=null,contract='';const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;seen=input.context;contract=input.contract;return 'Heute wartet ein fiktiver Schritt auf dich, und er ist bereit.\n\nNext: Lies den fiktiven Entwurf.';};
  const result=await briefing({id:'brief-promise-german'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
  assert.deepEqual(seen.language,{code:'de',name:'German'});assert.match(contract,/in German/);
  assert.ok(seen.calendar.some(day=>day.date===today&&day.weekday==='Dienstag'));
  assert.match(content,/^Heute wartet ein fiktiver Schritt auf dich, und er ist bereit\.$/m);
 }
});

test('a date that needs a mention today is in the brief word for word, and not lost to the later reminders',async t=>{
 const {store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});
 store.save('deadlines',{title:'Send the fictional tax form',status:'open',due_at:'2026-12-08T17:00:00Z'});
 const LINE='Send the fictional tax form: due Tuesday 8 December.';
 let seen=null,contract='';const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;seen=input.context;contract=input.contract;return (seen.previous.length?'Still one fictional step is ready for you today.':'One fictional step is ready for you today.')+'\n\nNext: walk 20 minutes after lunch.';};
 const result=await briefing({id:'brief-promise-dates'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
 assert.deepEqual(seen.due_lines,[LINE]);assert.match(contract,/due_lines are the dates that need a mention today/);
 assert.equal(content.split('\n').filter(line=>line===LINE).length,1,'the writer left it out, so the program put it in: '+content);
 // The reminders the brief ran have said it today, so the 08:00 reminders stay quiet about it: before
 // 8 December 2026 that line went only into a notebook note and never reached the person.
 const {remind}=await import('../core/deadline-reminders.mjs');
 assert.equal(remind({},{store,query},now.getTime()+3600000).silent,true);
 // A second brief the same day carries the same line.
 const again=await briefing({id:'brief-promise-dates-again',rehearsal:true},{store,query,provider:jsonWriter(provider),now});
 assert.deepEqual(seen.due_lines,[LINE]);assert.ok(again.rehearsal_workspace);
 // And the short fallback carries it too.
 {
  const {store,query}=workspace(t);store.save('deadlines',{title:'Send the fictional tax form',status:'open',due_at:'2026-12-08T17:00:00Z'});
  const failing=async input=>readerFails(input)||'A fictional draft the reader refuses.';
  const fallback=await briefing({id:'brief-promise-dates-fallback'},{store,query,provider:jsonWriter(failing),now});
  assert.equal(fallback.fallback,true);assert.ok(noteOf(store,fallback).split('\n').includes(LINE));
 }
});

test('a day with a date line still gets the round\'s "Next:" line, in the brief and in the short fallback',async t=>{
 const LINE='Send the fictional tax form: due Tuesday 8 December.';
 for(const [name,provider] of [
  ['the brief',async input=>passes(input)||'Two fictional steps are ready for you.'],
  ['the short fallback',async input=>readerFails(input)||'A fictional draft the reader refuses.'],
 ]){
  const {root,store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});decide(root,today);
  store.save('deadlines',{title:'Send the fictional tax form',status:'open',due_at:'2026-12-08T17:00:00Z'});
  const content=noteOf(store,await briefing({id:'brief-promise-dates-next'},{store,query,provider:jsonWriter(provider),now}));
  assert.deepEqual(content.split('\n').filter(line=>/^Next/.test(line)),[ROUND_NEXT],name+': '+content);
  assert.equal(content.split('\n').filter(line=>line===LINE).length,1,name+': '+content);
 }
});

test('the language and weekday checks leave alone a name in another language, a month that is a word, and a date outside the calendar',async()=>{
 const {languageErrors,weekdayErrors}=await import('../core/brief-language.mjs');
 for(const sentence of ['Next: file the Antrag auf Verlängerung des Ausweises.','Next: pay the Rechnung von der Werkstatt.','Next: file the Antrag auf Verlängerung des Ausweises bei der Stadt Krefeld.'])assert.deepEqual(languageErrors(sentence,'en'),[],sentence);
 assert.deepEqual(languageErrors('Nächster Schritt: das Formular für Bank of America ausfüllen, und zwar heute.','de'),[]);
 // A German sentence in an English note is still found.
 for(const sentence of ['Am Montag wurden 9.500 Schritte aufgezeichnet.','Die Rechnung von der Werkstatt ist bezahlt.','Gestern Abend war der Schlaf kurz.'])assert.equal(languageErrors(sentence,'en').length,1,sentence);
 // "Friday, 5 March" in December may be next March; "9 may" is no date.
 for(const sentence of ['Friday, 5 March is the deadline.','Monday, 9 may still be free.'])assert.deepEqual(weekdayErrors(sentence,today),[],sentence);
 assert.equal(weekdayErrors('Thursday, 5 March 2027 is the deadline.',today)[0].weekday,'Friday');
 assert.equal(weekdayErrors('Sunday, 7 December was quiet.',today)[0].weekday,'Monday');
});

test('a date line is in the note\'s language, has its year when that is not this year, and a hidden one stays out',async t=>{
 const {remind,remindersOn}=await import('../core/deadline-reminders.mjs');
 {
  const {store,query}=workspace(t);store.save('settings',{id:'installation',timezone:'UTC',language:'de'});
  store.save('deadlines',{title:'Fiktives Steuerformular',status:'open',due_at:'2026-12-08T17:00:00Z'});
  assert.deepEqual(remind({},{store,query},now.getTime()).lines,['Fiktives Steuerformular: fällig am Dienstag, 8. Dezember.']);
 }
 {
  const {store,query}=workspace(t);
  store.save('deadlines',{title:'Old fictional bill',status:'open',due_at:'2025-12-20T12:00:00Z'});
  assert.deepEqual(remind({},{store,query},now.getTime()).lines,['Old fictional bill: it was due Saturday 20 December 2025.']);
 }
 {
  const {store,query}=workspace(t);
  store.save('deadlines',{title:'Fictional new year form',status:'open',due_at:'2027-01-01T12:00:00Z'});
  assert.deepEqual(remind({},{store,query},Date.parse('2026-12-30T07:00:00Z')).lines,['Fictional new year form: due Friday 1 January 2027.']);
 }
 {
  const {store,query}=workspace(t);
  for(const title of ['Hidden fictional form','Open fictional form'])store.save('deadlines',{title,status:'open',due_at:'2026-12-08T17:00:00Z'});
  store.save('notes',{title:'Obligations needing attention',content:'Hidden fictional form: due Tuesday 8 December.',source_app:'deadline-reminder',reminder_day:today,ai_visibility:'hidden'});
  store.save('notes',{title:'Obligations needing attention',content:'Open fictional form: due Tuesday 8 December.',source_app:'deadline-reminder',reminder_day:today});
  assert.deepEqual([...remindersOn(query,today,now.getTime()).keys()],['Open fictional form: due Tuesday 8 December.']);
  for(const d of store.list('deadlines'))store.save('deadlines',{id:d.id,status:'closed'});
  assert.equal(remindersOn(query,today,now.getTime()).size,0,'closed since it was said, so it is not said again');
 }
});

test('a reminder the brief sent is not said again by the 08:00 reminders, and one it did not send still is',async t=>{
 const {dueCommand}=await import('../core/native-due.mjs'),{remind,remindersOn}=await import('../core/deadline-reminders.mjs');
 // The reminder files and `mc-due today` go by the real day, so this brief runs on it too.
 const at=new Date(),day=at.toISOString().slice(0,10);
 const add=store=>dueCommand(store,['add','fictional-form','--title','Send the fictional form','--from',day,'--to',day,'--done-when','The fictional form is sent','--cost','A fictional late fee']);
 {
  const {store,query}=workspace(t);add(store);
  const provider=async input=>passes(input)||'One fictional step is ready for you today.\n\nNext: walk 20 minutes after lunch.';
  const result=await briefing({id:'brief-promise-carried'},{store,query,provider:jsonWriter(provider),now:at}),content=noteOf(store,result);
  const [line]=remindersOn(query,day,at.getTime()).keys();assert.ok(line&&content.split('\n').includes(line),'the brief carries the reminder: '+content);
  assert.doesNotMatch(dueCommand(store,['today']).result,/fictional form/i,'said in the brief, so silent at 08:00');
  assert.match(page(store,'fictional-form').log,new RegExp('- '+day+' SAID morning-brief'));
  assert.doesNotMatch(page(store,'fictional-form').log,new RegExp('- '+day+' SAID brief\\b'),'one mention that day, not two');
 }
 {
  // The brief ran its reminders and then never went out: the 08:00 reminders say it.
  const {store,query}=workspace(t);add(store);
  remind({},{store,query},at.getTime());
  assert.match(dueCommand(store,['today']).result,/fictional form/i,'not in a brief that went out, so said at 08:00');
 }
 {
  // A day with the brief off: the 08:00 reminders say it, as before.
  const {store}=workspace(t);add(store);
  assert.match(dueCommand(store,['today']).result,/fictional form/i);
 }
});

test('in a crowded week the 08:00 reminders leave out what the brief sent, and are not crowded when that leaves three or fewer',async t=>{
 const {dueCommand}=await import('../core/native-due.mjs');
 const at=new Date(),day=at.toISOString().slice(0,10),plus=n=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
 const provider=async input=>passes(input)||'One fictional step is ready for you today.\n\nNext: walk 20 minutes after lunch.';
 // Seven, then five, reminders whose last day is in the next three days: each runs out this week.
 for(const [count,crowded] of [[7,true],[5,false]]){
  const {store,query}=workspace(t),titles=[];
  for(let i=0;i<count;i++){titles.push('Fictional task '+'ABCDEFG'[i]);dueCommand(store,['add','fictional-'+'abcdefg'[i],'--title',titles[i],'--from',day,'--to',plus(i%3),'--done-when','The fictional task is done','--cost','A fictional fee']);}
  // Without a brief the 08:00 reminders say the week is crowded and name all of them.
  if(crowded)assert.match(dueCommand(store,['today']).result,new RegExp('^'+count+' things run out of time this week','m'));
  await briefing({id:'brief-promise-crowded-'+count},{store,query,provider:jsonWriter(provider),now:at});
  const sent=store.list('deadlines').filter(r=>new RegExp('- '+day+' SAID morning-brief').test(r.log||'')).map(r=>r.title);
  assert.equal(sent.length,3,count+': the brief sent three');
  const said=dueCommand(store,['today']).result;
  for(const title of sent)assert.ok(!said.includes(title),count+': '+title+' was in the brief, so 08:00 does not name it: '+said);
  if(crowded){
   assert.match(said,new RegExp('^'+(count-3)+' things run out of time this week','m'),said);
   for(const title of titles.filter(t=>!sent.includes(t)))assert.ok(said.includes(title),title+' was not in the brief: '+said);
  }else assert.doesNotMatch(said,/run out of time this week/,said);
 }
});

test('the short fallback says each line once, health and dates in plain words, never a field name or a readout',async t=>{
 const {store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});
 store.save('work_items',{id:'W-fictional-done',kind:'legacy-work',state:'verified',legacy_fields:{ID:'W-fictional-done',STATUS:'verified',WHAT:'Prepare the fictional talk opening'},legacy_log:[{date:'2026-12-06',event:'FILED',rest:'by a test'},{date:'2026-12-07',event:'VERIFIED',rest:'check passed'}]});
 store.save('health_observations',{metric:'protein_g',value:25.5,via:'manual',observed_at:'2026-12-08T06:00:00Z'});
 store.save('health_observations',{metric:'resting_hr',value:61,via:'manual',observed_at:'2026-12-08T06:30:00Z'});
 store.save('deadlines',{title:'Make room on the fictional server',status:'open',due_at:'2026-12-10T12:00:00Z'});
 store.save('deadlines',{title:'Renew the fictional pass',status:'open',due_at:'2026-12-20T12:00:00Z'});
 const failing=async input=>readerFails(input)||'A fictional draft the reader refuses.';
 const result=await briefing({id:'brief-promise-plain-fallback'},{store,query,provider:jsonWriter(failing),now}),content=noteOf(store,result),lines=content.split('\n');
 assert.equal(result.fallback,true,content);
 const done=lines.filter(line=>line.startsWith('Finished and checked:'));assert.equal(done.length,1,'the finished work line once: '+content);
 // A routine number is what the person's rules refuse, and the fallback cannot tell one that matters.
 assert.doesNotMatch(content,/protein|resting_hr|25\.5|61|A recorded health observation/,content);
 assert.ok(lines.includes('Nothing in your health record needs you today.'),content);
 assert.doesNotMatch(content,/A dated obligation/,content);
 assert.ok(lines.includes('Renew the fictional pass is due on Sunday 20 December.'),content);
 assert.equal(content.split('Make room on the fictional server').length-1,1,'said once, by its date line: '+content);
});

test('a too-long sentence is named with the limit, and a cut never leaves the note without its "Next:" line',async t=>{
 // The writer's own "Next:" line, kept when today's round chose nothing (with a round, the round's line
 // takes its place). It carries no link: a writer writes none since 2.0.0-beta.44 (ticket 14).
 const LONG='Next: write to the fictional landlord about the lease today and tell him which of the three dates in his letter suit you best';
 // The limit lets the program's own line (17 words) through.
 const {root,store,query}=workspace(t);store.save('goals',{title:'Plant the fictional garden',status:'adopted'});
 fs.mkdirSync(path.join(root,'profile'),{recursive:true});fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\nMAX-SENTENCE-WORDS: 20\n```\n');
 const feedback=[];
 const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;feedback.push(...(input.context.check_feedback||[]));return 'Two fictional steps are ready for you.\n\n'+LONG;};
 const result=await briefing({id:'brief-promise-long-next'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
 // The rewrite is told which sentence and what the limit is, not only "failed: 14".
 assert.ok(feedback.some(reason=>reason.includes('The sentence "'+LONG+'" has 24 words; the writing rules allow at most 20. Split or shorten it.')),feedback.join('\n'));
 // It was still too long, so the cut took it; the program's own line is put back.
 assert.equal(result.fallback,undefined,content);
 assert.deepEqual(content.split('\n').filter(line=>/^Next/.test(line)),['Next: Ask Godspeed to work on Plant the fictional garden and show you one concrete result today.'],content);
});

test('the health sentence says what the record means for the owner, never a readout',async t=>{
 const {store,query}=workspace(t);let contract='';
 const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;contract=input.contract;return 'Two fictional steps are ready for you.\n\nNext: walk 20 minutes after lunch.';};
 await briefing({id:'brief-promise-health-contract'},{store,query,provider:jsonWriter(provider),now});
 assert.match(contract,/what health_latest, the newest day whose values are known, means for what the owner should do/);
 assert.match(contract,/never a bare readout of numbers/);
 assert.match(contract,/nothing in the health record needs them today, with no numbers/);
});

test('the round\'s link is said once, on the "Next:" line',async t=>{
 // A round whose line is one action: its own line, with its link, takes the place of the writer's "Next:" line.
 const LINK='https://fictional.invalid/lease.html';
 for(const [name,draft,next] of [
  // A writer writes no web address since 2.0.0-beta.44 (ticket 14): the link is the program's, on the round's line.
  ['the writer\'s "Next:" line, which has no link','Two fictional steps are ready.\n\nNext: write to the landlord about the lease.','Next: '+ONE_ACTION],
  ['no "Next:" line from the writer','Two fictional steps are ready.','Next: '+ONE_ACTION],
  ['a numbered round: the program\'s line, its link once','Two fictional steps are ready.\n\nNext: reply with the numbers you want.',ROUND_NEXT],
 ]){
  const {root,store,query}=workspace(t);decide(root,today,/numbered/.test(name)?FOR_YOU:ONE_ACTION);
  const provider=async input=>{const verdict=passes(input);if(verdict)return verdict;return draft;};
  const result=await briefing({id:'brief-promise-link'},{store,query,provider:jsonWriter(provider),now}),content=noteOf(store,result);
  assert.equal(content.split(/numbered/.test(name)?'https://fictional.invalid/moves.html':LINK).length-1,1,name+': '+content);
  assert.deepEqual(content.split('\n').filter(line=>/^Next/.test(line)),[next],name);
 }
});
