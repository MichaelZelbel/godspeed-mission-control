// THE PROMPT ARCHIVE, READ IN ONE PLACE. prompts/archive/<machine>-<yyyy-mm>.jsonl holds one row for
// every exchange with any assistant: what the person wrote (`text`) and, once it is there, what the
// assistant answered (`answer`). The day log, "Remember what you said" and the reminders' record all
// read it here. This module is light on purpose: tools/due.js loads it on every command.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {hash} from './records/store.mjs';
import {personsWords} from '../../tools/prompt-machine-openers.mjs';

const field=value=>typeof value==='string'?value:'';
const folderOf=root=>path.join(root,'prompts','archive');
const filesIn=folder=>{try{return fs.readdirSync(folder).filter(n=>/^[^.][^/]*\.jsonl$/.test(n)).sort();}catch{return [];}};
// The archive writes `at` as UTC with no zone mark (2026-12-01T23:30:00): read it as UTC, never as this machine's time.
export const instant=at=>Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(String(at))?at:at+'Z');

// The rows of one file. `said` is what of `text` the person wrote themselves. `place` says where the exchange was
// held (machine, tool, project), so the exchanges before and after it in the same conversation can be found.
function rowsOf(folder,name){
 let text='';try{text=fs.readFileSync(path.join(folder,name),'utf8').replace(/^\uFEFF/,'');}catch{return [];}
 const rows=[];let line=0;
 for(const raw of text.split(/\r?\n/)){
  line++;if(!raw.trim())continue;
  let item;try{item=JSON.parse(raw);}catch{continue;}
  if(!item||typeof item!=='object'||Array.isArray(item))continue;
  if(/memory-bench/i.test(field(item.project)))continue;
  const question=field(item.text),answer=field(item.answer);
  if(!question.trim()&&!answer.trim())continue;
  const id=typeof item.id==='string'&&/^[\w-]{1,64}$/.test(item.id)?item.id:hash([name,line,item.at,question]).slice(0,32);
  rows.push({id,at:field(item.at),text:question,said:personsWords(question),answer,machine:field(item.machine),place:[item.machine,item.tool,item.project].map(field).join('|')});
 }
 return rows;
}
const lastWins=lists=>{const rows=new Map();for(const list of lists)for(const row of list){rows.delete(row.id);rows.set(row.id,row);}return [...rows.values()];};
// Every row of the archive, the later line of the same id winning (as past-chats.mjs does).
export function archiveRows(root){const folder=folderOf(root);return lastWins(filesIn(folder).map(name=>rowsOf(folder,name)));}

// WHAT A ROW HAS IN IT, WITHOUT ITS TEXT: its id, its time, a print of what the person and the assistant said, and
// how long both are. An answer that is added or corrected later changes the print, so "was this row read?" can be
// asked of marks alone; the lengths only say how it is cut into parts.
const printOf=row=>createHash('sha1').update(row.said).update('\0').update(row.answer).digest('hex').slice(0,10);
export const markOf=row=>({id:row.id,at:instant(row.at),machine:row.machine,print:printOf(row),said:row.said.length,answer:row.answer.length});
// The archive can be some 90 MB, so a process reads each file once, and again only when it changed. While nothing
// changed the very same list comes back.
const SEEN=new Map();
export function archiveMarks(root){
 const folder=folderOf(root),before=SEEN.get(folder),files=new Map();let same=!!before;
 for(const name of filesIn(folder)){
  let stamp='';try{const s=fs.statSync(path.join(folder,name));stamp=[s.ino,s.size,s.mtimeMs].join('|');}catch{continue;}
  const known=before?.files.get(name);
  if(known?.stamp===stamp)files.set(name,known);
  else{same=false;files.set(name,{stamp,marks:rowsOf(folder,name).map(markOf)});}
 }
 if(same&&files.size===before.files.size)return before.all;
 const all=lastWins([...files.values()].map(f=>f.marks));SEEN.set(folder,{files,all});return all;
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
