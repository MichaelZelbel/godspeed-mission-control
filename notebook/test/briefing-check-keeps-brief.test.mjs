// THE SOURCE CHECK NEVER COSTS THE PERSON THEIR BRIEF (#491). In the nightly run of 13 November 2026
// the AI opened the brief with "nothing from the calendar needs attention" while no calendar was read;
// the source check refused it, naming no record (there is none to name), and the routine exited 1
// with no brief at all. Now the refused sentence is dropped and the rest is saved, and when nothing
// passes the short honest note is saved, built from no fact of the sources. Everything here is made up.
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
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
 const accepted=['accepted','body cut','trailing prose','unheaded rewrite'].includes(outcome)||!!shadow||amended&&outcome!=='amended refusal';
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
    if(outcome.startsWith('truthy '))return JSON.stringify({passed:'false',reason:'The replacement did not pass review.'});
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
 const modelText=shadow?salvage.replace(shadow,GOAL_ACTION+'\n\n'+shadow):salvage+(accepted?'\n\n'+GOAL_ACTION:'');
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
 const noRecovery=['voice rule','duplicate','no goal','surviving action'].includes(outcome);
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
