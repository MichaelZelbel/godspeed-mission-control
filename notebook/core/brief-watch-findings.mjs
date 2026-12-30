// WHAT THE RESEARCH WATCHES FOUND, IN THE MORNING BRIEF.
//
// A research watch (skills/research-watch/SKILL.md) writes watch/<name>/requirements.md and
// watch/<name>/findings.md in the person's mission control, and the recipe promises that "the morning
// brief reads findings". The notebook's own brief did not: its watch source reads the notebook's page
// watches only, so what a research watch found never arrived where `godspeed-brief` writes the brief.
//
// This is the brief's reading of those files. Like the missed stories (brief-misses.mjs) it gives the
// brief a few LINES the program writes word for word, in the brief's language, and keeps what it has
// told on this computer:
//
//   <mission control>/.godspeed/brief-watch/told.json   {told: {"<watch>/<id>": {sig, day}}}
//
// .godspeed is never synced, never indexed and never read into the AI's context (file-policy.mjs).
//
// WHAT IS TOLD (the recipe's rule, skills/morning-brief/SKILL.md "What your watches found"): of the
// watches whose requirements say `status: active`, the open findings that are urgent or useful, first
// seen or changed since a brief told them (all of them when none did), at most two a morning, urgent
// first. An open finding about a source that could not be read is told as that, whatever its priority,
// never as "no change". Paused watches say nothing, background findings say nothing, resolved ones say
// nothing, and a morning with nothing new says nothing. An urgent finding or an unread source that
// stays open is told again once a week (so it is not forgotten), the urgent one as "still open".
// A useful finding first seen more than NEW_DAYS ago is no news: someone who kept watches for months
// before the brief read them gets this fortnight's, not the whole pile two a morning.
//
// THE FILES ARE TEXT AN AI WROTE FROM OTHER PEOPLE'S PAGES. The recipe asks for "a list of records";
// its exact Markdown varies, so the reader is tolerant (bulleted `key: value` records, a heading per
// finding, a table, a fenced list) and skips a record that lacks an id, a priority or a state. It reads
// at most MAX_BYTES of a file, MAX_WATCHES watches and MAX_RECORDS records, never a link or a folder
// that leads out of the mission control, and never fails the brief. The words and the link of a line go
// through the cleaning every brief item gets (brief-items.mjs makeItem): plain text, http(s) links only.
import fs from 'node:fs';
import path from 'node:path';
import {atomic,hash} from './records/store.mjs';
import {makeItem} from './brief-items.mjs';
import {words} from './brief-words.mjs';

export const MAX_BYTES=256*1024,MAX_WATCHES=30,MAX_RECORDS=200,MAX_LINES=2,TEXT_LIMIT=280,REMIND_DAYS=7,NEW_DAYS=14,KEEP_TOLD=400;
const MODES=process.platform!=='win32';
const NAME=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DAY=/^\d{4}-\d{2}-\d{2}$/;
export const toldFile=root=>path.join(root,'.godspeed','brief-watch','told.json');

// A file's text when it is a plain file inside the mission control (never a link out of it), cut to MAX_BYTES; else null.
function readInside(rootReal,file){
 try{
  if(!fs.lstatSync(file).isFile())return null;
  const real=fs.realpathSync(file);
  if(real!==rootReal&&!real.startsWith(rootReal+path.sep))return null;
  const fd=fs.openSync(real,'r');
  try{const buffer=Buffer.alloc(MAX_BYTES);const n=fs.readSync(fd,buffer,0,MAX_BYTES,0);return buffer.subarray(0,n).toString('utf8');}finally{fs.closeSync(fd);}
 }catch{return null;}
}

// The status of a requirements.md: its front matter's `status`, lower case; null when it names none.
export function watchStatus(text){
 const head=/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(String(text||''));
 const line=head&&/^status\s*:\s*(.+)$/im.exec(head[1]);
 return line?line[1].replace(/\s+#.*$/,'').replace(/["'`*]/g,'').trim().toLowerCase():null;
}

// ---- the findings file -------------------------------------------------------------------------
const ALIASES={
 id:['id','finding_id','finding'],priority:['priority','urgency'],state:['state','status'],
 text:['text','claim','summary','description','what','plain_text','title'],source:['source','sources','source_url','url','link'],
 kind:['kind','type','category'],first_seen:['first_seen'],
};
const KNOWN=new Set(Object.values(ALIASES).flat());
const URL_IN=/https?:\/\/[^\s<>"'`)\]]+/gi;
const clean=value=>String(value??'').replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi,' ').replace(/<[^>]*>/g,' ').replace(/\[([^\]]*)\]\((https?:[^)\s]*)\)/g,'$1 $2').replace(/\*\*|__|`/g,'').replace(/\s+/g,' ').trim();
const keyOf=raw=>raw.toLowerCase().replace(/[*`]/g,'').trim().replace(/^_+|_+$/g,'').replace(/[\s-]+/g,'_');
const firstOf=(raw,name)=>{for(const key of ALIASES[name])if(raw[key])return raw[key];return '';};

// The records of a findings file, as {id, priority, state, text, source, kind} before they are checked. A record
// begins at a heading, at a table row, or where a key it already has comes again.
export function parseFindings(markdown){
 const lines=String(markdown||'').slice(0,MAX_BYTES).split(/\r?\n/),records=[];
 let current=null,table=null;
 const start=heading=>{current={raw:{},heading:heading||null};records.push(current);};
 for(const line of lines){
  if(records.length>MAX_RECORDS)break;
  if(/^\s*(```|~~~)/.test(line))continue;
  const row=/^\s*\|(.+)\|\s*$/.exec(line);
  if(row){
   const cells=row[1].split('|').map(cell=>clean(cell));
   if(cells.every(cell=>!cell||/^:?-{2,}:?$/.test(cell)))continue;
   const keys=cells.map(keyOf);
   if(!table&&keys.includes('id')&&keys.includes('priority')){table=keys;continue;}
   if(table){start(null);cells.forEach((cell,i)=>{if(KNOWN.has(table[i])&&cell)current.raw[table[i]]=cell;});}
   continue;
  }
  table=null;
  const heading=/^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
  if(heading){start(clean(heading[1]));continue;}
  const kv=/^\s*(?:[-*+]\s+|\d+[.)]\s+)?([*_`]*[A-Za-z][A-Za-z _*`-]{0,30}?)\s*:\s*(.*)$/.exec(line);
  if(!kv||!KNOWN.has(keyOf(kv[1])))continue;
  let key=keyOf(kv[1]);
  if(!current)start(null);
  // `finding:` names the record when it has no id yet, else it is the claim.
  if(key==='finding'&&(current.raw.id||current.raw.finding_id))key='text';
  if(current.raw[key]!==undefined)start(null);
  current.raw[key]=kv[2].trim();
 }
 return records.filter(r=>Object.keys(r.raw).length).slice(0,MAX_RECORDS).map(({raw,heading})=>{
  const named=clean(firstOf(raw,'id'));
  const fromHeading=heading&&/^[A-Za-z0-9][\w.-]{0,60}?(?=\s*[:\u2013\u2014-]\s|\s*$)/.exec(heading)?.[0]||'';
  const id=named||fromHeading;
  const headText=heading&&fromHeading&&heading.length>fromHeading.length?heading.slice(fromHeading.length).replace(/^\s*[:\u2013\u2014-]\s*/,''):'';
  const word=value=>clean(value).toLowerCase().split(/[\s,;/]/)[0];
  return {id,priority:word(firstOf(raw,'priority')),state:word(firstOf(raw,'state')),text:clean(firstOf(raw,'text'))||headText,source:String(firstOf(raw,'source')),kind:clean(firstOf(raw,'kind')),first_seen:clean(firstOf(raw,'first_seen')).slice(0,10)};
 });
}

const UNREAD_NAME=/failed[\s_-]*check|unread|not[\s_-]*read|unreadable|source[\s_-]*(?:failed|unreachable|unavailable)/i;
const UNREAD_TEXT=/(?:could\s?n[o']?t|can\s?not|failed to|unable to)\s+(?:be\s+)?(?:read|load|reach|fetch|open)|\bunreachable\b|\bnot reachable\b/i;
const isUnread=record=>UNREAD_NAME.test(record.id+' '+record.kind)||UNREAD_TEXT.test(record.text);

// The first http(s) address of a source field, or null.
const linkOf=source=>String(source||'').match(URL_IN)?.[0].replace(/[.,;:]+$/,'')||null;

// The open findings the brief may tell, each {key, sig, watch, id, kind, text, link, first_seen}, before what was told is considered.
export function openFindings(root){
 const out=[];
 let rootReal;try{rootReal=fs.realpathSync(root);}catch{return out;}
 const folder=path.join(root,'watch');
 let names;try{if(!fs.lstatSync(folder).isDirectory()||fs.realpathSync(folder)!==path.join(rootReal,'watch'))return out;names=fs.readdirSync(folder).filter(n=>NAME.test(n)).sort().slice(0,MAX_WATCHES);}catch{return out;}
 for(const name of names){
  const dir=path.join(folder,name);
  try{if(!fs.lstatSync(dir).isDirectory())continue;}catch{continue;}
  const requirements=readInside(rootReal,path.join(dir,'requirements.md'));
  if(requirements===null||watchStatus(requirements)!=='active')continue;
  const found=readInside(rootReal,path.join(dir,'findings.md'));
  if(found===null)continue;
  for(const record of parseFindings(found)){
   if(!record.id||record.state!=='open'||!['urgent','useful','background'].includes(record.priority))continue;
   const unread=isUnread(record);
   if(!unread&&record.priority==='background')continue;
   const item=makeItem({what:clean(record.text).replace(URL_IN,'').replace(/\s+/g,' ').trim().slice(0,TEXT_LIMIT*2),link:linkOf(record.source)||linkOf(record.text)},{source:{id:'research-watch',kind:'research-watch'}});
   if(!item)continue;
   const text=item.what.length>TEXT_LIMIT?item.what.slice(0,TEXT_LIMIT).replace(/\s+\S*$/,'')+'...':item.what;
   const kind=unread?'unread':record.priority;
   out.push({key:name+'/'+record.id.slice(0,80),sig:hash([kind,text,item.link]),watch:name,id:record.id,kind,priority:record.priority,text,link:item.link,first_seen:record.first_seen});
  }
 }
 return out;
}

// ---- what was told -----------------------------------------------------------------------------
function readTold(root){
 try{const data=JSON.parse(fs.readFileSync(toldFile(root),'utf8'));return data&&typeof data.told==='object'&&data.told&&!Array.isArray(data.told)?data.told:{};}catch{return {};}
}
const daysBetween=(a,b)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000);

// What the brief of `today` tells of the research watches: at most two {key, sig, mode:'urgent'|'useful'|'unread'|'still-open', watch, text, link}.
export function findingsForBrief(root,{today}){
 const told=readTold(root),fresh=[],again=[];
 for(const f of openFindings(root)){
  const was=told[f.key];
  if(!was&&f.kind==='useful'&&DAY.test(f.first_seen)&&daysBetween(f.first_seen,today)>NEW_DAYS)continue;
  if(!was||was.sig!==f.sig)fresh.push({...f,mode:f.kind,rank:f.kind==='urgent'?0:f.kind==='unread'?1:2});
  else if((f.kind==='urgent'||f.kind==='unread')&&DAY.test(String(was.day))&&daysBetween(was.day,today)>=REMIND_DAYS)again.push({...f,mode:f.kind==='urgent'?'still-open':'unread',rank:3});
 }
 // At most two a morning, brief or brief again: what a brief of today told counts.
 const room=Math.max(0,MAX_LINES-Object.values(told).filter(entry=>entry?.day===today).length);
 return [...fresh,...again].sort((a,b)=>a.rank-b.rank||(a.key<b.key?-1:a.key>b.key?1:0)).slice(0,room);
}

// The brief's line for a finding, in the brief's language, with its source link when it has one.
export function findingLine(finding,language){
 const line=words(language,'watch.'+finding.mode,{watch:finding.watch,text:/[.!?。！？।؟]$/.test(finding.text)?finding.text:finding.text+words(language,'punct.end')});
 return line&&(line+(finding.link?' '+finding.link:'')).trim();
}

// Marks the findings a sent brief told, so no brief tells them again until they change (or, urgent ones, a week passes).
export function markFindingsTold(root,told,day){
 if(!told.length)return 0;
 const memory=readTold(root);
 for(const f of told)memory[f.key]={sig:f.sig,day};
 const kept=Object.fromEntries(Object.entries(memory).sort((a,b)=>String(b[1]?.day).localeCompare(String(a[1]?.day))).slice(0,KEEP_TOLD));
 const dir=path.dirname(toldFile(root));
 fs.mkdirSync(dir,{recursive:true,mode:0o700});if(MODES)fs.chmodSync(dir,0o700);
 atomic(toldFile(root),JSON.stringify({told:kept},null,1)+'\n',{mode:0o600});
 if(MODES)fs.chmodSync(toldFile(root),0o600);
 return told.length;
}
