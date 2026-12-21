import fs from 'node:fs';
import path from 'node:path';
import {AI_REQUEST_PREFIXES} from './connection-names.mjs';
import {atomic,Store,withFileLockAsync,withFileLockSoon} from './records/store.mjs';

// WHAT THE NOTEBOOK MUST TELL THE PERSON AND CANNOT SEND ITSELF (18 October 2026), such as a nightly
// backup that failed. With the original assistant only Hermes sends anything, so the notebook queues
// such a notice here, in this machine's own state, and the two routines that run every 15 minutes
// (the coach's reminders and the journal's check-ins, routine-scripts/godspeed_routines.py notices)
// say each one once, where the routines' results go: Telegram, or a note in "From your routines".
// On a mission control not made from the starter only the notice sender says them (#712), so the stop
// hint Hermes adds there names that routine, not the journal or the coach.
// The notebook's bell shows it too (a notifications record), for a machine with neither routine.
// The unattended Git helper (tools/unattended-git.cjs) queues a git-sign-in-<day> notice when this computer's GitHub sign-in is missing.
//
// A notice is a hand-over of facts (4 November 2026, #198): what it is about, the facts, and the
// waiting step's id if one waits. The routine hands it to core/background-reports.mjs, which writes
// the words with the chat's own guidance and records them where the chat reads them. `text` stays
// the plain words said when no AI can write them. `written` marks a report already written (a
// second report a writing split off), which is said as it is.
//
// A notice carries `not_sent:{reason,at}` when it was queued before the notice sender first started on a
// mission control not made from the starter (4 November 2026, #225): it is kept and never said.
export const NOTICES_FILE='notices.json';
export const NOT_SENT_BEFORE_SENDER='Queued before Godspeed began sending notices on this machine, so it was kept and not sent.';
const KEEP=50;
function readQueue(file){
 try{
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Array.isArray(data?.notices))throw Error('The queued notices cannot be read');
  return data;
 }catch(error){if(error.code==='ENOENT')return {notices:[]};throw error;}
}
export function readNotices(store){try{return readQueue(path.join(store.state,NOTICES_FILE)).notices;}catch{return [];}}
export function queueNotice(store,{id,text,at=new Date().toISOString(),about,facts,step,written}){
 if(typeof id!=='string'||!id||typeof text!=='string'||!text.trim())throw Error('A notice needs an id and its words');
 const file=path.join(store.state,NOTICES_FILE);
 fs.mkdirSync(store.state,{recursive:true});
 return withFileLockSoon(file+'.lock',()=>{
  const data=readQueue(file);
  if(data.notices.some(n=>n?.id===id))return false;
  const entry={id,text:text.trim(),at,about:typeof about==='string'&&about.trim()?about.trim():undefined,facts:Array.isArray(facts)&&facts.some(f=>typeof f==='string'&&f.trim())?facts.filter(f=>typeof f==='string'&&f.trim()):[text.trim()],step:typeof step==='string'&&step?step:undefined,written:written===true?true:undefined};
  atomic(file,JSON.stringify({...data,notices:[...data.notices,entry].slice(-KEEP)},null,2)+'\n');
  return true;
 });
}
// The sender's startup hold and append both replace the queue under the same writer lock.
const ownedByConnectionCheck=id=>Object.values(AI_REQUEST_PREFIXES).some(prefix=>id.startsWith(prefix));
export function holdQueuedNotices(store,{at=new Date().toISOString()}={}){
 const file=path.join(store.state,NOTICES_FILE);
 return withFileLockSoon(file+'.lock',()=>{
  const data=readQueue(file),ids=[];
  let changed=false;
  const notices=data.notices.map(n=>{
   if(typeof n?.id!=='string'||ownedByConnectionCheck(n.id))return n;
   ids.push(n.id);
   if(n.not_sent)return n;
   changed=true;
   return {...n,not_sent:{reason:NOT_SENT_BEFORE_SENDER,at}};
  });
  if(changed)atomic(file,JSON.stringify({...data,notices},null,2)+'\n');
  return ids;
 });
}

export const aiRequestNoticeId=(record)=>AI_REQUEST_PREFIXES[record.id]+(record.resolved_at||'first');

export function activeAIRequest(root,id){
 const recordId=Object.keys(AI_REQUEST_PREFIXES).find(key=>id.startsWith(AI_REQUEST_PREFIXES[key]));
 if(!recordId)return false;
 const store=new Store(root);
 const record=store.get('notifications',recordId);
 if(record?.removed_at)return false;
 if(record?.id!==recordId||!['pending','resolved'].includes(record.status)||
   (record.resolved_at!=null&&typeof record.resolved_at!=='string'))throw new Error('The saved AI request could not be read.');
 return record.status==='pending'&&aiRequestNoticeId(record)===id;
}

export function withAIRequestLock(store,fn){
 fs.mkdirSync(store.state,{recursive:true});
 return withFileLockAsync(path.join(store.state,'connection-ai.lock'),fn);
}

export function aiRequestWasSaid(home,id){
 if(!home)return false;
 try{
  return JSON.parse(fs.readFileSync(path.join(home,'godspeed-notices-said.json'),'utf8')).ids.includes(id);
 }catch(error){if(error.code==='ENOENT')return false;throw error;}
}
