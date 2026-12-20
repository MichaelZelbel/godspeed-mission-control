// THE ITEMS THE MORNING BRIEF IS WRITTEN FROM (2.0.0-beta.44, ticket 01, #1449).
//
// Until this release the brief (briefing.mjs) fetched the pages of its watch topics while it wrote,
// and fetched more when its news was thin, so a slow or failing site held up or thinned the morning,
// and nothing else could become a source without growing that one function. Now every source is
// collected by a program before the brief is written (scripts/brief-collect.mjs, the "Brief
// collection" routine half an hour before the brief), into one list kept on this computer:
//
//   <mission control>/.godspeed/brief-items/<source id>/<YYYY-MM-DD>.jsonl   one file per source and day
//   <mission control>/.godspeed/brief-items/status.json                     how each source's last collection went
//   <mission control>/.godspeed/brief-items/collect.lock                    one collection at a time
//
// .godspeed is never synced, never put in the knowledge repository and never indexed or read into
// the AI's context (file-policy.mjs, durable: no path part may start with a dot). Folders are this
// account's only (0700), files too (0600), where the system has modes.
//
// Every item has one shape, whatever its source: {id, source, kind, at, from, what, link, note}.
// source is the source's id, kind what it is (watch, mail, linkedin, calendar, feed, search), at an
// ISO time, from who or what it came from, what its text in plain words cut to 600 characters by
// this program, link an address or null, note the person's one sentence for that source. id is
// the same for the same item (a hash of the source and the item's own id, else its link), so
// collecting twice keeps it once. At most 20 items per source and day: the 20 newest are kept and
// the rest counted as left out. Day files older than seven days are deleted on every collection, and
// a source that is disconnected has its folder and status deleted at once (forgetSource).
//
// The sources themselves are defined in one synced settings record, `brief` (never a secret in it):
// {sources:[{id, kind, label, note, enabled, ...the kind's own fields}]}. The person's watch topics
// are always a source, `watch`, also when the record names none, so a brief with no sources defined
// reads what it read before; saving a source with the id `watch` gives it a note or switches it off.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {atomic} from './records/store.mjs';
import {dayOf} from './trackers.mjs';
import {forgetSentBriefs} from './brief-sent.mjs';

export const ITEMS_FOLDER='brief-items';
export const MAX_ITEMS_PER_DAY=20;
export const ITEM_TEXT_LIMIT=600;
export const KEEP_DAYS=7;
// A lock older than this belongs to a collection that died or hangs; the next one takes it over.
export const LOCK_STALE_MS=15*60000;
// The kinds of source the brief knows. Each kind is read by its collector (brief-collectors.mjs).
export const SOURCE_KINDS=['watch','mail','linkedin','calendar','feed','search','observed-state'];
export const WATCH_SOURCE=Object.freeze({id:'watch',kind:'watch',label:'Your watch topics',note:null,enabled:true});
// The observed state of the world (tools/observed-state.js): a source only when the person switched it on, the setting `brief.observed_state` (ticket 16).
export const OBSERVED_STATE_SOURCE=Object.freeze({id:'observed-state',kind:'observed-state',label:'The observed state of the world',note:null,enabled:true});

const SOURCE_ID=/^[a-z0-9][a-z0-9-]{0,62}$/;
const KIND=/^[a-z][a-z0-9-]{0,31}$/;
const DAY_FILE=/^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const LABEL_LIMIT=80,NOTE_LIMIT=300,FROM_LIMIT=200,LINK_LIMIT=2000,FIELDS_LIMIT=4000;
// A source definition is synced, so it never holds a secret: a field named like one is refused.
const SECRET_FIELD=/pass(?:word|wd)?|secret|token|api[-_]?key|credential|cookie|authori[sz]ation|private[-_]?key/i;
const BASE_FIELDS=['id','kind','label','note','enabled'];
const MODES=process.platform!=='win32';

const root=of=>typeof of==='string'?of:of?.root;
export const itemsFolder=of=>path.join(root(of),'.godspeed',ITEMS_FOLDER);
const sourceFolder=(of,id)=>path.join(itemsFolder(of),id);
const statusFile=of=>path.join(itemsFolder(of),'status.json');
const lockFile=of=>path.join(itemsFolder(of),'collect.lock');

// This account's only: the folders 0700, the files 0600 (mkdir's mode is not applied to a folder
// that is already there, and the account's umask may narrow it, so it is set after).
function folder(dir){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 if(MODES)fs.chmodSync(dir,0o700);
 return dir;
}
function writeFile(file,text){
 atomic(file,text,{mode:0o600});
 if(MODES)fs.chmodSync(file,0o600);
}

// Plain text: no control characters (line breaks included) and no characters that turn the
// direction of text, which can hide words; runs of space become one. Cut by characters, never in
// the middle of one.
const CONTROLS='\\u0000-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069';
const CONTROL=new RegExp('['+CONTROLS+']','g'),HAS_CONTROL=new RegExp('['+CONTROLS+']');
export function plainText(value,limit=ITEM_TEXT_LIMIT){
 if(value===null||value===undefined)return '';
 const text=String(value).replace(CONTROL,' ').replace(/\s+/g,' ').trim();
 const chars=[...text];
 return chars.length>limit?chars.slice(0,limit).join('').trimEnd():text;
}
function safeLink(value){
 if(typeof value!=='string')return null;
 const text=value.trim();if(!text||text.length>LINK_LIMIT||HAS_CONTROL.test(text))return null;
 try{const url=new URL(text);return ['http:','https:'].includes(url.protocol)?url.href:null;}catch{return null;}
}
const isoTime=(value,fallback)=>{const at=Date.parse(value);return Number.isFinite(at)?new Date(at).toISOString():fallback;};
export const itemId=(source,ref)=>'item-'+createHash('sha256').update(String(source)+'\n'+String(ref)).digest('hex').slice(0,32);

// One collected item in the shape every source shares, or null when it says nothing. raw is what a
// collector found: {ref?, kind?, at?, from?, what, link?}; ref is the item's own id at its source.
export function makeItem(raw,{source,now=new Date()}){
 if(!raw||typeof raw!=='object'||!source?.id)return null;
 const what=plainText(raw.what,ITEM_TEXT_LIMIT);if(!what)return null;
 const link=safeLink(raw.link),at=isoTime(raw.at,new Date(now).toISOString());
 const ref=raw.ref!==undefined&&raw.ref!==null&&String(raw.ref)!==''?'ref:'+String(raw.ref):link?'link:'+link:'text:'+at+'\n'+what;
 const kind=typeof raw.kind==='string'&&KIND.test(raw.kind)?raw.kind:source.kind;
 const item={id:itemId(source.id,ref),source:source.id,kind,at,from:plainText(raw.from,FROM_LIMIT)||null,what,link,note:plainText(source.note,NOTE_LIMIT)||null};
 if(kind==='feed'&&typeof raw.published_at==='string')item.published_at=raw.published_at;
 if(kind==='search'&&Number.isInteger(raw.search_rank)&&raw.search_rank>0)item.search_rank=raw.search_rank;
 if(kind==='calendar'&&raw.calendar&&['daily','other'].includes(raw.calendar.repeat)){
  const title=plainText(raw.calendar.title,80);
  const key=typeof raw.calendar.key==='string'&&/^[a-f0-9]{40}$/.test(raw.calendar.key)?raw.calendar.key:null;
  if(title)item.calendar={title,repeat:raw.calendar.repeat,...(key?{key}:{})};
 }
 return item;
}

function readDayFile(file){
 let text;try{text=fs.readFileSync(file,'utf8');}catch{return [];}
 const items=[];
 for(const line of text.split('\n')){if(!line.trim())continue;try{const item=JSON.parse(line);if(item&&typeof item.id==='string')items.push(item);}catch{}}
 return items;
}
const newestFirst=(a,b)=>String(b.at).localeCompare(String(a.at))||String(a.id).localeCompare(String(b.id));

// Adds what a source found today to its day file: an item already there is kept once (with the
// source's current note), and of everything the 20 newest are kept. left_out counts the rest.
export function addItems(of,{source,day,items,now=new Date()}){
 if(!SOURCE_ID.test(String(source?.id||'')))throw Error('A source needs an id of small letters, digits and dashes');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(String(day||'')))throw Error('A day is written like 2026-12-10');
 folder(itemsFolder(of));const dir=folder(sourceFolder(of,source.id)),file=path.join(dir,day+'.jsonl');
 const existing=readDayFile(file),before=new Set(existing.map(i=>i.id)),byId=new Map(existing.map(i=>[i.id,i]));
 const made=(Array.isArray(items)?items:[]).map(raw=>makeItem(raw,{source,now})).filter(Boolean);
 for(const item of made)byId.set(item.id,item);
 const all=[...byId.values()].sort(newestFirst),kept=all.slice(0,MAX_ITEMS_PER_DAY);
 if(kept.length||existing.length||fs.existsSync(file))writeFile(file,kept.map(item=>JSON.stringify(item)).join('\n')+(kept.length?'\n':''));
 return {count:kept.length,left_out:all.length-kept.length,added:made.filter(i=>!before.has(i.id)&&kept.includes(byId.get(i.id))).length};
}

// The items of one day, newest first: of the sources named, else of every source.
export function readItems(of,{day,sources=null}){
 const base=itemsFolder(of);let ids;
 try{ids=sources?sources.filter(id=>SOURCE_ID.test(String(id))):fs.readdirSync(base).filter(id=>SOURCE_ID.test(id));}catch{return [];}
 return ids.flatMap(id=>readDayFile(path.join(base,id,day+'.jsonl')).filter(item=>item.source===id)).sort(newestFirst);
}
export const countItems=(of,id,day)=>SOURCE_ID.test(String(id))?readDayFile(path.join(sourceFolder(of,id),day+'.jsonl')).length:0;

// Day files older than seven days go, on every collection. A folder left empty goes too, unless
// its source is still defined.
export function pruneItems(of,{today,keep=KEEP_DAYS,defined=[]}){
 const base=itemsFolder(of),oldest=shiftDay(today,-keep),removed=[];
 let ids;try{ids=fs.readdirSync(base).filter(id=>SOURCE_ID.test(id));}catch{return removed;}
 for(const id of ids){
  const dir=path.join(base,id);let names;try{if(!fs.statSync(dir).isDirectory())continue;names=fs.readdirSync(dir);}catch{continue;}
  for(const name of names){const day=DAY_FILE.exec(name)?.[1];if(day&&day<oldest){fs.rmSync(path.join(dir,name),{force:true});removed.push(id+'/'+name);}}
  try{if(!defined.includes(id)&&!fs.readdirSync(dir).length)fs.rmdirSync(dir);}catch{}
 }
 return removed;
}
function shiftDay(day,days){const at=Date.UTC(+day.slice(0,4),+day.slice(5,7)-1,+day.slice(8,10))+days*86400000;return new Date(at).toISOString().slice(0,10);}

// How each source's last collection went: {<source id>: {source, label, kind, collected_at, ok,
// error_kind, error, count, left_out, ...what its collector adds}}.
export function readStatus(of){
 try{const data=JSON.parse(fs.readFileSync(statusFile(of),'utf8'));return data&&typeof data.sources==='object'&&!Array.isArray(data.sources)?data.sources:{};}catch{return {};}
}
export function writeStatus(of,sources){
 folder(itemsFolder(of));
 writeFile(statusFile(of),JSON.stringify({sources},null,1)+'\n');
}
// Whether a source was collected on the day given, in the installation's time zone.
export const collectedOn=(entry,today,zone)=>!!entry?.collected_at&&Number.isFinite(Date.parse(entry.collected_at))&&dayOf(new Date(entry.collected_at),zone)===today;

// A source disconnected: its items and its status go at once, and so does every brief that cites one
// of its items, with that day's saved options (brief-sent.mjs; ticket 08).
export function forgetSource(of,id){
 if(!SOURCE_ID.test(String(id||'')))throw Error('Choose a source by its id');
 fs.rmSync(sourceFolder(of,id),{recursive:true,force:true});
 forgetSentBriefs(root(of),id);
 const status=readStatus(of);
 if(id in status){delete status[id];writeStatus(of,status);}
}

// THE SOURCE DEFINITIONS (settings record `brief`).
const savedSources=store=>{const record=store.get('settings','brief');return record&&!record.removed_at&&Array.isArray(record.sources)?record.sources:[];};
function cleanSource(source,{strict=false}={}){
 const refuse=message=>{if(strict)throw Error(message);return null;};
 if(!source||typeof source!=='object'||Array.isArray(source))return refuse('A source is written as an object');
 const id=String(source.id||'').trim();
 if(!SOURCE_ID.test(id))return refuse('A source needs an id of small letters, digits and dashes, like school-portal');
 const kind=String(source.kind||'').trim();
 if(!KIND.test(kind)||!SOURCE_KINDS.includes(kind)&&!extraKinds.has(kind))return refuse('Godspeed cannot read a source of the kind "'+kind+'"');
 if(kind==='watch'&&id!==WATCH_SOURCE.id)return refuse('Your watch topics are one source, with the id "watch"');
 const label=plainText(source.label,LABEL_LIMIT)||(kind==='watch'?WATCH_SOURCE.label:id);
 if(source.note!==undefined&&source.note!==null&&typeof source.note!=='string')return refuse('A source\'s note is one sentence');
 const note=plainText(source.note,NOTE_LIMIT)||null;
 if(source.enabled!==undefined&&typeof source.enabled!=='boolean')return refuse('A source is switched on or off with true or false');
 const extra={};
 for(const [key,value] of Object.entries(source)){
  if(BASE_FIELDS.includes(key))continue;
  if(SECRET_FIELD.test(key))return refuse('A source is synced to your other computers, so it never holds a secret: "'+key+'" is kept elsewhere');
  if(!/^[a-z][a-z0-9_]{0,40}$/.test(key))return refuse('A source\'s fields are named with small letters, digits and underscores');
  extra[key]=value;
 }
 let size;try{size=JSON.stringify(extra).length;}catch{return refuse('A source holds plain values only');}
 if(size>FIELDS_LIMIT)return refuse('A source holds at most '+FIELDS_LIMIT+' characters of its own settings');
 return {id,kind,label,note,enabled:source.enabled!==false,...extra};
}
// Kinds a test or an add-on registered beside the known ones (brief-collectors.mjs registerCollector).
const extraKinds=new Set();
export const allowSourceKind=kind=>{if(KIND.test(String(kind)))extraKinds.add(kind);};
export const forgetSourceKind=kind=>extraKinds.delete(kind);

// Every source of the brief: the ones the record defines, and the watch topics unless the record
// says otherwise. A definition that cannot be read is skipped, never the brief.
export function briefSources(store){
 const sources=[...new Map(savedSources(store).map(s=>cleanSource(s)).filter(Boolean).filter(s=>s.kind!=='observed-state').map(s=>[s.id,s])).values()];
 const all=sources.some(s=>s.id===WATCH_SOURCE.id)?sources:[{...WATCH_SOURCE},...sources];
 return observedStateOn(store)?[...all,{...OBSERVED_STATE_SOURCE}]:all;
}
// Whether the person switched the observed state line on (off unless they did).
export const observedStateOn=store=>{const record=store.get('settings','brief');return !!record&&!record.removed_at&&record.observed_state===true;};
export function setObservedState(store,on){
 store.save('settings',{id:'brief',sources:savedSources(store),observed_state:on===true});
 return on===true;
}
// The ids of the sources the person removed (record `brief`, `removed`): a source the program adds by itself
// (the Gmail ones, brief-mail.mjs) is not added again after the person removed it.
export const removedSources=store=>{const record=store.get('settings','brief');return record&&!record.removed_at&&Array.isArray(record.removed)?record.removed.filter(id=>SOURCE_ID.test(String(id))):[];};
export function saveBriefSource(store,source){
 const clean=cleanSource(source,{strict:true});
 store.save('settings',{id:'brief',sources:[...savedSources(store).filter(s=>s?.id!==clean.id),clean],removed:removedSources(store).filter(id=>id!==clean.id)});
 return clean;
}
// Disconnecting a source: its definition goes, and its items and status with it. The id is remembered as removed.
export function removeBriefSource(store,id){
 if(!SOURCE_ID.test(String(id||'')))throw Error('Choose a source by its id');
 const saved=savedSources(store);
 store.save('settings',{id:'brief',sources:saved.filter(s=>s?.id!==id),removed:[...new Set([...removedSources(store),id])].slice(-50)});
 forgetSource(store.root,id);
}

// THE COLLECTION LOCK: one collection at a time, on this computer. A second caller waits for the
// running one, up to waitMs; null when it is still running then. A lock older than fifteen minutes,
// or one whose program on this computer is gone, is taken over.
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function alive(pid){if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}}
function lockStale(file){
 let stat,owner=null;try{stat=fs.statSync(file);owner=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return false;}
 if(!stat)return false;
 if(Date.now()-stat.mtimeMs>LOCK_STALE_MS)return {token:owner?.token??null};
 // Nameless after ten seconds: its program died between making and naming it.
 if(!owner||typeof owner!=='object')return Date.now()-stat.mtimeMs>10000?{token:null}:false;
 if(owner.host===os.hostname()&&owner.pid!==process.pid&&!alive(owner.pid))return {token:owner.token??null};
 return false;
}
// A caller in this same program is woken the moment the lock is let go, not at its next poll, so two
// briefs that start together still write side by side once their one collection is done.
const held=new Map();
export async function takeCollectLock(of,{waitMs=0,poll=100}={}){
 folder(itemsFolder(of));
 const file=lockFile(of),token=randomUUID(),until=Date.now()+waitMs;let waited=false;
 for(;;){
  try{
   const fd=fs.openSync(file,'wx',0o600);
   try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid,host:os.hostname(),token,at:new Date().toISOString()}));}finally{fs.closeSync(fd);}
   let wake;const freed=new Promise(resolve=>wake=resolve);held.set(file,freed);
   return {waited,release:()=>{try{if(JSON.parse(fs.readFileSync(file,'utf8')).token===token)fs.unlinkSync(file);}catch{}if(held.get(file)===freed)held.delete(file);wake();}};
  }catch(error){if(error.code!=='EEXIST'&&!(process.platform==='win32'&&['EPERM','EACCES','EBUSY'].includes(error.code)))throw error;}
  const stale=lockStale(file);
  if(stale){
   // Moved aside under a name of its own, so two programs that both found it stale never both
   // remove a fresh lock; one that turns out not to be the lock found stale is put back.
   const aside=file+'.'+token;
   try{fs.renameSync(file,aside);let moved=null;try{moved=JSON.parse(fs.readFileSync(aside,'utf8'));}catch{}
    if(stale.token&&moved?.token!==stale.token&&!fs.existsSync(file))fs.renameSync(aside,file);else fs.rmSync(aside,{force:true});}catch{}
   continue;
  }
  if(Date.now()>=until)return null;
  waited=true;const freed=held.get(file);await (freed?Promise.race([freed,sleep(poll)]):sleep(poll));
 }
}
