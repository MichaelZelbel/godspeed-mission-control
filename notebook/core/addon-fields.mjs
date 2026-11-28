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

const itemMarker=/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const itemText=line=>line.replace(itemMarker,'').trim();
const cleanItem=item=>String(item).replace(/[\r\n]+/g,' ').trim();
export const listItems=text=>text.split('\n').map(itemText).filter(Boolean);
const listText=items=>items.map(cleanItem).filter(Boolean).map(item=>'- '+item).join('\n');

function listSection(lines,range){
  return range.body===undefined?'':lines.slice(range.body,range.end).join('\n');
}

// Match unchanged items in order, then patch only the lines between those matches.
function patchList(base,items,eol,indices){
  const lines=base.split('\n'),old=[],positions=new Map(),edits=new Map(),insertions=new Map();
  lines.forEach((line,index)=>{
    const item=itemText(line);
    if(!item)return;
    if(!positions.has(item))positions.set(item,[]);
    positions.get(item).push(old.length);
    old.push({line,index});
  });
  const replace=(index,item)=>{
    const {line,index:lineIndex}=old[index];
    const prefix=itemMarker.exec(line)?.[0]??line.match(/^[ \t]*/)[0];
    if(item!==itemText(line))edits.set(lineIndex,prefix+item+line.match(/[ \t]*\r?$/)[0]);
  };
  const patch=(from,to,first,last)=>{
    const sameCount=!indices&&to-from===last-first;
    for(let i=from;i<to;i++){
      if(sameCount)replace(i,items[first+i-from]);
      else edits.set(old[i].index,null);
    }
    if(!sameCount&&first<last){
      const at=old[from]?.index??(old.length?old.at(-1).index+1:lines[0]===''?1:0);
      insertions.set(at,items.slice(first,last).map(item=>'- '+item+eol.slice(0,-1)));
    }
  };
  let from=0,first=0;
  const cursors=new Map();
  for(let i=0;i<items.length;i++){
    let match=indices?.[i];
    if(!indices){
      const candidates=positions.get(items[i]);
      if(!candidates)continue;
      let cursor=cursors.get(items[i])??0;
      while(candidates[cursor]<from)cursor++;
      cursors.set(items[i],cursor);
      match=candidates[cursor];
    }
    if(match===null||match===undefined)continue;
    if(!Number.isInteger(match)||match<from||match>=old.length)throw plain('Send the list in its original order.',{status:400});
    patch(from,match,first,i);
    replace(match,items[i]);
    from=match+1;first=i+1;
  }
  patch(from,old.length,first,items.length);
  const result=[];
  for(let i=0;i<=lines.length;i++){
    const added=insertions.get(i);
    if(added){
      if(i===lines.length&&result.length&&!result.at(-1).endsWith('\r')&&eol==='\r\n')result[result.length-1]+='\r';
      result.push(...added);
      if(i===lines.length)result[result.length-1]=result.at(-1).replace(/\r$/,'');
    }
    if(i<lines.length&&edits.get(i)!==null)result.push(edits.get(i)??lines[i]);
  }
  if(!base&&result[0]==='')result.shift();
  if(result.length&&edits.get(lines.length-1)===null&&!insertions.has(lines.length))result.push('');
  return result;
}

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

export function readField(store,bind){return readSection(noteOf(store,bind.note).content,bind.section);}
export function readListField(store,bind){
  const lines=String(noteOf(store,bind.note).content??'').split('\n');
  return listSection(lines,sectionRange(lines,bind.section,false));
}

// {state:'saved',value} or {state:'conflict',current} (nothing written). `base` is the section the page loaded.
export async function writeField(store,bind,{value,base,list=false,indices}){
  if(list?(!Array.isArray(value)||!(typeof base==='string'||Array.isArray(base))||value.some(item=>typeof item!=='string')):(typeof value!=='string'||typeof base!=='string'))throw plain('Send the new text and the text it started from.',{status:400});
  return store.withLockAsync(()=>{
    const id=noteOf(store,bind.note).id;
    store.freshen([store.fileOf.get('notes/'+id)]);
    const note=noteOf(store,bind.note);
    return list?writeListUnder(store,bind,value,base,note,indices):writeUnder(store,bind,value,base,note);
  });
}

function writeUnder(store,bind,value,base,note){
  value=value.replace(/\r\n/g,'\n').trim();
  base=base.replace(/\r\n/g,'\n').trim();
  const lines=String(note.content??'').split('\n'),range=sectionRange(lines,bind.section,true);
  const draft=scanSections(value.split('\n'));
  if(draft.fence||range.openFence)throw plain('Close the code block with a matching fence before saving this section.',{status:400});
  if(draft.headings.some(h=>h.level<=range.level))throw plain('A heading at this level would split the section. Use a smaller heading or plain text.',{status:400});
  const current=readSection(note.content,bind.section);
  if(current!==base&&current!==value){
    try{store.conflict('notes',{...note,content:writeSection(note.content,bind.section,value)},note);}catch(error){if(error.code!=='CONFLICT')throw error;}
    return {state:'conflict',current};
  }
  if(current!==value)store.saveUnderLock('notes',{...note,content:writeSection(note.content,bind.section,value)},note._hash);
  return {state:'saved',value};
}


function writeListUnder(store,bind,value,base,note,indices){
  const lines=String(note.content??'').split('\n'),range=sectionRange(lines,bind.section,false);
  const current=listSection(lines,range);
  const legacy=Array.isArray(base);
  const matches=legacy?readSection(note.content,bind.section,false)===listText(base):current===base;
  const eol=(lines[range.body-1]??lines.find(line=>line.endsWith('\r')))?.endsWith('\r')?'\r\n':'\n';
  if(indices!==undefined&&(!Array.isArray(indices)||indices.length!==value.length))throw plain('Send one position for each list item.',{status:400});
  const items=value.map(cleanItem);
  const edited=patchList(matches?current:legacy?listText(base):base,items.filter(Boolean),eol,indices?.filter((_,i)=>items[i]));
  const draft=scanSections(edited);
  if(draft.fence||range.openFence)throw plain('Close the code block with a matching fence before saving this section.',{status:400});
  if(draft.headings.length)throw plain('A heading at this level would split the section. Use a smaller heading or plain text.',{status:400});
  const content=range.body===undefined
    ? writeSection(note.content,bind.section,edited.join('\n'),false)
    : [...lines.slice(0,range.body),...edited,...lines.slice(range.end)].join('\n');
  if(!matches&&current!==edited.join('\n')){
    try{store.conflict('notes',{...note,content},note);}catch(error){if(error.code!=='CONFLICT')throw error;}
    return {state:'conflict',current};
  }
  if(current!==edited.join('\n'))store.saveUnderLock('notes',{...note,content},note._hash);
  const saved=content.split('\n');
  return {state:'saved',value:listSection(saved,sectionRange(saved,bind.section,false))};
}
