import {hash} from './records/store.mjs';
import {dueCommand,dueDelivered,dueRows,dueTicked,dueTickedSaid,skippedSelfChecks} from './native-due.mjs';
import {personalOperation} from './personal-operations.mjs';
import {visibleRows} from './visibility.mjs';
import {briefLanguage,dayInWords} from './brief-language.mjs';
import {words} from './brief-words.mjs';
import {dayWords} from './reminder-record.mjs';
import {queueNotice} from './notices.mjs';
import path from 'node:path';

// The notebook's deadline reminders: one note for the obligations that need attention, once per stage,
// and an obligation closed by the completion text it agreed on. Until 18 October 2026 this lived in
// goal-loop.mjs beside a second goal loop of the notebook's own (a decision and a draft worker over an
// endpoint key) that no installation ran: every installer starts the notebook with the original
// assistant, whose goal loop is mc-research, mc-decide and mc-work-run run by Hermes' routines. That
// second loop was removed so there is one; the reminders stayed, here.
// One answer to "is this obligation still open and showing now", shared by the reminders and the
// morning brief's factual fallback so the two never disagree about a closed, snoozed or unstarted one.
export const deadlineLive=(d,now=Date.now())=>!['closed','completed'].includes(d.status)&&(!d.start_at||Date.parse(d.start_at)<=now)&&(!d.snoozed_until||Date.parse(d.snoozed_until)<=now);
// The deadlines as a message may say them: a reminder is called open only when the chats were read today
// (core/reminder-record.mjs). A list or a screen takes query.rows('deadlines') as it is.
export function deadlinesForMessage(store,rows,now=Date.now()){
 if(!rows.some(d=>d.native_slug))return rows;
 const strict=new Map(dueRows(store,new Date(now),{copy:false,strict:true}).map(d=>[d.native_slug,d]));
 return rows.map(d=>d.native_slug&&strict.get(d.native_slug)||d);
}
// Whether a deadline may be named as something still to do, in words that are not its own sentence. Not while the chats of
// a machine do not arrive: then only a message that says so may.
export const mayBeCalledOpen=d=>!d.silent&&(!d.claim||d.claim==='open'||d.claim==='off');
// That line, for a message that says any of these deadlines: [the line] or [].
export const whoIsSilent=deadlines=>deadlines.filter(d=>d.silent).slice(0,1).map(d=>d.silent);
// A deadline as an AI gets it that then words things itself (the chat, an assistant's list_records): one that may not
// be called open comes with the sentence that says why, and without the "open", the date and the band that would say
// otherwise beside it. Its id and hash stay, to close it or put it off with.
export function forAnAssistant(d){
 if(d.status==='closed'||mayBeCalledOpen(d))return d;
 const {id,uid,type,title,native_slug,snoozed_until,completion_check,sentence,_hash}=d;
 return {id,uid,type,title,native_slug,status:'unknown',sentence,note:['Whether it is still to do is not known. Say about it only what its sentence says.',...whoIsSilent([d])].join(' '),completion_check,...(snoozed_until?{snoozed_until}:{}),_hash};
}
// `brief`: the morning brief runs these first and says what the chats closed itself, so they are left out here.
export function remind(job,{store,query,notices,brief=false},now=Date.now()){
 // The check answers 3 when the only thing wrong is a due file that needs a look; that file is said
 // below, so the reminders still run (9 October 2026). A self check naming a connection the daily
 // check does not list is skipped, not a failure (#418); the caller that asks gets its line back.
 // ANY OTHER FAILURE OF THE CHECK IS ONE NOTICE, NEVER THE END OF THE REMINDERS (9 December 2026).
 // Until then every exit but 3 was thrown: one page the owner set to "repeats: daily" by hand made
 // the check exit 1, and from then on the 08:00 reminders and the morning brief failed every day.
 // What it printed is still used, and what went wrong is said once, naming the page.
 if(query.rows('deadlines').some(d=>d.native_file)){
  let output;
  try{output=dueCommand(store,['check']).result;}catch(error){output=error.stdout||'';if(error.status!==3)checkFailed(store,error,notices,now);}
  if(Array.isArray(notices))notices.push(...skippedSelfChecks(output));
 }
 for(const d of query.rows('deadlines').filter(d=>d.status==='open'&&!d.native_file&&d.completion_check?.type==='note-contains')){
  const check=d.completion_check,note=store.get('notes',check.note_id);
  if(note&&!note.is_trashed&&note._hash!==d.completion_baseline_hash&&note.content.includes(check.text)&&Date.parse(note.updated_at)>=Date.parse(d.start_at||d.created_at))personalOperation({store,query},{type:'obligation-complete',id:d.id,evidence:'Local note '+note.id+' revision '+note.revision+' contains the agreed completion text'});
 }
 const rows=query.rows('deadlines'),ticked=brief||!rows.some(d=>d.native_file)?[]:dueTicked(store,new Date(now)).filter(t=>!t.told);
 const due=deadlinesForMessage(store,rows,now).filter(d=>deadlineLive(d,now)&&(d.native_file?d.attention:(d.due_at&&Date.parse(d.due_at)-now<3*86400000||!d.due_at&&d.target_at&&Date.parse(d.target_at)<=now))).sort((a,b)=>Date.parse(a.due_at||a.target_at)-Date.parse(b.due_at||b.target_at));
 const changes=[];
 for(const d of due){const stage=d.native_file?d.band:!d.due_at?'target':Date.parse(d.due_at)<=now?'overdue':'approaching',key=hash([d.id,d.due_at||d.target_at,stage,...(d.native_file?[new Date(now).toISOString().slice(0,10)]:[])]);if(store.get('notifications',key))continue;changes.push({d,stage,key});if(changes.length===3)break;}
 if(!changes.length&&!ticked.length)return {verified:true,silent:true,lines:[]};
 const zone=store.get('settings','installation')?.timezone||'UTC',language=briefLanguage(store),lines=[...ticked.map(t=>t.line),...changes.map(({d,stage})=>reminderLine(d,stage,zone,language,now)),...whoIsSilent(changes.map(c=>c.d))];
 // The note says which day it was said on and which reminder file each line is, so the morning brief can ask for
 // that day's lines again (remindersOn). Whoever finds the note later reads that it is of that day.
 const day=localDay(now,zone),slugs=Object.fromEntries(changes.flatMap(({d},i)=>d.native_file&&d.native_slug?[[lines[ticked.length+i].trim(),d.native_slug]]:[]));
 const note=store.save('notes',{title:'Obligations needing attention',content:[...(Object.keys(slugs).length?['Said on '+dayWords(day,day)+' '+day.slice(0,4)+'. What you finished after that is not in here.']:[]),...lines].join('\n'),source_app:'deadline-reminder',reminder_day:day,...(Object.keys(slugs).length?{reminder_slugs:slugs}:{})});
 for(const {d,stage,key} of changes)store.save('notifications',{id:key,deadline_id:d.id,stage,record_id:note.id,status:'ready'});
 if(ticked.length)dueTickedSaid(store,ticked.map(t=>t.id),{now:new Date(now)});
 if(changes.some(c=>c.d.native_file))dueDelivered(store,changes.filter(c=>c.d.native_file).map(c=>c.d.native_slug),new Date(now));
 return {verified:true,silent:false,record_id:note.id,delivery:'notebook',lines};
}

// The lines of the check's own output that say what went wrong, each reminder named by the page the
// owner opens (Deadlines/<its title>.md), else the first line it said. A file that needs a look is
// left out: the reminders say it every day already. Queued once per wording (notices.mjs keeps one
// notice per id), so it is said once, not every morning, and only a new problem is said again.
// A failure that names no page (a timeout, a busy workspace, a crash) is about the whole check, not
// a page: it says so in other words, once a day, since nothing stays broken in it to point at
// (review of #1442).
function checkFailed(store,error,notices,now){
 const pageOf=slug=>{const record=store.list('deadlines').find(r=>r.native_slug===slug&&!r.moved_to),file=record&&store.file?.(record);return file?path.relative(store.root,file).split(path.sep).join('/'):'due/'+slug+'.md';};
 const lines=String(error.stdout||'').split(/\r?\n/).map(l=>l.trim()).filter(l=>/^(due\/[a-z0-9-]+\.md|world\/events\/|notebook\/)/.test(l)&&!l.includes(': self check skipped: ')&&!/^due\/[a-z0-9-]+\.md needs a look: /.test(l)).map(l=>l.replace(/^due\/([a-z0-9-]+)\.md/,(_,slug)=>pageOf(slug)));
 const zone=store.get('settings','installation')?.timezone||'UTC';
 let id,text,facts;
 if(lines.length){facts=[...new Set(lines)];id='due-check-'+hash(facts).slice(0,16);text='A reminder page could not be checked: '+facts.join(' ')+' Your other reminders are said as usual.';}
 else{const reason=String(error.message||'').split(/\r?\n/).map(l=>l.trim()).find(Boolean)||'the check stopped without saying why';facts=[reason];id='due-check-'+localDay(now,zone)+'-'+hash(facts).slice(0,12);text='Your reminders could not be checked today: '+reason+(/[.!?]$/.test(reason)?'':'.');}
 let fresh=true;try{fresh=queueNotice(store,{id,text,about:'reminders',facts});}catch{}
 if(fresh&&Array.isArray(notices))notices.push(text);
}
const localDay=(at,zone)=>new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at));
// A reminder file says itself (its sentence, as its file wrote it); the notebook's own obligation is
// said in plain words in the language of the person's notes, with its weekday worked out here and its
// year when that is not this year, never a timestamp ("Fictional invoice: due Wednesday 9 December.",
// "Fictional invoice: due Tuesday 5 January 2027.", "Fiktive Rechnung: fällig am Mittwoch, 9. Dezember.").
function reminderLine(d,stage,zone,language,now){
 if(d.sentence)return d.sentence;
 const day=value=>{const local=localDay(value,zone);return dayInWords(local,language,{year:local.slice(0,4)!==localDay(now,zone).slice(0,4)});};
 const key=stage==='target'?'date.target':stage==='overdue'?'date.overdue':'date.due';
 return words(language,key,{title:d.title,day:day(stage==='target'?d.target_at:d.due_at)});
}

// THE DATES THAT NEED A MENTION TODAY, FOR THE MORNING BRIEF (8 December 2026). The brief runs these
// reminders first, and until then their lines went only into a note in the notebook, which nothing
// sends: the brief promises "your dates that are coming up", and an obligation of the notebook's own
// was never said to the person once the brief had said it was. Now the brief carries the dates said
// on its day, at most three, the same on a second run that day. Read through the visibility rule like
// everything else the brief gives a model: a reminder note the person hid stays out.
// A LINE SAID EARLIER IN THE DAY IS ASKED FOR AGAIN, NEVER REPEATED: the chats may have settled it since. One
// that is closed or paused by now is gone, and the others say what may be said now.
// -> Map of each line to its reminder file, '' for an obligation of the notebook's own, and SILENT for the line that the
// chats of a machine stopped arriving, when one of the others needs it.
const SILENT='!';
export function remindersOn(query,day,now=Date.now()){
 const store=query.store,zone=store.get('settings','installation')?.timezone||'UTC',language=briefLanguage(store),lines=new Map();
 const live=deadlinesForMessage(store,query.rows('deadlines'),now).filter(d=>deadlineLive(d,now)),file=new Map(live.filter(d=>d.native_slug).map(d=>[d.native_slug,d]));
 const own=new Set(live.filter(d=>!d.native_file&&(d.due_at||d.target_at)).flatMap(d=>(d.due_at?['overdue','approaching']:['target']).map(stage=>reminderLine(d,stage,zone,language,now).trim())));
 const notes=visibleRows(query,'notes').filter(n=>n.source_app==='deadline-reminder'&&n.reminder_day===day&&!n.is_trashed).sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)));
 for(const note of notes)for(const line of String(note.content||'').split(/\r?\n/).map(l=>l.trim()).filter(Boolean)){
  const slug=note.reminder_slugs?.[line],d=slug&&file.get(slug);
  if(d?.sentence)lines.set(d.sentence.trim(),slug);else if(!slug&&own.has(line))lines.set(line,'');
 }
 const said=[...lines].slice(0,3);
 return new Map([...said,...whoIsSilent(said.flatMap(([,slug])=>file.get(slug)||[])).map(line=>[line,SILENT])]);
}
// A brief that is read again later in the day: each of its date lines (`slugs`, line to reminder file) says what may
// be said now, and one that is settled or paused by now is gone.
export function datesAsNow(query,text,slugs,now=Date.now()){
 if(!slugs||!Object.values(slugs).some(Boolean))return text;
 const file=new Map(query.rows('deadlines').filter(d=>d.native_slug&&deadlineLive(d,now)).map(d=>[d.native_slug,d]));
 const lines=String(text).split('\n').flatMap(line=>{const slug=slugs[line.trim()];return slug?file.get(slug)||[]:line;}),last=lines.findLastIndex(line=>line.sentence);
 return lines.flatMap((line,i)=>line.sentence?[line.sentence,...(i===last?whoIsSilent([line]):[])]:line).join('\n').replace(/\n{3,}/g,'\n\n').trim();
}
