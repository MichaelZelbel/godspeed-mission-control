// THE WEEKLY CHECK (ticket #1650). The weekly review (starter-godspeed/skills/weekly-review) files the
// inbox and catches two pages that disagree, but three things slipped through although the data is
// there: a deadline that passed with nothing showing it was done, a day that holds two commitments or
// overlapping events, and a page whose current state is older than its own newest history line. They are
// mechanical facts, so this finds them every time and the review leads with them. It changes no
// deadline, page or calendar entry itself (reading the chats first closes what they call done), and it never
// prints a calendar's link (calendarEvents gives titles, times and the calendar's label, nothing else).
//
//   1. past-last-day  an open deadline whose last day passed. A target day is never one.
//   2. overlap        two timed events that overlap, 7 days back to 7 days ahead (not two repeating ones).
//   3. busy-day       a day with two or more anchors in that span. An anchor is a deadline's last day, a
//                     deadline's target day when it differs from the last day, or a one-off calendar event.
//                     A repeating event of any rhythm is never an anchor, so a weekday stand-up does not
//                     flag every day. It still counts for overlaps, but two repeating events never do.
//   4. stale-state    a page in the current-state-and-log form (starter-godspeed/.claude/hooks/
//                     history-is-append-only.js, whose parser is read here) whose state line is older than
//                     a log line about the same key, or whose newest log line is newer than every state line.
// Then what could not be checked, said plainly.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {calendarEvents} from './brief-calendar.mjs';
import {whoIsSilent} from './deadline-reminders.mjs';
import {readTheRecordFirst} from './reminder-record.mjs';
import {localParts,addDays} from '../../third-party/addons/godspeed-coach/lib/clock.mjs';

const require_=createRequire(import.meta.url);
const {parsePage}=require_('../../starter-godspeed/.claude/hooks/history-is-append-only.js');

export const WINDOW_DAYS=7;
const DAY=/^\d{4}-\d{2}-\d{2}$/;
const RANK={'past-last-day':1,overlap:2,'busy-day':3,'stale-state':4};
const zoneOf=store=>store.get('settings','installation')?.timezone||'UTC';
const rel=(store,file)=>path.relative(store.root,file).split(path.sep).join('/');

// Every deadline row the program reads, worded as for a message: this is sent to the person.
function deadlineRows(store,day){
 const {createDueCommands}=require_('../../tools/due.js');
 return createDueCommands({root:store.root,commandArgs:[],date:day,store,copy:false}).stateRows(day,false,{strict:true});
}

export function pastLastDay(store,day,rows){
 return rows.filter(r=>r.state==='open'&&DAY.test(r.lastDay||'')&&r.lastDay<day).sort((a,b)=>a.lastDay.localeCompare(b.lastDay)||a.slug.localeCompare(b.slug)).map(r=>{
  const file=store.fileOf?.get('deadlines/due-'+r.slug);
  return {kind:'past-last-day',day:r.lastDay,slug:r.slug,summary:r.claim==='told'||r.claim==='unknown'?r.sentence:'"'+r.title+'" is open and its last day, '+r.lastDay+', has passed.',source:file?rel(store,file):'due/'+r.slug+'.md'};
 });
}

const hm=(iso,zone)=>localParts(new Date(iso),zone).hm;
const dayOf=(iso,zone)=>localParts(new Date(iso),zone).date;
// The same entry kept in two calendars counts once.
const distinct=events=>[...new Map(events.map(e=>[e.title+'\n'+e.start+'\n'+(e.end||''),e])).values()];
const repeating=e=>!!e.repeat; // a repeat of any rhythm: a standing arrangement, not a commitment of its own

export function overlaps(events,zone,{from,to}){
 const timed=distinct(events).filter(e=>!e.allDay&&Number.isFinite(Date.parse(e.start))&&Number.isFinite(Date.parse(e.end||'')));
 const out=[];
 for(let i=0;i<timed.length;i++)for(let j=i+1;j<timed.length;j++){
  const a=timed[i],b=timed[j];
  if(!(Date.parse(a.start)<Date.parse(b.end)&&Date.parse(b.start)<Date.parse(a.end)))continue;
  if(repeating(a)&&repeating(b))continue; // two standing arrangements are not a double booking
  const day=dayOf(a.start<b.start?a.start:b.start,zone);
  if(day<from||day>to)continue;
  const [x,y]=Date.parse(a.start)<=Date.parse(b.start)?[a,b]:[b,a];
  const where=x.calendar===y.calendar?'in the calendar "'+x.calendar+'"':'in the calendars "'+x.calendar+'" and "'+y.calendar+'"';
  out.push({kind:'overlap',day,summary:'On '+day+' "'+x.title+'" ('+hm(x.start,zone)+'-'+hm(x.end,zone)+') and "'+y.title+'" ('+hm(y.start,zone)+'-'+hm(y.end,zone)+') overlap, '+where+'.',
   source:'calendar "'+x.calendar+'" '+day+' '+hm(x.start,zone)+(x.calendar===y.calendar?'':'; calendar "'+y.calendar+'" '+hm(y.start,zone))});
 }
 return out.sort((p,q)=>p.day.localeCompare(q.day)||p.summary.localeCompare(q.summary));
}

export function busyDays(events,rows,zone,{from,to}){
 const byDay=new Map(),add=(day,what)=>{if(day>=from&&day<=to){if(!byDay.has(day))byDay.set(day,[]);byDay.get(day).push(what);}};
 for(const e of distinct(events)){
  if(repeating(e))continue; // only one-off events are anchors
  if(e.allDay){for(let d=String(e.start).slice(0,10);d<String(e.end||addDays(d,1))&&d<=to;d=addDays(d,1))add(d,{what:'"'+e.title+'" (all day)',source:'calendar "'+e.calendar+'" '+d});}
  else add(dayOf(e.start,zone),{what:'"'+e.title+'" ('+hm(e.start,zone)+')',source:'calendar "'+e.calendar+'" '+dayOf(e.start,zone)+' '+hm(e.start,zone)});
 }
 for(const r of rows.filter(r=>r.state==='open'||r.state==='unopened')){
  const perhaps=r.claim==='told'||r.claim==='unknown'?' (which may already be done)':'';
  if(DAY.test(r.lastDay||''))add(r.lastDay,{what:'the last day of "'+r.title+'"'+perhaps,source:'due/'+r.slug});
  if(DAY.test(r.targetDay||'')&&r.targetDay!==r.lastDay)add(r.targetDay,{what:'the day you would like "'+r.title+'" done'+perhaps,source:'due/'+r.slug});
 }
 return [...byDay.entries()].filter(([,list])=>list.length>=2).sort(([a],[b])=>a.localeCompare(b)).map(([day,list])=>({kind:'busy-day',day,
  summary:day+' holds '+list.length+' commitments: '+list.map(l=>l.what).join(', ')+'.',source:list.map(l=>l.source).join('; ')}));
}

const norm=key=>String(key).trim().toLowerCase();
export function unreadableLines(text,file){
 const page=parsePage(text);
 return page.format?page.unreadable.map(u=>file+':'+u.line):[];
}

export function staleState(text,file){
 const page=parsePage(text);
 if(!page.format||!page.log.length)return [];
 const out=[],newest=page.log.reduce((a,b)=>(b.date>=a.date?b:a));
 let accounted=false;
 for(const s of page.state){
  const later=page.log.filter(l=>norm(l.key)===norm(s.key)&&l.date>s.date).sort((a,b)=>b.date.localeCompare(a.date)||b.line-a.line)[0];
  if(!later)continue;
  if(later===newest)accounted=true;
  out.push({kind:'stale-state',day:later.date,key:s.key,line:s.line,summary:'The state of "'+s.key+'" says '+s.date+', but the log has a newer line about it ('+later.date+': '+later.text.slice(0,80)+').',source:file+':'+s.line});
 }
 if(!accounted&&!page.state.some(s=>s.date>=newest.date)){
  out.push({kind:'stale-state',day:newest.date,key:newest.key,line:newest.line,summary:'The newest log line ('+newest.date+', "'+newest.key+'") is newer than every state line on the page.',source:file+':'+newest.line});
 }
 return out;
}

// Every page of observations/ in the form, except MEMORY.md.
export function stalePages(store){
 const out=[],unread=[],lines=[],folder=path.join(store.root,'observations');
 const walk=dir=>{
  let names;try{names=fs.readdirSync(dir,{withFileTypes:true});}catch{return;}
  for(const e of names){
   const full=path.join(dir,e.name);
   if(e.isDirectory()&&!e.isSymbolicLink()&&!e.name.startsWith('.'))walk(full);
   else if(e.isFile()&&e.name.endsWith('.md')&&e.name.toLowerCase()!=='memory.md'){
    const file=rel(store,full);
    let text;try{text=fs.readFileSync(full,'utf8');}catch{unread.push(file);continue;}
    try{out.push(...staleState(text,file));lines.push(...unreadableLines(text,file));}catch{unread.push(file);}
   }
  }
 };
 walk(folder);
 return {problems:out,unread,lines};
}

// {date, from, to, problems: [{kind, day, summary, source, ...}], not_checked: [string]}.
// readEvents: what reads the calendars (the tests give a fake one). The chats are read before a deadline is called
// open, as for the brief, and the calendars meanwhile, so that an assistant's time for one command is enough for both.
export async function weekCheck(store,{date,now=new Date(),signal=null,readEvents=calendarEvents,readFirst=readTheRecordFirst}={}){
 const zone=zoneOf(store),today=DAY.test(date||'')?date:localParts(now,zone).date,from=addDays(today,-WINDOW_DAYS),to=addDays(today,WINDOW_DAYS);
 const problems=[],notChecked=[];
 const calendars=Promise.resolve().then(()=>readEvents(store,{first:from,last:to,now,signal})).catch(()=>null);
 await readFirst(store);
 let rows=[];
 try{rows=deadlineRows(store,today);}catch{notChecked.push('The deadlines could not be read, so none were checked.');}
 for(const r of rows.filter(r=>r.state==='needs-a-look'))notChecked.push('The reminder file '+(r.file||'due/'+r.slug+'.md')+' could not be read ('+String(r.problem||'it needs a look').slice(0,120)+'), so it was not checked.');
 notChecked.push(...whoIsSilent(rows));
 problems.push(...pastLastDay(store,today,rows));
 let events=[];
 try{
  const read=await calendars;
  events=read.events;
  for(const x of read.errors||[])notChecked.push('Some events of the calendar "'+x.label+'" could not be read ('+(x.codes||[]).join(', ')+'; '+x.count+' in all), so they were not checked.');
  for(const c of read.notChecked)notChecked.push(c.kind==='no-link-here'?'The calendar "'+c.label+'" keeps its link on another computer, so its events were not checked here.':'The calendar "'+c.label+'" could not be read ('+c.kind+'), so its events were not checked.');
 }catch{notChecked.push('The calendars could not be read, so no event was checked.');}
 problems.push(...overlaps(events,zone,{from,to}),...busyDays(events,rows,zone,{from,to}));
 const pages=stalePages(store);
 problems.push(...pages.problems);

 for(const at of pages.lines)notChecked.push('The line '+at+' is not in the form of the state and log lines, so it was not checked.');
 for(const file of pages.unread)notChecked.push('The page '+file+' could not be read, so its state was not checked.');
 problems.sort((a,b)=>RANK[a.kind]-RANK[b.kind]||a.day.localeCompare(b.day)||a.summary.localeCompare(b.summary));
 return {date:today,from,to,problems,not_checked:notChecked.filter(Boolean)};
}

export function weekCheckText(result){
 const lines=['Weekly check, as of '+result.date+' (events from '+result.from+' to '+result.to+').'];
 if(!result.problems.length)lines.push('No problems found.');
 else{lines.push('Problems ('+result.problems.length+'), the most urgent first:');result.problems.forEach((p,i)=>lines.push((i+1)+'. '+p.summary+' Source: '+p.source+'.'));}
 if(result.not_checked.length){lines.push('Not checked:');for(const n of result.not_checked)lines.push('- '+n);}
 return lines.join('\n')+'\n';
}
