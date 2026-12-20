// THE NEW MORNING BRIEF, SET UP ONCE (2.0.0-beta.44, ticket 19, #1467; core/brief-setup.mjs and
// scripts/brief-setup.mjs). The server installer's "yes" made no brief at all (its kb_cron_job is not
// the product's, and an `|| true` hid that), nobody was asked an hour, a language, a field or a
// calendar, and people with a brief already were never told what the new one needs. These tests hold:
// one command sets the brief up from every answer, the calendar's secret address only from standard
// input, and a second run changes nothing; the installer's brief block makes the brief through it;
// an earlier installer's AI job becomes the script brief at its own hour with Observed State kept;
// and the first brief after the update carries the one program line asking for a calendar, once,
// and never for someone who has a calendar.
//
// Nothing here reaches a real calendar, mailbox, AI or Telegram: Hermes is a stand-in that keeps its
// jobs in a jobs.json of a temporary folder, the calendar a local HTTPS stand-in serving an invented
// file, the AI a function. Every name, place and address is made up.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {BRIEF_SCRIPT,BRIEF_COLLECT_SCRIPT} from '../core/notebook-routines.mjs';
import {briefSources,observedStateOn,saveBriefSource} from '../core/brief-items.mjs';
import {briefAreas} from '../core/brief-world.mjs';
import {readMoved} from '../core/brief-setup.mjs';
import {main} from '../scripts/brief-setup.mjs';
import {runMorningBrief} from '../scripts/morning-brief.mjs';
import {sentBrief} from '../core/brief-sent.mjs';
import {httpsStandIn} from './https-stand-in.mjs';
import {jsonWriter} from './brief-draft.mjs';

const INSTALL_HERMES=fileURLToPath(new URL('../../server/install-hermes.sh',import.meta.url));
const OLD_PROMPT='Run the recipe in skills/morning-brief/SKILL.md. Then run mc-check-brief and mc-judge-brief on it. Last, after both checks and before you commit, run mc-observed-state --append on today\'s brief file.';
const CALENDAR=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Invented//Fictional Calendar//EN',
 'BEGIN:VEVENT','UID:fictional-standup@invented.test','DTSTAMP:20261101T000000Z','DTSTART:20261211T090000Z','DTEND:20261211T093000Z','SUMMARY:Fictional stand-up','END:VEVENT',
 'END:VCALENDAR'].join('\r\n')+'\r\n';

// ONE CALENDAR STAND-IN FOR THE FILE, its links secret paths of their own.
const routes=new Map();let stand=null,calendarHome=null;
before(async()=>{
 stand=await httpsStandIn((request,response)=>{
  const body=routes.get(request.url.split('?')[0]);
  if(body===undefined){response.writeHead(404);response.end();return;}
  response.writeHead(200,{'content-type':'text/calendar; charset=utf-8'});response.end(body);
 });
 calendarHome=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-setup-calendar-'));
 const ca=path.join(calendarHome,'stand-in-ca.pem');fs.writeFileSync(ca,stand.ca);
 process.env.GODSPEED_CALENDAR_HOME=calendarHome;process.env.GODSPEED_CALENDAR_TEST_CA=ca;
});
after(async()=>{await stand?.close();fs.rmSync(calendarHome,{recursive:true,force:true,maxRetries:5});});
const secretLink=()=>{const at='/calendar/ical/fictional.invented.test/private-'+randomBytes(16).toString('hex')+'/basic.ics';routes.set(at,CALENDAR);return stand.origin+at;};

// HERMES, STOOD IN: the commands NativeScheduler gives it, kept in <home>/cron/jobs.json.
function fakeHermes(home){
 let serial=0;const calls=[],file=path.join(home,'cron','jobs.json');
 const read=()=>{try{return JSON.parse(fs.readFileSync(file,'utf8')).jobs;}catch{return [];}};
 const write=jobs=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({jobs},null,2));};
 const run=async(exe,args)=>{
  calls.push(args);
  if(args[0]!=='cron')return {code:0,stdout:'',stderr:''};
  const [,verb,...rest]=args,flag=name=>{const i=rest.indexOf(name);return i===-1?null:rest[i+1];},jobs=read();
  if(verb==='create')jobs.push({id:'job'+(++serial),name:flag('--name'),schedule:{kind:'cron',expr:rest[0]},schedule_display:rest[0],script:flag('--script'),no_agent:true,deliver:flag('--deliver'),workdir:flag('--workdir'),timezone:flag('--timezone'),catch_up:flag('--catch-up')==='on',enabled:true,state:'scheduled'});
  else if(verb==='edit'){
   const job=jobs.find(j=>j.id===rest[0]);
   if(flag('--schedule'))Object.assign(job,{schedule:{kind:'cron',expr:flag('--schedule')},schedule_display:flag('--schedule')});
   if(flag('--script'))job.script=flag('--script');if(rest.includes('--no-agent'))job.no_agent=true;
   if(rest.includes('--clear-skills'))Object.assign(job,{skill:null,skills:[]});
   if(flag('--timezone'))job.timezone=flag('--timezone');if(flag('--catch-up'))job.catch_up=flag('--catch-up')==='on';if(flag('--deliver'))job.deliver=flag('--deliver');
  }else if(verb==='pause'||verb==='resume'){const job=jobs.find(j=>j.id===rest[0]);job.enabled=verb==='resume';job.state=verb==='resume'?'scheduled':'paused';}
  else if(verb==='remove'){write(jobs.filter(j=>j.id!==rest[0]));return {code:0,stdout:''};}
  write(jobs);return {code:0,stdout:''};
 };
 return {run,calls,jobs:read,write};
}
const CHANGES=new Set(['create','edit','pause','resume','remove']);
const changes=calls=>calls.filter(c=>c[0]==='cron'&&CHANGES.has(c[1]));

function workspace(t,{installation=null,telegram=false}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-setup-')),home=path.join(root,'.hermes-home');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 fs.mkdirSync(home,{recursive:true});
 if(telegram)fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=fictional-token\n');
 if(installation)new Store(root,{device:'server'}).save('settings',{id:'installation',...installation});
 fs.mkdirSync(path.join(root,'profile'),{recursive:true});
 fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\n\n```\n');
 return {root,home,bin:path.join(home,'bin','hermes')};
}
// What an installer gives the command; the assistant it writes with is checked once (stood in here).
function deps({root,home,hermes,link=null,started=[],printed=[],chosen=[]}){
 return {env:{...process.env,HERMES_HOME:home,GODSPEED_DEVICE:'server'},stdin:Readable.from(link?[link+'\n']:[]),print:line=>printed.push(line),run:hermes.run,
  start:async id=>{started.push(id);},readers:false,
  choose:async({found})=>{chosen.push(found);fs.writeFileSync(path.join(root,'.godspeed','assistant.json'),JSON.stringify({verified:true,executable:found,home}));}};
}
// Every file under a folder, as text, for looking for a link that must not be there.
function everyFile(dir){
 const out=[];
 for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const at=path.join(dir,entry.name);if(entry.isDirectory())out.push(...everyFile(at));else if(entry.isFile())out.push(at);}
 return out;
}
// The AI, stood in the way morning-brief-routine.test.mjs stands it in.
// It writes in the brief's language, which the program holds it to, and in the brief's JSON shape (jsonWriter, 2.0.0-beta.44 ticket 14).
const OK={en:'No fresh health observations are recorded. Review the fictional list today.',de:'Es gibt keine neuen Beobachtungen zur Gesundheit. Geh heute die erfundene Liste durch.'};
const provider=jsonWriter(async input=>input.kind==='brief-verification'?{passed:true,reason:'Fictional sources checked.'}:OK[input.context?.language?.code]||OK.en);
// The brief of one morning, its clock frozen at that morning.
const briefOn=(root,iso,extra={})=>runMorningBrief({root,provider,env:{...process.env,GODSPEED_NOW:iso},now:new Date(iso),...extra});

test('brief-setup.mjs with every answer saves language, zone, field and calendar, makes one brief with the zone and catch-up and writes the first one; run again it changes nothing',async t=>{
 const {root,home,bin}=workspace(t,{telegram:true}),hermes=fakeHermes(home),link=secretLink();
 const argv=['--godspeed',root,'--hermes',bin,'--hour','6:30','--zone','America/Sao_Paulo','--language','pt','--observed-state','yes',
  '--area','Fictional electric cars','--stake','I build fictional charging parks','--calendar-name','Fictional work','--calendar','-','--deliver','telegram'];
 const started=[],printed=[],chosen=[];
 assert.equal(await main(argv,deps({root,home,hermes,link,started,printed,chosen})),0);
 const store=new Store(root,{device:'server'}),installation=store.get('settings','installation');
 assert.deepEqual([installation.timezone,installation.language,installation.owner],['America/Sao_Paulo','pt','server']);
 assert.equal(observedStateOn(store),true);
 assert.deepEqual(briefAreas(store).map(a=>[a.name,a.stake]),[['Fictional electric cars','I build fictional charging parks']]);
 const calendars=briefSources(store).filter(s=>s.kind==='calendar');
 assert.deepEqual(calendars.map(s=>s.label),['Fictional work']);
 const briefs=hermes.jobs().filter(j=>j.script===BRIEF_SCRIPT);
 assert.equal(briefs.length,1,'one brief routine');
 assert.deepEqual([briefs[0].schedule.expr,briefs[0].timezone,briefs[0].catch_up,briefs[0].deliver,briefs[0].workdir],['30 6 * * *','America/Sao_Paulo',true,'telegram',root]);
 assert.equal(hermes.jobs().filter(j=>j.script===BRIEF_COLLECT_SCRIPT).length,1,'its collection, half an hour before');
 assert.deepEqual(started,[briefs[0].id],'the first brief is written at once');
 assert.deepEqual(chosen,[bin],'the assistant it writes with is checked and kept once');
 assert.equal(readMoved(store).line,'none','a new brief gets no line about what is new');
 // The secret link stands in no command line, no printed line and no file of the mission control or of Hermes.
 assert.ok(!JSON.stringify(hermes.calls).includes(link)&&!printed.join('\n').includes(link));
 for(const file of everyFile(root))assert.ok(!fs.readFileSync(file,'latin1').includes(link),file+' carries the link');
 // Again, with the same answers: nothing is made, moved, saved or sent a second time.
 const before={jobs:hermes.jobs(),installation:store.get('settings','installation'),brief:store.get('settings','brief'),calls:hermes.calls.length};
 const again=[];
 assert.equal(await main(argv,deps({root,home,hermes,link,started,printed:again,chosen})),0);
 const after=new Store(root,{device:'server'});
 assert.deepEqual(changes(hermes.calls.slice(before.calls)),[],'no Hermes job is changed');
 assert.deepEqual(hermes.jobs(),before.jobs);
 assert.deepEqual(after.get('settings','installation'),before.installation);
 assert.deepEqual(after.get('settings','brief'),before.brief,'no second area or calendar, nothing saved again');
 assert.equal(started.length,1,'no second brief');
 assert.equal(chosen.length,1);
 assert.ok(again.some(line=>/already in your brief/.test(line)),again.join('\n'));
});

test('the calendar\'s address is taken from standard input only: on the command line it is refused and nothing is saved',async t=>{
 const {root,home,bin}=workspace(t),hermes=fakeHermes(home),link=secretLink();
 await assert.rejects(main(['--godspeed',root,'--hermes',bin,'--hour','07:00','--calendar',link],deps({root,home,hermes})),/standard input only/);
 assert.deepEqual(hermes.calls,[]);
 assert.equal(new Store(root,{device:'server'}).get('settings','installation')??null,null);
 // A wrong answer changes nothing either.
 await assert.rejects(main(['--godspeed',root,'--hermes',bin,'--hour','25:00'],deps({root,home,hermes})),/hour written like 07:00/);
 await assert.rejects(main(['--godspeed',root,'--hermes',bin,'--language','xx'],deps({root,home,hermes})),/cannot be written in "xx"/);
 assert.deepEqual(hermes.calls,[]);
});

test('a brief to Telegram is not written before Telegram is connected, and --send-now writes it then',async t=>{
 const {root,home,bin}=workspace(t),hermes=fakeHermes(home),started=[],printed=[];
 assert.equal(await main(['--godspeed',root,'--hermes',bin,'--hour','08:00','--deliver','telegram'],deps({root,home,hermes,started,printed})),0);
 assert.deepEqual(started,[]);assert.ok(printed.some(line=>/once Telegram is connected/.test(line)),printed.join('\n'));
 fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=fictional-token\n');
 assert.equal(await main(['--godspeed',root,'--send-now'],deps({root,home,hermes,started,printed})),0);
 assert.deepEqual(started,[hermes.jobs().find(j=>j.script===BRIEF_SCRIPT).id]);
});

test('an earlier installer\'s AI job "morning-brief" with Observed State in its prompt becomes the script brief at its own hour, delivery and pause, with Observed State on; a brief of the person\'s own stays',async t=>{
 const {root,home,bin}=workspace(t,{installation:{owner:'server',timezone:'Europe/Vienna',delivery:'notebook'}}),hermes=fakeHermes(home);
 const elsewhere=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-setup-other-'));t.after(()=>fs.rmSync(elsewhere,{recursive:true,force:true}));
 hermes.write([
  {id:'old1',name:'morning-brief',prompt:OLD_PROMPT,schedule:{kind:'cron',expr:'0 6 * * *'},schedule_display:'0 6 * * *',deliver:'telegram',workdir:root,enabled:false,state:'paused'},
  {id:'mine1',name:'morning-brief',prompt:'My own fictional brief.',schedule:{kind:'cron',expr:'0 5 * * *'},deliver:'telegram',workdir:elsewhere,enabled:true},
  {id:'mine2',name:'My fictional brief',prompt:'My own fictional brief here.',schedule:{kind:'cron',expr:'0 4 * * *'},deliver:'local',workdir:root,enabled:true},
 ]);
 const started=[];
 // The image's upgrade: the installer again, with nothing asked.
 assert.equal(await main(['--godspeed',root,'--hermes',bin,'--deliver','telegram','--again','docker compose exec godspeed godspeed-setup'],deps({root,home,hermes,started})),0);
 const jobs=hermes.jobs(),brief=jobs.find(j=>j.script===BRIEF_SCRIPT);
 assert.equal(brief.id,'old1','the legacy job keeps its ID');
 assert.deepEqual([brief.name,brief.schedule.expr,brief.timezone,brief.catch_up,brief.deliver,brief.enabled],['morning-brief','0 6 * * *','Europe/Vienna',true,'telegram',false]);
 assert.ok(jobs.some(j=>j.id==='mine1')&&jobs.some(j=>j.id==='mine2'),'a brief of their own, in another folder or by another name, stays');
 const store=new Store(root,{device:'server'});
 assert.equal(observedStateOn(store),true);
 assert.equal(store.get('settings','installation').language,'en','a brief without a language gets English');
 assert.deepEqual(started,[],'moving over writes no extra brief');
 assert.deepEqual([readMoved(store).had_brief,readMoved(store).line],[true,'due']);
});

test('a server an earlier installer set up, with no notebook record, keeps its brief at the hour Hermes kept time in; a notebook still owned by the old shared name "local" is taken over',async t=>{
 const env=deps=>{const out={...deps.env};delete out.HERMES_TIMEZONE;delete out.GODSPEED_DEVICE;return {...deps,env:out};};
 const old=[{id:'old1',name:'morning-brief',prompt:OLD_PROMPT,schedule:{kind:'cron',expr:'0 6 * * *'},deliver:'telegram',enabled:true}];
 // Plain server: Hermes keeps time in its config's zone, and there is no installation record.
 const plain=workspace(t),hermes=fakeHermes(plain.home);
 fs.writeFileSync(path.join(plain.home,'config.yaml'),'model:\n  default: fictional\ntimezone: "America/Chicago"\n');
 hermes.write(old.map(j=>({...j,workdir:plain.root})));
 assert.equal(await main(['--godspeed',plain.root,'--hermes',plain.bin,'--deliver','telegram','--again','fictional again'],env(deps({...plain,hermes}))),0);
 const brief=hermes.jobs().find(j=>j.script===BRIEF_SCRIPT);
 assert.deepEqual([brief.schedule.expr,brief.timezone],['0 6 * * *','America/Chicago']);
 // A notebook from before 6 October 2026: its routines belong to "local", which no machine is called now.
 const legacy=workspace(t,{installation:{owner:'local',timezone:'Europe/Madrid',delivery:'notebook'}}),again=fakeHermes(legacy.home),printed=[];
 again.write(old.map(j=>({...j,workdir:legacy.root})));
 assert.equal(await main(['--godspeed',legacy.root,'--hermes',legacy.bin,'--deliver','telegram','--again','fictional again'],env(deps({...legacy,hermes:again,printed}))),0);
 assert.ok(!printed.some(line=>/written on the computer named/.test(line)),printed.join('\n'));
 assert.notEqual(new Store(legacy.root).get('settings','installation').owner,'local');
 assert.deepEqual(again.jobs().filter(j=>j.script===BRIEF_SCRIPT).map(j=>[j.schedule.expr,j.timezone]),[['0 6 * * *','Europe/Madrid']]);
});

test('the first brief after the update carries the one calendar line, the second does not, and someone with a calendar gets none',async t=>{
 const old=[{id:'old1',name:'morning-brief',prompt:'Run the recipe in skills/morning-brief/SKILL.md.',schedule:{kind:'cron',expr:'0 7 * * *'},deliver:'telegram',workdir:null,enabled:true}];
 const updated=async({calendar=false,language='de'}={})=>{
  const w=workspace(t,{installation:{owner:'server',timezone:'Europe/Berlin',delivery:'notebook',language}}),hermes=fakeHermes(w.home);
  if(calendar)saveBriefSource(new Store(w.root,{device:'server'}),{id:'fictional-work',kind:'calendar',label:'Fictional work'});
  hermes.write(old.map(j=>({...j,workdir:w.root})));
  assert.equal(await main(['--godspeed',w.root,'--hermes',w.bin,'--again','docker compose exec godspeed godspeed-setup'],deps({...w,hermes})),0);
  return w;
 };
 const {root}=await updated();
 const day1=await briefOn(root,'2026-12-14T06:00:00Z',{late:{jobs:[]}});
 const first=day1.text.split('\n')[0];
 assert.match(first,/^Dein Morgenbriefing ist neu: .*geheime Adresse deines Kalenders\. Trag sie ein, indem du das einmal auf deinem Server ausführst: docker compose exec godspeed godspeed-setup$/);
 assert.match(day1.text,/Geh heute die erfundene Liste durch\./);
 assert.equal(sentBrief(root,day1.result.brief_day).text,day1.text,'the brief kept as sent carries the line too');
 const day2=await briefOn(root,'2026-12-15T06:00:00Z',{late:{jobs:[]}});
 assert.doesNotMatch(day2.text,/Morgenbriefing ist neu/);
 assert.equal(readMoved(new Store(root,{device:'server'})).line,'shown');
 // The chat's "today's brief" (no `late`) never takes the line away from the routine's brief.
 const {root:asked}=await updated({language:'en'});
 const chat=await briefOn(asked,'2026-12-14T06:00:00Z');
 assert.doesNotMatch(chat.text,/morning brief is new/);
 assert.equal(readMoved(new Store(asked,{device:'server'})).line,'due');
 // Someone whose brief reads a calendar already is told nothing.
 const {root:withCalendar}=await updated({calendar:true,language:'en'});
 assert.equal(readMoved(new Store(withCalendar,{device:'server'})).line,'none');
 const theirs=await briefOn(withCalendar,'2026-12-14T06:00:00Z',{late:{jobs:[]}});
 assert.doesNotMatch(theirs.text,/morning brief is new/);
});

// THE SERVER INSTALLER'S BRIEF BLOCK, in a shell with a stand-in Hermes and stand-in shared install
// code. Linux and Mac only: that is where the installer runs.
const STAND_IN_HERMES=`import fs from 'node:fs';import path from 'node:path';
const args=process.argv.slice(2),home=process.env.HERMES_HOME,file=path.join(home,'cron','jobs.json');
fs.appendFileSync(process.env.FAKE_CALLS,JSON.stringify(args)+'\\n');
const read=()=>{try{return JSON.parse(fs.readFileSync(file,'utf8')).jobs;}catch{return [];}},write=jobs=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({jobs},null,2));};
if(args[0]==='--version'){console.log('Hermes Agent v1.0.0 (fictional stand-in)');process.exit(0);}
if(args[0]==='cron'){
 const [,verb,...rest]=args,flag=n=>{const i=rest.indexOf(n);return i===-1?null:rest[i+1];},jobs=read();
 if(verb==='create')jobs.push({id:'job'+(jobs.length+1),name:flag('--name'),schedule:{kind:'cron',expr:rest[0]},script:flag('--script'),deliver:flag('--deliver'),workdir:flag('--workdir'),timezone:flag('--timezone'),catch_up:flag('--catch-up')==='on',enabled:true});
 if(verb==='edit'){const j=jobs.find(j=>j.id===rest[0]);if(flag('--deliver'))j.deliver=flag('--deliver');if(flag('--timezone'))j.timezone=flag('--timezone');if(flag('--schedule'))j.schedule={kind:'cron',expr:flag('--schedule')};if(flag('--script'))j.script=flag('--script');if(rest.includes('--no-agent'))j.no_agent=true;}
 write(jobs);
}
process.exit(0);
`;
test('the server installer\'s brief block makes the brief through brief-setup.mjs, never calls kb_cron_job and never switches cron.mirror_delivery on',{skip:process.platform==='win32'&&'the server installer runs in bash on Linux and Mac'},t=>{
 const {root,home}=workspace(t),tools=path.join(root,'.stand-ins');fs.mkdirSync(path.join(tools,'kit-bootstrap'),{recursive:true});
 fs.writeFileSync(path.join(root,'AGENTS.md'),'# A fictional mission control\n');
 // The brief writes with the assistant the folder was wired to already, so no check of it runs here.
 fs.mkdirSync(path.join(root,'.godspeed'),{recursive:true});
 fs.writeFileSync(path.join(root,'.godspeed','assistant.json'),JSON.stringify({verified:true,executable:path.join(tools,'hermes'),home}));
 const calls=path.join(tools,'calls.jsonl');fs.writeFileSync(calls,'');
 // Hermes runs with the assistant's own environment, not the test's, so the stand-in carries the path of its log.
 fs.writeFileSync(path.join(tools,'hermes.mjs'),STAND_IN_HERMES.replace('process.env.FAKE_CALLS',JSON.stringify(calls)));
 fs.writeFileSync(path.join(tools,'hermes'),'#!/bin/sh\nexec "'+process.execPath+'" "'+path.join(tools,'hermes.mjs')+'" "$@"\n',{mode:0o755});
 fs.writeFileSync(path.join(tools,'kit-bootstrap','lib.sh'),'kb_point_hermes_at_godspeed() { return 0; }\nkb_run_interactive() { "$@"; }\nkb_cron_job() { echo "[\\"kb_cron_job\\"]" >> "'+calls+'"; return 0; }\n');
 // The installer refuses root and asks for curl, git and xz before anything else; the suite also runs
 // inside the image, as root and without xz. Those checks are not what this test is about.
 fs.writeFileSync(path.join(tools,'id'),'#!/bin/sh\necho 1000\n',{mode:0o755});
 for(const tool of ['curl','git','xz'])if(spawnSync('sh',['-c','command -v '+tool]).status!==0)fs.writeFileSync(path.join(tools,tool),'#!/bin/sh\nexit 1\n',{mode:0o755});
 const r=spawnSync('bash',[INSTALL_HERMES],{encoding:'utf8',timeout:180000,env:{...process.env,
  PATH:[tools,path.dirname(process.execPath),process.env.PATH].join(path.delimiter),HOME:root,HERMES_HOME:home,GODSPEED:root,
  KB_BOOTSTRAP_DIR:path.join(tools,'kit-bootstrap'),KB_CONTAINER:'1',KB_CALLED_FROM_INSTALLER:'1',GODSPEED_DEVICE:'server',
  GODSPEED_CALENDAR_HOME:root,GODSPEED_CALENDULA_ARCHIVE:path.join(tools,'no-archive.tgz'),
  KB_KIT_DIR:'',KB_BRIEF_GMAIL:'',KB_BRIEF_CALENDAR:'',KB_SELF_URL:'',
  KB_MORNING_BRIEF:'yes',KB_BRIEF_HOUR:'08:30',KB_BRIEF_ZONE:'Asia/Tokyo',KB_BRIEF_LANGUAGE:'ja',KB_BRIEF_AREA:'Fictional robotics',KB_BRIEF_STAKE:'A fictional stake',KB_OBSERVED_STATE:'yes'}});
 assert.equal(r.status,0,r.stdout+r.stderr);
 const made=fs.readFileSync(calls,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
 assert.ok(!made.some(c=>c[0]==='kb_cron_job'),'kb_cron_job is never called');
 assert.ok(!made.some(c=>c[0]==='config'&&c.includes('cron.mirror_delivery')&&c.at(-1)==='true'),'cron.mirror_delivery is never switched on');
 const create=made.find(c=>c[0]==='cron'&&c[1]==='create'&&c.includes(BRIEF_SCRIPT));
 assert.ok(create,'the brief is made as the notebook\'s script brief: '+JSON.stringify(made));
 assert.deepEqual([create[2],create[create.indexOf('--timezone')+1],create[create.indexOf('--catch-up')+1]],['30 8 * * *','Asia/Tokyo','on']);
 assert.ok(made.some(c=>c[0]==='skills'&&c[1]==='install'),'Hermes\' feed reader is installed');
 const store=new Store(root,{device:'server'});
 assert.equal(store.get('settings','installation').language,'ja');
 assert.equal(observedStateOn(store),true);
 assert.deepEqual(briefAreas(store).map(a=>[a.name,a.stake]),[['Fictional robotics','A fictional stake']]);
 assert.match(r.stdout,/morning brief: set up/);
});

test('a first brief refused while setup\'s restart holds the lock is started again once the assistant is free',async t=>{
 const {startWhenFree}=await import('../core/brief-setup.mjs');
 let calls=0;
 const busy=()=>{calls++;if(calls<3)throw Error('The assistant is updating or another routine is already running');};
 assert.equal(await startWhenFree(busy,{every:5,tries:5}),true);
 assert.equal(calls,3,'two refusals, then it started');
 let other=0;
 assert.equal(await startWhenFree(()=>{other++;throw Error('Choose an existing Hermes task');},{every:5,tries:5}),false);
 assert.equal(other,1,'another refusal is not tried again');
 let always=0;
 assert.equal(await startWhenFree(()=>{always++;throw Error('The assistant is updating or another routine is already running');},{every:5,tries:4}),false);
 assert.equal(always,4,'it gives up after its tries');
});
