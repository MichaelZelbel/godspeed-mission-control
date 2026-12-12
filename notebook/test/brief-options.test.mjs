import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Store} from '../core/records/store.mjs';
import {QueryService,tables} from '../core/query.mjs';
import {Domains} from '../core/domains.mjs';
import {saveOptions,matchAnswer,recordAnswer,buttonText,newestOptions} from '../core/brief-options.mjs';

// A morning brief's options answered from Godspeed's own record (2.0.0-beta.44, #1455): the options are
// saved apart from the brief, a number or a button is matched against the newest brief only, and the
// chat AI gets the chosen option in Godspeed's words, never the brief.
const here=path.dirname(fileURLToPath(import.meta.url));
const python=['python3','python'].find(p=>spawnSync(p,['-c','print(1)'],{encoding:'utf8'}).stdout?.trim()==='1');
const workspace=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-options-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
const NOW=new Date('2026-12-10T07:30:00Z');
const OPTIONS=[
 {n:1,main:1,headline:'The fictional landlord wrote',text:'Reply to the fictional landlord about the heating and the rent'},
 {n:2,main:1,headline:'The fictional landlord wrote',text:'Call the landlord tomorrow'},
 {n:3,main:2,headline:'The fictional garden',text:'Water the fictional garden today.'}];
const brief=(root,over={})=>saveOptions(root,{day:'2026-12-10',language:'en',options:OPTIONS,...over},{now:NOW});
const file=(root,day)=>path.join(root,'.godspeed','brief-options',day+'.json');

test('saving writes the options of the brief to a private file of this computer',t=>{
 const root=workspace(t),saved=brief(root);
 const read=JSON.parse(fs.readFileSync(file(root,'2026-12-10'),'utf8'));
 assert.deepEqual(read,saved);
 assert.deepEqual(Object.keys(read).slice(0,5),['day','language','created_at','sent_at','hint']);
 assert.equal(read.created_at,NOW.toISOString());assert.equal(read.sent_at,null);
 assert.deepEqual(read.options.map(o=>o.n),[1,2,3]);
 assert.deepEqual(read.options.map(o=>o.main),[1,1,2]);
 assert.ok(read.options.every(o=>o.button.length<=40&&o.button.startsWith(o.n+': ')),'every option carries its button text, at most 40 characters');
 if(process.platform!=='win32')assert.equal(fs.statSync(file(root,'2026-12-10')).mode&0o777,0o600);
 assert.throws(()=>saveOptions(root,{day:'today',language:'en',options:OPTIONS}),/day/);
 assert.throws(()=>saveOptions(root,{day:'2026-12-10',language:'en',options:[]}),/option/);
 assert.throws(()=>saveOptions(root,{day:'2026-12-10',language:'en',options:[OPTIONS[0],OPTIONS[0]]}),/own whole number/);
});

test('files older than 30 days are deleted when a new one is saved',t=>{
 const root=workspace(t);
 for(const day of ['2026-11-09','2026-11-10','2026-11-11','2026-12-01'])saveOptions(root,{day,language:'en',options:OPTIONS},{now:new Date(day+'T07:00:00Z')});
 brief(root);
 const names=fs.readdirSync(path.dirname(file(root,'x'))).sort();
 // 2026-12-10 minus 30 days is 2026-11-10: that day is kept, the day before is not.
 assert.deepEqual(names,['2026-11-10.json','2026-11-11.json','2026-12-01.json','2026-12-10.json']);
});

test('a number of the options is an answer, in the forms people type it',t=>{
 const root=workspace(t);brief(root);
 const answer=text=>matchAnswer(text,{root,now:NOW,zone:'UTC'});
 for(const text of ['2','2.','(2)','#2','２',' 2 ','option 2','Option 2','option 2.','OPTION #2'])assert.equal(answer(text)?.option,2,JSON.stringify(text));
 const found=answer('2');
 assert.equal(found.day,'2026-12-10');assert.equal(found.via,'number');
 assert.equal(found.words,"I choose option 2 of this morning's brief: Call the landlord tomorrow.");
 assert.equal(answer('3').words,"I choose option 3 of this morning's brief: Water the fictional garden today.","a text that already ends in a full stop gets no second one");
});

test("'option 2' is the brief's language: German words for a German brief",t=>{
 const root=workspace(t);brief(root,{language:'de'});
 const answer=text=>matchAnswer(text,{root,now:NOW,zone:'UTC'});
 assert.equal(answer('Option 2').words,'Ich wähle Option 2 aus dem Briefing von heute Morgen: Call the landlord tomorrow.');
 assert.equal(answer('option 1').option,1);
 assert.equal(answer('2').option,2);
 assert.equal(JSON.parse(fs.readFileSync(file(root,'2026-12-10'),'utf8')).hint,'Tippe eine Option an oder schreibe ihre Nummer.');
});

test("the hint and the chat's message come in Japanese, Portuguese and German too",t=>{
 const root=workspace(t);
 const answer=text=>matchAnswer(text,{root,now:NOW,zone:'UTC'});
 brief(root,{language:'ja'});
 assert.equal(JSON.parse(fs.readFileSync(file(root,'2026-12-10'),'utf8')).hint,'選択肢をタップするか、番号を入力してください。');
 assert.equal(answer('オプション2').words,'今朝のブリーフィングのオプション2を選びます：Call the landlord tomorrow.');
 brief(root,{language:'pt'});
 assert.equal(JSON.parse(fs.readFileSync(file(root,'2026-12-10'),'utf8')).hint,'Toque numa opção ou digite o número dela.');
 assert.equal(answer('opção 3').words,'Escolho a opção 3 do resumo desta manhã: Water the fictional garden today.');
 brief(root,{language:'de'});
 assert.equal(JSON.parse(fs.readFileSync(file(root,'2026-12-10'),'utf8')).hint,'Tippe eine Option an oder schreibe ihre Nummer.');
 assert.equal(answer('Option 2').words,'Ich wähle Option 2 aus dem Briefing von heute Morgen: Call the landlord tomorrow.');
 assert.equal(matchAnswer('opção 3',{root:(brief(root,{language:'pt'}),root),now:new Date('2026-12-11T07:30:00Z'),zone:'UTC'}).words,'Escolho a opção 3 do resumo de ontem: Water the fictional garden today.');
});

test('a typed option is recognised in each of the 13 languages, and a number in other digits too',t=>{
 const typed={en:'option 2',es:'Opción 2',pt:'opção 2',fr:'Option 2',de:'Option 2',it:'opzione 2',nl:'Optie 2',hi:'विकल्प 2',ja:'オプション2',ko:'옵션 2',id:'opsi 2',tr:'seçenek 2',ar:'الخيار 2'};
 assert.equal(Object.keys(typed).length,13);
 for(const [language,text] of Object.entries(typed)){
  const root=workspace(t);brief(root,{language});
  const found=matchAnswer(text,{root,now:NOW,zone:'UTC'});
  assert.equal(found?.option,2,language+': '+text);assert.equal(found.via,'number');
  assert.ok(found.words.includes('Call the landlord tomorrow.'),language);
  assert.ok(!/[—–]/.test(found.words),language);
 }
 const extra={ja:['選択肢２','オプション#2'],ko:['선택지2'],hi:['२','विकल्प २'],ar:['٢','خيار ٢'],tr:['seçenek 2.'],es:['opcion 2']};
 for(const [language,list] of Object.entries(extra)){
  const root=workspace(t);brief(root,{language});
  for(const text of list)assert.equal(matchAnswer(text,{root,now:NOW,zone:'UTC'})?.option,2,language+': '+text);
 }
 const root=workspace(t);brief(root,{language:'ja'});
 for(const text of ['オプション','オプション 2 を見せて','option','2 options','opción 2'])assert.equal(matchAnswer(text,{root,now:NOW,zone:'UTC'}),null,text);
});

test("a keyboard button's exact text is an answer, and says it came by button",t=>{
 const root=workspace(t);brief(root);
 const button=newestOptions(root).options[0].button;
 assert.equal(button,buttonText(1,OPTIONS[0].text));
 assert.ok(button.length<=40);
 const found=matchAnswer(button,{root,now:NOW,zone:'UTC'});
 assert.equal(found.option,1);assert.equal(found.via,'button');
 assert.equal(matchAnswer(button+' please',{root,now:NOW,zone:'UTC'}),null);
 assert.equal(matchAnswer('1: Reply to somebody else',{root,now:NOW,zone:'UTC'}),null);
});

test('anything that is not only a number of the options is no answer',t=>{
 const root=workspace(t);brief(root);
 for(const text of ['2 apples','two','12','0','4','-2','2 3','option','option two','Call the landlord tomorrow','yes','Please do option 2','',null,undefined,'2'.repeat(90)])
  assert.equal(matchAnswer(text,{root,now:NOW,zone:'UTC'}),null,JSON.stringify(text));
 assert.equal(matchAnswer('2',{root:workspace(t),now:NOW}),null,'no brief saved at all');
});

test('a brief two days old, or replaced by a newer one, answers nothing',t=>{
 const root=workspace(t);brief(root);
 const at=day=>matchAnswer('2',{root,now:new Date(day+'T09:00:00Z'),zone:'UTC'});
 assert.equal(at('2026-12-10')?.option,2,'today');
 assert.match(at('2026-12-11').words,/yesterday's brief/,'yesterday, and it says so');
 assert.equal(at('2026-12-12'),null,'two days old');
 // The newest brief answers; a "2" never reaches back to an older one, even where the newer one has no option 2.
 saveOptions(root,{day:'2026-12-11',language:'en',options:[{n:1,main:1,headline:'The fictional plumber',text:'Book the fictional plumber'}]},{now:new Date('2026-12-11T07:00:00Z')});
 assert.equal(at('2026-12-11'),null,'the newer brief has one option; the older brief with its option 2 is replaced');
 assert.equal(matchAnswer('1',{root,now:new Date('2026-12-11T09:00:00Z'),zone:'UTC'}).day,'2026-12-11');
});

test('a brief is today in the installation\'s own time zone',t=>{
 const root=workspace(t);brief(root);
 // 23:30 UTC on 11 December is already 12 December in Berlin, where the 10th is two days back.
 const late=new Date('2026-12-11T23:30:00Z');
 assert.equal(matchAnswer('2',{root,now:late,zone:'UTC'})?.option,2);
 assert.equal(matchAnswer('2',{root,now:late,zone:'Europe/Berlin'}),null);
});

test('an answer is one synced record, and a later answer for the same main item replaces the first',t=>{
 const root=workspace(t),store=new Store(root);brief(root);
 assert.ok(tables.has('brief_answers'),'registered with the other records');
 const first=recordAnswer(store,{day:'2026-12-10',option:1,via:'button'},{now:new Date('2026-12-10T07:40:00Z')});
 assert.equal(store.list('brief_answers').length,1);
 assert.equal(first.option,1);assert.equal(first.via,'button');assert.equal(first.main,1);
 assert.equal(first.headline,'The fictional landlord wrote');assert.equal(first.option_text,OPTIONS[0].text);
 assert.equal(first.answered_at,'2026-12-10T07:40:00.000Z');
 assert.deepEqual(first.replaced,[]);
 const other=recordAnswer(store,{day:'2026-12-10',option:3,via:'number'});
 assert.equal(store.list('brief_answers').length,2,'another main item is another record');
 const second=recordAnswer(store,{day:'2026-12-10',option:2,via:'number'},{now:new Date('2026-12-10T07:45:00Z')});
 const all=store.list('brief_answers');
 assert.equal(all.length,2,'still one record per main item');
 const now=all.find(r=>r.id===first.id);
 assert.equal(second.id,first.id);assert.equal(now.option,2);assert.equal(now.via,'number');
 assert.deepEqual(now.replaced,[{option:1,answered_at:'2026-12-10T07:40:00.000Z',via:'button'}]);
 assert.notEqual(other.id,first.id);
 assert.throws(()=>recordAnswer(store,{day:'2026-12-10',option:9,via:'number'}),/no option 9/);
 assert.throws(()=>recordAnswer(store,{day:'2026-12-10',option:1,via:'voice'}),/button or number/);
 // The record holds the brief's own words for the item and the option, nothing else of the brief.
 const mine={};for(const k of ['answered_at','day','headline','main','option','option_text','replaced','via'])mine[k]=now[k];
 assert.deepEqual(mine,{answered_at:'2026-12-10T07:45:00.000Z',day:'2026-12-10',headline:'The fictional landlord wrote',main:1,option:2,option_text:'Call the landlord tomorrow',replaced:now.replaced,via:'number'});
});

test("the notebook's chat rewrites a matched number and leaves other messages unchanged",async t=>{
 const root=workspace(t),store=new Store(root),calls=[],domains=new Domains(new QueryService(store));
 domains.nativeAgent=async input=>{calls.push(input.message);return {reply:'ordinary'};};
 saveOptions(root,{day:new Date().toISOString().slice(0,10),language:'en',options:OPTIONS});
 const chat={conversation_id:'notebook:general'};
 await domains.invoke('conversation-chat',{...chat,message:'2',request_id:'a1'});
 await domains.invoke('conversation-chat',{...chat,message:'2 apples',request_id:'a2'});
 await domains.invoke('conversation-chat',{...chat,message:'What did item 3 mean?',request_id:'a3'});
 assert.deepEqual(calls,["I choose option 2 of this morning's brief: Call the landlord tomorrow.",'2 apples','What did item 3 mean?']);
 const answers=store.list('brief_answers');
 assert.equal(answers.length,1);assert.equal(answers[0].option,2);assert.equal(answers[0].via,'number');
 // A conversation that is not the notebook's own chat is not answered here.
 await domains.invoke('conversation-chat',{conversation_id:'someone-else',message:'1',request_id:'a4'});
 assert.equal(calls.at(-1),'1');assert.equal(store.list('brief_answers').length,1);
});

test('godspeed-brief-option match records the answer and prints Godspeed\'s words; any other message records nothing',t=>{
 const root=workspace(t);
 const day=new Date().toISOString().slice(0,10);saveOptions(root,{day,language:'en',options:OPTIONS});
 const script=fileURLToPath(new URL('../scripts/brief-option.mjs',import.meta.url));
 const run=input=>spawnSync(process.execPath,[script,'match','--godspeed',root],{input,encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:root,GODSPEED_SCHEDULED_RUN:''}});
 const none=run('hello there');
 assert.equal(none.status,0,none.stderr);assert.deepEqual(JSON.parse(none.stdout),{matched:false});
 assert.deepEqual(fs.readdirSync(root),['.godspeed'],'a message that is no answer never opens the record store');
 assert.equal(new Store(root).list('brief_answers').length,0);
 const hit=run('3');
 assert.equal(hit.status,0,hit.stderr);
 assert.deepEqual(JSON.parse(hit.stdout),{matched:true,day,option:3,words:"I choose option 3 of this morning's brief: Water the fictional garden today."});
 assert.equal(new Store(root).list('brief_answers')[0].option,3);
 assert.notEqual(run('3').status,undefined);
 assert.notEqual(spawnSync(process.execPath,[script,'match'],{input:'3',encoding:'utf8',env:{...process.env,GODSPEED_WORKSPACE:''}}).status,0,'without a folder it fails and records nothing');
});

test('godspeed-reply and the keyboard watcher: the dispatch handler and the option keyboard',{skip:python?false:'no python on this computer'},()=>{
 const result=spawnSync(python,['-I',path.join(here,'brief-options.test.py'),'-v'],{encoding:'utf8',timeout:120000,env:{...process.env,PYTHONIOENCODING:'utf-8',PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(result.status,0,(result.stdout||'')+(result.stderr||'')+(result.error?.message||''));
});
