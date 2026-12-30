import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {HERMES_RELEASES_URL,UPDATE_FILE,HermesUpdate,eligibleRelease,readHermesUpdate,readTestedTag,releaseDecision,scenarioHermesReleaseUrl,updateStatus} from '../core/hermes-update.mjs';
import {scrubGitEnvironment} from '../core/assistant-files.mjs';
import {HermesLifecycle} from '../core/hermes-lifecycle.mjs';
import {NativeScheduler} from '../core/native-scheduler.mjs';
import {nativeAgent} from '../core/native-agent.mjs';
import {readNotices} from '../core/notices.mjs';
import {GODSPEED_PLUGINS} from '../core/godspeed-plugins.mjs';
import {connectRoutineAI,routineAIStatus} from '../core/routine-ai.mjs';
import {createService} from '../server/main.mjs';

const at='2026-11-06T04:15:00Z',old=new Date(Date.parse(at)-8*24*60*60*1000).toISOString(),recent=new Date(Date.parse(at)-3*24*60*60*1000).toISOString();
const releases=versions=>versions.map(tag=>({tag_name:'v'+tag,published_at:tag.includes('-')?recent:old,prerelease:tag.includes('-')}));
const ago=(days,tag)=>({tag_name:'v'+tag,published_at:new Date(Date.parse(at)-days*24*60*60*1000).toISOString(),prerelease:tag.includes('-')});
const isUpdate=call=>call.join(' ')==='hermes update --no-backup --yes';
const applied=calls=>calls.some(isUpdate);
const jobsWait='A scheduled job runs soon; the update waits for tomorrow at 04:15.';
const unreadableWait='The scheduled jobs or their run history could not be read; the update waits for tomorrow at 04:15.';
const writeJobs=(home,jobs)=>fs.writeFileSync(path.join(home,'cron','jobs.json'),JSON.stringify(jobs));
const ledgerFile=home=>path.join(home,'cron','executions.db');
const producerLedger=fs.readFileSync(new URL('../../scenarios/hermes-update-rollback-executions.sql',import.meta.url),'utf8');
function idleScheduler(home){
 fs.mkdirSync(path.join(home,'cron'),{recursive:true});
 writeJobs(home,{jobs:[]});
 const db=new DatabaseSync(ledgerFile(home));
 try{db.exec(producerLedger+'DELETE FROM executions;');}
 finally{db.close();}
}
function writeExecutions(home,rows){
 const db=new DatabaseSync(ledgerFile(home));
 try{
  const insert=db.prepare("INSERT INTO executions(id,source,process_id,pid,job_id,status,claimed_at) VALUES (lower(hex(randomblob(16))),'scheduler','fixture',1,?,?,?)");
  for(const row of rows)insert.run(...row);
 }finally{db.close();}
}
function assertDeferred(result,calls,reason){
 assert.equal(result.result,'skipped');
 assert.equal(result.reason,reason);
 assert.equal(calls.some(call=>call.join(' ')==='hermes gateway stop'||call[1]==='backup'||isUpdate(call)),false);
}
function assertSilentRollback(store,step){
 const bells=store.list('notifications');
 assert.equal(bells.length,1);
 const [bell]=bells;
 assert.equal(bell.id,'hermes-update-1.1.0');
 assert.equal(bell.status,'pending');
 assert.equal(bell.kind,'hermes-update-rolled-back');
 const repairs=store.list('work_items');
 assert.equal(repairs.length,1);
 const [repair]=repairs;
 assert.equal(repair.id,'repair-hermes-update-1.1.0');
 assert.equal(repair.kind,'repair');
 assert.equal(repair.state,'needs_review');
 assert.ok(repair.error.includes(step));
 assert.deepEqual(readNotices(store),[]);
}
function fixture(t,{breaks,rejects,isDocker=false,aiFails=false,releaseLimit,releaseUrl,moved}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-update-')),source=path.join(root,'hermes-agent'),home=path.join(root,'.hermes'),executable=path.join(root,'bin','hermes');fs.mkdirSync(path.join(source,'hermes_cli'),{recursive:true});fs.mkdirSync(path.join(source,'venv','bin'),{recursive:true});fs.mkdirSync(path.dirname(executable),{recursive:true});fs.writeFileSync(path.join(source,'hermes_cli','__init__.py'),'');fs.writeFileSync(path.join(source,'venv','bin','python3'),'');fs.writeFileSync(executable,'');idleScheduler(home);fs.writeFileSync(path.join(home,'config.yaml'),'model:\n  provider: test\n  default: test\n');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let version='1.0.0',offer='1.1.0',updated=false,asked=0,clock=new Date(at);const calls=[],callOptions=[],releaseUrls=[];
 const run=async(exe,args,options)=>{calls.push([path.basename(exe),...args]);callOptions.push(options);if(exe==='git'){
  if(args[0]==='rev-parse')return {code:0,stdout:args[1]==='--is-inside-work-tree'?'true\n':'old-commit\n',stderr:''};
  if(args[0]==='status')return {code:0,stdout:'',stderr:''};
  if(args[0]==='remote')return {code:0,stdout:'https://github.com/NousResearch/hermes-agent.git\n',stderr:''};
  if(args[0]==='log'&&args[1]==='-g'&&moved)return {code:0,stdout:'HEAD@{'+Math.floor(Date.parse(moved)/1000)+'}\n',stderr:''};
  if(args[0]==='reset'){version='1.0.0';updated=false;return {code:0,stdout:'',stderr:''};}
 }
 if(path.basename(exe)==='hermes'){
  if(args[0]==='--version')return {code:0,stdout:'Hermes '+version+'\n',stderr:''};
  if(args[0]==='backup'){fs.mkdirSync(path.dirname(args[2]),{recursive:true});fs.writeFileSync(args[2],'backup');return {code:0,stdout:'saved\n',stderr:''};}
  if(args[0]==='update'&&args[1]==='--check')return {code:0,stdout:'v'+offer+' is ready\n',stderr:''};
  if(args[0]==='update'){if(rejects==='update')throw Object.assign(Error('token=sk-secret-token-value-123456789'),{code:'TIMEOUT',stderr:'token=sk-secret-token-value-123456789'});version=offer;updated=true;return {code:0,stdout:'updated\n',stderr:''};}
  if(breaks==='gateway restart'&&args.join(' ')==='gateway restart'&&updated)return {code:1,stdout:'',stderr:'restart failed'};
  if(breaks===args.join(' ')&&updated)return {code:1,stdout:'token=sk-secret-token-value-123456789\n',stderr:'failed'};
  return {code:0,stdout:'ok\n',stderr:''};
 }
 return {code:0,stdout:'',stderr:''};
 };
 const fetcher=async url=>{releaseUrls.push(url);return {ok:true,json:async()=>[ago(8,'1.1.0'),ago(3,'1.2.0-rc.1'),ago(9,'1.0.1')]};};
 const store=new Store(root),updater=new HermesUpdate({store,descriptor:{verified:true,executable,home,sourceRoot:source},run,now:()=>clock,ask:async()=>{asked++;if(aiFails)throw Error('provider unavailable');},fetcher,isDocker:()=>isDocker,releaseLimit,releaseUrl});
 return {store,updater,calls,callOptions,releaseUrls,asked:()=>asked,setClock:value=>{clock=new Date(value);},setOffer:value=>{offer=value;}};
}

function taggedFixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-update-tagged-')),source=path.join(root,'hermes-agent'),home=path.join(root,'.hermes'),executable=path.join(root,'bin','hermes'),git=args=>execFileSync('git',['-C',source,...args],{encoding:'utf8',env:scrubGitEnvironment(process.env)}).trim();fs.mkdirSync(path.join(source,'hermes_cli'),{recursive:true});fs.mkdirSync(path.dirname(executable),{recursive:true});idleScheduler(home);fs.writeFileSync(path.join(source,'hermes_cli','__init__.py'),'');git(['init','-q']);git(['config','user.email','test@example.com']);git(['config','user.name','Test']);
 for(const version of ['1.0.0','1.1.0','1.2.0']){fs.writeFileSync(path.join(source,'VERSION'),version+'\n');git(['add','.']);git(['commit','-qm','release '+version]);git(['tag','v'+version]);}git(['reset','--hard','v1.0.0']);git(['remote','add','origin','https://github.com/NousResearch/hermes-agent.git']);
 fs.writeFileSync(executable,[
  '#!/usr/bin/env node',"import fs from 'node:fs';","import path from 'node:path';","import {execFileSync} from 'node:child_process';",`import {scrubGitEnvironment} from ${JSON.stringify(new URL('../core/assistant-files.mjs',import.meta.url).href)};`,
  "const args=process.argv.slice(2),root=path.dirname(path.dirname(process.argv[1])),source=path.join(root,'hermes-agent'),flag=name=>fs.existsSync(path.join(root,name)),run=args=>execFileSync('git',args,{encoding:'utf8',env:scrubGitEnvironment(process.env)}).trim(),version=()=>run(['-C',source,'describe','--tags','--exact-match']).replace(/^v/,''),available=()=>flag('available')?fs.readFileSync(path.join(root,'available'),'utf8').trim():run(['-C',source,'tag','--sort=-v:refname']).split(/\\r?\\n/)[0].replace(/^v/,'');",
  "if(args[0]==='--version'){console.log('Hermes '+version());process.exit(0);}",
  "if(args[0]==='update'&&args[1]==='--check'){console.log('v'+available()+' is ready');process.exit(0);}",
  "if(args[0]==='update'&&flag('fail-update')){console.error('token=sk-secret-token-value-123456789');process.exit(1);}",
  "if(args[0]==='update'){run(['-C',source,'reset','--hard','v'+available()]);fs.writeFileSync(path.join(root,'dependencies-installed'),version());process.exit(0);}",
  "if(args[0]==='backup'){fs.mkdirSync(path.dirname(args[2]),{recursive:true});fs.writeFileSync(args[2],'backup');process.exit(0);}",
  "if(args[0]==='pm'&&args[1]==='install'){fs.writeFileSync(path.join(root,'dependencies-installed'),version());process.exit(0);}",
  "if(args[0]==='cron'&&args[1]==='list'&&flag('fail-cron')&&version()!=='1.0.0'){console.error('cron failed');process.exit(1);}",
  "if(args[0]==='plugins'&&flag('fail-plugin')&&fs.readFileSync(path.join(root,'fail-plugin'),'utf8').trim()===path.basename(args[2])&&version()!=='1.0.0'){console.error('plugin import failed');process.exit(1);}",
  "if(args[0]==='gateway'&&args[1]==='restart'&&flag('fail-restored-restart')&&version()==='1.0.0'){console.error('restart failed');process.exit(1);}",
  'process.exit(0);'
 ].join('\n'),{mode:0o755});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new Store(root),updater=new HermesUpdate({store,descriptor:{verified:true,executable,home,sourceRoot:source},now:()=>new Date(at),ask:async()=>{}}),rows=versions=>versions.map(version=>({tag_name:'v'+version,published_at:old,prerelease:version.includes('-')}));
 return {root,source,store,updater,rows,head:()=>git(['describe','--tags','--exact-match']),setAvailable:version=>fs.writeFileSync(path.join(root,'available'),version)};
}

test('the tagged fixture ignores an inherited Git repository location',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-update-scratch-')),scratch=path.join(root,'scratch'),git=args=>execFileSync('git',['-C',scratch,...args],{encoding:'utf8',env:scrubGitEnvironment(process.env)}).trim();fs.mkdirSync(scratch,{recursive:true});git(['init','-q']);git(['config','user.email','test@example.com']);git(['config','user.name','Test']);fs.writeFileSync(path.join(scratch,'keep'),'unchanged\n');git(['add','keep']);git(['commit','-qm','scratch']);const before={head:git(['rev-parse','HEAD']),status:git(['status','--porcelain'])},previous=process.env.GIT_DIR;t.after(()=>fs.rmSync(root,{recursive:true,force:true}));process.env.GIT_DIR=path.join(scratch,'.git');try{assert.equal(taggedFixture(t).head(),'v1.0.0');}finally{if(previous===undefined)delete process.env.GIT_DIR;else process.env.GIT_DIR=previous;}
 assert.deepEqual({head:git(['rev-parse','HEAD']),status:git(['status','--porcelain'])},before);
});

test('Hermes children remove inherited Git variables',async t=>{
 const names=['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_CEILING_DIRECTORIES','GIT_SSH','git_SsH_Command'],previous=Object.fromEntries(names.map(name=>[name,process.env[name]]));for(const name of names)process.env[name]='inherited-'+name;
 try{const f=fixture(t);await f.updater.runNow();const updateOptions=f.calls.map((call,index)=>call[1]==='update'?f.callOptions[index]:null).filter(Boolean);assert.equal(updateOptions.length,2);for(const options of f.callOptions)assert.equal(Object.keys(options.env).some(name=>name.toUpperCase().startsWith('GIT_')),false);}
 finally{for(const name of names){if(previous[name]===undefined)delete process.env[name];else process.env[name]=previous[name];}}
});

test('only published stable releases are taken, and the target is the newest one',()=>{
 const target=eligibleRelease([ago(8,'1.1.0'),ago(3,'1.2.0-rc.1'),ago(9,'1.0.1')],'1.0.0',Date.parse(at),{},'v1.0.0');
 assert.deepEqual(target,{tag:'v1.1.0',version:'1.1.0',at:Date.parse(old),prerelease:false});
 assert.equal(eligibleRelease([ago(8,'1.1.0'),ago(3,'1.2.0')],'1.0.0',Date.parse(at),{},'v1.0.0')?.version,'1.2.0','a young newest release is taken once the first newer one is a week old, because Hermes goes to the newest');
 assert.equal(eligibleRelease([ago(8,'1.1.0'),{...ago(1,'1.2.0'),draft:true}],'1.0.0',Date.parse(at),{},'v1.0.0')?.version,'1.1.0','a draft is never taken');
});

test('Hermes old date-named releases are ignored, so a tested new main version is still taken',()=>{
 const rows=[ago(9,'0.23.2'),ago(1.5,'1.0.0'),ago(80,'2026.9.24'),ago(90,'2026.9.21'),ago(100,'2026.8.31')];
 const decision=releaseDecision(rows,'Hermes Agent v0.23.1 (2026.9.24)',Date.parse(at),{},'v1.0.0');
 assert.equal(decision.target?.version,'1.0.0');assert.doesNotMatch(JSON.stringify(decision),/2026/);
 assert.equal(releaseDecision([ago(80,'2026.9.24')],'0.23.1',Date.parse(at),{},'v1.0.0').reason,'Hermes is up to date.');
});

test('releases every 4 days: an install 8 days behind updates and one 3 days behind waits',()=>{
 const rows=[ago(2,'0.23.6'),ago(6,'0.23.5'),ago(10,'0.23.4'),ago(14,'0.23.3')],now=Date.parse(at);
 assert.equal(eligibleRelease(rows,'0.23.3',now,{},'v0.23.0')?.version,'0.23.6','the first newer release is 10 days old, so it goes to the newest');
 assert.equal(eligibleRelease(rows,'0.23.4',now,{},'v0.23.0'),null,'the first newer release is only 6 days old');
});

test('an install whose next release is under a week old waits and says so',()=>{
 const rows=[ago(2,'0.23.6'),ago(6,'0.23.5'),ago(10,'0.23.4')],decision=releaseDecision(rows,'0.23.4',Date.parse(at),{},'v0.23.0');
 assert.equal(decision.target,undefined);assert.match(decision.reason,/^Hermes 0\.23\.5 is not a week old yet/);
});

test('a release under a day old waits until tomorrow',()=>{
 const decision=releaseDecision([ago(9,'1.0.1'),ago(0.2,'1.0.2')],'1.0.0',Date.parse(at),{},'v1.0.0');
 assert.equal(decision.reason,'Hermes 1.0.2 came out less than a day ago; it is taken tomorrow at 04:15.');
});

test('a new main version is taken only when the tested-version file names it',()=>{
 const yes=releaseDecision([ago(1.5,'1.0.0')].concat([ago(9,'0.23.7')]),'0.23.1',Date.parse(at),{},'v1.0.0');assert.equal(yes.target?.version,'1.0.0');
 const day=releaseDecision([ago(9,'0.23.7'),ago(1.1,'1.0.0')],'0.23.1',Date.parse(at),{},'v1.0.0');assert.equal(day.target?.version,'1.0.0');
 const no=releaseDecision([ago(9,'1.0.1'),ago(9,'2.0.0')],'1.0.0',Date.parse(at),{},'v1.0.0');assert.equal(no.target,undefined);assert.equal(no.reason,'Hermes 2.0 waits until Godspeed has been tested with it.');
 assert.equal(releaseDecision([ago(9,'2.0.0')],'1.0.0',Date.parse(at),{},null).target,undefined,'a missing tested-version file never allows a new main version');
 assert.equal(releaseDecision([ago(9,'1.0.1')],'1.0.0',Date.parse(at),{},null).target?.version,'1.0.1','the installed main version is always allowed');
 assert.equal(JSON.parse(fs.readFileSync(new URL('../core/hermes-tested.json',import.meta.url),'utf8')).tag,'v1.0.0');assert.equal(readTestedTag(),'v1.0.0');
});

test('a release that failed here waits 30 days before another try',()=>{
 const rows=[ago(9,'1.1.0')],failed={'1.1.0':new Date(Date.parse(at)-10*24*60*60*1000).toISOString()};
 assert.match(releaseDecision(rows,'1.0.0',Date.parse(at),failed,'v1.0.0').reason,/did not work here/);
 assert.equal(releaseDecision(rows,'1.0.0',Date.parse(at)+25*24*60*60*1000,failed,'v1.0.0').target?.version,'1.1.0');
});

test('the fixed production release source and explicit scenario source stay separate',async t=>{
 const production=fixture(t);await production.updater.releases();assert.deepEqual(production.releaseUrls,[HERMES_RELEASES_URL]);
 const releaseUrl=scenarioHermesReleaseUrl(48123),scenario=fixture(t,{releaseUrl});await scenario.updater.releases();assert.deepEqual(scenario.releaseUrls,[releaseUrl]);
});

test('a passing published release is backed up, updated, restarted, checked, and visible in Settings',async t=>{
 const f=fixture(t),result=await f.updater.runNow(),state=readHermesUpdate(f.store),stop=f.calls.findIndex(call=>call.join(' ')==='hermes gateway stop'),backup=f.calls.findIndex(call=>call[1]==='backup'),update=f.calls.findIndex(isUpdate);assert.equal(result.result,'updated');assert.equal(result.version,'1.1.0');assert.equal(f.asked(),1);assert.ok(update>=0);assert.equal(f.callOptions[update].timeoutMs,40*60*1000);assert.ok(f.calls.some(call=>call.join(' ')==='hermes gateway restart'));assert.ok(stop>=0&&stop<backup,'the gateway is paused before the restorable snapshot');for(const name of GODSPEED_PLUGINS)assert.ok(f.calls.some(call=>call.join(' ').includes('plugins doctor')&&call.join(' ').includes(name)));assert.ok(fs.existsSync(state.backup));assert.deepEqual(f.store.list('notifications'),[]);
});

test('a job due in 30 minutes at the final pre-stop check spends the daily attempt',async t=>{
 const f=fixture(t),home=f.updater.descriptor.home,run=f.updater.run;
 let previews=0;
 f.updater.run=async(executable,args,options)=>{
  if(args.join(' ')==='update --check'&&++previews===1){
   writeJobs(home,{jobs:[{id:'brief',next_run_at:'2026-11-06T04:45:00Z'}]});
  }
  return run(executable,args,options);
 };
 assertDeferred(await f.updater.tick('UTC'),f.calls,jobsWait);
 assert.equal(readHermesUpdate(f.store).last.day,'2026-11-06');
 writeJobs(home,{jobs:[]});
 assert.equal(await f.updater.tick('UTC'),null);
 assert.equal(previews,1);
 f.setClock('2026-11-07T04:15:00Z');
 assert.equal((await f.updater.tick('UTC')).result,'updated');
 assert.equal(previews,2);
});

test('the final scheduler check protects due agent jobs and active executions',async t=>{
 const due='2026-11-06T05:15:00Z',later='2026-11-06T05:15:01Z',recentClaim='2026-11-06T05:14:00.123456+01:00';
 for(const [name,jobs,rows,reason] of [
  ['an offset-aware job due at the one-hour boundary',{jobs:{brief:{next_run_at:'2026-11-06T06:15:00+01:00'}}},[],jobsWait],
  ['an overdue job',[{id:'brief',next_run_at:'2026-11-06T04:14:00Z'}],[],jobsWait],
  ['a recently claimed job',[{id:'brief',next_run_at:later}],[['brief','claimed',recentClaim]],jobsWait],
  ['a running gated job',{jobs:{key:{id:'gated',script:'gate.py',next_run_at:due}}},[['gated','running',recentClaim]],jobsWait],
  ['a future claim under clock skew',[{id:'brief',next_run_at:later}],[['brief','claimed',later]],jobsWait],
  ['a later job and a claim exactly four hours old',[{id:'brief',next_run_at:later}],[['brief','claimed','2026-11-06T00:15:00Z']]],
  ['excluded jobs and unrelated or completed executions',[
   {id:'gated',script:'gate.py',next_run_at:'2026-11-06T04:30:00Z'},
   {id:'paused',state:'paused',next_run_at:due},
   {id:'pause-marker',paused_at:recentClaim,next_run_at:due},
   {id:'script',no_agent:true,script:'report.py',next_run_at:due},
   {id:'disabled',enabled:false,next_run_at:due},
   {id:'finished',state:'completed'},
   {id:'failed-once',state:'error',schedule:{kind:'once'}},
  ],[['paused','running',recentClaim],['pause-marker','claimed',recentClaim],['script','running',recentClaim],
     ['disabled','claimed',recentClaim],['missing','running',recentClaim],['gated','completed',recentClaim]]],
  ...[{kind:'cron',expr:'30 5 * * *'},{kind:'interval',minutes:60}].flatMap(schedule=>[
   [`a ${schedule.kind} pending occurrence before its advanced next run`,[{id:'brief',schedule,next_run_at:later,pending_slot:{scheduled_at:'2026-11-06T04:14:00Z',at:'2026-11-06T04:14:00Z',by:'previous-owner'}}],[],jobsWait],
   [`a ${schedule.kind} pending occurrence without its timestamp`,[{id:'brief',schedule,next_run_at:later,pending_slot:{by:'previous-owner'}}],[],unreadableWait],
  ]),
  ...['0 9 1 * *','0 9 * * fri-mon'].map(expr=>['a failed '+expr+' job with a later run does not stop the update',[{
   id:'brief',last_status:'error',last_run_at:'2026-10-01T04:00:00Z',schedule:{kind:'cron',expr},next_run_at:later}],[]]),
  ['a missing terminal schedule kind',[{id:'brief',state:'error',next_run_at:due}],[],unreadableWait],
  ['an unreadable terminal schedule kind',[{id:'brief',state:'error',schedule:{kind:17},next_run_at:due}],[],unreadableWait],
  ['an impossible calendar date',[{id:'brief',next_run_at:'2026-11-31T04:45:00Z'}],[],unreadableWait],
  ...['claimed','running'].map(status=>[`an unreadable ${status} job identity`,[{id:'gated',script:'gate.py'}],[[Buffer.from('gated'),status,recentClaim]],unreadableWait]),
  ['a job with an ambiguous next run',[{id:'brief',next_run_at:'2026-11-06T04:45:00'}],[],unreadableWait],
  ['a gated job with an unreadable active claim',[{id:'gated',script:'gate.py'}],[['gated','running','invalid']],unreadableWait],
 ])await t.test(name,async t=>{
  const f=fixture(t),home=f.updater.descriptor.home;
  writeJobs(home,jobs);
  writeExecutions(home,rows);
  const result=await f.updater.runNow();
  if(reason)assertDeferred(result,f.calls,reason);
  else assert.equal(result.result,'updated');
 });
});

test('the updater reads the pinned Hermes ledger after the release preview',async t=>{
 for(const [job,expected] of [
  ['claimed-job',jobsWait],['running-job',jobsWait],['completed-job',null],
  ['expired-job',null],['unrelated-job',null]
 ])await t.test(job,async t=>{
  const f=fixture(t),home=f.updater.descriptor.home,run=f.updater.run;
  writeJobs(home,{jobs:{[job]:{script:'gate.py'}}});
  f.updater.run=async(executable,args,options)=>{
   if(args.join(' ')==='update --check'){
    const db=new DatabaseSync(ledgerFile(home));
    t.after(()=>db.close());
    db.exec('PRAGMA journal_mode=WAL; DROP TABLE executions;'+producerLedger);
   }
   return run(executable,args,options);
  };
  const result=await f.updater.runNow();
  if(expected)assertDeferred(result,f.calls,expected);
  else assert.equal(result.result,'updated');
 });
});

test('the final scheduler check defers when either input is unreadable',async t=>{
 for(const [name,damage] of [
  ['malformed JSON',home=>fs.writeFileSync(path.join(home,'cron','jobs.json'),'{')],
  ['a damaged job list',home=>writeJobs(home,{jobs:{brief:null}})],
  ['a missing ledger',home=>fs.unlinkSync(ledgerFile(home))],
  ['an incompatible ledger',home=>fs.writeFileSync(ledgerFile(home),'')],
 ])await t.test(name,async t=>{
  const f=fixture(t);
  damage(f.updater.descriptor.home);
  assertDeferred(await f.updater.runNow(),f.calls,unreadableWait);
 });
});

test('the final scheduler check defers on named pipes in scheduler inputs',{skip:process.platform==='win32'},async t=>{
 for(const name of ['jobs.json','executions.db','executions.db-journal','executions.db-wal','executions.db-shm'])await t.test(name,async t=>{
  const f=fixture(t),file=path.join(f.updater.descriptor.home,'cron',name);
  fs.rmSync(file,{force:true});
  execFileSync('mkfifo',[file]);
  assertDeferred(await f.updater.runNow(),f.calls,unreadableWait);
 });
});

test('a locked run history defers the update before the gateway stops',async t=>{
 const f=fixture(t),db=new DatabaseSync(ledgerFile(f.updater.descriptor.home));
 try{
  db.exec('BEGIN EXCLUSIVE');
  assertDeferred(await f.updater.runNow(),f.calls,unreadableWait);
 }finally{db.close();}
});

test('a rollback keeps the AI saved in Settings while the update ran',async t=>{
 const f=fixture(t,{breaks:'cron list'}),home=f.updater.descriptor.home,state=f.store.state,configFile=path.join(home,'config.yaml');
 const choose=model=>({url:'https://openrouter.ai/api/v1/chat/completions',key:'sk-or-test-key-1234567890',model});
 const save=config=>{connectRoutineAI({home,state,config});fs.writeFileSync(path.join(state,'provider.json'),JSON.stringify(config));};
 save(choose('old-model'));
 const command=f.updater.command.bind(f.updater);let backedUp='';
 f.updater.command=async(executable,args,options)=>{
  if(args[0]==='backup')backedUp=fs.readFileSync(configFile,'utf8');
  // Settings saves another model while the update is running, after the backup was made.
  if(args[0]==='update'&&args[1]==='--no-backup')save(choose('new-model'));
  // Hermes' own import puts the whole backed up home back, config.yaml included.
  if(args[0]==='import'){fs.writeFileSync(configFile,backedUp);return {code:0,stdout:'',stderr:''};}
  return command(executable,args,options);
 };
 assert.equal((await f.updater.runNow()).result,'rolled-back');
 assert.equal(routineAIStatus({home,state}).model,'new-model');
 assert.equal(JSON.parse(fs.readFileSync(path.join(state,'provider.json'),'utf8')).model,'new-model');
});

test('a rollback goes on to the end when the AI saved in Settings cannot be read',async t=>{
 const f=fixture(t,{breaks:'cron list'}),home=f.updater.descriptor.home,state=f.store.state;
 connectRoutineAI({home,state,config:{url:'https://openrouter.ai/api/v1/chat/completions',key:'sk-or-test-key-1234567890',model:'old-model'}});
 fs.writeFileSync(path.join(state,'provider.json'),'{"url":"https://openr');
 const said=[],real=console.error;console.error=(...a)=>said.push(a.join(' '));
 try{assert.equal((await f.updater.runNow()).result,'rolled-back');}finally{console.error=real;}
 assert.ok(f.calls.some(call=>call.join(' ').endsWith('gateway restart')),'the assistant was not started again');
 assert.ok(said.some(line=>/AI chosen in Settings could not be put back/.test(line)));
});

test('a second rollback of the same version preserves the edited repair and bell identity',async t=>{
 const f=fixture(t,{breaks:'cron list'});
 assert.equal((await f.updater.runNow()).result,'rolled-back');
 const bell=f.store.get('notifications','hermes-update-1.1.0');
 f.store.save('work_items',{id:'repair-hermes-update-1.1.0',title:'My repair notes',metadata:{owner:true}});
 const repair=f.store.get('work_items','repair-hermes-update-1.1.0');
 assert.equal((await f.updater.runNow()).result,'checked');
 f.setClock('2026-12-07T04:15:00Z');
 assert.equal((await f.updater.runNow()).result,'rolled-back');
 assertSilentRollback(f.store,'Hermes cron');
 assert.equal(f.store.get('notifications',bell.id).uid,bell.uid);
 assert.deepEqual(f.store.get('work_items',repair.id),repair);
});

test('occupied base identities do not stand in for rollback attention records',async t=>{
 for(const identity of ['exact','former','alias'])await t.test(identity,async t=>{
  const f=fixture(t,{breaks:'cron list'});
  const records=[['notifications','hermes-update-1.1.0'],['work_items','repair-hermes-update-1.1.0']];
  for(const [type,id] of records)f.store.save(type,{
   id:identity==='exact'?id:'unrelated-'+id,title:'Unrelated',...(type==='notifications'?{status:'pending',kind:'routine-setup'}:{}),
   former_ids:identity==='former'?[id]:[],aliases:identity==='alias'?[id]:[]
  });
  assert.equal((await f.updater.runNow()).result,'rolled-back');
  for(const [type,id] of records)assert.equal(f.store.get(type,id).title,'Unrelated');
  assert.equal(f.store.get('notifications','hermes-update-1.1.0-2').status,'pending');
  assert.equal(f.store.get('work_items','repair-hermes-update-1.1.0-2').kind,'repair');
  assert.deepEqual(readNotices(f.store),[]);
 });
});

test('rollback attention records replace tombstones, skip unrelated identities and preserve edits',async t=>{
 for(const identity of ['exact','former','alias'])await t.test(identity,async t=>{
  const f=fixture(t,{breaks:'cron list'});
  assert.equal((await f.updater.runNow()).result,'rolled-back');
  const records=[['notifications','hermes-update-1.1.0'],['work_items','repair-hermes-update-1.1.0']];
  for(const [type,id] of records){
   let removedId=id;
   if(identity!=='exact'){
    removedId='old-'+id;
    f.store.structural(type,id,'rename',{id:removedId});
    if(identity==='alias')f.store.save(type,{id:removedId,former_ids:[],aliases:[id]});
   }
   f.store.structural(type,removedId,'remove');
   const occupied=id+'-2';
   f.store.save(type,{id:identity==='exact'?occupied:'unrelated-'+id,title:'Unrelated',...(type==='notifications'?{status:'pending',kind:'routine-setup'}:{}),
    former_ids:identity==='former'?[occupied]:[],aliases:identity==='alias'?[occupied]:[]});
  }
  f.setClock('2026-12-07T04:15:00Z');
  assert.equal((await f.updater.runNow()).result,'rolled-back');
  const bell=f.store.get('notifications','hermes-update-1.1.0-3');
  assert.equal(bell.status,'pending');
  assert.equal(bell.kind,'hermes-update-rolled-back');
  const repairId='repair-hermes-update-1.1.0-3';
  f.store.structural('work_items',repairId,'rename',{id:'my-repair'});
  f.store.save('work_items',{id:'my-repair',title:'My replacement repair notes',error:'My diagnosis',metadata:{owner:true}});
  f.store.structural('notifications',bell.id,'rename',{id:'my-bell'});
  const query=new QueryService(f.store);
  query.execute({table:'notifications',operation:'update',filters:[['eq','id','my-bell']],values:{is_read:true,metadata:{owner:true}}});
  assert.equal(query.rows('notifications').find(row=>row.id==='my-bell').is_read,true);
  const repair=f.store.get('work_items',repairId);
  assert.equal(repair.kind,'repair');
  assert.equal((await f.updater.runNow()).result,'checked');
  f.setClock('2027-01-07T04:15:00Z');
  assert.equal((await f.updater.runNow()).result,'rolled-back');
  assert.equal(f.store.get('notifications',bell.id).uid,bell.uid);
  assert.equal(f.store.get('notifications',bell.id).status,'pending');
  assert.equal(query.rows('notifications').find(row=>row.id==='my-bell').is_read,false);
  assert.deepEqual(f.store.get('work_items',repairId),repair);
  for(const [type,id] of records){
   assert.ok(f.store.get(type,id).removed_at);
   assert.equal(f.store.get(type,id+'-2').title,'Unrelated');
   assert.equal(f.store.list(type).length,2);
  }
  assert.deepEqual(readNotices(f.store),[]);
 });
});

test('rollback reuses legacy bells by their former IDs and aliases',async t=>{
 for(const field of ['former_ids','aliases'])await t.test(field,async t=>{
  const f=fixture(t,{breaks:'cron list'});
  const bell=f.store.save('notifications',{id:'renamed-bell',kind:'hermes-update-rolled-back',status:'resolved',[field]:['hermes-update-1.1.0']});
  assert.equal((await f.updater.runNow()).result,'rolled-back');
  assert.equal(f.store.list('notifications').length,1);
  assert.equal(f.store.get('notifications',bell.id).uid,bell.uid);
 });
});

test('failed restoration never takes over unrelated bell identities',async t=>{
 for(const field of ['id','former_ids','aliases'])await t.test(field,async t=>{
  const f=fixture(t,{breaks:'cron list'}),command=f.updater.command.bind(f.updater);
  f.updater.command=async(executable,args,options)=>args.join(' ')==='gateway restart'&&f.calls.some(call=>call.join(' ')==='git reset --hard old-commit')?{code:1,stdout:'',stderr:'restart failed'}:command(executable,args,options);
  const base='hermes-update-1.1.0';
  const occupants=[base,base+'-2'].map(id=>f.store.save('notifications',{
   id:field==='id'?id:'hermes-update-unrelated-'+id,kind:'routine-setup',status:'pending',title:'Unrelated',
   ...(field==='id'?{}:{[field]:[id]})
  }));
  assert.equal((await f.updater.runNow()).result,'rollback-failed');
  for(const record of occupants)assert.equal(f.store.get('notifications',record.id).title,'Unrelated');
  assert.equal(f.store.get('notifications',base+'-3').kind,'hermes-update-reinstall');
  assert.equal((await f.updater.runNow()).result,'checked');
  assert.deepEqual(readNotices(f.store),[]);
 });
});

test('pending rollback publication survives admission and state failures',async t=>{
 for(const mode of ['opt-out','missing checkout','unreadable state','later release'])await t.test(mode,async t=>{
  const f=fixture(t,{breaks:'cron list'}),checkTargets=f.store.checkTargets.bind(f.store);
  f.store.checkTargets=items=>{
   if(items.some(item=>item.text?.includes('repair-hermes-update-1.1.0')))throw Error('refused repair write');
   return checkTargets(items);
  };
  assert.equal((await f.updater.runNow()).result,'rolled-back');
  const stateFile=path.join(f.store.state,UPDATE_FILE),saved=fs.readFileSync(stateFile,'utf8');
  f.setClock('2026-11-07T04:15:00Z');
  f.calls.length=0;
  if(mode==='opt-out')f.updater.setEnabled(false);
  if(mode==='missing checkout')fs.renameSync(f.updater.descriptor.sourceRoot,f.updater.descriptor.sourceRoot+'-moved');
  if(mode==='unreadable state'){
   for(const damaged of ['{broken','[]','{"pendingNotices":[]}']){
    fs.writeFileSync(stateFile,damaged);
    assert.match(updateStatus(f.store).reason,/could not read/i);
    assert.equal((await f.updater.tick('UTC')).result,'failed');
    assert.equal((await f.updater.runNow()).result,'failed');
    assert.throws(()=>f.updater.setEnabled(false),/could not read/i);
    assert.equal(fs.readFileSync(stateFile,'utf8'),damaged);
   }
   assert.deepEqual(f.calls,[]);
   fs.writeFileSync(stateFile,saved);
  }
  if(mode==='later release'){
   f.setOffer('1.2.0');
   f.updater.fetcher=async()=>({ok:true,json:async()=>releases(['1.2.0'])});
   f.updater.validate=async()=>({ok:true});
   assert.equal((await f.updater.tick('UTC')).result,'updated');
   assert.equal(updateStatus(f.store).last.result,'updated');
   assert.match(updateStatus(f.store).reason,/could not save/i);
   f.setClock('2026-11-08T04:15:00Z');
  }
  f.store.checkTargets=checkTargets;
  await new HermesUpdate({...f.updater}).tick('UTC');
  assertSilentRollback(f.store,'Hermes cron');
  assert.doesNotMatch(updateStatus(f.store).reason||'',/could not save/i);
  assert.deepEqual(readHermesUpdate(f.store).failed,JSON.parse(saved).failed);
  assert.ok(fs.existsSync(readHermesUpdate(f.store).backup));
  if(mode!=='later release')assert.deepEqual(f.calls,[]);
  else assert.equal(readHermesUpdate(f.store).last.result,'updated');
 });
});

test('a job due soon holds the update for seven nights, not necessarily in a row; a running job always does',async t=>{
 const f=fixture(t),home=f.updater.descriptor.home,day=24*60*60*1000;
 const night=(n,{running=false,due=true}={})=>{
  const clock=new Date(Date.parse(at)+n*day);
  f.setClock(clock.toISOString());
  writeJobs(home,due?[{id:'brief',next_run_at:new Date(clock.getTime()+30*60*1000).toISOString()}]:[]);
  writeExecutions(home,running?[['brief','running',clock.toISOString()]]:[]);
  return f.updater.runNow();
 };
 // The same night counts once, gaps between nights do not reset the count, and a running night waits without counting.
 assertDeferred(await night(0),f.calls,jobsWait);
 assertDeferred(await night(0),f.calls,jobsWait);
 assert.equal(readHermesUpdate(f.store).dueWait.nights,1,'one night counts once');
 assertDeferred(await night(1),f.calls,jobsWait);
 assertDeferred(await night(4),f.calls,jobsWait);
 assertDeferred(await night(5,{running:true}),f.calls,jobsWait);
 assert.equal(readHermesUpdate(f.store).dueWait.nights,3,'a running night does not count');
 assertDeferred(await night(9),f.calls,jobsWait);
 assertDeferred(await night(20),f.calls,jobsWait);
 // A date in the future, and a missing or broken value, are no obstacle and no shortcut.
 f.updater.commit(state=>({...state,dueWait:{nights:4,last:'2099-01-01'}}));
 assertDeferred(await night(21),f.calls,jobsWait);
 assert.equal(readHermesUpdate(f.store).dueWait.nights,5);
 for(const broken of [{since:'2026-11-06',last:'2026-11-06'},{nights:'x',last:'2026-11-06'},'seven',null]){
  f.updater.commit(state=>({...state,dueWait:broken}));
  assertDeferred(await night(22),f.calls,jobsWait);
  assert.equal(readHermesUpdate(f.store).dueWait.nights,1);
 }
 f.updater.commit(state=>({...state,dueWait:{nights:7,last:'2026-11-06'}}));
 assertDeferred(await night(30,{running:true}),f.calls,jobsWait);
 assert.equal(readHermesUpdate(f.store).dueWait.nights,7);
 assert.equal((await night(31)).result,'updated');
 assert.equal(readHermesUpdate(f.store).dueWait,undefined);
});

test('a night that goes ahead but cannot stop the gateway keeps the count, so the next night tries again',async t=>{
 const f=fixture(t),home=f.updater.descriptor.home,command=f.updater.command.bind(f.updater);
 f.updater.command=async(exe,args,options)=>args.join(' ')==='gateway stop'?{code:1,stdout:'',stderr:'no'}:command(exe,args,options);
 writeJobs(home,[{id:'brief',next_run_at:'2026-11-06T04:45:00Z'}]);writeExecutions(home,[]);
 f.updater.commit(state=>({...state,dueWait:{nights:7,last:'2026-11-05'}}));
 assert.equal((await f.updater.runNow()).result,'failed');
 assert.equal(readHermesUpdate(f.store).dueWait.nights,7);
});

test('a refused write while the count is cleared does not leave the gateway stopped',async t=>{
 const f=fixture(t),home=f.updater.descriptor.home,save=f.updater.save.bind(f.updater);let refused=0;
 writeJobs(home,[{id:'brief',next_run_at:'2026-11-06T04:45:00Z'}]);writeExecutions(home,[]);
 f.updater.commit(state=>({...state,dueWait:{nights:7,last:'2026-11-05'}}));
 f.updater.save=next=>{if(!next.dueWait&&!refused++)throw Object.assign(Error('disk error'),{code:'EIO'});return save(next);};
 assert.equal((await f.updater.runNow()).result,'updated');
 assert.equal(refused>=1,true);
 assert.ok(f.calls.some(call=>JSON.stringify(call).includes('restart')));
});

test('a refused write of the rollback record is tried once more, so the broken release stays held',async t=>{
 const f=fixture(t,{breaks:'cron list'}),save=f.updater.save.bind(f.updater);let refused=0;
 f.updater.save=next=>{if(next.pendingNotices&&!refused++)throw Object.assign(Error('disk error'),{code:'EIO'});return save(next);};
 assert.equal((await f.updater.runNow()).result,'rolled-back');
 assert.ok(refused>=1);
 assert.ok(readHermesUpdate(f.store).failed['1.1.0']);
 assertSilentRollback(f.store,'Hermes cron');
});

test('two refused rollback publications are both saved later, one bell and repair each, and the chat stays silent',async t=>{
 const f=fixture(t,{breaks:'cron list'}),checkTargets=f.store.checkTargets.bind(f.store);
 f.store.checkTargets=items=>{if(items.some(item=>item.text?.includes('repair-hermes-update')))throw Error('refused repair write');return checkTargets(items);};
 assert.equal((await f.updater.runNow()).result,'rolled-back');
 f.setClock('2026-11-07T04:15:00Z');f.setOffer('1.2.0');
 f.updater.fetcher=async()=>({ok:true,json:async()=>releases(['1.2.0'])});
 assert.equal((await f.updater.runNow()).result,'rolled-back');
 assert.deepEqual(Object.keys(readHermesUpdate(f.store).pendingNotices).sort(),['1.1.0','1.2.0']);
 f.store.checkTargets=checkTargets;f.setClock('2026-11-08T04:15:00Z');f.calls.length=0;
 await f.updater.runNow();
 assert.deepEqual(f.store.list('notifications').map(bell=>bell.id).sort(),['hermes-update-1.1.0','hermes-update-1.2.0']);
 assert.deepEqual(f.store.list('work_items').map(item=>item.id).sort(),['repair-hermes-update-1.1.0','repair-hermes-update-1.2.0']);
 assert.deepEqual(readHermesUpdate(f.store).pendingNotices,{});
 assert.deepEqual(readNotices(f.store),[]);
});

test('a refused acknowledgement for one release does not stop the next release from being saved',async t=>{
 const f=fixture(t,{breaks:'cron list'}),checkTargets=f.store.checkTargets.bind(f.store);
 f.store.checkTargets=items=>{if(items.some(item=>item.text?.includes('repair-hermes-update')))throw Error('refused repair write');return checkTargets(items);};
 await f.updater.runNow();
 f.setClock('2026-11-07T04:15:00Z');f.setOffer('1.2.0');
 f.updater.fetcher=async()=>({ok:true,json:async()=>releases(['1.2.0'])});
 await f.updater.runNow();
 f.store.checkTargets=checkTargets;f.setClock('2026-11-08T04:15:00Z');
 const save=f.updater.save.bind(f.updater);let refused=0;
 f.updater.save=next=>{if(!next.pendingNotices?.['1.1.0']&&!refused++)throw Error('disk error');return save(next);};
 await f.updater.runNow();
 assert.equal(refused,1);
 assert.deepEqual(f.store.list('notifications').map(bell=>bell.id).sort(),['hermes-update-1.1.0','hermes-update-1.2.0']);
 await f.updater.runNow();
 assert.deepEqual(readHermesUpdate(f.store).pendingNotices,{});
 assert.equal(f.store.list('notifications').length,2);
 assert.equal(f.store.list('work_items').length,2);
});

test('with updates switched off, saving a pending rollback does not hide an update that died with the gateway stopped',async t=>{
 for(const enabled of [false,true])await t.test(enabled?'enabled':'switched off',async t=>{
  const f=fixture(t,{breaks:'cron list'}),checkTargets=f.store.checkTargets.bind(f.store);
  f.store.checkTargets=items=>{if(items.some(item=>item.text?.includes('repair-hermes-update')))throw Error('refused repair write');return checkTargets(items);};
  await f.updater.runNow();
  f.store.checkTargets=checkTargets;
  if(!enabled)f.updater.setEnabled(false);
  fs.writeFileSync(path.join(f.store.state,'hermes-update.lock'),'99999999');
  f.setClock('2026-11-07T04:15:00Z');f.calls.length=0;
  const validate=f.updater.validate.bind(f.updater);let stopped=true;
  f.updater.validate=async options=>stopped?{ok:false,step:'chat gateway',output:'stopped'}:validate(options);
  const command=f.updater.command.bind(f.updater);
  f.updater.command=async(exe,args,options)=>{if(args.join(' ')==='gateway restart')stopped=false;return command(exe,args,options);};
  await f.updater.runNow();
  assert.equal(f.store.list('notifications').length,1);
  assert.equal(f.store.list('work_items').length,1);
  assert.ok(f.calls.some(call=>call.join(' ')==='hermes gateway restart'),'the stopped gateway is started again');
 });
});

test('when the restore fails and the store refuses the notice, the hold, the backup and the reinstall advice are kept',async t=>{
 const f=fixture(t,{breaks:'cron list'}),command=f.updater.command.bind(f.updater);
 f.updater.command=async(exe,args,options)=>args.join(' ')==='gateway restart'&&f.calls.some(call=>call.join(' ')==='git reset --hard old-commit')?{code:1,stdout:'',stderr:'restart failed'}:command(exe,args,options);
 f.store.transaction=()=>{throw Error('store is busy');};
 await f.updater.runNow();
 const state=readHermesUpdate(f.store);
 assert.ok(state.failed['1.1.0']);
 assert.ok(fs.existsSync(state.backup));
 assert.match(updateStatus(f.store).last.reason,/Run the Hermes installer again/);
});

test('a refused repair write leaves no partial attention records and preserves the rollback hold',async t=>{
 const f=fixture(t,{breaks:'cron list'}),checkTargets=f.store.checkTargets.bind(f.store);
 let blockedFolder;
 f.store.checkTargets=items=>{
  const repair=items.find(item=>item.text?.includes('repair-hermes-update-1.1.0'));
  if(repair){
   const folder=path.dirname(path.join(f.store.root,repair.file));
   fs.mkdirSync(path.dirname(folder),{recursive:true});
   blockedFolder=folder;
   fs.writeFileSync(folder,'occupied repair folder');
  }
  return checkTargets(items);
 };
 const result=await f.updater.runNow(),state=readHermesUpdate(f.store);
 assert.equal(result.result,'rolled-back');
 assert.equal(result.version,'1.0.0');
 assert.match(result.reason,/Hermes cron.*could not save/i);
 assert.deepEqual(state.last,result);
 assert.match(result.output,/Invalid transaction target/);
 assert.equal(state.failed['1.1.0'],new Date(at).toISOString());
 assert.ok(fs.existsSync(state.backup));
 assert.deepEqual(f.store.list('notifications'),[]);
 assert.deepEqual(f.store.list('work_items'),[]);
 assert.deepEqual(readNotices(f.store),[]);
 f.setClock('2026-11-07T04:15:00Z');
 f.calls.length=0;
 assert.match((await f.updater.tick('UTC')).reason,/1.1.0 did not work here/);
 assert.match(updateStatus(f.store).reason,/could not save/);
 assert.equal(readHermesUpdate(f.store).last.day,'2026-11-07');
 assert.deepEqual(f.store.list('notifications'),[]);
 assert.deepEqual(f.store.list('work_items'),[]);
 assert.equal(applied(f.calls),false);
 assert.ok(!f.calls.some(call=>call.join(' ')==='hermes gateway stop'));
 f.calls.length=0;
 fs.unlinkSync(blockedFolder);
 f.store.checkTargets=checkTargets;
 const reopened=new HermesUpdate({...f.updater});
 f.setClock('2026-11-08T04:15:00Z');
 assert.equal((await reopened.tick('UTC')).result,'skipped');
 assertSilentRollback(f.store,'Hermes cron');
 assert.match(readHermesUpdate(f.store).last.reason,/1.1.0 did not work here/);
 assert.doesNotMatch(updateStatus(f.store).reason,/could not save/);
 assert.deepEqual(readHermesUpdate(f.store).failed,state.failed);
 assert.deepEqual(f.calls,[]);
 assert.equal((await reopened.runNow()).result,'checked');
});

test('a plugin the installer keeps disabled is not required after an update',async t=>{
 const f=fixture(t),command=f.updater.command.bind(f.updater);let checked=false;fs.writeFileSync(path.join(f.updater.descriptor.home,'config.yaml'),'plugins:\n  disabled: ["godspeed-coach"]\n');f.updater.command=async(executable,args,options)=>args[0]==='plugins'&&args[2].endsWith('godspeed-coach')?(checked=true,{code:1,stdout:'',stderr:'disabled plugin'}):command(executable,args,options);assert.equal((await f.updater.runNow()).result,'updated');assert.equal(checked,false);
});

test('a plugin switched off in any valid YAML form is not checked after an update',t=>{
 const f=fixture(t),file=path.join(f.updater.descriptor.home,'config.yaml');
 const without=text=>{fs.writeFileSync(file,text);return f.updater.plugins();};
 const others=GODSPEED_PLUGINS.filter(name=>name!=='godspeed-coach');
 for(const text of [
  'plugins:\n  disabled:\n    - godspeed-coach # off\n',
  '"plugins":\n  "disabled": ["godspeed-coach"]\n',
  'plugins:\n  disabled: [\n    "godspeed-coach",\n    other\n  ]\n',
  "plugins:\n  disabled:\n  - 'godspeed-coach'\n",
  'plugins:\n  disabled: \'["godspeed-coach"]\'\n',
 ])assert.deepEqual(without(text),others,text);
 // A file nobody can read as YAML says nothing about what is switched off: every plugin is checked.
 assert.deepEqual(without('plugins: [\n  disabled: {\n'),GODSPEED_PLUGINS);
});

test('a newer major release and a mismatched Hermes preview never mutate the checkout',async t=>{
 const major=fixture(t);major.updater.fetcher=async()=>({ok:true,json:async()=>releases(['1.1.0','2.0.0'])});const skipped=await major.updater.runNow();assert.equal(skipped.result,'skipped');assert.equal(skipped.reason,'Hermes 2.0 waits until Godspeed has been tested with it.');assert.equal(major.calls.some(call=>call[1]==='update'),false);
 const preview=fixture(t),command=preview.updater.command.bind(preview.updater);preview.updater.command=async(executable,args,options)=>args.join(' ')==='update --check'?{code:0,stdout:'v2.0.0 is ready\n',stderr:''}:command(executable,args,options);const result=await preview.updater.runNow();assert.equal(result.reason,'Hermes did not offer the eligible stable release.');assert.equal(preview.calls.some(call=>call.join(' ')==='hermes gateway stop'),false);assert.equal(applied(preview.calls),false);
});

test('a later Hermes offer is rolled back instead of replacing the selected release',async t=>{
 const f=fixture(t),command=f.updater.command.bind(f.updater);f.updater.command=async(executable,args,options)=>{const result=await command(executable,args,options);if(args.join(' ')==='update --check')f.setOffer('2.0.0');return result;};const result=await f.updater.runNow();assert.equal(result.result,'rolled-back');assert.equal(result.version,'1.0.0');assert.ok(applied(f.calls));assert.ok(f.calls.some(call=>call.join(' ')==='git reset --hard old-commit'));
});

test('an unofficial or multi-origin checkout is rejected before release discovery or mutation',async t=>{
 for(const origin of ['https://github.com/example/hermes-agent.git\n','https://github.com/NousResearch/hermes-agent.git\nhttps://github.com/example/hermes-agent.git\n'])for(const invoke of [updater=>updater.runNow(),updater=>updater.tick('UTC')]){const f=fixture(t),git=f.updater.git.bind(f.updater);let releasesCalled=false;f.updater.fetcher=async()=>{releasesCalled=true;return {ok:true,json:async()=>releases(['1.1.0'])};};f.updater.git=async(args,cwd)=>args.join(' ')==='remote get-url --all origin'?{code:0,stdout:origin,stderr:''}:git(args,cwd);const result=await invoke(f.updater);assert.equal(result.result,'skipped');assert.equal(result.reason,"This Hermes checkout's origin is not the official Hermes repository.");assert.equal(releasesCalled,false);assert.equal(f.calls.some(call=>call[1]==='backup'),false);assert.equal(applied(f.calls),false);}
});

test('a pre-update backup failure resumes the paused chat gateway',async t=>{
 const f=fixture(t),command=f.updater.command.bind(f.updater);f.updater.command=async(executable,args,options)=>args[0]==='backup'?{code:1,stdout:'',stderr:'backup failed'}:command(executable,args,options);const result=await f.updater.runNow();assert.equal(result.reason,'Hermes could not make its pre-update backup.');assert.ok(f.calls.some(call=>call.join(' ')==='hermes gateway stop'));assert.ok(f.calls.some(call=>call.join(' ')==='hermes gateway restart'));assert.equal(f.calls.some(call=>call.join(' ')==='hermes update --no-backup --yes'),false);
});

test('a gateway-stop failure records the pause failure without backing up or changing Hermes',async t=>{
 for(const invoke of [updater=>updater.runNow(),updater=>updater.tick('UTC')]){const f=fixture(t),command=f.updater.command.bind(f.updater);f.updater.command=async(executable,args,options)=>args.join(' ')==='gateway stop'?{code:1,stdout:'',stderr:'stop failed'}:command(executable,args,options);const result=await invoke(f.updater);assert.equal(result.reason,'Hermes could not pause its chat gateway.');assert.equal(f.calls.some(call=>call[1]==='backup'),false);assert.equal(applied(f.calls),false);}
});

test('a tagged checkout and fake Hermes executable cover the update acceptance cases',async t=>{
 await t.test('keeps an eligible stable release after installing its dependencies',async t=>{const f=taggedFixture(t);f.setAvailable('1.1.0');f.updater.fetcher=async()=>({ok:true,json:async()=>f.rows(['1.1.0'])});assert.equal((await f.updater.runNow()).result,'updated');assert.equal(f.head(),'v1.1.0');assert.ok(fs.existsSync(path.join(f.root,'dependencies-installed')));assert.ok(fs.existsSync(readHermesUpdate(f.store).backup));assert.deepEqual(f.store.list('notifications'),[]);});
 await t.test('leaves young, prerelease, and major releases alone',async t=>{const cases=[['young',[{tag_name:'v1.1.0',published_at:recent,prerelease:false}]],['pre-release',[{tag_name:'v1.1.0-rc.1',published_at:old,prerelease:true}]],['major',[{tag_name:'v1.1.0',published_at:old,prerelease:false},{tag_name:'v2.0.0',published_at:old,prerelease:false}]]];for(const [name,releases] of cases){const f=taggedFixture(t);f.setAvailable('1.1.0');f.updater.fetcher=async()=>({ok:true,json:async()=>releases});assert.equal((await f.updater.runNow()).result,'skipped',name);assert.equal(f.head(),'v1.0.0',name);}});
 await t.test('rolls back each failed Godspeed plugin import and records a silent repair',async t=>{for(const plugin of GODSPEED_PLUGINS){const f=taggedFixture(t);f.setAvailable('1.1.0');fs.writeFileSync(path.join(f.root,'fail-plugin'),plugin);f.updater.fetcher=async()=>({ok:true,json:async()=>f.rows(['1.1.0'])});assert.equal((await f.updater.runNow()).result,'rolled-back',plugin);assert.equal(f.head(),'v1.0.0',plugin);assert.equal(fs.readFileSync(path.join(f.root,'dependencies-installed'),'utf8'),'1.0.0',plugin);assertSilentRollback(f.store,'Godspeed plugin '+plugin);}});
 await t.test('rolls back a cron failure, reports it once, and closes the bell after the next passing check',async t=>{const f=taggedFixture(t);f.setAvailable('1.1.0');fs.writeFileSync(path.join(f.root,'fail-cron'),'');f.updater.fetcher=async()=>({ok:true,json:async()=>f.rows(['1.1.0'])});assert.equal((await f.updater.runNow()).result,'rolled-back');assert.equal(f.head(),'v1.0.0');assert.equal(fs.readFileSync(path.join(f.root,'dependencies-installed'),'utf8'),'1.0.0');assertSilentRollback(f.store,'Hermes cron');assert.equal((await f.updater.runNow()).result,'checked');assert.equal(f.store.list('notifications')[0].status,'resolved');});
 await t.test('reports only the installer bell when rollback cannot restart',async t=>{const f=taggedFixture(t);f.setAvailable('1.1.0');fs.writeFileSync(path.join(f.root,'fail-plugin'),'godspeed-coach');fs.writeFileSync(path.join(f.root,'fail-restored-restart'),'');f.updater.fetcher=async()=>({ok:true,json:async()=>f.rows(['1.1.0'])});assert.equal((await f.updater.runNow()).result,'rollback-failed');assert.equal(f.head(),'v1.0.0');assert.equal(f.store.list('notifications').length,1);assert.equal(readNotices(f.store).length,0);});
 await t.test('refuses dirty, foreign, and Docker installations',async t=>{const dirty=taggedFixture(t);fs.writeFileSync(path.join(dirty.source,'local-change'),'x');dirty.updater.fetcher=async()=>({ok:true,json:async()=>dirty.rows(['1.1.0'])});assert.match((await dirty.updater.runNow()).reason,/uncommitted changes/);assert.equal(dirty.head(),'v1.0.0');const foreign=taggedFixture(t);foreign.updater.getuid=()=>-1;assert.match((await foreign.updater.runNow()).reason,/another user/);const docker=taggedFixture(t);docker.updater.isDocker=()=>true;assert.match((await docker.updater.runNow()).reason,/Docker/);});
 await t.test('retains one backup after two updates and scrubs a failed command',async t=>{const f=taggedFixture(t);f.setAvailable('1.1.0');f.updater.fetcher=async()=>({ok:true,json:async()=>f.rows(['1.1.0'])});await f.updater.runNow();const first=readHermesUpdate(f.store).backup;f.setAvailable('1.2.0');f.updater.fetcher=async()=>({ok:true,json:async()=>f.rows(['1.2.0'])});await f.updater.runNow();const second=readHermesUpdate(f.store).backup;assert.equal(f.head(),'v1.2.0');assert.notEqual(first,second);assert.equal(fs.existsSync(first),false);assert.equal(fs.existsSync(second),true);const failed=taggedFixture(t);failed.setAvailable('1.1.0');fs.writeFileSync(path.join(failed.root,'fail-update'),'');failed.updater.fetcher=async()=>({ok:true,json:async()=>failed.rows(['1.1.0'])});await failed.updater.runNow();assert.doesNotMatch(JSON.stringify(readHermesUpdate(failed.store)),/sk-secret-token/);});
});

test('a Settings opt-out during an update survives its completion',async t=>{
 const f=fixture(t);let entered,release;const started=new Promise(resolve=>{entered=resolve;}),held=new Promise(resolve=>{release=resolve;});f.updater.fetcher=async()=>{entered();await held;return {ok:true,json:async()=>releases(['1.1.0','1.2.0-rc.1','1.0.1'])};};
 const updating=f.updater.runNow();await started;f.updater.setEnabled(false);release();assert.equal((await updating).result,'updated');assert.equal(readHermesUpdate(f.store).enabled,false);assert.deepEqual(await f.updater.runNow(),{result:'skipped',reason:'Keeping the assistant up to date is switched off.'});
});

test('a Settings opt-out during the nightly update survives its day marker',async t=>{
 const f=fixture(t);let entered,release;const started=new Promise(resolve=>{entered=resolve;}),held=new Promise(resolve=>{release=resolve;});f.updater.fetcher=async()=>{entered();await held;return {ok:true,json:async()=>releases(['1.1.0','1.2.0-rc.1','1.0.1'])};};
 const ticking=f.updater.tick('UTC');await started;f.updater.setEnabled(false);release();assert.equal((await ticking).result,'updated');assert.equal(readHermesUpdate(f.store).enabled,false);assert.deepEqual(await f.updater.runNow(),{result:'skipped',reason:'Keeping the assistant up to date is switched off.'});
});

test('every validation veto rolls back, restores the backup, restarts, and never asks AI twice',async t=>{
 for(const breaks of ['--version','cron list','plugins doctor '+path.join(os.tmpdir(),'unused'),'gateway status']){
  const f=fixture(t,{breaks:breaks==='plugins doctor '+path.join(os.tmpdir(),'unused')?'plugins doctor '+path.join(fixture.name,'unused'):breaks});
  if(breaks.startsWith('plugins')){const base=f.updater.command.bind(f.updater);f.updater.command=async(executable,args,options)=>args[0]==='plugins'&&args[1]==='doctor'&&args[2].endsWith('godspeed-context')&&applied(f.calls)&&!f.calls.some(call=>call.join(' ')==='git reset --hard old-commit')?{code:1,stdout:'',stderr:'plugin import failed'}:base(executable,args,options);}
  if(breaks==='--version'){const base=f.updater.command.bind(f.updater);f.updater.command=async(executable,args,options)=>args[0]==='--version'&&applied(f.calls)&&!f.calls.some(call=>call.join(' ')==='git reset --hard old-commit')?{code:1,stdout:'',stderr:'wrong version'}:base(executable,args,options);}
  const result=await f.updater.runNow();assert.equal(result.result,'rolled-back',breaks);assert.equal(f.asked(),1,breaks);assert.ok(f.calls.some(call=>call.join(' ')==='git reset --hard old-commit'),breaks);assert.ok(f.calls.some(call=>call[1]==='import'&&call.at(-1)==='--force'),breaks);assertSilentRollback(f.store,result.reason);
 }
});

test('rollback validates the restored checkout and treats a restored-check failure as unrecovered',async t=>{
 const f=fixture(t,{breaks:'gateway status'}),base=f.updater.command.bind(f.updater);let restoredCron=false;f.updater.command=async(executable,args,options)=>args.join(' ')==='cron list'&&f.calls.some(call=>call.join(' ')==='git reset --hard old-commit')?(restoredCron=true,{code:1,stdout:'',stderr:'restored cron failed'}):base(executable,args,options);
 const result=await f.updater.runNow(),reset=f.calls.findIndex(call=>call.join(' ')==='git reset --hard old-commit'),after=f.calls.slice(reset+1).map(call=>call.join(' '));assert.equal(result.result,'rollback-failed');assert.ok(after.some(call=>call==='hermes --version'));assert.equal(restoredCron,true);assert.equal(readNotices(f.store).length,0);assert.match(f.store.get('notifications','hermes-update-1.1.0').body,/Run the Hermes installer again/);
});

test('a restored checkout repeats every local check before recovery is reported',async t=>{
 const f=fixture(t,{breaks:'gateway status'});assert.equal((await f.updater.runNow()).result,'rolled-back');const reset=f.calls.findIndex(call=>call.join(' ')==='git reset --hard old-commit'),after=f.calls.slice(reset+1).map(call=>call.join(' '));assert.ok(after.includes('hermes --version'));assert.ok(after.includes('hermes cron list'));for(const plugin of GODSPEED_PLUGINS)assert.ok(after.some(call=>call.includes('plugins doctor')&&call.includes(plugin)));assert.ok(after.includes('hermes gateway status'));
});

test('a failed rollback dependency sync is not reported as recovered',async t=>{
 const f=fixture(t,{breaks:'gateway status'}),command=f.updater.command.bind(f.updater);f.updater.command=async(executable,args,options)=>args.join(' ')==='pm install'?{code:1,stdout:'',stderr:'dependency sync failed'}:command(executable,args,options);assert.equal((await f.updater.runNow()).result,'rollback-failed');assert.equal(readNotices(f.store).length,0);assert.match(f.store.get('notifications','hermes-update-1.1.0').body,/Run the Hermes installer again/);
});

test('rollback pauses the gateway again before importing the earlier Hermes home',async t=>{
 const f=fixture(t,{breaks:'cron list'});assert.equal((await f.updater.runNow()).result,'rolled-back');const imported=f.calls.findIndex(call=>call[1]==='import'),stops=f.calls.map((call,index)=>call.join(' ')==='hermes gateway stop'?index:-1).filter(index=>index>=0);assert.ok(stops.length>=2);assert.ok(stops.at(-1)<imported);
});

test('a held updater lock defers another process without an update command',async t=>{
 const f=fixture(t),lock=path.join(f.store.state,'hermes-update.lock');fs.writeFileSync(lock,'other process');assert.deepEqual(await f.updater.runNow(),{result:'skipped',reason:'A Hermes update is already running.'});assert.equal(f.calls.some(call=>call[1]==='update'),false);
});

test('an updater lock of a process that is gone is taken over and the update goes on',async t=>{
 for(const invoke of [updater=>updater.runNow(),updater=>updater.tick('UTC')]){const f=fixture(t),lock=path.join(f.store.state,'hermes-update.lock');fs.writeFileSync(lock,'2147483646');const result=await invoke(f.updater);assert.equal(result.result,'updated');assert.equal(applied(f.calls),true);assert.ok(f.calls.some(call=>call.join(' ')==='hermes gateway status'));assert.equal(fs.existsSync(lock),false);}
});

test('an interrupted update with no process number is taken over only once it is older than an update can be',async t=>{
 const f=fixture(t),lock=path.join(f.store.state,'hermes-update.lock');fs.writeFileSync(lock,'');
 assert.equal((await f.updater.runNow()).result,'skipped');assert.equal(applied(f.calls),false);
 const old=new Date(Date.parse(at)-24*60*60*1000);fs.utimesSync(lock,old,old);
 assert.equal((await f.updater.runNow()).result,'updated');assert.equal(fs.existsSync(lock),false);
});

// After a reboot the process number in a lock left behind can belong to another process: a lock
// older than an update can take is stale whatever number it holds (9 December 2026).
test('an updater lock older than an update can take is taken over even when its number is alive',async t=>{
 const f=fixture(t),lock=path.join(f.store.state,'hermes-update.lock'),stale=new Date(Date.parse(at)-24*60*60*1000);fs.writeFileSync(lock,String(process.pid));fs.utimesSync(lock,stale,stale);
 assert.equal((await f.updater.runNow()).result,'updated');assert.equal(fs.existsSync(lock),false);
});

test('an updater lock held by a live process still defers the update',async t=>{
 const f=fixture(t),lock=path.join(f.store.state,'hermes-update.lock'),fresh=new Date(Date.parse(at)-60*1000);fs.writeFileSync(lock,String(process.pid));fs.utimesSync(lock,fresh,fresh);
 const result=await f.updater.runNow();assert.equal(result.result,'skipped');assert.equal(result.reason,'A Hermes update is already running.');assert.equal(applied(f.calls),false);assert.equal(fs.existsSync(lock),true);
});

test('a failed Hermes update restores the earlier checkout and scrubs its failure output',async t=>{
 const f=fixture(t,{rejects:'update'}),result=await f.updater.runNow();assert.equal(result.result,'rolled-back');assert.equal(result.reason,'Hermes update');assert.ok(f.calls.some(call=>call.join(' ')==='git reset --hard old-commit'));assertSilentRollback(f.store,result.reason);assert.doesNotMatch(JSON.stringify(readHermesUpdate(f.store)),/sk-secret-token/);
});

test('a non-sign-in AI failure rolls back and does not ask a second question',async t=>{
 const f=fixture(t,{aiFails:true}),result=await f.updater.runNow();assert.equal(result.result,'rolled-back');assert.equal(result.reason,'AI probe');assert.equal(f.asked(),1);assertSilentRollback(f.store,result.reason);
});

test('a rollback failure leaves only the installer bell',async t=>{
 const f=fixture(t,{breaks:'cron list'}),base=f.updater.command.bind(f.updater);f.updater.command=async(executable,args,options)=>args.join(' ')==='gateway restart'&&f.calls.some(call=>call.join(' ')==='git reset --hard old-commit')?{code:1,stdout:'',stderr:'restart failed'}:base(executable,args,options);const result=await f.updater.runNow();assert.equal(result.result,'rollback-failed');assert.equal(f.store.get('notifications','hermes-update-1.1.0').status,'pending');assert.equal(readNotices(f.store).length,0);assert.match(f.store.get('notifications','hermes-update-1.1.0').body,/Run the Hermes installer again/);
});

test('the newest Godspeed backup replaces its recorded predecessor',async t=>{
 const f=fixture(t);await f.updater.runNow();const first=readHermesUpdate(f.store).backup;f.setOffer('1.2.0');f.updater.fetcher=async()=>({ok:true,json:async()=>releases(['1.2.0'])});
 await f.updater.runNow();const second=readHermesUpdate(f.store).backup;assert.notEqual(second,first);assert.equal(fs.existsSync(first),false);assert.equal(fs.existsSync(second),true);
});

test('an unrecovered later update still replaces its recorded predecessor backup',async t=>{
 const f=fixture(t);await f.updater.runNow();const first=readHermesUpdate(f.store).backup;f.setOffer('1.2.0');f.updater.fetcher=async()=>({ok:true,json:async()=>releases(['1.2.0'])});
 const original=f.updater.command.bind(f.updater);f.updater.command=async(executable,args,options)=>args.join(' ')==='gateway restart'&&f.calls.filter(isUpdate).length>=2?{code:1,stdout:'',stderr:'restart failed'}:original(executable,args,options);
 const result=await f.updater.runNow(),second=readHermesUpdate(f.store).backup;assert.equal(result.result,'rollback-failed');assert.notEqual(second,first);assert.equal(fs.existsSync(first),false);assert.equal(fs.existsSync(second),true);
});

test('a later nightly pass closes a restored rollback notice and a reinstall notice, and release lookup failures say so',async t=>{
 const f=fixture(t,{breaks:'cron list'});await f.updater.runNow();const result=await f.updater.runNow();assert.equal(result.result,'checked');assert.equal(f.store.get('notifications','hermes-update-1.1.0').status,'resolved');assert.equal(f.asked(),2);assert.equal((await f.updater.runNow()).result,'skipped');assert.equal(f.calls.filter(isUpdate).length,1,'a failed release waits thirty days');
 const unrecovered=fixture(t,{breaks:'cron list'}),command=unrecovered.updater.command.bind(unrecovered.updater);unrecovered.updater.command=async(executable,args,options)=>args.join(' ')==='gateway restart'&&unrecovered.calls.some(call=>call.join(' ')==='git reset --hard old-commit')?{code:1,stdout:'',stderr:'restart failed'}:command(executable,args,options);assert.equal((await unrecovered.updater.runNow()).result,'rollback-failed');assert.equal((await unrecovered.updater.runNow()).result,'checked');assert.equal(unrecovered.store.get('notifications','hermes-update-1.1.0').status,'resolved','a healthy check after a failed restore closes the reinstall bell too (#1661)');assert.equal(unrecovered.store.get('notifications','hermes-update-1.1.0').kind,'hermes-update-reinstall');
 const failed=fixture(t);failed.updater.fetcher=async()=>{throw Object.assign(Error('token=sk-secret-token-value-123456789'),{stderr:'token=sk-secret-token-value-123456789'});};const discovery=await failed.updater.runNow();assert.equal(discovery.result,'failed');assert.equal(discovery.reason,'Hermes release discovery failed.');assert.doesNotMatch(JSON.stringify(readHermesUpdate(failed.store)),/sk-secret-token/);
});

test('the Settings status and control persist the assistant update choice',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-update-settings-')),home=path.join(root,'.hermes'),state=path.join(root,'.godspeed'),previous={runtime:process.env.GODSPEED_ORIGINAL_RUNTIME,config:process.env.GODSPEED_ASSISTANT_CONFIG,legacyReleaseUrl:process.env.GODSPEED_SCENARIO_HERMES_RELEASES_URL,scenarioReleaseUrl:process.env.GODSPEED_SCENARIO_HERMES_UPDATE_RELEASES_URL};fs.mkdirSync(home,{recursive:true});fs.mkdirSync(state,{recursive:true});fs.writeFileSync(path.join(state,'assistant.json'),JSON.stringify({verified:true,executable:path.join(root,'bin','hermes'),home,sourceRoot:path.join(root,'source')}));process.env.GODSPEED_ORIGINAL_RUNTIME='on';delete process.env.GODSPEED_ASSISTANT_CONFIG;process.env.GODSPEED_SCENARIO_HERMES_RELEASES_URL='http://127.0.0.1:48123/releases';process.env.GODSPEED_SCENARIO_HERMES_UPDATE_RELEASES_URL='https://example.invalid/releases';t.after(async()=>{if(previous.runtime===undefined)delete process.env.GODSPEED_ORIGINAL_RUNTIME;else process.env.GODSPEED_ORIGINAL_RUNTIME=previous.runtime;if(previous.config===undefined)delete process.env.GODSPEED_ASSISTANT_CONFIG;else process.env.GODSPEED_ASSISTANT_CONFIG=previous.config;if(previous.legacyReleaseUrl===undefined)delete process.env.GODSPEED_SCENARIO_HERMES_RELEASES_URL;else process.env.GODSPEED_SCENARIO_HERMES_RELEASES_URL=previous.legacyReleaseUrl;if(previous.scenarioReleaseUrl===undefined)delete process.env.GODSPEED_SCENARIO_HERMES_UPDATE_RELEASES_URL;else process.env.GODSPEED_SCENARIO_HERMES_UPDATE_RELEASES_URL=previous.scenarioReleaseUrl;fs.rmSync(root,{recursive:true,force:true});});
 const service=await createService({root,port:0}),base='http://127.0.0.1:'+service.address.port;t.after(()=>service.close());
 assert.equal(service.domains.hermesUpdate.releaseUrl,HERMES_RELEASES_URL);
 const status=async()=>await (await fetch(base+'/api/status')).json(),initial=await status();assert.equal(initial.assistantUpdate.enabled,true);const changed=await fetch(base+'/api/hermes-update',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:false})});assert.equal(changed.status,200);assert.equal((await changed.json()).enabled,false);assert.equal((await status()).assistantUpdate.enabled,false);
});

test('the native service accepts its loopback scenario release fixture',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-update-scenario-')),home=path.join(root,'.hermes'),state=path.join(root,'.godspeed'),releaseUrl=scenarioHermesReleaseUrl(48123),previous={runtime:process.env.GODSPEED_ORIGINAL_RUNTIME,config:process.env.GODSPEED_ASSISTANT_CONFIG,scenarioReleaseUrl:process.env.GODSPEED_SCENARIO_HERMES_UPDATE_RELEASES_URL};fs.mkdirSync(home,{recursive:true});fs.mkdirSync(state,{recursive:true});fs.writeFileSync(path.join(state,'assistant.json'),JSON.stringify({verified:true,executable:path.join(root,'bin','hermes'),home,sourceRoot:path.join(root,'source')}));process.env.GODSPEED_ORIGINAL_RUNTIME='on';delete process.env.GODSPEED_ASSISTANT_CONFIG;process.env.GODSPEED_SCENARIO_HERMES_UPDATE_RELEASES_URL=releaseUrl;t.after(async()=>{if(previous.runtime===undefined)delete process.env.GODSPEED_ORIGINAL_RUNTIME;else process.env.GODSPEED_ORIGINAL_RUNTIME=previous.runtime;if(previous.config===undefined)delete process.env.GODSPEED_ASSISTANT_CONFIG;else process.env.GODSPEED_ASSISTANT_CONFIG=previous.config;if(previous.scenarioReleaseUrl===undefined)delete process.env.GODSPEED_SCENARIO_HERMES_UPDATE_RELEASES_URL;else process.env.GODSPEED_SCENARIO_HERMES_UPDATE_RELEASES_URL=previous.scenarioReleaseUrl;fs.rmSync(root,{recursive:true,force:true});});
 const service=await createService({root,port:0});t.after(()=>service.close());
 assert.equal(service.domains.hermesUpdate.releaseUrl,releaseUrl);
});

// Its three scheduler ticks take about 1 s alone and 1.5 s or more on a loaded machine, so 2 s timed out under load (#775); a lookup that never ends still fails here.
// 19 December 2026: every fresh install updated Hermes from the tested 1.0.0 to 1.0.7 on its first tick,
// so the owner's first goal waited over five minutes and the first brief and chat were refused.
test('a Hermes installed or changed today keeps its version until the next 04:15',async t=>{
 const f=fixture(t,{moved:'2026-11-06T03:00:00Z'}),result=await f.updater.tick('UTC');
 assert.equal(result.result,'skipped');assert.match(result.reason,/installed or changed today/);
 assert.equal(applied(f.calls),false);assert.deepEqual(f.releaseUrls,[]);assert.equal(readHermesUpdate(f.store).last.day,'2026-11-06');
 assert.equal(await f.updater.tick('UTC'),null);
 f.setClock('2026-11-07T04:16:00Z');assert.equal((await f.updater.tick('UTC')).result,'updated');assert.equal(applied(f.calls),true);
});
test("the day Hermes was installed is the person's own day",async t=>{
 const berlin=fixture(t,{moved:'2026-11-05T23:30:00Z'});berlin.setClock('2026-11-06T04:16:00Z');
 assert.equal((await berlin.updater.tick('Europe/Berlin')).result,'skipped');assert.equal(applied(berlin.calls),false);
 const utc=fixture(t,{moved:'2026-11-05T23:30:00Z'});utc.setClock('2026-11-06T04:16:00Z');
 assert.equal((await utc.updater.tick('UTC')).result,'updated');
});
test("the owner's first goal never waits for a Hermes update; the notebook's own tick makes it",async t=>{
 const f=fixture(t);let clock=Date.parse(at),asked=0;
 const scheduler=new NativeScheduler(f.store,{home:f.updater.descriptor.home,executable:f.updater.descriptor.executable,updater:{tick:async()=>{asked++;return null;}},now:()=>clock,run:async()=>({stdout:''})});
 await scheduler.tick({raise:true}).catch(()=>null);assert.equal(asked,0);
 clock+=61000;await scheduler.tick();assert.equal(asked,1);
});
test('a timed-out release lookup records failure and lets routines continue',{timeout:10_000},async t=>{
 for(const [name,fetcher] of [
  ['request',async()=>await new Promise(()=>{})],
  ['successful response body',async()=>({ok:true,json:async()=>await new Promise(()=>{})})],
  ['failed response body',async()=>({ok:false,status:503,text:async()=>await new Promise(()=>{})})]
 ]){const f=fixture(t,{releaseLimit:10});let signal;f.updater.fetcher=async(url,options)=>{signal=options.signal;return fetcher(url,options);};const routineCalls=[],scheduler=new NativeScheduler(f.store,{home:f.updater.descriptor.home,executable:f.updater.descriptor.executable,updater:f.updater,updateLimit:1000,run:async(_executable,args)=>{routineCalls.push(args.join(' '));return {stdout:''};}});await scheduler.tick();assert.equal(readHermesUpdate(f.store).last.result,'failed',name);assert.equal(readHermesUpdate(f.store).last.reason,'Hermes release discovery failed.',name);assert.equal(signal.aborted,true,name);assert.ok(routineCalls.includes('cron tick'),name);}
});

test('dirty, foreign, Docker, and Windows installations do not mutate',async t=>{
 const cases=[['dirty',f=>{const git=f.updater.git.bind(f.updater);f.updater.git=async(args,cwd)=>args[0]==='status'?{code:0,stdout:' M local.py\n',stderr:''}:git(args,cwd);},'The Hermes checkout has uncommitted changes.'],['foreign',f=>{f.updater.getuid=()=>-1;},'This Hermes checkout belongs to another user.'],['Docker',()=>{},'This Hermes installation is managed by Docker.',true],['Windows',f=>{f.updater.platform='win32';},'Windows updates are managed by its installer.']];
 for(const [name,change,reason,docker] of cases){const f=fixture(t,{isDocker:docker});change(f);const result=await f.updater.runNow();assert.equal(result.reason,reason,name);assert.equal(f.calls.some(call=>call[1]==='update'),false,name);}
});

test('the first scheduler pass at or after 04:15 runs once in the installation timezone',async t=>{
 const f=fixture(t);f.setClock('2026-11-06T03:14:00Z');assert.equal(await f.updater.tick('Europe/Berlin'),null);f.setClock('2026-11-06T04:16:01Z');assert.equal((await f.updater.tick('UTC')).result,'updated');assert.equal(await f.updater.tick('UTC'),null);
});

test('the default update clock honors the service rehearsal clock',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-hermes-update-clock-')),previous=process.env.GODSPEED_NOW;process.env.GODSPEED_NOW='2026-11-06T04:15:30Z';t.after(()=>{if(previous===undefined)delete process.env.GODSPEED_NOW;else process.env.GODSPEED_NOW=previous;fs.rmSync(root,{recursive:true,force:true});});
 const store=new Store(root),updater=new HermesUpdate({store,descriptor:{verified:false},ask:async()=>{}});assert.equal((await updater.tick('UTC')).result,'skipped');assert.equal(readHermesUpdate(store).last.day,'2026-11-06');
});

test('active chats, scheduler ticks, and manual routines defer updates for their whole lifetime',async t=>{
 const busy='Godspeed is still handling a chat or routine.';
 const cases=[
  ['chat reply',async(f,lifecycle)=>{let child;const agent=nativeAgent({executable:f.updater.descriptor.executable,home:f.updater.descriptor.home,cwd:f.store.root,lifecycle,spawnProcess:()=>{child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();return child;}}),pending=agent({message:'hold'});await new Promise(resolve=>setImmediate(resolve));return async()=>{child.emit('close',1);await assert.rejects(pending);};}],
  ['routine tick',async(f,lifecycle)=>{let entered,finish;const started=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{finish=resolve;}),scheduler=new NativeScheduler(f.store,{home:f.updater.descriptor.home,executable:f.updater.descriptor.executable,lifecycle,run:async()=>{entered();await gate;return {stdout:''};}}),pending=scheduler.tick();await started;return async()=>{finish();await pending;};}],
  ['manual routine',async(f,lifecycle)=>{const jobs=path.join(f.updater.descriptor.home,'cron');fs.mkdirSync(jobs,{recursive:true});fs.writeFileSync(path.join(jobs,'jobs.json'),JSON.stringify({jobs:[{id:'brief',name:'Brief'}]}));let entered,finish;const started=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{finish=resolve;}),scheduler=new NativeScheduler(f.store,{home:f.updater.descriptor.home,executable:f.updater.descriptor.executable,lifecycle,run:async()=>{entered();await gate;return {stdout:''};}});scheduler.startRun('brief');await started;return async()=>{finish();await scheduler.running;};}]
 ];
 for(const [name,enter] of cases){const f=fixture(t),lifecycle=new HermesLifecycle();f.updater.lifecycle=lifecycle;const leave=await enter(f,lifecycle);assert.equal(lifecycle.busy,true,name);assert.deepEqual(await f.updater.runNow(),{result:'skipped',reason:busy},name);assert.equal(applied(f.calls),false,name);await leave();assert.equal(lifecycle.busy,false,name);}
});

function answeringAgent(f,lifecycle){
 const spawns=[];
 const agent=nativeAgent({executable:f.updater.descriptor.executable,home:f.updater.descriptor.home,cwd:f.store.root,lifecycle,spawnProcess:()=>{const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin.on('data',()=>queueMicrotask(()=>{child.stdout.write('the answer');child.emit('close',0);}));spawns.push(child);return child;}});
 return {agent,spawns};
}

test('a chat during a routine tick is answered, and the update still waits for both',async t=>{
 const f=fixture(t),lifecycle=new HermesLifecycle();f.updater.lifecycle=lifecycle;
 let entered,finish;const started=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{finish=resolve;});
 const scheduler=new NativeScheduler(f.store,{home:f.updater.descriptor.home,executable:f.updater.descriptor.executable,lifecycle,run:async()=>{entered();await gate;return {stdout:''};}}),ticking=scheduler.tick();
 await started;assert.equal(lifecycle.reason,'routine tick');
 const {agent,spawns}=answeringAgent(f,lifecycle);
 assert.deepEqual(await agent({message:'hello'}),{reply:'the answer'});assert.equal(spawns.length,1);
 assert.deepEqual(await f.updater.runNow(),{result:'skipped',reason:'Godspeed is still handling a chat or routine.'});assert.equal(applied(f.calls),false);
 finish();await ticking;assert.equal(lifecycle.busy,false);
});

test('only an assistant or Godspeed update refuses a chat, and the refusal names which',async t=>{
 const f=fixture(t),lifecycle=new HermesLifecycle(),{agent,spawns}=answeringAgent(f,lifecycle);
 const update=lifecycle.acquire('assistant update');
 await assert.rejects(agent({message:'hi'}),{message:'The assistant is updating; try the chat again in a moment.'});assert.equal(spawns.length,0);
 update();
 // A Godspeed update refuses it too, and says it is Godspeed that is updating (#483).
 const godspeed=lifecycle.acquire('godspeed update');
 await assert.rejects(agent({message:'hi'}),{message:'Godspeed is updating; try the chat again in a moment.'});assert.equal(spawns.length,0);
 godspeed();
 const run=lifecycle.acquire('routine run'),otherChat=lifecycle.acquire('chat reply');
 assert.deepEqual(await agent({message:'hi'}),{reply:'the answer'});assert.equal(spawns.length,1);
 run();otherChat();assert.equal(lifecycle.busy,false);
});

test('a busy scheduled update records its visible deferral reason before marking the day',async t=>{
 const f=fixture(t),lifecycle=new HermesLifecycle(),release=lifecycle.acquire('routine tick');f.updater.lifecycle=lifecycle;const result=await f.updater.tick('UTC'),last=readHermesUpdate(f.store).last;assert.equal(result.result,'skipped');assert.equal(last.result,'skipped');assert.equal(last.reason,'Godspeed is still handling a chat or routine.');assert.equal(last.day,'2026-11-06');release();
});

test('the scheduler heartbeats while a bounded Hermes update is running',async t=>{
 const f=fixture(t);let entered,release,beats=0;const started=new Promise(resolve=>{entered=resolve;}),held=new Promise(resolve=>{release=resolve;});const updater={tick:async()=>{entered();await held;}};const scheduler=new NativeScheduler(f.store,{home:f.updater.descriptor.home,executable:f.updater.descriptor.executable,updater,beatEvery:10,updateLimit:1000,run:async()=>({stdout:''})});scheduler.onProgress=()=>beats++;const ticking=scheduler.tick();await started;await new Promise(resolve=>setTimeout(resolve,35));assert.ok(beats>=2);release();await ticking;
});

// #1661: a failed update must not leave updates off for good or the assistant stopped.
test('after a failed restore, a healthy check closes the reinstall bell and the next night tries an update again (#1661)',async t=>{
 const f=fixture(t,{breaks:'cron list'}),command=f.updater.command.bind(f.updater);
 f.updater.command=async(executable,args,options)=>args.join(' ')==='gateway restart'&&f.calls.some(call=>call.join(' ')==='git reset --hard old-commit')?{code:1,stdout:'',stderr:'restart failed'}:command(executable,args,options);
 assert.equal((await f.updater.runNow()).result,'rollback-failed');
 assert.equal(f.store.get('notifications','hermes-update-1.1.0').kind,'hermes-update-reinstall');
 assert.equal(f.store.get('notifications','hermes-update-1.1.0').status,'pending');
 // The person runs the installer again: the assistant is healthy.
 f.updater.command=command;
 assert.equal((await f.updater.runNow()).result,'checked');
 assert.equal(f.store.get('notifications','hermes-update-1.1.0').status,'resolved');
 // The next night a newer release is taken: the update is tried, not "checked" again.
 f.setOffer('1.2.0');f.updater.fetcher=async()=>({ok:true,json:async()=>[ago(8,'1.2.0')]});f.calls.length=0;
 const night=await f.updater.runNow();
 assert.notEqual(night.result,'checked');
 assert.equal(applied(f.calls),true,'the update is tried again');
});

test('a dead update lock starts a stopped gateway again also when updates are switched off (#1661)',async t=>{
 const f=fixture(t);f.updater.setEnabled(false);
 fs.writeFileSync(path.join(f.store.state,'hermes-update.lock'),'99999999');
 const validate=f.updater.validate.bind(f.updater),command=f.updater.command.bind(f.updater);let stopped=true;
 f.updater.validate=async options=>stopped?{ok:false,step:'chat gateway',output:'stopped'}:validate(options);
 f.updater.command=async(exe,args,options)=>{if(args.join(' ')==='gateway restart')stopped=false;return command(exe,args,options);};
 const result=await f.updater.runNow();
 assert.ok(f.calls.some(call=>call.join(' ')==='hermes gateway restart'),'the stopped gateway is started again');
 assert.equal(result.result,'skipped');assert.equal(result.reason,'Keeping the assistant up to date is switched off.');
 assert.equal(applied(f.calls),false);
 assert.equal(fs.existsSync(path.join(f.store.state,'hermes-update.lock')),false);
});

test('a dead update lock starts a stopped gateway again when the checkout has changed files, and no update is tried (#1661)',async t=>{
 const f=fixture(t),git=f.updater.git.bind(f.updater);
 f.updater.git=async(args,cwd)=>args[0]==='status'?{code:0,stdout:' M local.py\n',stderr:''}:git(args,cwd);
 fs.writeFileSync(path.join(f.store.state,'hermes-update.lock'),'99999999');
 const validate=f.updater.validate.bind(f.updater),command=f.updater.command.bind(f.updater);let stopped=true;
 f.updater.validate=async options=>stopped?{ok:false,step:'chat gateway',output:'stopped'}:validate(options);
 f.updater.command=async(exe,args,options)=>{if(args.join(' ')==='gateway restart')stopped=false;return command(exe,args,options);};
 const result=await f.updater.runNow();
 assert.ok(f.calls.some(call=>call.join(' ')==='hermes gateway restart'),'the stopped gateway is started again');
 assert.equal(result.result,'skipped');assert.equal(result.reason,'The Hermes checkout has uncommitted changes.');
 assert.equal(applied(f.calls),false);assert.equal(f.calls.some(call=>call.join(' ')==='hermes gateway stop'||call[1]==='backup'),false);
 assert.equal(fs.existsSync(path.join(f.store.state,'hermes-update.lock')),false);
});
