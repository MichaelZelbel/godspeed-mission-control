// THE BRIEF'S CHECKS GIVE A VERDICT AGAIN (2.0.0-beta.44, ticket 28, #1510). After ticket 14 gave each check
// a limit of 1,000 tokens, all four checks of a real first-day brief came back as "no valid verdict" and the
// person got the fallback note. A model that thinks before it answers spends part of that limit thinking,
// and the verdict was read only when the whole answer was JSON. Now the verdict is read wherever the answer
// holds one, the check's call leaves room for the thinking, and when there is no verdict the check still
// fails and its receipt says why. The AI here is a stand-in on this computer; everything is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {modelProvider} from '../core/runtime.mjs';
import {briefing} from '../core/briefing.mjs';
import {reasonKind} from '../core/brief-sent.mjs';
import {readAnswer,ANSWER_PROBLEMS,CHECK_OUTPUT_TOKENS,CHECK_ANSWER_TOKENS,tokensOf} from '../core/brief-writing.mjs';
import {asDraft} from './brief-draft.mjs';
import {sentNote} from './sent-brief.mjs';

const VERDICT={passed:true,reason:'Every fictional sentence is supported by the {cited} items.',rejection_scope:'non-source',rejected_source_ids:[]};
const JSON_VERDICT=JSON.stringify(VERDICT,null,1);
const REFUSED={passed:false,reason:'The fictional claim has no source.',rejection_scope:'non-source',rejected_source_ids:[]};

// READING THE ANSWER --------------------------------------------------------------------------------

test('a verdict is read when it is the whole answer, in a fence, or between sentences',()=>{
 const answers={
  'the whole answer':JSON_VERDICT,
  'in a fence':'```json\n'+JSON_VERDICT+'\n```',
  'in a fence with a sentence before it':'Here is my verdict on the fictional draft:\n\n```json\n'+JSON_VERDICT+'\n```',
  'in a fence with a sentence after it':'```json\n'+JSON_VERDICT+'\n```\nThe draft reads well.',
  'between sentences, with no fence':'I checked each sentence. '+JSON_VERDICT+' That is my verdict.',
  'after a brace in a sentence':'The {id} of each item matched. '+JSON_VERDICT,
  'said twice the same way':JSON_VERDICT+'\n\nAgain: '+JSON_VERDICT,
 };
 for(const [shape,answer] of Object.entries(answers)){
  const read=readAnswer(answer,'passed');
  assert.equal(read.problem,null,shape);assert.deepEqual(read.value,VERDICT,shape);
 }
 // A stand-in or a route may hand the answer back as an object already.
 assert.deepEqual(readAnswer(VERDICT,'passed'),{value:VERDICT,problem:null});
 // A failing verdict is read as failing, with its findings.
 const findings=[{sentence:'The fictional choir meets on {Thursday}.',problem:'wording',reason:'No "Thursday" in the items.'}];
 assert.deepEqual(readAnswer('Verdict:\n```\n'+JSON.stringify({...REFUSED,findings})+'\n```','passed').value,{...REFUSED,findings});
});

test('with no verdict in the answer, the reader says which case it was, and nothing is read as passed',()=>{
 const cut=JSON_VERDICT.slice(0,JSON_VERDICT.indexOf('rejection_scope'));
 assert.match(cut,/"passed": true/,'the cut answer had already said passed');
 const cases=[
  ['empty','',''],['empty','only spaces','  \n '],['empty','no answer at all',undefined],
  ['cut-off','cut off in the verdict',cut],['cut-off','cut off inside a fence','```json\n'+cut],
  ['cut-off','cut off inside a findings list',JSON.stringify({...REFUSED,findings:[{sentence:'One.',problem:'wording',reason:'Fictional.'}]}).slice(0,-30)],
  ['cut-off','a second verdict cut off after the first',JSON_VERDICT+'\nCorrection: {"passed": fal'],
  ['no-json','words only','The fictional draft passes every check.'],
  ['no-json','a shape, not JSON','Return {passed:boolean} as asked.'],
  ['no-field','JSON without passed','```json\n{"reason":"Fictional."}\n```'],
  ['no-field','an object without passed',{reason:'Fictional.'}],
  ['two-answers','two verdicts that disagree',JSON_VERDICT+' On second thought: '+JSON.stringify(REFUSED)],
 ];
 for(const [problem,shape,answer] of cases){
  const read=readAnswer(answer,'passed');
  assert.equal(read.problem,problem,shape);assert.equal(read.value,null,shape);
  assert.ok(ANSWER_PROBLEMS.includes(read.problem),shape);
 }
});

test('the sentence repair reads its {sentence} the same way',()=>{
 assert.deepEqual(readAnswer('Here is the rewrite:\n```json\n{"sentence":"The fictional choir meets on Thursday."}\n```','sentence').value,{sentence:'The fictional choir meets on Thursday.'});
 assert.equal(readAnswer('{"sentence":"The fictional choir me','sentence').problem,'cut-off');
 assert.equal(readAnswer(JSON_VERDICT,'sentence').problem,'no-field');
});

test('a check may write more than the verdict it is asked for, so thinking first leaves room for the answer',()=>{
 assert.ok(CHECK_OUTPUT_TOKENS>=4*CHECK_ANSWER_TOKENS,'the call\'s limit holds thinking and a full verdict');
});

// THE BRIEF, WITH A STAND-IN AI BEHIND THE SETTINGS CONNECTION ---------------------------------------

const NOW=new Date('2026-12-08T07:00:00Z');
const LINE='The fictional reading club meets on Saturday.';
const NEXT='Next: review the fictional reading list and pick one chapter.';
// What a model that thinks before it answers spends first, from the call's own limit.
const THINKING=1500;

function workspace(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-check-verdict-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 fs.mkdirSync(path.join(root,'profile'),{recursive:true});fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\n\n```\n');
 store.save('goals',{title:'Read the fictional reading list',status:'adopted'});
 return {root,store,query:new QueryService(store)};
}
// A stand-in AI answering the chat-completions requests the Settings connection sends (runtime.mjs
// modelProvider): it thinks THINKING tokens, then writes its answer and stops where the call's max_tokens
// runs out, as a model that thinks by default does. check(input) is what a check writes.
async function standIn(t,check){
 const calls=[];
 const server=http.createServer((request,response)=>{let body='';request.on('data',c=>body+=c);request.on('end',()=>{
  const sent=JSON.parse(body),input=JSON.parse(sent.messages[1].content);
  calls.push({kind:input.kind,check:input.check||null,max_tokens:sent.max_tokens});
  const answer=input.kind==='brief-verification'?check(input):input.kind==='brief-sentence-repair'?'{"sentence":""}':asDraft(LINE+'\n\n'+NEXT);
  const room=Math.max(0,sent.max_tokens-THINKING),text=tokensOf(answer)<=room?answer:answer.slice(0,room*4);
  response.setHeader('Content-Type','application/json');response.end(JSON.stringify({choices:[{message:{content:text},finish_reason:text===answer?'stop':'length'}]}));
 });});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 return {calls,provider:modelProvider({url:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',key:'made-up-key',model:'made-up-model'})};
}
async function brief(t,check){
 const env=workspace(t),{calls,provider}=await standIn(t,check);
 const result=await briefing({id:'brief-check-verdict'},{store:env.store,query:env.query,provider,now:NOW});
 const receipts=env.query.rows('job_receipts');
 return {result,calls,note:result.brief_day?sentNote(env.store,result):null,
  checks:receipts.filter(r=>['brief-verification','brief-delivery-verification'].includes(r.kind)),fallback:receipts.find(r=>r.kind==='brief-factual-fallback')};
}

for(const [shape,wrap] of [
 ['a plain verdict',verdict=>JSON.stringify(verdict)],
 ['a verdict in a fence with a sentence before it',verdict=>'I read every fictional sentence against its items.\n\n```json\n'+JSON.stringify(verdict,null,2)+'\n```'],
 ['a verdict in a fence with a sentence after it',verdict=>'```json\n'+JSON.stringify(verdict,null,2)+'\n```\nNothing else needs a change.'],
])
test('the checks read '+shape+' from a model that thinks first, and the person gets the AI\'s own brief',async t=>{
 const {result,calls,note,checks,fallback}=await brief(t,()=>wrap(VERDICT));
 assert.equal(result.fallback,undefined,'the brief is the AI\'s draft, not the fallback note');
 assert.ok(note.content.includes(LINE),note.content);
 assert.equal(checks.length,2,'one draft, its two checks');
 for(const receipt of checks){assert.equal(receipt.state,'verified');assert.equal(receipt.verdict.passed,true);assert.equal(receipt.verdict_problem,undefined);}
 assert.equal(fallback,undefined);
 // Each check's call leaves the room a verdict needs after the thinking.
 for(const call of calls.filter(c=>c.kind==='brief-verification'))assert.equal(call.max_tokens,CHECK_OUTPUT_TOKENS);
 assert.ok(CHECK_OUTPUT_TOKENS-THINKING>=CHECK_ANSWER_TOKENS);
});

for(const [problem,shape,answer] of [
 ['cut-off','cut off mid-way, after it said passed',()=>'```json\n'+JSON_VERDICT.slice(0,JSON_VERDICT.indexOf('rejection_scope'))],
 ['empty','empty',()=>''],
 ['no-json','words with no JSON',()=>'The fictional draft passes.'],
])
test('a check whose answer is '+shape+' has failed, its receipt says '+problem+', and the draft is rewritten once, then replaced by the fallback',async t=>{
 const {result,calls,note,checks,fallback}=await brief(t,answer);
 assert.equal(result.fallback,true);
 assert.match(note.content,/^Your full morning briefing for \d{4}-\d{2}-\d{2} could not be written today, because the checks refused what was drafted\./);
 assert.equal(calls.filter(c=>c.kind==='morning-brief').length,2,'the draft and its one rewrite');
 assert.equal(checks.length,4,'two drafts, two checks each');
 for(const receipt of checks){
  assert.equal(receipt.state,'failed');assert.equal(receipt.verdict.passed,false);
  assert.equal(receipt.verdict_problem,problem);
 }
 assert.deepEqual(fallback.all_reasons.kinds,['no-verdict']);assert.equal(fallback.all_reasons.count,4);
 assert.equal(reasonKind('Briefing check returned no verdict: its answer was cut off before its JSON closed'),'no-verdict');
});
