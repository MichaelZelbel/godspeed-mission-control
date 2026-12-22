import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {dueCommand} from '../core/native-due.mjs';
import {weekCheck,weekCheckText,staleState} from '../core/week-check.mjs';
import {run as runScript} from '../scripts/week-check.mjs';

// Invented deadlines, events and pages only. The days are counted from today (UTC), the clock mc-due
// counts by in a notebook with no zone set. The calendar reader is a fake, as the weekly check takes it.
const fixture=()=>new Store(fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-week-check-')));
const today=()=>new Date().toISOString().slice(0,10);
const dayFrom=n=>new Date(Date.parse(today()+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const at=(n,hour)=>new Date(Date.parse(today()+'T00:00:00Z')+n*86400000+hour*3600000).toISOString();
const addDeadline=(store,slug,{from=-10,to,target,title})=>dueCommand(store,['add',slug,'--title',title||'Fictional '+slug,'--from',dayFrom(from),...(to!==undefined?['--to',dayFrom(to),'--cost','Fictional cost']:[]),...(target!==undefined?['--target',dayFrom(target)]:[]),'--done-when','Fictional done']);
const event=(title,start,end,extra={})=>({calendar:'Fictional work',title,start:at(...start),end:at(...end),allDay:false,repeat:null,...extra});
const reader=(events,notChecked=[])=>async()=>({events,notChecked});
const page=(store,name,text)=>{const file=path.join(store.root,'observations',name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);};
const kinds=r=>r.problems.map(p=>p.kind);

test('a deadline past its last day and open is listed with its page; a target, a closed one and a coming one are not',async()=>{
 const store=fixture();
 addDeadline(store,'fictional-lease',{from:-12,to:-3,title:'Fictional lease reply'});
 addDeadline(store,'fictional-form',{from:-12,to:-2,title:'Fictional form sent'});
 dueCommand(store,['done','fictional-form','--evidence','Fictional form was sent']);
 addDeadline(store,'fictional-gift',{from:-20,target:-5,title:'Fictional gift wrapped'});
 addDeadline(store,'fictional-tax',{from:-1,to:4,title:'Fictional tax return'});
 const result=await weekCheck(store,{readEvents:reader([])});
 const past=result.problems.filter(p=>p.kind==='past-last-day');
 assert.equal(past.length,1);
 assert.match(past[0].summary,/"Fictional lease reply" is open and its last day, .*, has passed/);
 assert.equal(past[0].day,dayFrom(-3));
 assert.match(past[0].source,/^notebook\/Deadlines\/Fictional lease reply\.md$/);
 assert.doesNotMatch(JSON.stringify(result),/Fictional form sent|Fictional gift wrapped/);
});

test('an overlap ranks above a busy day, and a daily repeating event alone is no busy day',async()=>{
 const store=fixture();
 addDeadline(store,'fictional-tax',{from:-1,to:2,title:'Fictional tax return'});
 const events=[
  event('Fictional standup',[1,9],[1,9.25],{repeat:'daily'}),event('Fictional standup',[2,9],[2,9.25],{repeat:'daily'}),event('Fictional standup',[3,9],[3,9.25],{repeat:'daily'}),
  event('Fictional design review',[3,10],[3,11]),event('Fictional budget call',[3,10.5],[3,11.5]),
  event('Fictional dentist',[5,14],[5,15]),
 ];
 const result=await weekCheck(store,{readEvents:reader(events)});
 const order=kinds(result);
 assert.ok(order.indexOf('overlap')>=0&&order.indexOf('busy-day')>=0&&order.indexOf('overlap')<order.indexOf('busy-day'),'overlap first: '+order);
 const overlap=result.problems.find(p=>p.kind==='overlap');
 assert.match(overlap.summary,/"Fictional design review" \(10:00-11:00\) and "Fictional budget call" \(10:30-11:30\) overlap/);
 assert.equal(overlap.day,dayFrom(3));
 assert.match(overlap.source,/^calendar "Fictional work" .* 10:00$/);
 // The tax return's last day (+2) and the stand-up that day: one commitment, not busy. The 3rd holds two events.
 const busy=result.problems.filter(p=>p.kind==='busy-day');
 assert.deepEqual(busy.map(b=>b.day),[dayFrom(3)]);
 assert.doesNotMatch(busy[0].summary,/standup/);
 const quiet=await weekCheck(store,{readEvents:reader([event('Fictional standup',[1,9],[1,9.25],{repeat:'daily'}),event('Fictional standup',[2,9],[2,9.25],{repeat:'daily'})])});
 assert.equal(quiet.problems.filter(p=>p.kind==='busy-day'||p.kind==='overlap').length,0);
});

test('a deadline day and a one-off event make a busy day; two daily events overlapping do not; the same entry in two calendars counts once',async()=>{
 const store=fixture();
 addDeadline(store,'fictional-tax',{from:-1,to:2,title:'Fictional tax return'});
 addDeadline(store,'fictional-party',{from:-1,target:4,title:'Fictional party planned'});
 const result=await weekCheck(store,{readEvents:reader([
  event('Fictional dentist',[2,14],[2,15]),event('Fictional dentist',[2,14],[2,15],{calendar:'Fictional home'}),
  event('Fictional run',[6,7],[6,8],{repeat:'daily'}),event('Fictional shower',[6,7.5],[6,8.5],{repeat:'daily'}),
  event('Fictional dinner',[4,19],[4,21]),
 ])});
 const busy=result.problems.filter(p=>p.kind==='busy-day');
 assert.deepEqual(busy.map(b=>b.day),[dayFrom(2),dayFrom(4)]);
 assert.match(busy[0].summary,/2 commitments: "Fictional dentist" \(14:00\), the last day of "Fictional tax return"/);
 assert.match(busy[1].summary,/the day you would like "Fictional party planned" done/);
 assert.equal(result.problems.filter(p=>p.kind==='overlap').length,0,'two standing arrangements are no double booking, and the same entry twice is one');
});

test('a stale state is found per key and per page, MEMORY.md and pages without the form are ignored',async()=>{
 const store=fixture();
 page(store,'garden.md',['# Fictional garden','','## Current State','- **Fence** (2026-12-01): half painted','- **Budget** (2026-12-10): 400 left','## Log','- (2026-11-02) Fence: bought paint','- (2026-12-05) Fence: second coat done','- (2026-12-06) Budget: 400 left'].join('\n')+'\n');
 page(store,'tool.md',['# Fictional tool','## Current State','- **Version** (2026-12-01): 1.2','## Log','- (2026-12-09) Licence: renewed for a year'].join('\n')+'\n');
 page(store,'fine.md',['# Fictional fine','## Current State','- **Rent** (2026-12-10): paid','## Log','- (2026-12-10) Rent: paid'].join('\n')+'\n');
 page(store,'MEMORY.md',['# Memory','## Current State','- **A** (2026-01-01): x','## Log','- (2026-12-20) A: newer'].join('\n')+'\n');
 page(store,'plain.md','# Plain\n\nNo form here. - (2026-12-20) A: newer\n');
 const result=await weekCheck(store,{readEvents:reader([])});
 const stale=result.problems.filter(p=>p.kind==='stale-state');
 const where=stale.map(p=>p.source).sort();
 assert.deepEqual(where,['observations/garden.md:4','observations/tool.md:5']);
 const fence=stale.find(p=>p.source==='observations/garden.md:4');
 assert.match(fence.summary,/The state of "Fence" says 2026-12-01, but the log has a newer line about it \(2026-12-05: second coat done\)/);
 const tool=stale.find(p=>p.source==='observations/tool.md:5');
 assert.match(tool.summary,/newest log line \(2026-12-09, "Licence"\) is newer than every state line/);
 assert.deepEqual(staleState('# x\n',"observations/x.md"),[]);
});

test('problems come first, then what could not be checked, and no link or secret is ever printed',async()=>{
 const store=fixture();
 addDeadline(store,'fictional-lease',{from:-12,to:-3,title:'Fictional lease reply'});
 const secret='https://calendar.example.invalid/ical/SECRET-TOKEN/basic.ics';
 const readEvents=async()=>({events:[{...event('Fictional dentist',[1,14],[1,15]),link:secret,url:secret,location:'Fictional street 1'}],notChecked:[{label:'Fictional home',kind:'no-link-here'},{label:'Fictional old',kind:'refused'}]});
 const result=await weekCheck(store,{readEvents});
 const text=weekCheckText(result);
 assert.match(text,/^Weekly check, as of \d{4}-\d{2}-\d{2}/);
 assert.ok(text.indexOf('Problems (1)')<text.indexOf('Not checked:'));
 assert.ok(text.indexOf('1. "Fictional lease reply"')>0);
 assert.match(text,/The calendar "Fictional home" keeps its link on another computer/);
 assert.match(text,/The calendar "Fictional old" could not be read \(refused\)/);
 assert.doesNotMatch(text+JSON.stringify(result),/SECRET-TOKEN|calendar\.example|Fictional street/);
 // Nothing wrong: said plainly.
 const calm=await weekCheck(fixture(),{readEvents:reader([])});
 assert.match(weekCheckText(calm),/No problems found\./);
 assert.doesNotMatch(weekCheckText(calm),/Not checked/);
});

test('the JSON has a fixed shape, and --date sets the day',async()=>{
 const store=fixture();
 addDeadline(store,'fictional-lease',{from:-12,to:-3,title:'Fictional lease reply'});
 const result=await weekCheck(store,{date:dayFrom(-20),readEvents:reader([])});
 assert.deepEqual(Object.keys(result),['date','from','to','problems','not_checked']);
 assert.equal(result.date,dayFrom(-20));assert.equal(result.from,dayFrom(-27));assert.equal(result.to,dayFrom(-13));
 assert.equal(result.problems.length,0,'on that day the last day had not come');
 const now=await weekCheck(store,{readEvents:reader([])});
 assert.deepEqual(Object.keys(now.problems[0]).sort(),['day','kind','slug','source','summary']);
 assert.ok(Array.isArray(now.not_checked));
});

test('it only reads: no deadline, page or record changes, and with no calendar connected the real reader finds nothing',async()=>{
 const store=fixture();
 addDeadline(store,'fictional-lease',{from:-12,to:-3,title:'Fictional lease reply'});
 page(store,'garden.md','# G\n## Current State\n- **Fence** (2026-12-01): x\n## Log\n- (2026-12-05) Fence: y\n');
 const snapshot=()=>JSON.stringify([...fs.readdirSync(store.root,{recursive:true})].filter(n=>!n.includes('.godspeed')).sort().map(n=>{try{const f=path.join(store.root,n);return fs.statSync(f).isFile()?[n,fs.readFileSync(f,'utf8')]:[n];}catch{return [n];}}));
 const before=snapshot();
 const result=await weekCheck(store);
 assert.equal(snapshot(),before);
 assert.deepEqual(result.not_checked,[]);
 assert.deepEqual(kinds(result),['past-last-day','stale-state']);
});

test('the script prints the text, or the JSON with --json',async()=>{
 const store=fixture(),out=[];
 addDeadline(store,'fictional-lease',{from:-12,to:-3,title:'Fictional lease reply'});
 await runScript({root:store.root,out:t=>out.push(t)});
 assert.match(out.join(''),/^Weekly check, as of/);
 const json=[];await runScript({root:store.root,json:true,out:t=>json.push(t)});
 const parsed=JSON.parse(json.join(''));
 assert.equal(parsed.problems[0].kind,'past-last-day');
});

test('repeating events of any rhythm are never anchors; a repeating one overlapping a one-off one is a clash, two repeating ones are not',async()=>{
 const store=fixture();
 const weekly=(title,at,end)=>event(title,at,end,{repeat:'other'});
 const none=await weekCheck(store,{readEvents:reader([weekly('Fictional standup',[1,9],[1,9.5]),weekly('Fictional one-to-one',[1,15],[1,16]),weekly('Fictional sync',[1,9.25],[1,10])])});
 assert.equal(none.problems.length,0,'two weekly events and a weekly overlap with a weekly one are nothing');
 const clash=await weekCheck(store,{readEvents:reader([weekly('Fictional standup',[1,9],[1,9.5]),event('Fictional dentist',[1,9.25],[1,10])])});
 assert.deepEqual(kinds(clash),['overlap']);
});

test('a deadline whose target is its last day is one anchor, with a one-off event it is a busy day; an unopened deadline counts too',async()=>{
 const store=fixture();
 addDeadline(store,'fictional-tax',{from:-1,to:2,target:2,title:'Fictional tax return'});
 const alone=await weekCheck(store,{readEvents:reader([])});
 assert.equal(alone.problems.filter(p=>p.kind==='busy-day').length,0);
 const withEvent=await weekCheck(store,{readEvents:reader([event('Fictional dentist',[2,14],[2,15])])});
 assert.deepEqual(withEvent.problems.filter(p=>p.kind==='busy-day').map(p=>p.day),[dayFrom(2)]);
 const later=fixture();
 addDeadline(later,'fictional-visa',{from:3,to:5,title:'Fictional visa form'});
 const result=await weekCheck(later,{readEvents:reader([event('Fictional dentist',[5,14],[5,15])])});
 assert.deepEqual(result.problems.filter(p=>p.kind==='busy-day').map(p=>p.day),[dayFrom(5)],'an unopened deadline still has a last day');
 assert.equal(result.problems.filter(p=>p.kind==='past-last-day').length,0);
});

test('unreadable state and log lines and the calendar reader\'s errors are listed under not checked',async()=>{
 const store=fixture();
 page(store,'garden.md',['# G','## Current State','- **Fence** (2026-12-01): x','- the fence is half painted','## Log','- (2026-12-05) Fence: y','- yesterday the fence'].join('\n')+'\n');
 const result=await weekCheck(store,{readEvents:async()=>({events:[],notChecked:[],errors:[{label:'Fictional work',count:2,codes:['bad-date']}]})});
 const text=result.not_checked.join('\n');
 assert.match(text,/observations\/garden\.md:4 is not in the form/);
 assert.match(text,/observations\/garden\.md:7 is not in the form/);
 assert.match(text,/Some events of the calendar "Fictional work" could not be read \(bad-date; 2 in all\)/);
});
