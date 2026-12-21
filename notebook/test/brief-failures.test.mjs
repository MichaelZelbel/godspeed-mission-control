// EVERY WAY A BRIEF CAN FAIL STILL DELIVERS A REAL BRIEF AND NEVER AN ERROR SENTENCE (20 December 2026).
//
// Since release 2.0.0-beta.44 (ticket 17, #1465) a brief that could not be written was replaced by one
// sentence saying so. Michael, 20 December 2026: "don't throw error messages at me ... do your job." Now
// the AI's own answer (a 402 "insufficient credits", a 401, a refused connection, a timeout) is still read
// for its kind, and the brief is built from the records without any AI. When even that cannot be built,
// nothing goes out: the day is kept as failed for the dashboard and Settings, Routines, and Mission Control
// gets a repair item. The checker records unconfirmed delivery without replaying the brief, and the
// evening check tells a calendar link that answers 404 that evening, in the brief's language. The wrapper
// and the chat hook are in brief-failures.test.py, run from here. Nothing here calls a real AI, Telegram
// or any other service: the AI is a stand-in on this computer, Telegram a function. Every name, key and
// address is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {QueryService} from '../core/query.mjs';
import {lastRunWords} from '../ui/src/local/routine-row.mjs';
import {Telegram} from '../core/telegram.mjs';
import {Store} from '../core/records/store.mjs';
import {modelProvider,providerTimeoutMessage} from '../core/runtime.mjs';
import {aiFailed} from '../core/ai-outcome.mjs';
import {words,wordTable,briefTextForDelivery} from '../core/brief-words.mjs';
import {LANGUAGES} from '../core/brief-language.mjs';
import {sentBrief,saveSentBrief,updateSentBrief,forgetSentBrief,sentFolder} from '../core/brief-sent.mjs';
import {savedBriefToday,savedBriefAnswer,missingBriefAnswer} from '../core/briefing.mjs';
import {runMorningBrief} from '../scripts/morning-brief.mjs';
import {saveBriefSource} from '../core/brief-items.mjs';
import {readNotices} from '../core/notices.mjs';
import {BRIEF_SCRIPT,BRIEF_DELIVERY_JOB,BRIEF_DELIVERY_SCRIPT,EVENING_CHECK_JOB,EVENING_CHECK_SCRIPT,readNotebookRoutines} from '../core/notebook-routines.mjs';
import {NativeScheduler,deliveryCheckSchedule} from '../core/native-scheduler.mjs';
import {FAILURE_KINDS,failureKind,failureSentence,providerOfUrl,checkDelivery,briefNotice} from '../core/brief-failure.mjs';
import {checkBriefSources,briefSourceProbes} from '../core/connection-check.mjs';
import {checkRoutines} from '../core/routine-check.mjs';
import {httpsStandIn} from './https-stand-in.mjs';
import {jsonWriter} from './brief-draft.mjs';
import {assertNoErrorSentence} from './no-error-sentence.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const BRIEF=path.join(here,'..','scripts','morning-brief.mjs');
const KEY='sk-or-v1-madeupmadeupmadeupmadeup';
const python=process.env.GODSPEED_TEST_PYTHON||(process.platform==='win32'?'python':'python3');
const havePython=spawnSync(python,['--version']).status===0;

function workspace(t,installation={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-failures-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'Europe/Berlin',...installation});
 fs.mkdirSync(path.join(root,'profile'),{recursive:true});
 fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\n\n```\n');
 return {root,store};
}

// A stand-in for the AI's service on this computer: every request gets the one answer given.
async function aiStandIn(t,status,body){
 const server=http.createServer((request,response)=>{request.resume();request.on('end',()=>{response.writeHead(status,{'content-type':'application/json'});response.end(JSON.stringify(body));});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 return 'http://127.0.0.1:'+server.address().port+'/v1/chat/completions';
}
// What the real provider throws for one answer.
async function errorOf(url){
 const ai=modelProvider({url,key:KEY,model:'made-up/model',retryWaits:[]});
 try{await ai({kind:'morning-brief',contract:'Write.'});}catch(error){return error;}
 throw Error('the stand-in answered');
}
async function closedPort(){
 const server=http.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=server.address().port;await new Promise(resolve=>server.close(resolve));
 return 'http://127.0.0.1:'+port+'/v1/chat/completions';
}

test('each answer of the AI gives its kind and one sentence with its fix, in English, German and Korean',async t=>{
 const credit=await errorOf(await aiStandIn(t,402,{error:{code:402,message:'Insufficient credits. Add more using https://openrouter.ai/settings/credits'}}));
 const key=await errorOf(await aiStandIn(t,401,{error:{code:401,message:'No auth credentials found'}}));
 const refused=await errorOf(await closedPort());
 const timeout=aiFailed('unavailable',providerTimeoutMessage(300000));
 const cases=[[credit,'ai-credit'],[key,'ai-key'],[refused,'ai-unreachable'],[timeout,'timeout'],[Object.assign(new Error('The operation was aborted due to timeout'),{name:'TimeoutError'}),'timeout']];
 for(const [error,kind] of cases)assert.equal(failureKind(error),kind,String(error.message));
 // The ticket's own sentence, word for word.
 assert.equal(failureSentence('ai-credit','en',{provider:'OpenRouter'}),"This morning's brief could not be written: your AI account at OpenRouter has no credit left. Add credit there or connect another AI in Settings, Your AI, and ask me for today's brief.");
 for(const [error,kind] of cases)for(const language of ['en','de','ko']){
  const said=failureSentence(failureKind(error),language,{provider:'OpenRouter'});
  const key=kind==='timeout'?'failure.timeout':'failure.'+kind;
  assert.equal(said,words(language,key,{provider:'OpenRouter'}),kind+' in '+language);
  if(language!=='en')assert.notEqual(said,words('en',key,{provider:'OpenRouter'}),'not English in '+language);
  // No raw error text, no key, no address of the AI.
  for(const leak of [KEY,'127.0.0.1','HTTP','Insufficient','credentials',String(error.message)])assert.ok(!said.includes(leak),kind+' leaks '+leak);
 }
 // Without a name the sentence says "your AI"; nothing at all is the plain failure, with its own fix.
 assert.equal(failureSentence('ai-key','de'),words('de','failure.ai-key-unnamed'));
 assert.equal(failureKind(new Error('Something broke.')),'failed');
 assert.equal(failureKind(new Error('Something broke.'),{nothingRead:true}),'no-sources');
 assert.equal(providerOfUrl('https://openrouter.ai/api/v1/chat/completions'),'OpenRouter');
 assert.equal(providerOfUrl('https://user:'+KEY+'@llm.example/v1'),'llm.example','a host name only, never what stands before it');
});

test('every failure sentence has all 13 languages, and no dash',()=>{
 const keys=[...FAILURE_KINDS.map(kind=>'failure.'+kind),'failure.ai-credit-unnamed','failure.ai-key-unnamed','failure.ai-unreachable-unnamed','failure.delivery-unconfirmed',
  'without-ai.ai-credit','without-ai.ai-credit-unnamed','without-ai.ai-key','without-ai.ai-key-unnamed','without-ai.no-ai','news.area-nothing',
  'evening.gmail','evening.calendar','evening.telegram','chat.none-today'];
 // The retired openings of a refused brief are gone from the table.
 const retired=JSON.parse(fs.readFileSync(path.join(here,'..','core','brief-words.json'),'utf8'));
 for(const key of ['failure.checks-refused','failure.checks-refused-short','failure.rules-broke','news.none-checked'])assert.equal(retired[key],undefined,key);
 const table=JSON.parse(fs.readFileSync(path.join(here,'..','core','brief-words.json'),'utf8'));
 for(const key of keys){
  assert.ok(table[key],key);
  assert.deepEqual(Object.keys(table[key]).sort(),Object.keys(LANGUAGES).sort(),key);
  for(const [language,phrase] of Object.entries(table[key])){assert.ok(phrase.trim(),key+' '+language);assert.doesNotMatch(phrase,/[—–]/,key+' '+language);}
 }
});

// The routine's entry as Hermes runs it, against an AI with no credit left.
function runBrief(root,env,flags=[]){
 return new Promise(resolve=>{
  const child=spawn(process.execPath,[BRIEF,...flags,'--godspeed',root],{env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json'),...env}});
  let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);
  child.on('close',status=>resolve({status,stdout,stderr}));
 });
}
test('an AI with no credit left still brings a real brief, built without it, with a next step',async t=>{
 const {root}=workspace(t,{language:'de'});
 const url=await aiStandIn(t,402,{error:{code:402,message:'Insufficient credits. Add more using https://openrouter.ai/settings/credits'}});
 fs.mkdirSync(path.join(root,'.godspeed'),{recursive:true});
 fs.writeFileSync(path.join(root,'.godspeed','provider.json'),JSON.stringify({url,key:KEY,model:'made-up/model'}));
 const run=await runBrief(root,{GODSPEED_NOW:'2026-12-11T05:16:00Z'});
 assert.equal(run.status,0,'a brief went out: '+run.stderr);
 assert.match(run.stdout,new RegExp('^'+words('de','next.label'),'m'),'it carries the day\'s next step');
 assertNoErrorSentence(run.stdout,'the brief without AI');
 assert.ok(!run.stdout.includes(KEY)&&!run.stdout.includes('Insufficient'));
 const kept=sentBrief(root,'2026-12-11');
 assert.equal(kept.failed,undefined);assert.equal(kept.fallback,true);assert.equal(kept.text.trim(),run.stdout.trim());
 assert.equal(briefNotice(kept),null,'the dashboard has nothing to warn about');
 // It is today's brief: the next run sends nothing, and asking for it gives it.
 const again=await runBrief(root,{GODSPEED_NOW:'2026-12-11T05:50:00Z'});
 assert.equal(again.status,0,again.stderr);assert.equal(again.stdout,'');
 assert.equal(savedBriefToday(new Store(root),new Date('2026-12-11T09:00:00Z')).note.content.trim(),run.stdout.trim());
 // Only the person can fix this: no repair item for Mission Control.
 assert.ok(!new Store(root).list('work_items').some(item=>item.kind==='repair'),'no repair item');
});

test('an AI that does not answer is asked once more, then the brief is built without it and says nothing about it',async t=>{
 const {root}=workspace(t,{language:'en'});
 fs.mkdirSync(path.join(root,'.godspeed'),{recursive:true});
 fs.writeFileSync(path.join(root,'.godspeed','provider.json'),JSON.stringify({url:await closedPort(),key:KEY,model:'made-up/model'}));
 const run=await runBrief(root,{GODSPEED_NOW:'2026-12-11T05:16:00Z',GODSPEED_BRIEF_RETRY_PAUSE_MS:'0'});
 assert.equal(run.status,0,run.stderr);
 assert.match(run.stderr,/could not be written with AI \(ai-unreachable\)/);
 assert.match(run.stderr,/could not be written with AI again \(ai-unreachable\)/,'asked once more');
 assert.match(run.stdout,/^Next:/m);
 for(const key of ['without-ai.ai-credit','without-ai.ai-key','without-ai.no-ai'])assert.ok(!run.stdout.includes(words('en',key,{provider:'127.0.0.1'}).slice(0,30)),key);
 assertNoErrorSentence(run.stdout,'the brief without AI');
 assert.equal(sentBrief(root,'2026-12-11').fallback,true);
 // Mission Control is told, the person is not.
 assert.ok(new Store(root).list('work_items').some(item=>item.kind==='repair'&&item.brief_day==='2026-12-11'),'a repair item for Mission Control');
});

// A first writing that saved the day's brief and then failed: none was saved when the run began, so this
// run delivers it, and nothing is written a second time (review, 20 December 2026).
test('a brief this run saved before its writing failed is delivered by this run, not written again',async t=>{
 const {root}=workspace(t);let calls=0;
 const now=new Date('2026-12-11T05:16:00Z');
 const provider=async()=>{calls++;saveSentBrief(root,{day:'2026-12-11',text:'Your made-up brief, saved before the failure.'});throw Object.assign(Error('The AI did not answer in time'),{aiCause:'stalled'});};
 const outcome=await runMorningBrief({root,provider,now,pauseMs:0});
 assert.equal(calls,1,'not asked again');
 assert.equal(outcome.existing,false,'this run delivers it');
 assert.equal(outcome.text,'Your made-up brief, saved before the failure.');
});

test('when not even the brief without AI can be built, nothing is printed and Mission Control gets a repair item',async t=>{
 const {root}=workspace(t,{language:'de'});
 const run=await runBrief(root,{GODSPEED_NOW:'2026-12-11T05:16:00Z',GODSPEED_ORIGINAL_RUNTIME:'on'});
 assert.equal(run.status,3,run.stderr);
 assert.equal(run.stdout,'','nothing for the chat');
 const kept=sentBrief(root,'2026-12-11');
 assert.equal(kept.failed,true,'the dashboard and Settings, Routines show the day failed');
 assert.ok(new Store(root).list('work_items').some(item=>item.id==='repair-brief-none-2026-12-11'&&item.kind==='repair'));
 // The chat's own call prints nothing either, and keeps nothing more.
 const today=spawnSync(process.execPath,[BRIEF,'--today','--godspeed',root],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_NOW:'2026-12-11T06:00:00Z',GODSPEED_ORIGINAL_RUNTIME:'on'}});
 assert.equal(today.status,3,today.stderr);assert.equal(today.stdout,'');
 // A brief written later replaces the failed day.
 saveSentBrief(root,{day:'2026-12-11',text:'Your made-up brief.'});
 assert.equal((await runBrief(root,{GODSPEED_NOW:'2026-12-11T06:00:00Z'})).status,0,'a written brief is today\'s brief');
 assert.equal(sentBrief(root,'2026-12-11').failed,undefined);
});

// "Today's brief" in Telegram when none is saved (Mission Control's addition to this ticket): the sentence
// is the brief's own, in the brief's language, and a failed day says nothing, so the assistant writes it again.
test('with no brief saved, --none-today says so in the brief\'s language, and on a failed day says nothing',async t=>{
 const {root}=workspace(t,{language:'ja'});
 const noneToday=now=>spawnSync(process.execPath,[BRIEF,'--none-today','--godspeed',root],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_NOW:now}});
 const none=noneToday('2026-12-11T09:00:00Z');
 assert.equal(none.status,0,none.stderr);
 assert.equal(none.stdout,'今日の朝のブリーフィングは保存されていません。\n');
 assert.equal(sentBrief(root,'2026-12-11'),null,'it writes nothing');
 saveSentBrief(root,{day:'2026-12-11',text:failureSentence('timeout','ja'),failed:true,failure:{kind:'timeout'}});
 const failed=noneToday('2026-12-11T09:00:00Z');
 assert.equal(failed.status,0,failed.stderr);assert.equal(failed.stdout,'','a failed day goes to the assistant');
 // The notebook's chat steps aside the same way: the failure sentence asked the person to ask for it.
 // The chat reads the real clock, so this part uses today's real day in the zone.
 const store=new Store(root),realDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin'}).format(new Date());
 forgetSentBrief(root,realDay);
 assert.equal(missingBriefAnswer(store,'今日のブリーフィング'),words('ja','chat.no-brief-yet'));
 saveSentBrief(root,{day:realDay,text:failureSentence('timeout','ja'),failed:true,failure:{kind:'timeout'}});
 assert.equal(missingBriefAnswer(store,'今日のブリーフィング'),null);
});

test('--without-ai (and its older name --failed) builds the brief from the records without asking any AI',async t=>{
 for(const flag of ['--without-ai','--failed']){
  const {root}=workspace(t,{language:'ko'});
  const run=spawnSync(process.execPath,[BRIEF,flag,'timeout','--godspeed',root],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_NOW:'2026-12-11T05:16:00Z',GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json')}});
  assert.equal(run.status,0,run.stderr);
  assert.match(run.stdout,new RegExp('^'+words('ko','next.label'),'m'),flag);
  assertNoErrorSentence(run.stdout,flag);
  assert.equal(sentBrief(root,'2026-12-11').fallback,true);
 }
 const {root}=workspace(t,{language:'ko'});
 // A day that holds a brief written before the run was stopped keeps it, and the run delivers it.
 saveSentBrief(root,{day:'2026-12-11',text:'Your made-up brief.'});
 const written=spawnSync(process.execPath,[BRIEF,'--without-ai','timeout','--godspeed',root],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_NOW:'2026-12-11T05:20:00Z'}});
 assert.equal(written.status,0,written.stderr);assert.equal(written.stdout,'Your made-up brief.\n');
 // So does the routine's second try (--again), which the ordinary run would leave silent.
 const again=spawnSync(process.execPath,[BRIEF,'--again','--godspeed',root],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_NOW:'2026-12-11T05:21:00Z'}});
 assert.equal(again.status,0,again.stderr);assert.equal(again.stdout,'Your made-up brief.\n');
});

// The brief tells its own failure, in its language; the daily connection check's list of routines that
// failed twice does not tell it again in English. A brief that missed its time is still told there.
test('a brief that failed twice is not told again by the routine check, a brief that missed its time is',async t=>{
 const {store}=workspace(t),home=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-failures-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const now=Date.parse('2026-12-12T04:00:00Z'),ran='2026-12-11T04:16:30Z';
 fs.writeFileSync(path.join(home,'godspeed-routines-status.json'),JSON.stringify({brief:{failed:failureSentence('ai-credit','en',{provider:'OpenRouter'}),at:ran,failure_streak:2}}));
 const brief=over=>({id:'brief-job',name:'Morning brief',script:BRIEF_SCRIPT,workdir:store.root,enabled:true,schedule:{kind:'cron',expr:'16 5 * * *'},created_at:'2026-11-01T00:00:00Z',last_run_at:ran,last_status:'ok',next_run_at:'2026-12-12T04:16:00Z',...over});
 checkRoutines({store,home,day:'2026-12-12',timezone:'Europe/Berlin',now:()=>new Date(now),jobs:[brief()]});
 assert.deepEqual(readNotices(store).map(n=>n.text),[],'the failure is not told a second time');
 checkRoutines({store,home,day:'2026-12-12',timezone:'Europe/Berlin',now:()=>new Date(now),jobs:[brief({last_run_at:'2026-12-10T04:16:30Z',next_run_at:'2026-12-11T04:16:00Z'})]});
 assert.match(readNotices(store).map(n=>n.text).join('\n'),/"Morning brief" did not run when it was due/);
});

// THE DELIVERY CHECK. Hermes's record of the brief's run, as cron/jobs.py writes it (v1.0.0).
const RAN='2026-12-11T04:16:30Z';
const jobsWith=(root,fields)=>[{id:'brief-job',name:'Morning brief',script:BRIEF_SCRIPT,workdir:root,deliver:'telegram',schedule:{kind:'cron',expr:'16 5 * * *'},last_run_at:RAN,...fields}];
const after=minutes=>new Date(Date.parse(RAN)+minutes*60000);

test('only Hermes sends after a refusal, a partial send or a lost confirmation',async t=>{
 const cases=[
  {error:'Forbidden: bot was blocked by the user',none:true,received:[]},
  {error:'live adapter send delivered 1 of 2 chunks, then failed',received:['First chunk']},
  {error:'Gateway exited during delivery; send outcome is unknown and was not retried.',received:['The complete brief.']}
 ];
 for(const {error,none,received} of cases){
  const {root,store}=workspace(t,{language:'de'});
  const text='The complete brief.',day='2026-12-11';
  saveSentBrief(root,{day,text});
  const jobs=jobsWith(root,{last_status:'delivery_failed',last_delivery_error:error,last_delivery_reached_none:none});
  const sends=[...received],send=async message=>{sends.push(message.text);return true;};
  const look=minutes=>checkDelivery({store,jobs,now:after(minutes),send});
  for(const minutes of [5,10,20,30,120])await look(minutes);
  assert.deepEqual(sends,received,error);
  const kept=sentBrief(root,day);
  assert.equal(kept.text,text);
  assert.equal(kept.resends,undefined);
  assert.equal(kept.delivery_failed,after(5).toISOString());
  assert.equal(briefNotice(kept),words('de','failure.delivery-unconfirmed'));
 }
});

test('an installed check still honours an earlier successful resend and does not report a queued result as confirmed',t=>{
 const {root,store}=workspace(t);
 const day='2026-12-11';
 saveSentBrief(root,{day,text:'Your made-up brief.'});
 const look=(fields,minutes=10)=>checkDelivery({store,jobs:jobsWith(root,fields),now:after(minutes)});
 assert.equal(look({last_status:'ok'}).action,'reported-ok');
 assert.equal(look({last_status:'delivery_queued'}).action,'waiting');
 assert.equal(look({last_status:'ok',last_run_silent:true}).action,'waiting');
 const failed={last_status:'delivery_failed',last_delivery_error:'Forbidden: bot was blocked by the user'};
 assert.equal(look({...failed,deliver:'local'}).action,'no-target');
 assert.equal(look(failed,200).action,'outside-window');
 assert.equal(briefNotice(sentBrief(root,day)),null);
 assert.equal(look({last_status:'ok',last_delivery_unverified:['telegram:123']}).action,'unconfirmed');
 const notice=briefNotice(sentBrief(root,day));
 assert.equal(look({last_status:'delivery_queued'}).action,'waiting');
 assert.equal(look({last_status:'ok',last_run_silent:true}).action,'waiting');
 assert.equal(look({last_status:'ok'}).action,'reported-ok');
 assert.equal(look({last_status:'ok',last_run_at:after(2).toISOString(),canonical_completions:['another-run']}).action,'reported-ok');
 assert.ok(notice);
 assert.equal(briefNotice(sentBrief(root,day)),notice,'a later status without a Telegram receipt cannot erase the notice');
 const resends=[{at:after(10).toISOString(),ok:true}];
 updateSentBrief(root,day,{resends});
 assert.equal(look(failed,30).action,'delivered');
 assert.deepEqual(sentBrief(root,day).resends,resends);
 assert.equal(briefNotice(sentBrief(root,day)),null);
});

// 19 December 2026: Telegram took the failure sentence (message 1936), the notebook's mark that it went out
// met the writer lock, the older wrapper reported that as the delivery's error, and the check sent the
// same sentence again at 08:50.
test('a send Telegram took whose only problem was the notebook\'s mark is never sent again',async t=>{
 const {root,store}=workspace(t);
 saveSentBrief(root,{day:'2026-12-11',text:'This morning\'s brief could not be written.',failed:true,failure:{kind:'failed'}});
 const sent=[],send=async message=>{sent.push(message);return true;};
 const jobs=jobsWith(root,{last_status:'delivery_failed',last_delivery_error:'Delivered, but a question in it could not be marked as answerable in the notebook. Workspace is being written by another process'});
 for(const minutes of [10,20,30,60])assert.equal((await checkDelivery({store,jobs,now:after(minutes),send})).action,'delivered');
 assert.equal(sent.length,0,'never resent');
 const kept=sentBrief(root,'2026-12-11');assert.equal(kept.delivery_failed,undefined);assert.equal(kept.not_delivered,undefined);assert.equal(kept.resends,undefined);
});

// THE EVENING CHECK: a calendar whose secret link now answers 404.
test('the evening run tells a calendar link that answers 404, once, in the brief\'s language',async t=>{
 const {root,store}=workspace(t,{language:'de'});
 saveBriefSource(store,{id:'calendar-0badc0de',kind:'calendar',label:'Familie'});
 const stand=await httpsStandIn((request,response)=>{response.writeHead(404);response.end();});
 t.after(()=>stand.close());
 const ca=path.join(root,'stand-in-ca.pem');fs.writeFileSync(ca,stand.ca);
 const was=process.env.GODSPEED_CALENDAR_TEST_CA;process.env.GODSPEED_CALENDAR_TEST_CA=ca;
 t.after(()=>{if(was===undefined)delete process.env.GODSPEED_CALENDAR_TEST_CA;else process.env.GODSPEED_CALENDAR_TEST_CA=was;});
 const home=path.join(root,'.hermes');fs.mkdirSync(home,{recursive:true});
 const probes=()=>briefSourceProbes({store,home,env:{},linkOf:id=>id==='calendar-0badc0de'?stand.origin+'/secret-made-up/basic.ics':null});
 assert.deepEqual(Object.keys(probes()),['calendar:calendar-0badc0de','telegram'],'no mail source, so no Gmail check');
 // Telegram is checked only when the brief goes there.
 const briefTo=deliver=>{fs.mkdirSync(path.join(home,'cron'),{recursive:true});fs.writeFileSync(path.join(home,'cron','jobs.json'),JSON.stringify({jobs:[{id:'brief-job',script:BRIEF_SCRIPT,workdir:root,deliver}]}));};
 briefTo('local');assert.deepEqual(Object.keys(probes()),['calendar:calendar-0badc0de'],'a brief kept here needs no Telegram');
 briefTo('telegram');assert.deepEqual(Object.keys(probes()),['calendar:calendar-0badc0de','telegram']);
 const first=await checkBriefSources({store,day:'2026-12-11',probes:probes()});
 assert.deepEqual(first.told,['calendar:calendar-0badc0de']);
 const said=readNotices(store).filter(n=>n.id.includes('evening-calendar'));
 assert.equal(said.length,1);assert.equal(said[0].text,words('de','evening.calendar',{label:'Familie'}));
 assert.ok(!said[0].text.includes('secret-made-up'),'never the link');
 assert.equal(stand.requests.length,1,'the link was asked once');
 const second=await checkBriefSources({store,day:'2026-12-12',probes:probes()});
 assert.deepEqual(second.told,[],'told once while it lasts');
 assert.equal(readNotices(store).filter(n=>n.id.includes('evening-calendar')).length,1);
});

// THE TWO ROUTINES BESIDE THE BRIEF are made, moved, paused and removed with it, in its zone. A Hermes
// stand-in keeps its jobs the way Hermes does (cron/jobs.json).
function fakeHermes(home){
 let serial=0;const file=path.join(home,'cron','jobs.json'),read=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).jobs:[],write=jobs=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({jobs}));};
 const run=async(exe,args)=>{
  const [,verb,...rest]=args,flag=name=>{const i=rest.indexOf(name);return i===-1?null:rest[i+1];},jobs=read();
  if(verb==='create')jobs.push({id:'job'+(++serial),name:flag('--name'),schedule:{kind:'cron',expr:rest[0]},schedule_display:rest[0],script:flag('--script'),no_agent:args.includes('--no-agent'),deliver:flag('--deliver'),workdir:flag('--workdir'),timezone:flag('--timezone'),enabled:true,state:'scheduled'});
  if(verb==='edit'){const job=jobs.find(j=>j.id===rest[0]);if(flag('--schedule'))Object.assign(job,{schedule:{kind:'cron',expr:flag('--schedule')},schedule_display:flag('--schedule')});if(flag('--timezone'))job.timezone=flag('--timezone');}
  if(verb==='pause'||verb==='resume'){const job=jobs.find(j=>j.id===rest[0]);job.enabled=verb==='resume';job.state=verb==='resume'?'scheduled':'paused';}
  if(verb==='remove')return write(jobs.filter(j=>j.id!==rest[0])),{stdout:''};
  write(jobs);return {stdout:''};
 };
 return {run,jobs:read};
}
test('the delivery check and the evening check are made, moved, paused and removed with the brief, in its zone',async t=>{
 const {root,store}=workspace(t,{owner:'pc',timezone:'Asia/Tokyo',delivery:'notebook'});
 const home=path.join(root,'.hermes-home');fs.mkdirSync(home,{recursive:true});
 const hermes=fakeHermes(home),scheduler=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:hermes.run});
 const id=await scheduler.makeBrief('16 5 * * *');
 const job=script=>hermes.jobs().find(j=>j.script===script);
 assert.deepEqual([job(BRIEF_DELIVERY_SCRIPT).name,job(BRIEF_DELIVERY_SCRIPT).schedule.expr,job(BRIEF_DELIVERY_SCRIPT).deliver,job(BRIEF_DELIVERY_SCRIPT).no_agent,job(BRIEF_DELIVERY_SCRIPT).timezone],
  [BRIEF_DELIVERY_JOB,'*/10 5,6,7 * * *','local',true,'Asia/Tokyo'],'every 10 minutes for two hours after 05:16, on this computer');
 assert.deepEqual([job(EVENING_CHECK_SCRIPT).name,job(EVENING_CHECK_SCRIPT).schedule.expr,job(EVENING_CHECK_SCRIPT).no_agent,job(EVENING_CHECK_SCRIPT).timezone],[EVENING_CHECK_JOB,'0 20 * * *',true,'Asia/Tokyo']);
 assert.deepEqual(readNotebookRoutines(store).jobs.map(e=>e.key).filter(k=>['brief-delivery','connection-evening'].includes(k)).sort(),['brief-delivery','connection-evening']);
 // The brief moves to 07:30: the delivery check moves with it; the evening stays at 20:00.
 await scheduler.command(['edit',id,'--schedule','30 7 * * *']);await scheduler.followCollectionQuietly();
 assert.equal(job(BRIEF_DELIVERY_SCRIPT).schedule.expr,'*/10 7,8,9 * * *');assert.equal(job(EVENING_CHECK_SCRIPT).schedule.expr,'0 20 * * *');
 // Paused and resumed with it.
 await scheduler.control({id,paused:true});
 assert.equal(job(BRIEF_DELIVERY_SCRIPT).enabled,false);assert.equal(job(EVENING_CHECK_SCRIPT).enabled,false);
 await scheduler.control({id,paused:false});
 assert.equal(job(BRIEF_DELIVERY_SCRIPT).enabled,true);assert.equal(job(EVENING_CHECK_SCRIPT).enabled,true);
 // Removed with it.
 await scheduler.command(['remove',id]);await scheduler.followCollectionQuietly();
 assert.equal(job(BRIEF_DELIVERY_SCRIPT),undefined);assert.equal(job(EVENING_CHECK_SCRIPT),undefined);
 // A brief with no time of day has no delivery check.
 assert.equal(deliveryCheckSchedule('*/30 * * * *'),null);
 assert.equal(deliveryCheckSchedule('50 23 * * *'),'*/10 0,1,2,23 * * *','past midnight too');
});

test('the wrapper and the chat hook (brief-failures.test.py)',{skip:!havePython&&'no Python here'},()=>{
 const result=spawnSync(python,[path.join(here,'brief-failures.test.py'),'-v'],{encoding:'utf8',timeout:240000,env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 assert.equal(result.status,0,result.stdout+result.stderr);
});

test('every localized failure or fallback phrase is rejected with sample substitutions',()=>{
 for(const [key,row] of Object.entries(wordTable)){
  if(!/^(failure|without-ai)\./.test(key))continue;
  for(const [language,phrase] of Object.entries(row)){
   for(const name of ['Example (AI) + 1','Claude。']){
    const rendered=phrase.replace(/\{\w+\}/g,name);
    assert.throws(()=>assertNoErrorSentence('Before\n'+rendered+'\nAfter'),/carries (?:failure|without-ai)\./,key+' '+language);
    const delivered=briefTextForDelivery('Before。 '+rendered+' After.',name);
    assert.equal(delivered,'Before。  After.',key+' '+language);
   }
  }
 }
});

test('the configured provider name bounds a diagnosis inside an unfinished sentence',()=>{
 const name='Google AI Studio',phrase=words('en','without-ai.ai-key',{provider:name});
 assert.equal(briefTextForDelivery('Next: Review the list '+phrase+' before lunch.',name),'Next: Review the list  before lunch.');
});

test('the actual chat context contains no failure phrases in any brief language',{skip:!havePython&&'no Python here'},()=>{
 const result=spawnSync(python,[path.join(here,'brief-failures.test.py'),'--chat-contexts'],{encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stderr);
 const contexts=JSON.parse(result.stdout);
 assert.deepEqual(Object.keys(contexts).sort(),Object.keys(LANGUAGES).sort());
 for(const [language,context] of Object.entries(contexts))assertNoErrorSentence(context,'chat context '+language);
});

test('no AI and a refused key both deliver a next step without a failure notice',async t=>{
 for(const kind of ['no-ai','ai-key']){
  const {root,store}=workspace(t,{language:'de'});
  if(kind==='ai-key'){
   const url=await aiStandIn(t,401,{error:{message:'Refused key'}});
   fs.writeFileSync(path.join(store.state,'provider.json'),JSON.stringify({url,key:KEY,model:'fixture'}));
  }
  const run=await runBrief(root,{GODSPEED_NOW:'2026-12-11T05:16:00Z'});
  assert.equal(run.status,0,run.stderr);
  assert.match(run.stdout,new RegExp('^'+words('de','next.label'),'m'));
  assertNoErrorSentence(run.stdout,kind);
 }
});

test('legacy openings disappear from reused brief output while saved text stays intact',async t=>{
 const {root,store}=workspace(t);
 const opening=words('fr','without-ai.ai-credit',{provider:'backup.ai.example'});
 fs.writeFileSync(path.join(store.state,'provider.json'),JSON.stringify({url:'https://ai.example',key:KEY,model:'fixture'}));
 const variants=['ai-credit','ai-key'].flatMap(kind=>Object.keys(wordTable['without-ai.'+kind]).flatMap(language=>
  ['backup.ai.example','ai.example','Google AI Studio'].map(provider=>words(language,'without-ai.'+kind,{provider}))));
 const kept='Release news.\n\n'+opening+'\n\n'+variants.map(text=>'Next: Review your list '+text+' before lunch.').join('\n');
 const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin'}).format(new Date());
 saveSentBrief(root,{day,text:kept});
 const expected='Release news.\n\n'+variants.map(()=> 'Next: Review your list  before lunch.').join('\n');
 assert.equal(savedBriefAnswer(store,"Today's brief").content,expected);
 for(const flags of [['--saved'],['--today'],['--again'],['--without-ai','failed']]){
  const run=await runBrief(root,{},flags);
  assert.equal(run.status,0,run.stderr);
  assertNoErrorSentence(run.stdout);
  assert.equal(run.stdout,expected+'\n');
  assert.equal(sentBrief(root,day).text,kept);
 }
});

test('Settings shows the saved delivery notice for the brief job until a resend succeeds',t=>{
 const {root,store}=workspace(t,{language:'de'});
 const home=path.join(root,'.hermes'),cron=path.join(home,'cron'),day='2026-12-11';
 fs.mkdirSync(cron,{recursive:true});
 const query=new QueryService(store);query.nativeHermesHome=home;
 const row=()=>query.rows('jobs').find(job=>job.id==='brief-job');
 const notice=words('de','failure.delivery-unconfirmed');
 for(const metadata of [{last_status:'delivery_failed'},{last_status:'ok',last_delivery_unverified:['telegram']}]) {
  const jobs=jobsWith(root,{...metadata,last_run_at:'2026-12-10T23:16:30Z'});
  fs.writeFileSync(path.join(cron,'jobs.json'),JSON.stringify({jobs}));
  saveSentBrief(root,{day,text:'Your brief.'});
  assert.equal(row().delivery_notice,undefined);
  assert.equal(checkDelivery({store,jobs,now:new Date('2026-12-10T23:30:00Z')}).action,'unconfirmed');
  assert.equal(row().delivery_notice,notice);
  assert.ok(lastRunWords(row()).endsWith(notice));
  const file=path.join(sentFolder(root),day+'.json'),saved=sentBrief(root,day);
  for(const resends of [{ok:true},[null,{ok:true},{at:'2026-12-10T23:31:00Z',ok:'true'}]]){
   fs.writeFileSync(file,JSON.stringify({...saved,resends}));
   assert.equal(row().delivery_notice,notice);
   assert.equal(checkDelivery({store,jobs,now:new Date('2026-12-10T23:30:00Z')}).action,'unconfirmed');
  }
  const failed={at:'2026-12-10T23:31:00Z',ok:false},ok={...failed,ok:true};
  fs.writeFileSync(file,JSON.stringify({...saved,resends:[null,failed,failed,ok]}));
  for(let i=0;i<2;i++){
   assert.equal(row().delivery_notice,notice);
   assert.equal(checkDelivery({store,jobs,now:new Date('2026-12-10T23:30:00Z')}).action,'unconfirmed');
   updateSentBrief(root,day,{});
  }
  updateSentBrief(root,day,{resends:[{at:'2026-12-10T23:31:00Z',ok:true}]});
  assert.equal(row().delivery_notice,undefined);
  assert.ok(lastRunWords(row()).endsWith(metadata.last_status==='ok'?'and it worked.':'its message could not be sent.'));
 }
});

test('a checked draft delivers its next step without the delivery diagnostic',async t=>{
 const {root,store}=workspace(t);
 const phrase=words('ja','without-ai.ai-credit',{provider:'backup.ai.example'});
 const provider=jsonWriter(async input=>input.kind==='brief-verification'?{passed:true,reason:'ok'}:
  'Review the fictional list today. '+phrase+' Keep the list nearby.');
 const {text,result}=await runMorningBrief({root,provider});
 assert.equal(result.fallback,undefined);
 assertNoErrorSentence(text);
 assert.ok(!text.includes(phrase));
 assert.match(text,/Review the fictional list today/);
 assert.match(text,/Keep the list nearby/);
 assert.ok(!sentBrief(root,result.brief_day).text.includes(phrase));
 const saved=sentBrief(root,result.brief_day);
 saveSentBrief(root,{...saved,text:saved.text.replace('  Keep the list nearby.',' '+phrase+' Keep the list nearby.')});
 assertNoErrorSentence(savedBriefAnswer(store,"Today's brief").content);
 const sent=[];
 const telegram=new Telegram({store,token:'fixture',owner:1,transport:async(_url,request)=>{
  sent.push(JSON.parse(request.body).text);
  return new Response(JSON.stringify({ok:true,result:{message_id:1}}));
 }});
 await telegram.deliver('first',result);
 await telegram.deliver('repeat',result);
 assert.deepEqual(sent,[text]);
 assertNoErrorSentence(sent[0]);
});
