import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {isolatedEnv} from './isolated-env.mjs';
import {fileURLToPath} from 'node:url';import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {Store} from '../core/records/store.mjs';import {checkConnections,CONNECTIONS} from '../core/connection-check.mjs';import {NativeScheduler,routinesOnId} from '../core/native-scheduler.mjs';import {installStarter} from '../core/starter-workspace.mjs';
import {finalReply,stripFallbackLine,saveRoutineResults,RESULTS_FOLDER,STARTING_ROUTINES,routineFiles,prepareCheckIn,coachRoutineTimes} from '../core/starting-routines.mjs';import {QueryService} from '../core/query.mjs';
import {withTimezone} from '../core/hermes-config.mjs';
import {routineRow,scheduleWords} from '../ui/src/local/routine-row.mjs';
import {scrubCredentials} from '../core/runtime.mjs';import {checkRoutines} from '../core/routine-check.mjs';import {runConnectionCheck} from '../scripts/connection-check.mjs';import {readNotices} from '../core/notices.mjs';

const temporary=(t,name)=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-'+name+'-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
const python=process.env.GODSPEED_TEST_PYTHON||(process.platform==='win32'?'python':'python3');
const havePython=spawnSync(python,['--version']).status===0;
const tools=fileURLToPath(new URL('../../tools/',import.meta.url));

// Hermes keeps a run's document in cron/output/<job>/<time>.md and, with "local" delivery, sends it
// nowhere. These are its two shapes (cron/scheduler.py: an agent run, and a script run).
const agentRun=reply=>'# Cron Job: X\n\n**Job ID:** j\n**Run Time:** 2026-10-09 05:31:00\n**Schedule:** 30 5 * * *\n\n## Prompt\n\nFollow the recipe.\n\n## Response\n\n'+reply+'\n';
const scriptRun=out=>'# Cron Job: X\n\n**Job ID:** j\n**Run Time:** 2026-10-09 08:00:00\n**Mode:** no_agent (script)\n\n---\n\n'+out+'\n';
const silentScript='# Cron Job: X\n\n**Job ID:** j\n**Run Time:** 2026-10-09 08:00:00\n**Mode:** no_agent (script)\n**Status:** silent (empty output)\n';
function output(home,job,name,text){const folder=path.join(home,'cron','output',job);fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,name),text);}
function jobsFile(home,jobs){fs.mkdirSync(path.join(home,'cron'),{recursive:true});fs.writeFileSync(path.join(home,'cron','jobs.json'),JSON.stringify({jobs}));}

test('the reply of a routine run is read from Hermes\' own record, and a silent run has none',()=>{
 assert.equal(finalReply(agentRun('Your 10k plan needs one answer: any old injuries?')),'Your 10k plan needs one answer: any old injuries?');
 assert.equal(finalReply(scriptRun('From your deadline reminders:\nSoon. Tax: 9 days left.')),'From your deadline reminders:\nSoon. Tax: 9 days left.');
 for(const quiet of [agentRun('[SILENT]'),agentRun('(No response generated)'),silentScript,agentRun('Nothing new.\n[SILENT]'),'# Cron Job: X (FAILED)\n\nError: no model\n'])assert.equal(finalReply(quiet),null);
});

// On a computer a routine's reply went to Hermes' own folder and reached nobody (report of
// 8 October 2026). Now each run of a routine whose replies reach nobody becomes one note, whoever
// made the routine: the starting routines, one asked for in the chat, or one from Settings.
test('on a computer, every run of a routine that reaches nobody becomes one note in "From your routines"',t=>{
 const root=temporary(t,'results'),home=path.join(root,'.hermes');installStarter(root);
 const store=new Store(root,{device:'pc'});
 jobsFile(home,[{id:'daily',name:'Daily round: choose today\'s work',deliver:'local'},{id:'chat1',name:'Plan my day',deliver:'origin'},{id:'tg',name:'Morning brief',deliver:'telegram'},{id:'tg2',name:'From Telegram',deliver:'origin',origin:{platform:'telegram',chat_id:'1'}}]);
 const jobs=JSON.parse(fs.readFileSync(path.join(home,'cron','jobs.json'),'utf8')).jobs;
 assert.equal(saveRoutineResults(store,{home,jobs}).length,0,'the first look only starts the record');
 output(home,'daily','2026-10-09_05-31-00.md',agentRun('Three changes are ready for your yes.'));
 output(home,'daily','2026-10-10_05-31-00.md',agentRun('[SILENT]'));
 output(home,'chat1','2026-10-09_07-00-00.md',agentRun('Your plan for today: write, then call Anna.'));
 output(home,'tg','2026-10-09_06-00-00.md',agentRun('Went to Telegram.'));
 output(home,'tg2','2026-10-09_06-00-00.md',agentRun('Went to Telegram too.'));
 const saved=saveRoutineResults(store,{home,jobs});
 assert.deepEqual(saved.map(n=>n.title).sort(),['Daily round: choose today\'s work, 9 October 2026, 05:31','Plan my day, 9 October 2026, 07:00']);
 assert.ok(saved.every(n=>n.folder_path===RESULTS_FOLDER&&n.source_app==='routine'));
 assert.equal(saved.find(n=>n.routine_id==='daily').content,'Three changes are ready for your yes.');
 // Ticking again, or a restart that lost this machine's reading record, never saves a run twice.
 assert.equal(saveRoutineResults(store,{home,jobs}).length,0);
 fs.rmSync(path.join(store.state,'routine-results.json'));
 assert.equal(saveRoutineResults(store,{home,jobs}).length,0);
 assert.equal(store.list('notes').filter(n=>n.folder_path===RESULTS_FOLDER).length,2);
 // With a messenger, a routine from the chat goes to the chat it came from, not to a note.
 const other=temporary(t,'results-tg'),otherHome=path.join(other,'.hermes');installStarter(other);const otherStore=new Store(other,{device:'vps'});
 jobsFile(otherHome,[{id:'chat1',name:'Plan my day',deliver:'origin'}]);saveRoutineResults(otherStore,{home:otherHome,jobs:[{id:'chat1',deliver:'origin'}],messenger:true});
 output(otherHome,'chat1','2026-10-09_07-00-00.md',agentRun('Sent by Telegram.'));
 assert.equal(saveRoutineResults(otherStore,{home:otherHome,jobs:[{id:'chat1',deliver:'origin'}],messenger:true}).length,0);
});

test('the Morning brief run is no second note: the notebook keeps it as Your morning briefing (#160)',t=>{
 const root=temporary(t,'results-brief'),home=path.join(root,'.hermes');installStarter(root);
 const store=new Store(root,{device:'pc'});
 jobsFile(home,[{id:'brief',name:'Morning brief',deliver:'local',script:'godspeed-morning-brief.py',no_agent:true}]);
 const jobs=JSON.parse(fs.readFileSync(path.join(home,'cron','jobs.json'),'utf8')).jobs;
 saveRoutineResults(store,{home,jobs});
 output(home,'brief','2026-10-09_07-00-00.md',agentRun('Your morning briefing, made up.'));
 assert.equal(saveRoutineResults(store,{home,jobs}).length,0);
});

test('an adopted mission control gets no notes from its routines',async t=>{
 const root=temporary(t,'adopted-results'),home=path.join(root,'.hermes');fs.mkdirSync(path.join(root,'rules'),{recursive:true});fs.writeFileSync(path.join(root,'AGENTS.md'),'# Mine\n');fs.writeFileSync(path.join(root,'rules','mine.md'),'Mine.\n');installStarter(root);
 const store=new Store(root,{device:'pc'});store.save('settings',{id:'installation',owner:'pc',timezone:'Europe/Berlin',delivery:'notebook'});
 jobsFile(home,[{id:'brief',name:'My brief',deliver:'local'}]);
 const scheduler=new NativeScheduler(store,{home,executable:'hermes',device:'pc',run:async()=>({stdout:''})});
 await scheduler.tick();output(home,'brief','2099-01-01_06-00-00.md',agentRun('My own brief.'));scheduler.lastTick=0;await scheduler.tick();
 assert.equal(store.list('notes').length,0);assert.equal(fs.existsSync(path.join(store.state,'routine-results.json')),false);
});

test('Hermes\' clock is set to the reader\'s zone where none was chosen, by setup and by every wiring',t=>{
 assert.equal(withTimezone('memory:\n  memory_enabled: false\n','Asia/Tokyo'),'memory:\n  memory_enabled: false\ntimezone: "Asia/Tokyo"\n');
 assert.equal(withTimezone('timezone: ""\nx: 1\n','Asia/Tokyo'),'timezone: "Asia/Tokyo"\nx: 1\n');
 assert.equal(withTimezone('timezone: Europe/London\n','Asia/Tokyo'),'timezone: Europe/London\n','a zone already chosen stays');
 assert.equal(withTimezone('  timezone: nested\n','Asia/Tokyo'),'  timezone: nested\ntimezone: "Asia/Tokyo"\n','only the top-level key counts');
 const script=fileURLToPath(new URL('../scripts/wire-assistant.mjs',import.meta.url)),wire=(root,home)=>execFileSync(process.execPath,[script,home],{env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_PORT:'41990',GODSPEED_DEVICE:'local',GODSPEED_ORIGINAL_RUNTIME:'on'},windowsHide:true});
 // A Linux server made from the starter: the installer wires before the first goal, then again on
 // every upgrade or start, by when the reader's zone is known.
 const base=temporary(t,'wire-zone'),root=path.join(base,'workspace'),home=path.join(base,'assistant');installStarter(root);
 wire(root,home);assert.doesNotMatch(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),/^timezone:/m,'no zone known yet');
 new Store(root).save('settings',{id:'installation',owner:'local',timezone:'America/Chicago',delivery:'notebook'});
 wire(root,home);assert.match(fs.readFileSync(path.join(home,'config.yaml'),'utf8'),/^timezone: "America\/Chicago"$/m);
 // The assistant's terminal is a shell: it can type godspeed-coach on every system.
 assert.match(fs.readFileSync(path.join(home,'bin','godspeed-coach'),'utf8'),/^#!\/bin\/sh\nexec .+godspeed-coach\.mjs' "\$@" --godspeed /);
 // An adopted mission control is the owner's: its assistant's clock is left alone.
 const adoptedBase=temporary(t,'wire-adopted'),adopted=path.join(adoptedBase,'workspace'),adoptedHome=path.join(adoptedBase,'assistant');
 fs.mkdirSync(path.join(adopted,'rules'),{recursive:true});fs.writeFileSync(path.join(adopted,'AGENTS.md'),'# Mine\n');fs.writeFileSync(path.join(adopted,'rules','mine.md'),'Mine.\n');installStarter(adopted);
 new Store(adopted).save('settings',{id:'installation',owner:'local',timezone:'America/Chicago',delivery:'notebook'});
 wire(adopted,adoptedHome);assert.doesNotMatch(fs.readFileSync(path.join(adoptedHome,'config.yaml'),'utf8'),/^timezone:/m);
});

test('Settings > Routines says in plain words when a routine runs, when it last ran and whether that worked',()=>{
 const now=Date.parse('2026-10-09T12:00:00Z'),options={now,timeZone:'Europe/Berlin'};
 assert.equal(scheduleWords('30 5 * * *'),'every day at 05:30');
 assert.equal(scheduleWords('0 10,16 * * *'),'every day at 10:00 and 16:00');
 assert.equal(scheduleWords('*/15 * * * *'),'every 15 minutes');
 assert.equal(scheduleWords('0 7 * * 1,2,3,4,5'),'every weekday at 07:00');
 assert.equal(scheduleWords('0 18 * * 0'),'every Sunday at 18:00');
 assert.equal(scheduleWords('every 30m'),'every 30 minutes');
 const base={id:'j',title:'Deadline reminders',what:'Every morning at 08:00 it tells you about your dates.',native:true,schedule:'0 8 * * *',next_run:'2026-10-10T08:00:00+02:00',paused:false};
 const worked=routineRow({...base,last_run_at:'2026-10-09T08:00:03+02:00',last_status:'ok'},options);
 assert.deepEqual(worked,{name:'Deadline reminders',what:'Every morning at 08:00 it tells you about your dates.',when:'Runs every day at 08:00.',next:'Next run tomorrow at 08:00.',last:'Last ran today at 08:00, and it worked.',paused:false});
 assert.equal(routineRow({...base,last_run_at:'2026-10-08T08:00:03+02:00',last_status:'error',last_error:'RuntimeError: The deadline reminders could not read your dates.\nTraceback'},options).last,'Last ran yesterday at 08:00, and it failed: RuntimeError: The deadline reminders could not read your dates.');
 assert.equal(routineRow({...base,last_run_at:'2026-10-08T08:00:03+02:00',last_status:'error',last_error:'Script exited with code 1\nstderr:\nThe deadline reminders could not read your dates.\nNode.js v22.23.3'},options).last,'Last ran yesterday at 08:00, and it failed: The deadline reminders could not read your dates.','a failed script says what it said');
 assert.equal(routineRow({...base,last_run_at:'2026-10-09T08:00:03+02:00',last_status:'delivery_failed'},options).last,'Last ran today at 08:00. It worked, but its message could not be sent.');
 assert.equal(routineRow(base,options).last,'It has not run yet.');
 assert.equal(routineRow({...base,paused:true},options).next,'Paused. Nothing runs until you resume it.');
 assert.equal(routineRow({id:'watch-sweeper',kind:'watch',interval_ms:60000,next_run:'2026-10-09T12:01:00Z',last_outcome:'verified'},options).last,'Last run: verified');
});

// The routines' own scripts, as Hermes runs them: its Python, the original programs.
function scriptFixture(t,{brief}={}){
 const root=temporary(t,'routine-scripts'),home=path.join(root,'.hermes'),state=path.join(root,'.godspeed');installStarter(root);
 const files=routineFiles({root,home,state,timezone:'Europe/Berlin'});files['godspeed-routines.json']=JSON.stringify({...JSON.parse(files['godspeed-routines.json']),bin:tools});
 fs.mkdirSync(path.join(home,'scripts'),{recursive:true});for(const [name,text] of Object.entries(files))fs.writeFileSync(path.join(home,'scripts',name),text);
 jobsFile(home,brief?[brief]:[]);
 return {root,home};
}
const runScript=(home,name,env={})=>spawnSync(python,[path.join(home,'scripts',name)],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home,env),timeout:120000});
const berlinDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin'}).format(new Date());
const plus=days=>new Date(Date.parse(berlinDay+'T12:00:00Z')+days*86400000).toISOString().slice(0,10);
// A Berlin wall-clock time with the offset Berlin has on that day: +02:00 in summer, +01:00 in winter.
// Until 26 October 2026 these fixtures wrote +02:00, which put "00:01 today" on yesterday once the clocks went back.
const berlinAt=(day,time)=>day+'T'+time+(new Date(day+'T'+time+'Z').toLocaleString('en-US',{timeZone:'Europe/Berlin',timeZoneName:'longOffset'}).split('GMT')[1]||'+00:00');
function addDue(root){execFileSync(process.execPath,[path.join(tools,'due.js'),'add','tax','--title','Tax return','--from',plus(-30),'--to',plus(2),'--done-when','it is filed','--cost','a late fee','--godspeed',root],{cwd:root,env:{...process.env,GODSPEED_ROOT:root,GODSPEED_DIR:root,GODSPEED_TODAY:berlinDay},windowsHide:true});}

test('deadline reminders: the dates that need a mention today, without a morning brief',{skip:!havePython&&'no Python here'},t=>{
 const {root,home}=scriptFixture(t);addDue(root);
 const run=runScript(home,'godspeed-deadline-reminders.py');
 assert.equal(run.status,0,run.stderr);
 assert.match(run.stdout,/^From your deadline reminders:\r?\nRunning out\. Tax return: \d+ days left, and the last one is /);
 // Nothing to say: nothing printed, which is Hermes' silence.
 const empty=scriptFixture(t),quiet=runScript(empty.home,'godspeed-deadline-reminders.py');
 assert.equal(quiet.status,0,quiet.stderr);assert.equal(quiet.stdout,'');
});

test('beside the notebook\'s own morning briefing the deadline reminders speak for themselves (#160)',{skip:!havePython&&'no Python here'},t=>{
 const brief={id:'brief',name:'Morning brief',script:'godspeed-morning-brief.py',no_agent:true,enabled:true,state:'scheduled',next_run_at:berlinAt(berlinDay,'23:59:00'),last_run_at:null};
 const {root,home}=scriptFixture(t,{brief});addDue(root);
 const run=runScript(home,'godspeed-deadline-reminders.py');
 assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/^From your deadline reminders:/,'the notebook\'s briefing does not carry the reminders\' lines');
 for(const key of ['decide','due'])assert.match(STARTING_ROUTINES.find(routine=>routine.key===key).what,/own message even when the notebook morning brief is switched on/);
 const procedures=fs.readFileSync(new URL('../../starter-godspeed/procedures.md',import.meta.url),'utf8'),daily=procedures.match(/### Daily round[\s\S]*?(?=\n### )/)?.[0]||'',deadline=procedures.match(/### Deadline reminders[\s\S]*?(?=\n### )/)?.[0]||'';
 assert.match(daily,/own message even when the notebook morning brief is switched on/);assert.doesNotMatch(daily,/brief opens with that line instead/);
 assert.match(deadline,/own message even when the notebook morning brief is switched on/);assert.doesNotMatch(deadline,/reminders say nothing|brief carries the dates/);
});

test('deadline reminders say nothing on a day a morning brief carries the dates, and speak when it is paused',{skip:!havePython&&'no Python here'},t=>{
 const brief={id:'brief',name:'Morning brief',skill:'morning-brief',enabled:true,state:'scheduled',next_run_at:berlinAt(berlinDay,'23:59:00'),last_run_at:null};
 const later=scriptFixture(t,{brief});addDue(later.root);
 const quiet=runScript(later.home,'godspeed-deadline-reminders.py');assert.equal(quiet.status,0,quiet.stderr);assert.equal(quiet.stdout,'','the brief will carry them');
 const ran=scriptFixture(t,{brief:{...brief,last_run_at:berlinAt(berlinDay,'00:01:00'),next_run_at:berlinAt(plus(1),'06:00:00')}});addDue(ran.root);
 assert.equal(runScript(ran.home,'godspeed-deadline-reminders.py').stdout,'','the brief carried them this morning');
 const paused=scriptFixture(t,{brief:{...brief,enabled:false,state:'paused'}});addDue(paused.root);
 assert.match(runScript(paused.home,'godspeed-deadline-reminders.py').stdout,/Tax return/);
});

// THE BACKSTOP WHERE ANOTHER MACHINE RUNS THE ROUTINES (9 December 2026, #1435): a routine left on in
// this machine's Hermes, before its notebook paused it or with no notebook running here, stays quiet
// when the machine that runs the routines says it runs that one too (native-scheduler.mjs, routinesOnId).
test('a routine on a machine that does not run the routines exits quietly when the one that does runs it, and as before otherwise',{skip:!havePython&&'no Python here'},t=>{
 const {root,home}=scriptFixture(t);addDue(root);
 const file=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file,'utf8')),device:'laptop-1'}));
 const store=new Store(root,{device:'laptop-1'});store.save('settings',{id:'installation',owner:'vps',timezone:'Europe/Berlin'});
 // Until the server says what it runs, everything here runs as before: it may not have made this one.
 assert.match(runScript(home,'godspeed-deadline-reminders.py').stdout,/Tax return/,'no record of the server\'s yet');
 store.save('settings',{id:routinesOnId('vps'),machine:'vps',keys:['due','coach-gate']});
 const quiet=runScript(home,'godspeed-deadline-reminders.py');
 assert.equal(quiet.status,0,quiet.stderr);assert.equal(quiet.stdout,'');
 const gate=runScript(home,'godspeed-coach-talks.py');
 assert.equal(gate.status,0,gate.stderr);assert.equal(gate.stdout.trim(),'{"wakeAgent": false}','an empty gate would wake the talk\'s agent');
 store.save('settings',{id:routinesOnId('vps'),machine:'vps',keys:['coach-gate']});
 assert.match(runScript(home,'godspeed-deadline-reminders.py').stdout,/Tax return/,'a routine the server does not run runs here');
 store.save('settings',{id:routinesOnId('vps'),machine:'vps',keys:['due','coach-gate']});store.save('settings',{id:'installation',owner:'laptop-1'});
 assert.match(runScript(home,'godspeed-deadline-reminders.py').stdout,/Tax return/,'this machine runs the routines');
 // Who decides: no owner, a removed installation record, the old shared name, no name for this
 // machine, no record of the owner's or one naming another machine all run as before, and so do the
 // routines that look after this machine alone. The brief's script runs "brief", recorded as "morning-brief".
 const code=`import sys,os,json;sys.path.insert(0,${JSON.stringify(path.join(home,'scripts'))})
import godspeed_routines as g
root=sys.argv[1];os.environ.pop("GODSPEED_DEVICE",None)
folder=os.path.join(root,"notebook","_system","settings")
def write(name,record):
    with open(os.path.join(folder,name+".json"),"w",encoding="utf-8") as f: json.dump({"id":name,**record},f)
def owner(name,**more): write("installation",{"owner":name,**more})
def runs(machine,keys,named=None): write("routines-on-"+machine,{"machine":named or machine,"keys":keys})
c={"root":root,"device":"laptop-1"}
out=[]
owner("vps");runs("vps",["due","morning-brief","cleanup"])
out+=[g.elsewhere(c,"due"),g.elsewhere(c,"brief"),g.elsewhere(c,"decide"),g.elsewhere(c,"cleanup"),g.elsewhere(c,"chat-tidy")]
owner("vps",removed_at="2026-12-09T10:00:00Z");out.append(g.elsewhere(c,"due"))
owner("vps");runs("vps",["due"],named="desk-9");out.append(g.elsewhere(c,"due"))
os.remove(os.path.join(folder,"routines-on-vps.json"));out.append(g.elsewhere(c,"due"))
runs("vps",["due"])
owner("local");out.append(g.elsewhere(c,"due"))
owner("laptop-1");out.append(g.elsewhere(c,"due"))
os.remove(os.path.join(folder,"installation.json"));out.append(g.elsewhere(c,"due"))
named=os.path.join(root,".godspeed","device.json")
if os.path.exists(named): os.remove(named)
owner("vps");out.append(g.elsewhere({"root":root},"due"))
os.makedirs(os.path.join(root,".godspeed"),exist_ok=True)
with open(named,"w",encoding="utf-8") as f: json.dump({"id":"desk-1"},f)
out+=[g.elsewhere({"root":root},"due"),g.this_device({"root":root})]
os.environ["GODSPEED_DEVICE"]="vps";out.append(g.elsewhere({"root":root},"due"))
print(json.dumps(out))`;
 const run=spawnSync(python,['-c',code,root],{encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 assert.equal(run.status,0,run.stderr);
 assert.deepEqual(JSON.parse(run.stdout),[true,true,false,false,false,false,false,false,false,false,false,false,true,'desk-1',false]);
});

// The whole morning choice as Hermes runs it: the routine's script runs the original mc-decide,
// which runs the next-action recipe through mc-run and "hermes" (here a stand-in that writes the
// day's record the way the recipe does), and the person gets the record's line.
const bash=process.platform==='win32'?['C:\\Program Files\\Git\\bin\\bash.exe','C:\\Program Files (x86)\\Git\\bin\\bash.exe'].find(f=>fs.existsSync(f)):spawnSync('bash',['--version']).status===0;
test('the daily round\'s morning choice runs mc-decide and tells the person its one line',{skip:(!havePython||!bash)&&'no Python or bash here'},t=>{
 const {root,home}=scriptFixture(t),fake=path.join(root,'.fake-assistant');fs.mkdirSync(fake,{recursive:true});
 fs.writeFileSync(path.join(fake,'hermes'),'#!/usr/bin/env bash\n# A stand-in for the assistant: writes the record the next-action recipe writes.\n# The recipe comes on standard input (mc-run, 9 October 2026: on Windows it is longer than a command line).\ncase " $* " in *" --query-file - "*) ;; *) echo "the prompt did not come on standard input: $*" >&2; exit 9 ;; esac\nprompt="$(cat)"\ndir="$(printf \'%s\\n\' "$prompt" | sed -n \'s/^.*The run folder is \\([^ ]*\\) and it.*$/\\1/p\' | head -1)"\n[ -n "$dir" ] || dir="$(printf \'%s\\n\' "$prompt" | sed -n \'s/^.*Today.s decision in \\([^ ]*\\) is written.*$/\\1/p\' | head -1)"\nprintf \'# Decision\\n\\n## For you today\\nOne question: is the race still on 19 April?\\n\' > "$dir/decision.md"\nprintf \'Is your race still on 19 April? nothing\\n\'\n',{mode:0o755});
 const settings=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(settings,JSON.stringify({...JSON.parse(fs.readFileSync(settings,'utf8')),hermes:path.join(fake,'hermes')}));
 const run=runScript(home,'godspeed-daily-round-choose.py');
 assert.equal(run.status,0,run.stderr);
 assert.equal(run.stdout.trim(),'Is your race still on 19 April?');
 assert.ok(fs.existsSync(path.join(root,'routines','next-action',berlinDay,'decision.md')),'the day\'s record is in the mission control');
 // Run again the same day (a catch-up after the computer slept): decided once, said once.
 const again=runScript(home,'godspeed-daily-round-choose.py');assert.equal(again.status,0,again.stderr);assert.equal(again.stdout,'');
});

// 18 October 2026: a step of a kind the person allowed once goes out at its time only after a morning
// message showed it, and until then only the optional morning brief showed one, so without a brief
// it never went out. The daily round's morning message shows them now, when no brief runs today.
// The next 18:00 UTC, the time steps go out by default: the list of steps going out shows those of
// the next 18:00 UTC slot (work.js comingList). The fixture used "in three hours", which from 18:00 to
// midnight UTC is today, before the next slot, so the test failed every evening (18 October 2026).
const nextSlot=()=>{const now=new Date(),slot=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate(),18));if(slot<=now)slot.setUTCDate(slot.getUTCDate()+1);return slot.toISOString().slice(0,16);};
function standingStep(root,{goesOut=nextSlot()}={}){
 const env={...process.env,GODSPEED_ROOT:root,GODSPEED_TODAY:berlinDay};
 const node=(file,...args)=>execFileSync(process.execPath,[path.join(tools,file),...args,'--godspeed',root],{cwd:root,env,encoding:'utf8',windowsHide:true});
 node('goals.js','file','--kind','outcome','--status','adopted','--id','novel','--title','Finish my fictional novel','--source','test','--date',berlinDay);
 node('goals.js','allow','novel','--kind','site-chapter','--what','put a finished chapter on my own website','--per-week','3','--words','yes, put chapters up without asking','--date',berlinDay);
 const id=node('work.js','file','--what','Put chapter one on the website','--done-when','chapter one is on the site','--goal','novel','--outward','yes','--may','site-chapter','--check','test -f site/chapter-1.html','--goes-out',goesOut,'--source','test','--date',berlinDay).split(':')[0];
 return {id,card:()=>fs.readFileSync(path.join(root,'work',id+'.md'),'utf8')};
}
function decidingAssistant(root,home){
 const fake=path.join(root,'.fake-assistant');fs.mkdirSync(fake,{recursive:true});
 fs.writeFileSync(path.join(fake,'hermes'),'#!/usr/bin/env bash\nprompt="$(cat)"\ndir="$(printf \'%s\\n\' "$prompt" | sed -n \'s/^.*The run folder is \\([^ ]*\\) and it.*$/\\1/p\' | head -1)"\n[ -n "$dir" ] || dir="$(printf \'%s\\n\' "$prompt" | sed -n \'s/^.*Today.s decision in \\([^ ]*\\) is written.*$/\\1/p\' | head -1)"\nprintf \'# Decision\\n\\n## For you today\\nOne question: is the race still on 19 April?\\n\' > "$dir/decision.md"\nprintf \'Is your race still on 19 April? nothing\\n\'\n',{mode:0o755});
 const settings=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(settings,JSON.stringify({...JSON.parse(fs.readFileSync(settings,'utf8')),hermes:path.join(fake,'hermes')}));
}
test('without a morning brief, the daily round shows the steps going out tonight and marks them shown',{skip:(!havePython||!bash)&&'no Python or bash here'},t=>{
 const {root,home}=scriptFixture(t);decidingAssistant(root,home);
 const step=standingStep(root);
 const run=runScript(home,'godspeed-daily-round-choose.py');
 assert.equal(run.status,0,run.stderr);
 const [line,going]=run.stdout.trim().split(/\r?\n\r?\n/);
 assert.equal(line,'Is your race still on 19 April?');
 assert.match(going,/^Going out unless you say stop:\r?\n1\. Put chapter one on the website \(Finish my fictional novel, (?:today|tomorrow) at \d\d:\d\d\)\r?\nReply "stop" to keep all of them back, or "stop" and a number for one\.$/);
 assert.match(step.card(),/^ANNOUNCED: \d{4}-\d{2}-\d{2}$/m,'shown, so it may go out at its time');
 // A second run the same day shows nothing again.
 const again=runScript(home,'godspeed-daily-round-choose.py');assert.equal(again.status,0,again.stderr);assert.equal(again.stdout,'');
});
test('with a morning brief still to come today, the daily round leaves the steps to the brief',{skip:(!havePython||!bash)&&'no Python or bash here'},t=>{
 const brief={id:'brief',name:'Morning brief',skill:'morning-brief',enabled:true,state:'scheduled',next_run_at:berlinAt(berlinDay,'23:59:00'),last_run_at:null};
 const {root,home}=scriptFixture(t,{brief});decidingAssistant(root,home);
 const step=standingStep(root);
 const run=runScript(home,'godspeed-daily-round-choose.py');
 assert.equal(run.status,0,run.stderr);assert.doesNotMatch(run.stdout,/Going out/);
 assert.doesNotMatch(step.card(),/^ANNOUNCED:/m,'the brief marks what it shows');
});
// WHAT A BRIEF CARRIES IS DECLARED (20 December 2026). A person's own brief job named "morning brief"
// silenced the deadline reminders and the daily round's line for a week on a real server, though it
// carried neither. Only a recipe whose SKILL.md says `brief-carries: dates, next, going-out` counts,
// wherever Hermes keeps it (its skills folder, a category in it, or skills.external_dirs).
test('a brief job of the person\'s own counts only when its recipe declares what it carries, whatever its name',{skip:(!havePython||!bash)&&'no Python or bash here'},t=>{
 const brief={id:'mine',name:'Morning brief (my recipe)',skill:'morning-brief-mine',enabled:true,state:'scheduled',next_run_at:berlinAt(berlinDay,'23:59:00'),last_run_at:null};
 const recipe=(folder,front)=>{fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'SKILL.md'),'---\nname: morning-brief-mine\ndescription: My own morning brief.\n'+front+'---\n\n# My morning brief\n\nWrite my brief.\n');};
 const fixture=()=>{const f=scriptFixture(t,{brief});addDue(f.root);decidingAssistant(f.root,f.home);standingStep(f.root);return f;};
 // No declaration: the reminders and the daily round's line and steps are printed beside it.
 const plain=fixture();recipe(path.join(plain.home,'skills','morning-brief-mine'),'');
 const due=runScript(plain.home,'godspeed-deadline-reminders.py');
 assert.equal(due.status,0,due.stderr);assert.match(due.stdout,/^From your deadline reminders:\r?\nRunning out\. Tax return/,'the reminders speak');
 const round=runScript(plain.home,'godspeed-daily-round-choose.py');
 assert.equal(round.status,0,round.stderr);
 assert.match(round.stdout,/^Is your race still on 19 April\?/,'the daily round\'s line is printed');
 assert.match(round.stdout,/Going out unless you say stop:/,'and the steps going out');
 // Only part of it declared is no declaration either.
 const part=fixture();recipe(path.join(part.home,'skills','writing','morning-brief-mine'),'brief-carries: dates, next\n');
 assert.match(runScript(part.home,'godspeed-deadline-reminders.py').stdout,/Tax return/,'all three are needed');
 // Declared, in a category folder of Hermes' skills: the brief carries them, so the routines leave them to it.
 const declared=fixture();recipe(path.join(declared.home,'skills','writing','morning-brief-mine'),'brief-carries: dates, next, going-out\n');
 const quiet=runScript(declared.home,'godspeed-deadline-reminders.py');
 assert.equal(quiet.status,0,quiet.stderr);assert.equal(quiet.stdout,'','the brief will carry the dates');
 const left=runScript(declared.home,'godspeed-daily-round-choose.py');
 assert.equal(left.status,0,left.stderr);assert.equal(left.stdout,'','the brief opens with the line and shows the steps');
 // Declared in a folder of skills.external_dirs (where a mission control keeps its own recipes).
 const outside=fixture(),own=path.join(outside.root,'my-recipes');recipe(path.join(own,'morning-brief-mine'),'brief-carries: "dates, next, going-out"\n');
 fs.writeFileSync(path.join(outside.home,'config.yaml'),'skills:\n  external_dirs: ['+JSON.stringify(own)+']\n');
 assert.equal(runScript(outside.home,'godspeed-deadline-reminders.py').stdout,'','found through external_dirs');
 // The starter recipe declares it.
 assert.match(fs.readFileSync(new URL('../../starter-godspeed/skills/morning-brief/SKILL.md',import.meta.url),'utf8'),/^---\n(?:.*\n)*?brief-carries: dates, next, going-out\n(?:.*\n)*?---\n/);
});
test('a step that went out on a standing permission is always said after the work, with its words',{skip:!havePython&&'no Python here'},t=>{
 const {home}=scriptFixture(t);
 const log=['10:00:01Z W-5 taken (do): Put chapter one on the website','10:03:00Z W-5 verified','10:03:01Z W-6 taken (do): Tidy the notes','10:04:00Z W-6 verified','10:04:01Z run end: 2 taken, 2 attempted, 2 verified'].join('\n');
 const code=`import sys,json,types;sys.path.insert(0,${JSON.stringify(path.join(home,'scripts'))})
import godspeed_routines as g
log=sys.stdin.read()
cards={"W-5":"ID: W-5\\nSTATUS: verified\\nWHAT: Put chapter one on the website\\nOUTWARD: yes\\nMAY: site-chapter\\n\\n## Log\\n","W-6":"ID: W-6\\nSTATUS: verified\\nWHAT: Tidy the notes\\nOUTWARD: no\\n\\n## Log\\n"}
g.bash=lambda:"bash"
g.run=lambda args,c,env,timeout=None:types.SimpleNamespace(returncode=0,stdout=cards.get(args[3],"") if "show" in args else log,stderr="")
print(json.dumps(g.work(g.config())))`;
 const run=spawnSync(python,['-c',code],{cwd:path.join(home,'scripts'),input:log,encoding:'utf8',env:isolatedEnv(home)});
 assert.equal(run.status,0,run.stderr);
 assert.equal(JSON.parse(run.stdout),'Done, as you allowed: Put chapter one on the website','a step that stayed inside, with no sentence, is housekeeping');
});

test('the daily round\'s line for the person comes from the decision\'s "For you today"',{skip:!havePython&&'no Python here'},()=>{
 const code=`import sys;sys.path.insert(0,${JSON.stringify(fileURLToPath(new URL('../core/routine-scripts/',import.meta.url)))});from godspeed_routines import for_you
cases=[
 ("Three changes are ready for your yes: reply ship all or the numbers. ship-list-2026-10-09","# Decision\\n## For you today\\nship-list-2026-10-09: 1. bio 2. price\\n","Three changes are ready for your yes: reply ship all or the numbers."),
 ("Nothing today, because the playbook research runs first. nothing","# Decision\\n## For you today\\nnothing today, because the playbook research runs first\\n",""),
 ("Is your race still on 19 April? nothing","# Decision\\n## For you today\\nOne question: is the race still on 19 April?\\n","Is your race still on 19 April?"),
 ("[SILENT]","",""),
 ("Card: ship-list-2026-12-21 One reply can cover both questions, and nothing is applied before you answer.","# Decision\\n## For you today\\nCard: ship-list-2026-12-21\\n\\nOne reply can cover both questions, and nothing is applied before you answer.\\n","One reply can cover both questions, and nothing is applied before you answer."),
 ("I wrote it down.","# Decision\\n## For you today\\nship-list-2026-10-09: 1. bio 2. price\\n","1. bio 2. price"),
 ("I wrote it down.","# Decision\\n## For you today\\nCard: ship-list-2026-12-21\\n",""),
 ("I wrote it down.","# Decision\\n## For you today\\nCard: buy the fictional birthday card.\\n","Card: buy the fictional birthday card."),
]
for answer,decision,want in cases:
  got=for_you(answer,decision)
  assert got==want,(answer,got)
print("ok")`;
 const run=spawnSync(python,['-c',code],{encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'ok');
});

// 9 October 2026, a live run on Windows: the reader's whole message from the daily round was Hermes'
// "File-mutation verifier" block, which Hermes appends after the model's real line; the other answer
// of that day ended with the model's own "Verified: ..." note and began with a line Hermes printed.
// These are those two answers, word for word.
const LIVE_MOVES='For you today: ship list `ship-list-2026-10-09` (refreshed, same card, no second card) — 3 moves ready: (1) file 50-name pitch list; (2) portfolio audit file; (3) cold-email draft approval only (send blocked). Plus the weekly LEAD question (confirm this week\'s pitch count; recorded 0 on your word). Nothing ships until you reply.\n\n⚠️ File-mutation verifier: 1 file(s) were NOT modified this turn despite any wording above that may suggest otherwise. Run `git status` or `read_file` to confirm.\n  • `/workspace/routines/next-action/2026-10-09/moves.md` — [write_file] Failed to write file: mkdir: cannot create directory ‘/workspace’: Permission denied\n';
const LIVE_ANSWER='\u{1f527} Auto-repaired tool name: \'file_files\' -> \'write_file\'\nFor you today: ship-list card `ship-list-2026-10-09` — 3 lines to approve: (1) build 50-name pitch list file; (2) portfolio audit vs board-game checklist; (3) approve cold-email template.\n\nVerified: decision.md and moves.md written, all 3 blocks have NOW/AFTER/BET/WHO/UNDONE/APPLY; playbook current; `mc-check-moves` not installed (checked by eye).\n';
const LIVE_DECISION='# Decision 2026-10-09\n## For you today\nShip-list card `ship-list-2026-10-09` refreshed (same file). (1) build 50-name pitch list file; (2) portfolio audit; (3) approve cold-email template.\n## Not done and why\nnothing\n';
test('the daily round\'s line is never a Hermes trailer or the model\'s note after it',{skip:!havePython&&'no Python here'},()=>{
 const code=`import sys,json;sys.path.insert(0,${JSON.stringify(fileURLToPath(new URL('../core/routine-scripts/',import.meta.url)))});from godspeed_routines import for_you,strip_trailers
cases=json.loads(sys.stdin.read())
print(json.dumps([for_you(a,d) for a,d in cases]+[strip_trailers(cases[0][0])]))`;
 const verifierOnly='⚠️ File-mutation verifier: 1 file(s) were NOT modified this turn despite any wording above that may suggest otherwise.\n  • `/workspace/x.md` — [write_file] Failed';
 const cases=[
  [LIVE_MOVES,LIVE_DECISION],
  [LIVE_ANSWER,LIVE_DECISION],
  // Only the trailer, or the model's own note: the decision's own section speaks.
  [verifierOnly,LIVE_DECISION],
  ['Verified: decision.md written; the moves check printed OK.',LIVE_DECISION],
  // A reply Hermes replaced because the model looped is no line either.
  ['⚠️ **Response Stopped — Repetition Detected**\n\nThe model fell into a repetition loop while writing this response.\n\n→ Switch to a different model with `/model`',LIVE_DECISION],
  // "I changed nothing." is a sentence, not the recipe's ending: the section speaks.
  ['I changed nothing.','# Decision\n## For you today\nOne question: is the race still on 19 April?\n'],
  // A day with nothing for the person stays silent whatever the answer says.
  [LIVE_MOVES,'# Decision\n## For you today\nnothing today, because the playbook comes first\n'],
 ];
 const run=spawnSync(python,['-c',code],{input:JSON.stringify(cases),encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}});
 assert.equal(run.status,0,run.stderr);const got=JSON.parse(run.stdout);
 assert.match(got[0],/^ship list `ship-list-2026-10-09` \(refreshed, same card, no second card\) — 3 moves ready: .+ Nothing ships until you reply\.$/);
 assert.match(got[1],/^ship-list card `ship-list-2026-10-09` — 3 lines to approve: .+ approve cold-email template\.$/);
 const section='Ship-list card `ship-list-2026-10-09` refreshed (same file). (1) build 50-name pitch list file; (2) portfolio audit; (3) approve cold-email template.';
 assert.equal(got[2],section);assert.equal(got[3],section);assert.equal(got[4],section);
 assert.equal(got[5],'One question: is the race still on 19 April?');
 assert.equal(got[6],'');
 for(const line of got)assert.doesNotMatch(line,/verifier|Auto-repaired|Verified:|Repetition|\/workspace/);
 assert.doesNotMatch(got.at(-1),/File-mutation verifier/);assert.match(got.at(-1),/Nothing ships until you reply\.$/,'stripping keeps the real line');
});

test('a routine\'s note never holds a Hermes trailer, and one that is only a trailer is no note',()=>{
 assert.equal(finalReply(agentRun(LIVE_MOVES)),LIVE_MOVES.split('\n\n⚠')[0]);
 assert.equal(finalReply(scriptRun('Your brief is ready.\n\n⚠️ File-mutation verifier: 1 file(s) were NOT modified this turn.\n  • `/workspace/a.md` — [write_file] Failed')),'Your brief is ready.');
 assert.equal(finalReply(agentRun('⚠️ File-mutation verifier: 1 file(s) were NOT modified this turn.\n  • `/workspace/a.md` — [write_file] Failed')),null);
 assert.equal(finalReply(agentRun('⚠️ **Response Stopped — Repetition Detected**\n\nThe model fell into a repetition loop.\n\n→ Or resend your message')),null);
 assert.equal(finalReply(agentRun('\u{1f527} Auto-repaired tool name: \'a\' -> \'b\'\nThree findings are new.')),'Three findings are new.');
});

// A daily round that went wrong prints nothing for the chat (#1618): the Routines list says the run failed,
// and one repair item in the notebook carries its sentence and what the program said last.
test('a daily round that went wrong prints nothing, the Routines list says it failed and one repair item holds why',{skip:(!havePython||!bash)&&'no Python or bash here'},t=>{
 const {root,home}=scriptFixture(t),fake=path.join(root,'.fake-assistant');fs.mkdirSync(fake,{recursive:true});
 // An assistant that stops before writing anything, as the free model did after 25 minutes.
 fs.writeFileSync(path.join(fake,'hermes'),'#!/usr/bin/env bash\ncat >/dev/null\necho "Upstream idle timeout exceeded" >&2\nexit 1\n',{mode:0o755});
 const settings=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(settings,JSON.stringify({...JSON.parse(fs.readFileSync(settings,'utf8')),hermes:path.join(fake,'hermes')}));
 const run=runScript(home,'godspeed-daily-round-choose.py');
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout,'','nothing for the chat');
 const status=JSON.parse(fs.readFileSync(path.join(home,'godspeed-routines-status.json'),'utf8'));
 assert.equal(status.decide.failed,'This morning\'s daily round did not finish, so nothing was decided today.');
 // Hermes records the run as having worked; the row says it failed, with the same sentence.
 jobsFile(home,[{id:'choose',name:'Daily round: choose today\'s work',script:'godspeed-daily-round-choose.py',deliver:'local',last_run_at:new Date().toISOString(),last_status:'ok'}]);
 const query=new QueryService(new Store(root));query.nativeHermesHome=home;
 const row=routineRow(query.rows('jobs').find(j=>j.id==='choose'),{timeZone:'Europe/Berlin'});
 assert.match(row.last,/and it failed: This morning's daily round did not finish, so nothing was decided today\.$/);
 const items=()=>new Store(root).list('work_items').filter(w=>w.kind==='repair'),[item]=items();
 assert.equal(item.title,'The routine "Daily round: choose today\'s work" failed');assert.match(item.error,/^This morning's daily round did not finish, so nothing was decided today\. \S/,'the sentence, then the technical words');
 assert.equal(item.state,'needs_review');assert.equal(item.routine,'decide');
 // A second run that fails is the same spell, and the row still says it failed.
 const again=runScript(home,'godspeed-daily-round-choose.py');assert.equal(again.status,0,again.stderr);assert.equal(again.stdout,'');
 assert.deepEqual(items().map(w=>w.id),[item.id]);
 assert.match(routineRow(query.rows('jobs').find(j=>j.id==='choose'),{timeZone:'Europe/Berlin'}).last,/and it failed: /);
 // A row whose run is not the one that wrote the record (an old failure) is Hermes' own.
 jobsFile(home,[{id:'choose',name:'Daily round: choose today\'s work',script:'godspeed-daily-round-choose.py',last_run_at:'2026-01-01T05:30:00+01:00',last_status:'ok'}]);
 assert.match(routineRow(query.rows('jobs').find(j=>j.id==='choose'),{timeZone:'Europe/Berlin'}).last,/and it worked\.$/);
});

// The proof of a routine's promise (work/promises/, tools/promises.js): its date after every run
// that ended well, only for a routine some promise names.
const routinePromise=(root,kind)=>fs.writeFileSync(path.join(root,'work','promises','routine-'+kind+'.md'),'PROMISE: routine-'+kind+'\nROUTINE: '+kind+'\n');
test('a routine with a promise leaves its date after a run that ended well, and one without leaves nothing',{skip:!havePython&&'no Python here'},t=>{
 const {root,home}=scriptFixture(t);routinePromise(root,'due');
 const run=runScript(home,'godspeed-deadline-reminders.py');assert.equal(run.status,0,run.stderr);
 assert.equal(fs.readFileSync(path.join(root,'routines','ran','due.txt'),'utf8'),berlinDay+'\n');
 const other=scriptFixture(t),quiet=runScript(other.home,'godspeed-deadline-reminders.py');assert.equal(quiet.status,0,quiet.stderr);
 assert.equal(fs.existsSync(path.join(other.root,'routines','ran')),false);
});

test('a daily round that went wrong leaves no proof that its promise was kept',{skip:(!havePython||!bash)&&'no Python or bash here'},t=>{
 const {root,home}=scriptFixture(t),fake=path.join(root,'.fake-assistant');fs.mkdirSync(fake,{recursive:true});routinePromise(root,'decide');
 fs.writeFileSync(path.join(fake,'hermes'),'#!/usr/bin/env bash\ncat >/dev/null\necho "Upstream idle timeout exceeded" >&2\nexit 1\n',{mode:0o755});
 const settings=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(settings,JSON.stringify({...JSON.parse(fs.readFileSync(settings,'utf8')),hermes:path.join(fake,'hermes')}));
 const run=runScript(home,'godspeed-daily-round-choose.py');
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout,'');
 assert.equal(fs.existsSync(path.join(root,'routines','ran','decide.txt')),false);
});

test('a piece of the daily round\'s work that failed its check is kept for repair and not said',{skip:!havePython&&'no Python here'},t=>{
 const {root,home}=scriptFixture(t);
 // mc-work-run's own log lines (tools/mc-work-run), as the routine reads them.
 const log=['08:00:01Z W-1 taken (learn): How do people who reached two new clients get there?','  verified: no','08:04:00Z W-1 attempted, not verified (verify exit 2)','08:04:02Z W-2 taken (make): Draft the pitch email','08:05:00Z W-2 failed: the assistant ended (exit 1) without a RESULT line','08:06:00Z W-3 taken (make): Write the price list','08:07:00Z W-3 verified','08:07:01Z run end: 3 taken, 2 attempted, 1 verified'].join('\n');
 const code=`import sys,json,types;sys.path.insert(0,${JSON.stringify(path.join(home,'scripts'))})
import godspeed_routines as g
g.bash=lambda:"bash"
g.run=lambda args,c,env,timeout=None:types.SimpleNamespace(returncode=4,stdout=sys.stdin.read(),stderr="")
print(json.dumps(g.work(g.config())))`;
 // Exit 4: mc-work-run's own code since 11 October 2026 for a run in which an assistant did not finish (W-2 here).
 const run=spawnSync(python,['-c',code],{cwd:path.join(home,'scripts'),input:log,encoding:'utf8',env:isolatedEnv(home)});
 assert.equal(run.status,0,run.stderr);
 assert.equal(JSON.parse(run.stdout),'');
 const status=JSON.parse(fs.readFileSync(path.join(home,'godspeed-routines-status.json'),'utf8'));assert.equal(status.work.failure_streak,1);
 assert.equal(status.work.failed,'Today\'s work did not pass its check, so it is not done yet: "How do people who reached two new clients get there?". Today\'s work could not be finished, so it is not done yet: "Draft the pitch email".');
 const items=()=>new Store(root).list('work_items').filter(w=>w.kind==='repair');
 assert.equal(items().length,1);assert.equal(items()[0].error,status.work.failed);assert.equal(items()[0].title,'The routine "Daily round: do the work" failed');
 // Exit 1 to 3 is a run that never started: the same spell.
 const never=spawnSync(python,['-c',code.replace('returncode=4','returncode=1')],{cwd:path.join(home,'scripts'),input:'',encoding:'utf8',env:isolatedEnv(home)});
 assert.equal(never.status,0,never.stderr);assert.equal(JSON.parse(never.stdout),'');assert.equal(items().length,1);
 assert.equal(JSON.parse(fs.readFileSync(path.join(home,'godspeed-routines-status.json'),'utf8')).work.failure_streak,2);
 const recovered=spawnSync(python,['-c',code.replace('returncode=4','returncode=0')],{cwd:path.join(home,'scripts'),input:'',encoding:'utf8',env:isolatedEnv(home)});
 assert.equal(recovered.status,0,recovered.stderr);assert.equal(JSON.parse(fs.readFileSync(path.join(home,'godspeed-routines-status.json'),'utf8')).work.failure_streak,0);
 assert.deepEqual(items().map(w=>w.state),['verified'],'the first good run closes it at once');
});

// The last line a program printed goes to the Routines list, the repair item and the chat's AI (review of #1664).
test('a credential a program printed is replaced before it is recorded, just as the notebook replaces one',{skip:!havePython&&'no Python here'},t=>{
 const {home}=scriptFixture(t),lines=['HTTP 401 api_key=sk-or-v1-madeupmadeupmadeup123','Authorization: Bearer madeup.madeup','"token": "madeup", tries: 3','refused sk-madeup-12345678 for this account','session madeup0123456789madeup0123456789 ended','fatal: unable to access https://me:madeup@git.example.org/repo.git: 502','ssh://deploy:madeup@host.example.org refused','HTTP 503: no answer'];
 const code=`import sys,json,types;sys.path.insert(0,${JSON.stringify(path.join(home,'scripts'))})
import godspeed_routines as g
said=[]
for line in json.load(sys.stdin):
    g.went_wrong(g.config(),"work","It did not finish.",types.SimpleNamespace(stderr=line,stdout=""))
    said.append(json.load(open(g.os.path.join(g.config()["home"],g.STATUS),encoding="utf-8"))["work"]["detail"])
print(json.dumps(said))`;
 const run=spawnSync(python,['-c',code],{cwd:path.join(home,'scripts'),input:JSON.stringify(lines),encoding:'utf8',env:isolatedEnv(home)});
 assert.equal(run.status,0,run.stderr);assert.deepEqual(JSON.parse(run.stdout),lines.map(line=>scrubCredentials(line)));
 assert.doesNotMatch(run.stdout+run.stderr,/madeup/);assert.equal(JSON.parse(run.stdout).at(-1),'HTTP 503: no answer');
 assert.equal(scrubCredentials('unable to access https://me:madeup@git.example.org/repo.git: 502'),'unable to access https://git.example.org/repo.git: 502','a short password in an address is taken out too');
});

test('a failed work run from before the upgrade and the next failure share one repair item, whoever files it',{skip:!havePython&&'no Python here'},t=>{
 const {root,home}=scriptFixture(t),fake=path.join(root,'.fake-tools');fs.mkdirSync(fake,{recursive:true});
 fs.writeFileSync(path.join(home,'godspeed-routines-status.json'),JSON.stringify({work:{failed:'The previous work run did not finish.',at:'2026-11-04T16:00:00Z'}}));
 fs.writeFileSync(path.join(fake,'mc-work-run'),'#!/bin/sh\nexit 1\n',{mode:0o755});
 const settings=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(settings,JSON.stringify({...JSON.parse(fs.readFileSync(settings,'utf8')),tools:fake}));
 const run=runScript(home,'godspeed-daily-round-work.py',{GODSPEED_TODAY:'2026-11-05'});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout,'');
 const status=JSON.parse(fs.readFileSync(path.join(home,'godspeed-routines-status.json'),'utf8')).work;
 assert.equal(status.failure_streak,2);assert.equal(status.failing_since,'2026-11-04T16:00:00Z');
 const store=new Store(root,{device:'pc'}),job={id:'work',name:'Daily round: do the work',enabled:true,script:'godspeed-daily-round-work.py',schedule:{kind:'cron',expr:'0 10,16 * * *'},created_at:'2026-11-01T00:00:00Z',last_run_at:status.at,last_status:'ok',next_run_at:'2026-11-06T10:00:00Z'};
 const items=()=>store.list('work_items').filter(w=>w.kind==='repair'),filed=items();
 assert.equal(filed.length,1,'the script files it');
 checkRoutines({store,home,day:'2026-11-05',timezone:'UTC',now:()=>new Date('2026-11-05T17:00:00Z'),jobs:[job]});
 assert.deepEqual(items().map(w=>w.id),filed.map(w=>w.id),'the daily check finds that item');assert.equal(readNotices(store).length,0);
 // Without the script's item the check files the very same one, from the recorded status.
 const other=new Store(scriptFixture(t).root,{device:'pc'});
 checkRoutines({store:other,home,day:'2026-11-05',timezone:'UTC',now:()=>new Date('2026-11-05T17:00:00Z'),jobs:[job]});
 assert.deepEqual(other.list('work_items').filter(w=>w.kind==='repair').map(w=>[w.id,w.title,w.error]),filed.map(w=>[w.id,w.title,w.error]));
});

test('a failed daily connection check leaves what it queued unsaid, and a timeout is a failure too',{skip:!havePython&&'no Python here'},t=>{
 const {root,home}=scriptFixture(t),queued=path.join(root,'queued-notices.json'),said=path.join(home,'godspeed-notices-said.json');
 fs.writeFileSync(queued,JSON.stringify({notices:[{id:'connection-notice-telegram-key',text:'Telegram refused your bot\'s key.'}]}));
 const attempt=result=>{
  const code=`import sys,types,subprocess;sys.path.insert(0,${JSON.stringify(path.join(home,'scripts'))})
import godspeed_routines as g
${result}
c=g.config();c["connection_check"]="x";c["notices"]=${JSON.stringify(queued)}
print(g.connection_check(c)[0])`;
  return spawnSync(python,['-c',code],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home)});
 };
 for(const result of ['g.run=lambda args,c,env,timeout=None:types.SimpleNamespace(returncode=1,stdout="",stderr="boom")','def r(*a,**k): raise subprocess.TimeoutExpired("x",1)\ng.run=r']){
  const run=attempt(result);
  assert.equal(run.status,1);assert.equal(run.stdout,'');assert.match(run.stderr,/^The daily connection check could not run\./);
  assert.equal(fs.existsSync(said),false,'a failed run marks nothing as said');
 }
 const okRun='g.run=lambda args,c,env,timeout=None:types.SimpleNamespace(returncode=0,stdout="",stderr="")',ok=attempt(okRun);
 assert.equal(ok.status,0,ok.stderr);assert.match(ok.stdout,/Telegram refused your bot's key\./);
 assert.deepEqual(JSON.parse(fs.readFileSync(said,'utf8')).ids,['connection-notice-telegram-key']);
 // A report provider that splits every notice in two must not extend the run: the split-off notice waits for the notice routine.
 fs.rmSync(said,{force:true});fs.writeFileSync(queued,JSON.stringify({notices:[{id:'connection-notice-seed',text:'First.'}]}));
 const split=attempt(okRun+`
def say(c,env,n):
    import json
    q=json.load(open(c["notices"]));q["notices"].append({"id":n["id"]+"~2","text":"Split off."});json.dump(q,open(c["notices"],"w"));return n["text"]
g.say=say`);
 assert.equal(split.status,0,split.stderr);assert.equal(split.stdout.trim(),'First.');
 assert.deepEqual(JSON.parse(fs.readFileSync(said,'utf8')).ids,['connection-notice-seed']);
 // A report that cannot be said fails the run and says nothing; the notices it never attempted are released, not left claimed.
 fs.rmSync(said,{force:true});fs.writeFileSync(queued,JSON.stringify({notices:[{id:'connection-notice-one',text:'First.'},{id:'connection-notice-two',text:'Second.'}]}));
 const claims=()=>fs.readdirSync(home).filter(f=>f.endsWith('.claim'));
 const broken=attempt(okRun+`
def say(c,env,n):
    raise RuntimeError("provider down")
g.say=say`);
 assert.notEqual(broken.status,0);assert.equal(broken.stdout,'');assert.match(broken.stderr,/provider down/);
 assert.equal(fs.existsSync(said)&&JSON.parse(fs.readFileSync(said,'utf8')).ids.length>0,false,'no id is said');
 assert.deepEqual(claims(),[],'no claim file remains');
 // A healthy check says nothing of what other routines queued.
 fs.rmSync(said,{force:true});fs.writeFileSync(queued,JSON.stringify({notices:[{id:'unrelated-backup',text:'The backup failed.'}]}));
 const unrelated=attempt(okRun);
 assert.equal(unrelated.status,0,unrelated.stderr);assert.equal(unrelated.stdout.trim(),'');assert.equal(fs.existsSync(said),false,'an unrelated notice is not said');
 // A queue entry whose id is not a string is not this check's: ignored, never read, nothing said.
 fs.rmSync(said,{force:true});fs.writeFileSync(queued,JSON.stringify({notices:[{id:7,text:'Seven.'},{id:null,text:'None.'},'text',{id:['connection-notice-x'],text:'List.'}]}));
 const nonString=attempt(okRun);
 assert.equal(nonString.status,0,nonString.stderr);assert.equal(nonString.stdout.trim(),'');assert.equal(fs.existsSync(said),false,'nothing is said');
 // A notice with this check's prefix and no usable text fails the run with the fixed sentence and says nothing.
 for(const bad of [{id:'connection-notice-bad',text:42},{id:'connection-notice-bad',text:'  '}]){
  fs.rmSync(said,{force:true});fs.writeFileSync(queued,JSON.stringify({notices:[{id:'connection-notice-good',text:'Good.'},bad]}));
  const run=attempt(okRun);
  assert.equal(run.status,1);assert.equal(run.stdout,'');assert.match(run.stderr,/^The daily connection check could not run\.\n?$/);
  assert.equal(fs.existsSync(said),false,'no id is said');assert.deepEqual(claims(),[],'no claim file remains');
 }
 fs.writeFileSync(queued,'{not json}');
 const damaged=attempt(okRun);
 assert.equal(damaged.status,1);assert.equal(damaged.stdout,'');assert.match(damaged.stderr,/^The daily connection check could not run\.\n?$/);
 for(const quiet of [null,'','{"notices":[]}']){
  if(quiet===null)fs.rmSync(queued,{force:true});else fs.writeFileSync(queued,quiet);
  const run=attempt(okRun);
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'');
 }
});

// 9 October 2026, a live run: the Weekly check-in row said "Runs every 15 minutes.", which is only
// how often it looks whether a talk is due. It says the talk's day and time, and the next talk.
test('Settings > Routines gives the coach routines their real rhythm, not the 15-minute look',t=>{
 const root=temporary(t,'coach-rhythm'),home=path.join(root,'.hermes');installStarter(root);
 prepareCheckIn(root,{timezone:'Europe/Berlin',delivery:'notebook',goal:'fictional-goal',now:new Date('2026-10-09T10:00:00Z')});
 const now=new Date('2026-10-09T12:00:00Z'),gate={title:'Weekly check-in',schedule:'*/15 * * * *'},tick={title:'Coach reminders and habit check',schedule:'*/15 * * * *'};
 assert.deepEqual(coachRoutineTimes(gate,root,{now}),{rhythm:'Runs every Sunday at 18:00.',next_talk:'2026-10-11T16:00:00.000Z'});
 assert.deepEqual(coachRoutineTimes(tick,root,{now}),{rhythm:'Checks every 15 minutes for a due reminder or habit question.'});
 assert.deepEqual(coachRoutineTimes({title:'Deadline reminders',schedule:'0 8 * * *'},root,{now}),{});
 const options={now:now.getTime(),timeZone:'Europe/Berlin'},row=routineRow({...gate,native:true,...coachRoutineTimes(gate,root,{now}),next_run:'2026-10-09T14:15:00+02:00'},options);
 assert.equal(row.when,'Runs every Sunday at 18:00.');assert.equal(row.next,'Next talk Sunday 11 October at 18:00.');
 assert.equal(routineRow({...tick,native:true,...coachRoutineTimes(tick,root,{now})},options).when,'Checks every 15 minutes for a due reminder or habit question.');
 // The rows the page is given carry it.
 fs.mkdirSync(path.join(home,'cron'),{recursive:true});fs.writeFileSync(path.join(home,'cron','jobs.json'),JSON.stringify({jobs:[{id:'gate',name:'Weekly check-in',schedule_display:'*/15 * * * *'},{id:'tick',name:'Coach reminders and habit check',schedule_display:'*/15 * * * *'}]}));
 const query=new QueryService(new Store(root));query.nativeHermesHome=home;const rows=query.rows('jobs');
 assert.equal(rows.find(j=>j.id==='gate').rhythm,'Runs every Sunday at 18:00.');
 assert.match(rows.find(j=>j.id==='tick').rhythm,/^Checks every 15 minutes/);
});

// The nightly goal research: the routine's script runs the original mc-research with the
// two-hour budget on the reader's date and says nothing, also when it could not start (here a stand-in mc-research that records how it was called).
test('the nightly goal research runs mc-research with a two-hour budget and says nothing on a normal night',{skip:(!havePython||!bash)&&'no Python or bash here'},t=>{
 const {root,home}=scriptFixture(t),fake=path.join(root,'.fake-tools');fs.mkdirSync(fake,{recursive:true});
 const log=path.join(root,'research-call.txt').replaceAll(path.sep,'/');
 fs.writeFileSync(path.join(fake,'mc-research'),'#!/usr/bin/env bash\nprintf \'%s\n\' "$*" > "'+log+'"\nexit 1\n',{mode:0o755});
 const settings=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(settings,JSON.stringify({...JSON.parse(fs.readFileSync(settings,'utf8')),tools:fake}));
 const run=runScript(home,'godspeed-goal-research.py');
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout,'','a night that fell short on a goal is a gap file, never a message');
 const call=fs.readFileSync(log,'utf8');
 assert.match(call,/--budget-minutes 120/);assert.match(call,new RegExp('--date '+berlinDay));
 fs.writeFileSync(path.join(fake,'mc-research'),'#!/usr/bin/env bash\necho "mc-research: I could not find your mission control" >&2\nexit 2\n',{mode:0o755});
 assert.equal(runScript(home,'godspeed-goal-research.py').stdout,'');
});

// Coaching talks prepared the night before (18 October 2026): the routine's script runs mc-coach-prep
// with a two-hour budget on the reader's date and says nothing, also when a talk could not be
// prepared or the run could not start (the Routines list shows that run as failed).
test('the coaching talk preparation runs mc-coach-prep with a two-hour budget and says nothing',{skip:(!havePython||!bash)&&'no Python or bash here'},t=>{
 const {root,home}=scriptFixture(t),fake=path.join(root,'.fake-tools');fs.mkdirSync(fake,{recursive:true});
 const log=path.join(root,'prep-call.txt').replaceAll(path.sep,'/');
 const tool=(body)=>fs.writeFileSync(path.join(fake,'mc-coach-prep'),'#!/usr/bin/env bash\n'+body,{mode:0o755});
 const settings=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(settings,JSON.stringify({...JSON.parse(fs.readFileSync(settings,'utf8')),tools:fake}));
 const status=()=>JSON.parse(fs.readFileSync(path.join(home,'godspeed-routines-status.json'),'utf8'))['coach-prep'];
 tool('printf \'%s\\n\' "$*" > "'+log+'"\nexit 0\n');
 let run=runScript(home,'godspeed-coach-prep.py');
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout,'','a prepared talk is a file, never a message');
 const call=fs.readFileSync(log,'utf8');
 assert.match(call,/--budget-minutes 120/);assert.match(call,new RegExp('--date '+berlinDay));
 assert.equal(status().failed,null);
 tool('echo "weekly-check-in: NOT PREPARED"\nexit 1\n');
 run=runScript(home,'godspeed-coach-prep.py');
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout,'','a talk that could not be prepared opens from its brief; nothing is sent');
 assert.match(status().failed,/could not be prepared ahead/);
 tool('echo "mc-coach-prep: the coach (godspeed-coach) is not installed" >&2\nexit 3\n');
 assert.equal(runScript(home,'godspeed-coach-prep.py').stdout,'');assert.match(status().failed,/could not start tonight/);assert.match(status().detail,/is not installed/);
});

// THE AI DOWN FROM 03:00 TO 10:00 (#1618's acceptance). The three starting routines that need it run and
// fail, with a stand-in for each of the mission control's programs saying what the real one says then, and
// so does a routine only Hermes knows. The chat gets one thing: the request only the person can act on.
test('a morning without AI prints nothing for the chat and files one repair item per failing routine',{skip:(!havePython||!bash)&&'no Python or bash here'},async t=>{
 const {root,home}=scriptFixture(t),fake=path.join(root,'.fake-tools');fs.mkdirSync(fake,{recursive:true});
 const settings=path.join(home,'scripts','godspeed-routines.json');fs.writeFileSync(settings,JSON.stringify({...JSON.parse(fs.readFileSync(settings,'utf8')),tools:fake}));
 const tool=(name,body)=>fs.writeFileSync(path.join(fake,name),'#!/usr/bin/env bash\n'+body,{mode:0o755});
 const down=()=>{tool('mc-coach-prep','echo "weekly-check-in: NOT PREPARED"\nexit 1\n');tool('mc-decide','echo "HTTP 503: no answer" >&2\nexit 1\n');tool('mc-work-run','echo "10:00:01Z W-1 taken (make): Write the price list"\necho "10:00:09Z W-1 failed: HTTP 503"\nexit 4\n');};
 const scripts={'coach-prep':'godspeed-coach-prep.py',choose:'godspeed-daily-round-choose.py',work:'godspeed-daily-round-work.py'};
 const morning=()=>{for(const name of Object.values(scripts)){const run=runScript(home,name);assert.equal(run.status,0,run.stderr);assert.equal(run.stdout,'',name);}};
 const store=new Store(root,{device:'pc'}),items=()=>store.list('work_items').filter(w=>w.kind==='repair');
 const at=(hours=0)=>new Date(Date.now()+hours*3600000).toISOString();
 const jobs=(own={})=>[...Object.entries(scripts).map(([id,script])=>({id,name:'Routine '+id,script,last_status:'ok'})),{id:'own',name:'Routine own',last_status:'error',last_error:'RuntimeError: HTTP 503',failure_streak:2,...own}].map(j=>({enabled:true,schedule:{kind:'interval',minutes:1440},created_at:at(-900),last_run_at:at(),next_run_at:at(24),...j}));
 const check=(probe,list)=>runConnectionCheck({root,home,env:{},probes:{ai:async()=>probe},jobs:list});
 down();jobsFile(home,jobs());morning();
 assert.deepEqual(items().map(w=>w.job_id).sort(),['choose','coach-prep','work'],'each script files its own');
 await check({set_up:true,ok:false,kind:'other'},jobs());
 assert.deepEqual(items().map(w=>w.title).sort(),['choose','coach-prep','own','work'].map(id=>'The routine "Routine '+id+'" failed'));
 assert.deepEqual(readNotices(store),[],'an AI that is only down is nobody\'s to fix');
 // The next look finds a refused sign-in: one request, and still one item for each routine.
 morning();await check({set_up:true,ok:false,kind:'sign-in'},jobs());await check({set_up:true,ok:false,kind:'sign-in'},jobs());
 assert.equal(readNotices(store).length,1);assert.doesNotMatch(readNotices(store)[0].text,/routine .* failed/i);
 assert.equal(items().length,4);
 // The AI answers again: a good run closes each.
 tool('mc-coach-prep','exit 0\n');tool('mc-work-run','exit 0\n');
 tool('mc-decide','mkdir -p "$2/routines/next-action/$4"\nprintf "# Decision\\n\\n## For you today\\n\\nNothing.\\n" >"$2/routines/next-action/$4/decision.md"\n');
 morning();await check({set_up:true,ok:true},jobs({last_status:'ok',last_run_at:at(1)}));
 assert.deepEqual(items().map(w=>w.state),Array(4).fill('verified'));assert.equal(readNotices(store).length,1);
});

test('a script whose repair item could not be saved leaves it to the daily check, and two at once file one',{skip:!havePython&&'no Python here'},async t=>{
 const {root,home}=scriptFixture(t),settings=path.join(home,'scripts','godspeed-routines.json'),config=JSON.parse(fs.readFileSync(settings,'utf8')),fails=path.join(root,'fails.mjs');
 fs.writeFileSync(fails,"console.error('Workspace is being written by another process');process.exit(1);\n");fs.writeFileSync(settings,JSON.stringify({...config,reports:fails}));
 const run=spawnSync(python,['-c','import sys;sys.path.insert(0,sys.argv[1]);import godspeed_routines as g;print(repr(g.went_wrong(g.config(),"decide","Made-up failure.")))',path.join(home,'scripts')],{encoding:'utf8',env:isolatedEnv(home)});
 assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),"''");assert.match(run.stderr,/left to the daily connection check: Workspace is being written/);
 const items=()=>new Store(root).list('work_items').filter(w=>w.kind==='repair');assert.equal(items().length,0);
 const repair=()=>new Promise(resolve=>{const child=spawn(process.execPath,[config.reports,'repair','--routine','decide','--godspeed',root,'--home',home],{stdio:['pipe','ignore','inherit'],windowsHide:true});child.stdin.end();child.on('close',resolve);});
 assert.deepEqual(await Promise.all([repair(),repair(),repair()]),[0,0,0]);
 assert.deepEqual(items().map(w=>w.error),['Made-up failure.']);
});

test('every routine wrapper the notebook writes names a routine the Python runner dispatches',{skip:!havePython&&'no Python here'},t=>{
 const {home}=scriptFixture(t),scripts=path.join(home,'scripts');
 const wrapped=fs.readdirSync(scripts).filter(f=>f.endsWith('.py')&&f!=='godspeed_routines.py').map(f=>/main\("([^"]+)"\)/.exec(fs.readFileSync(path.join(scripts,f),'utf8'))?.[1]);
 assert.ok(wrapped.length>=8&&wrapped.every(Boolean),wrapped.join());
 const run=spawnSync(python,['-c','import json,sys;sys.path.insert(0,sys.argv[1]);import godspeed_routines as g;print(json.dumps(sorted(g.ROUTINES)))',scripts],{encoding:'utf8'});
 assert.equal(run.status,0,run.stderr);
 assert.deepEqual(JSON.parse(run.stdout),[...new Set(wrapped)].sort());
});

// An ordinary outage queues no notice any more, only a repair item (connection-check.test.mjs), so only a sign-in is said.
for(const [kind,days,words] of [['sign-in',['2026-11-04'],/Telegram/]])test(`the daily connection check says the ${kind} notice the connection check really queued`,{skip:!havePython&&'no Python here'},async t=>{
 const {root,home}=scriptFixture(t),store=new Store(root,{device:'pc'}),said=path.join(home,'godspeed-notices-said.json');
 const ok=async()=>({set_up:true,ok:true});
 // Every source the check has gets a probe (taken from the check itself, so a new source cannot be missing here): all fine, except Telegram, which fails as the case says, and the phone, which this install does not have set up.
 const probes=Object.fromEntries(Object.keys(CONNECTIONS).map(name=>[name,name==='telegram'?async()=>({set_up:true,ok:false,kind}):name==='phone'?async()=>({set_up:false}):ok]));
 for(const day of days)await checkConnections({store,day,probes});
 const queued=path.join(store.state,'notices.json'),id=JSON.parse(fs.readFileSync(queued,'utf8')).notices[0].id;
 const code=`import sys,types;sys.path.insert(0,${JSON.stringify(path.join(home,'scripts'))})
import godspeed_routines as g
g.run=lambda args,c,env,timeout=None:types.SimpleNamespace(returncode=0,stdout="",stderr="")
c=g.config();c["connection_check"]="x";c["notices"]=${JSON.stringify(queued)}
print(g.connection_check(c)[0])`;
 const run=spawnSync(python,['-c',code],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home)});
 assert.equal(run.status,0,run.stderr);assert.match(run.stdout,words);
 assert.deepEqual(JSON.parse(fs.readFileSync(said,'utf8')).ids,[id]);
});

test('a failure notice queued by an older version is kept and not said after the upgrade, a request the person must fulfil still is',{skip:!havePython&&'no Python here'},t=>{
 const {home}=scriptFixture(t),queued=path.join(home,'notices.json');
 const entry=(id,text)=>({id,text,at:'2026-12-27T10:00:00.000Z'});
 fs.writeFileSync(queued,JSON.stringify({notices:[
  entry('connection-notice-telegram-other-2026-12-27','Your mission control could not reach Telegram yesterday or today.'),
  entry('connection-notice-routines-2026-12-27-abc123def456','A routine of yours failed its last two runs.'),
  entry('routine-gave-up-watch-1','The routine "Watch" failed 3 times in a row.'),
  entry('connection-notice-github-other-2026-12-20','Your mission control could not reach GitHub yesterday or today.'),
  entry('connection-notice-telegram-2026-12-27','Telegram refused your bot\'s key this morning. To fix it, connect Telegram again in Settings.'),
 ]}));
 fs.writeFileSync(path.join(home,'godspeed-notices-said.json'),JSON.stringify({ids:['connection-notice-github-other-2026-12-20']}));
 const code=`import sys,json;sys.path.insert(0,${JSON.stringify(path.join(home,'scripts'))})
import godspeed_routines as g
c=g.config();c["notices"]=${JSON.stringify(queued)}
f=g.notice(c);print(f[0]["id"]);g.mark_said(f[0],f[1]);g.release(f[2]);print(g.notice(c))`;
 const run=spawnSync(python,['-c',code],{cwd:path.join(home,'scripts'),encoding:'utf8',env:isolatedEnv(home)});
 assert.equal(run.status,0,run.stderr);
 assert.deepEqual(run.stdout.trim().split(/\r?\n/),['connection-notice-telegram-2026-12-27','None'],'only the request is said');
 const after=JSON.parse(fs.readFileSync(queued,'utf8')).notices;
 assert.deepEqual(after.filter(n=>n.not_sent).map(n=>n.id),['connection-notice-telegram-other-2026-12-27','connection-notice-routines-2026-12-27-abc123def456','routine-gave-up-watch-1'],'the three old kinds are marked not sent');
 assert.equal(after.find(n=>n.id==='connection-notice-github-other-2026-12-20').not_sent,undefined,'one the person already got stays as it was, and is not said again');
 assert.equal(after.find(n=>n.id==='connection-notice-telegram-2026-12-27').not_sent,undefined);
});

test('a result that starts with Hermes\' provider-fallback line is read without it (#1619)',()=>{
 const line='\u26a0\ufe0f Provider fallback: openrouter/model-a unavailable; using ollama/model-b for this response.';
 assert.equal(finalReply(agentRun(line+'\n\nYour plan is ready.')),'Your plan is ready.');
 assert.equal(finalReply(agentRun(line+'\r\n\r\nYour plan is ready.').replace(/\n/g,'\r\n')),'Your plan is ready.');
 assert.equal(finalReply(agentRun('Your plan is ready.')),'Your plan is ready.');
 assert.equal(finalReply(agentRun('Note:\n\n'+line+'\n\nYour plan is ready.')),'Note:\n\n'+line+'\n\nYour plan is ready.');
 const near='\u26a0\ufe0f Provider fallback: a unavailable; using b for this response. Really.\n\nYour plan is ready.';
 assert.equal(finalReply(agentRun(near)),near);
 assert.equal(finalReply(agentRun(line+'\n\n[SILENT]')),null);
 assert.equal(finalReply(agentRun(line)),null);
 assert.equal(stripFallbackLine('Hello'),'Hello');
});
