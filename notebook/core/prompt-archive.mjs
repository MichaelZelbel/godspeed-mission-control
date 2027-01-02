// THE PROMPT ARCHIVE, READ IN ONE PLACE. prompts/archive/<machine>-<yyyy-mm>.jsonl holds one row for
// every exchange with any assistant: what the person wrote (`text`) and, once it is there, what the
// assistant answered (`answer`). What the assistant said after a message of its own program is a row with an empty
// `text`, and `continues` is the id of the person's row before it. The day log, "Remember what you said" and the reminders' record all
// read it here. This module is light on purpose: tools/due.js loads it on every command.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {hash} from './records/store.mjs';
import {personsWords} from '../../tools/prompt-machine-openers.mjs';
import {readForgotten,isForgotten} from './forgotten-chats.mjs';

const field=value=>typeof value==='string'?value:'';
const folderOf=root=>path.join(root,'prompts','archive');
const filesIn=folder=>{try{return fs.readdirSync(folder).filter(n=>/^[^.][^/]*\.jsonl$/.test(n)).sort();}catch{return [];}};
// The archive writes `at` as UTC with no zone mark (2026-12-01T23:30:00): read it as UTC, never as this machine's time.
export const instant=at=>Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(String(at))?at:at+'Z');

// The rows of one file. `said` is what of `text` the person wrote themselves (all of it where the collector says so,
// with own_words: they typed something that only looks like a program's). `place` says where the exchange was
// held (machine, tool, project), so the exchanges before and after it in the same conversation can be found. Rows of
// a chat the person asked to forget are left out, whether the collector has removed them yet or not.
function rowsOf(folder,name,forgotten){
 let text='';try{text=fs.readFileSync(path.join(folder,name),'utf8').replace(/^\uFEFF/,'');}catch{return [];}
 const rows=[];let line=0;
 for(const raw of text.split(/\r?\n/)){
  line++;if(!raw.trim())continue;
  let item;try{item=JSON.parse(raw);}catch{continue;}
  if(!item||typeof item!=='object'||Array.isArray(item)||isForgotten(item,forgotten))continue;
  if(/memory-bench/i.test(field(item.project)))continue;
  const question=field(item.text),answer=field(item.answer);
  if(!question.trim()&&!answer.trim())continue;
  const id=typeof item.id==='string'&&/^[\w-]{1,64}$/.test(item.id)?item.id:hash([name,line,item.at,question]).slice(0,32);
  rows.push({id,at:field(item.at),text:question,said:item.own_words===true?question:personsWords(question),answer,continues:field(item.continues),machine:field(item.machine),place:[item.machine,item.tool,item.project].map(field).join('|')});
 }
 return rows;
}
const lastWins=lists=>{const rows=new Map();for(const list of lists)for(const row of list){rows.delete(row.id);rows.set(row.id,row);}return [...rows.values()];};
// Every row of the archive, the later line of the same id winning (as past-chats.mjs does). `forgotten` is another
// list than the mission control's own (forget-chat.mjs).
export function archiveRows(root,{forgotten=readForgotten(root)}={}){const folder=folderOf(root);return lastWins(filesIn(folder).map(name=>rowsOf(folder,name,forgotten)));}

// WHAT A ROW HAS IN IT, WITHOUT ITS TEXT: its id, its time, a print of what the person and the assistant said, and
// how long both are. An answer that is added or corrected later changes the print, so "was this row read?" can be
// asked of marks alone; the lengths only say how it is cut into parts.
const printOf=row=>createHash('sha1').update(row.said).update('\0').update(row.answer).digest('hex').slice(0,10);
export const markOf=row=>({id:row.id,at:instant(row.at),machine:row.machine,print:printOf(row),said:row.said.length,answer:row.answer.length});
// The archive can be some 90 MB, so a process reads each file once, and again only when it changed. While nothing
// changed the very same list comes back. A new request to forget a chat is a change of every file.
const SEEN=new Map();
export function archiveMarks(root){
 const folder=folderOf(root),forgotten=readForgotten(root),seen=SEEN.get(folder),before=seen?.forgotten===forgotten.stamp?seen:null,files=new Map();let same=!!before;
 for(const name of filesIn(folder)){
  let stamp='';try{const s=fs.statSync(path.join(folder,name));stamp=[s.ino,s.size,s.mtimeMs].join('|');}catch{continue;}
  const known=before?.files.get(name);
  if(known?.stamp===stamp)files.set(name,known);
  else{same=false;files.set(name,{stamp,marks:rowsOf(folder,name,forgotten).map(markOf)});}
 }
 if(same&&files.size===before.files.size)return before.all;
 const all=lastWins([...files.values()].map(f=>f.marks));SEEN.set(folder,{files,all,forgotten:forgotten.stamp});return all;
}

// ---------------------------------------------------------------- machines whose chats stopped arriving
// Each machine writes down in status/<machine>.json when its collector last ran and whether that worked, and the
// other machines get that file at least once a day. In August 2026 one of them was dead for eight days, and "nothing was
// said" looked the same as "nothing arrived". A machine the person talks on most days (chats on 7 different days of
// the two weeks before its last good run) is silent when that run is more than 26 hours ago, or when its last run
// failed: a failed run does not say when the last good one was, so its newest chat does. After two weeks without a run
// the machine is out of use. -> [{machine, at}], the one that is silent longest first.
const LATE_MS=26*3600000,USE_MS=14*86400000,USED_DAYS=7;
export function silentMachines(root,now,marks=archiveMarks(root)){
 const folder=path.join(folderOf(root),'status'),silent=[];let names=[];try{names=fs.readdirSync(folder).filter(n=>/^[^.].*\.json$/.test(n));}catch{}
 for(const name of names){
  let run=null;try{run=JSON.parse(fs.readFileSync(path.join(folder,name),'utf8'));}catch{}
  const machine=field(run?.machine),ran=instant(run?.at),age=now.getTime()-ran;
  if(!machine||!(age>=0&&age<USE_MS)||run.ok!==false&&age<=LATE_MS)continue;
  const chats=marks.filter(m=>m.machine===machine&&m.at<=ran).map(m=>m.at),good=run.ok===false?Math.max(...chats):ran;
  if(new Set(chats.filter(at=>at>good-USE_MS).map(at=>new Date(at).toISOString().slice(0,10))).size>=USED_DAYS)silent.push({machine,at:good});
 }
 return silent.sort((a,b)=>a.at-b.at);
}

// ---------------------------------------------------------------- words that never leave the machine
// GODSPEED_REDACT_TERMS and ~/.godspeed/redact.txt, in small letters.
export function redactionTerms({home=os.homedir(),env=process.env}={}){
 const terms=String(env.GODSPEED_REDACT_TERMS||'').split(',').map(s=>s.trim()).filter(Boolean);
 try{for(const line of fs.readFileSync(path.join(home,'.godspeed','redact.txt'),'utf8').split(/\r?\n/)){const term=line.split('#',1)[0].trim();if(term)terms.push(term);}}catch{}
 return [...new Set(terms.filter(t=>t.length>=3).map(t=>t.toLowerCase()))];
}
// A text with each of those words replaced by [name], for a reader that must not skip the row.
export function nameless(terms){
 if(!terms.length)return text=>String(text||'');
 const any=new RegExp([...terms].sort((a,b)=>b.length-a.length).map(t=>t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|'),'giu');
 return text=>String(text||'').replace(any,'[name]');
}
