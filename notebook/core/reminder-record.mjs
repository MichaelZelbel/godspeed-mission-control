// A REMINDER IS CALLED OPEN ONLY AFTER THE RECORD WAS READ.
//
// A reminder is open until somebody closes it, so every failure to close one used to end in a false
// "still to do": the person had finished it in a chat, no closing was written, and the next morning
// told them to do it. This module turns that default around. It holds one rule:
//
//   No text a person or an assistant reads may present a reminder as open unless everything recorded
//   since that reminder began was read for that reminder and nothing in it says otherwise. If it was
//   not read, the text says so.
//
// THREE PARTS, in this order below:
//   1. What was read. Every exchange of the prompt archive has a mark (its id and a print of what both
//      sides said). The ledger, .godspeed/reminder-record.json on this machine, keeps blocks of marks and for
//      each block the reminders it was read for. What is not in there was not read, whatever its date. One
//      reading overlooks something now and then, so a block counts as read after two: whole, and in two halves.
//   2. The reading (readReminderRecord). Nothing is found by searching, because searching misses: each
//      block goes to the AI whole, with a made-up probe in it that shows whether it was really read.
//      What is found is looked at once more by itself. An answer that would close the reminder, or have it
//      called open all the same, is checked by a question that looks for the mistake. Before it is closed, somebody
//      who is not told the reminder says which thing was finished, and only when that is this very thing and not
//      another one of its kind is it closed with its quote, through the same door as `mc-due done`.
//   3. What may be said (createReminderGate). Every text about a reminder asks here first.
//
// The AI's five questions, and the check of its replies, are in reminder-questions.mjs. The AI is never
// asked while the workspace lock is held, and a missing or failing AI changes words, never stops a message.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {runChild} from './child-process.mjs';
import {atomic,hash,withFileLockAsync} from './records/store.mjs';
import {readForgotten,isForgotten} from './forgotten-chats.mjs';
import {archiveMarks,archiveRows,instant,markOf,nameless,redactionTerms,silentMachines} from './prompt-archive.mjs';
import {foundRequest,checkFound,settleRequest,checkSettled,doubtRequest,checkDoubt,whichRequest,checkWhich,sameRequest,checkSame,placeOf} from './reminder-questions.mjs';
import {createDueRecords} from './due-records.mjs';
import {assistantConfiguration} from './running-notebook.mjs';
import {machineDevice} from './device-id.mjs';

const require_=createRequire(import.meta.url);
const {logDays,repeatOf,isDate}=require_('../../tools/due-files.js');

export const RECORD_TYPE='reminder_record';
export const RECORD_ID='current';
export const LEDGER_FILE='reminder-record.json';
// How old a complete reading may be: for a message somebody is sent, and for a list or a screen.
export const MESSAGE_MS=3*3600000;
export const SCREEN_MS=26*3600000;
const DAY_MS=86400000;
// One block: at most this many characters and this many exchanges.
const BLOCK_CHARS=60000,BLOCK_ROWS=80;
// A long text is never cut, it is read in parts that overlap: [read whole up to, size of a part].
const PERSON_PART=[6000,5700],ANSWER_PART=[3000,2700],OVERLAP=300;
const PER_CALL=40,ATTEMPTS=3,CALL_MS=120000,LAST_CALL_MS=15000;
// THE TIME OF ONE READING (scripts/reminder-record.mjs). READ_MS is for whether an AI is connected, this computer's
// collector and every question. What may still come after it is, in all, less than STOP_AFTER_MS, when whoever started
// it stops it: the last question runs CALL_EXTRA_MS over, closing and saving each wait LOCK_MS for the workspace, and
// 20 seconds are left for the writing itself (5 + 10 + 10 + 20 = 45). Both together are 165 seconds, because an
// assistant gives a command about three minutes. A closing that did not get the workspace is made by the next reading
// from what the ledger holds, and until then it is told. So is one that could not be begun within CLOSING_MS of those
// 20 seconds: a closing takes a second in a notebook of 4,000 records on Windows and more than three in one of 12,000,
// because every save looks at every file, and the last one begun and the final save have to end as well.
export const READ_MS=120000,STOP_AFTER_MS=45000,CALL_EXTRA_MS=5000,LOCK_MS=10000,CLOSING_MS=8000;
// The second look: at most this many exchanges something was found in and windows, and this many characters of talk in
// all. An exchange with a find that may be the word that settles it goes before the others.
const ABOUT_SHOWN=60,WINDOWS_ASKED=40,ABOUT_CHARS=100000,CONTEXT_CHARS=40000,DECISIVE=['done','called_off','unclear'];
export const SOURCE='the record of your chats';

// What "now" is. GODSPEED_NOW (a moment written as 2027-03-12T08:00:00Z) replays another moment: what the
// archive holds after it does not exist then. Only used when it is set.
export function clockNow(env=process.env){
 const at=Date.parse(String(env.GODSPEED_NOW||'').trim());
 return Number.isFinite(at)?new Date(at):new Date();
}
const notYet=(at,now)=>!!process.env.GODSPEED_NOW&&at>now.getTime();
export const ledgerFile=root=>path.join(root,'.godspeed',LEDGER_FILE);
const zoneOf=store=>{const zone=store?.get('settings','installation')?.timezone;try{new Intl.DateTimeFormat('en',{timeZone:zone});return zone||'UTC';}catch{return 'UTC';}};
// A moment on the person's own clock. (Nothing outside notebook/ and tools/ is imported here: tools/due.js runs where only
// those two are.)
const CLOCKS=new Map();
function localParts(at,zone){
 if(!CLOCKS.has(zone))CLOCKS.set(zone,new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}));
 const p=Object.fromEntries(CLOCKS.get(zone).formatToParts(at).map(x=>[x.type,x.value]));
 return {date:p.year+'-'+p.month+'-'+p.day,hm:p.hour+':'+p.minute};
}
const dayAt=(ms,zone)=>Number.isFinite(ms)?localParts(new Date(ms),zone).date:'';
// Whether an AI is connected at all, as the notebook's own routines see it.
export const hasAI=root=>{const {assistantFile,providerFile}=assistantConfiguration(root);return !!assistantFile||fs.existsSync(providerFile);};

// ================================================================ 1. what was read

// A reminder, as the reading needs it. `start` is the day it began: the day it was made or its first
// window's first day, whichever is earlier. `n` in the ledger belongs to what it says (`def`), so a
// reminder with a new title is a new question and is read again.
export function reminderSubject(o,reopened=[]){
 const first=o.strips.map(s=>s.from).filter(isDate).sort()[0],made=logDays(o)[0];
 const kind=String(o.head['SELF-CHECK']||'none').trim().toLowerCase();
 return {slug:o.slug,title:o.head['TITLE']||o.slug,doneWhen:String(o.head['DONE-WHEN']||'').trim(),repeats:!!repeatOf(o.head['REPEATS']),
  made:made||'',start:[first,made].filter(Boolean).sort()[0]||'',
  // A key's reminder (secrets/expires.txt) lives on that file's date: only a new date there may close it, or its next life would never be reminded of.
  closable:['none','secret-changed','connection-ok','file-newer'].includes(kind),
  open:!o.dropped&&!o.problem,windows:o.dropped||o.problem?[]:o.strips.filter(s=>s.state==='open').map(s=>({from:s.from||'',to:s.to||'',target:s.moved||s.target||''})),
  reopened};
}
const definition=s=>hash([s.title,s.doneWhen].map(t=>String(t||'').replace(/\s+/g,' ').trim())).slice(0,12);
// A day before, because the day is the person's and the archive's times are UTC.
const startOf=s=>s.start?Date.parse(s.start+'T00:00:00Z')-DAY_MS:-Infinity;
// Every reminder that could still be done: one with an open window (not yet begun, or paused, as well), and a
// repeating one between two windows, so that its next window does not start with a gap in what was read.
const takesPart=s=>s.open&&(s.windows.length>0||s.repeats);
// What the notebook of this mission control holds, through the one reader of its records (due-records.mjs).
const noFiles={needsALook:()=>[],worldEvents:()=>[],parseFile:()=>null,unreadable:()=>null};
function subjectsOf(store){
 const keep=createDueRecords({store,files:noFiles});
 return {list:()=>keep.slugs().map(slug=>reminderSubject(keep.parseFile(slug),keep.reopened(slug))),
  get:slug=>{const o=keep.parseFile(slug);return o?reminderSubject(o,keep.reopened(slug)):null;}};
}

// The pieces of one exchange that are read, by its mark alone: what the person said and what was answered.
const parts=(length,[whole,size])=>!length?0:length<=whole?1:Math.ceil(length/size);
function segmentsOf(mark){
 const person=parts(mark.said,PERSON_PART),answer=parts(mark.answer,ANSWER_PART),of=Math.max(person,answer);
 const name=mark.id+':'+mark.print;
 return Array.from({length:of},(_,k)=>({key:name+(of>1?':'+(k+1)+'/'+of:''),k,of,person,answer,
  size:(k<person?mark.said/person:0)+(k<answer?mark.answer/answer:0)+(k?OVERLAP*2:0)}));
}

// A block: its keys in two halves, and the reminders it was read for, as a whole and each half by itself.
const block=(keys,whole=[],half=[])=>{const middle=Math.ceil(keys.length/2);return {keys:[keys.slice(0,middle),keys.slice(middle)],read:[[...whole],[...half],[...half]]};};
const keysOf=({keys},part=0)=>part?keys[part-1]:keys.flat();

const emptyLedger=()=>({version:2,began:'',ai:true,next:1,blocks:[],reminders:{}});
// What is known about the reminders, without what came from a chat the person asked to forget (2.0.14), or null when
// nothing did. The list names those exchanges, and every finding has the id and the time of its exchange. A second look
// goes with it when it was given an exchange of such a chat to read (`saw`), because its own words may come from there.
// One from before 2.0.14 does not say what it was given, so it goes when it has words of its own. Losing a look costs a
// new one and nothing else.
export function withoutForgottenChats(reminders,list){
 if(!list.requests.length)return null;
 const mine=(ex,at)=>!!ex&&isForgotten({id:ex,at:Number.isFinite(at)?new Date(at).toISOString():''},list),gone=[],out={};let changed=false;
 for(const [slug,entry] of Object.entries(reminders||{})){
  const items=(entry.items||[]).filter(i=>!mine(i.ex,i.at)||void gone.push({slug,quote:i.quote})),answers=Object.values(entry.look?.windows||{});
  const look=entry.look&&!answers.some(a=>mine(a.ex,a.at))&&!(entry.look.saw?entry.look.saw.some(([ex,at])=>mine(ex,at)):items.length<entry.items.length||answers.some(a=>a.left||a.unchecked?.thing))?entry.look:null;
  if(items.length===(entry.items||[]).length&&look===(entry.look||null)){out[slug]=entry;continue;}
  for(const a of entry.look&&!look?answers:[])if(a.quote)gone.push({slug,quote:a.quote});
  out[slug]={...entry,items,look};changed=true;
 }
 return changed?{reminders:out,gone}:null;
}
// A ledger that cannot be read is an empty one: it costs a new reading and nothing else.
export function readLedger(root,text=null){
 let data=null;try{data=JSON.parse(text??fs.readFileSync(ledgerFile(root),'utf8'));}catch{return null;}
 if(data?.version!==2||!Array.isArray(data.blocks)||!data.reminders||typeof data.reminders!=='object'||!Number.isInteger(data.next))return null;
 if(!data.blocks.every(b=>[[b?.keys,2],[b?.read,3]].every(([lists,n])=>Array.isArray(lists)&&lists.length===n&&lists.every(Array.isArray))))return null;
 const less=withoutForgottenChats(data.reminders,readForgotten(root));
 return less?{...data,reminders:less.reminders}:data;
}
// The ledger is on this computer only, so the list of chats to be forgotten is all there is to clean it by: the hourly
// run calls this (forget-chat.mjs), and every reading saves the ledger as it was read. Whether anything went.
export async function forgetInLedger(root){
 const file=ledgerFile(root);if(!fs.existsSync(file))return false;
 return withFileLockAsync(file+'.lock',()=>{const ledger=readLedger(root);if(!ledger||JSON.stringify(ledger)===fs.readFileSync(file,'utf8'))return false;saveLedger(root,ledger);return true;},{timeoutMs:LOCK_MS});
}
// The same for a reader that asks many times a minute (the screens of the notebook): read again only when it changed.
let LAST=null;
function ledgerNow(root){
 const file=ledgerFile(root);let stamp='';try{const s=fs.statSync(file);stamp=[file,s.ino,s.size,s.mtimeMs,readForgotten(root).stamp].join('|');}catch{return null;}
 if(LAST?.stamp!==stamp)LAST={stamp,ledger:readLedger(root)};
 return LAST.ledger;
}
const INDEX=new WeakMap();
function unreadOnce(ledger,marks){
 const known=INDEX.get(ledger);if(known?.marks===marks)return known.unread;
 const unread=unreadIn(ledger,marks);INDEX.set(ledger,{marks,unread});return unread;
}
const saveLedger=(root,ledger)=>{fs.mkdirSync(path.dirname(ledgerFile(root)),{recursive:true});atomic(ledgerFile(root),JSON.stringify(ledger));};

// What of the archive was not read, asked for one reminder at a time. `marks` are the exchanges that exist now.
// An exchange without a time that can be read counts for every reminder.
function unreadIn(ledger,marks){
 const loose=[],times=[],read=[],readings=new Map();
 for(const b of ledger.blocks)b.read.forEach((numbers,part)=>{
  const i=read.push(new Set(numbers))-1;times.push([]);
  for(const key of keysOf(b,part))readings.set(key,[...readings.get(key)||[],i]);
 });
 for(const mark of marks)for(const {key} of segmentsOf(mark)){
  const at=Number.isFinite(mark.at)?mark.at:Infinity,both=readings.get(key);
  if(!both)loose.push(at);else for(const i of both)times[i].push(at);
 }
 for(const list of [loose,...times])list.sort((a,b)=>a-b);
 const earliest=(list,from)=>{let low=0,high=list.length;while(low<high){const mid=(low+high)>>1;if(list[mid]>=from)high=mid;else low=mid+1;}return list[low];};
 // The time of the earliest exchange at or after `from` that was not read for reminder `n`, or null.
 return (n,from)=>{
  const open=[earliest(loose,from)];
  times.forEach((list,i)=>{if(!read[i].has(n))open.push(earliest(list,from));});
  const found=open.filter(at=>at!==undefined);
  return found.length?Math.min(...found):null;
 };
}
// The same question for a machine that only has the synced record: a fingerprint of each day it was read with.
const dayMarks=marks=>{
 const days=new Map();
 for(const mark of marks){const keys=segmentsOf(mark).map(s=>s.key);if(!keys.length)continue;const day=Number.isFinite(mark.at)?new Date(mark.at).toISOString().slice(0,10):'undated';if(!days.has(day))days.set(day,{keys:[],times:[]});const d=days.get(day);d.keys.push(...keys);d.times.push(mark.at);}
 return days;
};
const fingerprint=keys=>hash([...keys].sort()).slice(0,12);
function unreadAgainst(days,began,marks){
 const now=dayMarks(marks);
 return (_,from)=>{
  const first=Number.isFinite(from)?new Date(from).toISOString().slice(0,10):'';let open=null;
  for(const [day,{keys,times}] of now){
   if(day<first||days[day]===fingerprint(keys))continue;
   const times_=times.filter(Number.isFinite),later=times_.filter(at=>at>=began);
   const at=Math.min(...(later.length?later:times_.length?times_:[Infinity]));
   if(open===null||at<open)open=at;
  }
  return open;
 };
}

// ================================================================ what was found, and what it means for one window

// When the person put this window back last, or -Infinity. Whatever was said up to then, and the exchange the
// closing rested on, is no evidence for it any more.
const putBack=(subject,from)=>{
 const mine=subject.reopened.filter(r=>!r.window||r.window===from);
 return {at:Math.max(-Infinity,...mine.map(r=>r.at)),exchanges:new Set(mine.map(r=>r.exchange).filter(Boolean))};
};
const counts=(back,item)=>!back.exchanges.has(item.ex)&&(item.at===null||item.at>back.at);
// What the second look answered about a window, while nothing was found since and its words still count.
function answerFor(entry,subject,from,back=putBack(subject,from)){
 const look=entry.look,answer=look?.windows?.[from];
 return answer&&entry.items.every(item=>look.covered.includes(item.id)||!counts(back,item))&&(answer.answer==='other'||counts(back,answer))?answer:null;
}
// What the record says about one window of a reminder: null (nothing), or what was found. `answer` is then
// 'finished' or 'called_off' (looked at and checked), 'waiting' or 'part', 'kept' (the check found that it does not
// finish it, or that it was another thing of its kind, or something newer could not be shown), 'careful' (the check
// found that it cannot be called open either), or 'heard' while the second look or its check is still missing.
function standing(entry,subject,from){
 const back=putBack(subject,from),heard=(entry?.items||[]).filter(item=>counts(back,item));
 if(!heard.length)return null;
 const answer=answerFor(entry,subject,from,back);
 if(answer&&!answer.unchecked)return answer.answer==='other'?null:answer;
 const last=heard.reduce((a,b)=>(b.at??Infinity)>=(a.at??Infinity)?b:a);
 return {answer:'heard',state:last.state,ex:last.ex,at:last.at,day:last.day,who:last.who,quote:last.quote,left:''};
}

// ================================================================ 2. the reading

const slice=(text,k,of)=>{const size=Math.ceil(text.length/of);return text.slice(Math.max(0,k*size-(k?OVERLAP:0)),(k+1)*size);};
// One segment of an exchange as the AI gets it, with the private names taken out.
function exchangeOf(row,segment,zone,clean){
 const at=instant(row.at),person=clean(row.said),answer=clean(row.answer),{k,of}=segment;
 return {row:row.id,at:Number.isFinite(at)?at:null,day:dayAt(at,zone),...(of>1?{part:(k+1)+' of '+of+' of one long exchange',span:[k,segment.person,segment.answer]}:{}),
  ...(k&&person?{began:person.slice(0,200)}:{}),person:k<segment.person?slice(person,k,segment.person):'',assistant:k<segment.answer?slice(answer,k,segment.answer):''};
}
const itemOf=({exchange:e,state,quote,who})=>({id:hash([e.row,state,quote,e.part]).slice(0,10),ex:e.row,at:e.at,day:e.day,who,state,quote,...(e.part?{span:e.span}:{})});

// New segments go into new blocks, whatever their date, so a chat that arrives days late is read.
function addBlocks(ledger,segments){
 const known=new Set(ledger.blocks.flatMap(b=>keysOf(b)));let keys=[],size=0;
 const close=()=>{if(keys.length)ledger.blocks.push(block(keys));keys=[];size=0;};
 for(const s of segments){
  if(known.has(s.key))continue;
  if(keys.length&&(size+s.size>BLOCK_CHARS||keys.length>=BLOCK_ROWS))close();
  keys.push(s.key);size+=s.size;
 }
 close();
}
// Neighbours that were read for the same reminders become one block again, so a year of short runs does not turn
// into hundreds of questions when one reminder has to be read from the start. A block no reply could be used for
// becomes two, so that one exchange the AI cannot deal with does not keep seventy-nine others unread. Marks nobody
// asks about any more go.
function tidyBlocks(ledger,segment){
 const alive=new Set(Object.values(ledger.reminders).map(r=>r.n)),out=[],same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const blocks=ledger.blocks.flatMap(b=>{
  const [a,c]=b.keys.map(keys=>keys.filter(key=>segment.has(key))),[whole,first,second]=b.read.map(numbers=>numbers.filter(n=>alive.has(n)).sort((x,y)=>x-y));
  if(!a.length||!c.length)return a.length||c.length?[{...block([...a,...c],whole,a.length?first:second),failed:b.failed}]:[];
  if(b.failed)return [{...block(a,whole,first),failed:true},{...block(c,whole,second),failed:true}];
  return [same(first,second)?block([...a,...c],whole,first):{keys:[a,c],read:[whole,first,second]}];
 });
 const time=b=>Math.max(...keysOf(b).map(key=>segment.get(key).at)),size=b=>keysOf(b).reduce((sum,key)=>sum+segment.get(key).size,0);
 for(const b of blocks.sort((a,c)=>time(a)-time(c))){
  const last=out.at(-1);
  if(last&&!last.failed&&!b.failed&&same(last.read,b.read)&&same(b.read[1],b.read[2])&&keysOf(last).length+keysOf(b).length<=BLOCK_ROWS&&size(last)+size(b)<=BLOCK_CHARS)out[out.length-1]=block([...keysOf(last),...keysOf(b)],b.read[0],b.read[1]);
  else out.push(b);
 }
 ledger.blocks=out;
}

// Everything found about one reminder with the talk around it: each exchange something was found in, and the two
// before and the two after it in the same conversation. What the assistant said after a finished task comes with the
// words of the person that started it, however long ago those were. A long one keeps its beginning, its end and the
// passage each thing was found in.
function talkAround(items,rowOf,byPlace,zone,clean){
 const take=new Map();
 for(const item of items){
  const row=rowOf.get(item.ex);if(!row)continue;
  const talk=byPlace.get(row.place),i=talk.indexOf(row);
  for(const near of [...talk.slice(Math.max(0,i-2),i+3),rowOf.get(row.continues)])if(near&&!take.has(near.id))take.set(near.id,{row:near,about:[]});
  take.get(row.id).about.push(item);
 }
 const all=[...take.values()],about=all.filter(t=>t.about.length).length;
 const shorten=(text,limit,found,side)=>{
  if(text.length<=limit)return text;
  const keep=[[0,limit/4],[text.length-limit/4,text.length]];
  for(const item of found){
   const at=placeOf(text,item.quote),count=item.span?.[side==='person'?1:2],size=Math.ceil(text.length/(count||1));
   if(at>=0)keep.push([at-limit/4,at+limit/4+item.quote.length]);
   else if(item.span&&item.span[0]<count&&!item.quote)keep.push([item.span[0]*size-OVERLAP,(item.span[0]+1)*size]);
  }
  const joined=[];
  for(const [a,b] of keep.map(([a,b])=>[Math.max(0,a|0),Math.min(text.length,b|0)]).sort((a,b)=>a[0]-b[0])){const last=joined.at(-1);if(last&&a<=last[1])last[1]=Math.max(last[1],b);else joined.push([a,b]);}
  return joined.map(([a,b])=>text.slice(a,b)).join(' ... ');
 };
 return all.sort((a,b)=>(instant(a.row.at)||0)-(instant(b.row.at)||0)).map(({row,about:found})=>{
  const at=instant(row.at),limit=found.length?Math.min(9000,ABOUT_CHARS/about/2):Math.min(1500,CONTEXT_CHARS/(all.length-about)/2);
  return {row:row.id,at:Number.isFinite(at)?at:null,day:dayAt(at,zone),about:found.length>0,person:shorten(clean(row.said),limit,found,'person'),assistant:shorten(clean(row.answer),limit,found,'answer')};
 }).filter(e=>e.person||e.assistant);
}

// The doors of the program that owns the reminders (tools/due.js), for a caller that hands none over.
const doors=store=>({
 reminders:()=>subjectsOf(store).list(),
 close:(closings,more)=>require_('../../tools/due.js').createDueCommands({root:store.root,commandArgs:[],store}).closeFromRecord(closings,more),
});
// Whether this machine is the one that runs the routines: only it writes the synced record.
const runsTheRoutines=(store,root)=>{const owner=store.get('settings','installation')?.owner;return !owner||owner===machineDevice(root).id;};

// READ WHAT WAS NOT READ YET, and close what the record shows to be done. `model({system,prompt,timeout_ms,
// max_tokens})` resolves to the AI's reply or throws. At most `maxCalls` calls, `concurrency` at a time, and none
// that could not end within `maxMs` (or by `deadline`, for a caller whose time began before this). Everything it learns is in the ledger after each answer, so a run that is cut
// off loses nothing but the question it was at.
export async function readReminderRecord({root,store,model,maxMs=READ_MS,clock=Date.now,deadline=clock()+maxMs,now=clockNow(),timezone=zoneOf(store),rows=archiveRows(root),terms=redactionTerms(),maxCalls=40,concurrency=3,reminders=doors(store).reminders,close=doors(store).close,random=Math.random}){
 fs.mkdirSync(path.join(root,'.godspeed'),{recursive:true});
 return withFileLockAsync(ledgerFile(root)+'.lock',()=>readLocked({root,store,model,now,timezone,rows,terms,maxCalls,deadline,concurrency,reminders,close,random,clock}),{timeoutMs:Math.max(1,deadline-clock())});
}
async function readLocked({root,store,model,now,timezone:zone,rows,terms,maxCalls,deadline,concurrency,reminders,close,random,clock}){
 const clean=nameless(terms),began=now.toISOString();
 rows=rows.filter(row=>!notYet(instant(row.at),now));
 const marks=rows.map(markOf),rowOf=new Map(rows.map(r=>[r.id,r]));
 const ledger=readLedger(root)||emptyLedger();ledger.ai=true;
 // ---- the reminders, each with its number in the ledger
 const everyone=reminders(),subjects=everyone.filter(takesPart),entryOf=s=>ledger.reminders[s.slug];
 for(const slug of Object.keys(ledger.reminders))if(!everyone.some(s=>s.slug===slug))delete ledger.reminders[slug];
 for(const s of subjects){const def=definition(s);if(entryOf(s)?.def!==def)ledger.reminders[s.slug]={n:ledger.next++,def,read_at:'',items:[],look:null};}
 // ---- the exchanges since the first of them began
 const earliest=Math.min(Infinity,...subjects.map(startOf)),segment=new Map();
 for(const mark of marks)if(!(mark.at<earliest))for(const s of segmentsOf(mark))segment.set(s.key,{...s,mark,at:Number.isFinite(mark.at)?mark.at:Infinity});
 tidyBlocks(ledger,segment);
 addBlocks(ledger,[...segment.values()].sort((a,b)=>a.at-b.at));
 saveLedger(root,ledger);

 let calls=0,failedInARow=0,stopped='';
 const room=until=>!stopped&&calls<maxCalls&&until-clock()>=LAST_CALL_MS;
 // Ask until a reply can be used: three times at most. What comes back without `ok` leaves everything as unread as it was.
 const ask=async(request,check,until)=>{
  let again='';
  for(let attempt=0;attempt<ATTEMPTS&&room(until);attempt++){
   calls++;const {input,key}=request({again,timeoutMs:Math.max(1000,Math.min(CALL_MS,deadline-clock()))});
   let reply;try{reply=await model(input);failedInARow=0;}catch{if(++failedInARow>=4)stopped='the AI did not answer';continue;}
   const checked=check(reply,key);if(checked.ok)return checked;
   again=checked.why;if(attempt===ATTEMPTS-1)return {ok:false,useless:true};
  }
  return {ok:false};
 };
 const together=async(jobs,work)=>{const queue=[...jobs];await Promise.all(Array.from({length:concurrency},async()=>{while(queue.length)await work(queue.shift());}));};

 // ---- the first question, newest block first and both readings of it before the next one. What failed in the last run
 // waits behind the others, and what was asked three times in vain in this run is not asked again in it.
 const inVain=new Set(),late=new Set(ledger.blocks.filter(b=>b.failed));for(const b of late)delete b.failed;
 const readBlocks=until=>{
  const jobs=[];
  for(const b of ledger.blocks){
   const newest=Math.max(...keysOf(b).map(key=>segment.get(key).at));
   for(const part of [0,2,1]){
    const keys=keysOf(b,part),upTo=Math.max(...keys.map(key=>segment.get(key).at)),need=!keys.length||inVain.has(b.read[part])?[]:subjects.filter(s=>!b.read[part].includes(entryOf(s).n)&&upTo>=startOf(s));
    for(let i=0;i<need.length;i+=PER_CALL)jobs.push({b,part,keys,newest,need:need.slice(i,i+PER_CALL)});
   }
  }
  jobs.sort((x,y)=>late.has(x.b)-late.has(y.b)||y.newest-x.newest);
  return together(jobs,async({b,part,keys,need})=>{
   if(!room(until))return;
   const exchanges=keys.map(key=>segment.get(key)).sort((x,y)=>x.at-y.at||x.k-y.k).map(s=>exchangeOf(rowOf.get(s.mark.id),s,zone,clean));
   const asked=need.map(s=>({...s,title:clean(s.title),doneWhen:clean(s.doneWhen),slug:s.slug}));
   const found=await ask(options=>foundRequest({subjects:asked,exchanges,reading:part?2:1,random,...options}),checkFound,until);
   if(!found.ok){if(found.useless){inVain.add(b.read[part]);b.failed=true;saveLedger(root,ledger);}return;}
   for(const one of found.items){
    const {items}=entryOf(one.subject),item=itemOf(one);
    // Both readings mostly find the same passage, and then it is one thing that was found.
    if(!items.some(i=>i.id===item.id||i.ex===item.ex&&i.state===item.state&&String(i.span)===String(item.span)&&(i.quote.includes(item.quote)||item.quote.includes(i.quote))))items.push(item);
   }
   // The items and the mark are one write: a block is never "read" without what was found in it.
   b.read[part].push(...need.map(s=>entryOf(s).n));saveLedger(root,ledger);
  });
 };
 // ---- the second look and its check, for every reminder with something found that is not settled for one of its windows
 let byPlace=null;
 const lookAgain=until=>together(subjects,async s=>{
  const entry=entryOf(s),unsettled=()=>s.windows.filter(w=>standing(entry,s,w.from)?.answer==='heard'),question=s.slug+' '+entry.items.length;
  if(!unsettled().length||!room(until)||inVain.has(question))return;
  if(!byPlace){byPlace=new Map();for(const row of [...rows].sort((a,b)=>(instant(a.at)||0)-(instant(b.at)||0))){if(!byPlace.has(row.place))byPlace.set(row.place,[]);byPlace.get(row.place).push(row);}}
  const newest=[...entry.items].sort((a,b)=>(b.at??Infinity)-(a.at??Infinity)),found=[...new Set(newest.map(i=>i.ex))],decisive=new Set(newest.filter(i=>DECISIVE.includes(i.state)).map(i=>i.ex));
  const about=new Set(found.sort((a,b)=>decisive.has(b)-decisive.has(a)).slice(0,ABOUT_SHOWN)),items=newest.filter(i=>about.has(i.ex)),leftOut=found.length-about.size;
  const exchanges=talkAround(items,rowOf,byPlace,zone,clean);if(!exchanges.length)return;
  const subject={...s,title:clean(s.title),doneWhen:clean(s.doneWhen)},words=({exchange:e,quote,who})=>({ex:e.row,at:e.at,day:e.day,who,quote});
  const open=unsettled();
  if(open.some(w=>!answerFor(entry,s,w.from))){
   const windows=(s.windows.length>WINDOWS_ASKED?open:s.windows).slice(-WINDOWS_ASKED).map(w=>{const back=putBack(s,w.from);return {...w,...(Number.isFinite(back.at)?{reopened:{at:back.at,day:dayAt(back.at,zone)}}:{})};});
   const settled=await ask(options=>settleRequest({subject,windows,exchanges,leftOut,...options}),checkSettled,until);
   if(!settled.ok){if(settled.useless)inVain.add(question);return;}
   // It is asked about every round at once. What was settled for one of them before, and checked, stays.
   const answers=Object.fromEntries(Object.entries(entry.look?.windows||{}).filter(([from])=>s.windows.some(w=>w.from===from)&&!open.some(w=>w.from===from)));
   for(const a of settled.answers)if(open.some(w=>w.from===a.window.from))answers[a.window.from]={answer:a.answer,...(a.answer==='other'?{}:{...words(a),left:a.left}),...(a.forGood?{for_good:true}:{}),...(['waiting','part'].includes(a.answer)?{}:{unchecked:true})};
   // An answer says nothing about what could not be shown. "Nothing" stands only when none of that may settle it, else the
   // newest of those is told. "Done" and "called off" stand only when none of it, whatever it is, came after their words.
   for(const w of open){
    const {unchecked:_,...given}=answers[w.from]||{},back=putBack(s,w.from),unshown=newest.filter(i=>!about.has(i.ex)&&counts(back,i));
    const unseen=given.answer==='other'&&unshown.find(i=>DECISIVE.includes(i.state)),newer=['finished','called_off'].includes(given.answer)&&unshown.some(i=>i.ex!==given.ex&&(i.at??Infinity)>=(given.at??-Infinity));
    if(unseen)answers[w.from]={answer:'careful',ex:unseen.ex,at:unseen.at,day:unseen.day,who:unseen.who,quote:unseen.quote,left:''};
    if(newer)answers[w.from]={...given,answer:'kept'};
   }
   entry.look={covered:newest.map(i=>i.id),saw:exchanges.map(e=>[e.row,e.at]),windows:answers};saveLedger(root,ledger);
  }
  // Nothing is closed and nothing is called open on that one answer.
  for(const w of unsettled()){
   const back=putBack(s,w.from),answer=answerFor(entry,s,w.from);if(!answer||inVain.has(question+' '+w.from))continue;
   const given=exchanges.filter(e=>counts(back,{ex:e.row,at:e.at}));if(!given.length||answer.ex&&!given.some(e=>e.row===answer.ex))continue;
   // `unchecked` tells how far that came: true (nothing yet), {} (the check agreed to close it), {thing, named} (it was named).
   let {unchecked:step,...sure}=answer,checked;const save=what=>{entry.look.windows[w.from]=what;saveLedger(root,ledger);};
   if(step===true){
    checked=await ask(options=>doubtRequest({subject,window:w,answer,exchanges:given,leftOut,...options}),checkDoubt,until);
    if(checked.agrees&&answer.answer!=='other')save({...sure,unchecked:step={}});
   }
   // What is closed has to be this very thing: somebody who is not told the reminder names it, and then the two are compared.
   if(step!==true&&!step.thing){
    checked=await ask(options=>whichRequest({answer,exchanges:given,...options}),checkWhich,until);
    if(checked.ok)save({...sure,unchecked:step={thing:checked.thing,named:checked.named}});
   }
   if(step.thing)checked=await ask(options=>sameRequest({subject,window:w,answer,...step,...options}),checkSame,until);
   if(!checked.ok){if(checked.useless)inVain.add(question+' '+w.from);continue;}
   save(checked.agrees?sure:answer.answer==='other'?{answer:'careful',...words(checked),left:''}:{...sure,answer:'kept'});
  }
 });
 const began_=clock(),most=began_+(deadline-began_)*0.7;
 await readBlocks(most);await lookAgain(deadline);await readBlocks(deadline);await lookAgain(deadline);

 // ---- what the record settles is closed, each with its quote, and only when nothing said since is still unread. With a
 // name taken out of the question or the quote, two different things can look the same, so that is told and not closed.
 const unread=unreadIn(ledger,marks),closings=[],named=text=>clean(text)!==text||text.includes('[name]');
 for(const s of subjects)for(const w of s.windows){
  const what=standing(entryOf(s),s,w.from);
  if(!what||!s.closable||[s.title,s.doneWhen,what.quote].some(named)||!['finished','called_off'].includes(what.answer)||what.at===null)continue;
  if(unread(entryOf(s).n,Math.max(what.at,startOf(s)))!==null)continue;
  closings.push({slug:s.slug,window:w.from,calledOff:what.answer==='called_off',drop:what.answer==='called_off'&&(!s.repeats||!!what.for_good),day:what.day,who:what.who,quote:what.quote,exchange:what.ex});
 }
 let closed=[];if(closings.length)try{closed=await store.withLockAsync(()=>{const from=clock();return close(closings,()=>clock()-from<CLOSING_MS);},{timeoutMs:LOCK_MS})||[];}catch{/* the workspace was busy: it stays worded as told, and the next run closes it */}
 // ---- when each was last read completely
 let complete=0;
 for(const s of subjects)if(unread(entryOf(s).n,startOf(s))===null){entryOf(s).read_at=began;complete++;}
 ledger.began=began;saveLedger(root,ledger);
 if(runsTheRoutines(store,root))try{await publish(store,{began,ai:true,ledger,marks,subjects,root});}catch{/* the next run writes it */}
 return {reminders:subjects.length,complete,calls,closed,stopped};
}

// Whether a reading has anything to do: an AI and kept chats, or a ledger that has to learn that the AI is gone.
export const worthReading=root=>hasAI(root)&&fs.existsSync(path.join(root,'prompts','archive'))||!!readLedger(root);
// READ BEFORE SOMETHING IS WRITTEN: the morning brief, the Now note and the notebook's own reminders wait for this. It
// runs scripts/reminder-record.mjs as a program of its own, which files this computer's latest chats first and then
// reads, all of it in `maxMs` and STOP_AFTER_MS to put down what it learned; it never fails, and does nothing
// without an AI or with GODSPEED_RECORD_MS=0. tools/due.js does the same for `mc-due check`.
export async function readTheRecordFirst(store,{maxMs=READ_MS,env=process.env,run=runChild}={}){
 const wish=String(env.GODSPEED_RECORD_MS||'').trim(),ms=/^\d+$/.test(wish)?Math.min(Number(wish),maxMs):maxMs;
 if(!ms||!worthReading(store.root))return false;
 try{await run(process.execPath,[fileURLToPath(new URL('../scripts/reminder-record.mjs',import.meta.url)),'--godspeed',store.root,'--ms',String(ms)],{cwd:store.root,env,timeoutMs:ms+STOP_AFTER_MS,maxBytes:65536});}
 catch{/* the sentences say what was not read */}
 store.scan(true);return true;
}

// ---------------------------------------------------------------- the synced record
// What is known about each reminder, for the other machines of this mission control. It is rewritten in place and
// its history copies are taken away again, as the Now note does. Losing it costs a new reading and nothing else.
async function publish(store,{began,ai,ledger,marks=[],subjects=[],root}){
 const from=Math.min(Infinity,...subjects.map(startOf)),days={};
 for(const [day,{keys}] of dayMarks(marks.filter(m=>!(m.at<from))))days[day]=fingerprint(keys);
 const reminders=Object.fromEntries(subjects.map(s=>{const {def,read_at,items,look}=ledger.reminders[s.slug];return [s.slug,{def,read_at,items,look}];}));
 await store.withLockAsync(()=>{
  const old=store.get(RECORD_TYPE,RECORD_ID);
  store.commit([store.prepare(RECORD_TYPE,{id:RECORD_ID,uid:hash('reminder-record/current').slice(0,32),written_by:machineDevice(root).id,began,ai,days,reminders},old)]);
  const gone=old?['record_history/'+old.uid+'-'+old.revision+'-'+old._hash.slice(0,12)].filter(key=>store.get('record_history',key.slice('record_history/'.length))):[];
  if(gone.length)store.commit([],{removeKeys:gone});
 },{timeoutMs:LOCK_MS});
}
// No AI is connected (any more): what was read stays, and nothing claims to be checking.
export async function recordWithoutAI({root,store,now=clockNow()}){
 const ledger=readLedger(root);if(ledger&&ledger.ai!==false){ledger.ai=false;saveLedger(root,ledger);}
 const record=store.get(RECORD_TYPE,RECORD_ID);
 if(record&&record.ai!==false&&record.written_by===machineDevice(root).id)await publish(store,{began:now.toISOString(),ai:false,ledger:ledger||emptyLedger(),root});
}

// ================================================================ 3. what may be said

const WEEKDAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const MONTHS=['January','February','March','April','May','June','July','August','September','October','November','December'];
// "12 March", with the year when it is not near.
export function dayWords(day,today){
 const [y,m,d]=String(day).split('-').map(Number);if(!y||!m||!d)return 'an earlier day';
 const far=Math.abs(Date.parse(day)-Date.parse(today))>300*DAY_MS;
 return d+' '+MONTHS[m-1]+(far?' '+y:'');
}
// A quote as it is said: one line, not too long, no mark that would end it, no long dash.
const said=(quote,max=160)=>{
 let text=String(quote||'').replace(/\s+/g,' ').replace(/["\u201c\u201d\u201e\u00ab\u00bb]/g,"'").replace(/\s*[\u2013\u2014]\s*/g,' - ').trim();
 if(text.length>max)text=text.slice(0,max).replace(/\s+\S*$/,'')+' ...';
 return text;
};
const sentenceOf=text=>{const one=said(text,240);return one&&!/[.!?]$/.test(one)?one+'.':one;};
const datesOf=(strip,day)=>{
 const to=strip?.to,aim=strip?.moved||strip?.target;
 if(to)return 'the last day '+(day>to?'was ':'is ')+to;
 return aim?(day>aim?'you aimed for ':'you would like it done by ')+aim:'';
};

// THE ONE PLACE EVERY TEXT ABOUT A REMINDER ASKS. Synchronous. `store` is the open notebook; `subject(slug)` gives
// the reminder when the caller has it in hand already (tools/due.js), else it is read from the notebook.
//   claim({slug, strip, strict})  what may be claimed about that window:
//      {claim:'open'}     everything was read and nothing says otherwise: today's words
//      {claim:'off'}      no AI is connected, or no chats are kept: today's words
//      {claim:'told', told:{day,who,quote,left}, waiting?, partly?}   something was said that did not close it
//      {claim:'unknown', since?}   not everything was read; `since` is the earliest unread exchange (a list only)
//   say({slug, strip, title, day, sentence, strict})  the text: `sentence` itself, or what may be said instead
// strict (the default) is for a message somebody is sent; strict:false for a list or a screen.
//   silent()  the line every message about reminders carries once, whatever its sentences are, or '': a machine whose
//      chats stopped arriving, where something may have been finished that nobody here knows of. A claim then has
//      silent:{machine, at} beside what it says.
export function createReminderGate({root,store=null,now=clockNow(),subject=null}){
 const at=now.getTime();let known=null,find=subject,zone=null;
 const gate={};
 const subjectFor=slug=>{find??=store?subjectsOf(store).get:()=>null;return find(slug);};
 // What is known, from this machine's own ledger or from the synced record, whichever was read later.
 function knowledge(){
  if(known)return known;
  const ledger=ledgerNow(root),all=archiveMarks(root),marks=process.env.GODSPEED_NOW?all.filter(m=>!notYet(m.at,now)):all;
  // The synced record counts when another machine wrote it after this one last read.
  const record=store?.get(RECORD_TYPE,RECORD_ID)||null,later=record&&!(ledger&&ledger.began>=record.began);
  const synced=later&&record.written_by!==machineDevice(root).id?record:null,source=synced||ledger;
  // Nobody reads for this mission control: no AI here and none behind the synced record, or nothing to read.
  const reads=!!synced&&synced.ai!==false||ledger?.ai!==false&&hasAI(root),off=!reads||!marks.length&&!source?.began;
  known={off,silent:off?[]:silentMachines(root,now,marks),entries:source?.reminders||{},began:source?.began||'',
   unread:!source?()=>-Infinity:source===ledger?unreadOnce(ledger,marks):unreadAgainst(source.days||{},Date.parse(source.began)||0,marks)};
  return known;
 }
 gate.claim=({slug,strip,strict=true})=>{
  const {off,entries,unread,began,silent}=knowledge(),s=subjectFor(slug),quiet=silent.length?{silent:{machine:silent[0].machine,at:new Date(silent[0].at).toISOString()}}:{};
  const mine=entries[slug],entry=mine&&s&&mine.def===definition(s)?mine:null,what=entry?standing(entry,s,strip?.from||''):null;
  // A reminder nothing was read for yet (made since): it is complete only when nothing at all was said since it began.
  const open=s?unread(entry?.n,startOf(s)):-Infinity,age=at-Date.parse(entry?entry.read_at:mine?'':began);
  const fresh=age>=-600000&&age<=(strict?MESSAGE_MS:SCREEN_MS),complete=fresh&&open===null;
  const left=what?.answer==='finished'&&s&&!s.closable?'put the new date into secrets/expires.txt, which is what ends this one':what?.left||'';
  if(what)return {claim:'told',told:{day:what.day,who:what.who,quote:what.quote,left},...(what.answer==='waiting'?{waiting:true}:{}),
   ...(['finished','called_off','careful'].includes(what.answer)||what.answer==='heard'&&['done','called_off','unclear'].includes(what.state)?{likely:true}:{}),...(off||complete?{}:{partly:true}),...quiet};
  if(off)return {claim:'off'};
  if(complete)return {claim:'open',...quiet};
  return {claim:'unknown',...(!strict&&fresh&&Number.isFinite(open)?{since:open}:{}),...quiet};
 };
 gate.say=({slug,strip,title,day,sentence,strict=true,claim=gate.claim({slug,strip,strict})})=>{
  if(claim.claim==='open'||claim.claim==='off')return sentence;
  const dates=datesOf(strip,day),head=title+': '+(dates?dates+'.':'');
  if(claim.claim==='unknown'){
   if(claim.since===undefined)return head+' I could not check your chats, so this may already be done.';
   const {date,hm}=localParts(new Date(claim.since),zone??=zoneOf(store));
   return sentence+' Your chats since '+dayWords(date,day)+', '+hm+' are not read yet, so this may already be done.';
  }
  const {told}=claim,on=told.day?dayWords(told.day,day):'an earlier day',quote=said(told.quote),by=told.who==='assistant'?'your assistant wrote':'you said';
  const partly=claim.partly?' I could not check everything you said since then.':'';
  if(claim.waiting)return head+' You did your part on '+on+' ('+(told.who==='assistant'?by+': ':'')+'"'+quote+'"). It waits for an answer from somebody else.'+partly;
  const tell=quote?' On '+on+' '+by+': "'+quote+'"'+(/[.!?]$/.test(quote)?'':'.'):' On '+on+' something was said about it in your chats.';
  return head+tell+(told.left?' Left: '+sentenceOf(told.left):'')+(claim.likely?' So this may already be done.':'')+partly;
 };
 gate.silent=()=>{
  const {silent}=knowledge();if(!silent.length)return '';
  const today=localParts(now,zone??=zoneOf(store)).date,when=ms=>{const {date,hm}=localParts(new Date(ms),zone);return 'on '+(at-ms<6*DAY_MS?WEEKDAYS[new Date(date+'T00:00:00Z').getUTCDay()]:dayWords(date,today))+', '+hm;};
  const from=silent.map((s,i)=>(!i?'The chats from ':i===silent.length-1?' and those from ':' those from ')+s.machine+(i?' ':' last arrived ')+when(s.at));
  return from.join(',')+'. What you finished there since then is not known here.';
 };
 // When the chats were last read, for a text that is read hours later (the Now note), or null.
 gate.readTo=()=>{const {off,began}=knowledge(),read=Date.parse(began);return off||!Number.isFinite(read)?null:localParts(new Date(read),zone??=zoneOf(store));};
 // What was said about it, as a part of a longer line: on 12 March you said: "...".
 const toldWords=({day:when,who,quote},today)=>'on '+(when?dayWords(when,today):'an earlier day')+' '+(quote?(who==='assistant'?'your assistant wrote':'you said')+': "'+said(quote)+'"':'something was said about it');
 gate.told=({told,waiting},day)=>toldWords(told,day)+(waiting?'; it waits for an answer from somebody else':'');
 // A closing that came from the record, told once.
 gate.ticked=({title,day,told})=>title+': '+toldWords(told,day).replace(/"$/,m=>/[.!?]"$/.test(said(told.quote)+'"')?m:m+'.')+' If that is wrong, tell me and I put it back.';
 return gate;
}
// The same answer for one reminder, for a caller that asks once.
export const reminderClaim=({root,store,now,...what})=>createReminderGate({root,store,now}).claim(what);
