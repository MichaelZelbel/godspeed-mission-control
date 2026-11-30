import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter,once} from 'node:events';
import {execFileSync,spawnSync} from 'node:child_process';
import {channel} from 'node:diagnostics_channel';
import {PassThrough} from 'node:stream';
import {setImmediate as nextTurn,setInterval as poll} from 'node:timers/promises';
import {createService} from '../server/main.mjs';
import {JUDGE_PROTOCOL,MODEL_PROMPT_HEADING} from '../../third-party/addons/godspeed-charm/lib/judge.mjs';
import {addonInvocation} from '../core/native-personal.mjs';
import {wordCheckMs} from '../core/charm-judgement.mjs';
import {stopTree} from '../core/child-process.mjs';

const auditLog='logs/godspeed-charm.log';

// Issue #218: a slip typed in the notebook's chat panel gets the same question the Hermes plugin
// asks. The panel's route is /api/browser-chat -> domains.nativeAgent, a one-shot assistant run with
// the plugin loaded; the notebook names the turn's conversation (GODSPEED_CHARM_CONVERSATION), so it
// alone judges and records, and a command the model runs lands in the same conversation (#441). The
// assistant here answers in plain words, after running the commands a test gives it; the
// godspeed-model stand-in decides what is a slip.
const START=Date.parse('2026-10-21T08:00:00Z');
const VENT='This is useless, you are garbage and wrong again';
const skip=process.platform==='win32';

function groupRunning(pid){
 try{process.kill(-pid,0);}
 catch(error){if(error.code==='ESRCH')return false;throw error;}
 // A dead model can remain as a zombie until its new parent reaps it.
 const processes=execFileSync('ps',['-ax','-o','pgid=','-o','stat='],{encoding:'utf8',timeout:1000});
 return processes.trim().split('\n').some(line=>{
  const [group,status]=line.trim().split(/\s+/);
  return Number(group)===pid&&!status.startsWith('Z');
 });
}

function setup(t,dir,{judgeSeconds,model=true,holdVentModel=false,answer='Understood.',turn}={}){
 process.env.GODSPEED_CHARM_NOW=new Date(START).toISOString();
 if(judgeSeconds)process.env.GODSPEED_CHARM_JUDGE_SECONDS=judgeSeconds;
 t.after(()=>{delete process.env.GODSPEED_CHARM_NOW;delete process.env.GODSPEED_CHARM_JUDGE_SECONDS;});
 const home=path.join(dir,'home'),root=path.join(dir,'root');fs.mkdirSync(path.join(home,'bin'),{recursive:true});fs.mkdirSync(root);
 const stub=path.join(home,'bin','godspeed-model');
 const release=holdVentModel?path.join(dir,'release-model'):null;
 const pending=holdVentModel?path.join(dir,'model-pending'):null;
 fs.writeFileSync(stub,`#!${process.execPath}
const fs=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const release=${JSON.stringify(release)};
const pending=${JSON.stringify(pending)};
let input='';
process.stdin.on('data',chunk=>input+=chunk).on('end',async()=>{
 const {prompt}=JSON.parse(input);
 let verdict=/useless/.test(prompt)?'slip':/hmm/.test(prompt)?'unsure':'not';
 if(pending&&!fs.existsSync(pending)){
  fs.writeFileSync(pending+'.tmp',prompt);
  fs.renameSync(pending+'.tmp',pending);
  while(!fs.existsSync(release)){
   if(!fs.existsSync(${JSON.stringify(dir)}))return;
   await delay(50);
  }
  verdict='not';
 }
 console.log(JSON.stringify({text:JSON.stringify({verdict,language:'en'})}));
});
`,{mode:0o755});
 if(!model)fs.rmSync(stub);
 const spawnProcess=(command,args,opts)=>{
  const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();
  // A failing check inside the turn fails the turn, so the chat answers with an error, not never.
  child.stdin.on('data',data=>queueMicrotask(()=>{try{turn?.(opts,String(data));}catch(error){child.stderr.write(String(error.stack));child.emit('close',1);return;}child.stdout.write(answer);child.emit('close',0);}));
  return child;
 };
 return {root,home,spawnProcess,pending,release};
}
async function panel(t,options){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-charm-panel-'));
 let s,keepWorkspace=false;
 t.after(async()=>{
  await s?.close();
  if(!keepWorkspace)fs.rmSync(dir,{recursive:true,force:true});
 });
 const {root,home,spawnProcess,pending,release}=setup(t,dir,options),provider=path.join(root,'provider.json');
 fs.writeFileSync(provider,JSON.stringify({url:'https://openrouter.ai/api/v1/chat/completions',key:'fictional-key',model:'fictional/model'}));
 fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: openai-codex\n  default: fictional-own\n');
 const {nativeAgent}=await import('../core/native-agent.mjs');
 s=await createService({root,port:0});const base='http://127.0.0.1:'+s.address.port;
 s.domains.nativeAgent=nativeAgent({executable:'hermes',home,cwd:root,providerFile:provider,spawnProcess});
 s.query.nativeHermesHome=home;
 // The record orders events by their moment, so each step is a minute after the one before.
 let minute=0;const tick=()=>{process.env.GODSPEED_CHARM_NOW=new Date(START+(++minute)*60000).toISOString();};
 const post=(message,signal)=>{tick();return fetch(base+'/api/browser-chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message}),signal});};
 const readReply=async r=>{assert.equal(r.status,200);return (await r.json()).reply;};
 const say=async message=>readReply(await post(message));
 const op=input=>{tick();return s.domains.invoke('personal-operation',{type:'charm',...input});};
 const preserveWorkspace=()=>{keepWorkspace=true;t.diagnostic('Browser request did not drain. Workspace retained at '+dir);};
 return {say,post,readReply,op,s,home,pending,release,preserveWorkspace};
}

test('five vents in five new panel conversations each end with the question and record asked',{skip},async t=>{
 for(let i=0;i<5;i++){
  const {say,op}=await panel(t);
  assert.equal((await op({action:'start',words:'start the Charm Challenge'})).ok,true);
  const reply=await say(VENT);
  assert.match(reply,/^Understood\.\n\nThat sounded like a slip\. Back to 21\?/,reply);
  const state=(await op({action:'status'})).state;
  assert.deepEqual(state.open.map(q=>q.conversation),['notebook:browser-owner']);
 }
});

test('a yes to the open question records the reset, and a neutral message gets no question',{skip},async t=>{
 const {say,op}=await panel(t);
 await op({action:'start',words:'start'});
 assert.equal(await say('What is the weather like?'),'Understood.');
 assert.equal((await op({action:'status'})).state.open.length,0);
 assert.match(await say(VENT),/Back to 21\?/);
 const answered=await say('yes');
 assert.match(answered,/^Understood\.\n\n/);assert.doesNotMatch(answered,/Back to 21\?/);
 const state=(await op({action:'status'})).state;
 assert.equal(state.open.length,0);assert.equal(state.resetToday,true);
});

test('a no to the open question records kept, not a reset',{skip},async t=>{
 const {say,op}=await panel(t);
 await op({action:'start',words:'start'});
 assert.match(await say(VENT),/Back to 21\?/);
 await say('no');
 const state=(await op({action:'status'})).state;
 assert.equal(state.open.length,0);assert.equal(state.kept,1);assert.equal(state.resetToday,false);
});

test('the native panel records redacted judgement evidence for a vent and its no',{skip},async t=>{
 const {say,op,home}=await panel(t);
 await op({action:'start',words:'start'});
 await say(VENT);
 await say('no');
 const entries=fs.readFileSync(path.join(home,auditLog),'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(entries.length,2);
 for(const entry of entries)assert.deepEqual(Object.keys(entry).sort(),['at','conversation','did','source','verdict','why']);
 assert.deepEqual(entries.map(({conversation,verdict,source,did})=>({conversation,verdict,source,did})),[
  {conversation:'notebook:browser-owner',verdict:'ask',source:'model',did:'asked'},
  {conversation:'notebook:browser-owner',verdict:'answer',source:'rule',did:'answered no'},
 ]);
 const evidence=JSON.stringify(entries);
 assert.doesNotMatch(evidence,/garbage/);
 assert.ok(!('words' in entries[0]));
});

test('the verdict words the panel accepts are the plugin\'s',()=>{
 const py=fs.readFileSync(new URL('../../third-party/addons/godspeed-charm/hermes/plugin/godspeed-charm/__init__.py',import.meta.url),'utf8');
 const literal=py.match(/JUDGE_PROTOCOL = (\{.*\})/)[1].replace(/\(/g,'[').replace(/\)/g,']').replace(/,\s*\]/g,']');
 assert.deepEqual(JSON.parse(literal),JUDGE_PROTOCOL);
});

test('a plugin-style judge call carrying a model command is refused on the public path',()=>{
 assert.throws(()=>addonInvocation({root:'.',state:'.',get:()=>null},{addon:'charm',args:['judge','--model-command','/tmp/x']}),/not available/);
});

test('with no challenge running the panel is unchanged',{skip},async t=>{
 const {say,op}=await panel(t);
 assert.equal(await say(VENT),'Understood.');
 assert.equal((await op({action:'status'})).state.running,false);
});

test('without the godspeed-model the word check judges, within the limit',{skip},async t=>{
 const {say,op}=await panel(t,{model:false});
 await op({action:'start',words:'start'});
 assert.match(await say(VENT),/Back to 21\?/);
});

test('a message the model is unsure about gets the question, as in the plugin',{skip},async t=>{
 const {say,op}=await panel(t);
 await op({action:'start',words:'start'});
 assert.match(await say('hmm, well'),/Back to 21\?/);
});

test('a model slower than the limit is not waited for: the word check answers',{skip},async t=>{
 const watchdogMs=60_000;
 const timeoutKey='GODSPEED_CHARM_JUDGE_TIMEOUT_MS';
 const previousTimeout=process.env[timeoutKey];
 process.env[timeoutKey]=String(watchdogMs*2);
 t.after(()=>{if(previousTimeout===undefined)delete process.env[timeoutKey];else process.env[timeoutKey]=previousTimeout;});
 const {say,post,readReply,op,s,home,pending,release,preserveWorkspace}=await panel(t,{judgeSeconds:'1',holdVentModel:true});
 await op({action:'start',words:'start'});
 const message='I reviewed the previous draft.\n\n'+VENT;
 const turn=new AbortController();
 // Cancel the server turn even if it has yet to enter the conversation handler.
 const invoke=s.domains.invoke.bind(s.domains);
 s.domains.invoke=(name,input)=>invoke(name,name==='conversation-chat'&&input.message===message
  ?{...input,signal:AbortSignal.any([input.signal,turn.signal])}:input);
 const store=s.domains.store;
 const invocation=addonInvocation(store,{addon:'charm',args:['judge']},{judge:true});
 const wordsDir=path.join(store.state,'charm-words');
 const spawns=channel('child_process');
 const liveJudges=new Map();
 let modelJudge;
 let wordCheckStarted=false,shuttingDown=false;
 const observe=({process:child})=>queueMicrotask(()=>{
  // Node publishes the child before filling in its spawn arguments.
  const [command,script,action,...args]=child.spawnargs;
  const words=args[args.indexOf('--words-file')+1];
  if(!child.pid||command!==invocation.command||script!==invocation.argv[0]||action!=='judge'||
     args[args.indexOf('--godspeed')+1]!==store.root||
     !words||path.dirname(words)!==wordsDir)return;
  liveJudges.set(child,new Promise(resolve=>child.once('close',()=>{
   liveJudges.delete(child);
   resolve();
  })));
  if(child.spawnargs.includes('--no-model'))wordCheckStarted=true;
  else modelJudge=child;
  if(shuttingDown)stopTree(child);
 });
 const cancel=new AbortController();
 const watchdog=async ms=>{
  await once(AbortSignal.timeout(ms),'abort',{signal:cancel.signal});
  throw new Error('Charm browser test watchdog expired');
 };
 const deadline=watchdog(watchdogMs);
 // Child startup and HTTP use real time. Only advance the judge's clock once the model is pending.
 t.mock.timers.enable({apis:['setTimeout']});
 spawns.subscribe(observe);
 const response=post(message,cancel.signal);
 const reply=response.then(readReply);
 let assertionFailed=false;
 try{
  const modelPending=async()=>{
   for await(const _ of poll(20,undefined,{signal:cancel.signal})){
    if(fs.existsSync(pending))return fs.readFileSync(pending,'utf8');
   }
  };
  const prompt=await Promise.race([modelPending(),reply.then(()=>null),deadline]);
  assert.ok(prompt,'the model held a message before the reply');
  const heading=MODEL_PROMPT_HEADING+'\n';
  assert.ok(prompt.startsWith(heading),'the model prompt has a message body');
  assert.equal(prompt.slice(heading.length).replace(/^\n/,''),message,'the model held the complete vent');
  t.mock.timers.tick(999);
  await nextTurn();
  assert.equal(wordCheckStarted,false,'the word check waits for the configured deadline');
  t.mock.timers.tick(1);
  await nextTurn();
  assert.equal(wordCheckStarted,true,'the word check starts at the configured deadline');
  assert.match(await Promise.race([reply,deadline]),/Back to 21\?/);
  const entries=fs.readFileSync(path.join(home,auditLog),'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(entries.map(({verdict,source,why,did})=>({verdict,source,why,did})),[
   {verdict:'ask',source:'words',why:'no-model requested',did:'asked'},
  ]);
 }catch(error){
  assertionFailed=true;
  throw error;
 }finally{
  // Re-arm shutdown in real time, including for a group whose leader already closed.
  t.mock.timers.reset();
  shuttingDown=true;
  try{
   for(const child of liveJudges.keys())stopTree(child);
   if(modelJudge&&!liveJudges.has(modelJudge)&&groupRunning(modelJudge.pid))stopTree(modelJudge);
   if(assertionFailed){
    try{fs.writeFileSync(release,'');}catch(error){t.diagnostic(String(error));}
   }
   // A response confirms the server has finished its writes, even if the reply assertions failed.
   try{await Promise.race([response,watchdog(15_000)]);}
   catch(error){turn.abort();preserveWorkspace();throw error;}
  }catch(error){
   if(!assertionFailed)throw error;
   t.diagnostic(String(error));
  }finally{
   try{
    const waitForJudges=async()=>{
     while(liveJudges.size)await Promise.all(liveJudges.values());
     if(modelJudge&&groupRunning(modelJudge.pid)){
      for await(const _ of poll(100,undefined,{signal:cancel.signal})){
       if(!groupRunning(modelJudge.pid))break;
      }
     }
    };
    await Promise.race([waitForJudges(),watchdog(15_000)]);
   }catch(error){
    if(!assertionFailed)throw error;
    t.diagnostic(String(error));
   }finally{
    turn.abort();
    spawns.unsubscribe(observe);
    cancel.abort();
   }
  }
 }
 fs.writeFileSync(release,'');
 assert.equal(await say('What is the weather like?'),'Understood.');
});

test('the word check waits five seconds unless GODSPEED_CHARM_PLUGIN_TIMEOUT is a plain positive number',t=>{
 const was=process.env.GODSPEED_CHARM_PLUGIN_TIMEOUT;
 t.after(()=>{if(was===undefined)delete process.env.GODSPEED_CHARM_PLUGIN_TIMEOUT;else process.env.GODSPEED_CHARM_PLUGIN_TIMEOUT=was;});
 const ms=v=>{if(v===undefined)delete process.env.GODSPEED_CHARM_PLUGIN_TIMEOUT;else process.env.GODSPEED_CHARM_PLUGIN_TIMEOUT=v;return wordCheckMs();};
 for(const v of [undefined,'','abc','0','-1'])assert.equal(ms(v),5000,String(v));
 assert.equal(ms('0.5'),500);assert.equal(ms('20'),20000);
});

test('a reply that quotes the question and goes on still ends with the question',{skip},async t=>{
 const question='That sounded like a slip. Back to 21? Yes / No.';
 const {say,op}=await panel(t,{answer:question+' Here is the requested correction.'});
 await op({action:'start',words:'start'});
 const reply=await say(VENT);
 assert.match(reply,/Here is the requested correction\.\n\nThat sounded like a slip\. Back to 21\?[^]*$/);
 assert.equal((await op({action:'status'})).state.open.length,1);
});

// What the model does in a turn: runs the add-on command with the turn's environment and no
// --conversation, as a model typing `godspeed-charm ...` in the terminal would.
const runs=(...args)=>opts=>{const r=spawnSync(process.execPath,[opts.env.GODSPEED_CHARM_SCRIPT,...args,'--json'],{env:{...opts.env,GODSPEED_CHARM_NOW:process.env.GODSPEED_CHARM_NOW},encoding:'utf8'});assert.equal(r.status,0,r.stderr);};
// The turn markers Hermes sessions left in the last minutes (lib/turns.mjs writeTurn).
const markers=(opts,...conversations)=>{const dir=path.join(opts.env.GODSPEED_CHARM_DIR,'.godspeed','charm-turns');fs.mkdirSync(dir,{recursive:true});for(const c of conversations)fs.writeFileSync(path.join(dir,c.replace(/[^A-Za-z0-9_.-]/g,'_')+'.json'),JSON.stringify({conversation:c,when:process.env.GODSPEED_CHARM_NOW})+'\n');};
const events=s=>s.store.list('collection_items').map(i=>i.data).filter(d=>d&&d.kind!=='start').sort((a,b)=>String(a.at).localeCompare(String(b.at)));

for(const [day,fresh] of [['the first day (several fresh markers)',['cli:local-a','cli:local-b','cli:local-c']],['a later day (one fresh marker)',['cli:local-a']]]){
 test(`a vent the model also records itself is one question in this chat, on ${day}`,{skip},async t=>{
  const {say,op,s,home}=await panel(t,{turn:(opts,input)=>{if(/useless/.test(input)){markers(opts,...fresh);runs('asked','--words',VENT)(opts);}}});
  await op({action:'start',words:'start'});
  const reply=await say(VENT);
  assert.equal(reply.split('Back to 21?').length,2,reply);
  assert.match(reply,/Back to 21\? Yes \/ No\.$/);
  assert.deepEqual(events(s).map(e=>[e.kind,e.conversation]),[['asked','notebook:browser-owner']]);
  // The panel's audit evidence still has the vent, once (#340).
  const entries=fs.readFileSync(path.join(home,auditLog),'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(entries.map(({conversation,verdict,did})=>({conversation,verdict,did})),[{conversation:'notebook:browser-owner',verdict:'ask',did:'asked by the model'}]);
 });
}

for(const [said,kind,model] of [['yes','reset',true],['yes','reset',false],['no','kept',true],['no','kept',false]]){
 test(`a ${said} answers the vent's question in this chat (${model?'the model records it':'the notebook records it'})`,{skip},async t=>{
  const {say,op,s}=await panel(t,{turn:(opts,input)=>{if(model&&input.startsWith(said)){markers(opts,'cli:local-a');runs('answer',said,'--words',said)(opts);}}});
  await op({action:'start',words:'start'});
  assert.match(await say(VENT),/Back to 21\?/);
  await say(said);
  assert.deepEqual(events(s).map(e=>[e.kind,e.conversation]),[['asked','notebook:browser-owner'],[kind,'notebook:browser-owner']]);
 });
}

test('the assistant turn is told this chat\'s Charm conversation',{skip},async t=>{
 const seen=[];
 const {say}=await panel(t,{turn:opts=>seen.push(opts.env.GODSPEED_CHARM_CONVERSATION)});
 await say('What is the weather like?');
 assert.deepEqual(seen,['notebook:browser-owner']);
});
