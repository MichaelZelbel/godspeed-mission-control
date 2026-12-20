// THE MORNING BRIEF ROUTINE RUNS THE NOTEBOOK'S OWN BRIEFING (3 November 2026, #160).
import {sentNote,sentNotes} from './sent-brief.mjs';
import {sentBrief,sentFolder} from '../core/brief-sent.mjs';
//
// On every install the assistant runs the routines, and its Morning brief was the starter recipe, so
// the notebook's briefing (core/briefing.mjs: the Charm Challenge line word for word, a sentence that
// breaks a writing rule cut) never reached anyone. These tests hold the new path to that: the entry
// the routine's script runs (scripts/morning-brief.mjs) saves the notebook's briefing and gives its
// words to deliver, never sends the same words twice, and refuses without an AI; and the
// routine's own script (godspeed_routines.py, brief) prints those words, or fails in one sentence.
// Everything in here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,spawnSync,execFileSync} from 'node:child_process';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {addonCommand} from '../core/native-personal.mjs';
import {routineFiles} from '../core/starting-routines.mjs';
import {BRIEF_SCRIPT,BRIEF_COLLECT_SCRIPT,readNotebookRoutines} from '../core/notebook-routines.mjs';
import {NativeScheduler} from '../core/native-scheduler.mjs';
import {moveOver,readMoved} from '../core/brief-setup.mjs';
import {observedStateOn} from '../core/brief-items.mjs';
import {briefLanguage} from '../core/brief-language.mjs';
import {runMorningBrief as runMorningBriefScript} from '../scripts/morning-brief.mjs';
import {asDraft,jsonWriter} from './brief-draft.mjs';
import {startScript,startFile} from '../scripts/native-start-script.mjs';
// The stand-in writers below answer in free text; through jsonWriter they answer in the brief's JSON shape.
const runMorningBrief=options=>runMorningBriefScript(options?.provider?{...options,provider:jsonWriter(options.provider)}:options);

const python=process.env.GODSPEED_TEST_PYTHON||(process.platform==='win32'?'python':'python3');
const havePython=spawnSync(python,['--version']).status===0;
const OK='No fresh health observations are recorded. Review the fictional list today.';
const readerFails=(input,reason)=>input.check==='source-facts'?{passed:true,reason:'Fictional sources checked.'}:{passed:false,reason,rejection_scope:'non-source',rejected_source_ids:[]};
const verifies=input=>input.kind==='brief-verification'?{passed:true,reason:'Fictional sources checked.'}:null;

function workspace(t,{charm=false,rules=[]}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-routine-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'Europe/Berlin'});
 fs.mkdirSync(path.join(root,'profile'),{recursive:true});
 fs.writeFileSync(path.join(root,'profile','voice.md'),'# Voice\n\n```voice-rules\n'+rules.join('\n')+'\n```\n');
 if(charm)addonCommand(store,{addon:'charm',args:['start']});
 return {root,store};
}

test('the routine\'s entry saves the notebook\'s own briefing, with the Charm line, and gives its words',async t=>{
 process.env.GODSPEED_CHARM_NOW='2026-10-21T08:00:00Z';process.env.GODSPEED_NOW='2026-10-21T08:00:00Z';
 t.after(()=>{delete process.env.GODSPEED_CHARM_NOW;delete process.env.GODSPEED_NOW;});
 const {root}=workspace(t,{charm:true});let line=null;
 const provider=async input=>{const v=verifies(input);if(v)return v;line=input.context.charm_line;return OK+'\n\n'+input.context.charm_line;};
 const {text,result}=await runMorningBrief({root,provider});
 assert.ok(line&&/^Charm Challenge: day 1 of 21/.test(line),'the briefing was given the Charm line: '+line);
 assert.ok(text.split(/\r?\n/).includes(line),'the words to deliver carry it as a line of its own');
 const notes=sentNotes(new Store(root));
 assert.equal(notes.length,1);assert.equal(notes[0].brief_day,result.brief_day);assert.equal(notes[0].content.trim(),text);
 // Asked again the same day, the saved briefing is given back and the AI is not asked.
 const again=await runMorningBrief({root,provider:async()=>{throw Error('the AI must not be asked');}});
 assert.equal(again.text,text);
});

test('the routine\'s entry cuts a sentence that breaks a writing rule and delivers the rest',async t=>{
 const {root}=workspace(t,{rules:['BANNED-WORD: realm']});let writes=0;
 const provider=async input=>{const v=verifies(input);if(v)return v;writes++;return 'Your realm is open today. Review the fictional list today. A useful closing remains.';};
 const {text}=await runMorningBrief({root,provider});
 assert.equal(writes,2,'the one rewrite');
 assert.doesNotMatch(text,/realm/i);assert.match(text,/Review the fictional list today\./);
});

test('without an AI the routine\'s entry says so in one sentence',async t=>{
 const {root}=workspace(t);
 await assert.rejects(runMorningBrief({root,env:{GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json')}}),/no AI to write with: connect one in Settings/);
});

// WITH THE ORIGINAL ASSISTANT (#163). Where the assistant runs the routines, goals and work are its
// cards, and the notebook server reads them there; the routine's entry must read them the same way,
// and the repair item the briefing files for a left-out line must be in the notebook's work list,
// beside the cards. On candidate/2.0.0-beta.15 it was saved on disk and listed nowhere.
test('with the original assistant the routine\'s entry reads the goal cards, and its repair item is listed beside the work cards',async t=>{
 process.env.GODSPEED_CHARM_NOW='2026-10-21T08:00:00Z';process.env.GODSPEED_NOW='2026-10-21T08:00:00Z';
 t.after(()=>{delete process.env.GODSPEED_CHARM_NOW;delete process.env.GODSPEED_NOW;});
 const {root,store}=workspace(t,{charm:true,rules:['BANNED-WORD: Challenge']});
 fs.mkdirSync(path.join(root,'rules'),{recursive:true});
 const tools=fileURLToPath(new URL('../../tools/',import.meta.url)),cli=(file,...args)=>execFileSync(process.execPath,[path.join(tools,file),...args,'--godspeed',root],{cwd:root,env:{...process.env,GODSPEED_ROOT:root},encoding:'utf8'});
 cli('goals.js','file','--kind','outcome','--status','adopted','--id','garden','--title','Plant the fictional garden','--source','test','--date','2026-10-20');
 const work=cli('work.js','file','--what','Buy fictional seeds','--done-when','seeds.md lists them','--goal','garden','--source','test','--date','2026-10-20').split(':')[0];
 // A work item the notebook keeps that is not a repair stays out, as before.
 store.save('work_items',{id:'fictional-draft',kind:'draft',title:'A fictional draft',state:'verified'});
 const config=path.join(root,'assistant.json');fs.writeFileSync(config,JSON.stringify({verified:true,home:path.join(root,'.hermes')}));
 const env={GODSPEED_ORIGINAL_RUNTIME:'on',GODSPEED_ASSISTANT_CONFIG:config};let seen=null;
 const provider=async input=>{const v=verifies(input);if(v)return v;seen=input.context;return OK;};
 const {text}=await runMorningBrief({root,provider,env});
 assert.deepEqual(seen.goals.map(g=>g.title),['Plant the fictional garden'],'the briefing read the goal card, as the notebook server does');
 assert.ok(seen.work.some(w=>w.id===work),'and the work card');
 assert.equal(seen.charm_line,null,'the Charm line breaks the rule, so it is left out');
 assert.doesNotMatch(text,/Challenge/);
 // The notebook server's own list, with the original assistant.
 const query=new QueryService(new Store(root));query.nativeHermesHome=path.join(root,'.hermes');
 const listed=query.rows('work_items'),repairs=listed.filter(w=>w.kind==='repair');
 assert.equal(repairs.length,1,'the repair item is in the work list: '+JSON.stringify(listed.map(w=>w.id)));
 assert.equal(repairs[0].line_name,'the Charm Challenge line');assert.match(repairs[0].error,/Challenge/);
 assert.ok(listed.some(w=>w.id===work),'beside the work card');
 assert.ok(!listed.some(w=>w.id==='fictional-draft'),'a kept item that is not a repair is not listed');
 assert.equal(listed.filter(w=>w.id===work).length,1,'and each card once');
 // Without the original assistant the entry reads the notebook's own records, as before.
 seen=null;process.env.GODSPEED_CHARM_NOW='2026-10-22T08:00:00Z';process.env.GODSPEED_NOW='2026-10-22T08:00:00Z';
 await runMorningBrief({root,provider:async input=>{const v=verifies(input);if(v)return v;seen=input.context;return OK+' Fictional second day.';},env:{GODSPEED_ASSISTANT_CONFIG:config},now:new Date('2026-10-22T08:00:00Z')});
 assert.deepEqual(seen.goals,[],'no goal records were kept, only the card');
 // With the original assistant but none connected, the server would not start; the briefing
 // refuses in one sentence rather than write without the cards.
 fs.writeFileSync(config,JSON.stringify({verified:false,home:path.join(root,'.hermes')}));
 const third=new Date('2026-10-23T08:00:00Z');
 await assert.rejects(runMorningBrief({root,provider,env,now:third}),/cannot read your goals and work: the assistant this notebook runs with is not connected/);
 await assert.rejects(runMorningBrief({root,provider,now:third,env:{...env,GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json')}}),/not connected/);
});

// THE RUNTIME IS THE INSTALLATION'S (8 December 2026). Hermes runs the Morning brief routine, and the
// chat's godspeed-brief, from its own environment, which carries none of the notebook's settings: on a
// real server the routine's brief read four leftover goal records instead of the owner's thirteen goal
// cards, and named a leftover test goal to the owner. The installer keeps the notebook's settings in
// .godspeed/integrated-runtime/start.mjs, and the brief reads its runtime there when not told.
function installerMade(t){
 const {root,store}=workspace(t);
 fs.mkdirSync(path.join(root,'rules'),{recursive:true});
 const tools=fileURLToPath(new URL('../../tools/',import.meta.url));
 execFileSync(process.execPath,[path.join(tools,'goals.js'),'file','--kind','outcome','--status','adopted','--id','garden','--title','Plant the fictional garden','--source','test','--date','2026-10-20','--godspeed',root],{cwd:root,env:{...process.env,GODSPEED_ROOT:root},encoding:'utf8'});
 store.save('goals',{title:'Fictional software acceptance: a leftover test goal',status:'adopted'});
 fs.writeFileSync(path.join(store.state,'assistant.json'),JSON.stringify({verified:true,home:path.join(root,'.hermes')}));
 fs.mkdirSync(path.dirname(startFile(root)),{recursive:true});
 fs.writeFileSync(startFile(root),startScript({node:process.execPath,supervise:path.join(root,'fictional-supervise.mjs'),env:{GODSPEED_WORKSPACE:root,GODSPEED_ORIGINAL_RUNTIME:'on',GODSPEED_PORT:'47831'}}));
 return root;
}
const withoutRuntime=()=>{const env={...process.env};delete env.GODSPEED_ORIGINAL_RUNTIME;return env;};

test('on an installation made by the installer, the routine\'s entry reads the goal cards without being told the runtime',async t=>{
 process.env.GODSPEED_NOW='2026-10-21T08:00:00Z';t.after(()=>{delete process.env.GODSPEED_NOW;});
 const root=installerMade(t);let seen=null;
 const provider=async input=>{const v=verifies(input);if(v)return v;seen=input.context;return OK;};
 await runMorningBrief({root,provider,env:withoutRuntime(),now:new Date('2026-10-21T08:00:00Z')});
 assert.deepEqual(seen.goals.map(g=>g.title),['Plant the fictional garden'],'the goal card, as the notebook server reads it, and no leftover record');
 // A caller that names the runtime is followed.
 seen=null;
 await runMorningBrief({root,provider:async input=>{const v=verifies(input);if(v)return v;seen=input.context;return OK+' Fictional second day.';},env:{...withoutRuntime(),GODSPEED_ORIGINAL_RUNTIME:'off'},now:new Date('2026-10-22T08:00:00Z')});
 assert.deepEqual(seen.goals.map(g=>g.title),['Fictional software acceptance: a leftover test goal']);
});

test('the Morning brief routine, as Hermes runs it, reads the goal cards on an installation made by the installer',{skip:!havePython&&'no Python here'},async t=>{
 const root=installerMade(t),home=path.join(root,'.hermes'),seen=[];
 const server=http.createServer((request,response)=>{let body='';request.on('data',c=>body+=c);request.on('end',()=>{
  const input=JSON.parse(JSON.parse(body).messages[1].content),answer=verifies(input);if(!answer)seen.push(input.context.goals.map(g=>g.title));
  response.setHeader('Content-Type','application/json');response.end(JSON.stringify({choices:[{message:{content:answer?JSON.stringify(answer):asDraft(OK)}}]}));
 });});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 fs.writeFileSync(path.join(root,'.godspeed','provider.json'),JSON.stringify({url:`http://127.0.0.1:${server.address().port}/v1/chat/completions`,key:'made-up',model:'made-up'}));
 const files=routineFiles({root,home,state:path.join(root,'.godspeed'),timezone:'Europe/Berlin'});
 fs.mkdirSync(path.join(home,'scripts'),{recursive:true});for(const [name,text] of Object.entries(files))fs.writeFileSync(path.join(home,'scripts',name),text);
 const child=spawn(python,[path.join(home,'scripts',BRIEF_SCRIPT)],{cwd:path.join(home,'scripts'),env:{...withoutRuntime(),PYTHONIOENCODING:'utf-8'}});
 let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);
 const status=await new Promise(resolve=>child.on('close',resolve));
 assert.equal(status,0,stderr);assert.match(stdout,/Review the fictional list today\./);
 assert.ok(seen.length>0,'the brief was written');
 for(const goals of seen)assert.deepEqual(goals,['Plant the fictional garden'],'every draft read the goal card, never the leftover record');
});

// The routine's own script, as Hermes runs it: its Python, and the entry above replaced by a stand-in.
function scripts(t,entry,{telegram=false,config={}}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-script-')),home=path.join(root,'.hermes'),state=path.join(root,'.godspeed');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const files=routineFiles({root,home,state,timezone:'Europe/Berlin'}),stub=path.join(root,'stand-in-brief.mjs');
 fs.writeFileSync(stub,entry);
 files['godspeed-routines.json']=JSON.stringify({...JSON.parse(files['godspeed-routines.json']),brief:stub,...config});
 fs.mkdirSync(path.join(home,'scripts'),{recursive:true});if(telegram)fs.writeFileSync(path.join(home,'.env'),'TELEGRAM_BOT_TOKEN=123:abc\n');for(const [name,text] of Object.entries(files))fs.writeFileSync(path.join(home,'scripts',name),text);
 return {...spawnSync(python,[path.join(home,'scripts',BRIEF_SCRIPT)],{cwd:path.join(home,'scripts'),encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'},timeout:120000}),root};
}

test('the Morning brief routine\'s script prints the briefing for Hermes to deliver',{skip:!havePython&&'no Python here'},t=>{
 const run=scripts(t,"if(!process.env.GODSPEED_WORKSPACE)process.exit(3);process.stdout.write('Your morning briefing, made up.\\n\\nCharm Challenge: day 1 of 21.\\n');");
 assert.equal(run.status,0,run.stderr);
 assert.equal(run.stdout.trim(),'Your morning briefing, made up.\n\nCharm Challenge: day 1 of 21.'.replace(/\n/g,process.platform==='win32'?'\r\n':'\n').replace(/\r\n/g,'\n'));
 const silent=scripts(t,'process.exit(0);');
 assert.equal(silent.status,0,silent.stderr);assert.equal(silent.stdout,'','nothing printed is Hermes\' silence');
 assert.equal(fs.existsSync(path.join(silent.root,'notebook','_system','conversation_messages')),false,'and nothing is recorded');
 assert.equal(fs.existsSync(path.join(run.root,'notebook','_system','conversation_messages')),false,'the briefing is printed for delivery and never recorded as a synced message');
});

test('a briefing sent to Telegram is never recorded as a synced chat message: it stays on this computer',{skip:!havePython&&'no Python here'},t=>{
 const run=scripts(t,"process.stdout.write('Your morning briefing, made up.\\n');",{telegram:true});
 assert.equal(run.status,0,run.stderr);
 assert.equal(fs.existsSync(path.join(run.root,'notebook','_system','conversation_messages')),false,'no message holds the briefing');
});

// Since 2.0.0-beta.44 (ticket 17, #1465) a brief that could not be written tells the person in one sentence
// with its fix, which Hermes delivers, and the run is kept as failed for Settings, Routines
// (brief-failures.test.mjs and .py hold the rest). The error's own line stays on stderr, for the run's log.
test('a briefing that could not be written tells the person in one sentence, and the run is kept as failed',{skip:!havePython&&'no Python here'},t=>{
 const run=scripts(t,"console.error('The morning brief has no AI to write with: connect one in Settings, Your AI.');process.exit(1);");
 assert.equal(run.status,0,run.stderr);
 assert.equal(run.stdout.trim(),"This morning's brief could not be written. Ask me for today's brief to try again; if it fails again, look at Settings, Routines.");
 assert.match(run.stderr,/The morning brief has no AI to write with/);
 const status=JSON.parse(fs.readFileSync(path.join(run.root,'.hermes','godspeed-routines-status.json'),'utf8'));
 assert.equal(status.brief.failed,run.stdout.trim());
});

// "TODAY'S BRIEF" IN THE CHAT (#193). The chat runs `godspeed-brief` (morning-brief.mjs --today): the
// morning's own note when it is saved, else the briefing once; never a second note.
const briefNotes=root=>sentNotes(new Store(root));

test('asked for in the chat, a saved briefing of today is printed unchanged and nothing is written',async t=>{
 const {root}=workspace(t);
 const provider=async input=>verifies(input)||OK;
 const {text}=await runMorningBrief({root,provider});
 const before=JSON.stringify(briefNotes(root));
 const asked=await runMorningBrief({root,provider:async()=>{throw Error('the AI must not be asked');}});
 assert.equal(asked.text,text);assert.equal(JSON.stringify(briefNotes(root)),before);
});

test('asking in chat returns the saved factual fallback exactly once',async t=>{
 const {root,store}=workspace(t);store.save('goals',{title:'Prepare a fictional guide',status:'adopted'});
 const provider=async input=>input.kind==='brief-verification'?readerFails(input,'No actionable next step'):'Unsupported private outcome.';
 const first=await runMorningBrief({root,provider});
 assert.equal(first.result.fallback,true);assert.equal(briefNotes(root).length,1);
 const again=await runMorningBrief({root,provider:async()=>{throw Error('the AI must not be asked');}});
 assert.equal(again.text,first.text);assert.equal(briefNotes(root).length,1);
});

test('the scheduled CLI keeps useful incomplete brief text and declines its sticker, including after recovery',async t=>{
 const {root,store}=workspace(t),day='2026-12-20';
 store.save('goals',{title:'Prepare a fictional guide',status:'adopted'});
 const server=http.createServer((request,response)=>{let body='';request.on('data',c=>body+=c);request.on('end',()=>{
  const input=JSON.parse(JSON.parse(body).messages[1].content);
  const answer=input.kind==='brief-verification'
   ? JSON.stringify(readerFails(input,'No actionable next step'))
   : asDraft('Unsupported private outcome.');
  response.setHeader('Content-Type','application/json');
  response.end(JSON.stringify({choices:[{message:{content:answer}}]}));
 });});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 fs.writeFileSync(path.join(store.state,'provider.json'),JSON.stringify({url:`http://127.0.0.1:${server.address().port}/v1/chat/completions`,key:'made-up',model:'made-up'}));
 const script=fileURLToPath(new URL('../scripts/morning-brief.mjs',import.meta.url));
 const run=(...args)=>new Promise(resolve=>{
  const child=spawn(process.execPath,[script,'--godspeed',root,...args],{env:{...withoutRuntime(),GODSPEED_NOW:day+'T08:30:00Z'}});
  let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);
  child.on('close',status=>resolve({status,stdout,stderr}));
 });
 const first=await run('--routine-status'),saved=sentBrief(root,day);
 assert.equal(first.status,4,first.stderr);
 assert.equal(saved.fallback,true);
 assert.equal(first.stdout,saved.text+'\n');
 for(const [args,expected,prints] of [[['--routine-status','--failed','timeout'],4,true],[['--failed','timeout'],0,true],[['--today'],0,true],[['--routine-status'],0,false],[[],0,false]]){
  const result=await run(...args);
  assert.equal(result.status,expected,result.stderr);
  assert.equal(result.stdout,prints?first.stdout:'');
 }
 // An install updated after it saved a fallback still has the repair item that identifies it.
 const {fallback,...previousFormat}=saved;
 fs.writeFileSync(path.join(sentFolder(root),day+'.json'),JSON.stringify(previousFormat));
 const older=await run('--routine-status','--failed','timeout');
 assert.equal(older.status,4,older.stderr);
 assert.equal(older.stdout,first.stdout);
 const useful='On your calendar today: 10:00 Fictional review.\n\nNext: Ask Godspeed to work on Prepare a fictional guide.';
 for(const [news_incomplete,expected] of [[true,4],[false,0]]){
  fs.writeFileSync(path.join(sentFolder(root),day+'.json'),JSON.stringify({
   ...previousFormat,text:useful,fallback:false,news_incomplete
  }));
  const recovered=await run('--routine-status','--failed','timeout');
  assert.equal(recovered.status,expected,recovered.stderr);
  assert.equal(recovered.stdout,useful+'\n');
 }
});

test('a saved briefing keeps its boundary whitespace when asked for in the chat',async t=>{
 const {root}=workspace(t);
 const provider=async input=>verifies(input)||OK;
 await runMorningBrief({root,provider});
 const store=new Store(root),note=briefNotes(root)[0],content='\n  '+note.content+'  \n\n';
 {const file=path.join(sentFolder(root),note.brief_day+'.json');const day=JSON.parse(fs.readFileSync(file,'utf8'));day.text=content;fs.writeFileSync(file,JSON.stringify(day));}
 const asked=await runMorningBrief({root,provider:async()=>{throw Error('the AI must not be asked');}});
 assert.equal(asked.text,content);
});

test('asked for in the chat with none saved, the briefing is saved once, and asking again saves no second note',async t=>{
 const {root}=workspace(t);let writes=0;
 const provider=async input=>verifies(input)||(writes++,OK);
 const first=await runMorningBrief({root,provider});
 assert.equal(briefNotes(root).length,1);
 const again=await runMorningBrief({root,provider});
 assert.equal(again.text,first.text);assert.equal(briefNotes(root).length,1);assert.equal(writes,1);
});

test('a briefing saved on an earlier day is not today\'s, and the same words may open the next day',async t=>{
 const {root}=workspace(t);
 const provider=async input=>verifies(input)||OK;
 const first=await runMorningBrief({root,provider});
 const tomorrow=new Date(Date.now()+2*86400000);
 const next=await runMorningBrief({root,provider,now:tomorrow});
 assert.equal(next.text,first.text);assert.equal(briefNotes(root).length,2,'two notes, one for each day');
});

test('the recipe names the command first and keeps hand-writing only as the fallback without it',()=>{
 const recipe=fs.readFileSync(fileURLToPath(new URL('../../starter-godspeed/skills/morning-brief/SKILL.md',import.meta.url)),'utf8');
 const command=recipe.indexOf('godspeed-brief'),fallback=recipe.indexOf('## The fallback'),write=recipe.indexOf('## What to write');
 assert.ok(command>0&&command<fallback&&fallback<write,'the command comes before the fallback, which comes before the writing part');
 assert.match(recipe,/where `godspeed-brief` does not exist/);
 assert.match(recipe,/Save a new file as `brief\/YYYY-MM-DD\.md`/,'a mission control without the command is still told what to write');
 assert.match(recipe,/Never write\s+`brief\/YYYY-MM-DD\.md` by hand for "today's brief"/);
});

test('the routine after the chat prints nothing for the briefing the chat showed, and saves no second one',async t=>{
 const {root}=workspace(t);let n=0;
 const provider=async input=>verifies(input)||(n++,OK);
 const chat=await runMorningBrief({root,provider});
 const script=fileURLToPath(new URL('../scripts/morning-brief.mjs',import.meta.url));
 const run=(...args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root}});
 const routine=run();
 assert.equal(routine.status,0,routine.stderr);assert.equal(routine.stdout,'','the routine says nothing for a briefing already saved');
 assert.equal(briefNotes(root).length,1);assert.equal(n,1,'one AI draft');
 assert.equal(run('--today').stdout,chat.text+'\n','the chat still gets the saved note');
});

test('the recipe has the one-sentence answer for a briefing the notebook keeps silent',()=>{
 const recipe=fs.readFileSync(fileURLToPath(new URL('../../starter-godspeed/skills/morning-brief/SKILL.md',import.meta.url)),'utf8');
 assert.match(recipe,/prints nothing and succeeds[^]*?say in one\s+sentence that there is no briefing today/);
});

// The person's day is the installation's (Europe/Berlin here), not UTC, and a briefing keeps the day
// it was asked for even when it is committed after local midnight.
const save=(store,fields)=>store.save('notes',{title:'Your morning briefing',content:'MADE-UP',source_app:'morning-brief',...fields});
const seen=(root,at)=>runMorningBrief({root,provider:async()=>{throw Error('asked');},now:new Date(at)}).then(r=>r.text,e=>e.message);

test('a saved briefing without a day belongs to the installation\'s day, not the UTC day',async t=>{
 const {root,store}=workspace(t);
 save(store,{created_at:'2026-11-04T22:30:00Z'});
 assert.equal(await seen(root,'2026-11-04T22:50:00Z'),'MADE-UP','23:30 in Berlin is still 4 November');
 assert.equal(await seen(root,'2026-11-04T23:10:00Z'),'asked','5 November in Berlin has none');
 assert.equal(await seen(root,'2026-11-04T10:00:00Z'),'MADE-UP','same Berlin day, earlier');
 const late=workspace(t);
 save(late.store,{created_at:'2026-11-04T23:30:00Z'});
 assert.equal(await seen(late.root,'2026-11-04T12:00:00Z'),'asked','00:30 on 5 November is not 4 November');
 assert.equal(await seen(late.root,'2026-11-05T12:00:00Z'),'MADE-UP');
});

test('a briefing asked for before local midnight and committed after it stays that day\'s',async t=>{
 const {root}=workspace(t);
 const provider=async input=>verifies(input)||OK;
 const asked=new Date('2026-11-04T22:45:00Z');
 await runMorningBrief({root,provider,now:asked});
 const [note]=briefNotes(root);
 assert.equal(note.brief_day,'2026-11-04');
 // Its commit time lands after midnight in Berlin; the next day's request must still run its own.
 {const file=path.join(sentFolder(root),'2026-11-04.json');const day=JSON.parse(fs.readFileSync(file,'utf8'));day.created_at='2026-11-04T23:30:00Z';fs.writeFileSync(file,JSON.stringify(day));}
 assert.equal(await seen(root,'2026-11-04T23:50:00Z'),'asked','5 November does not take 4 November\'s note');
 assert.equal((await runMorningBrief({root,provider:async()=>{throw Error('asked');},now:new Date('2026-11-04T22:55:00Z')})).text,note.content.trim());
});

for(const [name,fields] of [['hidden',{ai_visibility:'hidden'}],['sensitive',{is_sensitive:true}]])
 test(`a ${name} briefing of today is not given to the assistant, and no second one is written`,async t=>{
  const {root,store}=workspace(t);
  save(store,{content:'PRIVATE',brief_day:'2026-11-04',created_at:'2026-11-04T08:00:00Z',...fields});
  const r=await runMorningBrief({root,provider:async()=>{throw Error('the AI must not be asked');},now:new Date('2026-11-04T09:00:00Z')});
  assert.equal(r.text,'');assert.equal(new QueryService(new Store(root)).rows('notes').filter(n=>n.source_app==='morning-brief').length,1);assert.equal(sentNotes(new Store(root)).length,0,'the legacy note stands; no day file was written');
 });

// #418: one reminder whose self check names a connection the daily check does not list stopped the
// whole briefing, because the reminders' check failed on it before a word was written.
function unknownConnectionReminder(t){
 const {root}=workspace(t);
 const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin'}).format(new Date());
 const shift=n=>new Date(Date.parse(day+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
 const reminder=(slug,title,arg)=>fs.writeFileSync(path.join(root,'due',slug+'.md'),`TITLE: ${title}\nDONE-WHEN: works\nCOST-IF-MISSED: none\nSELF-CHECK: connection-ok\nSELF-CHECK-ARG: ${arg}\nREPEATS: no\n\n## Windows\n\nSTRIP: ${shift(-5)} ${shift(20)}\n`);
 fs.mkdirSync(path.join(root,'due'),{recursive:true});fs.mkdirSync(path.join(root,'.godspeed'),{recursive:true});
 reminder('reconnect-slack','Reconnect Slack','Slack');reminder('reconnect-telegram','Reconnect Telegram','telegram');
 fs.writeFileSync(path.join(root,'.godspeed','connection-check.json'),JSON.stringify({day,connections:{telegram:{set_up:true,ok:true}}}));
 return root;
}
const briefCount=root=>sentNotes(new Store(root)).length;
const telegramReminder=root=>new QueryService(new Store(root)).rows('deadlines').find(d=>d.native_slug==='reconnect-telegram')?.status;

test('one reminder whose self check names an unknown connection does not stop the briefing, and is said once',async t=>{
 const root=unknownConnectionReminder(t);
 const {text,notices}=await runMorningBrief({root,provider:async input=>verifies(input)||OK});
 assert.ok(text,'a briefing was written');
 assert.equal(briefCount(root),1);
 assert.equal(notices.length,1);assert.match(notices[0],/^due\/reconnect-slack\.md: self check skipped: .*"Slack"/);
 assert.equal(telegramReminder(root),'closed','the other reminder closed itself as before');
});

// The entry as godspeed-brief runs it: the skip is said on stderr, once, and stdout (what Hermes
// delivers to the person) carries only the briefing.
test('godspeed-brief says a skipped self check once on stderr and delivers only the briefing',async t=>{
 const root=unknownConnectionReminder(t);
 const server=http.createServer((request,response)=>{let body='';request.on('data',c=>body+=c);request.on('end',()=>{
  const input=JSON.parse(JSON.parse(body).messages[1].content),answer=verifies(input);
  response.setHeader('Content-Type','application/json');response.end(JSON.stringify({choices:[{message:{content:answer?JSON.stringify(answer):asDraft(OK)}}]}));
 });});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 fs.writeFileSync(path.join(root,'.godspeed','provider.json'),JSON.stringify({url:`http://127.0.0.1:${server.address().port}/v1/chat/completions`,key:'made-up',model:'made-up'}));
 const script=fileURLToPath(new URL('../scripts/morning-brief.mjs',import.meta.url));
 // Node 22 prints its own ExperimentalWarning for node:sqlite on stderr; only that one is turned off,
 // so the line count below still counts everything the brief itself says there.
 const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning',script,'--today','--godspeed',root],{env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_ASSISTANT_CONFIG:path.join(root,'none.json')}});
 let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);
 const status=await new Promise(resolve=>child.on('close',resolve));
 assert.equal(status,0,stderr);
 assert.match(stdout,/Review the fictional list today\./);assert.doesNotMatch(stdout,/skipped/);
 const lines=stderr.split(/\r?\n/).filter(Boolean);
 assert.equal(lines.length,1,stderr);assert.match(lines[0],/^due\/reconnect-slack\.md: self check skipped: .*"Slack"/);
 assert.equal(briefCount(root),1);assert.equal(telegramReminder(root),'closed');
});

// THE SERVER INSTALLER'S AI BRIEF, ON THE NOTEBOOK'S NEXT TICK (2.0.0-beta.44, ticket 19, #1467).
// Earlier server installers made the brief as an AI job, "morning-brief", with a prompt; the one that
// asked for Observed State put "mc-observed-state" in it. The tick (moveOver, then followBrief) makes
// it the notebook's script brief at its own rhythm and delivery, in the installation's zone and with
// catch-up, turns Observed State's setting on, and leaves a brief of the person's own alone: one in
// another folder, and one that is a script of its own. Hermes is a stand-in keeping jobs.json.
function hermesStandIn(home){
 const file=path.join(home,'cron','jobs.json'),calls=[];
 const read=()=>{try{return JSON.parse(fs.readFileSync(file,'utf8')).jobs;}catch{return [];}};
 const write=jobs=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({jobs},null,2));};
 const run=async(exe,args)=>{
  calls.push(args);if(args[0]!=='cron')return {code:0,stdout:''};
  const [,verb,...rest]=args,flag=name=>{const i=rest.indexOf(name);return i===-1?null:rest[i+1];},jobs=read();
  if(verb==='create')jobs.push({id:'made'+(jobs.length+1),name:flag('--name'),schedule:{kind:'cron',expr:rest[0]},schedule_display:rest[0],script:flag('--script'),no_agent:true,deliver:flag('--deliver'),workdir:flag('--workdir'),timezone:flag('--timezone'),catch_up:flag('--catch-up')==='on',enabled:true});
  else if(verb==='edit'){
   const job=jobs.find(j=>j.id===rest[0]);
   if(flag('--schedule'))job.schedule={kind:'cron',expr:flag('--schedule')};if(flag('--deliver'))job.deliver=flag('--deliver');
   if(flag('--timezone'))job.timezone=flag('--timezone');if(flag('--catch-up'))job.catch_up=flag('--catch-up')==='on';
   if(flag('--script'))job.script=flag('--script');if(rest.includes('--no-agent'))job.no_agent=true;
  }
  else if(verb==='pause'||verb==='resume')jobs.find(j=>j.id===rest[0]).enabled=verb==='resume';
  else if(verb==='remove'){write(jobs.filter(j=>j.id!==rest[0]));return {code:0,stdout:''};}
  write(jobs);return {code:0,stdout:''};
 };
 return {run,calls,read,write};
}
test('the notebook\'s tick makes an earlier server installer\'s AI brief the script brief at its own rhythm and delivery, with Observed State on, and leaves the person\'s own briefs alone',async t=>{
 const {root,store}=workspace(t),home=path.join(root,'.hermes-home'),other=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-routine-other-'));
 t.after(()=>fs.rmSync(other,{recursive:true,force:true}));
 const device=new Store(root).device;store.save('settings',{id:'installation',owner:device,timezone:'Europe/Berlin',delivery:'notebook'});
 const hermes=hermesStandIn(home);
 hermes.write([
  {id:'server1',name:'morning-brief',prompt:'Run the recipe in skills/morning-brief/SKILL.md, then run mc-observed-state --append on today\'s brief file.',schedule:{kind:'cron',expr:'15 7 * * 1-5'},schedule_display:'15 7 * * 1-5',deliver:'telegram',workdir:root,enabled:true},
  {id:'own1',name:'morning-brief',prompt:'A fictional brief of my own.',schedule:{kind:'cron',expr:'0 5 * * *'},deliver:'telegram',workdir:other,enabled:true},
  {id:'own2',name:'morning-brief',script:'my-fictional-brief.py',schedule:{kind:'cron',expr:'0 4 * * *'},deliver:'local',workdir:root,enabled:true},
 ]);
 const scheduler=new NativeScheduler(store,{home,executable:'hermes',device,run:hermes.run});
 await moveOver({store,scheduler});
 const jobs=hermes.read(),brief=jobs.find(j=>j.script===BRIEF_SCRIPT);
 assert.equal(brief.id,'server1','the legacy job keeps its ID');
 assert.deepEqual([brief.name,brief.schedule.expr,brief.deliver,brief.enabled],['morning-brief','15 7 * * 1-5','telegram',true]);
 assert.deepEqual(jobs.filter(j=>j.id.startsWith('own')).map(j=>j.id),['own1','own2'],'the person\'s own briefs stay');
 assert.equal(jobs.filter(j=>j.script===BRIEF_COLLECT_SCRIPT).length,1,'its collection, half an hour before');
 assert.ok(readNotebookRoutines(store).jobs.some(e=>e.id===brief.id),'the notebook knows the new brief as its own');
 assert.equal(observedStateOn(store),true);
 assert.equal(briefLanguage(store),'en');
 assert.equal(readMoved(store).line,'due','its first brief says what is new and asks for the calendar');
 // The next tick changes nothing.
 const before=hermes.calls.length;
 await moveOver({store,scheduler});
 assert.deepEqual(hermes.calls.slice(before).filter(c=>c[0]==='cron'&&['create','edit','pause','resume','remove'].includes(c[1])),[]);
});
