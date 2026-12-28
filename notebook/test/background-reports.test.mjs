import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {isolatedEnv} from './isolated-env.mjs';
import {Store} from '../core/records/store.mjs';import {QueryService} from '../core/query.mjs';import {chatContext} from '../core/chat-context.mjs';
import {queueNotice,readNotices} from '../core/notices.mjs';import {openStep,heard} from '../core/waiting-steps.mjs';import {cardSent,sayNotice,recordRoutine,delivered,followUpFailed,ASKS_FOR_CODE,REPORT_CONTRACT,FOLLOW_UP_CONTRACT,GIVEN_UP_CONTRACT} from '../core/background-reports.mjs';

// BACKGROUND REPORTS (4 November 2026, #198): a notice is written with the chat's guidance, recorded
// where the chat reads it, and the chat's next reply is told about it.
const python=['python3','python'].find(p=>{try{execFileSync(p,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
function setup(t,{telegram=true}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-reports-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const home=path.join(root,'.hermes-home');fs.mkdirSync(home);fs.mkdirSync(path.join(root,'profile'));
 fs.writeFileSync(path.join(home,'SOUL.md'),'Fictional persona: warm and brief.');fs.writeFileSync(path.join(root,'AGENTS.md'),'Fictional manual: explain from zero.');
 if(telegram)fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\n');
 return {root,home,store:new Store(root,{device:'pc'})};
}
const provider=(reports,seen=[])=>async input=>{seen.push(input);return JSON.stringify({reports});};
const records=store=>[...store.records.values()].filter(r=>r.type==='conversation_messages'&&r.id.startsWith('background-report-'));
const notice={id:'backup-1',text:"Last night's backup failed.",about:'last night\'s backup',facts:['The backup could not reach the disk.'],step:'step-9f3a2c'};

test('a queued notice is written with the chat\'s guidance and recorded',async t=>{
 const {store,home}=setup(t),seen=[];
 const {text}=await sayNotice(store,{notice,home,provider:provider([{about:'last night\'s backup',text:'Your backup did not run last night, because the disk was out of reach.'}],seen)});
 assert.equal(text,'Your backup did not run last night, because the disk was out of reach.');
 assert.match(seen[0].guidance.who_it_is,/warm and brief/);assert.match(seen[0].guidance.manual,/explain from zero/);
 assert.doesNotMatch(seen[0].contract,/word for word/i);assert.equal(seen[0].contract,REPORT_CONTRACT);
 const [saved,...none]=records(store);assert.equal(none.length,0);
 assert.deepEqual([saved.role,saved.source_app,saved.conversation_id,saved.delivered_to,saved.report.written],['assistant','background','telegram-owner','telegram','assistant']);
 assert.deepEqual(saved.report.facts,notice.facts);assert.deepEqual(saved.report.steps,[notice.step]);assert.ok(saved.sent_at);
});

test('the next chat turn\'s context contains the report, and so does the plugin\'s block',async t=>{
 const {root,store,home}=setup(t);
 const {text}=await sayNotice(store,{notice,home,provider:provider([{about:'backup',text:'Your backup did not run last night.'}])});
 const context=chatContext(new QueryService(store),{conversation_id:'telegram-owner',message:'what is this about?'});
 assert.ok(context.messages.some(m=>m.role==='assistant'&&m.content===text));
 if(!python)return t.skip('needs Python');
 const plugin=fileURLToPath(new URL('../assistant-files/godspeed-context/__init__.py',import.meta.url));
 const block=(platform,hours=0)=>execFileSync(python,['-I','-c','import importlib.util,sys,time;s=importlib.util.spec_from_file_location("p",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(m.reports_block(sys.argv[2],sys.argv[3],time.time()+float(sys.argv[4])*3600))',plugin,root,platform,String(hours)],{encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}}).trim();
 const now=block('telegram');
 assert.match(now,/^\[godspeed-reports\]/);assert.match(now,/Your backup did not run last night\./);assert.match(now,/A step waits for their yes\./);assert.ok(!now.includes('step-9f3a2c'),'the step id is never shown');
 assert.equal(block('cli'),'None','a report sent to Telegram is not for the notebook\'s chat');
 assert.equal(block('telegram',25),'None','a day later it is no longer listed');
 const dir=path.join(root,'plugin');fs.mkdirSync(dir);fs.copyFileSync(plugin,path.join(dir,'__init__.py'));fs.writeFileSync(path.join(dir,'mission-control.txt'),root);
 const hook=platform=>JSON.parse(execFileSync(python,['-I','-c','import importlib.util,sys,json;s=importlib.util.spec_from_file_location("p",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(json.dumps(m.on_pre_llm_call(user_message="what is this about?",platform=sys.argv[2])))',path.join(dir,'__init__.py'),platform],{encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}}).trim());
 const reply=hook('telegram').context;
 assert.match(reply,/\[godspeed-reports\]/);assert.ok(reply.includes(text),'the next reply is told what was delivered');
 assert.equal(hook('cron'),null,'a scheduled run is not told');
});

test('two unrelated facts become two reports, said one at a time',async t=>{
 const {store,home}=setup(t),seen=[];
 const two=provider([{about:'backup',text:'Your backup failed.'},{about:'voice',text:'Your voice replies stopped.'}],seen);
 assert.equal((await sayNotice(store,{notice,home,provider:two})).text,'Your backup failed.');
 const second=readNotices(store).find(n=>n.id==='backup-1~2');
 assert.equal(second.text,'Your voice replies stopped.');assert.equal(second.written,true);
 assert.deepEqual(second.facts,notice.facts);assert.equal(second.step,notice.step);
 assert.equal((await sayNotice(store,{notice:second,home,provider:two})).text,'Your voice replies stopped.');
 assert.equal(seen.length,1,'a report already written asks the AI nothing');assert.equal(records(store).length,2);
 const [,persisted]=records(store).sort((a,b)=>a.sent_at<b.sent_at?-1:1);
 assert.deepEqual([persisted.report.facts,persisted.report.steps],[notice.facts,[notice.step]],'the second report keeps the facts and the waiting step');
});

test('with the AI unavailable or refused, the plain text goes out and is recorded',async t=>{
 const {store,home}=setup(t,{telegram:false});
 const cases=[null,async()=>{throw Error('down');},provider([{about:'backup',text:'Reply approve 59f1d506 to go on.'}]),provider([{about:'backup',text:'The step step-9f3a2c waits.'}]),async()=>'not json'];
 for(const ai of cases)assert.equal((await sayNotice(store,{notice,home,provider:ai})).text,notice.text);
 const saved=records(store);assert.equal(saved.length,cases.length);
 assert.ok(saved.every(r=>r.report.written==='fallback'&&r.content===notice.text&&r.conversation_id===null&&r.delivered_to==='notebook'));
});

test('the same words twice within one millisecond are two records',async t=>{
 const {store,home}=setup(t,{telegram:false});
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-28T06:00:00.000Z')});
 for(let i=0;i<2;i++)await sayNotice(store,{notice,home});
 assert.equal(records(store).length,2);
});

test('a notice queued with no facts is written from its text',t=>{
 const {store}=setup(t);queueNotice(store,{id:'n1',text:' Plain. '});
 assert.deepEqual(readNotices(store)[0].facts,['Plain.']);
});

test('the plugin lists at most the five newest reports, newest first',async t=>{
 if(!python)return t.skip('needs Python');
 const {root,store,home}=setup(t),{recordReport}=await import('../core/background-reports.mjs');
 // Saved oldest-last by name, so neither file order nor id order is the time order.
 for(const [i,minutes] of [3,40,10,60,25,5].entries())await recordReport(store,{text:'Report '+minutes,delivery:'telegram',written:'assistant',at:new Date(Date.now()-minutes*60000+i)});
 const plugin=fileURLToPath(new URL('../assistant-files/godspeed-context/__init__.py',import.meta.url));
 const block=execFileSync(python,['-I','-c','import importlib.util,sys;s=importlib.util.spec_from_file_location("p",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(m.reports_block(sys.argv[2],sys.argv[3]))',plugin,root,'telegram'],{encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 const seen=[...block.matchAll(/Report (\d+)/g)].map(m=>Number(m[1]));
 assert.deepEqual(seen,[3,5,10,25,40],'five, the most recent first; the oldest left out');
});

test('the plugin lists a waiting step on a report persisted with the scalar step',async t=>{
 if(!python)return t.skip('needs Python');
 const {root,store}=setup(t),{recordReport}=await import('../core/background-reports.mjs');
 const saved=await recordReport(store,{text:'Report old',delivery:'telegram',written:'assistant',steps:['step-9f3a2c']});
 const file=path.join(root,'notebook','_system','conversation_messages',saved.id+'.json'),record=JSON.parse(fs.readFileSync(file,'utf8'));
 const {steps,...report}=record.report;fs.writeFileSync(file,JSON.stringify({...record,report:{...report,step:steps[0]}}));
 const plugin=fileURLToPath(new URL('../assistant-files/godspeed-context/__init__.py',import.meta.url));
 const block=execFileSync(python,['-I','-c','import importlib.util,sys;s=importlib.util.spec_from_file_location("p",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(m.reports_block(sys.argv[2],sys.argv[3]))',plugin,root,'telegram'],{encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 assert.ok(!JSON.parse(fs.readFileSync(file,'utf8')).report.steps);assert.match(block,/A step waits for their yes\./);
});

// A routine made in Settings (--skill ... --deliver) is recorded by the wrapper the scheduler plugin
// puts on Hermes' delivery: what the job delivered is recorded unchanged, before it is delivered.
const CRON_STUB=`
import sys,types,json
for name in ("cron","cron.scheduler_provider","cron.scheduler"):sys.modules[name]=types.ModuleType(name)
sys.modules["cron"].scheduler=sys.modules["cron.scheduler"]
class Built:pass
sys.modules["cron.scheduler_provider"].InProcessCronScheduler=Built
delivered=[]
S=sys.modules["cron.scheduler"]
# Opaque: what Hermes resolved is supplied by each case as job["resolved"] = {lane, targets by lane part}.
S._normalize_deliver_value=lambda d:d
S._delivery_lane_value=lambda job,*,for_failure=False:job["resolved"]["lane"]
S._resolve_delivery_targets=lambda job,*,for_failure=False:job["resolved"]["targets"].get(job["deliver"],[])
for name in ("gateway","gateway.platforms","gateway.platforms.base","cron.scheduler_delivery"):sys.modules[name]=types.ModuleType(name)
class BasePlatformAdapter:
 @staticmethod
 def extract_media(text):
  lines=text.split("\\n");return [l for l in lines if l.startswith("MEDIA:")],"\\n".join(l for l in lines if not l.startswith("MEDIA:"))
sys.modules["gateway.platforms.base"].BasePlatformAdapter=BasePlatformAdapter
sys.modules["cron.scheduler_delivery"]._redact_cron_payload=lambda text,what:text.replace("sk-secret-123","[redacted]")
sys.modules["cron.scheduler"]._deliver_result=lambda job,content,adapters=None,loop=None,*,for_failure=False:delivered.append(content)
import os
sys.modules["cron.jobs"]=types.ModuleType("cron.jobs");sys.modules["cron"].jobs=sys.modules["cron.jobs"]
created=[];counter=os.path.join(os.path.dirname(sys.argv[1]),"stub-jobs-created")
def create_job(prompt,schedule,name=None,repeat=None,deliver=None,origin=None,skill=None,skills=None,failure_deliver=None):
 if name=="Unschedulable":raise RuntimeError("jobs.json is locked")
 if name=="Unlinkable":links=os.path.join(os.path.dirname(sys.argv[1]),"follow-ups.json");os.path.exists(links) and os.remove(links);os.mkdir(links)
 n=(int(open(counter).read()) if os.path.exists(counter) else 0)+1;open(counter,"w").write(str(n))
 created.append(dict(prompt=prompt,schedule=schedule,name=name,repeat=repeat,deliver=deliver,origin=origin,skill=skill,skills=skills,failure_deliver=failure_deliver));return {"id":"retry-%d"%n}
sys.modules["cron.jobs"].create_job=create_job
import importlib.util
s=importlib.util.spec_from_file_location("godspeed_notebook",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
class Ctx:
 def register_cron_scheduler(self,x):pass
m.register(Ctx());m.register(Ctx())
deliver=sys.modules["cron.scheduler"]._deliver_result
jobs=json.loads(sys.argv[2]);errors=[deliver(job,text,for_failure=failed) for job,text,failed in jobs]
print(json.dumps({"errors":errors,"delivered":delivered,"created":created}))
`;
const REPORT_SCRIPT=fileURLToPath(new URL('../scripts/background-report.mjs',import.meta.url));
function wiredProvider(t,{node=process.execPath,script=REPORT_SCRIPT}={}){
 const {root,home,store}=setup(t),dir=path.join(home,'plugins','godspeed_notebook');fs.mkdirSync(dir,{recursive:true});
 fs.copyFileSync(fileURLToPath(new URL('../assistant-files/godspeed-cron-provider.py',import.meta.url)),path.join(dir,'__init__.py'));
 fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify({node,script,root}));
 // log: what the wrapper wrote to its log (Python's logging, which Hermes keeps in its own log files).
 return {store,dir,run:jobs=>{const r=spawnSync(python,['-I','-c',CRON_STUB,path.join(dir,'__init__.py'),JSON.stringify(jobs)],{encoding:'utf8',env:isolatedEnv(home)});if(r.status!==0)throw Error(r.stderr);return {...JSON.parse(r.stdout),log:r.stderr};}};
}

test('what a Settings routine delivers is recorded as Hermes will send it, for local and Telegram delivery, before Hermes delivers it',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t),words='Your weekly review is ready. Reply "ok" and I will start.';
 const out=run([[{id:'j1',name:'Weekly review',skill:'weekly-review',deliver:'telegram',resolved:{targets:{'telegram':[{platform:'telegram'}]},lane:'telegram'}},words,false],[{id:'j2',name:'Morning brief',skills:['morning-brief'],deliver:'local',resolved:{targets:{},lane:'local'}},'Good morning.',false],
  [{id:'j3',name:'Own script',script:'x.py',deliver:'telegram',resolved:{targets:{'telegram':[{platform:'telegram'}]},lane:'telegram'}},'Printed by its script.',false],[{id:'j5',name:'Targeted',skill:'coach',deliver:'telegram:123',resolved:{targets:{'telegram:123':[{platform:'telegram'}]},lane:'telegram:123'}},'To a chat.',false],
  [{id:'j6',name:'Origin',skill:'coach',deliver:'origin',resolved:{targets:{'origin':[{platform:'telegram'}]},lane:'origin'}},'From origin.',false]]);
 assert.deepEqual(out.errors,[null,null,null,null,null]);assert.deepEqual(out.delivered,[words,'Good morning.','Printed by its script.','To a chat.','From origin.']);
 store.scan?.();const saved=[...new Store(store.root,{device:'pc'}).records.values()].filter(r=>r.id.startsWith('background-report-')).sort((a,b)=>a.content<b.content?-1:1);
 assert.deepEqual(saved.map(r=>[r.content,r.delivered_to,r.conversation_id,r.report.routine]),[['From origin.','telegram','telegram-owner','Origin'],['Good morning.','notebook',null,'Morning brief'],['To a chat.','telegram','telegram-owner','Targeted'],[words,'telegram','telegram-owner','Weekly review']]);
});

const TELEGRAM_JOB={id:'j1',name:'Asker',skill:'ask',deliver:'telegram',resolved:{targets:{'telegram':[{platform:'telegram'}]},lane:'telegram'}};
// `words`: the question printed as words, which still certify it; a Telegram step's own message is
// empty, since the gateway's card asks it.
const openAsk=(store,about)=>({...openStep(store,{about,question:'Shall I go on?',yes:'I will restart it now.',no:'I will leave it as it is.',by:'routine:test',chat:'telegram'}),words:about+' Shall I go on?'});

test('a question Hermes really delivers through the wrapper is answered by a bare yes, with no stamping by hand',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t),one=openAsk(store,'The bot stopped.'),two=openAsk(store,'The disk is full.'),third=openAsk(store,'The bot stopped.');
 assert.equal(heard(new Store(store.root,{device:'pc'}),{chat:'telegram',words:'yes'}).kind,'none');
 const out=run([[TELEGRAM_JOB,one.words+'\n'+two.words,false]]);
 assert.deepEqual(out.errors,[null]);
 const fresh=new Store(store.root,{device:'pc'});
 assert.ok(fresh.get('approvals',one.id).sent_at&&fresh.get('approvals',two.id).sent_at);
 assert.equal(fresh.get('approvals',third.id).sent_at,undefined,'an unseen step with equal words is not certified by another record');
 assert.equal(heard(fresh,{chat:'telegram',words:'yes'}).kind,'ask');
});

const staleDelivery=(store,words,report)=>{const id='background-report-20200101T000000Z-stale000';
 store.commit([store.prepare('conversation_messages',{id,role:'assistant',content:words,source_app:'background',conversation_id:'telegram-owner',delivered_to:'telegram',sent_at:'2020-01-01T00:00:00.000Z',report})]);return id;};

test('an older undelivered record with the same words is not the receipt of a newer delivery',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t),old=openAsk(store,'The disk is full.'),fresh=openAsk(store,'The bot stopped.');
 staleDelivery(store,fresh.words,{steps:[old.id],routine:'older'});
 assert.deepEqual(run([[TELEGRAM_JOB,fresh.words,false]]).errors,[null]);
 const after=new Store(store.root,{device:'pc'});
 assert.ok(after.get('approvals',fresh.id).sent_at);assert.equal(after.get('approvals',old.id).sent_at,undefined);
});

test('a delivery record persisted with the single step it once named still makes that step answerable',t=>{
 const {store}=setup(t),step=openAsk(store,'The bot stopped.');
 staleDelivery(store,step.words,{step:step.id,routine:'before the upgrade'});
 assert.equal(delivered(store,step.words).length,1);
 assert.ok(new Store(store.root,{device:'pc'}).get('approvals',step.id).sent_at);
});

// Until 19 December 2026 the wrapper handed Hermes "Delivered, but ..." as the delivery's error, so Hermes
// recorded a message Telegram took as not delivered, and the Brief delivery check sent it a second time.
test('a delivery whose mark cannot be written counts as delivered, and the reason goes to the log',t=>{
 if(!python)return t.skip('needs Python');
 // The report script, except that marking a delivery fails (a node script, so this runs on every system).
 const bin=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-node-'));t.after(()=>fs.rmSync(bin,{recursive:true,force:true}));
 const script=path.join(bin,'report.mjs');fs.writeFileSync(script,`import fs from 'node:fs';
const {main}=await import(${JSON.stringify(new URL('../scripts/background-report.mjs',import.meta.url).href)});
if(process.argv[2]==='delivered'){console.error('broken');process.exit(1);}
try{const text=await main(process.argv.slice(2),fs.readFileSync(0,'utf8'));if(text)process.stdout.write(text+'\\n');process.exit(0);}catch(error){console.error(error.message);process.exit(1);}
`);
 const {store,run}=wiredProvider(t,{script}),one=openAsk(store,'The bot stopped.');
 const out=run([[TELEGRAM_JOB,one.words,false]]);
 assert.deepEqual(out.errors,[null],'no delivery error: Hermes records the words as delivered');assert.deepEqual(out.delivered,[one.words]);
 assert.match(out.log,/Delivered Asker, but a question in it could not be marked as answerable in the notebook\. broken/);
});

// The mark that a message went out waits for a writer holding the workspace, as a save does; on
// 19 December 2026 it failed at the first busy moment ("Workspace is being written by another process").
test('marking a delivered message waits while another program writes the workspace',async t=>{
 const {store,home}=setup(t),step=openAsk(store,'The bot stopped.');
 await recordRoutine(store,{routine:'Asker',text:step.words,home,delivery:['telegram']});
 // Another program holds the writer lock: a live process (this one) that the command is not.
 const lock=path.join(store.state,'workspace.lock');
 fs.writeFileSync(lock,JSON.stringify({pid:process.pid,thread:99,token:'another-writer',at:new Date().toISOString()}));
 const script=fileURLToPath(new URL('../scripts/background-report.mjs',import.meta.url));
 const child=spawn(process.execPath,[script,'delivered','--godspeed',store.root,'--home',home],{env:isolatedEnv(home)});
 let stderr='';child.stderr.on('data',d=>stderr+=d);child.stdin.end(step.words);
 const exited=new Promise(resolve=>child.on('close',resolve));
 await new Promise(resolve=>setTimeout(resolve,1500));
 assert.equal(child.exitCode,null,'still waiting while the lock is held: '+stderr);
 fs.unlinkSync(lock);
 assert.equal(await exited,0,stderr);
 assert.ok(new Store(store.root,{device:'pc'}).get('approvals',step.id).sent_at,'the step became answerable');
});

test('a Settings routine\'s result that cannot be recorded is not delivered',t=>{
 if(!python)return t.skip('needs Python');
 const {run}=wiredProvider(t,{node:path.join(os.tmpdir(),'no-such-node')});
 const out=run([[{id:'j1',name:'Weekly review',skill:'weekly-review',deliver:'telegram',resolved:{targets:{'telegram':[{platform:'telegram'}]},lane:'telegram'}},'Words.',false]]);
 assert.match(out.errors[0],/Not delivered: it could not be recorded/);assert.deepEqual(out.delivered,[]);
});

test('a failure bound for the owner\'s chats is withheld; a failure lane outside them is delivered as before',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);
 const out=run([[{id:'j1',name:'To notebook',skill:'coach',deliver:'local',failure_deliver:'telegram',resolved:{targets:{'telegram':[{platform:'telegram'}]},lane:'telegram'}},'Failed A.',true],[{id:'j2',name:'To Telegram',skill:'coach',deliver:'telegram',failure_deliver:'local',resolved:{targets:{},lane:'local'}},'Failed B.',true],
  [{id:'j3',name:'Failure silenced',skill:'coach',deliver:'telegram',failure_deliver:'origin',resolved:{targets:{},lane:'origin'}},'Failed C.',true],[{id:'j4',name:'Blank lane',skill:'coach',deliver:'local',failure_deliver:' ',resolved:{targets:{},lane:'local'}},'Failed D.',true],
  [{id:'j5',name:'Composite',skill:'coach',deliver:'local',failure_deliver:'telegram,local',resolved:{targets:{telegram:[{platform:'telegram'}]},lane:'telegram,local'}},'Failed E.',true],[{id:'j6',name:'Origin',skill:'coach',deliver:'local',failure_deliver:'origin',origin_platform:'telegram',resolved:{targets:{'origin':[{platform:'telegram'}]},lane:'origin'}},'Failed F.',true],
  [{id:'j7',name:'Elsewhere',skill:'coach',deliver:'local',failure_deliver:'discord',resolved:{targets:{'discord':[{platform:'discord'}]},lane:'discord'}},'Failed G.',true],[{id:'j8',name:'Unresolvable',skill:'coach',deliver:'telegram',resolved:{}},'Failed H.',true]]);
 assert.deepEqual(out.errors,[null,null,null,null,null,null,null,null]);
 assert.deepEqual(out.delivered,['Failed C.','Failed G.'],'only lanes that reach neither the owner\'s Telegram nor the notebook get the note');
 assert.deepEqual(records(new Store(store.root,{device:'pc'})),[],'nothing is recorded in the chat');
 const kept=fs.readFileSync(path.join(store.state,'ai-failures.log'),'utf8');
 for(const note of ['Failed A.','Failed B.','Failed D.','Failed E.','Failed F.','Failed H.'])assert.ok(kept.includes(note),note+' is kept in the failure log');
});

// A SCHEDULED FOLLOW-UP THAT FAILED (#385): the note Hermes delivered to the owner on 10 November 2026.
const ISSUE_NOTE="[Cron delivery: kofi-pricing-revisit-20261110] \u26a0\ufe0f Cron 'kofi-pricing-revisit-20261110' failed: the run could not start. Run `godspeed sync --pull` (`cannot import name 'conversation_id'`) and check `hermes cron runs e6114fa9f94c` (output saved under ~/godspeed/.godspeed/integrated/cron-runs/e6114fa9f94c.log)";
const FOLLOW_UP={id:'e6114fa9f94c',name:'kofi-pricing-revisit-20261110',prompt:'Check whether the Ko-fi price change from last week brought in more supporters, and tell Michael.',deliver:'telegram',schedule:{kind:'once',run_at:'2026-11-10T09:00:00+00:00'},repeat:{times:1,completed:0},resolved:{targets:{telegram:[{platform:'telegram'}]},lane:'telegram'}};
const keptLines=store=>{try{return fs.readFileSync(path.join(store.state,'ai-failures.log'),'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));}catch{return [];}};

test('no raw failure note reaches the owner, from a prompt follow-up or a skill job',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);
 const out=run([[FOLLOW_UP,ISSUE_NOTE,true],[{...FOLLOW_UP,id:'s1',skill:'coach',prompt:null},ISSUE_NOTE,true]]);
 assert.deepEqual(out.errors,[null,null]);assert.deepEqual(out.delivered,[]);
 const fresh=new Store(store.root,{device:'pc'});
 assert.deepEqual(records(fresh),[]);
 const said=JSON.stringify(readNotices(fresh));
 for(const part of ['kofi-pricing-revisit','[Cron delivery','hermes cron','godspeed sync','cannot import','~/'])assert.ok(!said.includes(part),part+' is not in a notice');
 const kept=keptLines(store);assert.equal(kept.length,2);assert.ok(kept.every(k=>k.diagnosis.includes('cannot import name')&&k.said===''));
 assert.deepEqual(kept.map(k=>[k.scheduled_job,k.origin,k.attempt]),[['e6114fa9f94c','e6114fa9f94c',1],['s1','s1',1]]);
});

test('a failed one-time follow-up stays owed, and the retry that works ends it',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t),before=Date.now();
 const failed=run([[FOLLOW_UP,ISSUE_NOTE,true]]);
 assert.equal(failed.created.length,1);
 const [retry]=failed.created;
 assert.deepEqual([retry.prompt,retry.name,retry.deliver,retry.repeat],[FOLLOW_UP.prompt,FOLLOW_UP.name,'telegram',1]);
 const due=Date.parse(retry.schedule)-before;assert.ok(due>3500000&&due<3700000,'tried again in about an hour, not '+retry.schedule);
 assert.match(retry.schedule,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00$/,'an ISO time, which Hermes runs once');
 const words='The Ko-fi change brought in three new supporters.';
 const worked=run([[{...FOLLOW_UP,id:'retry-1',skill:'coach',schedule:{kind:'once'}},words,false]]);
 assert.deepEqual(worked.errors,[null]);assert.deepEqual(worked.delivered,[words]);assert.deepEqual(worked.created,[]);
 assert.deepEqual(records(new Store(store.root,{device:'pc'})).map(r=>[r.content,r.delivered_to]),[[words,'telegram']]);
});

test('retries are bounded, and a follow-up that keeps failing is left for repair',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t),schedules=[];
 let job=FOLLOW_UP;
 for(let i=1;i<=4;i++){
  const out=run([[job,ISSUE_NOTE,true]]);
  assert.deepEqual([out.errors,out.delivered],[[null],[]]);
  if(i<4){assert.equal(out.created.length,1);schedules.push(Date.parse(out.created[0].schedule));job={...FOLLOW_UP,id:'retry-'+i};}
  else assert.deepEqual(out.created,[],'no fourth retry');
 }
 const hours=schedules.map(at=>Math.round((at-Date.now())/3600000));assert.deepEqual(hours,[1,6,24]);
 const fresh=new Store(store.root,{device:'pc'}),given=fresh.get('notifications','follow-up-given-up-e6114fa9f94c');
 assert.deepEqual([given.status,given.kind,given.link],['pending','follow-up-given-up','/dashboard/chat']);
 assert.equal(given.body,'A follow-up you asked for in the chat could not be done. It was tried 4 times and will not be tried again. You can ask for it again in the chat.');
 for(const name of ['kofi-pricing-revisit','e6114fa9f94c','retry-','failure log'])assert.ok(!given.body.includes(name),name+' is not in the notification');
 assert.deepEqual(keptLines(store).map(k=>[k.origin,k.attempt]),[1,2,3,4].map(a=>['e6114fa9f94c',a]));
 assert.deepEqual(readNotices(fresh),[],'without an AI, the owner\'s chat stays silent');
});

test('a follow-up that cannot be scheduled again is left for repair at once',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);
 const out=run([[{...FOLLOW_UP,name:'Unschedulable'},ISSUE_NOTE,true]]);
 assert.deepEqual([out.errors,out.delivered,out.created],[[null],[],[]]);
 const fresh=new Store(store.root,{device:'pc'});
 assert.match(fresh.get('notifications','follow-up-given-up-e6114fa9f94c').body,/It was tried 1 time and will not be tried again\. You can ask for it again in the chat\./);
 assert.deepEqual(keptLines(store).map(k=>[k.attempt,k.retry_error]),[[1,'jobs.json is locked']]);
 assert.deepEqual(readNotices(fresh),[]);
});

test('a follow-up whose retries could not be kept is left for repair at once, and said nothing about',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run,dir}=wiredProvider(t);fs.mkdirSync(path.join(dir,'follow-ups.json'));
 const out=run([[FOLLOW_UP,ISSUE_NOTE,true]]);
 assert.deepEqual([out.errors,out.delivered,out.created],[[null],[],[]],'no retry that would count from the start again');
 const fresh=new Store(store.root,{device:'pc'});
 assert.match(fresh.get('notifications','follow-up-given-up-e6114fa9f94c').body,/It was tried 1 time and will not be tried again\. You can ask for it again in the chat\./);
 const [kept]=keptLines(store);assert.match(kept.retry_error,/^the follow-up's retries could not be kept/);
 assert.deepEqual(readNotices(fresh),[]);
});

test('a retry whose link could not be kept after it was scheduled still runs, and is not reported as given up',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);
 const out=run([[{...FOLLOW_UP,name:'Unlinkable'},ISSUE_NOTE,true]]);
 assert.deepEqual([out.errors,out.delivered,out.created.length],[[null],[],1]);
 assert.equal(new Store(store.root,{device:'pc'}).get('notifications','follow-up-given-up-e6114fa9f94c'),undefined);
 const [kept]=keptLines(store);assert.match(kept.retry_error,/^the retry is scheduled, but could not be linked/);
});

test('a failure the notebook could not keep is not reported to Hermes as handled',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);fs.mkdirSync(path.join(store.state,'ai-failures.log'),{recursive:true});
 const out=run([[FOLLOW_UP,ISSUE_NOTE,true]]);
 assert.match(out.errors[0],/^Not delivered: the failure could not be kept in the notebook\. .*failure log could not be written/);
 assert.deepEqual(out.delivered,[]);
});

test('a recurring job\'s failure is kept and not said, and it is not scheduled again',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);
 const out=run([[{...FOLLOW_UP,id:'daily',schedule:{kind:'cron',expr:'0 9 * * *'},repeat:{times:null,completed:3}},ISSUE_NOTE,true]]);
 assert.deepEqual([out.errors,out.delivered,out.created],[[null],[],[]]);
 assert.equal(keptLines(store).length,1);assert.deepEqual(readNotices(new Store(store.root,{device:'pc'})),[]);
});

test('the owner hears one plain sentence about the follow-up, once, or nothing',async t=>{
 const {store,home}=setup(t),seen=[];
 const job={id:FOLLOW_UP.id,name:FOLLOW_UP.name,prompt:FOLLOW_UP.prompt};
 const failure=(attempt,ai,more={})=>followUpFailed(store,{job,origin:job.id,attempt,one_time:true,retry_at:'2026-11-10T10:00:00+00:00',given_up:false,note:ISSUE_NOTE,home,provider:ai,...more});
 const sentence='I could not check yet whether the Ko-fi price change brought in more supporters, so I will look again in an hour.';
 assert.deepEqual(await failure(1,provider([{about:'Ko-fi price',text:sentence}],seen)),{told:true,given_up:false});
 assert.ok(!JSON.stringify(seen).includes('cannot import'),'the raw note is never handed to the AI');
 assert.ok(seen[0].signal,'the writing is bounded in time');assert.equal(seen[0].contract,FOLLOW_UP_CONTRACT,'asked for one sentence');
 assert.deepEqual(await failure(2,provider([{about:'Ko-fi price',text:sentence}],seen)),{told:false,given_up:false});
 const notices=readNotices(store);assert.equal(notices.length,1);
 assert.deepEqual([notices[0].id,notices[0].text,notices[0].written],['follow-up-failed-'+job.id,sentence,true]);
 const other=setup(t);
 const refusedText=['The job kofi-pricing-revisit-20261110 did not run.','Run `godspeed sync --pull` and I will retry.','A Python error stopped the Ko-fi check.','The log at ~/godspeed/cron.log says why.'];
 for(const text of refusedText)assert.equal((await followUpFailed(other.store,{job,origin:job.id,attempt:1,one_time:true,given_up:false,note:ISSUE_NOTE,home:other.home,provider:provider([{about:'x',text}])})).told,false,text);
 assert.equal((await followUpFailed(other.store,{job,origin:job.id,attempt:1,one_time:true,given_up:false,note:ISSUE_NOTE,home:other.home,provider:async()=>{throw Error('down');}})).told,false);
 assert.deepEqual(readNotices(other.store),[]);
});

test('a follow-up that was given up is named by what it was for, never by its job name or id',async t=>{
 const job={id:'retry-3',name:FOLLOW_UP.name,prompt:FOLLOW_UP.prompt},seen=[];
 const givenUp=async ai=>{const {store,home}=setup(t);await followUpFailed(store,{job,origin:FOLLOW_UP.id,attempt:4,one_time:true,given_up:true,note:ISSUE_NOTE,home,provider:ai});return store.get('notifications','follow-up-given-up-'+FOLLOW_UP.id);};
 const named=await givenUp(provider([{about:'Ko-fi',text:'checking whether the Ko-fi price change brought in more supporters.'}],seen));
 assert.equal(named.body,'I could not do a follow-up you asked for in the chat: checking whether the Ko-fi price change brought in more supporters. It was tried 4 times and will not be tried again. You can ask for it again in the chat.');
 assert.equal(named.link,'/dashboard/chat');
 assert.equal(seen[0].contract,GIVEN_UP_CONTRACT);assert.ok(seen[0].signal,'the writing is bounded in time');
 assert.ok(!JSON.stringify(seen).includes('cannot import')&&!JSON.stringify(seen).includes(FOLLOW_UP.name),'the AI sees what it was for, not the note or the job name');
 const generic='A follow-up you asked for in the chat could not be done. It was tried 4 times and will not be tried again. You can ask for it again in the chat.';
 for(const text of ['the kofi-pricing-revisit-20261110 check','the e6114fa9f94c job','the cron job','the check in ~/godspeed/notes.md','a "pricing" check'])
  assert.equal((await givenUp(provider([{about:'x',text}]))).body,generic,text);
 assert.equal((await givenUp(async()=>{throw Error('down');})).body,generic,'without an AI the notification still says what to do');
 assert.equal((await givenUp(null)).body,generic);
});

test('a composite lane is recorded once for each destination Hermes resolves',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);
 const out=run([[{id:'j1',name:'Both',skill:'coach',deliver:'telegram,local',resolved:{targets:{telegram:[{platform:'telegram'}]},lane:'telegram,local'}},'To both.',false],
  [{id:'j2',name:'Twice',skill:'coach',deliver:'telegram:1,telegram:2',resolved:{targets:{'telegram:1':[{platform:'telegram'}],'telegram:2':[{platform:'telegram'}]},lane:'telegram:1,telegram:2'}},'To two chats.',false]]);
 assert.deepEqual(out.errors,[null,null]);assert.deepEqual(out.delivered,['To both.','To two chats.']);
 const saved=[...new Store(store.root,{device:'pc'}).records.values()].filter(r=>r.id.startsWith('background-report-')).sort((a,b)=>a.content+a.delivered_to<b.content+b.delivered_to?-1:1);
 assert.deepEqual(saved.map(r=>[r.content,r.delivered_to]),[['To both.','notebook'],['To both.','telegram'],['To two chats.','telegram']]);
});

test('a Settings routine\'s record holds the words Hermes sends: media out, credentials redacted',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);
 const out=run([[{id:'j1',name:'Secret',skill:'coach',deliver:'telegram',resolved:{targets:{telegram:[{platform:'telegram'}]},lane:'telegram'}},'Key is sk-secret-123.\nMEDIA:/tmp/x.png',false]]);
 assert.deepEqual(out.errors,[null]);
 const [saved,...none]=[...new Store(store.root,{device:'pc'}).records.values()].filter(r=>r.id.startsWith('background-report-'));
 assert.equal(none.length,0);assert.equal(saved.content,'Key is [redacted].');
});

test('a composite lane is recorded together or not at all',async t=>{
 const {store,home}=setup(t),{main}=await import('../scripts/background-report.mjs');
 await assert.rejects(main(['record','--godspeed',store.root,'--home',home,'--routine','R','--delivery','notebook,bogus'],'Words.'));
 assert.equal(records(new Store(store.root,{device:'pc'})).length,0);
 await main(['record','--godspeed',store.root,'--home',home,'--routine','R','--delivery','notebook,telegram'],'Words.');
 assert.equal(records(new Store(store.root,{device:'pc'})).length,2);
});

test('a Settings routine sent as media alone is recorded, so the next reply knows it',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);
 const out=run([[{id:'j1',name:'Chart',skill:'coach',deliver:'telegram',resolved:{targets:{telegram:[{platform:'telegram'}]},lane:'telegram'}},'MEDIA:/tmp/x.png',false]]);
 assert.deepEqual(out.errors,[null]);assert.deepEqual(out.delivered,['MEDIA:/tmp/x.png']);
 const [saved,...none]=[...new Store(store.root,{device:'pc'}).records.values()].filter(r=>r.id.startsWith('background-report-'));
 assert.equal(none.length,0);assert.match(saved.content,/file/);
});

test('a composite record that fails while being staged leaves no destination recorded',t=>{
 const {store,home}=setup(t);let prepared=0;const prepare=store.prepare.bind(store);
 store.prepare=(...args)=>{if(++prepared===2)throw new Error('disk full');return prepare(...args);};
 assert.throws(()=>recordRoutine(store,{routine:'R',text:'Words.',home,delivery:['notebook','telegram']}),/disk full/);
 assert.equal(records(new Store(store.root,{device:'pc'})).length,0);
});

test('a locally delivered Settings result is in the notebook chat\'s next reply',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t),root=store.root;
 run([[{id:'j2',name:'Morning brief',skill:'morning-brief',deliver:'local',resolved:{targets:{},lane:'local'}},'Good morning from Settings.',false]]);
 const plugin=fileURLToPath(new URL('../assistant-files/godspeed-context/__init__.py',import.meta.url)),dir=path.join(root,'plugin');
 fs.mkdirSync(dir);fs.copyFileSync(plugin,path.join(dir,'__init__.py'));fs.writeFileSync(path.join(dir,'mission-control.txt'),root);
 const hook=platform=>execFileSync(python,['-I','-c','import importlib.util,sys,json;s=importlib.util.spec_from_file_location("p",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(json.dumps(m.on_pre_llm_call(user_message="hi",platform=sys.argv[2])))',path.join(dir,'__init__.py'),platform],{encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}}).trim();
 const reply=JSON.parse(hook('cli')).context;
 assert.match(reply,/\[godspeed-reports\]/);assert.ok(reply.includes('Good morning from Settings.'));
 assert.equal(JSON.parse(hook('telegram'))?.context??null,null,'a notebook report is not for Telegram');
});

// AN ADOPTED MISSION CONTROL (4 November 2026, #225): the question of a waiting step reaches the owner
// through the notice sender and Hermes' wrapper, and a plain yes then approves it.
test('on an adopted mission control a waiting step\'s question is delivered by the notice sender and a plain yes approves it',async t=>{
 if(!python)return t.skip('needs Python');
 const {installStarter}=await import('../core/starter-workspace.mjs'),{routineFiles,writeRoutineFiles}=await import('../core/starting-routines.mjs');
 const {root,home,store}=setup(t);
 fs.mkdirSync(path.join(root,'rules'),{recursive:true});fs.writeFileSync(path.join(root,'AGENTS.md'),'# My own mission control\n');fs.writeFileSync(path.join(root,'rules','mine.md'),'Mine.\n');installStarter(root);
 const wire=fileURLToPath(new URL('../scripts/wire-assistant.mjs',import.meta.url));
 execFileSync(process.execPath,[wire,home],{env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_PORT:'41992',GODSPEED_DEVICE:'local',GODSPEED_ORIGINAL_RUNTIME:'on'},windowsHide:true});
 assert.match(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),/provider: "?godspeed_notebook"?/);
 writeRoutineFiles(home,routineFiles({root,home,state:store.state,timezone:'Europe/Berlin'}));
 const send=()=>execFileSync(python,[path.join(home,'scripts','godspeed-notices.py')],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home)}).trim();
 assert.equal(send(),'','the sender has started, with nothing queued');
 const opened=openAsk(store,'The bot stopped.');queueNotice(store,{id:'step-question',text:opened.words,step:opened.id});
 const words=send();
 assert.match(words,/Shall I go on\?/);
 const dir=path.join(home,'plugins','godspeed_notebook');
 const out=JSON.parse(execFileSync(python,['-I','-c',CRON_STUB,path.join(dir,'__init__.py'),JSON.stringify([[{...TELEGRAM_JOB,name:'Godspeed notices',script:'godspeed-notices.py'},words,false]])],{encoding:'utf8'}));
 assert.deepEqual(out.errors,[null]);
 const fresh=new Store(root,{device:'pc'});
 assert.ok(fresh.get('approvals',opened.id).sent_at,'certified once Hermes delivered it');
 const answer=heard(fresh,{chat:'telegram',words:'yes'});assert.equal(answer.kind,'answered');assert.equal(fresh.get('approvals',opened.id).status,'approved');
});

// A ROUTINE NEVER ASKS FOR A CODE (11 November 2026, #191).
const CODED=['Reply "approve aad2598f" to restart it, or "reject aad2598f" to cancel it.','Reply `approve 1ad58918` to let the proposed plan go ahead.','/approve 59f1d506','The old programs can still send messages. If you want me to stop them, send the code 336d5142.',
 'Reply **approve** `1ad58918` to go on.','Reply approve **aad2598f** to go on.','Reply "approve deadbeef" to go on.','To go on: approve #59f1d506','Antworte mit "genehmige 59f1d506".',
 'If you want me to stop them, type the code 336d5142.','Text me the code 336d5142.','Enter the code 336d5142 here to stop them.',
 'Reply approve 583920 to go on.','Reply approve 5839201 to go on.','Reply with 583920 to go on.','Enter the code `336d5142` here to stop them.','Enter the code **336d5142** in the chat.',
 'Reply "yes 721943a1" to go ahead.','To go ahead, answer with step-721943a1-0d01-4cc1-a3a5-18ba608e90ef','Type `no 583920` to stop.','Respond with 721943a1. Then I start.','Enter the code "336d5142" here.'];
const PROSE=['I\'d approve of an earlier bedtime: you slept well every night you were in bed by ten.','The fix is in https://github.com/MichaelZelbel/godspeed-mission-control/commit/9227a0b4 and ran fine overnight.','The board will approve 2026\'s budget on Friday.',
 'Enter the pickup code 583920 at the machine.','Text her the door code 4711.','Finance will approve Q3-budget on Monday.',
 'The council will approve facade repairs on Friday.','Die Bank genehmigt 250000 Euro.','Approve: decade-old pipes need work.',
 'The board will approve $25000000 for the bridge.','The board will approve €2500000 today.','Please reply with your thoughts.','Enter the code `4711` at the door.',
 'Your parcel is in locker 12. Enter the code 583920. Here is the address: Main St 4.','At the gate, enter the code 4711. Here is the map.','Enter the code 4711! Here we go.',
 'Model no A12345 is back in stock.','Invoice no 123456 was paid.','She said yes. 583920 people watched.','Reply to Anna. The code 4711 opens the gate.'];
const A_CODE=/approve|reject|code [0-9a-f]/i;

test('a routine\'s words that ask for a code to type are refused and recorded nowhere, for one destination or several',async t=>{
 const {store,home}=setup(t),{main}=await import('../scripts/background-report.mjs');
 for(const text of CODED){
  assert.throws(()=>recordRoutine(store,{routine:'R',text,home,delivery:'telegram'}),{message:ASKS_FOR_CODE},text);
  assert.throws(()=>recordRoutine(store,{routine:'R',text,home,delivery:['notebook','telegram']}),{message:ASKS_FOR_CODE},text);
  await assert.rejects(main(['record','--godspeed',store.root,'--home',home,'--routine','R','--receipts'],text),{message:ASKS_FOR_CODE},text);
 }
 assert.deepEqual(records(new Store(store.root,{device:'pc'})),[]);
 assert.doesNotMatch(ASKS_FOR_CODE,/\d/);
});

test('a routine\'s ordinary words, even with "approve" in prose or a commit in a link, are recorded exactly as written',async t=>{
 const {store,home}=setup(t);
 for(const text of PROSE)await recordRoutine(store,{routine:'R',text,home,delivery:'telegram'});
 assert.deepEqual(records(new Store(store.root,{device:'pc'})).map(r=>r.content).sort(),[...PROSE].sort());
});

test('Hermes delivers no coded routine result, says why in the run, and delivers ordinary words as written',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t);
 const out=run([...CODED,...PROSE].map(text=>[TELEGRAM_JOB,text,false]));
 assert.deepEqual(out.delivered,PROSE,'the delivery spy saw only the ordinary words');
 out.errors.slice(0,CODED.length).forEach(error=>assert.match(error,/^Not delivered: .*ask your owner to type a code/));
 assert.deepEqual(out.errors.slice(CODED.length),PROSE.map(()=>null));
 assert.deepEqual(records(new Store(store.root,{device:'pc'})).map(r=>r.content).sort(),[...PROSE].sort());
});

test('a routine that needs a yes asks with a waiting step instead, which a plain yes in the chat answers',async t=>{
 const {store,home}=setup(t);
 assert.throws(()=>recordRoutine(store,{routine:'cleanup',text:'Reply "approve aad2598f" to stop the six old programs.',home,delivery:'telegram'}),{message:ASKS_FOR_CODE});
 const step=openStep(store,{about:'Six old programs can still send you messages the chat cannot explain.',question:'Shall I stop them?',yes:'I will stop the six old programs.',no:'I will leave them running.',by:'routine:cleanup',chat:'telegram'});
 assert.equal(step.outcome,'asked');assert.equal(step.message,'','the gateway sends the question, with its buttons');
 const record=store.get('approvals',step.id);assert.ok(!A_CODE.test(record.about+' '+record.question));
 assert.equal(await cardSent(store,step.id),true);
 const answered=heard(store,{chat:'telegram',words:'yes'});
 assert.equal(answered.kind,'answered');assert.equal(answered.reply,'I will stop the six old programs.');
 assert.equal(store.get('approvals',step.id).status,'approved');
});

// The routine says the oldest unsaid notice, one a run (godspeed_routines.py notice()); a notice the
// product queued earlier (the spend guard's) is said first, and each report carries its own notice's facts.
test('the routine says each queued notice in turn, and every recorded report carries its own notice\'s facts',{skip:!python&&'needs Python'},async t=>{
 const {store,home}=setup(t),script=fileURLToPath(new URL('../core/routine-scripts/godspeed_routines.py',import.meta.url));
 queueNotice(store,{id:'spend-1',text:'Your balance is low.',about:'OpenRouter spending'});
 queueNotice(store,notice);
 const select=()=>{const out=execFileSync(python,['-I','-c','import importlib.util,sys,json,os;s=importlib.util.spec_from_file_location("r",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);f=m.notice({"notices":sys.argv[2],"home":sys.argv[3]})\nif f:\n n,said,held=f;json.dump({"ids":m.said_ids(said)+[n["id"]]},open(said,"w"));m.release(held);print(json.dumps(n))',script,path.join(store.state,'notices.json'),home],{encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}}).trim();return out?JSON.parse(out):null;};
 const first=select(),second=select();
 assert.equal(first.id,'spend-1','the older notice is said first');assert.equal(second.id,notice.id);assert.equal(select(),null,'one notice a run, and nothing more');
 for(const n of [first,second]){await sayNotice(store,{notice:n,home,provider:provider([{about:n.about,text:'Said: '+n.id}])});}
 const saved=records(store);assert.equal(saved.length,2);
 assert.deepEqual(saved.find(r=>r.content==='Said: spend-1').report.facts,['Your balance is low.']);
 assert.deepEqual(saved.find(r=>r.content==='Said: '+notice.id).report.facts,notice.facts);
});

// #1619: Hermes' "Provider fallback" line (hermes_cli/fallback_config.py, pre_agent_fallback_notice) never opens
// a delivered result. The recorded words and the delivered words are one text.
test('the provider-fallback line is removed from what is recorded and delivered, and nothing else is touched',t=>{
 if(!python)return t.skip('needs Python');
 const {store,run}=wiredProvider(t),line='\u26a0\ufe0f Provider fallback: openrouter/model-a unavailable; using ollama/model-b for this response.';
 const job=(id,name)=>({id,name,skill:'coach',deliver:'local',resolved:{targets:{},lane:'local'}});
 const cases=[[line+'\n\nGood morning.','Good morning.'],[line+'\r\n\r\nGood morning.','Good morning.'],['Good morning.','Good morning.'],
  ['  '+line+'\n\nGood morning.','  '+line+'\n\nGood morning.'],['Good morning.\n\n'+line+'\n\nBye.','Good morning.\n\n'+line+'\n\nBye.'],
  ['\u26a0\ufe0f Provider fallback: a unavailable; using b for this response. Really.\n\nGood morning.','\u26a0\ufe0f Provider fallback: a unavailable; using b for this response. Really.\n\nGood morning.'],
  ['\u26a0\ufe0f Provider fallback: a unavailable.\n\nGood morning.','\u26a0\ufe0f Provider fallback: a unavailable.\n\nGood morning.'],
  [line+'\n\n[SILENT]','[SILENT]'],[line+'\n\n# Cron Job: X (FAILED)\n\nError: no model','# Cron Job: X (FAILED)\n\nError: no model']];
 const out=run(cases.map(([text],i)=>[job('f'+i,'Fallback '+i),text,false]));
 assert.deepEqual(out.errors,cases.map(()=>null));assert.deepEqual(out.delivered,cases.map(c=>c[1]));
 const recorded=[...new Store(store.root,{device:'pc'}).records.values()].filter(r=>r.id.startsWith('background-report-')).map(r=>r.content.replace(/\r\n/g,'\n'));
 for(const [,want] of cases)if(want.trim()&&want!=='[SILENT]'&&!want.startsWith('# Cron Job'))assert.ok(recorded.includes(want.trim().replace(/\r\n/g,'\n')),'recorded as delivered: '+want);
 assert.equal(recorded.filter(r=>r.startsWith('\u26a0\ufe0f Provider fallback: openrouter')).length,1,'only the case whose line is not the very first one keeps it');
});
