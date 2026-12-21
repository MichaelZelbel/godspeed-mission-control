// HOW EVERY BRIEF ENDS (release 2.0.0-beta.44, ticket 16). The last lines of a brief are the program's,
// never the writer's, like the late line (brief-late.mjs) and the finished-work line:
//
//   The observed state of the world: nothing to flag today. https://observedstate.com/en/   (only when switched on)
//   Read: Gmail (14), LinkedIn (3), your notebook and journal. Not read: calendar Family (the link is not a calendar).
//
// The closing line says, from the collection's status of today, which sources the brief read (by the
// label the person gave, with its count) and which it could not and why, one fixed sentence per kind
// of failure (brief-words.json, closing.reason.*). It never carries a secret or an error's own text.
// The observed state line is the one the hourly copy holds (tools/observed-state.js), as it is: never
// reworded, shortened, translated or scored; "not available right now" when the copy is stale. It is
// there only when the person switched on the setting brief.observed_state.
//
// The program adds both after the writer and every check have finished (applyClosing), so the writer
// never writes them and the renderer never cuts them; the gate (briefing.mjs codeGate) requires them
// word for word, as the last lines, and judges the rest of the note without them.
import {createRequire} from 'node:module';
import {words,wordTable} from './brief-words.mjs';
import {dayAndMonth} from './brief-language.mjs';
import {dayOf} from './trackers.mjs';
import {readStatus,briefSources,observedStateOn,collectedOn,WATCH_SOURCE} from './brief-items.mjs';
const {PREFIX,UNAVAILABLE}=createRequire(import.meta.url)('../../tools/observed-state.js');

export const ERROR_KINDS=Object.freeze(['not-connected','refused','unreachable','not-a-calendar','not-supported','timeout','failed']);
// What the collection records under other names, said as the nearest of the seven.
const ALIASES={'needs-sign-in':'not-connected','no-collector':'not-supported','not-kept':'failed'};
const reasonKind=kind=>{const k=ALIASES[kind]||kind;return ERROR_KINDS.includes(k)?k:'failed';};
const OBSERVED_ID='observed-state';
const KINDS=['mail','linkedin','calendar','feed','search','watch'];

// The one line, or '' when there is nothing to say. sources: the enabled sources (id, label, kind);
// status: the collection's status.json; notebook: what the brief read of the notebook ({journal:true}
// when it read the journal too), or null.
export function closingLine({status={},sources=[],notebook=null,undatedAreas=[],language='en',now=new Date(),zone='UTC'}={}){
 const w=(key,values)=>words(language,key,values),today=dayOf(now,zone);
 const read=[],notRead=[],topics=[];
 const kindOf=source=>KINDS.includes(source.kind)?source.kind:'other';
 // The watch topics are named in the brief's language (closing.watch), like the other names the
 // program gives: their saved label is Settings' English one (#1533). A label of the person's own stays theirs.
 const labelOf=source=>source.kind==='watch'&&(!source.label||source.label===WATCH_SOURCE.label)?w('closing.watch'):String(source.label||source.id);
 for(const source of sources.filter(s=>s&&s.kind!==OBSERVED_ID&&s.id!==OBSERVED_ID&&s.enabled!==false)){
  const label=labelOf(source),entry=status?.[source.id]||null,kind=kindOf(source);
  if(collectedOn(entry,today,zone)){
   if(entry.ok===true){
    read.push({kind,label,count:Number.isFinite(Number(entry.count))?Number(entry.count):0});
    for(const topic of Array.isArray(entry.unread)?entry.unread:[])if(topic&&typeof topic.title==='string'&&topic.title.trim())topics.push(topic.title.trim()+' ('+w('closing.reason.failed')+')');
   }else notRead.push({kind,label,reason:w('closing.reason.'+reasonKind(entry?.error_kind))});
  }else{
   const last=entry?.ok===true&&entry?.collected_at&&Number.isFinite(Date.parse(entry.collected_at))?dayOf(new Date(entry.collected_at),zone):null;
   notRead.push({kind,label,reason:last?w('closing.reason.earlier',{day:dayAndMonth(last,language)}):w('closing.reason.not-collected')});
  }
 }
 // One source is named as the person named it; several of one kind (an area brings up to 6 searches and
 // several feeds) are told as a count per kind, and what was not read is grouped by kind and reason.
 const group=(items,keyOf)=>{const map=new Map();for(const item of items){const key=keyOf(item);(map.get(key)||map.set(key,[]).get(key)).push(item);}return [...map.values()];};
 const readParts=group(read,i=>i.kind).map(g=>g.length===1?g[0].label+' ('+g[0].count+')':w('closing.many.'+g[0].kind,{n:g.length})+' ('+g.reduce((n,i)=>n+i.count,0)+')');
 const notReadParts=[...group(notRead,i=>i.kind+'|'+i.reason).map(g=>(g.length===1?g[0].label:w('closing.many.'+g[0].kind,{n:g.length}))+' ('+g[0].reason+')'),...topics];
 const readAll=[...readParts];
 if(notebook)readAll.push(w(notebook.journal?'closing.notebook-journal':'closing.notebook'));
 const separator=w('closing.separator');
 return [readAll.length?w('closing.read',{list:readAll.join(separator)}):'',
  notReadParts.length?w('closing.not-read',{list:notReadParts.join(separator)}):'',
  undatedAreas.length?w('closing.undated-news',{list:undatedAreas.join(separator)}):''].filter(Boolean).join(' ');
}

// The observed state line as the collection kept it today, else the "not available" line; '' when the
// person did not switch it on.
export function observedLine({status={},on=false,now=new Date(),zone='UTC'}={}){
 if(!on)return '';
 const entry=status?.[OBSERVED_ID],line=entry&&entry.ok===true&&collectedOn(entry,dayOf(now,zone),zone)&&typeof entry.line==='string'?entry.line:'';
 return line&&line.startsWith(PREFIX)?line:UNAVAILABLE;
}

// What this brief ends with: {observed, closing, lines}.
export function closingBlock({status={},sources=[],notebook=null,undatedAreas=[],language='en',now=new Date(),zone='UTC',observed=false}={}){
 const closing=closingLine({status,sources,notebook,undatedAreas,language,now,zone}),line=observedLine({status,on:observed,now,zone});
 const openings=['closing.read','closing.not-read'].map(key=>words(language,key).split('{list}')[0].trim()).filter(Boolean);
 return {observed:line,closing,lines:[line,closing].filter(Boolean),openings};
}

// The same, from the notebook's own records (what briefing.mjs calls).
// status and sources: what the brief itself was written from (its collection), so the line never says what the brief did not see.
export function closingFor({store,language,now,zone,notebook={journal:true},status=null,sources=null,undatedAreas=[]}){
 return closingBlock({status:status||readStatus(store.root),sources:sources||briefSources(store).filter(s=>s.enabled!==false),notebook,undatedAreas,language,now,zone,observed:observedStateOn(store)});
}

const linesOf=text=>String(text??'').split(/\r?\n/);
const owned=(line,block)=>block.lines.includes(line.trim())||line.startsWith(PREFIX)||(block.openings||[]).some(opening=>line.trim().startsWith(opening));
// The note without the program's last lines (a line the writer wrote of the same kind goes too).
export function closingBody(text,block){
 if(!block||!block.lines.length||typeof text!=='string')return text;
 return linesOf(text).filter(line=>!owned(line,block)).join('\n').replace(/\n{3,}/g,'\n\n').trimEnd();
}
// The note with the closing lines last: the observed state line, then the closing line.
export function applyClosing(text,block){
 if(!block||!block.lines.length)return text;
 return [closingBody(text,block),...block.lines].filter(Boolean).join('\n\n');
}
// What the gate asks: the closing line is the last line, the observed state line just before it.
export function closingErrors(text,block){
 if(!block||!block.lines.length||typeof text!=='string')return [];
 const lines=linesOf(text).map(l=>l.trim()).filter(Boolean),errors=[];
 if(block.closing&&lines.at(-1)!==block.closing)errors.push('Include the closing line word for word, as the last line of its own');
 const at=block.closing?lines.length-2:lines.length-1;
 if(block.observed&&lines[at]!==block.observed)errors.push('Include the observed state line word for word, as one line of its own just before the closing line');
 return errors;
}

// Ignore the program's coverage, closing, observed-state and late lines when comparing two notes.
const OPENINGS=(()=>{const out=new Set();for(const code of Object.keys(wordTable.late||{})){for(const [key,mark] of [['closing.read','{list}'],['closing.not-read','{list}'],['late','{due}']]){const t=wordTable[key]?.[code];if(t){const o=t.split(mark)[0].trim();if(o)out.add(o);}}}return [...out];})();
export const COVERAGE_KEYS=Object.freeze({promises:'coverage.promises',dates:'coverage.dates'});
const COVERAGE_LINES=new Set(Object.values(COVERAGE_KEYS).flatMap(key=>Object.values(wordTable[key])));
export const isCoverageLine=line=>COVERAGE_LINES.has(line.trim());
export function withoutProgramLines(text){
 const paragraphs=linesOf(text).filter(line=>{const t=line.trim();return !(t.startsWith(PREFIX)||OPENINGS.some(o=>t.startsWith(o)));}).join('\n').trim().split(/\n{2,}/);
 const body=paragraphs.findIndex(paragraph=>!isCoverageLine(paragraph));
 return body<0?'':paragraphs.slice(body).join('\n\n');
}
