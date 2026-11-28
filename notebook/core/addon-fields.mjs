import fs from 'node:fs';
import path from 'node:path';

// A BOUND FIELD OF AN ADD-ON'S PAGE (#1182). A `text` or `list` part is bound to one section of one
// note: the lines under a heading, up to the next heading. The
// notebook, never the add-on's request, says which note; it must be a note record under notebook/.
// A write goes through the records path (writer lock, history, changes log, sync pick-up) and
// replaces only that section of the note as it is now, so edits elsewhere in the note are kept. A
// section that changed since the page loaded it is never overwritten: nothing is written, both texts
// are kept (the newer one in the answer, the person's in the stale-write pile).
const headingLine=/^ {0,3}#{1,6}(?:[ \t]+|$)(.*)$/;
const setextLine=/^ {0,3}(?:=+|-+)\s*$/;
const headingTitle=text=>text.trim().replace(/[ \t]+#+[ \t]*$/,'').replace(/\s+/g,' ');

function headings(lines){
  const found=[];
  let fence=null;
  for(let i=0;i<lines.length;i++){
    const line=lines[i],marker=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if(fence){
      if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence=null;
      continue;
    }
    if(marker){fence=marker[1];continue;}
    const atx=headingLine.exec(line);
    if(atx){found.push({start:i,body:i+1,title:headingTitle(atx[1])});continue;}
    if(/^ {0,3}\S/.test(line)&&setextLine.test(lines[i+1]??'')){
      found.push({start:i,body:i+2,title:line.trim().replace(/\s+/g,' ')});
      i++;
    }
  }
  return found;
}

function sectionRange(lines,title){
  const all=headings(lines),at=all.findIndex(h=>h.title===title);
  return at<0?null:{body:all[at].body,end:all[at+1]?.start??lines.length};
}

export function readSection(content,title){
  const lines=String(content??'').split('\n'),range=sectionRange(lines,title);
  return range?lines.slice(range.body,range.end).join('\n').trim():'';
}

export function writeSection(content,title,text){
  const lines=String(content??'').split('\n'),range=sectionRange(lines,title),body=text.trim()?['',...text.trim().split('\n'),'']:[''];
  if(!range)return (content?content+(content.endsWith('\n')?'\n':'\n\n'):'')+['## '+title,...body].join('\n');
  return [...lines.slice(0,range.body),...body,...lines.slice(range.end)].join('\n');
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
  const file=path.join(store.recordsRoot,...path.posix.normalize(relative).split('/'));
  let real;try{real=fs.realpathSync(file);if(fs.lstatSync(file).isSymbolicLink())throw 0;}catch{throw plain('The note this page keeps its text in is not there.',{status:404});}
  if(real!==path.join(fs.realpathSync(store.recordsRoot),path.posix.normalize(relative)))throw plain('That page points outside the notebook.',{status:400});
  const key=store.keyOfFile.get(file)||store.keyOfFile.get(real);
  if(!key?.startsWith('notes/'))throw plain('The note this page keeps its text in is not there.',{status:404});
  const note=store.get('notes',key.slice('notes/'.length));
  if(!note||note.is_trashed)throw plain('The note this page keeps its text in is not there.',{status:404});
  return note;
}

export function readField(store,bind){return readSection(noteOf(store,bind.note).content,bind.section);}

// {state:'saved',value} or {state:'conflict',current} (nothing written). `base` is the section the page loaded.
export async function writeField(store,bind,{value,base}){
  if(typeof value!=='string'||typeof base!=='string')throw plain('Send the new text and the text it started from.',{status:400});
  if(headings(value.split('\n')).length)throw plain('A line that starts with # would split this section, so the page could not show it again. Start that line with something else.',{status:400});
  return store.withLockAsync(()=>{
    const id=noteOf(store,bind.note).id;
    store.freshen([store.fileOf.get('notes/'+id)]);
    return writeUnder(store,bind,value,base,noteOf(store,bind.note));
  });
}

function writeUnder(store,bind,value,base,note){
  const current=readSection(note.content,bind.section);
  if(current!==base.trim()&&current!==value.trim()){
    try{store.conflict('notes',{...note,content:writeSection(note.content,bind.section,value)},note);}catch(error){if(error.code!=='CONFLICT')throw error;}
    return {state:'conflict',current};
  }
  if(current!==value.trim())store.saveUnderLock('notes',{...note,content:writeSection(note.content,bind.section,value)},note._hash);
  return {state:'saved',value:value.trim()};
}
