import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {dueCommand} from '../core/native-due.mjs';
import {composeNowNote,fitSection,buildNowNote,refreshNowNote,saveNowNote,readNowNote,readNowCalendar,calendarFile,MAX_CHARS,NOW_NOTE_TYPE} from '../core/now-note.mjs';
import {run as runScript} from '../scripts/now-note.mjs';

// Invented deadlines, goals, events and day logs only. The days are counted from today (UTC), the
// clock mc-due counts by in a notebook with no zone set.
const fixture=()=>new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-now-note-')));
const today=()=>new Date().toISOString().slice(0,10);
const dayFrom=n=>new Date(Date.parse(today()+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const addDeadline=(store,slug,{from=-10,to,target,title})=>dueCommand(store,['add',slug,'--title',title||'Fictional '+slug,'--from',dayFrom(from),...(to!==undefined?['--to',dayFrom(to),'--cost','Fictional cost']:[]),...(target!==undefined?['--target',dayFrom(target)]:[]),'--done-when','Fictional done']);
const dayLog=(store,day,items)=>store.save('notes',{id:'day-log-'+day,title:'Day log '+day,content:'',folder_path:'Day log',source_app:'day-log',day,items,built_at:day+'T22:00:00Z'});
const item=(day,n,kind,text,closes=[])=>({id:day+'-'+n,kind,who:'person',text,cites:[{id:'x',quote:'q'}],closes});
const noEvents=async()=>({events:[],notChecked:[]});

test('the sections come in their order, and the whole note is at most 1,500 characters with "+N more" where one is cut',()=>{
 const many=(n,make)=>Array.from({length:n},(_,i)=>make(i));
 const parts={day:'2026-12-22',
  overdue:many(30,i=>({title:'Fictional overdue number '+i,lastDay:'2026-12-0'+(1+i%9)})),
  coming:many(30,i=>({title:'Fictional coming number '+i,kind:'last',day:'2026-12-24'})),
  calendar:many(30,i=>({when:'2026-12-23 10:'+String(i).padStart(2,'0'),title:'Fictional meeting '+i})),
  goals:many(30,i=>({title:'Fictional goal '+i,passedOn:'2026-12-01',noProgressDays:0})),
  open:many(30,i=>({text:'Fictional open thing '+i}))};
 const {text,calendar}=composeNowNote(parts);
 assert.ok(text.length+1+calendar.length<=MAX_CHARS,'together at most '+MAX_CHARS+': '+(text.length+calendar.length));
 assert.match(text,/^Now, as of 2026-12-22\./);
 assert.match(text,/Open and past their last day: .*\(\+\d+ more\)/);
 // The room is shared fairly, so the sections keep their order and none is starved by an earlier one.
 const labels=['Open and past their last day:','Coming up in the next 7 days:','Goals to look at:','Left open in the recent day logs:'].map(l=>text.indexOf(l)).filter(i=>i>=0);
 assert.deepEqual(labels,[...labels].sort((a,b)=>a-b));
 assert.ok(labels.length>=1);
 // A short note keeps everything and says nothing about more.
 const small=composeNowNote({day:'2026-12-22',overdue:[{title:'Fictional lease',lastDay:'2026-12-10'}],coming:[],calendar:[],goals:[],open:[{text:'Fictional call back'}]});
 assert.equal(small.text,'Now, as of 2026-12-22.\nOpen and past their last day: Fictional lease (last day 2026-12-10)\nLeft open in the recent day logs: Fictional call back');
 // Every section gets cut with its own count, in order, when the room runs out.
 const tight=composeNowNote({...parts},{max:300});
 assert.ok(tight.text.length+1+tight.calendar.length<=300);
 assert.match(tight.text,/\(\+\d+ more\)/);
 assert.equal(fitSection('Label: ',['aaaa','bbbb','cccc'],20),'Label: aaaa (+2 more)'.length<=20?'Label: aaaa (+2 more)':'Label: +3 more');
 assert.equal(fitSection('Label: ',['aaaa'],5),'');
});

test('with no day log, no goal and no deadline the note still says what day it is',async()=>{
 const store=fixture(),built=await buildNowNote(store,{readEvents:noEvents});
 assert.match(built.text,/^Now, as of \d{4}-\d{2}-\d{2}\.\nNothing is open or coming up/);
 assert.equal(built.calendar,'');
});

test('a deadline past its last day is listed, one that is done is not, and a target day is never called late',async()=>{
 const store=fixture();
 addDeadline(store,'fictional-lease',{from:-12,to:-3,title:'Fictional lease reply'});
 addDeadline(store,'fictional-form',{from:-12,to:-2,title:'Fictional form sent'});
 dueCommand(store,['done','fictional-form','--evidence','Fictional form was sent']);
 addDeadline(store,'fictional-tax',{from:-1,to:4,title:'Fictional tax return'});
 addDeadline(store,'fictional-gift',{from:-20,target:-5,title:'Fictional gift wrapped'});
 addDeadline(store,'fictional-party',{from:-1,target:2,title:'Fictional party planned'});
 const {text}=await buildNowNote(store,{readEvents:noEvents});
 assert.match(text,new RegExp('Open and past their last day: Fictional lease reply \\(last day '+dayFrom(-3)+'\\)'));
 assert.doesNotMatch(text,/Fictional form sent/);
 assert.match(text,new RegExp('Fictional tax return \\(last day '+dayFrom(4)+'\\)'));
 assert.match(text,new RegExp('Fictional party planned \\(aimed for '+dayFrom(2)+'\\)'));
 // A target that passed is nobody's overdue item.
 assert.doesNotMatch(text,/Fictional gift wrapped/);
 assert.doesNotMatch(text,/\b(?:late|overdue)\b/i);
});

test('a goal whose date passed, or with 14 days without progress, is listed; a fresh one is not',async()=>{
 const store=fixture(),ago=n=>new Date(Date.now()-n*86400000).toISOString();
 store.save('goals',{id:'fictional-garden',title:'Fictional garden',status:'adopted',kind:'outcome',area:'home',deadline:dayFrom(-10),progress:[{at:ago(1),evidence:'x'}]});
 store.save('goals',{id:'fictional-stale',title:'Fictional stale thing',status:'adopted',kind:'outcome',area:'home',progress:[{at:ago(20),evidence:'x'}]});
 store.save('goals',{id:'fictional-fresh',title:'Fictional fresh thing',status:'adopted',kind:'outcome',area:'home',progress:[{at:ago(2),evidence:'x'}]});
 store.save('goals',{id:'fictional-idea',title:'Fictional idea only',status:'provisional',kind:'outcome',area:'home',deadline:dayFrom(-10)});
 const {text}=await buildNowNote(store,{readEvents:noEvents});
 assert.match(text,new RegExp('Fictional garden \\(its date, '+dayFrom(-10)+', has passed\\)'));
 assert.match(text,/Fictional stale thing \(no progress for 20 days\)/);
 assert.doesNotMatch(text,/Fictional fresh thing|Fictional idea only/);
});

test('open items of the last seven day logs are listed, minus those a later log closes; a broken log is skipped',async()=>{
 const store=fixture();
 dayLog(store,dayFrom(-3),[item(dayFrom(-3),1,'open','Fictional: call the plumber back'),item(dayFrom(-3),2,'open','Fictional: order the filter'),item(dayFrom(-3),3,'done','Fictional: sent the invoice')]);
 dayLog(store,dayFrom(-1),[item(dayFrom(-1),1,'done','Fictional: ordered the filter',[dayFrom(-3)+'-2']),item(dayFrom(-1),2,'open','Fictional: book the dentist')]);
 dayLog(store,dayFrom(-2),'not a list');
 // Only the seven newest logs count: this one is the eighth.
 for(const n of [-9,-8,-7,-6,-5])dayLog(store,dayFrom(n),[item(dayFrom(n),1,'done','Fictional: something done')]);
 dayLog(store,dayFrom(-12),[item(dayFrom(-12),1,'open','Fictional: too old to matter')]);
 store.save('notes',{id:'a-plain-note',title:'Plain',content:'Fictional: not a log',folder_path:'Day log',source_app:'day-log'});
 const {text}=await buildNowNote(store,{readEvents:noEvents});
 assert.match(text,/Left open in the recent day logs: .*Fictional: call the plumber back/);
 assert.match(text,/Fictional: book the dentist/);
 assert.doesNotMatch(text,/order the filter|invoice|too old/);
});

test('calendar titles are kept on this computer only: the synced record holds none of them',async()=>{
 const store=fixture(),now=new Date();
 const when=h=>new Date(Date.parse(today()+'T00:00:00Z')+(24+h)*3600000).toISOString();
 const readEvents=async()=>({events:[{calendar:'Fictional work',title:'Fictional dentist visit',start:when(10),end:when(11),allDay:false,repeat:null},{calendar:'Fictional work',title:'Fictional stand-up',start:when(9),end:when(9.25),allDay:false,repeat:'daily'}],notChecked:[]});
 const built=await refreshNowNote(store,{now,readEvents});
 assert.match(built.calendar,/^Calendar, next 7 days: .*Fictional dentist visit/);
 const record=readNowNote(store);
 assert.equal(JSON.stringify(store.get(NOW_NOTE_TYPE,'current')).includes('dentist'),false);
 assert.equal(record.text.includes('Fictional dentist visit'),false);
 const file=fs.readFileSync(calendarFile(store),'utf8');
 assert.match(file,/Fictional dentist visit/);
 assert.equal(readNowCalendar(store).day,built.day);
 assert.ok(built.text.length+1+built.calendar.length<=MAX_CHARS);
 // The record lives where a record of its own type goes in the synced folder.
 assert.ok(fs.existsSync(path.join(store.root,'notebook','_system','now_note','current.json')));
});

test('rewriting the note every night leaves no history copy behind',async()=>{
 const store=fixture();
 for(let night=0;night<4;night++)saveNowNote(store,{text:'Now, as of 2026-12-2'+night+'.',day:'2026-12-2'+night,built_at:'2026-12-2'+night+'T02:50:00Z'});
 assert.equal(store.list('record_history').filter(h=>h.source_type===NOW_NOTE_TYPE).length,0);
 assert.equal(store.get(NOW_NOTE_TYPE,'current').revision,4);
 assert.equal(readNowNote(store).day,'2026-12-23');
});

test('the script prints the note with --print, keeps it, and is silent without it',async()=>{
 const store=fixture(),out=[],err=[];
 await runScript({root:store.root,print:true,out:t=>out.push(t),err:t=>err.push(t)});
 assert.match(out.join(''),/^Now, as of \d{4}-\d{2}-\d{2}\./);
 assert.ok(readNowNote(new Store(store.root)));
 const quiet=[];await runScript({root:store.root,out:t=>quiet.push(t),err:()=>{}});
 assert.deepEqual(quiet,[]);
});

test('every non-empty section is still there, at least as "label +N more", when the calendar fills the room',()=>{
 const many=(n,make)=>Array.from({length:n},(_,i)=>make(i));
 const parts={day:'2026-12-22',overdue:[],coming:[],
  calendar:many(35,i=>({when:'2026-12-23 10:'+String(i).padStart(2,'0'),title:'Fictional meeting number '+i+' with a long title'})),
  goals:many(6,i=>({title:'Fictional goal '+i,passedOn:'2026-12-01',noProgressDays:0})),
  open:many(9,i=>({text:'Fictional open thing '+i}))};
 const {text,calendar}=composeNowNote(parts);
 assert.ok(text.length+1+calendar.length<=MAX_CHARS,'together '+(text.length+calendar.length));
 assert.match(calendar,/^Calendar, next 7 days: /);
 assert.match(text,/Goals to look at: .*(\+\d+ more|Fictional goal)/);
 assert.match(text,/Left open in the recent day logs: .*(\+\d+ more|Fictional open thing)/);
 // With everything crowded in, the smallest form of each later section survives.
 const crowded=composeNowNote({...parts,overdue:many(40,i=>({title:'Fictional overdue number '+i,lastDay:'2026-12-01'})),coming:many(40,i=>({title:'Fictional coming number '+i,kind:'last',day:'2026-12-24'}))});
 assert.ok(crowded.text.length+1+crowded.calendar.length<=MAX_CHARS);
 for(const label of ['Coming up in the next 7 days: ','Goals to look at: ','Left open in the recent day logs: '])assert.ok(crowded.text.includes(label),label);
 assert.match(crowded.calendar,/^Calendar, next 7 days: /);
});

test('a goal with no progress recorded counts from the day it was filed; a paused deadline is left out; one not yet opened is coming up',async()=>{
 const store=fixture(),ago=n=>new Date(Date.now()-n*86400000).toISOString();
 store.save('goals',{id:'fictional-old',title:'Fictional old goal',status:'adopted',kind:'outcome',area:'home',created_at:ago(30)});
 store.save('goals',{id:'fictional-new',title:'Fictional new goal',status:'adopted',kind:'outcome',area:'home',created_at:ago(3)});
 addDeadline(store,'fictional-paused',{from:-10,to:-2,title:'Fictional paused thing'});
 dueCommand(store,['snooze','fictional-paused',dayFrom(5)]);
 addDeadline(store,'fictional-later',{from:3,to:5,title:'Fictional later thing'});
 const {text}=await buildNowNote(store,{readEvents:noEvents});
 assert.match(text,/Fictional old goal \(no progress for 30 days\)/);
 assert.doesNotMatch(text,/Fictional new goal/);
 assert.doesNotMatch(text,/Fictional paused thing/);
 assert.match(text,new RegExp('Coming up in the next 7 days: .*Fictional later thing \\(last day '+dayFrom(5)+'\\)'));
 assert.doesNotMatch(text,/Open and past their last day: .*Fictional later thing/);
});

test('the calendar leaves out daily and weekday routines, and keeps single and weekly entries',async()=>{
 const store=fixture(),events=[];
 const at=(n,h)=>new Date(Date.parse(dayFrom(n)+'T00:00:00Z')+h*3600000).toISOString();
 for(let n=1;n<=6;n++)events.push({calendar:'Fictional home',title:'Fictional getting up',start:at(n,6),end:at(n,6.5),allDay:false,repeat:'daily'});
 for(let n=1;n<=5;n++)events.push({calendar:'Fictional home',title:'Fictional lunch break',start:at(n,12),end:at(n,13),allDay:false,repeat:'other'});
 events.push({calendar:'Fictional home',title:'Fictional choir',start:at(2,18),end:at(2,19),allDay:false,repeat:'other'},{calendar:'Fictional home',title:'Fictional choir',start:at(9,18),end:at(9,19),allDay:false,repeat:'other'});
 events.push({calendar:'Fictional work',title:'Fictional dentist',start:at(3,14),end:at(3,15),allDay:false,repeat:null},{calendar:'Fictional family',title:'Fictional dentist',start:at(3,14),end:at(3,15),allDay:false,repeat:null},{calendar:'Fictional work',title:'Fictional train trip',start:at(4,8),end:at(4,9),allDay:false,repeat:null});
 events.push({calendar:'Fictional home',title:'Fictional vitamins',start:at(2,8),end:at(2,8.25),allDay:false,repeat:'daily'},{calendar:'Fictional home',title:'Fictional vitamins',start:at(3,8),end:at(3,8.25),allDay:false,repeat:'daily'});
 const built=await buildNowNote(store,{readEvents:async()=>({events,notChecked:[]})});
 assert.match(built.calendar,/Fictional choir/);assert.match(built.calendar,/Fictional dentist/);assert.match(built.calendar,/Fictional train trip/);
 assert.doesNotMatch(built.calendar,/getting up|lunch break|vitamins/,'a daily entry is out even on only two days');
 assert.equal(built.calendar.split('Fictional dentist').length-1,1,'the same entry kept in two calendars is printed once');
});

test('every section with items shows a real item when the room is shared, and a cut title ends at a word',()=>{
 const many=(n,make)=>Array.from({length:n},(_,i)=>make(i));
 const parts={day:'2026-12-22',
  overdue:many(12,i=>({title:'Fictional long overdue deadline with a rather long name number '+i,lastDay:'2026-12-01'})),
  coming:[],
  calendar:many(8,i=>({when:'2026-12-23 1'+i+':00',title:'Fictional meeting number '+i+' about something long'})),
  goals:many(3,i=>({title:'Fictional goal '+i,passedOn:'2026-12-01',noProgressDays:0})),
  open:many(5,i=>({text:'Fictional open thing number '+i+' that still needs doing'}))};
 const {text,calendar}=composeNowNote(parts);
 assert.ok(text.length+1+calendar.length<=MAX_CHARS);
 assert.match(text,/Open and past their last day: Fictional long overdue/);
 assert.match(text,/Goals to look at: Fictional goal 0/);
 assert.match(text,/Left open in the recent day logs: Fictional open thing number 0/);
 assert.match(calendar,/^Calendar, next 7 days: 2026-12-23 10:00 Fictional meeting/);
});

test('an adopted mission control gets its goals from the cards in goals/, not from the notebook table',async()=>{
 const store=fixture();
 fs.writeFileSync(path.join(store.root,'AGENTS.md'),'# Fictional manual\n');
 fs.mkdirSync(path.join(store.root,'rules'),{recursive:true});fs.writeFileSync(path.join(store.root,'rules','my-own-rule.md'),'x\n');
 fs.mkdirSync(path.join(store.root,'goals'),{recursive:true});
 fs.writeFileSync(path.join(store.root,'goals','fictional-garden.md'),['ID: fictional-garden','KIND: outcome','STATUS: adopted','AREA: home','TITLE: Fictional garden that was meant to be finished and a very long name here','DEADLINE: '+dayFrom(-10),'FILED: '+dayFrom(-40),''].join('\n'));
 store.save('goals',{id:'fictional-table-only',title:'Fictional table only goal',status:'adopted',kind:'outcome',area:'home',deadline:dayFrom(-10)});
 const {text}=await buildNowNote(store,{readEvents:noEvents});
 assert.doesNotMatch(text,/Fictional table only goal/);
 assert.match(text,new RegExp('Goals to look at: Fictional garden that was meant to be finished and a very \\(its date, '+dayFrom(-10)+', has passed, no progress for 40 days\\)'));
});

test('a goal card the goal program cannot use only empties the goals section; the rest of the note is built and saved',async()=>{
 const store=fixture();
 fs.writeFileSync(path.join(store.root,'AGENTS.md'),'# Fictional manual\n');
 fs.mkdirSync(path.join(store.root,'rules'),{recursive:true});fs.writeFileSync(path.join(store.root,'rules','my-own-rule.md'),'x\n');
 fs.mkdirSync(path.join(store.root,'goals'),{recursive:true});
 fs.writeFileSync(path.join(store.root,'goals','Fictional garden.md'),['ID: Fictional garden','KIND: outcome','STATUS: adopted','TITLE: Fictional garden','DEADLINE: '+dayFrom(-10),''].join('\n'));
 fs.writeFileSync(path.join(store.root,'goals','fictional-health.md'),['ID: fictional-health','KIND: strategy','STATUS: adopted','TITLE: Fictional health','SERVES: Fictional health goal','DEADLINE: '+dayFrom(-3),''].join('\n'));
 addDeadline(store,'fictional-lease',{from:-12,to:-3,title:'Fictional lease reply'});
 const built=await refreshNowNote(store,{readEvents:noEvents});
 assert.match(built.text,/Open and past their last day: Fictional lease reply/);
 assert.doesNotMatch(built.text,/Goals to look at/);
 assert.match(readNowNote(store).text,/Fictional lease reply/);
});

test('a title cut keeps a whole word that fits, and cuts at the last space otherwise',async()=>{
 const {openItems}=await import('../core/now-note.mjs');
 const store=fixture(),d=dayFrom(-1);
 dayLog(store,d,[item(d,1,'open','x '.repeat(0)+'a'.repeat(80)+' bbbbbbbbb cc dd')]);
 assert.equal(openItems(store,dayFrom(0))[0].text,'a'.repeat(80)+' bbbbbbbbb');
 dayLog(store,dayFrom(-2),[item(dayFrom(-2),1,'open','a'.repeat(100))]);
 assert.equal(openItems(store,dayFrom(0)).find(i=>i.day===dayFrom(-2)).text.length,90);
});
