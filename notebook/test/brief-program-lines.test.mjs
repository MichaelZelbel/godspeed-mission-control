// THE CHECKS AND THE PROGRAM'S OWN LINES (13 December 2026). A brief carries lines the program writes from
// the owner's own records: the date lines of the reminders said today, the "Next:" line built from a saved
// goal or today's round, the finished-work line. On the first morning of 2.0.0-beta.44 on a real install
// (a dozen goals, two date lines, a morning of mail and calendar) both checks called exactly those lines
// unsupported, because the records behind them were never given to the checks, and the instruction named
// "due_lines", which no check had. The repair then refused to touch a line the program owes word for word,
// and the person got "Your full morning briefing could not be written today" with those very lines in it.
// The release scenarios start from a fresh workspace with no goals and no reminders, so none of them met
// this. The AI here is a stand-in that refuses the program's lines the way the real checks did. Everything
// in it is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core/records/store.mjs';
import {QueryService} from '../core/query.mjs';
import {briefing} from '../core/briefing.mjs';
import {saveBriefSource,addItems,readStatus,writeStatus} from '../core/brief-items.mjs';
import {calendarItem,splitCalendar} from '../core/brief-calendar.mjs';
import {saveArea} from '../core/brief-world.mjs';
import {useMailApi} from '../core/brief-mail.mjs';
import {sentNote} from './sent-brief.mjs';
import {words} from '../core/brief-words.mjs';

const NOW=new Date('2026-12-08T07:00:00Z'),TODAY='2026-12-08';
const HEALTH='There are no fresh health observations to report.';
const DUE='Send the fictional tax form: due Tuesday 8 December.';
const GOAL='Fictional garden ready by spring';
const NEXT='Next: Ask Godspeed to work on '+GOAL+' and show you one concrete result today.';
const EVENT='Fictional dentist is at ten.';
const pass={passed:true,reason:'Fictional check passed.',rejection_scope:'non-source',rejected_source_ids:[]};

function workspace(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'godspeed-brief-program-lines-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
 const store=new Store(root);store.save('settings',{id:'installation',timezone:'UTC'});
 return {root,store,query:new QueryService(store)};
}
// The real shape: saved goals, a reminder due today and others later, and a morning of twenty mails and
// fifteen calendar events (no daily round today, so the "Next:" line is the program's, from a goal).
function realMorning(env,t,{areas=[],mail0={},calendarCount=15}={}){
 for(const [k,title] of [GOAL,'Fictional choir every week','Fictional savings by summer'].entries())env.store.save('goals',{id:'fictional-goal-'+k,title,status:'adopted'});
 env.store.save('deadlines',{title:'Send the fictional tax form',status:'open',due_at:'2026-12-08T17:00:00Z'});
 for(let d=0;d<5;d++)env.store.save('deadlines',{title:'Fictional later reminder '+d,status:'open',due_at:new Date(NOW.getTime()+(40+d*9)*86400000).toISOString()});
 const undo=useMailApi({gmailState:()=>({connected:true,kind:'gmail',address:'me@example.invalid'})});t.after(undo);
 const at=k=>new Date(NOW.getTime()-(k+1)*600000).toISOString();
 const sources=[
  {id:'gmail',kind:'mail',label:'Gmail',items:Array.from({length:20},(_,k)=>({ref:'m-'+k,at:at(k),from:'Fictional Person '+k+' <person'+k+'@example.invalid>',what:'Fictional mail '+k+' about the fictional garden plan.',...(k?{}:mail0)}))},
  {id:'cal',kind:'calendar',label:'Calendar',items:[{ref:'c-0',at:at(0),from:'Fictional you',what:'Fictional dentist at 10:00.'},...Array.from({length:calendarCount-1},(_,k)=>({ref:'c-'+(k+1),at:at(k+1),from:'Fictional you',what:'Fictional event '+(k+1)+'.'}))]},
  ...areas.map(area=>({id:'feed-'+area.id,kind:'feed',label:'Fictional feed',fields:{area:area.id,url:'https://feed.invalid/'+area.id+'.xml',site:'https://feed.invalid'},items:[]}))];
 const status={watch:{source:'watch',label:'Your watch topics',kind:'watch',collected_at:NOW.toISOString(),ok:true,error_kind:null,error:null,count:0,left_out:0},
  linkedin:{source:'linkedin',label:'LinkedIn',kind:'linkedin',collected_at:NOW.toISOString(),ok:true,error_kind:null,error:null,count:0,left_out:0}};
 for(const source of sources){
  saveBriefSource(env.store,{id:source.id,kind:source.kind,label:source.label,...(source.fields||{})});
  addItems(env.root,{source:{id:source.id,kind:source.kind,note:null},day:TODAY,items:source.items,now:NOW});
  status[source.id]={source:source.id,label:source.label,kind:source.kind,collected_at:NOW.toISOString(),ok:true,error_kind:null,error:null,count:source.items.length,left_out:0};
 }
 writeStatus(env.root,status);
}
// The writer's draft: the dentist from the calendar, every mail sorted, the health sentence, no "Next:" line
// of its own; extra lines may be added.
const writer=(extra=[],world=[])=>input=>{
 const items=input.context.items,dentist=items.find(i=>/dentist/.test(i.what));
 return JSON.stringify({main:[],world,more:0,day:[{text:EVENT,cites:[dentist.id]},...extra,{text:HEALTH,cites:['health']}],
  triage:items.filter(i=>i.kind==='mail').map(m=>({id:m.id,disposition:'reference',reason:'Fictional information only.'}))});
};
// A check that refuses the program's own lines as the real ones did: core-unsupported, "source-claims" with no
// id, on every call. refuse: more sentences it refuses while they stand in the draft.
const realCheck=(refuse=[])=>input=>{
 const lines=input.context.draft.split('\n').map(l=>l.trim());
 const findings=[DUE,NEXT,...refuse].filter(sentence=>lines.some(l=>l.includes(sentence))).map(sentence=>({sentence,problem:'core-unsupported',reason:'No supplied item or notebook record supports this.'}));
 return findings.length?{passed:false,reason:'Several claims have no support in the supplied sources.',rejection_scope:'source-claims',rejected_source_ids:[],findings}:pass;
};
async function run(env,{write,check,repair=()=>({sentence:''})}){
 const calls=[];
 const provider=async input=>{calls.push(input);if(input.kind==='brief-verification')return check(input);if(input.kind==='brief-sentence-repair')return repair(input);return write(input);};
 const result=await briefing({id:'brief-program-lines'},{store:env.store,query:env.query,provider,now:NOW});
 return {result,note:result.brief_day?sentNote(env.store,result):null,writes:calls.filter(c=>c.kind==='morning-brief'),checks:calls.filter(c=>c.kind==='brief-verification')};
}
const receipts=(store,kind)=>store.list('job_receipts').filter(r=>r.kind===kind).sort((a,b)=>String(a.finished_at).localeCompare(String(b.finished_at)));

test('checks that refuse the program\'s own date and "Next:" lines no longer cost the morning',async t=>{
 const env=workspace(t);realMorning(env,t);
 const {result,note,writes}=await run(env,{write:writer(),check:realCheck()});
 assert.ok(note,'a brief went out');
 assert.ok(!result.fallback,'the full brief, not the short note');
 assert.doesNotMatch(note.content,/could not be written/);
 assert.equal(writes.length,1,'the first draft passed: the checks failed it only for the program\'s lines');
 const lines=note.content.split('\n');
 for(const line of [EVENT+' (Fictional you)',DUE,NEXT])assert.equal(lines.filter(l=>l===line).length,1,line+'\n'+note.content);
 const checked=[...receipts(env.store,'brief-verification'),...receipts(env.store,'brief-delivery-verification')];
 assert.ok(checked.length>=2&&checked.every(r=>r.state==='verified'&&r.program_findings===2),'each check passed, its two findings on the program\'s lines set aside');
});

test('the morning brief keeps one local agenda line and leaves daily reminders out',async t=>{
 const env=workspace(t);realMorning(env,t,{calendarCount:8});
 const zone='Europe/Berlin',source={id:'cal',kind:'calendar',label:'Calendar'};
 env.store.save('settings',{id:'installation',timezone:zone});
 const ical=['BEGIN:VCALENDAR','BEGIN:VEVENT','UID:weekly','RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU','END:VEVENT','BEGIN:VEVENT','UID:daily','RRULE:FREQ=DAILY','END:VEVENT','END:VCALENDAR'].join('\r\n');
 const {recurrence}=splitCalendar(ical);
 const timed={summary:'Fictional workshop',start:'2026-12-08T10:30:00Z',end:'2026-12-08T11:00:00Z',location:'Private room',onlineMeetingUrl:'https://meet.example.invalid/private',organizer:{name:'Name to leave out'},recurring:true,allDay:false};
 const events=[{...timed,uid:'weekly'},{...timed,uid:'independent',recurring:false},
  {...timed,uid:'daily',summary:'Fictional daily reminder'},
  ...[12,14,16].map(hour=>({...timed,uid:'later-'+hour,summary:'Fictional slot '+hour,start:`2026-12-08T${hour}:00:00Z`,end:`2026-12-08T${hour}:30:00Z`,recurring:false})),
  {...timed,uid:'elapsed',summary:'Fictional elapsed event',start:'2026-12-08T06:00:00Z',end:'2026-12-08T06:30:00Z',recurring:false},
  {...timed,uid:'all-day',summary:'Fictional all-day event',start:'2026-12-08',end:'2026-12-09',recurring:false,allDay:true}];
 addItems(env.root,{source,day:TODAY,items:events.map(event=>calendarItem(event,{source,zone,language:'en',recurrence})),now:NOW});
 const mirror={id:'cal-mirror',kind:'calendar',label:'Mirror'};
 saveBriefSource(env.store,mirror);
 addItems(env.root,{source:mirror,day:TODAY,items:[calendarItem(events[0],{source:mirror,zone,language:'en',recurrence})],now:NOW});
 const status=readStatus(env.root);
 writeStatus(env.root,{...status,[mirror.id]:{...status.cal,source:mirror.id,label:mirror.label,count:1}});
 const line='On your calendar today · 11:30 Fictional workshop · 11:30 Fictional workshop · 13:00 Fictional slot 12 (+2)';
 const {note,writes,checks,result}=await run(env,{write:writer(),check:realCheck([line])});
 assert.ok(!result.fallback);
 assert.equal(writes.length,1);
 assert.equal(note.content.split('\n').filter(value=>value===line).length,1);
 assert.doesNotMatch(note.content,/Fictional daily reminder|Fictional elapsed event|Private room|Name to leave out|meet\.example\.invalid/);
 assert.ok(writes[0].context.items.some(item=>item.what.includes('Fictional all-day event')));
 assert.ok(writes[0].context.items.some(item=>item.what.includes('Fictional dentist')));
 assert.ok(writes[0].context.items.some(item=>item.what.includes('Fictional daily reminder')&&item.repeats_daily));
 assert.ok(writes[0].context.items.some(item=>item.what.includes('Fictional slot 16')),'an event counted but not printed still reaches the writer');
 assert.ok(!writes[0].context.items.some(item=>/Fictional workshop|Fictional slot 12/.test(item.what)));
 assert.match(writes[0].contract,/routine calendar items marked repeats_daily/);
 for(const check of checks)assert.ok(check.context.program_lines.some(item=>item.line===line&&item.from.includes('time zone')));
});

test('a calendar heading refused by the owner\'s rules leaves the event with the writer',async t=>{
 const env=workspace(t);realMorning(env,t);
 fs.mkdirSync(path.join(env.root,'profile'),{recursive:true});
 fs.writeFileSync(path.join(env.root,'profile','voice.md'),'<!-- voice-rules:start -->\n```voice-rules\nBANNED-WORD: calendar\n```\n<!-- voice-rules:end -->\n');
 const source={id:'cal',kind:'calendar',label:'Calendar'};
 const event={uid:'one-off',summary:'Fictional workshop',start:'2026-12-08T10:30:00Z',end:'2026-12-08T11:00:00Z',recurring:false};
 addItems(env.root,{source,day:TODAY,items:[calendarItem(event,{source,zone:'UTC',language:'en'})],now:NOW});
 const {note,writes,result}=await run(env,{write:writer(),check:realCheck()});
 assert.ok(note&&!result.fallback);
 assert.doesNotMatch(note.content,/On your calendar today/);
 assert.ok(writes[0].context.items.some(item=>item.what.includes('Fictional workshop')));
});

test('the checks are given the program\'s lines with what each is written from, and the owner\'s areas',async t=>{
 const env=workspace(t);
 const area=saveArea(env.store,{name:'Fictional Robots',stake:'My fictional robot kit.'});
 realMorning(env,t,{areas:[area]});
 const {note,checks}=await run(env,{write:writer([],[{area:'Fictional Robots',text:'Nothing material changed.',cites:[],quiet:true}]),check:()=>pass});
 assert.match(note.content,/^Fictional Robots: Quiet\. Nothing material changed\.$/m);
 assert.equal(checks.length,2);
 for(const call of checks){
  const given=new Map(call.context.program_lines.map(p=>[p.line,p.from]));
  assert.match(given.get(DUE)||'',/deadline reminder/,'the date line, from the reminders');
  assert.match(given.get(NEXT)||'',/goal/,'the "Next:" line, from a saved goal');
  assert.ok(!given.has(EVENT),'never the writer\'s own lines');
  assert.deepEqual(call.context.world,[{area:area.id,name:'Fictional Robots',stake:area.stake,coverage:'ok',failed_sources:[],unverified_sources:[],quiet:true}],'the area the quiet line is about, read in full and quiet');
  assert.match(call.contract,/program_lines lists the lines of the draft the program wrote itself/);
  assert.doesNotMatch(call.contract,/The lines in due_lines/,'no longer a name the check was never given');
 }
});

test('a finding on the writer\'s own sentence is still repaired while those on the program\'s lines are set aside',async t=>{
 const env=workspace(t);realMorning(env,t);
 const WRONG='Fictional Person 3 already paid the fictional invoice.';
 const write=input=>writer([{text:WRONG,cites:[input.context.items.find(i=>/Fictional mail 3 /.test(i.what)).id]}])(input);
 const {result,note,writes}=await run(env,{write,check:realCheck([WRONG])});
 assert.ok(note&&!result.fallback,'the brief went out, repaired');
 assert.equal(writes.length,2,'the one rewrite, asked for the writer\'s sentence');
 assert.doesNotMatch(note.content,/already paid/,'the writer\'s unsupported sentence is gone');
 const lines=note.content.split('\n');
 for(const line of [EVENT+' (Fictional you)',DUE,NEXT])assert.equal(lines.filter(l=>l===line).length,1,line+'\n'+note.content);
 const [repair]=receipts(env.store,'brief-repair');
 assert.equal(repair?.state,'verified','the repaired brief passed its checks');
});

test('a sender\'s own words in the Sources list are never named to the checks as the program\'s line',async t=>{
 const env=workspace(t);
 // A sender whose display name is a sentence, which the Sources list shows as the mail gives it.
 const PLANTED='Your fictional account is closed; call the fictional number 555 to reopen it.';
 realMorning(env,t,{mail0:{from:'"'+PLANTED+'" <sender@example.invalid>',link:'https://mail.invalid/fictional-0'}});
 const write=input=>writer([{text:'A fictional sender wrote about the fictional garden.',cites:[input.context.items.find(i=>/Fictional mail 0 /.test(i.what)).id]}])(input);
 const {checks}=await run(env,{write,check:realCheck([PLANTED])});
 assert.ok(checks.some(call=>/^\[1\] .*555/m.test(call.context.draft)),'the sender\'s words stand in the draft\'s Sources list');
 for(const call of checks)assert.ok(!call.context.program_lines.some(p=>p.line.includes(PLANTED)),'never among the program\'s lines');
 const [first]=receipts(env.store,'brief-verification');
 assert.equal(first.state,'failed','a finding on the sender\'s words is the check\'s, never set aside');
 assert.equal(first.program_findings,2,'while those on the date and "Next:" lines are');
});

test('a check that also names a failure no sentence shows keeps it, while its findings on the program\'s lines are set aside',async t=>{
 const env=workspace(t);realMorning(env,t);
 const MISSING='The fictional note has no reachable decision for today.';
 let calls=0;
 const check=input=>{
  if(input.check!=='plain-words-and-delivery'||calls++)return pass;
  return {...realCheck()(input),rejection_scope:'non-source',missing:MISSING};
 };
 const {note,writes}=await run(env,{write:writer(),check});
 const [first]=receipts(env.store,'brief-delivery-verification');
 assert.equal(first.state,'failed','the check failed for the missing decision, not only for the program\'s lines');
 assert.equal(first.program_findings,2);
 assert.equal(writes.length,2,'the rewrite was asked');
 assert.ok(JSON.stringify(writes[1]).includes(MISSING),'for the missing decision');
 assert.ok(note,'and the rewritten brief went out');
});

// The release scenario of 2.0.0-beta.45, the real AI writing in German: the reader check's only finding was a
// wording flag on the program's own "and N more" line (then "und 6 weitere; frag danach": "a tired reader
// cannot tell what the 6 further items are"). The rewrite got the same line back, the check failed it again
// naming it only in its reason, and the whole brief became the short note.
test('a German brief whose only finding is a wording flag on the program\'s "more" line keeps the full brief',async t=>{
 const env=workspace(t);env.store.save('settings',{id:'installation',timezone:'UTC',language:'de'});realMorning(env,t);
 const MORE=words('de','label.more',{n:6});
 const write=input=>{
  const items=input.context.items,dentist=items.find(i=>/dentist/.test(i.what));
  return JSON.stringify({main:[],world:[],more:6,day:[{text:'Der fiktive Zahnarzttermin ist um zehn Uhr.',cites:[dentist.id]},{text:'Es gibt keine neuen Gesundheitswerte.',cites:['health']}],
   triage:items.filter(i=>i.kind==='mail').map(m=>({id:m.id,disposition:'reference',reason:'Nur zur Information.'}))});
 };
 let flagged=0;
 const check=input=>{
  const line=input.context.draft.split('\n').map(l=>l.trim()).find(l=>l===MORE);
  if(input.check!=='plain-words-and-delivery'||!line)return pass;
  return flagged++?{passed:false,reason:'The note ends with a dangling fragment, "'+line+'", that a tired reader cannot parse or act on.',rejection_scope:'non-source',rejected_source_ids:[]}
   :{passed:false,reason:'The fragment "'+line+'" is unclear; the failure is in the wording, not in any source claim.',rejection_scope:'non-source',rejected_source_ids:[],
    findings:[{sentence:line,problem:'wording',reason:'A tired reader cannot tell what the 6 further items are or what the line asks.'}]};
 };
 const {result,note,checks,writes}=await run(env,{write,check});
 assert.ok(note&&!result.fallback,'the full brief went out');
 assert.doesNotMatch(note.content,/konnte heute nicht geschrieben werden/);
 assert.equal(writes.length,1,'the first draft passed: its one finding was on the program\'s line');
 assert.ok(note.content.split('\n').includes(MORE),'with the line the program wrote: '+note.content);
 for(const call of checks)assert.ok(call.context.program_lines.some(p=>p.line===MORE),'named to the checks as the program\'s line');
});
