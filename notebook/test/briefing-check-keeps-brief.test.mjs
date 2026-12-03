// THE SOURCE CHECK NEVER COSTS THE PERSON THEIR BRIEF (#491). In the nightly run of 13 November 2026
// the AI opened the brief with "nothing from the calendar needs attention" while no calendar was read;
// the source check refused it, naming no record (there is none to name), and the routine exited 1
// with no brief at all. Now the refused sentence is dropped and the rest is saved, and when nothing
// passes the short honest note is saved, built from no fact of the sources. Everything here is made up.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {runInNewContext} from 'node:vm';
import http from 'node:http';import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {Store, hash} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {jobExecutor} from '../core/runtime.mjs';
import {briefing} from '../core/briefing.mjs';
import {createService} from '../server/main.mjs';

const CALENDAR='Nothing from the calendar needs attention.';
const REST='Next: review the fictional reading list and pick one chapter.';
function workspace(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-check-keeps-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 fs.mkdirSync(path.join(root,'profile'),{recursive:true});fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\n\n```\n');
 store.save('goals',{title:'Read the fictional reading list',status:'adopted'});
 return {root,store,query:new QueryService(store)};
}
const briefs=query=>query.rows('notes').filter(n=>n.source_app==='morning-brief');

test('a calendar claim with no calendar read is dropped, and the rest of the brief is saved',async t=>{
 const {store,query}=workspace(t);let refused=0;
 const provider=async input=>{
  if(input.kind==='brief-verification'){
   const draft=input.context.draft;
   if(input.check==='source-facts'&&draft.includes(CALENDAR)){refused++;return {passed:false,reason:'No calendar read appears in the sources.',rejection_scope:'source-claims',rejected_source_ids:[],findings:[{sentence:CALENDAR,problem:'core-unsupported',reason:'No calendar read appears in the sources.'}]};}
   return {passed:true,reason:'Fictional sources checked.'};
  }
  if(input.kind==='brief-sentence-repair')return {sentence:''};
  return CALENDAR+'\n\n'+REST;
 };
 const result=await jobExecutor(provider,query)({kind:'morning-brief',id:'brief-calendar-claim'},{store,settings:{}});
 const saved=store.get('notes',result.record_id);
 assert.ok(refused>=2,'the source check refused the claim on the draft and on its rewrite');
 assert.doesNotMatch(saved.content,/calendar/i);assert.match(saved.content,/review the fictional reading list/);
 assert.equal(result.fallback,undefined,'what passed is the brief, not the fallback');
 assert.equal(briefs(query).length,1);assert.equal(query.rows('notifications').filter(n=>n.status==='ready').length,1);
});

const SAME='The fictional garden club meets on Saturday.',OTHER='Health: the fictional step count is steady.';
for(const [shape,draft,kept] of [['the whole brief is that one paragraph',CALENDAR+' '+SAME+' '+REST,[SAME+' '+REST]],['the brief has other paragraphs',CALENDAR+' '+SAME+' '+REST+'\n\n'+OTHER,[SAME+' '+REST,OTHER]]])
test('a refused sentence inside a paragraph goes alone, and the paragraph keeps what passed, when '+shape+' (#500)',async t=>{
 const {store,query}=workspace(t);let refused=0;
 const provider=async input=>{
  if(input.kind==='brief-verification'){
   const text=input.context.draft;
   if(input.check==='source-facts'&&text.includes(CALENDAR)){refused++;return {passed:false,reason:'No calendar read appears in the sources.',rejection_scope:'source-claims',rejected_source_ids:[],findings:[{sentence:CALENDAR,problem:'core-unsupported',reason:'No calendar read appears in the sources.'}]};}
   return {passed:true,reason:'Fictional sources checked.'};
  }
  if(input.kind==='brief-sentence-repair')return {sentence:''};
  return draft;
 };
 const result=await jobExecutor(provider,query)({kind:'morning-brief',id:'brief-calendar-in-paragraph'},{store,settings:{}});
 const saved=store.get('notes',result.record_id);
 assert.ok(refused>=2,'the source check refused the claim on the draft and on its rewrite');
 assert.equal(result.fallback,undefined,'what passed is the brief, not the honest note');
 assert.doesNotMatch(saved.content,/calendar/i,'the refused sentence never reaches the brief');
 for(const text of kept)assert.ok(saved.content.includes(text),'kept: '+text);
 const repair=query.rows('job_receipts').filter(r=>r.kind==='brief-repair').at(-1);
 assert.equal(repair.state,'verified',repair.error);
 assert.deepEqual(repair.changes.map(c=>[c.action,c.sentence]),[['drop-sentence',CALENDAR]]);
 assert.equal(briefs(query).length,1);assert.equal(query.rows('notifications').filter(n=>n.status==='ready').length,1);
});

const ACTION='Next: open the checklist and tick off one item.';
const INTERNAL_ACTION='Next: open work/checklist.md and tick off one item.';
const GOAL_ACTION='Next: Ask Godspeed to work on Read the fictional reading list and show you one concrete result today.';
const CHECKED_WORK='Finished and checked: Write the fictional checklist.';
const SOURCE='source-facts',DELIVERY='plain-words-and-delivery';
const NOW=new Date('2026-11-10T06:00:00Z');
const LINK='https://fictional.invalid/garden-club';
const refusedCheck={'amended refusal':DELIVERY,'source refusal':SOURCE,'delivery refusal':DELIVERY,
 'truthy source refusal':SOURCE,'truthy delivery refusal':DELIVERY,
 'retained source finding':SOURCE,'retained delivery finding':DELIVERY};
const finding=(sentence,reason,problem='wording')=>({passed:false,reason,rejection_scope:'non-source',rejected_source_ids:[],findings:[{sentence,problem,reason}]});

const repeatedCases=Object.fromEntries([SOURCE,DELIVERY].flatMap(check=>['wording','core-unsupported'].map(problem=>[
 'repeated '+check+' '+problem,{check,problem},
])));
const failureCases={
 'retained source refusal with source receipt error':{check:SOURCE,receiptError:true,failedCheck:SOURCE},
 'retained delivery refusal with delivery receipt error':{check:DELIVERY,receiptError:true},
 'retained protected line with delivery provider error':{check:SOURCE,failedCut:true},
 'retained protected line with delivery receipt error':{check:SOURCE,receiptError:true,failedCut:true},
 'retained source refusal with delivery provider error':{check:SOURCE},
};
const shadowHeadings=['Today','Today today','Today step','Today action','Next','Next today','Next step','Next action'];
for(const outcome of ['accepted','body cut','trailing prose','unheaded rewrite',...shadowHeadings,'source refusal','delivery refusal',
 'truthy source refusal','truthy delivery refusal','retained source finding','retained delivery finding',
 'source provider error','delivery provider error','source receipt error','delivery receipt error',
 'voice rule','duplicate','no goal','surviving action','amended publication','amended rehearsal','amended refusal',
 ...Object.keys(repeatedCases),...Object.keys(failureCases)])
test('after the final action cut, the goal action is '+outcome,async t=>{
 const {root,store,query}=workspace(t);
 const [goal]=query.rows('goals');
 if(outcome==='no goal')store.save('goals',{...goal,status:'proposed'});
 if(outcome==='voice rule')fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\nBANNED-PHRASE: one concrete result\n```\n');
 const duplicate=outcome==='duplicate';
 const aged=outcome==='amended publication';
 const work=duplicate?'':CHECKED_WORK;
 const shadow=shadowHeadings.includes(outcome)?outcome+': The sky is grey.':null;
 const repeated=repeatedCases[outcome],failure=failureCases[outcome];
 const failedCut=!!failure?.failedCut;
 const copies=repeated?SAME+' '+SAME+'\n'+SAME+'\n\n1. '+SAME+'\n2. '+SAME:SAME;
 const garden=(shadow?shadow+'\n\n':'')+copies+(aged?' '+LINK:'');
 const body=[work,garden,OTHER].filter(Boolean).join('\n\n');
 let checkedWork;
 if(duplicate)store.save('notes',{title:'Existing brief',source_app:'morning-brief',brief_day:'2026-11-10',content:body+'\n\n'+GOAL_ACTION,created_at:'2026-11-10T05:30:00Z'});
 else checkedWork=store.save('work_items',{title:'Write the fictional checklist',state:'verified',goal_id:goal.id,verified_at:NOW.toISOString()});
 if(aged){
  const topic=store.save('watch_topics',{title:'Fictional garden club news',url:LINK,include_in_brief:true,next_run_at:'2099-01-01T00:00:00Z'});
  store.save('watch_observations',{topic_id:topic.id,url:LINK,status:200,content:SAME,observed_at:'2026-11-09T20:00:00Z',changed:true,comparison:{published:'2026-11-05'}});
 }

 const recoveryChecks=[],draftPhases=[],normalChecks=[];
 const kept=outcome==='surviving action'?'\n\nNext: skim the reading list.':'';
 const orphan=['body cut','trailing prose'].includes(outcome);
 const trailing=outcome==='trailing prose'?' The checklist exists.':'';
 const internal=orphan?INTERNAL_ACTION.slice(6):INTERNAL_ACTION;
 const amended=outcome.startsWith('amended ');
 const rehearsal=outcome==='amended rehearsal';
 const providerError=outcome.endsWith('provider error'),receiptError=failure?.receiptError||outcome.endsWith('receipt error');
 const failedCheck=failure?.failedCheck||(outcome.startsWith('source ')?SOURCE:DELIVERY);
 const accepted=['accepted','body cut','trailing prose','unheaded rewrite'].includes(outcome)||outcome==='surviving action'||!!shadow||amended&&outcome!=='amended refusal';
 const retainedRefusal=outcome.startsWith('retained ')||!!repeated;
 if(amended){
  fs.mkdirSync(path.join(root,'work'),{recursive:true});
  fs.writeFileSync(path.join(root,'work','promises'),'Broken fictional promise folder');
 }
 if(receiptError){
  const save=store.saveAsync.bind(store);
  store.saveAsync=async(table,fields)=>{
   if(table==='job_receipts'&&fields.check===failedCheck&&fields.draft_hash===hash(body+'\n\n'+GOAL_ACTION))throw Error('ENOSPC: fixture storage path');
   return save(table,fields);
  };
 }
 let sentenceRepairs=0;
 const provider=async input=>{
  if(input.kind==='morning-brief'){
   draftPhases.push(input.phase);
   return garden+'\n\n'+OTHER+'\n\n'+ACTION+trailing+kept;
  }
  if(input.kind==='brief-sentence-repair'){
   sentenceRepairs++;
   return {sentence:orphan||outcome==='unheaded rewrite'?INTERNAL_ACTION.slice(6):INTERNAL_ACTION};
  }
  const {draft}=input.context;
  if(draft.includes(GOAL_ACTION)){
   recoveryChecks.push(input.check);
   if(providerError&&input.check===failedCheck)throw Error('Fixture review unavailable');
   if(input.check===(repeated?.check||failure?.check||refusedCheck[outcome])){
    if(failedCut){
     const refusal=finding(CHECKED_WORK,'The required line is flagged.');
     refusal.rejection_scope='source-claims';
     refusal.rejected_source_ids=[checkedWork.id];
     refusal.findings.push(...finding(GOAL_ACTION,'The replacement did not pass review.').findings);
     return refusal;
    }
    if(repeated)return finding(SAME,'The meeting day is unsupported.',repeated.problem);
    if(retainedRefusal)return finding(SAME,'The meeting day is unsupported.');
    if(outcome.startsWith('truthy '))return JSON.stringify({...finding(GOAL_ACTION,'The replacement did not pass review.'),passed:'false'});
    return finding(GOAL_ACTION,'The replacement did not pass review.');
   }
  }else normalChecks.push(input.check);
  const original=orphan?ACTION.slice(6):ACTION;
  const sentence=[original,internal].find(line=>draft.includes(line));
  if(sentence&&input.check===DELIVERY)return finding(sentence,'The checklist is not reachable.');
  return {passed:true};
 };
 const result=await briefing({id:'brief-action-cut',rehearsal},{store,query,provider,now:NOW});
 if(failedCut){
  assert.equal(result.fallback,true);
  const saved=store.get('notes',result.record_id);
  const repair=query.rows('job_receipts').find(r=>r.kind==='brief-repair');
  assert.equal(repair.state,'failed');
  assert.equal(repair.error,(providerError?'An action recovery check did not complete.':'Could not save an action recovery check receipt.')+' A flagged sentence is in a line Godspeed requires word for word');
  assert.ok(repair.recheck_reasons.includes('The required line is flagged.'));
  assert.equal(store.get('job_receipts',saved.verification_id).kind,'brief-factual-fallback');
  assert.ok(saved.content.includes(GOAL_ACTION));
  return;
 }
 const records=rehearsal?new Store(result.rehearsal_workspace):store;
 const salvage=(retainedRefusal?[CHECKED_WORK,OTHER].join('\n\n'):body)+(trailing?'\n\n'+trailing.trim():'')+kept;
 const modelText=outcome==='surviving action'?salvage.replace(kept,'\n\n'+GOAL_ACTION+kept):shadow?salvage.replace(shadow,GOAL_ACTION+'\n\n'+shadow):salvage+(accepted?'\n\n'+GOAL_ACTION:'');
 const published=aged?modelText.replace(LINK,LINK+' It is from 5 November.')+'\n\nThis brief is thin today: nothing waits for your decision; only 0 fresh news items came in since 8 November.':modelText;
 const expected=(amended?'Your promises could not be checked today.\n\n':'')+published;
 const saved=rehearsal?null:store.get('notes',result.record_id);
 const ids=rehearsal?result.verification_ids:[saved.verification_id,saved.delivery_verification_id];
 const evidence=ids.map(id=>records.get('job_receipts',id));
 const repair=rehearsal?records.get('job_receipts',evidence[0].cut_receipt_id):store.get('job_receipts',saved.cut_receipt_id);
 assert.equal(rehearsal?result.draft_hash:saved.content,rehearsal?hash(expected):expected);
 assert.equal(result.cut,true);
 assert.equal(result.fallback,undefined);
 assert.deepEqual(draftPhases,['write','one-rewrite']);
 assert.equal(sentenceRepairs,1);
 const noRecovery=['voice rule','duplicate','no goal'].includes(outcome);
 assert.deepEqual(normalChecks,[SOURCE,DELIVERY,SOURCE,DELIVERY,SOURCE,DELIVERY]);
 assert.deepEqual(recoveryChecks,noRecovery?[]:(providerError||receiptError)&&failedCheck===SOURCE?[SOURCE]:normalChecks.slice(0,2));
 assert.deepEqual(repair.changes.map(c=>[c.action,c.sentence]),[['rewrite',orphan?ACTION.slice(6):ACTION],['drop-sentence',internal],...(repeated?Array.from({length:5},(_,i)=>[i>=3&&repeated.problem==='core-unsupported'?'cut-item':'drop-sentence',SAME]):retainedRefusal?[['drop-sentence',SAME]]:[])]);
 assert.equal(repair.repaired_hash,hash(modelText));
 if(retainedRefusal)assert.ok(repair.recheck_reasons.includes('The meeting day is unsupported.'));
 assert.equal(repair.error,providerError?'An action recovery check did not complete.':receiptError?'Could not save an action recovery check receipt.':undefined);
 if(accepted){
  assert.equal(repair.state,'verified');
  if(amended){
   assert.equal(evidence[0].kind,'brief-final-check');
   assert.equal(evidence[0].id,evidence[1].id);
   assert.equal(evidence[0].draft_hash,hash(expected));
   assert.equal(evidence[0].cut_receipt_id,repair.id);
  }
  const exact=amended?[evidence[0].verification_id,evidence[0].delivery_verification_id].map(id=>records.get('job_receipts',id)):evidence;
  assert.deepEqual(exact.map(receipt=>receipt.check),[SOURCE,DELIVERY]);
  for(const receipt of exact){
   assert.equal(receipt.state,'verified');
   assert.equal(receipt.draft_hash,hash(modelText));
  }
 }else{
  assert.equal(repair.state,'dropped-after-recheck');
  if(!amended)assert.deepEqual(ids,[repair.id,repair.id]);
 }
 const ready=query.rows('notifications').filter(n=>n.status==='ready');
 if(rehearsal){assert.equal(ready.length,0);assert.equal(briefs(query).length,0);}
 else{
  assert.equal(ready.length,1);
  assert.equal(ready[0].record_id,saved.id);
  assert.equal(ready[0].verification_id,saved.verification_id);
  if(outcome==='amended refusal'){
   const publishedCheck=store.get('job_receipts',ready[0].verification_id);
   assert.equal(publishedCheck.kind,'brief-final-check');
   assert.equal(publishedCheck.draft_hash,hash(saved.content));
   assert.equal(publishedCheck.cut_receipt_id,repair.id);
   assert.deepEqual([publishedCheck.verification_id,publishedCheck.delivery_verification_id],[repair.id,repair.id]);
  }
 }
});

const scenario=fs.readFileSync(new URL('../../scenarios/first-day.sh',import.meta.url),'utf8');
const actionPredicate=scenario.slice(scenario.indexOf('const nextLine=brief'),scenario.indexOf('const manifest=JSON.parse'));
function assertReaderAction(brief){
 assert.ok(actionPredicate.includes('the saved brief has no concrete next action'));
 runInNewContext(actionPredicate,{brief,fail:message=>assert.fail(message)});
}

const CUT_BODY=INTERNAL_ACTION.slice(6), ORIGINAL_BODY=ACTION.slice(6);
const KEEP_ACTION='Review the fictional menu.';
const relocated=[...shadowHeadings.flatMap(heading=>['',' The sky is grey.'].map(body=>[
 'shadow '+heading+JSON.stringify(body),heading+':'+body+'\n\nNext: '+KEEP_ACTION,[],
])),...shadowHeadings.slice(4).flatMap(heading=>[
 ...['**','__','`'].map(mark=>['decorated '+mark+heading,mark+heading+':'+mark+' '+KEEP_ACTION,[]]),
 ['edited '+heading,heading+': The sky is grey. '+CALENDAR,[CALENDAR]],
 ...['wording','core-unsupported'].map(problem=>[
  'same line '+heading+' '+problem,heading+': '+ORIGINAL_BODY+' '+KEEP_ACTION,[],problem,
 ]),
]),['inline action','Next: After lunch, review the fictional menu.',[]],
 ['list action','Today:\n- Review the fictional menu.',[]],
 ['fully decorated action','**Next: '+KEEP_ACTION+'**',[]]];
for(const [name,extra,otherCuts,problem] of relocated)
test('the first-day reader can act after a final cut with '+name,async t=>{
 const {store,query}=workspace(t);
 store.save('work_items',{title:'Write the fictional checklist',state:'verified',verified_at:NOW.toISOString()});
 const result=await briefing({id:'reader-action-cut'},{store,query,now:NOW,provider:async input=>{
  if(input.kind==='morning-brief')return [SAME,OTHER,problem?extra:[ACTION,extra].join('\n\n')].join('\n\n');
  if(input.kind==='brief-sentence-repair')return {sentence:CUT_BODY};
  const {draft}=input.context;
  if(input.check===DELIVERY&&draft.includes(ORIGINAL_BODY))return finding(ORIGINAL_BODY,'No reachable checklist.');
  if(input.check===DELIVERY&&draft.includes(CUT_BODY)){
   const refusal=finding(CUT_BODY,'An internal path is still unreachable.',problem);
   refusal.findings.push(...otherCuts.map(sentence=>finding(sentence,'No calendar record.').findings[0]));
   return refusal;
  }
  return {passed:true};
 }});
 const ready=query.rows('notifications').find(n=>n.status==='ready');
 const saved=store.get('notes',ready.record_id);
 assert.equal(ready.record_id,result.record_id);
 assert.equal(store.get('job_receipts',ready.verification_id).repaired_hash??store.get('job_receipts',ready.verification_id).draft_hash,hash(saved.content));
 for(const part of [CHECKED_WORK,SAME,OTHER])assert.ok(saved.content.includes(part),saved.content);
 for(const part of [ORIGINAL_BODY,CUT_BODY,...otherCuts])assert.ok(!saved.content.includes(part),saved.content);
 if(extra.includes(KEEP_ACTION)){
  assert.equal(saved.content.split(KEEP_ACTION).length,2,saved.content);
  assert.ok(!saved.content.includes(GOAL_ACTION),saved.content);
 }
 assertReaderAction(saved.content);
});

for(const [name,firstDraft] of [
 ['no action',SAME],
 ['a voice cut',SAME+'\n\nNext: Review the forbidden checklist.'],
 ['a list action cut by voice',SAME+'\n\nToday:\n- Review the forbidden checklist.'],
 ['a bare carriage return',SAME+'\rNext: Review the fictional menu.'],
 ['factual residue',SAME+'\n\nNext: Review the forbidden checklist. The schedule is full.'],
]){
 test('saved first-day action after '+name,async t=>{
  const {root,store,query}=workspace(t);
  fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\nBANNED-WORD: forbidden\n```\n');
  store.save('work_items',{title:'Write the fictional checklist',state:'verified',verified_at:NOW.toISOString()});
  const result=await briefing({id:'recover-action'},{store,query,now:NOW,provider:async input=>{
   if(input.kind==='morning-brief')return firstDraft+'\n\n'+OTHER;
   return {passed:true};
  }});
  const saved=store.get('notes',result.record_id);
  assertReaderAction(saved.content);
  assert.doesNotMatch(saved.content,/forbidden|\r/);
  for(const part of [CHECKED_WORK,SAME,OTHER,...(name==='factual residue'?['The schedule is full.']:[])])assert.ok(saved.content.includes(part),saved.content);
  assert.equal(briefs(query).length,1);
  const ready=query.rows('notifications').find(n=>n.status==='ready');
  assert.equal(ready.record_id,saved.id);
  assert.equal(store.get('job_receipts',ready.verification_id).draft_hash,hash(saved.content));
 });
}

test('a second cut replaces a refused moved instruction and preserves an independent fact',async t=>{
 const {store,query}=workspace(t);
 store.save('work_items',{title:'Write the fictional checklist',state:'verified',verified_at:NOW.toISOString()});
 const moved='Next: Review the fictional menu.',fact='The kitchen is open.';
 const result=await briefing({id:'moved-instruction-refused'},{store,query,now:NOW,provider:async input=>{
  if(input.kind==='morning-brief')return [ACTION,'**Next:** Review the fictional menu. '+fact,OTHER].join('\n\n');
  if(input.kind==='brief-sentence-repair')return {sentence:INTERNAL_ACTION};
  if(input.check!==DELIVERY)return {passed:true};
  const {draft}=input.context;
  if(draft.includes(ACTION))return finding(ACTION,'No reachable checklist.');
  if(draft.includes(INTERNAL_ACTION))return finding(INTERNAL_ACTION,'Internal path.');
  if(draft.includes(moved))return finding(moved,'The menu is unavailable.');
  return {passed:true};
 }});
 const saved=store.get('notes',result.record_id);
 assertReaderAction(saved.content);
 for(const part of [CHECKED_WORK,GOAL_ACTION,fact,OTHER])assert.ok(saved.content.includes(part),saved.content);
 assert.doesNotMatch(saved.content,/review the fictional menu/i);
 assert.equal(store.get('job_receipts',saved.verification_id).draft_hash,hash(saved.content));
});

test('a completed source refusal survives interrupted required sentence recheck',async t=>{
 const {store,query}=workspace(t);
 const disputed=store.save('deadlines',{title:'Submit fictional disputed form',status:'open',due_at:'2026-11-12T12:00:00Z'});
 const kept=store.save('deadlines',{title:'Submit fictional eligible form',status:'open',due_at:'2026-11-13T12:00:00Z'});
 const result=await briefing({id:'interrupted-recheck'},{store,query,now:NOW,provider:async input=>{
  if(input.kind==='morning-brief')return [CALENDAR,REST].join('\n\n');
  if(input.kind==='brief-sentence-repair')return {sentence:disputed.title+'.'};
  if(input.context.draft.includes(CALENDAR))return input.check===DELIVERY?finding(CALENDAR,'Remove the calendar claim.'):{passed:true};
  if(input.check===DELIVERY)throw Error('Fixture delivery review interrupted');
  return {...finding(disputed.title+'.','Disputed obligation.'),rejection_scope:'source-claims',rejected_source_ids:[disputed.id]};
 }});
 const saved=store.get('notes',result.record_id),receipt=store.get('job_receipts',saved.verification_id);
 assert.equal(receipt.kind,'brief-factual-fallback');
 assert.deepEqual(receipt.rejected_source_ids,[disputed.id]);
 assert.ok(receipt.all_reasons.includes('Disputed obligation.'));
 assert.ok(!saved.content.includes(disputed.title),saved.content);
 assert.ok(saved.content.includes(kept.title),saved.content);
});

const FIRST='A fictional claim needs review.';
const FIRST_SPACED='A fictional  claim needs review.';
const SECOND='Another claim needs review.';
for(const phase of ['sentence recheck','action recovery']){
 for(const check of [SOURCE,DELIVERY]){
  for(const [firstProblem,secondProblem] of [['wording','wording'],['core-unsupported','wording'],['core-unsupported','core-unsupported'],['wording','core-unsupported']])
   test('settled text keeps refusals absent after '+phase+' '+check+' '+firstProblem+' then '+secondProblem,async t=>{
    await refusalCase(t,{phase,check,recreated:[firstProblem,secondProblem]});
   });
 }
}
for(const check of [SOURCE,DELIVERY]){
 for(const receiptError of [false,true]){
  for(const paraphrase of [false,true])
   test('unlocated '+check+' refusal survives recovery with receipt error '+receiptError+' and paraphrase '+paraphrase,async t=>{
    await refusalCase(t,{check,receiptError,unlocated:true,paraphrase});
   });
 }
}
test('both recovery refusals reach the published cut when the second receipt fails',async t=>{
 await refusalCase(t,{dual:true,receiptError:true,check:DELIVERY});
});

async function refusalCase(t,{phase='action recovery',check,recreated,receiptError,unlocated,paraphrase,dual}){
 const {store,query}=workspace(t);
 store.save('work_items',{title:'Write the fictional checklist',state:'verified',verified_at:NOW.toISOString()});
 const disputed=store.save('deadlines',{title:'Submit fictional disputed form',status:'open',due_at:'2026-11-12T12:00:00Z'});
 const eligible=store.save('deadlines',{title:'Submit fictional eligible form',status:'open',due_at:'2026-11-13T12:00:00Z'});
 const prose=recreated?FIRST+'\n\n'+SECOND+' '+FIRST_SPACED:dual?FIRST+'\n\n'+SECOND:FIRST;
 const intact=phase==='sentence recheck'?'Next: '+KEEP_ACTION:null;
 const recoveryBody=[CHECKED_WORK,SAME,prose,OTHER,GOAL_ACTION].join('\n\n');
 if(receiptError){
  const save=store.saveAsync.bind(store);
  store.saveAsync=async(table,fields)=>{
   if(table==='job_receipts'&&fields.check===check&&fields.draft_hash===hash(recoveryBody))throw Error('Fixture receipt unavailable');
   return save(table,fields);
  };
 }
 const refusal=()=>{
  if(unlocated)return {...finding(FIRST,'Unlocated claim refusal.'),rejection_scope:'source-claims',rejected_source_ids:[disputed.id],
   findings:paraphrase?[{sentence:'A paraphrase outside the brief.',problem:'wording'}]:undefined};
  const verdict=finding(FIRST,'First claim refused.',recreated?.[0]);
  if(recreated)verdict.findings.push(...finding(SECOND,'Second claim refused.',recreated[1]).findings);
  return verdict;
 };
 const result=await briefing({id:'settled-refusals'},{store,query,now:NOW,provider:async input=>{
  if(input.kind==='morning-brief')return [SAME,prose,OTHER,ACTION,intact].filter(Boolean).join('\n\n');
  if(input.kind==='brief-sentence-repair')return {sentence:INTERNAL_ACTION};
  const {draft}=input.context;
  if(draft.includes(ACTION)&&input.check===DELIVERY)return finding(ACTION,'No reachable checklist.');
  if(draft.includes(INTERNAL_ACTION)){
   if(phase==='sentence recheck'&&input.check===check){
    const verdict=refusal();
    verdict.findings.push(...finding(INTERNAL_ACTION,'Internal path.').findings);
    return verdict;
   }
   if(input.check===DELIVERY&&phase!=='sentence recheck')return finding(INTERNAL_ACTION,'Internal path.');
  }
  if(draft.includes(GOAL_ACTION)&&phase==='action recovery'){
   if(dual)return input.check===SOURCE?refusal():finding(SECOND,'Second claim refused.');
   if(input.check===check)return refusal();
  }
  return {passed:true};
 }});
 const ready=query.rows('notifications').find(n=>n.status==='ready'&&n.record_id===result.record_id);
 const saved=store.get('notes',ready.record_id);
 const repair=query.rows('job_receipts').find(r=>r.kind==='brief-repair');
 assert.equal(ready.record_id,result.record_id);
 assert.ok(!saved.content.includes(FIRST)&&!saved.content.includes(SECOND),saved.content);
 assert.ok(repair.recheck_reasons.includes(unlocated?'Unlocated claim refusal.':'First claim refused.'));
 if(unlocated){
  assert.ok(repair.recheck_reasons.some(reason=>reason.includes(check+' action recovery check')));
  assert.deepEqual(store.get('job_receipts',saved.verification_id).rejected_source_ids,[disputed.id]);
  assert.ok(!saved.content.includes(disputed.title),saved.content);
  assert.ok(saved.content.includes(eligible.title),saved.content);
 }
 if(receiptError)assert.match(repair.error,/Could not save an action recovery check receipt/);
 if(unlocated||recreated&&recreated.join('/')!=='wording/core-unsupported'){
  assert.equal(result.fallback,true);
  assert.equal(repair.state,'failed');
  assert.match(repair.error,unlocated?/without naming its sentences/:/still contains refused text/);
 }else{
  assert.equal(result.fallback,undefined);
  assert.ok(repair.recheck_reasons.some(reason=>reason.includes('Second claim refused.')));
  if(intact)assertReaderAction(saved.content);
  if(dual){
   assert.equal(saved.content,[CHECKED_WORK,SAME,OTHER].join('\n\n'));
   assert.equal(ready.verification_id,repair.id);
   assert.equal(repair.repaired_hash,hash(saved.content));
  }
 }
}

test('when the source check refuses every sentence, the honest note is saved and the routine exits 0',async t=>{
 const {root,store}=workspace(t);
 store.save('deadlines',{title:'Submit the fictional reading plan',status:'open',due_at:'2027-01-15T12:00:00Z',timezone:'Europe/Berlin'});
 // Every draft is refused, as last night: a source claim with no record named and no sentence named.
 const server=http.createServer((request,response)=>{let body='';request.on('data',c=>body+=c);request.on('end',()=>{
  const input=JSON.parse(JSON.parse(body).messages[1].content);
  const answer=input.check==='source-facts'?{passed:false,reason:'No calendar read appears in the sources.',rejection_scope:'source-claims',rejected_source_ids:[]}:input.check?{passed:true,reason:'Clear.'}:CALENDAR+'\n\n'+REST;
  response.setHeader('Content-Type','application/json');response.end(JSON.stringify({choices:[{message:{content:typeof answer==='string'?answer:JSON.stringify(answer)}}]}));
 });});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 fs.mkdirSync(path.join(root,'.godspeed'),{recursive:true});
 fs.writeFileSync(path.join(root,'.godspeed','provider.json'),JSON.stringify({url:`http://127.0.0.1:${server.address().port}/v1/chat/completions`,key:'made-up',model:'made-up'}));
 const script=fileURLToPath(new URL('../scripts/morning-brief.mjs',import.meta.url));
 const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning',script,'--godspeed',root],{env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json')}});
 let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);
 const timer=setTimeout(()=>child.kill(),120000);
 const status=await new Promise(resolve=>child.on('close',resolve));clearTimeout(timer);
 assert.equal(status,0,stderr);
 assert.match(stdout,/^Your full morning briefing for \d{4}-\d{2}-\d{2} could not be written today, because the checks refused what was drafted\. A repair item has been opened for it\.\s+One of your saved goals is Read the fictional reading list\.\s+Next: open Submit the fictional reading plan and choose the first step to finish before 2027-01-15\.\s*$/);
 const fresh=new QueryService(new Store(root)),notes=briefs(fresh);
 assert.equal(notes.length,1);assert.equal(notes[0].fallback,true);assert.equal(notes[0].content.trim(),stdout.trim());
 assert.doesNotMatch(notes[0].content,/calendar|review the fictional reading list/i,'none of the refused draft claims reaches the fallback');
 const receipt=fresh.rows('job_receipts').find(r=>r.kind==='brief-factual-fallback');
 assert.equal(receipt.honest_note,true);assert.match(receipt.rejected_draft,/calendar/);
 assert.equal(fresh.rows('work_items').filter(w=>w.kind==='repair'&&w.note_id===notes[0].id).length,1);
 const before=JSON.stringify(notes),chat=spawn(process.execPath,[script,'--saved','--godspeed',root],{env:{...process.env,GODSPEED_WORKSPACE:root}});
 let chatOut='',chatErr='';chat.stdout.on('data',c=>chatOut+=c);chat.stderr.on('data',c=>chatErr+=c);
 const chatStatus=await new Promise(resolve=>chat.on('close',resolve));
 assert.equal(chatStatus,0,chatErr);assert.equal(chatOut.trim(),notes[0].content.trim(),'chat returns the saved fallback without redrafting');
 assert.equal(JSON.stringify(briefs(new QueryService(new Store(root)))),before,'chat writes no second brief');
});

test('the public job API saves a factual fallback that says its checks failed',async t=>{
 const {root}=workspace(t),provider=async input=>input.kind==='brief-verification'
  ?{passed:false,reason:'The fictional draft is not useful enough.',rejection_scope:'non-source',rejected_source_ids:[]}
  :CALENDAR+'\n\n'+REST;
 const service=await createService({root,port:0,provider}),base='http://127.0.0.1:'+service.address.port;
 t.after(()=>service.close());
 service.store.save('settings',{id:'installation',owner:service.store.device,timezone:'Europe/Berlin'});
 service.store.save('deadlines',{title:'Submit the fictional reading plan',status:'open',due_at:'2027-01-15T12:00:00Z',timezone:'Europe/Berlin'});
 service.store.save('jobs',{id:'public-brief',kind:'morning-brief',owner:service.store.device,paused:false,next_run:'2020-01-01T00:00:00Z',interval_ms:86400000,state:'pending'});
 const response=await fetch(base+'/api/jobs/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:'public-brief'})});
 const payload=await response.json();assert.equal(response.status,200,JSON.stringify(payload));
 assert.equal(payload.results.find(result=>result.id==='public-brief')?.state,'verified',JSON.stringify(payload));
 const saved=briefs(service.query).at(-1);
 assert.match(saved.content,/^Your full morning briefing for \d{4}-\d{2}-\d{2} could not be written today, because the checks refused what was drafted\./);
 assert.match(saved.content,/Next: Ask Godspeed to work on Read the fictional reading list and show you one concrete result today\./);
 assert.doesNotMatch(saved.content,/Nothing from the calendar needs attention|review the fictional reading list and pick one chapter/);
 assert.equal(saved.fallback,true);
});
