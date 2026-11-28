import fs from 'node:fs';
import path from 'node:path';
import {isReadable,key as layoutKey,systemFolder} from './records/layout.mjs';

// A BOUND FIELD OF AN ADD-ON'S PAGE (#1182). A `text` or `list` part is bound to one section of one
// note: the lines under a heading, up to the next heading at the same or a higher level. The
// notebook, never the add-on's request, says which note; it must be a note record under notebook/.
// A write goes through the records path (writer lock, history, changes log, sync pick-up) and
// replaces only that section of the note as it is now, so edits elsewhere in the note are kept. A
// section that changed since the page loaded it is never overwritten: nothing is written, both texts
// are kept (the newer one in the answer, the person's in the stale-write pile).
const headingLine=/^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$/;
const setextLine=/^ {0,3}(?:=+|-+)\s*$/;
const headingTitle=text=>text.trim().replace(/[ \t]+#+[ \t]*$/,'').replace(/\s+/g,' ');

function scanSections(lines){
  const found=[];
  let fence=null;
  for(let i=0;i<lines.length;i++){
    const line=lines[i].replace(/\r$/,''),marker=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if(fence){
      if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence=null;
      continue;
    }
    if(marker){fence=marker[1];continue;}
    const atx=headingLine.exec(line);
    if(atx){found.push({start:i,body:i+1,level:atx[1].length,title:headingTitle(atx[2])});continue;}
    if(/^ {0,3}\S/.test(line)&&setextLine.test(lines[i+1]??'')){
      found.push({start:i,body:i+2,level:lines[i+1].trimStart()[0]==='='?1:2,title:line.trim().replace(/\s+/g,' ')});
      i++;
    }
  }
  return {headings:found,fence};
}

function sectionRange(lines,title,includeNested){
  const {headings,fence}=scanSections(lines),at=headings.findIndex(h=>h.title===title);
  const heading=headings[at];
  const next=heading&&headings.slice(at+1).find(h=>!includeNested||h.level<=heading.level);
  return {body:heading?.body,end:next?.start??lines.length,level:heading?.level??2,openFence:!next&&Boolean(fence)};
}

export function readSection(content,title,includeNested=true){
  const lines=String(content??'').split('\n'),range=sectionRange(lines,title,includeNested);
  return range.body===undefined?'':lines.slice(range.body,range.end).join('\n').replace(/\r\n/g,'\n').trim();
}

export function writeSection(content,title,text,includeNested=true){
  const lines=String(content??'').split('\n'),range=sectionRange(lines,title,includeNested);
  const headingEnd=range.body===undefined?lines.find(line=>line.endsWith('\r')):lines[range.body-1];
  const eol=headingEnd?.endsWith('\r')?'\r\n':'\n';
  const body=text.trim()?['',...text.trim().split(/\r?\n/),'']:[''];
  if(range.body===undefined)return (content?content+(content.endsWith('\n')?eol:eol+eol):'')+['## '+title,...body].join(eol);
  // Keep lines outside the replacement byte-for-byte, including mixed line endings.
  const after=lines.slice(range.end);
  const replacement=body.join(eol)+(after.length?eol:'');
  return lines.slice(0,range.body).join('\n')+'\n'+replacement+after.join('\n');
}

// A list is its bullets: "- one" per line. The page edits items; the note keeps them as bullets.
export const listItems=text=>text.split('\n').map(l=>l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/,'').trim()).filter(Boolean);
export const listText=items=>items.map(i=>'- '+String(i).replace(/\s+/g,' ').trim()).filter(l=>l!=='- ').join('\n');

const plain=(message,extra={})=>Object.assign(new Error(message),extra);

// The note record a bind names, or an error with one plain sentence. The path is relative to notebook/.
export function noteOf(store,bindNote){
  store.read();
  const relative=String(bindNote);
  if(!relative||relative.includes('\\')||relative.includes('\0')||path.posix.isAbsolute(relative)||relative.split('/').includes('..'))throw plain('That page points outside the notebook.',{status:400});
  const normalized=path.posix.normalize(relative);
  if([systemFolder,'trash'].includes(layoutKey(normalized.split('/')[0])))throw plain('That notebook record is unavailable to add-ons.',{status:404});
  const file=path.join(store.recordsRoot,...normalized.split('/'));
  let real;try{real=fs.realpathSync(file);if(fs.lstatSync(file).isSymbolicLink())throw 0;}catch{throw plain('The note this page keeps its text in is not there.',{status:404});}
  if(real!==path.join(fs.realpathSync(store.recordsRoot),normalized))throw plain('That page points outside the notebook.',{status:400});
  const key=store.keyOfFile.get(file)||store.keyOfFile.get(real);
  if(!key?.startsWith('notes/'))throw plain('The note this page keeps its text in is not there.',{status:404});
  const note=store.get('notes',key.slice('notes/'.length));
  if(!note||!isReadable(note)||note.is_trashed)throw plain('The note this page keeps its text in is not there.',{status:404});
  return note;
}

export function readField(store,bind,includeNested=true){return readSection(noteOf(store,bind.note).content,bind.section,includeNested); }

// {state:'saved',value} or {state:'conflict',current} (nothing written). `base` is the section the page loaded.
export async function writeField(store,bind,{value,base,includeNested=true}){
  if(typeof value!=='string'||typeof base!=='string')throw plain('Send the new text and the text it started from.',{status:400});
  return store.withLockAsync(()=>{
    const id=noteOf(store,bind.note).id;
    store.freshen([store.fileOf.get('notes/'+id)]);
    return writeUnder(store,bind,value,base,noteOf(store,bind.note),includeNested);
  });
}

function writeUnder(store,bind,value,base,note,includeNested){
  value=value.replace(/\r\n/g,'\n').trim();
  base=base.replace(/\r\n/g,'\n').trim();
  const lines=String(note.content??'').split('\n'),range=sectionRange(lines,bind.section,includeNested);
  const draft=scanSections(value.split('\n'));
  if(draft.fence||range.openFence)throw plain('Close the code block with a matching fence before saving this section.',{status:400});
  if(draft.headings.some(h=>!includeNested||h.level<=range.level))throw plain('A heading at this level would split the section. Use a smaller heading or plain text.',{status:400});
  const current=readSection(note.content,bind.section,includeNested);
  if(current!==base&&current!==value){
    try{store.conflict('notes',{...note,content:writeSection(note.content,bind.section,value,includeNested)},note);}catch(error){if(error.code!=='CONFLICT')throw error;}
    return {state:'conflict',current};
  }
  if(current!==value)store.saveUnderLock('notes',{...note,content:writeSection(note.content,bind.section,value,includeNested)},note._hash);
  return {state:'saved',value};
}
